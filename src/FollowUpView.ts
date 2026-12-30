import { Menu, Modal, Notice, setIcon, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CompanyEntity } from "./types";
import { localDay, navigateChoices, renderBatch, type ListPages } from "./ui";
import type { ActionBatch } from "./main";
import { ActionSource, FollowUp, FollowUpEdit, dueLabel, nextDay, type ActionMove } from "./workflow";
import { actionStateLabels, FOCUS_LIMIT, validActionTime, validPlanDay, type ActionState } from "./dayPlan";
import { DailyFocus, focusCommand } from "./dailyFocus";
import { actionEntries, type ActionEntry as Entry, type ActionFilter, type DayGroup, type TodayQueue } from "./workday";
import type { CalendarEventItem } from "./calendarService";
import { openActionSource, previewAction, type CapturedAction } from "./actionSource";
import { linkedFile, selectedSource, selectionArticle } from "./previewLinks";
import { watchMobileEditing } from "./mobileEditing";
import { projectChoices } from "./QuickModal";
import { mobile } from "./runtime";

interface Draft {
  previous?: FollowUp;
  source?: ActionSource;
  fromUpdate?: boolean;
  occurrence?: string;
  state?: ActionState;
  text: string;
  due: string;
  time?: string;
  /** What the form held when it was opened. While that is still so, nobody has written anything that could be lost. */
  opened?: string;
}

function content({ text, due, time, state }: Draft): string {
  return JSON.stringify([text, due, time ?? "", state ?? ""]);
}

function written(draft: Draft): boolean {
  return draft.opened !== content(draft);
}

function renderActionEditor(host: HTMLElement, draft: Draft, cancel: () => void,
  commit: (edit: FollowUpEdit, editor: HTMLElement) => void, multiline = false, state: () => ActionState = () => "doing"): HTMLElement {
  const editor = host.createDiv({ cls: "cdh-action-editor" });
  const attr = { "aria-label": "行动内容", maxlength: "300" };
  const placeholder = "例如：确认样品交付时间";
  const input = multiline ? editor.createEl("textarea", { cls: "cdh-intake-textarea cdh-action-text", placeholder,
    attr: { ...attr, rows: "3" } }) : editor.createEl("input", { cls: "cdh-text-input cdh-action-text", type: "text", placeholder, attr });
  input.value = draft.text;
  if (draft.source) editor.createSpan({ cls: "cdh-action-origin", text: `来源：${draft.source.label}` });
  const timing = editor.createDiv({ cls: "cdh-action-timing" });
  const dayField = timing.createEl("label", { cls: "cdh-action-field", text: "跟进日期" });
  const date = dayField.createEl("input", { cls: "cdh-text-input cdh-action-date", type: "date", value: draft.due,
    attr: { "aria-label": "跟进日期" } });
  const timeField = timing.createEl("label", { cls: "cdh-action-field", text: "本机时间（选填）" });
  const time = timeField.createEl("input", { cls: "cdh-text-input cdh-action-time", type: "time", value: draft.time ?? "",
    attr: { "aria-label": "本机时间（选填）", title: "仅在本机安排时间，不写入系统日历" } });
  time.disabled = !date.value;
  const error = editor.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
  const changeDate = () => {
    draft.due = date.value;
    time.disabled = !date.value;
    if (!date.value && date.validity.valid) time.value = draft.time = "";
    error.empty();
  };
  const today = localDay();
  for (const [label, day] of [["今天", today], ["明天", nextDay(today)], ["一周后", nextDay(today, 7)], ["不排期", ""]]) {
    timing.createEl("button", { cls: "cdh-link-btn", text: label }).addEventListener("click", () => {
      date.value = day;
      changeDate();
    });
  }
  input.addEventListener("input", () => { draft.text = input.value; error.empty(); });
  date.addEventListener("input", changeDate);
  time.addEventListener("input", () => { draft.time = time.value; error.empty(); });
  const buttons = editor.createDiv({ cls: "cdh-inline-edit-actions" });
  const status = buttons.createEl("select", { cls: "cdh-select cdh-action-state", attr: {
    "aria-label": "行动状态（仅本机）", title: "状态仅在本机保存，日期用于提醒跟进",
  } });
  for (const [value, text] of Object.entries(actionStateLabels)) status.createEl("option", { value, text });
  status.value = draft.state ?? state();
  status.addEventListener("change", () => { draft.state = status.value === state() ? undefined : status.value as ActionState; });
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
    if (!date.validity.valid || (date.value && !validPlanDay(date.value))) {
      error.setText("请补全日期，或选择不排期。"); date.focus(); return;
    }
    if (time.value && !date.value) { error.setText("请先选择跟进日期。"); date.focus(); return; }
    if (!time.validity.valid || (time.value && !validActionTime(time.value))) {
      error.setText("请补全本机时间，或留空只排日期。"); time.focus(); return;
    }
    draft.time = time.value;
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
  return editor;
}

