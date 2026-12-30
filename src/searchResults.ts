import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { NoteRecord, SearchFilter, SearchNoteHit } from "./types";
import type { SavedSearch, SearchScope } from "./workspaceMemory";
import { getStageMeta } from "./types";
import { workSearch, type WorkHit, type WorkKind } from "./workSearch";
import { mobile, phone } from "./runtime";
import { noteActions } from "./navigation";
import { kitToggle } from "./projectKit";
import { linkedFile } from "./previewLinks";
import { localDay, renderBatch } from "./ui";
import { watchMobileEditing } from "./mobileEditing";
import { CalendarAccess } from "./calendarAccess";

export const SEARCH_LABELS = {
  all: "全部", company: "项目", note: "笔记", meeting: "会议", action: "行动", file: "文件", person: "人物",
} as const;
const icons = { company: "layers", note: "file-text", meeting: "calendar-days", action: "circle-check", file: "paperclip", person: "users" };

interface Routes {
  scope(value: SearchScope): void;
  note(hit: SearchNoteHit, newTab: boolean): void;
  project(key: string): void;
  work(hit: WorkHit, newTab: boolean): void;
  paint(parent: HTMLElement, text: string, query: string): void;
  page: number;
  changePage(page: number): void;
}

/** Only the query and facets are saved. Results and snippets always come from the current index. */
export function addSavedSearches(host: HTMLElement, plugin: CdhDealHubPlugin, current: () => Pick<SavedSearch, "filter" | "scope">,
  apply: (item: SavedSearch) => void) {
  const work = plugin.work;
  const shelf = host.createEl("details", { cls: "cdh-saved-searches" });
  const summary = shelf.createEl("summary");
  const label = () => summary.setText(work.state.searches.length ? `常用检索 · ${work.state.searches.length}` : "保存检索");
  label();
  const panel = shelf.createDiv({ cls: "cdh-saved-panel" });
  shelf.addEventListener("toggle", () => {
    panel.empty();
    if (!shelf.open) return;
    const field = panel.createDiv({ cls: "cdh-save-query-line" });
    const input = field.createEl("input", { type: "text", cls: "cdh-text-input cdh-query-name", placeholder: "给当前检索取名",
      attr: { maxlength: "28", "aria-label": "检索名称", enterkeyhint: "done" } });
    const save = field.createEl("button", { cls: "cdh-cc-btn is-primary cdh-save-search", text: "保存当前条件" });
    const status = panel.createDiv({ cls: "cdh-muted-text", text: "只在本机保存条件，每次打开重新检索。", attr: { role: "status" } });
    const list = panel.createDiv({ cls: "cdh-saved-rows" });
    const render = () => {
      label();
      list.empty();
      for (const item of work.state.searches) {
        const row = list.createDiv({ cls: "cdh-saved-query" });
        const use = row.createEl("button", { cls: "cdh-link-btn cdh-use-query", attr: { title: item.filter.query || item.name } });
        use.createSpan({ text: SEARCH_LABELS[item.scope], cls: "cdh-result-kind" });
        use.createSpan({ text: item.name, cls: "cdh-fr-name" });
        use.addEventListener("click", () => {
          if (plugin.work !== work || !work.state.searches.includes(item)) { render(); return; }
          apply(item);
        });
        const remove = row.createEl("button", { cls: "cdh-ghost-btn cdh-remove-query", attr: { "aria-label": `移除检索：${item.name}` } });
        setIcon(remove, "x");
        remove.addEventListener("click", () => {
          work.removeSearch(item); render(); summary.focus({ preventScroll: true });
          status.setText(`已移除「${item.name}」。`);
        });
      }
    };
    input.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") { e.preventDefault(); save.click(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shelf.open = false; summary.focus(); }
    });
    save.addEventListener("click", () => {
      if (work !== plugin.work) return;
      try {
        const { scope, filter } = current();
        work.saveSearch(input.value, scope, filter);
        status.setText(`已保存「${input.value.trim()}」。`);
        input.value = ""; render();
      } catch (e) { status.setText((e as Error).message); input.focus(); }
    });
    render();
  });
}

