import { Modal, Notice, setIcon, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CompanyEntity } from "./types";
import { localDay, navigateChoices, renderBatch } from "./ui";
import { ActionSource, FollowUp, FollowUpEdit, compareActions, dueLabel, nextDay } from "./workflow";

import { openActionSource, previewAction, type CapturedAction } from "./actionSource";
import { linkedFile, selectedSource, selectionArticle } from "./previewLinks";
import { watchMobileEditing } from "./mobileEditing";
import { projectChoices } from "./QuickModal";
import { mobile } from "./runtime";

interface Draft {
  previous?: FollowUp;
  source?: ActionSource;
  fromUpdate?: boolean;
  text: string;
  due: string;
}

interface Entry {
  key: string;
  action: FollowUp;
}

function renderActionEditor(host: HTMLElement, draft: Draft, cancel: () => void,
  commit: (edit: FollowUpEdit, editor: HTMLElement) => void, multiline = false): void {
  const editor = host.createDiv({ cls: "cdh-action-editor" });
  const attr = { "aria-label": "行动内容", maxlength: "300" };
  const placeholder = "例如：确认样品交付时间";
  const input = multiline ? editor.createEl("textarea", { cls: "cdh-intake-textarea cdh-action-text", placeholder,
    attr: { ...attr, rows: "3" } }) : editor.createEl("input", { cls: "cdh-text-input cdh-action-text", type: "text", placeholder, attr });
  input.value = draft.text;
  if (draft.source) editor.createSpan({ cls: "cdh-action-origin", text: `来源：${draft.source.label}` });
  const timing = editor.createDiv({ cls: "cdh-action-timing" });
  const date = timing.createEl("input", { cls: "cdh-text-input cdh-action-date", type: "date", value: draft.due,
    attr: { "aria-label": "跟进日期" } });
  const today = localDay();
  for (const [label, day] of [["今天", today], ["明天", nextDay(today)], ["一周后", nextDay(today, 7)], ["不排期", ""]]) {
    timing.createEl("button", { cls: "cdh-link-btn", text: label }).addEventListener("click", () => {
      date.value = draft.due = day;
    });
  }
  const error = editor.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
  input.addEventListener("input", () => { draft.text = input.value; error.empty(); });
  date.addEventListener("input", () => { draft.due = date.value; error.empty(); });
  const buttons = editor.createDiv({ cls: "cdh-inline-edit-actions" });
  const previous = draft.previous;
  if (previous) {
    const remove = buttons.createEl("button", { cls: "cdh-ghost-btn cdh-action-remove", text: "删除" });
    let armed = false;
    remove.addEventListener("blur", () => { armed = false; remove.setText("删除"); });
    remove.addEventListener("click", () => {
      if (armed) commit({ kind: "remove", previous }, editor);
      else { armed = true; remove.setText("确认删除"); }
    });
  }
  buttons.createEl("button", { cls: "cdh-ghost-btn", text: "取消" }).addEventListener("click", cancel);
  const save = buttons.createEl("button", { cls: "cdh-cc-btn is-primary cdh-action-save", text: "保存行动" });
  save.addEventListener("click", () => {
    if (!input.value.trim()) { error.setText("请填写下一步行动。"); input.focus(); return; }
    if (!date.validity.valid) { error.setText("请补全日期，或选择不排期。"); date.focus(); return; }
    commit({ kind: "save", text: input.value, due: date.value, previous, source: draft.source }, editor);
  });
  editor.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" || (e.key === "Enter" && ((!multiline && e.target === input) || e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") cancel();
      else save.click();
    }
  });
}

interface ActionContext { key?: string; file?: TFile; clip?: CapturedAction; suggestion?: string }

/** A separate draft above the reader or native editor. It never replaces the
 * Hub's existing inline draft, and only an explicit save creates an action. */
export class ActionComposer extends Modal {
  private stopEditing?: () => void;
  private saving = false;
  private draft: Draft;
  private owner: string | undefined;
  private work: CdhDealHubPlugin["work"];