/** What is written in a form while it is being saved would be gone with it. */
function lock(editor: HTMLElement): void {
  editor.inert = true;
  editor.setAttribute("aria-busy", "true");
}

interface ActionContext { key?: string; file?: TFile; clip?: CapturedAction; suggestion?: string; due?: string; time?: string }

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
    const due = context.due ?? localDay();
    this.draft = { source, text: (clip?.text ?? context.suggestion ?? (source ? `跟进：${source.label}` : "")).slice(0, 300),
      due, time: due ? context.time : "" };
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
    const { contentEl: host, draft } = this;
    host.empty();
    this.setTitle("选择行动所属项目");
    const input = host.createEl("input", { type: "search", cls: "cdh-text-input cdh-compose-query",
      placeholder: "搜索项目名、别名或行业", attr: { "aria-label": "查找项目", maxlength: "160", autocapitalize: "off" } });
    if (this.context.file) host.createDiv({ cls: "cdh-note-path", text: "只关联行动，不修改笔记归属。" });
    else if (this.context.due && draft.due) host.createDiv({ cls: "cdh-note-path",
      text: draft.time ? `${draft.due} ${draft.time} · 本机时间` : draft.due });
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
    key = plugin.composing = project.key;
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
      void plugin.updateFollowUp(key, edit, context.clip?.passage, { state: draft.state, time: draft.time }).then(() => {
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

  onClose(): void {
    this.stopEditing?.();
    this.contentEl.empty();
    this.plugin.composing = undefined;
    this.plugin.engine.regroup();
  }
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

const REFUSED = { changed: "这条行动刚有改动，请看过最新内容再操作。", conflict: "这条行动有两个版本，请在设置中选择要保留的一个。",
  editing: "这条行动有未保存的修改，请先保存或取消。", elsewhere: "这条行动在另一个工作台标签页里有未保存的修改，请到那里保存或取消。" } as const;

export class FollowUpView {
  private drafts = new Map<string, Draft>();
  private pending = new Set<string>();
  private pressed = { at: 0, x: 0, y: 0 };
  private unfolded = new Set<string>();
  filter: ActionFilter = "open";

  constructor(
    private plugin: CdhDealHubPlugin,
    private pages: ListPages,
    private openProject: (key: string, updates?: boolean) => void,
    private openAgenda: (filter?: ActionFilter) => void,
    private openAction: (key: string, id: string) => void,
    private openSource: (path: string) => void,
    private showMeeting: (event: CalendarEventItem, key: string) => void,
    private moved: (key: string, batch: ActionBatch) => void,
  ) {}

  /** A form that was only looked at is none, unless it is just being saved. */
  private draft(key: string): Draft | undefined {
    const draft = this.drafts.get(key);
    return draft && (this.pending.has(key) || written(draft)) ? draft : undefined;
  }

  hasDraft(key: string): boolean { return !!this.draft(key); }
  isEditing(key: string, id: string): boolean { return this.draft(key)?.previous?.id === id; }

  entries(includeDone = true): Entry[] { return actionEntries(this.plugin.settings.followUps, includeDone); }

  start(key: string, source?: ActionSource, suggestion?: string, occurrence?: string): boolean {
    const draft = this.draft(key);
    if (draft) {
      if (!source && !suggestion) return true;
      if (occurrence ? draft.occurrence === occurrence : !draft.occurrence && !draft.previous && source &&
          draft.source?.path === source.path && draft.source.mtime === source.mtime) return true;
      new Notice("已保留这个项目的行动草稿，请先保存或取消。");
      return false;
    }
    // A file version can carry several independent commitments. Only the
    // explicit edit path reuses an action ID.
    const next: Draft = {
      source, occurrence, fromUpdate: !!source && !suggestion,
      text: (suggestion ?? (source ? `跟进：${source.label}` : "")).slice(0, 300), due: localDay(),
    };
    if (!next.text) next.opened = content(next);
    this.drafts.set(key, next);
    return true;
  }

  /** A form without changes follows its action, and goes when the action is finished, reopened or removed. */
  private form(key: string): Draft | undefined {
    const shown = this.drafts.get(key), old = shown?.previous;
    if (!old || this.draft(key)) return shown;
    const now = this.plugin.settings.followUps[key]?.find(a => a.id === old.id);
    this.drafts.delete(key);
    if (now && !now.completedAt === !old.completedAt) this.edit(key, now.id);
    return this.drafts.get(key);
  }

  private async commit(key: string, edit: FollowUpEdit, host: HTMLElement): Promise<void> {
    if (this.pending.has(key)) return;
    this.pending.add(key);
    lock(host);
    let failed = "";
    try {
      const draft = this.drafts.get(key);
      const flags = edit.kind === "save" ? { state: draft?.state, occurrence: draft?.occurrence, time: draft?.time } : undefined;
      await this.plugin.updateFollowUp(key, edit, undefined, flags);
    } catch (e) { failed = `行动未保存：${e instanceof Error ? e.message : String(e)}`; }
    host.inert = false;
    host.removeAttribute("aria-busy");
    this.pending.delete(key);
    if (failed) {
      const error = host.querySelector<HTMLElement>(".cdh-action-error");
      if (error?.isConnected) { error.setText(failed); return; }
      new Notice(failed);
      this.plugin.engine.trigger("actions-updated", key, false, true); // the form was drawn again in the meantime and is still locked
      return;
    }
    let reviewed = false;
    if (edit.kind === "save" && edit.source && this.drafts.get(key)?.fromUpdate) {
      const company = this.plugin.engine.getCompany(key);
      if (company) reviewed = this.plugin.activity.mark(company, edit.source, "read");
      if (reviewed) this.plugin.activity.flush();
    }
    this.drafts.delete(key);
    this.plugin.engine.regroup();
    this.plugin.engine.trigger("actions-updated", key, reviewed);
  }

  /** A finished row leaves and the next one takes its place, where the second half of a double click or tap would hit it. */
  private repeated({ detail, clientX: x, clientY: y }: MouseEvent): boolean {
    const { at, x: left, y: top } = this.pressed, now = Date.now();
    if (detail > 1 || (detail && now - at < 400 && Math.hypot(x - left, y - top) < 24)) return true;
    this.pressed = { at: now, x, y };
    return false;
  }

  private async move(key: string, action: FollowUp, kind: ActionMove, row: HTMLElement, inSheet: boolean): Promise<void> {
    const id = `${key}/${action.id}`;
    if (this.pending.has(id)) return;
    let unsaved = false;
    const unfold = inSheet && kind === "toggle" && !action.completedAt && !this.unfolded.has(key);
    this.pending.add(id);
    row.inert = true;
    row.setAttribute("aria-busy", "true");
    if (unfold) this.unfolded.add(key);
    try {
      const batch = await this.plugin.updateFollowUps([{ key, item: action }], kind);
      if (batch.changes.length) { this.moved(key, batch); return; }
      const { reason } = batch.skipped[0];
      unsaved = reason === "editing" && this.isEditing(key, action.id);
      new Notice(REFUSED[reason === "editing" && !unsaved ? "elsewhere" : reason]);
    } catch (e) { new Notice(`行动未保存：${e instanceof Error ? e.message : String(e)}`); }
    finally {
      row.inert = false;
      row.removeAttribute("aria-busy");
      this.pending.delete(id);
    }
    if (unfold) this.unfolded.delete(key);
    if (unsaved) this.openAction(key, action.id);
  }

  renderProject(host: HTMLElement, company: CompanyEntity): void {
    const key = company.key;
    host.empty();
    const actions = this.plugin.settings.followUps[key] ?? [];
    const active = actions.filter(a => !a.completedAt);
    const done = actions.length - active.length;
    const draft = this.form(key);
    const head = host.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ cls: "cdh-fb-title", text: active.length ? `下一步 · ${active.length}` : "下一步" });
    const add = head.createEl("button", { cls: "cdh-link-btn cdh-action-add", attr: { "aria-label": "添加行动" } });
    setIcon(add.createSpan({ cls: "cdh-xs-svg" }), "plus");
    add.createSpan({ text: "添加行动" });
    add.addEventListener("click", () => {
      this.start(key);
      if (this.drafts.get(key) !== draft) this.renderProject(host, company);
      host.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
    });
    if (draft) {
      const editor = renderActionEditor(host, draft, () => {
        this.drafts.delete(key);
        this.renderProject(host, company);
        host.querySelector<HTMLElement>(".cdh-action-add")?.focus();
        this.plugin.engine.regroup();
      }, (edit, editor) => void this.commit(key, edit, editor), false,
        () => draft.previous ? this.plugin.work.plan.state(key, draft.previous.id) : "doing");
      if (this.pending.has(key)) lock(editor);
    }
    if (active.length) {
      const list = host.createDiv({ cls: "cdh-action-list" });
      this.pages.draw(`next:${key}`, list, active, 5, action => this.renderRow(list, { key, action }, () => this.openAction(key, action.id), "project"));
    } else if (!draft && !done) {
      add.title = "添加跟进行动并安排日程";
    }
    if (done) {
      const open = this.unfolded.has(key);
      const toggle = host.createEl("button", { cls: "cdh-link-btn cdh-completed-toggle", text: `${open ? "收起" : "查看"}已完成 · ${done}`,
        attr: { "aria-expanded": String(open) } });
      toggle.addEventListener("click", () => {
        if (open) this.unfolded.delete(key);
        else this.unfolded.add(key);
        this.renderProject(host, company);
        host.querySelector<HTMLElement>(".cdh-completed-toggle")?.focus({ preventScroll: true });
      });
      if (open) {
        const list = host.createDiv({ cls: "cdh-action-list" });
        this.pages.draw(`done:${key}`, list, actions.filter(a => a.completedAt), 4, action => this.renderRow(list, { key, action }, () => this.openAction(key, action.id), "project"));
      }
    }
  }

  renderScheduled(host: HTMLElement, entry: Entry, onTimeline = false): void {
    this.renderRow(host, entry, () => this.openProject(entry.key), onTimeline ? "timeline" : "agenda");
  }

  private resolveMeeting(key: string, action: FollowUp): CalendarEventItem | undefined {
    const { plugin } = this;
    const explicit = plugin.work.plan.meeting(key, action.id);
    if (!explicit && !action.source) return;
    const local = action.source && plugin.work.locations.get(key, action);
    const path = local ? local.path : action.source?.path;
    const id = explicit ?? (path ? plugin.meetings.idForPath(path) : undefined);
    if (!id || !plugin.feed.available) return;
    const event = plugin.meetings.resolve(id, plugin.calendarData.events, plugin.engine);
    if (explicit) return event;
    if (event && event.review?.state === "linked" && event.review.path === path && event.matchedCompany?.key === key) return event;
  }

  private renderRow(host: HTMLElement, entry: Entry, open: () => void, scope: "project" | "agenda" | "due" | "focus" | "timeline" = "agenda"): void {
    const { key, action } = entry;
    const { plan } = this.plugin.work;
    const today = localDay();
    const done = !!action.completedAt;
    const inSheet = scope === "project";
    const state = plan.state(key, action.id);
    const row = host.createDiv({ cls: `cdh-action-row ${done ? "is-done" : `is-${state}`}` });
    const check = row.createEl("button", { cls: "cdh-task-check", attr: { "aria-label": `${done ? "重新打开" : "完成"}：${action.text}` } });
    setIcon(check, done ? "check-circle-2" : "circle");
    check.addEventListener("click", event => { if (!this.repeated(event)) void this.move(key, action, "toggle", row, inSheet); });
    const body = row.createDiv({ cls: "cdh-task-body" });
    const project = this.plugin.engine.getCompany(key);
    if (inSheet || project) {
      const title = body.createEl("button", { cls: "cdh-task-name", text: action.text, attr: { title: inSheet ? "编辑行动" : "查看项目档案" } });
      title.addEventListener("click", open);
    } else body.createDiv({ text: action.text });
    const meta = body.createDiv({ cls: "cdh-task-meta" });
    if (scope === "agenda" || scope === "timeline" || scope === "focus") meta.createSpan({ text: project?.name ?? `${action.project}（项目未索引）` });
    if (!done && state !== "doing") meta.createSpan({ cls: "cdh-task-state", text: actionStateLabels[state] });
    if (scope !== "timeline") {
      const time = plan.time(key, action);
      const due = done ? `已完成 · ${localDay(new Date(action.completedAt))}` : dueLabel(action.due, today);
      const when = meta.createSpan({ cls: !done && action.due && action.due < today ? "is-overdue" : "",
        text: time ? `${due}${done ? ` · 原定 ${action.due}` : ""} ${time}` : due });
      if (time) when.title = "本机时间";
    }
    if (!done && (inSheet || scope === "agenda") && plan.focus(today).some(pin => pin.key === key && pin.id === action.id)) {
      meta.createSpan({ cls: "cdh-priority-mark", text: "今日重点" });
    }
    if (action.source) {
      const source = action.source;
      const precise = !!this.plugin.work.locations.get(key, action)?.passage;
      const link = meta.createEl("button", { cls: "cdh-link-btn cdh-open-source", text: precise ? "原段落" : "来源", attr: { title: source.label } });
      link.addEventListener("click", () => void openActionSource(this.plugin, key, action, this.openSource));
    }
    const meeting = this.resolveMeeting(key, action);
    if (meeting) meta.createEl("button", { cls: "cdh-link-btn cdh-open-meeting",
      text: meeting.archived ? "历史会议" : "会议" }).addEventListener("click", () => {
      const current = plan === this.plugin.work.plan && this.plugin.settings.followUps[key]?.includes(action) && this.resolveMeeting(key, action);
      if (current && current.id === meeting.id) this.showMeeting(current, key);
      else new Notice("会议关联已变化，请重新打开行动。");
    });
    if (done) return;
    const later = () => void this.move(key, action, "later", row, inSheet);
    const label = action.due && action.due >= today ? "延期 1 天" : "移到明天";
    if (!mobile && !inSheet && scope !== "focus") row.createEl("button", { cls: "cdh-link-btn cdh-task-later", text: label,
      attr: { "aria-label": `延期：${action.text}` } }).addEventListener("click", event => { if (!this.repeated(event)) later(); });
    const more = row.createEl("button", { cls: "cdh-action-more", attr: {
      "aria-label": `行动操作：${action.text}`, title: "今日重点、状态和日期", "aria-haspopup": "menu" } });
    setIcon(more, "ellipsis");
    more.addEventListener("click", () => {
      const menu = new Menu();
      if (!mobile) menu.setUseNativeMenu(false);
      const option = (label: string, icon: string, run: () => void) => menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => {
        if (plan !== this.plugin.work.plan || !this.plugin.settings.followUps[key]?.includes(action)) {
          new Notice("行动已变化，请刷新后重新选择。"); return;
        }
        run();
      }));
      const focus = focusCommand(this.plugin, { key, id: action.id });
      option(focus.label, focus.icon, focus.run);
      if (project) option("编辑内容与日期", "pencil", () => this.openAction(key, action.id));
      option(label, "calendar-clock", later);
      menu.addSeparator();
      for (const next of ["doing", "waiting", "decision"] as const) {
        if (next === state) continue;
        option(`改为${actionStateLabels[next]}`, next === "doing" ? "play" : next === "waiting" ? "clock" : "scale", () => {
          try { plan.setState(key, action.id, next); }
          catch (e) { new Notice((e as Error).message); return; }
          this.plugin.engine.trigger("plan-updated", key, true);
          new Notice(`已改为${actionStateLabels[next]} · 仅本机`);
        });
      }
      const { right, bottom } = more.getBoundingClientRect();
      menu.showAtPosition({ x: right, y: bottom, left: true }, more.ownerDocument);
    });
  }

  edit(key: string, id: string): boolean {
    const item = this.plugin.settings.followUps[key]?.find(a => a.id === id);
    if (!item) { new Notice("行动已变更，请刷新档案。"); return false; }
    if (this.hasDraft(key)) {
      if (this.isEditing(key, id)) return true;
      new Notice("请先保存或取消正在编辑的行动。");
      return false;
    }
    const draft: Draft = { previous: item, text: item.text, due: item.due, time: this.plugin.work.plan.time(key, item), source: item.source };
    draft.opened = content(draft);
    this.drafts.set(key, draft);
    return true;
  }

  private addAction(host: HTMLElement, due?: string): void {
    const button = host.createEl("button", { cls: "cdh-link-btn cdh-add-task", attr: { "aria-haspopup": "dialog", "aria-label": "添加行动" } });
    setIcon(button.createSpan({ cls: "cdh-xs-svg" }), "plus");
    button.createSpan({ text: "行动" });
    button.addEventListener("click", () => new ActionComposer(this.plugin, { due }).open());
  }

  renderDue(parent: HTMLElement, today: TodayQueue, meeting: (host: HTMLElement, item: CalendarEventItem) => void): void {
    const head = parent.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ cls: "cdh-block-title", text: "今日重点" });
    const adjust = head.createEl("button", { cls: "cdh-cc-btn cdh-plan-focus", text: today.focus.length ? "调整" : "选重点",
      attr: { "aria-haspopup": "dialog", "aria-label": "选择或调整今日重点" } });
    adjust.addEventListener("click", () => new DailyFocus(this.plugin).open());
    this.addAction(head);
    const carry = today.focus.length ? [] : this.plugin.work.plan.yesterday(localDay());
    // With nothing to do the block is one line, and what comes after it moves up.
    const idle = !today.focus.length && !carry.length && !today.waiting && !today.decision && !today.remaining;
    parent.toggleClass("is-idle", idle);
    if (!today.focus.length && !idle) {
      const msg = carry.length ? "昨天的重点可在「选重点」中续选。" : `最多选 ${FOCUS_LIMIT} 件项目或行动，不改到期日。`;
      parent.createDiv({ cls: "cdh-focus-guide", text: msg });
    }
    today.focus.forEach((group, index) => this.renderGroup(parent, group, meeting, index + 1));
    const shortcuts = (idle ? head : parent).createDiv({ cls: "cdh-day-shortcuts" });
    if (idle) adjust.before(shortcuts);
    const shortcut = (label: string, filter: ActionFilter) => {
      shortcuts.createEl("button", { text: label, cls: "cdh-link-btn", attr: { "data-filter": filter } })
        .addEventListener("click", () => this.openAgenda(filter));
    };
    if (today.waiting) shortcut(`等回复 ${today.waiting}`, "waiting");
    if (today.decision) shortcut(`待决策 ${today.decision}`, "decision");
    shortcut(["全部行动", this.entries(false).length || ""].join(" ").trim(), "open");
    if (today.remaining) {
      const title = parent.createDiv({ cls: "cdh-due-title", text: today.focus.length ? "其余到期行动" : "到期行动" });
      title.createSpan({ cls: "cdh-muted-text", text: String(today.remaining) });
      const list = parent.createDiv({ cls: "cdh-due-groups" });
      this.pages.draw("due", list, today.due, 5, group => this.renderGroup(list, group, meeting));
    }
  }

  renderGroup(host: HTMLElement, group: DayGroup, meeting: (host: HTMLElement, item: CalendarEventItem) => void, rank?: number): void {
    const { key, actions, meetings, updates } = group;
    const parent = host.createDiv({ cls: `cdh-day-project${rank ? " is-focus" : ""}` });
    const project = key && this.plugin.engine.getCompany(key);
    const focusedTask = rank && actions.length;
    if (!focusedTask && key) {
      const meta = parent.createDiv({ cls: "cdh-day-project-head" });
      if (rank) meta.createSpan({ cls: "cdh-focus-rank", text: String(rank) });
      if (project) {
        const link = meta.createEl("button", { cls: "cdh-day-project-name", text: project.name, attr: { title: "打开项目档案" } });
        link.addEventListener("click", () => this.openProject(key));
      } else meta.createSpan({ cls: "cdh-muted-text", text: `${actions[0]?.project ?? key}（未索引）` });
      if (updates) this.updatesLink(meta, key, updates);
      if (rank && project) meta.createEl("button", { cls: "cdh-link-btn cdh-plan-add", text: "加行动" })
        .addEventListener("click", () => new ActionComposer(this.plugin, { key }).open());
    }
    if (actions.length) {
      const list = parent.createDiv({ cls: "cdh-action-list" });
      if (rank) list.createSpan({ cls: "cdh-focus-rank", text: String(rank) });
      renderBatch(list, actions, 5, action => this.renderRow(list, { key, action }, () => this.openProject(key), rank ? "focus" : "due"));
      if (focusedTask && updates) this.updatesLink(list, key, updates);
    }
    if (meetings.length) {
      const show = (list: HTMLElement) => renderBatch(list, meetings, 3, event => meeting(list, event));
      if (rank || actions.length) {
        const detail = parent.createEl("details", { cls: "cdh-day-related" });
        detail.createEl("summary", { text: `待核对纪要 · ${meetings.length} 场` });
        detail.addEventListener("toggle", () => {
          if (detail.open && detail.childElementCount === 1) show(detail.createDiv());
        });
      } else show(parent);
    }
  }

  private updatesLink(host: HTMLElement, key: string, count: number): void {
    const updates = host.createEl("button", { cls: "cdh-link-btn cdh-day-updates", text: `${count} 条动态` });
    updates.addEventListener("click", () => this.openProject(key, true));
  }

  renderAgenda(parent: HTMLElement, entries: Entry[], date: string | null, full: boolean): void {
    const today = localDay(), { plan } = this.plugin.work;
    const box = parent.createDiv({ cls: `cdh-focus-box cdh-action-agenda ${full ? "is-full" : ""}` });
    const filtered = date ? entries.filter(e => e.action.due === date) : entries;
    const head = box.createDiv({ cls: "cdh-fb-head" });
    const open = filtered.filter(e => !e.action.completedAt);
    head.createSpan({ cls: "cdh-fb-title", text: `${date ? date.slice(5) + " " : ""}跟进行动${!full && open.length ? ` · ${open.length}` : ""}` });
    if (!full || date) {
      head.createEl("button", { cls: "cdh-link-btn", text: full ? "清除日期" : "全部行动" })
        .addEventListener("click", () => this.openAgenda(full ? this.filter : "open"));
    }
    if (full) this.addAction(head, date ?? undefined);
    const group = (host: HTMLElement, label: string, items: Entry[]) => {
      if (!items.length) return;
      if (label) host.createDiv({ cls: "cdh-action-group", text: `${label} · ${items.length}` });
      const list = host.createDiv({ cls: "cdh-action-list" });
      this.pages.draw(`actions:${full ? this.filter : ""}:${date ?? ""}:${label}`, list, items, full ? 12 : 5, entry => this.renderScheduled(list, entry));
    };
    if (!full) {
      if (!open.length) box.createDiv({ cls: "cdh-empty-small", text: date ? "当天没有待办" : "在「全部行动」里添加下一步。" });
      group(box, "", open);
      return;
    }
    const counts = { open: open.length, done: filtered.length - open.length, doing: 0, waiting: 0, decision: 0 };
    for (const { key, action } of open) counts[plan.state(key, action.id)]++;
    const controls = box.createDiv({ cls: "cdh-action-filters", attr: { role: "group", "aria-label": "筛选行动" } });
    const rows = box.createDiv({ cls: "cdh-agenda-results" });
    const draw = () => {
      const filter = this.filter;
      for (const btn of Array.from(controls.children)) {
        btn.setAttribute("aria-pressed", String(btn.getAttribute("data-filter") === filter));
      }
      rows.empty();
      if (!counts[filter]) {
        const msg = date ? "这一天没有符合条件的行动。" : filter === "done" ? "尚未完成行动。" : filter === "open" ?
          "没有未完成的行动。点「+ 行动」记下下一步。" : `没有「${actionStateLabels[filter]}」的行动。可在行动菜单中调整状态。`;
        rows.createDiv({ cls: "cdh-empty-small", text: msg });
        return;
      }
      if (filter === "done") { group(rows, "", filtered.filter(e => e.action.completedAt)); return; }
      const active = filter === "open" ? open : open.filter(({ key, action }) => plan.state(key, action.id) === filter);
      if (date) { group(rows, "", active); return; }
      group(rows, "逾期", active.filter(e => e.action.due && e.action.due < today));
      group(rows, "今天", active.filter(e => e.action.due === today));
      group(rows, "接下来", active.filter(e => e.action.due > today));
      group(rows, "未排期", active.filter(e => !e.action.due));
    };
    const names = { open: "待办", ...actionStateLabels, done: "已完成" };
    for (const id of ["open", "doing", "waiting", "decision", "done"] as const) {
      const btn = controls.createEl("button", { cls: "cdh-filter-state", attr: { "data-filter": id } });
      btn.createSpan({ text: names[id] });
      btn.createSpan({ text: String(counts[id]) });
      btn.addEventListener("click", () => { this.filter = id; draw(); });
    }
    draw();
  }
}
