import { App, Notice, setIcon } from "obsidian";
import { BoardStage, VaultMode, getBoardStageOrder, getStageMeta } from "./types";

const MIN_WIDTH = 228;
const MAX_WIDTH = 580;
type Widths = Partial<Record<BoardStage, number>>;

/** One handler per overflowing grid. Keep trackpad fractions even on hosts
 * that round scrollLeft to whole CSS pixels. Never convert a plain vertical
 * wheel gesture at the top or bottom of a column into a sideways jump. */
export function boardWheel(grid: HTMLElement): (event: WheelEvent) => void {
  let remainder = 0;
  return event => {
    if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const { deltaMode, deltaX, deltaY } = event;
    const horizontal = Math.abs(deltaX) > Math.abs(deltaY);
    const delta = horizontal ? deltaX : event.shiftKey ? deltaY : 0;
    if (!delta || (event.target as Element).closest("input,textarea,select,[contenteditable=true]")) return;
    const width = grid.clientWidth;
    const limit = grid.scrollWidth - width;
    if (limit <= 0 || grid.classList.contains("is-sizing")) return;
    event.preventDefault();
    event.stopPropagation();
    // Wheel units are pixels, lines (a typical text row), or pages.
    const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? width : 1;
    const next = Math.max(0, Math.min(limit, grid.scrollLeft + delta * unit + remainder));
    grid.scrollLeft = next;
    remainder = next - grid.scrollLeft;
  };
}

export class LaneLayout {
  private widths: Widths = {};
  private collapsed = new Set<BoardStage>();
  private stages: BoardStage[];
  private storageKey: string;
  private cancelDrag?: () => void;
  private releaseGrid?: () => void;

  constructor(private app: App, private mode: VaultMode) {
    this.stages = getBoardStageOrder(mode);
    this.storageKey = `cdh-deal-hub:lanes:${mode}`;
    const stored = app.loadLocalStorage?.(this.storageKey);
    for (const stage of this.stages) {
      const width = stored?.widths?.[stage];
      if (Number.isFinite(width)) this.widths[stage] = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
      if (stored?.collapsed?.includes(stage)) this.collapsed.add(stage);
    }
    if (this.collapsed.size === this.stages.length) this.collapsed.clear();
  }

  private save(): void {
    const saved = this.collapsed.size || Object.keys(this.widths).length ?
      { widths: this.widths, collapsed: [...this.collapsed] } : null;
    try {
      this.app.saveLocalStorage(this.storageKey, saved);
    } catch {
      new Notice("列布局只在本次会话生效，请检查本机存储空间。");
    }
  }

  reset(): void {
    this.cancelDrag?.();
    this.widths = {};
    this.collapsed.clear();
    this.save();
  }

  detach(): void {
    this.cancelDrag?.();
    this.releaseGrid?.();
    this.releaseGrid = undefined;
  }

  /** The ruler is part of the board, not the surrounding Obsidian workspace.
   * Only an overflowing desktop board needs wheel handling or extra targets. */
  watchOverflow(grid: HTMLElement, bindDrop: (el: HTMLElement, stage: BoardStage) => void): void {
    let ruler: ReturnType<LaneLayout["createRuler"]> | undefined;
    const host = grid.ownerDocument.defaultView!;
    let frame = 0;
    const layout = () => {
      frame = 0;
      if (!grid.isConnected || !grid.clientWidth) return;
      if (grid.scrollWidth > grid.clientWidth + 1) {
        ruler ??= this.createRuler(grid, bindDrop);
        ruler.measure();
      } else if (ruler) {
        ruler.remove();
        ruler = undefined;
      }
    };
    // Showing or removing the ruler also changes the available grid height.
    // Never mutate that layout during resize delivery.
    const observer = new ResizeObserver(() => {
      if (!frame) frame = host.requestAnimationFrame(layout);
    });
    observer.observe(grid);
    for (const col of Array.from(grid.children)) observer.observe(col);
    this.releaseGrid = () => {
      observer.disconnect();
      if (frame) host.cancelAnimationFrame(frame);
      ruler?.remove();
    };
  }

