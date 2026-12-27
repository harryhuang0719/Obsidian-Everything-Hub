import { MarkdownView, Notice, getFrontMatterInfo, setIcon, type TFile, type WorkspaceLeaf } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { assignmentCandidate } from "./noteAssignment";
import { mobile, phone } from "./runtime";
import type { CompanyEntity } from "./types";
import { openFilePreview, readTextPreview } from "./filePreview";
import { paintPreview } from "./previewLinks";
import { projectHeading } from "./ui";
import { ActionComposer, selectionButton } from "./FollowUpView";

interface DeskActions {
  back(): void;
  switchProject(): void;
  close(): void;
  assign(): void;
  navigate(): void;
  relations(): void;
  copy(link: string): Promise<void>;
  original(path: string): void;
}

/** Date and board state are not write permissions. Only auto-open an editor
 * for a project document in this user's portion of the current vault. */
function workingFile(plugin: CdhDealHubPlugin, key: string, path: string): TFile | undefined {
  const { profile } = plugin;
  if (profile.team && profile.preferredOwner && profile.preferredOwner !== profile.owner) return;
  const note = plugin.engine.getNote(path);
  return note?.companyKey === key ? assignmentCandidate(plugin, note) : undefined;
}

export function focusProjectEditor(leaf: WorkspaceLeaf, file: TFile, cursor?: number): void {
  const view = leaf.view;
  if (!(view instanceof MarkdownView) || view.file !== file || view.getMode() !== "source" || view.app.workspace.activeLeaf !== leaf) return;
  if (cursor !== undefined) view.editor.setCursor({ line: cursor, ch: 0 });
  view.editor.focus();
}

/** One session per open Hub sheet. Keep the user's own editor tabs untouched,
 * and never retain editor buffers. A reference is loaded only on explicit preview. */
export class ProjectDesk {
  private selected?: TFile;
  private owned?: { leaf: WeakRef<WorkspaceLeaf>; path: string };
  private reading?: { file: TFile; mtime: number; el: HTMLElement };
  private stopSelection?: () => void;
  private opening = false;
  private closed = false;
  private strip?: HTMLElement;
  private reader?: HTMLElement;

  constructor(private plugin: CdhDealHubPlugin, private hub: WorkspaceLeaf, readonly key: string,
    private actions: DeskActions, preferred?: string, restoring = false) {
    const { engine, work } = plugin;
    const company = engine.getCompany(key)!;
    const pick = (path: string) => {
      this.selected = workingFile(plugin, key, path);
      return !!this.selected;
    };
    if (preferred && pick(preferred)) return;
    if (restoring) return;
    if (work.state.edited.some(pick)) return;
    for (const note of company.notes) if (pick(note.path)) return;
  }

  private get wide(): boolean {
    return !phone && this.hub.view.containerEl.clientWidth >= (mobile ? 768 : 680);
  }

  get path(): string | undefined { return this.selected?.path; }

  private get reusable(): WorkspaceLeaf | undefined {
    const owned = this.owned;
    const leaf = owned?.leaf.deref();
    if (!owned || !leaf || !this.plugin.app.workspace.getLeavesOfType("markdown").includes(leaf) ||
        this.plugin.engine.getCompanyForFile(owned.path)?.key !== this.key) return;
    const state = leaf.getViewState();
    if (!state.pinned && !state.group && state.state?.file === owned.path && leaf.getRoot() === this.hub.getRoot()) return leaf;
  }

  dispose(): void {
    // Ending the desk is not permission to close a user's native editor.
    this.closed = true;
    this.owned = undefined;
    this.clearReference();
    this.reader = undefined;
    this.strip = undefined;
    this.selected = undefined;
  }

  /** On a phone, entering the workspace must not immediately cover it with a tab. */
  start(): void {
    if (this.wide && this.path) void this.edit(this.path);
  }

  async edit(path: string): Promise<void> {
    if (this.closed || this.opening) return;
    const file = this.plugin.app.vault.getFileByPath(path);
    if (!file || this.plugin.engine.getCompanyForFile(path)?.key !== this.key) {
      new Notice("笔记已移动或归属有变化，请重新选择。");
      return;
    }
    if (!workingFile(this.plugin, this.key, path)) { void this.reference(path); return; }
    try { await this.open(file); }
    catch { new Notice("无法打开工作笔记，请确认文件已同步，或重新打开工作区。"); }
  }

