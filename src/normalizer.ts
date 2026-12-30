import { CachedMetadata, TFile } from "obsidian";
import { DASHBOARD_ROOT, PROJECT_IMAGES, TEAM_SYNC_PATH } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import {
  AttachmentRecord,
  BucketId,
  CANONICAL_SECTORS,
  DocTypeCategory,
  MemberId,
  NoteRecord,
  SpaceId,
} from "./types";

const IGNORED_TOP_PREFIXES = [
  "00-System/",

  "00-Announcement/",
  "01-Test/",
  "05---",
  "09---",
  "19---",
  "29---",
  "39---",
  DASHBOARD_ROOT,
  "CDH Team/00-System/",
  "CDH Team/01-Test/",
  "CDH Team/05---",
  "CDH Team/09---",
  "CDH Team/19---",
  "CDH Team/29---",
  "CDH Team/39---",
  "Templates/",
  "Scripts/",
];

const NON_COMPANY_NAMES = new Set([
  "索引",
  "项目总索引",
  "工作台",
  "团队工作台",
  "说明",
  "周会纪要索引",
  "竞对访谈纪要索引",
  "00-整理库索引",

  "agm",
  "file",
  "image",
  "attachments",
  "附件",
  "访谈及会议",
  "untitled",
  "set-me",
  "null",
  "none",
  "归档",
  "readme",
]);

const SECTOR_MATCHERS: Array<[RegExp, string]> = [
  [/semiconductor|半导体|芯片|mlcc|被动元件|pcb|覆铜板|封测|光刻|存储|hbf|存算一体|rf-analog|dpu/i, "Semiconductors"],
  [/ai\s*&\s*(computing|dc)|算力|大模型|ai-software|gpu|数据中心|aidc|云计算|推理/i, "AI & Computing"],
  [/ai\s*for\s*science|科学智能/i, "AI for Science"],
  [/nuclear|聚变|核电|核能|smr|超导磁体|磁体|fusion/i, "Nuclear"],
  [/aerospace|space|航天|卫星|火箭|商业航天|星链|星载|探月|轨道/i, "Aerospace & Defense"],
  [/low\s*altitude|evtol|低空|无人机|uav|飞行汽车/i, "Low Altitude Economy"],
  [/robot|机器人|具身|灵巧手|深海|机械臂|自动化/i, "Robotics"],
  [/battery|固态电池|锂电|正极|负极|电解液|电芯|电池/i, "Battery"],
  [/solar|光伏|钙钛矿|逆变器|组件|硅片|hjt/i, "Solar"],
  [/\bess\b|储能|液流|压缩空气|飞轮/i, "ESS"],
  [/hydrogen|氢能|燃料电池|电解槽|绿氨|绿醇/i, "Hydrogen"],
  [/grid|power|电网|电力|燃气轮机|燃机|变压器|sst|配电|微电网|vpp|海洋/i, "Grid & Power"],
  [/\bev\b|auto|汽车|智驾|自动驾驶|电驱|整车|充换电/i, "EV & Services"],
  [/new\s*material|新材料|材料|化工|薄膜|碳纤维|特气|树脂|涂料/i, "New Material"],
  [/energy\s*services|综合能源|节能|能效/i, "Energy Services"],
  [/industrial\s*iot|工业软件|工业智能|工业互联|工控|传感器|精密制造|液压|机床/i, "Industrial IOT"],
  [/\bbio\b|生物|合成生物|制药|医药|医疗/i, "Bio"],
  [/ccus|carbon|climate|碳捕集|碳市场|环保/i, "CCUS + Market"],
  [/quantum|量子/i, "Quantum Computing"],
];

/** What a field is called, as one expression for lower-case text. */
export const FIELD_WORDS = SECTOR_MATCHERS.map(([words]) => words.source).join("|");

export function shouldIgnorePath(path: string): boolean {
  if (TEAM_SYNC_PATH.test(path)) return true;
  for (const prefix of IGNORED_TOP_PREFIXES) {
    if (path.startsWith(prefix)) return true;
  }
  return false;
}

