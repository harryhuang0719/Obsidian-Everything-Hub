import { Notice, setIcon } from "obsidian";
import { boardListData, liveBoardMeeting, SORT_LABELS, type Board, type BoardSort } from "./board";
import type { CalendarEventItem } from "./calendarService";
import { actionStateLabels } from "./dayPlan";
import type { DetailTab } from "./HubView";
import type CdhDealHubPlugin from "./main";
import { currentMeeting } from "./meetingArchive";
import { mobile, phone } from "./runtime";
import { getStageMeta, type CompanyEntity } from "./types";
import { localDay, renderBatch } from "./ui";
import { dueLabel } from "./workflow";

interface ListOptions {
  page: number;
  sort: BoardSort;
  compact: boolean;
  pageChanged(page: number): void;
  sortChanged(sort: BoardSort): void;
  open(key: string, tab?: DetailTab): void;
  stage(company: CompanyEntity, button: HTMLButtonElement): void;
  meeting(event: CalendarEventItem): void;
  action(key: string, id: string): void;
  more(company: CompanyEntity, button: HTMLButtonElement): void;
}

function headings(root: HTMLElement, options: ListOptions, calendar: boolean) {
  const head = root.createDiv({ cls: "cdh-list-head", attr: { role: "group", "aria-label": "项目排序，置顶优先" } });
  const column = (text: string, sort: BoardSort) => {
    const active = options.sort === sort;
    const next = active ? sort === "recent" ? "oldest" : "recent" : sort;
    const label = `${text}，${active ? `当前：${SORT_LABELS[sort]}，` : ""}切换为${SORT_LABELS[next]}`;
    const button = head.createEl("button", { cls: `cdh-link-btn cdh-list-sort${active ? " is-active" : ""}`,
      text, attr: { "data-sort": sort, "aria-pressed": String(active), "aria-label": label, title: label } });
    if (active) setIcon(button.createSpan({ cls: "cdh-xs-svg" }), sort === "recent" || sort === "notes" ? "arrow-down" : "arrow-up");
    button.addEventListener("click", () => options.sortChanged(next));
  };
  column("项目", "name");
  head.createSpan({ text: "阶段" });
  column("下一步", "due");
  if (calendar) column("下次会议", "meeting");
  column("材料", "notes");
  column("更新", options.sort === "oldest" ? "oldest" : "recent");
}