  async open(file: TFile, cursor?: number): Promise<void> {
    if (this.opening || this.closed) throw new Error("工作区正在切换，请稍后再试。");
    const w = this.plugin.app.workspace;
    const wide = this.wide;
    // A tab created or navigated by the user is only ever revealed, not repurposed.
    const existing = w.getLeavesOfType("markdown").find(leaf => leaf.view instanceof MarkdownView &&
      leaf.view.file === file && leaf.view.getMode() === "source" && leaf.getRoot() === this.hub.getRoot() &&
      (!wide || leaf.parent !== this.hub.parent));
    const reuse = existing ?? this.reusable;
    this.opening = true;
    this.strip?.setAttribute("aria-busy", "true");
    let leaf: WorkspaceLeaf | undefined;
    try {
      leaf = reuse ?? (wide ? w.createLeafBySplit(this.hub, "vertical") : w.getLeaf("tab"));
      if (!existing) await leaf.openFile(file, { active: true, state: { mode: "source" } });
      if (this.closed) return;
      if (reuse) await w.revealLeaf(leaf);
      if (this.closed) return;
      if (!existing) this.owned = { leaf: new WeakRef(leaf), path: file.path };
      this.selected = file;
      this.paintSelection();
      focusProjectEditor(leaf, file, cursor);
    } catch (error) {
      if (!reuse && leaf?.getViewState().type === "empty") leaf.detach();
      throw error;
    } finally {
      this.opening = false;
      this.strip?.removeAttribute("aria-busy");
    }
  }

  /** The native editor may navigate via a wikilink. Reflect a same-project
   * selection but never claim the newly navigated tab as ours to replace. */
  follow(file: TFile): void {
    if (this.closed || this.opening || this.selected === file || workingFile(this.plugin, this.key, file.path) !== file) return;
    this.selected = file;
    this.paintSelection();
  }

  private paintSelection(): void {
    const row = this.strip;
    if (!row) return;
    row.empty();
    const file = this.selected;
    if (!file) {
      row.createDiv({ cls: "cdh-muted-text", text: "还没有可续写的本人笔记。可以先看资料，或新建一篇。" });
      return;
    }
    const note = this.plugin.engine.getNote(file.path);
    const name = note?.title || file.basename;
    const open = row.createEl("button", { cls: "cdh-desk-current", attr: { title: file.path, "aria-label": `继续编辑：${name}` } });
    setIcon(open.createSpan({ cls: "cdh-nav-icon" }), "square-pen");
    open.createSpan({ text: name, cls: "cdh-desk-name" });
    open.createSpan({ text: "继续编辑", cls: "cdh-desk-resume" });
    open.addEventListener("click", () => void this.edit(file.path));
  }

  referencePosition(): { reference?: string; referenceTop?: number } {
    const current = this.reading;
    if (!current || this.plugin.app.vault.getFileByPath(current.file.path) !== current.file) return {};
    return { reference: current.file.path, referenceTop: Math.max(0, current.el.querySelector("pre")?.scrollTop ?? 0) };
  }

  private clearReference(): void {
    this.stopSelection?.();
    this.stopSelection = undefined;
    this.reading = undefined;
  }

