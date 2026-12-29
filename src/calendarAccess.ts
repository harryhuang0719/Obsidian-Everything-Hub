import { Modal, Notice } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { addPasteButton, watchMobileEditing } from "./mobileEditing";
import { macCalendar } from "./runtime";

/** Show the actual source and its age, not the board's last sync time. */
export function calendarSource(plugin: CdhDealHubPlugin): string {
  const { feed, calendarData: data } = plugin;
  if (!feed.available) return feed.describe(0);
  if (data.error) return "日程不可用 · 检查来源";
  if (!data.fetchedAt) return "正在读取日程";
  const detail = feed.describe(data.fetchedAt);
  if (detail) return detail;
  const time = new Date(data.fetchedAt);
  const hour = [time.getHours(), time.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  return `${macCalendar ? "本机日历" : "Mac 日程"} · ${hour}${Date.now() - data.fetchedAt > 15 * 60_000 ? " · 可能已过期" : ""}`;
}

/** Pairing consent lives here, never in a board code or a synced setting. */
export class CalendarAccess extends Modal {
  private stopEditing?: () => void;
  private busy = false;
  private closed = false;
  constructor(private plugin: CdhDealHubPlugin, private done?: () => void) { super(plugin.app); }

  onOpen(): void {
    this.modalEl.addClass("cdh-note-sheet", "cdh-access-sheet");
    this.contentEl.addClass("cdh-intake-modal", "cdh-calendar-access");
    this.setTitle("日程来源与配对");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.render();
  }

  onClose(): void {
    this.closed = true;
    this.stopEditing?.();
    this.contentEl.querySelectorAll("input").forEach(input => { input.value = ""; });
    this.contentEl.empty();
    this.done?.();
  }

  private render(): void {
    const { plugin, contentEl: root } = this;
    const { feed, profile } = plugin;
    const { channel } = feed;
    root.empty();
    root.createDiv({ cls: "cdh-fb-title", text: calendarSource(plugin) });
    const note = (text: string) => root.createDiv({ cls: "cdh-access-note", text });
    const error = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const run = async (work: () => Promise<void>) => {
      if (this.busy || this.closed) return;
      this.busy = true;
      root.inert = true;
      root.setAttribute("aria-busy", "true");
      let message = "";
      try {
        if (plugin.feed !== feed || !profile.matchesSetup() || !feed.permissionsCurrent) throw new Error("库或权限已变化，请重新加载工作台。");
        await work();
      } catch (e) { message = e instanceof Error ? e.message : "操作未完成，请检查本机存储和同步后重试。"; }
      finally {
        this.busy = root.inert = false;
        root.removeAttribute("aria-busy");
        plugin.engine.trigger("calendar-status");
      }
      if (this.closed) { if (message) new Notice(message); return; }
      this.render();
      if (message) this.contentEl.querySelector<HTMLElement>(".cdh-action-error")?.setText(message);
    };
    const action = (label: string, work: () => Promise<void>, cls: string, confirm?: string) => {
      const btn = root.createEl("button", { cls, text: label });
      let armed = false;
      btn.addEventListener("blur", () => { armed = false; btn.setText(label); });
      btn.addEventListener("click", () => {
        if (confirm && !armed) { btn.setText(confirm); armed = true; return; }
        void run(work);
      });
      return btn;
    };
    const refresh = async () => {
      await plugin.refreshCalendar(false, true);
      plugin.engine.trigger("calendar-updated", true);
    };
    if (feed.available) {
      const work = plugin.calendarData.events.filter(e => e.isWorkMeeting);
      const count = work.filter(e => e.matchedCompany).length;
      note(`${work.length} 场工作会议，${count} 场已匹配项目。过去 7 天至未来 14 天，未处理的会议另保留到 21 天。日历只读。`);
      if (plugin.calendarData.error) error.setText(plugin.calendarData.error);
    }
    if (macCalendar && !feed.readsMac) {
      note("允许此库在这台 Mac 上读取系统日历。读取不会开启日程共享，也不会改动日历。");
      action("开启本机读取", async () => { await feed.setLocalSource(true, plugin.calendarData); await refresh(); }, "cdh-btn-primary cdh-enable-local");
    }
    if (!profile.team) {
      if (!feed.personal) note("仅私人库可使用个人日程快照。请在「设备与同步」核对库类型。");
      else if (!macCalendar) note("读取个人库里由 Mac 发布的工作日程。请保持两台设备使用同一份库，并在 Mac 开启「在个人库发布工作日程」。");
      else if (feed.readsMac) {
        note("仅限私人库。快照含工作会议标题、时间、项目标识及入会链接，能访问库文件的人也能查看。关闭后清空快照。");
        const active = feed.publishing;
        action(active ? "停止发布并清空快照" : "在个人库发布工作日程", async () => {
          if (!active) await refresh();
          if (!active && plugin.calendarData.error) throw new Error("请先解决本机日历读取问题。");
          await feed.setPublished(!active, plugin.calendarData);
        }, "cdh-cc-btn cdh-publish-personal", active ? "确认清空个人库快照" : "确认在私人库发布");
      }
    } else {
      root.createDiv({ cls: "cdh-access-heading", text: "仅在自己的设备间共享" });
      note("与看板配对相互独立。只传工作会议的标题、时间、项目标识及可用入会链接，不传地点、邀请备注、参与者或行动。共享库中存放密文，文件名和大小可见。");
      if (!profile.ownerRoot) note("请等待成员目录同步完成，再加载插件。");
      else if (profile.owner !== profile.preferredOwner) {
        note(`当前成员目录：${profile.ownerRoot}。仅在这是你自己的目录时确认。不是你的目录请先在「设备与同步」选择，不能借用他人目录。`);
        action("确认这是我的目录", async () => {
          profile.selectOwner(profile.owner);
          new Notice("已确认。请重新启用插件后再配对日程。");
          this.close();
        }, "cdh-cc-btn cdh-confirm-calendar-owner");
      } else if (!channel.supported) note("当前设备不支持安全配对。请更新 Obsidian，并检查密钥存储是否可用。");
      else {
        note(`成员目录：${profile.ownerRoot} · ${channel.status}`);
        if (channel.error) error.setText(channel.error);
        if (macCalendar && feed.readsMac && !channel.enabled) {
          note("配对码可读取日程与入会信息。仅复制到自己的设备，不要发给他人。停止共享后原码作废，已保存的纪要和行动不会删除。");
          action("开启私人日程共享", async () => {
            await refresh();
            if (this.closed || plugin.feed !== feed || !feed.permissionsCurrent) throw new Error("日历授权已变化，请重新检查。");
            await feed.enableChannel(plugin.calendarData);
          }, "cdh-btn-primary cdh-send-calendar", "确认仅向我的设备发布");
        }
        if (macCalendar && channel.sending) {
          note("在其他设备打开同一库的「日程 → 日程来源与配对」，输入独立的日程码。复制后请及时清空剪贴板。");
          const copy = root.createEl("button", { cls: "cdh-btn-primary cdh-calendar-copy", text: "复制日程配对码" });
          copy.addEventListener("click", async () => {
            const code = channel.code;
            if (!code || !channel.sending) { this.render(); return; }
            try { await navigator.clipboard.writeText(code); new Notice("日程配对码已复制。只在自己设备上粘贴。"); }
            catch { error.setText("无法复制，请授权剪贴板后重试。"); }
          });
          const list = root.createDiv({ cls: "cdh-calendar-receipts" });
          const receipts = channel.receipts;
          if (!receipts.length) list.createDiv({ text: "还没有设备回执。发布成功不等于对端已接收。" });
          for (const receipt of receipts) list.createDiv({ text: `${receipt.platform} · ${receipt.received ? "已接收本版日程" : "等待接收最新日程"}` });
        }
        if (!macCalendar && !channel.receiving) {
          note("先在 Mac 的同一库开启私人日程共享。请使用日程码，不是看板码。验证通过后，本机将接收日程并回传接收状态。");
          const row = root.createDiv({ cls: "cdh-calendar-entry" });
          const input = row.createEl("input", { type: "password", cls: "cdh-text-input cdh-calendar-code", placeholder: "粘贴日程配对码",
            attr: { "aria-label": "日程配对码", autocomplete: "off", autocapitalize: "off", maxlength: "160", spellcheck: "false" } });
          addPasteButton(row, input, "粘贴");
          const connect = action("连接私人日程", async () => {
            const value = input.value.trim();
            input.value = "";
            await channel.connect(value);
            await refresh();
          }, "cdh-btn-primary cdh-connect-calendar");
          connect.disabled = true;
          input.addEventListener("input", () => { connect.disabled = !input.value.trim(); error.empty(); });
          input.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) connect.click(); });
        }
        if (channel.enabled) {
          note(macCalendar ? "停止后撤回发布并作废原码。离线设备下次同步时才能看到撤回。" : "断开只影响本设备，不更改看板配对或其他设备。");
          action(macCalendar ? "停止共享并作废原码" : "断开本机日程", async () => {
            await channel.disconnect();
            await refresh();
          }, "cdh-ghost-btn cdh-calendar-disconnect", macCalendar ? "确认撤回日程" : "确认断开");
        }
      }
    }
    if (feed.available) action("重新检查日程", refresh, "cdh-cc-btn cdh-check-calendar");
    if (macCalendar && feed.readsMac) action("关闭本机日历读取", async () => {
      await feed.setLocalSource(false, plugin.calendarData);
      await refresh();
    }, "cdh-ghost-btn cdh-stop-calendar", feed.publishing ? "确认停止读取及共享" : "确认关闭本机读取");
    root.createDiv({ cls: "cdh-modal-footer" }).createEl("button", { cls: "cdh-btn-secondary cdh-close-access", text: "完成" })
      .addEventListener("click", () => this.close());
  }
}
