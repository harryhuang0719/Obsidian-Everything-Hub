import { App, Notice } from "obsidian";
import type { AttachmentRecord, CompanyEntity, MemberId, NoteRecord } from "./types";
import { localDay } from "./ui";
import { PROJECT_IMAGES, storeLocal, uniqueId } from "./runtime";
import type { Passage } from "./passage";

export interface FollowUp {
  id: string;
  project: string;
  text: string;
  due: string;
  completedAt: number;
  source?: ActionSource;
}

export type ActionSource = Pick<ProjectChange, "path" | "label" | "mtime">;
export type FollowUpEdit =
  | { kind: "save"; text: string; due: string; previous?: FollowUp; source?: ActionSource }
  | { kind: "remove"; previous: FollowUp };
/** What a list does in one click, to one action or to many. */
export type ActionMove = "toggle" | "later";

/** An action as it was on screen, compared by value: merges and reloads rebuild the objects. */
export interface ActionRef { key: string; item: FollowUp }
export interface NewAction { key: string; text: string; due: string; source?: ActionSource; passage?: Passage }
export interface ActionChange { key: string; id: string; before?: FollowUp; after?: FollowUp }

export function nextDay(day: string, days = 1): string {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localDay(date);
}

export function dueLabel(due: string, today: string): string {
  if (!due) return "未排期";
  if (due === today) return "今天";
  if (due === nextDay(today)) return "明天";
  const short = due.slice(0, 4) === today.slice(0, 4) ? due.slice(5) : due;
  return due < today ? `已逾期 · ${short}` : short;
}

export function compareActions(a: FollowUp, b: FollowUp): number {
  if (a.completedAt || b.completedAt) {
    if (!a.completedAt || !b.completedAt) return a.completedAt ? 1 : -1;
    return b.completedAt - a.completedAt;
  }
  if (a.due === b.due) return 0;
  if (!a.due || !b.due) return a.due ? -1 : 1;
  return a.due < b.due ? -1 : 1;
}

/** The previous object is the edit version. Do not silently overwrite a second open view. */
export function editActions(items: readonly FollowUp[], project: string, edit: FollowUpEdit | { kind: ActionMove; previous: FollowUp },
  now = new Date(), newId?: string): FollowUp[] {
  const old = edit.previous;
  if (old && !items.includes(old)) throw new Error("行动已在其他窗口修改，请重新打开后再试。");
  const result = items.filter(item => item !== old);
  if (edit.kind === "save") {
    const text = edit.text.trim();
    if (!text) throw new Error("请填写下一步行动。");
    if (edit.due && (!/^\d{4}-\d{2}-\d{2}$/.test(edit.due) || localDay(new Date(`${edit.due}T12:00:00`)) !== edit.due)) {
      throw new Error("请选择有效的跟进日期，或留空稍后安排。");
    }
    result.push({ id: old?.id ?? newId ?? uniqueId(), project, text, due: edit.due,
      completedAt: old?.completedAt ?? 0, source: old?.source ?? edit.source });
  } else if (edit.kind === "toggle") {
    result.push({ ...edit.previous, completedAt: edit.previous.completedAt ? 0 : now.getTime() });
  } else if (edit.kind === "later") {
    const today = localDay(now);
    result.push({ ...edit.previous, due: nextDay(edit.previous.due > today ? edit.previous.due : today) });
  }
  return result.sort(compareActions);
}

export function putActions(items: Record<string, FollowUp[]>, changes: readonly ActionChange[]): Record<string, FollowUp[]> {
  const next = { ...items };
  for (const { key, id, after } of changes) {
    const list = (next[key] ?? []).filter(item => item.id !== id);
    if (after) list.push(after);
    if (list.length) next[key] = list.sort(compareActions);
    else delete next[key];
  }
  return next;
}

export interface ProjectChange {
  path: string;
  label: string;
  member: MemberId;
  mtime: number;
  attachment: boolean;
  added: boolean;
}

