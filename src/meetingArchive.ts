import { Modal, Notice, TFile, setIcon } from "obsidian";
import { MeetingLedger, settled, type DecidedIn, type DecisionChange } from "./meetingLedger";
import { availableMeetingNote, commonNames, planMeetings, shortNames, suggestMinutes, titleNames, type MeetingPlan, type Suggestion } from "./minutesRules";
import type { CalendarEventItem } from "./calendarService";
import type CdhDealHubPlugin from "./main";
import type { VaultIndexEngine } from "./indexEngine";
import type { CompanyEntity, NoteRecord } from "./types";
import { cleanCompanyDisplay, makeCompanyKey } from "./normalizer";
import { plainNames } from "./sameCompany";
import { localDay } from "./ui";
import { watchMobileEditing } from "./mobileEditing";
import { mobile, portableName } from "./runtime";
import { nextDay } from "./workflow";

export { availableMeetingNote, suggestMinutes } from "./minutesRules";

const DAY = 86400_000;
const SINCE = "cdh-deal-hub:meeting-since:v1";
export interface MeetingReview {
  state: "pending" | "candidate" | "linked" | "skipped";
  path?: string;
  candidates: Suggestion[];
  waiting?: boolean; // ended less than two days ago and nothing has been filed
  moved?: boolean; // decided for another day
  decidedIn?: DecidedIn; // linked or skipped in another vault on this device, not here
}
/** `mtime` is the version of the note that was on screen. */
export interface MeetingDecision { event: CalendarEventItem; path: string | null; mtime?: number }
export interface MeetingBatch { changes: DecisionChange[]; failed: { event: CalendarEventItem; reason: string }[] }

export function pendingMeeting(event: CalendarEventItem): boolean {
  return event.review?.state === "pending" || event.review?.state === "candidate";
}

/** Undecided, and late enough for someone to act on. */
export function owedMeeting(event: CalendarEventItem): boolean {
  return pendingMeeting(event) && !event.review?.waiting;
}

export function reviewLabel({ state, waiting, moved, decidedIn }: MeetingReview): string {
  if (waiting) return "等纪要";
  if (state === "skipped" && decidedIn?.path) return "另一个库已关联";
  const label = { pending: "待归档", candidate: "待核对", linked: "已关联", skipped: "无需归档" }[state];
  return moved ? `改期后${label}` : label;
}

export const vaultName = (vault?: string) => vault ? `「${vault}」` : "另一个库";

/** Where a meeting was handled if it was not here, with the way to minutes that only that vault has. */
export function renderDecidedIn(host: HTMLElement, { path: here, decidedIn }: Pick<MeetingReview, "path" | "decidedIn">): void {
  if (!decidedIn || here) return;
  const { id, vault, path } = decidedIn, line = host.createDiv({ cls: "cdh-meeting-line cdh-decided-in" });
  if (!path) { line.createSpan({ cls: "cdh-muted-text", text: `已在${vaultName(vault)}设为无需归档` }); return; }
  line.createSpan({ cls: "cdh-muted-text", text: `纪要在${vaultName(vault)}：${path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "")}`, attr: { title: path } });
  line.createEl("button", { cls: "cdh-cc-btn cdh-open-elsewhere", text: "打开" }).addEventListener("click", () => {
    // The id outlives a new name and tells two vaults of one name apart. Phones only look for the name.
    window.open(`obsidian://open?vault=${encodeURIComponent(mobile && vault ? vault : id)}&file=${encodeURIComponent(path)}`);
  });
}

/** Decisions belong to one occurrence. One vault makes them, and the others on this device follow. Calendar itself is always read-only. */
export class MeetingArchive extends MeetingLedger {
  // Keep the source match distinct from the user's decisions. Re-applying an
  // overlay must be reversible without another database read.
  private readonly candidates = new WeakMap<CalendarEventItem, { key?: string; work?: boolean }>();

