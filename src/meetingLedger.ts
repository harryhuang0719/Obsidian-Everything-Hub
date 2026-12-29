import { Notice, type App } from "obsidian";
import type { CalendarEventItem } from "./calendarService";
import type { VaultIndexEngine } from "./indexEngine";
import { shouldIgnorePath } from "./normalizer";
import { localDay } from "./ui";

const OLD_LINKS = "cdh-deal-hub:meeting-links:v1";
const STORE = "cdh-deal-hub:meeting-history:v2";
type Meeting = CalendarEventItem;
interface Decision {
  day: string;
  path?: string | null; // undefined: undecided, null: skipped
  key?: string;
  project?: string; // explicit occurrence choice only
  action?: boolean;
  start?: number;
  end?: number;
  series?: string;
  legacy?: string;
  decided?: number; // start of the occurrence that path was decided for
  recheck?: boolean; // skipped in a batch: late minutes may reopen it
}
export interface DecisionChange { id: string; before?: Decision; after?: Decision }
interface Saved { records: Record<string, Decision>; series: Record<string, string> }

function validPath(path: string) {
  return !!path && /\.md$/i.test(path) && !shouldIgnorePath(path) && !/[\\:\x00-\x1f]/.test(path) &&
    !path.split("/").some(part => !part || part.startsWith("."));
}
function stamp(event: Meeting, original?: Decision): Decision {
  return { ...original, day: event.dateStr, start: event.dateOnly ? undefined : event.startMs, end: event.dateOnly ? undefined : event.endMs,
    key: event.matchedCompany?.key ?? original?.key, series: event.seriesId, legacy: original?.legacy ?? event.legacyId };
}

/** Sparse, local evidence, never a second calendar feed. Only deliberate links,
 * project choices and committed actions create records. No invitation content. */
export class MeetingLedger {
  protected records: Record<string, Decision> = Object.create(null);
  private series: Record<string, string> = Object.create(null);
  protected paths = new Map<string, string>();
  private legacy = new Map<string, string>();
  private unavailable = false;

  constructor(protected app: App) {
    try {
      const saved: Saved | undefined = app.loadLocalStorage?.(STORE);
      const records: Record<string, Decision> = saved?.records ?? app.loadLocalStorage?.(OLD_LINKS) ?? {};
      for (const [id, item] of Object.entries(records)) {
        if (!item || !/^\d{4}-\d\d-\d\d$/.test(item.day)) continue;
        if (item.path != null && (typeof item.path !== "string" || !validPath(item.path))) continue;
        this.records[id] = { ...item };
      }
      for (const [id, key] of Object.entries(saved?.series ?? {})) if (typeof key === "string" && key) this.series[id] = key;
      this.index();
    } catch { this.unavailable = true; }
  }

  private index(): void {
    this.paths.clear();
    this.legacy.clear();
    for (const id in this.records) {
      const item = this.records[id];
      if (item.path) this.paths.set(item.path, id);
      if (item.legacy) this.legacy.set(item.legacy, id);
    }
  }

  private save(records: Record<string, Decision>, series = this.series): void {
    if (this.unavailable) throw new Error("无法读取会议关联，重新加载后再试。");
    const value: Saved = { records, series };
    try {
      this.app.saveLocalStorage(STORE, value);
      if (JSON.stringify(this.app.loadLocalStorage(STORE)) !== JSON.stringify(value)) throw new Error();
    } catch { throw new Error("未保存会议关联，请检查本机存储空间。"); }
    this.records = records;
    this.series = series;
    this.index();
  }

  private change(event: Meeting, edit: Partial<Decision>, series = this.series): void {
    this.changeMany([{ event, edit }], series);
  }

  protected changeMany(edits: readonly { event: Meeting; edit: Partial<Decision> }[], series = this.series): DecisionChange[] {
    const records: Record<string, Decision> = Object.assign(Object.create(null), this.records);
    for (const { event, edit } of edits) {
      const item = { ...stamp(event, records[event.id]), ...edit };
      if (!item.project && !item.action && item.path === undefined && !(item.series && series[item.series])) delete records[event.id];
      else records[event.id] = item;
    }
    const changes = edits.map(({ event: { id } }) => ({ id, before: this.records[id], after: records[id] }));
    this.save(records, series);
    return changes;
  }

