import { Notice } from "obsidian";
import type { App } from "obsidian";
import type { CalendarFetchResult } from "./calendarService";
import type { VaultIndexEngine } from "./indexEngine";
import { decodeCalendar, encodeCalendar } from "./calendarSnapshot";
import { ensureSyncDir } from "./deviceSync";
import { macCalendar, PERSONAL_DIR } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import { CalendarChannel } from "./calendarChannel";

const FILE = `${PERSONAL_DIR}/calendar.json`;
const PERMISSIONS = "cdh-deal-hub:calendar-permissions";
const PAUSED = '{"version":1,"paused":true}';
const STALE_MS = 15 * 60_000;

/** Only a consenting Mac can publish. A team vault has a separate personal
 * calendar key; neither its board replicas nor its personal-vault profile change. */
export class CalendarFeed {
  readonly channel: CalendarChannel;
  private lastGood = "";
  private lastStamp = "";
  private lastPublished = 0;
  private lastPayload = "";
  private writes = Promise.resolve();
  private warning = "";
  private disabled: boolean;
  private localSource: boolean;

  constructor(private app: App, private profile: VaultProfile) {
    this.channel = new CalendarChannel(app, profile);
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
  get permissionsCurrent(): boolean {
    const saved = this.app.loadLocalStorage(PERMISSIONS);
    const read = saved?.vault === this.profile.name && saved.read === true;
    return this.localSource === read && this.disabled === (!read || saved.publish !== true) &&
      (this.profile.personal || this.disabled);
  }

  get personal() { return this.profile.current && this.profile.personal; }
  get readsMac() { return macCalendar && this.localSource && this.profile.current; }
  get available() { return this.readsMac || (!macCalendar && (this.personal || this.channel.receiving)); }
  get publishing() { return this.readsMac && (this.personal ? !this.disabled : this.channel.sending); }

  async setLocalSource(enabled: boolean, current: CalendarFetchResult): Promise<void> {
    if (!macCalendar) return;
    if (!enabled && this.channel.enabled) await this.channel.disconnect();
    if (!enabled && this.personal && this.publishing) await this.setPublished(false, current);
    this.savePermissions(enabled, enabled && this.personal && this.publishing);
  }

  private workSnapshot(data: CalendarFetchResult): string {
    return encodeCalendar({ ...data, events: data.events.filter(e => e.isWorkMeeting && !e.isHoliday && !e.allDay && !e.archived) });
  }

  async enableChannel(data: CalendarFetchResult): Promise<void> {
    if (!this.readsMac || this.personal || !this.profile.team || !data.fetchedAt || data.error) {
      throw new Error("请先开启读取本机日程并成功刷新一次。");
    }
    await this.channel.enable(this.workSnapshot(data));
  }

  get warningText(): string { return this.channel.error || this.warning; }

  describe(fetchedAt: number): string {
    if (!this.available) return this.channel.error || (macCalendar ? "未开启 Mac 日历" : this.profile.team ? "仅本库行动 · 连接私人日程" : "当前仅显示本库行动");
    if (macCalendar) return this.warningText;
    if (!fetchedAt) return "等待 Mac 日程";
    const time = new Date(fetchedAt);
    const local = `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
    const status = this.warningText || (Date.now() - fetchedAt > STALE_MS ? "可能已过期" : "");
    return `${this.personal ? "Mac" : "私人日程"} · ${local}${status ? ` · ${status}` : ""}`;
  }

  async setPublished(enabled: boolean, current: CalendarFetchResult): Promise<void> {
    if (!this.readsMac || !this.personal) return;
    this.savePermissions(true, enabled);
    this.lastPublished = 0;
    await this.publish(current, true);
  }

  async publish(data: CalendarFetchResult, explicit = false): Promise<void> {
    if (this.readsMac && this.channel.sending) {
      if (data.error || !data.fetchedAt) return;
      try { await this.channel.publish(this.workSnapshot(data), explicit); }
      catch (e) {
        if (explicit) throw e;
        if (!this.channel.error) new Notice("私人日程快照未更新，请打开日程来源重试。");
      }
      return;
    }
    if (!macCalendar || !this.personal || (!explicit && !this.publishing)) return;
    this.writes = this.writes.then(async () => {
      if (!this.personal || (!explicit && !this.publishing)) return;
      if (this.publishing && (data.error || !data.fetchedAt)) return;
      const raw = this.publishing ? this.workSnapshot(data) : PAUSED;
      const payload = raw.slice(raw.indexOf('"events":'));
      // Note edits can cause repeated calendar matching. Heartbeat once per
      // normal refresh interval; never churn iCloud for each metadata event.
      if (!explicit && payload === this.lastPayload && data.fetchedAt - this.lastPublished < 240_000) return;
      const fs = this.app.vault.adapter;
      await ensureSyncDir(fs, PERSONAL_DIR);
      // A permissions change or a newly arrived team marker while waiting for
      // storage must not turn an earlier personal preview into a shared file.
      if (raw !== PAUSED && (!this.publishing || !this.permissionsCurrent || !this.profile.matchesSetup())) {
        throw new Error("日程发布权限已变化。");
      }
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
    if (macCalendar || !this.available || !this.lastGood) return null;
    return decodeCalendar(this.lastGood, engine);
  }
  async read(engine: VaultIndexEngine, force: boolean): Promise<CalendarFetchResult> {
    const unavailable = (error: string): CalendarFetchResult => ({ events: [], fetchedAt: 0, error });
    if (!this.personal) {
      if (!this.channel.receiving) {
        this.lastGood = "";
        return unavailable(this.describe(0));
      }
      try {
        const raw = await this.channel.read(force);
        if (!this.channel.receiving) return unavailable(this.describe(0));
        const data = decodeCalendar(raw, engine);
        this.lastGood = raw;
        return data;
      } catch (e) {
        this.lastGood = "";
        return unavailable(this.channel.error || (e instanceof Error ? e.message : "私人日程暂不可用，请刷新后重试。"));
      }
    }
    if (!this.available) return unavailable(this.describe(0));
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
