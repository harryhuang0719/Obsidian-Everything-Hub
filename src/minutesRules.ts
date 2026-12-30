import type { CalendarEventItem } from "./calendarService";
import { FIELD_WORDS, parseDate } from "./normalizer";
import type { CompanyEntity, NoteRecord } from "./types";
import { nextDay } from "./workflow";

const HOUR = 3600_000;
export const MIRROR = "CDH Team/";
const WORKING = /^(?:CDH Team\/)?(?:1\. Inbox|Recording)\//;
const MEETING_TITLE = /纪要|路演|交流|会议|访谈|拜访|复盘|meeting|minutes|interview|\bcall\b/i;
// Preparation and raw material. An agenda or a checklist in the title can still be the record itself.
const NOT_MINUTES = /问题清单|问题列表|（QL）|提纲|草稿|draft|申请|排期|逐字稿|演讲稿|ledger|evidence|索引/i;
/** Where a time or a form of address ends: with the title, before another sign, or before 和 and its like. */
const END = "(?=$|\\P{Script=Han}|[和与及至]", PART = "早上|上午|中午|下午|傍晚|晚上|[今明昨][早晚]", NUMBER = "(?:[一二两三四五六七八九十]{1,3}|\\d{1,2})";
const CLOCK = `${NUMBER}点(?:半|钟|${NUMBER}[分刻]?)?${END}|[开见])`, PERSON = "\\p{Script=Han}(?:总监?|董|博士|教授|老师|院士|经理|主任|院长|所长|女士)";
// 周一鸣 is a person, 周一上午 is a time. 王总 behind a name says who comes, not which company it is. 远山资本周三 is about 远山资本.
const WHEN = new RegExp(`资本(?=周|星期|礼拜)|${PART}|${CLOCK}|(?:[今明后昨]天|周末|月[初底]|年底|[上下本这](?:周|个?月)|[上下本这]?(?:周|星期|礼拜)[一二三四五六日天末])${END}|${PART}|${CLOCK})|${PERSON}${END})`, "gu");
const TALK = "有限公司|公司|路演|交流|会议|访谈|拜访|项目|纪要|复盘|电话|线上|线下|客户|专家|融资|沟通|创始人|管理层|老股|策略会|大会|行业|董事长|总经理|\\b(?:cdh|ceo|cfo|cto|md|meeting|call|zoom|teams|interview|minutes|x)\\b";
const MONEY = "投资|基金|资本";
/** What one does with a company. Where such a word stands, the company is named in front of it or behind it. */
const VISIT = "[来到回]访(?!谈)|拜会|走访|参观|考察|调研|会面|见面|约[见谈]|会谈|座谈|面谈|洽谈|对接|尽调|访厂|开会|汇报|一行|吃饭|饭局|聚餐|[早午晚][餐饭]|投决(?:会议?)?|立项(?:会议?)?|过会|董事会议?|股东会议?|股东大会|第?[一二三四五两首初再多]次(?![元方性])";
/** Words that say what kind of meeting it is, not with whom. */
const KIND = `${VISIT}|来公司|讨论|介绍|工厂|现场|内部|团队|合作|出差|例会|周会|月会|[周月季年]报|晨会|早会|年会|晚宴|咖啡|评审(?:会议?)?|预审(?:会议?)?|论坛|峰会|展会|发布会|启动会议?|说明会|研讨(?:会议?)?|视频(?:会议?)?|腾讯会议|飞书|钉钉|培训|面试|三方|供应商|后续|跟进|进展|更新|计划|方案|情况|安排|关于|召开|通知|邀请函?|新一轮|天使轮|(?:\\bpre-?)?[a-z]\\+*轮|\\b(?:weekly|monthly|daily|sync|catch|up|catchup|review|update|intro|introduction|discussion|lunch|dinner|breakfast|coffee|follow|kickoff|demo|team|project|internal|online|offline|with|and|the|spa|ts|nda|dd|fa|ipo)\\b`;
const GENERIC = new RegExp(`${TALK}|${MONEY}`, "g"), TALKS = new RegExp(TALK, "g"), APART = new RegExp(`${VISIT}|${TALK}`, "g"), MET = new RegExp(`${VISIT}|${TALK}|${MONEY}`, "g"), LOOSE = new RegExp(`${KIND}|${TALK}`, "giu");
/** The words come first: only then does it show where a time or a form of address ends. One can stand before the other, so the last goes first. */
function without(title: string, words: RegExp, gap = " "): string {
  let rest = title.replace(words, gap), before: string;
  do rest = (before = rest).replace(WHEN, hit => hit === "资本" ? hit : gap); while (rest !== before);
  return rest;
}
const VERSION = /原整理稿|原文排版|录音转写/g;
const FLIGHT = /航空|航班|起飞|登机/;
const PLACE = /^(?:北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|西藏|宁夏|新疆|香港|澳门|台湾|深圳|广州|杭州|南京|苏州|无锡|常州|宁波|合肥|武汉|长沙|成都|西安|厦门|青岛|郑州|东莞|珠海|佛山|中山|惠州|汕头|大连|沈阳|长春|哈尔滨|济南|烟台|潍坊|淄博|福州|泉州|昆明|贵阳|南昌|南宁|太原|石家庄|唐山|保定|雄安|兰州|海口|三亚|昆山|嘉兴|绍兴|温州|台州|金华|湖州|南通|扬州|徐州|镇江|泰州|盐城|芜湖|滁州|洛阳|宜昌|襄阳|株洲|绵阳|宜宾|包头|银川|西宁|拉萨|乌鲁木齐|中关村|亦庄|浦东|张江|临港|前海|南山|华东|华南|华北|华中|东北|西北|西南|长三角|大湾区|中国|全国|国内|海外|境外|全球|美国|德国|法国|英国|日本|韩国|印度|越南|以色列|新加坡|欧洲|中东|东南亚)[省市]?$/;
const HAN = /^\p{Script=Han}+/u;
/** What stands behind the part of a company's name that people say: its trade and its legal form. */
const TRADE = `${FIELD_WORDS}|科技|技术|高科|高新|智能|智造|制造|工业|实业|集团|控股|股份|有限|公司|系统|设备|装备|仪器|机械|机电|电气|光?电子|光电|光子|光学|光能|激光|集成|电路|传感|通信|信息|网络|互联|物联|软件|数据|计算|人工智能|控制|驱动|精密|新材|纳米|陶瓷|玻璃|石英|金属|气体|化学|锂业|能源|新能源|新能|动力|航空|空天|空间|宇航|热管理|环境|超导|视觉|显示|咨询|创新|微|重工|风电|交通|出行|安全|教育|食品|健康|生命科学|医学|药业|器械|诊断|基因|细胞`;
/** More words that a name can end with. Alone they still count as a short name, because some project may begin with them. */
const MORE = "电机|物流|充电|换电|太阳能|碳化硅|低温|微纳";
/** These begin a name as often as they end one: 未来陶瓷, 青禾未来. */
const EITHER = "循环|聚能|时代|未来|探索";
const ENDING = `${TRADE}|${MORE}|${EITHER}`, TAIL = new RegExp(`^(?:${ENDING})*$`), FIELD = new RegExp(`^(?:${TRADE}|${MONEY})+$`);
const NOBODY = new RegExp(`^(?:(?:${TRADE}|${MORE}|${MONEY})+|${EITHER})$`);

