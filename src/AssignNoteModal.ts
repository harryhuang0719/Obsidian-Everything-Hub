import { Modal, Notice, setIcon, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { watchMobileEditing } from "./mobileEditing";
import { AssignmentError, assignmentCandidate, canAssignNote, previewAssignment, UNDO_SECONDS, type AssignmentPreview } from "./noteAssignment";
import { mobile } from "./runtime";
import type { CompanyEntity, NoteRecord } from "./types";

type Preset = { file: TFile } | { key: string };
interface Choice {
  note: NoteRecord;
  file: TFile;
  project: CompanyEntity;
  rank: number;
  time: number;
}

function matchRank(title: string, other: string, terms: string[]): number {
  const text = title.normalize("NFKC").toLowerCase();
  let rank = 0, details: string | undefined;
  for (const term of terms) {
    if (text === term) rank += 8;
    else if (text.startsWith(term)) rank += 5;
    else if (text.includes(term)) rank += 3;
    else if (!(details ??= other.normalize("NFKC").toLowerCase()).includes(term)) return -1;
  }
  return rank;
}

export class AssignNoteModal extends Modal {
  private form!: HTMLElement;
  private stopEditing?: () => void;
  private dismissed = false;
  private revision = 0;
  private query = "";
  private expiry?: number;
  private searchTimer?: number;
  private undo?: () => Promise<void>;

  constructor(private plugin: CdhDealHubPlugin, private preset: Preset) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass("cdh-note-sheet");
    this.contentEl.addClass("cdh-intake-modal", "cdh-assign");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.form = this.contentEl.createDiv({ cls: "cdh-note-form" });
    this.form.toggleClass("cdh-mobile-intake", mobile);
    this.pick();
  }

  private heading(title: string, text: string, icon: string) {
    this.form.empty();
    this.contentEl.scrollTop = 0;
    this.setTitle(title);
    const heading = this.form.createDiv({ cls: "cdh-note-heading", attr: { tabindex: "-1" } });
    setIcon(heading.createSpan({ cls: "cdh-note-symbol" }), icon);
    heading.createSpan({ text });
    if (this.plugin.profile.team) heading.createSpan({ cls: "cdh-note-shared", text: "团队可见" });
    heading.focus();
  }

  private error(message: string, back = true) {
    this.form.empty();
    this.form.createDiv({ cls: "cdh-form-feedback", text: message, attr: { role: "alert" } });
    const button = this.form.createEl("button", { cls: "cdh-btn-secondary", text: back ? "重新选择" : "关闭" });
    button.addEventListener("click", () => back ? this.pick() : this.close());
    button.focus();
  }

  private pick() {
    const { plugin, preset, form } = this, { engine } = plugin;
    const file = "file" in preset ? preset.file : undefined;
    const note = file && engine.getNote(file.path);
    const project = "key" in preset ? engine.getCompany(preset.key) : undefined;
    this.setTitle(file ? "归入项目" : "归入已有笔记");
    if (!engine.isMetadataReady || (file ? !note || !canAssignNote(plugin, file) : !project)) {
      this.error("笔记或项目已不可用。请检查成员目录和同步状态，等索引更新后再试。", false);
      return;
    }
    this.heading(file ? "归入项目" : "选择已有笔记", note?.title ?? project!.name, file ? "file-text" : "folder-open");
    const hint = file ? "搜索项目名称或别名" : "搜索标题、文件路径或原项目";
    const input = form.createEl("input", { type: "search", cls: "cdh-text-input cdh-assign-search", attr: {
      placeholder: hint, "aria-label": hint, autocomplete: "off", enterkeyhint: "search", maxlength: "160" } });
    const status = form.createDiv({ cls: "cdh-note-path", attr: { role: "status" } });
    const results = form.createDiv({ cls: "cdh-assign-results" });
    const items = file ? engine.getAllCompanies() : engine.getAllNotes();
    const limit = mobile ? 12 : 24;
    const render = async () => {
      this.query = input.value;
      const terms = this.query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
      const revision = ++this.revision;
      results.empty();
      status.setText("正在筛选…");
      const best: Choice[] = [];
      let until = performance.now() + 5;
      for (let i = 0; i < items.length; i++) {
        if (i && i % 64 === 0 && performance.now() >= until) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
          if (revision !== this.revision) return;
          until = performance.now() + 5;
        }
        const item = items[i];
        const n = "path" in item ? item : note!;
        const p = "path" in item ? project! : item;
        if (n.companyKey === p.key || n.isIndexOrUtility) continue;
        const score = !terms.length ? 0 : file ? matchRank(p.name, `${p.key} ${p.aliases.join(" ")}`, terms) :
          matchRank(n.title, `${n.path} ${n.company}`, terms);
        if (score < 0) continue;
        const rank = score * 2 + (!file && !n.companyKey ? 1 : 0), time = file ? p.latestDateMs : n.mtime;
        const last = best[limit - 1];
        if (last && (last.rank > rank || (last.rank === rank && last.time >= time))) continue;
        const source = file ?? assignmentCandidate(plugin, n);
        if (!source) continue;
        const index = best.findIndex(b => b.rank < rank || (b.rank === rank && b.time < time));
        best.splice(index < 0 ? best.length : index, 0, { note: n, project: p, file: source, rank, time });
        if (best.length > limit) best.pop();
      }
      if (!best.length) {
        status.setText(terms.length ? "没有匹配项，试试更短的关键词。" : file ? "暂无其他项目可选。" :
          "没有可归入的笔记。请检查成员目录、同步状态和笔记位置。");
        return;
      }
      status.setText(terms.length ? `显示前 ${best.length} 项，选择后可预览` : file ? "最近的项目" : "最近修改的笔记，未归入项目的优先");
      for (const choice of best) {
        const { note: n, project: p } = choice;
        const row = results.createEl("button", { cls: "cdh-assign-result" });
        row.createSpan({ cls: "cdh-note-name", text: file ? p.name : n.title });
        row.createSpan({ cls: "cdh-note-path", text: file ? `${p.noteCount} 篇笔记 · ${p.latestDate}` : `${n.company || "未归入项目"} · ${n.path}` });
        row.addEventListener("click", () => {
          if (revision !== this.revision) return;
          this.revision++;
          input.blur();
          void this.review(choice);
        });
      }
      results.scrollTop = 0;
    };
    input.addEventListener("input", event => {
      window.clearTimeout(this.searchTimer);
      this.revision++;
      results.empty();
      if ((event as InputEvent).isComposing) return;
      if (mobile && input.value) this.searchTimer = window.setTimeout(() => void render(), 90);
      else void render();
    });
    form.createEl("button", { cls: "cdh-btn-secondary cdh-assign-cancel", text: "取消" })
      .addEventListener("click", () => this.close());
    input.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const first = results.firstElementChild as HTMLButtonElement | null;
      if (!first) return;
      if (e.key === "ArrowDown") { e.preventDefault(); first.focus(); }
      if (e.key === "Enter" && !e.repeat) { e.preventDefault(); first.click(); }
    });
    results.addEventListener("keydown", e => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const row = e.target as HTMLElement;
      const next = e.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling ?? input;
      (next as HTMLElement | null)?.focus();
    });
    input.value = this.query;
    void render();
    if (!mobile) input.focus();
  }

  private async review({ file, note, project }: Choice) {
    this.heading("确认归入项目", note.title, "file-text");
    const loading = this.form.createDiv({ cls: "cdh-note-path", text: "正在核对笔记属性…", attr: { role: "status" } });
    let plan: AssignmentPreview;
    try { plan = await previewAssignment(this.plugin, file, note, project); }
    catch (error) {
      if (!this.dismissed) this.error(error instanceof AssignmentError ? error.message : "无法读取这篇笔记。请检查文件是否已下载到本机。");
      return;
    }
    if (this.dismissed) return;
    loading.remove();
    const preview = this.form.createDiv({ cls: "cdh-note-destination cdh-assign-preview" });
    preview.createDiv({ cls: "cdh-note-path", text: plan.path });
    preview.createDiv({ text: `原项目：${plan.from || "未归入项目"}` });
    preview.createDiv({ cls: "cdh-assign-to", text: `归入：${plan.name}` });
    const effect = plan.property === "hub_project" ? "Hub 优先按此属性归类，保留原项目、公司和标签。" : "";
    this.form.createDiv({ text: `${plan.replacing ? "更新" : "新增"}属性 ${plan.property}。${effect}不改正文、文件名或位置。` });
    if (plan.from && this.plugin.engine.getCompany(note.companyKey)?.noteCount === 1) {
      this.form.createDiv({ cls: "cdh-modal-desc", text: "这是原项目最后一篇笔记。归入后原项目将不再显示在看板上，原行动和备忘不会随笔记迁移。" });
    }
    let owner: HTMLInputElement | undefined;
    if (plan.ownerRoot) {
      const label = this.form.createEl("label", { cls: "cdh-note-check" });
      owner = label.createEl("input", { type: "checkbox" });
      label.createSpan({ text: `确认 ${plan.ownerRoot} 是我的成员目录` });
    }
    const footer = this.form.createDiv({ cls: "cdh-modal-footer" });
    const back = footer.createEl("button", { cls: "cdh-btn-secondary", text: "返回" });
    const apply = footer.createEl("button", { cls: "cdh-btn-primary cdh-assign-save", text: "确认归入" });
    back.addEventListener("click", () => this.pick());
    apply.disabled = !!owner;
    owner?.addEventListener("change", () => { apply.disabled = !owner?.checked; });
    apply.addEventListener("click", async event => {
      if (event.detail > 1 || apply.disabled || !apply.isConnected) return;
      back.disabled = apply.disabled = true;
      if (owner) owner.disabled = true;
      apply.setText("正在保存…");
      try {
        const undo = await plan.save(!!owner?.checked, () => !this.dismissed);
        if (this.dismissed) { new Notice(`已归入：${plan.name}`); return; }
        this.undo = undo;
        this.done(plan.key, plan.name, plan.title);
      } catch (error) {
        if (!this.dismissed) this.error(error instanceof AssignmentError ? error.message : "无法保存。请检查笔记属性、写入权限和同步状态。");
      }
    });
  }

  private done(key: string, name: string, title: string) {
    this.heading("已归入项目", name, "folder-check");
    this.form.createDiv({ cls: "cdh-note-name", text: title });
    const info = this.form.createDiv({ cls: "cdh-note-path", attr: { role: "status" }, text: `可在 ${UNDO_SECONDS} 秒内撤销，关闭后失效。` });
    const footer = this.form.createDiv({ cls: "cdh-modal-footer" });
    const revert = footer.createEl("button", { cls: "cdh-btn-secondary cdh-assign-undo", text: "撤销" });
    const open = footer.createEl("button", { cls: "cdh-btn-primary cdh-assign-open", text: "打开项目" });
    open.addEventListener("click", () => { this.close(); void this.plugin.openProject(key); });
    this.expiry = window.setTimeout(() => {
      this.expiry = undefined;
      this.undo = undefined;
      revert.setText("关闭");
      info.setText("已保存，撤销时间已过。");
    }, UNDO_SECONDS * 1000);
    revert.addEventListener("click", async event => {
      if (event.detail > 1 || revert.disabled || !revert.isConnected) return;
      if (!this.undo) { this.close(); return; }
      open.disabled = revert.disabled = true;
      revert.setText("撤销中…");
      try {
        await this.undo();
        this.close();
        new Notice("已撤销项目归入");
      } catch (error) {
        if (this.dismissed) return;
        info.setText(error instanceof AssignmentError ? error.message : "撤销失败，请检查笔记和同步状态。");
        open.disabled = revert.disabled = false;
        revert.setText(this.expiry === undefined ? "关闭" : "撤销");
      }
    });
  }

  onClose(): void {
    this.dismissed = true;
    this.revision++;
    this.undo = undefined;
    window.clearTimeout(this.expiry);
    window.clearTimeout(this.searchTimer);
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