  async reference(path: string, restoreTop?: number): Promise<void> {
    const reader = this.reader;
    const { app } = this.plugin;
    const file = app.vault.getFileByPath(path);
    if (!reader || this.closed || !file || file.extension !== "md") { new Notice("找不到参考笔记，请重新选择。"); return; }
    this.clearReference();
    reader.empty();
    const el = reader.createDiv({ cls: "cdh-desk-reference" });
    const entry = this.reading = { file, mtime: file.stat.mtime, el };
    const bar = el.createDiv({ cls: "cdh-fb-head" });
    bar.createSpan({ cls: "cdh-desk-name", text: this.plugin.engine.getNote(path)?.title || file.basename, attr: { title: path } });
    const close = bar.createEl("button", { cls: "cdh-link-btn cdh-desk-clear", text: "收起" });
    close.addEventListener("click", () => { this.clearReference(); el.remove(); this.strip?.querySelector("button")?.focus(); });
    const body = el.createEl("pre", { cls: "cdh-desk-body", text: "正在读取参考资料…", attr: { tabindex: "0", "aria-label": "参考笔记正文" } });
    const foot = el.createDiv({ cls: "cdh-desk-tools" });
    const add = foot.createEl("button", { cls: "cdh-link-btn cdh-reference-action",
      attr: { title: "转为行动", "aria-label": "转为行动" } });
    add.createSpan({ cls: "cdh-scene-word", text: "转行动" });
    add.createSpan({ cls: "cdh-selection-word", text: "选段转行动" });
    this.stopSelection = selectionButton(this.plugin, body, add, () => {
      if (this.reading === entry && app.vault.getFileByPath(path) === file) new ActionComposer(this.plugin, { file }).open();
    });
    foot.createEl("button", { cls: "cdh-link-btn", text: "复制内部链接" }).addEventListener("click", () => {
      if (app.vault.getFileByPath(file.path) !== file) { new Notice("原件已移除。"); return; }
      void this.actions.copy(app.fileManager.generateMarkdownLink(file, this.path ?? ""));
    });
    foot.createEl("button", { cls: "cdh-link-btn cdh-desk-compare", text: "双篇对照" }).addEventListener("click", () => {
      if (this.reading !== entry || file.stat.mtime !== entry.mtime || app.vault.getFileByPath(path) !== file) {
        new Notice("参考笔记已变化，请刷新后重试。");
        return;
      }
      const other = this.selected;
      const compare = other && other !== file && workingFile(this.plugin, this.key, other.path) === other ? other : true;
      openFilePreview(this.plugin, path, this.actions.original, { compare });
    });
    foot.createEl("button", { cls: "cdh-link-btn", text: "打开原件" }).addEventListener("click", () => this.actions.original(file.path));
    foot.createEl("button", { cls: "cdh-link-btn", text: "刷新" }).addEventListener("click", () => void this.reference(file.path));
    if (restoreTop === undefined) {
      el.scrollIntoView({ block: "nearest" });
      body.focus({ preventScroll: true });
    }
    try {
      const raw = await readTextPreview(app, file);
      if (this.reading !== entry) return;
      if (file.stat.mtime !== entry.mtime || app.vault.getFileByPath(path) !== file) {
        body.setText("参考笔记已有更新，请刷新后查看。");
        return;
      }
      const start = getFrontMatterInfo(raw).contentStart;
      const text = raw.slice(start, start + 8000).trimEnd();
      paintPreview(this.plugin, body, file, raw, (target, subpath, alongside) => {
        if (this.reading !== entry) return;
        if (alongside) openFilePreview(this.plugin, file.path, this.actions.original, { compare: target, compareSubpath: subpath });
        else openFilePreview(this.plugin, target.path, this.actions.original, { subpath });
      }, start, start + text.length);
      if (!text) body.setText("没有正文。");
      if (raw.length > start + 8000) body.appendText("\n\n仅显示前 8,000 字，请打开原件查看全文。");
      if (restoreTop !== undefined) body.scrollTop = restoreTop;
    } catch {
      if (this.reading === entry) body.setText("未能读取。请检查文件是否已下载，较大笔记请打开原件。");
    }
  }

  render(host: HTMLElement, company: CompanyEntity): void {
    const { plugin, actions } = this;
    if (this.selected && (plugin.app.vault.getFileByPath(this.selected.path) !== this.selected ||
        plugin.engine.getCompanyForFile(this.selected.path)?.key !== this.key)) this.selected = undefined;
    const head = host.createDiv({ cls: "cdh-drawer-head cdh-desk-head" });
    const back = head.createEl("button", { cls: "cdh-sheet-icon-btn cdh-desk-back", attr: { "aria-label": "返回项目档案" } });
    setIcon(back, "arrow-left");
    back.addEventListener("click", actions.back);
    const title = head.createDiv({ cls: "cdh-drawer-title-wrap" });
    projectHeading(title, company.name, actions.switchProject);
    title.createDiv({ cls: "cdh-drawer-aliases", text: `工作区 · ${company.noteCount} 篇笔记 · ${company.attachmentCount} 个附件` });
    const close = head.createEl("button", { cls: "cdh-sheet-icon-btn cdh-drawer-close", attr: { "aria-label": "关闭工作区，保留编辑器" } });
    setIcon(close, "x");
    close.addEventListener("click", actions.close);
    const tools = host.createDiv({ cls: "cdh-desk-tools" });
    tools.createEl("button", { text: "新建笔记", cls: "cdh-btn-primary cdh-new-project-note", attr: { "aria-haspopup": "dialog" } })
      .addEventListener("click", () => plugin.newProjectNote(this.key));
    tools.createEl("button", { text: "归入已有笔记", cls: "cdh-btn-secondary cdh-desk-assign", attr: { "aria-haspopup": "dialog" } })
      .addEventListener("click", actions.assign);
    tools.createEl("button", { text: "关系图", cls: "cdh-link-btn cdh-project-map", attr: { "aria-haspopup": "dialog" } })
      .addEventListener("click", actions.relations);
    const scenes = tools.createEl("button", { cls: "cdh-link-btn cdh-desk-scenes", text: "现场", attr: { "aria-haspopup": "dialog" } });
    scenes.addEventListener("click", () => actions.navigate());
    this.strip = host.createDiv({ cls: "cdh-desk-writing" });
    this.paintSelection();
    this.reader = host.createDiv({ cls: "cdh-desk-reader" });
    if (this.reading) {
      const { file, mtime, el } = this.reading;
      if (plugin.app.vault.getFileByPath(file.path) !== file) this.clearReference();
      else {
        if (file.stat.mtime !== mtime) el.querySelector("pre")?.setText("参考笔记已有更新，请刷新后查看。");
        this.reader.appendChild(el);
      }
    }
  }
}
