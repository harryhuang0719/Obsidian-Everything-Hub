import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import type { BoardStage, CompanyEntity } from "./types";
import { collectReview, projectProgress, reviewMarkdown, type PeriodReview, type ReviewWindow } from "./periodReview";
import { changeSummary, compareActions, dueLabel, nextDay, type FollowUp } from "./workflow";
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

const periods = { week: "本周", today: "今天", lastWeek: "上周" };
export type ReviewPeriod = keyof typeof periods;

export function reviewWindow(period: ReviewPeriod, now = new Date()): ReviewWindow {
  const today = localDay(now);
  const start = period === "today" ? new Date(now) : new Date(weekStart(now));
  let end = now.getTime();
  if (period === "today") start.setHours(0, 0, 0, 0);
  if (period === "lastWeek") {
    end = start.getTime() - 1;
    start.setDate(start.getDate() - 7);
  }
  return { label: periods[period], start: start.getTime(), end, today, through: nextDay(today, 6) };
}

function reviewPreview(host: HTMLElement, plugin: CdhDealHubPlugin, review: PeriodReview) {
  const box = host.createEl("details", { cls: "cdh-week-group cdh-week-export" });
  box.createEl("summary", { text: "预览并复制 Markdown" });
  const panel = box.createDiv({ cls: "cdh-week-preview" });
  box.addEventListener("toggle", () => {
    if (!box.open) { panel.empty(); return; }
    if (panel.childElementCount) return;
    panel.createDiv({ cls: "cdh-week-caption", text: "含项目名和行动，会议只列数量。每类最多 24 条。请核对后复制。" });
    const label = panel.createEl("label", { cls: "cdh-week-links" });
    const links = label.createEl("input", { type: "checkbox" });
    label.createSpan({ text: "附来源链接（仅可单独定位的文件名）" });
    const preview = panel.createEl("textarea", { attr: { "aria-label": "Markdown 预览", rows: "9" } });
    preview.readOnly = true;
    preview.spellcheck = false;
    const controls = panel.createDiv({ cls: "cdh-week-controls" });
    const copy = controls.createEl("button", { cls: "cdh-cc-btn", text: "复制 Markdown" });
    const select = controls.createEl("button", { cls: "cdh-ghost-btn", text: "全选文本" });
    const status = panel.createDiv({ cls: "cdh-week-caption", attr: { role: "status" } });
    const linkName = (path: string) => {
      const file = plugin.app.vault.getFileByPath(path);
      if (file && !plugin.isSyncFile(path)) return plugin.app.metadataCache.fileToLinktext(file, "", true);
    };
    const draw = () => {
      preview.value = reviewMarkdown(review, links.checked ? linkName : undefined);
      preview.scrollTop = 0;
      status.setText("");
    };
    links.addEventListener("change", draw);
    draw();
    const selectText = () => {
      preview.focus();
      preview.select();
    };
    select.addEventListener("click", selectText);
    copy.addEventListener("click", async () => {
      copy.disabled = links.disabled = true;
      status.setText("正在复制…");
      try {
        await preview.ownerDocument.defaultView!.navigator.clipboard.writeText(preview.value);
        status.setText("已复制 Markdown。");
      } catch {
        if (box.open && preview.isConnected) {
          selectText();
          status.setText("无法访问剪贴板。请长按选区或使用系统复制快捷键。");
        }
      } finally {
        copy.disabled = links.disabled = false;
      }
    });
  });
}

