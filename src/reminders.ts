import { Notice } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import { clearingCount, collectClearing } from "./clearing";
import { macCalendar, NOTIFICATION_PRIVACY } from "./runtime";
import { localDay } from "./ui";

/** Not tied to one vault: both windows of this Mac read it, and only the vault named here sends. */
const KEY = "cdh-deal-hub:reminders:v1";
const MINUTE = 60_000, AHEAD = 10 * MINUTE, STALE = 5 * MINUTE;

/** `told` is the last day with an evening reminder. */
export interface ReminderChoice { vault: string; meeting: boolean; evening: string; told?: string }

const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);

/** Two kinds of macOS notification, both off until asked for. They say a time or a number, never what it is about. */
export class Reminders {
  /** How long macOS may take to show a notification. A refused one is not reported in any other way. */
  patience = 4000;
  private readonly said = new Set<string>();
  private readonly open = new Set<Notification>();
  private asked = 0;
  /** The same as `told`, for a store that takes nothing any more. */
  private told = "";

  constructor(private plugin: CdhDealHubPlugin) {}

  get choice(): ReminderChoice {
    const off = { vault: "", meeting: false, evening: "" };
    try { return { ...off, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; }
    catch { return off; }
  }

  /** The sender stays the same until it is changed by name, or until nothing is switched on any more. */
  set(change: Partial<ReminderChoice>): boolean {
    const now = this.choice, active = now.vault && (now.meeting || now.evening);
    const next = JSON.stringify({ ...now, vault: active ? now.vault : this.vault, ...change });
    try { localStorage.setItem(KEY, next); return localStorage.getItem(KEY) === next; }
    catch { return false; }
  }

  get vault(): string { return this.plugin.app.vault.getName(); }

  start(): void {
    if (macCalendar) this.plugin.registerInterval(window.setInterval(() => void this.tick(), MINUTE / 2));
  }

  async tick(now = Date.now()): Promise<void> {
    const { plugin, choice } = this;
    if (!macCalendar || choice.vault !== this.vault) return;
    if (choice.meeting && plugin.feed.readsMac) {
      // The window may have been covered for hours, and then nothing else reads the calendar.
      if (now - Math.max(plugin.calendarData.fetchedAt, this.asked) > STALE) {
        this.asked = now;
        await plugin.refreshCalendar();
      }
      this.announce(plugin.calendarData.events, now);
    }
    const day = localDay(new Date(now)), working = ![0, 6].includes(new Date(now).getDay());
    if (choice.evening && working && clock(now) >= choice.evening && ![choice.told, this.told].includes(day) && plugin.engine.isMetadataReady) {
      const count = clearingCount(collectClearing(plugin, now));
      this.told = day;
      this.set({ told: day });
      if (count) void this.send("今天还有事没有收尾", `还有 ${count} 件，点开可以一次处理。`, () => plugin.openClearing());
    }
  }

  private announce(events: readonly CalendarEventItem[], now: number): void {
    const id = (event: CalendarEventItem) => `${event.id} ${event.startMs}`;
    const due = events.filter(event => event.isWorkMeeting && event.startMs > now && event.startMs - now <= AHEAD && !this.said.has(id(event)));
    for (const event of due) this.said.add(id(event));
    for (const start of new Set(due.map(event => event.startMs))) {
      const [only, ...more] = due.filter(event => event.startMs === start);
      void this.send(`${Math.ceil((start - now) / MINUTE)} 分钟后有${more.length ? ` ${more.length + 1} 场` : ""}会议`, `${clock(start)} 开始`, async () => {
        const view = await this.plugin.activateHubView(), live = !more.length && this.plugin.calendarData.events.find(event => id(event) === id(only));
        if (live) view?.showBrief(live);
        else view?.switchTab("agenda");
      });
    }
  }

  /** The first one ever makes macOS ask for permission, so this runs only on a press of the button or after a switch was turned on. */
  test(): Promise<boolean> {
    return this.show("测试通知", "提醒会这样显示，只有时间和数量。", () => {});
  }

  private async send(title: string, body: string, clicked: () => void | Promise<void>): Promise<void> {
    if (!await this.show(title, body, clicked)) new Notice(`${title}，${body}（macOS 没有显示这条通知，请检查${NOTIFICATION_PRIVACY}。）`, 15_000);
  }

  private show(title: string, body: string, clicked: () => void | Promise<void>): Promise<boolean> {
    return new Promise(done => {
      const item = new Notification(title, { body });
      this.open.add(item);
      const late = window.setTimeout(() => done(false), this.patience);
      item.onshow = () => { window.clearTimeout(late); done(true); };
      item.onclose = () => this.open.delete(item);
      item.onclick = () => { this.raise(); void clicked(); };
    });
  }

  /** A click makes Obsidian the active app, but with two vaults open not necessarily with this window in front. */
  private raise(): void {
    try { (require("electron") as { remote: { getCurrentWindow(): { show(): void } } }).remote.getCurrentWindow().show(); }
    catch { window.focus(); }
  }

  dispose(): void {
    for (const item of this.open) item.close();
    this.open.clear();
  }
}
