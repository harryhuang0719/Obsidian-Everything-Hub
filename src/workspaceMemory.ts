import { App, Notice } from "obsidian";
import type { DetailTab, TabId } from "./HubView";
import type { BoardFilters, BoardSort } from "./board";
import type { BoardStage, SearchFilter, SpaceId, VaultMode } from "./types";
import { WorkScenes } from "./workScenes";
import { ActionLocations } from "./actionSource";
import type { AgendaScope } from "./calendarDay";
import { DayPlan } from "./dayPlan";
import type { WorkKind } from "./workSearch";
import { shouldIgnorePath } from "./normalizer";

export interface BoardPosition {
  left: number;
  tops: Partial<Record<BoardStage, number>>;
}

interface BoardResume extends BoardPosition {
  filters: BoardFilters;
  mode: "kanban" | "sectors" | "list";
  listPage?: number;
  eigenRecent: boolean;
  sector: string | null;
  subsector: string;
  pages: [BoardStage, number][];
  lane?: BoardStage;
  stageTops?: Partial<Record<BoardStage, number>>;
  top: number;
}

export interface BoardPreset {
  filters: BoardFilters;
  mode: BoardResume["mode"];
  sort: BoardSort;
  compact: boolean;
  eigenRecent: boolean;
  sector: string | null;
  subsector: string;
  lane?: BoardStage;
}

/** Only enough to rebuild a discarded mobile Hub. The live leaf is always preferred. */
export interface MobilePlace {
  tab: TabId;
  label: string;
  top: number;
  lane?: BoardStage;
  archive: "capture" | "queue" | "history";
  space: SpaceId | "CodingDaily";
  activity: boolean;
  agenda: AgendaScope;
  date: string | null;
  agendaFocus?: string;
  actionFilter?: import("./workday").ActionFilter;
  sheet?: { key: string; tab: DetailTab; top: number; desk: boolean; note?: string };
}

export type TodayBlock = "due" | "projects" | "meetings" | "inbox" | "feed";
export interface TodayLayout {
  order: TodayBlock[];
  hidden: TodayBlock[];
}

/** Each mode has its own device-local layout. Preserve known choices and
 * append newly available sections when loading an older preference. */
export function todayLayout(mode: VaultMode, saved?: TodayLayout): TodayLayout {
  const defaults: TodayBlock[] = mode === "general" ? ["due", "projects", "meetings", "inbox", "feed"]
    : ["due", "projects", "feed", "meetings", "inbox"];
  if (!saved) return { order: defaults, hidden: [] };
  const order: TodayBlock[] = [];
  if (Array.isArray(saved.order)) for (const id of saved.order) {
    if (defaults.includes(id) && !order.includes(id)) order.push(id);
  }
  for (const id of defaults) if (!order.includes(id)) order.push(id);
  const hidden = Array.isArray(saved.hidden) ? defaults.filter(id => saved.hidden.includes(id)) : [];
  return { order, hidden };
}

export type SearchScope = "all" | "company" | "note" | WorkKind;
export interface SavedSearch { name: string; scope: SearchScope; filter: SearchFilter }

const EMPTY_KIT: readonly string[] = [];
export const KIT_LIMIT = 8;
function validReference(path: string): boolean {
  return !!path && !/[\\:\x00-\x1f]/.test(path) && !shouldIgnorePath(path) &&
    !path.split("/").some(part => !part || part.startsWith("."));
}

interface WorkspaceState {
  today: TodayLayout;
  home?: "today" | "board";
  mobilePlace?: MobilePlace;
  board?: BoardResume;
  search?: { filter: SearchFilter; page: number; top: number; scope?: SearchScope };
  searches: SavedSearch[];
  kits: { key: string; paths: string[] }[];
  recent: Array<{ kind: "project" | "note"; id: string; at: number }>;
  stages: Array<{ key: string; from: BoardStage; to: BoardStage; at: number; received?: boolean }>;
  favorites: string[];
  edited: string[];
  views: (BoardPreset & { name: string })[];
}

/** Local only. Never store DOM, bodies, result sets, or edits in progress. */
export class WorkspaceMemory {
  readonly state: WorkspaceState;
  private sceneStore?: WorkScenes;
  private sourceStore?: ActionLocations;

  private dayPlan?: DayPlan;

  get plan(): DayPlan { return this.dayPlan ??= new DayPlan(this.app, this.mode); }
  get scenes(): WorkScenes { return this.sceneStore ??= new WorkScenes(this.app, this.mode); }
  get locations(): ActionLocations { return this.sourceStore ??= new ActionLocations(this.app, this.mode); }
  private key: string;
  private timer?: number;
  private dirty = false;
  private warned = false;

  constructor(private app: App, readonly mode: VaultMode) {
    this.key = `cdh-deal-hub:workspace:${mode}:v1`;
    this.state = app.loadLocalStorage?.(this.key) ?? { recent: [], stages: [] };
    this.state.favorites ??= [];
    this.state.edited ??= [];
    this.state.views ??= [];
    this.state.searches ??= [];
    this.state.kits ??= [];
    this.state.today = todayLayout(mode, this.state.today);
  }

  // Only editor events count. File sync, background indexing and previews are not edits.
  edited(path: string): boolean {
    const paths = this.state.edited;
    if (paths[0] === path) return false;
    const i = paths.indexOf(path);
    if (i >= 0) paths.splice(i, 1);
    paths.unshift(path);
    if (paths.length > 6) paths.pop();
    this.schedule();
    return true;
  }

