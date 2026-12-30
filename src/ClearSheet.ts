import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import { CopyChoice } from "./otherVaults";
import { calendarGap, clearingCount, collectClearing, handOver, READING, runClearing, undoClearing, type ClearChoice, type Clearing, type ClearResult } from "./clearing";
import { actionStateLabels } from "./dayPlan";
import { placeOf, twinLabel, type NoBody, type Twin } from "./inboxQueue";
import type { PendingInboxItem } from "./indexEngine";
import { MeetingReviewModal } from "./meetingArchive";
import type { MeetingPlan } from "./minutesRules";
import { mobile } from "./runtime";
import type { NoteRecord } from "./types";
import { localDay } from "./ui";
import { changeSummary, dueLabel, type ProjectChange } from "./workflow";

const SHORT = 6;
const MISSING = "会议 · 没有纪要", FRESH = "会议 · 刚结束";
/** A note that is still in the cloud must not hold up the whole list. */
const READ_LIMIT = 1500;

/** Without `on` the row can only be looked at: it needs a decision of its own.
 * `tick` is what a tick here is about. A meeting with another note, or a file that is no longer empty, is another question. */
interface Row { id: string; tick?: string; title: string; meta: string; on?: boolean; review?: CalendarEventItem; twin?: NoteRecord; items?: readonly ProjectChange[] }
const tickOf = ({ id, tick = id }: Row) => tick;
/** What the ticks of a group mean, where there are two ways. */
interface Mode { label: string; options: readonly (readonly [value: boolean, text: string])[]; value: boolean; set(value: boolean): void }
interface Group { name: string; unit: string; rows: Row[]; hint?: string; mode?: Mode; copies?: boolean }
interface Choice extends ClearChoice { handover: readonly PendingInboxItem[] }

/** The files of a project that fit on its row. */
const SHOWN = 2;
const versionOf = (key: string, { path, mtime }: ProjectChange) => `${key}:${path}@${mtime}`;
const line = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");

/** What can take the keyboard without risk: the next press of Enter must not send, write or undo anything. */
const controls = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("input,button:not(.cdh-clear-run,.cdh-clear-undo)")).filter(el => !el.closest("[hidden]"));

interface Spot { name?: string; place: number }
const spotOf = (root: HTMLElement, el: Element | null): Spot => ({ name: (el as HTMLElement | null)?.dataset?.at, place: controls(root).indexOf(el as HTMLElement) });

/** A redraw removes what had the keyboard. It goes to the control of the same name, or else to the one in the same place. */
export function focusNear(root: HTMLElement, { name, place }: Spot = { place: 0 }): void {
  const all = controls(root);
  (all.find(el => name && el.dataset.at === name) ?? all[Math.max(0, Math.min(place, all.length - 1))])?.focus({ preventScroll: true });
}

/** A held Enter key presses one button, not also the one that comes next. */
export function pressOnce(root: HTMLElement): void {
  root.addEventListener("keydown", event => { if (event.repeat && event.key === "Enter") event.preventDefault(); });
}

/** What was done and what was left alone, one line each. */
export function drawOutcome(root: HTMLElement, done: readonly string[], left: readonly string[]): void {
  const list = root.createDiv({ cls: "cdh-clear-result", attr: { role: "status" } });
  const show = (icon: string, text: string, cls = "") => {
    const row = list.createDiv({ cls: `cdh-clear-outcome ${cls}` });
    setIcon(row.createSpan({ cls: "cdh-clear-mark" }), icon);
    row.createSpan({ text });
  };
  for (const text of done) show("check", text);
  for (const text of left) show("info", text, "is-left");
}