  restoreSource(events: readonly CalendarEventItem[], engine: VaultIndexEngine): void {
    for (const event of events) {
      const source = this.candidates.get(event);
      if (!source) continue;
      event.matchedCompany = source.key ? engine.getCompany(source.key) ?? null : null;
      event.isWorkMeeting = source.work;
      this.candidates.delete(event);
    }
  }

  private common?: { notes: number; test: (name: string) => boolean };

  private commonName(engine: VaultIndexEngine, all: readonly NoteRecord[]) {
    // A few new notes cannot change much. Read every title again only after the vault has grown.
    if (!this.common || Math.abs(this.common.notes - all.length) > 50) {
      this.common = { notes: all.length, test: commonNames(() => engine.getAllNotes()) };
    }
    return this.common.test;
  }

  /** Whom to look up before a meeting that has no project here. The reader's own firm and people are not among them. */
  strangers(event: CalendarEventItem, engine: VaultIndexEngine, own: readonly string[]): string[] {
    if (!event.isWorkMeeting || event.matchedCompany) return [];
    const common = this.commonName(engine, engine.getAllNotes());
    return titleNames(event.summary, name => common(name) || own.some(one => one.toLowerCase() === name));
  }

  private takenNotes(engine: VaultIndexEngine): NoteRecord[] {
    return this.takenPaths.map(path => engine.getNote(path)).filter((note): note is NoteRecord => !!note);
  }

  apply(events: CalendarEventItem[], engine: VaultIndexEngine, now = Date.now()): void {
    this.readShared(engine);
    if (!events.length) return;
    this.updateTimes(events);
    let recent: NoteRecord[] | undefined;
    let claimed!: Set<string>;
    let common!: (name: string) => boolean;
    let short: ReturnType<typeof shortNames> | undefined;
    const evidence = (event: CalendarEventItem) => {
      if (recent) return recent;
      const cutoff = nextDay(event.dateStr, -1), all = engine.getAllNotes();
      common = this.commonName(engine, all);
      claimed = new Set(this.takenPaths);
      return recent = all.filter(n => n.hasExplicitDate && n.date >= cutoff && availableMeetingNote(n));
    };
    for (const event of events) {
      if (event.isHoliday || event.allDay || event.archived) continue;
      const record = this.records[event.id];
      const source = this.candidates.get(event) ?? { key: event.matchedCompany?.key, work: event.isWorkMeeting };
      this.candidates.set(event, source);
      const binding = this.binding(event);
      event.isWorkMeeting = !!(source.work || binding || record?.path);
      // Another vault can settle a work meeting. It cannot turn a private entry into one, because this vault may publish those.
      const other = event.isWorkMeeting ? this.inOtherVault(event) : undefined;
      const moved = event.isPast && this.rescheduled(event, record);
      const own = record?.path ? engine.getNote(record.path) : undefined;
      const exists = !!record?.path && (own ? availableMeetingNote(own) : !!this.app.vault.getFileByPath(record.path));
      // This vault's own answer counts while it holds: for this day, and with a note that is still there. A batch skip gives way to minutes.
      const holds = !moved && (exists || (record?.path === null && !(record.recheck && other?.decidedIn.path)));
      const path = (!holds && other?.path) || record?.path, note = path ? engine.getNote(path) : undefined;
      const linked = note && availableMeetingNote(note) ? note : undefined;
      const key = linked?.companyKey || binding?.key || (record?.path && record.key) || this.sharedProject(event, engine)?.key || source.key ||
        (source.work && (short ??= shortNames(engine.getAllCompanies(), this.commonName(engine, engine.getAllNotes())))(event.summary)?.key);
      event.matchedCompany = key ? engine.getCompany(key) ?? null : null;
      const late = () => suggestMinutes(event, evidence(event), claimed, common, true).length > 0;
      if (exists && !moved) {
        event.review = settled(record!.path!);
      } else if (!event.isPast || !event.isWorkMeeting) {
        // Before the meeting there is nothing to settle, only minutes to know of. An answer given here for this day comes first.
        const known = other && this.record(event.id);
        event.review = known?.path && known.decidedIn ? settled(known.path, known.decidedIn) : null;
      } else if (holds && !(record?.recheck && late())) {
        event.review = settled(null);
      } else if (other && !(other.recheck && late())) {
        event.review = settled(other.path, other.decidedIn);
      } else {
        const candidates = suggestMinutes(event, evidence(event), claimed, common);
        if (moved && exists) candidates.push({ path: record!.path!, reason: "改期前已关联", score: 0 });
        event.review = { state: candidates.length ? "candidate" : "pending", candidates };
        if (moved) event.review.moved = true;
        if (!candidates.length && now - event.endMs < 2 * DAY) event.review.waiting = true;
      }
    }
  }