  constructor(private plugin: CdhDealHubPlugin, private context: ActionContext) {
    super(plugin.app);
    this.work = plugin.work;
    const { file, clip } = context;
    const note = file && plugin.engine.getNote(file.path);
    this.owner = note?.companyKey;
    const source = clip?.source ?? (file ? { path: file.path, label: note?.title ?? file.basename, mtime: file.stat.mtime } : undefined);
    this.draft = { source, text: (clip?.text ?? context.suggestion ?? (source ? `跟进：${source.label}` : "")).slice(0, 300), due: localDay() };
  }

  onOpen(): void {
    this.modalEl.addClass("cdh-note-sheet", "cdh-compose-modal");
    this.contentEl.addClass("cdh-intake-modal", "cdh-compose");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const key = this.context.key || this.owner;
    if (key && this.plugin.engine.getCompany(key)) this.form(key);
    else this.pick();
  }

  private pick(): void {
    const host = this.contentEl;
    host.empty();
    this.setTitle("选择行动所属项目");
    const input = host.createEl("input", { type: "search", cls: "cdh-text-input cdh-compose-query",
      placeholder: "搜索项目名、别名或行业", attr: { "aria-label": "查找项目", maxlength: "160", autocapitalize: "off" } });
    host.createDiv({ cls: "cdh-note-path", text: "只关联行动，不修改笔记归属。" });
    const list = host.createDiv({ cls: "cdh-compose-results" });
    const draw = () => {
      list.empty();
      const choices = projectChoices(this.plugin, null, input.value);
      for (const { company } of choices) {
        const row = list.createEl("button", { cls: "cdh-compose-project", text: company.name });
        row.addEventListener("click", () => this.form(company.key));
      }
      if (!choices.length) list.createDiv({ cls: "cdh-note-path", text: "没有匹配的项目，请换个关键词。" });
    };
    input.addEventListener("input", e => { if (!(e as InputEvent).isComposing) draw(); });
    input.addEventListener("compositionend", draw);
    navigateChoices(input, list);
    host.createEl("button", { cls: "cdh-ghost-btn cdh-compose-cancel", text: "取消" }).addEventListener("click", () => this.close());
    draw();
    if (!mobile) input.focus();
  }

  private form(key: string): void {
    const { plugin, context, draft, contentEl: host } = this;
    const project = plugin.engine.getCompany(key);
    if (!project) { new Notice("项目已变化，请重新选择。"); return; }
    host.empty();
    this.setTitle(context.clip ? "选段转行动" : "添加行动");
    const head = host.createDiv({ cls: "cdh-compose-head" });
    head.createEl("strong", { text: project.name });
    if (!this.owner && !context.key) head.createEl("button", { cls: "cdh-link-btn", text: "换项目" }).addEventListener("click", () => this.pick());
    if (context.clip) {
      const where = context.clip.passage ? "原段落可在本机定位" : "选段重复或过长，只关联来源文件";
      const sync = plugin.devices.enabled && !plugin.devices.stageOnly ? "行动按当前库设置同步" : "行动仅本机保存";
      host.createDiv({ cls: "cdh-compose-guidance", text: `${where} · ${sync}${context.clip.truncated ? " · 仅预填前 300 字" : ""}` });
    }
    renderActionEditor(host, draft, () => this.close(), (edit, editor) => {
      if (edit.kind !== "save" || this.saving) return;
      const file = context.file;
      const error = editor.querySelector<HTMLElement>(".cdh-action-error")!;
      if (this.work !== plugin.work || !plugin.engine.isMetadataReady || plugin.engine.getCompany(key)?.name !== project.name ||
          (file && (file.path !== draft.source?.path || linkedFile(plugin, file, "") !== file ||
          plugin.engine.getNote(file.path)?.companyKey !== this.owner))) {
        error.setText("来源或项目已变化，请重新选择。未写入行动。");
        return;
      }
      this.saving = true;
      host.inert = true;
      void plugin.updateFollowUp(key, edit, context.clip?.passage).then(() => {
        if (host.isConnected) this.close();
        plugin.engine.trigger("actions-updated", key, false, true);
        new Notice(`已添加行动 · ${project.name}`);
      }, e => {
        this.saving = false;
        host.inert = false;
        const message = `行动未保存：${e instanceof Error ? e.message : String(e)}`;
        if (error.isConnected) error.setText(message);
        else new Notice(message);
      });
    }, true);
    if (!mobile) {
      const input = host.querySelector<HTMLTextAreaElement>(".cdh-action-text")!;
      input.focus(); input.select();
    }
  }