export function changeSummary(updates: readonly ProjectChange[], owner: MemberId): string {
  let notes = 0, files = 0, edits = 0;
  const members = new Set<MemberId>();
  for (const item of updates) {
    if (!item.added) edits++;
    else if (item.attachment) files++;
    else notes++;
    if (item.member !== owner && item.member !== "Other") members.add(item.member);
  }
  return [notes && `新增 ${notes} 篇笔记`, files && `新增 ${files} 个附件`, edits && `${edits} 项修改`,
    ...members].filter(Boolean).join(" · ");
}

const SEEN_KEY = "cdh-deal-hub:seen-files:v1";
const STATUS_KEY = "cdh-deal-hub:change-status:v1";
const KINDS_KEY = "cdh-deal-hub:seen-kinds:v1";
const SINCE_KEY = "cdh-deal-hub:seen-since:v1";
const HISTORY = 50;
const MOVE_WINDOW = 3600_000; // both halves of a large move can arrive minutes apart
const MOMENT = 5_000; // on the device that moves a file, its old place is reported empty right after the new one
const SAVE_WINDOW = 15_000;
const FIRST_DAY = 86400_000;

/** Add a kind here when the index starts covering one. A baseline written before
 * that release cannot say whether such a file is new. */
const KINDS = ["doc", "image"] as const;
type Kind = typeof KINDS[number];
const extension = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();
const kindOf = (path: string): Kind => PROJECT_IMAGES.has(extension(path)) ? "image" : "doc";

export type ChangeStatus = "unread" | "later" | "read";
export interface SeenItem { key: string; path: string; mtime: number }
interface Past { key: string; path: string; marker: Marker }
/** `pushed` is the older read history that made room for this batch. */
export interface ReadBatch { at: number; changes: (SeenItem & { previous?: number })[]; skipped: number; pushed: readonly Past[] }
type CompanyLookup = (key: string) => CompanyEntity | undefined;
interface Marker {
  state: "later" | "read";
  mtime: number;
  previous?: number;
  at: number;
}
interface FileStamp { path: string; stat: { mtime: number; size: number } }
interface Trace { at: number; file: FileStamp; stamp?: number; marker?: Marker; back?: (to: string) => void }

const signature = ({ path, stat }: FileStamp) => `${extension(path)}:${stat.size}:${stat.mtime}`;
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** How many names two paths share, counted from the file upwards. */
function shared(a: string, b: string): number {
  const one = a.split("/").reverse(), two = b.split("/").reverse(), end = one.findIndex((name, i) => name !== two[i]);
  return end < 0 ? one.length : end;
}

/** The one whose path is closest, unless two are equally close. */
function closest<T>(items: readonly T[], path: string, of: (item: T) => string): T | undefined {
  const near = items.map(item => shared(of(item), path)), most = Math.max(...near);
  return near.filter(n => n === most).length === 1 ? items[near.indexOf(most)] : undefined;
}

/** Halves of moves that wait for the other one, by what a move does not change. */
class Halves {
  private readonly waiting = new Map<string, Trace[]>();

  of(id: string): readonly Trace[] {
    const oldest = Date.now() - MOVE_WINDOW;
    for (const [key, list] of this.waiting) {
      if (list[list.length - 1].at >= oldest) break;
      this.waiting.delete(key);
    }
    return (this.waiting.get(id) ?? []).filter(half => half.at >= oldest);
  }

  add(id: string, half: Trace): void {
    const list = [...this.of(id).filter(other => other.file.path !== half.file.path), half];
    this.waiting.delete(id); // the latest goes last, so that the oldest are found first
    this.waiting.set(id, list);
  }

  remove(id: string, half: Trace): void {
    const rest = this.of(id).filter(other => other !== half);
    if (rest.length) this.waiting.set(id, rest);
    else this.waiting.delete(id);
  }
}