export function detectSpace(path: string): SpaceId {
  if (path.startsWith("0. Eigen Partner/")) return "Eigen";
  if (
    path.startsWith("0. Quant Everything/") ||
    path.startsWith("OpenClaw/") ||
    /^[^/]+ Balance\//.test(path)
  ) {
    return "Quant";
  }
  if (
    path.startsWith("0. Coding Everything/") ||
    path.startsWith("Scripts/") ||
    path.startsWith("Templates/")
  ) {
    return "Coding";
  }
  if (
    path.startsWith("Daily Mundane/") ||
    path.startsWith("Internal/") ||
    path.startsWith("1. Inbox/")
  ) {
    return "Daily";
  }
  if (
    path.startsWith("Active Deals/") ||
    path.startsWith("Deal Pipeline/") ||
    path.startsWith("Portfolio/") ||
    path.startsWith("Industry Research/") ||
    path.startsWith("LP Relations/") ||
    path.startsWith("Dropped Deals/") ||
    path.startsWith("CDH Team/") ||

    path.startsWith("0. 个人一级投资/") ||
    path.startsWith("Personal Investments/") ||
    /^[1-9]0-[^/]+\//.test(path) ||
    path.startsWith("06-团队工作首页/")
  ) {
    return "Deals";
  }
  return "Other";
}


export function detectBucket(path: string): BucketId {
  const norm = path.startsWith("CDH Team/") ? path.slice("CDH Team/".length) : path;

  if (norm.includes("/01-在手项目/") || norm.startsWith("01-在手项目/") || norm.startsWith("Active Deals/"))
    return "active";
  if (norm.includes("/02-项目储备/") || norm.startsWith("02-项目储备/") || norm.startsWith("Deal Pipeline/"))
    return "pipeline";
  if (norm.includes("/03-行业研究/") || norm.startsWith("03-行业研究/") || norm.startsWith("Industry Research/"))
    return "research";
  if (norm.includes("/04-内部事务/") || norm.startsWith("04-内部事务/") || norm.startsWith("Internal/") || norm.startsWith("Daily Mundane/"))
    return "internal";
  if (norm.includes("/05-投后管理/") || norm.startsWith("05-投后管理/") || norm.startsWith("Portfolio/"))
    return "portfolio";
  if (norm.includes("/06-LP关系/") || norm.startsWith("06-LP关系/") || norm.startsWith("LP Relations/"))
    return "lp";
  if (norm.includes("/07-已放弃项目/") || norm.startsWith("07-已放弃项目/") || norm.startsWith("Dropped Deals/"))
    return "dropped";
  if (norm.startsWith("06-团队工作首页/")) return "weekly_pb";
  return "other";
}

function cleanString(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) {
    return v.map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
  }
  const s = String(v).trim();
  if (!s || s === "null" || s === "undefined" || s === "[]") return "";
  return s;
}