  /** The week view ends after seven days. A meeting that nobody has decided on stays for three weeks,
   * starting from what was on screen when this rule arrived, so no old pile appears at once. */
  keepOpen(events: CalendarEventItem[], engine: VaultIndexEngine, now = Date.now()): CalendarEventItem[] {
    this.apply(events, engine, now);
    let since = this.app.loadLocalStorage?.(SINCE);
    if (typeof since !== "number") {
      since = new Date(now - 7 * DAY).setHours(0, 0, 0, 0);
      this.app.saveLocalStorage(SINCE, since);
    }
    return events.filter(event => event.startMs >= now - 7 * DAY || (event.startMs >= since && pendingMeeting(event)));
  }

  suggestions(event: CalendarEventItem, engine: VaultIndexEngine): Suggestion[] {
    const all = engine.getAllNotes();
    return suggestMinutes(event, all, new Set(this.takenPaths), this.commonName(engine, all));
  }

  plan(events: readonly CalendarEventItem[], engine: VaultIndexEngine, detailed: boolean, now = Date.now()): MeetingPlan[] {
    const open = events.filter(pendingMeeting);
    if (!open.length) return [];
    const all = engine.getAllNotes();
    // Their minutes are in another vault, and may be here under another name.
    const elsewhere = events.filter(({ review }) => review?.state === "skipped" && review.decidedIn?.path);
    return planMeetings([...open, ...elsewhere], all, now, { detailed, taken: this.takenNotes(engine), common: this.commonName(engine, all),
      companies: engine.getAllCompanies() }).slice(0, open.length).map((plan): MeetingPlan => {
      const doubt = plan.action === "link" && this.minutesElsewhere(plan.event.dateStr, engine.getNote(plan.path!)?.companyKey);
      return doubt ? { event: plan.event, action: "ask", reason: `当天另一场会的纪要在${vaultName(doubt.vault)}` } : plan;
    });
  }

  /** Only an explicit local link verifies an occurrence. A dated note has no time of day. */
  previousMinutes(event: CalendarEventItem, company: CompanyEntity, events: readonly CalendarEventItem[], now = Date.now()) {
    const occurrences = new Map<string, CalendarEventItem>();
    for (const item of events) {
      const path = item.review?.state === "linked" && item.review.path;
      if (path) occurrences.set(path, item);
    }
    const linked = new Map<string, { day: string; start?: number; end?: number }>();
    for (const id of this.known) {
      const decision = this.record(id);
      if (decision?.path) linked.set(decision.path, decision);
    }
    const today = localDay(new Date(now));
    const cutoff = Math.min(now, event.startMs);
    let confirmed: { note: NoteRecord; day: string; start: number } | undefined;
    let inferred: NoteRecord | undefined;
    for (const note of company.notes) {
      if (!availableMeetingNote(note) || note.companyKey !== company.key || note.path === event.review?.path ||
          note.date > today || note.date > event.dateStr || event.review?.candidates.some(item => item.path === note.path)) continue;
      const prior = occurrences.get(note.path);
      const record = linked.get(note.path);
      const day = prior?.dateStr ?? record?.day;
      if (day) {
        const start = prior?.startMs ?? record?.start ?? 0;
        const end = prior?.endMs ?? record?.end ?? 0;
        if (prior?.id === event.id || (start && end ? end > cutoff || start >= event.startMs : day >= event.dateStr || day >= today)) continue;
        if (!confirmed || day > confirmed.day || (day === confirmed.day && start > confirmed.start)) {
          confirmed = { note, day, start };
        }
      } else if (note.hasExplicitDate && note.date && note.date < event.dateStr && note.date < today &&
          (note.docType === "meeting" || note.docType === "expert") &&
          (!inferred || note.date > inferred.date)) {
        inferred = note;
      }
    }
    return { confirmed, inferred };
  }

