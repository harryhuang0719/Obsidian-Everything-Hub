import { Notice } from "obsidian";
import type { App } from "obsidian";
import type { CalendarFetchResult } from "./calendarService";
import type { VaultIndexEngine } from "./indexEngine";
import { decodeCalendar, encodeCalendar } from "./calendarSnapshot";
import { ensureSyncDir } from "./deviceSync";
import { macCalendar, PERSONAL_DIR } from "./runtime";
import type { VaultProfile } from "./vaultProfile";

const FILE = `${PERSONAL_DIR}/calendar.json`;
const PERMISSIONS = "cdh-deal-hub:calendar-permissions";
const PAUSED = '{"version":1,"paused":true}';
const STALE_MS = 15 * 60_000;

/** The Mac is the only publisher. The actual vault, not a user-selectable
 * board mode, determines whether a calendar file may ever be accessed. */
export class CalendarFeed {
  private lastGood = "";
  private lastStamp = "";
  private lastPublished = 0;
  private lastPayload = "";
  private writes = Promise.resolve();
  private warning = "";
  private disabled: boolean;
  private localSource: boolean;

  constructor(private app: App, private profile: VaultProfile) {
    const saved = app.loadLocalStorage(PERMISSIONS);
    this.localSource = saved?.vault === profile.name && saved.read === true;
    this.disabled = !this.localSource || saved.publish !== true;
  }

  private savePermissions(read: boolean, publish: boolean): void {
    // Some Obsidian versions remove falsy scalar values instead of storing
    // them. Save one vault-bound record, and verify it before granting access.
    const vault = this.profile.name;
    this.app.saveLocalStorage(PERMISSIONS, { vault, read, publish });
    const saved = this.app.loadLocalStorage(PERMISSIONS);
    if (saved?.vault !== vault || saved.read !== read || saved.publish !== publish) {
      throw new Error("未能保存日程权限，请检查本机存储空间。");
    }
    this.localSource = read;
    this.disabled = !publish;
  }
  get personal() { return this.profile.current && this.profile.personal; }
  get readsMac() { return macCalendar && this.localSource && this.profile.current; }
  get available() { return this.readsMac || (!macCalendar && this.personal); }
  get publishing() { return this.readsMac && this.personal && !this.disabled; }

  async setLocalSource(enabled: boolean, current: CalendarFetchResult): Promise<void> {
    if (!macCalendar) return;
    if (!enabled && this.publishing) await this.setPublished(false, current);
    this.savePermissions(enabled, enabled && this.publishing);
  }

  describe(fetchedAt: number): string {
    if (!this.available) return macCalendar ? "本机日程未开启，可在工作台设置中启用" : this.profile.team ? "个人日程仅在 Everything Hub 显示" : "当前仅显示本库行动";
    if (macCalendar) return this.warning;
    if (!fetchedAt) return "";
    const time = new Date(fetchedAt);
    const local = `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
    const status = this.warning || (Date.now() - fetchedAt > STALE_MS ? "可能已过期" : "");
    return `Mac · ${local}${status ? ` · ${status}` : ""}`;
  }

  async setPublished(enabled: boolean, current: CalendarFetchResult): Promise<void> {
    if (!this.readsMac || !this.personal) return;
    this.savePermissions(true, enabled);
    this.lastPublished = 0;
    await this.publish(current, true);
  }

  publish(data: CalendarFetchResult, explicit = false): Promise<void> {
    if (!macCalendar || !this.personal || (!explicit && !this.publishing)) return Promise.resolve();
    this.writes = this.writes.then(async () => {
      if (!this.personal || (!explicit && !this.publishing)) return;
      if (this.publishing && (data.error || !data.fetchedAt)) return;
      const raw = this.publishing ? encodeCalendar({ ...data, events: data.events.filter(e => e.isWorkMeeting && !e.isHoliday) }) : PAUSED;
      const payload = raw.slice(raw.indexOf('"events":'));
      // Note edits can cause repeated calendar matching. Heartbeat once per
      // normal refresh interval; never churn iCloud for each metadata event.
      if (!explicit && payload === this.lastPayload && data.fetchedAt - this.lastPublished < 240_000) return;
      const fs = this.app.vault.adapter;
      await ensureSyncDir(fs, PERSONAL_DIR);
      await fs.write(FILE, raw);
      this.lastPublished = data.fetchedAt;
      this.lastPayload = payload;
      this.warning = "";
    }).catch(() => {
      const warning = this.disabled ? "未能清空日程快照，请检查个人库权限后重试。" : "个人库日程快照未更新，请检查写入权限。";
      if (this.warning !== warning) new Notice(warning);
      this.warning = warning;
      if (explicit) throw new Error(warning);
    });
    const current = this.writes;
    if (explicit) this.writes = current.catch(() => undefined);
    return current;
  }

  relink(engine: VaultIndexEngine): CalendarFetchResult | null {
    if (!this.personal || !this.lastGood) return null;
    return decodeCalendar(this.lastGood, engine);
  }
  async read(engine: VaultIndexEngine, force: boolean): Promise<CalendarFetchResult> {
    const unavailable = (error: string): CalendarFetchResult => ({ events: [], fetchedAt: 0, error });
    if (!this.available || !this.personal) return unavailable(this.describe(0));
    const fs = this.app.vault.adapter;
    try {
      const stat = await fs.stat(FILE);
      if (!stat && !this.lastGood) return unavailable("等待 Mac 日程。请在 Mac 的 Everything Hub 刷新，等待库文件同步。");
      if (!stat || stat.size > 1_200_000) throw new Error("快照不可用");
      const stamp = `${stat.mtime}:${stat.size}`;
      const raw = !force && this.lastStamp === stamp && this.lastGood ? this.lastGood : await fs.read(FILE);
      if (raw === PAUSED) {
        this.lastGood = this.lastStamp = "";
        return unavailable("Mac 已关闭日程共享。可在个人库的 Hub 设置中重新开启。");
      }
      const data = decodeCalendar(raw, engine);
      if (this.lastGood && raw !== this.lastGood && data.fetchedAt < JSON.parse(this.lastGood).fetchedAt) throw new Error("旧快照");
      this.lastGood = raw;
      this.lastStamp = stamp;
      this.warning = "";
      return data;
    } catch {
      this.warning = "上次可用快照";
      if (this.lastGood && JSON.parse(this.lastGood).fetchedAt <= Date.now() + 300_000) return decodeCalendar(this.lastGood, engine);
      return unavailable("日程快照暂时不可用，请等待库文件同步后重试。");
    }
  }
}