/** Shows what waits, ticks what is safe and does it in one go. Nothing changes until the button is pressed. */
export class ClearSheet extends Modal {
  private list!: Clearing;
  private day = "";
  private empty: NoBody = () => undefined;
  private filed: ReadonlyMap<string, string> = new Map();
  private twins: ReadonlyMap<string, Twin> = new Map();
  /** The files of the projects in the first complete list. Its ticks are for these. */
  private listed?: ReadonlySet<string>;
  private readonly picks = new Map<string, boolean>();
  private readonly opened = new Set<string>();
  private later = false;
  /** Open files go to the assistant. A phone has none. */
  private assist = !mobile;
  private readonly copies: CopyChoice;
  private busy = true;
  private shown = false;
  private prepared = false;
  /** Why the list on screen has no meetings. Empty for a complete one and for the report. */
  private gap = "";
  /** What the first complete list ticked. Nothing else is ticked by itself: what turns up later has not been seen yet, and a row that had to be looked at still has to. */
  private first?: ReadonlySet<string>;

  constructor(private plugin: CdhDealHubPlugin, private closed: () => void) {
    super(plugin.app);
    this.copies = new CopyChoice(plugin);
  }

  onOpen(): void {
    this.shown = true;
    this.setTitle("一键收尾");
    this.modalEl.addClass("cdh-clear-dialog");
    this.contentEl.addClass("cdh-intake-modal", "cdh-clear-sheet");
    pressOnce(this.contentEl);
    for (const event of ["calendar-updated", "index-updated"]) this.plugin.engine.on(event, this.arrived);
    void this.prepare();
  }

  onClose(): void {
    this.shown = false;
    for (const event of ["calendar-updated", "index-updated"]) this.plugin.engine.off(event, this.arrived);
    this.contentEl.empty();
    this.closed();
  }

  /** News only redraws a list that was incomplete, never one under the pointer. */
  private readonly arrived = () => {
    if (!this.prepared) void this.prepare();
    else if (!this.busy && this.gap && calendarGap(this.plugin) !== this.gap) this.refresh();
  };

  private async prepare(): Promise<void> {
    this.refresh();
    if (!this.plugin.engine.isMetadataReady) return;
    this.prepared = true;
    let timer = 0;
    const late = new Promise<NoBody>(done => { timer = window.setTimeout(() => done(this.empty), READ_LIMIT); });
    this.empty = await Promise.race([this.plugin.inbox.empties(), late]);
    window.clearTimeout(timer);
    this.busy = false;
    if (this.shown) this.refresh();
  }

  private refresh(note: readonly string[] = [], back?: Spot): void {
    const root = this.contentEl, spot = back ?? spotOf(root, root.ownerDocument.activeElement);
    this.day = localDay();
    this.list = collectClearing(this.plugin);
    this.filed = this.plugin.inbox.filed();
    this.twins = this.plugin.inbox.twins();
    this.gap = this.list.unread;
    this.draw(note);
    if (back || this.onTop) focusNear(root, spot);
  }

  /** A dialog that lies above the list keeps the keyboard, whoever opened it. */
  private get onTop(): boolean {
    return Array.from(this.containerEl.ownerDocument.querySelectorAll(".modal-container")).pop() === this.containerEl;
  }

  /** Opens another dialog. When it closes the list is up to date, and the keyboard is where it was. */
  private cover(button: HTMLButtonElement, open: (closed: () => void) => void): void {
    const spot = spotOf(this.contentEl, button);
    open(() => { if (this.shown) this.refresh([], spot); });
  }

