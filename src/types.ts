import type { FollowUp } from "./workflow";

export type VaultMode = "cdh" | "general";
export type VaultModeSetting = "auto" | VaultMode;

export type MemberId = string;
export type SpaceId = "Eigen" | "Quant" | "Deals" | "Coding" | "Daily" | "Other";

export type BucketId =
  | "active"
  | "pipeline"
  | "portfolio"
  | "research"
  | "weekly_pb"
  | "lp"
  | "dropped"
  | "internal"
  | "other";

export type BoardStage = "sourcing" | "dd" | "active" | "portfolio" | "dropped";

export type DocTypeCategory =
  | "meeting"
  | "sourcing"
  | "dd"
  | "expert"
  | "portfolio"
  | "research"
  | "email"
  | "bp"
  | "weekly"
  | "other";

export interface NoteRecord {
  path: string;
  basename: string;
  title: string;
  member: MemberId;
  space: SpaceId;
  bucket: BucketId;
  sector: string;
  subsector: string;
  rawSector: string;
  company: string;
  companyKey: string;
  docType: DocTypeCategory;
  rawType: string;
  date: string;
  dateMs: number;
  hasExplicitDate: boolean;
  mtime: number;
  participants: string[];
  contacts?: string[];
  tags: string[];
  stageNote: string;
  reviewStatus: string;
  needsReview: boolean;
  hasSetMe: boolean;
  directInvestment: boolean;
  isIndexOrUtility: boolean;
}

export interface AttachmentRecord {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  member: MemberId;
  space: SpaceId;
  bucket: BucketId;
  companyKey: string;
  companyDisplay: string;
}

export interface CompanyEntity {
  key: string;
  name: string;
  aliases: string[];
  primaryBucket: BucketId;
  buckets: BucketId[];
  primarySpace: SpaceId;
  spaces: SpaceId[];
  members: MemberId[];
  sector: string;
  subsector: string;
  noteCount: number;
  attachmentCount: number;
  latestDate: string;
  latestDateMs: number;
  earliestDate: string;
  stageNote: string;
  hasConflict: boolean;
  isCrossMember: boolean;
  needsReviewCount: number;
  notes: NoteRecord[];
  attachments: AttachmentRecord[];
  /** The spellings of the name that share this card, the plain one first. */
  joined?: JoinedName[];
}

export interface JoinedName { key: string; name: string; count: number; stage(mode: VaultMode): BoardStage }

export interface SearchFilter {
  query: string;
  bucket: BucketId | "all";
  member: MemberId | "all" | "cross";
  space: SpaceId | "CodingDaily" | "all";
  sector: string;
  subsector: string;
  docType: DocTypeCategory | "all" | "with_attachments";
  days: number;
  onlyNeedsReview: boolean;
  groupByCompany: boolean;
  includeBody?: boolean;
}

export interface SearchNoteHit {
  note: NoteRecord;
  score: number;
  snippet: string;
  /** A word of the query is only in the text, so the row should show where. */
  inText: boolean;
}

export interface SearchCompanyHit {
  company: CompanyEntity;
  score: number;
  matchingNotes: SearchNoteHit[];
}

export interface PluginSettings {
  vaultMode: VaultModeSetting;
  openOnStartup: boolean;
  enableFullTextIndex: boolean;
  showIndexUtilityNotesInSearch: boolean;
  showCalendarStripOnBoard: boolean;
  hideHolidayCalendars: boolean;
  defaultTimeWindowDays: number;
  stageOverrides: Record<string, BoardStage>;
  pinnedCompanies: string[];
  companyMemos: Record<string, string>;
  followUps: Record<string, FollowUp[]>;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  vaultMode: "auto",
  openOnStartup: true,
  enableFullTextIndex: true,
  showIndexUtilityNotesInSearch: false,
  showCalendarStripOnBoard: true,
  hideHolidayCalendars: true,
  defaultTimeWindowDays: 30,
  stageOverrides: {},
  pinnedCompanies: [],
  companyMemos: {},
  followUps: {},
};

