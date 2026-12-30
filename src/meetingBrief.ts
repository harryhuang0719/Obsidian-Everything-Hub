import { Modal, TFile } from "obsidian";
import { kitSelections, ProjectKitModal } from "./projectKit";
import { canPreview } from "./filePreview";
import type { CalendarEventItem } from "./calendarService";
import type CdhDealHubPlugin from "./main";
import { availableMeetingNote, chooseMeetingProject, currentMeeting, meetingProject, MeetingReviewModal, pendingMeeting, renderDecidedIn, reviewLabel, vaultName } from "./meetingArchive";
import { watchMobileEditing } from "./mobileEditing";
import { draftProject } from "./projectNotes";
import type { AttachmentRecord, CompanyEntity, NoteRecord } from "./types";
import { localDay, renderBatch } from "./ui";
import { nameInFull } from "./minutesRules";
import { compareActions, dueLabel, type FollowUp } from "./workflow";
import { actionStateLabels } from "./dayPlan";
import { noteActions, searchVault } from "./navigation";

interface BriefActions {
  actionProject?: string;
  open(path: string, newTab: boolean): void;
  preview(path: string): void;
  project(key: string): void;
  openAction(key: string, id: string): void;
  followUp(key: string, event: CalendarEventItem): void;
  join(event: CalendarEventItem): void;
}

export function meetingPhase(event: CalendarEventItem, now = Date.now()): "before" | "during" | "after" {
  return now < event.startMs ? "before" : now < event.endMs ? "during" : "after";
}

/** An explicit occurrence wins even if the same minutes are later linked elsewhere. */
export function isMeetingAction(plugin: CdhDealHubPlugin, event: CalendarEventItem, key: string, action: FollowUp): boolean {
  const occurrence = plugin.work.plan.meeting(key, action.id);
  if (occurrence !== undefined) return occurrence === event.id || occurrence === event.legacyId ||
    (!!event.legacyId && plugin.meetings.sameOccurrence(event, occurrence));
  const review = event.review;
  if (review?.state !== "linked" || !review.path || !action.source) return false;
  const saved = plugin.work.locations.get(key, action);
  // A null local path means the original was removed, not that it can be reused.
  if ((saved ? saved.path : action.source.path) !== review.path) return false;
  const note = plugin.engine.getNote(review.path);
  return !!note && note.companyKey === key && availableMeetingNote(note);
}

type ProjectFile = NoteRecord | AttachmentRecord;

/** The index orders notes by document date, not modification time. Keep only the newest four. */
export function recentMeetingUpdates(company: CompanyEntity, exclude: ReadonlySet<string>, now = Date.now()): ProjectFile[] {
  const today = localDay(new Date(now));
  const updates: ProjectFile[] = [];
  for (const group of [company.notes, company.attachments]) {
    for (const file of group) {
      if (file.companyKey !== company.key || file.mtime > now || exclude.has(file.path) ||
          (updates.length === 4 && file.mtime <= updates[3].mtime)) continue;
      if ("title" in file ? !availableMeetingNote(file) || file.date > today :
          file.path.startsWith("1. Inbox/") || file.path.startsWith("Recording/")) continue;
      let i = updates.length;
      while (i && file.mtime > updates[i - 1].mtime) i--;
      updates.splice(i, 0, file);
      if (updates.length > 4) updates.pop();
    }
  }
  return updates;
}

export function openMeetingBrief(plugin: CdhDealHubPlugin, event: CalendarEventItem, actions: BriefActions): void {
  new MeetingBriefModal(plugin, event, actions).open();
}

class MeetingBriefModal extends Modal {
  private stopEditing?: () => void;
  private transition?: number;
  private choice?: string;
  private shownKey?: string;
  private readonly refreshKit = (key: string) => {
    if (this.shownKey !== key) return;
    const top = this.contentEl.scrollTop;
    this.render();
    this.contentEl.scrollTop = top;
  };

  constructor(private plugin: CdhDealHubPlugin, private event: CalendarEventItem, private actions: BriefActions) {
    super(plugin.app);
    this.choice = actions.actionProject;
  }

  onOpen(): void {
    this.setTitle("会议简报");
    this.contentEl.addClass("cdh-intake-modal", "cdh-meeting-brief");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.plugin.engine.on("kit-updated", this.refreshKit);
    this.render();
  }

  onClose(): void {
    this.plugin.engine.off("kit-updated", this.refreshKit);
    this.stopEditing?.();
    window.clearTimeout(this.transition);
    this.contentEl.empty();
  }

