import { Modal, Notice, Platform, Setting } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { macCalendar, mobile } from "./runtime";
import { CalendarAccess, calendarSource } from "./calendarAccess";
import { addPasteButton, watchMobileEditing } from "./mobileEditing";
import { getStageMeta } from "./types";
import type { BoardStage } from "./types";
import type { Conflict } from "./sharedState";

function describe(plugin: CdhDealHubPlugin, conflict: Conflict, value: Conflict["versions"][number]["value"]) {
  if (value === null) return { stage: "按目录分列", pin: "取消置顶", memo: "清空备忘", action: "删除行动" }[conflict.field];
  if (typeof value === "object") return `${value.text} · ${value.due || "未排期"} · ${value.completedAt ? "已完成" : "待办"}`;
  if (conflict.field === "stage") return getStageMeta(plugin.getVaultMode(), value as BoardStage).label;
  return value === true ? "置顶" : String(value);
}

export const devicePlatform = Platform.isIosApp ? Platform.isTablet ? "iPadOS" : "iOS" :
  Platform.isAndroidApp ? "Android" : mobile ? "移动端" : Platform.isWin ? "Windows" :
  macCalendar ? "macOS" : Platform.isLinux ? "Linux" : "桌面端";

export class DevicePanel extends Modal {
  private cleanup?: () => void;
  constructor(private plugin: CdhDealHubPlugin) { super(plugin.app); }