export const BOARD_STAGES: BoardStage[] = [
  "sourcing",
  "dd",
  "active",
  "portfolio",
  "dropped",
];

export interface StageMeta {
  label: string;
  shortLabel: string;
  subtitle: string;
  folderBucket: BucketId;
  folderName: string;
  dotColor: string;
}

export const BOARD_STAGE_META: Record<BoardStage, StageMeta> = {
  sourcing: {
    label: "项目储备",
    shortLabel: "储备",
    subtitle: "90天活跃初筛",
    folderBucket: "pipeline",
    folderName: "02-项目储备",
    dotColor: "#ff9f0a",
  },
  dd: {
    label: "重点跟进 / DD",
    shortLabel: "重点跟进",
    subtitle: "深入访谈与尽调",
    folderBucket: "pipeline",
    folderName: "02-项目储备",
    dotColor: "#af52de",
  },
  active: {
    label: "在手立项",
    shortLabel: "在手",
    subtitle: "01-在手项目 / IC",
    folderBucket: "active",
    folderName: "01-在手项目",
    dotColor: "#34c759",
  },
  portfolio: {
    label: "投后管理",
    shortLabel: "投后",
    subtitle: "05-已投企业",
    folderBucket: "portfolio",
    folderName: "05-投后管理",
    dotColor: "#0a84ff",
  },
  dropped: {
    label: "已放弃 / Pass",
    shortLabel: "已放弃",
    subtitle: "07-归档记录",
    folderBucket: "dropped",
    folderName: "07-已放弃项目",
    dotColor: "#8e8e93",
  },
};

export const GENERAL_STAGE_META: Record<Exclude<BoardStage, "sourcing">, StageMeta> = {
  active: {
    label: "CDH 重点推进",
    shortLabel: "CDH重点",
    subtitle: "CDH 在手 / 储备 / 投后",
    folderBucket: "active",
    folderName: "Active Deals",
    dotColor: "#34c759",
  },
  dd: {
    label: "Eigen Partner",
    shortLabel: "Eigen",
    subtitle: "基金筹备与控制面",
    folderBucket: "pipeline",
    folderName: "0. Eigen Partner",
    dotColor: "#af52de",
  },
  portfolio: {
    label: "个人一级投资",
    shortLabel: "个人一级",
    subtitle: "个人直投与项目资料",
    folderBucket: "portfolio",
    folderName: "0. 个人一级投资",
    dotColor: "#0a84ff",
  },
  dropped: {
    label: "研究 / 工具 / 归档",
    shortLabel: "研究与归档",
    subtitle: "Quant / Coding / Daily / 已放弃",
    folderBucket: "dropped",
    folderName: "Dropped Deals",
    dotColor: "#8e8e93",
  },
};

export const GENERAL_BOARD_ORDER: BoardStage[] = ["active", "dd", "portfolio", "dropped"];

export function getStageMeta(mode: VaultMode, stage: BoardStage): StageMeta {
  if (mode === "cdh") return BOARD_STAGE_META[stage];
  return GENERAL_STAGE_META[stage === "sourcing" ? "dropped" : stage];
}

export function getBoardStageOrder(mode: VaultMode): BoardStage[] {
  return mode === "general" ? GENERAL_BOARD_ORDER : BOARD_STAGES;
}

export const SPACE_META: Record<SpaceId, { label: string; shortLabel: string; color: string }> = {
  Eigen: { label: "Eigen Partner", shortLabel: "Eigen", color: "#af52de" },
  Quant: { label: "Quant & OpenClaw", shortLabel: "Quant", color: "#ff9f0a" },
  Deals: { label: "投资 & CDH", shortLabel: "投资", color: "#0a84ff" },
  Coding: { label: "Coding & Tools", shortLabel: "Coding", color: "#34c759" },
  Daily: { label: "Daily & Admin", shortLabel: "日常", color: "#8e8e93" },
  Other: { label: "其他", shortLabel: "其他", color: "#8e8e93" },
};

