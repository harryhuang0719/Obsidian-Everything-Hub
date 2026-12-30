import { FileView, ItemView, Menu, Notice, OpenViewState, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { Board, BoardScope, BoardSort, SCOPE_LABELS, SORT_LABELS, buildBoard, clearFilters, hasCriteria, quietProjects, followUpDays } from "./board";
import { IntakeForm } from "./IntakeModal";
import { FollowUpView } from "./FollowUpView";
import { clearingCount, collectClearing, handOver } from "./clearing";
import { CopyChoice } from "./otherVaults";
import { ActivityFeed } from "./ActivityFeed";
import { eigenHeadline, eigenUpdates } from "./eigen";
import { MeetingReviewModal, currentMeeting, owedMeeting, reviewLabel } from "./meetingArchive";
import type { BoardPosition, BoardPreset, MobilePlace, SearchScope } from "./workspaceMemory";
import { renderBoardList } from "./portfolioList";
import { openingAt } from "./textSearch";
import { kitToggle, renderKitStrip, syncKitButton } from "./projectKit";
import { renderAgendaWeek } from "./weekAgenda";
import { addSavedSearches, PersonSources, renderCombined, SEARCH_LABELS } from "./searchResults";
import type { WorkHit } from "./workSearch";
import { TodayLayoutModal, WorkspaceTools } from "./workspaceTools";
import { focusMeeting, projectRadar, renderWeek, todayQueue, type ReviewPeriod, type ActionFilter, type TodayQueue } from "./workday";
import { actionStateLabels } from "./dayPlan";
import { dailyEigenTopics, locateEigenTopic, renderEigenDesk, renderEigenDigest } from "./EigenDesk";
import { openMeetingBrief } from "./meetingBrief";
import { CalendarAccess, calendarSource } from "./calendarAccess";
import { type AgendaScope, missingProject } from "./calendarDay";
import { renderCalendarDay } from "./agenda";
import { renderProjectTrail } from "./projectTrail";
import { ProjectDesk } from "./projectDesk";
import { ProjectSwitcher } from "./QuickModal";
import { canPreview, openFilePreview } from "./filePreview";
import { HubNavigator, addContextMenu, noteActions, sceneKind, sceneTitle, searchVault } from "./navigation";
import { linkedFile } from "./previewLinks";
import type { WorkScene } from "./workScenes";
import { openActionSource } from "./actionSource";
import { LaneLayout } from "./laneLayout";
import { renderSameNames } from "./sameCompany";
import { changeSummary, dueLabel, type FollowUp } from "./workflow";
import { actionable, formatFileSize, holdsNote, ListPages, localDay, projectHeading, renderBatch } from "./ui";
import { watchMobileEditing } from "./mobileEditing";
import { CalendarEventItem } from "./calendarService";
import { macCalendar, mobile, phone, modKey, shortcut } from "./runtime";
import { safeMeetingUrl } from "./calendarSnapshot";
import {
  buildCompanyBriefPrompt,
  buildMeetingPrepPrompt,
  openClaudianSidebar,
  sendPromptToAssistant,
} from "./claudianBridge";
import { placeOf, twinLabel } from "./inboxQueue";
import { VaultIndexEngine, type PendingInboxItem } from "./indexEngine";
import type CdhDealHubPlugin from "./main";
import type { ActionBatch } from "./main";
import {
  BUCKET_META,
  BoardStage,
  BucketId,
  CANONICAL_SECTORS,
  CompanyEntity,
  DOC_TYPE_LABELS,
  DocTypeCategory,
  GENERAL_SECTORS,

  MemberId,
  SPACE_LIST,
  SPACE_META,
  SearchFilter,
  SearchCompanyHit,
  SearchNoteHit,
  SpaceId,
  getBoardStageOrder,
  getStageMeta,
} from "./types";

export const VIEW_TYPE_HUB = "cdh-deal-hub-view";

export type TabId = "today" | "board" | "agenda" | "search" | "team" | "archive";
type BoardSubMode = BoardPreset["mode"];
export type DetailTab = "notes" | "files" | "updates" | "review" | "timeline" | "materials";
type ProjectLocation = NonNullable<MobilePlace["sheet"]> & {
  query: string;
  page: number;
  facet?: string;
  meetingsOpen: boolean;
};
type ArchiveFeedFilter = "all" | "owner" | "attachments" | "review" | "eigen" | "quant" | "deals";

const INITIAL_SEARCH: SearchFilter = {
  query: "", bucket: "all", member: "all", space: "all", sector: "all", subsector: "all",
  docType: "all", days: 0, onlyNeedsReview: false, groupByCompany: true,
};

interface ActionToastState {
  companyKey: string;
  companyName: string;
  targetStage: BoardStage;
  prevStage: BoardStage;
  hadOverride: boolean;
  movableCount: number;
}

function addSvgIcon(parent: HTMLElement, iconName: string, cls = "cdh-svg"): HTMLElement {
  const span = parent.createSpan({ cls });
  setIcon(span, iconName);
  return span;
}

function highlightText(container: HTMLElement, text: string, query: string): void {
  container.empty();
  if (!query.trim()) {
    container.setText(text);
    return;
  }
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) {
    container.setText(text);
    return;
  }
  const re = new RegExp(`(${terms.join("|")})`, "gi");
  const parts = text.split(re);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      container.createEl("mark", { text: part, cls: "cdh-mark" });
    } else {
      container.appendText(part);
    }
  }
}

function formatTimeAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`;
  const days = Math.floor(diff / 86400_000);
  if (days < 30) return `${days}天前`;
  return new Date(ms).toISOString().slice(0, 10);
}

function memberInitial(m: MemberId): string {
  if (m === "Team") return "组";
  return m.charAt(0).toUpperCase();
}

function isoDateOffset(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return localDay(d);
}

function formatWeekdayShort(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00`);
  return ["日", "一", "二", "三", "四", "五", "六"][d.getDay()] || "";
}

function formatWeekdayLabel(dateStr: string): string {
  const today = isoDateOffset(0);
  const tomorrow = isoDateOffset(1);
  const yesterday = isoDateOffset(-1);
  const wk = `周${formatWeekdayShort(dateStr)}`;
  if (dateStr === today) return `今天 · ${dateStr.slice(5)} ${wk}`;
  if (dateStr === tomorrow) return `明天 · ${dateStr.slice(5)} ${wk}`;
  if (dateStr === yesterday) return `昨天 · ${dateStr.slice(5)} ${wk}`;
  return `${dateStr.slice(5)} ${wk}`;
}

function formatRelativeDay(ev: CalendarEventItem): string {
  const today = isoDateOffset(0);
  const tomorrow = isoDateOffset(1);
  const yesterday = isoDateOffset(-1);
  if (ev.dateStr === today) {
    const now = Date.now();
    if (!ev.allDay && now >= ev.startMs && now <= ev.endMs) return "进行中";
    if (!ev.allDay && ev.startMs > now) {
      const mins = Math.round((ev.startMs - now) / 60000);
      if (mins < 60) return `${mins}分钟后`;
      const hrs = Math.round(mins / 60);
      if (hrs <= 12) return `${hrs}小时后`;
    }
    return "今天";
  }
  if (ev.dateStr === tomorrow) return "明天";
  if (ev.dateStr === yesterday) return "昨天";
  const diffDays = Math.round(
    (Date.parse(`${ev.dateStr}T00:00:00`) - Date.parse(`${today}T00:00:00`)) / 86400_000
  );
  if (diffDays > 1) return `${diffDays}天后`;
  if (diffDays < -1) return `${Math.abs(diffDays)}天前`;
  return ev.dateStr.slice(5);
}

function detectPlatformOrLocation(ev: CalendarEventItem): { label: string; isOnline: boolean } | null {
  const hay = `${ev.meetingUrl} ${ev.location}`.toLowerCase();
  if (hay.includes("meeting.tencent.com")) return { label: "腾讯会议", isOnline: true };
  if (hay.includes("teams.microsoft.com") || hay.includes("microsoft teams"))
    return { label: "Teams", isOnline: true };
  if (hay.includes("zoom.us")) return { label: "Zoom", isOnline: true };
  if (hay.includes("feishu.cn") || hay.includes("larksuite.com"))
    return { label: "飞书会议", isOnline: true };
  if (ev.meetingUrl) return { label: "线上会议", isOnline: true };
  if (ev.location) {
    const clean = ev.location.replace(/\s+/g, " ").trim();
    return { label: clean.length > 18 ? clean.slice(0, 18) + "…" : clean, isOnline: false };
  }
  return null;
}

function renderWeeklyBarsSvg(parent: HTMLElement, weeklyCounts: number[]): void {
  const maxVal = Math.max(1, ...weeklyCounts);
  const w = 78;
  const h = 20;
  const barW = 4.5;
  const gap = 2;

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));
  svg.classList.add("cdh-sparkline");

  weeklyCounts.forEach((cnt, idx) => {
    const barH = cnt === 0 ? 2 : Math.max(4, Math.round((cnt / maxVal) * (h - 2)));
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", String(idx * (barW + gap)));
    rect.setAttribute("y", String(h - barH));
    rect.setAttribute("width", String(barW));
    rect.setAttribute("height", String(barH));
    rect.setAttribute("rx", "2");
    rect.classList.add("cdh-spark-bar");
    if (cnt === 0) rect.classList.add("is-zero");
    else if (idx >= weeklyCounts.length - 4) rect.classList.add("is-recent");
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = `${12 - idx}周前：${cnt} 篇`;
    rect.appendChild(title);
    svg.appendChild(rect);
  });

  parent.appendChild(svg);
}

export class DealHubView extends ItemView {
  private plugin: CdhDealHubPlugin;
  private engine: VaultIndexEngine;

  private activeTab: TabId = "board";
  private boardSubMode: BoardSubMode = "kanban";
  private listPage = 1;
  private teamDays = 30;
  private archiveFeedFilter: ArchiveFeedFilter = "all";
  private selectedCompanyKey: string | null = null;
  private desk?: ProjectDesk;
  private boardFilters = clearFilters();
  private boardSort: BoardSort = "recent";
  private compact = false;
  private calendarStripCollapsed = false;
  private todayCalendarCollapsed = false;
  private laneLimits = new Map<BoardStage, number>();
  private laneLayout!: LaneLayout;
  private boardDay = "";
  private memoDrafts = new Map<string, string>();
  private memoBases = new Map<string, string>();
  private phoneLane?: BoardStage;
  private stackedBoard = phone;
  private deferredBoardWidth?: number;
  private stageTops: Partial<Record<BoardStage, number>> = {};
  private beforeStack?: BoardPosition;
  private fileButton?: HTMLButtonElement;
  private archiveSection: "capture" | "queue" | "history" = "capture";
  private phoneSpace: SpaceId | "CodingDaily" = "Eigen";
  private feedExpanded = false;
  private spaceActivity = false;
  private weekOpen = false;
  private reviewPeriod: ReviewPeriod = "week";
  private split = false;
  private behindDirty = false;
  private beforeSplit?: BoardPosition;
  private deskFilters = { direction: 0, status: 0, query: "", page: 1 };
  private resumeTopic?: Extract<WorkScene, { kind: "eigen" }>;
  private panelObserver?: ResizeObserver;
  private refreshLibrary?: () => void;
  private changedCompanies?: Set<string>;
  private retainedCards?: Map<string, HTMLElement>;
  private pendingPaint = false;
  private lastScroll = 0;
  private stopEditing?: () => void;
  private detailTimer?: number;
  private returnFocus: HTMLElement | null = null;
  private drawerHistory: ProjectLocation[] = [];
  private detailPage = 1;
  private detailFacet?: string;
  private meetingsOpen = false;
  private detailTab: DetailTab = "notes";
  private detailQuery = "";
  private actions: FollowUpView;
  private activityFeed: ActivityFeed;
  private boardFocus = false;
  private eigenRecent = false;
  private pendingBoardRestore = false;
  private searchScope: SearchScope = "all";
  private searchPage = 1;
  private searchTop = 0;
  private pendingPlace?: MobilePlace;
  private lastBodyTop = 0;
  private lastSheetTop = 0;
  private positionTimer?: number;
  private tabTops = new Map<TabId, number>();
  private readonly pages = new ListPages();
  private pane?: { leaf: WeakRef<WorkspaceLeaf>; parent: WorkspaceLeaf["parent"]; file: TFile };
  private opening?: { file: TFile; done: Promise<boolean> };
  private agendaScope: AgendaScope = "all";
  private agendaFocus?: string;
  private inboxQuery = "";
  private archiveDays = 30;
  private filtersExpanded = false;
  private searchBodyEnabled = true;
  private railObserver?: ResizeObserver;
  private railStyles?: MutationObserver;
  private snippets?: IntersectionObserver;
  private archiveForms = new Map<string, IntakeForm>();
  private renderedTab?: TabId;
  private viewMode?: string;
  private refreshResults?: () => void;
  private searchTimer: number | null = null;
  private boardTimer: number | null = null;

  private heatmapSelectedSector: string | null = null;
  private heatmapSelectedSubsector = "all";
  private agendaSelectedDate: string | null = null;
  private draggedCompanyKey: string | null = null;
  private draggedFrom?: BoardStage;
  private cancelTouchMove?: () => void;

  private toastTimer: number | null = null;

  private filter: SearchFilter = { ...INITIAL_SEARCH };

  private rootEl!: HTMLElement;
  private statusBadgeEl!: HTMLElement;
  private clearingEl!: HTMLButtonElement;
  private countTimer?: number;
  private bodyEl!: HTMLElement;
  private backdropEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private searchInputEl: HTMLInputElement | null = null;
  private renderTimer: number | null = null;

  private readonly copies: CopyChoice;

  constructor(leaf: WorkspaceLeaf, plugin: CdhDealHubPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.engine = plugin.engine;
    this.copies = new CopyChoice(plugin);
    this.actions = new FollowUpView(plugin, this.pages, (key, updates) => this.openCompanyDrawer(key, updates ? "updates" : "notes"),
      filter => this.openAgenda("actions", null, filter), (key, id) => this.openAction(key, id),
      path => void this.openNoteFile(path, !mobile), (event, key) => this.showBrief(event, key), (key, batch) => this.showActionToast(key, batch));
    this.activityFeed = new ActivityFeed(plugin, this.pages, key => this.openCompanyDrawer(key),
      (path, newTab) => this.openNoteFile(path, newTab), (key, item) => {
        const started = this.actions.start(key, { path: item.path, label: item.label, mtime: item.mtime });
        this.openCompanyDrawer(key);
        const input = this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text");
        input?.focus();
        if (started) input?.select();
      });
  }

  getViewType(): string {
    return VIEW_TYPE_HUB;
  }

