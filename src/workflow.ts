import { App, Notice } from "obsidian";
import type { AttachmentRecord, CompanyEntity, MemberId, NoteRecord } from "./types";
import { localDay } from "./ui";
import { uniqueId } from "./runtime";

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
  | { kind: "toggle" | "later" | "remove"; previous: FollowUp };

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
export function editActions(items: readonly FollowUp[], project: string, edit: FollowUpEdit, now = new Date(), newId?: string): FollowUp[] {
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
export type ChangeStatus = "unread" | "later" | "read";
interface Marker {
  state: "later" | "read";
  mtime: number;
  previous?: number;
  at: number;
}

/** Per-vault local metadata, never note bodies. A path not in the baseline is new even
 * when iCloud preserves its old mtime or the meeting date is historical. */
export class ProjectActivity {
  readonly changes = new Map<string, ProjectChange[]>();
  readonly later = new Map<string, ProjectChange[]>();
  readonly reviewed = new Map<string, ProjectChange[]>();
  private markers: Record<string, Marker>;
  private seen: Record<string, number>;
  private initializing: boolean;
  private dirty = false;
  private timer?: number;
  private warned = false;

  constructor(private app: App) {
    const saved = app.loadLocalStorage?.(SEEN_KEY);
    this.initializing = !saved;
    this.seen = saved ?? Object.create(null);
    this.markers = app.loadLocalStorage?.(STATUS_KEY) ?? Object.create(null);
  }

  get hasBaseline(): boolean { return !this.initializing; }

  refresh(companies: readonly CompanyEntity[]): void {
    this.changes.clear();
    this.later.clear();
    this.reviewed.clear();
    for (const company of companies) this.indexCompany(company);
    if (this.initializing) {
      this.initializing = false;
      this.dirty = true;
      this.flush();
    }
  }

  refreshCompany(key: string, company?: CompanyEntity): void {
    this.changes.delete(key);
    this.later.delete(key);
    this.reviewed.delete(key);
    if (company) this.indexCompany(company);
  }

  private indexCompany(company: CompanyEntity): void {
    for (const note of company.notes) this.compare(company.key, note);
    for (const attachment of company.attachments) this.compare(company.key, attachment);
    for (const group of [this.changes, this.later, this.reviewed]) {
      group.get(company.key)?.sort((a, b) => b.mtime - a.mtime);
    }
  }

  private compare(key: string, file: NoteRecord | AttachmentRecord): void {
    if (this.initializing) {
      this.seen[file.path] = file.mtime;
      return;
    }
    const marker = this.markers[file.path];
    const marked = marker?.mtime === file.mtime;
    if (!marked && this.seen[file.path] === file.mtime) return;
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
    if (status === "read") {
      const history = Object.keys(this.markers).filter(p => this.markers[p].state === "read");
      if (history.length > 50) {
        const oldest = history.reduce((a, b) => this.markers[a].at <= this.markers[b].at ? a : b);
        delete this.markers[oldest];
        for (const [key, list] of this.reviewed) {
          const index = list.findIndex(change => change.path === oldest);
          if (index < 0) continue;
          list.splice(index, 1);
          if (!list.length) this.reviewed.delete(key);
          break;
        }
      }
    }
    this.refreshCompany(company.key, company);
    this.scheduleSave();
    return true;
  }

  movePath(oldPath: string, newPath?: string): void {
    const stamp = this.seen[oldPath];
    const marker = this.markers[oldPath];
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
