import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { VaultIndexEngine } from "./indexEngine";
import type CdhDealHubPlugin from "./main";
import { DOC_TYPE_LABELS, getStageMeta } from "./types";
import { actionable, renderBatch } from "./ui";
import { canAssignNote } from "./noteAssignment";
import { noteActions } from "./navigation";

export const VIEW_TYPE_RADAR = "cdh-deal-radar-view";

export class ContextRadarView extends ItemView {
  private plugin: CdhDealHubPlugin;
  private engine: VaultIndexEngine;
  private contentRoot!: HTMLElement;
  private currentFilePath: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: CdhDealHubPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.engine = plugin.engine;
  }

  getViewType(): string {
    return VIEW_TYPE_RADAR;
  }

  getDisplayText(): string {
    return this.plugin.getVaultMode() === "general" ? "项目雷达" : "CDH 伴随雷达";
  }

  getIcon(): string {
    return "radar";
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("cdh-radar-container");
    this.contentRoot = container;

    const active = this.app.workspace.getActiveFile();
    this.currentFilePath = active?.path || null;
    this.render();

    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (file) {
          this.currentFilePath = file.path;
          this.render();
        }
      })
    );

    this.registerEvent(
      this.engine.on("index-updated", () => {
        this.render();
      })
    );
    this.registerEvent(this.engine.on("stage-updated", () => this.render()));
    this.registerEvent(this.engine.on("device-updated", () => this.render()));
  }

  private render(): void {
    this.contentRoot.empty();

    const head = this.contentRoot.createDiv({ cls: "cdh-radar-head" });
    const general = this.plugin.getVaultMode() === "general";
    head.createSpan({ text: general ? "项目与主题雷达" : "公司与赛道雷达", cls: "cdh-radar-title" });
    const hubBtn = head.createEl("button", {
      cls: "cdh-icon-btn",
      attr: { "aria-label": "打开工作台" },
    });
    setIcon(hubBtn, "layout-dashboard");
    hubBtn.addEventListener("click", () => this.plugin.activateHubView());

    if (!this.currentFilePath) {
      this.contentRoot.createDiv({
        text: general ? "打开一篇项目笔记，在这里查看关联文档、附件和同领域项目。" : "打开公司笔记，查看跨成员纪要、附件和同赛道标的。",
        cls: "cdh-empty-small",
      });
      return;
    }

    const note = this.engine.getNote(this.currentFilePath);
    const comp = this.engine.getCompanyForFile(this.currentFilePath);

    if (!comp) {
      const box = this.contentRoot.createDiv({ cls: "cdh-radar-empty" });
      box.createDiv({ text: general ? "当前笔记没有关联项目。" : "当前笔记没有关联公司。" });
      const file = this.app.vault.getFileByPath(this.currentFilePath);
      if (file && canAssignNote(this.plugin, file)) {
        box.createEl("button", { text: "归入项目…", cls: "cdh-cc-btn" })
          .addEventListener("click", () => this.plugin.assignNote({ file }));
      }
      if (note && note.sector !== "Others") {
        box.createDiv({ text: `所属赛道：${note.sector}`, cls: "cdh-muted-text" });
        const secBtn = box.createEl("button", {
          text: `检索 ${note.sector}`,
          cls: "cdh-more-btn",
        });
        secBtn.addEventListener("click", async () => {
          const view = await this.plugin.activateHubView();
          view?.focusSearch(note.sector);
        });
      }
      return;
    }

    const eff = this.plugin.getEffectiveStage(comp);
    const stMeta = getStageMeta(this.plugin.getVaultMode(), eff);
    const cHead = this.contentRoot.createDiv({ cls: "cdh-radar-company" });
    const top = cHead.createDiv({ cls: "cdh-rc-top" });
    const nameGroup = top.createDiv({ cls: "cdh-kh-left" });
    const sDot = nameGroup.createSpan({ cls: "cdh-stage-dot" });
    sDot.style.backgroundColor = stMeta.dotColor;
    nameGroup.createSpan({ text: comp.name, cls: "cdh-rc-name" });

    const actions = cHead.createDiv({ cls: "cdh-rc-actions" });
    const openHub = actions.createEl("button", { text: "查看档案", cls: "cdh-link-btn" });
    openHub.addEventListener("click", () => void this.plugin.openProject(comp.key));
    const noteButton = actions.createEl("button", { cls: "cdh-cc-btn", attr: { "aria-haspopup": "dialog" } });
    setIcon(noteButton.createSpan(), "file-plus-2");
    noteButton.createSpan({ text: "新建关联笔记" });
    const source = this.currentFilePath;
    noteButton.addEventListener("click", () => this.plugin.newProjectNote(comp.key, { source }));
    actions.createEl("button", { text: "工作区", cls: "cdh-link-btn" })
      .addEventListener("click", () => void this.plugin.openProjectWorkspace(comp.key, source));
    actions.createEl("button", { text: "关系图", cls: "cdh-link-btn" })
      .addEventListener("click", () => this.plugin.showRelationships(comp.key, source));

    const badges = cHead.createDiv({ cls: "cdh-drawer-badges" });
    badges.createSpan({ text: stMeta.label, cls: "cdh-stage-chip" });
    badges.createSpan({ text: comp.sector, cls: "cdh-sector-tag" });
    if (comp.subsector) badges.createSpan({ text: comp.subsector, cls: "cdh-sub-tag" });
    for (const m of comp.members) {
      badges.createSpan({ text: m, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(m)}` });
    }

    const memo = this.plugin.getCompanyMemo(comp.key);
    if (memo) {
      cHead.createDiv({ text: memo, cls: "cdh-card-memo" });
    }

    if (comp.hasConflict) {
      const warn = this.contentRoot.createDiv({ cls: "cdh-callout-warn" });
      const wIc = warn.createSpan({ cls: "cdh-xs-svg" });
      setIcon(wIc, "alert-triangle");
      warn.createSpan({ text: "存在跨栏目状态冲突（在手/投后 vs 已放弃）" });
    }

    const currentMember = note?.member;
    const otherMemberNotes = comp.notes.filter(
      (n) => n.path !== this.currentFilePath && currentMember && n.member !== currentMember
    );

    if (otherMemberNotes.length > 0) {
      const sec = this.contentRoot.createDiv({ cls: "cdh-radar-sec" });
      sec.createDiv({
        text: `其他成员 / 团队纪要（${otherMemberNotes.length}）`,
        cls: "cdh-drawer-sec-label is-highlight",
      });
      renderBatch(sec, otherMemberNotes, 5, n => this.renderRadarNote(sec, n));
    }

    const allSec = this.contentRoot.createDiv({ cls: "cdh-radar-sec" });
    allSec.createDiv({
      text: `全部笔记 · ${comp.notes.length}`,
      cls: "cdh-drawer-sec-label",
    });
    renderBatch(allSec, comp.notes, 12, n => this.renderRadarNote(allSec, n, n.path === this.currentFilePath));

    if (comp.attachments.length > 0) {
      const attSec = this.contentRoot.createDiv({ cls: "cdh-radar-sec" });
      attSec.createDiv({
        text: `附件 · ${comp.attachments.length}`,
        cls: "cdh-drawer-sec-label",
      });
      renderBatch(attSec, comp.attachments, 10, att => {
        const row = attSec.createDiv({ cls: "cdh-att-item" });
        actionable(row);
        row.addEventListener("click", (e) => this.openFile(att.path, e.metaKey || e.ctrlKey));
        row.createSpan({ text: att.ext.toUpperCase(), cls: "cdh-ext-badge" });
        row.createSpan({ text: att.name, cls: "cdh-att-name" });
      });
    }

    const peers = this.engine.getPeerCompanies(comp, 10);
    if (peers.length > 0) {
      const pSec = this.contentRoot.createDiv({ cls: "cdh-radar-sec" });
      pSec.createDiv({
        text: `${general ? "同领域项目" : "同赛道标的"} · ${comp.subsector || comp.sector}`,
        cls: "cdh-drawer-sec-label",
      });
      const pWrap = pSec.createDiv({ cls: "cdh-peer-row" });
      for (const p of peers) {
        const pill = pWrap.createEl("button", {
          text: `${p.name} · ${p.noteCount}`,
          cls: "cdh-sub-pill",
        });
        pill.addEventListener("click", async () => {
          const view = await this.plugin.activateHubView();
          view?.openCompanyDrawer(p.key);
        });
      }
    }
  }

  private renderRadarNote(
    parent: HTMLElement,
    n: { path: string; title: string; date: string; member: string; docType: keyof typeof DOC_TYPE_LABELS },
    isCurrent = false
  ): void {
    const item = parent.createDiv({
      cls: `cdh-radar-note ${isCurrent ? "is-current" : ""}`,
    });
    if (isCurrent) item.setAttribute("aria-current", "true");
    else {
      actionable(item);
      item.addEventListener("click", e => this.openFile(n.path, e.metaKey || e.ctrlKey));
    }
    const top = item.createDiv({ cls: "cdh-tn-row1" });
    top.createSpan({ text: n.date || "无日期", cls: "cdh-note-date" });
    top.createSpan({ text: n.member, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(n.member)}` });
    top.createSpan({ text: DOC_TYPE_LABELS[n.docType], cls: "cdh-type-chip" });
    noteActions(this.plugin, top, n.path, n.title);
    item.createDiv({ text: n.title, cls: "cdh-tn-title" });
  }

  private async openFile(path: string, newTab: boolean): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) {
      new Notice(`找不到文件：${path}`);
      return;
    }
    const leaf = this.app.workspace.getLeaf(newTab ? "tab" : false);
    await leaf.openFile(f);
  }
}