  private groups(): Group[] {
    const { list, empty, filed, twins, plugin: { engine, work, profile, inbox } } = this;
    const actions = list.actions.map(({ key, action }): Row => {
      const state = work.plan.state(key, action.id);
      return { id: `a:${key}:${action.id}`, title: action.text, on: state === "doing",
        meta: line(engine.getCompany(key)?.name ?? action.project, dueLabel(action.due, this.day), state !== "doing" && actionStateLabels[state]) };
    });
    const meetings = (plans: readonly MeetingPlan[]) => plans.map(({ event, action, path, reason }): Row => {
      const id = `m:${event.id}`, row = { id, tick: path && `${id}:${path}`, title: event.summary, review: event }, when = `${event.dateStr.slice(5)} ${event.startTime}`.trim();
      if (action === "ask") return { ...row, meta: line(when, reason) };
      if (action === "none" || action === "wait") return { ...row, on: false, meta: line(when, reason) };
      return { ...row, on: true, meta: line(when, action === "link" ? `关联《${engine.getNote(path!)?.title ?? path}》` : "设为无需归档", reason) };
    });
    const without = { unit: "场", hint: "勾选后设为无需归档，来了纪要会再提示" };
    const projects = list.projects.map(({ company, items }): Row => {
      const id = `p:${company.key}`, late = this.listed ? items.map(item => versionOf(company.key, item)).filter(version => !this.listed!.has(version)) : [];
      return { id, tick: late.length ? `${id}:${late.sort().join("|")}` : id, title: company.name, on: true, items,
        meta: line(late.length > 0 && "有新变化，请再看一眼", changeSummary(items, profile.owner), items.slice(0, SHOWN).map(item => item.label).join("、")) };
    });
    const files = list.inbox.map((item): Row => {
      const { path, name, mtime } = item, reason = empty(item) ?? filed.get(path), same = reason ? undefined : twins.get(path);
      return { id: `i:${path}`, tick: reason ? `done:${path}` : same && `twin:${path}:${same.notes[0].path}`, title: name, on: !!reason, twin: same?.notes[0],
        meta: line(same ? twinLabel(same) : line(localDay(new Date(mtime)).slice(5), reason ?? placeOf(item)), inbox.handed(item)) };
    });
    const settled = files.filter(row => row.on), double = files.filter(row => row.twin), open = files.filter(row => !row.on && !row.twin), hint = "勾选后本机不再提示，文件保留";
    return [{ name: "行动", unit: "项", rows: actions, mode: { label: "对勾选的行动", options: [[false, "标为完成"], [true, "顺延到明天"]], value: this.later, set: value => { this.later = value; } } },
      { name: "会议", unit: "场", rows: meetings(list.meetings.filter(plan => plan.action !== "none")) },
      { name: MISSING, ...without, rows: meetings(list.meetings.filter(plan => plan.action === "none")) }, { name: "动态", unit: "个", rows: projects },
      ...mobile ? [{ name: "收件箱", unit: "件", rows: [...settled, ...double, ...open], hint }] : [{ name: "收件箱 · 不用归档", unit: "件", rows: settled, hint }, { name: "收件箱 · 可能已有纪要", unit: "件", rows: double, hint },
        { name: "收件箱 · 待归档", unit: "件", rows: open, copies: true, mode: { label: "对勾选的文件", options: [[true, "交给助手"], [false, "不再提示"]], value: this.assist, set: value => { this.assist = value; } } } satisfies Group],
      { name: FRESH, ...without, rows: this.opened.has(FRESH) ? meetings(list.waiting) : [] }];
  }

  private ticked(row: Row): boolean { return row.on !== undefined && (this.picks.get(tickOf(row)) ?? (row.on && this.first?.has(tickOf(row)) !== false)); }

  private choice(groups: readonly Group[]): Choice {
    const on = new Set(groups.flatMap(group => group.rows).filter(row => this.ticked(row)).map(row => row.id)), { list, later } = this;
    const files = list.inbox.filter(({ path }) => on.has(`i:${path}`)), goes = (item: PendingInboxItem) => this.assist && !this.empty(item) && !this.filed.has(item.path) && !this.twins.has(item.path);
    return { later, actions: list.actions.filter(({ key, action }) => on.has(`a:${key}:${action.id}`)), meetings: [...list.meetings, ...list.waiting].filter(({ event }) => on.has(`m:${event.id}`)),
      projects: list.projects.filter(({ company }) => on.has(`p:${company.key}`)), inbox: files.filter(file => !goes(file)), handover: files.filter(goes) };
  }