export interface Suggestion { path: string; reason: string; score: number }
/** "none": nothing was found, and only the reader knows whether minutes are still to come. "ask": something was found, and it needs a choice. */
export type MeetingAction = "link" | "skip" | "none" | "ask" | "wait";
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

/** A trade, a place or a kind of meeting. Only short words are taken apart: a long row of trades can be read in too many ways, and no name is that long. */
const nobody = (word: string) => (word.length < 13 && NOBODY.test(word)) || PLACE.test(word) || !without(word, LOOSE).trim();
/** The words of a title as they stand, and the names that are left without times, forms of address and visits:
 * 青禾周二上午 is about 青禾, but 陈博士访谈 is about nobody else than 陈博士. 机器人周会 and 机器人汇报 are about no company. */
function wordsOf(title: string): [called: string[], named: string[]] {
  const text = fold(title), [called, rest] = [text.replace(GENERIC, " "), without(text, MET)].map(part => part.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1 && !/^\d+$/.test(word)));
  return [called, rest.filter(word => !nobody(word))];
}
/** Short names and Latin words are fine as a hint for a person, not as a reason to pre-select. */
const FULL = /^\p{Script=Han}{3,}$/u;
/** Whom minutes are about: the name that comes first in their title. */
const isAbout = (n: NoteRecord, word: string) => parted(wordsOf(n.title)[1][0] ?? "").some(name => name.startsWith(word));