  get today(): TodayLayout { return this.state.today; }

  saveSearch(name: string, scope: SearchScope, filter: SearchFilter): void {
    const title = name.trim();
    const searches = this.state.searches;
    if (!title || title.length > 28) throw new Error("请输入 1 到 28 个字的名称。");
    if (filter.query.length > 256) throw new Error("检索词过长，请缩短至 256 字再保存。");
    if (searches.some(s => s.name === title)) throw new Error("已有同名检索，请换个名称。");
    if (searches.length >= 10) throw new Error("已有 10 个常用检索，请先移除一个。");
    searches.unshift({ name: title, scope, filter: { ...filter, query: filter.query.trim() } });
    this.schedule();
  }

  removeSearch(item: SavedSearch): void {
    const index = this.state.searches.indexOf(item);
    if (index >= 0) { this.state.searches.splice(index, 1); this.schedule(); }
  }

  kitPaths(key: string): readonly string[] {
    return this.state.kits.find(item => item.key === key)?.paths ?? EMPTY_KIT;
  }

  setKit(key: string, paths: readonly string[]): void {
    if (paths.length > KIT_LIMIT) throw new Error(`每个项目最多选 ${KIT_LIMIT} 份资料，请先移出一份。`);
    if (!key || new Set(paths).size !== paths.length || !paths.every(validReference)) throw new Error("项目或资料路径无效，请重新选择。");
    const kits = this.state.kits;
    const at = kits.findIndex(item => item.key === key);
    if (!paths.length) { if (at >= 0) kits.splice(at, 1); }
    else if (at >= 0) kits[at].paths = [...paths];
    else kits.push({ key, paths: [...paths] });
    this.schedule();
  }

  setToday(layout: TodayLayout): void {
    this.state.today = todayLayout(this.mode, layout);
    this.schedule();
  }

  toggleFavorite(path: string): boolean {
    const files = this.state.favorites;
    const i = files.indexOf(path);
    if (i >= 0) files.splice(i, 1);
    else {
      if (files.length >= 12) throw new Error("已收藏 12 篇笔记，请先移除一篇。");
      files.unshift(path);
    }
    this.schedule();
    return i < 0;
  }

  saveView(label: string, preset: BoardPreset): void {
    const name = label.trim();
    if (!name || name.length > 28) throw new Error("请输入 1 到 28 个字的视图名。");
    if (this.state.views.some(v => v.name === name)) throw new Error("视图名已存在，请换一个名字。");
    if (this.state.views.length >= 12) throw new Error("已保存 12 个视图，请先移除一个。");
    this.state.views.unshift({ ...preset, name, filters: { ...preset.filters } });
    this.schedule();
  }

  visit(kind: "project" | "note", id: string): void {
    this.state.recent = this.state.recent.filter(item => item.kind !== kind || item.id !== id);
    this.state.recent.unshift({ kind, id, at: Date.now() });
    if (this.state.recent.length > 10) this.state.recent.length = 10;
    this.schedule();
  }

  movePath(from: string, to?: string): void {
    this.locations.movePath(from, to);
    try { this.scenes.movePath(from, to); }
    catch (e) { new Notice((e as Error).message); }
    const { favorites, edited, recent } = this.state;
    let changed = false;
    const sheet = this.state.mobilePlace?.sheet;
    // An Obsidian folder move does not necessarily deliver child rename events.
    for (let i = this.state.kits.length - 1; i >= 0; i--) {
      const kit = this.state.kits[i];
      if (!kit.paths.some(path => path === from || path.startsWith(`${from}/`))) continue;
      const result = new Set<string>();
      for (const path of kit.paths) {
        const dest = path === from || path.startsWith(`${from}/`) ? to && to + path.slice(from.length) : path;
        if (dest && validReference(dest)) result.add(dest);
      }
      if (result.size) kit.paths = [...result];
      else this.state.kits.splice(i, 1);
      changed = true;
    }
    if (sheet?.note === from) { sheet.note = to; changed = true; }
    for (const paths of [favorites, edited]) {
      const i = paths.indexOf(from);
      if (i < 0) continue;
      if (to && !paths.includes(to)) paths[i] = to;
      else paths.splice(i, 1);
      changed = true;
    }
    const i = recent.findIndex(entry => entry.kind === "note" && entry.id === from);
    if (i >= 0) {
      if (to) recent[i].id = to;
      else recent.splice(i, 1);
      changed = true;
    }
    if (changed) this.schedule();
  }

  stage(key: string, from: BoardStage, to: BoardStage, received = false): void {
    if (from === to) return;
    this.state.stages.unshift({ key, from, to, at: Date.now(), received });
    if (this.state.stages.length > 200) this.state.stages.length = 200;
    this.schedule();
  }

  undoStage(key: string, restored: BoardStage): void {
    const index = this.state.stages.findIndex(change => change.key === key);
    const latest = this.state.stages[index];
    if (!latest || latest.received || latest.from !== restored) return;
    this.state.stages.splice(index, 1);
    this.schedule();
  }

  clearRecent(): void {
    try { this.scenes.remember(undefined); }
    catch (e) { new Notice((e as Error).message); }
    this.state.recent = [];
    this.state.edited = [];
    delete this.state.search;
    delete this.state.mobilePlace;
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