  private describe({ actions, meetings, projects, inbox, handover, later }: Choice): string[] {
    const links = meetings.filter(plan => plan.action === "link").length, skips = meetings.length - links;
    return ([[actions, later ? `${actions.length} 项行动顺延到明天` : `完成 ${actions.length} 项行动`], [links, `关联 ${links} 场会议`], [skips, `${skips} 场会议无需归档`],
      [projects, `${projects.length} 个项目动态标为已读`], [inbox, `${inbox.length} 件文件不再提示`], [handover, `${handover.length} 件交给助手归档${this.copies.names.map(name => `，「${name}」也放一份`).join("")}`]] as const).filter(([some]) => typeof some === "number" ? some : some.length).map(([, text]) => text);
  }

  private draw(note: readonly string[]): void {
    const root = this.contentEl, scroll = root.querySelector(".cdh-clear-list")?.scrollTop ?? 0;
    root.empty();
    if (note.length) root.createDiv({ cls: "cdh-clear-note", text: note.join(" · "), attr: { role: "status" } });
    if (!this.plugin.engine.isMetadataReady) { root.createDiv({ cls: "cdh-empty-small", text: "正在读取库内索引，完成后自动显示。" }); return; }
    const groups = this.groups().filter(group => group.rows.length);
    if (!this.busy && this.list.unread !== READING) {
      this.first ??= new Set(groups.flatMap(group => group.rows.filter(row => row.on).map(tickOf)));
      this.listed ??= new Set(this.list.projects.flatMap(({ company, items }) => items.map(item => versionOf(company.key, item))));
    }
    if (groups.length) {
      const list = root.createDiv({ cls: "cdh-clear-list" });
      const footer = root.createDiv({ cls: "cdh-clear-footer" });
      const summary = footer.createDiv({ cls: "cdh-clear-summary", attr: { "aria-live": "polite" } });
      const run = footer.createEl("button", { cls: "cdh-btn-primary cdh-clear-run" });
      const update = () => {
        const choice = this.choice(groups), count = clearingCount(choice) + choice.handover.length;
        summary.empty();
        if (this.busy) summary.setText("正在检查收件箱…");
        else this.describe(choice).forEach((part, i) => {
          if (i) summary.appendText("\u00a0· ");
          summary.createSpan({ cls: "cdh-clear-part", text: part });
        });
        run.setText(count ? `处理 ${count} 件` : "没有勾选");
        run.disabled = this.busy || !count;
      };
      for (const group of groups) this.drawGroup(list, group, update);
      this.drawAsides(list);
      run.addEventListener("click", () => void this.run(this.choice(groups), run));
      update();
      list.scrollTop = scroll;
    } else {
      const done = root.createDiv({ cls: "cdh-clear-empty" });
      setIcon(done.createSpan({ cls: "cdh-clear-mark" }), "check-check");
      done.createDiv({ cls: "cdh-fb-title", text: this.list.unread ? "行动、动态和收件箱已清完" : "今天已清完" });
      this.drawAsides(done);
    }
    const last = this.plugin.lastClearing;
    if (last) {
      const row = root.createDiv({ cls: "cdh-clear-last" });
      row.createSpan({ text: `上次处理：${line(...last.done)}` });
      this.undoButton(row);
    }
  }

  private drawAsides(host: HTMLElement): void {
    const { waiting, unread } = this.list;
    if (waiting.length && !this.opened.has(FRESH)) {
      const aside = host.createDiv({ cls: "cdh-clear-aside", text: `${waiting.length} 场会议刚结束，等纪要，两天后还没有才列入。` });
      aside.createEl("button", { cls: "cdh-link-btn", text: "现在处理", attr: { "data-at": FRESH } }).addEventListener("click", () => {
        this.opened.add(FRESH);
        this.refresh([], { name: `m:${waiting[0].event.id}`, place: 0 });
        this.contentEl.querySelector(".cdh-clear-list")?.lastElementChild?.scrollIntoView({ block: "nearest" });
      });
    }
    if (unread) host.createDiv({ cls: "cdh-clear-aside", text: `会议没有检查：${unread}` });
  }