/** 与青黛, 青黛和墨川: the names between the small words. 和利时 is a name and 和青黛 is not, so then both are kept. */
function parted(word: string): string[] {
  const rest = word.replace(/^[与和跟同约见去到赴陪请]/, ""), [, one, more] = /^(.{2,}?)[和与及跟](.{2,})$/.exec(rest) ?? [];
  return one ? [one, ...parted(more)] : /^[和同]/.test(word) ? [word, rest] : [rest];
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
    const clear = word.length > 1 && names.includes(`\n${word}`) && !fields.includes(word) && !FIELD.test(word) && !PLACE.test(word) && !common(word);
    const [own, other] = clear ? companies.filter(c => namesOf(c).some(name => name.includes(word))) : [];
    // A foreign name, a round or a city can follow: 海若机器人 Hairuo, 青禾科技（B 轮）.
    const only = own && !other && namesOf(own).some(name => name.startsWith(word) && TAIL.test(HAN.exec(name)![0].slice(word.length))) ? own : undefined;
    known.set(word, only);
    return only;
  };
  return title => {
    if (FLIGHT.test(title)) return;
    // The words as they stand first: a name can hold one that is taken off after that, 一行 in 一行智能.
    const text = fold(title), words = `${text.replace(TALKS, " ")} ${without(text, APART)}`.match(/\p{Script=Han}{2,}/gu) ?? [];
    const [own, other] = new Set(words.flatMap(word => owner(word) ?? parted(word).flatMap(part => owner(part) ?? [])));
    return other ? undefined : own;
  };
}

const HEAD = new RegExp(`^(\\p{Script=Han}{2,}?)(?:${ENDING})*$`, "u"), EVERYWHERE = new RegExp(`^(?:${EITHER})$`);
const LATIN = "[\\p{Ll}\\p{N}.'-]*\\p{Lu}[\\p{Script=Latin}\\p{N}.'-]*", WORDS = new RegExp(`\\p{Script=Han}{2,}|${LATIN}(?: ${LATIN})*`, "gu");
/** Whom a title names, as far as that can be read from it: at most three, in their own spelling, without the trade behind a name.
 * A long word can hold more than a name. Its beginning is then offered too, because a search for all of it would find nothing. */
export function titleNames(title: string, common: Common = () => false): string[] {
  const found = new Set<string>(), short = new Set<string>();
  const none = (name: string) => nobody(fold(name)) || common(fold(name));
  for (const word of without(title.normalize("NFKC"), LOOSE, " | ").match(WORDS) ?? []) {
    if (!HAN.test(word)) { if (word.length > 2 && !common(fold(word))) found.add(word); continue; }
    for (const part of parted(word)) {
      const bare = part.length > 12 ? part : HEAD.exec(part)?.[1] ?? part, name = EVERYWHERE.test(bare) ? part : bare, head = name.slice(0, 2);
      if (name.length < 2 || none(name) || common(fold(part))) continue;
      if (name.length < 9) found.add(name);
      if (name.length > 3 && !none(head)) short.add(head);
    }
  }
  return [...new Set([...found, ...short])].slice(0, 3);
}

/** The same name with the trade that stands behind it in the title: 青黛 finds more, 青黛材料 is what the company is called. */
export function nameInFull(title: string, name: string): string {
  const start = fold(name);
  for (const word of without(fold(title), LOOSE, " | ").match(/\p{Script=Han}{2,}/gu) ?? []) for (const part of parted(word)) if (part.startsWith(start)) return part;
  return name;
}

/** Only offer evidence. Neither an inferred project nor a matching date constitutes confirmation.
 * `settled`: what is left of a title only counts for minutes about that name. A word they merely share does not bring back a meeting that was dealt with. */
