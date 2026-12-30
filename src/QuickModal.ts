import { Modal, Notice, SuggestModal, TFile } from "obsidian";
import { mobile, modKey } from "./runtime";
import type CdhDealHubPlugin from "./main";
import { BUCKET_META, CompanyEntity, DOC_TYPE_LABELS, NoteRecord, getStageMeta } from "./types";
import type { DealHubView } from "./HubView";
import { watchMobileEditing } from "./mobileEditing";
import { matchRank, navigateChoices } from "./ui";
import { openingAt } from "./textSearch";
import { workSearch, type WorkHit, type WorkKind } from "./workSearch";

const workLabels: Record<WorkKind, string> = { meeting: "会议", action: "行动", file: "附件", person: "人物" };

type QuickItem =
  | { kind: "company"; company: CompanyEntity; score: number }
  | { kind: "note"; note: NoteRecord; snippet: string; query: string; score: number }
  | WorkHit;

export class QuickEntityModal extends SuggestModal<QuickItem> {
  private plugin: CdhDealHubPlugin;

  constructor(plugin: CdhDealHubPlugin) {
    super(plugin.app);
    this.plugin = plugin;
    const project = plugin.getVaultMode() === "general" ? "项目" : "公司";
    this.setPlaceholder(`搜索${project}、笔记、行动、会议、附件或人物…`);
    this.setInstructions([
      { command: "↑↓", purpose: "选择" },
      { command: "↵", purpose: "打开" },
      { command: `${modKey} + ↵`, purpose: "新标签打开文件" },
      { command: "ESC", purpose: "关闭" },
    ]);
  }

