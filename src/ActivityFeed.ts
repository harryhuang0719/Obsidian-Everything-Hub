import { Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CompanyEntity, NoteRecord } from "./types";
import type { ChangeStatus, ProjectChange } from "./workflow";
import { localDay, type ListPages } from "./ui";
import { noteActions } from "./navigation";

type FeedItem = { company: CompanyEntity; item: ProjectChange };
interface DailyCoverage { projects: ReadonlySet<string>; paths: ReadonlySet<string> }
const labels: Record<ChangeStatus, string> = { unread: "未读", later: "稍后", read: "已读" };

/** The daily brief and the sheet share one triage path. A view is not a read receipt. */
export class ActivityFeed {
  private daily: ChangeStatus = "unread";
  private sheet: ChangeStatus = "unread";
  private unfolded = false;

  constructor(
    private plugin: CdhDealHubPlugin,
    private pages: ListPages,
    private openProject: (key: string) => void,
    private openFile: (path: string, newTab: boolean) => Promise<boolean>,
    private startAction: (key: string, item: ProjectChange) => void,
  ) {}

  selectProject(key: string, preferLater: boolean): void {
    const { changes, later } = this.plugin.activity;
    this.sheet = preferLater && later.has(key) ? "later" : changes.has(key) ? "unread" : later.has(key) ? "later" : "read";
  }

  render(host: HTMLElement, company?: CompanyEntity, term = "", covered?: DailyCoverage): void {
    const { changes, later, reviewed } = this.plugin.activity;
    const sources = { unread: changes, later, read: reviewed };
    const header = host.createDiv({ cls: "cdh-fb-head cdh-feed-head" });
    if (!company) header.createSpan({ cls: "cdh-block-title", text: this.plugin.getVaultMode() === "general" ? "项目与空间动态" : "团队与项目动态" });
    const toggle = header.createDiv({ cls: "cdh-seg-group cdh-feed-filters" });
    const list = host.createDiv({ cls: "cdh-feed-list" });
    const status = () => company ? this.sheet : this.daily;
    const render = () => {
      list.empty();
      const state = status();
      for (const button of Array.from(toggle.querySelectorAll("button"))) {
        button.toggleClass("is-active", button.dataset.status === state);
        button.setAttribute("aria-pressed", String(button.dataset.status === state));
      }
      const items: FeedItem[] = [];
      let merged = 0;
      for (const [key, group] of sources[state]) {
        if (company && key !== company.key) continue;
        const project = this.plugin.engine.getCompany(key);
        for (const item of group) {
          if (state === "unread" && (covered?.projects.has(key) || covered?.paths.has(item.path))) {
            merged++;
            if (!this.unfolded) continue;
          }
          if (!project) continue;
          if (!term || `${item.label} ${item.member}`.toLowerCase().includes(term)) items.push({ company: project, item });
        }
      }
      if (merged) {
        const more = list.createEl("button", { cls: "cdh-link-btn cdh-merged-updates",
          text: this.unfolded ? "收起已合并动态" : `已合并 ${merged} 条未读 · 展开全部`, attr: { "aria-expanded": String(this.unfolded) } });
        more.addEventListener("click", () => {
          this.unfolded = !this.unfolded;
          render();
          list.querySelector<HTMLElement>(".cdh-merged-updates")?.focus({ preventScroll: true });
        });
      }
      if (!items.length) {
        if (merged) return;
        if (!company && state === "unread") this.renderRecent(list, covered);
        else list.createDiv({ cls: "cdh-day-clear", text: term ? "没有匹配的动态" :
          state === "later" ? "点击动态旁的「稍后」，把它留在这里。" : state === "read" ? "这里保留最近 50 条已读记录。" : "本项目没有未读动态。" });
        return;
      }
      items.sort((a, b) => b.item.mtime - a.item.mtime);
      this.pages.draw(`feed:${company?.key ?? ""}:${state}:${term}`, list, items, company ? 10 : 6, entry => this.renderItem(list, entry, state, !!company));
    };
    for (const kind of ["unread", "later", "read"] as const) {
      const groups = sources[kind];
      let count = 0;
      if (company) count = groups.get(company.key)?.length ?? 0;
      else for (const group of groups.values()) count += group.length;
      const btn = toggle.createEl("button", { cls: "cdh-seg-btn", text: count ? `${labels[kind]} ${count}` : labels[kind],
        attr: { "data-status": kind } });
      btn.addEventListener("click", () => {
        if (company) this.sheet = kind;
        else this.daily = kind;
        render();
      });
    }
    render();
  }

