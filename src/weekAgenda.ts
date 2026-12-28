import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import { currentMeeting } from "./meetingArchive";
import { Notice } from "obsidian";
import { daySchedule, hourMinute } from "./calendarDay";
import { weekStart, type ActionEntry } from "./workday";
import { nextDay } from "./workflow";
import { localDay } from "./ui";
import { ActionComposer } from "./FollowUpView";

interface Options {
  day(value: string): void;
  meeting(event: CalendarEventItem): void;
  action(key: string, id: string): void;
  move(value: string): void;
}

export function weekDates(day: string): string[] {
  const first = localDay(new Date(weekStart(new Date(`${day}T12:00:00`))));
  return Array.from({ length: 7 }, (_, i) => nextDay(first, i));
}

/** Group the agenda we already have. An uncovered calendar day isn't a free day. */
export function renderAgendaWeek(host: HTMLElement, plugin: CdhDealHubPlugin, date: string,
  events: readonly CalendarEventItem[], actions: readonly ActionEntry[], options: Options): void {
  const now = Date.now(), today = localDay(new Date(now));
  const days = weekDates(date), first = days[0], last = days[6];
  const profile = plugin.profile;
  const root = host.createDiv({ cls: "cdh-week-agenda" });
  const head = root.createDiv({ cls: "cdh-fb-head" });
  head.createSpan({ cls: "cdh-block-title", text: `${first.slice(5)} 至 ${last.slice(5)}` });
  for (const [title, day] of [["上周", nextDay(first, -1)], ["本周", today], ["下周", nextDay(last)]]) {
    const button = head.createEl("button", { cls: "cdh-link-btn cdh-jump-week", text: title });
    button.disabled = (day >= first && day <= last) || day < nextDay(today, -7) || day > nextDay(today, 14);
    button.addEventListener("click", () => options.move(day));
  }
  const { calendarData: data } = plugin;
  const reliable = plugin.feed.available && !!data.fetchedAt && !data.error && !plugin.feed.warningText && now - data.fetchedAt <= 15 * 60_000;
  const lo = data.fetchedAt - 7 * 86400_000, hi = data.fetchedAt + 14 * 86400_000;
  root.createDiv({ cls: "cdh-week-caption", text: reliable ? "按本机时间 · 空闲按可见日程及每项行动 30 分钟估算，仅预填本库行动。" : "日历不完整或已过期，仅列出可见安排。" });
  const byDate = new Map<string, ActionEntry[]>();
  for (const entry of actions) {
    const due = entry.action.due;
    if (!due || due < first || due > last || entry.action.completedAt) continue;
    const list = byDate.get(due);
    if (list) list.push(entry); else byDate.set(due, [entry]);
  }
  days.forEach((day, i) => {
    const schedule = daySchedule(day, events, byDate.get(day) ?? [], plugin.work.plan, now);
    const complete = reliable && +new Date(`${day}T00:00:00`) >= lo && +new Date(`${nextDay(day)}T00:00:00`) <= hi;
    const row = root.createDiv({ cls: `cdh-week-date${day === today ? " is-today" : ""}` });
    const cell = row.createEl("button", { cls: "cdh-week-number", attr: { "aria-label": `查看 ${day} 的时间轴` } });
    cell.createSpan({ text: day === today ? "今天" : `周${"一二三四五六日"[i]}` });
    cell.createSpan({ text: day.slice(5) });
    cell.addEventListener("click", () => options.day(day));
    const content = row.createDiv({ cls: "cdh-week-slots" });
    const entries = schedule.lines.length + schedule.untimed.length;
    const facts = [schedule.meetings && `${schedule.meetings} 场日程`, schedule.actionCount && `${schedule.actionCount} 项行动`,
      schedule.conflicts && `${schedule.conflicts} 项重叠`, !complete && "日历不完整"].filter(Boolean);
    content.createSpan({ cls: `cdh-week-facts${schedule.conflicts ? " has-clash" : ""}`, text: facts.join(" · ") || "暂无安排" });
    const show = (label: string, text: string, open: () => void, overlap = false) => {
      const link = content.createEl("button", { cls: "cdh-week-event", attr: { title: text } });
      link.createSpan({ cls: `cdh-week-hour${overlap ? " has-clash" : ""}`, text: label });
      link.createSpan({ cls: "cdh-fr-name", text });
      link.addEventListener("click", open);
    };
    for (let j = 0; j < Math.min(3, schedule.lines.length); j++) {
      const line = schedule.lines[j];
      if ("event" in line) show(line.event.allDay ? "全天" : line.event.dateStr < day ? "跨日" : line.event.startTime,
        line.event.summary, () => {
          const event = plugin.profile === profile && plugin.feed.available && !plugin.calendarData.error && currentMeeting(plugin, line.event);
          if (event) options.meeting(event);
          else new Notice("日程已更新，请重新打开。");
        }, line.conflict);
      else show(hourMinute(line.start), line.task.action.text, () => options.action(line.task.key, line.task.action.id), line.conflict);
    }
    for (let j = 0; j < Math.min(3 - schedule.lines.length, schedule.untimed.length); j++) {
      const { key, action } = schedule.untimed[j];
      show("待办", action.text, () => options.action(key, action.id));
    }
    if (entries > 3) content.createEl("button", { cls: "cdh-link-btn cdh-week-rest", text: `还有 ${entries - 3} 项` })
      .addEventListener("click", () => options.day(day));
    if (day < today) return;
    const tools = row.createDiv({ cls: "cdh-week-plan" });
    const slot = complete && day >= today ? schedule.free[0] : undefined;
    const title = slot ? `首段空闲估算 ${slot.start}–${slot.end}，预填行动` : "添加当天行动";
    const add = tools.createEl("button", { cls: "cdh-link-btn cdh-week-place", attr: { title, "aria-label": `${day} · ${title}` } });
    if (slot) add.createSpan({ text: slot.start });
    add.createSpan({ text: slot ? "安排" : "加行动" });
    add.addEventListener("click", () => {
      if (plugin.profile !== profile || !profile.current) return;
      const valid = slot && plugin.feed.available && !data.error && plugin.calendarData === data && !plugin.feed.warningText && Date.now() - data.fetchedAt <= 15 * 60_000 &&
        Date.now() < +new Date(`${day}T${slot.start}:00`) + 60_000;
      new ActionComposer(plugin, { due: day, time: valid ? slot.start : undefined }).open();
    });
  });
}