/** Per-vault local metadata, never note bodies. A path not in the baseline is new even
 * when iCloud preserves its old mtime or the meeting date is historical. */
export class ProjectActivity {
  readonly changes = new Map<string, ProjectChange[]>();
  readonly later = new Map<string, ProjectChange[]>();
  readonly reviewed = new Map<string, ProjectChange[]>();
  /** Files of a newly indexed kind that joined the baseline in this session. */
  absorbed = 0;
  private markers: Record<string, Marker>;
  private seen: Record<string, number>;
  private initializing: boolean;
  private absorbing: Set<Kind>;
  private since: number;
  private matched = false;
  private readonly gone = new Halves();
  private readonly arrived = new Halves();
  private readonly typing = new Map<string, { from: number; to: number }>();
  private dirty = false;
  private timer?: number;
  private warned = false;

  /** `moved` hears of every move that the host itself does not report as one. `leaving` hears of a file that goes now,
   * and what it returns is called when that file turns up again. */
  constructor(private app: App, private moved: (from: string, to: string) => void = () => {}, private leaving: (path: string) => Trace["back"] = () => undefined) {
    const saved = app.loadLocalStorage?.(SEEN_KEY);
    this.initializing = !saved;
    this.seen = saved ?? Object.create(null);
    this.markers = app.loadLocalStorage?.(STATUS_KEY) ?? Object.create(null);
    const covered: readonly Kind[] = app.loadLocalStorage?.(KINDS_KEY) ?? (saved ? ["doc"] : KINDS);
    this.absorbing = new Set(KINDS.filter(kind => !covered.includes(kind)));
    this.since = app.loadLocalStorage?.(SINCE_KEY) ?? 0;
  }

  get hasBaseline(): boolean { return !this.initializing; }

  refresh(companies: readonly CompanyEntity[]): void {
    this.changes.clear();
    this.later.clear();
    this.reviewed.clear();
    if (!this.initializing && !this.matched) this.matchMoves(companies);
    this.matched = true;
    for (const company of companies) this.indexCompany(company);
    if (this.initializing || this.absorbing.size) this.finishBaseline();
    else if (this.dirty) this.scheduleSave();
  }

  refreshCompany(key: string, company?: CompanyEntity): void {
    this.changes.delete(key);
    this.later.delete(key);
    this.reviewed.delete(key);
    if (!company) return;
    this.indexCompany(company);
    if (this.dirty) this.scheduleSave();
  }

  private finishBaseline(): void {
    const first = this.initializing;
    this.initializing = false;
    this.absorbing.clear();
    if (first) this.since = Date.now();
    this.dirty = true;
    this.flush();
    // A full store drops a large value without an error and still accepts a small
    // one. Record what the baseline covers only once the baseline itself is there.
    const stored = this.app.loadLocalStorage?.(SEEN_KEY);
    if (!stored || Object.keys(stored).length !== Object.keys(this.seen).length) return;
    this.app.saveLocalStorage(KINDS_KEY, KINDS);
    if (first) this.app.saveLocalStorage(SINCE_KEY, this.since);
  }

  /** A move made while Obsidian was closed leaves no event. Only a matched entry is
   * dropped: a path that is merely missing may not have been downloaded yet. */
  private matchMoves(companies: readonly CompanyEntity[]): void {
    const id = (path: string, mtime: number) => `${nameOf(path)}|${mtime}`;
    const lost = new Map<string, string[]>();
    for (const path of new Set([...Object.keys(this.seen), ...Object.keys(this.markers)])) if (!this.app.vault.getFileByPath(path)) {
      const marker = this.markers[path]; // one's own edits after reading a note are in `seen` alone
      const key = id(path, marker?.state === "later" ? marker.mtime : this.seen[path] ?? marker.mtime), list = lost.get(key);
      if (list) list.push(path);
      else lost.set(key, [path]);
    }
    if (!lost.size) return;
    for (const { notes, attachments } of companies) for (const { path, mtime } of [...notes, ...attachments]) {
      const known = this.seen[path] !== undefined || !!this.markers[path];
      const list = known ? undefined : lost.get(id(path, mtime)), old = list && closest(list, path, lost => lost);
      if (!list || !old) continue;
      list.splice(list.indexOf(old), 1);
      this.movePath(old, path);
      this.moved(old, path);
    }
  }