  /** Puts back only what nobody has touched since. Returns how many. */
  protected restore(changes: readonly DecisionChange[]): number {
    const records: Record<string, Decision> = Object.assign(Object.create(null), this.records);
    let count = 0;
    for (const { id, before, after } of changes) {
      if (JSON.stringify(records[id]) !== JSON.stringify(after) || (before?.path && this.claimedElsewhere(id, before.path))) continue;
      if (before) records[id] = before;
      else delete records[id];
      count++;
    }
    if (count) this.save(records);
    return count;
  }

  /** The same calendar entry can be moved to another day and held again. */
  protected rescheduled(event: Meeting, record: Decision | undefined): boolean {
    return !!record?.decided && record.path !== undefined && localDay(new Date(record.decided)) !== event.dateStr;
  }

  // Migrate only an exact old occurrence; rescheduled meetings keep canonical
  // identity. A source refresh never turns a new suggestion into a decision.
  protected updateTimes(events: readonly Meeting[]): void {
    let updated: Record<string, Decision> | undefined;
    for (const event of events) {
      if (event.archived) continue;
      const old = !this.records[event.id] && event.legacyId && this.records[event.legacyId] ? event.legacyId : event.id;
      const record = this.records[old];
      if (!record || (old === event.id && record.start === event.startMs && record.end === event.endMs && record.day === event.dateStr)) continue;
      if (!updated) updated = Object.assign(Object.create(null), this.records) as Record<string, Decision>;
      if (old !== event.id) delete updated[old];
      updated[event.id] = stamp(event, record);
    }
    if (!updated) return;
    try { this.save(updated); }
    catch { new Notice("日程已变化，但未能保存新的关联时间。请检查本机存储空间。"); }
  }

  binding(event: Meeting): { key: string; scope: "once" | "series" } | undefined {
    const first = this.records[event.id]?.project;
    if (first) return { key: first, scope: "once" };
    const group = event.seriesId && this.series[event.seriesId];
    if (group) return { key: group, scope: "series" };
  }

  assign(event: Meeting, key: string | undefined, scope: "once" | "series", engine: VaultIndexEngine): void {
    if (event.isHoliday || event.allDay || event.archived || (key !== undefined && !engine.getCompany(key))) throw new Error("项目或日程已变化，请重新选择。");
    const record = this.records[event.id];
    const linked = record?.path && engine.getNote(record.path)?.companyKey;
    if (key && linked && linked !== key) throw new Error("已确认纪要属于其他项目，请先解除纪要关联。");
    if (scope === "once") {
      this.change(event, { project: key, key: key ?? record?.key });
      return;
    }
    if (!event.seriesId) throw new Error("不是可识别的系列日程，不能批量关联。");
    const series: Record<string, string> = Object.assign(Object.create(null), this.series);
    if (key) series[event.seriesId] = key;
    else delete series[event.seriesId];
    this.change(event, { project: undefined, key: key ?? record?.key }, series);
  }

  remember(event: Meeting, key: string): void {
    const record = this.records[event.id];
    if (record?.action && (event.dateOnly || record.start === event.startMs)) return;
    this.change(event, { key, action: true });
  }

  attachCreated(event: Meeting, key: string, path: string): void {
    const record = this.records[event.id];
    const current = this.rescheduled(event, record) ? undefined : record?.path;
    if (!validPath(path) || !this.app.vault.getFileByPath(path) || (current && current !== path) || this.claimedElsewhere(event.id, path)) {
      throw new Error("会议或纪要已变化，请从简报重新关联。");
    }
    this.change(event, { key, path, decided: event.startMs, recheck: undefined });
  }

  sameOccurrence(event: Meeting, id: string): boolean {
    return event.id === id || event.legacyId === id || this.legacy.get(id) === event.id;
  }

  idForPath(path: string): string | undefined { return this.paths.get(path); }
  claimedElsewhere(id: string, path: string): boolean {
    const owner = this.paths.get(path);
    return !!owner && owner !== id;
  }

