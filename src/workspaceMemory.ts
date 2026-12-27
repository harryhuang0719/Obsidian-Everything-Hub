import { App, Notice } from "obsidian";
import type { BoardFilters } from "./board";
import type { BoardStage, SearchFilter, VaultMode } from "./types";

export interface BoardPosition {
  left: number;
  tops: Partial<Record<BoardStage, number>>;
}

interface BoardResume extends BoardPosition {
  filters: BoardFilters;
  mode: "kanban" | "sectors";
  eigenRecent: boolean;
  sector: string | null;
  subsector: string;
  pages: [BoardStage, number][];
  top: number;
}

interface WorkspaceState {
  home?: "today" | "board";
  board?: BoardResume;
  search?: { filter: SearchFilter; page: number; top: number };
  recent: Array<{ kind: "project" | "note"; id: string; at: number }>;
  stages: Array<{ key: string; from: BoardStage; to: BoardStage; at: number }>;
}

/** Local only. Never store DOM, bodies, result sets, or edits in progress. */
export class WorkspaceMemory {
  readonly state: WorkspaceState;
  private key: string;
  private timer?: number;
  private dirty = false;
  private warned = false;

  constructor(private app: App, readonly mode: VaultMode) {
    this.key = `cdh-deal-hub:workspace:${mode}:v1`;
    this.state = app.loadLocalStorage?.(this.key) ?? { recent: [], stages: [] };
  }

  visit(kind: "project" | "note", id: string): void {
    this.state.recent = this.state.recent.filter(item => item.kind !== kind || item.id !== id);
    this.state.recent.unshift({ kind, id, at: Date.now() });
    if (this.state.recent.length > 10) this.state.recent.length = 10;
    this.schedule();
  }

  movePath(from: string, to?: string): void {
    const item = this.state.recent.find(entry => entry.kind === "note" && entry.id === from);
    if (!item) return;
    if (to) item.id = to;
    else this.state.recent = this.state.recent.filter(entry => entry !== item);
    this.schedule();
  }

  stage(key: string, from: BoardStage, to: BoardStage): void {
    if (from === to) return;
    this.state.stages.unshift({ key, from, to, at: Date.now() });
    if (this.state.stages.length > 20) this.state.stages.length = 20;
    this.schedule();
  }

  undoStage(key: string, restored: BoardStage): void {
    const index = this.state.stages.findIndex(change => change.key === key && change.from === restored);
    if (index < 0) return;
    this.state.stages.splice(index, 1);
    this.schedule();
  }

  clearRecent(): void {
    this.state.recent = [];
    delete this.state.search;
    this.schedule();
  }

  schedule(): void {
    this.dirty = true;
    if (this.timer === undefined) this.timer = window.setTimeout(() => this.flush(), 350);
  }

  flush(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    try {
      this.app.saveLocalStorage(this.key, this.state);
      this.dirty = false;
    } catch {
      if (!this.warned) new Notice("无法保存本机工作位置，请检查存储空间。原笔记不受影响。");
      this.warned = true;
    }
  }
}
