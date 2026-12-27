import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import type { BoardStage, CompanyEntity } from "./types";
import { getStageMeta } from "./types";
import { changeSummary, compareActions, type FollowUp } from "./workflow";
import type { ActionState, FocusRef } from "./dayPlan";
import { followUpDays, quietProjects } from "./board";
import { pendingMeeting } from "./meetingArchive";
import { localDay, renderBatch } from "./ui";

export interface ActionEntry { key: string; action: FollowUp }
export type ActionFilter = ActionState | "open" | "done";

export function actionEntries(items: Record<string, FollowUp[]>, includeDone: boolean): ActionEntry[] {
  const entries: ActionEntry[] = [];
  for (const [key, group] of Object.entries(items)) {
    for (const action of group) if (includeDone || !action.completedAt) entries.push({ key, action });
  }
  return entries.sort((a, b) => compareActions(a.action, b.action));
}

export function liveFocus(items: Record<string, FollowUp[]>, refs: readonly FocusRef[]): FocusRef[] {
  return refs.filter(({ key, id }) => !id || (Object.hasOwn(items, key) && items[key].some(a => a.id === id && !a.completedAt)));
}

export interface DayGroup {
  key: string;
  actions: FollowUp[];
  meetings: CalendarEventItem[];
  updates: number;
}

/** One home per signal, not one task per project. Never mark the source read
 * or claim a meeting because a title or note happens to look similar. */
export function todayQueue(plugin: CdhDealHubPlugin, day: string, pending: readonly CalendarEventItem[], rail: ReadonlySet<string>) {
  const { work: { plan, today: { hidden } }, settings: { followUps } } = plugin;
  const showTasks = !hidden.includes("due"), showFeed = !hidden.includes("feed");
  const focus: DayGroup[] = [], due: DayGroup[] = [], meetings: DayGroup[] = [];
  const owners = new Map<string, DayGroup>();
  const group = (list: DayGroup[], key: string) => {
    const result: DayGroup = { key, actions: [], meetings: [], updates: 0 };
    list.push(result);
    if (key && list !== focus) owners.set(key, result);
    return result;
  };
  const selected = new Set<FollowUp>();
  if (showTasks) for (const { key, id } of liveFocus(followUps, plan.focus(day))) {
    const row = group(focus, key);
    if (id) {
      const action = followUps[key].find(a => a.id === id)!;
      selected.add(action);
      row.actions.push(action);
    }
  }
  let late = 0, dueCount = 0, waiting = 0, decision = 0;
  const tasks: ActionEntry[] = [];
  for (const [key, list] of Object.entries(followUps)) {
    for (const action of list) {
      if (action.completedAt) continue;
      const state = plan.state(key, action.id);
      if (state === "waiting") waiting++;
      if (state === "decision") decision++;
      if (!action.due || action.due > day) continue;
      dueCount++;
      if (action.due < day) late++;
      if (showTasks && !selected.has(action)) tasks.push({ key, action });
    }
  }
  // Rank a project by its earliest deadline. A second task stays independently actionable.
  tasks.sort((a, b) => compareActions(a.action, b.action));
  for (const { key, action } of tasks) {
    const row = owners.get(key) ?? group(due, key);
    row.actions.push(action);
  }
  for (const row of focus) if (!owners.has(row.key)) owners.set(row.key, row);
  if (!hidden.includes("meetings")) {
    const seen = new Set(rail);
    for (const event of pending) {
      if (!pendingMeeting(event) || seen.has(event.id)) continue;
      seen.add(event.id);
      const key = event.matchedCompany?.key ?? "";
      const row = owners.get(key) ?? group(meetings, key);
      row.meetings.push(event);
    }
  }
  const folded = new Set<string>();
  if (showFeed) for (const [key, row] of owners) {
    const changes = plugin.activity.changes.get(key);
    if (changes?.length && plugin.engine.getCompany(key)) {
      row.updates = changes.length;
      folded.add(key);
    }
  }
  return { focus, due, meetings, folded, represented: owners, late, dueCount, remaining: tasks.length, waiting, decision };
}

export type TodayQueue = ReturnType<typeof todayQueue>;

interface Lead {
  company: CompanyEntity;
  stage: BoardStage;
  rank: number;
  at: number;
  reason: string;
}

/** The radar explains the signal, not an invented probability of investment. */
export function projectRadar(plugin: CdhDealHubPlugin, now: number, limit: number, today?: TodayQueue) {
  const mode = plugin.getVaultMode();
  const quiet = quietProjects(plugin, now);
  const pins = new Set(plugin.settings.pinnedCompanies);
  const leads: Lead[] = [];
  let waiting = 0;
  for (const company of plugin.engine.getAllCompanies()) {
    const { key } = company;
    const stage = plugin.getEffectiveStage(company);
    if (stage === "dropped" || (stage === "sourcing" && !pins.has(key))) continue;
    const changes = plugin.activity.changes.get(key);
    const stale = quiet(company, stage);
    if (stale) waiting++;
    if (today && (today.represented.has(key) || (changes?.length && !plugin.work.today.hidden.includes("feed")))) continue;
    const important = pins.has(key) || stage === "dd" || stage === "active";
    const edited = Object.hasOwn(plugin.settings.stageOverrides, key);
    if (!changes?.length && !stale && !edited && !pins.has(key)) continue;
    const rank = (changes?.length ? 8 : 0) + (important ? 3 : 0) + (stale ? 2 : 0) + Number(edited);
    const at = changes?.[0]?.mtime ?? company.latestDateMs;
    let slot = 0;
    while (slot < leads.length && (leads[slot].rank > rank || (leads[slot].rank === rank && leads[slot].at >= at))) slot++;
    if (slot >= limit) continue;
    const reason = changes?.length ? changeSummary(changes, plugin.profile.owner)
      : stale ? `已到 ${followUpDays(mode, stage)} 天跟进周期` : pins.has(key) ? "已置顶" : "手动调整阶段";
    leads.splice(slot, 0, { company, stage, rank, at, reason });
    if (leads.length > limit) leads.pop();
  }
  return { leads, waiting };
}