  onOpen(): void {
    this.titleEl.setText("设备与同步");
    const { engine, manifest } = this.plugin;
    const el = this.contentEl;
    el.addClass("cdh-device-panel");
    const info = el.createDiv({ cls: "cdh-device-summary" });
    const vault = info.createEl("strong");
    info.createSpan({ text: `本机 ${devicePlatform} · v${manifest.version}` });
    const state = info.createDiv({ cls: "cdh-device-state", attr: { role: "status" } });
    const checked = info.createDiv();
    const calendar = info.createDiv();

    const index = el.createEl("details", { cls: "cdh-device-index" });
    const summary = index.createEl("summary");
    const scope = index.createEl("p");
    const body = index.createEl("p");
    const cache = index.createEl("p");
    const release = index.createEl("button", { text: "释放闲置缓存", attr: { type: "button" } });
    index.createEl("p", { text: "搜索索引和预览缓存只留在本机。" });
    const settings = el.createDiv();
    const updateIndex = () => {
      const d = engine.getDiagnostics();
      summary.setText(!d.metadataReady ? "本机索引 · 正在整理文件…" :
        `本机索引 · ${d.projects} 个项目 · ${d.notes} 篇笔记 · ${d.attachments} 个附件`);
      scope.setText(d.metadataReady ? `笔记含索引页，收件箱有 ${d.inbox} 个文件。` : "整理完成后显示文件数量。");
      body.setText(d.bodyDisabledOnMobile ? "移动端只检索标题和元数据。点「预览」才读取单篇正文。" :
        engine.isHydratingFullText ? `正在建立正文索引 · ${engine.fullTextProgress.done}/${engine.fullTextProgress.total}` :
        engine.isFullTextReady ? "正文索引已加载。" :
        this.plugin.settings.enableFullTextIndex ? "正文索引按需加载，当前未加载。" : "本机已关闭正文检索。");
      cache.setText(`${d.searchIndex ? "搜索索引已加载 · " : ""}预览缓存 ${d.snippets}/${d.snippetLimit} 条。` +
        (d.searchInUse ? "正在检索或读取预览，结束后可释放。" : d.canRelease ? "释放后可按需重建，不会删除文件。" : "暂无闲置缓存。"));
      release.disabled = !d.canRelease;
    };
    index.addEventListener("toggle", updateIndex);
    release.addEventListener("click", () => {
      if (engine.releaseIdleSearchMemory()) new Notice("已释放本机闲置缓存。");
      updateIndex();
    });

    const updateSummary = () => {
      const { profile, devices } = this.plugin;
      vault.setText(profile.name);
      const mode = devices.stageOnly ? "加密配对 · 仅看板阶段" : devices.personal ? "个人库 · 完整记录" : "加密配对 · 完整记录";
      const status = !profile.current ? "库名已更改，请重新加载插件" :
        devices.paused ? "已暂停" : devices.error ? "上次同步未完成" :
        devices.team && !devices.paired ? "请恢复配对" : devices.pending ? "待写入" :
        devices.conflicts.length ? `${devices.conflicts.length} 项冲突待处理` : "";
      state.setText(devices.enabled ? [mode, status].filter(Boolean).join(" · ") :
        devices.team ? "仅本机保存 · 尚未配对" : "仅本机保存 · 未连接个人库");
      state.toggleClass("is-warning", !profile.current || !!devices.error || !!devices.conflicts.length);
      // lastRead advances after a successful scan, even if the subsequent write fails.
      const last = devices.lastRead;
      const stale = last && Date.now() - last > 15 * 60_000 && !devices.paused && !devices.error;
      checked.hidden = !devices.enabled;
      checked.setText(last ? `本机上次成功检查库文件：${new Date(last).toLocaleString()}${stale ? "。记录较早，请刷新核对。" : ""}` :
        "启动后，本机尚未成功检查库文件。");
      calendar.setText(calendarSource(this.plugin));
    };

    let open = true;
    const render = () => {
      if (!open) return;
      updateSummary();
      updateIndex();
      settings.empty();
      deviceSettings(this.plugin, settings, render, () => this.close());
    };
    const refresh = () => {
      if (settings.querySelector("input:focus,select:focus,.cdh-pair-code:not(:placeholder-shown),.cdh-paste:disabled,input[readonly]")) {
        updateSummary();
        return;
      }
      render();
    };
    render();
    const stopEditing = watchMobileEditing(this.modalEl, "dialog");
    engine.on("device-status", refresh);
    engine.on("calendar-updated", updateSummary);
    engine.on("calendar-status", updateSummary);
    engine.on("index-updated", updateIndex);
    engine.on("fulltext-progress", updateIndex);
    engine.on("search-cache", updateIndex);
    this.cleanup = () => {
      open = false;
      engine.off("device-status", refresh);
      engine.off("calendar-updated", updateSummary);
      engine.off("calendar-status", updateSummary);
      engine.off("index-updated", updateIndex);
      engine.off("fulltext-progress", updateIndex);
      engine.off("search-cache", updateIndex);
      index.removeEventListener("toggle", updateIndex);
      stopEditing?.();
      settings.querySelectorAll<HTMLInputElement>(".cdh-pair-code,input[readonly]").forEach(field => { field.value = ""; });
    };
  }

  onClose(): void {
    this.cleanup?.();
    this.cleanup = undefined;
    this.contentEl.empty();
  }
}

async function runSetting(rerender: () => void, work: () => Promise<void>, button?: HTMLButtonElement) {
  if (button) button.disabled = true;
  try { await work(); rerender(); }
  catch (error) {
    new Notice(error instanceof Error ? error.message : "未能更新同步设置，请重试。");
    if (button) button.disabled = false;
  }
}

