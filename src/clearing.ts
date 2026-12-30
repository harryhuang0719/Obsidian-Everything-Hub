import { Notice } from "obsidian";
import { buildInboxPrompt, installedAssistant, sendPromptToAssistant, type AiAssistantTarget } from "./claudianBridge";
import type { OtherVault } from "./otherVaults";
import type CdhDealHubPlugin from "./main";
import type { ActionBatch } from "./main";
import type { DismissBatch, InboxQueue } from "./inboxQueue";
import type { PendingInboxItem } from "./indexEngine";
import { currentMeeting, type MeetingBatch } from "./meetingArchive";
import type { MeetingPlan } from "./minutesRules";
import type { CompanyEntity } from "./types";
import { localDay } from "./ui";
import { actionEntries, type ActionEntry } from "./workday";
import type { ProjectChange, ReadBatch } from "./workflow";

export interface UnreadProject { company: CompanyEntity; items: readonly ProjectChange[] }

/** What waits for a decision now. Collecting it decides nothing. */
export interface Clearing {
  actions: readonly ActionEntry[];
  meetings: readonly MeetingPlan[];
  /** Meetings that just ended. They are mentioned, not counted. */
  waiting: readonly MeetingPlan[];
  projects: readonly UnreadProject[];
  inbox: readonly PendingInboxItem[];
  /** Why meetings are missing. A calendar that could not be read is not an empty one. */
  unread: string;
}

export interface ClearChoice extends Pick<Clearing, "actions" | "meetings" | "projects" | "inbox"> { later: boolean }

export interface ClearResult {
  done: string[];
  left: string[];
  actions?: ActionBatch;
  meetings?: MeetingBatch;
  read?: ReadBatch;
  inbox?: DismissBatch;
}

export const READING = "日程还在读取";
export const calendarGap = ({ feed, calendarData }: CdhDealHubPlugin): string =>
  !feed.available ? "没有开启读取日程" : calendarData.error || (calendarData.fetchedAt ? "" : READING);

export function collectClearing(plugin: CdhDealHubPlugin, now = Date.now()): Clearing {
  const { feed, calendarData, engine, activity } = plugin, day = localDay(new Date(now)), unread = calendarGap(plugin);
  const plans = unread ? [] : plugin.meetings.plan(calendarData.events, engine, feed.readsMac, now);
  const projects: UnreadProject[] = [];
  for (const [key, items] of activity.changes) {
    const company = engine.getCompany(key);
    if (company) projects.push({ company, items });
  }
  return { actions: actionEntries(plugin.settings.followUps, false).filter(({ action }) => action.due && action.due <= day),
    meetings: plans.filter(plan => plan.action !== "wait"), waiting: plans.filter(plan => plan.action === "wait"), projects: projects.sort((a, b) => b.items[0].mtime - a.items[0].mtime),
    inbox: plugin.inbox.pending, unread };
}

export const clearingCount = (list: Pick<Clearing, "actions" | "meetings" | "projects" | "inbox">) => list.actions.length + list.meetings.length + list.projects.length + list.inbox.length;

const KEPT = { changed: "项行动刚有改动", conflict: "项行动有两个版本，请在设置中选择" } as const;

function tell(list: string[], count: number, text: string): void {
  if (count) list.push(`${count} ${text}`);
}

/** The form that holds the change is usually out of sight, so its project is named. */
function tellUnsaved(plugin: CdhDealHubPlugin, list: string[], keys: readonly string[], advice: string): void {
  const names = new Set(keys.map(key => plugin.engine.getCompany(key)?.name ?? key));
  tell(list, keys.length, `项行动有未保存的修改，${advice}：${[...names].join("、")}`);
}

/** One group failing must not stop or hide the others. */
async function attempt(left: string[], label: string, run: () => void | Promise<void>): Promise<void> {
  try { await run(); }
  catch (error) { left.push(`${label}：${error instanceof Error ? error.message : String(error)}`); }
}

function announceProjects(plugin: CdhDealHubPlugin, batch: ReadBatch): Set<string> {
  const keys = new Set(batch.changes.map(item => item.key));
  plugin.engine.trigger("activity-reviewed", keys);
  return keys;
}