/** Only mounted by the expanded review. Switching periods drops old pages and any opt-in preview. */
export function renderWeek(host: HTMLElement, plugin: CdhDealHubPlugin, options: {
  project(key: string): void;
  meeting(event: CalendarEventItem): void;
  open(path: string): void;
  action(key: string, id: string): void;
  period: ReviewPeriod;
  changePeriod(period: ReviewPeriod): void;
}) {
  const controls = host.createDiv({ cls: "cdh-week-controls", attr: { role: "group", "aria-label": "回顾时段" } });
  const caption = host.createDiv({ cls: "cdh-week-caption", attr: { role: "status" } });
  const body = host.createDiv({ cls: "cdh-week-body" });
  const buttons = new Map<ReviewPeriod, HTMLButtonElement>();
  const draw = (period: ReviewPeriod) => {
    for (const [id, button] of buttons) button.setAttribute("aria-pressed", String(id === period));
    body.empty();
    const window = reviewWindow(period);
    const review = collectReview(plugin, window);
    caption.setText(`${review.range} · 仅本库。阶段按本机调整或接收时间，资料按本机文件创建时间。`);
    reviewPreview(body, plugin, review);

    const section = <T>(title: string, rows: readonly T[], empty: string, render: (list: HTMLElement, item: T) => void, expanded = false) => {
      const box = body.createEl("details", { cls: "cdh-week-group" });
      box.createEl("summary", { text: `${title} · ${rows.length}` });
      const list = box.createDiv();
      const populate = () => {
        if (!box.open) { list.empty(); return; }
        if (list.childElementCount) return;
        if (!rows.length) { list.createDiv({ cls: "cdh-day-clear", text: empty }); return; }
        renderBatch(list, rows, expanded ? 4 : 6, item => render(list, item));
      };
      box.addEventListener("toggle", populate);
      if (expanded && rows.length) { box.open = true; populate(); }
    };
    const date = (time: number) => {
      const value = new Date(time);
      return period === "today" ? value.toTimeString().slice(0, 5) : localDay(value).slice(5);
    };
    const item = (list: HTMLElement, when: string, title: string, detail: string, run: () => void, path?: string) => {
      const line = path ? list.createDiv({ cls: "cdh-week-line" }) : list;
      const row = line.createEl("button", { cls: "cdh-week-item" });
      row.createSpan({ text: when, cls: "cdh-note-date" });
      const text = row.createSpan();
      text.createSpan({ text: title, cls: "cdh-fr-name" });
      text.createSpan({ text: detail, cls: "cdh-muted-text" });
      row.addEventListener("click", run);
      if (path && !plugin.isSyncFile(path) && plugin.app.vault.getFileByPath(path)) {
        const source = line.createEl("button", { cls: "cdh-link-btn", text: "来源", attr: { "aria-label": `打开来源：${title}` } });
        source.addEventListener("click", () => options.open(path));
      }
    };
    const task = (list: HTMLElement, { key, action, path }: PeriodReview["done"][number]) => {
      const overdue = !action.completedAt && action.due && action.due < window.today;
      const when = action.completedAt ? date(action.completedAt) : overdue ? "已逾期" : dueLabel(action.due, window.today);
      const detail = overdue ? `${action.project} · ${action.due} 到期` : action.project;
      item(list, when, action.text, detail, () => {
        options.action(key, action.id);
      }, path);
    };
    section("项目进展", review.projects, "这段时间没有已归属项目的阶段变化、完成行动或新增资料。", (list, row) => {
      const sample = row.latest ? `最新资料：${row.latest.title}` : row.latestAction ? `最近完成：${row.latestAction.text}` : "";
      const progress = projectProgress(row);
      item(list, date(row.time), row.name, sample ? `${progress} · ${sample}` : progress, () => options.project(row.key), row.latest?.path);
    }, true);
    section("阶段变化", review.moves, "这段时间没有记录到阶段变化。", (list, row) => {
      item(list, date(row.time), row.project, row.detail, () => options.project(row.key));
    });
    section("完成行动", review.done, "这段时间没有已完成的行动。", task);
    section("新增资料", review.materials, "这段时间没有新增资料。", (list, row) => {
      item(list, date(row.time), row.title, row.detail, () => options.open(row.path));
    });
    if (review.calendar) section("会议待办", review.meetings, "已载入的日程中没有待归档会议。", (list, row) => {
      const resolve = () => {
        if (!plugin.feed.available || plugin.calendarData.error) return;
        return plugin.calendarData.events.find(e => e.id === row.id && e.startMs === row.time && pendingMeeting(e));
      };
      const title = resolve()?.summary;
      if (title === undefined) { list.createDiv({ cls: "cdh-week-caption", text: "日程已变化，请重新打开回顾。" }); return; }
      item(list, date(row.time), title || "无标题日程", row.candidate ? "有待核对纪要" : "待归档", () => {
        const event = resolve();
        if (event) options.meeting(event);
        else draw(period);
      });
    });
    body.createDiv({ cls: "cdh-week-caption", text: review.calendarNote });
    body.createEl("h4", { cls: "cdh-week-current", text: `当前待跟进 · ${window.today}` });
    body.createDiv({ cls: "cdh-week-caption", text: `按本机当前状态。近期下一步列出其余已逾期和截至 ${window.through} 到期的行动。` });
    section("待决策", review.decision, "没有待决策的行动。", task);
    section("等回复", review.waiting, "没有等待回复的行动。", task);
    section("近期下一步", review.next, "没有其他逾期或近期到期的行动。", task);
  };
  for (const period of Object.keys(periods) as ReviewPeriod[]) {
    const button = controls.createEl("button", { cls: "cdh-ghost-btn", text: periods[period] });
    buttons.set(period, button);
    button.addEventListener("click", () => {
      options.changePeriod(period);
      draw(period);
    });
  }
  draw(options.period);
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
