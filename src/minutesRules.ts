import type { CalendarEventItem } from "./calendarService";
import { FIELD_WORDS } from "./normalizer";
import type { CompanyEntity, NoteRecord } from "./types";
import { nextDay } from "./workflow";

const HOUR = 3600_000;
export const MIRROR = "CDH Team/";
const WORKING = /^(?:CDH Team\/)?(?:1\. Inbox|Recording)\//;
const MEETING_TITLE = /纪要|路演|交流|会议|访谈|拜访|复盘|meeting|minutes|interview|\bcall\b/i;
// Preparation and raw material. An agenda or a checklist in the title can still be the record itself.
const NOT_MINUTES = /问题清单|问题列表|（QL）|提纲|草稿|draft|申请|排期|逐字稿|演讲稿|ledger|evidence|索引/i;
const TALK = "有限公司|公司|路演|交流|会议|访谈|拜访|项目|纪要|复盘|电话|线上|线下|客户|专家|融资|沟通|创始人|管理层|老股|策略会|大会|行业|董事长|总经理|\\b(?:cdh|ceo|cfo|cto|md|meeting|call|zoom|teams|interview|minutes|x)\\b";
const MONEY = "投资|基金|资本";
const GENERIC = new RegExp(`${TALK}|${MONEY}`, "g"), APART = new RegExp(TALK, "g");
const VERSION = /原整理稿|原文排版|录音转写/g;
const FLIGHT = /航空|航班|起飞|登机/;
const PLACE = /^(?:北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|西藏|宁夏|新疆|香港|澳门|台湾|深圳|广州|杭州|南京|苏州|无锡|常州|宁波|合肥|武汉|长沙|成都|西安|厦门|青岛|郑州|东莞|珠海|佛山|中山|惠州|汕头|大连|沈阳|长春|哈尔滨|济南|烟台|潍坊|淄博|福州|泉州|昆明|贵阳|南昌|南宁|太原|石家庄|唐山|保定|雄安|兰州|海口|三亚|昆山|嘉兴|绍兴|温州|台州|金华|湖州|南通|扬州|徐州|镇江|泰州|盐城|芜湖|滁州|洛阳|宜昌|襄阳|株洲|绵阳|宜宾|包头|银川|西宁|拉萨|乌鲁木齐|中关村|亦庄|浦东|张江|临港|前海|南山|华东|华南|华北|华中|东北|西北|西南|长三角|大湾区|中国|全国|美国|德国|法国|英国|日本|韩国|印度|越南|以色列|新加坡|欧洲|中东|东南亚)[省市]?$/;
const HAN = /^\p{Script=Han}+/u;
/** What stands behind the part of a company's name that people say: its trade and its legal form. */
const TRADE = `${FIELD_WORDS}|科技|技术|高科|高新|智能|智造|制造|工业|实业|集团|控股|股份|有限|公司|系统|设备|装备|仪器|机械|机电|电气|光?电子|光电|光子|光学|光能|激光|集成|电路|传感|通信|信息|网络|互联|物联|软件|数据|计算|人工智能|控制|驱动|精密|新材|纳米|陶瓷|玻璃|石英|金属|气体|化学|锂业|能源|新能源|新能|动力|航空|空天|空间|宇航|热管理|环境|超导|视觉|显示|咨询|创新|微|重工|风电|交通|出行|安全|教育|食品|健康|生命科学|医学|药业|器械|诊断|基因|细胞`;
const TAIL = new RegExp(`^(?:${TRADE})*$`), FIELD = new RegExp(`^(?:${TRADE}|${MONEY})+$`);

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

// The index replaces a project when its names change.
const folded = new WeakMap<CompanyEntity, string[]>();
function namesOf(company: CompanyEntity): string[] {
  let names = folded.get(company);
  if (!names) folded.set(company, names = [company.name, ...company.aliases].map(fold));
  return names;
}

/** Titles often use the beginning of a project's name, 青禾 for 青禾生物科技. That counts when it stands alone, when only
 * the trade is missing, and when it can mean nothing else: no second project, field, place or airport, and nothing that is in many titles. */
export function shortNames(companies: readonly CompanyEntity[], common: Common): (title: string) => CompanyEntity | undefined {
  const names = `\n${companies.flatMap(namesOf).join("\n")}`, fields = fold([...new Set(companies.flatMap(c => [c.sector, c.subsector]))].join("\n"));
  const known = new Map<string, CompanyEntity | undefined>();
  const owner = (word: string) => {
    if (known.has(word)) return known.get(word);
    const clear = names.includes(`\n${word}`) && !fields.includes(word) && !FIELD.test(word) && !PLACE.test(word) && !common(word);
    const [own, other] = clear ? companies.filter(c => namesOf(c).some(name => name.includes(word))) : [];
    // A foreign name, a round or a city can follow: 海若机器人 Hairuo, 青禾科技（B 轮）.
    const only = own && !other && namesOf(own).some(name => name.startsWith(word) && TAIL.test(HAN.exec(name)![0].slice(word.length))) ? own : undefined;
    known.set(word, only);
    return only;
  };
  return title => {
    if (FLIGHT.test(title)) return;
    const [own, other] = new Set((fold(title).replace(APART, " ").match(/\p{Script=Han}{2,}/gu) ?? []).flatMap(word => owner(word) ?? []));
    return other ? undefined : own;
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