export function deviceSettings(plugin: CdhDealHubPlugin, el: HTMLElement, rerender: () => void, leavePanel?: () => void): void {
  const sync = plugin.devices;
  const run = runSetting.bind(null, rerender);
  new Setting(el).setName("快速设置与权限")
    .setDesc("本机可直接使用。按需连接自己的设备或查看工作日程。")
    .addButton(button => button.setButtonText("快速设置与权限").onClick(() => {
      leavePanel?.();
      plugin.openQuickSetup(leavePanel ? undefined : () => { if (el.isConnected) rerender(); });
    }));
  if (!plugin.profile.matchesSetup()) {
    el.createEl("p", { text: "库或成员目录已变更。请保存草稿，关闭再开启 CDH Deal Hub。" });
    return;
  }
  plugin.mobileHome?.settings(el);
  el.createEl("h3", { text: "跨设备" });
  new Setting(el).setName("日程来源与配对")
    .setDesc(sync.team ? "日程单独授权，不更改看板同步范围。" : "检查本机读取、个人库快照与日程更新时间。")
    .addButton(button => button.setButtonText("管理日程").onClick(() => new CalendarAccess(plugin).open()));
  if (macCalendar) {
    new Setting(el).setName("读取本机日程")
      .setDesc("只读访问 macOS 日历。不会自动把会议写到共享库。")
      .addToggle(t => t.setValue(plugin.feed.readsMac).onChange(on => run(async () => {
        await plugin.feed.setLocalSource(on, plugin.calendarData);
        await plugin.refreshCalendar();
        plugin.engine.trigger("calendar-updated", true);
      })));
  }
  if (sync.team && plugin.profile.folders.size && !sync.enabled && !plugin.feed.channel.enabled) {
    new Setting(el).setName("我的成员目录").setDesc("两台设备需选择同一目录。改动后请重载插件。")
      .addDropdown(d => {
        d.addOption("", "请选择自己的目录");
        for (const [member, root] of plugin.profile.folders) d.addOption(member, root);
        d.setValue(plugin.profile.folders.has(plugin.profile.preferredOwner) ? plugin.profile.preferredOwner : "").onChange(member => {
          if (!member) return;
          try { plugin.profile.selectOwner(member); }
          catch { new Notice("未保存目录，请检查当前库及本机存储。"); rerender(); return; }
          new Notice("已保存本机目录。请关闭再开启插件后再配对。");
          el.empty();
          el.createEl("p", { text: "请重新加载工作台插件以应用成员目录。" });
        });
      });
  }
  if (!sync.personal && !sync.team) {
    const setup = new Setting(el).setName("连接个人库")
      .setDesc("仅限你独享的库。开启后，行动、备忘、置顶和看板位置将以明文文件保存在 00-System/DealHub，其他可访问此库的人也能看到。不要在共享库启用。");
    setup.addButton(b => {
      let armed = false;
      b.setButtonText("连接个人库").onClick(() => {
        if (!armed) { armed = true; b.setButtonText("确认仅本人使用"); return; }
        try { plugin.profile.authorizePrivate(); }
        catch { new Notice("未能确认个人库，请检查库类型及本机存储。"); rerender(); return; }
        b.setButtonText("请重新加载插件").setDisabled(true);
        new Notice("已授权当前个人库。请关闭再开启插件以连接。");
      });
    });
    return;
  }
  if (sync.enabled) {
    const description = sync.paused ? "本机已暂停，期间的修改会在恢复后合并。"
      : sync.error || (sync.stageOnly ? `${sync.boardStatus}。` :
        `${sync.personal ? "个人库明文文件" : "加密配对"} · ${sync.peerCount} 台其他设备有记录。${sync.pending ? "有待写入的修改。" : ""}`);
    new Setting(el).setName(sync.stageOnly ? "仅同步看板阶段" : "行动、备忘、置顶与看板位置")
      .setDesc(description + (sync.stageOnly ? "行动、备忘、置顶和日历不参与同步。" : "显示偏好、最近记录和已读状态只留在本机。"))
      .addButton(b => b.setButtonText(sync.paused ? "恢复同步" : "暂停同步")
        .onClick(() => run(() => plugin.pauseDevices(!sync.paused), b.buttonEl)))
      .addButton(b => b.setButtonText("刷新").setDisabled(sync.paused)
        .onClick(() => run(() => plugin.pullDevices(true), b.buttonEl)));
    el.createEl("p", { cls: "setting-item-description", text: `同步目录：${sync.dir || "等待成员目录下载"}。` +
      (sync.personal ? "记录以明文保存，仅适用于本人独享的库。" : "团队可见加密文件名，请勿把配对码写入库中。") });
    if (sync.stageOnly) {
      const list = el.createDiv({ cls: "cdh-receipts" });
      if (!sync.peerCount) list.createEl("p", { text: "还没有其他设备接入。请在其他设备的同一个库中，打开「设备与同步」并粘贴阶段配对码。" });
      else {
        list.createEl("strong", { text: "本机最新阶段的接收回执" });
        for (const receipt of sync.receipts) {
          const row = list.createDiv({ cls: "cdh-receipt" });
          row.createSpan({ text: receipt.device });
          row.createSpan({ text: receipt.received ? "已接收" : "等待回执", cls: receipt.received ? "is-received" : "" });
        }
        list.createEl("p", { text: "设备按平台和标识前六位区分。回执只表示对方已合并记录，不代表当前在线或本人已查看。" });
      }
    }
    if (sync.conflicts.length) el.createEl("p", { text: "以下记录在多台设备上同时修改。请选择要保留的版本。" });
    for (const conflict of sync.conflicts) {
      const project = plugin.engine.getCompany(conflict.companyKey)?.name ?? conflict.companyKey;
      const field = { stage: "看板位置", pin: "置顶", action: "行动", memo: "备忘" }[conflict.field];
      el.createEl("h4", { text: `${project} · ${field}` });
      for (const version of conflict.versions) {
        new Setting(el).setName(describe(plugin, conflict, version.value))
          .setDesc(`${new Date(version.at).toLocaleString()} · 设备 ${version.actor.slice(0, 6)}`)
          .addButton(b => b.setButtonText("保留此版").onClick(() => run(() => plugin.resolveDevice(conflict, version.actor), b.buttonEl)));
      }
    }
  }
  if (sync.team) boardPairing(plugin, el, rerender);
  if (sync.personal && plugin.feed.readsMac) {
    new Setting(el).setName("在个人库发布工作日程")
      .setDesc("供 Windows、手机和 iPad 查看近 7 天与未来 14 天的工作会议。只含标题、时间、项目标识和受信任的入会链接，不含备注、地点或参会人列表。关闭会清空快照。")
      .addToggle(t => t.setValue(plugin.feed.publishing).onChange(async value => {
        try {
          await plugin.feed.setPublished(value, plugin.calendarData);
          if (value && plugin.calendarData.error) await plugin.refreshCalendar(true);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "未能更新日程快照。");
          rerender();
        }
      }));
  }
}