  private refusal(event: CalendarEventItem, path: string, engine: VaultIndexEngine): string {
    const note = engine.getNote(path);
    if (!note || !availableMeetingNote(note)) return "纪要不存在或仍在 Inbox，请选择已归档的笔记。";
    return this.claimedElsewhere(event.id, path) ? "该笔记已关联另一场会议，请先解除原关联。" : "";
  }

  /** The card of the minutes, or the spelling the meeting was given to when both are one card. */
  private ownerOf(event: CalendarEventItem, path: string | null | undefined, engine: VaultIndexEngine): string | undefined {
    const key = path ? engine.getNote(path)?.companyKey : undefined, given = this.records[event.id]?.project;
    return key && given && engine.getCompany(given)?.key === key ? given : key;
  }

  decide(event: CalendarEventItem, path: string | null | undefined, engine: VaultIndexEngine): void {
    if (!event.review) throw new Error("该日程不需要归档。");
    const reason = path && this.refusal(event, path, engine);
    if (reason) throw new Error(reason);
    this.changeMany([{ event, edit: this.decision(event, path, this.ownerOf(event, path, engine)) }]);
  }

  /** One confirmation over many meetings and one write. A row that no longer fits is left alone and explained. */
  decideMany(decisions: readonly MeetingDecision[], engine: VaultIndexEngine): MeetingBatch {
    const failed: MeetingBatch["failed"] = [], used = new Set<string>();
    const edits = decisions.flatMap(({ event, path, mtime }) => {
      const reason = !pendingMeeting(event) ? "这场会议已经处理过。" : !path ? "" :
        used.has(path) ? "同一篇纪要不能关联两场会议。" : this.refusal(event, path, engine) ||
        (engine.getNote(path)?.mtime !== mtime || !this.app.vault.getFileByPath(path) ? "纪要刚被移动、删除或修改过，请重新核对。" : "");
      if (reason) { failed.push({ event, reason }); return []; }
      if (path) used.add(path);
      return [{ event, edit: this.decision(event, path, this.ownerOf(event, path, engine), path === null) }];
    });
    return { changes: edits.length ? this.changeMany(edits) : [], failed };
  }

  undoMany(batch: MeetingBatch): number { return this.restore(batch.changes); }
}

/** A sync can replace objects, and the meeting can end before the next calendar refresh. */
export function currentMeeting(plugin: CdhDealHubPlugin, expected: CalendarEventItem): CalendarEventItem | undefined {
  const item = expected.archived ? plugin.meetings.resolve(expected.id, plugin.calendarData.events, plugin.engine)
    : plugin.calendarData.events.find(e => e.id === expected.id);
  if (!!expected.archived !== !!item?.archived) return;
  if (!item || item.startMs !== expected.startMs || item.endMs !== expected.endMs ||
      item.dateStr !== expected.dateStr || item.summary !== expected.summary ||
      item.isWorkMeeting !== expected.isWorkMeeting || item.isHoliday !== expected.isHoliday ||
      item.allDay !== expected.allDay || item.matchedCompany?.key !== expected.matchedCompany?.key) return;
  if (!item.review && item.isWorkMeeting && !item.isHoliday && !item.allDay && item.endMs <= Date.now()) {
    const ended: CalendarEventItem = { ...item, isPast: true, review: { state: "pending", candidates: [] } };
    plugin.meetings.apply([ended], plugin.engine);
    return ended;
  }
  return item;
}