  onClose(): void { this.stopEditing?.(); this.contentEl.empty(); }
}

/** Selection can collapse on iOS between pointerdown and click. Keep only
 * that button press, not a persistent clipboard or a previous selection. */
export function selectionButton(plugin: CdhDealHubPlugin, root: HTMLElement, button: HTMLButtonElement,
  otherwise: () => void): () => void {
  const doc = root.ownerDocument;
  let pressed: ReturnType<typeof selectedSource>;
  const update = () => {
    const selected = !!selectionArticle(root);
    if (selected === button.classList.contains("has-selection")) return;
    button.classList.toggle("has-selection", selected);
    button.setAttribute("aria-label", selected ? "选段转行动" : button.title);
  };
  const down = () => { pressed = selectedSource(root); };
  const reset = (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") pressed = undefined; };
  const cancel = () => { pressed = undefined; };
  const prevent = (event: MouseEvent) => { if (pressed) event.preventDefault(); };
  const click = () => {
    const range = pressed ?? selectedSource(root);
    pressed = undefined;
    if (!range) { otherwise(); return; }
    button.disabled = true;
    void previewAction(plugin, range).then(clip => {
      if (!button.isConnected || !root.isConnected) return;
      if (!clip) { new Notice("原文已变化或未索引，请重新选择段落。"); return; }
      new ActionComposer(plugin, { file: clip.file, clip }).open();
    }, () => new Notice("读取来源失败，请检查笔记是否已下载。")).finally(() => { button.disabled = false; });
  };
  doc.addEventListener("selectionchange", update);
  button.addEventListener("pointerdown", down);
  button.addEventListener("keydown", reset);
  button.addEventListener("pointercancel", cancel);
  button.addEventListener("mousedown", prevent);
  button.addEventListener("click", click);
  update();
  return () => {
    pressed = undefined;
    doc.removeEventListener("selectionchange", update);
    button.removeEventListener("pointerdown", down);
    button.removeEventListener("keydown", reset);
    button.removeEventListener("pointercancel", cancel);
    button.removeEventListener("mousedown", prevent);
    button.removeEventListener("click", click);
  };
}

export class FollowUpView {
  private drafts = new Map<string, Draft>();
  private pending = new Set<string>();
  private showDone = false;

  constructor(
    private plugin: CdhDealHubPlugin,
    private openProject: (key: string) => void,
    private openAgenda: () => void,
    private pickProject: () => void,
    private openSource: (path: string) => void,
  ) {}

  hasDraft(key: string): boolean { return this.drafts.has(key); }

  entries(): Entry[] {
    const entries: Entry[] = [];
    for (const [key, list] of Object.entries(this.plugin.settings.followUps)) {
      for (const action of list) entries.push({ key, action });
    }
    return entries.sort((a, b) => compareActions(a.action, b.action));
  }

  start(key: string, source?: ActionSource, suggestion?: string): boolean {
    const draft = this.drafts.get(key);
    if (draft) {
      if (!source && !suggestion) return true;
      if (source && draft.source?.path === source.path && draft.source.mtime === source.mtime) return true;
      new Notice("已保留这个项目的行动草稿，请先保存或取消。");
      return false;
    }
    // A file version can carry several independent commitments. Only the
    // explicit edit path reuses an action ID.
    this.drafts.set(key, {
      source, fromUpdate: !!source && !suggestion,
      text: (suggestion ?? (source ? `跟进：${source.label}` : "")).slice(0, 300), due: localDay(),
    });
    return true;
  }

  private async commit(key: string, edit: FollowUpEdit, host: HTMLElement): Promise<void> {
    if (this.pending.has(key)) return;
    this.pending.add(key);
    host.inert = true;
    host.setAttribute("aria-busy", "true");
    try {
      await this.plugin.updateFollowUp(key, edit);
    } catch (e) {
      const msg = `行动未保存：${e instanceof Error ? e.message : String(e)}`;
      const error = host.querySelector<HTMLElement>(".cdh-action-error");
      if (error?.isConnected) error.setText(msg);
      else new Notice(msg);
      return;
    } finally {
      host.inert = false;
      host.removeAttribute("aria-busy");
      this.pending.delete(key);
    }
    let reviewed = false;
    if (edit.kind === "save" && edit.source && this.drafts.get(key)?.fromUpdate) {
      const company = this.plugin.engine.getCompany(key);
      if (company) reviewed = this.plugin.activity.mark(company, edit.source, "read");
      if (reviewed) this.plugin.activity.flush();
    }
    if (edit.kind === "save" || edit.kind === "remove") this.drafts.delete(key);
    if (edit.kind === "toggle" && !edit.previous.completedAt) this.showDone = true;
    this.plugin.engine.trigger("actions-updated", key, reviewed);
  }

  renderProject(host: HTMLElement, company: CompanyEntity): void {
    const key = company.key;
    host.empty();
    const actions = this.plugin.settings.followUps[key] ?? [];
    const active = actions.filter(a => !a.completedAt);
    const done = actions.length - active.length;
    const draft = this.drafts.get(key);
    const head = host.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ cls: "cdh-fb-title", text: active.length ? `下一步 · ${active.length}` : "下一步" });
    const add = head.createEl("button", { cls: "cdh-link-btn cdh-action-add", attr: { "aria-label": "添加行动" } });
    setIcon(add.createSpan({ cls: "cdh-xs-svg" }), "plus");
    add.createSpan({ text: "添加行动" });
    add.addEventListener("click", () => {
      this.start(key);
      if (!draft) this.renderProject(host, company);
      host.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
    });
    const edit = (action: FollowUp) => {
      if (this.edit(key, action.id)) this.renderProject(host, company);
      host.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
    };
    if (draft) renderActionEditor(host, draft, () => {
      this.drafts.delete(key);
      this.renderProject(host, company);
      host.querySelector<HTMLElement>(".cdh-action-add")?.focus();
    }, (edit, editor) => void this.commit(key, edit, editor));
    if (active.length) {
      const list = host.createDiv({ cls: "cdh-action-list" });
      renderBatch(list, active, 5, action => this.renderRow(list, { key, action }, () => edit(action), true));
    } else if (!draft && !done) {
      add.title = "添加跟进行动并安排日程";
    }
    if (done) {
      const toggle = host.createEl("button", { cls: "cdh-link-btn cdh-completed-toggle", text: `${this.showDone ? "收起" : "查看"}已完成 · ${done}`,
        attr: { "aria-expanded": String(this.showDone) } });
      toggle.addEventListener("click", () => {
        this.showDone = !this.showDone;
        this.renderProject(host, company);
        host.querySelector<HTMLElement>(".cdh-completed-toggle")?.focus({ preventScroll: true });
      });
      if (this.showDone) {
        const list = host.createDiv({ cls: "cdh-action-list" });
        renderBatch(list, actions.filter(a => a.completedAt), 4, action => this.renderRow(list, { key, action }, () => edit(action), true));
      }
    }
  }

  private renderRow(host: HTMLElement, entry: Entry, open: () => void, inSheet = false): void {
    const { key, action } = entry;
    const today = localDay();
    const done = !!action.completedAt;
    const row = host.createDiv({ cls: `cdh-action-row ${done ? "is-done" : ""}` });
    const check = row.createEl("button", { cls: "cdh-task-check", attr: { "aria-label": `${done ? "重新打开" : "完成"}：${action.text}` } });
    setIcon(check, done ? "check-circle-2" : "circle");
    check.addEventListener("click", () => void this.commit(key, { kind: "toggle", previous: action }, row));
    const body = row.createDiv({ cls: "cdh-task-body" });
    const project = this.plugin.engine.getCompany(key);
    if (inSheet || project) {
      const title = body.createEl("button", { cls: "cdh-task-name", text: action.text, attr: { title: inSheet ? "编辑行动" : "查看项目档案" } });
      title.addEventListener("click", open);
    } else body.createDiv({ text: action.text });
    const meta = body.createDiv({ cls: "cdh-task-meta" });
    if (!inSheet) meta.createSpan({ text: project?.name ?? `${action.project}（项目未索引）` });
    meta.createSpan({ cls: !done && action.due && action.due < today ? "is-overdue" : "",
      text: done ? `已完成 · ${localDay(new Date(action.completedAt))}` : dueLabel(action.due, today) });
    if (action.source) {
      const source = action.source;
      const precise = !!this.plugin.work.locations.get(key, action)?.passage;
      const link = meta.createEl("button", { cls: "cdh-link-btn cdh-open-source", text: precise ? "原段落" : "来源", attr: { title: source.label } });
      link.addEventListener("click", () => void openActionSource(this.plugin, key, action, this.openSource));
    }
    if (!done) {
      const delay = row.createEl("button", { cls: "cdh-link-btn cdh-task-later", text: action.due && action.due >= today ? "延期 1 天" : "移到明天",
        attr: { "aria-label": `延期：${action.text}` } });
      delay.addEventListener("click", () => void this.commit(key, { kind: "later", previous: action }, row));
    }
  }

  edit(key: string, id: string): boolean {
    const item = this.plugin.settings.followUps[key]?.find(a => a.id === id);
    if (!item) { new Notice("行动已变更，请刷新档案。"); return false; }
    const current = this.drafts.get(key);
    if (current && current.previous !== item) {
      new Notice("请先保存或取消正在编辑的行动。");
      return false;
    }
    if (!current) this.drafts.set(key, { previous: item, text: item.text, due: item.due, source: item.source });
    return true;
  }

  renderDue(parent: HTMLElement, active: Entry[]): void {
    if (!active.length) return;
    const head = parent.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ cls: "cdh-block-title", text: `优先处理 · ${active.length}` });
    head.createEl("button", { cls: "cdh-link-btn", text: "全部行动" }).addEventListener("click", this.openAgenda);
    const list = parent.createDiv({ cls: "cdh-action-list" });
    renderBatch(list, active, 5, item => this.renderRow(list, item, () => this.openProject(item.key)));
  }

  renderAgenda(parent: HTMLElement, entries: Entry[], date: string | null, full: boolean): void {
    const today = localDay();
    const box = parent.createDiv({ cls: `cdh-focus-box cdh-action-agenda ${full ? "is-full" : ""}` });
    const filtered = date ? entries.filter(e => e.action.due === date) : entries;
    const open = filtered.filter(e => !e.action.completedAt);
    const head = box.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ cls: "cdh-fb-title", text: `${date ? date.slice(5) + " " : ""}跟进行动${open.length ? ` · ${open.length}` : ""}` });
    const all = head.createEl("button", { cls: "cdh-link-btn", text: full && !date ? "去看板添加" : "全部行动" });
    all.addEventListener("click", full && !date ? this.pickProject : this.openAgenda);
    if (!open.length) box.createDiv({ cls: "cdh-empty-small", text: date ? "当天没有待办" : "在项目档案里添加行动，或点看板卡片上的加号。" });
    const group = (label: string, items: Entry[]) => {
      if (!items.length) return;
      if (label) box.createDiv({ cls: "cdh-action-group", text: `${label} · ${items.length}` });
      const list = box.createDiv({ cls: "cdh-action-list" });
      renderBatch(list, items, full ? 12 : 5, entry => this.renderRow(list, entry, () => this.openProject(entry.key)));
    };
    if (!full || date) group("", open);
    else {
      group("逾期", open.filter(e => e.action.due && e.action.due < today));
      group("今天", open.filter(e => e.action.due === today));
      group("接下来", open.filter(e => e.action.due > today));
      group("未排期", open.filter(e => !e.action.due));
    }
    if (full) group("已完成", filtered.filter(e => e.action.completedAt));
  }
}
