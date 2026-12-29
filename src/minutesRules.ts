import type { CalendarEventItem } from "./calendarService";
import type { CompanyEntity, NoteRecord } from "./types";
import { nextDay } from "./workflow";

const HOUR = 3600_000;
export const MIRROR = "CDH Team/";
const WORKING = /^(?:CDH Team\/)?(?:1\. Inbox|Recording)\//;
const MEETING_TITLE = /纪要|路演|交流|会议|访谈|拜访|复盘|meeting|minutes|interview|\bcall\b/i;
// Preparation and raw material. An agenda or a checklist in the title can still be the record itself.
const NOT_MINUTES = /问题清单|问题列表|（QL）|提纲|草稿|draft|申请|排期|逐字稿|演讲稿|ledger|evidence|索引/i;
const GENERIC = /有限公司|公司|路演|交流|会议|访谈|拜访|投资|项目|纪要|复盘|电话|线上|线下|客户|专家|融资|沟通|创始人|管理层|老股|策略会|大会|行业|基金|资本|董事长|总经理|\b(?:cdh|ceo|cfo|cto|md|meeting|call|zoom|teams|interview|minutes|x)\b/g;
const VERSION = /原整理稿|原文排版|录音转写/g;

export interface Suggestion { path: string; reason: string; score: number }
export type MeetingAction = "link" | "skip" | "ask" | "wait";
/** `mtime` is the version of the note that the plan is about. */
export interface MeetingPlan { event: CalendarEventItem; action: MeetingAction; path?: string; mtime?: number; reason: string }
type Common = (name: string) => boolean;
export interface PlanOptions {
  /** Notes that already belong to a meeting. */
  taken?: readonly NoteRecord[];
  /** False where the calendar arrives without place, notes and link. */
  detailed?: boolean;
  common?: Common;
  /** A short name in a title is often a project the calendar could not match. */
  companies?: readonly Pick<CompanyEntity, "name" | "aliases">[];
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase();

export function availableMeetingNote(note: NoteRecord): boolean {
  return !note.isIndexOrUtility && !WORKING.test(note.path) && note.stageNote !== "intake-pending";
}

/** Short names and Latin words are fine as a hint for a person, not as a reason to pre-select. */
function names(title: string, strict: boolean): string[] {
  return fold(title).replace(GENERIC, " ").split(/[^\p{L}\p{N}]+/u).filter(word => strict
    ? /^\p{Script=Han}{3,}$/u.test(word) : word.length >= 2 && !/^\d+$/.test(word));
}

/** A name in the titles of three projects, such as the reader's own firm, points to none of them. */
export function commonNames(notes: () => Iterable<NoteRecord>): Common {
  const known = new Map<string, boolean>();
  return name => {
    let common = known.get(name);
    if (common === undefined) {
      const projects = new Set<string>();
      for (const { title, companyKey } of notes()) {
        if (companyKey && !projects.has(companyKey) && fold(title).includes(name) && projects.add(companyKey).size === 3) break;
      }
      known.set(name, common = projects.size === 3);
    }
    return common;
  };
}

/** Only offer evidence. Neither an inferred project nor a matching date constitutes confirmation. */
export function suggestMinutes(event: CalendarEventItem, notes: readonly NoteRecord[], claimed: ReadonlySet<string>, common: Common = () => false): Suggestion[] {
  const before = nextDay(event.dateStr, -1), after = nextDay(event.dateStr);
  const company = event.matchedCompany && fold(event.matchedCompany.name);
  const words = names(event.summary, false).filter(word => word !== company && !common(word));
  const results: Suggestion[] = [];
  for (const n of notes) {
    if (!availableMeetingNote(n) || claimed.has(n.path) || !n.hasExplicitDate || n.date < before || n.date > after) continue;
    const same = !!event.matchedCompany && n.companyKey === event.matchedCompany.key;
    if (event.matchedCompany && n.companyKey && !same) continue;
    if (["bp", "email", "research"].includes(n.docType) || NOT_MINUTES.test(n.title)) continue;
    if (n.docType !== "meeting" && n.docType !== "expert" && n.docType !== "dd" && !MEETING_TITLE.test(n.title)) continue;
    const sameDay = n.date === event.dateStr, text = fold(n.title);
    const topic = words.some(word => text.includes(word));
    if (!same && (!sameDay || !topic)) continue;
    if (!sameDay && !topic) continue;
    results.push({ path: n.path, score: (sameDay ? 4 : 0) + (same ? 2 : 0) + Number(topic),
      reason: [sameDay ? "同日" : "相邻日", same && "同项目", topic && "主题相近"].filter(Boolean).join(" · ") });
  }
  return results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, 4);
}