export const SPACE_LIST: SpaceId[] = ["Eigen", "Quant", "Deals", "Coding", "Daily"];

export const BUCKET_META: Record<
  BucketId,
  { label: string; shortLabel: string; priority: number; colorVar: string }
> = {
  active: { label: "在手项目", shortLabel: "在手", priority: 1, colorVar: "var(--cdh-active)" },
  portfolio: { label: "投后管理", shortLabel: "投后", priority: 2, colorVar: "var(--cdh-portfolio)" },
  pipeline: { label: "项目储备", shortLabel: "储备", priority: 3, colorVar: "var(--cdh-pipeline)" },
  weekly_pb: { label: "周会 / PB / IM", shortLabel: "PB/周会", priority: 4, colorVar: "var(--cdh-pb)" },
  research: { label: "行业研究", shortLabel: "行研", priority: 5, colorVar: "var(--cdh-research)" },
  lp: { label: "LP 关系", shortLabel: "LP", priority: 6, colorVar: "var(--cdh-lp)" },
  dropped: { label: "已放弃项目", shortLabel: "已放弃", priority: 7, colorVar: "var(--cdh-dropped)" },
  internal: { label: "内部事务", shortLabel: "内部", priority: 8, colorVar: "var(--cdh-muted)" },
  other: { label: "其他 / 剪藏", shortLabel: "其他", priority: 9, colorVar: "var(--cdh-muted)" },
};

export const DOC_TYPE_LABELS: Record<DocTypeCategory, string> = {
  meeting: "会议纪要",
  sourcing: "项目初筛",
  dd: "尽调 / 访谈",
  expert: "专家交流",
  portfolio: "投后回顾",
  research: "行业 / 策略研究",
  email: "邮件归档",
  bp: "BP / 资料",
  weekly: "周会 / 复盘",
  other: "其他",
};


export const CANONICAL_SECTORS: string[] = [
  "Semiconductors",
  "AI & Computing",
  "Nuclear",
  "Aerospace & Defense",
  "Robotics",
  "Battery",
  "Solar",
  "ESS",
  "Hydrogen",
  "Grid & Power",
  "EV & Services",
  "New Material",
  "Energy Services",
  "Industrial IOT",
  "AI for Science",
  "Bio",
  "CCUS + Market",
  "Low Altitude Economy",
  "Quantum Computing",
  "Others",
];

export const GENERAL_SECTORS: string[] = [
  "Eigen Partner",
  "Quant & Trading",
  "OpenClaw",
  "Coding & Tools",
  "Daily & Admin",
  ...CANONICAL_SECTORS,
];

export function bucketToDefaultStage(bucket: BucketId): BoardStage {
  switch (bucket) {
    case "active":
      return "active";
    case "portfolio":
      return "portfolio";
    case "dropped":
      return "dropped";
    default:
      return "sourcing";
  }
}

export function isPersonalPrimaryEntity(entity: CompanyEntity): boolean {

  return entity.notes.some(
    (n) =>
      n.directInvestment ||
      n.path.startsWith("0. 个人一级投资/") ||
      n.path.startsWith("Personal Investments/") ||
      n.tags.some((t) => t === "个人一级投资" || t === "personal-primary")
  );
}

export function entityToDefaultStage(entity: CompanyEntity, mode: VaultMode): BoardStage {
  if (mode === "cdh") {
    return bucketToDefaultStage(entity.primaryBucket);
  }
  if (entity.primarySpace === "Eigen") return "dd";
  if (entity.primarySpace === "Quant") return "dropped";
  if (isPersonalPrimaryEntity(entity)) return "portfolio";
  if (
    entity.primaryBucket === "active" ||
    entity.primaryBucket === "portfolio" ||
    entity.primaryBucket === "pipeline"
  ) {
    return "active";
  }
  return "dropped";
}