function extractStringArray(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) {
    return v
      .map((item) => String(item ?? "").trim().replace(/^#/, ""))
      .filter((s) => s && s !== "null");
  }
  if (typeof v === "string") {
    return v
      .split(/[,，、;；]/)
      .map((s) => s.trim().replace(/^#/, ""))
      .filter(Boolean);
  }
  return [];
}

// Only explicitly named properties are evidence. Owners, tags and free text
// are not people, and contacts do not count as meeting attendees.
export const personFields = {
  参与人: "参与者 参与人员 参会人 参会者 参会人员 与会人 与会人员 participant participants attendee attendees",
  联系人: "对接人 contact contacts contactperson contactpersons",
};
const personLabels = new Map<string, string>();
for (const [label, aliases] of Object.entries(personFields)) {
  for (const name of [label, ...aliases.split(" ")]) personLabels.set(name, label);
}

// A list item is already a name; keep its punctuation. In scalar lists,
// commas inside wikilinks (and before legal suffixes) belong to the name.
export function* scalarNames(text: string): Generator<string> {
  let start = 0;
  for (const part of text.matchAll(/\[\[[^\]\n]*\]\]|[,，、;；\n]/g)) {
    if (part[0].length > 1 || (part[0] === "," && /^\s*(?:Inc|Ltd|LLC|Corp|Co)\b/i.test(text.slice(part.index! + 1)))) continue;
    yield text.slice(start, part.index);
    start = part.index! + 1;
  }
  yield text.slice(start);
}

export function personName(value: string) {
  const raw = value.trim();
  const wiki = raw.match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/);
  const link = wiki?.[1].trim();
  const name = (wiki?.[2] || link?.split("/").pop()?.replace(/\.md$/i, "") || raw).trim().replace(/^#/, "");
  if (!name || /^(?:-|无|暂无|未知|待定|待补充|不详|null|none|unknown|n\/a|tbd|\[\])$|SET-ME|\{\{|\[object Object\]/i.test(name)) return;
  return { name, link };
}

function peopleMetadata(fm?: Record<string, unknown>) {
  const participants: string[] = [];
  let contacts: string[] | undefined;
  if (fm) for (const field in fm) {
    const label = personLabels.get(field.toLowerCase().replace(/[\s_-]/g, ""));
    if (!label) continue;
    const input = fm[field];
    if (typeof input === "string" && input.length > 4096) continue;
    const names = typeof input === "string" ? scalarNames(input) : Array.isArray(input) ? input : [];
    for (const value of names) {
      if (typeof value !== "string" || value.length > 512) continue;
      const person = personName(value);
      if (!person) continue;
      const list = label === "参与人" ? participants : (contacts ??= []);
      if (!list.includes(person.name)) list.push(person.name);
    }
  }
  return { participants, contacts };
}

export function cleanCompanyDisplay(raw: string): string {
  let s = raw.trim();
  if (!s) return "";

  const wiki = s.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
  if (wiki) s = (wiki[2] || wiki[1]).trim();

  s = s.replace(/^【+/, "").replace(/】+$/, "").trim();

  const projMatch = s.match(/^Project\s+[A-Za-z0-9_\-\s]+[（(]([^）)]+)[）)]$/i);
  if (projMatch && projMatch[1]) s = projMatch[1].trim();

  s = s.replace(/\s*[-–—]\s*(纪要索引|索引|[a-zA-Z]*协作入口)$/, "").trim();

  if (NON_COMPANY_NAMES.has(s.toLowerCase()) || /(?:^\d{4}绩效$|项目筛选$|筛选项目$|^内部任务|^科技组.*(?:insight|研究草稿|portfolio review)$)/i.test(s)) return "";
  if (/^\d{4}[-.]?\d{2}([-.]?\d{2})?$/.test(s)) return "";
  if (s.length < 2) return "";
  return s;
}

export function makeCompanyKey(displayName: string): string {
  let k = displayName.trim().toLowerCase();
  k = k.replace(/[【】\[\]()（）\s·•\-_./]+/g, "");
  if (k.length > 4) {
    k = k.replace(/(股份有限公司|有限责任公司|有限公司|科技集团|集团)$/, "");
  }
  return k;
}

export function extractCompanyFromPath(path: string, bucket: BucketId, space: SpaceId): string {
  const parts = path.split("/");

  // Non-deal general workspace workstreams (Eigen / Quant / Coding)
  if (space === "Eigen" && parts.length >= 3) {
    const sub = parts[1].replace(/^\d+\.\s*/, "").trim();
    if (sub) return `Eigen · ${sub}`;
  }
  if (space === "Quant") {
    if (parts[0] === "OpenClaw") return "OpenClaw";
    if (parts[0].endsWith(" Balance")) return parts[0];
    if (parts.length >= 3) {
      const sub = parts[1].replace(/^\d+(?:\.\d+)?\.\s*/, "").trim();
      if (sub) return `Quant · ${sub}`;
    }
  }
  if (space === "Coding" && parts.length >= 3) {
    const sub = parts[1].replace(/^\d+\.\s*/, "").trim();
    if (sub) return `Coding · ${sub}`;
  }

  // 1. Look for 【Company】 in any path segment
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = parts[i].match(/【([^】]+)】/);
    if (m && m[1]) {
      const cleaned = cleanCompanyDisplay(m[1]);
      if (cleaned) return cleaned;
    }
  }

  // 2. Look for "Project Xxx（Company）"
  for (const seg of parts) {
    const pm = seg.match(/Project\s+[A-Za-z0-9_\-\s]+[（(]([^）)]+)[）)]/i);
    if (pm && pm[1]) {
      const cleaned = cleanCompanyDisplay(pm[1]);
      if (cleaned) return cleaned;
    }
  }

  // 3. For active / portfolio / dropped / lp, immediate folder is usually company name
  if (bucket === "active" || bucket === "portfolio" || bucket === "dropped" || bucket === "lp") {
    const bucketIdx = parts.findIndex(
      (p) =>
        /^0[1-7]-/.test(p) ||
        p === "Active Deals" ||
        p === "Portfolio" ||
        p === "Dropped Deals" ||
        p === "LP Relations"
    );
    if (bucketIdx !== -1 && parts.length > bucketIdx + 2) {
      const folder = parts[bucketIdx + 1];
      if (!CANONICAL_SECTORS.includes(folder)) {
        const cleaned = cleanCompanyDisplay(folder);
        if (cleaned) return cleaned;
      }
    }
  }

  return "";
}

export function extractCompany(
  path: string,
  bucket: BucketId,
  space: SpaceId,
  fm: Record<string, unknown> | undefined,
  tags: string[],
  profile: VaultProfile
): { company: string; companyKey: string } {
  // An explicit Hub assignment overrides even a folder-led workstream. Space,
  // bucket and physical ownership still come from the original path.
  if (typeof fm?.hub_project === "string" && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(fm.hub_project)) {
    const company = profile.canonicalCompany(cleanCompanyDisplay(fm.hub_project));
    const companyKey = makeCompanyKey(company);
    if (companyKey) return { company, companyKey };
  }
  if (profile.isDirect(path)) {
    return { company: profile.directProject, companyKey: makeCompanyKey(profile.directProject) };
  }
  if (path.startsWith("0. 个人一级投资/") || path.startsWith("Personal Investments/")) {
    const segs = path.split("/");
    if (segs.length >= 3) {
      const cleaned = cleanCompanyDisplay(segs[1]);
      if (cleaned) return { company: cleaned, companyKey: makeCompanyKey(cleaned) };
    }
  }

  const fromPath = extractCompanyFromPath(path, bucket, space);

  // For Eigen / Quant / Coding spaces, group by workstream/arc folder cleanly
  if (space === "Eigen" || space === "Quant" || space === "Coding") {
    if (fromPath) {
      return { company: fromPath, companyKey: makeCompanyKey(fromPath) };
    }
  }

  const candidates: string[] = [];

  if (fm) {
    const fmComp = cleanString(fm.company);
    if (fmComp) {
      const splitParts = fmComp
        .split(/[、,，;；/](?![^（(]*[）)])/) // not inside a bracket, which explains the one name before it
        .map((s) => s.trim())
        .filter(Boolean);
      if (splitParts.length > 1) {
        const matched = fromPath
          ? splitParts.find((p) => p.includes(fromPath) || fromPath.includes(p))
          : undefined;
        if (matched) candidates.push(matched);
        else candidates.push(splitParts[0]);
      } else {
        candidates.push(fmComp);
      }
    }
    const fmProj = cleanString(fm.project);
    if (fmProj) candidates.push(fmProj);
  }

  for (const t of tags) {
    if (t.startsWith("项目/")) candidates.push(t.slice(3));
  }

  if (fromPath) candidates.push(fromPath);

  for (const cand of candidates) {
    const cleaned = cleanCompanyDisplay(cand);
    if (cleaned) {
      const company = profile.canonicalCompany(cleaned);
      return { company, companyKey: makeCompanyKey(company) };
    }
  }

  return { company: "", companyKey: "" };
}

export function normalizeSector(
  path: string,
  space: SpaceId,
  rawSector: string,
  rawSubsector: string,
  tags: string[]
): { sector: string; subsector: string } {
  const parts = path.split("/");

  // Non-deal spaces get crisp top-level domain categories
  if (space === "Eigen") {
    return {
      sector: "Eigen Partner",
      subsector: parts.length >= 3 ? parts[1].replace(/^\d+\.\s*/, "").trim() : "",
    };
  }
  if (space === "Quant") {
    if (parts[0] === "OpenClaw") {
      return { sector: "OpenClaw", subsector: parts.length >= 3 ? parts[1] : "" };
    }
    return {
      sector: "Quant & Trading",
      subsector: parts.length >= 3 ? parts[1].replace(/^\d+(?:\.\d+)?\.\s*/, "").trim() : "",
    };
  }
  if (space === "Coding") {
    return {
      sector: "Coding & Tools",
      subsector: parts.length >= 3 ? parts[1].replace(/^\d+\.\s*/, "").trim() : "",
    };
  }
  if (space === "Daily") {
    return {
      sector: "Daily & Admin",
      subsector: parts.length >= 3 ? parts[1] : "",
    };
  }

  let folderSector = "";
  let folderSubsector = "";

  const bucketIdx = parts.findIndex(
    (p) =>
      p === "02-项目储备" ||
      p === "03-行业研究" ||
      p === "01-在手项目" ||
      p === "Deal Pipeline" ||
      p === "Industry Research"
  );
  if (bucketIdx !== -1 && parts.length > bucketIdx + 2) {
    const seg1 = parts[bucketIdx + 1];
    if (seg1 && !seg1.startsWith("【") && !seg1.startsWith("_")) {
      folderSector = seg1;
      if (parts.length > bucketIdx + 3) {
        const seg2 = parts[bucketIdx + 2];
        if (
          seg2 &&
          !seg2.startsWith("【") &&
          !seg2.startsWith("访谈") &&
          !seg2.startsWith("file") &&
          !seg2.startsWith("image")
        ) {
          folderSubsector = seg2;
        }
      }
    }
  }

  const mapTextToSector = (txt: string): string => {
    if (!txt) return "";
    const trimmed = txt.trim();
    const exact = CANONICAL_SECTORS.find((s) => s.toLowerCase() === trimmed.toLowerCase());
    if (exact) return exact;
    for (const [re, canonical] of SECTOR_MATCHERS) {
      if (re.test(trimmed)) return canonical;
    }
    return "";
  };

  const sector =
    mapTextToSector(folderSector) ||
    mapTextToSector(rawSector) ||
    mapTextToSector(rawSubsector) ||
    mapTextToSector(tags.join(" ")) ||
    mapTextToSector(path) ||
    "Others";

  let subsector = folderSubsector;
  if (!subsector && rawSubsector && rawSubsector.length <= 36) subsector = rawSubsector;
  if (!subsector && rawSector) {
    const paren = rawSector.match(/[（(]([^）)]{2,20})[）)]/);
    if (paren && paren[1]) subsector = paren[1].trim();
  }

  return { sector, subsector };
}

