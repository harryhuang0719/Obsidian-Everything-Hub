import type * as ChildProcess from "child_process";
import type * as OS from "os";
import type * as Path from "path";
import { macCalendar } from "./runtime";
import { VaultIndexEngine } from "./indexEngine";
import { CompanyEntity } from "./types";
import type { MeetingReview } from "./meetingArchive";

export interface CalendarEventItem {
  id: string;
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
const URL_RE = /(https?:\/\/[^\s<>)"']+)/i;

interface RawSqlRow {
  event_id: number;
  occurrence: number;
  summary: string | null;
  start_local: string | null;
  end_local: string | null;
  all_day: number | null;
  calendar_name: string | null;
  calendar_color: string | null;
  location: string | null;
  description: string | null;
}

function getTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function extractMeetingUrl(location: string, description: string): string {
  const m1 = location.match(URL_RE);
  if (m1) return m1[1];
  const m2 = description.match(URL_RE);
  if (m2) return m2[1];
  return "";
}

function matchCompanyFromTitle(
  summary: string,
  companies: readonly CompanyEntity[]
): CompanyEntity | null {
  if (!summary || summary.length < 2) return null;
  const low = summary.toLowerCase();

  let best: CompanyEntity | null = null;
  let bestLen = 0;

  for (const c of companies) {
    for (let i = -1; i < c.aliases.length; i++) {
      const clean = (i === -1 ? c.name : c.aliases[i]).trim();
      if (clean.length < 2) continue;
      // Avoid noisy 2-char English false positives like "AI", "EV", "BP"
      if (/^[a-z0-9]{1,2}$/i.test(clean)) continue;
      if (low.includes(clean.toLowerCase()) && clean.length > bestLen) {
        best = c;
        bestLen = clean.length;
      }
    }
  }
  return best;
}

function isWorkMeeting(summary: string, calendar: string, url: string, project: CompanyEntity | null): boolean {
  return !PERSONAL_NOISE_RE.test(summary) && (Boolean(url) || Boolean(project) || calendar === "日历" ||
    /路演|交流|拜访|访谈|会议|投资|项目|基金|lp|ic|pb|复盘/i.test(summary));
}

/** A note edit can change a match, not the calendar itself. A small changed set
 * rules out most occurrences before running the longest-alias match again. */
export function relinkMacEvents(events: CalendarEventItem[], engine: VaultIndexEngine, changed?: ReadonlySet<string>): boolean {
  const companies = engine.getAllCompanies();
  const candidates: CompanyEntity[] = [];
  if (changed) for (const key of changed) {
    const company = engine.getCompany(key);
    if (company) candidates.push(company);
  }
  let changedSnapshot = false;
  for (const event of events) {
    if (event.isHoliday) continue;
    const old = event.matchedCompany?.key;
    if (changed && !(old && changed.has(old)) && !matchCompanyFromTitle(event.summary, candidates)) continue;
    event.matchedCompany = matchCompanyFromTitle(event.summary, companies);
    if (event.matchedCompany?.key === old) continue;
    event.isWorkMeeting = !event.allDay && isWorkMeeting(event.summary, event.calendarName, event.meetingUrl, event.matchedCompany);
    event.review = event.isPast && event.isWorkMeeting ? { state: "pending", candidates: [] } : null;
    changedSnapshot = true;
  }
  return changedSnapshot;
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

  const sql = `
SELECT
  oc.event_id AS event_id,
  oc.occurrence_date AS occurrence,
  ci.summary AS summary,
  datetime(oc.occurrence_date + 978307200, 'unixepoch', 'localtime') AS start_local,
  datetime(oc.occurrence_end_date + 978307200, 'unixepoch', 'localtime') AS end_local,
  ci.all_day AS all_day,
  cal.title AS calendar_name,
  cal.color AS calendar_color,
  l.title AS location,
  substr(coalesce(ci.description, ''), 1, 500) AS description
FROM OccurrenceCache oc
JOIN CalendarItem ci ON oc.event_id = ci.ROWID
JOIN Calendar cal ON oc.calendar_id = cal.ROWID
LEFT JOIN Location l ON ci.location_id = l.ROWID
WHERE oc.occurrence_date >= strftime('%s', 'now', '-${daysBack} days') - 978307200
  AND oc.occurrence_date <= strftime('%s', 'now', '+${daysForward} days') - 978307200
ORDER BY oc.occurrence_date ASC
LIMIT 160;
`;

  return new Promise((resolve) => {
    execFile(
      "/usr/bin/sqlite3",
      ["-readonly", "-json", dbPath, sql],
      { timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = stderr?.trim() || err.message || "无法读取 macOS 日历数据库";
          resolve({
            events: [],
            error: `未能读取 Mac 日历（${msg}）。如提示权限受限，请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中勾选 Obsidian。`,
            fetchedAt: Date.now(),
          });
          return;
        }

        let rows: RawSqlRow[] = [];
        try {
          const text = stdout.trim();
          rows = text ? (JSON.parse(text) as RawSqlRow[]) : [];
          if (!Array.isArray(rows)) throw new Error("Invalid calendar response");
        } catch {
          resolve({ events: [], error: "日历数据不完整，请稍后重试。", fetchedAt: 0 });
          return;
        }

        const nowMs = Date.now();
        const todayStr = getTodayStr();
        const companies = engine.getAllCompanies();
        const seen = new Set<string>();
        const events: CalendarEventItem[] = [];

        for (const r of rows) {
          const summary = (r.summary || "").trim();
          const startLocal = (r.start_local || "").trim();
          const endLocal = (r.end_local || startLocal).trim();
          if (!summary || !startLocal) continue;

          const dedupKey = `${r.event_id}:${r.occurrence}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);

          const dateStr = startLocal.slice(0, 10);
          const startTime = startLocal.slice(11, 16);
          const endTime = endLocal.slice(11, 16);
          const startMs = Date.parse(startLocal.replace(" ", "T"));
          const endMs = Date.parse(endLocal.replace(" ", "T")) || startMs;
          const allDay = Number(r.all_day) === 1;
          const calendarName = (r.calendar_name || "").trim();
          const calendarColor = (r.calendar_color || "#f59e0b").slice(0, 7);
          const location = (r.location || "").trim();
          const notes = (r.description || "").trim();
          const meetingUrl = extractMeetingUrl(location, notes);
          const isHoliday = HOLIDAY_CAL_RE.test(calendarName);
          const isPast = endMs < nowMs;
          const isToday = dateStr === todayStr;

          const matchedCompany = isHoliday ? null : matchCompanyFromTitle(summary, companies);

          const looksLikeWorkMeeting = !isHoliday && !allDay && isWorkMeeting(summary, calendarName, meetingUrl, matchedCompany);

          events.push({
            id: dedupKey,
            summary,
            startLocal,
            endLocal,
            dateStr,
            startTime,
            endTime,
            startMs,
            endMs,
            allDay,
            calendarName,
            calendarColor,
            location,
            meetingUrl,
            notes,
            isPast,
            isToday,
            isHoliday,
            isWorkMeeting: looksLikeWorkMeeting,
            matchedCompany,
            review: isPast && looksLikeWorkMeeting ? { state: "pending", candidates: [] } : null,
          });
        }

        resolve({ events, error: null, fetchedAt: Date.now() });
      }
    );
  });
}
