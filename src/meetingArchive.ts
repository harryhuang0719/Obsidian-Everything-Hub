import { App, Modal, Notice, TFile, setIcon } from "obsidian";
import type { CalendarEventItem } from "./calendarService";
import type CdhDealHubPlugin from "./main";
import type { VaultIndexEngine } from "./indexEngine";
import type { NoteRecord } from "./types";
import { localDay } from "./ui";
import { watchMobileEditing } from "./mobileEditing";
import { nextDay } from "./workflow";

interface Suggestion { path: string; reason: string; score: number }
export interface MeetingReview {
  state: "pending" | "candidate" | "linked" | "skipped";
  path?: string;
  candidates: Suggestion[];
}
interface Decision { day: string; path: string | null }
const STORAGE = "cdh-deal-hub:meeting-links:v1";
const MEETING_TITLE = /纪要|路演|交流|会议|访谈|拜访|复盘|meeting|minutes|interview|\bcall\b/i;

export function pendingMeeting(event: CalendarEventItem): boolean {
  return event.review?.state === "pending" || event.review?.state === "candidate";
}

export function reviewLabel(state: MeetingReview["state"]): string {
  return { pending: "待归档", candidate: "待核对", linked: "已关联", skipped: "无需归档" }[state];
}

function available(note: NoteRecord): boolean {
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
    if (!available(n) || claimed.has(n.path) || !n.hasExplicitDate || n.date < before || n.date > after) continue;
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
export class MeetingArchive {
  private decisions: Record<string, Decision>;
  constructor(private app: App) {
    this.decisions = app.loadLocalStorage?.(STORAGE) ?? {};
  }

  apply(events: CalendarEventItem[], engine: VaultIndexEngine): void {
    const claimed = new Set<string>();
    for (const record of Object.values(this.decisions)) if (record.path) claimed.add(record.path);
    const first = events.find(e => e.review);
    if (!first) return;
    const cutoff = nextDay(first.dateStr, -1);
    const recent = engine.getAllNotes().filter(n => n.hasExplicitDate && n.date >= cutoff && available(n));
    for (const event of events) {
      if (!event.review) continue;
      const record = this.decisions[event.id];
      if (record?.path === null) {
        event.review = { state: "skipped", candidates: [] };
        continue;
      }
      const linked = record?.path ? engine.getNote(record.path) : null;
      if (linked && available(linked)) {
        event.review = { state: "linked", path: linked.path, candidates: [] };
        continue;
      }
      const candidates = suggestMinutes(event, recent, claimed);
      event.review = { state: candidates.length ? "candidate" : "pending", candidates };
    }
  }

  claimedElsewhere(id: string, path: string): boolean {
    return Object.keys(this.decisions).some(k => k !== id && this.decisions[k].path === path);
  }

  decide(event: CalendarEventItem, path: string | null | undefined, engine: VaultIndexEngine): void {
    if (!event.review) throw new Error("该日程不需要归档。");
    if (path) {
      const note = engine.getNote(path);
      if (!note || !available(note)) throw new Error("纪要不存在或仍在 Inbox，请选择已归档的笔记。");
      if (this.claimedElsewhere(event.id, path)) throw new Error("该笔记已关联另一场会议，请先解除原关联。");
    }
    const changes = { ...this.decisions };
    if (path === undefined) delete changes[event.id];
    else changes[event.id] = { day: event.dateStr, path };
    const cutoff = nextDay(localDay(), -90);
    for (const [id, entry] of Object.entries(changes)) if (entry.day < cutoff) delete changes[id];
    this.app.saveLocalStorage(STORAGE, changes);
    this.decisions = changes;
  }

  movePath(oldPath: string, path?: string): boolean {
    for (const [id, record] of Object.entries(this.decisions)) {
      if (record.path !== oldPath) continue;
      if (path) record.path = path;
      else delete this.decisions[id];
      try { this.app.saveLocalStorage(STORAGE, this.decisions); }
      catch { new Notice("未能保存会议关联路径，请重新核对。"); }
      return true;
    }
    return false;
  }
}

export class MeetingReviewModal extends Modal {
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private event: CalendarEventItem) { super(plugin.app); }

  onOpen(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("cdh-intake-modal", "cdh-review-modal");
    const { event, plugin } = this;
    const review = event.review!;
    this.setTitle("核对会议纪要");
    root.createDiv({ cls: "cdh-fb-title", text: event.summary });
    root.createDiv({ cls: "cdh-muted-text", text: `${event.dateStr} · ${event.startTime}–${event.endTime} · ${reviewLabel(review.state)}` });
    const feedback = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const decide = (path: string | null | undefined) => {
      const current = plugin.calendarData.events.find(e => e.id === event.id);
      if (!current?.review) { feedback.setText("日程已变化，请重新打开核对。"); return; }
      try { plugin.meetings.decide(current, path, plugin.engine); }
      catch (error) { feedback.setText(error instanceof Error ? error.message : "未能保存，请检查本机存储空间。"); return; }
      this.close();
      plugin.refreshMeetingLinks(true);
      new Notice(path === null ? "本次会议已设为无需归档" : path ? "已关联纪要" : "已恢复待核对");
    };
    const list = root.createDiv({ cls: "cdh-review-list" });
    const show = (note: NoteRecord, reason: string, linked = false) => {
      const row = list.createDiv({ cls: "cdh-review-row" });
      const left = row.createDiv({ cls: "cdh-fr-info" });
      const open = left.createEl("button", { text: note.title, cls: "cdh-task-name", attr: { title: note.path } });
      open.addEventListener("click", async () => {
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (!(file instanceof TFile)) { feedback.setText("未找到这篇笔记。"); return; }
        await this.app.workspace.getLeaf("tab").openFile(file);
        this.close();
      });
      left.createSpan({ text: [note.date, note.member, reason].filter(Boolean).join(" · "), cls: "cdh-muted-text" });
      if (!linked) row.createEl("button", { text: "确认关联", cls: "cdh-cc-btn cdh-confirm-link" }).addEventListener("click", () => decide(note.path));
    };
    if (review.state === "linked" || review.state === "skipped") {
      const note = review.path && plugin.engine.getNote(review.path);
      if (note) show(note, "已确认", true);
      root.createEl("button", { text: review.state === "linked" ? "解除关联" : "恢复待归档", cls: "cdh-cc-btn cdh-reset-link" })
        .addEventListener("click", () => decide(undefined));
      return;
    }
    const query = root.createEl("input", { type: "search", cls: "cdh-text-input", placeholder: "按标题、路径或项目找其他笔记", attr: { "aria-label": "选择要关联的笔记" } });
    root.insertBefore(query, list);
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const render = () => {
      list.empty();
      const term = query.value.trim().toLowerCase();
      if (term) {
        let count = 0;
        for (const note of plugin.engine.getAllNotes()) {
          if (!available(note) || !`${note.title} ${note.company} ${note.path}`.toLowerCase().includes(term)) continue;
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
    footer.createEl("button", { text: "无需归档", cls: "cdh-ghost-btn cdh-skip-meeting" }).addEventListener("click", () => decide(null));
    const upload = footer.createEl("button", { cls: "cdh-btn-primary" });
    setIcon(upload.createSpan({ cls: "cdh-xs-svg" }), "upload-cloud");
    upload.createSpan({ text: "上传新纪要" });
    upload.addEventListener("click", () => {
      this.close();
      plugin.openIntakeModal({ company: event.matchedCompany?.name, date: event.dateStr, titleHint: event.summary });
    });
  }

  onClose(): void {
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
