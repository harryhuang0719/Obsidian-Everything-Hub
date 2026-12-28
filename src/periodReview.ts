import type CdhDealHubPlugin from "./main";
import { pendingMeeting } from "./meetingArchive";
import { getStageMeta } from "./types";
import { localDay } from "./ui";
import { compareActions, type FollowUp } from "./workflow";

export interface ReviewWindow {
  label: string;
  start: number;
  end: number; // Inclusive, including the current instant for an unfinished period.
  today: string;
  through: string;
}

interface Move { key: string; project: string; time: number; detail: string }
interface Task { key: string; action: FollowUp; path?: string; meeting: boolean }
interface Material { time: number; path: string; title: string; detail: string }
interface Project {
  key: string;
  name: string;
  time: number;
  move?: Move;
  done: number;
  latestAction?: FollowUp;
  materials: number;
  latest?: Material;
}

export interface PeriodReview {
  window: ReviewWindow;
  range: string;
  projects: Project[];
  moves: Move[];
  done: Task[];
  materials: Material[];
  meetings: { id: string; time: number; candidate: boolean }[];
  calendar: boolean;
  calendarNote: string;
  decision: Task[];
  waiting: Task[];
  next: Task[];
}

export function projectProgress(project: Project): string {
  const parts: string[] = [];
  if (project.move) parts.push(`最近阶段：${project.move.detail}`);
  if (project.done) parts.push(`完成 ${project.done} 项行动`);
  if (project.materials) parts.push(`新增 ${project.materials} 份资料`);
  return parts.join(" · ");
}

/** Local metadata only. The project digest describes the selected period,
 * not today's board. Current outstanding work is a separate snapshot. */
export function collectReview(plugin: CdhDealHubPlugin, window: ReviewWindow): PeriodReview {
  const { start, end, through } = window;
  const inPeriod = (time: number) => time >= start && time <= end;
  const mode = plugin.getVaultMode();
  const moves: Move[] = [], materials: Material[] = [];
  const done: Task[] = [], decision: Task[] = [], waiting: Task[] = [], next: Task[] = [];
  const meetings: PeriodReview["meetings"] = [];
  const byKey = new Map<string, Project>();
  const project = (key: string, time: number) => {
    if (!key) return;
    let row = byKey.get(key);
    if (!row) {
      const company = plugin.engine.getCompany(key);
      if (!company) return;
      row = { key, name: company.name, time, done: 0, materials: 0 };
      byKey.set(key, row);
    } else if (time > row.time) row.time = time;
    return row;
  };
  for (const item of plugin.work.state.stages) {
    if (!inPeriod(item.at)) continue;
    const row = project(item.key, item.at);
    if (!row) continue;
    const from = getStageMeta(mode, item.from).shortLabel, to = getStageMeta(mode, item.to).shortLabel;
    const detail = `${from} → ${to} · ${item.received ? "收到变动" : "本机调整"}`;
    const move = { key: item.key, project: row.name, time: item.at, detail };
    moves.push(move);
    if (!row.move || move.time > row.move.time) row.move = move;
  }
  const plan = plugin.work.plan;
  for (const [key, actions] of Object.entries(plugin.settings.followUps)) {
    for (const action of actions) {
      let list: Task[];
      if (action.completedAt) {
        if (!inPeriod(action.completedAt)) continue;
        list = done;
        const row = project(key, action.completedAt);
        if (row) {
          row.done++;
          if (!row.latestAction || action.completedAt > row.latestAction.completedAt) row.latestAction = action;
        }
      } else {
        const state = plan.state(key, action.id);
        if (state === "decision") list = decision;
        else if (state === "waiting") list = waiting;
        else if (action.due && action.due <= through) list = next;
        else continue;
      }
      // A locally deleted origin must not fall back to a replacement at the old path.
      const saved = action.source && plugin.work.locations.get(key, action);
      const path = saved ? saved.path ?? undefined : action.source?.path;
      list.push({ key, action, path, meeting: !!plan.meeting(key, action.id) });
    }
  }
  for (const list of [done, decision, waiting, next]) list.sort((a, b) => compareActions(a.action, b.action));

  // Imported files can preserve mtime. Never treat a document as a meeting or a completed task.
  const collect = (path: string, title: string, detail: string, key: string) => {
    const file = plugin.app.vault.getFileByPath(path);
    if (!file || !inPeriod(file.stat.ctime)) return;
    const item = { time: file.stat.ctime, path, title, detail };
    materials.push(item);
    const row = project(key, item.time);
    if (row) {
      row.materials++;
      if (!row.latest || item.time > row.latest.time) row.latest = item;
    }
  };
  for (const note of plugin.engine.noteValues()) {
    if (!note.isIndexOrUtility) collect(note.path, note.title, note.company || note.member, note.companyKey);
  }
  for (const file of plugin.engine.attachmentValues()) collect(file.path, file.name, file.companyDisplay || file.ext, file.companyKey);

  // Never hold old event objects (including notes, credentials and project indexes) across refreshes.
  const calendar = plugin.feed.available && !plugin.calendarData.error && !!(plugin.calendarData.fetchedAt || plugin.calendarData.events.length);
  if (calendar) for (const event of plugin.calendarData.events) {
    if (inPeriod(event.startMs) && pendingMeeting(event)) {
      meetings.push({ id: event.id, time: event.startMs, candidate: event.review?.state === "candidate" });
    }
  }
  const newest = (a: { time: number }, b: { time: number }) => b.time - a.time;
  const projects = Array.from(byKey.values()).sort(newest);
  moves.sort(newest);
  materials.sort(newest);
  meetings.sort(newest);
  const first = localDay(new Date(start)), last = localDay(new Date(end));
  const range = first === last ? first : `${first} 至 ${last}`;
  const calendarNote = calendar ? "会议仅统计本机已载入的日程，可能未覆盖整个时段。" : "本机日程不可用，未统计会议。";
  return { window, range, projects, moves, done, materials, meetings, calendar, calendarNote, decision, waiting, next };
}

