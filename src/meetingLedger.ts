import { Notice, type App } from "obsidian";
import type { CalendarEventItem } from "./calendarService";
import type { VaultIndexEngine } from "./indexEngine";
import type { MeetingReview } from "./meetingArchive";
import { availableMeetingNote, MIRROR } from "./minutesRules";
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
interface Saved { vault?: string; records: Record<string, Decision>; series: Record<string, string> }
/** Another vault on this device, and the note there. A record from before 3.3.0 has no name in it. */
export interface DecidedIn { id: string; vault?: string; path?: string }
interface Shared extends Decision { decidedIn: DecidedIn }

function validPath(path: string) {
  return !!path && /\.md$/i.test(path) && !shouldIgnorePath(path) && !/[\\:\x00-\x1f]/.test(path) &&
    !path.split("/").some(part => !part || part.startsWith("."));
}
function stamp(event: Meeting, original?: Decision): Decision {
  return { ...original, day: event.dateStr, start: event.dateOnly ? undefined : event.startMs, end: event.dateOnly ? undefined : event.endMs,
    key: event.matchedCompany?.key ?? original?.key, series: event.seriesId, legacy: original?.legacy ?? event.legacyId };
}
function usable(records: Record<string, Decision> | undefined): Record<string, Decision> {
  const kept: Record<string, Decision> = Object.create(null);
  for (const [id, item] of Object.entries(records ?? {})) {
    if (!item || !/^\d{4}-\d\d-\d\d$/.test(item.day)) continue;
    if (item.path != null && (typeof item.path !== "string" || !validPath(item.path))) continue;
    kept[id] = { ...item };
  }
  return kept;
}
/** A personal vault repeats the team's notes in one folder. This is the name of the same note on the other side. */
const counterpart = (path: string) => path.startsWith(MIRROR) ? path.slice(MIRROR.length) : MIRROR + path;
/** Minutes say more than a skip, and a skip more than a mere project choice. */
const weight = (path?: string | null) => path === undefined ? 0 : path ? 2 : 1;
/** The day that an answer was given for. */
const dayOf = (item: Decision) => item.decided ? localDay(new Date(item.decided)) : item.day;
export const settled = (path: string | null, decidedIn?: DecidedIn): MeetingReview =>
  ({ ...(path ? { state: "linked", path } : { state: "skipped" }), candidates: [], ...(decidedIn && { decidedIn }) });

/** Sparse, local evidence, never a second calendar feed. Only deliberate links,
 * project choices and committed actions create records. No invitation content.
 * The vaults of one device can read each other's records. Each writes only its own, and its own decision comes first. */
export class MeetingLedger {
  protected records: Record<string, Decision> = Object.create(null);
  private series: Record<string, string> = Object.create(null);
  protected paths = new Map<string, string>();
  private legacy = new Map<string, string>();
  private shared: Record<string, Shared> = Object.create(null);
  private sharedSeries: Record<string, { key: string; vault?: string }> = Object.create(null);
  private sharedPaths = new Map<string, string>();
  private unavailable = false;

  constructor(protected app: App) {
    try {
      const saved: Saved | undefined = app.loadLocalStorage?.(STORE);
      this.records = usable(saved?.records ?? app.loadLocalStorage?.(OLD_LINKS));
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

  /** A window hears of every value that another window of the app has written. No name at all: the storage was emptied. */
  concerns(key: string | null): boolean { return key === null || key.endsWith(`-${STORE}`); }

  /** Read again each time. Another window may have written a moment ago. */
  protected readShared(engine: VaultIndexEngine): void {
    this.shared = Object.create(null);
    this.sharedSeries = Object.create(null);
    this.sharedPaths.clear();
    const { appId } = this.app as App & { appId?: string }, end = `-${STORE}`, keys: string[] = [];
    if (!appId) return;
    try { for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)!); }
    catch { return; }
    for (const key of keys) {
      const id = key.slice(0, -end.length);
      if (!key.endsWith(end) || id === appId) continue;
      try { this.addShared(id, JSON.parse(localStorage.getItem(key)!), engine); }
      catch { /* A damaged record is a matter for its own vault. */ }
    }
  }

  private addShared(vaultId: string, saved: Saved | null, engine: VaultIndexEngine): void {
    const vault = typeof saved?.vault === "string" ? saved.vault : undefined;
    // A vault that was moved gets a new id. What it wrote under the old one is not the word of another vault.
    if (vault === this.app.vault.getName()) return;
    for (const [id, item] of Object.entries(usable(saved?.records))) {
      const known = this.shared[id], note = item.path ? engine.getNote(counterpart(item.path)) : undefined;
      if (known && weight(known.decidedIn.path ?? known.path) >= weight(item.path)) continue;
      const copy = note && availableMeetingNote(note) ? note.path : undefined;
      if (copy) this.sharedPaths.set(copy, id);
      this.shared[id] = { ...item, path: item.path ? copy && !this.claimedElsewhere(id, copy) ? copy : null : item.path,
        decidedIn: { id: vaultId, vault, path: item.path ?? undefined } };
    }
    for (const [id, key] of Object.entries(saved?.series ?? {})) if (typeof key === "string" && key) this.sharedSeries[id] ??= { key, vault };
  }