export function suggestMinutes(event: CalendarEventItem, notes: readonly NoteRecord[], claimed: ReadonlySet<string>, common: Common = () => false, settled = false): Suggestion[] {
  const before = nextDay(event.dateStr, -1), after = nextDay(event.dateStr);
  const company = event.matchedCompany && fold(event.matchedCompany.name);
  const [called, rest] = wordsOf(event.summary).map(list => list.filter(word => word !== company && !common(word)));
  const results: Suggestion[] = [];
  for (const n of notes) {
    if (!availableMeetingNote(n) || claimed.has(n.path) || !n.hasExplicitDate || n.date < before || n.date > after) continue;
    const same = !!event.matchedCompany && n.companyKey === event.matchedCompany.key;
    if (event.matchedCompany && n.companyKey && !same) continue;
    if (["bp", "email", "research"].includes(n.docType) || NOT_MINUTES.test(n.title)) continue;
    if (n.docType !== "meeting" && n.docType !== "expert" && n.docType !== "dd" && !MEETING_TITLE.test(n.title)) continue;
    const sameDay = n.date === event.dateStr, text = fold(n.title);
    const topic = called.some(word => text.includes(word)) || rest.some(word => settled ? isAbout(n, word) : text.includes(word));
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
  return alike && (a.path.startsWith(MIRROR) !== b.path.startsWith(MIRROR) || wordsOf(x.replace(VERSION, ""))[0].length > 0);
}

function distinct(notes: readonly NoteRecord[]): NoteRecord[] {
  const kept: NoteRecord[] = [];
  const rank = (n: NoteRecord) => Number(n.path.startsWith(MIRROR));
  for (const note of notes.slice().sort((a, b) => rank(a) - rank(b) || a.basename.length - b.basename.length || a.path.localeCompare(b.path))) {
    if (!kept.some(other => copies(other, note))) kept.push(note);
  }
  return kept;
}

/** What a file name can call the company of a note: its whole name, or the part that people say. */
function calledIn(text: string, company: string, common: Common): boolean {
  const whole = fold(company), han = HAN.exec(whole)?.[0] ?? "";
  const latin = ` ${text.replace(/[^\p{Script=Latin}\p{N}]+/gu, " ")} `;
  // Whether a name is everywhere takes a look at every title, so that comes last.
  const fits = (name: string) => (HAN.test(name) ? name.length > 1 && text.includes(name) : name.length > 2 && latin.includes(` ${name} `)) && !nobody(name) && !common(name);
  return fits(whole) || (!!han && (fits(han) || fits(HEAD.exec(han)?.[1] ?? "")));
}

/** The day in a note's name is the day of the talk. Its date can be the day it was filed. */
export const talkDays = (n: NoteRecord) => [...new Set([n.date, parseDate(undefined, n.basename, 0).date])].filter(Boolean);

/** Filed minutes of the talk that a waiting file is about: of its day, and about the company in its name, or else with a full name from it in their title.
 * One talk often leaves two records, an app's summary and a transcript. This is a hint for the reader, never a confirmation. */
export function sameTalk(name: string, day: string, notes: readonly NoteRecord[], common: Common = () => false): NoteRecord[] {
  const text = fold(name), words = wordsOf(name)[0].filter(word => FULL.test(word) && !nobody(word) && !common(word));
  const minutes = notes.filter(n => talkDays(n).includes(day) && availableMeetingNote(n) && !NOT_MINUTES.test(n.title) &&
    (isMinutes(n) || (MEETING_TITLE.test(n.title) && !["bp", "email", "research"].includes(n.docType))));
  const about = minutes.filter(n => calledIn(text, n.company, common));
  return distinct(about.length ? about : minutes.filter(n => words.some(word => fold(n.title).includes(word))));
}

export function isMinutes(n: NoteRecord): boolean {
  return availableMeetingNote(n) && (n.docType === "meeting" || n.docType === "expert" || n.docType === "dd") && !NOT_MINUTES.test(n.title);
}

/** Notes strong enough to pre-select, one per document. */
export function strongMinutes(event: CalendarEventItem, notes: readonly NoteRecord[], { taken = [], common = () => false }: PlanOptions = {}) {
  const project = event.matchedCompany?.key;
  const ofDay = (fits: (n: NoteRecord) => boolean) => notes.filter(n => n.date === event.dateStr && n.hasExplicitDate && isMinutes(n) && fits(n) && !taken.some(other => copies(other, n)));
  const named = (list: readonly string[], fits: (n: NoteRecord, word: string) => boolean) => {
    const words = list.filter(word => FULL.test(word) && !common(word));
    return words.length ? ofDay(n => words.some(word => fits(n, word))) : [];
  };
  const [called, rest] = wordsOf(event.summary);
  let found = project ? ofDay(n => n.companyKey === project) : named(called, (n, word) => fold(n.title).includes(word));
  // Minutes that are called just like the meeting come first. What is left of its title only finds minutes that are about that name and
  // belong to no project: with one the calendar would know the company, and the name in front can be the writer's.
  const own = !!project || found.length > 0;
  if (!own) found = named(rest, (n, word) => !n.companyKey && isAbout(n, word));
  return { own, notes: distinct(found), reason: project ? "同日 · 同项目" : "同日 · 标题有对方名称" };
}

/** Errs towards yes: a project that is called by its first two characters is enough. */
function resembles(title: string, companies: readonly Pick<CompanyEntity, "name" | "aliases">[]): boolean {
  const [words] = wordsOf(title), text = fold(title).replace(GENERIC, " ");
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
      if (found.some(other => other !== row && (other.own || !row.own) && other.notes.some(n => copies(n, note)))) return { event, action: "ask", reason: "一篇纪要对应多场会议" };
      return { event, action: "link", path: note.path, mtime: note.mtime, reason };
    }
    const hints = event.review?.candidates.length ?? 0;
    if (hints) return { event, action: "ask", reason: `有 ${hints} 篇可能的纪要` };
    const hours = (now - event.endMs) / HOUR;
    const bare = detailed && !event.meetingUrl && !event.location && !event.notes && !event.matchedCompany && !resembles(event.summary, companies);
    if (bare && event.seriesId) return { event, action: "skip", reason: "只有标题的重复日程，没有纪要" };
    if (bare && hours > 72) return { event, action: "skip", reason: "只有标题，三天内没有纪要" };
    if (hours < 48) return { event, action: "wait", reason: "刚结束，等纪要" };
    return { event, action: "none", reason: "没有找到纪要" };
  });
}