/** Does exactly what was ticked, one save per group. Rows that no longer match the screen stay as they are. */
export async function runClearing(plugin: CdhDealHubPlugin, choice: ClearChoice): Promise<ClearResult> {
  const done: string[] = [], left: string[] = [], result: ClearResult = { done, left };
  const { engine } = plugin;
  if (choice.actions.length) await attempt(left, "行动没有处理", async () => {
    const batch = await plugin.updateFollowUps(choice.actions.map(({ key, action }) => ({ key, item: action })), choice.later ? "later" : "toggle");
    if (batch.changes.length) result.actions = batch;
    tell(done, batch.changes.length, choice.later ? "项行动顺延到明天" : "项行动已完成");
    for (const reason of ["changed", "conflict"] as const) tell(left, batch.skipped.filter(item => item.reason === reason).length, KEPT[reason]);
    tellUnsaved(plugin, left, batch.skipped.filter(item => item.reason === "editing").map(item => item.ref.key), "请到项目档案保存或取消");
  });
  if (choice.meetings.length) await attempt(left, "会议没有处理", () => {
    const gap = calendarGap(plugin);
    if (gap) throw new Error(gap);
    const moved: string[] = [], reopened: string[] = [];
    // The calendar entries on screen are the live ones. Only a new plan shows that a note or a project has turned up since.
    const plans = new Map(plugin.meetings.plan(plugin.calendarData.events, engine, plugin.feed.readsMac).map(plan => [plan.event.id, plan]));
    const batch = plugin.meetings.decideMany(choice.meetings.flatMap(({ event, action, path, mtime }) => {
      if (action === "ask") return [];
      const live = currentMeeting(plugin, event), plan = plans.get(event.id);
      if (!live) { moved.push(event.summary); return []; }
      // The reader said that there are no minutes. Only minutes speak against that, not the days that pass.
      const same = !plan || (action === "link" || action === "skip" ? plan.action === action && plan.path === path : plan.action !== "link" && plan.action !== "ask");
      if (!same) { reopened.push(event.summary); return []; }
      return [{ event: live, path: action === "link" ? path! : null, mtime }];
    }), engine);
    if (batch.changes.length) {
      result.meetings = batch;
      plugin.refreshMeetingLinks(true);
    }
    const linked = batch.changes.filter(change => change.after?.path).length;
    tell(done, linked, "场会议已关联纪要");
    tell(done, batch.changes.length - linked, "场会议设为无需归档");
    for (const { event, reason } of batch.failed) left.push(`${event.summary}：${reason}`);
    for (const title of reopened) left.push(`${title}：依据有变化，请重新核对。`);
    for (const title of moved) left.push(`${title}：日程已变化，请重新核对。`);
  });
  if (choice.projects.length) await attempt(left, "动态没有处理", () => {
    const shown = choice.projects.flatMap(({ company, items }) => items.map(({ path, mtime }) => ({ key: company.key, path, mtime })));
    const batch = plugin.activity.readAll(shown, key => engine.getCompany(key));
    if (batch.changes.length) {
      result.read = batch;
      tell(done, announceProjects(plugin, batch).size, "个项目的动态已读");
    }
    tell(left, batch.skipped, "条动态刚有更新");
  });
  if (choice.inbox.length) await attempt(left, "收件箱没有处理", () => {
    const batch = plugin.inbox.dismiss(choice.inbox);
    if (batch.items.length) {
      result.inbox = batch;
      engine.trigger("inbox-updated");
    }
    tell(done, batch.items.length, "件文件不再提示");
    tell(left, batch.skipped, "件文件刚有变化");
  });
  if (done.length) plugin.lastClearing = result;
  return result;
}

/** Puts a filing task into the assistant's box. Sending it stays with the reader, and the files wait until they have been filed. */
export async function giveTask(plugin: CdhDealHubPlugin, prompt: string, files: Parameters<InboxQueue["hand"]>[0], target: AiAssistantTarget): Promise<void> {
  if (!await sendPromptToAssistant(plugin.app, prompt, target)) return;
  plugin.inbox.hand(files);
  plugin.engine.trigger("inbox-updated");
}

/** One task for all of these files, as far as they are still what the list showed. */
export async function handOver(plugin: CdhDealHubPlugin, items: readonly PendingInboxItem[], copies: readonly OtherVault[], target = installedAssistant(plugin.app)): Promise<void> {
  const live = plugin.inbox.current(items);
  if (live.length < items.length) new Notice(`${items.length - live.length} 件文件刚有变化，没有交出。`);
  if (!live.length) return;
  const twins = plugin.inbox.twins(), files = live.map(({ path, mtime }) => ({ path, date: twins.get(path)?.day ?? localDay(new Date(mtime)), beside: twins.get(path)?.notes.map(note => note.path) }));
  await giveTask(plugin, buildInboxPrompt({ profile: plugin.profile, mode: plugin.getVaultMode(), files, copies }), live, target);
}

/** Takes back the latest run. A group that cannot be saved stays available for another try. */
export async function undoClearing(plugin: CdhDealHubPlugin): Promise<{ done: string[]; left: string[] }> {
  const done: string[] = [], left: string[] = [], result = plugin.lastClearing;
  if (!result) return { done, left };
  const report = (total: number, restored: number, unit: string, outcome = "已恢复") => {
    tell(done, restored, unit + outcome);
    tell(left, total - restored, `${unit}之后又有改动，保持现状`);
  };
  const { actions, meetings, read, inbox } = result;
  if (actions) await attempt(left, "行动没有撤销", async () => {
    const { restored, kept, unpinned, editing } = await plugin.undoFollowUps(actions);
    if (editing.length) result.actions = { ...actions, changes: editing };
    else delete result.actions;
    const added = actions.changes.every(change => !change.before);
    report(restored + kept, restored, "项行动", added ? "已移除" : undefined);
    tellUnsaved(plugin, left, editing.map(item => item.key), "取消后可以再撤销");
    tell(left, unpinned, "件今日重点已满，没有放回");
  });
  if (meetings) await attempt(left, "会议没有撤销", async () => {
    const restored = plugin.meetings.undoMany(meetings);
    delete result.meetings;
    if (restored) plugin.refreshMeetingLinks(true);
    report(meetings.changes.length, restored, "场会议");
    // A decided meeting leaves the calendar after a week. An open one stays, so it has to be read again.
    if (meetings.changes.some(({ id }) => !plugin.calendarData.events.some(event => event.id === id))) await plugin.refreshCalendar();
  });
  if (read) await attempt(left, "动态没有撤销", () => {
    const restored = plugin.activity.undoRead(read, key => plugin.engine.getCompany(key));
    delete result.read;
    if (restored) announceProjects(plugin, read);
    report(read.changes.length, restored, "条动态");
  });
  if (inbox) await attempt(left, "收件箱没有撤销", () => {
    const restored = plugin.inbox.restore(inbox);
    delete result.inbox;
    if (restored) plugin.engine.trigger("inbox-updated");
    report(inbox.items.length, restored, "件文件");
  });
  if (result.actions || result.meetings || result.read || result.inbox) result.done = ["还有没撤销的部分"];
  else plugin.lastClearing = undefined;
  return { done, left };
}
