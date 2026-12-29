import { Notice } from "obsidian";
import { kitSelections, ProjectKitModal } from "./projectKit";
import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import { ActionComposer, type FollowUpView } from "./FollowUpView";
import { daySchedule, hourMinute, missingProject, type AgendaItem } from "./calendarDay";
import { actionStateLabels } from "./dayPlan";
import { pendingMeeting, renderDecidedIn, reviewLabel } from "./meetingArchive";
import { isMeetingAction, recentMeetingUpdates } from "./meetingBrief";
import { localDay, renderBatch } from "./ui";
import type { ActionEntry } from "./workday";

type Meeting = CalendarEventItem;
interface Routes {
  brief(event: Meeting): void;
  project(key: string): void;
  action(key: string, id: string): void;
  review(parent: HTMLElement, event: Meeting): void;
  join(event: Meeting): void;
  note(path: string): void;
  selected?: string;
  select(id?: string): void;
}

function preview(host: HTMLElement, event: Meeting, plugin: CdhDealHubPlugin, routes: Routes, next: boolean) {
  host.empty();
  const company = event.matchedCompany;
  const when = `${event.dateStr.slice(5)} · ${event.startTime}–${event.endTime}`;
  const head = host.createDiv({ cls: "cdh-fb-head" });
  head.createSpan({ cls: "cdh-fb-title", text: event.isPast ? "会后跟进" : next ? "下一场 · 会前准备" : "会议准备" });
  head.createEl("button", { cls: "cdh-link-btn cdh-schedule-brief", text: "打开简报" }).addEventListener("click", () => routes.brief(event));
  const label = host.createEl("button", { cls: "cdh-schedule-subject", text: event.summary });
  label.addEventListener("click", () => routes.brief(event));
  host.createDiv({ cls: "cdh-muted-text", text: when });
  const tools = host.createDiv({ cls: "cdh-schedule-tools" });
  if (event.meetingUrl && !event.isPast) tools.createEl("button", { cls: "cdh-cc-btn is-join", text: "入会" }).addEventListener("click", () => routes.join(event));
  const elsewhere = plugin.meetings.writtenElsewhere(event);
  if (elsewhere) renderDecidedIn(host, { decidedIn: elsewhere });
  if (!company) {
    if (missingProject(event)) tools.createEl("button", { cls: "cdh-btn-primary cdh-pick-project", text: "关联项目" }).addEventListener("click", () => routes.brief(event));
    if (pendingMeeting(event)) routes.review(tools, event);
    return;
  }
  const key = company.key;
  const project = tools.createEl("button", { cls: "cdh-link-btn cdh-schedule-project", text: company.name, attr: { title: "项目档案" } });
  project.addEventListener("click", () => routes.project(key));
  const linked = event.review?.state === "linked" ? event.review.path : undefined;
  if (pendingMeeting(event)) routes.review(tools, event);
  if (!elsewhere && !linked && event.isWorkMeeting && event.review?.state !== "skipped") {
    tools.createEl("button", { cls: "cdh-cc-btn cdh-start-minutes", text: "新建纪要" }).addEventListener("click", () => {
      plugin.newProjectNote(key, { kind: "meeting", date: event.dateStr, meeting: event });
    });
  }
  const previous = plugin.meetings.previousMinutes(event, company, plugin.calendarData.events).confirmed;
  const files = new Set<string>();
  const file = (hint: string, path: string, title: string) => {
    files.add(path);
    const button = host.createEl("button", { cls: "cdh-schedule-ref", attr: { title } });
    button.createSpan({ cls: "cdh-ref-kind", text: hint });
    button.createSpan({ cls: "cdh-fr-name", text: title });
    button.addEventListener("click", () => routes.note(path));
  };
  if (linked) file("本次纪要", linked, plugin.engine.getNote(linked)?.title ?? "查看原件");
  if (previous) file("上次纪要", previous.note.path, previous.note.title);
  const kit = kitSelections(plugin, key);
  if (kit.length) {
    tools.createEl("button", { cls: "cdh-link-btn cdh-kit-agenda", text: `资料包 ${kit.length}` })
      .addEventListener("click", () => new ProjectKitModal(plugin, key).open());
    let shown = 0;
    for (const item of kit) {
      if (files.has(item.path)) continue;
      file("会前资料", item.path, item.title);
      if (++shown === 3) break;
    }
  }
  const plan = plugin.work.plan;
  let count = 0;
  for (const item of plugin.settings.followUps[key] ?? []) {
    if (item.completedAt) continue;
    const state = plan.state(key, item.id);
    const explicit = isMeetingAction(plugin, event, key, item);
    if (!explicit && (event.isPast || state === "doing")) continue;
    const btn = host.createEl("button", { cls: `cdh-schedule-ref is-${state}`, attr: { title: item.text } });
    btn.createSpan({ cls: "cdh-ref-kind", text: explicit ? "本次跟进" : actionStateLabels[state] });
    btn.createSpan({ cls: "cdh-fr-name", text: item.text });
    btn.addEventListener("click", () => routes.action(key, item.id));
    if (++count === 3) break;
  }
  for (const candidate of event.review?.candidates ?? []) files.add(candidate.path);
  for (const item of recentMeetingUpdates(company, files).slice(0, 2)) {
    file("近期资料", item.path, "title" in item ? item.title : item.name);
  }
}

