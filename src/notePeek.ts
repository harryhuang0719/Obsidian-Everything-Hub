import { setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { NetworkPoint } from "./noteNetwork";
import { currentFile, GlanceReader } from "./reading";
import type { NoteRecord } from "./types";

type Target = Pick<NetworkPoint, "name" | "file" | "relation"> & { kind?: NetworkPoint["kind"] };
const hoverDelay = 320, holdDelay = 460;

/** One floating excerpt for both the canvas and its keyboard-accessible list.
 * A glance is not a visit: it cannot move the graph or alter either history. */
export class NotePeek {
  private win: Window;
  private reader: GlanceReader;
  private delay?: number;
  private away?: number;
  private card?: HTMLElement;
  private touch = false;
  private finger?: { id: number; x: number; y: number };
  private suppress?: HTMLElement;

  constructor(private plugin: CdhDealHubPlugin, private root: HTMLElement, private selected: () => NoteRecord | undefined,
    private projectNote: () => NoteRecord | undefined, private read: (note: NoteRecord, compare?: NoteRecord | true) => void) {
    this.reader = new GlanceReader(plugin);
    this.win = root.ownerDocument.defaultView!;
    // Listen in capture: cancel the first hold before a second finger can zoom.
    root.addEventListener("pointerdown", this.outside, true);
    root.addEventListener("pointermove", this.move, true);
    root.addEventListener("pointerup", this.end, true);
    root.addEventListener("pointercancel", this.end, true);
    root.addEventListener("scroll", this.scrolled, true);
    root.addEventListener("click", this.click, true);
    this.win.addEventListener("blur", this.dismiss);
    this.win.addEventListener("resize", this.dismiss);
  }

  bind(button: HTMLButtonElement, target: Target): void {
    button.classList.add("cdh-peekable");
    button.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") this.hover(target, event); });
    button.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") this.leave(); });
    button.addEventListener("pointerdown", event => this.hold(target, event, () => { this.suppress = button; }));
  }

  private outside = (event: PointerEvent) => {
    this.suppress = undefined;
    if (!this.card?.contains(event.target as Node)) this.dismiss();
  };

  private click = (event: MouseEvent) => {
    if (event.detail && this.suppress?.contains(event.target as Node)) {
      event.stopPropagation();
      event.preventDefault();
      this.suppress = undefined;
    }
  };

  private scrolled = (event: Event) => {
    if (this.finger || (this.card && !this.card.contains(event.target as Node))) this.dismiss();
  };

  private move = (event: PointerEvent) => {
    const start = this.finger;
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) this.dismiss();
  };

  private end = (event: PointerEvent) => {
    if (this.finger?.id === event.pointerId) this.dismiss();
  };

  hold(target: Target, event: PointerEvent, claim: () => void): void {
    if (event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
    this.finger = { id: event.pointerId, x: event.clientX, y: event.clientY };
    this.schedule(target, event, claim);
  }

  hover(target: Target, event: PointerEvent): void {
    if (this.finger || this.touch || event.buttons) return;
    this.leave();
    this.schedule(target, event);
  }

  private schedule(target: Target, event: PointerEvent, claim?: () => void): void {
    const { clientX: x, clientY: y, currentTarget } = event;
    this.delay = this.win.setTimeout(() => {
      this.delay = undefined;
      this.finger = undefined;
      this.dismiss();
      const trigger = currentTarget as HTMLElement;
      if (!trigger.isConnected || !this.root.isConnected || !trigger.contains(trigger.ownerDocument.elementFromPoint(x, y))) return;
      const note = target.kind === "project" ? this.projectNote() :
        target.file ?? target.relation?.note ?? target.relation?.evidence[0]?.source;
      if (!note || !currentFile(this.plugin, note)) return;
      claim?.();
      this.show(target, note, x, y, !!claim);
    }, claim ? holdDelay : hoverDelay);
  }

  // Allow crossing the small gap to the preview without chasing the pointer.
  leave(): void {
    if (this.touch || this.finger) return;
    this.clearTimers();
    if (this.card) this.away = this.win.setTimeout(() => {
      this.away = undefined;
      // A different node may already be arming its own preview.
      if (this.delay === undefined) this.dismiss();
    }, 190);
  }

  private clearTimers(): void {
    this.win.clearTimeout(this.delay);
    this.win.clearTimeout(this.away);
    this.delay = this.away = undefined;
  }

  private escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  };

  dismiss = (): boolean => {
    const visible = !!this.card;
    this.clearTimers();
    this.finger = undefined;
    this.touch = false;
    if (visible) {
      this.reader.cancel();
      this.win.removeEventListener("keydown", this.escape, true);
      this.card!.remove();
      this.card = undefined;
    }
    return visible;
  };

  destroy(): void {
    this.dismiss();
    this.root.removeEventListener("pointerdown", this.outside, true);
    this.root.removeEventListener("pointermove", this.move, true);
    this.root.removeEventListener("pointerup", this.end, true);
    this.root.removeEventListener("pointercancel", this.end, true);
    this.root.removeEventListener("scroll", this.scrolled, true);
    this.root.removeEventListener("click", this.click, true);
    this.win.removeEventListener("blur", this.dismiss);
    this.win.removeEventListener("resize", this.dismiss);
  }

  private show(target: Target, note: NoteRecord, x: number, y: number, touch: boolean): void {
    this.touch = touch;
    const card = this.card = this.root.createDiv({ cls: "cdh-intake-modal cdh-note-glance", attr: { role: "group", "aria-label": "笔记摘录" } });
    const head = card.createDiv({ cls: "cdh-glance-head" });
    head.createEl("strong", { text: target.name });
    const close = head.createEl("button", { cls: "cdh-ghost-btn cdh-glance-close", attr: { "aria-label": "收起摘录" } });
    setIcon(close, "x");
    close.addEventListener("click", this.dismiss);
    const source = !target.file && !target.relation?.note;
    const details = target.kind === "project" ? `项目笔记：${note.title}` : source ? `来源：${note.title}` : note.company;
    card.createDiv({ cls: "cdh-glance-meta", text: [details, note.date].filter(Boolean).join(" · ") });
    const body = card.createDiv({ cls: "cdh-glance-excerpt", text: "正在读取摘录…", attr: { role: "status" } });
    const buttons = card.createDiv({ cls: "cdh-glance-actions" });
    const base = this.selected();
    const pair = base && base.path !== note.path && currentFile(this.plugin, base) ? base : undefined;
    const act = (label: string, primary: boolean, run: () => void) => {
      const el = buttons.createEl("button", { text: label, cls: primary ? "cdh-btn-primary" : "cdh-btn-secondary" });
      el.addEventListener("click", () => { this.dismiss(); run(); });
      return el;
    };
    act(target.kind === "project" ? "预览笔记" : source ? "预览来源" : "预览", true, () => this.read(note));
    const compare = act(pair ? "与所选对照" : "选一篇对照", false, () => this.read(pair ?? note, pair ? note : true));
    if (pair) compare.title = `与「${pair.title}」对照`;
    this.win.addEventListener("keydown", this.escape, true);
    card.addEventListener("pointerenter", () => this.clearTimers());
    card.addEventListener("pointerleave", () => this.leave());
    card.addEventListener("focusin", () => this.clearTimers());
    const rect = this.root.getBoundingClientRect();
    const left = x - rect.left, top = y - rect.top;
    const w = card.offsetWidth, h = card.offsetHeight;
    const maxX = this.root.clientWidth - w - 10, maxY = this.root.clientHeight - h - 10;
    const dx = touch && rect.width < 650 ? (maxX + 10) / 2 : left + 15 <= maxX ? left + 15 : left - w - 15;
    const dy = touch && rect.width < 650 ? (top < rect.height / 2 ? maxY : 10) : top - 40;
    card.style.left = `${Math.max(10, Math.min(maxX, dx))}px`;
    card.style.top = `${Math.max(10, Math.min(maxY, dy))}px`;
    this.reader.request(note, text => body.setText(text));
  }
}