export function normalizeDocType(rawType: string, path: string, bucket: BucketId, space: SpaceId): DocTypeCategory {
  const t = rawType.toLowerCase();
  const lowPath = path.toLowerCase();

  if (bucket === "weekly_pb" && (lowPath.includes("周会") || lowPath.includes("复盘"))) return "weekly";
  if (t.includes("weekly") || t.includes("daily-briefing")) return "weekly";
  if (t.includes("portfolio")) return "portfolio";
  if (t.includes("expert") || lowPath.includes("专家")) return "expert";
  if (
    t.includes("due-diligence") ||
    t.includes("customer-interview") ||
    t.includes("competitor") ||
    t.includes("interview") ||
    lowPath.includes("尽调") ||
    lowPath.includes("访谈")
  ) {
    return "dd";
  }
  if (t.includes("meeting") || lowPath.includes("纪要") || lowPath.includes("交流") || lowPath.includes("路演"))
    return "meeting";
  if (t.includes("sourcing") || t.includes("screening") || lowPath.includes("初筛")) return "sourcing";
  if (t.includes("email")) return "email";
  if (t.includes("bp") || t.includes("ppt") || lowPath.includes("bp") || lowPath.includes("材料包")) return "bp";
  if (t.includes("research") || t.includes("regime") || bucket === "research" || space === "Quant") return "research";
  return "other";
}