export function meetingProject(engine: VaultIndexEngine, event: CalendarEventItem, choice?: string) {
  const path = event.review?.state === "linked" && event.review.path;
  const linked = path ? engine.getNote(path) : undefined;
  const linkedKey = linked && availableMeetingNote(linked) && linked.companyKey;
  const key = choice ?? (linkedKey || event.matchedCompany?.key);
  return {
    company: key ? engine.getCompany(key) : undefined,
    source: choice !== undefined ? "手动选择，仅本次" : linkedKey ? "来自已关联纪要" : "按日程匹配，待核对",
  };
}

/** Keep the selection local to the dialog. Never edit the occurrence or the project index. */
export function chooseMeetingProject(host: HTMLElement, engine: VaultIndexEngine, choose: (key: string) => void, start?: { name: string; full: string; draft(name: string): CompanyEntity | undefined; run(name: string): void }) {
  const query = host.createEl("input", { cls: "cdh-text-input", type: "search", placeholder: "按项目名或别名查找",
    attr: { "aria-label": "查找项目" } });
  const list = host.createDiv({ cls: "cdh-meeting-results" });
  const render = (typed = true) => {
    list.empty();
    const term = query.value.normalize("NFKC").trim().toLowerCase();
    if (!term) return;
    const matches = (s: string) => s.normalize("NFKC").toLowerCase().includes(term), name = cleanCompanyDisplay(typed || !start ? query.value : start.full);
    const draft = start?.draft(name), same = new Set([name, portableName(name), draft?.name ?? name].map(makeCompanyKey));
    for (const { key, sure } of plainNames(name)) if (sure) same.add(key); // its note would land on that card
    for (const company of engine.getAllCompanies()) {
      if (!same.has(company.key) && !matches(company.name) && !matches(company.key) && !company.aliases.some(matches)) continue;
      const button = list.createEl("button", { cls: "cdh-meeting-choice", text: company.name });
      button.addEventListener("click", () => {
        if (engine.getCompany(company.key)?.name !== company.name) { render(); return; }
        choose(company.key);
      });
      if (list.childElementCount === 8) break;
    }
    if (!list.childElementCount) list.createDiv({ cls: "cdh-muted-text", text: "未找到项目，请尝试其他名称。" });
    if (draft && ![...same].some(key => engine.getCompany(key))) list.createEl("button", { cls: "cdh-cc-btn cdh-new-project", text: `新建项目「${draft.name}」，写第一篇纪要`, attr: { "aria-haspopup": "dialog" } })
      .addEventListener("click", () => start!.run(draft.name));
  };
  query.addEventListener("input", () => render());
  if (start?.name) { query.value = start.name; render(false); }
  return query;
}

