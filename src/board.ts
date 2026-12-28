import { BoardStage, CompanyEntity, MemberId, SpaceId, VaultMode, getBoardStageOrder } from "./types";
import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import type { FollowUp } from "./workflow";
import { localDay } from "./ui";

export const SORT_LABELS = {
  recent: "最近更新", due: "跟进日期", meeting: "下次会议", oldest: "最久未更新", notes: "笔记最多", name: "名称排序",
};
export const SCOPE_LABELS = {
  all: "全部项目", actions: "有待办", due: "今天与逾期", waiting: "等回复", decision: "待决策", focus: "今日重点",
  meetings: "未来 7 天有会议", changes: "未读动态", teammates: "成员新动态", later: "稍后处理",
  pinned: "已置顶", memo: "有备忘", review: "待复核", files: "有附件", quiet: "需要跟进", week: "近 7 天更新", moved: "手动调整阶段",
};
export type BoardSort = keyof typeof SORT_LABELS;
export type BoardScope = keyof typeof SCOPE_LABELS;
export interface BoardFilters {
  query: string;
  member: MemberId | "all" | "cross";
  space: SpaceId | "all";
  sector: string;
  scope: BoardScope;
  stage: BoardStage | null;
  history: boolean;
}

export function clearFilters(): BoardFilters {
  return { query: "", member: "all", space: "all", sector: "all", scope: "all", stage: null, history: false };
}

export function hasCriteria(f: BoardFilters): boolean {
  return !!f.query.trim() || f.member !== "all" || f.space !== "all" || f.sector !== "all" || f.scope !== "all";
}

export function followUpDays(mode: VaultMode, stage: BoardStage): number {
  if (mode === "general") return 14;
  return stage === "dd" ? 7 : stage === "portfolio" ? 30 : 14;
}

/** Use the same exclusions in the brief, agenda and board, including a
 * recent change of stage or an already scheduled call on another device. */
export function quietProjects(plugin: CdhDealHubPlugin, now: number) {
  const mode = plugin.getVaultMode();
  const recentStages = new Map<string, number>();
  for (const { key, at } of plugin.work.state.stages) {
    if (!recentStages.has(key)) recentStages.set(key, at);
  }
  const scheduled = new Set<string>();
  for (const event of plugin.calendarData.events) {
    if (event.matchedCompany && event.endMs > now) scheduled.add(event.matchedCompany.key);
  }
  return (c: CompanyEntity, stage: BoardStage): boolean => {
    if (stage === "dropped" || stage === "sourcing" || scheduled.has(c.key)) return false;
    const cutoff = now - followUpDays(mode, stage) * 86400_000;
    if (c.latestDateMs >= cutoff || (recentStages.get(c.key) ?? 0) >= cutoff) return false;
    if (mode === "general" && stage === "active" && c.primaryBucket === "pipeline" && c.latestDateMs < now - 90 * 86400_000) return false;
    return !plugin.settings.followUps[c.key]?.some(a => a.completedAt >= cutoff || (!a.completedAt && a.due));
  };
}

