import type * as ChildProcess from "child_process";
import type * as OS from "os";
import type * as Path from "path";
import { CALENDAR_PRIVACY, macCalendar } from "./runtime";
import { calendarLocal, matchCompanyFromTitle, safeMeetingUrl } from "./calendarSnapshot";
import type { VaultIndexEngine } from "./indexEngine";
import type { CompanyEntity } from "./types";
import type { MeetingReview } from "./meetingArchive";

export interface CalendarEventItem {
  id: string;
  legacyId?: string;
  seriesId?: string;
  archived?: boolean;
  dateOnly?: boolean; // earlier confirmed local links did not store meeting times
  summary: string;
  startLocal: string; // "YYYY-MM-DD HH:MM:SS"
  endLocal: string;
  dateStr: string; // "YYYY-MM-DD"
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM"
  startMs: number;
  endMs: number;
  allDay: boolean;
  calendarName: string;
  calendarColor: string;
  location: string;
  meetingUrl: string;
  notes: string;
  isPast: boolean;
  isToday: boolean;
  isHoliday: boolean;
  isWorkMeeting?: boolean;
  matchedCompany: CompanyEntity | null;
  review: MeetingReview | null;
}

export interface CalendarFetchResult {
  events: CalendarEventItem[];
  error: string | null;
  fetchedAt: number;
}

const HOLIDAY_CAL_RE = /holiday|birthday|节假日|农历|法定|纪念日/i;
const PERSONAL_NOISE_RE = /^(行程信息|flight|航班|酒店|checkin|check-in|火车|高铁)$/i;
// Consume the whole candidate before validating it, including an unsafe HTTP
// wrapper that might contain an embedded HTTPS meeting link in its query.
const URL_RE = /https?:\/\/[^\s<>)"']+/gi;
const APPLE_EPOCH = 978307200;

export interface MacEventSource {
  event_id: number;
  occurrence: number;
  calendar_id?: number;
  uuid?: string | null;
  unique_identifier?: string | null;
  has_recurrences?: number | null;
  orig_item_id?: number | null;
  orig_date?: number | null;
  parent_uuid?: string | null;
  parent_unique_identifier?: string | null;
}

interface RawSqlRow extends MacEventSource {
  summary: string | null;
  actual_start: number;
  actual_end: number | null;
  all_day: number | null;
  calendar_name: string | null;
  calendar_color: string | null;
  location: string | null;
  description: string | null;
}

type EventIdentity = Pick<CalendarEventItem, "id" | "legacyId" | "seriesId">;

function sourceId(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return;
  const value = raw.trim();
  if (!value || /^(?:[0-]+|null|undefined)$/i.test(value)) return;
  return value;
}