export function weekStart(now: Date): number {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  return monday.getTime();
}

interface WeekItem { time: number; title: string; detail: string; run: () => void }

/** Construct only on expansion. Keep this device's history separate from other
 * devices' receipt times. Nothing here reads bodies or writes a weekly note. */
export function renderWeek(host: HTMLElement, plugin: CdhDealHubPlugin, options: {
  project(key: string): void;
  meeting(event: CalendarEventItem): void;
  open(path: string): void;
}) {
  const now = new Date(), end = now.getTime(), start = weekStart(now);
  const inWeek = (t: number) => t >= start && t <= end;
  const mode = plugin.getVaultMode();
  const section = (title: string, rows: WeekItem[], empty: string) => {
    const box = host.createEl("details", { cls: "cdh-week-group" });
    box.createEl("summary", { text: `${title} · ${rows.length}` });
    const list = box.createDiv();
    box.addEventListener("toggle", () => {
      if (!box.open) { list.empty(); return; }
      if (list.childElementCount) return;
      if (!rows.length) { list.createDiv({ cls: "cdh-day-clear", text: empty }); return; }
      rows.sort((a, b) => b.time - a.time);
      renderBatch(list, rows, 6, item => {
        const row = list.createEl("button", { cls: "cdh-week-item" });
        row.createSpan({ text: localDay(new Date(item.time)).slice(5), cls: "cdh-note-date" });
        const body = row.createSpan();
        body.createSpan({ text: item.title, cls: "cdh-fr-name" });
        body.createSpan({ text: item.detail, cls: "cdh-muted-text" });
        row.addEventListener("click", item.run);
      });
    });
  };
  const first = localDay(new Date(start));
  host.createDiv({ cls: "cdh-week-caption", text: `${first.slice(5)} 至今天 · 仅本库，阶段按本机操作或接收时间统计` });
  const moves: WeekItem[] = [], done: WeekItem[] = [], materials: WeekItem[] = [], meetings: WeekItem[] = [];
  for (const item of plugin.work.state.stages) {
    if (!inWeek(item.at)) continue;
    const company = plugin.engine.getCompany(item.key);
    if (!company) continue;
    const from = getStageMeta(mode, item.from).shortLabel, to = getStageMeta(mode, item.to).shortLabel;
    moves.push({ time: item.at, title: company.name, detail: `${from} → ${to}${item.received ? " · 收到变动" : ""}`,
      run: () => options.project(item.key) });
  }
  for (const [key, actions] of Object.entries(plugin.settings.followUps)) {
    for (const action of actions) {
      if (inWeek(action.completedAt)) done.push({ time: action.completedAt, title: action.text, detail: action.project,
        run: () => options.project(key) });
    }
  }
  if (plugin.feed.available && !plugin.calendarData.error) {
    for (const e of plugin.calendarData.events) {
      if (inWeek(e.startMs) && pendingMeeting(e)) meetings.push({ time: e.startMs, title: e.summary,
        detail: e.review?.state === "candidate" ? "有待核对纪要" : "待归档", run: () => options.meeting(e) });
    }
  }
  // ctime can be later than a preserved mtime after an import. Read metadata only.
  const collect = (path: string, title: string, detail: string) => {
    const file = plugin.app.vault.getFileByPath(path);
    if (!file || !inWeek(file.stat.ctime)) return;
    materials.push({ time: file.stat.ctime, title, detail, run: () => options.open(path) });
  };
  for (const note of plugin.engine.getAllNotes()) {
    if (!note.isIndexOrUtility) collect(note.path, note.title, note.company || note.member);
  }
  for (const file of plugin.engine.getAllAttachments()) collect(file.path, file.name, file.companyDisplay || file.ext);
  section("阶段变化", moves, "本周还没有记录到阶段变化。");
  section("完成行动", done, "本周没有已完成的行动。");
  section("新增资料", materials, "按本机文件创建时间，本周没有新增资料。");
  if (plugin.feed.available && !plugin.calendarData.error) section("会议待办", meetings, "本周没有待归档的会议。");
  else host.createDiv({ cls: "cdh-week-caption", text: "本机日程不可用，未统计会议。" });
}

export function focusMeeting(events: readonly CalendarEventItem[], now: number) {
  // An all-day event or an expired link must not displace a live work call.
  let next: CalendarEventItem | undefined;
  for (const event of events) {
    if (event.allDay || event.isHoliday || !event.isWorkMeeting || event.endMs <= now) continue;
    if (event.startMs > now + 60 * 60_000) continue;
    if (!next || event.startMs < next.startMs) next = event;
  }
  return next;
}