  private refreshSuggestions = () => {
    if (this.inputEl.isConnected && this.inputEl.value.trim()) {
      this.inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };

  onOpen(): void {
    super.onOpen();
    this.plugin.engine.on("search-ready", this.refreshSuggestions);
  }

  onClose(): void {
    this.plugin.engine.off("search-ready", this.refreshSuggestions);
    this.plugin.engine.setSearchUsage(this, "", false);
    super.onClose();
  }

  getSuggestions(query: string): QuickItem[] {
    const engine = this.plugin.engine;
    const q = query.trim();
    const includeBody = !mobile && this.plugin.settings.enableFullTextIndex;
    engine.setSearchUsage(this, q, includeBody);
    if (!q) {
      const companies = engine.getAllCompanies();
      const pins = new Set(this.plugin.settings.pinnedCompanies);
      const items: QuickItem[] = [];
      for (const pinned of pins.size ? [true, false] : [false]) {
        for (const company of companies) {
          if (pins.has(company.key) !== pinned) continue;
          items.push({ kind: "company", company, score: company.latestDateMs });
          if (items.length === 14) return items;
        }
      }
      return items;
    }

    const baseFilter = {
      query: q,
      bucket: "all" as const,
      member: "all" as const,
      space: "all" as const,
      sector: "all",
      subsector: "all",
      docType: "all" as const,
      days: 0,
      onlyNeedsReview: false,
      groupByCompany: true,
      includeBody,
    };
    const { projects, notes } = engine.searchOverview(baseFilter, false, 12);
    const work = workSearch(this.plugin, baseFilter, 3);
    const groups = [work.action, work.meeting, work.file, work.person];
    // Notes and work have different scales. Give each kind
    // one slot per round without disturbing its own relevance order.
    const items: QuickItem[] = [];
    for (let i = 0; i < 12; i++) {
      const project = projects.items[i], note = notes.items[i];
      if (project) items.push({ kind: "company", company: project.company, score: project.score });
      if (note && i < 10) items.push({ kind: "note", note: note.note, snippet: note.snippet, query: note.inText ? q : "", score: note.score });
      for (const group of groups) {
        if (group.items[i]) items.push(group.items[i]);
      }
    }
    return items;
  }

  renderSuggestion(item: QuickItem, el: HTMLElement): void {
    el.addClass("cdh-quick-item");
    if (item.kind === "company") {
      const c = item.company;
      const eff = this.plugin.getEffectiveStage(c);
      const stMeta = getStageMeta(this.plugin.getVaultMode(), eff);
      const top = el.createDiv({ cls: "cdh-qi-top" });
      top.createSpan({ text: this.plugin.getVaultMode() === "general" ? c.primarySpace : "公司", cls: "cdh-qi-kind is-comp" });
      top.createSpan({ text: c.name, cls: "cdh-qi-title" });
      if (this.plugin.isCompanyPinned(c.key)) top.createSpan({ text: "置顶", cls: "cdh-stage-chip" });
      top.createSpan({ text: stMeta.shortLabel, cls: "cdh-stage-chip" });
      top.createSpan({ text: c.sector, cls: "cdh-sector-tag" });

      const memo = this.plugin.getCompanyMemo(c.key);
      const sub = el.createDiv({ cls: "cdh-qi-sub" });
      sub.setText(
        `${c.members.join(" / ")} · ${c.noteCount} 篇${c.attachmentCount ? ` · ${c.attachmentCount} 附件` : ""} · ${c.latestDate}${memo ? ` · ${memo.slice(0, 50)}` : c.stageNote ? ` · ${c.stageNote.slice(0, 50)}` : ""}`
      );
    } else if (item.kind === "note") {
      const n = item.note;
      const top = el.createDiv({ cls: "cdh-qi-top" });
      top.createSpan({ text: DOC_TYPE_LABELS[n.docType], cls: "cdh-qi-kind is-note" });
      top.createSpan({ text: n.title, cls: "cdh-qi-title" });

      const sub = el.createDiv({ cls: "cdh-qi-sub" });
      sub.setText(
        `${n.member} · ${BUCKET_META[n.bucket].shortLabel} · ${n.date || "无日期"}${item.snippet ? ` · ${item.snippet.slice(0, 70)}` : ""}`
      );
      if (item.query) void this.plugin.engine.loadSnippetForPath(n.path, item.query).then(said => {
        if (said) sub.setText(`${n.date || "无日期"} · ${said}`);
      });
    } else {
      const top = el.createDiv({ cls: "cdh-qi-top" });
      top.createSpan({ text: workLabels[item.kind], cls: `cdh-qi-kind is-${item.kind}` });
      top.createSpan({ text: item.title, cls: "cdh-qi-title" });
      el.createDiv({ cls: "cdh-qi-sub", text: item.detail });
    }
  }

  async onChooseSuggestion(item: QuickItem, evt: MouseEvent | KeyboardEvent): Promise<void> {
    const newTab = evt.metaKey || evt.ctrlKey;
    if (item.kind === "company") {
      if (newTab && item.company.notes[0]) {
        const f = this.app.vault.getAbstractFileByPath(item.company.notes[0].path);
        if (f instanceof TFile) {
          await this.app.workspace.getLeaf("tab").openFile(f);
          return;
        }
      }
      const view = await this.plugin.activateHubView();
      view?.openCompanyDrawer(item.company.key);
    } else if (item.kind === "note") {
      const f = this.app.vault.getAbstractFileByPath(item.note.path);
      if (f instanceof TFile) {
        if (mobile) { await this.plugin.openMobileNote(f, newTab); return; }
        const place = item.query ? await openingAt(this.app, item.note, item.query) : undefined;
        await this.app.workspace.getLeaf(newTab ? "tab" : false).openFile(f, place);
      }
    } else {
      const view = await this.plugin.activateHubView();
      view?.openWorkHit(item, newTab);
    }
  }
}

interface ProjectChoice {
  company: CompanyEntity;
  reason: string;
  score: number;
}

/** Bounded results over the existing project index. No note query or editor reads. */
export function projectChoices(plugin: CdhDealHubPlugin, current: string | null, query: string): ProjectChoice[] {
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const { engine, settings, work } = plugin;
  const list: ProjectChoice[] = [];
  const limit = 12;
  if (!terms.length) {
    const add = (company: CompanyEntity | undefined, reason: string) => {
      if (!company || company.key === current || list.some(item => item.company.key === company.key)) return;
      list.push({ company, reason, score: 0 });
    };
    for (const entry of work.state.recent) {
      if (entry.kind === "project") add(engine.getCompany(entry.id), "最近查看");
      if (list.length === 4) break;
    }
    for (const key of settings.pinnedCompanies) {
      add(engine.getCompany(key), "置顶");
      if (list.length === limit) return list;
    }
    for (const company of engine.getAllCompanies()) {
      add(company, "");
      if (list.length === limit) break;
    }
    return list;
  }
  for (const company of engine.getAllCompanies()) {
    if (company.key === current) continue;
    const other = `${company.key} ${company.aliases.join(" ")} ${company.sector} ${company.subsector}`;
    let score = matchRank(company.name, other, terms);
    if (score < 0) continue;
    const alias = terms.length === 1 && company.aliases.find(name => name.normalize("NFKC").toLowerCase() === terms[0]);
    if (alias) score = Math.max(7, score);
    if (list.length === limit && score <= list[limit - 1].score) continue;
    const at = list.findIndex(item => item.score < score);
    list.splice(at < 0 ? list.length : at, 0, { company, reason: alias ? `别名：${alias}` : "", score });
    if (list.length > limit) list.pop();
  }
  return list;
}

export class ProjectSwitcher extends Modal {
  private timer?: number;
  private stopEditing?: () => void;

