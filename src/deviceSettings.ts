import { Modal, Notice, Platform, Setting } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { macCalendar, mobile } from "./runtime";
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

export class DevicePanel extends Modal {
  private refresh?: () => void;
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin) { super(plugin.app); }

  onOpen(): void {
    this.titleEl.setText("设备与同步");
    const render = () => {
      const el = this.contentEl;
      el.empty();
      el.addClass("cdh-device-panel");
      const { profile, devices, engine, feed, calendarData } = this.plugin;
      const platform = Platform.isWin ? "Windows" : Platform.isIosApp ? Platform.isTablet ? "iPadOS" : "iOS" :
        macCalendar ? "macOS" : mobile ? "Android" : "Linux";
      const info = el.createDiv({ cls: "cdh-device-summary" });
      info.createEl("strong", { text: profile.name });
      info.createSpan({ text: `${platform} · v${this.plugin.manifest.version}` });
      const stats = engine.getStats();
      info.createDiv({ text: engine.isMetadataReady ? `${stats.totalCompanies} 个项目 · ${stats.totalNotes} 篇笔记` : "正在整理项目和笔记…" });
      info.createDiv({ text: devices.error || (devices.paused ? "本机同步已暂停" : devices.pending ? "有修改等待写入" :
        devices.enabled ? `同步目录 · ${devices.dir}` : "行动和备忘只在本机保存") });
      if (devices.lastRead) info.createDiv({ text: `上次检查库文件：${new Date(devices.lastRead).toLocaleString()}` });
      if (feed.available) info.createDiv({ text: calendarData.error || feed.describe(calendarData.fetchedAt) ||
        (feed.publishing ? "日程：本机读取，发布至个人库" : "日程：仅本机读取") });
      deviceSettings(this.plugin, el, render);
    };
    this.refresh = () => {
      if (!this.contentEl.querySelector("input:focus,select:focus,.cdh-pair-code:not(:placeholder-shown),.cdh-paste:disabled")) render();
    };
    this.plugin.engine.on("device-status", this.refresh);
    render();
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
  }

  onClose(): void {
    if (this.refresh) this.plugin.engine.off("device-status", this.refresh);
    this.stopEditing?.();
    this.contentEl.empty();
  }
}

export function deviceSettings(plugin: CdhDealHubPlugin, el: HTMLElement, rerender: () => void): void {
  const sync = plugin.devices;

  const run = async (work: () => Promise<void>, button?: HTMLButtonElement) => {
    if (button) button.disabled = true;
    try { await work(); rerender(); }
    catch (error) {
      new Notice(error instanceof Error ? error.message : "未能更新同步设置，请重试。");
      if (button) button.disabled = false;
    }
  };
  el.createEl("h3", { text: "跨设备" });
  if (macCalendar) {
    new Setting(el).setName("读取本机日程")
      .setDesc("只读访问 macOS 日历。不会自动把会议写到共享库。")
      .addToggle(t => t.setValue(plugin.feed.readsMac).onChange(on => run(async () => {
        await plugin.feed.setLocalSource(on, plugin.calendarData);
        await plugin.refreshCalendar();
        plugin.engine.trigger("calendar-updated", true);
      })));
  }
  if (sync.team && plugin.profile.folders.size && !sync.enabled) {
    new Setting(el).setName("我的成员目录").setDesc("两台设备需选择同一目录。改动后请重载插件。")
      .addDropdown(d => {
        for (const [member, root] of plugin.profile.folders) d.addOption(member, root);
        d.setValue(plugin.profile.owner).onChange(member => {
          plugin.profile.selectOwner(member);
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
        plugin.profile.authorizePrivate();
        b.setButtonText("请重新加载插件").setDisabled(true);
        new Notice("已授权当前个人库。请关闭再开启插件以连接。");
      });
    });
    return;
  }
  if (sync.enabled) {
    const description = sync.paused ? "本机已暂停，期间的修改会在恢复后合并。"
      : sync.error || `${sync.personal ? "个人库文件" : "加密配对"} · ${sync.peerCount} 台其他设备有记录。${sync.pending ? "有待写入的修改。" : ""}`;
    new Setting(el).setName(sync.stageOnly ? "仅同步看板阶段" : "行动、备忘、置顶与看板位置")
      .setDesc(sync.stageOnly ? `${sync.error || sync.boardStatus}。行动、备忘、置顶和日历不参与同步。`
        : `${description} 显示偏好、最近记录和已读状态只留在本机。`)
      .addButton(b => b.setButtonText(sync.paused ? "恢复同步" : "暂停同步")
        .onClick(() => run(() => plugin.pauseDevices(!sync.paused), b.buttonEl)))
      .addButton(b => b.setButtonText("刷新").setDisabled(sync.paused)
        .onClick(() => run(() => plugin.pullDevices(true), b.buttonEl)));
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
        list.createEl("p", { text: "仅列出已配对的设备。回执表示对方已经合并记录，不代表人已查看。" });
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
  if (sync.team && !sync.canPair) {
    new Setting(el).setName("设备配对不可用").setDesc(plugin.profile.teamDir ? "请升级至 Obsidian 1.11.4 或以上，并使用支持 Web Crypto 的设备。记录仅保存在本机。" : "等待成员目录下载，再重新加载插件。记录仅保存在本机。");
  } else if (sync.team && !sync.paired) {
    const setup = new Setting(el).setName(sync.enabled ? "恢复配对" : "配对自己的设备")
      .setDesc(`配对后，团队能看到 ${sync.dir} 下的加密文件名。个人日历不同步。请私下传递配对码，不要写入库中。`);
    if (!mobile && !sync.enabled) {
      setup.addButton(b => b.setButtonText("仅配对看板阶段").onClick(() => run(() => plugin.pairDevice(), b.buttonEl)));
      const more = el.createEl("details");
      more.createEl("summary", { text: "其他同步范围" });
      new Setting(more).setName("完整记录").setDesc("包括看板阶段、行动、备忘和置顶。只在确实需要这些内容时选用。")
        .addButton(b => b.setButtonText("创建完整配对码").onClick(() => run(() => plugin.pairDevice(undefined, "all"), b.buttonEl)));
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