/** The same preparation pane goes beside a wide agenda, or immediately below
 * the chosen meeting on a phone. Its observer belongs to the existing day rail. */
export function renderCalendarDay(main: HTMLElement, side: HTMLElement, plugin: CdhDealHubPlugin, actions: FollowUpView,
  events: readonly Meeting[], entries: readonly ActionEntry[], day: string, routes: Routes): () => void {
  const now = Date.now();
  const schedule = daySchedule(day, events, entries, plugin.work.plan, now);
  const daily = main.createDiv({ cls: "cdh-day-run" });
  const head = daily.createDiv({ cls: "cdh-fb-head" });
  const date = day === localDay() ? "今天" : day.slice(5);
  head.createSpan({ cls: "cdh-block-title", text: `${date} · ${schedule.meetings} 场日程 · ${schedule.actionCount} 项行动` });
  const add = head.createEl("button", { cls: "cdh-link-btn cdh-calendar-new", text: "添加行动" });
  add.addEventListener("click", () => new ActionComposer(plugin, { due: day }).open());
  const { calendarData: data } = plugin;
  if (schedule.conflicts) daily.createDiv({ cls: "cdh-overlap-alert", text: `${schedule.conflicts} 项时间重叠` });
  const fresh = data.fetchedAt && !data.error && !plugin.feed.warningText && now - data.fetchedAt <= 15 * 60_000;
  if (!schedule.isPast && fresh && schedule.free.length) {
    const gaps = daily.createEl("details", { cls: "cdh-free-time" });
    gaps.createEl("summary", { text: `可安排时段 · ${schedule.free.length} 段` });
    gaps.createDiv({ cls: "cdh-muted-text", text: "只参考可见日程，工作时间 09:00–18:00，每项行动按 30 分钟估算。点时段预填，不写入系统日历。" });
    const picks = gaps.createDiv({ cls: "cdh-schedule-tools" });
    for (const slot of schedule.free) {
      picks.createEl("button", { cls: "cdh-cc-btn cdh-use-gap", text: `${slot.start}–${slot.end}` }).addEventListener("click", () => {
        if (plugin.calendarData !== data || data.error || plugin.feed.warningText || !plugin.feed.available ||
            Date.now() - data.fetchedAt > 15 * 60_000 || Date.now() >= new Date(`${day}T${slot.start}:00`).getTime() + 60_000) {
          new Notice("时段或日程已变化，请刷新后重新选择。");
          return;
        }
        new ActionComposer(plugin, { due: day, time: slot.start }).open();
      });
    }
  }
  const timeline = daily.createDiv({ cls: "cdh-schedule-lines" });
  const pane = side.createDiv({ cls: "cdh-focus-box cdh-day-prep" });
  const next = schedule.lines.find(row => "event" in row && row.event.isWorkMeeting && row.event.endMs > now);
  const lead = next && "event" in next ? next.event : day === localDay() ? events.find(e => e.isWorkMeeting && e.endMs > now) : undefined;
  let selected: Meeting | undefined;
  let target: HTMLButtonElement | undefined;
  let wide: boolean | undefined;
  const place = () => {
    const broad = getComputedStyle(main).getPropertyValue("--cdh-day-dual").trim() === "1";
    if (broad === wide) return;
    wide = broad;
    timeline.querySelector(".cdh-schedule-toggle.is-current")?.classList.remove("is-current");
    if (!wide && !target) { pane.remove(); return; }
    const event = selected ?? lead;
    if (!event) { pane.remove(); return; }
    if (wide && !target) timeline.querySelector(".cdh-schedule-toggle.is-leading")?.classList.add("is-current");
    if (wide) side.prepend(pane);
    else target!.closest(".cdh-schedule-line")?.after(pane);
    if (pane.dataset.selected !== event.id) {
      preview(pane, event, plugin, routes, event === lead && event.startMs > Date.now());
      pane.dataset.selected = event.id;
    }
  };
  const choose = (btn: HTMLButtonElement, event: Meeting) => {
    const clear = target === btn;
    target?.setAttribute("aria-expanded", "false");
    selected = clear ? undefined : event;
    target = clear ? undefined : btn;
    routes.select(selected?.id);
    target?.setAttribute("aria-expanded", "true");
    wide = undefined;
    place();
  };
  const render = (row: AgendaItem) => {
    const line = timeline.createDiv({ cls: `cdh-schedule-line${row.conflict ? " has-overlap" : ""}` });
    const when = line.createDiv({ cls: "cdh-schedule-hour" });
    const ev = "event" in row ? row.event : undefined;
    when.createSpan({ text: ev?.allDay ? "全天" : ev && ev.dateStr < day ? "跨日" : hourMinute(row.start) });
    if (ev && !ev.allDay) when.createSpan({ cls: "cdh-muted-text", text: ev.endTime });
    if (row.conflict) when.createSpan({ cls: "cdh-overlap-alert", text: "重叠" });
    if ("task" in row) { actions.renderScheduled(line, row.task, true); return; }
    const event = row.event;
    const toggle = line.createEl("button", { cls: "cdh-schedule-toggle", attr: { "aria-expanded": "false", "aria-label": `展开会议：${event.summary}` } });
    if (event === lead) toggle.addClass("is-leading");
    toggle.createSpan({ cls: "cdh-line-title", text: event.summary });
    const stage = event.review?.state === "linked" ? "已关联纪要" : event.review?.state === "skipped" ? reviewLabel(event.review) :
      pendingMeeting(event) ? event.review?.waiting ? "等纪要" : "待核对纪要" : event.isPast ? "已结束" : event.startMs <= now ? "进行中" : "";
    const context = [event.matchedCompany?.name || (missingProject(event) ? "待关联项目" : ""), stage].filter(Boolean).join(" · ");
    if (context) toggle.createSpan({ cls: "cdh-muted-text", text: context });
    toggle.addEventListener("click", () => choose(toggle, event));
    if (routes.selected === event.id) { selected = event; target = toggle; toggle.setAttribute("aria-expanded", "true"); }
    const live = !event.isPast && !!event.meetingUrl;
    const name = live ? "入会" : missingProject(event) ? "关联" : event.isPast ? "简报" : "准备";
    const jump = line.createEl("button", { cls: `cdh-cc-btn cdh-open-brief${live ? " is-join" : ""}`, text: name,
      attr: { "aria-label": `${name}：${event.summary}` } });
    jump.addEventListener("click", () => live ? routes.join(event) : routes.brief(event));
  };
  if (schedule.lines.length) renderBatch(timeline, schedule.lines, 12, render, () => {
    selected = undefined; target = undefined; wide = undefined; routes.select(); place();
  });
  else if (!data.error) timeline.createDiv({ cls: "cdh-day-clear", text: "这一天没有指定时间的安排。" });
  if (schedule.untimed.length) {
    daily.createDiv({ cls: "cdh-action-group", text: `当天到期 · 未定时间 ${schedule.untimed.length}` });
    const list = daily.createDiv({ cls: "cdh-action-list" });
    renderBatch(list, schedule.untimed, 6, task => actions.renderScheduled(list, task));
  }
  place();
  return place;
}