async function opaque(source: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const bytes = new Uint8Array(hash, 0, 16);
  return btoa(String.fromCharCode(...bytes)).slice(0, 22).replace(/\+/g, "-").replace(/\//g, "_");
}

/** Only the opaque result may leave this device. An exception belongs to its
 * original record and original slot, never its replacement UUID or new time. */
export async function macEventIdentity(row: MacEventSource): Promise<EventIdentity> {
  const legacyId = `${row.event_id}:${row.occurrence}`;
  const calendar = row.calendar_id;
  if (!calendar || !Number.isSafeInteger(calendar) || calendar < 0 || !globalThis.crypto?.subtle) return { id: legacyId };
  const parent = row.orig_item_id;
  if (parent) {
    if (!Number.isSafeInteger(parent) || parent < 0 || parent === row.event_id || !row.orig_date) return { id: legacyId };
  } else if (row.orig_date || (row.has_recurrences !== 0 && row.has_recurrences !== 1)) return { id: legacyId };

  const uuid = sourceId(parent ? row.parent_uuid : row.uuid);
  const record = uuid ?? sourceId(parent ? row.parent_unique_identifier : row.unique_identifier);
  if (!record) return { id: legacyId };
  const root = `mac1:${calendar}:${uuid ? "uuid" : "uid"}:${record}`;
  const recurring = !!parent || row.has_recurrences === 1;
  const slot = parent ? row.orig_date : row.occurrence;
  if (recurring && !Number.isFinite(slot)) return { id: legacyId };
  const key = await opaque(root);
  if (!recurring) return { id: `m1:${key}`, legacyId };
  const occurrence = await opaque(`slot1:${key}:${slot}`);
  return { id: `r1:${key}:${occurrence}`, seriesId: `s1:${key}`, legacyId };
}

function extractMeetingUrl(location: string, description: string): string {
  for (const text of [location, description]) {
    for (const match of text.matchAll(URL_RE)) {
      const url = safeMeetingUrl(match[0]);
      if (url) return url;
    }
  }
  return "";
}

function isWorkMeeting(summary: string, calendar: string, url: string, project: CompanyEntity | null): boolean {
  return !PERSONAL_NOISE_RE.test(summary) && (Boolean(url) || Boolean(project) || calendar === "日历" ||
    /路演|交流|拜访|访谈|会议|投资|项目|基金|lp|ic|pb|复盘/i.test(summary));
}

/** Revisit unmatched titles too: deleting or renaming a tied alias can turn
 * an ambiguous result into a unique one, even if no new alias matches. */
export function relinkMacEvents(events: CalendarEventItem[], engine: VaultIndexEngine, changed?: ReadonlySet<string>): boolean {
  const companies = engine.getAllCompanies();
  const candidates: CompanyEntity[] = [];
  if (changed && changed.size === 1) for (const key of changed) {
    const company = engine.getCompany(key);
    if (company) candidates.push(company);
  }
  let changedSnapshot = false;
  for (const event of events) {
    if (event.isHoliday || event.archived) continue;
    const old = event.matchedCompany?.key;
    if (changed && changed.size <= 1 && old && !changed.has(old) && !matchCompanyFromTitle(event.summary, candidates)) continue;
    event.matchedCompany = matchCompanyFromTitle(event.summary, companies);
    if (event.matchedCompany?.key === old) continue;
    event.isWorkMeeting = !event.allDay && isWorkMeeting(event.summary, event.calendarName, event.meetingUrl, event.matchedCompany);
    event.review = event.isPast && event.isWorkMeeting ? { state: "pending", candidates: [] } : null;
    changedSnapshot = true;
  }
  return changedSnapshot;
}

function calendarSql(daysBack: number, daysForward: number, identity: boolean, actual: boolean): string {
  const start = actual ? "coalesce(oc.occurrence_start_date, oc.occurrence_date)" : "oc.occurrence_date";
  // Cache rows can repeat for each day of a multi-day event. Bound distinct
  // occurrences by the displayed start, not an exception's original slot.
  return `
SELECT DISTINCT
  oc.event_id AS event_id,
  oc.occurrence_date AS occurrence,
  ${identity ? `oc.calendar_id AS calendar_id,
  ci.UUID AS uuid, ci.unique_identifier AS unique_identifier,
  ci.orig_item_id AS orig_item_id, ci.orig_date AS orig_date,
  CASE WHEN ci.has_recurrences = 1 THEN 1
    WHEN coalesce(ci.has_recurrences, 0) = 0
      AND (ci.recurrence_set IN (0, '0') OR coalesce(length(ci.recurrence_set), 0) = 0) THEN 0
  END AS has_recurrences,
  parent.UUID AS parent_uuid, parent.unique_identifier AS parent_unique_identifier,` : ""}
  ci.summary AS summary,
  ${start} AS actual_start,
  oc.occurrence_end_date AS actual_end,
  ci.all_day AS all_day,
  cal.title AS calendar_name,
  cal.color AS calendar_color,
  l.title AS location,
  substr(coalesce(ci.description, ''), 1, 20000) AS description
FROM OccurrenceCache oc
JOIN CalendarItem ci ON oc.event_id = ci.ROWID
JOIN Calendar cal ON oc.calendar_id = cal.ROWID
${identity ? "LEFT JOIN CalendarItem parent ON ci.orig_item_id = parent.ROWID AND parent.calendar_id = oc.calendar_id" : ""}
LEFT JOIN Location l ON ci.location_id = l.ROWID
WHERE ${start} >= strftime('%s', 'now') - ${APPLE_EPOCH} - ${daysBack * 86400}
  AND ${start} <= strftime('%s', 'now') - ${APPLE_EPOCH} + ${daysForward * 86400}
ORDER BY actual_start, oc.event_id
LIMIT 600;`;
}

/** The store repeats an occurrence for every day it touches. Its first day carries the identity. */
function mergeDays(rows: RawSqlRow[]): RawSqlRow[] {
  const first = new Map<string, RawSqlRow>();
  for (const row of rows) {
    const id = row.has_recurrences === 0 && !row.orig_item_id ? `${row.event_id}` : `${row.event_id}:${row.actual_start}`;
    const kept = first.get(id);
    if (!kept || row.occurrence < kept.occurrence) first.set(id, row);
  }
  return Array.from(first.values());
}

export async function fetchMacCalendarEvents(
  engine: VaultIndexEngine,
  daysBack = 7,
  daysForward = 14
): Promise<CalendarFetchResult> {
  if (!macCalendar) return { events: [], error: "此设备不能直接读取 Mac 日历。", fetchedAt: 0 };
  const { execFile }: typeof ChildProcess = require("child_process");
  const os: typeof OS = require("os");
  const path: typeof Path = require("path");
  const dbPath = path.join(
    os.homedir(),
    "Library",
    "Group Containers",
    "group.com.apple.calendar",
    "Calendar.sqlitedb"
  );

  const stdout = await new Promise<string | undefined>(resolve => {
    const read = (identity: boolean, actual: boolean): void => {
      const sql = calendarSql(daysBack, daysForward, identity, actual);
      execFile("/usr/bin/sqlite3", ["-readonly", "-json", dbPath, sql],
        { timeout: 5000, maxBuffer: 64 * 1024 * 1024 }, (err, output, stderr) => {
          if (!err) return resolve(output);
          // Old stores may lack one or both groups of optional columns. Never
          // retry access failures or surface database contents and paths.
          if (actual && /no such column: oc\.occurrence_start_date/i.test(stderr)) return read(identity, false);
          if (identity && /no such column: (?:ci|parent)\.(?:UUID|unique_identifier|orig_item_id|orig_date|has_recurrences|recurrence_set|calendar_id)\b/i.test(stderr)) {
            return read(false, actual);
          }
          resolve(undefined);
        });
    };
    read(true, true);
  });
  if (stdout === undefined) return {
    events: [], fetchedAt: Date.now(),
    error: `未能读取 Mac 日历。请在${CALENDAR_PRIVACY}中允许 Obsidian，然后重新打开它。不授权也可继续使用工作台。`,
  };

  let rows: RawSqlRow[];
  try {
    rows = stdout.trim() ? JSON.parse(stdout) : [];
    if (!Array.isArray(rows)) throw new Error("Invalid calendar response");
    rows = mergeDays(rows);
  } catch {
    return { events: [], error: "日历数据不完整，请稍后重试。", fetchedAt: 0 };
  }

  const identities = await Promise.all(rows.map(macEventIdentity));
  // A reused identifier cannot establish continuity between distinct records.
  // Downgrade both sides, not just the second row encountered in a refresh.
  const owners = new Map<string, number>();
  const exceptions = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const { id, legacyId, seriesId } = identities[i];
    if (!legacyId) continue;
    const root = seriesId ?? id;
    const owner = rows[i].orig_item_id || rows[i].event_id;
    const prior = owners.get(root);
    owners.set(root, prior !== undefined && (owner !== prior || !seriesId) ? 0 : owner);
    if (rows[i].orig_item_id) exceptions.add(id);
  }

  const nowMs = Date.now();
  const todayStr = calendarLocal(new Date(nowMs)).slice(0, 10);
  const companies = engine.getAllCompanies();
  const seen = new Set<string>();
  const events: CalendarEventItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let identity = identities[i];
    if (identity.legacyId && owners.get(identity.seriesId ?? identity.id) === 0) {
      identity = { id: identity.legacyId };
    } else if (!r.orig_item_id && exceptions.has(identity.id)) continue;
    const summary = (r.summary || "").trim();
    if (!summary || seen.has(identity.id) || !Number.isFinite(r.actual_start)) continue;
    seen.add(identity.id);

    const startMs = Math.round((r.actual_start + APPLE_EPOCH) * 1000);
    const endMs = r.actual_end == null ? startMs : Math.max(startMs, Math.round((r.actual_end + APPLE_EPOCH) * 1000)); // some invitations end before they begin
    const startLocal = calendarLocal(new Date(startMs));
    const endLocal = calendarLocal(new Date(endMs));
    const dateStr = startLocal.slice(0, 10);
    const allDay = Number(r.all_day) === 1;
    const calendarName = (r.calendar_name || "").trim();
    const calendarColor = (r.calendar_color || "#f59e0b").slice(0, 7);
    const location = (r.location || "").trim();
    const text = (r.description || "").trim(); // a forwarded thread has the link at its end
    const meetingUrl = extractMeetingUrl(location, text);
    const isHoliday = HOLIDAY_CAL_RE.test(calendarName);
    const isPast = endMs <= nowMs;
    const matchedCompany = isHoliday ? null : matchCompanyFromTitle(summary, companies);
    const work = !isHoliday && !allDay && isWorkMeeting(summary, calendarName, meetingUrl, matchedCompany);

    events.push({
      ...identity, summary, startLocal, endLocal, dateStr,
      startTime: startLocal.slice(11, 16), endTime: endLocal.slice(11, 16),
      startMs, endMs, allDay, calendarName, calendarColor, location, meetingUrl, notes: text.slice(0, 500),
      isPast, isToday: dateStr === todayStr, isHoliday, isWorkMeeting: work, matchedCompany,
      review: isPast && work ? { state: "pending", candidates: [] } : null,
    });
  }
  return { events, error: null, fetchedAt: nowMs };
}