// A single free-text label must not turn into a link, path, credential or second Markdown line.
const privateText = /[\\/\[\]<>@\r\n\u2028\u2029]|(?:https?|obsidian|file|mailto):|www\.|密码|口令|入会|会议(?:号|码|\s*id)|验证码|pass(?:code|word)|meeting\s*(?:id|code)|\b(?:pin|pwd|token)\b|(?:\d[ -]?){9}/i;
function plain(text: string): string {
  if (!text || text.length > 180 || privateText.test(text)) return "（已隐去）";
  return text.replace(/([`*_#|~])/g, "\\$1").trim();
}

/** A bounded preview is also the exact clipboard payload. Only an explicit
 * opt-in supplies a resolver; ambiguous filenames requiring folders stay out. */
export function reviewMarkdown(review: PeriodReview, linkName?: (path: string) => string | undefined): string {
  const { window, range, projects, moves, done, materials, meetings, decision, waiting, next } = review;
  const lines = [`# ${window.label}回顾 · ${range}`, "", "仅本库。阶段按本机调整或接收时间，新增资料按本机文件创建时间。"];
  const link = (path?: string) => {
    if (!path || !linkName) return "";
    const name = linkName(path);
    if (!name || name.length > 180 || privateText.test(name) || /[#|^:]/.test(name)) return "";
    return ` [[${name}]]`;
  };
  const section = <T>(title: string, rows: readonly T[], format: (row: T) => string) => {
    if (!rows.length) return;
    lines.push("", `## ${title} · ${rows.length}`);
    const limit = Math.min(24, rows.length);
    for (let i = 0; i < limit; i++) lines.push(`- ${format(rows[i])}`);
    if (rows.length > limit) lines.push(`- 另有 ${rows.length - limit} 条未展开，详见本库回顾。`);
  };
  const task = ({ action, path, meeting }: Task) => {
    const when = action.completedAt ? localDay(new Date(action.completedAt))
      : !action.due ? "未排期" : action.due < window.today ? `已逾期 ${action.due}` : `到期 ${action.due}`;
    const title = meeting ? "会议相关行动" : action.source ? "来源关联行动" : plain(action.text);
    return `${when} · ${plain(action.project)}：${title}${meeting ? "" : link(path)}`;
  };
  lines.push("", `阶段变化 ${moves.length} 次，完成行动 ${done.length} 项，新增资料 ${materials.length} 份。`);
  if (review.calendar) {
    let candidates = 0;
    for (const item of meetings) if (item.candidate) candidates++;
    lines.push(`会议待办 ${meetings.length} 场，其中 ${candidates} 场待核对纪要。`);
  }
  lines.push(review.calendarNote);
  section("项目进展", projects, row => `${plain(row.name)}：${projectProgress(row)}`);
  section("阶段变化", moves, row => `${localDay(new Date(row.time))} · ${plain(row.project)}：${row.detail}`);
  section("完成行动", done, task);
  if (linkName) section("资料来源", materials, row => `${localDay(new Date(row.time))}${link(row.path) || " · 未附链接"}`);
  lines.push("", `## 当前待跟进 · ${window.today}`, "", `待决策 ${decision.length} 项，等回复 ${waiting.length} 项。其余行动列出已逾期和截至 ${window.through} 到期的 ${next.length} 项。`);
  section("待决策", decision, task);
  section("等回复", waiting, task);
  section("近期下一步", next, task);
  return lines.join("\n");
}