  private render(): void {
    window.clearTimeout(this.transition);
    const root = this.contentEl;
    const { plugin, actions } = this;
    const event = currentMeeting(plugin, this.event);
    root.empty();
    if (!event) {
      root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" }, text: "日程已变化，请从日程表重新打开。" });
      root.createEl("button", { cls: "cdh-cc-btn", text: "关闭" }).addEventListener("click", () => this.close());
      return;
    }
    const now = Date.now();
    const phase = meetingPhase(event, now);
    const review = phase === "after" || event.review?.state === "linked" ? event.review : null;
    const { company, source } = meetingProject(plugin.engine, event, this.choice);
    this.shownKey = company?.key;
    const linked = review?.state === "linked" && review.path ? plugin.engine.getNote(review.path) : undefined;
    const timing = event.archived ? "历史记录" : phase === "before" ? "会前" : phase === "during" ? "进行中" : "已结束";
    const endDay = localDay(new Date(event.endMs - (event.allDay ? 1 : 0)));
    const otherDay = event.dateStr !== endDay;
    const range = event.dateOnly ? event.dateStr : event.allDay ? `${event.dateStr}${otherDay ? ` 至 ${endDay}` : ""} · 全天` :
      `${event.dateStr} ${event.startTime}–${otherDay ? `${endDay} ` : ""}${event.endTime}`;
    root.createDiv({ cls: "cdh-block-title", text: event.summary });
    root.createDiv({ cls: "cdh-muted-text", text: [range, timing, review && reviewLabel(review)].filter(Boolean).join(" · ") });
    const place = [event.calendarName, event.location && !/:\/\//.test(event.location) ? event.location : ""].filter(Boolean).join(" · ");
    if (place) root.createDiv({ cls: "cdh-muted-text", text: place });
    const feedback = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const expected = { ...event };
    const latest = () => {
      const current = currentMeeting(plugin, expected);
      if (!current || phase !== meetingPhase(current) || current.review?.state !== review?.state ||
          current.review?.path !== review?.path || (linked && plugin.engine.getNote(linked.path)?.mtime !== linked.mtime) ||
          (company && plugin.engine.getCompany(company.key)?.name !== company.name)) {
        feedback.setText("日程、纪要或项目已变化，请重新打开简报。");
        feedback.scrollIntoView({ block: "nearest" });
        return;
      }
      return current;
    };
    if (phase !== "after") {
      const boundary = phase === "before" ? event.startMs : event.endMs;
      this.transition = window.setTimeout(() => this.render(), Math.min(boundary - now, 2_147_483_647));
    }
    const tools = root.createDiv({ cls: "cdh-meeting-controls" });
    const canJoin = phase !== "after" && !!event.meetingUrl;
    if (canJoin) {
      tools.createEl("button", { cls: "cdh-btn-primary cdh-meeting-join", text: "入会" }).addEventListener("click", () => {
        const current = latest();
        if (!current) return;
        if (current.meetingUrl !== event.meetingUrl) { feedback.setText("入会链接已变化，请重新打开简报。"); return; }
        actions.join(current);
      });
    }
    if (review) {
      const label = { pending: "核对纪要", candidate: "核对候选", linked: "管理关联", skipped: review.decidedIn ? "查看处理结果" : "恢复归档" }[review.state];
      tools.createEl("button", { text: label, cls: `${pendingMeeting(event) ? "cdh-btn-primary" : "cdh-cc-btn"} cdh-meeting-review` })
        .addEventListener("click", () => {
          const current = latest();
          if (!current) return;
          this.close();
          new MeetingReviewModal(plugin, current, actions.followUp, this.choice).open();
        });
    }
    if (!event.archived && review?.state !== "skipped") {
      const label = phase !== "after" ? "快速记录" : linked ? "补充纪要" : "上传纪要";
      tools.createEl("button", { text: label, cls: `${canJoin || review ? "cdh-cc-btn" : "cdh-btn-primary"} cdh-meeting-capture` })
        .addEventListener("click", () => {
          const current = latest();
          if (!current) return;
          this.close();
          plugin.openIntakeModal({ meetingId: current.id, company: company?.name, date: current.dateStr, titleHint: current.summary });
        });
    }
    const elsewhere = plugin.meetings.writtenElsewhere(event);
    renderDecidedIn(root, review ?? { decidedIn: elsewhere });
    if (linked && availableMeetingNote(linked)) {
      this.fileRow(root, linked, [`本次纪要 · 已${review?.decidedIn ? `在${vaultName(review.decidedIn.vault)}` : ""}确认`, linked.company].filter(Boolean).join(" · "), feedback);
    } else if (review?.state === "linked") {
      feedback.setText("纪要正在索引或已移除。若仍无法打开，请在「管理关联」中核对。");
    } else if (review?.state === "candidate" && this.choice === undefined) {
      root.createDiv({ cls: "cdh-muted-text", text: `有 ${review.candidates.length} 篇候选纪要，尚未确认关联。` });
    }

    const project = root.createDiv({ cls: "cdh-meeting-project" });
    const binding = plugin.meetings.binding(event), shared = binding ? undefined : plugin.meetings.sharedProject(event, plugin.engine);
    const choose = (key?: string) => {
      this.choice = key;
      this.render();
      this.contentEl.querySelector<HTMLElement>(key === "" ? ".cdh-meeting-project input" : ".cdh-meeting-project-link")?.focus({ preventScroll: true });
    };
    const save = (key: string | undefined, scope: "once" | "series") => {
      const item = latest();
      if (!item) return;
      try { plugin.meetings.assign(item, key, scope, plugin.engine); }
      catch (e) { feedback.setText((e as Error).message); return; }
      plugin.refreshMeetingLinks(true);
      this.event = item;
      choose();
    };
    const assignable = !event.allDay && !event.isHoliday && !event.archived;
    if (!company) {
      project.createDiv({ cls: "cdh-fb-title", text: this.choice === "" ? "选择项目" : binding ? "已关联的项目暂不可用" : "待关联项目" });
      if (assignable) {
        project.createDiv({ cls: "cdh-muted-text", text: "按名称或别名搜索。选中后可查看资料，确认后才记住归属。" });
        // Only a name to look for. The project is whatever the reader chooses or makes.
        const open = event.isWorkMeeting && review?.state !== "linked" && review?.state !== "skipped" && !elsewhere && !binding;
        const [name = ""] = this.choice === "" ? [] : plugin.meetings.strangers(event, plugin.engine, plugin.profile.members);
        chooseMeetingProject(project, plugin.engine, choose, open ? { name, full: nameInFull(event.summary, name),
          draft: name => draftProject(plugin.profile, name), run: name => {
            const current = latest();
            if (!current) return;
            this.close();
            plugin.startProject(name, { kind: "meeting", date: current.dateStr, meeting: current });
          } } : undefined);
        if (this.choice === "") project.createEl("button", { cls: "cdh-ghost-btn", text: "取消更换" }).addEventListener("click", () => choose());
        else if (binding) project.createEl("button", { cls: "cdh-ghost-btn", text: "移除失效关联" }).addEventListener("click", () => save(undefined, binding.scope));
      }
      const names = plugin.meetings.strangers(event, plugin.engine, plugin.profile.members);
      if (names.length) {
        const lookup = project.createDiv({ cls: "cdh-meeting-lookup" });
        lookup.createSpan({ cls: "cdh-muted-text", text: "在全库笔记里找" });
        for (const name of names) lookup.createEl("button", { cls: "cdh-cc-btn", text: name, attr: { title: `用 Obsidian 搜索「${name}」` } }).addEventListener("click", () => {
          this.close();
          searchVault(this.app, [name]);
        });
      }
    } else {
      const line = project.createDiv({ cls: "cdh-meeting-line" });
      line.createEl("button", { text: company.name, cls: "cdh-meeting-project-link", attr: { "aria-label": `打开项目：${company.name}` } })
        .addEventListener("click", () => {
          if (!latest()) return;
          this.close();
          actions.project(company.key);
        });
      const anchored = !!linked?.companyKey;
      if (assignable && !anchored) line.createEl("button", { cls: "cdh-ghost-btn cdh-change-meeting", text: "更换项目" }).addEventListener("click", () => choose(""));
      const held = binding ?? shared, fixed = !!held && plugin.engine.getCompany(held.key)?.key === company.key && !anchored;
      const reason = this.choice !== undefined ? source : event.archived ? "历史记录 · 不含原邀请或入会链接" : !fixed ? source :
        shared ? shared.chosen ? `沿用${vaultName(shared.vault)}里的选择` : `项目来自${vaultName(shared.vault)}里的纪要` : held.scope === "series" ? "已沿用系列项目" : "本次已确认项目";
      project.createDiv({ cls: "cdh-muted-text", text: reason });
      if (assignable && !anchored) {
        const controls = project.createDiv({ cls: "cdh-binding-options" });
        const bind = (label: string, scope: "once" | "series", reset = false) => {
          const el = controls.createEl("button", { cls: "cdh-link-btn cdh-bind-project", text: label,
            attr: { "data-binding": reset ? "reset" : scope } });
          el.addEventListener("click", () => save(reset ? undefined : company.key, scope));
        };
        if (!fixed) bind("确认本次关联", "once");
        if (event.seriesId && (!fixed || held.scope === "once")) bind("此系列沿用", "series");
        if (fixed && binding) bind(binding.scope === "series" ? "取消系列沿用" : "恢复自动匹配", binding.scope, true);
        if (!event.isWorkMeeting && plugin.feed.publishing) {
          project.createDiv({ cls: "cdh-muted-text", text: "确认后会作为工作会议，按当前日程权限发布。" });
        }
      }
      const quick = project.createDiv({ cls: "cdh-meeting-controls" });
      if (review?.state !== "linked" && review?.state !== "skipped" && !elsewhere && event.isWorkMeeting && company.key === event.matchedCompany?.key) {
        const minutes = quick.createEl("button", { cls: "cdh-cc-btn cdh-new-minutes", text: "新建并关联纪要", attr: { "aria-haspopup": "dialog" } });
        minutes.addEventListener("click", () => {
          const current = latest();
          if (!current) return;
          this.close();
          plugin.newProjectNote(company.key, { kind: "meeting", date: current.dateStr, meeting: current });
        });
      }
      if (phase === "after") {
        const follow = quick.createEl("button", { cls: `${pendingMeeting(event) ? "cdh-cc-btn" : "cdh-btn-primary"} cdh-meeting-follow`, text: "创建跟进" });
        follow.addEventListener("click", () => {
          const current = latest();
          if (!current) return;
          this.close();
          actions.followUp(company.key, current);
        });
      }
      this.renderActions(event, company.key, phase === "after", localDay(new Date(now)), item => {
        if (!latest()) return;
        if (!plugin.settings.followUps[company.key]?.includes(item)) {
          feedback.setText("行动已变化，请重新打开简报。");
          feedback.scrollIntoView({ block: "nearest" });
          return;
        }
        this.close();
        actions.openAction(company.key, item.id);
      });
      this.renderProject(event, company, feedback, now);
    }
    const footer = root.createDiv({ cls: "cdh-modal-footer" });
    footer.createEl("button", { cls: "cdh-ghost-btn", text: "关闭" }).addEventListener("click", () => this.close());
  }

  private renderActions(event: CalendarEventItem, key: string, after: boolean, today: string, open: (item: FollowUp) => void): void {
    const { plugin, contentEl: root } = this;
    const primary: FollowUp[] = [], other: FollowUp[] = [];
    let completed = 0;
    for (const item of plugin.settings.followUps[key] ?? []) {
      if (after ? isMeetingAction(plugin, event, key, item) :
          !item.completedAt && (plugin.work.plan.state(key, item.id) !== "doing" || isMeetingAction(plugin, event, key, item))) {
        primary.push(item);
        if (item.completedAt) completed++;
      } else if (!item.completedAt) other.push(item);
    }

    const list = (host: HTMLElement, items: FollowUp[]) => {
      renderBatch(host, items.sort(compareActions), 5, item => {
        const state = item.completedAt ? "done" : plugin.work.plan.state(key, item.id);
        const row = host.createEl("button", { cls: `cdh-meeting-action is-${state}` });
        row.createSpan({ cls: "cdh-meeting-state", text: state === "done" ? "已完成" : actionStateLabels[state] });
        row.createSpan({ cls: "cdh-meeting-action-text", text: item.text });
        const overdue = !item.completedAt && item.due && item.due < today;
        row.createSpan({ cls: `cdh-date-text${overdue ? " is-overdue" : ""}`,
          text: item.completedAt ? (item.due ? `原定 ${item.due}` : "未排期") : dueLabel(item.due, today) });
        row.addEventListener("click", () => open(item));
      });
    };
    const tasks = root.createDiv({ cls: "cdh-meeting-section cdh-meeting-actions" });
    tasks.createDiv({ cls: "cdh-fb-title", text: after ?
      `本次跟进 · ${primary.length - completed} 未完成 · ${completed} 已完成` : `会上确认 · ${primary.length}` });
    if (primary.length) list(tasks, primary);
    else tasks.createDiv({ cls: "cdh-muted-text", text: after ?
      "暂无本次跟进。点「创建跟进」记录下一步。" : "暂无待决策或等回复的行动。" });
    if (!other.length) return;
    const more = root.createEl("details", { cls: "cdh-meeting-other" });
    more.createEl("summary", { text: `项目其他未完成行动 · ${other.length}` });
    more.addEventListener("toggle", () => {
      if (more.open && more.childElementCount === 1) list(more, other);
    });
  }

  private renderProject(event: CalendarEventItem, company: CompanyEntity, feedback: HTMLElement, now: number): void {
    const { plugin, contentEl: root } = this;
    const { confirmed, inferred } = plugin.meetings.previousMinutes(event, company, plugin.calendarData.events, now);
    const exclude = new Set(event.review?.candidates.map(item => item.path));
    if (event.review?.path) exclude.add(event.review.path);
    const history = root.createDiv({ cls: "cdh-meeting-section" });
    history.createDiv({ cls: "cdh-fb-title", text: "往次纪要" });
    if (confirmed) {
      exclude.add(confirmed.note.path);
      this.fileRow(history, confirmed.note, `最近已确认关联 · ${confirmed.day}`, feedback);
    } else history.createDiv({ cls: "cdh-muted-text", text: "本机没有已确认关联的往次纪要。" });
    if (inferred) {
      exclude.add(inferred.path);
      this.fileRow(history, inferred, `仅供参考 · 同项目未确认 · ${inferred.date}`, feedback);
    }
    const selections = kitSelections(plugin, company.key);
    if (selections.length) {
      const kit = root.createDiv({ cls: "cdh-meeting-section cdh-brief-kit" });
      const head = kit.createDiv({ cls: "cdh-fb-head" });
      head.createSpan({ cls: "cdh-fb-title", text: "项目资料包" });
      head.createEl("button", { cls: "cdh-link-btn", text: "管理与对照" }).addEventListener("click", () => {
        new ProjectKitModal(plugin, company.key).open();
      });
      for (const { path } of selections) {
        if (exclude.has(path)) continue;
        const item = plugin.engine.getNote(path) ?? plugin.engine.getAttachment(path);
        if (!item) continue;
        exclude.add(path);
        this.fileRow(kit, item, "会前资料", feedback);
      }
      if (kit.childElementCount === 1) kit.createDiv({ cls: "cdh-muted-text", text: "资料已在纪要中列出。" });
    }
    const updates = root.createDiv({ cls: "cdh-meeting-section" });
    updates.createDiv({ cls: "cdh-fb-title", text: "项目最近更新" });
    const files = recentMeetingUpdates(company, exclude, now);
    if (!files.length) updates.createDiv({ cls: "cdh-muted-text", text: "暂无其他项目资料。" });
    for (const file of files) {
      const type = "ext" in file ? "附件" : "笔记";
      this.fileRow(updates, file, `${type} · ${localDay(new Date(file.mtime))} 修改`, feedback);
    }
    const memo = plugin.getCompanyMemo(company.key);
    if (memo) {
      const panel = root.createDiv({ cls: "cdh-meeting-section" });
      panel.createDiv({ cls: "cdh-fb-title", text: "项目备忘" });
      panel.createDiv({ cls: "cdh-meeting-memo", text: memo });
    }
  }

  private fileRow(host: HTMLElement, file: ProjectFile, detail: string, feedback: HTMLElement): void {
    const row = host.createDiv({ cls: "cdh-meeting-file" });
    const name = "title" in file ? file.title : file.name;
    const use = (preview: boolean, newTab = false) => {
      const found = this.app.vault.getAbstractFileByPath(file.path);
      if (!(found instanceof TFile) || found.stat.mtime !== file.mtime) {
        feedback.setText("文件已移动、删除或更新，请重新打开简报。");
        feedback.scrollIntoView({ block: "nearest" });
        return;
      }
      if (preview) this.actions.preview(file.path);
      else {
        this.close();
        this.actions.open(file.path, newTab);
      }
    };
    row.createEl("button", { cls: "cdh-meeting-file-link", text: name, attr: { title: file.path } })
      .addEventListener("click", e => use(false, e.ctrlKey || e.metaKey));
    row.createSpan({ cls: "cdh-muted-text", text: detail });
    if ("title" in file) noteActions(this.plugin, row, file.path, file.title, () => this.close());
    if (canPreview(file.path)) {
      row.createEl("button", { cls: "cdh-ghost-btn", text: "预览", attr: { "aria-label": `预览：${name}` } })
        .addEventListener("click", () => use(true));
    }
  }
}