export class MeetingReviewModal extends Modal {
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private event: CalendarEventItem,
    private onFollowUp?: (key: string, event: CalendarEventItem) => void, private projectKey?: string, private closed?: () => void) { super(plugin.app); }

  onOpen(): void {
    this.contentEl.addClass("cdh-intake-modal", "cdh-review-modal");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.render(false);
  }

  /** `again`: another vault has settled this meeting, and this one is to have an answer of its own. */
  private render(confirmed: boolean, again = false): void {
    const root = this.contentEl;
    root.empty();
    this.setTitle(confirmed ? "已关联纪要" : "核对会议纪要");
    const { plugin } = this;
    const event = currentMeeting(plugin, this.event);
    if (!event?.review || (event.endMs > Date.now() && event.review.state !== "linked")) {
      root.createDiv({ cls: "cdh-action-error", text: "日程已变化，请重新打开核对。" });
      return;
    }
    const review = event.review;
    root.createDiv({ cls: "cdh-fb-title", text: event.summary });
    root.createDiv({ cls: "cdh-muted-text", text: [event.dateStr, event.startTime && `${event.startTime}–${event.endTime}`, reviewLabel(review)].filter(Boolean).join(" · ") });
    const feedback = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const latest = () => {
      const current = currentMeeting(plugin, event);
      if (!current?.review || current.review.state !== review.state || current.review.path !== review.path ||
          (current.endMs > Date.now() && review.state !== "linked")) {
        feedback.setText("日程或关联已变化，请重新打开核对。");
        return;
      }
      return current;
    };
    const decide = (note: NoteRecord | null | undefined) => {
      const current = latest();
      if (!current) return;
      if (note && (plugin.engine.getNote(note.path)?.mtime !== note.mtime ||
          !(this.app.vault.getAbstractFileByPath(note.path) instanceof TFile))) {
        feedback.setText("笔记已移动、删除或修改，请重新核对。");
        return;
      }
      try { plugin.meetings.decide(current, note ? note.path : note, plugin.engine); }
      catch (error) { feedback.setText(error instanceof Error ? error.message : "未能保存，请检查本机存储空间。"); return; }
      plugin.refreshMeetingLinks(true);
      const now = plugin.meetings.resolve(current.id, plugin.calendarData.events, plugin.engine) ?? current;
      if (note && this.onFollowUp) {
        this.event = now;
        this.render(true);
        return;
      }
      this.close();
      const elsewhere = now.review?.decidedIn;
      new Notice(note === null ? "本次会议已设为无需归档" : note ? "已关联纪要" :
        elsewhere ? `已撤回本库的处理，仍按${vaultName(elsewhere.vault)}的结果` : "已恢复待核对");
    };
    const list = root.createDiv({ cls: "cdh-review-list" });
    const show = (note: NoteRecord, reason: string, linked = false) => {
      const row = list.createDiv({ cls: "cdh-review-row" });
      const left = row.createDiv({ cls: "cdh-fr-info" });
      const open = left.createEl("button", { text: note.title, cls: "cdh-task-name", attr: { title: note.path } });
      open.addEventListener("click", async () => {
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (!(file instanceof TFile)) { feedback.setText("未找到这篇笔记。"); return; }
        try {
          await this.app.workspace.getLeaf("tab").openFile(file);
          this.close();
        } catch { feedback.setText("无法打开笔记，请确认文件已下载。"); }
      });
      left.createSpan({ text: [note.date, note.member, reason].filter(Boolean).join(" · "), cls: "cdh-muted-text" });
      if (!linked) row.createEl("button", { text: "确认关联", cls: "cdh-cc-btn cdh-confirm-link" }).addEventListener("click", () => decide(note));
    };
    if ((review.state === "linked" || review.state === "skipped") && !again) {
      const linked = review.path && plugin.engine.getNote(review.path);
      const note = linked && availableMeetingNote(linked) ? linked : undefined;
      const { decidedIn } = review;
      renderDecidedIn(list, review);
      if (note) show(note, decidedIn ? `已在${vaultName(decidedIn.vault)}关联` : "已确认", true);
      else if (review.state === "linked") feedback.setText("关联笔记已失效，请解除关联后重新核对。");
      const followUp = this.onFollowUp;
      if (note && followUp && event.endMs <= Date.now()) {
        const panel = root.createDiv({ cls: "cdh-meeting-project" });
        const render = (key?: string) => {
          panel.empty();
          const { company, source } = meetingProject(plugin.engine, event, key);
          if (company) {
            panel.createDiv({ text: `跟进项目：${company.name} · ${source}`, cls: "cdh-muted-text" });
            const controls = panel.createDiv({ cls: "cdh-meeting-controls" });
            controls.createEl("button", { text: "创建跟进", cls: "cdh-btn-primary cdh-meeting-follow" })
              .addEventListener("click", () => {
                const current = latest();
                if (!current) return;
                if (plugin.engine.getCompany(company.key)?.name !== company.name ||
                    plugin.engine.getNote(note.path)?.mtime !== note.mtime) {
                  feedback.setText("项目或纪要已变化，请重新打开核对。");
                  return;
                }
                this.close();
                followUp(company.key, current);
              });
            controls.createEl("button", { text: "更换项目", cls: "cdh-ghost-btn" })
              .addEventListener("click", () => render(""));
          } else {
            panel.createDiv({ text: "需要跟进？先选择项目。", cls: "cdh-muted-text" });
            chooseMeetingProject(panel, plugin.engine, render);
          }
        };
        render(note.companyKey ? undefined : this.projectKey);
      }
      const footer = root.createDiv({ cls: "cdh-modal-footer" });
      // What another vault decided can only be taken back there. This vault can still have an answer of its own.
      if (decidedIn) footer.createEl("button", { text: "在本库另行处理", cls: "cdh-cc-btn cdh-decide-here" }).addEventListener("click", () => this.render(false, true));
      else footer.createEl("button", { text: review.state === "linked" ? "解除关联" : "恢复待归档", cls: "cdh-cc-btn cdh-reset-link" })
        .addEventListener("click", () => decide(undefined));
      footer.createEl("button", { text: "完成", cls: "cdh-ghost-btn" }).addEventListener("click", () => this.close());
      return;
    }
    const query = root.createEl("input", { type: "search", cls: "cdh-text-input", placeholder: "按标题、路径或项目找其他笔记", attr: { "aria-label": "选择要关联的笔记" } });
    root.insertBefore(query, list);
    const selected = this.projectKey ? plugin.engine.getCompany(this.projectKey) : undefined;
    if (selected && selected.key !== event.matchedCompany?.key) query.value = selected.name;
    const candidates = again ? plugin.meetings.suggestions(event, plugin.engine) : review.candidates;
    const render = () => {
      list.empty();
      const term = query.value.trim().toLowerCase();
      if (term) {
        let count = 0;
        for (const note of plugin.engine.getAllNotes()) {
          if (!availableMeetingNote(note) || !`${note.title} ${note.company} ${note.path}`.toLowerCase().includes(term)) continue;
          if (plugin.meetings.claimedElsewhere(event.id, note.path)) continue;
          show(note, note.company);
          if (++count === 12) break;
        }
      } else {
        for (const suggestion of candidates) {
          const note = plugin.engine.getNote(suggestion.path);
          if (note) show(note, suggestion.reason);
        }
      }
      if (!list.childElementCount) list.createDiv({ cls: "cdh-empty-small", text: term ? "没有找到可关联的笔记。" : "没有可靠匹配。可手动查找笔记，或上传新纪要。" });
    };
    query.addEventListener("input", render);
    render();
    const footer = root.createDiv({ cls: "cdh-modal-footer" });
    footer.createEl("button", { text: "取消", cls: "cdh-ghost-btn" }).addEventListener("click", () => this.close());
    if (event.endMs <= Date.now()) footer.createEl("button", { text: "无需归档", cls: "cdh-ghost-btn cdh-skip-meeting" }).addEventListener("click", () => decide(null));
    const upload = footer.createEl("button", { cls: "cdh-btn-primary" });
    setIcon(upload.createSpan({ cls: "cdh-xs-svg" }), "upload-cloud");
    upload.createSpan({ text: "上传新纪要" });
    upload.addEventListener("click", () => {
      const current = latest();
      if (!current) return;
      const { company } = meetingProject(plugin.engine, current, this.projectKey);
      if (this.projectKey && !company) { feedback.setText("项目已变化，请重新选择。"); return; }
      this.close();
      plugin.openIntakeModal({ meetingId: current.id, company: company?.name, date: current.dateStr, titleHint: current.summary });
    });
  }

  onClose(): void {
    this.stopEditing?.();
    this.contentEl.empty();
    this.closed?.();
  }
}