  /** The other half of a move. Files written in one go can have the same size and time, so the closest path decides,
   * and it counts only if no other file can be meant. */
  private takeOther(file: FileStamp, among: Halves): Trace | undefined {
    const id = signature(file), { vault } = this.app, { mtime, size } = file.stat, goes = among === this.arrived;
    const alike = (other: FileStamp | null) => !!other && other.stat.mtime === mtime && other.stat.size === size && signature(other) === id;
    // What has arrived counts while it is there, wherever it was moved to since. It can be the file that goes now, or have been replaced.
    // Something may have been written into it, if it came only a moment ago or has the same name.
    const there = ({ at, file: own }: Trace) => {
      const now = vault.getFileByPath(own.path);
      return alike(now) || (now === own && (Date.now() - at < MOMENT || nameOf(own.path) === nameOf(file.path)));
    };
    const halves = among.of(id), found = closest(goes ? halves.filter(there) : halves, file.path, half => half.file.path);
    if (!found) return undefined;
    const near = shared(found.file.path, file.path), fresh = goes ? found.file.path : file.path;
    // Without a common name, two that have gone or two that have come are different files, unless the other one came after this one and only a moment ago.
    const first = halves.find(half => half.file === file), apart = !!first && (first.at >= found.at || Date.now() - found.at >= MOMENT);
    if (!near && goes && (this.gone.of(id).length || apart)) return undefined;
    // One that still lies in the vault can be the next to go, or the one that was copied: without a common name any of them, else a closer one.
    if (vault.getFiles().some(other => alike(other) && other.path !== fresh && (!near || shared(other.path, fresh) > near))) return undefined;
    among.remove(id, found);
    return found;
  }

  /** The host reports a move made outside Obsidian as one delete and one create, in
   * either order. Returns the new path when this delete completes such a pair. */
  forget(file: FileStamp): string | undefined {
    const { path } = file, to = this.takeOther(file, this.arrived)?.file.path;
    const stamp = this.seen[path], marker = this.markers[path];
    this.movePath(path, to !== undefined && this.seen[to] === undefined && !this.markers[to] ? to : undefined);
    if (to === undefined) this.gone.add(signature(file), { at: Date.now(), file, stamp, marker, back: this.leaving(path) });
    else this.moved(path, to);
    return to;
  }

  adopt(file: FileStamp): void {
    const { path } = file, old = this.takeOther(file, this.gone);
    if (!old) { this.arrived.add(signature(file), { at: Date.now(), file }); return; }
    if (this.seen[path] === undefined && (old.stamp !== undefined || old.marker)) {
      if (old.stamp !== undefined) this.seen[path] = old.stamp;
      if (old.marker) this.markers[path] = old.marker;
      this.scheduleSave();
    }
    old.back?.(path);
    if (!this.app.vault.getFileByPath(old.file.path)) this.moved(old.file.path, path); // else another file lies there, and keeps what is known of it
  }

  /** An editor change on this device. The save that follows is not news to the person typing. */
  typed(path: string): void {
    const now = Date.now(), run = this.typing.get(path);
    if (run && now - run.to <= SAVE_WINDOW) run.to = now;
    else this.typing.set(path, { from: now, to: now });
  }

  /** The baseline is being taken or extended, or a new device may still be receiving older files. */
  get settling(): boolean { return this.initializing || !!this.absorbing.size || Date.now() < this.since + FIRST_DAY; }