function boardPairing(plugin: CdhDealHubPlugin, el: HTMLElement, rerender: () => void, stagesOnly = false): void {
  const sync = plugin.devices;
  const run = runSetting.bind(null, rerender);
  if (!sync.enabled && plugin.profile.owner !== plugin.profile.preferredOwner) {
    el.createEl("p", { text: "请先在「快速设置与权限」确认自己的成员目录，再配对设备。" });
    return;
  }
  if (sync.team && !sync.canPair) {
    new Setting(el).setName("设备配对不可用").setDesc(plugin.profile.teamDir ? "请升级至 Obsidian 1.11.4 或以上，并使用支持 Web Crypto 的设备。记录仅保存在本机。" : "等待成员目录下载，再重新加载插件。记录仅保存在本机。");
  } else if (sync.team && !sync.paired) {
    const setup = new Setting(el).setName(sync.enabled ? "恢复配对" : "配对自己的设备")
      .setDesc(`配对后，团队能看到 ${sync.dir} 下的加密文件名。个人日历不同步。请私下传递配对码，不要写入库中。`);
    if (!mobile && !sync.enabled) {
      setup.addButton(b => b.setButtonText("仅配对看板阶段").onClick(() => run(() => plugin.pairDevice(), b.buttonEl)));
      if (!stagesOnly) {
        const more = el.createEl("details");
        more.createEl("summary", { text: "其他同步范围" });
        new Setting(more).setName("完整记录").setDesc("包括看板阶段、行动、备忘和置顶。只在确实需要这些内容时选用。")
          .addButton(b => b.setButtonText("创建完整配对码").onClick(() => run(() => plugin.pairDevice(undefined, "all"), b.buttonEl)));
      }
    }
    let code: HTMLInputElement;
    let confirmAll = false;
    const entry = new Setting(el).setName("使用已有配对码");
    entry.settingEl.addClass("cdh-pair-entry");
    entry.addText(t => {
      code = t.inputEl;
      code.addClass("cdh-pair-code");
      code.type = "password";
      code.autocomplete = "off";
      code.setAttribute("aria-label", "桌面端配对码");
      code.autocapitalize = "none";
      code.spellcheck = false;
      code.placeholder = "粘贴桌面端配对码";
      if (mobile) {
        code.setAttribute("enterkeyhint", "done");
        code.setAttribute("autocorrect", "off");
        code.addEventListener("keydown", e => {
          if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); code.blur(); }
        });
        addPasteButton(entry.controlEl, code, "粘贴");
      }
    });
    entry.addButton(b => {
      b.buttonEl.addClass("cdh-connect");
      // Keep the compact row in place until the tap lands and click blurs the field.
      if (mobile) b.buttonEl.addEventListener("pointerdown", e => e.preventDefault());
      code.addEventListener("input", () => {
        confirmAll = false;
        b.setButtonText("连接").setDisabled(!code.value.trim());
      });
      b.setButtonText("连接").setDisabled(true).onClick(() => {
        const value = code.value.trim();
        if (!value) return;
        if (mobile) code.blur();
        const all = value.startsWith("hub1.");
        if (stagesOnly && !value.startsWith("board1.")) {
          new Notice("这里只接受阶段配对码。请从已配对的电脑复制原阶段码。");
          return;
        }
        if (all && !confirmAll) {
          confirmAll = true;
          b.setButtonText("确认同步完整记录");
          new Notice("这是完整配对码，将同步阶段、行动、备忘和置顶。若只需阶段，请使用阶段配对码。");
          return;
        }
        return run(() => plugin.pairDevice(value, all ? "all" : "stages"), b.buttonEl);
      });
    });
  } else if (sync.paired && !mobile) {
    const pair = new Setting(el).setName(sync.stageOnly ? "阶段配对码" : "完整配对码")
      .setDesc("只在自己的设备上输入。持有此码的人可以读取或更改同步记录，不要把它保存到共享库。");
    pair.addButton(b => b.setButtonText("复制配对码").onClick(async () => {
      try {
        await navigator.clipboard.writeText(sync.code);
        new Notice("配对码已复制。请在自己的设备上粘贴，使用后清空剪贴板。");
      } catch { new Notice("请点「显示配对码」手动复制。"); }
    }));
    let input: HTMLInputElement | undefined;
    pair.addButton(b => b.setButtonText("显示配对码").onClick(() => {
      if (input) {
        input.remove(); input = undefined;
        b.setButtonText("显示配对码");
      } else {
        input = pair.controlEl.createEl("input", { type: "text", attr: { "aria-label": "只在自己的设备上使用此配对码", readonly: "" } });
        input.value = sync.code;
        input.select();
        b.setButtonText("隐藏");
      }
    }));
  }
}

export class StagePairing extends Modal {
  private closed = false;
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private done: () => void) { super(plugin.app); }

  onOpen(): void {
    this.setTitle("阶段配对");
    this.contentEl.addClass("cdh-device-panel", "cdh-stage-pairing");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const render = () => {
      const { contentEl: el, plugin } = this;
      if (this.closed) return;
      el.empty();
      const { devices, profile } = plugin;
      if (!profile.matchesSetup() || !profile.team || profile.owner !== profile.preferredOwner || (devices.enabled && !devices.stageOnly)) {
        el.createEl("p", { text: "当前配对或目录已变化。请关闭后重新检查。" });
      } else {
        el.createEl("p", { text: devices.boardStatus || "仅限自己的设备。只同步看板阶段和回执，不含行动、备忘、置顶或日程。已有配对请使用原码。" });
        boardPairing(plugin, el, render, true);
      }
      el.createEl("button", { text: "完成" }).addEventListener("click", () => this.close());
    };
    render();
  }

  onClose(): void {
    this.closed = true;
    this.stopEditing?.();
    this.contentEl.querySelectorAll("input").forEach(field => { field.value = ""; });
    this.contentEl.empty();
    this.done();
  }
}