  private drawGroup(host: HTMLElement, group: Group, changed: () => void): void {
    const { name, rows, unit, hint, mode, copies } = group, choices = rows.filter(row => row.on !== undefined);
    const section = host.createDiv({ cls: "cdh-clear-group" });
    const head = section.createDiv({ cls: "cdh-clear-head" }), label = head.createEl(choices.length ? "label" : "div");
    const all = choices.length ? label.createEl("input", { type: "checkbox", attr: { "aria-label": `全选${name}`, "data-at": `all:${name}` } }) : undefined;
    label.createSpan({ cls: "cdh-clear-name", text: name });
    const total = head.createSpan({ cls: "cdh-muted-text" });
    const boxes = new Map<Row, HTMLInputElement>();
    const update = () => {
      const count = choices.filter(row => this.ticked(row)).length;
      total.setText(`${count}/${rows.length}`);
      if (all) { all.checked = count > 0 && count === choices.length; all.indeterminate = count > 0 && count < choices.length; }
      for (const [row, box] of boxes) box.checked = this.ticked(row);
      if (also) also.hidden = !this.assist;
      changed();
    };
    all?.addEventListener("click", () => {
      const on = choices.some(row => !this.ticked(row));
      for (const row of choices) this.picks.set(tickOf(row), on);
      update();
    });
    if (mode) this.drawMode(head, mode, () => update());
    if (hint) head.createSpan({ cls: "cdh-clear-hint", text: hint });
    const also = copies ? this.copies.draw(section, changed) : undefined;
    const list = section.createDiv();
    const show = (row: Row) => {
      const item = list.createDiv({ cls: "cdh-clear-row" }), body = item.createEl(row.on === undefined ? "div" : "label");
      if (row.on !== undefined) {
        const box = body.createEl("input", { type: "checkbox", attr: { "data-at": row.id } });
        boxes.set(row, box);
        box.addEventListener("change", () => { this.picks.set(tickOf(row), box.checked); update(); });
      }
      const info = body.createSpan({ cls: "cdh-clear-info" });
      info.createSpan({ cls: "cdh-clear-title", text: row.title });
      info.createSpan({ cls: "cdh-muted-text", text: row.meta });
      const { review, twin, items } = row;
      if (items && items.length > SHOWN) this.drawItems(item, row.id, row.title, items);
      if (twin) item.createEl("button", { cls: "cdh-cc-btn", text: "对照", attr: { "aria-haspopup": "dialog", "aria-label": `对照纪要：${row.title}`, "data-at": `look:${row.id}` } })
        .addEventListener("click", () => this.compare(row.id.slice(2), twin));
      if (!review) return;
      const look = item.createEl("button", { cls: "cdh-cc-btn", text: "核对", attr: { "aria-haspopup": "dialog", "aria-label": `核对纪要：${row.title}`, "data-at": `look:${row.id}` } });
      look.addEventListener("click", () => this.cover(look, closed => new MeetingReviewModal(this.plugin, review, undefined, undefined, closed).open()));
    };
    const short = this.opened.has(name) || rows.length <= SHORT + 1 ? rows.length : SHORT;
    rows.slice(0, short).forEach(show);
    if (short < rows.length) {
      const more = section.createEl("button", { cls: "cdh-link-btn", text: `其余 ${rows.length - short} ${unit}`, attr: { "data-at": `more:${name}` } });
      more.addEventListener("click", () => {
        this.opened.add(name);
        more.remove();
        rows.slice(short).forEach(show);
        update();
        list.querySelectorAll(".cdh-clear-row")[short].querySelector<HTMLElement>("input,button")?.focus({ preventScroll: true });
      });
    }
    update();
  }