/** Render one page of the filtered board. Each control owns one target; rows aren't links. */
export function renderBoardList(host: HTMLElement, plugin: CdhDealHubPlugin, board: Board, options: ListOptions): void {
  if (!board.count) {
    host.createDiv({ cls: "cdh-empty", text: "这个阶段还没有项目。切换阶段或调整筛选后再试。" });
    return;
  }
  const { items, meetings } = boardListData(plugin, board, options.sort);
  const mode = plugin.getVaultMode(), today = localDay();
  const root = host.createDiv({ cls: "cdh-board-list" });
  root.toggleClass("is-compact", options.compact);
  root.toggleClass("has-calendar", !!meetings);
  if (!meetings && options.sort === "meeting") {
    root.createDiv({ cls: "cdh-muted-text", text: "日程暂不可用，按最近更新排列。", attr: { role: "status" } });
  }
  headings(root, options, !!meetings);
  const size = phone ? 10 : mobile ? 16 : 24;
  const page = Math.max(1, Math.min(options.page, Math.ceil(items.length / size)));
  if (page !== options.page) options.pageChanged(page);
  renderBatch(root, items, size, company => {
    const { key, name, sector, latestDate } = company;
    const pinned = board.pinned?.has(key);
    const row = root.createDiv({ cls: `cdh-list-row${pinned ? " is-pinned" : ""}`,
      attr: { "data-company-key": key, role: "group", "aria-label": name } });
    const project = row.createEl("button", { cls: "cdh-link-btn cdh-list-name", attr: {
      title: name, "aria-label": `${pinned ? "已置顶，" : ""}打开项目：${name}，${sector}`, "aria-keyshortcuts": "ArrowUp ArrowDown",
    } });
    const title = project.createSpan({ cls: "cdh-list-title" });
    if (pinned) setIcon(title.createSpan({ cls: "cdh-xxs-svg" }), "star");
    title.appendText(name);
    project.createSpan({ cls: "cdh-list-meta", text: sector });
    const stage = plugin.getEffectiveStage(company);
    const meta = getStageMeta(mode, stage);
    const change = row.createEl("button", { cls: "cdh-cc-btn cdh-list-stage", text: meta.shortLabel, attr: {
      "data-stage": stage, "aria-label": `调整${name}的阶段，当前：${meta.label}`, title: meta.label, "aria-haspopup": "menu",
    } });
    setIcon(change.createSpan({ cls: "cdh-xxs-svg" }), "chevron-down");

    const first = board.selectedActions?.get(key) ?? plugin.settings.followUps[key]?.[0];
    const action = first && !first.completedAt ? first : undefined;
    const next = row.createEl("button", { cls: "cdh-link-btn cdh-list-action" });
    if (action) {
      const state = plugin.work.plan.state(key, action.id);
      const time = plugin.work.plan.time(key, action);
      const when = `${dueLabel(action.due, today)}${time ? ` ${time}` : ""} · ${actionStateLabels[state]}`;
      next.addClass(`is-${state}`);
      if (action.due && action.due < today) next.addClass("is-overdue");
      next.title = action.text;
      next.setAttribute("aria-label", `${name}的行动：${action.text}，${when}`);
      next.createSpan({ cls: "cdh-list-title", text: action.text });
      next.createSpan({ cls: "cdh-list-meta", text: when });
    } else {
      next.addClass("is-empty");
      next.setText("安排下一步");
      next.setAttribute("aria-label", `打开${name}，安排下一步`);
    }

    const event = meetings?.get(key);
    const now = Date.now();
    let brief: HTMLButtonElement | undefined;
    if (event && plugin.feed.available && !plugin.calendarData.error && liveBoardMeeting(event, now) && event.matchedCompany?.key === key) {
      const date = event.dateStr === today ? "今天" : event.dateStr.slice(5);
      const when = event.startMs <= now ? `进行中 · 至 ${event.endTime}` : `${date} ${event.startTime}`;
      brief = row.createEl("button", { cls: "cdh-link-btn cdh-list-meeting", attr: {
        title: event.summary, "aria-label": `打开${name}的会议简报：${event.summary}，${when}`,
      } });
      brief.createSpan({ cls: "cdh-list-title", text: when });
      brief.createSpan({ cls: "cdh-list-meta", text: event.summary });
    } else if (meetings) row.createSpan({ cls: "cdh-list-meeting is-empty", text: "—" });

    const library = row.createDiv({ cls: "cdh-list-library" });
    const materials = library.createEl("button", { cls: "cdh-link-btn cdh-list-materials", attr: {
      "aria-label": `${name}的材料：${company.noteCount} 篇笔记，${company.attachmentCount} 个附件`,
    } });
    materials.createSpan({ text: `${company.noteCount} 篇` });
    if (company.attachmentCount) materials.createSpan({ cls: "cdh-list-meta", text: `${company.attachmentCount} 附件` });
    const later = board.scope === "later" || !plugin.activity.changes.has(key);
    const unread = (later ? plugin.activity.later : plugin.activity.changes).get(key)?.length;
    const label = later ? "稍后" : "未读";
    const updates = unread ? library.createEl("button", { cls: "cdh-link-btn cdh-list-updates", text: `${unread} ${label}`,
      attr: { "aria-label": `${name}：${unread} 条${label}动态` } }) : undefined;
    const date = latestDate === today ? "今天" : latestDate.slice(0, 4) === today.slice(0, 4) ? latestDate.slice(5) : latestDate;
    row.createSpan({ cls: "cdh-list-updated", text: date, attr: { title: latestDate, "aria-label": `最近更新：${latestDate}` } });
    const more = row.createEl("button", { cls: "cdh-ghost-btn cdh-list-more", attr: { "aria-label": `${name}的更多操作`, "aria-haspopup": "menu" } });
    setIcon(more, "ellipsis");

    // The page can outlive an index refresh, a shared action edit or a calendar replacement.
    row.addEventListener("click", e => {
      const button = (e.target as Element).closest("button");
      if (!button) return;
      const current = plugin.engine.getCompany(key);
      if (!current) { new Notice("项目已变化，请刷新看板后再试。"); return; }
      if (button === project) options.open(key);
      else if (button === change) options.stage(current, change);
      else if (button === more) options.more(current, more);
      else if (button === materials) options.open(key, "materials");
      else if (button === updates) options.open(key, "updates");
      else if (button === next) {
        if (!action) options.open(key);
        else if (Object.hasOwn(plugin.settings.followUps, key) &&
            plugin.settings.followUps[key].some(a => a.id === action.id && !a.completedAt)) options.action(key, action.id);
        else new Notice("行动已完成或移除，请重新选择。");
      } else if (button === brief && event) {
        const now = Date.now();
        const live = plugin.feed.available && !plugin.calendarData.error && liveBoardMeeting(event, now) && currentMeeting(plugin, event);
        if (live && live.matchedCompany?.key === key && liveBoardMeeting(live, now)) options.meeting(live);
        else new Notice("日程已变化，请刷新后重新选择会议。");
      }
    });
  }, options.pageChanged, page);
}
