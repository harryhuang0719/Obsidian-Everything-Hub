import { Modal, Notice, TFile, setIcon } from "obsidian";
import { MeetingLedger } from "./meetingLedger";
import type { CalendarEventItem } from "./calendarService";
import type CdhDealHubPlugin from "./main";
import type { VaultIndexEngine } from "./indexEngine";
import type { CompanyEntity, NoteRecord } from "./types";
import { localDay } from "./ui";
import { watchMobileEditing } from "./mobileEditing";
import { nextDay } from "./workflow";

interface Suggestion { path: string; reason: string; score: number }
export interface MeetingReview {
  state: "pending" | "candidate" | "linked" | "skipped";
  path?: string;
  candidates: Suggestion[];
}
const MEETING_TITLE = /纪要|路演|交流|会议|访谈|拜访|复盘|meeting|minutes|interview|\bcall\b/i;

export function pendingMeeting(event: CalendarEventItem): boolean {
  return event.review?.state === "pending" || event.review?.state === "candidate";
}

export function reviewLabel(state: MeetingReview["state"]): string {
  return { pending: "待归档", candidate: "待核对", linked: "已关联", skipped: "无需归档" }[state];
}

export function availableMeetingNote(note: NoteRecord): boolean {
  return !note.isIndexOrUtility && !note.path.startsWith("1. Inbox/") &&
    !note.path.startsWith("Recording/") && note.stageNote !== "intake-pending";
}

function distinctiveWords(title: string): string[] {
  return title.normalize("NFKC").toLowerCase()
    .replace(/路演|交流|会议|访谈|拜访|投资|项目|纪要|复盘|电话|线上|线下|客户|专家|\b(?:cdh|meeting|call|zoom|teams|interview|minutes)\b/g, " ")
    .split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 2 && !/^\d+$/.test(word));
}

/** Only offer evidence. Neither an inferred project nor a matching date constitutes confirmation. */
export function suggestMinutes(event: CalendarEventItem, notes: readonly NoteRecord[], claimed: ReadonlySet<string>): Suggestion[] {
  const before = nextDay(event.dateStr, -1);
  const after = nextDay(event.dateStr);
  const words = distinctiveWords(event.summary);
  const results: Suggestion[] = [];
  for (const n of notes) {
    if (!availableMeetingNote(n) || claimed.has(n.path) || !n.hasExplicitDate || n.date < before || n.date > after) continue;
    const same = !!event.matchedCompany && n.companyKey === event.matchedCompany.key;
    if (event.matchedCompany && n.companyKey && !same) continue;
    if (["bp", "email", "research"].includes(n.docType)) continue;
    if (n.docType !== "meeting" && n.docType !== "expert" && n.docType !== "dd" && !MEETING_TITLE.test(n.title)) continue;
    const sameDay = n.date === event.dateStr;
    const text = n.title.normalize("NFKC").toLowerCase();
    const company = event.matchedCompany?.name.toLowerCase();
    const topic = words.some(word => word !== company && text.includes(word));
    if (!same && (!sameDay || !topic)) continue;
    if (!sameDay && !topic) continue;
    results.push({ path: n.path, score: (sameDay ? 4 : 0) + (same ? 2 : 0) + Number(topic),
      reason: [sameDay ? "同日" : "相邻日", same && "同项目", topic && "主题相近"].filter(Boolean).join(" · ") });
  }
  return results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, 4);
}