const fileKey = (name: string) => fold(name).replace(VERSION, "").replace(/[^\p{L}\p{N}]+/gu, "");
/** A sync conflict adds " 2" to the name. "访谈1" and "访谈2" are two talks. */
const original = (name: string) => /^(.*\S)\s\d$/.exec(name)?.[1];

function copies(a: NoteRecord, b: NoteRecord): boolean {
  if (a.date !== b.date) return false;
  if (a.path === b.path) return true;
  const [x, y] = [a.basename, b.basename], [first, second] = [original(x), original(y)];
  const alike = fileKey(x) === fileKey(y) || (!!first && fileKey(first) === fileKey(y)) || (!!second && fileKey(second) === fileKey(x));
  // "会议纪要" in two folders can be two talks. The mirror repeats a file under its own name.
  return alike && (a.path.startsWith(MIRROR) !== b.path.startsWith(MIRROR) || names(x.replace(VERSION, ""), false).length > 0);
}

function distinct(notes: readonly NoteRecord[]): NoteRecord[] {
  const kept: NoteRecord[] = [];
  const rank = (n: NoteRecord) => Number(n.path.startsWith(MIRROR));
  for (const note of notes.slice().sort((a, b) => rank(a) - rank(b) || a.basename.length - b.basename.length || a.path.localeCompare(b.path))) {
    if (!kept.some(other => copies(other, note))) kept.push(note);
  }
  return kept;
}

export function isMinutes(n: NoteRecord): boolean {
  return availableMeetingNote(n) && (n.docType === "meeting" || n.docType === "expert" || n.docType === "dd") && !NOT_MINUTES.test(n.title);
}

/** Notes strong enough to pre-select, one per document. */
export function strongMinutes(event: CalendarEventItem, notes: readonly NoteRecord[], { taken = [], common = () => false }: PlanOptions = {}) {
  const project = event.matchedCompany?.key;
  const words = project ? [] : names(event.summary, true).filter(word => !common(word));
  const found = !project && !words.length ? [] : notes.filter(n => n.date === event.dateStr && n.hasExplicitDate && isMinutes(n) &&
    (project ? n.companyKey === project : words.some(word => fold(n.title).includes(word))) && !taken.some(other => copies(other, n)));
  return { notes: distinct(found), reason: project ? "同日 · 同项目" : "同日 · 标题有对方名称" };
}

/** Errs towards yes: a project that is called by its first two characters is enough. */
function resembles(title: string, companies: readonly Pick<CompanyEntity, "name" | "aliases">[]): boolean {
  const words = names(title, false), text = fold(title).replace(GENERIC, " ");
  return companies.some(({ name, aliases }) => [name, ...aliases].some(full => {
    const known = fold(full), [short] = /^\p{Script=Han}{2}/u.exec(known) ?? [];
    return (!!short && text.includes(short)) || words.some(word => /^[\x00-\x7f]+$/.test(word) ? known.startsWith(word) : known.includes(word));
  }));
}

/** What a careful reader would do with each undecided meeting. A plan only pre-selects: a click still decides. */
export function planMeetings(events: readonly CalendarEventItem[], notes: readonly NoteRecord[], now: number, options: PlanOptions = {}): MeetingPlan[] {
  const { detailed = true, common = commonNames(() => notes), companies = [] } = options;
  const found = events.map(event => ({ event, ...strongMinutes(event, notes, { ...options, common }) }));
  return found.map((row): MeetingPlan => {
    const { event, notes: [note, ...more], reason } = row;
    if (more.length) return { event, action: "ask", reason: `当天有 ${more.length + 1} 篇纪要` };
    if (note) {
      if (found.some(other => other !== row && other.notes.some(n => copies(n, note)))) return { event, action: "ask", reason: "一篇纪要对应多场会议" };
      return { event, action: "link", path: note.path, mtime: note.mtime, reason };
    }
    const hints = event.review?.candidates.length ?? 0;
    if (hints) return { event, action: "ask", reason: `有 ${hints} 篇可能的纪要` };
    const hours = (now - event.endMs) / HOUR;
    const bare = detailed && !event.meetingUrl && !event.location && !event.notes && !event.matchedCompany && !resembles(event.summary, companies);
    if (bare && event.seriesId) return { event, action: "skip", reason: "只有标题的重复日程，没有纪要" };
    if (bare && hours > 72) return { event, action: "skip", reason: "只有标题，三天内没有纪要" };
    if (hours < 48) return { event, action: "wait", reason: "刚结束，等纪要" };
    return { event, action: "ask", reason: "没有找到纪要" };
  });
}
