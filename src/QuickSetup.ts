import { Modal, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { CalendarAccess, calendarSource } from "./calendarAccess";
import { devicePlatform, StagePairing } from "./deviceSettings";
import { CALENDAR_PRIVACY, macCalendar, mobile } from "./runtime";
import { SetupPlan, type SetupResult } from "./setup";

const reload = "请先保存草稿，在「设置 → 第三方插件」关闭再开启 CDH Deal Hub 一次。回到工作台点「继续设置」，或运行「快速设置与权限」。";

export class QuickSetup extends Modal {
  private busy = false;
  private closed = false;
  private child?: Modal;
  private status?: HTMLElement;
  private changedIdentity = false;

  constructor(private plugin: CdhDealHubPlugin, private done: (reload: boolean) => void, private fromSettings: boolean) {
    super(plugin.app);
  }

  onOpen(): void {
    this.setTitle("快速设置与权限");
    this.modalEl.addClass("cdh-note-sheet", "cdh-setup-sheet");
    this.contentEl.addClass("cdh-intake-modal", "cdh-setup");
    this.render();
    for (const event of ["calendar-status", "calendar-updated", "device-status", "device-updated"]) this.plugin.engine.on(event, this.update);
  }

  onClose(): void {
    this.closed = true;
    this.child?.close();
    for (const event of ["calendar-status", "calendar-updated", "device-status", "device-updated"]) this.plugin.engine.off(event, this.update);
    this.contentEl.empty();
    this.done(this.changedIdentity || this.busy);
  }

  private update = () => {
    const { devices, feed, calendarData } = this.plugin;
    if (!this.status) return;
    if (this.changedIdentity) {
      this.status.setText("身份已保存 · 重新启用插件后更新连接状态");
      return;
    }
    const scope = !devices.enabled ? "看板仅在本机" : devices.personal ? "个人库明文同步" : devices.stageOnly ? "仅同步看板阶段" : "已配对完整记录";
    const sync = devices.paused ? "已暂停" : devices.error ? "同步需检查" : devices.boardStatus || (devices.pending ? "待写入" : "");
    const calendar = feed.readsMac && calendarData.error ? "本机读取已授权，Mac 日历读取失败" :
      !macCalendar && !feed.available && !feed.warningText ? "未连接日程" : calendarSource(this.plugin);
    this.status.setText([scope, sync, calendar, feed.personal && feed.publishing ? "已开启发布" : "", feed.channel.enabled ? feed.channel.status : ""].filter(Boolean).join(" · "));
  };

  private async run(work: () => Promise<SetupResult>): Promise<void> {
    if (this.closed || this.busy || this.child) return;
    this.busy = this.contentEl.inert = true;
    this.contentEl.setAttribute("aria-busy", "true");
    let result: SetupResult;
    try { result = await work(); }
    catch { result = { warning: true, message: "未能完成设置。请检查本机存储，重新打开并核对各项状态。" }; }
    finally {
      this.busy = this.contentEl.inert = false;
      this.contentEl.removeAttribute("aria-busy");
    }
    if (this.closed) return;
    this.changedIdentity = !!result.reload;
    this.plugin.engine.trigger("calendar-status");
    this.render(result);
    this.contentEl.scrollTop = 0;
  }

  private render(result?: SetupResult): void {
    const { contentEl: root, plugin } = this;
    const { profile, devices, feed } = plugin;
    const plan = new SetupPlan(plugin, () => !this.closed);
    root.empty();
    const intro = root.createDiv({ cls: "cdh-setup-intro" });
    setIcon(intro.createSpan({ cls: "cdh-setup-icon", attr: { "aria-hidden": "true" } }), "layers");
    const name = intro.createDiv();
    name.createEl("strong", { text: profile.name });
    name.createSpan({ text: `${devicePlatform} · ${plugin.getVaultMode() === "general" ? "个人工作台" : "团队看板"}` });
    this.status = root.createDiv({ cls: "cdh-setup-state", attr: { role: "status" } });
    this.update();
    const note = (text: string) => root.createDiv({ cls: "cdh-access-note", text });
    if (result) root.createDiv({ cls: `cdh-setup-result${result.warning ? " is-warning" : ""}`, text: result.message, attr: { role: result.warning ? "alert" : "status" } });
    const ready = plan.ready;
    if (!ready) note(result?.reload ? reload : "库、成员目录或权限已变化。请保存草稿，关闭再开启 CDH Deal Hub 后核对。");
    else note("看板、检索和行动无需额外授权。拍照、选文件或粘贴时，再按系统提示确认。");

    const row = (label: string, detail: string, key: string) => {
      const line = root.createEl("label", { cls: "cdh-setup-choice" });
      const check = line.createEl("input", { type: "checkbox", cls: `cdh-setup-${key}` });
      const text = line.createSpan();
      text.createEl("strong", { text: label });
      text.createSpan({ text: detail });
      return check;
    };
    let owner: HTMLSelectElement | undefined, personal: HTMLInputElement | undefined;
    let read: HTMLInputElement | undefined, publish: HTMLInputElement | undefined;
    if (ready && profile.team) {
      const line = root.createDiv({ cls: "cdh-setup-folder" });
      line.createEl("strong", { text: plan.confirmed ? `我的成员目录 · ${profile.ownerRoot}` : "我的成员目录" });
      if (!plan.confirmed && profile.folders.size) {
        owner = line.createEl("select", { cls: "cdh-select cdh-setup-owner", attr: { "aria-label": "我的成员目录" } });
        owner.createEl("option", { text: "暂不选择" }).value = "";
        for (const [member, folder] of profile.folders) if (plan.canSelect(member)) owner.createEl("option", { text: folder, value: member });
      }
      if (!profile.folders.size) note("尚无可用成员目录。请等团队库下载完成后重新启用插件。");
      else note(plan.confirmed ? "共享库中的普通笔记和 Inbox 对团队可见。" : "只选自己的目录。普通笔记和 Inbox 对团队可见。应用后重新启用一次插件，再分别配对看板和日程。");
    } else if (ready && plan.canConnectPersonal) {
      personal = row("连接个人库（确认仅本人使用）", "行动、备忘、置顶和阶段会以明文写入 00-System/DealHub。共享库请勿开启。", "private");
    } else if (ready && !profile.personal) note("本机已有同步记录。请到「设备与同步」检查原连接，不要另建一组。");
    if (ready && macCalendar) {
      if (!feed.readsMac && feed.channel.enabled) note("已有日程通道需要检查。请在「日程配对」中处理原通道，再开启本机读取。");
      else if (!feed.readsMac) read = row("读取本机日程", `只读此 Mac 的系统日历，不自动共享。读取受限时，请在${CALENDAR_PRIVACY}中允许 Obsidian。`, "read");
      if ((personal || profile.personal) && !feed.publishing) {
        publish = row("在个人库发布工作日程", "需连接个人库并允许读取。标题、时间、项目标识和入会链接会以明文保存，可能含入会凭据。", "publish");
      }
    } else if (ready) note(profile.team ? "本机不读取系统日历。用独立日程码接收 Mac 发布的工作会议。" : "本机不读取系统日历。连接个人库后可查看 Mac 在同一库发布的工作日程。");
    if (personal) note("首次连接个人库后，需关闭再开启插件一次。只用本机可不选。");

    const actions = root.createDiv({ cls: "cdh-setup-actions" });
    const children: HTMLButtonElement[] = [];
    const child = (text: string, cls: string, factory: (done: () => void) => Modal) => {
      const button = actions.createEl("button", { text, cls: `cdh-cc-btn ${cls}`, attr: { "aria-haspopup": "dialog" } });
      children.push(button);
      button.addEventListener("click", () => {
        if (this.busy || this.child || this.closed) return;
        if (!plan.ready) { this.render({ warning: true, message: "状态已变化，请重新核对。" }); return; }
        this.child = factory(() => { this.child = undefined; if (!this.closed) this.render(); });
        this.child.open();
      });
    };
    if (ready && profile.team && plan.confirmed) {
      if (devices.canPair && (!devices.enabled || devices.stageOnly) && !(devices.paired && mobile)) child("阶段配对", "cdh-setup-stage", done => new StagePairing(plugin, done));
      if (feed.channel.supported && (!macCalendar || feed.readsMac || feed.channel.enabled)) child("日程配对", "cdh-setup-calendar", done => new CalendarAccess(plugin, done));
      if (!devices.canPair || !feed.channel.supported) note("安全配对不可用。请检查成员目录、设备密钥存储和 Obsidian 版本（需 1.11.4 或以上）。");
      else note("仅限自己的设备。阶段码不传行动、备忘、置顶或日程。日程需单独授权，团队可见密文文件名和大小。" + (macCalendar && !feed.readsMac ? "先应用本机读取，再配对日程。" : ""));
    } else if (ready && feed.available) child("管理日程", "cdh-setup-calendar", done => new CalendarAccess(plugin, done));
    if (ready && feed.available && (plugin.calendarData.error || feed.warningText)) {
      const retry = actions.createEl("button", { text: "重新检查日程", cls: "cdh-cc-btn cdh-setup-retry" });
      children.push(retry);
      retry.addEventListener("click", () => void this.run(async () => {
        if (!plan.ready) return { warning: true, message: "权限已变化，请重新核对。" };
        await plugin.refreshCalendar(false, true);
        const warning = !plan.ready || !!plugin.calendarData.error || !!feed.warningText || !plugin.calendarData.fetchedAt;
        return { warning, message: warning ? "日程仍不可用，请在「日程来源与配对」检查来源和系统权限。" : "日程已更新。" };
      }));
    }
    const footer = root.createDiv({ cls: "cdh-modal-footer cdh-setup-footer" });
    const open = footer.createEl("button", { cls: "cdh-btn-primary cdh-setup-home", text: this.fromSettings ? "完成" : "打开工作台" });
    open.addEventListener("click", () => {
      if (owner?.value || personal?.checked || read?.checked || publish?.checked) { this.render(); return; }
      this.close();
      if (!this.fromSettings) void plugin.activateHubView();
    });
    if (!owner && !personal && !read && !publish) return;
    const hint = footer.createSpan({ cls: "cdh-setup-hint", attr: { role: "status" } });
    const apply = footer.createEl("button", { cls: "cdh-setup-apply", text: "应用所选" });
    const change = () => {
      if (publish) {
        publish.disabled = !!((personal && !personal.checked) || (read && !read.checked));
        if (publish.disabled) publish.checked = false;
      }
      const dirty = !!(owner?.value || personal?.checked || read?.checked || publish?.checked);
      for (const child of children) child.disabled = dirty;
      apply.disabled = !dirty;
      hint.setText(!dirty ? "未选择新权限" : owner?.value || personal?.checked ? "应用后需重新启用插件" : "只开启勾选项");
      apply.toggleClass("cdh-btn-primary", dirty);
      apply.toggleClass("cdh-btn-secondary", !dirty);
      open.toggleClass("cdh-btn-primary", !dirty);
      open.toggleClass("cdh-btn-secondary", dirty);
      open.setText(dirty ? "放弃更改" : this.fromSettings ? "完成" : "打开工作台");
    };
    for (const control of [owner, personal, read, publish]) control?.addEventListener("change", change);
    change();
    apply.addEventListener("click", () => {
      apply.setText("正在应用…");
      void this.run(() => plan.apply({ owner: owner?.value, personal: personal?.checked, read: read?.checked, publish: publish?.checked }));
    });
  }
}