  protected decision(event: Meeting, path: string | null | undefined, key: string | undefined, recheck?: boolean): Partial<Decision> {
    const item = this.records[event.id];
    const project = key && item?.project && key !== item.project ? undefined : item?.project;
    return { path, project, key: key ?? item?.key ?? event.matchedCompany?.key,
      decided: path === undefined ? undefined : event.startMs, recheck: recheck || undefined };
  }

  /** For a note that goes now: takes its link off. The result links it again in the place where it turns up, unless anything was decided since. */
  release(path: string): (to: string) => void {
    const id = this.paths.get(path);
    this.movePath(path);
    const left = id !== undefined && this.records[id];
    return to => {
      if (!left || this.records[id!] !== left || !validPath(to) || this.claimedElsewhere(id!, to)) return;
      this.relocate(Object.assign(Object.create(null), this.records, { [id!]: { ...left, path: to } }) as Record<string, Decision>);
    };
  }

  movePath(oldPath: string, path?: string): boolean {
    let next: Record<string, Decision> | undefined;
    for (const [old, id] of this.paths) {
      if (old !== oldPath && !old.startsWith(`${oldPath}/`)) continue;
      const to = path && path + old.slice(oldPath.length);
      if (!next) next = Object.assign(Object.create(null), this.records) as Record<string, Decision>;
      next[id] = { ...this.records[id], path: to && validPath(to) && !this.claimedElsewhere(id, to) ? to : undefined };
    }
    if (next) this.relocate(next);
    return !!next;
  }

  private relocate(records: Record<string, Decision>): void {
    try { this.save(records); }
    catch {
      // A deleted file must never resolve to an unrelated replacement in this session.
      this.records = records;
      this.index();
      new Notice("未能保存会议关联路径，请重新核对。");
    }
  }

  private historical(id: string, engine: VaultIndexEngine, now: number): Meeting | undefined {
    const item = this.records[id];
    if (!item || (item.path === null && !item.project && !item.action)) return;
    const dateOnly = !item.start && !item.end && !!item.path;
    const startMs = dateOnly ? new Date(`${item.day}T00:00:00`).getTime() : item.start;
    const endMs = dateOnly ? startMs : item.end;
    if (!startMs || !endMs || endMs > now || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)) return;
    const note = item.path ? engine.getNote(item.path) : undefined;
    const key = note?.companyKey || item.project || item.key;
    const project = key ? engine.getCompany(key) : undefined;
    const start = new Date(startMs), end = new Date(endMs);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return;
    const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const dateStr = localDay(start), startTime = hhmm(start), endTime = hhmm(end);
    return { id, archived: true, legacyId: item.legacy, seriesId: item.series,
      summary: note?.title || (project ? `${project.name} · 历史会议` : "历史会议"),
      dateStr, dateOnly, startTime: dateOnly ? "" : startTime, endTime: dateOnly ? "" : endTime, startMs, endMs,
      startLocal: `${dateStr} ${startTime}:00`, endLocal: `${localDay(end)} ${endTime}:00`,
      calendarName: "", location: "", notes: "", calendarColor: "", meetingUrl: "", isPast: true,
      allDay: false, isHoliday: false, isToday: false, isWorkMeeting: true, matchedCompany: project ?? null,
      review: item.path ? { state: "linked", path: item.path, candidates: [] }
        : { state: item.path === null ? "skipped" : "pending", candidates: [] } };
  }

  resolve(id: string, live: readonly Meeting[], engine: VaultIndexEngine): Meeting | undefined {
    const canonical = this.legacy.get(id) ?? id;
    return live.find(e => e.id === canonical || e.legacyId === id) ?? this.historical(canonical, engine, Date.now());
  }

  forProject(key: string, live: readonly Meeting[], engine: VaultIndexEngine): Meeting[] {
    const result: Meeting[] = [];
    const active = new Set<string>();
    for (const event of live) {
      active.add(event.id);
      if (event.matchedCompany?.key === key) result.push(event);
    }
    const now = Date.now();
    for (const id in this.records) {
      if (active.has(id)) continue;
      const record = this.records[id];
      if (!record.path && record.project !== key && record.key !== key) continue;
      const event = this.historical(id, engine, now);
      if (event?.matchedCompany?.key === key) result.push(event);
    }
    return result;
  }
}