  private createRuler(grid: HTMLElement, bindDrop: (el: HTMLElement, stage: BoardStage) => void) {
    const nav = grid.parentElement!.createDiv({ cls: "cdh-lane-map", attr: { role: "group", "aria-label": "看板列导航" } });
    const motion = grid.ownerDocument.defaultView!.matchMedia("(prefers-reduced-motion: reduce)");
    const move = (left: number) => grid.scrollTo({ left, behavior: motion.matches ? "instant" : "smooth" });
    const arrow = (label: string, icon: string) => {
      const button = nav.createEl("button", { cls: "cdh-map-arrow", attr: { title: label, "aria-label": label } });
      setIcon(button, icon);
      return button;
    };
    const prev = arrow("查看左侧列", "chevron-left");
    let width = 0, limit = 0;
    const lanes = this.stages.map((stage, index) => {
      const col = grid.children[index] as HTMLElement;
      const meta = getStageMeta(this.mode, stage);
      const button = nav.createEl("button", { cls: "cdh-map-lane", attr: {
        "data-lane": stage, "aria-label": `定位到${meta.label}列`,
        title: `定位到「${meta.label}」 · 也可拖项目到这里换列`,
      } });
      const bar = button.createSpan({ cls: "cdh-map-track" }).createSpan();
      button.createSpan({ cls: "cdh-map-label", text: meta.shortLabel });
      const lane = { col, button, bar, left: 0, right: 0, start: -1, end: -1 };
      button.addEventListener("click", () => move((lane.left + lane.right - width) / 2));
      bindDrop(button, stage);
      return lane;
    });
    const next = arrow("查看右侧列", "chevron-right");
    prev.addEventListener("click", () => {
      for (let i = lanes.length - 1; i >= 0; i--) {
        if (lanes[i].left < grid.scrollLeft - 1) { move(lanes[i].left); break; }
      }
    });
    next.addEventListener("click", () => {
      const lane = lanes.find(l => l.right > grid.scrollLeft + width + 1);
      if (lane) move(lane.right - width);
    });
    nav.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = lanes.findIndex(l => l.button === event.target);
      if (index < 0) return;
      const target = event.key === "Home" ? 0 : event.key === "End" ? lanes.length - 1 :
        event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1 : -1;
      if (!lanes[target]) return;
      event.preventDefault();
      lanes[target].button.focus({ preventScroll: true });
      lanes[target].button.click();
    });
    const update = () => {
      const x = grid.scrollLeft;
      if (prev.disabled !== (x <= 1)) prev.disabled = x <= 1;
      if (next.disabled !== (x >= limit - 1)) next.disabled = x >= limit - 1;
      for (const lane of lanes) {
        const span = lane.right - lane.left;
        const start = Math.max(0, Math.min(1, (x - lane.left) / span));
        const end = Math.max(0, Math.min(1, (x + width - lane.left) / span));
        if (lane.start === start && lane.end === end) continue;
        lane.start = start;
        lane.end = end;
        lane.bar.style.transform = `translateX(${start * 100}%) scaleX(${end - start})`;
        lane.button.classList.toggle("is-visible", end - start >= 0.5);
      }
    };
    const wheel = boardWheel(grid);
    grid.addEventListener("wheel", wheel, { passive: false });
    grid.addEventListener("scroll", update, { passive: true });
    return {
      measure() {
        width = grid.clientWidth;
        limit = grid.scrollWidth - width;
        for (const lane of lanes) {
          lane.left = lane.col.offsetLeft;
          lane.right = lane.left + lane.col.offsetWidth;
        }
        update();
      },
      remove() {
        grid.removeEventListener("wheel", wheel);
        grid.removeEventListener("scroll", update);
        nav.remove();
      },
    };
  }
  apply(grid: HTMLElement): void {
    grid.toggleClass("is-custom", !!(this.collapsed.size || Object.keys(this.widths).length));
    grid.style.gridTemplateColumns = this.stages.map(stage => {
      if (this.collapsed.has(stage)) return "46px";
      const width = this.widths[stage];
      if (width) return `min(${width}px, 100%)`;
      return this.mode === "general" && stage === "dd" ? "var(--cdh-eigen-track)" : "var(--cdh-lane-track)";
    }).join(" ");
  }

  renderFolded(col: HTMLElement, stage: BoardStage, count: number, refresh: (stage: BoardStage) => void): boolean {
    if (!this.collapsed.has(stage)) return false;
    const meta = getStageMeta(this.mode, stage);
    col.addClass("is-collapsed");
    const expand = col.createEl("button", { cls: "cdh-lane-expand", attr: { "aria-label": `展开${meta.label}，${count} 项`, "aria-expanded": "false" } });
    setIcon(expand.createSpan({ cls: "cdh-nav-icon" }), "chevrons-right");
    expand.createSpan({ cls: "cdh-stage-dot" }).style.backgroundColor = meta.dotColor;
    expand.createSpan({ cls: "cdh-folded-title", text: meta.label });
    expand.createSpan({ cls: "cdh-count-badge", text: String(count) });
    expand.addEventListener("click", () => {
      this.collapsed.delete(stage);
      this.save();
      refresh(stage);
    });
    return true;
  }

  attach(grid: HTMLElement, col: HTMLElement, head: HTMLElement, stage: BoardStage, refresh: (stage: BoardStage) => void): void {
    const label = getStageMeta(this.mode, stage).label;
    const fold = head.createEl("button", { cls: "cdh-lane-fold", attr: { "aria-label": `折叠${label}`, "aria-expanded": "true" } });
    setIcon(fold, "chevrons-left");
    fold.disabled = this.collapsed.size === this.stages.length - 1;
    if (fold.disabled) fold.title = "至少保留一列";
    fold.addEventListener("click", () => {
      this.collapsed.add(stage);
      this.save();
      refresh(stage);
    });
    const handle = col.createDiv({ cls: "cdh-lane-resize", attr: {
      role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": `${label}列宽`,
      title: "拖动或用左右方向键调整列宽，双击或按 Home 还原", "aria-valuemin": String(MIN_WIDTH), "aria-valuemax": String(MAX_WIDTH),
    } });
    const apply = (width?: number) => {
      if (width === undefined) delete this.widths[stage];
      else this.widths[stage] = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)));
      this.apply(grid);
      handle.setAttribute("aria-valuenow", String(this.widths[stage] ?? col.offsetWidth));
    };
    const reset = () => { apply(); this.save(); };
    handle.addEventListener("focus", () => handle.setAttribute("aria-valuenow", String(col.offsetWidth)));
    handle.addEventListener("dblclick", reset);
    handle.addEventListener("keydown", event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Home") reset();
      else {
        apply(col.offsetWidth + (event.key === "ArrowLeft" ? -16 : 16));
        this.save();
      }
    });
    handle.addEventListener("pointerdown", start => {
      if (start.button !== 0 || !start.isPrimary || this.cancelDrag) return;
      start.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(start.pointerId);
      const original = this.widths[stage];
      const width = col.offsetWidth;
      const host = handle.ownerDocument.defaultView!;
      const events = new AbortController();
      const options = { signal: events.signal };
      const finish = (commit: boolean) => {
        events.abort();
        this.cancelDrag = undefined;
        grid.removeClass("is-sizing");
        if (handle.hasPointerCapture(start.pointerId)) handle.releasePointerCapture(start.pointerId);
        if (!commit) apply(original);
        else if (original !== this.widths[stage]) this.save();
      };
      const cancel = () => finish(false);
      this.cancelDrag = cancel;
      grid.addClass("is-sizing");
      handle.addEventListener("pointermove", event => {
        if (event.pointerId === start.pointerId) apply(width + event.clientX - start.clientX);
      }, options);
      handle.addEventListener("pointerup", event => {
        if (event.pointerId === start.pointerId) finish(true);
      }, options);
      handle.addEventListener("pointercancel", cancel, options);
      handle.addEventListener("lostpointercapture", cancel, options);
      host.addEventListener("blur", cancel, options);
      host.addEventListener("keydown", event => { if (event.key === "Escape") cancel(); }, options);
    });
  }
}
