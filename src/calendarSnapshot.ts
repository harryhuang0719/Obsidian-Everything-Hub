import type { CalendarEventItem, CalendarFetchResult } from "./calendarService";
import type { VaultIndexEngine } from "./indexEngine";
import type { CompanyEntity } from "./types";

const DAY = 86_400_000;
const MAX_EVENTS = 160;
const MAX_TITLE = 180;
const MAX_URL = 2048;
const MAX_JSON = 640 * 1024;

// Timed occurrences are instants. All-day occurrences are floating calendar
// dates with an exclusive end, never instants in the publishing Mac's zone.
interface Occurrence {
  id: string;
  summary: string;
  start: number | string;
  end: number | string;
  isHoliday: boolean;
  isWorkMeeting: boolean;
  projectKey?: string;
  meetingUrl?: string;
}

const FIELDS = ["id", "summary", "start", "end", "isHoliday", "isWorkMeeting", "projectKey", "meetingUrl"];

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("日历快照无效，请在 Mac 上重新刷新日历。");
}

// Match the entire ASCII authority, not substrings in the URL or arbitrary
// pages on providers that also host documents, redirects or shared files.
export function safeMeetingUrl(raw: string): string {
  if (typeof raw !== "string" || raw.length > MAX_URL || /[^\x21-\x7e]|[\\<>"`]|%(?![\da-f]{2})/i.test(raw)) return "";
  const match = /^https:\/\/([a-z\d.-]+)(?::443)?(\/[^?#]*)(?:[?#].*)?$/i.exec(raw);
  if (!match) return "";
  const host = match[1].toLowerCase();
  const path = match[2];
  if (host.length > 253 || !host.split(".").every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return "";
  if (/\/(?:\.|%2e){1,2}(?:\/|$)|%2f|%5c/i.test(path) || /[?&](?:redirect(?:_uri)?|returnurl|continue|next|url)=/i.test(raw)) return "";

  let join = false;
  if (/(^|\.)zoom\.(us|com|com\.cn)$/i.test(host)) {
    join = /^\/(?:j|w|s|my|wc\/join|wc)\/[\w.-]+(?:\/join)?\/?$/i.test(path);
  } else if (/^teams\.(?:microsoft\.com|live\.com|cloud\.microsoft|microsoft\.us|microsoftonline\.cn)$/.test(host)) {
    join = /^\/(?:l\/meetup-join|meet)\/[^/]/i.test(path);
  } else if (/(^|\.)(?:meeting\.tencent\.com|voovmeeting\.com)$/.test(host)) {
    join = /^\/(?:dm|s|p|join)\/[\w-]+\/?$/i.test(path) || (path === "/join" && raw.includes("?"));
  } else if (/^vc\.(?:feishu\.cn|larksuite\.com)$/.test(host)) {
    join = /^\/j\/[\w-]+\/?$/i.test(path);
  } else if (/^applink\.(?:feishu\.cn|larksuite\.com)$/.test(host)) {
    join = path === "/client/videochat/open" && raw.includes("?");
  } else if (host === "meet.google.com") {
    join = /^\/(?:lookup\/)?[\w-]+\/?$/i.test(path);
  } else if (/(^|\.)webex\.com$/.test(host)) {
    join = /^\/(?:[\w.-]+\/)?(?:meet|join)\/[^/]/i.test(path) ||
      (/^\/[\w.-]+\/j\.php$/i.test(path) && /[?&]MTID=\w/i.test(raw));
  }
  return join ? raw : "";
}

function plainTitle(value: string): string {
  // Only the first line is a title. Discard embeds, paths and links before
  // truncating so a long invite cannot leave a partial join token behind.
  const title = value.slice(0, 2048).split(/[\r\n\u2028\u2029]/, 1)[0]
    .replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/!?\[\[.*?(?:\]\]|$)|!?\[[^\]]*\]\([^)]*(?:\)|$)|<[^>]*(?:>|$)/g, " ")
    .replace(/(?:[a-z][\w+.-]{0,31}:\/\/|https?:|mailto:|tel:|data:|javascript:|www\.|[a-z]:\\|\\\\|~?\/)\S*/gi, " ")
    .replace(/(?:^|\s)\S*(?:@|\.[a-z]{2,})\S*/gi, " ")
    .replace(/[<>\[\]`*_~\\]/g, " ").replace(/^\s*(?:#+|[-+])\s+/, "").replace(/\s+/g, " ").trim();
  return title.slice(0, MAX_TITLE).replace(/[\ud800-\udbff]$/, "").trimEnd() || "日程";
}

// The index replaces an entity when its metadata changes. Normalize each name
// once per entity, not for every meeting on every calendar refresh.
interface ProjectName { text: string; size: number }
const projectNames = new WeakMap<CompanyEntity, ProjectName[]>();
const HAN = /\p{Script=Han}/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s_.·•–—-]+/g, " ").trim();
}

function namesOf(company: CompanyEntity): ProjectName[] {
  const cached = projectNames.get(company);
  if (cached) return cached;
  const names: ProjectName[] = [];
  for (const raw of [company.name, ...company.aliases]) {
    const text = normalized(raw);
    const letters = text.replace(/[^\p{L}\p{N}]/gu, "");
    const size = [...letters].length;
    if (!/\p{L}/u.test(letters) || (size < 3 && !/^\p{Script=Han}{2}$/u.test(letters))) continue;
    names.push({ text, size });
  }
  projectNames.set(company, names);
  return names;
}

function insideWord(edge: string, neighbor: string, size: number): boolean {
  // Short Chinese aliases need delimiters. Longer names can be adjacent to
  // Chinese prose, but ABC must never match the middle of a Latin word.
  return !!neighbor && WORD.test(neighbor) && (size === 2 || (!HAN.test(edge) && !HAN.test(neighbor)));
}

/** Title evidence is only an inference. Equal best matches never pick a project by index order. */
export function matchCompanyFromTitle(summary: string, companies: readonly CompanyEntity[]): CompanyEntity | null {
  if (!summary || !companies.length) return null;
  const title = normalized(plainTitle(summary));
  let best: CompanyEntity | null = null;
  let score = 0;
  for (const company of companies) {
    for (const { text, size } of namesOf(company)) {
      if (size < score) continue;
      for (let i = title.indexOf(text); i >= 0; i = title.indexOf(text, i + 1)) {
        if (insideWord(text[0], title[i - 1], size) ||
            insideWord(text[text.length - 1], title[i + text.length], size)) continue;
        if (size > score) {
          best = company;
          score = size;
        } else if (best?.key !== company.key) best = null;
        break;
      }
    }
  }
  return best;
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^[\w:-][\w.:-]{0,95}$/.test(id) && !(id in Object.prototype);
}

// Keep v1's strict field list and ID alphabet. Mac IDs contain one 128-bit
// digest, or the series and slot digests. Only a numeric v1 alias may follow.
const MAC_ID = /^(m1:[\w-]{22}|r1:([\w-]{22}):[\w-]{22})(?:\.([1-9]\d{0,15}:-?\d{1,12}(?:\.\d{1,9})?))?$/;

function claimId(seen: Set<string>, id: string, legacyId?: string): void {
  check(!seen.has(id));
  seen.add(id);
  if (legacyId) {
    check(!seen.has(legacyId));
    seen.add(legacyId);
  }
}

function wireId(event: CalendarEventItem, seen: Set<string>): string {
  const { id, legacyId } = event;
  check(validId(id));
  const mac = MAC_ID.exec(id);
  if (!mac) {
    claimId(seen, id);
    return id;
  }
  check(!mac[3]);
  const packed = legacyId === undefined ? id : `${id}.${legacyId}`;
  check(validId(packed) && MAC_ID.test(packed));
  claimId(seen, id, legacyId);
  return packed;
}

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= 128 && /^[\p{L}\p{N}\p{M}&+_-]+$/u.test(key);
}

function instant(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 253402300800000;
}

function two(n: number): string { return String(n).padStart(2, "0"); }

function day(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function calendarLocal(date: Date): string {
  return `${day(date)} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

function midnight(value: string): Date {
  check(/^\d{4}-\d{2}-\d{2}$/.test(value));
  const date = new Date(`${value}T00:00:00`);
  check(day(date) === value && instant(date.getTime()));
  return date;
}

function inWindow(start: number | string, anchor: number): boolean {
  if (typeof start === "number") return start >= anchor - 7 * DAY && start <= anchor + 14 * DAY;
  const diff = Date.parse(start) - Date.parse(day(new Date(anchor)));
  return diff >= -7 * DAY && diff <= 14 * DAY;
}

export function encodeCalendar(data: CalendarFetchResult): string {
  check(data.error === null && instant(data.fetchedAt) && Array.isArray(data.events));
  const events: Occurrence[] = [];
  const seen = new Set<string>();
  for (const event of data.events) {
    if (events.length === MAX_EVENTS) break;
    if (event.archived) continue;
    check(instant(event.startMs) && instant(event.endMs) && event.endMs >= event.startMs);
    check(typeof event.allDay === "boolean" && typeof event.isHoliday === "boolean");
    const start = event.allDay ? event.dateStr : event.startMs;
    if (event.allDay) midnight(event.dateStr);
    if (!inWindow(start, data.fetchedAt) || event.endMs - event.startMs > 31 * DAY) continue;
    check(typeof event.summary === "string");
    let end: string | number = event.endMs;
    if (event.allDay) {
      const until = midnight(event.endLocal.slice(0, 10));
      if (day(until) === event.dateStr) until.setDate(until.getDate() + 1);
      end = day(until);
      check(end > event.dateStr && Date.parse(end) - Date.parse(event.dateStr) <= 31 * DAY);
    }
    const work = event.isWorkMeeting;
    check(work === undefined || typeof work === "boolean");
    const entry: Occurrence = {
      id: wireId(event, seen), summary: plainTitle(event.summary), start, end,
      isHoliday: event.isHoliday,
      isWorkMeeting: !event.isHoliday && !event.allDay && (work ?? Boolean(event.review)),
    };
    const key = event.matchedCompany?.key;
    if (!event.isHoliday && validKey(key)) entry.projectKey = key;
    if (event.endMs > data.fetchedAt) {
      const url = safeMeetingUrl(event.meetingUrl);
      if (url) entry.meetingUrl = url;
    }
    events.push(entry);
  }
  return JSON.stringify({ version: 1, fetchedAt: data.fetchedAt, events });
}

export function decodeCalendar(
  raw: string, engine: Pick<VaultIndexEngine, "getCompany"> & Partial<Pick<VaultIndexEngine, "getAllCompanies">>, now = Date.now()
): CalendarFetchResult {
  check(typeof raw === "string" && raw.length <= MAX_JSON && instant(now));
  let snapshot: { version: number; fetchedAt: number; events: Occurrence[] };
  try { snapshot = JSON.parse(raw); }
  catch { throw new Error("日历快照无法解析，请等待同步完成。"); }
  check(snapshot && snapshot.version === 1 && Object.keys(snapshot).length === 3);
  const { fetchedAt, events: rows } = snapshot;
  check(instant(fetchedAt) && fetchedAt <= now + 5 * 60_000 && Array.isArray(rows) && rows.length <= MAX_EVENTS);
  const today = day(new Date(now));
  const events: CalendarEventItem[] = [];
  const seen = new Set<string>();
  let companies: readonly CompanyEntity[] | undefined;
  for (const row of rows) {
    check(row && Object.keys(row).every(key => FIELDS.includes(key)));
    const { id: packed, summary, start, end, isHoliday, isWorkMeeting, projectKey, meetingUrl } = row;
    check(validId(packed) && typeof summary === "string" && summary.length > 0 && summary.length <= MAX_TITLE);
    const mac = MAC_ID.exec(packed);
    const id = mac?.[1] ?? packed;
    claimId(seen, id, mac?.[3]);
    const allDay = typeof start === "string";
    check(typeof isHoliday === "boolean" && typeof isWorkMeeting === "boolean" && !(isWorkMeeting && (isHoliday || allDay)));
    check(projectKey === undefined || (!isHoliday && validKey(projectKey)));
    check(meetingUrl === undefined || (typeof meetingUrl === "string" && safeMeetingUrl(meetingUrl) !== ""));
    let from: Date, until: Date;
    if (allDay) {
      check(typeof end === "string" && end > start);
      from = midnight(start);
      until = midnight(end);
      // The sender's civil day can differ from UTC by one day.
      const delta = Date.parse(start) - Math.floor(fetchedAt / DAY) * DAY;
      check(delta >= -8 * DAY && delta <= 15 * DAY && Date.parse(end) - Date.parse(start) <= 31 * DAY);
    } else {
      check(instant(start) && instant(end) && end >= start && end - start <= 31 * DAY && inWindow(start, fetchedAt));
      from = new Date(start);
      until = new Date(end);
    }
    if (!inWindow(start, now)) continue;
    const startMs = from.getTime(), endMs = until.getTime();
    const startLocal = calendarLocal(from), endLocal = calendarLocal(until);
    const dateStr = startLocal.slice(0, 10);
    const isPast = endMs <= now;
    const title = plainTitle(summary);
    let matchedCompany = projectKey ? engine.getCompany(projectKey) ?? null : null;
    if (!projectKey && !isHoliday && engine.getAllCompanies) {
      matchedCompany = matchCompanyFromTitle(summary, companies ??= engine.getAllCompanies());
    }
    const event: CalendarEventItem = {
      id, summary: title, startLocal, endLocal, dateStr,
      startTime: startLocal.slice(11, 16), endTime: endLocal.slice(11, 16),
      startMs, endMs, allDay, isPast, isToday: dateStr === today, isHoliday, isWorkMeeting,
      calendarName: "", calendarColor: "", notes: "", location: "",
      meetingUrl: isPast ? "" : meetingUrl ?? "",
      matchedCompany,
      review: isPast && isWorkMeeting ? { state: "pending", candidates: [] } : null,
    };
    if (mac?.[2]) event.seriesId = `s1:${mac[2]}`;
    if (mac?.[3]) event.legacyId = mac[3];
    events.push(event);
  }
  events.sort((a, b) => a.startMs - b.startMs);
  return { events, fetchedAt, error: null };
}