  /** Files no page can show yet. Those the baseline covers must not all turn new when their
   * project gets its first note. Whatever is filed later is news then, like anything else. */
  hold(files: Iterable<{ path: string; mtime: number }>): void {
    if (!this.settling) return;
    const taking = this.initializing || !!this.absorbing.size;
    for (const { path, mtime } of files) {
      if (this.seen[path] !== undefined || (!taking && mtime >= this.since)) continue;
      this.seen[path] = mtime;
      this.dirty = true;
    }
    if (this.dirty) this.scheduleSave();
  }

  private indexCompany(company: CompanyEntity): void {
    for (const note of company.notes) this.compare(company.key, note);
    for (const attachment of company.attachments) this.compare(company.key, attachment);
    for (const group of [this.changes, this.later, this.reviewed]) {
      group.get(company.key)?.sort((a, b) => b.mtime - a.mtime);
    }
  }

  private expected({ path, mtime }: NoteRecord | AttachmentRecord): boolean {
    const run = this.typing.get(path);
    if (run && mtime >= run.from - 1000 && mtime <= run.to + SAVE_WINDOW) return true;
    if (this.seen[path] !== undefined || this.markers[path]) return false;
    if (this.absorbing.has(kindOf(path))) { this.absorbed++; return true; }
    // A new device can start before its sync has finished.
    return mtime < this.since && Date.now() < this.since + FIRST_DAY;
  }

  private compare(key: string, file: NoteRecord | AttachmentRecord): void {
    if (this.initializing) {
      this.seen[file.path] = file.mtime;
      return;
    }
    let marker = this.markers[file.path], marked = marker?.mtime === file.mtime;
    if (!marked && this.seen[file.path] === file.mtime) return;
    if (!marked && this.expected(file)) {
      this.dirty = true;
      if (marker?.state !== "later") { this.seen[file.path] = file.mtime; return; }
      // Typing in a note does not finish what its reader has put aside.
      marker = this.markers[file.path] = { ...marker, mtime: file.mtime };
      marked = true;
    }
    const group = !marked ? this.changes : marker.state === "read" ? this.reviewed : this.later;
    let list = group.get(key);
    if (!list) group.set(key, list = []);
    const previous = marked ? marker.previous : this.seen[file.path];
    list.push({ path: file.path, mtime: file.mtime, label: "title" in file ? file.title : file.name,
      member: file.member, attachment: "ext" in file, added: previous === undefined });
  }

  /** A decision applies to exactly one file version, not the rest of the sheet or its other pages. */
  mark(company: CompanyEntity, item: ActionSource, status: ChangeStatus): boolean {
    const current = (f: NoteRecord | AttachmentRecord) => f.path === item.path && f.mtime === item.mtime;
    if (!company.notes.some(current) && !company.attachments.some(current)) return false;
    const { path, mtime } = item;
    const marker = this.markers[path];
    const previous = marker?.mtime === mtime ? marker.previous : this.seen[path] === mtime ? 0 : this.seen[path];
    if (status === "read") this.seen[path] = mtime;
    else if (previous === undefined) delete this.seen[path];
    else this.seen[path] = previous;
    if (status === "unread") delete this.markers[path];
    else this.markers[path] = { state: status, mtime, previous, at: Date.now() };
    if (status === "read") this.dropPast(this.trimHistory(this.markers));
    this.refreshCompany(company.key, company);
    this.scheduleSave();
    return true;
  }

  /** Keeps the newest decisions. Returns the older ones that are on show and no longer kept. */
  private trimHistory(markers: Record<string, Marker>): Past[] {
    const history = Object.keys(markers).filter(path => markers[path].state === "read"), past: Past[] = [];
    if (history.length <= HISTORY) return past;
    history.sort((a, b) => markers[b].at - markers[a].at || markers[b].mtime - markers[a].mtime);
    const dropped = new Set(history.slice(HISTORY));
    for (const [key, list] of this.reviewed) for (const { path } of list) if (dropped.has(path)) past.push({ key, path, marker: markers[path] });
    for (const path of dropped) delete markers[path];
    return past;
  }