  constructor(private plugin: CdhDealHubPlugin, private view?: DealHubView) { super(plugin.app); }

  onOpen(): void {
    const { plugin, view } = this;
    const current = view?.activeProjectKey ?? null;
    const work = plugin.work;
    this.setTitle("切换项目");
    this.modalEl.addClass("cdh-note-sheet");
    this.contentEl.addClass("cdh-intake-modal", "cdh-assign", "cdh-switcher");
    const form = this.contentEl.createDiv({ cls: "cdh-note-form" });
    form.toggleClass("cdh-mobile-intake", mobile);
    const bar = form.createDiv({ cls: "cdh-switch-bar" });
    const input = bar.createEl("input", { type: "search", cls: "cdh-text-input cdh-assign-search", attr: {
      placeholder: "搜索项目名、别名或行业", "aria-label": "查找项目", autocomplete: "off", autocapitalize: "off", maxlength: "160", enterkeyhint: "go",
    } });
    if (mobile) bar.createEl("button", { cls: "cdh-link-btn cdh-switch-cancel", text: "取消" })
      .addEventListener("click", () => this.close());
    const message = form.createDiv({ cls: "cdh-note-path", attr: { role: "status", tabindex: "-1" } });
    const results = form.createDiv({ cls: "cdh-assign-results" });
    const render = () => {
      this.timer = undefined;
      results.empty();
      const query = input.value.trim();
      const choices = projectChoices(plugin, current, query);
      message.setText(!choices.length ? (query ? "未找到其他项目，试试更短的名称。" : "暂无其他项目。") :
        query ? `匹配项目 · 显示 ${choices.length} 项` : "最近查看、置顶和近期更新");
      for (const { company, reason } of choices) {
        const { key, name, noteCount, latestDate } = company;
        const stage = getStageMeta(work.mode, plugin.getEffectiveStage(company));
        const row = results.createEl("button", { cls: "cdh-assign-result cdh-switch-option" });
        const heading = row.createSpan({ cls: "cdh-note-name", text: name });
        if (view?.hasProjectDraft(key)) heading.createSpan({ cls: "cdh-switch-draft", text: "有草稿" });
        row.createSpan({ cls: "cdh-note-path", text: [reason, company.subsector || company.sector, `${noteCount} 篇`, latestDate].filter(Boolean).join(" · ") });
        row.createSpan({ cls: "cdh-switch-stage", text: stage.shortLabel });
        row.addEventListener("click", () => {
          if (plugin.work !== work || (view && (view.activeProjectKey !== current || !view.containerEl.isConnected))) {
            this.close();
            new Notice("工作台已变化，请重新选择项目。");
            return;
          }
          if (plugin.engine.getCompany(key)?.name !== name) {
            render();
            message.setText("项目已变化，请重新选择。");
            return;
          }
          this.close();
          if (view) view.openCompanyDrawer(key);
          else void plugin.openProject(key);
        });
      }
      results.scrollTop = 0;
    };
    input.addEventListener("input", event => {
      window.clearTimeout(this.timer);
      this.timer = undefined;
      results.empty();
      if ((event as InputEvent).isComposing) return;
      if (mobile && input.value) this.timer = window.setTimeout(render, 90);
      else render();
    });
    input.addEventListener("keydown", event => {
      if (this.timer !== undefined && event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        window.clearTimeout(this.timer);
        render();
      }
    });
    navigateChoices(input, results);
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    render();
    // Recent projects should be reachable without first dismissing a phone keyboard.
    (mobile ? message : input).focus({ preventScroll: true });
  }

  onClose(): void {
    window.clearTimeout(this.timer);
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