export function parseDate(fm: Record<string, unknown> | undefined, basename: string, mtime: number): {
  date: string;
  dateMs: number;
  hasExplicitDate: boolean;
} {
  const tryStr = (val: unknown): string => {
    if (!val) return "";
    if (val instanceof Date && !isNaN(val.getTime())) return val.toISOString().slice(0, 10);
    const s = String(val).trim();
    const iso = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (iso) {
      const y = Number(iso[1]);
      const m = Number(iso[2]);
      const d = Number(iso[3]);
      if (y >= 2018 && y <= 2035 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
    }
    const compact = s.match(/(?:^|[^\d])(20[123]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[^\d])/);
    if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
    return "";
  };

  let dateStr = "";
  if (fm) {
    dateStr = tryStr(fm.date) || tryStr(fm.published) || tryStr(fm.imported) || tryStr(fm.created);
  }
  if (!dateStr) dateStr = tryStr(basename);

  if (dateStr) {
    const ms = Date.parse(dateStr + "T00:00:00");
    if (!isNaN(ms)) {
      // The date is authoritative. A real edit time on that same local day
      // keeps a fresh entry ahead of undated notes from earlier in the day.
      const sameDay = new Date(mtime).setHours(0, 0, 0, 0) === ms;
      return { date: dateStr, dateMs: sameDay ? mtime : ms, hasExplicitDate: true };
    }
  }

  return { date: "", dateMs: mtime, hasExplicitDate: false };
}

const REVIEWED = /(?:(?:复核|复审|校对|核验)通过|已(?:复核|复审|校对))(?:完成|完毕|无误)?(.*)$/;
/** What can follow a finished review: a version, a date, someone in brackets, what was done next, and marks. */
const CLOSING = /^(?:一遍|全文|并.*|[、/]\s*已.*|[:：]\s*无误|\s*v\d\S*|\s*[\d./年月日-]+|\s*[（(].*[)）])?[^\p{L}\p{N}%％]*$/u;
const PARTLY = /[第仅除章节页前后]|大纲|摘要|要点|数字/;

/** A finished review recorded in the note outranks a file name that was never changed back.
 * Anything that is planned, partial or denied is not finished. */
function reviewDone(status: string): boolean {
  if (/待[^；，。;,]{0,6}(?:确认|核|审(?![议批])|校)/.test(status)) return false;
  return status.split(/[；，。;,\n]/).some(part => {
    const text = part.trim(), rest = REVIEWED.exec(text)?.[1];
    if (/(?:^|[_-])reviewed$/i.test(text)) return !/(?:^|[_-])(?:not|never|be|partially|partly|half)[_-]/i.test(text);
    return rest !== undefined && CLOSING.test(rest) && !PARTLY.test(rest) && !/[未没尚]|部分|一半/.test(text);
  });
}

export function parseNoteRecord(file: TFile, cache: CachedMetadata | null, profile: VaultProfile): NoteRecord {
  const fm = cache?.frontmatter as Record<string, unknown> | undefined;
  const path = file.path;
  const basename = file.basename;
  const directInvestment = profile.isDirect(path);
  const space = directInvestment ? "Deals" : detectSpace(path);
  const member = profile.member(path, fm?.owner);
  const bucket = directInvestment ? "pipeline" : detectBucket(path);

  const fmTags = extractStringArray(fm?.tags);
  const inlineTags = (cache?.tags || []).map((t) => t.tag.replace(/^#/, ""));
  const tags = Array.from(new Set([...fmTags, ...inlineTags]));

  const rawType = cleanString(fm?.type);
  const rawSector = cleanString(fm?.sector);
  const rawSubsector = cleanString(fm?.subsector);
  const reviewStatus = cleanString(fm?.review_status);
  const stageNote = cleanString(fm?.stage) || cleanString(fm?.status) || cleanString(fm?.regime);
  const { participants, contacts } = peopleMetadata(fm);
  const title = cleanString(fm?.title) || basename;

  const isIndexOrUtility =
    rawType === "index" ||
    rawType === "project-index" ||
    basename === "索引" ||
    basename === "项目总索引" ||
    basename === "工作台" ||
    basename === "团队工作台" ||
    basename.endsWith("索引") ||
    basename.endsWith("协作入口") ||
    basename === "说明";

  const { company, companyKey } = isIndexOrUtility
    ? { company: "", companyKey: "" }
    : extractCompany(path, bucket, space, fm, tags, profile);

  const { sector, subsector } = normalizeSector(path, space, rawSector, rawSubsector, tags);
  const docType = normalizeDocType(rawType, path, bucket, space);
  const { date, dateMs, hasExplicitDate } = parseDate(fm, basename, file.stat.mtime);

  let hasSetMe = false;
  if (fm) {
    for (const v of Object.values(fm)) {
      if (typeof v === "string" && v.includes("SET-ME")) {
        hasSetMe = true;
        break;
      }
    }
  }

  const needsReview =
    !isIndexOrUtility &&
    (hasSetMe ||
      /待.*复核|待核|含混|未经录音|未独立复核|draft/i.test(reviewStatus) ||
      (/日期待核|待核|待确认/.test(basename) && !reviewDone(reviewStatus)));

  return {
    path,
    basename,
    title,
    member,
    space,
    bucket,
    sector,
    subsector,
    rawSector,
    company,
    companyKey,
    docType,
    rawType,
    date,
    dateMs,
    hasExplicitDate,
    mtime: file.stat.mtime,
    participants,
    contacts,
    tags,
    stageNote: stageNote.length > 140 ? stageNote.slice(0, 140) + "…" : stageNote,
    reviewStatus,
    needsReview,
    hasSetMe,
    directInvestment,
    isIndexOrUtility,
  };
}

const ATTACHMENT_EXTS = new Set(["pdf", "docx", "doc", "pptx", "ppt", "xlsx", "xls", "m4a", "webm", "mp3", "wav", "html"]);

export function parseAttachmentRecord(file: TFile, profile: VaultProfile): AttachmentRecord | null {
  const ext = file.extension.toLowerCase();
  if (!ATTACHMENT_EXTS.has(ext) && !PROJECT_IMAGES.has(ext)) return null;
  if (shouldIgnorePath(file.path)) return null;

  const direct = profile.isDirect(file.path);
  const space = direct ? "Deals" : detectSpace(file.path);
  const member = profile.member(file.path);
  const bucket = direct ? "pipeline" : detectBucket(file.path);
  const companyDisplay = direct ? profile.directProject : profile.canonicalCompany(extractCompanyFromPath(file.path, bucket, space));
  const companyKey = companyDisplay ? makeCompanyKey(companyDisplay) : "";

  // Inbox photos already have a lightweight queue entry. Avoid retaining
  // an attachment record for every unrelated screenshot in the vault.
  if (!companyKey && PROJECT_IMAGES.has(ext)) return null;
  return {
    path: file.path,
    name: file.name,
    ext,
    size: file.stat.size,
    mtime: file.stat.mtime,
    member,
    space,
    bucket,
    companyKey,
    companyDisplay,
  };
}
