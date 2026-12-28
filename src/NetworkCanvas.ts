import { setIcon } from "obsidian";
import type { NoteNetwork } from "./noteNetwork";
import type { NotePeek } from "./notePeek";

export interface Camera { zoom: number; x: number; y: number }

interface Point { x: number; y: number }
interface Label { id: number; left: number; right: number; top: number; bottom: number }

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(v, high));

/** One canvas per visible map. Positions come from a completed layout; only
 * pointer interaction, theme changes and resizing schedule another frame. */
export class NetworkCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private resize: ResizeObserver;
  private theme: MutationObserver;
  private win: Window;
  private frame = 0;
  private width = 0;
  private height = 0;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private hovered = -1;
  private selected = -1;
  private matches?: Set<number>;
  private subset?: Set<number>;
  private route?: { nodes: number[]; steps: Map<number, number> };
  private points: { x: number; y: number; r: number; text: string; width: number }[];
  private labels: Label[] = [];
  private occupied = new Uint8Array(0);
  private highlighted = -1;
  private neighbors?: Map<number, string>;
  private order: number[];
  private centerX = 0;
  private centerY = 0;
  private spanX = 1;
  private spanY = 1;
  private pointers = new Map<number, Point>();
  private tap?: Point;
  private minus: HTMLButtonElement;
  private plus: HTMLButtonElement;

  constructor(host: HTMLElement, private net: NoteNetwork, private positions: Float32Array,
    private choose: (id: number, locate: boolean, action?: "preview" | "open" | "reset") => void,
    private peek: NotePeek) {
    const doc = host.ownerDocument;
    this.win = doc.defaultView!;
    const canvas = this.canvas = host.createEl("canvas", { cls: "cdh-net-canvas", attr: {
      tabindex: "0", role: "group", "aria-label": "笔记网络。悬停或长按看摘录，方向键选择节点，回车预览笔记，加减号缩放，Home 复位。也可以使用旁边的搜索和列表。",
    } });
    this.ctx = canvas.getContext("2d")!;
    this.points = net.points.map(node => ({ x: 0, y: 0, r: node.kind === "project" ? 10 :
      Math.min(9, 3.3 + 1.55 * Math.log2(1 + node.edges.length)), text: "", width: 0 }));
    this.order = net.points.map((_, i) => i).sort((a, b) => net.points[b].edges.length - net.points[a].edges.length);
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < positions.length; i += 2) {
      left = Math.min(left, positions[i]); right = Math.max(right, positions[i]);
      top = Math.min(top, positions[i + 1]); bottom = Math.max(bottom, positions[i + 1]);
    }
    this.centerX = (left + right) / 2; this.centerY = (top + bottom) / 2;
    this.spanX = Math.max(0.5, right - left);
    this.spanY = Math.max(0.5, bottom - top);
    const controls = host.createDiv({ cls: "cdh-net-controls", attr: { role: "group", "aria-label": "图谱缩放" } });
    const control = (name: string, icon: string, run: () => void) => {
      const button = controls.createEl("button", { cls: "cdh-net-control", attr: { title: name, "aria-label": name } });
      setIcon(button, icon);
      button.addEventListener("click", run);
      return button;
    };
    this.minus = control("缩小", "minus", () => this.scale(1 / 1.4));
    control("显示全图", "scan", () => this.fit());
    this.plus = control("放大", "plus", () => this.scale(1.4));
    this.resize = new ResizeObserver(() => this.schedule());
    this.resize.observe(canvas);
    this.theme = new MutationObserver(() => this.schedule());
    this.theme.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    this.win.addEventListener("blur", this.cancel);
    canvas.addEventListener("wheel", e => {
      if (e.metaKey || e.altKey || !e.deltaY) return;
      e.preventDefault();
      this.peek.dismiss();
      const { x, y } = this.local(e);
      this.scale(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -150, 150) * 0.003), x, y);
    }, { passive: false });
    canvas.addEventListener("pointerdown", this.down);
    canvas.addEventListener("pointermove", this.move);
    canvas.addEventListener("pointerup", this.up);
    canvas.addEventListener("pointercancel", this.cancel);
    canvas.addEventListener("lostpointercapture", event => { if (this.pointers.has(event.pointerId)) this.cancel(); });
    canvas.addEventListener("pointerleave", () => { this.hover(-1); this.peek.leave(); });
    canvas.addEventListener("keydown", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      this.peek.dismiss();
      const key = event.key;
      if (key === "Enter" && this.selected >= 0 && !event.repeat) this.choose(this.selected, false, "preview");
      else if (key === "Home") this.fit();
      else if (key === "+" || key === "=") this.scale(1.4);
      else if (key === "-") this.scale(1 / 1.4);
      else if (key.startsWith("Arrow")) {
        const items = this.route?.nodes ?? (this.matches ? Array.from(this.matches) : this.order);
        if (!items.length) return;
        const index = items.indexOf(this.selected);
        const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
        this.choose(items[index < 0 ? 0 : (index + step + items.length) % items.length], true);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
    this.schedule();
  }

  destroy(): void {
    this.resize.disconnect();
    this.theme.disconnect();
    this.win.removeEventListener("blur", this.cancel);
    this.cancel();
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.canvas.width = this.canvas.height = 0;
  }

  filter(ids?: Set<number>): void {
    this.route = undefined;
    this.matches = ids;
    this.subset = undefined;
    this.hovered = this.selected = -1;
    this.schedule();
  }

  highlight(ids?: number[]): void {
    this.subset = ids ? new Set(ids) : undefined;
    this.fitGroup(ids);
  }

  trace(nodes: number[]): void {
    const steps = new Map<number, number>();
    nodes.forEach((id, index) => steps.set(id, index));
    this.route = { nodes, steps };
    this.subset = undefined;
    this.fitGroup(nodes);
  }

  private fitGroup(ids?: number[]): void {
    if (ids?.length && this.selected >= 0 && (this.width || this.measure())) {
      // Filtering down a dense map should not leave the chosen neighbors
      // beyond the viewport. Keep the same zoom if they already fit.
      let left = this.baseX(this.selected), right = left;
      let top = this.baseY(this.selected), bottom = top;
      for (const id of ids) {
        const x = this.baseX(id), y = this.baseY(id);
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      const width = this.width - 68, height = this.height - 60;
      if (left * this.zoom + this.panX < -width / 2 || right * this.zoom + this.panX > width / 2 ||
          top * this.zoom + this.panY < -height / 2 || bottom * this.zoom + this.panY > height / 2) {
        this.zoom = Math.max(0.6, Math.min(this.zoom, width / Math.max(1, right - left), height / Math.max(1, bottom - top)));
        this.panX = -(left + right) * this.zoom / 2;
        this.panY = -(top + bottom) * this.zoom / 2;
      }
    }
    this.schedule();
  }

  focus(id: number, locate: boolean, keepRoute = false): void {
    if (!keepRoute) this.route = undefined;
    this.matches = undefined;
    this.subset = undefined;
    this.hovered = -1;
    this.selected = id;
    if (id >= 0 && locate) {
      if (!this.width) this.measure();
      this.zoom = Math.max(this.zoom, Math.min(3, Math.sqrt(this.points.length / 40)));
      this.panX = -this.baseX(id) * this.zoom;
      this.panY = -this.baseY(id) * this.zoom;
    }
    this.schedule();
  }

  get camera(): Camera {
    return { zoom: this.zoom, x: this.panX / this.unitX, y: this.panY / this.unitY };
  }

  restore(camera: Camera): void {
    this.zoom = camera.zoom;
    this.panX = camera.x * this.unitX;
    this.panY = camera.y * this.unitY;
    this.schedule();
  }

  private fit(): void {
    this.choose(-1, false, "reset");
  }

  private baseX(id: number): number { return (this.positions[id * 2] - this.centerX) * this.unitX; }
  private baseY(id: number): number { return (this.positions[id * 2 + 1] - this.centerY) * this.unitY; }
  private unitX = 1;
  private unitY = 1;

  private scale(factor: number, x = this.width / 2, y = this.height / 2): void {
    const zoom = clamp(this.zoom * factor, 0.6, 10);
    const ratio = zoom / this.zoom;
    this.panX = this.panX * ratio + (x - this.width / 2) * (1 - ratio);
    this.panY = this.panY * ratio + (y - this.height / 2) * (1 - ratio);
    this.zoom = zoom;
    this.schedule();
  }

  private local(event: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private hit({ x, y }: Point, touch: boolean): number {
    let best = -1, radius = touch ? 22 : 12;
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i];
      if (Math.abs(p.x - x) >= radius || Math.abs(p.y - y) >= radius) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < radius) { radius = d; best = i; }
    }
    if (radius > 6) for (const label of this.labels) {
      if (x >= label.left && x <= label.right && y >= label.top && y <= label.bottom) return label.id;
    }
    return best;
  }

  private hover(id: number): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.canvas.classList.toggle("has-target", id !== -1);
    this.schedule();
  }

  private down = (event: PointerEvent) => {
    if (event.button !== 0 || this.pointers.size >= 2) return;
    const point = this.local(event);
    this.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, point);
    this.tap = this.pointers.size === 1 ? point : undefined;
    if (this.tap && event.pointerType !== "mouse") {
      const target = this.net.points[this.hit(point, true)];
      if (target) this.peek.hold(target, event, () => { this.tap = undefined; });
    }
    this.hover(-1);
    this.canvas.addClass("is-panning");
  };

  private move = (event: PointerEvent) => {
    const old = this.pointers.get(event.pointerId);
    const p = this.local(event);
    if (!old) {
      if (!this.pointers.size && event.pointerType === "mouse") {
        const id = this.hit(p, false);
        if (id !== this.hovered) {
          this.hover(id);
          if (id < 0) this.peek.leave();
          else this.peek.hover(this.net.points[id], event);
        }
      }
      return;
    }
    if (this.tap && Math.hypot(p.x - this.tap.x, p.y - this.tap.y) < 5) return;
    this.peek.dismiss();
    this.tap = undefined;
    if (this.pointers.size === 2) {
      const [a, b] = this.pointers.values();
      const other = old === a ? b : a;
      const before = Math.hypot(old.x - other.x, old.y - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 3 && after > 3) this.scale(after / before, (old.x + other.x) / 2, (old.y + other.y) / 2);
    }
    this.panX += (p.x - old.x) / this.pointers.size;
    this.panY += (p.y - old.y) / this.pointers.size;
    this.pointers.set(event.pointerId, p);
    this.schedule();
  };

  private up = (event: PointerEvent) => {
    if (!this.pointers.delete(event.pointerId)) return;
    if (!this.pointers.size) this.canvas.removeClass("is-panning");
    if (this.tap) {
      const end = this.local(event);
      if (Math.hypot(end.x - this.tap.x, end.y - this.tap.y) < 5) {
        const id = this.hit(end, event.pointerType !== "mouse");
        const action = event.ctrlKey || event.metaKey ? "open" : id === this.selected ? "preview" : undefined;
        this.choose(id, false, action);
      }
    }
    this.tap = undefined;
  };

  private cancel = () => {
    this.peek.dismiss();
    this.tap = undefined;
    for (const id of this.pointers.keys()) if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    this.pointers.clear();
    this.canvas.removeClass("is-panning");
  };

  private schedule(): void {
    if (!this.frame) this.frame = this.win.requestAnimationFrame(() => { this.frame = 0; this.draw(); });
  }

  private measure(): boolean {
    const { canvas, ctx } = this;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return false;
    const dpr = Math.min(2, this.win.devicePixelRatio || 1, Math.sqrt(1_600_000 / (width * height)));
    const pixels = Math.round(width * dpr);
    if (this.width === width && this.height === height && canvas.width === pixels) return true;
    const extent = 146 + this.points.length * 42;
    const x = Math.max(1, Math.min(extent, width - 84)) / this.spanX;
    const y = Math.max(1, Math.min(extent * 0.75, height - 70)) / this.spanY;
    const unitX = Math.min(x, y * 2.6), unitY = Math.min(y, x * 1.85);
    this.panX *= unitX / this.unitX;
    this.panY *= unitY / this.unitY;
    this.unitX = unitX;
    this.unitY = unitY;
    this.width = width; this.height = height;
    canvas.width = pixels; canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${width < 480 ? 11.5 : 12.5}px ${this.win.getComputedStyle(canvas).fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const max = width < 480 ? 108 : 152;
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i], name = this.net.points[i].name;
      let text = name.length > 26 ? name.slice(0, 25) + "…" : name;
      if (ctx.measureText(text).width > max) {
        let lo = 1, hi = text.length;
        while (lo < hi) {
          const cut = Math.ceil((lo + hi) / 2);
          if (ctx.measureText(text.slice(0, cut) + "…").width <= max) lo = cut;
          else hi = cut - 1;
        }
        text = text.slice(0, lo) + "…";
      }
      p.text = text;
      p.width = Math.ceil(ctx.measureText(text).width);
    }
    return true;
  }

  private draw(): void {
    if (!this.measure()) return;
    const { ctx, width, height, zoom, points, net, matches, route } = this;
    this.panX = clamp(this.panX, -width * zoom / 2, width * zoom / 2);
    this.panY = clamp(this.panY, -height * zoom / 2, height * zoom / 2);
    if (this.minus.disabled !== (zoom <= 0.6)) this.minus.disabled = zoom <= 0.6;
    if (this.plus.disabled !== (zoom >= 10)) this.plus.disabled = zoom >= 10;
    const style = this.win.getComputedStyle(this.canvas);
    const color = (key: string) => style.getPropertyValue(`--cdh-${key}`).trim();
    const palette = { project: color("action"), note: color("ink-1"), linked: color("blue"), people: color("pb"), chain: color("green") };
    const bg = color("canvas-bg"), ink = color("ink-1"), line = color("ink-3"), active = color("accent");
    const focus = this.hovered >= 0 && (!route || route.steps.has(this.hovered)) ? this.hovered : this.selected;
    if (!route && focus !== this.highlighted) {
      this.highlighted = focus;
      this.neighbors = focus < 0 ? undefined : net.neighborhood(focus);
    }
    const neighbors = focus === this.selected && this.subset ? this.subset : this.neighbors;
    const muted = (i: number) => route ? !route.steps.has(i) : neighbors ? i !== focus && !neighbors.has(i) : !!matches && !matches.has(i);
    const size = clamp(Math.sqrt(width * height / points.length) / 75, 0.32, 0.98) * clamp(Math.sqrt(zoom), 0.8, 1.7);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < points.length; i++) {
      points[i].x = this.baseX(i) * zoom + this.panX + width / 2;
      points[i].y = this.baseY(i) * zoom + this.panY + height / 2;
    }
    const stroke = (links: boolean, selected: boolean) => {
      ctx.beginPath();
      for (const { from, to, kind } of net.edges) {
        if (links !== (kind === "link")) continue;
        const incident = route
          ? links && Math.abs((route.steps.get(from) ?? NaN) - (route.steps.get(to) ?? NaN)) === 1
          : (from === focus || to === focus) && (!this.subset || focus !== this.selected ||
            this.subset.has(from === focus ? to : from));
        if (selected !== incident) continue;
        const a = points[from], b = points[to];
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        if (selected && kind === "link") {
          const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
          if (d < 24) continue;
          const x = dx / d, y = dy / d, gap = b.r * size + 4;
          const tx = b.x - x * gap, ty = b.y - y * gap;
          ctx.moveTo(tx - 5 * x - 3 * y, ty - 5 * y + 3 * x);
          ctx.lineTo(tx, ty); ctx.lineTo(tx - 5 * x + 3 * y, ty - 5 * y - 3 * x);
        }
      }
      ctx.strokeStyle = selected ? active : line;
      ctx.globalAlpha = selected ? 0.9 : focus >= 0 || matches ? 0.08 : points.length <= 18 ? 0.55 : links ? 0.35 : 0.26;
      ctx.lineWidth = selected ? (route ? 2.5 : 1.65) : points.length <= 18 ? 1.25 : 1;
      ctx.setLineDash(links ? [] : [3, 4]);
      ctx.stroke();
    };
    if (!net.vault) stroke(false, false);
    stroke(true, false);
    if (focus >= 0) {
      if (!net.vault && !route) stroke(false, true);
      stroke(true, true);
    }
    ctx.globalAlpha = 1;
    const budget = Math.min(120, Math.max(12, Math.floor(width * height / 3800)));
    const stride = Math.ceil(width / 6), rows = Math.ceil(height / 6);
    if (this.occupied.length !== stride * rows) this.occupied = new Uint8Array(stride * rows);
    else this.occupied.fill(0);
    const occupied = this.occupied;
    const box = (x: number, y: number, w: number, h: number, mark: boolean) => {
      const x0 = Math.max(0, Math.floor(x / 6)), x1 = Math.min(stride, Math.ceil((x + w) / 6));
      const y0 = Math.max(0, Math.floor(y / 6)), y1 = Math.min(rows, Math.ceil((y + h) / 6));
      for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
        if (mark) occupied[row * stride + col] = 1;
        else if (occupied[row * stride + col]) return true;
      }
      return false;
    };
    for (let i = points.length - 1; i >= 0; i--) {
      const { x, y, r } = points[i];
      const root = net.points[i].kind === "project";
      if (x < -12 || y < -12 || x > width + 12 || y > height + 12) continue;
      const dim = muted(i);
      const onRoute = route && !dim;
      const radius = Math.max(root ? 8 : i === focus || onRoute ? 5 : 0, r * size);
      const emphasis = onRoute || matches?.has(i);
      ctx.globalAlpha = dim ? 0.22 : 1;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = emphasis ? palette.project : palette[net.points[i].kind];
      ctx.fill(); ctx.strokeStyle = bg; ctx.lineWidth = Math.min(1, radius / 4); ctx.stroke();
      if (i === focus || root) {
        ctx.beginPath(); ctx.arc(x, y, radius + 3, 0, Math.PI * 2);
        ctx.strokeStyle = i === focus ? palette.project : active; ctx.lineWidth = i === focus ? 2.5 : 1.5; ctx.stroke();
      }
      if (!dim) box(x - radius, y - radius, radius * 2, radius * 2, true);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = bg; ctx.lineWidth = 3.5;
    this.labels.length = 0;
    const label = (id: number) => {
      const p = points[id];
      if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) return;
      const x = clamp(Math.round(p.x - p.width / 2), 4, width - p.width - 4);
      const gap = p.r * size + 14;
      for (let side = 0; side < 4; side++) {
        const left = side < 2 ? x : side === 2 ? p.x + gap - 4 : p.x - gap + 4 - p.width;
        const y = Math.round(p.y + (side === 0 ? gap : side === 1 ? -gap : 0));
        if (y < 10 || y > height - 10 || left < 3 || left + p.width > width - 3) continue;
        if (id !== focus && box(left, y - 7, p.width, 14, false)) continue;
        box(left, y - 7, p.width, 14, true);
        ctx.fillStyle = id === focus ? active : ink;
        ctx.strokeText(p.text, left, y); ctx.fillText(p.text, left, y);
        this.labels.push({ id, left, right: left + p.width, top: y - 9, bottom: y + 9 });
        break;
      }
    };
    if (focus >= 0) label(focus);
    for (const id of route?.nodes ?? this.order) {
      if (this.labels.length >= budget) break;
      if (id !== focus && !muted(id)) label(id);
    }
  }
}
