// Made-up meetings and notes around one fixed day, shared by the meeting tests.
const HOUR = 3600_000, DAY = 24 * HOUR;
const NOW = new Date("2026-12-20T18:00:00").getTime();
const at = text => new Date(text.replace(" ", "T")).getTime();

let serial = 0;
function meeting(summary, start, extra = {}) {
  const startMs = at(`${start}:00`), endMs = startMs + (extra.minutes ?? 60) * 60_000;
  const company = extra.company && { key: extra.company, name: extra.company };
  return { id: `m1:${++serial}`, summary, dateStr: start.slice(0, 10), startMs, endMs, startTime: start.slice(11), endTime: "", allDay: false, isHoliday: false,
    isWorkMeeting: true, isPast: endMs <= NOW, location: "", notes: "", meetingUrl: "https://meet.example.com/a", calendarName: "日历",
    matchedCompany: company || null, review: { state: "pending", candidates: [] }, ...extra };
}
/** The same entry after it was moved in the calendar. */
const move = (event, start) => ({ ...event, ...meeting("", start), id: event.id, summary: event.summary, matchedCompany: event.matchedCompany });
function note(path, date, extra = {}) {
  const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return { path, basename, title: basename, date, hasExplicitDate: true, docType: "meeting", companyKey: "", company: "", isIndexOrUtility: false,
    stageNote: "", mtime: 1, ...extra };
}
const own = (name, date, extra) => note(`Notes/${name}.md`, date, extra);

module.exports = { HOUR, DAY, NOW, at, meeting, move, note, own };