  private mark(entry: FeedItem, state: ChangeStatus): void {
    const live = this.plugin.engine.getCompany(entry.company.key);
    if (!live || !this.plugin.activity.mark(live, entry.item, state)) {
      new Notice("文件已变化，请查看最新版本。");
      return;
    }
    this.plugin.engine.trigger("activity-reviewed", live.key);
  }

  private renderItem(host: HTMLElement, entry: FeedItem, status: ChangeStatus | null, inSheet: boolean): void {
    const { company, item } = entry;
    const row = host.createDiv({ cls: "cdh-update-row" });
    const meta = row.createDiv({ cls: "cdh-update-meta" });
    if (!inSheet) {
      const project = meta.createEl("button", { cls: "cdh-link-btn cdh-update-project", text: company.name });
      project.addEventListener("click", () => this.openProject(company.key));
    }
    meta.createSpan({ cls: `cdh-member-pill is-m-${this.plugin.profile.tone(item.member)}`, text: item.member });
    if (status) meta.createSpan({ text: `${item.added ? "新增" : "修改"}${item.attachment ? "附件" : "笔记"}` });
    meta.createSpan({ cls: "cdh-note-date", text: localDay(new Date(item.mtime)).slice(5) });
    const title = row.createEl("button", { cls: "cdh-update-title", text: item.label, attr: { title: item.path } });
    title.addEventListener("click", async event => {
      const opened = await this.openFile(item.path, event.metaKey || event.ctrlKey);
      if (opened && status === "unread") this.mark(entry, "read");
    });
    const actions = row.createDiv({ cls: "cdh-update-tools" });
    const action = (label: string, icon: string, run: () => void) => {
      const btn = actions.createEl("button", { cls: "cdh-link-btn", attr: { "aria-label": `${label}：${item.label}` } });
      setIcon(btn.createSpan({ cls: "cdh-xs-svg" }), icon);
      btn.createSpan({ text: label });
      btn.addEventListener("click", run);
    };
    action("转行动", "list-plus", () => this.startAction(company.key, item));
    if (status !== "later") action("稍后", "clock", () => this.mark(entry, "later"));
    if (status === "read" || status === "later") action("标为未读", "mail", () => this.mark(entry, "unread"));
    if (!item.attachment) noteActions(this.plugin, actions, item.path, item.label);
    if (status && status !== "read") action("标为已读", "check", () => this.mark(entry, "read"));
  }

  private renderRecent(host: HTMLElement, covered?: DailyCoverage): void {
    const cutoff = Date.now() - 7 * 86400_000;
    const latest: Array<{ company: CompanyEntity; note: NoteRecord }> = [];
    for (const company of this.plugin.engine.getAllCompanies()) {
      let note: NoteRecord | undefined;
      for (const n of company.notes) {
        if (n.mtime < cutoff || covered?.paths.has(n.path) || n.path.startsWith("1. Inbox/") || (note && n.mtime <= note.mtime)) continue;
        if (this.plugin.activity.later.get(company.key)?.some(item => item.path === n.path)) continue;
        note = n;
      }
      if (!note || (latest.length === 5 && note.mtime <= latest[4].note.mtime)) continue;
      let slot = latest.length;
      while (slot && latest[slot - 1].note.mtime < note.mtime) slot--;
      latest.splice(slot, 0, { company, note });
      if (latest.length > 5) latest.pop();
    }
    host.createDiv({ cls: "cdh-day-clear", text: latest.length ? "暂无未读动态。以下为近 7 天更新的项目笔记。" : "暂无未读动态。新增资料会显示在这里。" });
    for (const { company, note } of latest) {
      this.renderItem(host, { company, item: { path: note.path, mtime: note.mtime, label: note.title,
        member: note.member, added: false, attachment: false } }, null, false);
    }
  }
}
