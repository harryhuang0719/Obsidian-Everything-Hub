import { SuggestModal, TFile } from "obsidian";
import { mobile, modKey } from "./runtime";
import type CdhDealHubPlugin from "./main";
import { BUCKET_META, CompanyEntity, DOC_TYPE_LABELS, NoteRecord, getStageMeta } from "./types";

type QuickItem =
  | { kind: "company"; company: CompanyEntity; score: number }
  | { kind: "note"; note: NoteRecord; snippet: string; score: number };

export class QuickEntityModal extends SuggestModal<QuickItem> {
  private plugin: CdhDealHubPlugin;

  constructor(plugin: CdhDealHubPlugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.setPlaceholder(plugin.getVaultMode() === "general" ? "搜索项目、工作流或笔记…" : "搜索公司、赛道、参会人或笔记…");
    this.setInstructions([
      { command: "↑↓", purpose: "选择" },
      { command: "↵", purpose: "打开档案或笔记" },
      { command: `${modKey} + ↵`, purpose: "新标签打开最新笔记" },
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
    const includeBody = this.plugin.settings.enableFullTextIndex;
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
    const hits = engine.searchNotes(baseFilter, false, Infinity);
    const compHits: QuickItem[] = [];
    const seen = new Set<string>();
    for (const { note, score } of hits) {
      if (!note.companyKey || seen.has(note.companyKey)) continue;
      const company = engine.getCompany(note.companyKey);
      if (!company) continue;
      seen.add(company.key);
      compHits.push({ kind: "company", company, score });
      if (compHits.length === 12) break;
    }
    const noteHits = hits.slice(0, 10).map((h) => ({
      kind: "note" as const,
      note: h.note,
      snippet: h.snippet,
      score: h.score,
    }));

    return [...compHits, ...noteHits];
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
    } else {
      const n = item.note;
      const top = el.createDiv({ cls: "cdh-qi-top" });
      top.createSpan({ text: DOC_TYPE_LABELS[n.docType], cls: "cdh-qi-kind is-note" });
      top.createSpan({ text: n.title, cls: "cdh-qi-title" });

      const sub = el.createDiv({ cls: "cdh-qi-sub" });
      sub.setText(
        `${n.member} · ${BUCKET_META[n.bucket].shortLabel} · ${n.date || "无日期"}${item.snippet ? ` · ${item.snippet.slice(0, 70)}` : ""}`
      );
    }
  }

  async onChooseSuggestion(item: QuickItem, evt: MouseEvent | KeyboardEvent): Promise<void> {
    const openLatestDirectly = evt.metaKey || evt.ctrlKey;

    if (item.kind === "company") {
      if (openLatestDirectly && item.company.notes[0]) {
        const f = this.app.vault.getAbstractFileByPath(item.company.notes[0].path);
        if (f instanceof TFile) {
          await this.app.workspace.getLeaf("tab").openFile(f);
          return;
        }
      }
      const view = await this.plugin.activateHubView();
      view?.openCompanyDrawer(item.company.key);
    } else {
      const f = this.app.vault.getAbstractFileByPath(item.note.path);
      if (f instanceof TFile) {
        if (mobile) await this.plugin.openMobileNote(f, openLatestDirectly);
        else await this.app.workspace.getLeaf(openLatestDirectly ? "tab" : false).openFile(f);
      }
    }
  }
}