export function renderCombined(host: HTMLElement, count: HTMLElement, plugin: CdhDealHubPlugin, filter: SearchFilter,
  scope: "all" | WorkKind, routes: Routes, modeLabel: string): void {
  const query = filter.query.trim();
  const overview = scope === "all";
  const n = phone ? 3 : 4;
  const group = (section: HTMLElement, kind: Exclude<SearchScope, "all">, title: string, detail: string, key?: string) => {
    const row = section.createDiv({ cls: `cdh-match-row is-${kind}` });
    if (key) row.dataset.companyKey = key;
    const item = row.createEl("button", { cls: "cdh-match-main", attr: { title, "aria-keyshortcuts": "ArrowUp ArrowDown" } });
    routes.paint(item.createSpan({ cls: "cdh-match-title" }), title, query);
    if (detail) item.createSpan({ cls: "cdh-match-detail", text: detail });
    return { row, item };
  };
  const work = (section: HTMLElement, hit: WorkHit) => {
    const { row, item } = group(section, hit.kind, hit.title, hit.detail, hit.key);
    item.addEventListener("click", e => routes.work(hit, e.metaKey || e.ctrlKey));
    if (hit.kind === "file" && hit.key) kitToggle(row, plugin, hit.key, hit.file.path, hit.title);
    if (hit.kind === "person") {
      row.createEl("button", { cls: "cdh-link-btn cdh-evidence-open", text: `来源 ${hit.total}`, attr: { "aria-haspopup": "dialog" } })
        .addEventListener("click", () => routes.work(hit, false));
    } else if (hit.key && plugin.engine.getCompany(hit.key)) {
      row.createEl("button", { cls: "cdh-link-btn cdh-match-project", text: "档案" }).addEventListener("click", () => routes.project(hit.key!));
    }
  };
  const empty = () => {
    const box = host.createDiv({ cls: "cdh-search-empty" });
    if (scope === "meeting" && (!plugin.feed.available || plugin.calendarData.error)) {
      box.createSpan({ text: "日程尚未连接或暂时不可用。" });
      box.createEl("button", { cls: "cdh-link-btn", text: "检查日程来源" }).addEventListener("click", () => new CalendarAccess(plugin).open());
    } else {
      box.createSpan({ text: scope === "person" ? "没找到同名记录。人物只取自笔记的参与人和联系人属性。" :
        scope === "meeting" && !query ? "暂无即将开始的工作会议。输入关键词也可检索近期已结束的会议。" : "没有符合条件的结果，试试更短的关键词或减少筛选。" });
      if (!overview) box.createEl("button", { cls: "cdh-link-btn", text: "搜全部类型" }).addEventListener("click", () => routes.scope("all"));
    }
  };
  if (!overview) {
    const results = workSearch(plugin, filter, Infinity, scope)[scope];
    count.setText(`${SEARCH_LABELS[scope]} · ${results.total}${scope === "person" ? " · 同名线索，未合并身份" : scope === "meeting" && !query ? " · 当前和即将开始" : ""}`);
    if (!results.total) { empty(); return; }
    const rows = host.createDiv({ cls: "cdh-match-section" });
    renderBatch(rows, results.items, phone ? 10 : 24, hit => work(rows, hit), routes.changePage, routes.page);
    return;
  }
  const found = plugin.engine.searchOverview(filter, plugin.settings.showIndexUtilityNotesInSearch, n);
  const extra = workSearch(plugin, filter, n);
  if (!query) {
    extra.action = workSearch(plugin, filter, n, "action").action;
    extra.meeting = workSearch(plugin, filter, n, "meeting").meeting;
  }
  const sections: { kind: Exclude<SearchScope, "all">; score: number; size: number; draw(section: HTMLElement): void }[] = [];
  const rank = (text: string) => !query ? 0 : text.toLowerCase() === query.toLowerCase() ? 2 : text.toLowerCase().includes(query.toLowerCase()) ? 1 : 0;
  const add = <T>(kind: Exclude<SearchScope, "all">, result: { items: T[]; total: number }, title: (value: T) => string, render: (section: HTMLElement, item: T) => void) => {
    if (!result.items.length) return;
    sections.push({ kind, score: rank(title(result.items[0])), size: result.total, draw: section => { for (const hit of result.items) render(section, hit); } });
  };
  add("company", found.projects, hit => hit.company.name, (section, hit) => {
    const c = hit.company;
    const label = getStageMeta(plugin.getVaultMode(), plugin.getEffectiveStage(c)).shortLabel;
    const latest = hit.matchingNotes[0]?.note.title ?? c.subsector ?? c.sector;
    const { row, item } = group(section, "company", c.name, [label, `${c.noteCount} 篇`, latest].filter(Boolean).join(" · "), c.key);
    item.addEventListener("click", () => routes.project(c.key));
    row.createEl("button", { cls: "cdh-link-btn cdh-match-graph", text: "关系图" }).addEventListener("click", () => plugin.showRelationships(c.key));
  });
  add("note", found.notes, hit => hit.note.title, (section, hit) => {
    const note = hit.note;
    const { row, item } = group(section, "note", note.title,
      [note.company || note.member, note.date || localDay(new Date(note.mtime)), note.rawType].filter(Boolean).join(" · "), note.companyKey);
    if (hit.inText) void plugin.engine.loadSnippetForPath(note.path, query).then(said => {
      if (said && item.isConnected) routes.paint(item.createSpan({ cls: "cdh-match-detail" }), said, query);
    });
    item.addEventListener("click", e => routes.note(hit, e.metaKey || e.ctrlKey));
    noteActions(plugin, row, note.path, note.title);
  });
  for (const kind of ["action", "meeting", "file", "person"] as const) add(kind, extra[kind], item => item.title, work);
  sections.sort((a, b) => b.score - a.score);
  count.setText(query ? `${sections.length} 类匹配${phone ? "" : modeLabel}` : phone ? "近期项目与工作" : "近期项目与工作 · 选类型查看全部");
  if (!sections.length) { empty(); return; }
  const grid = host.createDiv({ cls: "cdh-match-grid", attr: { "data-groups": String(sections.length) } });
  for (const { kind, size, draw } of sections) {
    const section = grid.createDiv({ cls: "cdh-match-section", attr: { "data-kind": kind } });
    const head = section.createEl("button", { cls: "cdh-match-head", attr: { "aria-label": `查看全部${SEARCH_LABELS[kind]} · ${size}` } });
    setIcon(head.createSpan({ cls: "cdh-nav-icon" }), icons[kind]);
    head.createSpan({ text: SEARCH_LABELS[kind] });
    head.createSpan({ cls: "cdh-match-total", text: String(size) });
    setIcon(head.createSpan({ cls: "cdh-xs-svg" }), "chevron-right");
    head.addEventListener("click", () => routes.scope(kind));
    draw(section);
  }
}