/** Decisions belong to one occurrence and one vault. Calendar itself is always read-only. */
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

  apply(events: CalendarEventItem[], engine: VaultIndexEngine): void {
    if (!events.length) return;
    this.updateTimes(events);
    let recent: NoteRecord[] | undefined;
    let claimed: Set<string> | undefined;
    for (const event of events) {
      if (event.isHoliday || event.allDay || event.archived) continue;
      const record = this.records[event.id];
      const source = this.candidates.get(event) ?? { key: event.matchedCompany?.key, work: event.isWorkMeeting };
      this.candidates.set(event, source);
      const note = record?.path ? engine.getNote(record.path) : undefined;
      const linked = note && availableMeetingNote(note) ? note : undefined;
      const binding = this.binding(event);
      const key = linked?.companyKey || binding?.key || (record?.path && record.key) || source.key;
      event.matchedCompany = key ? engine.getCompany(key) ?? null : null;
      event.isWorkMeeting = !!(source.work || binding || record?.path);
      if (record?.path && (linked || (!note && this.app.vault.getFileByPath(record.path)))) {
        event.review = { state: "linked", path: record.path, candidates: [] };
      } else if (!event.isPast || !event.isWorkMeeting) {
        event.review = null;
      } else if (record?.path === null) {
        event.review = { state: "skipped", candidates: [] };
      } else {
        if (!recent) {
          const cutoff = nextDay(event.dateStr, -1);
          recent = engine.getAllNotes().filter(n => n.hasExplicitDate && n.date >= cutoff && availableMeetingNote(n));
          claimed = new Set(this.paths.keys());
        }
        const candidates = suggestMinutes(event, recent, claimed!);
        event.review = { state: candidates.length ? "candidate" : "pending", candidates };
      }
    }
  }

  /** Only an explicit local link verifies an occurrence. A dated note has no time of day. */
  previousMinutes(event: CalendarEventItem, company: CompanyEntity, events: readonly CalendarEventItem[], now = Date.now()) {
    const occurrences = new Map<string, CalendarEventItem>();
    for (const item of events) {
      const path = item.review?.state === "linked" && item.review.path;
      if (path) occurrences.set(path, item);
    }
    const linked = new Map<string, { day: string; start?: number; end?: number }>();
    for (const decision of Object.values(this.records)) {
      if (decision.path) linked.set(decision.path, decision);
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

  decide(event: CalendarEventItem, path: string | null | undefined, engine: VaultIndexEngine): void {
    if (!event.review) throw new Error("该日程不需要归档。");
    const note = path ? engine.getNote(path) : undefined;
    if (path) {
      if (!note || !availableMeetingNote(note)) throw new Error("纪要不存在或仍在 Inbox，请选择已归档的笔记。");
      if (this.claimedElsewhere(event.id, path)) throw new Error("该笔记已关联另一场会议，请先解除原关联。");
    }
    this.link(event, path, note?.companyKey);
  }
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
export function chooseMeetingProject(host: HTMLElement, engine: VaultIndexEngine, choose: (key: string) => void) {
  const query = host.createEl("input", { cls: "cdh-text-input", type: "search", placeholder: "按项目名或别名查找",
    attr: { "aria-label": "查找项目" } });
  const list = host.createDiv({ cls: "cdh-meeting-results" });
  const render = () => {
    list.empty();
    const term = query.value.normalize("NFKC").trim().toLowerCase();
    if (!term) return;
    const matches = (s: string) => s.normalize("NFKC").toLowerCase().includes(term);
    for (const company of engine.getAllCompanies()) {
      if (!matches(company.name) && !matches(company.key) && !company.aliases.some(matches)) continue;
      const button = list.createEl("button", { cls: "cdh-meeting-choice", text: company.name });
      button.addEventListener("click", () => {
        if (engine.getCompany(company.key)?.name !== company.name) { render(); return; }
        choose(company.key);
      });
      if (list.childElementCount === 8) break;
    }
    if (!list.childElementCount) list.createDiv({ cls: "cdh-muted-text", text: "未找到项目，请尝试其他名称。" });
  };
  query.addEventListener("input", render);
  return query;
}

export class MeetingReviewModal extends Modal {
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private event: CalendarEventItem,
    private onFollowUp?: (key: string, event: CalendarEventItem) => void, private projectKey?: string) { super(plugin.app); }

  onOpen(): void {
    this.contentEl.addClass("cdh-intake-modal", "cdh-review-modal");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.render(false);
  }

  private render(confirmed: boolean): void {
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
    root.createDiv({ cls: "cdh-muted-text", text: [event.dateStr, event.startTime && `${event.startTime}–${event.endTime}`, reviewLabel(review.state)].filter(Boolean).join(" · ") });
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
      if (note && this.onFollowUp) {
        this.event = plugin.meetings.resolve(current.id, plugin.calendarData.events, plugin.engine) ?? current;
        this.render(true);
        return;
      }
      this.close();
      new Notice(note === null ? "本次会议已设为无需归档" : note ? "已关联纪要" : "已恢复待核对");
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
    if (review.state === "linked" || review.state === "skipped") {
      const linked = review.path && plugin.engine.getNote(review.path);
      const note = linked && availableMeetingNote(linked) ? linked : undefined;
      if (note) show(note, "已确认", true);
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
      footer.createEl("button", { text: review.state === "linked" ? "解除关联" : "恢复待归档", cls: "cdh-cc-btn cdh-reset-link" })
        .addEventListener("click", () => decide(undefined));
      footer.createEl("button", { text: "完成", cls: "cdh-ghost-btn" }).addEventListener("click", () => this.close());
      return;
    }
    const query = root.createEl("input", { type: "search", cls: "cdh-text-input", placeholder: "按标题、路径或项目找其他笔记", attr: { "aria-label": "选择要关联的笔记" } });
    root.insertBefore(query, list);
    const selected = this.projectKey ? plugin.engine.getCompany(this.projectKey) : undefined;
    if (selected && selected.key !== event.matchedCompany?.key) query.value = selected.name;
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
        for (const suggestion of review.candidates) {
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
    footer.createEl("button", { text: "无需归档", cls: "cdh-ghost-btn cdh-skip-meeting" }).addEventListener("click", () => decide(null));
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
  }
}
