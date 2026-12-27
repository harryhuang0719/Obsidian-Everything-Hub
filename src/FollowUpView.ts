import { Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CompanyEntity } from "./types";
import { localDay, renderBatch } from "./ui";
import { ActionSource, FollowUp, FollowUpEdit, compareActions, dueLabel, nextDay } from "./workflow";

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
    const existing = source && this.plugin.settings.followUps[key]?.find(a =>
      !a.completedAt && a.source?.path === source.path && a.source.mtime === source.mtime);
    this.drafts.set(key, {
      previous: existing, source, fromUpdate: !!source && !suggestion,
      text: existing?.text ?? (suggestion ?? (source ? `跟进：${source.label}` : "")).slice(0, 300),
      due: existing?.due ?? localDay(),
    });
    if (existing) new Notice("该版本已有待办，已打开原行动。");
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
    if (draft) this.renderEditor(host, key, draft, () => {
      this.drafts.delete(key);
      this.renderProject(host, company);
      host.querySelector<HTMLElement>(".cdh-action-add")?.focus();
    });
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

  private renderEditor(host: HTMLElement, key: string, draft: Draft, cancel: () => void): void {
    const editor = host.createDiv({ cls: "cdh-action-editor" });
    const input = editor.createEl("input", { cls: "cdh-text-input cdh-action-text", type: "text", value: draft.text,
      placeholder: "例如：确认样品交付时间", attr: { "aria-label": "行动内容", maxlength: "300" } });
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
        if (armed) void this.commit(key, { kind: "remove", previous }, editor);
        else { armed = true; remove.setText("确认删除"); }
      });
    }
    buttons.createEl("button", { cls: "cdh-ghost-btn", text: "取消" }).addEventListener("click", cancel);
    const save = buttons.createEl("button", { cls: "cdh-cc-btn is-primary cdh-action-save", text: "保存行动" });
    save.addEventListener("click", () => {
      if (!input.value.trim()) { error.setText("请填写下一步行动。"); input.focus(); return; }
      if (!date.validity.valid) { error.setText("请补全日期，或选择不排期。"); date.focus(); return; }
      void this.commit(key, { kind: "save", text: input.value, due: date.value, previous, source: draft.source }, editor);
    });
    editor.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" || (e.key === "Enter" && (e.target === input || e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") cancel();
        else save.click();
      }
    });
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
      const link = meta.createEl("button", { cls: "cdh-link-btn cdh-open-source", text: "来源", attr: { title: source.label } });
      link.addEventListener("click", () => this.openSource(source.path));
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