/** Same names are evidence leads, not a claim that two contacts are the same person. */
export class PersonSources extends Modal {
  private stop?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private name: string, private notes: readonly NoteRecord[],
    private project: (key: string) => void) { super(plugin.app); }
  onOpen(): void {
    const { name, contentEl: root, plugin } = this;
    this.setTitle(`${name} · 同名线索`);
    this.modalEl.addClass("cdh-note-sheet", "cdh-person-sheet");
    root.addClass("cdh-intake-modal", "cdh-person-evidence");
    this.stop = watchMobileEditing(this.modalEl, "dialog");
    const query = root.createEl("input", { type: "search", cls: "cdh-text-input cdh-person-query", placeholder: "按项目、笔记或日期筛选", attr: { "aria-label": "筛选人物来源", maxlength: "150" } });
    const status = root.createSpan({ cls: "cdh-muted-text", attr: { role: "status" } });
    const result = root.createDiv({ cls: "cdh-person-results" });
    const draw = () => {
      const term = query.value.trim().toLowerCase();
      const notes = this.notes.filter(note => (!term || `${note.company} ${note.title} ${note.date}`.toLowerCase().includes(term)) &&
        plugin.engine.getNote(note.path) === note);
      const projects = new Set(notes.map(n => n.companyKey).filter(Boolean));
      status.setText(`${notes.length} 篇来源 · ${projects.size} 个项目 · 请核对同名记录`);
      result.empty();
      if (!notes.length) result.createDiv({ cls: "cdh-empty-small", text: "没有可用来源，试试重新检索。" });
      renderBatch(result, notes, 7, note => {
        const row = result.createDiv({ cls: "cdh-person-row" });
        const open = row.createEl("button", { cls: "cdh-match-main", attr: { title: note.path } });
        open.createSpan({ cls: "cdh-match-title", text: note.title });
        open.createSpan({ cls: "cdh-match-detail", text: [note.date || localDay(new Date(note.mtime)), note.company || note.member].join(" · ") });
        const live = () => {
          const f = plugin.app.vault.getFileByPath(note.path);
          return f && plugin.engine.getNote(note.path) === note && linkedFile(plugin, f, "") === f ? f : undefined;
        };
        open.addEventListener("click", () => {
          const f = live();
          if (!f) { new Notice("来源已变化，请重新检索。"); return; }
          plugin.readNote(f);
        });
        if (note.companyKey) {
          row.createEl("button", { cls: "cdh-link-btn cdh-person-project", text: "档案" }).addEventListener("click", () => {
            if (!live()) { draw(); return; }
            this.close(); this.project(note.companyKey);
          });
          row.createEl("button", { cls: "cdh-link-btn cdh-person-network", text: "关系图" }).addEventListener("click", () => {
            if (!live()) { draw(); return; }
            this.close(); plugin.showRelationships(note.companyKey, note.path);
          });
        }
      });
    };
    query.addEventListener("input", e => { if (!(e as InputEvent).isComposing) draw(); });
    query.addEventListener("compositionend", draw);
    root.createEl("button", { cls: "cdh-ghost-btn cdh-close-evidence", text: "关闭" }).addEventListener("click", () => this.close());
    draw();
  }
  onClose(): void { this.stop?.(); this.notes = []; this.contentEl.empty(); }
}