  private dropPast(past: readonly Past[]): void {
    for (const { key, path } of past) {
      const kept = this.reviewed.get(key)?.filter(change => change.path !== path);
      if (kept?.length) this.reviewed.set(key, kept);
      else this.reviewed.delete(key);
    }
  }

  /** One decision over exactly the versions that were on screen. A file that changed or
   * left since then keeps its unread state and is counted. */
  readAll(shown: readonly SeenItem[], companyOf: CompanyLookup): ReadBatch {
    const batch: ReadBatch = { at: Date.now(), changes: [], skipped: 0, pushed: [] };
    const unread = new Map<string, number>();
    for (const list of this.changes.values()) for (const { path, mtime } of list) unread.set(path, mtime);
    const seen = { ...this.seen }, markers = { ...this.markers };
    for (const { key, path, mtime } of shown) {
      if (unread.get(path) !== mtime) { batch.skipped++; continue; }
      unread.delete(path);
      const previous = seen[path];
      batch.changes.push({ key, path, mtime, previous });
      seen[path] = mtime;
      markers[path] = { state: "read", mtime, previous, at: batch.at };
    }
    if (!batch.changes.length) return batch;
    batch.pushed = this.trimHistory(markers);
    this.replace(seen, markers, batch.changes, companyOf);
    this.dropPast(batch.pushed);
    return batch;
  }

  /** Returns how many items are unread again. A later single decision wins. */
  undoRead(batch: ReadBatch, companyOf: CompanyLookup): number {
    const seen = { ...this.seen }, markers = { ...this.markers };
    const restored = batch.changes.filter(({ path, mtime, previous }) => {
      const marker = markers[path];
      if (seen[path] !== mtime || (marker && (marker.state !== "read" || marker.at !== batch.at))) return false;
      delete markers[path];
      if (previous === undefined) delete seen[path];
      else seen[path] = previous;
      return true;
    });
    if (!restored.length) return 0;
    const back = batch.pushed.filter(({ path, marker }) => !markers[path] && seen[path] === marker.mtime);
    for (const { path, marker } of back) markers[path] = marker;
    this.replace(seen, markers, [...restored, ...back], companyOf);
    return restored.length;
  }

  private replace(seen: Record<string, number>, markers: Record<string, Marker>, changed: readonly { key: string }[], companyOf: CompanyLookup): void {
    if (!storeLocal(this.app, SEEN_KEY, seen) || !storeLocal(this.app, STATUS_KEY, markers)) {
      this.dirty = true;
      this.flush();
      throw new Error("动态状态未保存，请检查本机存储空间。没有改动任何一条。");
    }
    this.seen = seen;
    this.markers = markers;
    for (const key of new Set(changed.map(item => item.key))) this.refreshCompany(key, companyOf(key));
  }

  movePath(oldPath: string, newPath?: string): void {
    const stamp = this.seen[oldPath], marker = this.markers[oldPath], run = this.typing.get(oldPath);
    this.typing.delete(oldPath);
    if (newPath && run) this.typing.set(newPath, run);
    if (stamp === undefined && !marker) return;
    delete this.seen[oldPath];
    delete this.markers[oldPath];
    if (newPath && stamp !== undefined) this.seen[newPath] = stamp;
    if (newPath && marker) this.markers[newPath] = marker;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.timer === undefined) this.timer = window.setTimeout(() => this.flush(), 400);
  }

  flush(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    try {
      this.app.saveLocalStorage(SEEN_KEY, this.seen);
      this.app.saveLocalStorage(STATUS_KEY, this.markers);
      this.dirty = false;
    } catch {
      if (!this.warned) new Notice("无法保存项目已读状态。本次会话仍可查看动态，请检查本机存储空间。");
      this.warned = true;
    }
  }
}
