import type CdhDealHubPlugin from "./main";
import { macCalendar } from "./runtime";
import { CalendarFeed } from "./calendarFeed";
import { VaultProfile } from "./vaultProfile";

// Obsidian scopes these markers to this app and vault. A reminder is never a
// pending operation: after a reload all choices are reconstructed from scratch.
export const SETUP_KEY = "cdh-deal-hub:setup:v1";
export type SetupInvite = "first" | "resume" | "";
export function setupInvite(plugin: CdhDealHubPlugin, hasSettings: boolean): SetupInvite {
  const { app, activity, profile, devices } = plugin;
  const saved = app.loadLocalStorage(SETUP_KEY);
  if (saved === "resume") return "resume";
  if (saved || hasSettings || activity.hasBaseline || profile.personal || profile.preferredOwner || devices.enabled) return "";
  return ["display", "calendar-permissions", "workspace:general:v1", "workspace:cdh:v1", "mobile-ui:v1"]
    .some(key => app.loadLocalStorage(`cdh-deal-hub:${key}`) != null) ? "" : "first";
}

export interface SetupChoice { owner?: string; personal?: boolean; read?: boolean; publish?: boolean }
export interface SetupResult { message: string; warning?: boolean; reload?: boolean }
const changed = "库、成员目录或权限已变化。请重新检查，必要时重新启用插件。";
const denied = "已保存本机读取授权，但未能读取 Mac 日历。请检查系统权限后重试，或继续使用工作台。";

/** One submission per rendered set of options. Only additive grants here;
 * stopping a publisher (including deletion) stays in CalendarAccess. */
export class SetupPlan {
  private readonly profile;
  private readonly devices;
  private readonly feed;
  private readonly enabled;
  private readonly channel;
  private readonly scope;
  private readonly read;
  private readonly published;
  private spent = false;

  constructor(private plugin: CdhDealHubPlugin, private active: () => boolean) {
    this.profile = plugin.profile;
    this.devices = plugin.devices;
    this.feed = plugin.feed;
    this.enabled = this.devices.enabled;
    this.channel = this.feed.channel.enabled;
    this.scope = this.devices.stageOnly;
    this.read = this.feed.readsMac;
    this.published = this.feed.publishing;
  }

  private current(read: boolean, member?: string): boolean {
    const { plugin, profile, devices, feed } = this;
    return this.active() && plugin.profile === profile && plugin.devices === devices && plugin.feed === feed &&
      profile.matchesSetup(member) && devices.enabled === this.enabled && devices.stageOnly === this.scope &&
      feed.channel.enabled === this.channel && feed.readsMac === read && feed.publishing === this.published && feed.permissionsCurrent;
  }

  get ready() { return this.current(this.read); }
  get confirmed() { return !!this.profile.ownerRoot && this.profile.owner === this.profile.preferredOwner; }
  get canConnectPersonal() {
    return !this.profile.team && !this.profile.personal && !this.enabled && !this.plugin.app.loadLocalStorage("cdh-deal-hub:replicas-v1");
  }
  canSelect(member: string): boolean {
    return this.profile.team && !this.confirmed && this.profile.folders.has(member) && !this.channel &&
      (!this.enabled || (!this.profile.preferredOwner && member === this.profile.owner));
  }

  async apply({ owner, personal, read, publish }: SetupChoice): Promise<SetupResult> {
    const { plugin, profile, feed } = this;
    if (!owner && !personal && !read && !publish) return { message: "未选择新权限，原设置保持不变。" };
    if (this.spent || !this.current(this.read, owner) || (owner && !this.canSelect(owner)) ||
        (personal && !this.canConnectPersonal) ||
        (read && (!macCalendar || this.read || this.channel)) ||
        (publish && (!macCalendar || (!profile.personal && !personal) || this.published || !(this.read || read)))) {
      return { message: changed, warning: true };
    }
    this.spent = true;
    const messages: string[] = [];
    let warning = false, reload = false;
    if (read) {
      try { await feed.setLocalSource(true, plugin.calendarData); }
      catch { messages.push("读取授权未保存，请检查本机存储空间。"); warning = true; }
    }
    const reading = this.read || (!!read && !warning);
    let fresh = false;
    if (reading && (read || publish)) {
      if (!this.current(true)) return { message: changed, warning: true };
      const before = plugin.calendarData;
      try {
        await plugin.refreshCalendar(false, true);
        const data = plugin.calendarData;
        fresh = data !== before && !!data.fetchedAt && !data.error;
      } catch { /* A driver failure is distinct from consent being saved. */ }
      if (!this.current(true)) return { message: changed, warning: true };
      if (!fresh) { warning = true; messages.push(denied); }
      else if (read) messages.push("已读取本机日程。");
    }
    if (owner || personal) {
      if (!this.current(reading, owner) || (personal && !this.canConnectPersonal)) {
        return { message: messages.join("") + changed, warning: true };
      }
      try {
        if (owner) profile.selectOwner(owner);
        else profile.authorizePrivate();
        messages.push(owner ? `已确认目录 ${profile.folders.get(owner)}。` : "已确认个人库。");
        reload = true;
      } catch {
        warning = true;
        messages.push("身份未保存，请检查当前库与本机存储后重试。");
      }
      if (reload) {
        try {
          plugin.app.saveLocalStorage(SETUP_KEY, "resume");
          if (plugin.app.loadLocalStorage(SETUP_KEY) !== "resume") throw new Error();
        } catch { messages.push("继续设置提醒未保存，重启后请用命令打开。"); warning = true; }
      }
    }
    if (publish) {
      let published = false;
      if (fresh && (!personal || reload)) {
        // Bind just this explicit snapshot to the newly verified identity. The
        // running view and its sync workers stay on their original profile until reload.
        const target = personal ? new CalendarFeed(plugin.app, new VaultProfile(plugin.app)) : feed;
        if (!this.active() || !target.personal || !target.readsMac || !target.permissionsCurrent ||
            plugin.feed !== feed || !profile.current || target.publishing) {
          return { message: messages.join("") + changed, warning: true, reload };
        }
        try {
          await target.setPublished(true, plugin.calendarData);
          published = target.publishing;
          if (published) messages.push("工作日程已发布到个人库。");
        } catch {
          warning = true;
          published = target.publishing;
          messages.push(published ? "已允许发布，但快照未写入。请检查个人库写入权限后重试。" : "发布授权未保存，请检查本机存储。");
        }
      }
      if (!published) { warning = true; messages.push("未开启日程发布。"); }
    }
    return { message: messages.join(""), warning, reload };
  }
}