  /** What a tick on a project is about, one line for each file. */
  private drawItems(row: HTMLElement, id: string, title: string, items: readonly ProjectChange[]): void {
    const key = `items:${id}`, button = row.createEl("button", { cls: "cdh-link-btn cdh-clear-more", text: `全部 ${items.length} 条`, attr: { "aria-label": `查看「${title}」的全部 ${items.length} 条动态`, "data-at": key } });
    const list = row.parentElement!.createDiv({ cls: "cdh-clear-items" });
    const show = () => {
      const open = this.opened.has(key);
      button.setAttribute("aria-expanded", String(open));
      list.hidden = !open;
      list.empty();
      if (open) for (const { path, label, mtime } of items) list.createDiv({ text: `${localDay(new Date(mtime)).slice(5)} · ${label}`, attr: { title: path } });
    };
    button.addEventListener("click", () => { if (!this.opened.delete(key)) this.opened.add(key); show(); });
    show();
  }

  /** The waiting file next to the note of that day, or the note alone if the file cannot be read here. */
  private compare(path: string, twin: NoteRecord): void {
    const { vault } = this.plugin.app, note = vault.getFileByPath(twin.path), file = path.endsWith(".md") ? vault.getFileByPath(path) : null;
    if (note) this.plugin.readNote(file ?? note, file ? note : undefined, () => this.close());
    else { new Notice("那篇笔记已移动或删除，清单已更新。"); this.refresh(); }
  }

  private drawMode(head: HTMLElement, { label, options, value, set }: Mode, changed: () => void): void {
    const group = head.createDiv({ cls: "cdh-clear-mode", attr: { role: "group", "aria-label": label } });
    const show = (now: boolean) => { for (const { button, value } of buttons) button.setAttribute("aria-pressed", String(value === now)); };
    const buttons = options.map(([value, text]) => {
      const button = group.createEl("button", { cls: "cdh-clear-choice", text, attr: { "data-at": text } });
      button.addEventListener("click", () => { set(value); show(value); changed(); });
      return { value, button };
    });
    show(value);
  }

  private async run(choice: Choice, button: HTMLButtonElement): Promise<void> {
    if (this.busy) return;
    if (this.day !== localDay()) {
      new Notice("日期已变化，列表已刷新，请再确认一次。");
      this.refresh();
      return;
    }
    const copies = choice.handover.length ? this.copies.check() : [];
    if (!copies) return;
    this.busy = true;
    for (const el of Array.from(this.contentEl.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input,button"))) el.disabled = true;
    button.setText("正在处理…");
    const result = await runClearing(this.plugin, choice), told = line(...result.done, ...result.left);
    this.busy = false;
    if (choice.handover.length) this.close(); // the assistant's box needs the keyboard, and closing gives it back to the page
    if (this.shown) this.drawResult(result);
    else if (told) new Notice(`${told}${result.done.length ? "。可在「一键收尾」里撤销" : ""}`);
    if (choice.handover.length) await handOver(this.plugin, choice.handover, copies);
  }

  private drawResult({ done, left }: ClearResult): void {
    const root = this.contentEl;
    root.empty();
    this.gap = "";
    drawOutcome(root, done, left);
    const footer = root.createDiv({ cls: "cdh-clear-footer" });
    if (done.length) this.undoButton(footer);
    const rest = clearingCount(collectClearing(this.plugin));
    if (rest) footer.createEl("button", { cls: "cdh-btn-secondary", text: `看余下 ${rest} 件` }).addEventListener("click", () => this.refresh());
    const close = footer.createEl("button", { cls: "cdh-btn-primary", text: "完成" });
    close.addEventListener("click", () => this.close());
    close.focus({ preventScroll: true });
  }

  private undoButton(host: HTMLElement): void {
    const button = host.createEl("button", { cls: "cdh-link-btn cdh-clear-undo", text: "撤销" });
    button.addEventListener("click", async () => {
      if (this.busy) return;
      this.busy = button.disabled = true;
      const { done, left } = await undoClearing(this.plugin);
      this.busy = false;
      const note = [done.length ? `已撤销：${done.join("、")}` : "没有可以撤销的内容", ...left];
      if (this.shown) this.refresh(note);
      else new Notice(note.join(" · "));
    });
  }
}