  /** The decision of another vault, if it was made for this day. A meeting that is still to come keeps its minutes when it is moved. */
  protected inOtherVault(event: Meeting): (Shared & { path: string | null }) | undefined {
    const item = this.shared[event.id];
    if (item && item.path !== undefined && !(event.isPast && this.rescheduled(event, item))) return item as Shared & { path: string | null };
  }

  /** Minutes that were written in another vault for a meeting still to come, if they are not here. Afterwards the review says it. */
  writtenElsewhere(event: Meeting): DecidedIn | undefined {
    const from = this.shared[event.id]?.decidedIn;
    if (from?.path && event.isWorkMeeting && !event.isPast && !event.review) return from;
  }

  /** The project of this meeting in another vault, if this vault has it too: someone chose it there, or linked its minutes.
   * A private entry has none. It must not become work here because of another vault. */
  sharedProject(event: Meeting, engine: VaultIndexEngine): { key: string; scope: "once" | "series"; vault?: string; chosen: boolean } | undefined {
    if (!event.isWorkMeeting) return;
    const item: Shared | undefined = this.shared[event.id], group = event.seriesId ? this.sharedSeries[event.seriesId] : undefined;
    const vault = item?.decidedIn.vault;
    const found = item?.project ? { key: item.project, scope: "once" as const, vault, chosen: true } :
      group ? { ...group, scope: "series" as const, chosen: true } :
      item?.decidedIn.path && item.key ? { key: item.key, scope: "once" as const, vault, chosen: false } : undefined;
    return found && engine.getCompany(found.key) ? found : undefined;
  }

  /** Minutes of this day in another vault that a note here could be: nobody can tell from here. If both have a project, it must be the same.
   * Asks the records, because a meeting that was handled leaves the calendar after a week. */
  protected minutesElsewhere(day: string, key: string | undefined): DecidedIn | undefined {
    const found = Object.entries(this.shared).find(([id, item]) => !item.path && item.decidedIn.path && dayOf(item) === day &&
      (!key || !item.key || item.key === key) && !(this.noteOf(id) && dayOf(this.records[id]) === this.records[id].day));
    return found?.[1].decidedIn;
  }

  /** The note that this vault has linked, if it is still there. */
  private noteOf(id: string) {
    const path = this.records[id]?.path;
    return path ? this.app.vault.getFileByPath(path) : null;
  }

  /** What counts here for a meeting that may have left the calendar. What another vault has not settled is its own affair. */
  protected record(id: string): (Decision & { decidedIn?: DecidedIn }) | undefined {
    const own = this.records[id], other = this.shared[id];
    if (other?.path === undefined) return own;
    if (own?.path !== undefined) {
      // It gives way only to minutes for the day the meeting is on now. With a note of its own that was for another day: to those that are here.
      // A skip for another day or in a batch, and a link whose note is gone: to any.
      const lapsed = dayOf(own) !== own.day;
      const minutes = this.noteOf(id) ? lapsed && other.path : (own.path || lapsed || own.recheck) && other.decidedIn.path;
      if (!minutes || dayOf(other) !== own.day) return own;
    }
    return own ? { ...own, path: other.path, project: own.project ?? other.project, decidedIn: other.decidedIn } : other;
  }

  protected get known(): Set<string> { return new Set([...Object.keys(this.records), ...Object.keys(this.shared)]); }
  protected get takenPaths(): string[] { return [...this.paths.keys(), ...this.sharedPaths.keys()]; }

  private save(records: Record<string, Decision>, series = this.series): void {
    if (this.unavailable) throw new Error("无法读取会议关联，重新加载后再试。");
    const value: Saved = { vault: this.app.vault.getName(), records, series };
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

  /** The meeting of a note, unless this vault has given that meeting another answer. */
  idForPath(path: string): string | undefined {
    const id = this.sharedPaths.get(path);
    return this.paths.get(path) ?? (id && this.record(id)?.path === path ? id : undefined);
  }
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
    const item = this.record(id), own = this.records[id];
    if (!item || (item.path === null && !own?.path && !own?.project && !own?.action)) return;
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
      review: item.path === undefined ? { state: "pending", candidates: [] } : settled(item.path, item.decidedIn) };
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
    for (const id of this.known) {
      if (active.has(id)) continue;
      const record = this.record(id);
      if (!record || (!record.path && ![record.project, record.key].some(own => own && engine.getCompany(own)?.key === key))) continue;
      const event = this.historical(id, engine, now);
      if (event?.matchedCompany?.key === key) result.push(event);
    }
    return result;
  }
}