  getDisplayText(): string {
    return this.plugin.getVaultMode() === "general" ? "Everything Hub" : "CDH Deal Hub";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("cdh-hub-container");
    container.toggleClass("cdh-mobile", mobile);
    container.toggleClass("cdh-phone", phone);
    container.toggleClass("cdh-dense", this.plugin.mobileHome?.dense === true);
    this.rootEl = container;
    this.setBoardWidth(mobile && !phone ? container.clientWidth : 0);
    const pref = this.app.loadLocalStorage?.("cdh-deal-hub:display");
    this.compact = pref?.compact === true;
    this.calendarStripCollapsed = pref?.calendarCollapsed ?? phone;
    if (Object.hasOwn(SORT_LABELS, pref?.sort)) this.boardSort = pref.sort;
    this.registerDomEvent(container, "keydown", (event) => this.onHubKey(event));
    this.registerDomEvent(container.ownerDocument, "keydown", event => {
      // Clicking blank canvas leaves focus on the host document, not inside this view.
      if (event.target === container.ownerDocument.body && this.app.workspace.activeLeaf === this.leaf &&
          !container.ownerDocument.querySelector(".modal-container, .menu") && (event.key === "/" || event.key === "Escape")) {
        this.onHubKey(event);
      }
    });
    this.restoreWorkspace();
    this.buildShell();
    this.renderBody();
    if (!phone) {
      this.panelObserver = new ResizeObserver(([entry]) => {
        if (!entry.contentRect.width) return;
        this.fitMobileBoard(entry.contentRect.width);
        if (!this.selectedCompanyKey) return;
        const split = this.split;
        this.syncDrawerMode();
        if (split !== this.split) {
          this.refreshFileShortcut();
          if (!this.split && !this.drawerEl.contains(container.ownerDocument.activeElement)) {
            this.drawerEl.querySelector<HTMLElement>(".cdh-drawer-close")?.focus({ preventScroll: true });
          }
          if (this.split && (this.behindDirty || this.pendingPaint)) this.scheduleRender();
        }
      });
      if (mobile) this.panelObserver.observe(container);
    }
    if (mobile) this.registerDomEvent(container.ownerDocument.defaultView!, "blur", () => this.cancelTouchMove?.());
    const resume = () => { if (this.pendingPaint) this.scheduleRender(); };
    this.registerDomEvent(container.ownerDocument, "visibilitychange", resume);
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      if (leaf === this.leaf) { resume(); if (mobile && !this.desk) this.refreshRecents(); }
    }));
    this.registerDomEvent(container, "focusout", resume);
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (this.desk && file?.extension === "md" && this.app.workspace.activeLeaf?.getRoot() === this.leaf.getRoot()) this.desk.follow(file);
    }));
    this.stopEditing = watchMobileEditing(container, "hub");
    const remember = (event: Event) => {
      if (mobile && event.type === "scroll") {
        this.lastScroll = performance.now();
        if (event.target === this.bodyEl) {
          this.lastBodyTop = this.bodyEl.scrollTop;
          if (this.activeTab === "board" && this.stackedBoard) this.bodyEl.classList.toggle("is-down-list", this.lastBodyTop > 44);
        }
        if (event.target === this.drawerEl) this.lastSheetTop = this.drawerEl.scrollTop;
      }
      if ((this.activeTab !== "board" && this.activeTab !== "search") || this.selectedCompanyKey) return;
      const el = event.target as HTMLElement;
      if (el.closest(".cdh-cal-section") || !this.bodyEl.contains(el)) return;
      if (this.positionTimer !== undefined) window.clearTimeout(this.positionTimer);
      this.positionTimer = window.setTimeout(() => this.captureWorkspace(), 250);
    };
    this.registerDomEvent(container, "scroll", remember, { capture: true, passive: true });
    this.registerDomEvent(container, "change", remember);
    this.registerDomEvent(container, "input", remember);
    this.registerDomEvent(container, "click", remember, { capture: true });
    this.registerEvent(this.engine.on("recents-updated", () => {
      if (!this.desk && (!mobile || this.app.workspace.activeLeaf === this.leaf)) this.refreshRecents();
    }));
    this.registerEvent(this.engine.on("setup-dismissed", () => this.bodyEl.querySelector(".cdh-setup-invite")?.remove()));
    this.registerEvent(this.engine.on("calendar-clock", () => this.refreshClock()));
    this.registerEvent(this.engine.on("calendar-status", () => this.refreshClock()));
    this.registerEvent(this.engine.on("day-changed", () => {
      if (this.activeTab === "search") this.refreshResults?.();
      if (this.activeTab === "board" || this.activeTab === "today" || this.activeTab === "agenda" || this.selectedCompanyKey) this.scheduleRender();
    }));
    this.registerEvent(this.engine.on("kit-updated", (key: string) => {
      if (this.selectedCompanyKey === key) {
        const company = this.engine.getCompany(key), host = this.drawerEl.querySelector<HTMLElement>(".cdh-kit-strip");
        if (company && host) renderKitStrip(host, this.plugin, company, path => this.preview(path));
      }
      this.rootEl.querySelectorAll<HTMLButtonElement>(".cdh-kit-toggle").forEach(button => {
        if (button.closest<HTMLElement>("[data-company-key]")?.dataset.companyKey === key ||
            (this.selectedCompanyKey === key && this.drawerEl.contains(button))) syncKitButton(button, this.plugin, key);
      });
      if (this.activeTab === "agenda" && this.agendaScope === "all") {
        if (this.selectedCompanyKey) this.behindDirty = true;
        else this.scheduleRender();
      }
    }));
    this.registerEvent(this.engine.on("plan-updated", (key: string, status = false) => {
      if (this.activeTab === "search") this.refreshResults?.();
      if (this.activeTab === "today" || this.activeTab === "agenda" || (this.activeTab === "board" && (status || this.boardFilters.scope === "focus"))) this.refreshBehindSheet();
      if (this.selectedCompanyKey !== key || this.drawerEl.querySelector("textarea:focus,input:focus,select:focus")) return;
      const slot = this.drawerEl.querySelector<HTMLElement>(".cdh-follow-ups");
      const company = this.engine.getCompany(key);
      if (slot && company) this.actions.renderProject(slot, company);
      if (this.detailTab === "timeline") this.refreshLibrary?.();
    }));
    this.registerEvent(this.engine.on("stage-updated", () => { this.changedCompanies = undefined; this.scheduleRender(); }));
    this.registerEvent(this.engine.on("device-status", () => {
      this.updateStatusBadge();
      const status = this.toastEl.querySelector<HTMLElement>(".cdh-transfer-note");
      if (status) status.setText(this.plugin.devices.boardStatus);
    }));
    this.registerEvent(this.engine.on("device-updated", () => {
      this.changedCompanies = undefined;
      this.updateStatusBadge();
      this.scheduleRender();
    }));

    this.registerEvent(
      this.engine.on("index-updated", (changed?: ReadonlySet<string>) => {
        if (this.pendingPlace && this.engine.isMetadataReady) {
          this.updateStatusBadge();
          this.restoreMobilePlace(this.pendingPlace);
          return;
        }
        // The index keeps unchanged entities by identity. Reuse only their visible
        // card nodes during a metadata-only batch, never across preference changes.
        if (!changed || !this.engine.isMetadataReady || this.activeTab !== "board") this.changedCompanies = undefined;
        else if (this.changedCompanies) for (const key of changed) this.changedCompanies.add(key);
        else if (this.renderTimer === null && !this.pendingPaint) this.changedCompanies = new Set(changed);
        this.updateStatusBadge();
        this.scheduleRender();
      })
    );
    this.registerEvent(
      this.engine.on("fulltext-progress", () => {
        this.updateStatusBadge();
      })
    );
    this.registerEvent(this.engine.on("actions-updated", (changed: string | ReadonlySet<string>, reviewed = false, background = false) => {
      if (this.activeTab === "search") this.refreshResults?.();
      if (this.activeTab === "today" || this.activeTab === "board" || this.activeTab === "agenda" || this.activeTab === "team") this.refreshBehindSheet();
      const key = this.selectedCompanyKey;
      if (!key || (typeof changed === "string" ? changed !== key : !changed.has(key))) return;
      if (reviewed || this.detailTab === "timeline") {
        this.renderDrawer();
        if (!background) this.drawerEl.querySelector<HTMLElement>(".cdh-action-add")?.focus({ preventScroll: true });
        return;
      }
      const slot = this.drawerEl.querySelector<HTMLElement>(".cdh-follow-ups");
      const company = this.engine.getCompany(key);
      if (slot && company) {
        this.actions.renderProject(slot, company);
        if (!background) slot.querySelector<HTMLElement>(".cdh-action-add")?.focus({ preventScroll: true });
      }
    }));
    this.registerEvent(this.engine.on("activity-reviewed", (changed: string | ReadonlySet<string>) => {
      if (this.activeTab === "search") this.refreshResults?.();
      if (this.activeTab === "today" || this.activeTab === "board" || this.activeTab === "team") this.refreshBehindSheet();
      const key = this.selectedCompanyKey;
      if (key && (typeof changed === "string" ? changed === key : changed.has(key))) {
        const scroll = this.drawerEl.scrollTop;
        this.renderDrawer();
        this.drawerEl.scrollTop = scroll;
        this.drawerEl.querySelector<HTMLElement>(".cdh-feed-filters .is-active,.cdh-drawer-close")?.focus({ preventScroll: true });
      }
    }));
    this.registerEvent(this.engine.on("inbox-updated", () => {
      if (this.activeTab === "archive") this.renderArchiveTab();
      else if (this.activeTab === "today") this.refreshBehindSheet();
    }));
    for (const news of ["index-updated", "calendar-updated", "actions-updated", "activity-reviewed", "inbox-updated", "device-updated", "day-changed"]) {
      this.registerEvent(this.engine.on(news, () => this.countSoon()));
    }
    this.registerEvent(this.engine.on("search-ready", () => {
      if (this.activeTab === "search" && this.filter.query.trim()) this.refreshResults?.();
    }));
    this.registerEvent(
      this.engine.on("calendar-updated", (immediate = false) => {
        if (this.activeTab === "search" && (this.searchScope === "all" || this.searchScope === "meeting")) this.refreshResults?.();
        if (this.desk) { this.behindDirty = true; return; }
        if (mobile && !immediate) {
          if (this.selectedCompanyKey || this.activeTab === "board" || this.activeTab === "agenda" || this.activeTab === "today") this.scheduleRender();
          return;
        }
        if (this.activeTab === "board") {
          if (this.boardDay !== localDay() || this.boardSubMode === "list" || this.boardSort === "meeting" || this.boardFilters.scope === "meetings") this.refreshBehindSheet();
          else this.refreshCalendarStrip();
        }
        if (this.activeTab === "agenda" || this.activeTab === "today") {
          if (immediate) this.renderBody();
          else this.scheduleRender();
        }
        if (this.selectedCompanyKey) {
          this.refreshRelatedMeetings();
          if (this.detailTab === "timeline" || this.detailTab === "materials") this.refreshLibrary?.();
        }
      })
    );
  }

  async onClose(): Promise<void> {
    this.plugin.mobileHome?.remember(this);
    this.desk?.dispose();
    this.desk = undefined;
    this.cancelTouchMove?.();
    if (!mobile) this.captureWorkspace();
    this.plugin.work.flush();
    const win = this.rootEl.ownerDocument.defaultView!;
    if (this.positionTimer !== undefined) win.clearTimeout(this.positionTimer);
    this.stopEditing?.();
    this.panelObserver?.disconnect();
    for (const form of this.archiveForms.values()) form.dispose();
    this.archiveForms.clear();
    if (this.detailTimer) win.clearTimeout(this.detailTimer);
    this.laneLayout?.detach();
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.countTimer);
    this.clearInputTimers();
    this.stopRailLayout();
    this.snippets?.disconnect();
    this.engine.setSearchUsage(this, "", false);
  }

  /** The same shortcut moves into the sheet when the main header is inert. */
  public refreshFileShortcut(): void {
    const home = this.plugin.mobileHome;
    if (!home || !this.rootEl) return;
    const file = home.previousFile;
    if (!file) {
      this.fileButton?.remove();
      this.fileButton = undefined;
      return;
    }
    const inSheet = this.selectedCompanyKey && !this.split;
    const before = inSheet ? this.drawerEl.querySelector<HTMLElement>(".cdh-drawer-close") :
      this.rootEl.querySelector<HTMLElement>(".cdh-header-actions .cdh-util-capsule");
    if (!before) return;
    let button = this.fileButton;
    if (!button) {
      button = this.fileButton = this.rootEl.ownerDocument.createElement("button");
      button.className = "cdh-return-file";
      button.type = "button";
      addSvgIcon(button, "corner-up-right", "cdh-xs-svg");
      button.createSpan();
      button.addEventListener("click", () => void home.resumeFile());
    }
    const kind = file.extension === "md" ? "笔记" : "文件";
    const label = `回到刚才的${kind}：${file.name}`;
    if (button.title !== label) {
      button.title = label;
      button.setAttribute("aria-label", label);
      button.lastElementChild!.setText(kind);
    }
    if (button.nextElementSibling !== before) before.before(button);
  }

  public setMobileDensity(dense: boolean): void {
    this.rootEl.toggleClass("cdh-dense", dense);
    if (this.activeTab === "board" && this.stackedBoard) {
      const top = this.bodyEl.scrollTop;
      this.renderBoardContentOnly();
      this.bodyEl.scrollTop = top;
    }
  }

  /** Keep only navigation data. Opening a different note must never retarget
   * the return button to that note's project. */
  public rememberMobilePlace(): void {
    if (!this.renderedTab || !this.engine.isMetadataReady || this.viewMode !== this.plugin.getVaultMode() || this.pendingPlace) return;
    const memory = this.plugin.work;
    const visible = !!this.rootEl.clientWidth;
    if (visible) {
      this.lastBodyTop = this.bodyEl.scrollTop;
      this.lastSheetTop = this.drawerEl.scrollTop;
    }
    // On a phone the old pane can already be display:none when the active
    // leaf changes. Flush filters synchronously instead of losing a fast exit.
    this.captureWorkspace(visible);
    const key = this.selectedCompanyKey;
    const label = this.desk ? "工作区" : key ? "项目档案" : this.rootEl.querySelector(".cdh-nav-btn.is-active")?.textContent ?? "";
    memory.state.mobilePlace = {
      tab: this.activeTab, label, lane: this.phoneLane, archive: this.archiveSection,
      space: this.phoneSpace, activity: this.spaceActivity, agenda: this.agendaScope, date: this.agendaSelectedDate,
      agendaFocus: this.agendaFocus, actionFilter: this.actions.filter,
      top: this.lastBodyTop,
      sheet: key ? { key, tab: this.detailTab, desk: !!this.desk, note: this.desk?.path,
        top: this.lastSheetTop } : undefined,
    };
    memory.schedule();
  }

  public restoreMobilePlace(place: MobilePlace): void {
    if (!this.engine.isMetadataReady) { this.pendingPlace = place; return; }
    this.pendingPlace = undefined;
    this.activeTab = place.tab;
    this.phoneLane = place.lane;
    this.agendaScope = place.agenda;
    this.agendaSelectedDate = place.date;
    this.agendaFocus = place.agendaFocus;
    this.actions.filter = place.actionFilter ?? "open";
    this.archiveSection = place.archive;
    this.phoneSpace = place.space;
    this.spaceActivity = place.activity;
    const state = this.plugin.work.state;
    if (place.tab === "search" && state.search) {
      this.filter = { ...state.search.filter };
      this.searchScope = state.search.scope ?? (state.search.filter.groupByCompany ? "company" : "note");
      this.searchPage = state.search.page;
      this.searchTop = state.search.top;
    }
    if (place.tab === "board") this.pendingBoardRestore = !!state.board;
    this.updateNavActive();
    this.renderBody();
    this.bodyEl.scrollTop = place.top;
    const sheet = place.sheet;
    if (!sheet || !this.engine.getCompany(sheet.key)) return;
    // Recreate only the companion pane. Starting its editor would immediately
    // switch away from the Hub the user just asked to see.
    this.selectProject(sheet.key, sheet.tab, sheet.desk ? this.makeDesk(sheet.key, sheet.note) : undefined);
    this.drawerEl.scrollTop = sheet.top;
  }

  private restoreWorkspace(): void {
    const state = this.plugin.work.state;
    this.activeTab = phone || state.home === "today" ? "today" : "board";
    const saved = state.board;
    if (!saved) return;
    this.boardFilters = { ...clearFilters(), ...saved.filters };
    const order = getBoardStageOrder(this.plugin.getVaultMode());
    if (this.boardFilters.stage && !order.includes(this.boardFilters.stage)) this.boardFilters.stage = null;
    this.boardSubMode = saved.mode;
    this.listPage = saved.listPage ?? 1;
    this.eigenRecent = saved.eigenRecent ?? false;
    this.heatmapSelectedSector = saved.sector;
    this.heatmapSelectedSubsector = saved.subsector;
    this.laneLimits = new Map(saved.pages.filter(([stage]) => order.includes(stage)));
    if (mobile) {
      this.phoneLane = saved.lane;
      this.stageTops = { ...saved.stageTops };
    }
    this.pendingBoardRestore = true;
  }

  private captureWorkspace(visible = true): void {
    if (this.positionTimer !== undefined) window.clearTimeout(this.positionTimer);
    this.positionTimer = undefined;
    if (!this.bodyEl || !this.engine.isMetadataReady || this.plugin.getVaultMode() !== this.viewMode) return;
    const work = this.plugin.work;
    const top = visible ? this.bodyEl.scrollTop : this.lastBodyTop;
    if (this.renderedTab === "board" && !this.pendingBoardRestore) {
      const { left, tops } = !visible && work.state.board ? work.state.board : this.boardPosition();
      if (this.stackedBoard && this.phoneLane && !this.boardFilters.stage && this.boardSubMode === "kanban") this.stageTops[this.phoneLane] = top;
      work.state.board = { left, tops, top, filters: { ...this.boardFilters },
        lane: this.phoneLane, stageTops: mobile ? { ...this.stageTops } : undefined,
        pages: [...this.laneLimits], mode: this.boardSubMode, listPage: this.listPage, eigenRecent: this.eigenRecent,
        sector: this.heatmapSelectedSector, subsector: this.heatmapSelectedSubsector };
      work.schedule();
    } else if (this.renderedTab === "search") {
      this.searchTop = top;
      work.state.search = { filter: { ...this.filter }, page: this.searchPage, top, scope: this.searchScope };
      work.schedule();
    }
  }

  private clearInputTimers(): void {
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    if (this.boardTimer !== null) window.clearTimeout(this.boardTimer);
    this.searchTimer = this.boardTimer = null;
  }

  private saveDisplay(): void {
    this.app.saveLocalStorage?.("cdh-deal-hub:display", {
      compact: this.compact, calendarCollapsed: this.calendarStripCollapsed, sort: this.boardSort,
    });
  }

  private onHubKey(event: KeyboardEvent): void {
    if (event.key === "Escape" && this.cancelTouchMove) {
      event.preventDefault();
      this.cancelTouchMove();
      return;
    }
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const el = event.target as HTMLElement;
    if (this.selectedCompanyKey && (!this.split || this.drawerEl.contains(el) ||
        (event.key === "Escape" && !el.closest("input,textarea,select")))) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (this.desk) this.openCompanyDrawer(this.desk.key);
        else this.closeCompanyDrawer();
      } else if (!this.desk && !this.split && event.key === "Tab") {
        const controls = this.rootEl.querySelectorAll<HTMLElement>(
          ".cdh-drawer :is(button:not(:disabled),input,textarea,[tabindex='0']), .cdh-toast:not(.is-hidden) button:not(:disabled)"
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (el === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && el.matches(".cdh-list-name,.cdh-dc-name,.cdh-sc-name")) {
      const key = el.closest<HTMLElement>("[data-company-key]")?.dataset.companyKey;
      const latest = key && this.engine.getCompany(key)?.notes[0];
      if (latest) {
        event.preventDefault();
        event.stopPropagation();
        void this.openNoteFile(latest.path, true);
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || el.closest("textarea,select,[contenteditable=true]")) return;
    if (event.key === "Escape" && this.boardFocus && this.activeTab === "board" && !el.matches("input") && !this.bodyEl.querySelector(".is-sizing")) {
      event.preventDefault();
      this.toggleBoardFocus();
      return;
    }
    const boardInput = this.rootEl.querySelector<HTMLInputElement>(".cdh-board-search-input");
    if (event.key === "/" && !el.matches("input")) {
      event.preventDefault();
      if (boardInput) { boardInput.focus(); boardInput.select(); }
      else this.focusSearch();
      return;
    }
    const fromInput = el === boardInput || el === this.searchInputEl;
    if (fromInput && event.key === "Escape") {
      event.preventDefault();
      if ((el as HTMLInputElement).value) {
        (el as HTMLInputElement).value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (phone) el.blur();
      else this.rootEl.querySelector<HTMLElement>(".cdh-nav-btn.is-active")?.focus();
      return;
    }
    if (fromInput && (event.key === "Enter" || event.key === "ArrowDown")) {
      event.preventDefault();
      if (this.boardTimer !== null) this.renderBoardContentOnly();
      if (this.searchTimer !== null) this.refreshResults?.();
      const first = this.bodyEl.querySelector<HTMLElement>(".cdh-dc-name,.cdh-hm-tile,.cdh-sc-name,.cdh-note-result-card,.cdh-match-main,.cdh-list-name");
      if (event.key === "Enter") first?.click();
      else first?.focus();
      return;
    }
    if (!event.key.startsWith("Arrow")) return;
    if (el.matches(".cdh-nav-btn")) {
      const next = event.key === "ArrowRight" ? el.nextElementSibling : event.key === "ArrowLeft" ? el.previousElementSibling : null;
      if (next) {
        event.preventDefault();
        (next as HTMLElement).focus();
      }
    } else if (el.matches(".cdh-sc-name,.cdh-note-result-card,.cdh-dc-name,.cdh-list-name,.cdh-match-main")) {
      const lane = el.closest(".cdh-kanban-col");
      const selector = lane ? ".cdh-dc-name" : ".cdh-sc-name,.cdh-note-result-card,.cdh-dc-name,.cdh-list-name,.cdh-match-main";
      const items = (lane ?? this.bodyEl).querySelectorAll<HTMLElement>(selector);
      const index = Array.prototype.indexOf.call(items, el);
      let target: HTMLElement | null = null;
      if (event.key === "ArrowDown") target = items[index + 1];
      if (event.key === "ArrowUp") target = items[index - 1] ?? boardInput ?? this.searchInputEl;
      if (lane && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        let other = event.key === "ArrowLeft" ? lane.previousElementSibling : lane.nextElementSibling;
        while (other && !target) {
          const cards = other.querySelectorAll<HTMLElement>(selector);
          target = cards[Math.min(index, cards.length - 1)];
          other = event.key === "ArrowLeft" ? other.previousElementSibling : other.nextElementSibling;
        }
      }
      if (target) {
        event.preventDefault();
        target.focus();
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }

  public switchTab(tab: TabId): void {
    this.pendingPlace = undefined;
    this.lastBodyTop = 0;
    this.closeCompanyDrawer();
    if (tab !== this.activeTab) {
      this.captureWorkspace();
      this.tabTops.set(this.activeTab, this.bodyEl.scrollTop);
      this.pages.reset();
      if (tab === "board") this.pendingBoardRestore = !!this.plugin.work.state.board;
      if (tab !== "board") this.boardFocus = false;
    }
    if (tab === "today" || tab === "board") {
      this.plugin.work.state.home = tab;
      this.plugin.work.schedule();
    }
    this.activeTab = tab;
    this.updateNavActive();
    this.renderBody();
    if (tab === "search" && !mobile) this.searchInputEl?.focus({ preventScroll: true });
  }

  public focusSearch(initialQuery?: string): void {
    if (typeof initialQuery === "string") this.jumpToSearch({ query: initialQuery });
    else this.switchTab("search");
    this.searchInputEl?.focus({ preventScroll: true });
    this.searchInputEl?.select();
  }

  public findPerson(name: string): void {
    this.jumpToSearch({ query: name }, "person");
  }

  public openWorkHit(hit: WorkHit, newTab = false): void {
    if (!this.plugin.profile.current || !this.engine.isMetadataReady || this.viewMode !== this.plugin.getVaultMode()) {
      new Notice("工作台已变化，请重新检索。"); return;
    }
    if (hit.kind === "person") {
      new PersonSources(this.plugin, hit.title, hit.sources, key => this.openCompanyDrawer(key)).open();
    } else if (hit.kind === "meeting") {
      const event = this.plugin.feed.available && !this.plugin.calendarData.error && currentMeeting(this.plugin, hit.event);
      if (!event) { new Notice("日程已变化，请重新检索。"); return; }
      this.showBrief(event);
    } else if (hit.kind === "action") {
      if (!this.plugin.settings.followUps[hit.key]?.includes(hit.action)) { new Notice("行动已变化，请重新检索。"); return; }
      if (!this.engine.getCompany(hit.key)) { this.openAgenda("actions", null, hit.action.completedAt ? "done" : "open"); return; }
      this.openAction(hit.key, hit.action.id);
    } else {
      const path = hit.file.path;
      if (this.engine.getAttachment(path) !== hit.file || !this.app.vault.getFileByPath(path)) {
        new Notice("文件已移动或尚未同步，请刷新后重试。"); return;
      }
      if (!newTab && canPreview(path)) this.preview(path);
      else void this.openNoteFile(path, newTab);
    }
  }

  public get activeProjectKey(): string | null { return this.selectedCompanyKey; }
  isEditing(key: string, id: string): boolean { return this.actions.isEditing(key, id); }
  private names = { open: false, focus: false };
  public hasProjectDraft(key: string): boolean { return this.memoDrafts.has(key) || this.actions.hasDraft(key); }

  private projectScene(): Extract<WorkScene, { kind: "project" }> | undefined {
    const key = this.selectedCompanyKey;
    if (!key || !this.engine.getCompany(key)) return;
    return { kind: "project", key, tab: this.detailTab, top: Math.max(0, this.drawerEl.scrollTop),
      desk: !!this.desk, note: this.desk?.path, ...this.desk?.referencePosition(), query: this.detailQuery,
      page: this.detailPage, facet: this.detailFacet, meetingsOpen: this.meetingsOpen };
  }

  public navigate(): void {
    new HubNavigator(this.plugin, { view: this, key: this.selectedCompanyKey ?? undefined, scene: this.projectScene() }).open();
  }

  public restoreProject(scene: Extract<WorkScene, { kind: "project" }>): void {
    const { key, tab, desk, reference, referenceTop } = scene;
    if (!this.engine.getCompany(key) || !this.engine.isMetadataReady) { new Notice("项目已变化，请重新选择。"); return; }
    const current = this.projectScene();
    if (current && current.key !== key) {
      this.drawerHistory.push(current);
      if (this.drawerHistory.length > 16) this.drawerHistory.shift();
    }
    const workspace = desk ? this.makeDesk(key, scene.note, true) : undefined;
    this.selectProject(key, tab, workspace, scene);
    if (workspace && reference) {
      const file = this.app.vault.getFileByPath(reference);
      if (file && linkedFile(this.plugin, file, "") === file) void workspace.reference(reference, referenceTop ?? 0);
      else new Notice("参考笔记不可用，已恢复项目工作区。");
    }
  }
  private showActions(menu: Menu, button: HTMLButtonElement): void {
    const { right, bottom } = button.getBoundingClientRect();
    menu.showAtPosition({ x: right, y: bottom, left: true }, button.ownerDocument);
  }

  private async copyLink(link: string, success: string): Promise<void> {
    try {
      await this.rootEl.ownerDocument.defaultView!.navigator.clipboard.writeText(link);
      new Notice(success);
    } catch {
      new Notice("未能复制。请允许 Obsidian 访问剪贴板后重试。");
    }
  }

  public get projectDesk(): ProjectDesk | undefined { return this.desk; }

  public enterWorkspace(key: string, preferred?: string): void {
    if (!this.engine.getCompany(key) || !this.engine.isMetadataReady) { new Notice("项目已变化，请刷新索引后重试。"); return; }
    if (this.desk?.key === key) return;
    this.captureWorkspace();
    const desk = this.makeDesk(key, preferred);
    this.selectProject(key, "notes", desk);
    desk.start();
  }

  private makeDesk(key: string, preferred?: string, restoring = false): ProjectDesk {
    key = this.engine.getCompany(key)?.key ?? key;
    return new ProjectDesk(this.plugin, this.leaf, key, {
      back: () => this.openCompanyDrawer(key), close: () => this.closeCompanyDrawer(),
      navigate: () => this.navigate(),
      switchProject: () => new ProjectSwitcher(this.plugin, this).open(),
      assign: () => this.plugin.assignNote({ key }), relations: () => this.plugin.showRelationships(key, this.desk?.path),
      copy: link => this.copyLink(link, "笔记链接已复制"), original: path => void this.openNoteFile(path, true),
    }, preferred, restoring);
  }

  public openCompanyDrawer(companyKey: string, tab: DetailTab = "notes"): void {
    this.selectProject(companyKey, tab);
  }

  private selectProject(companyKey: string, tab: DetailTab, desk?: ProjectDesk, restore?: ProjectLocation): void {
    const company = this.engine.getCompany(companyKey);
    if (!company) {
      new Notice("找不到对应档案，请刷新索引后再试。");
      return;
    }
    companyKey = company.key;
    this.drawerEl.querySelector<HTMLTextAreaElement>(".cdh-memo-input:focus")?.blur();
    const onLeft = this.split && this.bodyEl.contains(this.rootEl.ownerDocument.activeElement);
    if (!this.selectedCompanyKey || (onLeft && !restore)) {
      this.returnFocus = this.rootEl.ownerDocument.activeElement as HTMLElement | null;
      this.drawerHistory = [];
    } else if (!restore && companyKey !== this.selectedCompanyKey) {
      this.drawerHistory.push({ key: this.selectedCompanyKey, tab: this.detailTab, top: this.drawerEl.scrollTop,
        query: this.detailQuery, facet: this.detailFacet, page: this.detailPage, meetingsOpen: this.meetingsOpen, desk: !!this.desk, note: this.desk?.path });
      if (this.drawerHistory.length > 16) this.drawerHistory.shift();
    }
    this.desk?.dispose();
    this.desk = desk;
    this.rootEl.toggleClass("cdh-work-mode", !!desk);
    this.plugin.work.visit("project", companyKey);
    this.activityFeed.selectProject(companyKey, tab === "updates" && this.activeTab === "board" && this.boardFilters.scope === "later");
    this.detailQuery = restore?.query ?? "";
    this.detailPage = restore?.page ?? 1;
    this.detailFacet = restore?.facet;
    this.meetingsOpen = restore?.meetingsOpen ?? false;
    this.detailTab = tab;
    if (companyKey !== this.selectedCompanyKey) this.names.open = false;
    this.selectedCompanyKey = companyKey;
    this.syncDrawerMode();
    this.panelObserver?.observe(this.rootEl);
    this.renderDrawer();
    this.lastSheetTop = this.drawerEl.scrollTop = restore?.top ?? 0;
    this.drawerEl.querySelector<HTMLElement>(desk ? ".cdh-desk-back" : ".cdh-drawer-close")?.focus({ preventScroll: true });
    if (!restore && this.detailTab !== "notes") this.revealLibrary();
    this.syncSelectedCardHighlight();
    if (!desk && this.behindDirty) this.scheduleRender();
  }

  private syncDrawerMode(): void {
    const wasSplit = this.split;
    const active = !!this.selectedCompanyKey;
    this.split = active && !this.desk && !phone && this.rootEl.clientWidth >= (mobile ? 748 : 1060);
    const modal = active && !this.split;
    const reflowBoard = mobile && wasSplit !== this.split && this.activeTab === "board" &&
      this.boardSubMode === "kanban" && !this.boardFilters.stage;
    const position = reflowBoard ? this.boardPosition() : undefined;
    this.rootEl.toggleClass("cdh-split", this.split);
    this.bodyEl.inert = modal;
    this.rootEl.querySelector<HTMLElement>(".cdh-header")!.inert = modal;
    if (phone) this.rootEl.querySelector<HTMLElement>(".cdh-nav")!.inert = modal;
    this.drawerEl.setAttribute("role", modal && !this.desk ? "dialog" : "region");
    if (modal && !this.desk) this.drawerEl.setAttribute("aria-modal", "true");
    else this.drawerEl.removeAttribute("aria-modal");
    if (position) {
      const company = this.selectedCompanyKey && this.engine.getCompany(this.selectedCompanyKey);
      if (this.split && company) {
        this.beforeSplit = position;
        this.phoneLane = this.plugin.getEffectiveStage(company);
      }
      this.renderBoardContentOnly();
      this.restoreBoardPosition(this.split ? position : this.beforeSplit ?? position);
      if (!this.split) this.beforeSplit = undefined;
    }
    if (this.split && !wasSplit && this.activeTab === "board") {
      // Reveal the chosen lane after reserving the detail pane, without moving
      // the calendar rail, the containing workspace, or any neighboring leaf.
      const grid = this.bodyEl.querySelector<HTMLElement>(".cdh-kanban-grid");
      const card = grid?.querySelector<HTMLElement>(`[data-company-key="${CSS.escape(this.selectedCompanyKey!)}"]`);
      if (grid && card) {
        const g = grid.getBoundingClientRect(), c = card.getBoundingClientRect();
        if (c.right > g.right) grid.scrollLeft += c.right - g.right + 8;
        else if (c.left < g.left) grid.scrollLeft -= g.left - c.left + 8;
        const list = card.closest<HTMLElement>(".cdh-kanban-list")!;
        const region = list.getBoundingClientRect();
        if (c.top < region.top || c.bottom > region.bottom) list.scrollTop += c.top - region.top - 4;
      }
    }
  }
  private revealLibrary(): void {
    const controls = this.drawerEl.querySelector<HTMLElement>(".cdh-library-controls");
    controls?.scrollIntoView({ block: "start", inline: "nearest" });
    controls?.querySelector<HTMLElement>(".is-active")?.focus({ preventScroll: true });
  }

  public closeCompanyDrawer(): void {
    if (!this.selectedCompanyKey) return;
    if (this.detailTimer) window.clearTimeout(this.detailTimer);
    this.drawerEl.querySelector<HTMLTextAreaElement>(".cdh-memo-input:focus")?.blur();
    const originKey = this.drawerHistory[0]?.key ?? this.selectedCompanyKey;
    const origin = this.returnFocus;
    this.desk?.dispose();
    this.desk = undefined;
    this.rootEl.removeClass("cdh-work-mode");
    this.selectedCompanyKey = null;
    this.drawerHistory = [];
    this.returnFocus = null;
    this.drawerEl.addClass("is-hidden");
    this.backdropEl.addClass("is-hidden");
    if (!mobile) this.panelObserver?.disconnect();
    this.refreshLibrary = undefined;
    this.syncDrawerMode();
    this.refreshRecents();
    this.syncSelectedCardHighlight();
    if (this.pendingPaint || this.behindDirty) this.scheduleRender();
    this.beforeSplit = undefined;
    const fallback = this.bodyEl.querySelector<HTMLElement>(`[data-company-key="${CSS.escape(originKey)}"] :is(.cdh-dc-name,.cdh-list-name,.cdh-match-main)`);
    const target = origin && this.bodyEl.contains(origin) ? origin : fallback ?? this.rootEl.querySelector<HTMLElement>(".cdh-nav-btn.is-active");
    target?.focus({ preventScroll: true });
    this.drawerEl.empty();
    this.refreshFileShortcut();
  }

  private syncSelectedCardHighlight(): void {
    this.rootEl.querySelectorAll(".cdh-deal-card, .cdh-list-row, .cdh-match-row, .cdh-hm-row, .cdh-eigen-work, .cdh-signal-row, .cdh-phone-hit, .cdh-search-company-card").forEach((el) => {
      el.toggleClass("is-selected", el.getAttribute("data-company-key") === this.selectedCompanyKey);
    });
  }

  private refreshBehindSheet(): void {
    if (this.desk || (mobile && this.selectedCompanyKey && !this.split)) this.behindDirty = true;
    else this.renderBody();
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.cancelTouchMove || this.draggedCompanyKey) { this.pendingPaint = true; return; }
      if (this.desk && this.viewMode === this.plugin.getVaultMode()) {
        // Native editing emits frequent metadata changes. Only update this
        // project; the hidden board is refreshed once on leaving the desk.
        this.behindDirty = true;
        const relevant = !this.changedCompanies || this.changedCompanies.has(this.desk.key);
        this.changedCompanies = undefined;
        if (!relevant) return;
        if (!this.engine.isMetadataReady || this.rootEl.ownerDocument.hidden || !this.rootEl.clientWidth ||
            this.drawerEl.querySelector("textarea:focus,input:focus,select:focus")) {
          this.pendingPaint = true;
          return;
        }
        this.pendingPaint = false;
        const scroll = this.drawerEl.scrollTop;
        this.renderDrawer();
        this.drawerEl.scrollTop = scroll;
        return;
      }
      if (mobile) {
        if (this.rootEl.ownerDocument.hidden || this.app.workspace.activeLeaf !== this.leaf ||
            this.rootEl.querySelector("textarea:focus,input:focus:not([type=checkbox])")) {
          this.pendingPaint = true;
          return;
        }
        if (performance.now() - this.lastScroll < 180) { this.scheduleRender(); return; }
        this.pendingPaint = false;
        if (this.selectedCompanyKey && !this.split) {
          // The underlying tab is inert. Refresh it once, when the sheet closes.
          this.behindDirty = true;
          if (this.changedCompanies && !this.changedCompanies.has(this.selectedCompanyKey)) return;
          const top = this.drawerEl.scrollTop;
          this.renderDrawer();
          this.drawerEl.scrollTop = top;
          return;
        }
      }
      const mode = this.plugin.getVaultMode();
      if (mode !== this.viewMode) {
        this.closeCompanyDrawer();
        this.boardFilters = clearFilters();
        this.archiveFeedFilter = "all";
        this.resetBoardPages();
        this.eigenRecent = false;
        this.boardFocus = false;
        this.pendingBoardRestore = false;
        this.filter = { ...INITIAL_SEARCH };
        this.searchScope = "all"; this.searchPage = 1; this.searchBodyEnabled = true;
        this.agendaFocus = undefined; this.actions.filter = "open";
        this.rootEl.empty();
        this.buildShell();
      }
      const changed = this.changedCompanies;
      this.changedCompanies = undefined;
      if (changed && this.activeTab === "board" && this.boardSubMode === "kanban" &&
          this.bodyEl.querySelector(".cdh-kanban-grid") && !this.bodyEl.querySelector(":focus:is(input,textarea)")) {
        this.retainedCards = new Map();
        for (const card of Array.from(this.bodyEl.querySelectorAll<HTMLElement>(".cdh-deal-card[data-company-key]"))) {
          const key = card.dataset.companyKey!;
          if (!changed.has(key) && !card.querySelector(".cdh-inline-memo")) this.retainedCards.set(key, card);
        }
      }
      if (this.activeTab === "search" && this.refreshResults && this.bodyEl.contains(this.searchInputEl)) {
        this.refreshResults();
      } else if (this.activeTab === "board" && this.bodyEl.querySelector(":focus:is(input,textarea)")) {
        if (!this.bodyEl.querySelector("textarea:focus")) this.renderBoardContentOnly();
      } else {
        this.renderBody();
      }
      this.retainedCards = undefined;
      if (this.selectedCompanyKey && (!changed || changed.has(this.selectedCompanyKey)) && !this.drawerEl.querySelector("textarea:focus,input:focus,select:focus")) {
        const top = this.drawerEl.scrollTop;
        this.renderDrawer();
        this.drawerEl.scrollTop = top;
      }
    }, 80);
  }

  // ==================== FLOATING LIQUID GLASS SHELL ====================

  private buildShell(): void {
    const mode = this.plugin.getVaultMode();
    this.viewMode = mode;
    this.laneLayout?.detach();
    this.laneLayout = new LaneLayout(this.app, mode);
    this.rootEl.dataset.mode = mode;
    const header = this.rootEl.createDiv({ cls: "cdh-header" });
    header.addEventListener("click", (e) => {
      if (e.target === header && this.selectedCompanyKey) {
        this.closeCompanyDrawer();
      }
    });

    const isGeneral = this.plugin.getVaultMode() === "general";

    const brand = header.createDiv({ cls: "cdh-brand" });
    actionable(brand, "设备与同步");
    brand.title = "查看版本、设备与同步设置";
    brand.addEventListener("click", () => this.plugin.openDevicePanel());
    const logo = brand.createDiv({ cls: "cdh-brand-logo" });
    setIcon(logo, "layers");
    const brandText = brand.createDiv({ cls: "cdh-brand-text" });
    brandText.createSpan({
      text: isGeneral ? "Everything Hub" : "Deal Hub",
      cls: "cdh-brand-title",
    });
    this.statusBadgeEl = brandText.createSpan({ cls: "cdh-status-pill" });
    this.updateStatusBadge();

    const nav = header.createEl("nav", { cls: "cdh-nav cdh-glass-pill", attr: { "aria-label": "工作台" } });
    const tabs: Array<{ id: TabId; label: string; icon: string }> = [
      { id: "today", label: "今日", icon: "sun" },
      { id: "board", label: "看板", icon: "kanban" },
      { id: "agenda", label: "日程", icon: "calendar" },
      { id: "search", label: "检索", icon: "search" },
      { id: "team", label: isGeneral ? "空间" : "团队", icon: isGeneral ? "grid" : "users" },
      { id: "archive", label: "归档", icon: "inbox" },
    ];

    const actions = header.createDiv({ cls: "cdh-header-actions" });
    for (const t of tabs) {
      const btn = nav.createEl("button", {
        cls: `cdh-nav-btn ${this.activeTab === t.id ? "is-active" : ""}`,
        attr: { "data-tab": t.id, "aria-current": this.activeTab === t.id ? "page" : "false" },
      });
      addSvgIcon(btn, t.icon, "cdh-nav-icon");
      btn.createSpan({ text: t.label });
      btn.addEventListener("click", () => {
        if (phone && t.id === "agenda") {
          this.openAgenda(this.plugin.feed.available ? "all" : "actions");
          return;
        }
        if (phone && this.activeTab === t.id) {
          this.bodyEl.scrollTop = 0;
          if (t.id === "search") this.searchInputEl?.focus();
          return;
        }
        this.switchTab(t.id);
      });
    }

    const intakeBtn = actions.createEl("button", {
      cls: "cdh-cta-btn", attr: { "aria-label": mobile ? "快速收集到 Inbox" : `上传归档 (${shortcut("U")})` },
    });
    addSvgIcon(intakeBtn, mobile ? "plus" : "upload-cloud", "cdh-nav-icon");
    if (!phone) intakeBtn.createSpan({ text: mobile ? "收集" : "上传归档" });
    intakeBtn.addEventListener("click", () => this.plugin.openIntakeModal());

    const utilityGroup = actions.createDiv({ cls: "cdh-glass-pill cdh-util-capsule" });
    const navigation = utilityGroup.createEl("button", { cls: "cdh-util-icon cdh-hub-navigator",
      attr: { title: "导航与工作现场", "aria-label": "导航与工作现场", "aria-haspopup": "dialog" } });
    setIcon(navigation, "compass");
    navigation.addEventListener("click", () => this.navigate());

    if (!mobile) {
      const claudianBtn = utilityGroup.createEl("button", {
        cls: "cdh-util-btn",
        attr: { title: "打开 Claudian AI 侧栏" },
      });
      addSvgIcon(claudianBtn, "sparkles", "cdh-nav-icon");
      claudianBtn.createSpan({ text: "Claudian" });
      claudianBtn.addEventListener("click", () => openClaudianSidebar(this.app));

      const quickBtn = utilityGroup.createEl("button", {
        cls: "cdh-util-btn",
        attr: { title: `快捷实体检索 (${shortcut("K")})` },
      });
      addSvgIcon(quickBtn, "search", "cdh-nav-icon");
      quickBtn.createEl("kbd", { text: shortcut("K"), cls: "cdh-kbd" });
      quickBtn.addEventListener("click", () => this.plugin.openQuickSwitcher());

      const radarBtn = utilityGroup.createEl("button", {
        cls: "cdh-util-icon",
        attr: { title: "伴随雷达" },
      });
      setIcon(radarBtn, "radar");
      radarBtn.addEventListener("click", () => this.plugin.activateRadarView());
      for (const button of [claudianBtn, quickBtn, radarBtn]) button.setAttribute("aria-label", button.title);
    }

    const refreshBtn = utilityGroup.createEl("button", {
      cls: "cdh-util-icon",
      attr: { title: "刷新索引、日程与设备记录" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      try {
        await this.plugin.refreshHub();
      } finally {
        refreshBtn.disabled = false;
      }
    });
    refreshBtn.setAttribute("aria-label", refreshBtn.title);
    this.clearingEl = actions.createEl("button", { cls: "cdh-glass-pill cdh-open-clearing", attr: { "aria-haspopup": "dialog",
      title: "到期行动、会议纪要、动态和收件箱一次处理，可撤销" } });
    addSvgIcon(this.clearingEl, "check-check", "cdh-nav-icon");
    if (!phone) this.clearingEl.createSpan({ text: "收尾" });
    this.clearingEl.createSpan({ cls: "cdh-clear-count" });
    this.clearingEl.addEventListener("click", () => this.plugin.openClearing());
    this.countWaiting();
    actions.appendChild(intakeBtn);

    const main = this.rootEl.createDiv({ cls: "cdh-main" });
    this.bodyEl = main.createDiv({ cls: "cdh-body" });
    if (phone) this.rootEl.appendChild(nav);

    this.backdropEl = this.rootEl.createDiv({ cls: "cdh-drawer-backdrop is-hidden" });
    this.backdropEl.addEventListener("click", () => this.closeCompanyDrawer());

    this.drawerEl = this.rootEl.createDiv({ cls: "cdh-drawer is-hidden", attr: { role: "dialog", "aria-modal": "true" } });
    this.toastEl = this.rootEl.createDiv({ cls: "cdh-toast is-hidden", attr: { "aria-live": "polite" } });
    this.refreshFileShortcut();
  }

  private updateNavActive(): void {
    this.rootEl.querySelectorAll(".cdh-nav-btn").forEach((el) => {
      const id = el.getAttribute("data-tab");
      el.toggleClass("is-active", id === this.activeTab);
      el.setAttribute("aria-current", id === this.activeTab ? "page" : "false");
    });
  }

  /** News come in bursts. */
  private countSoon(): void {
    this.countTimer ??= window.setTimeout(() => { this.countTimer = undefined; this.countWaiting(); }, 60);
  }

  private countWaiting(): void {
    const count = this.engine.isMetadataReady ? clearingCount(collectClearing(this.plugin)) : 0, label = this.clearingEl.querySelector<HTMLElement>(".cdh-clear-count")!;
    label.setText(String(count));
    label.hidden = !count;
    this.clearingEl.setAttribute("aria-label", count ? `一键收尾，${count} 件待处理` : "一键收尾");
  }

  private updateStatusBadge(): void {
    if (!this.statusBadgeEl) return;
    if (!this.engine.isMetadataReady) {
      this.statusBadgeEl.setText("索引中…");
      return;
    }
    if (this.engine.isHydratingFullText) {
      const p = this.engine.fullTextProgress;
      this.statusBadgeEl.setText(`全文 ${p.done}/${p.total}`);
      this.statusBadgeEl.addClass("is-loading");
    } else {
      const sync = this.plugin.devices;
      const status = sync.conflicts.length ? `${sync.conflicts.length} 项冲突 · 请查看设置` : sync.error ? "同步待检查 · 请查看设置"
        : sync.boardStatus || (sync.team && !sync.enabled ? "仅本机 · 点按配对" : "");
      if (status) this.statusBadgeEl.setText(status);
      else {
        const st = this.engine.getStats();
        this.statusBadgeEl.setText(`${st.totalCompanies} ${this.plugin.getVaultMode() === "general" ? "项目" : "标的"} · ${st.totalNotes} 笔记`);
      }
      this.statusBadgeEl.removeClass("is-loading");
    }
  }

  private getVisibleCalendarEvents(): CalendarEventItem[] {
    if (!this.plugin.feed.available) return [];
    return this.plugin.calendarData.events.filter(
      (e) => !this.plugin.settings.hideHolidayCalendars || !e.isHoliday
    );
  }

  private renderBody(): void {
    this.cancelTouchMove?.();
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.pendingPaint = this.behindDirty = false;
    this.changedCompanies = undefined;
    this.laneLayout.detach();
    const sameTab = this.renderedTab === this.activeTab;
    const scroll = sameTab ? this.bodyEl.scrollTop : this.tabTops.get(this.activeTab) ?? 0;
    const boardPosition = sameTab && this.activeTab === "board" ? this.boardPosition() : null;
    this.rootEl.toggleClass("is-board-focus", this.activeTab === "board" && this.boardFocus);
    this.clearInputTimers();
    this.stopRailLayout();
    this.snippets?.disconnect();
    this.snippets = undefined;
    this.refreshResults = undefined;
    if (!sameTab && this.renderedTab === "archive") {
      for (const form of this.archiveForms.values()) form.el.remove();
    }
    if (!sameTab && this.renderedTab === "search") this.engine.setSearchUsage(this, "", false);
    this.renderedTab = this.activeTab;
    this.bodyEl.dataset.tab = this.activeTab;
    this.bodyEl.toggleClass("is-compact", this.activeTab === "board" && this.compact);
    this.bodyEl.toggleClass("is-list-board", this.activeTab === "board" && this.boardSubMode === "list");
    if (!sameTab || this.activeTab !== "archive") this.bodyEl.empty();
    this.searchInputEl = null;

    if (this.plugin.invitation && (this.activeTab === "today" || this.activeTab === "board")) {
      const resume = this.plugin.invitation === "resume";
      const invite = this.bodyEl.createDiv({ cls: "cdh-setup-invite" });
      invite.createSpan({ text: resume ? "身份已保存。按需继续配置同步和日程。" : "工作台已就绪。跨设备和日程可按需开启。" });
      invite.createEl("button", { cls: "cdh-cc-btn is-primary", text: resume ? "继续设置" : "快速设置与权限", attr: { "aria-haspopup": "dialog" } })
        .addEventListener("click", () => this.plugin.openQuickSetup());
      invite.createEl("button", { cls: "cdh-link-btn", text: resume ? "完成" : "先用本机" })
        .addEventListener("click", () => this.plugin.dismissSetup());
    }
    if (!this.engine.isMetadataReady && this.activeTab !== "search" && this.activeTab !== "archive") {
      if (this.activeTab === "today") this.renderBoardCalendarStrip();
      this.bodyEl.createDiv({ cls: "cdh-day-clear", text: "正在整理项目和笔记…", attr: { role: "status" } });
      return;
    }
    if (this.activeTab === "today") {
      this.renderTodayTab();
    } else if (this.activeTab === "board") {
      this.renderBoardTab();
    } else if (this.activeTab === "agenda") {
      this.renderAgendaTab();
    } else if (this.activeTab === "search") {
      this.renderSearchTab();
    } else if (this.activeTab === "team") {
      this.renderTeamTab();
    } else {
      this.renderArchiveTab();
    }
    this.bodyEl.scrollTop = this.activeTab === "search" ? this.searchTop : scroll;
    if (this.activeTab === "board" && this.pendingBoardRestore && this.engine.isMetadataReady) {
      const saved = this.plugin.work.state.board;
      this.pendingBoardRestore = false;
      if (saved) {
        this.bodyEl.scrollTop = saved.top;
        this.restoreBoardPosition(saved);
      }
    } else if (boardPosition) this.restoreBoardPosition(boardPosition);
    if (this.selectedCompanyKey) this.syncSelectedCardHighlight();
  }

  private boardPosition(): BoardPosition {
    const grid = this.bodyEl.querySelector<HTMLElement>(".cdh-kanban-grid");
    const state: BoardPosition = { left: grid?.scrollLeft ?? 0, tops: {} };
    if (this.stackedBoard) return state;
    grid?.querySelectorAll<HTMLElement>(".cdh-kanban-list").forEach(el => {
      state.tops[el.parentElement!.dataset.stage as BoardStage] = el.scrollTop;
    });
    return state;
  }

  private restoreBoardPosition(position: BoardPosition): void {
    if (this.stackedBoard) return;
    const grid = this.bodyEl.querySelector<HTMLElement>(".cdh-kanban-grid");
    if (!grid) return;
    grid.scrollLeft = position.left;
    grid.querySelectorAll<HTMLElement>(".cdh-kanban-list").forEach(el => {
      el.scrollTop = position.tops[el.parentElement!.dataset.stage as BoardStage] ?? 0;
    });
  }

  // ==================== FLOATING LIQUID GLASS ACTION TOAST ====================

  private openToast(): HTMLElement {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.hideToast(), 12000);
    this.toastEl.empty();
    this.toastEl.removeClass("is-hidden");
    return this.toastEl.createDiv({ cls: "cdh-toast-text" });
  }

  private hideToast(): void {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastEl.addClass("is-hidden");
    this.toastEl.empty();
  }

  private closeToastButton(host: HTMLElement): void {
    const close = host.createEl("button", { cls: "cdh-toast-close", attr: { title: "关闭" } });
    setIcon(close, "x");
    close.addEventListener("click", () => this.hideToast());
  }

  /** One finished or moved action. The list has already closed up, so the way back is offered here. */
  private showActionToast(key: string, batch: ActionBatch): void {
    const { before, after } = batch.changes[0];
    const left = this.openToast();
    left.createSpan({ text: before!.due !== after!.due ? `已移到 ${after!.due.slice(5)}` : after!.completedAt ? "已完成" : "已重新打开" });
    left.createSpan({ cls: "cdh-toast-name", text: `「${after!.text}」` });
    const buttons = this.toastEl.createDiv({ cls: "cdh-toast-actions" });
    const undo = buttons.createEl("button", { text: "撤销", cls: "cdh-toast-ghost" });
    const again = () => { undo.disabled = false; if (undo.isConnected && this.toastTimer) window.clearTimeout(this.toastTimer); }; // the bar stays until it can be done
    undo.addEventListener("click", async () => {
      undo.disabled = true;
      try {
        const { restored, editing } = await this.plugin.undoFollowUps(batch);
        if (editing.length) {
          again();
          new Notice("这条行动有未保存的修改，取消后可以再撤销。");
          return;
        }
        if (!restored) new Notice("这条行动之后又有改动，没有撤销。");
      } catch (error) {
        again();
        new Notice(`撤销未保存：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      if (undo.isConnected) this.hideToast();
    });
    this.closeToastButton(buttons);
    const { activeElement, body } = this.rootEl.ownerDocument;
    if (this.selectedCompanyKey === key && activeElement === body) this.drawerEl.querySelector<HTMLElement>(".cdh-action-add")?.focus({ preventScroll: true });
  }

  private showStageActionToast(s: ActionToastState): void {
    const targetMeta = getStageMeta(this.plugin.getVaultMode(), s.targetStage);
    const left = this.openToast();
    const dot = left.createSpan({ cls: "cdh-stage-dot" });
    dot.style.backgroundColor = targetMeta.dotColor;
    left.createSpan({ text: `「${s.companyName}」移至 ` });
    left.createEl("strong", { text: targetMeta.label });
    const sync = this.plugin.devices;
    if (sync.stageOnly || (sync.team && !sync.enabled)) {
      left.createSpan({ cls: "cdh-transfer-note", text: sync.boardStatus || "仅此设备，点工作台名称配对" });
    }

    const btns = this.toastEl.createDiv({ cls: "cdh-toast-actions" });

    if (s.movableCount > 0 && s.targetStage !== "dd") {
      const moveBtn = btns.createEl("button", {
        text: `移动文件 (${s.movableCount})`,
        cls: "cdh-toast-primary",
      });
      moveBtn.addEventListener("click", () => {
        const comp = this.engine.getCompany(s.companyKey);
        this.hideToast();
        if (comp) {
          this.plugin.openFolderMoveModal(comp, s.targetStage, () => {
            this.renderBody();
            if (this.selectedCompanyKey === comp.key) this.renderDrawer();
          });
        }
      });
    }

    const undoBtn = btns.createEl("button", { text: "撤销", cls: "cdh-toast-ghost" });
    undoBtn.addEventListener("click", async () => {
      undoBtn.disabled = true;
      try {
        await this.plugin.restoreCompanyStage(s.companyKey, s.prevStage, s.hadOverride, s.targetStage);
      } catch (error) {
        undoBtn.disabled = false;
        new Notice(error instanceof Error ? error.message : "撤销未保存，请检查写入权限后重试。");
        return;
      }
      this.hideToast();
      this.followMovedCard(s.prevStage);
      this.refreshBehindSheet();
      if (this.selectedCompanyKey === s.companyKey) this.renderDrawer();
      new Notice(`已撤销「${s.companyName}」状态变更`);
    });

    this.closeToastButton(btns);
  }

  private followMovedCard(stage: BoardStage): void {
    if ((!this.stackedBoard && !(mobile && this.split)) || this.activeTab !== "board" || this.boardSubMode !== "kanban") return;
    if (this.boardFilters.stage) this.boardFilters.stage = stage;
    this.phoneLane = stage;
    this.laneLimits.delete(stage);
    delete this.stageTops[stage];
    this.bodyEl.scrollTop = 0;
  }

  private async handleMoveCompanyStage(comp: CompanyEntity, targetStage: BoardStage): Promise<void> {
    const currentStage = this.plugin.getEffectiveStage(comp);
    if (currentStage === targetStage) return;

    let previous: { prevStage: BoardStage; hadOverride: boolean };
    try {
      previous = await this.plugin.setCompanyStage(comp, targetStage);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "看板位置未保存，请检查写入权限后重试。");
      return;
    }
    const movableCount = this.plugin.getMovableFileCount(comp, targetStage);
    this.followMovedCard(targetStage);

    this.refreshBehindSheet();
    if (this.selectedCompanyKey === comp.key) {
      this.renderDrawer();
      this.drawerEl.querySelector<HTMLElement>(".cdh-step-btn.is-active")?.focus({ preventScroll: true });
    }

    this.showStageActionToast({
      companyKey: comp.key,
      companyName: comp.name,
      targetStage,
      ...previous,
      movableCount,
    });
  }

  // ==================== TODAY & CENTERED CALENDAR RAIL ====================

  private renderTodayTab(): void {
    this.renderBoardCalendarStrip();
    const plugin = this.plugin;
    const general = plugin.getVaultMode() === "general";
    const today = localDay();
    const now = Date.now();
    const events = plugin.feed.available && !plugin.calendarData.error ? this.getVisibleCalendarEvents() : [];
    const current = focusMeeting(events, now);
    const pending = events.filter(owedMeeting).reverse();
    const inbox = plugin.inbox.pending;
    const { order, hidden } = plugin.work.today;
    const onRail = new Set<string>();
    if (pending.length && !this.todayCalendarCollapsed) {
      let slots = this.bodyEl.clientWidth >= (phone ? 820 : 1181) ? 2 : 1;
      for (let i = events.length - 1; i >= 0 && slots; i--) {
        if (!events[i].isPast) continue;
        onRail.add(events[i].id);
        slots--;
      }
    }
    const queue = todayQueue(plugin, today, pending, onRail);
    const { late, dueCount } = queue;
    const topics = general && !hidden.includes("projects") ? dailyEigenTopics(plugin) : [];
    const coverage = { projects: queue.folded, paths: new Set(topics.map(item => item.note.path)) };
    const unread = plugin.activity.changes.size;
    const bar = this.bodyEl.createDiv({ cls: "cdh-day-brief" });
    const priority = bar.createEl("button", { cls: "cdh-first-action" });
    const hint = (icon: string, label: string, run: () => void) => {
      addSvgIcon(priority, icon, "cdh-nav-icon");
      priority.createSpan({ text: label });
      addSvgIcon(priority, "chevron-right", "cdh-xs-svg");
      priority.addEventListener("click", run);
    };
    if (current) {
      const when = current.startMs <= now ? "进行中" : `${current.startTime} 开始`;
      hint("calendar-clock", `${when} · ${current.summary}`, () => this.showBrief(current));
    } else if (late) {
      priority.addClass("is-overdue");
      const more = dueCount - late;
      hint("clock", phone ? `逾期 ${late}${more ? ` · 今天 ${more}` : " 项"}` : `${late} 项逾期${more ? `，今天另有 ${more} 项` : ""}`, () => this.openAgenda("actions"));
    } else if (dueCount) hint("list-checks", phone ? `今天 ${dueCount} 项到期` : `今天有 ${dueCount} 项行动到期`, () => this.openAgenda("actions"));
    else if (pending.length) hint("notebook-pen", `${pending.length} 场会议待整理`, () => this.openAgenda("pending"));
    else if (inbox.length) hint("inbox", `${inbox.length} 份资料待整理`, () => this.openInbox());
    else if (unread) hint("bell", `${unread} 个项目有新动态`, () => this.showBoardScope("changes"));
    else hint("list-checks", "查看后续行动", () => this.openAgenda("actions"));
    bar.dataset.focusMeeting = current?.id ?? "";
    const favorites = bar.createEl("button", { cls: "cdh-link-btn cdh-open-favorites", attr: { title: "管理本机常用笔记", "aria-label": "常用笔记" } });
    addSvgIcon(favorites, "bookmark", "cdh-xs-svg");
    favorites.createSpan({ text: "常用" });
    favorites.addEventListener("click", () => new WorkspaceTools(this.plugin, { open: (path, tab) => void this.openNoteFile(path, tab) }).open());
    const weekly = bar.createEl("button", { cls: "cdh-link-btn cdh-week-toggle", attr: { "aria-expanded": String(this.weekOpen) } });
    addSvgIcon(weekly, "calendar-range", "cdh-xs-svg");
    weekly.createSpan({ text: phone ? "回顾" : "工作回顾" });
    const week = this.bodyEl.createDiv({ cls: "cdh-week-review" });
    const toggleWeek = () => {
      weekly.setAttribute("aria-expanded", String(this.weekOpen));
      week.empty();
      if (this.weekOpen) renderWeek(week, plugin, {
        period: this.reviewPeriod, changePeriod: value => { this.reviewPeriod = value; },
        project: key => this.openCompanyDrawer(key, "timeline"), meeting: event => this.showBrief(event),
        open: path => canPreview(path) ? this.preview(path) : void this.openNoteFile(path, false),
        action: (key, id) => this.openAction(key, id),
      });
    };
    if (this.weekOpen) toggleWeek();
    weekly.addEventListener("click", () => { this.weekOpen = !this.weekOpen; toggleWeek(); });
    const customize = bar.createEl("button", { cls: "cdh-link-btn cdh-configure-day", attr: {
      "aria-label": "调整今日布局", "aria-haspopup": "dialog", title: "调整今日模块顺序和显示内容",
    } });
    addSvgIcon(customize, "sliders-horizontal", "cdh-xs-svg");
    customize.createSpan({ text: "布局" });
    customize.addEventListener("click", () => new TodayLayoutModal(plugin, () => {
      if (this.activeTab !== "today" || !this.rootEl.isConnected) return;
      this.renderBody();
      this.bodyEl.querySelector<HTMLElement>(".cdh-configure-day")?.focus({ preventScroll: true });
    }).open());

    const layout = this.bodyEl.createDiv({ cls: "cdh-today-layout" });
    const left = layout.createDiv({ cls: "cdh-day-column" });
    const meeting = (parent: HTMLElement, event: CalendarEventItem) => {
      const row = parent.createDiv({ cls: "cdh-daily-row" });
      const time = row.createDiv({ cls: "cdh-daily-time" });
      time.createSpan({ text: event.dateStr.slice(5) });
      time.createSpan({ text: event.startTime, cls: "cdh-muted-text" });
      const body = row.createEl("button", { cls: "cdh-fr-info cdh-day-meeting" });
      body.createSpan({ cls: "cdh-fr-name", text: event.summary });
      const candidate = event.review?.candidates[0];
      const note = candidate && this.engine.getNote(candidate.path);
      const context = note ? `候选：${note.title}` : event.matchedCompany ? "日程匹配，待核对" : event.calendarName;
      if (context) body.createSpan({ cls: "cdh-muted-text", text: context });
      body.addEventListener("click", () => this.showBrief(event));
      this.addReviewButton(row, event);
    };
    for (const id of order) {
      if (hidden.includes(id)) continue;
      const before = left.childElementCount;
      if (id === "due") {
        const actions = left.createDiv({ cls: "cdh-day-section cdh-today-due" });
        this.actions.renderDue(actions, queue, meeting);
      } else if (id === "projects") {
        if (general) {
          renderEigenDigest(left, plugin, topics, { open: (path, tab) => void this.openNoteFile(path, tab), all: () => {
            this.boardFilters = clearFilters();
            this.eigenRecent = true;
            this.phoneLane = "dd";
            this.focusLane("dd");
          } });
          const digest = left.querySelector<HTMLElement>(".cdh-eigen-digest .cdh-fb-head");
          digest?.createEl("button", { text: "工作台", cls: "cdh-link-btn cdh-open-desk" }).addEventListener("click", () => this.showEigenDesk());
        } else this.renderProjectRadar(left, now, queue);
      } else if (id === "meetings" && queue.meetings.length) {
        const section = left.createDiv({ cls: "cdh-day-section cdh-daily-meetings" });
        const head = section.createDiv({ cls: "cdh-fb-head" });
        head.createSpan({ cls: "cdh-block-title", text: "待核对纪要" });
        head.createEl("button", { cls: "cdh-link-btn", text: `全部 ${pending.length} 场` }).addEventListener("click", () => this.openAgenda("pending"));
        this.pages.draw("meetings", section, queue.meetings, phone ? 2 : 4, group => this.actions.renderGroup(section, group, meeting));
      } else if (id === "inbox" && inbox.length) {
        const intake = left.createDiv({ cls: "cdh-day-section cdh-daily-inbox" });
        const head = intake.createDiv({ cls: "cdh-fb-head" });
        head.createSpan({ text: `待整理文件 · ${inbox.length}`, cls: "cdh-block-title" });
        head.createEl("button", { text: "去归档", cls: "cdh-link-btn" }).addEventListener("click", () => this.openInbox());
        for (const item of inbox.slice(0, 3)) {
          const row = intake.createEl("button", { cls: "cdh-recent-file", attr: { title: item.path } });
          row.createSpan({ text: item.ext.toUpperCase(), cls: "cdh-ext-badge" });
          row.createSpan({ text: item.name, cls: "cdh-fr-name" });
          row.createSpan({ text: formatTimeAgo(item.mtime), cls: "cdh-muted-text" });
          row.addEventListener("click", e => {
            if (canPreview(item.path) && !e.ctrlKey && !e.metaKey) this.preview(item.path);
            else void this.openNoteFile(item.path, e.metaKey || e.ctrlKey);
          });
        }
      } else if (id === "feed") {
        if (phone && before && this.bodyEl.clientWidth < 700) {
          const details = left.createEl("details", { cls: "cdh-phone-feed" });
          details.createEl("summary", { text: unread ? `项目动态 · ${unread} 个项目有更新` : general ? "项目与空间动态" : "团队与项目动态" });
          const host = details.createDiv({ cls: "cdh-day-section" });
          const populate = () => {
            this.feedExpanded = details.open;
            if (details.open && !host.childElementCount) this.activityFeed.render(host, undefined, "", coverage);
            if (!details.open) host.empty();
          };
          details.open = this.feedExpanded;
          if (this.feedExpanded) populate();
          details.addEventListener("toggle", populate);
        } else this.activityFeed.render(left.createDiv({ cls: "cdh-day-section" }), undefined, "", coverage);
      }
      if (left.childElementCount > before) (left.lastElementChild as HTMLElement).dataset.todayBlock = id;
    }
    // When the only other section is an already-folded feed, give remaining
    // deadlines the adjacent column. Narrow panes still read in source order.
    const firstBlock = left.firstElementChild;
    if (firstBlock?.getAttribute("data-today-block") === "due" && queue.focus.length && queue.remaining &&
        (left.childElementCount === 1 || (left.childElementCount === 2 && left.querySelector(".cdh-merged-updates") && !left.querySelector(".cdh-update-row")))) {
      const deadlines = left.createDiv({ cls: "cdh-day-section cdh-other-due" });
      deadlines.append(firstBlock.querySelector(".cdh-due-title")!, firstBlock.querySelector(".cdh-due-groups")!);
      firstBlock.after(deadlines);
    }
    // Keep the same reading and tab order when a wide pane becomes a single
    // column. Empty modules never reserve a slot or leave a divider behind.
    const count = left.childElementCount;
    if (count < 2) {
      layout.addClass("is-single");
      if (!count) left.createDiv({ cls: "cdh-day-clear", text: "暂无可显示的内容。可在「布局」中选择其他模块。" });
    } else {
      const right = layout.createDiv({ cls: "cdh-day-column" });
      const first = left.firstElementChild?.getAttribute("data-today-block");
      // Keep the task queue readable when a long first section sits beside several short sections.
      const full = first === "feed" || (first === "due" && queue.remaining + queue.focus.length >= 2);
      const split = full ? Math.max(1, Math.floor(count / 3)) : Math.ceil(count / 2);
      while (left.childElementCount > split) right.prepend(left.lastElementChild!);
    }
    const resume = this.bodyEl.createDiv({ cls: "cdh-resume" });
    layout.before(resume);
    this.refreshRecents();
  }

  private renderProjectRadar(parent: HTMLElement, now: number, queue: TodayQueue): void {
    const { leads, waiting } = projectRadar(this.plugin, now, phone ? 3 : 5, queue);
    const moved = Object.keys(this.plugin.settings.stageOverrides).length;
    if (!leads.length && !moved) return;
    const section = parent.createDiv({ cls: "cdh-day-section cdh-stage-digest" });
    const head = section.createDiv({ cls: "cdh-fb-head" });
    head.createSpan({ text: "重点项目", cls: "cdh-block-title" });
    if (waiting) head.createEl("button", { cls: "cdh-link-btn", text: `${waiting} 项待跟进` })
      .addEventListener("click", () => this.showBoardScope("quiet"));
    for (const { company, stage, reason } of leads) {
      const row = section.createEl("button", { cls: "cdh-signal-row", attr: { "data-company-key": company.key } });
      const info = row.createSpan({ cls: "cdh-fr-info" });
      info.createSpan({ cls: "cdh-fr-name", text: company.name });
      info.createSpan({ cls: "cdh-muted-text", text: reason });
      row.createSpan({ cls: "cdh-signal-stage", text: getStageMeta("cdh", stage).shortLabel });
      row.addEventListener("click", () => this.openCompanyDrawer(company.key, this.plugin.activity.changes.has(company.key) ? "updates" : "notes"));
    }
    if (moved) section.createEl("button", { cls: "cdh-link-btn cdh-moved-link", text: "查看手动调整的项目" })
      .addEventListener("click", () => this.showBoardScope("moved"));
  }

  private showBoardScope(scope: BoardScope): void {
    this.closeCompanyDrawer();
    this.boardFilters = { ...clearFilters(), scope };
    this.focusLane(null);
  }

  private openInbox(): void {
    this.archiveSection = "queue";
    this.switchTab("archive");
    this.bodyEl.querySelector(".cdh-inbox-query")?.scrollIntoView({ block: "nearest" });
  }

  public restoreTopic(scene: Extract<WorkScene, { kind: "eigen" }>): void {
    const filters = locateEigenTopic(this.plugin, scene.topic);
    if (!filters) { new Notice("主题已变化，请在 Eigen 工作台重新选择。"); return; }
    this.deskFilters = filters;
    this.spaceActivity = false;
    this.resumeTopic = scene;
    this.switchTab("team");
    this.resumeTopic = undefined;
    const row = this.bodyEl.querySelector<HTMLElement>(".is-restored-topic");
    if (row) {
      this.bodyEl.scrollTop += row.getBoundingClientRect().top - this.bodyEl.getBoundingClientRect().top - 12;
      row.querySelector<HTMLElement>(".cdh-eigen-sources")?.focus({ preventScroll: true });
    }
  }
  private showEigenDesk(): void {
    this.spaceActivity = false;
    this.switchTab("team");
    this.bodyEl.scrollTop = 0;
  }
  private refreshRecents(): void {
    const bar = this.bodyEl?.querySelector<HTMLElement>(".cdh-resume");
    if (!bar) return;
    bar.empty();
    const work = this.plugin.work;
    const state = work.state;
    if (!state.favorites.length && !state.edited.length && !state.views.length && !state.recent.length && !state.search && !state.searches.length && !state.board && !work.scenes.last && !work.scenes.items.length) return;
    bar.createSpan({ cls: "cdh-resume-label", text: "继续工作" });
    const list = bar.createDiv({ cls: "cdh-resume-list" });
    const add = (label: string, icon: string, title: string, run: () => void, stage?: string) => {
      const button = list.createEl("button", { cls: "cdh-resume-btn", attr: { title } });
      addSvgIcon(button, icon, "cdh-xs-svg");
      button.createSpan({ cls: "cdh-resume-name", text: label });
      if (stage) button.createSpan({ cls: "cdh-resume-stage", text: stage });
      button.addEventListener("click", run);
    };
    const mode = this.plugin.getVaultMode(), projects = [...new Set(state.recent.filter(entry => entry.kind === "project").map(entry => this.engine.getCompany(entry.id)?.key))].filter(key => key !== undefined); // two old entries can be one card now
    const project = (id: string) => {
      const company = this.engine.getCompany(id)!;
      add(company.name, "folder-open", `打开档案：${company.name}`, () => this.openCompanyDrawer(id), getStageMeta(mode, this.plugin.getEffectiveStage(company)).shortLabel);
    };
    const rest = new Set(projects.slice(4));
    for (const key of projects.slice(0, 4)) project(key);
    const scenes = work.scenes;
    if (scenes.items.length || scenes.last) {
      add("工作现场", "compass", "管理本机工作现场", () => this.navigate());
      const last = scenes.last;
      if (last) add(`上次${sceneKind(last)}`, "history", sceneTitle(this.plugin, last), () => {
        if (last === scenes.last) this.plugin.resumeScene(last, undefined, this);
        else this.refreshRecents();
      });
      for (const item of scenes.items.slice(0, 3)) add(item.name, "bookmark", sceneTitle(this.plugin, item.scene), () => {
        if (scenes.items.includes(item)) this.plugin.resumeScene(item.scene, undefined, this);
        else this.refreshRecents();
      });
    }
    const displayed = new Set<string>();
    const noteButton = (path: string, icon: string, prefix = "") => {
      if (displayed.has(path)) return;
      const title = this.engine.getNote(path)?.title ?? this.app.vault.getFileByPath(path)?.basename;
      if (!title) return;
      displayed.add(path);
      add(prefix + title, icon, path, () => void this.openNoteFile(path, !mobile));
    };
    for (const path of work.state.favorites) noteButton(path, "star");
    for (const path of work.state.edited.slice(0, 3)) noteButton(path, "pencil", "续写 · ");
    for (const view of work.state.views) add(view.name, "kanban", `恢复视图：${view.name}`, () => this.applyPreset(view));
    for (const saved of work.state.searches.slice(0, 3)) add(saved.name, "search", `运行常用检索：${saved.name}`, () => {
      this.searchBodyEnabled = saved.filter.includeBody === true;
      this.jumpToSearch(saved.filter, saved.scope);
    });
    const saved = work.state.board;
    add(saved ? "上次看板" : "打开看板", "kanban", "返回看板筛选、页码和滚动位置", () => this.switchTab("board"));
    const search = work.state.search;
    if (search) add("上次检索", "search", search.filter.query || "恢复检索条件", () => {
      this.filter = { ...search.filter };
      this.searchScope = search.scope ?? (search.filter.groupByCompany ? "company" : "note");
      this.searchPage = search.page;
      this.searchTop = search.top;
      this.switchTab("search");
    });
    for (const entry of work.state.recent) {
      if (entry.kind !== "project") noteButton(entry.id, "file-text");
      else {
        const key = this.engine.getCompany(entry.id)?.key;
        if (key && rest.delete(key)) project(key);
      }
    }
    if (search || work.state.recent.length || work.state.edited.length || scenes.last) {
      const clear = list.createEl("button", { cls: "cdh-link-btn cdh-clear-recents", text: "清除记录", attr: { title: "清除最近项目、检索、编辑记录和上次现场，保留具名现场与常用" } });
      clear.addEventListener("click", () => {
        work.clearRecent();
        this.plugin.mobileHome?.forgetFile();
        this.filter = { ...INITIAL_SEARCH };
        this.searchScope = "all";
        this.searchPage = 1;
        this.searchTop = 0;
        this.refreshRecents();
      });
    }
  }

  private preview(path: string): void {
    if (this.desk && path.toLowerCase().endsWith(".md")) { void this.desk.reference(path); return; }
    openFilePreview(this.plugin, path, (original, tab) => void this.openNoteFile(original, tab));
  }

  public showBrief(event: CalendarEventItem, actionProject?: string): void {
    openMeetingBrief(this.plugin, event, {
      actionProject,
      open: (path, tab) => void this.openNoteFile(path, tab),
      preview: path => this.preview(path),
      project: key => this.openCompanyDrawer(key),
      openAction: (key, id) => this.openAction(key, id),
      followUp: (key, item) => this.followMeeting(key, item),
      join: item => this.joinMeeting(item),
    });
  }

  /** The one way to the form of an action, or to the draft that is in its way. The form on screen must always be the one that is kept,
   * so it is drawn where the project is shown now. A menu can outlive the list it was opened from. */
  private openAction(key: string, id: string): void {
    const company = this.engine.getCompany(key);
    if (!company) { new Notice("项目已变更，请重新确认。"); return; }
    if (!this.actions.edit(key, id) && !this.actions.hasDraft(key)) return;
    const slot = this.selectedCompanyKey === key && this.drawerEl.querySelector<HTMLElement>(".cdh-follow-ups");
    if (slot) this.actions.renderProject(slot, company);
    else this.openCompanyDrawer(key);
    this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
  }

  private followMeeting(key: string, event: CalendarEventItem): void {
    if (!this.engine.getCompany(key)) { new Notice("项目已变更，请重新确认。"); return; }
    const review = event.review;
    const note = review?.state === "linked" && review.path ? this.engine.getNote(review.path) : undefined;
    const source = note && (!note.companyKey || note.companyKey === key) ? { path: note.path, label: note.title, mtime: note.mtime } : undefined;
    const started = this.actions.start(key, source, `跟进：${event.summary}`, event.id);
    this.openCompanyDrawer(key);
    const input = this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text");
    input?.focus();
    if (started) input?.select();
  }

  private addReviewButton(host: HTMLElement, event: CalendarEventItem): void {
    if (!event.review) return;
    const labels = { pending: "核对纪要", candidate: "核对候选", skipped: event.review.decidedIn ? "查看" : "恢复", linked: "查看关联" };
    const compact = phone && host.classList.contains("cdh-cc-actions");
    const label = labels[event.review.state];
    const button = host.createEl("button", { cls: "cdh-cc-btn cdh-review-btn", text: compact ? label.slice(0, 2) : label,
      attr: { "aria-label": `${labels[event.review.state]}：${event.summary}` } });
    button.addEventListener("click", () => new MeetingReviewModal(this.plugin, event,
      (key, item) => this.followMeeting(key, item)).open());
  }

  private openAgenda(scope: AgendaScope, date: string | null = null, filter: ActionFilter = "open"): void {
    this.agendaScope = scope;
    this.agendaFocus = undefined;
    this.actions.filter = filter;
    this.agendaSelectedDate = date;
    this.switchTab("agenda");
    this.bodyEl.scrollTop = 0;
    this.bodyEl.querySelector<HTMLElement>(".cdh-agenda-tools .is-active")?.focus({ preventScroll: true });
  }

  private stopRailLayout(): void {
    this.railObserver?.disconnect();
    this.railObserver = undefined;
    this.railStyles?.disconnect();
    this.railStyles = undefined;
  }

  private refreshCalendarStrip(): void {
    this.stopRailLayout();
    this.bodyEl.querySelector(".cdh-cal-section")?.remove();
    this.renderBoardCalendarStrip();
  }

  private addCalendarTime(host: HTMLElement): void {
    const label = this.plugin.feed.describe(this.plugin.calendarData.fetchedAt);
    if (label) this.setCalendarTime(host.createSpan({ cls: "cdh-sync-stamp" }), label);
  }

  private setCalendarTime(stamp: HTMLElement, label: string): void {
    const offline = !macCalendar && !navigator.onLine;
    const text = `${offline ? "离线 · " : ""}${label}`;
    if (stamp.textContent !== text) stamp.setText(text);
    stamp.toggleClass("is-stale", offline || label.includes("过期") || label.includes("快照"));
  }

  private refreshClock(): void {
    const data = this.plugin.calendarData;
    const brief = this.bodyEl.querySelector<HTMLElement>(".cdh-day-brief");
    if (brief && brief.dataset.focusMeeting !== (focusMeeting(data.events, Date.now())?.id ?? "")) this.scheduleRender();
    const stamp = this.bodyEl.querySelector<HTMLElement>(".cdh-sync-stamp");
    if (stamp) this.setCalendarTime(stamp, this.plugin.feed.describe(data.fetchedAt));
    const source = this.bodyEl.querySelector<HTMLElement>(".cdh-calendar-source");
    if (source) source.setText(calendarSource(this.plugin));
    this.bodyEl.querySelectorAll<HTMLElement>("[data-meeting-time]").forEach(el => {
      const event = data.events.find(item => item.id === el.dataset.meetingTime);
      if (!event) return;
      const text = formatRelativeDay(event);
      if (el.textContent !== text) el.setText(text);
    });
  }

  private joinMeeting(event: CalendarEventItem): void {
    const url = mobile ? safeMeetingUrl(event.meetingUrl) : event.meetingUrl;
    if (url && Date.now() < event.endMs) window.open(url, "_blank", "noopener,noreferrer");
    else new Notice("会议已结束或链接不可用，请刷新日程。");
  }

  private renderBoardCalendarStrip(): void {
    const daily = this.activeTab === "today";
    if (!daily && (!this.plugin.feed.available || this.boardFocus || !this.plugin.settings.showCalendarStripOnBoard)) return;
    const collapsed = daily ? this.todayCalendarCollapsed : this.calendarStripCollapsed;
    if (phone && !daily && collapsed) return;
    const events = this.getVisibleCalendarEvents();
    const pastEvents = events.filter((e) => e.isPast).slice(phone ? -3 : -6);
    const upcoming = events.filter(e => !e.isPast);
    const upcomingEvents = upcoming.slice(0, phone ? 4 : 7);
    const unarchivedCount = events.filter(owedMeeting).length;
    const section = this.bodyEl.createDiv({ cls: "cdh-cal-section" });
    if (daily || phone) this.bodyEl.prepend(section);
    else this.bodyEl.querySelector(".cdh-metrics-ribbon")?.after(section);
    const head = section.createDiv({ cls: "cdh-sec-head" });

    const left = head.createDiv({ cls: "cdh-kh-left" });
    const today = localDay();
    const todayCount = events.filter(event => event.dateStr === today).length;
    const title = daily && this.plugin.calendarData.fetchedAt && !this.plugin.calendarData.error
      ? `${Number(today.slice(5, 7))} 月 ${Number(today.slice(8))} 日  周${formatWeekdayShort(today)} · ${todayCount ? `今天 ${todayCount} 场` : "今天暂无日程"}`
      : "近期日程";
    const shortDate = `${Number(today.slice(5, 7))}月${Number(today.slice(8))}日 周${formatWeekdayShort(today)}`;
    left.createSpan({ text: phone && daily ? shortDate : title, cls: "cdh-sec-title" });
    if (!this.plugin.feed.available) {
      left.empty();
      left.createSpan({ text: `${Number(today.slice(5, 7))} 月 ${Number(today.slice(8))} 日  周${formatWeekdayShort(today)}`, cls: "cdh-sec-title" });
      const connect = head.createEl("button", { cls: "cdh-link-btn cdh-calendar-source", text: calendarSource(this.plugin),
        attr: { "aria-label": "日程来源与配对", "aria-haspopup": "dialog" } });
      connect.addEventListener("click", () => new CalendarAccess(this.plugin).open());
      return;
    }
    if (!phone && unarchivedCount > 0) {
      const pending = left.createEl("button", { text: `${unarchivedCount} 场待归档`, cls: "cdh-micro-badge is-amber" });
      pending.addEventListener("click", () => this.openAgenda("pending"));
    }
    if (!phone && upcomingEvents.length > 0) {
      const next = left.createEl("button", { text: `接下来 ${upcoming.length} 场`, cls: "cdh-micro-badge is-neutral" });
      next.addEventListener("click", () => this.openAgenda("upcoming"));
    }

    const right = head.createDiv({ cls: "cdh-cal-strip-actions" });

    let trackEl: HTMLElement | null = null;
    let nowAnchorEl: HTMLElement | null = null;
    let previous: HTMLButtonElement | undefined;
    let next: HTMLButtonElement | undefined;
    const motion = this.rootEl.ownerDocument.defaultView!.matchMedia("(prefers-reduced-motion: reduce)");
    const syncPanButtons = () => {
      if (!trackEl || !previous || !next) return;
      previous.disabled = trackEl.scrollLeft <= 1;
      next.disabled = trackEl.scrollLeft + trackEl.clientWidth >= trackEl.scrollWidth - 1;
    };
    const centerOnNow = (smooth: boolean) => {
      if (!trackEl || !nowAnchorEl || !trackEl.clientWidth || !trackEl.isConnected) return;
      const rect = trackEl.getBoundingClientRect();
      const anchor = nowAnchorEl.getBoundingClientRect();
      const left = trackEl.scrollLeft + anchor.left - rect.left + (anchor.width - rect.width) / 2;
      trackEl.scrollTo({ left, behavior: smooth && !motion.matches ? "smooth" : "instant" });
      syncPanButtons();
    };
    const pan = (dir: number) => {
      if (!trackEl) return;
      const width = trackEl.querySelector<HTMLElement>(".cdh-cal-card")?.offsetWidth ?? trackEl.clientWidth;
      trackEl.scrollBy({ left: dir * (width + 10), behavior: motion.matches ? "instant" : "smooth" });
    };
    if (!collapsed && (pastEvents.length > 0 || upcomingEvents.length > 0)) {
      const navBtns = right.createDiv({ cls: "cdh-cal-pan-group" });
      const prevBtn = navBtns.createEl("button", { cls: "cdh-pan-btn", attr: { title: "查看过去日程" } });
      setIcon(prevBtn, "chevron-left");
      previous = prevBtn;
      prevBtn.setAttribute("aria-label", prevBtn.title);
      prevBtn.addEventListener("click", () => pan(-1));

      const todayBtn = navBtns.createEl("button", { text: "今天", cls: "cdh-pan-today" });
      todayBtn.title = "将今天移回中央 (Home)";
      todayBtn.addEventListener("click", () => centerOnNow(true));

      const nextBtn = navBtns.createEl("button", { cls: "cdh-pan-btn", attr: { title: "查看未来日程" } });
      setIcon(nextBtn, "chevron-right");
      next = nextBtn;
      nextBtn.setAttribute("aria-label", nextBtn.title);
      nextBtn.addEventListener("click", () => pan(1));
    }

    const allBtn = right.createEl("button", { text: phone ? "全部" : "全部日程", cls: "cdh-link-btn", attr: { "aria-label": "全部日程" } });
    addSvgIcon(allBtn, "chevron-right", "cdh-xs-svg");
    allBtn.addEventListener("click", () => this.openAgenda("all"));

    const toggleBtn = right.createEl("button", {
      cls: "cdh-collapse-btn",
      attr: { title: collapsed ? "展开日程" : "收起日程" },
    });
    toggleBtn.setAttribute("aria-expanded", String(!collapsed));
    setIcon(toggleBtn, collapsed ? "chevron-down" : "chevron-up");
    toggleBtn.addEventListener("click", () => {
      if (daily) this.todayCalendarCollapsed = !collapsed;
      else {
        this.calendarStripCollapsed = !collapsed;
        this.saveDisplay();
      }
      if (phone || daily) this.renderBody();
      else this.refreshCalendarStrip();
      this.bodyEl.querySelector<HTMLElement>(".cdh-collapse-btn")?.focus({ preventScroll: true });
    });

    if (collapsed) return;
    this.addCalendarTime(phone ? left : section);

    if (this.plugin.calendarData.error) {
      const warning = section.createDiv({ text: this.plugin.calendarData.error, cls: "cdh-cal-error" });
      const retry = warning.createEl("button", { cls: "cdh-link-btn", text: "重试" });
      retry.addEventListener("click", () => void this.plugin.refreshCalendar(true));
      return;
    }

    const addToday = (parent: HTMLElement) => {
      const label = `查看今天的日程，${todayCount} 场`;
      const day = parent.createEl("button", { cls: "cdh-now-divider", attr: { title: label, "aria-label": label } });
      day.createSpan({ text: `${Number(today.slice(5, 7))} 月`, cls: "cdh-now-month" });
      day.createSpan({ text: String(Number(today.slice(8))), cls: "cdh-now-day" });
      day.createSpan({ text: `今天 · 周${formatWeekdayShort(today)}`, cls: "cdh-now-chip" });
      if (todayCount) day.createSpan({ text: `${todayCount} 场`, cls: "cdh-now-count" });
      day.addEventListener("click", () => this.openAgenda("all", today));
      return day;
    };
    if (!events.length) {
      const empty = section.createDiv({ cls: "cdh-cal-empty-day" });
      addToday(empty);
      empty.createSpan({ text: this.plugin.calendarData.fetchedAt ? "近期暂无日程" : "正在读取日历…", cls: "cdh-muted-text" });
      return;
    }
    const track = section.createDiv({ cls: "cdh-cal-rail-track", attr: { role: "region", "aria-label": "近期日程时间轴", tabindex: "0" } });
    trackEl = track;
    track.style.setProperty("--past-count", String(pastEvents.length));
    track.style.setProperty("--next-count", String(Math.max(1, upcomingEvents.length)));
    if (!phone) track.addEventListener("scroll", syncPanButtons, { passive: true });
    track.addEventListener("keydown", e => {
      if (e.key === "Home") {
        e.preventDefault();
        centerOnNow(true);
      }
    });

    const renderRichCard = (ev: CalendarEventItem) => {
      const rel = formatRelativeDay(ev);
      const isLive = rel === "进行中";
      const place = detectPlatformOrLocation(ev);

      const card = track.createDiv({
        cls: `cdh-cal-card ${
          owedMeeting(ev)
            ? "is-past-todo"
            : ev.isPast
            ? "is-past-done"
            : isLive
            ? "is-live"
            : ev.isToday
            ? "is-today"
            : ""
        }`,
      });

      const r1 = card.createDiv({ cls: "cdh-cc-top" });
      const timeWrap = r1.createDiv({ cls: "cdh-kh-left" });
      const dot = timeWrap.createSpan({ cls: "cdh-stage-dot-sm" });
      dot.style.backgroundColor = owedMeeting(ev)
        ? "#ff9f0a"
        : isLive || ev.isToday
        ? "#34c759"
        : ev.isPast
        ? "var(--cdh-ink-3)"
        : ev.calendarColor || "#0a84ff";
      const timeRange = ev.allDay
        ? `${ev.dateStr.slice(5)} · 全天`
        : `${ev.dateStr.slice(5)} · ${ev.startTime}${ev.endTime && !phone ? `–${ev.endTime}` : ""}`;
      timeWrap.createSpan({ text: timeRange, cls: "cdh-cc-time" });

      if (ev.review) {
        const mark = owedMeeting(ev) ? "is-amber" : ev.review.state === "linked" ? "is-green" : "is-neutral";
        r1.createSpan({ text: reviewLabel(ev.review), cls: `cdh-micro-badge ${mark}` });
      } else if (isLive) {
        r1.createSpan({ text: "进行中", cls: "cdh-micro-badge is-live" });
      } else {
        r1.createSpan({
          text: rel, attr: { "data-meeting-time": ev.id },
          cls: `cdh-micro-badge ${ev.isToday ? "is-green" : "is-neutral"}`,
        });
      }

      const detail = card.createEl("button", { text: ev.summary, cls: phone ? "cdh-phone-meeting" : "cdh-cc-title",
        attr: { title: ev.summary, "aria-label": `会议简报：${ev.summary}`, "aria-haspopup": "dialog" } });
      detail.addEventListener("click", () => this.showBrief(ev));

      const r3 = card.createDiv({ cls: "cdh-cc-context" });
      if (!phone && ev.matchedCompany) {
        const comp = ev.matchedCompany;
        const matchBtn = r3.createEl("button", {
          cls: "cdh-cc-match-btn",
          attr: { title: `查看「${comp.name}」档案` },
        });
        const eff = this.plugin.getEffectiveStage(comp);
        const cDot = matchBtn.createSpan({ cls: "cdh-stage-dot-sm" });
        cDot.style.backgroundColor = getStageMeta(this.plugin.getVaultMode(), eff).dotColor;
        matchBtn.createSpan({ text: `${comp.name} · ${comp.noteCount} 篇` });
        matchBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.openCompanyDrawer(comp.key);
        });
      }
      if (!phone && place && (!ev.meetingUrl || ev.isPast)) {
        const pChip = r3.createSpan({ cls: "cdh-cc-place" });
        addSvgIcon(pChip, place.isOnline ? "video" : "map-pin", "cdh-xs-svg");
        pChip.createSpan({ text: place.label });
      } else if (!ev.matchedCompany && ev.calendarName && ev.calendarName !== "日历") {
        r3.createSpan({ text: ev.calendarName, cls: "cdh-muted-text" });
      }

      const r4 = card.createDiv({ cls: "cdh-cc-actions" });
      if (ev.isPast) {
        if (ev.review) this.addReviewButton(r4, ev);
        if (ev.review?.state !== "skipped") {
          const label = ev.review?.state === "linked" ? "补充纪要" : "上传纪要";
          const upload = r4.createEl("button", { cls: "cdh-cc-btn", attr: { "aria-label": label } });
          addSvgIcon(upload, "upload-cloud", "cdh-xs-svg");
          upload.createSpan({ text: label });
          upload.addEventListener("click", () => this.plugin.openIntakeModal({ meetingId: ev.id, company: ev.matchedCompany?.name, date: ev.dateStr, titleHint: ev.summary }));
        }
      } else {
        if (ev.meetingUrl) {
          const jBtn = r4.createEl("button", { cls: "cdh-cc-btn is-join" });
          addSvgIcon(jBtn, "video", "cdh-xs-svg");
          jBtn.createSpan({ text: !phone && place?.isOnline ? `加入${place.label}` : "入会" });
          jBtn.setAttribute("aria-label", place?.isOnline ? `加入${place.label}` : "入会");
          jBtn.addEventListener("click", () => this.joinMeeting(ev));
        }
        const prep = r4.createEl("button", { text: isLive ? "记录" : phone ? "准备" : "会前准备", cls: "cdh-cc-btn cdh-local-brief",
          attr: { "aria-label": `${isLive ? "快速记录" : "会前准备"}：${ev.summary}` } });
        prep.addEventListener("click", () => {
          if (!isLive) this.showBrief(ev);
          else this.plugin.openIntakeModal({ meetingId: ev.id, company: ev.matchedCompany?.name, date: ev.dateStr, titleHint: ev.summary });
        });
      }
    };

    for (const ev of pastEvents) renderRichCard(ev);

    nowAnchorEl = addToday(track);

    if (upcomingEvents.length === 0) {
      const freeCard = track.createDiv({ cls: "cdh-cal-free-card" });
      addSvgIcon(freeCard, "check-circle-2", "cdh-nav-icon");
      const txt = freeCard.createDiv();
      txt.createDiv({ text: "暂无后续日程", cls: "cdh-cc-title" });
      if (unarchivedCount) {
        const review = txt.createEl("button", { text: `整理 ${unarchivedCount} 场会议`, cls: "cdh-link-btn" });
        review.addEventListener("click", () => this.openAgenda("pending"));
      }
    } else {
      for (const ev of upcomingEvents) renderRichCard(ev);
    }

    // During startup a restored Obsidian leaf can be detached or have zero width.
    // Wait for its real pane size; later resizes also change the number of visible meetings.
    this.railObserver = new ResizeObserver(() => centerOnNow(false));
    this.railObserver.observe(track);
    this.railObserver.observe(nowAnchorEl);
    // On plugin reload Obsidian can inject its stylesheet after the leaf
    // mounts. Hidden desktop windows suspend ResizeObserver until revealed.
    const doc = track.ownerDocument;
    if (!mobile && doc.hidden) {
      const styled = () => track.isConnected && !!doc.defaultView!.getComputedStyle(track).getPropertyValue("--pivot");
      if (styled()) centerOnNow(false);
      else {
        this.railStyles = new MutationObserver(() => {
          if (!styled()) return;
          this.railStyles?.disconnect();
          this.railStyles = undefined;
          centerOnNow(false);
        });
        this.railStyles.observe(doc.head, { childList: true });
      }
    }
  }

  // ==================== TAB 1: 投资看板 / 全库总控看板 ====================

  private renderBoardMetrics(board: Board): void {
    const mode = this.plugin.getVaultMode();
    const general = mode === "general";
    const stats = this.engine.getStats();
    const inbox = this.plugin.inbox.pending.length;
    const ribbon = this.bodyEl.createDiv({ cls: "cdh-metrics-ribbon" });
    const stageMetric = (stage: BoardStage, label: string, sub: string) => {
      const lane = board.lanes.get(stage)!;
      this.createMetricCell(ribbon, label, String(lane.visible), sub, getStageMeta(mode, stage).dotColor, () => {
        if (general && stage === "portfolio" && lane.total === 1) {
          const personal = this.engine.getAllCompanies().find(c => this.plugin.getEffectiveStage(c) === stage);
          if (personal) this.openCompanyDrawer(personal.key);
          return;
        }
        this.boardFilters = clearFilters();
        this.focusLane(stage);
      });
    };
    if (general) {
      let eigen = 0;
      for (const note of this.engine.getAllNotes()) if (!note.isIndexOrUtility && note.space === "Eigen") eigen++;
      stageMetric("active", "CDH 重点推进", `含历史 ${board.lanes.get("active")!.total} 项`);
      stageMetric("dd", "Eigen Partner", "个工作流");
      this.createMetricCell(ribbon, "Eigen 资料", String(eigen), "篇笔记", SPACE_META.Eigen.color,
        () => this.jumpToSearch({ space: "Eigen", groupByCompany: false }));
      stageMetric("portfolio", "个人一级投资", "直投项目");
    } else {
      stageMetric("active", "在手立项", `另有 ${board.lanes.get("dd")!.total} 家跟进`);
      stageMetric("portfolio", "投后管理", "已投企业");
      this.createMetricCell(ribbon, "近 30 天活跃", String(stats.activeCompanies30d), `${stats.notes30d} 篇笔记`, "#ff9f0a",
        () => this.jumpToSearch({ days: 30 }));
      this.createMetricCell(ribbon, "跨成员协作", String(stats.crossMemberCompanies), "共同覆盖", "#af52de",
        () => this.jumpToSearch({ member: "cross" }));
    }
    this.createMetricCell(ribbon, "近 7 天更新", String(stats.notes7d), inbox ? `Inbox 待整理 ${inbox}` : "篇笔记", "var(--cdh-action)", () => {
      this.archiveFeedFilter = "all";
      this.archiveDays = 7;
      this.switchTab("archive");
    });

  }

  private toggleBoardFocus(): void {
    this.boardFocus = !this.boardFocus;
    this.renderBody();
    this.bodyEl.scrollTop = 0;
    this.bodyEl.querySelector<HTMLElement>(".cdh-board-focus")?.focus({ preventScroll: true });
  }

  private applyPreset(preset: BoardPreset): void {
    this.closeCompanyDrawer();
    if (this.activeTab !== "board") {
      this.captureWorkspace();
      this.tabTops.set(this.activeTab, this.bodyEl.scrollTop);
    }
    const stages = getBoardStageOrder(this.plugin.getVaultMode());
    this.boardFilters = { ...preset.filters };
    if (this.boardFilters.stage && !stages.includes(this.boardFilters.stage)) this.boardFilters.stage = null;
    this.boardSort = preset.sort;
    this.boardSubMode = preset.mode;
    this.eigenRecent = preset.eigenRecent;
    this.heatmapSelectedSector = preset.sector;
    this.heatmapSelectedSubsector = preset.subsector;
    this.phoneLane = preset.lane;
    this.compact = preset.compact;
    this.filtersExpanded = this.pendingBoardRestore = false;
    this.resetBoardPages();
    this.activeTab = this.plugin.work.state.home = "board";
    this.updateNavActive();
    this.saveDisplay();
    this.renderBody();
    this.bodyEl.scrollTop = 0;
    this.restoreBoardPosition({ left: 0, tops: {} });
    this.captureWorkspace();
    this.bodyEl.querySelector<HTMLElement>(this.stackedBoard ? ".cdh-filter-toggle" : ".cdh-views-btn")?.focus({ preventScroll: true });
  }

  private setBoardView(id: BoardSubMode): void {
    if (id === this.boardSubMode) return;
    this.boardSubMode = id;
    // A stage focus is valid in the list and on the board. Heat maps span all stages.
    if (id === "sectors") this.boardFilters.stage = null;
    this.resetBoardPages();
    this.pendingBoardRestore = false;
    this.renderBody();
    this.captureWorkspace();
    const quick = this.bodyEl.querySelector<HTMLElement>(".cdh-phone-view");
    (quick?.offsetWidth ? quick : this.bodyEl.querySelector<HTMLElement>(".cdh-board-toolbar .is-active"))?.focus({ preventScroll: true });
  }

  public openList(scope?: BoardScope): void {
    if (this.activeTab !== "board") this.captureWorkspace();
    this.closeCompanyDrawer();
    this.boardSubMode = "list";
    if (scope) this.boardFilters = { ...clearFilters(), scope };
    this.pendingBoardRestore = false;
    this.resetBoardPages();
    this.activeTab = this.plugin.work.state.home = "board";
    this.updateNavActive();
    this.renderBody();
    this.bodyEl.scrollTop = 0;
    this.captureWorkspace();
  }

  private changeListStage(company: CompanyEntity, button: HTMLButtonElement): void {
    const mode = this.plugin.getVaultMode(), from = this.plugin.getEffectiveStage(company);
    const menu = new Menu();
    for (const stage of getBoardStageOrder(mode)) {
      if (stage === from) continue;
      menu.addItem(item => item.setTitle(`移至${getStageMeta(mode, stage).label}`).setIcon("columns-3").onClick(() => {
        const fresh = this.engine.getCompany(company.key);
        if (!button.isConnected || !fresh || !this.plugin.profile.current || this.plugin.getVaultMode() !== mode || this.plugin.getEffectiveStage(fresh) !== from) {
          new Notice("项目位置已变化，请刷新后重选。"); return;
        }
        void this.handleMoveCompanyStage(fresh, stage);
      }));
    }
    this.showActions(menu, button);
  }

  private renderBoardTab(): void {
    this.boardDay = localDay();
    const general = this.plugin.getVaultMode() === "general";
    const board = this.getBoard();
    if (!this.boardFocus) {
      if (!phone) this.renderBoardMetrics(board);
      this.renderBoardCalendarStrip();
    }
    const toolbar = this.bodyEl.createDiv({ cls: "cdh-subtoolbar cdh-board-toolbar" });
    const phoneBar = phone ? toolbar.createDiv({ cls: "cdh-phone-board-bar" }) : null;
    toolbar.toggleClass("is-heatmap", this.boardSubMode === "sectors");
    const left = toolbar.createDiv({ cls: "cdh-toolbar-left" });
    const seg = left.createDiv({ cls: "cdh-seg-group" });
    const switchMode = (id: BoardSubMode, icon: string, label: string) => {
      const active = this.boardSubMode === id;
      const btn = seg.createEl("button", {
        cls: `cdh-seg-btn ${active ? "is-active" : ""}`, attr: { "aria-pressed": String(active) },
      });
      addSvgIcon(btn, icon, "cdh-nav-icon");
      btn.createSpan({ text: label });
      btn.addEventListener("click", () => this.setBoardView(id));
    };
    switchMode("kanban", "kanban", general ? "总控看板" : "阶段看板");
    switchMode("list", "list", "项目清单");
    switchMode("sectors", "grid-2x2", general ? "领域热力图" : "赛道热力图");
    if (mobile) {
      const list = this.boardSubMode === "list";
      const toggle = (phoneBar ?? left).createEl("button", { cls: "cdh-phone-view", attr: {
        "aria-label": list ? "切换到看板" : "切换到项目清单", title: list ? "看板" : "项目清单",
      } });
      setIcon(toggle, list ? "kanban" : "list");
      toggle.addEventListener("click", () => this.setBoardView(list ? "kanban" : "list"));
    }
    const focus = (phoneBar && this.boardFocus ? phoneBar : left).createEl("button", { cls: "cdh-queue-btn cdh-board-focus", attr: {
      "aria-pressed": String(this.boardFocus), title: this.boardFocus ? "退出专注 (Esc)" : "隐藏顶部统计和日程，专注看板",
    } });
    addSvgIcon(focus, this.boardFocus ? "minimize" : "maximize", "cdh-nav-icon");
    focus.createSpan({ text: this.boardFocus ? "退出专注" : "专注" });
    focus.addEventListener("click", () => this.toggleBoardFocus());
    if (!phone) {
      const queue = left.createDiv({ cls: "cdh-queue-links" });
      const tasks = this.actions.entries(false);
      const today = this.boardDay;
      const overdue = tasks.filter(({action}) => action.due && action.due < today).length;
      const follow = queue.createEl("button", { cls: `cdh-queue-btn cdh-open-actions ${overdue ? "is-overdue" : ""}`,
        attr: { title: `全部 ${tasks.length} 条待办，${overdue} 条已逾期` } });
      addSvgIcon(follow, "list-checks", "cdh-nav-icon");
      follow.createSpan({ text: overdue ? `逾期 ${overdue}` : tasks.length ? `待办 ${tasks.length}` : "待办" });
      follow.addEventListener("click", () => this.openAgenda("actions"));
      const hasUpdates = this.plugin.activity.changes.size;
      const isChanges = this.boardFilters.scope === "changes";
      const updates = queue.createEl("button", { cls: `cdh-queue-btn cdh-open-updates ${hasUpdates ? "has-updates" : ""}`,
        attr: { "aria-pressed": String(isChanges), title: "筛选有未读笔记或附件的项目" } });
      addSvgIcon(updates, "bell", "cdh-nav-icon");
      updates.createSpan({ text: hasUpdates ? `动态 ${hasUpdates}` : "动态" });
      updates.addEventListener("click", () => {
        this.boardFilters = clearFilters();
        if (updates.getAttribute("aria-pressed") !== "true") this.boardFilters.scope = "changes";
        this.focusLane(null);
        this.bodyEl.querySelector<HTMLElement>(".cdh-open-updates")?.focus({ preventScroll: true });
      });
      if (!mobile && this.boardSubMode === "kanban" && !this.boardFilters.stage) {
        const reset = queue.createEl("button", { cls: "cdh-queue-btn cdh-layout-reset", attr: { "aria-label": "还原全部列宽并展开折叠列" } });
        addSvgIcon(reset, "rotate-ccw", "cdh-xs-svg");
        reset.createSpan({ text: "还原布局" });
        reset.addEventListener("click", () => {
          this.laneLayout.reset();
          this.renderBoardContentOnly();
          this.bodyEl.querySelector<HTMLElement>(".cdh-lane-title")?.focus({ preventScroll: true });
        });
      }
    }
    const views = left.createEl("button", { cls: "cdh-queue-btn cdh-views-btn", attr: { "aria-haspopup": "dialog", title: "保存当前筛选或切换已保存的视图" } });
    addSvgIcon(views, "bookmark", "cdh-xs-svg");
    views.createSpan({ text: "常用视图" });
    views.addEventListener("click", () => new WorkspaceTools(this.plugin, {
      preset: { filters: { ...this.boardFilters }, mode: this.boardSubMode, sort: this.boardSort, compact: this.compact,
        eigenRecent: this.eigenRecent, sector: this.heatmapSelectedSector, subsector: this.heatmapSelectedSubsector, lane: this.phoneLane },
      apply: preset => this.applyPreset(preset),
    }).open());
    const toggle = (phoneBar ?? left).createEl("button", { cls: "cdh-filter-toggle", attr: { "aria-label": "看板视图与筛选" } });
    addSvgIcon(toggle, "sliders-horizontal", "cdh-xs-svg");
    const filterLabel = toggle.createSpan();
    const filters = toolbar.createDiv({ cls: "cdh-inline-filters" });
    const updateToggle = () => {
      const f = this.boardFilters;
      const count = [f.scope, f.member, f.space, f.sector].filter(value => value !== "all").length;
      filterLabel.setText(count ? `筛选 ${count}` : mobile && this.filtersExpanded ? "收起" : "筛选");
      toggle.setAttribute("aria-expanded", String(this.filtersExpanded));
      toolbar.toggleClass("show-filters", this.filtersExpanded);
    };
    updateToggle();
    toggle.addEventListener("click", () => {
      this.filtersExpanded = !this.filtersExpanded;
      if (phone && this.filtersExpanded && !filters.childElementCount) populateFilters();
      updateToggle();
    });
    const search = (phoneBar ?? filters).createDiv({ cls: "cdh-board-search" });
    if (phoneBar) {
      phoneBar.prepend(search);
      if (this.calendarStripCollapsed && !this.boardFocus && this.plugin.feed.available && this.plugin.settings.showCalendarStripOnBoard) {
        const show = phoneBar.createEl("button", { cls: "cdh-collapse-btn", attr: { "aria-label": "展开近期日程", "aria-expanded": "false" } });
        setIcon(show, "calendar");
        show.addEventListener("click", () => {
          this.calendarStripCollapsed = false;
          this.saveDisplay();
          this.renderBody();
          this.bodyEl.querySelector<HTMLElement>(".cdh-collapse-btn")?.focus({ preventScroll: true });
        });
      }
    }
    addSvgIcon(search, "search", "cdh-mini-icon");
    const input = search.createEl("input", {
      type: "text", cls: "cdh-board-search-input", placeholder: general ? "筛项目、行动或备忘" : "筛公司、行动或备忘",
      value: this.boardFilters.query, attr: { "aria-label": "筛选看板", "aria-keyshortcuts": "/", autocapitalize: "off", enterkeyhint: "search" },
    });
    search.createEl("kbd", { cls: "cdh-kbd", text: "/" });
    const changed = () => {
      this.resetBoardPages();
      this.renderBoardContentOnly();
    };
    input.addEventListener("input", (e) => {
      this.boardFilters.query = input.value;
      if (this.boardTimer !== null) window.clearTimeout(this.boardTimer);
      if (!(e as InputEvent).isComposing) this.boardTimer = window.setTimeout(changed, 90);
    });
    const select = (label: string, choices: Record<string, string>, value: string, change: (v: string) => void) => {
      const sel = filters.createEl("select", { cls: "cdh-select", attr: { "aria-label": label, title: label } });
      for (const [v, text] of Object.entries(choices)) sel.createEl("option", { value: v, text });
      sel.value = value;
      sel.addEventListener("change", () => {
        change(sel.value);
        toolbar.querySelector(".cdh-open-updates")?.setAttribute("aria-pressed", String(this.boardFilters.scope === "changes"));
        updateToggle();
        changed();
      });
    };
    const populateFilters = () => {
      const f = this.boardFilters;
      select("跟进范围", SCOPE_LABELS, f.scope, v => f.scope = v as BoardScope);
      if (general) {
        select("空间", { all: "全部空间", ...Object.fromEntries(SPACE_LIST.map(sp => [sp, SPACE_META[sp].label])) },
          f.space, v => f.space = v as SpaceId | "all");
      } else {
        select("成员", { all: "全员", cross: "跨成员协作", ...Object.fromEntries([...this.plugin.profile.members, "Team"].map(m => [m, m])) },
          f.member, v => f.member = v as MemberId | "all" | "cross");
      }
      const sectors = general ? GENERAL_SECTORS : CANONICAL_SECTORS;
      select(general ? "领域" : "赛道", { all: general ? "全部领域" : "全部赛道", ...Object.fromEntries(sectors.map(s => [s, s])) },
        f.sector, v => f.sector = v);
      if (this.boardSubMode !== "sectors") {
        select(this.boardSubMode === "list" ? "清单排序，置顶优先" : "列内排序，置顶优先", SORT_LABELS, this.boardSort, v => {
          this.boardSort = v as BoardSort;
          this.saveDisplay();
        });
        const density = filters.createEl("button", { cls: "cdh-icon-btn" });
        const updateDensity = () => {
          const unit = this.boardSubMode === "list" ? "清单" : "卡片";
          const label = this.compact ? `恢复标准${unit}` : `紧凑${unit}`;
          density.title = label;
          density.setAttribute("aria-label", label);
          density.setAttribute("aria-pressed", String(this.compact));
          setIcon(density, this.compact ? "rows-2" : "rows-3");
          if (phone) density.createSpan({ text: label });
          this.bodyEl.toggleClass("is-compact", this.compact);
        };
        updateDensity();
        density.addEventListener("click", () => {
          this.compact = !this.compact;
          updateDensity();
          this.stageTops = {};
          this.saveDisplay();
          if (this.boardSubMode === "list") this.renderBoardContentOnly();
        });
      }
    };
    if (!phone || this.filtersExpanded) populateFilters();
    this.bodyEl.createDiv({ cls: "cdh-board-stage-wrap" });
    this.renderBoardContentOnly(board);
  }

  private getBoard(): Board {
    const filters = this.boardSubMode === "sectors" ? { ...this.boardFilters, history: true } : this.boardFilters;
    return buildBoard(this.plugin, this.plugin.getVaultMode(), filters, this.boardSort, this.boardSubMode !== "list");
  }

  /** Width of this pane, not the physical iPad, determines whether each
   * stage needs its own page. A resize within the same tier costs no redraw. */
  private fitMobileBoard(width: number): void {
    if (!mobile || phone || !width) return;
    this.deferredBoardWidth = undefined;
    if (this.stackedBoard === (width <= 680)) return;
    const onBoard = this.activeTab === "board" && this.boardSubMode === "kanban" && this.engine.isMetadataReady;
    if (onBoard && this.bodyEl.querySelector(".cdh-inline-memo")) {
      // Don't replace a live editor. Apply the latest width when it closes,
      // even if there is no subsequent ResizeObserver notification.
      this.deferredBoardWidth = width;
      return;
    }
    if (onBoard && !this.selectedCompanyKey) {
      if (this.stackedBoard && this.phoneLane) this.stageTops[this.phoneLane] = this.bodyEl.scrollTop;
      else if (!this.stackedBoard) this.beforeStack = this.boardPosition();
    }
    this.setBoardWidth(width);
    if (!onBoard) return;
    if (this.selectedCompanyKey) { this.behindDirty = true; return; }
    this.renderBoardContentOnly();
    if (this.stackedBoard) this.jumpToStagePosition();
    else {
      this.bodyEl.scrollTop = 0;
      if (this.beforeStack) this.restoreBoardPosition(this.beforeStack);
      this.beforeStack = undefined;
    }
  }

  private setBoardWidth(width: number): void {
    this.deferredBoardWidth = undefined;
    this.stackedBoard = phone || (mobile && width > 0 && width <= 680);
    this.rootEl.toggleClass("cdh-stacked", this.stackedBoard);
  }

  private resetBoardPages(): void {
    this.laneLimits.clear();
    this.stageTops = {};
    this.listPage = 1;
    this.beforeStack = undefined;
    if (this.stackedBoard && this.activeTab === "board") this.bodyEl.scrollTop = 0;
  }

  private jumpToStagePosition(): void {
    const top = this.phoneLane ? this.stageTops[this.phoneLane] ?? 0 : 0;
    if (this.stackedBoard) {
      this.bodyEl.scrollTop = top;
      this.lastBodyTop = this.bodyEl.scrollTop;
    } else {
      const list = this.bodyEl.querySelector<HTMLElement>(".is-master-list .cdh-kanban-list");
      if (list) list.scrollTop = top;
    }
  }

  private switchStage(id: BoardStage, board: Board): void {
    const from = this.phoneLane;
    if (from === id) {
      delete this.stageTops[id];
      this.bodyEl.scrollTop = 0;
      this.jumpToStagePosition();
      return;
    }
    if (from) this.stageTops[from] = this.stackedBoard ? this.bodyEl.scrollTop :
      this.bodyEl.querySelector<HTMLElement>(".is-master-list .cdh-kanban-list")?.scrollTop ?? 0;
    this.phoneLane = id;
    this.renderBoardContentOnly(this.boardTimer === null ? board : undefined);
    this.jumpToStagePosition();
    this.bodyEl.querySelector<HTMLElement>(".cdh-pick-stage[aria-pressed=true]")?.focus({ preventScroll: true });
  }

  private focusLane(stage: BoardStage | null): void {
    if (this.activeTab !== "board") this.captureWorkspace();
    this.pendingBoardRestore = false;
    this.activeTab = "board";
    this.updateNavActive();
    this.boardSubMode = "kanban";
    this.boardFilters.stage = stage;
    this.resetBoardPages();
    this.renderBody();
    const wrap = this.bodyEl.querySelector<HTMLElement>(".cdh-board-stage-wrap")!;
    wrap.querySelector<HTMLElement>(".cdh-lane-title")?.focus({ preventScroll: true });
    wrap.scrollIntoView({ block: "nearest" });
  }

  private renderBoardContentOnly(board?: Board): void {
    this.cancelTouchMove?.();
    this.changedCompanies = undefined;
    if (this.boardTimer !== null) window.clearTimeout(this.boardTimer);
    this.boardTimer = null;
    const wrap = this.bodyEl.querySelector<HTMLElement>(".cdh-board-stage-wrap");
    if (!wrap) return;
    this.laneLayout.detach();
    board ??= this.getBoard();
    wrap.empty();
    if (this.deferredBoardWidth !== undefined) this.setBoardWidth(this.deferredBoardWidth);
    const f = this.boardFilters;
    const mode = this.plugin.getVaultMode();
    if (hasCriteria(f) || f.stage || f.history) {
      const state = wrap.createDiv({ cls: "cdh-board-state" });
      if (f.stage) {
        const back = state.createEl("button", { cls: "cdh-link-btn" });
        addSvgIcon(back, "columns-3", "cdh-xs-svg");
        back.createSpan({ text: "返回看板" });
        back.addEventListener("click", () => this.focusLane(null));
      }
      const caption = f.stage ? getStageMeta(mode, f.stage).label : "筛选结果";
      state.createSpan({ text: `${caption} · ${board.count} 项${board.includeHistory ? "（含历史）" : ""}`, attr: { role: "status" } });
      if (hasCriteria(f) || f.history) {
        const reset = state.createEl("button", { text: "清除筛选", cls: "cdh-link-btn" });
        reset.addEventListener("click", () => {
          this.boardFilters = { ...clearFilters(), stage: f.stage };
          this.resetBoardPages();
          this.renderBody();
          this.bodyEl.querySelector<HTMLInputElement>(".cdh-board-search-input")?.focus();
        });
      }
    }
    if (!board.count && !this.engine.getAllCompanies().length && this.engine.isMetadataReady && !hasCriteria(f)) {
      const empty = wrap.createDiv({ cls: "cdh-first-project" });
      empty.createEl("h3", { text: "把笔记归到项目下" });
      empty.createEl("p", { text: "在笔记属性中添加 project 或 company，填入项目名。相同名称的笔记会自动汇总到一张卡片。" });
      empty.createEl("button", { cls: "cdh-cc-btn is-primary", text: "检索全部笔记" })
        .addEventListener("click", () => this.jumpToSearch({ groupByCompany: false }));
      empty.createEl("button", { cls: "cdh-link-btn", text: "设备与同步" })
        .addEventListener("click", () => this.plugin.openDevicePanel());
      return;
    }
    if (!board.count && hasCriteria(f)) {
      const empty = wrap.createDiv({ cls: "cdh-empty" });
      const messages: Partial<Record<BoardScope, string>> = {
        pinned: "没有符合条件的置顶项目。点卡片上的星标即可置顶。",
        actions: "没有匹配的待办。在项目卡片上点加号，安排下一步。",
        due: "今天没有到期或逾期的行动。",
        focus: "暂无今日重点。在今日选择项目或行动后，它们会显示在这里。",
        waiting: "没有等回复的行动。", decision: "没有待决策的行动。",
        meetings: this.plugin.feed.available ? "未来 7 天没有已关联项目的会议。" : "请先在日程中连接工作日历。",
        changes: "没有未读动态。已读和稍后处理的资料可在「今日」查看。",
        later: "没有稍后处理的资料。在动态旁点击「稍后」即可保留。",
        teammates: "暂时没有其他成员的新动态。",
      };
      empty.createDiv({ text: messages[f.scope] ?? "没有匹配项目。可以减少筛选条件，或改搜笔记正文。" });
      if (f.scope === "changes") {
        const week = empty.createEl("button", { cls: "cdh-link-btn", text: "查看近 7 天更新" });
        week.addEventListener("click", () => {
          this.boardFilters = { ...clearFilters(), scope: "week" };
          this.focusLane(null);
        });
      }
      if (f.query.trim()) {
        const search = empty.createEl("button", { cls: "cdh-link-btn", text: "检索全部笔记" });
        search.addEventListener("click", () => this.jumpToSearch({ query: f.query, groupByCompany: false }));
      }
      return;
    }
    if (this.boardSubMode === "list") {
      renderBoardList(wrap, this.plugin, board, {
        page: this.listPage, sort: this.boardSort, compact: this.compact,
        pageChanged: page => { this.listPage = page; this.captureWorkspace(); },
        sortChanged: sort => {
          this.boardSort = sort;
          this.saveDisplay();
          this.resetBoardPages();
          this.renderBody();
          this.bodyEl.querySelector<HTMLElement>(".cdh-list-sort[aria-pressed=true]")?.focus({ preventScroll: true });
        },
        open: (key, tab) => this.openCompanyDrawer(key, tab),
        stage: (c, b) => this.changeListStage(c, b),
        meeting: event => this.showBrief(event), action: (key, id) => this.openAction(key, id),
        more: (c, b) => {
          const menu = new Menu();
          addContextMenu(this.plugin, menu, { key: c.key, view: this }, b.ownerDocument);
          this.showActions(menu, b);
        },
      });
    } else if (this.boardSubMode === "kanban") this.renderKanbanLanes(wrap, board);
    else this.renderSectorHeatmap(wrap, Array.from(board.lanes.values()).flatMap(l => l.items));
  }

  private bindStageDrop(target: HTMLElement, stage: BoardStage): void {
    target.addEventListener("dragover", (e) => {
      if (!this.draggedCompanyKey) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      target.addClass("is-drag-over");
    });

    target.addEventListener("dragleave", (e) => {
      const related = e.relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      target.removeClass("is-drag-over");
    });

    target.addEventListener("drop", async (e) => {
      e.preventDefault();
      target.removeClass("is-drag-over");
      const key = this.draggedCompanyKey;
      this.draggedCompanyKey = null;
      if (!key) return;
      const comp = this.engine.getCompany(key);
      if (!comp) return;
      if (this.draggedFrom !== this.plugin.getEffectiveStage(comp)) {
        new Notice("项目阶段在拖动期间已变更，请重新选择。");
        return;
      }
      await this.handleMoveCompanyStage(comp, stage);
    });
  }

  private renderKanbanLanes(parent: HTMLElement, board: Board): void {
    const mode = this.plugin.getVaultMode();
    const focused = this.boardFilters.stage;
    const singleLane = this.stackedBoard || (mobile && this.split);
    if (singleLane && !focused) {
      const lanes = [...board.lanes];
      const valid = this.phoneLane && board.lanes.get(this.phoneLane);
      if (!valid || (!valid.items.length && hasCriteria(this.boardFilters))) {
        this.phoneLane = lanes.find(([, lane]) => lane.items.length)?.[0] ?? lanes[0]?.[0];
      }
      const selector = parent.createDiv({ cls: "cdh-lane-picker", attr: { role: "group", "aria-label": "选择看板列" } });
      for (const [id, lane] of lanes) {
        const meta = getStageMeta(mode, id);
        const selected = id === this.phoneLane;
        const button = selector.createEl("button", { cls: "cdh-pick-stage", attr: {
          "aria-pressed": String(selected), "aria-label": `${meta.label}，${lane.items.length} 项`, "data-drop-stage": id,
        } });
        button.createSpan({ text: mode === "general" && id === "dropped" ? "研究归档" : meta.shortLabel });
        const count = button.createSpan({ text: String(lane.items.length), cls: "cdh-pick-count" });
        if (selected) {
          button.title = "再点一次回到本页顶部";
          button.setAttribute("aria-description", button.title);
          addSvgIcon(count, "arrow-up", "cdh-stage-up cdh-xxs-svg");
        }
        button.disabled = !lane.items.length && hasCriteria(this.boardFilters);
        button.addEventListener("click", () => this.switchStage(id, board));
      }
    }
    const grid = parent.createDiv({ cls: `cdh-kanban-grid ${focused ? "is-focused" : this.split && mobile ? "is-focused is-master-list" : ""}` });
    if (this.stackedBoard) grid.classList.add("is-phone-list");
    if (!focused && !mobile) this.laneLayout.apply(grid);
    const refresh = (stage: BoardStage) => {
      const position = this.boardPosition();
      this.renderBoardContentOnly();
      this.restoreBoardPosition(position);
      this.bodyEl.querySelector<HTMLElement>(`[data-stage="${stage}"] :is(.cdh-lane-expand,.cdh-lane-fold:not(:disabled),.cdh-lane-title)`)?.focus({ preventScroll: true });
    };
    for (const [stage, { items, visible, total }] of board.lanes) {
      if (focused ? stage !== focused : singleLane && stage !== this.phoneLane) continue;
      const meta = getStageMeta(mode, stage);
      const col = grid.createDiv({
        cls: `cdh-kanban-col is-stage-${stage}`,
        attr: { "data-stage": stage, "aria-label": meta.label, role: "region" },
      });
      if (!mobile) {
        if (!focused && this.laneLayout.renderFolded(col, stage, items.length, refresh)) continue;
        this.bindStageDrop(col, stage);
      }

      const head = col.createDiv({ cls: "cdh-kanban-head" });
      const title = head.createEl("button", {
        cls: "cdh-lane-title", attr: { title: focused ? "返回看板" : `展开${meta.label}`, "aria-expanded": String(!!focused) },
      });
      const dot = title.createSpan({ cls: "cdh-stage-dot" });
      dot.style.backgroundColor = meta.dotColor;
      title.createSpan({ text: meta.label, cls: "cdh-kanban-title" });
      title.createSpan({ text: String(items.length), cls: "cdh-count-badge" });
      addSvgIcon(title, focused ? "minimize-2" : "maximize-2", "cdh-xs-svg");
      title.addEventListener("click", e => {
        if (e.detail <= 1) this.focusLane(focused ? null : stage);
      });
      head.addEventListener("dblclick", e => {
        if (!(e.target as HTMLElement).closest("button")) this.focusLane(focused ? null : stage);
      });
      if (stage === board.limitedStage && visible < total && !hasCriteria(this.boardFilters)) {
        const toggle = head.createEl("button", {
          cls: "cdh-history-btn", text: board.includeHistory ? "收起历史" : "看历史",
          attr: { title: board.includeHistory ? "隐藏 90 天前的非重点储备" : `显示全部 ${total} 项，含 90 天前的项目储备` },
        });
        toggle.addEventListener("click", () => {
          this.boardFilters.history = !this.boardFilters.history;
          this.laneLimits.delete(stage);
          delete this.stageTops[stage];
          this.renderBoardContentOnly();
          this.bodyEl.querySelector<HTMLElement>(".cdh-history-btn")?.focus({ preventScroll: true });
        });
      }
      const eigen = mode === "general" && stage === "dd";
      if (eigen) {
        col.addClass("is-eigen-lane");
        const modes = head.createDiv({ cls: "cdh-eigen-views" });
        for (const [recent, label] of [[false, "工作流"], [true, "近期进展"]] as const) {
          const selected = recent === this.eigenRecent;
          const button = modes.createEl("button", { text: label, cls: `cdh-eigen-mode ${selected ? "is-active" : ""}`,
            attr: { "aria-pressed": String(selected), title: recent ? "最近 30 天的子目录更新，不含归档与历史交接" : "按 Eigen 工作流查看" } });
          button.addEventListener("click", () => {
            if (selected) return;
            const position = this.boardPosition();
            position.tops.dd = 0;
            this.eigenRecent = recent;
            this.laneLimits.delete(stage);
            delete this.stageTops[stage];
            this.renderBoardContentOnly();
            this.restoreBoardPosition(position);
            this.bodyEl.querySelector<HTMLElement>(".cdh-eigen-mode.is-active")?.focus({ preventScroll: true });
          });
        }
      }
      if (!focused && !mobile) this.laneLayout.attach(grid, col, head, stage, refresh);
      if (!mobile) col.createDiv({ cls: "cdh-drop-banner", text: `松开移至「${meta.shortLabel}」` });
      if (eigen) head.createEl("button", { text: "工作台", cls: "cdh-link-btn cdh-open-desk" })
        .addEventListener("click", () => this.showEigenDesk());
      const list = col.createDiv({ cls: "cdh-kanban-list" });
      if (items.length === 0) {
        list.createDiv({
          text: hasCriteria(this.boardFilters) ? "本列无匹配项" : focused || mobile ? "本列暂无项目" : `拖入${meta.shortLabel}项目`,
          cls: "cdh-lane-empty",
        });
        continue;
      }
      if (eigen && this.eigenRecent) {
        const progress = eigenUpdates(items);
        list.addClass("is-eigen-progress");
        if (!progress.length) list.createDiv({ cls: "cdh-lane-empty", text: "近 30 天暂无非归档进展。切回工作流可查看全部资料。" });
        renderBatch(list, progress, phone ? 7 : 12, ({ company, note, topic, time }) => {
          const row = list.createDiv({ cls: "cdh-eigen-entry", attr: { "data-company-key": company.key } });
          const head = row.createDiv({ cls: "cdh-fb-head" });
          const name = head.createEl("button", { cls: "cdh-dc-name", text: company.name.replace(/^Eigen · /, "") });
          name.addEventListener("click", () => this.openCompanyDrawer(company.key));
          head.createSpan({ cls: "cdh-note-date", text: localDay(new Date(time)).slice(5) });
          if (topic) row.createDiv({ cls: "cdh-eigen-topic", text: topic });
          const open = row.createEl("button", { cls: "cdh-eigen-note", attr: { title: note.path } });
          addSvgIcon(open, "file-text", "cdh-xs-svg");
          open.createSpan({ text: note.title });
          open.addEventListener("click", e => void this.openNoteFile(note.path, e.metaKey || e.ctrlKey));
          const task = row.createEl("button", { cls: "cdh-link-btn cdh-eigen-task", text: "转行动" });
          task.addEventListener("click", () => {
            this.actions.start(company.key, { path: note.path, label: note.title, mtime: note.mtime });
            this.openCompanyDrawer(company.key);
            this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
          });
        }, page => this.laneLimits.set(stage, page), this.laneLimits.get(stage));
      } else {
        renderBatch(list, items, phone ? 7 : mobile ? 10 : focused ? 32 : 12, comp => this.renderCompanyCard(list, comp, !mobile && !focused, eigen, board.selectedActions?.get(comp.key)),
          page => this.laneLimits.set(stage, page), this.laneLimits.get(stage));
      }
    }
    if (!focused && !mobile) {
      this.laneLayout.watchOverflow(grid, (el, stage) => this.bindStageDrop(el, stage));
    }
  }

  // ==================== THERMAL HEATMAP ====================

  private renderSectorHeatmap(parent: HTMLElement, companies: CompanyEntity[]): void {
    const mode = this.plugin.getVaultMode();
    const isGeneral = mode === "general";
    const unitLabel = isGeneral ? "项" : "家";
    const now = Date.now();
    const d30 = now - 30 * 86400_000;
    const d90 = now - 90 * 86400_000;
    const weekMs = 7 * 86400_000;

    const bySector = new Map<string, CompanyEntity[]>();
    for (const c of companies) {
      const arr = bySector.get(c.sector) || [];
      arr.push(c);
      bySector.set(c.sector, arr);
    }

    const { member, space } = this.boardFilters;

    interface SectorRow {
      sector: string;
      list: CompanyEntity[];
      active30: number;
      active90: number;
      inHand: number;
      inDd: number;
      port: number;
      notes30: number;
      weeks: number[];
      heatScore: number;
    }

    const rows: SectorRow[] = [...bySector.entries()].map(([sector, list]) => {
      const active30 = list.filter((c) => c.latestDateMs >= d30).length;
      const active90 = list.filter((c) => c.latestDateMs >= d90).length;
      const inHand = list.filter((c) => this.plugin.getEffectiveStage(c) === "active").length;
      const inDd = list.filter((c) => this.plugin.getEffectiveStage(c) === "dd").length;
      const port = list.filter((c) => this.plugin.getEffectiveStage(c) === "portfolio").length;
      const weeks: number[] = new Array(12).fill(0);
      let notes30 = 0;
      for (const entity of list) {
        for (const note of entity.notes) {
          const age = now - note.dateMs;
          if (age >= 12 * weekMs) break;
          if (age < 0 || (member !== "all" && member !== "cross" && note.member !== member)) continue;
          if (space !== "all" && note.space !== space) continue;
          weeks[11 - Math.floor(age / weekMs)]++;
          if (note.dateMs >= d30) notes30++;
        }
      }
      const heatScore = active30 * 4 + active90 + inHand * 3 + inDd * 2;
      return { sector, list, active30, active90, inHand, inDd, port, notes30, weeks, heatScore };
    });

    rows.sort((a, b) => b.heatScore - a.heatScore || b.list.length - a.list.length);
    const maxHeat = Math.max(1, ...rows.map((r) => r.heatScore));

    if (!this.heatmapSelectedSector || !bySector.has(this.heatmapSelectedSector)) {
      this.heatmapSelectedSector = rows[0]?.sector || null;
      this.heatmapSelectedSubsector = "all";
    }

    const legendBar = parent.createDiv({ cls: "cdh-hm-legend-bar" });
    legendBar.createSpan({
      text: isGeneral ? "点击色块查看领域项目 · 右侧为近12周产出节奏" : "点击色块查看赛道标的 · 右侧为近12周纪要节奏",
      cls: "cdh-hm-legend-hint",
    });
    const legendScale = legendBar.createDiv({ cls: "cdh-hm-scale" });
    legendScale.createSpan({ text: "冷", cls: "cdh-muted-text" });
    for (let lv = 0; lv <= 4; lv++) legendScale.createSpan({ cls: `cdh-hm-swatch is-heat-${lv}` });
    legendScale.createSpan({ text: "热", cls: "cdh-muted-text" });

    const tileGrid = parent.createDiv({ cls: "cdh-hm-grid" });

    for (const r of rows) {
      const ratio = r.heatScore / maxHeat;
      const heatLevel =
        r.active30 === 0 && r.active90 === 0
          ? 0
          : ratio >= 0.72
          ? 4
          : ratio >= 0.42
          ? 3
          : ratio >= 0.18
          ? 2
          : 1;

      const selected = this.heatmapSelectedSector === r.sector;
      const tile = tileGrid.createDiv({
        cls: `cdh-hm-tile is-heat-${heatLevel} ${selected ? "is-selected" : ""}`,
      });
      actionable(tile, `${r.sector}，${r.list.length} ${unitLabel}，近 30 天 ${r.notes30} 篇`);
      tile.setAttribute("aria-pressed", String(selected));
      tile.addEventListener("click", () => {
        this.heatmapSelectedSector = r.sector;
        this.heatmapSelectedSubsector = "all";
        this.renderBoardContentOnly();
        this.bodyEl.querySelector<HTMLElement>(".cdh-hm-tile.is-selected")?.focus({ preventScroll: true });
      });

      const top = tile.createDiv({ cls: "cdh-hm-top" });
      top.createSpan({ text: r.sector, cls: "cdh-hm-name" });
      if (r.active30 > 0) top.createSpan({ text: `+${r.active30}`, cls: "cdh-hm-delta" });
      else if (r.active90 > 0) top.createSpan({ text: `${r.active90}·90d`, cls: "cdh-hm-delta is-mild" });

      const mid = tile.createDiv({ cls: "cdh-hm-mid" });
      const nums = mid.createDiv({ cls: "cdh-hm-nums" });
      nums.createSpan({ text: String(r.list.length), cls: "cdh-hm-total" });
      nums.createSpan({ text: unitLabel, cls: "cdh-hm-unit" });
      renderWeeklyBarsSvg(mid, r.weeks);

      const total = Math.max(1, r.list.length);
      const bar = tile.createDiv({ cls: "cdh-hm-stagebar" });
      const segs: Array<[number, string]> = [
        [r.inHand, "#34c759"],
        [r.inDd, "#af52de"],
        [r.port, "#0a84ff"],
      ];
      for (const [cnt, color] of segs) {
        if (cnt <= 0) continue;
        const s = bar.createSpan({ cls: "cdh-hm-sb-seg" });
        s.style.width = `${Math.max(4, Math.round((cnt / total) * 100))}%`;
        s.style.backgroundColor = color;
      }

      const foot = tile.createDiv({ cls: "cdh-hm-foot" });
      const parts: string[] = [];
      if (r.inHand) parts.push(`${getStageMeta(mode, "active").shortLabel} ${r.inHand}`);
      if (r.inDd) parts.push(`${getStageMeta(mode, "dd").shortLabel} ${r.inDd}`);
      if (r.port) parts.push(`${getStageMeta(mode, "portfolio").shortLabel} ${r.port}`);
      foot.setText(parts.length ? parts.join(" · ") : `近30天 ${r.notes30} 篇`);
    }

    if (!this.heatmapSelectedSector) return;
    const selRow = rows.find((r) => r.sector === this.heatmapSelectedSector);
    if (!selRow) return;

    const detail = parent.createDiv({ cls: "cdh-hm-detail" });
    const dHead = detail.createDiv({ cls: "cdh-hm-detail-head" });
    const dhLeft = dHead.createDiv({ cls: "cdh-kh-left" });
    dhLeft.createSpan({ text: selRow.sector, cls: "cdh-hm-detail-title" });
    dhLeft.createSpan({ text: `${selRow.list.length} ${unitLabel}`, cls: "cdh-count-badge" });

    const openInSearch = dHead.createEl("button", { text: "在检索台展开", cls: "cdh-link-btn" });
    addSvgIcon(openInSearch, "chevron-right", "cdh-xs-svg");
    openInSearch.addEventListener("click", () => {
      this.jumpToSearch({
        sector: selRow.sector,
        member, space, query: this.boardFilters.query, subsector: this.heatmapSelectedSubsector,
      });
    });

    const subCounts = new Map<string, number>();
    for (const c of selRow.list) {
      if (c.subsector) subCounts.set(c.subsector, (subCounts.get(c.subsector) || 0) + 1);
    }
    const sortedSubs = [...subCounts.entries()].sort((a, b) => b[1] - a[1]);
    if (!subCounts.has(this.heatmapSelectedSubsector)) this.heatmapSelectedSubsector = "all";
    if (sortedSubs.length > 0) {
      const subBar = detail.createDiv({ cls: "cdh-hm-subbar" });
      const allPill = subBar.createEl("button", {
        text: `全部 (${selRow.list.length})`,
        cls: `cdh-sub-pill ${this.heatmapSelectedSubsector === "all" ? "is-active" : ""}`,
      });
      allPill.addEventListener("click", () => {
        this.heatmapSelectedSubsector = "all";
        this.renderBoardContentOnly();
      });
      for (const [sub, cnt] of sortedSubs) {
        const p = subBar.createEl("button", {
          text: `${sub} (${cnt})`,
          cls: `cdh-sub-pill ${this.heatmapSelectedSubsector === sub ? "is-active" : ""}`,
        });
        p.addEventListener("click", () => {
          this.heatmapSelectedSubsector = sub;
          this.renderBoardContentOnly();
        });
      }
    }

    const filteredList = selRow.list
      .filter(
        (c) => this.heatmapSelectedSubsector === "all" || c.subsector === this.heatmapSelectedSubsector
      )
      .sort((a, b) => b.latestDateMs - a.latestDateMs || b.noteCount - a.noteCount);

    const table = detail.createDiv({ cls: "cdh-hm-table" });
    const tHead = table.createDiv({ cls: "cdh-hm-thead" });
    tHead.createSpan({ text: isGeneral ? "项目 / 主题" : "标的" });
    tHead.createSpan({ text: isGeneral ? "状态" : "阶段" });
    tHead.createSpan({ text: isGeneral ? "细分" : "子赛道" });
    tHead.createSpan({ text: isGeneral ? "空间" : "成员" });
    tHead.createSpan({ text: "资料" });
    tHead.createSpan({ text: "最近更新" });

    renderBatch(table, filteredList, phone ? 10 : 60, c => {
      const eff = this.plugin.getEffectiveStage(c);
      const effMeta = getStageMeta(mode, eff);
      const row = table.createDiv({
        cls: `cdh-hm-row ${this.selectedCompanyKey === c.key ? "is-selected" : ""}`,
        attr: { "data-company-key": c.key },
      });
      actionable(row);
      row.addEventListener("click", () => this.openCompanyDrawer(c.key));

      const col1 = row.createDiv({ cls: "cdh-hm-c1" });
      col1.createSpan({ text: c.name, cls: "cdh-hm-comp" });
      if (!isGeneral && c.isCrossMember) col1.createSpan({ text: "协作", cls: "cdh-mini-cross" });
      const memo = this.plugin.getCompanyMemo(c.key);
      if (memo) col1.createSpan({ text: memo, cls: "cdh-hm-memo-inline" });

      const col2 = row.createDiv({ cls: "cdh-hm-c2" });
      const d = col2.createSpan({ cls: "cdh-stage-dot-sm" });
      d.style.backgroundColor = effMeta.dotColor;
      col2.createSpan({ text: effMeta.shortLabel });

      row.createSpan({ text: c.subsector || "—", cls: "cdh-hm-c3" });

      const col4 = row.createDiv({ cls: "cdh-hm-c4" });
      if (isGeneral) {
        this.renderSpacePill(col4, c.primarySpace);
      } else {
        this.renderAvatarStack(col4, c.members);
      }

      const col5 = row.createDiv({ cls: "cdh-hm-c5" });
      col5.createSpan({ text: `${c.noteCount}` });
      if (c.attachmentCount > 0) {
        const att = col5.createSpan({ cls: "cdh-inline-stat" });
        addSvgIcon(att, "paperclip", "cdh-xxs-svg");
        att.createSpan({ text: String(c.attachmentCount) });
      }
      row.createSpan({ text: c.latestDate, cls: "cdh-hm-c6" });
    });
  }

  // ==================== TAB 2: 日程与待办 ====================

  private renderAgendaTab(): void {
    const { feed } = this.plugin;
    const scope = feed.available ? this.agendaScope : "actions";
    const actionScope = scope === "actions";
    const toolbar = this.bodyEl.createDiv({ cls: "cdh-subtoolbar cdh-agenda-tools" });
    const left = toolbar.createDiv({ cls: "cdh-toolbar-left" });
    left.createSpan({ text: "日程与行动", cls: "cdh-section-heading" });
    const events = this.getVisibleCalendarEvents();
    const needsArchive = events.filter(owedMeeting).reverse();
    const unbound = events.filter(missingProject);
    const entries = this.actions.entries(actionScope);
    const actionDays = new Map<string, number>();
    let activeCount = 0;
    for (const { action } of entries) {
      if (action.completedAt) continue;
      activeCount++;
      if (action.due) actionDays.set(action.due, (actionDays.get(action.due) ?? 0) + 1);
    }
    if (feed.available) {
      const seg = left.createDiv({ cls: "cdh-seg-group", attr: { role: "group", "aria-label": "日程视图" } });
      for (const [value, label, count] of [["all", "时间轴", 0], ["week", "一周", 0], ["upcoming", "接下来", 0], ["unbound", "待关联", unbound.length],
        ["pending", "待归档", needsArchive.length], ["actions", "行动", activeCount]] as const) {
        const active = scope === value;
        const btn = seg.createEl("button", { cls: `cdh-seg-btn${active ? " is-active" : ""}`, attr: { "data-scope": value, "aria-pressed": String(active) } });
        btn.createSpan({ text: label });
        if (count) btn.createSpan({ cls: "cdh-agenda-count", text: String(count) });
        btn.addEventListener("click", () => this.openAgenda(value, value === "week" && scope === "all" ? this.agendaSelectedDate : null));
      }
    }
    const right = toolbar.createDiv({ cls: "cdh-inline-filters" });
    if (this.plugin.feed.readsMac) {
      const holLabel = right.createEl("label", { cls: "cdh-checkbox-label" });
      const holCb = holLabel.createEl("input", { type: "checkbox" });
      holCb.checked = this.plugin.settings.hideHolidayCalendars;
      holLabel.appendText(" 隐藏节假日");
      holCb.addEventListener("change", async () => {
        this.plugin.settings.hideHolidayCalendars = holCb.checked;
        await this.plugin.saveSettings();
        this.renderBody();
      });
    }

    const source = right.createEl("button", { cls: "cdh-link-btn cdh-calendar-source", text: calendarSource(this.plugin),
      attr: { "aria-label": "日程来源与配对", "aria-haspopup": "dialog", title: "日程来源与配对" } });
    source.addEventListener("click", () => new CalendarAccess(this.plugin).open());
    const syncBtn = right.createEl("button", { cls: "cdh-cc-btn cdh-refresh-day", attr: { "aria-label": "刷新日程", title: "只刷新日程，不重建索引" } });
    addSvgIcon(syncBtn, "refresh-cw", "cdh-xs-svg");
    syncBtn.createSpan({ text: "刷新" });
    syncBtn.addEventListener("click", async () => {
      if (!feed.available) { new CalendarAccess(this.plugin).open(); return; }
      syncBtn.disabled = true;
      try { await this.plugin.refreshCalendar(true); }
      finally { syncBtn.disabled = false; }
    });

    if (this.plugin.feed.available && this.plugin.calendarData.error) {
      this.bodyEl.createDiv({ text: this.plugin.calendarData.error, cls: "cdh-callout-warn" });
    }

    if (!actionScope && !this.plugin.calendarData.fetchedAt && !this.plugin.calendarData.error) {
      this.bodyEl.createDiv({ cls: "cdh-empty", text: macCalendar ? "正在读取 Mac 日历…" : "正在读取日程快照…", attr: { role: "status" } });
      return;
    }
    if (scope === "week") {
      renderAgendaWeek(this.bodyEl, this.plugin, this.agendaSelectedDate ?? localDay(), events, entries, {
        day: day => this.openAgenda("all", day), move: day => this.openAgenda("week", day),
        action: (key, id) => this.openAction(key, id), meeting: event => this.showBrief(event),
      });
      return;
    }
    const eventsByDate = new Map<string, CalendarEventItem[]>();
    for (const ev of events) {
      const arr = eventsByDate.get(ev.dateStr) || [];
      arr.push(ev);
      eventsByDate.set(ev.dateStr, arr);
    }

    const dateStrip = this.bodyEl.createDiv({ cls: "cdh-date-strip" });
    const low = this.agendaSelectedDate && this.agendaSelectedDate < isoDateOffset(-7) ? -13 : -7;
    const high = this.agendaSelectedDate && this.agendaSelectedDate > isoDateOffset(7) ? 20 : 7;
    for (let offset = low; offset <= high; offset++) {
      const ds = isoDateOffset(offset);
      const dayEvs = eventsByDate.get(ds) || [];
      const dueCount = actionDays.get(ds) ?? 0;
      const isToday = offset === 0;
      const isSel = this.agendaSelectedDate === ds;

      const cell = dateStrip.createDiv({
        cls: `cdh-date-cell ${isToday ? "is-today" : ""} ${isSel ? "is-selected" : ""} ${
          !dayEvs.length && !dueCount ? "is-empty" : ""
        }`,
      });
      actionable(cell, `${formatWeekdayLabel(ds)}，${dayEvs.length} 场日程，${dueCount} 条待办`);
      cell.setAttribute("aria-pressed", String(isSel));
      cell.dataset.date = ds;
      cell.addEventListener("click", () => {
        if (!actionScope) this.agendaScope = "all";
        this.agendaFocus = undefined;
        this.agendaSelectedDate = isSel ? null : ds;
        this.renderBody();
        this.bodyEl.querySelector<HTMLElement>(`[data-date="${ds}"]`)?.focus();
      });

      cell.createSpan({ text: isToday ? "今" : `周${formatWeekdayShort(ds)}`, cls: "cdh-dc-wk" });
      cell.createSpan({ text: String(Number(ds.slice(8, 10))), cls: "cdh-dc-daynum" });

      if (dueCount) cell.createSpan({ cls: "cdh-day-actions", text: String(dueCount), attr: { title: `${dueCount} 条行动到期` } });
      const dots = cell.createDiv({ cls: "cdh-dc-dots" });
      for (let i = 0; i < Math.min(4, dayEvs.length); i++) {
        const dot = dots.createSpan({ cls: "cdh-dc-dot" });
        dot.style.backgroundColor = owedMeeting(dayEvs[i])
          ? "#ff9f0a"
          : dayEvs[i].matchedCompany
          ? "#34c759"
          : "var(--cdh-ink-3)";
      }
    }

    let updatePane: (() => void) | undefined;
    const date = dateStrip.querySelector<HTMLElement>(".is-selected") ?? dateStrip.querySelector<HTMLElement>(".is-today");
    if (date) {
      this.railObserver = new ResizeObserver(() => {
        updatePane?.();
        if (dateStrip.scrollWidth <= dateStrip.clientWidth) return;
        dateStrip.scrollLeft += date.getBoundingClientRect().left - dateStrip.getBoundingClientRect().left + (date.offsetWidth - dateStrip.clientWidth) / 2;
      });
      this.railObserver.observe(dateStrip);
    }
    const layout = this.bodyEl.createDiv({ cls: "cdh-agenda-layout" });
    const leftCol = layout.createDiv({ cls: "cdh-agenda-main" });
    const rightCol = layout.createDiv({ cls: "cdh-agenda-side" });
    const show = (section: HTMLElement, rows: CalendarEventItem[], id: string) => {
      this.pages.draw(`agenda:${id}`, section, rows, phone ? 6 : 12, ev => this.renderAgendaEventCard(section, ev));
    };
    if (actionScope) this.actions.renderAgenda(leftCol, entries, this.agendaSelectedDate, true);
    else if (scope === "all") {
      const day = this.agendaSelectedDate ?? localDay();
      updatePane = renderCalendarDay(leftCol, rightCol, this.plugin, this.actions, events, entries, day, {
        brief: event => this.showBrief(event),
        project: key => this.openCompanyDrawer(key), action: (key, id) => this.openAction(key, id),
        join: event => this.joinMeeting(event), review: (parent, event) => this.addReviewButton(parent, event),
        note: path => canPreview(path) ? this.preview(path) : void this.openNoteFile(path, !mobile),
        selected: this.agendaFocus, select: id => { this.agendaFocus = id; },
      });
      if (!this.agendaSelectedDate) {
        const earlier = events.filter(e => e.isPast && e.dateStr < day).reverse();
        if (earlier.length) {
          const past = leftCol.createEl("details", { cls: "cdh-past-days" });
          past.createEl("summary", { text: `已结束 · ${earlier.length} 场` });
          past.addEventListener("toggle", () => {
            if (past.open && past.childElementCount === 1) show(past.createDiv({ cls: "cdh-agenda-section" }), earlier, "past");
          });
        }
      }
    } else {
      const pending = scope === "pending";
      const items = pending ? needsArchive : scope === "unbound" ? unbound.slice().sort((a, b) =>
        a.isPast === b.isPast ? (a.isPast ? b.startMs - a.startMs : a.startMs - b.startMs) : a.isPast ? 1 : -1) : events.filter(e => !e.isPast);
      const heading = pending ? "待归档会议" : scope === "unbound" ? "待关联项目的会议" : "进行中与即将开始";
      const section = leftCol.createDiv({ cls: "cdh-agenda-section" });
      section.createDiv({ cls: "cdh-block-title", text: `${heading} · ${items.length}` });
      if (items.length) show(section, items, scope);
      else {
        const empty = section.createDiv({ cls: "cdh-empty" });
        empty.createDiv({ cls: "cdh-empty-small", text: `暂无${heading}。` });
        empty.createEl("button", { cls: "cdh-link-btn", text: "回到今日时间轴" }).addEventListener("click", () => this.openAgenda("all"));
      }
      const waiting = pending ? events.filter(event => event.review?.waiting).length : 0;
      if (waiting) section.createDiv({ cls: "cdh-muted-text", text: `另有 ${waiting} 场刚结束，等纪要。两天后还没有才列入。` });
    }
    if (scope !== "pending" && feed.available && needsArchive.length) {
      const pending = rightCol.createEl("button", { cls: "cdh-agenda-queue" });
      addSvgIcon(pending, "notebook-pen", "cdh-xs-svg");
      pending.createSpan({ text: `核对会议纪要 · ${needsArchive.length} 场` });
      addSvgIcon(pending, "chevron-right", "cdh-xs-svg");
      pending.addEventListener("click", () => this.openAgenda("pending"));
    }
    this.agendaProjects(rightCol);
  }

  private agendaProjects(rightCol: HTMLElement): void {
    const companies = this.engine.getAllCompanies();
    const pinnedOrMemo = companies.filter(c => this.plugin.isCompanyPinned(c.key) || Boolean(this.plugin.getCompanyMemo(c.key)));
    if (pinnedOrMemo.length) {
      const box2 = rightCol.createDiv({ cls: "cdh-focus-box" });
      box2.createDiv({ text: `置顶与备忘 · ${pinnedOrMemo.length}`, cls: "cdh-fb-title" });
      const mode = this.plugin.getVaultMode();
      renderBatch(box2, pinnedOrMemo, 8, c => {
        const eff = this.plugin.getEffectiveStage(c);
        const effMeta = getStageMeta(mode, eff);
        const memo = this.plugin.getCompanyMemo(c.key);
        const row = box2.createDiv({ cls: "cdh-focus-row is-clickable" });
        actionable(row);
        row.addEventListener("click", () => this.openCompanyDrawer(c.key));
        const info = row.createDiv({ cls: "cdh-fr-info" });
        const line1 = info.createDiv({ cls: "cdh-kh-left" });
        const d = line1.createSpan({ cls: "cdh-stage-dot-sm" });
        d.style.backgroundColor = effMeta.dotColor;
        line1.createSpan({ text: c.name, cls: "cdh-fr-name" });
        line1.createSpan({ text: effMeta.shortLabel, cls: "cdh-stage-chip" });
        if (memo) info.createDiv({ text: memo, cls: "cdh-card-memo" });
      });
    }
    const now = Date.now();
    const vaultMode = this.plugin.getVaultMode();
    const quiet = quietProjects(this.plugin, now);
    const quietDeals = companies.filter(c => quiet(c, this.plugin.getEffectiveStage(c)));
    if (!quietDeals.length) return;
    const box3 = rightCol.createDiv({ cls: "cdh-focus-box" });
    const quietHead = box3.createDiv({ cls: "cdh-fb-head" });
    quietHead.createSpan({ text: `需要跟进 · ${quietDeals.length}`, cls: "cdh-fb-title" });
    quietHead.createEl("button", { cls: "cdh-link-btn", text: "看板查看" }).addEventListener("click", () => this.showBoardScope("quiet"));
    for (const c of quietDeals.slice(0, 8)) {
      const row = box3.createDiv({ cls: "cdh-focus-row is-clickable" });
      actionable(row);
      row.addEventListener("click", () => this.openCompanyDrawer(c.key));
      const info = row.createDiv({ cls: "cdh-fr-info" });
      info.createDiv({ text: c.name, cls: "cdh-fr-name" });
      info.createDiv({ text: `${getStageMeta(vaultMode, this.plugin.getEffectiveStage(c)).shortLabel} · ${followUpDays(vaultMode, this.plugin.getEffectiveStage(c))} 天周期 · ${c.latestDate}`, cls: "cdh-muted-text" });
    }
  }

  private renderAgendaEventCard(parent: HTMLElement, ev: CalendarEventItem, inSheet = false): void {
    const place = detectPlatformOrLocation(ev);
    const card = parent.createDiv({
      cls: `cdh-agenda-card ${owedMeeting(ev) ? "is-needs-archive" : ev.isPast ? "is-past" : ""}`,
    });

    const timeCol = card.createDiv({ cls: "cdh-ac-time" });
    const dot = timeCol.createSpan({ cls: "cdh-stage-dot-sm" });
    dot.style.backgroundColor = owedMeeting(ev) ? "#ff9f0a" : ev.calendarColor || "#0a84ff";
    const tStack = timeCol.createDiv();
    tStack.createDiv({ text: ev.dateOnly ? "往次" : ev.allDay ? "全天" : ev.startTime, cls: "cdh-ac-start" });
    if (!ev.allDay && ev.endTime) tStack.createDiv({ text: ev.endTime, cls: "cdh-ac-end" });

    const mainCol = card.createDiv({ cls: "cdh-ac-main" });
    const titleRow = mainCol.createDiv({ cls: "cdh-ac-title-row" });
    titleRow.createEl("button", { text: ev.summary, cls: "cdh-ac-title", attr: { "aria-label": `会议简报：${ev.summary}`, "aria-haspopup": "dialog" } })
      .addEventListener("click", () => this.showBrief(ev));
    if (ev.review) titleRow.createSpan({ text: reviewLabel(ev.review), cls: `cdh-micro-badge ${owedMeeting(ev) ? "is-amber" : ev.review.state === "linked" ? "is-green" : "is-neutral"}` });
    if (formatRelativeDay(ev) === "进行中") titleRow.createSpan({ text: "进行中", cls: "cdh-micro-badge is-live" });

    const metaRow = mainCol.createDiv({ cls: "cdh-ac-meta" });
    if (inSheet && !ev.archived) {
      const date = metaRow.createEl("button", { text: formatWeekdayLabel(ev.dateStr), cls: "cdh-link-btn" });
      date.addEventListener("click", () => this.openAgenda("all", ev.dateStr));
    } else metaRow.createSpan({ text: `${ev.archived ? "历史 · " : ""}${formatWeekdayLabel(ev.dateStr)}`, cls: "cdh-date-text" });
    if (missingProject(ev)) metaRow.createEl("button", { cls: "cdh-link-btn cdh-pick-project", text: "关联项目" })
      .addEventListener("click", () => this.showBrief(ev));
    if (ev.matchedCompany && !inSheet) {
      const compBtn = metaRow.createEl("button", {
        text: `${ev.matchedCompany.name} · ${ev.matchedCompany.sector} · ${ev.matchedCompany.noteCount}篇`,
        cls: "cdh-cp-match",
      });
      compBtn.addEventListener("click", () => {
        if (ev.matchedCompany) this.openCompanyDrawer(ev.matchedCompany.key);
      });
    }
    if (place) {
      const pChip = metaRow.createSpan({ cls: "cdh-cc-place" });
      addSvgIcon(pChip, place.isOnline ? "video" : "map-pin", "cdh-xs-svg");
      pChip.createSpan({ text: place.label });
    }

    const actCol = card.createDiv({ cls: "cdh-ac-actions" });
    if (ev.meetingUrl && !ev.isPast) {
      const join = actCol.createEl("button", { cls: "cdh-cc-btn is-join" });
      addSvgIcon(join, "video", "cdh-xs-svg");
      join.createSpan({ text: "入会" });
      join.addEventListener("click", () => this.joinMeeting(ev));
    }
    if (!ev.isPast) {
      actCol.createEl("button", { text: ev.startMs <= Date.now() ? "会议简报" : "会前准备", cls: "cdh-cc-btn cdh-local-brief" })
        .addEventListener("click", () => this.showBrief(ev));
    }
    if (!ev.isPast && !mobile) {
      const prep = actCol.createEl("button", { cls: "cdh-cc-btn" });
      addSvgIcon(prep, "sparkles", "cdh-xs-svg");
      prep.createSpan({ text: "AI 准备" });
      prep.addEventListener("click", () => {
        void sendPromptToAssistant(this.app, buildMeetingPrepPrompt(ev), "claudian");
      });
    }
    if (ev.archived) {
      actCol.createEl("button", { cls: "cdh-cc-btn", text: "查看记录" }).addEventListener("click", () => this.showBrief(ev));
      return;
    }
    if (ev.review) this.addReviewButton(actCol, ev);
    if (ev.review?.state === "skipped") return;
    const arch = actCol.createEl("button", {
      text: ev.review?.state === "linked" ? "补充纪要" : ev.isPast ? "上传纪要" : "记录",
      cls: ev.review?.state === "pending" ? "cdh-cc-btn is-primary" : "cdh-cc-btn",
    });
    arch.addEventListener("click", () => {
      this.plugin.openIntakeModal({
        company: ev.matchedCompany?.name || "",
        date: ev.dateStr,
        titleHint: ev.summary, meetingId: ev.id,
      });
    });
  }

  // ==================== TAB 3: 多维检索 (LAZY FULL-TEXT & LAZY SNIPPETS) ====================

  private renderSearchTab(): void {
    const mode = this.plugin.getVaultMode();
    const isGeneral = mode === "general";
    const searchWrap = this.bodyEl.createDiv({ cls: "cdh-search-panel" });

    const inputBar = searchWrap.createDiv({ cls: "cdh-search-bar" });
    addSvgIcon(inputBar, "search", "cdh-search-icon");

    const input = inputBar.createEl("input", {
      type: phone ? "search" : "text", cls: "cdh-search-input",
      placeholder: mobile ? "搜项目、笔记、会议、行动…" : "搜索项目、笔记、会议、行动、附件或人物",
      value: this.filter.query, attr: { "aria-label": "检索关键词", "aria-keyshortcuts": "/", autocapitalize: "off", enterkeyhint: "search", maxlength: "256" },
    });
    if (!mobile) inputBar.createSpan({ cls: "cdh-search-hint", text: "空格分词 · 方向键选择 · 回车打开" });
    this.searchInputEl = input;

    const clearBtn = inputBar.createEl("button", { text: "重置", cls: "cdh-ghost-btn" });
    clearBtn.addEventListener("click", () => {
      this.jumpToSearch({}, "all");
      this.bodyEl.scrollTop = 0;
    });

    const scopes = searchWrap.createDiv({ cls: "cdh-query-types", attr: { role: "group", "aria-label": "检索范围" } });
    const selectScope = (scope: SearchScope) => {
      this.searchScope = scope;
      this.filter.groupByCompany = scope !== "note";
      renderResults();
      scopes.querySelector<HTMLElement>("[aria-pressed=true]")?.focus({ preventScroll: true });
    };
    for (const value of Object.keys(SEARCH_LABELS) as SearchScope[]) {
      const button = scopes.createEl("button", { cls: "cdh-query-type", text: SEARCH_LABELS[value], attr: { "data-scope": value } });
      button.addEventListener("click", () => selectScope(value));
    }
    const facets = searchWrap.createDiv({ cls: "cdh-facet-bar" });
    if (mobile) {
      const expand = inputBar.createEl("button", { text: "筛选", cls: "cdh-link-btn", attr: { "aria-expanded": "false" } });
      facets.addClass("is-folded");
      expand.addEventListener("click", () => {
        const open = !facets.classList.toggle("is-folded");
        if (open && !facets.childElementCount) populateFacets();
        expand.setAttribute("aria-expanded", String(open));
        expand.setText(open ? "收起" : "筛选");
      });
    }
    const addSelect = (
      label: string,
      options: Array<{ value: string; label: string }>,
      current: string,
      onChange: (val: string) => void
    ) => {
      const grp = facets.createEl("label", { cls: "cdh-facet-item" });
      grp.createSpan({ text: label, cls: "cdh-facet-label" });
      const sel = grp.createEl("select", { cls: "cdh-select", attr: { "aria-label": label } });
      for (const o of options) sel.createEl("option", { value: o.value, text: o.label });
      sel.value = current;
      sel.addEventListener("change", () => onChange(sel.value));
    };

    const populateFacets = () => {
      if (isGeneral) {
        addSelect(
          "空间",
          [
            { value: "all", label: "全部空间" },
            ...SPACE_LIST.map((sp) => ({ value: sp, label: SPACE_META[sp].label })),
            { value: "CodingDaily", label: "Coding & 日常" },
          ],
          this.filter.space,
          (v) => {
            this.filter.space = v as SearchFilter["space"];
            renderResults();
          }
        );
      }

      addSelect(
        "栏目",
        [
          { value: "all", label: "全部" },
          { value: "active", label: isGeneral ? "CDH 在手项目" : "在手项目" },
          { value: "pipeline", label: isGeneral ? "待推进 / 储备" : "项目储备" },
          { value: "portfolio", label: "投后管理" },
          { value: "research", label: isGeneral ? "研究 / 量化" : "行业研究" },
          { value: "weekly_pb", label: "周会 / PB" },
          { value: "lp", label: "LP 关系" },
          { value: "dropped", label: "已放弃" },
          { value: "internal", label: "内部事务" },
          { value: "other", label: "其他 / 剪藏" },
        ],
        this.filter.bucket,
        (v) => {
          this.filter.bucket = v as BucketId | "all";
          renderResults();
        }
      );

      if (!isGeneral) {
        addSelect(
          "成员",
          [
            { value: "all", label: "全员" },
            { value: "cross", label: "跨成员协作" },
            ...[...this.plugin.profile.members, "Team"].map((m) => ({ value: m, label: m })),
          ],
          this.filter.member,
          (v) => {
            this.filter.member = v as MemberId | "all" | "cross";
            renderResults();
          }
        );
      }

      const sectorChoices = isGeneral ? GENERAL_SECTORS : CANONICAL_SECTORS;
      addSelect(
        isGeneral ? "领域" : "行业",
        [{ value: "all", label: isGeneral ? "全部领域" : "全部行业" }, ...sectorChoices.map((s) => ({ value: s, label: s }))],
        this.filter.sector,
        (v) => {
          this.filter.sector = v;
          this.filter.subsector = "all";
          facets.empty();
          populateFacets();
          renderResults();
          facets.querySelector<HTMLElement>(`select[aria-label="${isGeneral ? "领域" : "行业"}"]`)?.focus({ preventScroll: true });
        }
      );

      const subs = this.engine.getSubsectorsForSector(this.filter.sector);
      if (subs.length > 0 && this.filter.sector !== "all") {
        addSelect(
          "子赛道",
          [{ value: "all", label: "全部" }, ...subs.map((s) => ({ value: s, label: s }))],
          this.filter.subsector,
          (v) => {
            this.filter.subsector = v;
            renderResults();
          }
        );
      }

      addSelect(
        "类型",
        [
          { value: "all", label: "全部" },
          { value: "with_attachments", label: "项目有附件" },
          ...Object.entries(DOC_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v })),
        ],
        this.filter.docType,
        (v) => {
          this.filter.docType = v as DocTypeCategory | "all" | "with_attachments";
          renderResults();
        }
      );

      addSelect(
        "时间",
        [
          { value: "0", label: "全部" },
          { value: "7", label: "7天" },
          { value: "30", label: "30天" },
          { value: "90", label: "90天" },
          { value: "365", label: "1年" },
        ],
        String(this.filter.days),
        (v) => {
          this.filter.days = Number(v);
          renderResults();
        }
      );
    };
    if (!mobile) populateFacets();

    const modeBar = searchWrap.createDiv({ cls: "cdh-results-meta" });
    const countEl = modeBar.createSpan({ cls: "cdh-results-count", attr: { role: "status" } });

    const rightToggles = modeBar.createDiv({ cls: "cdh-toggle-group" });
    const fullSearch = rightToggles.createEl("button", { cls: "cdh-link-btn", text: mobile ? "全文搜索" : "Obsidian 搜索", attr: { title: "带着关键词打开 Obsidian 自带的搜索" } });
    fullSearch.hidden = true;
    fullSearch.addEventListener("click", () => searchVault(this.app, this.filter.query.trim().split(/\s+/)));
    const bodyLabel = rightToggles.createEl("label", { cls: "cdh-checkbox-label" });
    const bodyCheck = bodyLabel.createEl("input", { type: "checkbox" });
    bodyLabel.appendText(" 含正文");
    if (mobile) bodyLabel.remove();
    bodyCheck.addEventListener("change", () => {
      this.searchBodyEnabled = bodyCheck.checked;
      renderResults();
    });
    const reviewLabel = rightToggles.createEl("label", { cls: "cdh-checkbox-label" });
    const reviewCb = reviewLabel.createEl("input", { type: "checkbox" });
    reviewCb.checked = this.filter.onlyNeedsReview;
    reviewLabel.appendText(" 未复核");
    reviewCb.addEventListener("change", () => {
      this.filter.onlyNeedsReview = reviewCb.checked;
      renderResults();
    });

    addSavedSearches(searchWrap, this.plugin, () => ({ scope: this.searchScope, filter: this.filter }), item => {
      this.searchBodyEnabled = item.filter.includeBody === true;
      this.jumpToSearch(item.filter, item.scope);
    });

    const resultsEl = searchWrap.createDiv({ cls: "cdh-results-list" });
    let renderGen = 0;

    const renderResults = (preservePage = false) => {
      if (!preservePage) {
        this.searchPage = 1;
        this.searchTop = 0;
        this.bodyEl.scrollTop = 0;
      }
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
      const gen = ++renderGen;
      this.snippets?.disconnect();
      this.snippets = undefined;
      for (const button of Array.from(scopes.children)) {
        button.setAttribute("aria-pressed", String(button.getAttribute("data-scope") === this.searchScope));
      }
      resultsEl.empty();
      const q = this.filter.query.trim();
      if (!this.engine.isMetadataReady) { countEl.setText("正在整理笔记…"); return; }
      const documents = this.searchScope === "all" || this.searchScope === "note" || this.searchScope === "company";
      bodyLabel.hidden = !documents;
      fullSearch.hidden = !documents || !q;
      bodyCheck.disabled = mobile || !documents || !this.plugin.settings.enableFullTextIndex;
      this.filter.includeBody = bodyCheck.checked = !bodyCheck.disabled && this.searchBodyEnabled;
      bodyLabel.title = bodyCheck.disabled ? "在插件设置中启用按需正文检索" : "取消勾选后只搜名称、标题和属性";
      this.engine.setSearchUsage(this, documents ? q : "", this.filter.includeBody);
      if (q && this.filter.includeBody && this.searchScope !== "all") {
        this.snippets = new IntersectionObserver((entries, observer) => {
          for (const entry of entries) {
            if (!entry.isIntersecting || gen !== renderGen) continue;
            const el = entry.target as HTMLElement;
            observer.unobserve(el);
            void this.engine.loadSnippetForPath(el.dataset.path!, q).then(txt => {
              if (gen !== renderGen || !el.isConnected) return;
              delete el.dataset.path;
              if (txt) highlightText(el, txt, q);
            });
          }
        }, { root: this.bodyEl, rootMargin: "150px 0px" });
      }
      const ftTag = !q ? "" : !this.filter.includeBody ? " · 标题与元数据" : this.engine.isFullTextReady
        ? " · 含正文" : " · 正在读入正文，结果将自动更新";
      if (this.searchScope !== "company" && this.searchScope !== "note") {
        renderCombined(resultsEl, countEl, this.plugin, this.filter, this.searchScope, {
          scope: selectScope,
          project: key => this.openCompanyDrawer(key), note: (hit, tab) => void this.openHit(hit, q, tab),
          work: (hit, tab) => this.openWorkHit(hit, tab), paint: highlightText,
          page: this.searchPage, changePage: page => { this.searchPage = page; },
        }, ftTag);
        return;
      }
      const noMatches = (message: string) => {
        const empty = resultsEl.createDiv({ cls: "cdh-empty" });
        empty.createDiv({ text: this.filter.includeBody && this.engine.isHydratingFullText ? "暂未匹配，仍在检索正文…" : message });
        if (this.filter.groupByCompany) {
          empty.createEl("button", { cls: "cdh-link-btn", text: "改按笔记检索" }).addEventListener("click", () => selectScope("note"));
        }
        empty.createEl("button", { cls: "cdh-link-btn", text: "重置筛选" }).addEventListener("click", () => clearBtn.click());
      };

      if (phone && this.filter.groupByCompany) {
        const f = this.filter;
        const all = !q && f.bucket === "all" && f.member === "all" && f.space === "all" && f.sector === "all" &&
          f.subsector === "all" && f.docType === "all" && !f.days && !f.onlyNeedsReview;
        // Empty search can page the already-sorted company list directly. Do
        // not allocate and sort one hit per note before the first keystroke.
        const hits = all ? this.engine.getAllCompanies() : this.engine.searchCompanies(f, Infinity);
        countEl.setText(`${hits.length} ${isGeneral ? "个项目" : "家公司"}${q ? " · 元数据" : ""}`);
        if (!hits.length) { noMatches("未找到匹配项目，试试按笔记检索。"); return; }
        renderBatch<CompanyEntity | SearchCompanyHit>(resultsEl, hits, 8, hit => {
          const company = "matchingNotes" in hit ? hit.company : hit;
          const row = resultsEl.createDiv({ cls: "cdh-search-company-card cdh-phone-hit", attr: { "data-company-key": company.key } });
          const head = row.createDiv({ cls: "cdh-phone-match" });
          const title = head.createEl("button", { cls: "cdh-sc-name", attr: { "aria-label": `打开${company.name}档案` } });
          highlightText(title, company.name, q);
          title.addEventListener("click", () => this.openCompanyDrawer(company.key));
          const stage = getStageMeta(mode, this.plugin.getEffectiveStage(company));
          head.createSpan({ text: `${stage.shortLabel} · ${company.noteCount} 篇`, cls: "cdh-note-date" });
          const memo = this.plugin.getCompanyMemo(company.key);
          if (memo) row.createDiv({ cls: "cdh-card-memo", text: memo });
          const addNote = (note: CompanyEntity["notes"][number]) => {
            const line = row.createDiv({ cls: "cdh-phone-result-row" });
            const item = line.createEl("button", { cls: "cdh-phone-result", attr: { title: note.path } });
            highlightText(item.createSpan(), note.title, q);
            item.createSpan({ cls: "cdh-note-date", text: (note.date || localDay(new Date(note.mtime))).slice(5) });
            item.addEventListener("click", e => void this.openNoteFile(note.path, e.ctrlKey || e.metaKey));
            noteActions(this.plugin, line, note.path, note.title);
          };
          if ("matchingNotes" in hit) for (const match of hit.matchingNotes) addNote(match.note);
          else addNote(company.notes[0]);
        }, page => { this.searchPage = page; }, this.searchPage);
        return;
      }
      if (this.filter.groupByCompany) {
        const compHits = this.engine.searchCompanies(this.filter, Infinity);
        countEl.setText(`${compHits.length} ${isGeneral ? "个项目" : "家公司"}${ftTag}`);
        if (!compHits.length) {
          noMatches(isGeneral ? "没有匹配项目，独立笔记不归入项目。" : "没有匹配公司，行业研究和周会可能没有关联公司。");
          return;
        }
        renderBatch(resultsEl, compHits, 24, hit => {
          const c = hit.company;
          const eff = this.plugin.getEffectiveStage(c);
          const effMeta = getStageMeta(mode, eff);
          const row = resultsEl.createDiv({ cls: "cdh-search-company-card", attr: { "data-company-key": c.key } });

          const header = row.createDiv({ cls: "cdh-sc-header" });
          const left = header.createDiv({ cls: "cdh-sc-left" });
          const sDot = left.createSpan({ cls: "cdh-stage-dot" });
          sDot.style.backgroundColor = effMeta.dotColor;

          const nameBtn = left.createEl("button", { cls: "cdh-sc-name" });
          highlightText(nameBtn, c.name, q);
          nameBtn.addEventListener("click", () => this.openCompanyDrawer(c.key));

          left.createSpan({ text: effMeta.shortLabel, cls: "cdh-stage-chip" });
          if (isGeneral) this.renderSpacePill(left, c.primarySpace);
          left.createSpan({
            text: c.subsector ? `${c.sector} · ${c.subsector}` : c.sector,
            cls: "cdh-muted-text",
          });
          if (!isGeneral && c.isCrossMember) left.createSpan({ text: "协作", cls: "cdh-mini-cross" });

          const right = header.createDiv({ cls: "cdh-sc-right" });
          if (!isGeneral) this.renderAvatarStack(right, c.members);
          right.createSpan({ text: `${c.noteCount}篇`, cls: "cdh-muted-text" });
          if (c.attachmentCount > 0) {
            const att = right.createSpan({ cls: "cdh-inline-stat" });
            addSvgIcon(att, "paperclip", "cdh-xxs-svg");
            att.createSpan({ text: String(c.attachmentCount) });
          }
          right.createSpan({ text: c.latestDate, cls: "cdh-date-text" });

          const memo = this.plugin.getCompanyMemo(c.key);
          if (memo) row.createDiv({ text: memo, cls: "cdh-card-memo" });

          const notesWrap = row.createDiv({ cls: "cdh-sc-notes" });
          for (const nh of hit.matchingNotes) {
            const nRow = notesWrap.createDiv({ cls: "cdh-sc-note-item" });
            actionable(nRow, `打开 ${nh.note.title}`);
            nRow.title = nh.note.title;
            nRow.addEventListener("click", (e) => {
              e.stopPropagation();
              void this.openHit(nh, q, e.metaKey || e.ctrlKey);
            });
            nRow.createSpan({ text: nh.note.date.slice(2) || "—", cls: "cdh-note-date" });
            nRow.createSpan({
              text: memberInitial(nh.note.member),
              cls: `cdh-avatar-sm is-m-${this.plugin.profile.tone(nh.note.member)}`,
              attr: { title: nh.note.member },
            });
            const tSpan = nRow.createSpan({ cls: "cdh-note-title" });
            highlightText(tSpan, nh.note.title, q);
            noteActions(this.plugin, nRow, nh.note.path, nh.note.title);

            if (this.snippets) {
              const snipEl = notesWrap.createDiv({ cls: "cdh-snippet", attr: { "data-path": nh.note.path } });
              if (nh.snippet) highlightText(snipEl, nh.snippet, q);
              this.snippets.observe(snipEl);
            }
          }

          if (c.noteCount > 3) {
            const openAll = row.createEl("button", { text: `全部 ${c.noteCount} 篇`, cls: "cdh-link-btn" });
            addSvgIcon(openAll, "chevron-right", "cdh-xs-svg");
            openAll.addEventListener("click", () => this.openCompanyDrawer(c.key));
          }
        }, page => { this.searchPage = page; this.snippets?.disconnect(); }, this.searchPage);
      } else {
        const noteHits = this.engine.searchNotes(this.filter, this.plugin.settings.showIndexUtilityNotesInSearch, Infinity);
        countEl.setText(`${noteHits.length} 篇笔记${ftTag}`);
        if (!noteHits.length) {
          noMatches("未找到匹配笔记，试试更短的关键词或其他时间范围。");
          return;
        }
        renderBatch(resultsEl, noteHits, phone ? 10 : 40, nh => {
          const n = nh.note;
          const card = resultsEl.createDiv({ cls: "cdh-note-result-card" });
          actionable(card, `打开 ${n.title}`);
          card.addEventListener("click", (e) => void this.openHit(nh, q, e.metaKey || e.ctrlKey));

          const top = card.createDiv({ cls: "cdh-nr-top" });
          const titleEl = top.createSpan({ cls: "cdh-nr-title" });
          highlightText(titleEl, n.title, q);

          const meta = top.createDiv({ cls: "cdh-nr-meta" });
          if (isGeneral) {
            this.renderSpacePill(meta, n.space);
          } else {
            meta.createSpan({ text: BUCKET_META[n.bucket].shortLabel, cls: "cdh-stage-chip" });
            meta.createSpan({ text: n.member, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(n.member)}` });
          }
          meta.createSpan({ text: n.sector, cls: "cdh-muted-text" });
          meta.createSpan({ text: n.date || "—", cls: "cdh-date-text" });
          noteActions(this.plugin, top, n.path, n.title);

          const snipEl = card.createDiv({ cls: "cdh-snippet" });
          if (nh.snippet) highlightText(snipEl, nh.snippet, q);
          if (this.snippets) {
            snipEl.dataset.path = n.path;
            this.snippets.observe(snipEl);
          }

          const pathLine = card.createDiv({ cls: "cdh-nr-path" });
          pathLine.createSpan({ text: n.path });
          if (n.companyKey) {
            const compLink = pathLine.createEl("button", { text: n.company, cls: "cdh-inline-link" });
            compLink.addEventListener("click", (e) => {
              e.stopPropagation();
              this.openCompanyDrawer(n.companyKey);
            });
          }
        }, page => { this.searchPage = page; this.snippets?.disconnect(); }, this.searchPage);
      }
    };
    this.refreshResults = () => {
      const top = this.bodyEl.scrollTop || this.searchTop;
      renderResults(true);
      this.bodyEl.scrollTop = top;
    };
    const queue = () => {
      this.filter.query = input.value;
      this.searchPage = 1;
      this.searchTop = this.bodyEl.scrollTop = 0;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      if (this.filter.query.trim()) this.searchTimer = window.setTimeout(renderResults, phone ? 105 : 135);
      else renderResults();
    };
    input.addEventListener("input", e => {
      if ((e as InputEvent).isComposing) {
        if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
        this.searchTimer = null;
      } else queue();
    });
    input.addEventListener("compositionend", queue);

    renderResults(true);
  }

  // ==================== TAB 4: 团队动态 / 空间总览 ====================

  private renderTeamTab(): void {
    const general = this.plugin.getVaultMode() === "general";
    if (general) {
      const switcher = this.bodyEl.createDiv({ cls: "cdh-seg-group cdh-space-mode", attr: { role: "group", "aria-label": "空间视图" } });
      for (const [activity, label] of [[false, "Eigen 工作台"], [true, "全部动态"]] as const) {
        const selected = activity === this.spaceActivity;
        const button = switcher.createEl("button", { text: label, cls: `cdh-seg-btn ${selected ? "is-active" : ""}`,
          attr: { "aria-pressed": String(selected) } });
        button.addEventListener("click", () => {
          if (selected) return;
          this.spaceActivity = activity;
          this.renderBody();
          this.bodyEl.scrollTop = 0;
          this.bodyEl.querySelector<HTMLElement>(".cdh-space-mode .is-active")?.focus({ preventScroll: true });
        });
      }
      if (!this.spaceActivity) {
        renderEigenDesk(this.bodyEl, this.plugin, {
          resume: this.resumeTopic,
          scene: scene => new HubNavigator(this.plugin, { view: this, key: scene.kind === "eigen" ? scene.key : undefined, scene }).open(),
          filters: this.deskFilters,
          open: (path, tab) => void this.openNoteFile(path, tab),
          project: key => this.openCompanyDrawer(key),
          followUp: (company, note) => {
            this.actions.start(company.key, { path: note.path, label: note.title, mtime: note.mtime });
            this.openCompanyDrawer(company.key);
            this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
          },
        });
        return;
      }
    }
    const toolbar = this.bodyEl.createDiv({ cls: "cdh-subtoolbar cdh-pulse-head" });
    const title = toolbar.createDiv({ cls: "cdh-toolbar-left" });
    title.createSpan({ text: general ? "空间动态" : "团队动态", cls: "cdh-section-heading" });
    const seg = toolbar.createDiv({ cls: "cdh-seg-group" });
    for (const d of [7, 30, 90]) {
      const active = this.teamDays === d;
      const btn = seg.createEl("button", {
        text: `${d} 天`, cls: `cdh-seg-btn ${active ? "is-active" : ""}`, attr: { "aria-pressed": String(active) },
      });
      btn.addEventListener("click", () => {
        this.teamDays = d;
        this.renderBody();
        this.bodyEl.querySelector<HTMLElement>(".cdh-pulse-head .is-active")?.focus({ preventScroll: true });
      });
    }
    const cutoff = Date.now() - this.teamDays * 86400_000;
    const all = this.engine.getAllNotes();
    const notes = all.filter(n => !n.isIndexOrUtility && n.dateMs >= cutoff)
      .sort((a, b) => b.dateMs - a.dateMs || b.mtime - a.mtime);
    const recent = { days: this.teamDays, groupByCompany: false };
    const review = notes.filter(n => n.needsReview).length;
    title.createEl("button", { text: `${notes.length} 篇笔记`, cls: "cdh-link-btn" })
      .addEventListener("click", () => this.jumpToSearch(recent));
    if (review) title.createEl("button", { text: `${review} 篇待复核`, cls: "cdh-micro-badge is-amber" })
      .addEventListener("click", () => this.jumpToSearch({ ...recent, onlyNeedsReview: true }));

    if (!general) {
      const weekly = all.filter(n => n.bucket === "weekly_pb" && n.path.includes("00-周会") && !n.isIndexOrUtility)
        .sort((a, b) => b.dateMs - a.dateMs).slice(0, 6);
      if (weekly.length) {
        const bar = this.bodyEl.createDiv({ cls: "cdh-weekly-strip" });
        bar.createSpan({ text: "最近周会", cls: "cdh-facet-label" });
        for (const w of weekly) {
          bar.createEl("button", { text: w.basename.replace(/^每周复盘\s*-\s*/, ""), cls: "cdh-sub-pill" })
            .addEventListener("click", e => this.openNoteFile(w.path, e.metaKey || e.ctrlKey));
        }
      }
    }
    const featured = this.engine.getAllCompanies().filter(c => c.latestDateMs >= cutoff && (general || c.isCrossMember));
    if (featured.length) {
      const block = this.bodyEl.createDiv({ cls: "cdh-team-block" });
      const head = block.createDiv({ cls: "cdh-block-head" });
      head.createSpan({ text: `${general ? "活跃项目与工作流" : "跨成员共同覆盖"} · ${featured.length}`, cls: "cdh-block-title" });
      const more = head.createEl("button", { text: "查看全部", cls: "cdh-link-btn" });
      addSvgIcon(more, "chevron-right", "cdh-xs-svg");
      more.addEventListener("click", () => this.jumpToSearch({ days: this.teamDays, member: general ? "all" : "cross" }));
      const cards = block.createDiv({ cls: "cdh-cross-grid" });
      for (const c of featured.slice(0, phone ? 2 : 8)) this.renderCompanyCard(cards, c, false);
    }
    const grid = this.bodyEl.createDiv({ cls: "cdh-member-grid" });
    const groups: Array<{ label: string; member?: MemberId; space?: SpaceId | "CodingDaily" }> = general ? [
      { label: "Eigen Partner", space: "Eigen" }, { label: "Quant & OpenClaw", space: "Quant" },
      { label: "投资 & CDH", space: "Deals" }, { label: "Coding & 日常", space: "CodingDaily" },
    ] : this.plugin.profile.members.map(member => ({ member, label: member }));
    if (phone && general) {
      const picker = grid.createDiv({ cls: "cdh-mobile-sections", attr: { role: "group", "aria-label": "选择空间" } });
      for (const group of groups) {
        const space = group.space!;
        const button = picker.createEl("button", { cls: "cdh-choice", text: space === "CodingDaily" ? "工具日常" : SPACE_META[space].shortLabel,
          attr: { "aria-label": group.label, "aria-pressed": String(this.phoneSpace === space) } });
        button.addEventListener("click", () => {
          if (this.phoneSpace === space) return;
          this.phoneSpace = space;
          this.renderBody();
        });
      }
      toolbar.after(grid);
    }
    for (const { label, member, space } of groups) {
      if (phone && general && this.phoneSpace !== space) continue;
      const matching = notes.filter(n => member ? n.member === member : space === "CodingDaily" ?
        n.space === "Coding" || n.space === "Daily" : n.space === space);
      const entities = new Set(matching.map(n => n.companyKey).filter(Boolean));
      const col = grid.createDiv({ cls: "cdh-member-col" });
      const head = col.createDiv({ cls: "cdh-kanban-head" });
      const left = head.createDiv({ cls: "cdh-kh-left" });
      if (member) left.createSpan({ text: memberInitial(member), cls: `cdh-avatar is-m-${this.plugin.profile.tone(member)}` });
      if (space) left.createSpan({ cls: "cdh-stage-dot" }).style.backgroundColor = SPACE_META[space === "CodingDaily" ? "Coding" : space].color;
      left.createSpan({ text: label, cls: "cdh-kanban-title" });
      const stats = head.createEl("button", { text: `${matching.length} 篇 · ${entities.size} ${general ? "项" : "家"}`, cls: "cdh-link-btn" });
      stats.addEventListener("click", () => this.jumpToSearch({ ...recent, member: member ?? "all", space: space ?? "all" }));
      const list = col.createDiv({ cls: "cdh-team-note-list" });
      if (!matching.length) list.createDiv({ text: `近 ${this.teamDays} 天暂无更新`, cls: "cdh-empty-small" });
      renderBatch(list, matching, phone ? 5 : 12, n => {
        const item = list.createDiv({ cls: "cdh-team-note-item" });
        item.addEventListener("click", e => this.openNoteFile(n.path, e.metaKey || e.ctrlKey));
        const row = item.createDiv({ cls: "cdh-tn-row1" });
        row.createSpan({ text: n.date.slice(5) || localDay(new Date(n.mtime)).slice(5), cls: "cdh-note-date" });
        if (n.companyKey) {
          const open = row.createEl("button", { text: n.company, cls: "cdh-inline-company" });
          open.addEventListener("click", e => { e.stopPropagation(); this.openCompanyDrawer(n.companyKey); });
        }
        if (n.needsReview) row.createSpan({ cls: "cdh-micro-badge is-amber", text: "待核" });
        actionable(item.createDiv({ text: n.title, cls: "cdh-tn-title", attr: { title: n.title } }));
      });
    }
  }

  // ==================== TAB 5: 近期上传与归档 ====================

  private changeInbox(run: () => void): void {
    try { run(); }
    catch (error) { new Notice((error as Error).message); return; }
    this.engine.trigger("inbox-updated");
  }

  private renderDismissed(parent: HTMLElement): void {
    const { dismissed } = this.plugin.inbox;
    if (!dismissed) return;
    const line = parent.createDiv({ cls: "cdh-inbox-dismissed" });
    line.createSpan({ text: `已收起 ${dismissed} 件，只影响本机` });
    line.createEl("button", { cls: "cdh-link-btn", text: "恢复" })
      .addEventListener("click", () => this.changeInbox(() => this.plugin.inbox.restoreAll()));
  }

  private renderArchiveTab(): void {
    const mode = this.plugin.getVaultMode();
    const isGeneral = mode === "general";
    const layout = this.bodyEl.querySelector<HTMLElement>(".cdh-archive-layout") ?? this.bodyEl.createDiv({ cls: "cdh-archive-layout" });
    const pendingItems = this.plugin.inbox.pending;
    if (phone) {
      const picker = this.bodyEl.querySelector<HTMLElement>(".cdh-mobile-sections") ?? this.bodyEl.createDiv({ cls: "cdh-mobile-sections",
        attr: { role: "group", "aria-label": "选择归档操作" } });
      picker.empty();
      for (const [id, label] of [["capture", "收集"], ["queue", `待整理 ${pendingItems.length}`], ["history", "入库记录"]] as const) {
        const btn = picker.createEl("button", { cls: "cdh-choice", text: label, attr: { "aria-pressed": String(this.archiveSection === id) } });
        btn.addEventListener("click", () => {
          if (this.archiveSection === id) return;
          this.archiveSection = id;
          this.renderArchiveTab();
          this.bodyEl.scrollTop = 0;
        });
      }
      layout.before(picker);
      layout.dataset.section = this.archiveSection;
      if (this.archiveSection !== "history") layout.querySelector(".cdh-archive-right")?.remove();
      if (this.archiveSection !== "queue") layout.querySelector(".cdh-focus-box")?.remove();
    }
    const leftCol = layout.querySelector<HTMLElement>(".cdh-archive-left") ?? layout.createDiv({ cls: "cdh-archive-left" });
    let form = this.archiveForms.get(mode);
    if (!form) {
      form = new IntakeForm(leftCol, this.plugin, {}, () => {
        if (this.activeTab === "archive") {
          this.inboxQuery = "";
          if (phone) { this.archiveSection = "queue"; this.bodyEl.scrollTop = 0; }
          this.renderArchiveTab();
        }
      }, true);
      this.archiveForms.set(mode, form);
    } else {
      if (form.el.parentElement !== leftCol) leftCol.prepend(form.el);
      form.copies.refresh();
    }
    if (phone && this.archiveSection === "capture") return;
    if (!phone || this.archiveSection === "queue") {
      const intake = form;
      const pendingBox = leftCol.querySelector<HTMLElement>(".cdh-focus-box") ?? leftCol.createDiv({ cls: "cdh-focus-box" });
      const header = pendingBox.querySelector<HTMLElement>(".cdh-fb-head") ?? pendingBox.createDiv({ cls: "cdh-fb-head" });
      const title = header.querySelector<HTMLElement>(".cdh-fb-title") ?? header.createSpan({ cls: "cdh-fb-title", attr: { role: "status" } });
      const search = header.querySelector<HTMLInputElement>("input") ?? header.createEl("input", {
        type: "search", cls: "cdh-text-input cdh-inbox-query", placeholder: "筛选文件或路径", attr: { "aria-label": "筛选待归档文件" },
      });
      if (search.value !== this.inboxQuery) search.value = this.inboxQuery;
      const queue = pendingBox.querySelector<HTMLElement>(".cdh-inbox-queue") ?? pendingBox.createDiv({ cls: "cdh-inbox-queue" });
      const filed = this.plugin.inbox.filed(), twins = this.plugin.inbox.twins();
      const give = async (button: HTMLButtonElement, files: readonly PendingInboxItem[]) => {
        const copies = this.copies.check();
        if (!copies) return;
        this.copies.clear();
        button.disabled = true;
        try { await handOver(this.plugin, files, copies, intake.target); } finally { button.disabled = false; }
      };
      const all = header.querySelector<HTMLButtonElement>(".cdh-inbox-handover") ?? header.createEl("button", { cls: "cdh-cc-btn cdh-inbox-handover",
        attr: { title: "把列出的文件合成一份任务，填入助手的输入框。已注明来源和已经交过的不算在内。" } });
      const showQueue = () => {
        queue.empty();
        const term = this.inboxQuery.trim().toLowerCase();
        const items = term ? pendingItems.filter(item => item.path.toLowerCase().includes(term)) : pendingItems;
        const open = items.filter(item => !filed.has(item.path) && !this.plugin.inbox.handed(item));
        title.setText(`待归档 · ${term ? `${items.length} / ` : ""}${pendingItems.length}`);
        all.hidden = mobile || open.length < 2;
        all.setText(`交给助手 ${open.length} 件`);
        all.onclick = () => void give(all, open);
        this.renderDismissed(queue);
        if (!items.length) {
          queue.createDiv({ text: term ? "没有匹配文件，试试其他关键词。" : "Inbox 和录音目录没有待整理文件。", cls: "cdh-empty-small" });
          return;
        }
        this.copies.draw(queue);
        this.pages.draw(`inbox:${term}`, queue, items, phone ? 8 : 15, item => {
          const row = queue.createDiv({ cls: "cdh-focus-row" });
          const info = row.createDiv({ cls: "cdh-fr-info is-clickable", attr: { title: item.path } });
          actionable(info);
          info.addEventListener("click", e => this.openNoteFile(item.path, e.metaKey || e.ctrlKey));
          const line = info.createDiv({ cls: "cdh-kh-left" });
          line.createSpan({ text: item.ext.toUpperCase(), cls: "cdh-ext-badge" });
          line.createSpan({ text: item.name, cls: "cdh-fr-name" });
          info.createDiv({ cls: "cdh-muted-text", text: [filed.get(item.path) ?? (twins.has(item.path) ? twinLabel(twins.get(item.path)!) : placeOf(item)), formatFileSize(item.size), formatTimeAgo(item.mtime), this.plugin.inbox.handed(item)].filter(Boolean).join(" · ") });
          const preview = canPreview(item.path);
          if (preview || mobile) row.createEl("button", { cls: "cdh-link-btn", text: preview ? "预览" : "打开" })
            .addEventListener("click", () => preview ? this.preview(item.path) : void this.openNoteFile(item.path, false));
          const hide = row.createEl("button", { cls: "cdh-link-btn cdh-inbox-hide", attr: { title: "不再提示。文件留在原处，改动后会再出现", "aria-label": `不再提示 ${item.name}` } });
          setIcon(hide, "eye-off");
          hide.addEventListener("click", () => this.changeInbox(() => this.plugin.inbox.dismiss([item])));
          if (mobile) return;
          const btn = row.createEl("button", { cls: "cdh-cc-btn" });
          addSvgIcon(btn, "sparkles", "cdh-xs-svg");
          btn.createSpan({ text: "归档" });
          btn.addEventListener("click", () => void give(btn, [item]));
        });
      };
      search.oninput = () => { this.inboxQuery = search.value; showQueue(); };
      showQueue();
      if (phone) return;
    }

    const rightCol = layout.querySelector<HTMLElement>(".cdh-archive-right") ?? layout.createDiv({ cls: "cdh-archive-right" });
    rightCol.empty();
    const rHead = rightCol.createDiv({ cls: "cdh-subtoolbar cdh-archive-head" });
    const heading = rHead.createDiv({ cls: "cdh-toolbar-left" });
    heading.createSpan({ text: "入库记录", cls: "cdh-block-title" });
    const range = heading.createEl("select", { cls: "cdh-select", attr: { "aria-label": "入库时间" } });
    range.createEl("option", { value: "7", text: "近 7 天" });
    range.createEl("option", { value: "30", text: "近 30 天" });
    range.createEl("option", { value: "0", text: "全部时间" });
    range.value = String(this.archiveDays);
    range.addEventListener("change", () => {
      this.archiveDays = Number(range.value);
      this.renderArchiveTab();
      rightCol.querySelector<HTMLElement>("select")?.focus({ preventScroll: true });
    });
    const since = this.archiveDays ? Date.now() - this.archiveDays * 86400_000 : 0;

    const seg = rHead.createDiv({ cls: "cdh-seg-group" });
    const filterModes: Array<{ id: ArchiveFeedFilter; label: string }> = isGeneral
      ? [
          { id: "all", label: "全部" },
          { id: "eigen", label: "Eigen" },
          { id: "quant", label: "Quant" },
          { id: "deals", label: "投资" },
          { id: "attachments", label: "附件" },
        ]
      : [
          { id: "all", label: "全部" },
          { id: "owner", label: this.plugin.profile.owner },
          { id: "attachments", label: "附件" },
          { id: "review", label: "待复核" },
        ];
    for (const fm of filterModes) {
      const btn = seg.createEl("button", {
        text: fm.label,
        cls: `cdh-seg-btn ${this.archiveFeedFilter === fm.id ? "is-active" : ""}`,
      });
      btn.addEventListener("click", () => {
        this.archiveFeedFilter = fm.id;
        this.renderArchiveTab();
        rightCol.querySelector<HTMLElement>(".cdh-seg-btn.is-active")?.focus({ preventScroll: true });
      });
    }

    if (this.archiveFeedFilter === "attachments") {
      const atts = this.engine
        .getAllAttachments()
        .filter(a => a.mtime >= since && !a.path.startsWith("1. Inbox/") && !a.path.startsWith("Recording/Audio/"))
        .sort((a, b) => b.mtime - a.mtime);

      if (atts.length === 0) {
        rightCol.createDiv({ text: "暂无已归档附件", cls: "cdh-empty" });
        return;
      }

      const list = rightCol.createDiv({ cls: "cdh-archive-feed" });
      renderBatch(list, atts, phone ? 10 : 30, a => {
        const card = list.createDiv({ cls: "cdh-archive-item" });
        card.addEventListener("click", (e) => this.openNoteFile(a.path, e.metaKey || e.ctrlKey));
        card.createSpan({ text: a.ext.toUpperCase(), cls: "cdh-ext-badge" });
        const main = card.createDiv({ cls: "cdh-ai-main" });
        const link = main.createDiv({ text: a.name, cls: "cdh-ai-title", attr: { title: a.name } });
        actionable(link);
        main.createDiv({ text: a.path, cls: "cdh-muted-text" });
        const meta = card.createDiv({ cls: "cdh-ai-meta" });
        if (a.companyKey) {
          const cb = meta.createEl("button", { text: a.companyDisplay, cls: "cdh-cp-match" });
          cb.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openCompanyDrawer(a.companyKey);
          });
        }
        meta.createSpan({ text: formatFileSize(a.size), cls: "cdh-date-text" });
        meta.createSpan({ text: formatTimeAgo(a.mtime), cls: "cdh-date-text" });
      });
      return;
    }

    const notes = this.engine
      .getAllNotes()
      .filter((n) => {
        if (n.isIndexOrUtility || n.path.startsWith("1. Inbox/") || Math.max(n.mtime, n.dateMs) < since) return false;
        if (this.archiveFeedFilter === "owner" && n.member !== this.plugin.profile.owner) return false;
        if (this.archiveFeedFilter === "review" && !n.needsReview) return false;
        if (this.archiveFeedFilter === "eigen" && n.space !== "Eigen") return false;
        if (this.archiveFeedFilter === "quant" && n.space !== "Quant") return false;
        if (this.archiveFeedFilter === "deals" && n.space !== "Deals") return false;
        return true;
      })
      .sort((a, b) => Math.max(b.mtime, b.dateMs) - Math.max(a.mtime, a.dateMs));

    if (notes.length === 0) {
      rightCol.createDiv({ text: "该筛选下暂无近期归档笔记", cls: "cdh-empty" });
      return;
    }

    const todayStr = isoDateOffset(0);
    const yesterdayStr = isoDateOffset(-1);
    const d7 = Date.now() - 7 * 86400_000;

    const groups = new Map<string, typeof notes>();
    for (const n of notes) {
      const ts = Math.max(n.mtime, n.dateMs);
      const ds = localDay(new Date(ts));
      const label =
        ds === todayStr
          ? "今天"
          : ds === yesterdayStr
          ? "昨天"
          : ts >= d7
          ? "近 7 天"
          : "更早归档";
      const arr = groups.get(label) || [];
      arr.push(n);
      groups.set(label, arr);
    }

    for (const [label, list] of groups.entries()) {
      const grp = rightCol.createDiv({ cls: "cdh-day-group" });
      grp.createDiv({ text: `${label} (${list.length})`, cls: "cdh-day-header" });
      const feed = grp.createDiv({ cls: "cdh-archive-feed" });

      renderBatch(feed, list, phone ? 5 : 24, n => {
        const card = feed.createDiv({ cls: "cdh-archive-item" });
        card.addEventListener("click", (e) => this.openNoteFile(n.path, e.metaKey || e.ctrlKey));

        if (isGeneral) {
          this.renderSpacePill(card, n.space);
        } else {
          card.createSpan({
            text: memberInitial(n.member),
            cls: `cdh-avatar-sm is-m-${this.plugin.profile.tone(n.member)}`,
            attr: { title: n.member },
          });
        }

        const main = card.createDiv({ cls: "cdh-ai-main" });
        const top = main.createDiv({ cls: "cdh-kh-left" });
        actionable(top.createSpan({ text: n.title, cls: "cdh-ai-title", attr: { title: n.title } }));
        if (n.needsReview) top.createSpan({ text: "待核", cls: "cdh-micro-badge is-amber" });

        const sub = main.createDiv({ cls: "cdh-ai-sub" });
        if (!isGeneral) {
          sub.createSpan({ text: BUCKET_META[n.bucket].shortLabel, cls: "cdh-stage-chip" });
        }
        sub.createSpan({ text: n.sector, cls: "cdh-muted-text" });
        if (n.companyKey) {
          const cb = sub.createEl("button", { text: n.company, cls: "cdh-cp-match" });
          cb.addEventListener("click", (e) => {
            e.stopPropagation();
            this.openCompanyDrawer(n.companyKey);
          });
        }

        const right = card.createDiv({ cls: "cdh-ai-meta" });
        right.createSpan({ text: n.date || localDay(new Date(n.mtime)), cls: "cdh-date-text" });
        right.createSpan({ text: formatTimeAgo(n.mtime), cls: "cdh-muted-text" });
      });
    }
  }

  // ==================== FLOATING LIQUID GLASS COMPANY SHEET ====================

  private renderDrawer(): void {
    if (this.detailTimer) window.clearTimeout(this.detailTimer);
    this.refreshLibrary = undefined;
    const onNames = !!this.drawerEl.querySelector(".cdh-same-names")?.contains(this.rootEl.ownerDocument.activeElement);
    this.drawerEl.empty();
    if (!this.selectedCompanyKey) {
      this.drawerEl.addClass("is-hidden");
      this.backdropEl.addClass("is-hidden");
      return;
    }
    const comp = this.engine.getCompany(this.selectedCompanyKey);
    if (!comp) {
      this.closeCompanyDrawer();
      return;
    }
    this.selectedCompanyKey = comp.key;
    if (this.desk) this.desk.key = comp.key;
    this.drawerEl.setAttribute("aria-label", `${comp.name}档案`);
    this.drawerEl.removeClass("is-hidden");
    this.backdropEl.removeClass("is-hidden");
    if (this.desk) {
      this.drawerEl.setAttribute("aria-label", `${comp.name}工作区`);
      this.desk.render(this.drawerEl, comp);
      this.refreshFileShortcut();
      renderKitStrip(this.drawerEl.createDiv({ cls: "cdh-kit-strip" }), this.plugin, comp, path => this.preview(path));
      const panel = this.drawerEl.createDiv({ cls: "cdh-follow-ups" });
      this.actions.renderProject(panel, comp);
      this.renderDetailLibrary(comp);
      return;
    }

    const mode = this.plugin.getVaultMode();
    const isGeneral = mode === "general";
    const effStage = this.plugin.getEffectiveStage(comp);
    const effMeta = getStageMeta(mode, effStage);
    const isPinned = this.plugin.isCompanyPinned(comp.key);

    const head = this.drawerEl.createDiv({ cls: "cdh-drawer-head" });
    if (this.drawerHistory.length) {
      const back = head.createEl("button", { cls: "cdh-sheet-icon-btn", attr: { "aria-label": "返回上一份档案" } });
      setIcon(back, "arrow-left");
      back.addEventListener("click", () => {
        while (this.drawerHistory.length) {
          const previous = this.drawerHistory.pop()!;
          if (!this.engine.getCompany(previous.key)) continue;
          const desk = previous.desk ? this.makeDesk(previous.key, previous.note) : undefined;
          // Reopen only the companion panel, not its native editor.
          this.selectProject(previous.key, previous.tab, desk, previous);
          return;
        }
        this.closeCompanyDrawer();
      });
    }
    const titleWrap = head.createDiv({ cls: "cdh-drawer-title-wrap" });
    projectHeading(titleWrap, comp.name, () => new ProjectSwitcher(this.plugin, this).open());
    const subMeta = titleWrap.createDiv({ cls: "cdh-drawer-aliases" });
    subMeta.setText(
      [effMeta.shortLabel, comp.subsector || comp.sector, `${comp.noteCount} 篇`, comp.attachmentCount ? `${comp.attachmentCount} 附件` : ""]
        .filter(Boolean)
        .join(" · ")
    );

    const headBtns = head.createDiv({ cls: "cdh-drawer-head-btns" });
    const pinBtn = headBtns.createEl("button", {
      cls: `cdh-sheet-icon-btn ${isPinned ? "is-pinned" : ""}`,
      attr: { "aria-label": isPinned ? "取消置顶" : "置顶", "aria-pressed": String(isPinned) },
    });
    setIcon(pinBtn, "star");
    pinBtn.addEventListener("click", () => void this.togglePin(comp, pinBtn));

    const closeBtn = headBtns.createEl("button", {
      cls: "cdh-sheet-icon-btn cdh-drawer-close",
      attr: { "aria-label": "关闭档案 (Esc)" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.closeCompanyDrawer());
    this.refreshFileShortcut();

    const actions = this.drawerEl.createDiv({ cls: "cdh-project-actions", attr: { role: "group", "aria-label": "项目操作" } });
    const create = actions.createEl("button", { cls: "cdh-btn-primary cdh-new-project-note", attr: { "aria-haspopup": "dialog" } });
    addSvgIcon(create, "file-plus-2", "cdh-nav-icon");
    create.createSpan({ text: "新建笔记" });
    create.addEventListener("click", () => {
      this.captureWorkspace();
      this.plugin.newProjectNote(comp.key);
    });
    const workspace = actions.createEl("button", { cls: "cdh-btn-secondary cdh-open-workspace", attr: { "aria-label": "打开项目工作区" } });
    addSvgIcon(workspace, "columns-2", "cdh-nav-icon");
    workspace.createSpan({ text: "工作区" });
    workspace.addEventListener("click", () => this.enterWorkspace(comp.key));
    const intake = actions.createEl("button", { cls: "cdh-btn-secondary cdh-project-intake", attr: { "aria-haspopup": "dialog" } });
    addSvgIcon(intake, "upload-cloud", "cdh-nav-icon");
    intake.createSpan({ text: "收集资料" });
    intake.addEventListener("click", () => {
      const defaultBucket = isGeneral
        ? comp.primarySpace === "Eigen"
          ? "0. Eigen Partner"
          : comp.primarySpace === "Quant"
          ? "0. Quant Everything"
          : comp.primarySpace === "Coding"
          ? "0. Coding Everything"
          : comp.primarySpace === "Daily"
          ? "Daily Mundane"
          : effStage === "portfolio" && comp.notes.some(n => n.directInvestment)
          ? this.plugin.profile.directRoot
          : effStage === "portfolio"
          ? "0. 个人一级投资"
          : effStage === "active" && comp.primaryBucket === "portfolio"
          ? "Portfolio"
          : effStage === "active" && comp.primaryBucket === "pipeline"
          ? "Deal Pipeline"
          : effMeta.folderName
        : effMeta.folderName;
      this.plugin.openIntakeModal({
        company: comp.name,
        bucketFolder: defaultBucket,
      });
    });
    const more = actions.createEl("button", { cls: "cdh-btn-secondary cdh-project-more", attr: { "aria-label": "更多项目操作", "aria-haspopup": "menu" } });
    setIcon(more, "ellipsis");
    more.addEventListener("click", () => {
      const menu = new Menu();
      addContextMenu(this.plugin, menu, { key: comp.key, view: this, scene: this.projectScene() }, more.ownerDocument);
      if (!mobile) menu.addItem(i => i.setIcon("sparkles").setTitle("Claudian 速览").onClick(() => {
        void sendPromptToAssistant(this.app, buildCompanyBriefPrompt(comp, mode), "claudian");
      }));
      this.showActions(menu, more);
    });

    const latest = comp.notes[0];
    const progress = this.drawerEl.createDiv({ cls: "cdh-project-progress" });
    const progressHead = progress.createDiv({ cls: "cdh-fb-head" });
    progressHead.createSpan({ text: "最新进展", cls: "cdh-fb-title" });
    progressHead.createSpan({ text: `${latest.date || localDay(new Date(latest.mtime))} · ${latest.member}`, cls: "cdh-muted-text" });
    const latestNote = progress.createEl("button", { cls: "cdh-progress-note", attr: { title: latest.path } });
    addSvgIcon(latestNote, "file-text", "cdh-nav-icon");
    latestNote.createSpan({ text: latest.title });
    addSvgIcon(latestNote, "arrow-up-right", "cdh-xs-svg");
    latestNote.addEventListener("click", e => this.openNoteFile(latest.path, e.metaKey || e.ctrlKey));
    if (comp.stageNote && comp.stageNote !== latest.title) {
      const stage = progress.createDiv({ cls: "cdh-drawer-stage", text: comp.stageNote });
      if (comp.stageNote.length > 88) {
        stage.addClass("is-brief");
        const more = progress.createEl("button", { cls: "cdh-link-btn cdh-expand-progress", text: "展开进展", attr: { "aria-expanded": "false" } });
        more.addEventListener("click", () => {
          const collapsed = stage.classList.toggle("is-brief");
          more.setAttribute("aria-expanded", String(!collapsed));
          more.setText(collapsed ? "展开进展" : "收起进展");
        });
      }
    }

    this.drawerEl.createDiv({ cls: "cdh-related-meetings" });
    this.refreshRelatedMeetings();
    renderKitStrip(this.drawerEl.createDiv({ cls: "cdh-kit-strip" }), this.plugin, comp, path => this.preview(path));
    const actionPanel = this.drawerEl.createDiv({ cls: "cdh-follow-ups" });
    this.actions.renderProject(actionPanel, comp);

    const trail = this.drawerEl.createDiv({ cls: "cdh-project-links", attr: { role: "group", "aria-label": "快速查看资料" } });
    for (const [id, label] of [["notes", "笔记列表"], ["timeline", "时间线"], ["materials", "材料"]] as const) {
      const link = trail.createEl("button", { cls: "cdh-link-btn", attr: { "data-library": id } });
      addSvgIcon(link, id === "notes" ? "file-text" : id === "timeline" ? "history" : "folder-open", "cdh-xs-svg");
      link.createSpan({ text: label });
      link.addEventListener("click", () => {
        this.drawerEl.querySelector<HTMLElement>(`.cdh-library-controls [data-section="${id}"]`)?.click();
        this.revealLibrary();
      });
    }
    const relations = trail.createEl("button", { cls: "cdh-link-btn cdh-project-map", attr: { "aria-haspopup": "dialog" } });
    addSvgIcon(relations, "network", "cdh-xs-svg");
    relations.createSpan({ text: "关系图" });
    relations.addEventListener("click", () => this.plugin.showRelationships(comp.key));
    const scene = trail.createEl("button", { cls: "cdh-link-btn cdh-project-scene", attr: { "aria-haspopup": "dialog", title: "保存或切换工作现场" } });
    addSvgIcon(scene, "compass", "cdh-xs-svg");
    scene.createSpan({ text: "现场" });
    scene.addEventListener("click", () => this.navigate());

    const updates = this.plugin.activity.changes.get(comp.key) ?? [];
    const later = this.plugin.activity.later.get(comp.key)?.length ?? 0;
    if (updates.length || later) {
      const summary = this.drawerEl.createEl("button", { cls: "cdh-change-summary", attr: { title: "逐条查看，关闭档案不会清除未读动态" } });
      addSvgIcon(summary, "bell", "cdh-nav-icon");
      summary.createSpan({ text: [updates.length && `未读：${changeSummary(updates, this.plugin.profile.owner)}`, later && `稍后 ${later}`].filter(Boolean).join(" · ") });
      addSvgIcon(summary, "chevron-right", "cdh-xs-svg");
      summary.addEventListener("click", () => {
        this.drawerEl.querySelector<HTMLElement>(".cdh-library-controls [data-section=updates]")?.click();
        this.revealLibrary();
      });
    }

    const stageBox = this.drawerEl.createDiv({ cls: "cdh-drawer-stage-picker" });
    const stageHead = stageBox.createDiv({ cls: "cdh-drawer-stage-head" });
    stageHead.createSpan({ text: isGeneral ? "看板位置" : "项目阶段", cls: "cdh-drawer-sec-label" });

    const movableCount = this.plugin.getMovableFileCount(comp, effStage);
    if (!isGeneral && movableCount > 0 && effStage !== "dd") {
      const syncDirBtn = stageHead.createEl("button", {
        text: `移动文件 → ${effMeta.folderName}`,
        cls: "cdh-sync-dir-btn",
      });
      syncDirBtn.addEventListener("click", () => {
        this.plugin.openFolderMoveModal(comp, effStage, () => {
          this.renderBody();
          this.renderDrawer();
        });
      });
    }

    const stepper = stageBox.createDiv({ cls: "cdh-stage-stepper" });
    for (const st of getBoardStageOrder(mode)) {
      const m = getStageMeta(mode, st);
      const active = st === effStage;
      const btn = stepper.createEl("button", {
        cls: `cdh-step-btn ${active ? "is-active" : ""}`, attr: { "aria-pressed": String(active), title: m.label },
      });
      const d = btn.createSpan({ cls: "cdh-stage-dot-sm" });
      d.style.backgroundColor = m.dotColor;
      btn.createSpan({ text: m.shortLabel });
      btn.addEventListener("click", async () => this.handleMoveCompanyStage(comp, st));
    }

    const badges = stageBox.createDiv({ cls: "cdh-drawer-badges" });
    if (comp.sector) badges.createSpan({ text: comp.sector, cls: "cdh-sector-tag" });
    if (isGeneral) {
      for (const sp of comp.spaces) {
        this.renderSpacePill(badges, sp);
      }
      for (const m of comp.members.filter((x) => x !== this.plugin.profile.owner && x !== "Other")) {
        badges.createSpan({ text: m, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(m)}` });
      }
    } else {
      for (const m of comp.members) {
        badges.createSpan({ text: m, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(m)}` });
      }
    }
    if (comp.aliases.length > 0) {
      badges.createSpan({ text: `别名: ${comp.aliases.slice(0, 2).join("/")}`, cls: "cdh-pill" });
    }

    if (comp.hasConflict) {
      const warn = this.drawerEl.createDiv({ cls: "cdh-callout-warn" });
      addSvgIcon(warn, "alert-triangle", "cdh-xs-svg");
      warn.createSpan({ text: isGeneral ? "项目分布在不同目录。切换看板列不会移动原文件。" : "在手或投后项目也出现在已放弃目录，请核对来源后再同步。" });
    }

    if (!badges.childElementCount) badges.remove();
    this.names.focus = onNames;
    renderSameNames(this.drawerEl, this.plugin, comp, this.names, () => this.renderDrawer());
    const memoBox = this.drawerEl.createDiv({ cls: "cdh-drawer-memo-box" });
    const memoHead = memoBox.createDiv({ cls: "cdh-fb-head" });
    memoHead.createSpan({ text: isGeneral ? "项目备忘" : "投资判断与备忘", cls: "cdh-drawer-sec-label" });
    const status = memoHead.createSpan({ cls: "cdh-muted-text", attr: { role: "status" } });
    const memoInput = memoBox.createEl("textarea", {
      cls: "cdh-memo-input", attr: { rows: "2", "aria-label": "项目备忘", placeholder: "记录判断或背景，移出焦点时保存" },
    });
    let savedMemo = this.plugin.getCompanyMemo(comp.key);
    memoInput.value = this.memoDrafts.get(comp.key) ?? savedMemo;
    if (this.memoDrafts.has(comp.key)) status.setText("未保存");
    memoInput.addEventListener("input", () => {
      if (!this.memoDrafts.has(comp.key)) this.memoBases.set(comp.key, savedMemo);
      this.memoDrafts.set(comp.key, memoInput.value);
      status.setText("未保存");
    });
    memoInput.addEventListener("keydown", e => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        memoInput.blur();
        closeBtn.focus({ preventScroll: true });
      }
    });
    memoInput.addEventListener("blur", async () => {
      if (!this.memoDrafts.has(comp.key)) return;
      const value = memoInput.value;
      status.setText("保存中…");
      const saved = await this.saveMemo(comp, value);
      if (saved) savedMemo = value.trim();
      if (memoInput.value === value) status.setText(saved ? "已保存" : "未保存，请重试");
    });
    this.renderDetailLibrary(comp);
    const peers = this.engine.getPeerCompanies(comp, 8);
    if (peers.length > 0) {
      const pSec = this.drawerEl.createDiv({ cls: "cdh-drawer-section" });
      pSec.createDiv({
        text: `${isGeneral ? "同领域" : "同赛道"} (${comp.subsector || comp.sector})`,
        cls: "cdh-drawer-sec-label",
      });
      const pRow = pSec.createDiv({ cls: "cdh-peer-row" });
      for (const p of peers) {
        const pill = pRow.createEl("button", { text: `${p.name} · ${p.noteCount}`, cls: "cdh-sub-pill" });
        pill.addEventListener("click", () => this.openCompanyDrawer(p.key));
      }
    }
  }

  private refreshRelatedMeetings(): void {
    const host = this.drawerEl.querySelector<HTMLElement>(".cdh-related-meetings");
    if (!host || !this.selectedCompanyKey) return;
    host.empty();
    if (!this.plugin.feed.available) return;
    const meetings = this.plugin.meetings.forProject(this.selectedCompanyKey, this.getVisibleCalendarEvents(), this.engine);
    if (!meetings.length) return;
    meetings.sort((a, b) => a.isPast === b.isPast ? (a.isPast ? b.startMs - a.startMs : a.startMs - b.startMs) : a.isPast ? 1 : -1);
    const section = host.createEl("details", { cls: "cdh-project-calendar" });
    section.open = this.meetingsOpen;
    const summary = section.createEl("summary");
    const first = meetings[0];
    summary.createSpan({ cls: "cdh-fb-title", text: `相关日程 · ${meetings.length}` });
    const kind = first.archived ? "历史" : first.isPast ? "上次" : first.startMs <= Date.now() ? "进行中" : "下次";
    summary.createSpan({ cls: "cdh-muted-text", text: `${kind} · ${first.dateStr.slice(5)} ${first.startTime} · ${first.summary}` });
    addSvgIcon(summary, "chevron-down", "cdh-xs-svg");
    const list = section.createDiv();
    const show = () => {
      if (!list.childElementCount) this.pages.draw(`meetings:${this.selectedCompanyKey}`, list, meetings, 3, ev => this.renderAgendaEventCard(list, ev, true));
    };
    if (section.open) show();
    section.addEventListener("toggle", () => {
      if (!section.isConnected) return;
      this.meetingsOpen = section.open;
      if (section.open) show();
    });
  }

  private renderDetailLibrary(comp: CompanyEntity): void {
    const section = this.drawerEl.createDiv({ cls: "cdh-drawer-section" });
    const open = (path: string, tab: boolean) => {
      if (this.desk && !tab && path.toLowerCase().endsWith(".md")) void this.desk.edit(path);
      else void this.openNoteFile(path, tab);
    };
    if (this.desk) section.createDiv({ cls: "cdh-fb-title cdh-desk-library-title", text: "参考资料" });
    const controls = section.createDiv({ cls: "cdh-library-controls" });
    const seg = controls.createDiv({ cls: "cdh-seg-group" });
    const input = controls.createEl("input", {
      type: "search", cls: "cdh-text-input", placeholder: "筛选档案", value: this.detailQuery,
      attr: { "aria-label": "筛选本栏的标题、成员、材料或时间线" },
    });
    const results = section.createDiv({ cls: "cdh-library-results" });
    const render = () => {
      results.empty();
      const term = this.detailQuery.trim().toLowerCase();
      const empty = (text: string) => results.createDiv({ cls: "cdh-empty-small", text: term ? "本栏没有匹配内容" : text });
      if (this.detailTab === "timeline" || this.detailTab === "materials") {
        renderProjectTrail(results, this.plugin, comp, this.detailTab, term, {
          page: this.detailPage, facet: this.detailFacet,
          position: (facet, page) => { this.detailFacet = facet; this.detailPage = page; },
          open,
          preview: path => this.preview(path), meeting: event => this.showBrief(event),
          source: action => void openActionSource(this.plugin, comp.key, action, path => open(path, !mobile)),
          material: (host, path, title) => kitToggle(host, this.plugin, comp.key, path, title),
          followUp: id => this.openAction(comp.key, id),
        });
        return;
      }
      if (this.detailTab === "updates") {
        this.activityFeed.render(results, comp, term);
        return;
      }
      if (this.detailTab === "files") {
        const files = term ? comp.attachments.filter(a => a.name.toLowerCase().includes(term)) : comp.attachments;
        if (!files.length) { empty("尚未关联附件"); return; }
        const list = results.createDiv({ cls: "cdh-att-list" });
        renderBatch(list, files, phone ? 8 : 20, file => {
          const row = list.createDiv({ cls: "cdh-att-item", attr: { title: file.path } });

          row.createSpan({ text: file.ext.toUpperCase(), cls: "cdh-ext-badge" });
          row.createEl("button", { text: file.name, cls: "cdh-att-name" })
            .addEventListener("click", e => void this.openNoteFile(file.path, e.metaKey || e.ctrlKey));
          row.createSpan({ text: formatFileSize(file.size), cls: "cdh-muted-text" });
          kitToggle(row, this.plugin, comp.key, file.path, file.name);
          if (canPreview(file.path)) row.createEl("button", { cls: "cdh-link-btn cdh-preview", text: "预览", attr: { "aria-label": `预览：${file.name}` } })
            .addEventListener("click", () => this.preview(file.path));
        }, page => this.detailPage = page, this.detailPage);
        return;
      }
      const notes = !term && this.detailTab === "notes" ? comp.notes : comp.notes.filter(n => (this.detailTab !== "review" || n.needsReview) &&
        (!term || `${n.title} ${n.member} ${n.date} ${DOC_TYPE_LABELS[n.docType]}`.toLowerCase().includes(term)));
      if (!notes.length) { empty("没有待复核笔记"); return; }
      const list = results.createDiv({ cls: "cdh-timeline" });
      renderBatch(list, notes, phone ? 5 : 16, n => {
        const item = list.createDiv({ cls: "cdh-tl-item", attr: { title: n.path } });
        item.addEventListener("click", e => open(n.path, e.metaKey || e.ctrlKey));
        const meta = item.createDiv({ cls: "cdh-tl-meta" });
        meta.createSpan({ text: n.date || localDay(new Date(n.mtime)), cls: "cdh-note-date" });
        meta.createSpan({ text: n.member, cls: `cdh-member-pill is-m-${this.plugin.profile.tone(n.member)}` });
        meta.createSpan({ text: DOC_TYPE_LABELS[n.docType], cls: "cdh-type-chip" });
        if (n.needsReview) meta.createSpan({ text: "待核", cls: "cdh-pill is-warn" });
        const title = item.createDiv({ cls: "cdh-tl-title" });
        actionable(title);
        highlightText(title, n.title, term);
        const preview = meta.createEl("button", { cls: "cdh-link-btn cdh-preview", text: this.desk ? "对照" : "预览", attr: { "aria-haspopup": this.desk ? "false" : "dialog", "aria-label": `${this.desk ? "对照" : "预览"}：${n.title}` } });
        preview.addEventListener("click", e => { e.stopPropagation(); this.preview(n.path); });
        const star = meta.createEl("button", { cls: "cdh-link-btn cdh-favorite", attr: { "aria-label": `收藏：${n.title}`,
          "aria-pressed": String(this.plugin.work.state.favorites.includes(n.path)) } });
        setIcon(star, "star");
        star.addEventListener("click", e => {
          e.stopPropagation();
          try { star.setAttribute("aria-pressed", String(this.plugin.work.toggleFavorite(n.path))); }
          catch (err) { new Notice((err as Error).message); return; }
          this.engine.trigger("recents-updated");
        });
        noteActions(this.plugin, meta, n.path, n.title);
      }, page => this.detailPage = page, this.detailPage);
    };
    this.refreshLibrary = render;
    const activity = this.plugin.activity;
    const count = activity.changes.get(comp.key)?.length ?? 0;
    for (const [id, label] of [["notes", `笔记 ${comp.noteCount}`], ["timeline", "时间线"], ["materials", "材料"], ["files", comp.attachmentCount ? `附件 ${comp.attachmentCount}` : "附件"], ["review", comp.needsReviewCount ? `待核 ${comp.needsReviewCount}` : "待核"], ["updates", count ? `动态 ${count}` : "动态"]] as const) {
      if (id === "updates" && !count && !activity.later.has(comp.key) && !activity.reviewed.has(comp.key) && this.detailTab !== "updates") continue;
      const active = this.detailTab === id;
      const btn = seg.createEl("button", { cls: `cdh-seg-btn ${active ? "is-active" : ""}`, text: label, attr: { "aria-pressed": String(active), "data-section": id } });
      btn.addEventListener("click", () => {
        if (this.detailTab !== id) { this.detailPage = 1; this.detailFacet = undefined; }
        this.detailTab = id;
        seg.querySelectorAll("button").forEach(el => {
          el.toggleClass("is-active", el === btn);
          el.setAttribute("aria-pressed", String(el === btn));
        });
        render();
      });
    }
    input.addEventListener("input", event => {
      this.detailPage = 1;
      this.detailQuery = input.value;
      if (this.detailTimer) window.clearTimeout(this.detailTimer);
      if ((event as InputEvent).isComposing) return;
      if (mobile && input.value) this.detailTimer = window.setTimeout(render, 100);
      else render();
    });
    render();
  }

  // ==================== SHARED HELPERS ====================

  private createMetricCell(
    parent: HTMLElement,
    label: string,
    value: string,
    sub: string,
    accentHex: string,
    onClick: () => void
  ): void {
    const cell = parent.createDiv({ cls: "cdh-metric-cell" });
    actionable(cell);
    cell.addEventListener("click", onClick);
    const row1 = cell.createDiv({ cls: "cdh-mc-top" });
    const dot = row1.createSpan({ cls: "cdh-stage-dot-sm" });
    dot.style.backgroundColor = accentHex;
    row1.createSpan({ text: label, cls: "cdh-mc-label" });
    const row2 = cell.createDiv({ cls: "cdh-mc-bottom" });
    row2.createSpan({ text: value, cls: "cdh-mc-val" });
    row2.createSpan({ text: sub, cls: "cdh-mc-sub" });
  }

  private renderSpacePill(parent: HTMLElement, space: SpaceId): void {
    const meta = SPACE_META[space];
    const pill = parent.createSpan({ cls: "cdh-space-pill", attr: { title: meta.label } });
    const dot = pill.createSpan({ cls: "cdh-stage-dot-sm" });
    dot.style.backgroundColor = meta.color;
    pill.createSpan({ text: meta.shortLabel });
  }

  private renderAvatarStack(parent: HTMLElement, members: MemberId[]): void {
    const stack = parent.createDiv({ cls: "cdh-avatar-stack" });
    for (const m of members) {
      stack.createSpan({
        text: memberInitial(m),
        cls: `cdh-avatar-sm is-m-${this.plugin.profile.tone(m)}`,
        attr: { title: m },
      });
    }
  }

  private async togglePin(comp: CompanyEntity, button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    try {
      const pinned = await this.plugin.togglePinCompany(comp.key);
      const inDrawer = this.drawerEl.contains(button);
      if (inDrawer) {
        button.toggleClass("is-pinned", pinned);
        button.setAttribute("aria-label", pinned ? "取消置顶" : "置顶");
        button.setAttribute("aria-pressed", String(pinned));
        button.disabled = false;
        button.focus({ preventScroll: true });
      }
      this.refreshBehindSheet();
      if (!inDrawer && !this.selectedCompanyKey) {
        const next = this.bodyEl.querySelector<HTMLElement>(`[data-company-key="${CSS.escape(comp.key)}"] .cdh-card-pin`);
        (next ?? this.bodyEl.querySelector<HTMLElement>(".cdh-board-search-input"))?.focus({ preventScroll: true });
      }
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "置顶状态未保存，请检查写入权限。");
    } finally {
      button.disabled = false;
    }
  }

  private async saveMemo(comp: CompanyEntity, value: string): Promise<boolean> {
    try {
      const base = this.memoBases.get(comp.key) ?? this.plugin.getCompanyMemo(comp.key);
      await this.plugin.setCompanyMemo(comp.key, value, base);
    } catch (error) {
      const remote = this.plugin.getCompanyMemo(comp.key);
      if (remote !== this.memoBases.get(comp.key)) {
        const editor = this.selectedCompanyKey === comp.key ? this.drawerEl.querySelector(".cdh-drawer-memo-box")
          : this.bodyEl.querySelector(`[data-company-key="${CSS.escape(comp.key)}"] .cdh-inline-memo`);
        if (editor instanceof HTMLElement) {
          editor.querySelector(".cdh-memo-review")?.remove();
          const panel = editor.createDiv({ cls: "cdh-memo-review" });
          panel.createDiv({ text: `其他设备：${remote || "（已清空）"}` });
          const keep = panel.createEl("button", { cls: "cdh-cc-btn", text: "采用新版" });
          const replace = panel.createEl("button", { cls: "cdh-cc-btn", text: "用草稿替换" });
          keep.addEventListener("click", () => {
            this.memoDrafts.delete(comp.key);
            this.memoBases.delete(comp.key);
            this.engine.regroup();
            this.renderBody();
            if (this.selectedCompanyKey) this.renderDrawer();
          });
          replace.addEventListener("click", async () => {
            this.memoBases.set(comp.key, remote);
            if (await this.saveMemo(comp, this.memoDrafts.get(comp.key) ?? value) && this.selectedCompanyKey) this.renderDrawer();
          });
        }
      }
      new Notice(error instanceof Error ? error.message : "备忘未保存，草稿仍保留在当前工作台。");
      return false;
    }
    if (this.memoDrafts.get(comp.key) === value) {
      this.memoDrafts.delete(comp.key);
      this.memoBases.delete(comp.key);
      this.engine.regroup();
    } else if (this.memoDrafts.has(comp.key)) this.memoBases.set(comp.key, value.trim());
    if (this.activeTab === "board" || this.activeTab === "team" || this.activeTab === "agenda") this.refreshBehindSheet();
    else if (this.activeTab === "search") {
      if (mobile && this.selectedCompanyKey && !this.split) this.behindDirty = true;
      else this.refreshResults?.();
    }
    return true;
  }

  private editCardMemo(card: HTMLElement, comp: CompanyEntity, trigger: HTMLButtonElement): void {
    const existing = card.querySelector<HTMLTextAreaElement>("textarea");
    if (existing) { existing.focus(); return; }
    const editor = card.createDiv({ cls: "cdh-inline-memo" });
    const draggable = card.draggable;
    card.draggable = false;
    const input = editor.createEl("textarea", { cls: "cdh-memo-input", attr: {
      rows: "3", placeholder: "写下下一步…", "aria-label": `${comp.name}的备忘`,
    } });
    const savedMemo = this.plugin.getCompanyMemo(comp.key);
    input.value = this.memoDrafts.get(comp.key) ?? savedMemo;
    input.addEventListener("input", () => {
      if (!this.memoDrafts.has(comp.key)) this.memoBases.set(comp.key, savedMemo);
      this.memoDrafts.set(comp.key, input.value);
    });
    const actions = editor.createDiv({ cls: "cdh-inline-edit-actions" });
    const cancel = actions.createEl("button", { cls: "cdh-ghost-btn", text: "取消" });
    const save = actions.createEl("button", { cls: "cdh-cc-btn is-primary", text: "保存", attr: { title: `保存备忘 (${modKey} Enter)` } });
    cancel.addEventListener("click", () => {
      this.memoDrafts.delete(comp.key);
      this.memoBases.delete(comp.key);
      editor.remove();
      card.draggable = draggable;
      trigger.focus();
      if (this.deferredBoardWidth !== undefined) this.fitMobileBoard(this.deferredBoardWidth);
      this.engine.regroup();
    });
    save.addEventListener("click", async () => {
      save.disabled = cancel.disabled = input.readOnly = true;
      const ok = await this.saveMemo(comp, input.value);
      if (ok) {
        this.bodyEl.querySelector<HTMLElement>(`[data-company-key="${CSS.escape(comp.key)}"] .cdh-card-edit`)?.focus({ preventScroll: true });
      } else {
        save.disabled = cancel.disabled = input.readOnly = false;
        input.focus();
      }
    });
    editor.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        (e.key === "Escape" ? cancel : save).click();
      }
    });
    input.focus();
  }

  /** Only the grip owns a touch gesture. The rest of a card remains a normal
   * vertical scroll surface. Never infer a drop from the last hovered lane. */
  private addMoveGrip(host: HTMLElement, card: HTMLElement, company: CompanyEntity): void {
    const grip = host.createEl("button", { cls: "cdh-touch-move", attr: {
      "aria-label": `移动${company.name}：拖到目标列或点按选择阶段`, title: "拖动更改位置，点按打开阶段选择",
    } });
    setIcon(grip, "grip-vertical");
    let moved = false;
    grip.addEventListener("click", e => {
      e.stopPropagation();
      if (moved && e.detail) return;
      this.openCompanyDrawer(company.key);
      this.drawerEl.querySelector<HTMLElement>(".cdh-step-btn.is-active")?.focus({ preventScroll: true });
    });
    grip.addEventListener("pointerdown", start => {
      if (start.button !== 0 || !start.isPrimary || this.cancelTouchMove) return;
      const pointer = start.pointerId;
      const mode = this.plugin.getVaultMode();
      const from = this.plugin.getEffectiveStage(company);
      const stages = getBoardStageOrder(mode);
      let tray: HTMLElement | undefined;
      let highlight: HTMLElement | null = null;
      moved = false;
      grip.setPointerCapture(pointer);
      const pick = (e: PointerEvent) => {
        const hit = this.rootEl.ownerDocument.elementFromPoint(e.clientX, e.clientY);
        const zone = hit?.closest<HTMLElement>("[data-drop-stage],.cdh-kanban-col");
        if (!zone || !this.rootEl.contains(zone)) return;
        const stage = (zone.dataset.dropStage ?? zone.dataset.stage) as BoardStage;
        if (stage !== from && stages.includes(stage)) return { stage, zone };
      };
      const cancel = () => {
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = null;
        if (grip.hasPointerCapture(pointer)) grip.releasePointerCapture(pointer);
        highlight?.removeClass("is-touch-over");
        card.removeClass("is-dragging");
        tray?.remove();
        this.cancelTouchMove = undefined;
        if (this.pendingPaint) this.scheduleRender();
      };
      this.cancelTouchMove = cancel;
      grip.onpointercancel = grip.onlostpointercapture = cancel;
      grip.onpointermove = e => {
        if (e.pointerId !== pointer) return;
        if (!tray) {
          if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 7) return;
          moved = true;
          this.hideToast();
          card.addClass("is-dragging");
          tray = this.rootEl.createDiv({ cls: "cdh-drop-tray" });
          tray.createDiv({ cls: "cdh-drop-name", text: `移动「${company.name}」 · 松开到目标列` });
          const list = tray.createDiv({ cls: "cdh-drop-choices" });
          for (const stage of stages) {
            list.createDiv({ cls: `cdh-drop-target${stage === from ? " is-origin" : ""}`,
              text: getStageMeta(mode, stage).shortLabel, attr: { "data-drop-stage": stage } });
          }
        }
        const target = pick(e)?.zone ?? null;
        if (target === highlight) return;
        highlight?.removeClass("is-touch-over");
        highlight = target;
        highlight?.addClass("is-touch-over");
      };
      grip.onpointerup = e => {
        if (e.pointerId !== pointer) return;
        const target = moved ? pick(e) : undefined;
        cancel();
        if (!target) return;
        const current = this.engine.getCompany(company.key);
        if (!current || this.plugin.getEffectiveStage(current) !== from) {
          new Notice("项目在拖动期间有更新，请重新选择。");
          return;
        }
        void this.handleMoveCompanyStage(current, target.stage);
      };
    });
  }

  private renderCompanyCard(parent: HTMLElement, comp: CompanyEntity, draggable: boolean, eigenLane = false, selected?: FollowUp): void {
    const retained = this.retainedCards?.get(comp.key);
    if (retained) {
      parent.appendChild(retained);
      this.retainedCards!.delete(comp.key);
      return;
    }
    const isPinned = this.plugin.isCompanyPinned(comp.key);
    const memo = this.plugin.getCompanyMemo(comp.key);
    const overridden = this.plugin.isStageOverridden(comp);

    const card = parent.createDiv({
      cls: `cdh-deal-card ${this.selectedCompanyKey === comp.key ? "is-selected" : ""} ${
        isPinned ? "is-pinned" : ""
      }`,
      attr: {
        "data-company-key": comp.key,
        ...(draggable ? { draggable: "true" } : {}),
      },
    });

    if (draggable) {
      card.addEventListener("dragstart", (e) => {
        this.draggedCompanyKey = comp.key;
        this.draggedFrom = this.plugin.getEffectiveStage(comp);
        card.addClass("is-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", comp.key);
        }
      });

      card.addEventListener("dragend", () => {
        this.draggedCompanyKey = null;
        this.draggedFrom = undefined;
        if (this.pendingPaint) this.scheduleRender();
        card.removeClass("is-dragging");
        this.rootEl
          .querySelectorAll(".cdh-kanban-col.is-drag-over,.cdh-map-lane.is-drag-over")
          .forEach((el) => el.removeClass("is-drag-over"));
      });
    }

    card.addEventListener("click", e => {
      if ((e.target as HTMLElement).closest(".cdh-inline-memo,.cdh-card-edit,.cdh-card-pin,.cdh-latest")) return;
      if ((e.metaKey || e.ctrlKey) && comp.notes[0]) { void this.openNoteFile(comp.notes[0].path, true); return; }
      this.openCompanyDrawer(comp.key);
    });
    const top = card.createDiv({ cls: "cdh-dc-top" });
    const left = top.createDiv({ cls: "cdh-dc-title-group" });
    if (draggable) addSvgIcon(left, "grip-vertical", "cdh-drag-grip");
    left.createEl("button", { text: eigenLane ? comp.name.replace(/^Eigen · /, "") : comp.name, cls: "cdh-dc-name", attr: {
      title: `${comp.name} · 打开档案，${modKey} Enter 打开最新笔记`, "aria-label": `打开${comp.name}档案`,
    } });
    const right = top.createDiv({ cls: "cdh-dc-top-right" });
    const add = right.createEl("button", { cls: "cdh-card-add", attr: { "aria-label": `为${comp.name}添加行动`, title: "添加跟进行动" } });
    setIcon(add, "plus");
    add.addEventListener("click", e => {
      e.stopPropagation();
      this.actions.start(comp.key);
      this.openCompanyDrawer(comp.key);
      this.drawerEl.querySelector<HTMLInputElement>(".cdh-action-text")?.focus();
    });
    const edit = right.createEl("button", {
      cls: `cdh-card-edit ${this.memoDrafts.has(comp.key) ? "has-draft" : ""}`,
      attr: { "aria-label": `编辑${comp.name}的备忘`, title: this.memoDrafts.has(comp.key) ? "继续编辑草稿" : "编辑备忘" },
    });
    setIcon(edit, "square-pen");
    edit.addEventListener("click", () => this.editCardMemo(card, comp, edit));
    const pinBtn = right.createEl("button", {
      cls: `cdh-card-pin ${isPinned ? "is-active" : ""}`,
      attr: { "aria-label": `${isPinned ? "取消置顶" : "置顶"}${comp.name}`, "aria-pressed": String(isPinned), title: isPinned ? "取消置顶" : "置顶" },
    });
    setIcon(pinBtn, "star");
    pinBtn.addEventListener("click", () => void this.togglePin(comp, pinBtn));
    const more = right.createEl("button", { cls: "cdh-card-more", attr: {
      "aria-label": `项目操作：${comp.name}`, title: "项目操作", "aria-haspopup": "menu" } });
    setIcon(more, "ellipsis");
    const showMenu = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      const menu = new Menu();
      addContextMenu(this.plugin, menu, { key: comp.key, view: this }, card.ownerDocument);
      if (e.type === "contextmenu") menu.showAtMouseEvent(e);
      else this.showActions(menu, more);
    };
    more.addEventListener("click", showMenu);
    card.addEventListener("contextmenu", event => {
      if (!(event.target as Element).closest("input,textarea,button,.cdh-inline-memo")) showMenu(event);
    });
    const stream = this.plugin.getVaultMode() === "general" && ["Quant", "Eigen", "Coding"].includes(comp.primarySpace);
    const twoRows = this.stackedBoard && this.plugin.mobileHome?.dense && this.activeTab === "board";
    const info = twoRows ? card.createDiv({ cls: "cdh-dc-info" }) : card;
    const subLine = info.createDiv({ cls: "cdh-dc-subline" });
    if (twoRows) {
      if (this.plugin.getVaultMode() === "general") this.renderSpacePill(subLine, comp.primarySpace);
      else this.renderAvatarStack(subLine, comp.members);
    }
    if (!stream) subLine.createSpan({
      text: comp.subsector ? `${comp.sector} · ${comp.subsector}` : comp.sector,
      cls: "cdh-dc-sector-txt",
    });
    if (overridden) {
      subLine.createSpan({ cls: "cdh-sync-dot", attr: { title: "已手动调整看板位置" } });
    }

    const deferred = this.boardFilters.scope === "later" || !this.plugin.activity.changes.has(comp.key);
    const changes = (deferred ? this.plugin.activity.later : this.plugin.activity.changes).get(comp.key);
    if (changes?.length) {
      const badge = deferred ? `稍后 ${changes.length}` : `${changes.length} 条动态`;
      const updates = subLine.createEl("button", { cls: "cdh-card-updates", text: badge,
        attr: { "aria-label": `${comp.name}：${changeSummary(changes, this.plugin.profile.owner)}` } });
      updates.addEventListener("click", e => { e.stopPropagation(); this.openCompanyDrawer(comp.key, "updates"); });
    }
    const latest = comp.notes[0];
    const summary = eigenLane && comp.primarySpace === "Eigen" ? eigenHeadline(comp) : stream ? latest.title : comp.stageNote;
    const action = selected ?? this.plugin.settings.followUps[comp.key]?.[0];
    if (action && !action.completedAt) {
      const today = localDay();
      const next = info.createEl("button", { cls: `cdh-card-action ${action.due && action.due < today ? "is-overdue" : ""}`,
        attr: { title: action.text } });
      const state = this.plugin.work.plan.state(comp.key, action.id);
      addSvgIcon(next, state === "waiting" ? "clock" : state === "decision" ? "scale" : "circle", "cdh-xxs-svg");
      const time = this.plugin.work.plan.time(comp.key, action);
      const timing = dueLabel(action.due, today) + (time ? ` ${time}` : "");
      next.createSpan({ text: state === "doing" ? timing : `${actionStateLabels[state]} · ${timing}`, cls: "cdh-action-when" });
      next.createSpan({ text: action.text, cls: "cdh-action-what" });
      next.addEventListener("click", e => { e.stopPropagation(); this.openAction(comp.key, action.id); });
    } else if (memo) info.createDiv({ text: memo, cls: "cdh-card-memo", attr: { title: memo } });
    else if (summary && summary !== comp.name) info.createDiv({ text: summary, cls: "cdh-dc-stage", attr: { title: summary } });

    const foot = card.createDiv({ cls: "cdh-dc-foot" });
    if (mobile && this.activeTab === "board") this.addMoveGrip(foot, card, comp);
    if (twoRows) foot.appendChild(info);
    else if (eigenLane && comp.primarySpace === "Eigen") {
      add.className = "cdh-link-btn cdh-eigen-add";
      add.createSpan({ text: "行动" });
      foot.appendChild(add);
    } else if (this.plugin.getVaultMode() === "general") {
      this.renderSpacePill(foot, comp.primarySpace);
    } else {
      this.renderAvatarStack(foot, comp.members);
    }

    const counts = foot.createDiv({ cls: "cdh-dc-counts" });
    if (comp.needsReviewCount) {
      const review = counts.createEl("button", {
        text: "待核", cls: "cdh-review-flag", attr: { "aria-label": `查看${comp.name}的 ${comp.needsReviewCount} 篇待复核笔记` },
      });
      review.addEventListener("click", e => { e.stopPropagation(); this.openCompanyDrawer(comp.key, "review"); });
    }
    if (comp.hasConflict) {
      const warnIc = counts.createSpan({ cls: "cdh-warn-icon", attr: { title: "跨目录冲突" } });
      setIcon(warnIc, "alert-circle");
    }
    const nStat = counts.createEl("button", { cls: "cdh-inline-stat cdh-latest", attr: {
      title: `打开最新笔记：${latest.title}`, "aria-label": `打开${comp.name}最新笔记（共 ${comp.noteCount} 篇）`,
    } });
    nStat.addEventListener("click", e => this.openNoteFile(latest.path, e.metaKey || e.ctrlKey));
    addSvgIcon(nStat, "file-text", "cdh-xxs-svg");
    nStat.createSpan({ text: String(comp.noteCount) });
    if (comp.attachmentCount > 0) {
      const aStat = counts.createEl("button", {
        cls: "cdh-inline-stat cdh-open-files", attr: { "aria-label": `查看${comp.name}的 ${comp.attachmentCount} 个附件` },
      });
      aStat.addEventListener("click", e => { e.stopPropagation(); this.openCompanyDrawer(comp.key, "files"); });
      addSvgIcon(aStat, "paperclip", "cdh-xxs-svg");
      aStat.createSpan({ text: String(comp.attachmentCount) });
    }
    if (mobile) counts.appendChild(more);
    const recent = comp.latestDate.startsWith(String(new Date().getFullYear()));
    (twoRows ? nStat : counts).createSpan({ text: recent ? comp.latestDate.slice(5) : comp.latestDate.slice(2).replaceAll("-", "/"), cls: "cdh-date-text", attr: { title: comp.latestDate } });
  }

  private jumpToSearch(partial: Partial<SearchFilter>, scope: SearchScope = partial.groupByCompany === false ? "note" : partial.groupByCompany ? "company" : "all"): void {
    this.searchPage = 1;
    this.searchTop = 0;
    this.searchScope = scope;
    this.filter = { ...INITIAL_SEARCH, ...partial, groupByCompany: scope !== "note" };
    this.switchTab("search");
  }

  /** A note that answers only in its text opens at that place. */
  private async openHit({ note, inText }: SearchNoteHit, query: string, newTab: boolean): Promise<void> {
    await this.openNoteFile(note.path, newTab, inText ? await openingAt(this.app, note, query) : undefined);
  }

  private async openNoteFile(path: string, newTab: boolean, place?: OpenViewState): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`找不到文件：${path}`);
      return false;
    }
    if (!newTab && this.opening?.file === file) return this.opening.done; // the second half of a double click
    if (mobile) this.rememberMobilePlace();
    else this.captureWorkspace();
    const opening = this.opening = { file, done: this.openIn(file, newTab, place) };
    const done = await opening.done;
    if (this.opening === opening) this.opening = undefined;
    return done;
  }

  private async openIn(file: TFile, newTab: boolean, place?: OpenViewState): Promise<boolean> {
    try {
      if (mobile) await this.plugin.openMobileNote(file, newTab);
      else if (newTab) await this.app.workspace.getLeaf("tab").openFile(file, place);
      else await this.openBeside(file, place);
      return true;
    } catch {
      new Notice(`未能打开 ${file.name}，请确认文件已下载。`);
      return false;
    }
  }

  /** The pane that the hub opened last. Closed, moved, pinned, linked or used for something else, it is the reader's.
   * Among the tabs of the hub a note would cover the hub, and away from the window where a new pane would open nobody would see it. */
  private get ownPane(): WorkspaceLeaf | undefined {
    const { pane, leaf: hub } = this, leaf = pane?.leaf.deref();
    if (!pane || !leaf || leaf.parent !== pane.parent || (leaf.view as FileView).file !== pane.file || holdsNote(leaf)) return;
    return leaf.parent !== hub.parent && leaf.getContainer() === this.app.workspace.getMostRecentLeaf()?.getContainer() ? leaf : undefined;
  }

  private async openBeside(file: TFile, place?: OpenViewState): Promise<void> {
    const { pane } = this, own = this.ownPane, leaf = own ?? this.app.workspace.getLeaf("split");
    this.pane = undefined; // the host does not hear a second call while a pane is loading
    await leaf.openFile(file, own ? { active: true, ...place } : place);
    if ((leaf.view as FileView).file === file) this.pane = { leaf: new WeakRef(leaf), parent: leaf.parent, file };
    else if (own) this.pane ??= pane;
    else if (leaf.getViewState().type === "empty") leaf.detach(); // it has opened in another app
  }
}
