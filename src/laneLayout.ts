import { App, Notice, setIcon } from "obsidian";
import { BoardStage, VaultMode, getBoardStageOrder, getStageMeta } from "./types";

const MIN_WIDTH = 228;
const MAX_WIDTH = 580;
type Widths = Partial<Record<BoardStage, number>>;

export class LaneLayout {
  private widths: Widths = {};
  private collapsed = new Set<BoardStage>();
  private stages: BoardStage[];
  private storageKey: string;
  private cancelDrag?: () => void;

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

  stopResize(): void {
    this.cancelDrag?.();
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
