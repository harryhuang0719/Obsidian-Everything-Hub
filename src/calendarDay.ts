import type { CalendarEventItem } from "./calendarService";
import type { DayPlan } from "./dayPlan";
import type { ActionEntry } from "./workday";
import { localDay } from "./ui";
import { nextDay } from "./workflow";

export type AgendaScope = "all" | "week" | "upcoming" | "pending" | "unbound" | "actions";
interface Timing { start: number; end: number; conflict: boolean }
export type AgendaItem = Timing & ({ event: CalendarEventItem } | { task: ActionEntry });
export interface FreeSlot { start: string; end: string }
const HALF_HOUR = 30 * 60_000;

export function hourMinute(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function missingProject(e: CalendarEventItem): boolean {
  return !!e.isWorkMeeting && !e.archived && !e.allDay && !e.isHoliday && !e.matchedCompany && e.review?.state !== "skipped";
}

/** Use the local civil day's bounds, including on DST changes. A meeting ending
 * at midnight is not repeated the next day. Never guess a time for a date-only task. */
export function daySchedule(day: string, events: readonly CalendarEventItem[], tasks: readonly ActionEntry[], plan: DayPlan, now: number) {
  const from = new Date(`${day}T00:00:00`).getTime();
  const end = new Date(`${nextDay(day)}T00:00:00`).getTime();
  const lines: AgendaItem[] = [], untimed: ActionEntry[] = [];
  let meetings = 0, actionCount = 0, blocked = false;
  for (const event of events) {
    if (event.archived || event.startMs >= end || (event.startMs < from && event.endMs <= from)) continue;
    const start = Math.max(event.startMs, from);
    if (event.allDay && !event.isHoliday) blocked = true;
    lines.push({ event, start, end: Math.min(end, Math.max(start + 1, event.endMs)), conflict: false });
    meetings++;
  }
  for (const entry of tasks) {
    if (entry.action.completedAt || entry.action.due !== day) continue;
    actionCount++;
    const slot = plan.time(entry.key, entry.action);
    if (!slot) { untimed.push(entry); continue; }
    const start = new Date(`${day}T${slot}:00`).getTime();
    if (!Number.isFinite(start) || hourMinute(start) !== slot) { untimed.push(entry); continue; }
    lines.push({ task: entry, start, end: start + HALF_HOUR, conflict: false });
  }
  lines.sort((a, b) => a.start - b.start || a.end - b.end);
  let furthest: AgendaItem | undefined;
  for (const row of lines) {
    if ("event" in row && (row.event.allDay || row.event.isHoliday)) continue;
    if (furthest && furthest.end > row.start) row.conflict = furthest.conflict = true;
    if (!furthest || furthest.end < row.end) furthest = row;
  }
  const free: FreeSlot[] = [];
  if (!blocked && now < end) {
    const stop = new Date(`${day}T18:00:00`).getTime();
    let at = Math.max(now, new Date(`${day}T09:00:00`).getTime());
    const gap = (until: number) => {
      const start = Math.ceil(at / 900_000) * 900_000;
      if (until - start >= HALF_HOUR) free.push({ start: hourMinute(start), end: hourMinute(until) });
    };
    for (const line of lines) {
      if (line.start >= stop) break;
      if (line.end <= at || ("event" in line && (line.event.allDay || line.event.isHoliday))) continue;
      gap(line.start);
      at = line.end;
    }
    gap(stop);
  }
  return { lines, untimed, meetings, actionCount, free, blocked, isPast: day < localDay(new Date(now)),
    conflicts: lines.filter(line => line.conflict).length };
}