function matches(c: CompanyEntity, stage: BoardStage, f: BoardFilters, terms: string[], pinned: boolean, plugin: CdhDealHubPlugin, now: number): boolean {
  if (f.stage && stage !== f.stage) return false;
  if (f.sector !== "all" && c.sector !== f.sector) return false;
  if (f.space !== "all" && !c.spaces.includes(f.space)) return false;
  if (f.member === "cross" ? !c.isCrossMember : f.member !== "all" && !c.members.includes(f.member)) return false;
  if (f.scope === "pinned" && !pinned) return false;
  if (f.scope === "memo" && !plugin.getCompanyMemo(c.key)) return false;
  if (f.scope === "review" && !c.needsReviewCount) return false;
  if (f.scope === "files" && !c.attachmentCount) return false;
  if (f.scope === "moved" && !Object.hasOwn(plugin.settings.stageOverrides, c.key)) return false;
  if (f.scope === "later" && !plugin.activity.later.has(c.key)) return false;
  if (f.scope === "week" && c.latestDateMs < now - 7 * 86400_000) return false;
  if (terms.length) {
    const actions = plugin.settings.followUps[c.key];
    const tasks = actions?.filter(a => !a.completedAt).map(a => a.text).join(" ") ?? "";
    const text = `${c.name} ${c.aliases.join(" ")} ${c.sector} ${c.subsector} ${c.stageNote} ${plugin.getCompanyMemo(c.key)} ${tasks}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  }
  return true;
}

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export interface Board {
  lanes: Map<BoardStage, { visible: number; total: number; items: CompanyEntity[] }>;
  count: number;
  limitedStage: BoardStage;
  includeHistory: boolean;
  scope?: BoardScope;
  pinned?: ReadonlySet<string>;
  meetings?: ReadonlyMap<string, CalendarEventItem>;
  selectedActions?: ReadonlyMap<string, FollowUp | undefined>;
}

/** Keep in-progress calls until they end. A feed refresh need not be in start-time order. */
export function liveBoardMeeting(event: CalendarEventItem, now: number): boolean {
  return !!event.isWorkMeeting && !event.archived && !event.dateOnly && !event.allDay && !event.isHoliday &&
    event.review?.state !== "skipped" && event.endMs > now;
}

function upcoming(plugin: CdhDealHubPlugin, now: number) {
  if (!plugin.feed.available || plugin.calendarData.error) return;
  const meetings = new Map<string, CalendarEventItem>();
  for (const event of plugin.calendarData.events) {
    const key = event.matchedCompany?.key;
    if (!key || !liveBoardMeeting(event, now)) continue;
    const first = meetings.get(key);
    if (!first || event.startMs < first.startMs) meetings.set(key, event);
  }
  return meetings;
}

function comparator(plugin: CdhDealHubPlugin, board: Board, sort: BoardSort, meetings?: Board["meetings"]) {
  const { pinned, selectedActions } = board;
  const { followUps } = plugin.settings;
  return (a: CompanyEntity, b: CompanyEntity): number => {
    if (pinned) {
      const pin = Number(pinned.has(b.key)) - Number(pinned.has(a.key));
      if (pin) return pin;
    }
    if (sort === "due") {
      const first = selectedActions?.get(a.key) ?? followUps[a.key]?.[0];
      const second = selectedActions?.get(b.key) ?? followUps[b.key]?.[0];
      const aDay = !first || first.completedAt ? "z" : first.due || "x";
      const bDay = !second || second.completedAt ? "z" : second.due || "x";
      if (aDay !== bDay) return aDay < bDay ? -1 : 1;
    }
    if (sort === "meeting" && meetings) {
      const left = meetings.get(a.key)?.startMs ?? Infinity;
      const right = meetings.get(b.key)?.startMs ?? Infinity;
      if (left !== right) return left - right;
    }
    if (sort === "name") return collator.compare(a.name, b.name);
    if (sort === "oldest") return a.latestDateMs - b.latestDateMs;
    if (sort === "notes") return b.noteCount - a.noteCount || b.latestDateMs - a.latestDateMs;
    return b.latestDateMs - a.latestDateMs || b.noteCount - a.noteCount;
  };
}

/** One array of references for the pager; never overwrite the lane order or re-query the index. */
export function boardListData(plugin: CdhDealHubPlugin, board: Board, sort: BoardSort) {
  const meetings = plugin.feed.available && !plugin.calendarData.error
    ? board.meetings ?? upcoming(plugin, Date.now()) : undefined;
  const items = new Array<CompanyEntity>(board.count);
  let i = 0;
  for (const lane of board.lanes.values()) for (const item of lane.items) items[i++] = item;
  items.sort(comparator(plugin, board, sort, meetings));
  return { items, meetings };
}

/** One pass over effective stages. The ribbon and the lanes share the same default scope. */
export function buildBoard(plugin: CdhDealHubPlugin, mode: VaultMode, filters: BoardFilters, sort: BoardSort, sortLanes = true): Board {
  const now = Date.now();
  const { scope } = filters;
  const today = scope === "due" || scope === "focus" ? localDay(new Date(now)) : "";
  const followUps = plugin.settings.followUps;
  const recent = now - 90 * 86400_000;
  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const quiet = filters.scope === "quiet" ? quietProjects(plugin, now) : null;
  const pinned = plugin.settings.pinnedCompanies.length ? new Set(plugin.settings.pinnedCompanies) : undefined;
  const stages = getBoardStageOrder(mode);
  const lanes = new Map(stages.map((stage) => [stage, { visible: 0, total: 0, items: [] as CompanyEntity[] }]));
  const includeHistory = filters.history || hasCriteria(filters);
  const limitedStage = mode === "general" ? "active" : "sourcing";
  const board: Board = { lanes, count: 0, limitedStage, includeHistory, pinned, scope };
  const selected = scope === "waiting" || scope === "decision" || scope === "focus"
    ? new Map<string, FollowUp | undefined>() : undefined;
  if (selected) {
    board.selectedActions = selected;
    // Resolve the few ranked references, not every action across the vault. A project
    // reference alone keeps its regular first action; a focused action takes priority.
    if (scope === "focus") for (const { key, id } of plugin.work.plan.focus(today)) {
      if (selected.get(key)) continue;
      const action = id && Object.hasOwn(followUps, key) ? followUps[key].find(a => a.id === id && !a.completedAt) : undefined;
      if (!id || action) selected.set(key, action);
    }
  }
  if (scope === "meetings" || sort === "meeting") board.meetings = upcoming(plugin, now);
  let cutoff = 0;
  if (scope === "meetings") {
    const end = new Date(now);
    end.setDate(end.getDate() + 7);
    cutoff = end.setHours(0, 0, 0, 0);
  }
  for (const c of plugin.engine.getAllCompanies()) {
    const stage = plugin.getEffectiveStage(c);
    const lane = lanes.get(stage)!;
    lane.total++;
    const pin = pinned?.has(c.key) ?? false;
    const action = followUps[c.key]?.[0];
    const open = action && !action.completedAt;
    const show = stage !== limitedStage || c.latestDateMs >= recent || pin || open ||
      (plugin.devices.stageOnly && Object.hasOwn(plugin.settings.stageOverrides, c.key)) ||
      (mode === "general" && (c.primaryBucket === "active" || c.primaryBucket === "portfolio")) ||
      plugin.isStageOverridden(c);
    if (show) lane.visible++;
    if (!show && !includeHistory) continue;
    if (filters.scope === "actions" && !open) continue;
    if (filters.scope === "due" && !(open && action.due && action.due <= today)) continue;
    if (scope === "meetings" && (board.meetings?.get(c.key)?.startMs ?? Infinity) >= cutoff) continue;
    if (scope === "focus" && !selected?.has(c.key)) continue;
    if (filters.scope === "changes" || filters.scope === "teammates") {
      const updates = plugin.activity.changes.get(c.key);
      if (!updates?.some(item => {
        if (filters.scope === "teammates" && (item.member === plugin.profile.owner || item.member === "Other")) return false;
        return filters.member === "all" || filters.member === "cross" || filters.member === item.member;
      })) continue;
    }
    if ((quiet && !quiet(c, stage)) || !matches(c, stage, filters, terms, pin, plugin, now)) continue;
    if (selected && scope !== "focus") {
      // The first open action may not be the one that put this project in the scope.
      if (!Object.hasOwn(followUps, c.key)) continue;
      const match = followUps[c.key].find(a => !a.completedAt && plugin.work.plan.state(c.key, a.id) === scope);
      if (!match) continue;
      selected.set(c.key, match);
    }
    lane.items.push(c);
    board.count++;
  }
  // The list orders the combined result once instead of sorting each lane first.
  if (sortLanes && (sort !== "recent" || pinned)) {
    const compare = comparator(plugin, board, sort, board.meetings);
    for (const lane of lanes.values()) lane.items.sort(compare);
  }
  return board;
}

