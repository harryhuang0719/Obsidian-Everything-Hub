import { App, Notice, Plugin, PluginSettingTab, Setting, TAbstractFile, TFile, setIcon } from "obsidian";
import type { Editor, WorkspaceLeaf } from "obsidian";
import { CalendarFetchResult, fetchMacCalendarEvents, relinkMacEvents } from "./calendarService";
import { CalendarFeed } from "./calendarFeed";
import { DeviceSync, sharedFields } from "./deviceSync";
import type { SyncScope } from "./deviceSync";
import { DevicePanel, deviceSettings } from "./deviceSettings";
import { QuickSetup } from "./QuickSetup";
import { SETUP_KEY, setupInvite, type SetupInvite } from "./setup";
import { CalendarAccess } from "./calendarAccess";
import { watchMobileEditing } from "./mobileEditing";
import { MobileHome } from "./mobileHome";
import { ProjectNoteModal } from "./ProjectNoteModal";
import { AssignNoteModal } from "./AssignNoteModal";
import { canAssignNote } from "./noteAssignment";
import { RelationshipModal, type GraphPlace } from "./RelationshipModal";
import { focusProjectEditor } from "./projectDesk";
import type { ProjectNoteSeed } from "./projectNotes";
import { macCalendar, mobile, PERSONAL_DIR, TEAM_SYNC_PATH, shortcut, uniqueId } from "./runtime";
import { VaultProfile } from "./vaultProfile";
import type { Conflict, SharedState } from "./sharedState";
import { MeetingArchive } from "./meetingArchive";
import { WorkspaceMemory } from "./workspaceMemory";
import { locateEigenTopic } from "./EigenDesk";
import { addContextMenu, HubNavigator } from "./navigation";
import { ActionComposer } from "./FollowUpView";
import { editorAction } from "./actionSource";
import type { Passage } from "./passage";
import type { WorkScene } from "./workScenes";
import { linkedFile } from "./previewLinks";
import { openFilePreview } from "./filePreview";
import { textLimit } from "./reading";
import { openClaudianSidebar } from "./claudianBridge";
import { FolderMoveConfirmModal, buildCompanyMovePlan } from "./folderMover";
import { DealHubView, VIEW_TYPE_HUB } from "./HubView";
import { VaultIndexEngine } from "./indexEngine";
import { IntakeDropzoneModal, IntakePrefill } from "./IntakeModal";
import { ProjectSwitcher, QuickEntityModal } from "./QuickModal";
import { FollowUpEdit, ProjectActivity, editActions } from "./workflow";
import type { ActionState } from "./dayPlan";
import { localDay } from "./ui";
import { ContextRadarView, VIEW_TYPE_RADAR } from "./RadarView";
import {
  BoardStage,
  CompanyEntity,
  DEFAULT_SETTINGS,
  PluginSettings,
  VaultMode,
  VaultModeSetting,
  entityToDefaultStage,
  getStageMeta,
} from "./types";

export default class CdhDealHubPlugin extends Plugin {
  public settings: PluginSettings = { ...DEFAULT_SETTINGS };
  public engine!: VaultIndexEngine;
  public activity!: ProjectActivity;
  public meetings!: MeetingArchive;
  private workspaceMemory?: WorkspaceMemory;
  public mobileHome?: MobileHome;
  private showingHub?: Promise<DealHubView | null>;
  public calendarData: CalendarFetchResult = { events: [], error: null, fetchedAt: 0 };
  private pendingFiles = new Set<TFile>();
  private removedPaths = new Set<string>();
  private rebuilding?: Promise<void>;
  private flushing?: Promise<void>;
  private calendarClock = 0;
  private preview?: { leaf: WeakRef<WorkspaceLeaf>; path: string; type: string };
  private flushTimer: number | null = null;
  public profile!: VaultProfile;
  public devices!: DeviceSync;
  public feed!: CalendarFeed;
  private original!: SharedState;
  private lastRefresh = 0;
  private closed = false;
  private pendingProject?: string;
  private recentlyCreated = new WeakMap<TFile, { path: string; key: string }>();
  private incomingTimer: number | null = null;
  private calendarDirty = false;
  private replicasDirty = false;
  private calendarRequest = 0;
  private saveQueue: Promise<void> = Promise.resolve();
  private hubStatusLabel?: HTMLElement;
  private setup?: QuickSetup;
  private setupReady = false;
  private requestedSetup?: string;
  public invitation: SetupInvite = "";

  private bindVault(): void {
    this.profile = new VaultProfile(this.app);
    this.feed = new CalendarFeed(this.app, this.profile);
    this.devices = new DeviceSync(this.app, this.profile);
  }

  async onload(): Promise<void> {
    const hasSettings = await this.loadSettings();
    this.closed = false;
    this.original = sharedFields(this.settings);
    // Restored leaves can open before the vault tree exists. A provisional
    // profile can label that shell, but must not seed state or write files.
    const cold = !this.app.workspace.layoutReady;
    this.bindVault();
    if (!cold) await this.devices.load(this.settings);
    this.engine = new VaultIndexEngine(this.app);
    this.activity = new ProjectActivity(this.app);
    this.meetings = new MeetingArchive(this.app);
    this.registerEvent(this.engine.on("index-updated", (changed?: ReadonlySet<string>) => {
      if (!this.engine.isMetadataReady) return;
      if (this.pendingProject) {
        const key = this.pendingProject;
        this.pendingProject = undefined;
        void this.openProject(key);
      }
      if (!changed) this.activity.refresh(this.engine.getAllCompanies());
      else for (const key of changed) this.activity.refreshCompany(key, this.engine.getCompany(key));
      // The first snapshot can arrive before indexing finishes. Resolve links
      // against the final entities in the same render batch, without disk I/O.
      if (this.feed.readsMac && this.calendarData.events.length) {
        const live = this.calendarData.events;
        const previous = this.feed.publishing ? live.map(e => e.matchedCompany?.key) : undefined;
        this.meetings.restoreSource(live, this.engine);
        relinkMacEvents(live, this.engine, changed);
        this.meetings.apply(live, this.engine);
        if (previous?.some((key, i) => live[i].matchedCompany?.key !== key)) void this.publishCalendar();
      } else if (!macCalendar && this.calendarData.fetchedAt) {
        const linked = this.feed.relink(this.engine);
        if (linked) {
          this.calendarData = linked;
          this.meetings.apply(linked.events, this.engine);
        }
      }
    }));

    if (mobile) this.mobileHome = new MobileHome(this);
    this.registerView(VIEW_TYPE_HUB, (leaf) => new DealHubView(leaf, this));
    if (!mobile) this.registerView(VIEW_TYPE_RADAR, (leaf) => new ContextRadarView(leaf, this));

    // Left Ribbon icons (prominent one-click entries)
    this.addRibbonIcon("layout-dashboard", mobile ? "打开工作台" : `打开工作台 (${shortcut("D")})`, () => {
      this.openHome();
    });
    this.addRibbonIcon("upload-cloud", mobile ? "收集到 Inbox" : `上传归档 (${shortcut("U")})`, () => {
      this.openIntakeModal();
    });
    if (!mobile) this.registerDesktopTools();
    this.registerProjectActions();

    // URI Protocol handler: obsidian://cdh-deal-hub  &  obsidian://cdh-deal-hub?action=intake
    this.registerObsidianProtocolHandler("cdh-deal-hub", async (params) => {
      const action = params.action || "hub";
      if (action === "setup") {
        // The URI is navigation only. Never bind controls to URL values.
        if (params.vault !== undefined && params.vault !== this.app.vault.getName()) {
          new Notice("请在目标库中打开快速设置。");
          return;
        }
        this.openQuickSetup();
      } else if (action === "intake") {
        this.openIntakeModal({
          company: params.company,
          date: params.date,
        });
      } else if (action === "project") {
        if (!params.key || params.vault !== this.app.vault.getName()) {
          new Notice("档案链接不适用于当前库，请在原仓库中打开。");
          return;
        }
        await this.openProject(params.key);
      } else if (action === "search") {
        const view = await this.activateHubView();
        view?.focusSearch(params.q || "");
      } else if (action === "agenda" || action === "today") {
        const view = await this.activateHubView();
        view?.switchTab(action);
      } else {
        await this.activateHubView();
      }
    });

    // Commands & Hotkeys
    this.addCommand({
      id: "open-cdh-deal-hub",
      name: "打开工作台 (Deal Hub / Everything Hub)",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "d" }],
      callback: () => {
        this.openHome();
      },
    });

    this.addCommand({
      id: "open-cdh-today",
      name: "打开今日工作简报",
      callback: async () => (await this.activateHubView())?.switchTab("today"),
    });

    this.addCommand({
      id: "open-cdh-intake-modal",
      name: mobile ? "拍照、选文件或记录到 Inbox" : "上传笔记或资料并选择归档助手",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "u" }],
      callback: () => {
        this.openIntakeModal();
      },
    });

    this.addCommand({
      id: "open-cdh-quick-switcher",
      name: "快捷检索公司实体与笔记 (Quick Deal Switcher)",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "k" }],
      callback: () => {
        this.openQuickSwitcher();
      },
    });

    this.addCommand({
      id: "open-cdh-hub-search",
      name: "打开多维检索台并聚焦搜索框",
      callback: async () => {
        const view = await this.activateHubView();
        view?.focusSearch();
      },
    });

    this.addCommand({
      id: "open-cdh-list",
      name: "打开跨阶段项目清单",
      callback: async () => { (await this.activateHubView())?.openList(); },
    });

    this.addCommand({
      id: "open-cdh-agenda",
      name: "打开日程与今日待办",
      callback: async () => {
        const view = await this.activateHubView();
        view?.switchTab("agenda");
      },
    });

    this.addCommand({
      id: "reindex-cdh-hub",
      name: "重新构建索引并刷新日程与设备记录",
      callback: () => void this.refreshHub(),
    });

    this.addCommand({ id: "hub-quick-setup", name: "快速设置与权限", icon: "sliders-horizontal", callback: () => this.openQuickSetup() });
    this.addCommand({ id: "hub-device-status", name: "设备与同步", callback: () => this.openDevicePanel() });
    this.addCommand({ id: "hub-calendar-access", name: "日程来源与配对", icon: "calendar-days", callback: () => new CalendarAccess(this).open() });
    this.addSettingTab(new CdhDealHubSettingTab(this.app, this));

    // Boot after Obsidian layout & metadataCache are ready
    this.app.workspace.onLayoutReady(async () => {
      if (this.closed) return;
      if (cold) {
        this.bindVault();
        await this.devices.load(this.settings);
        if (this.closed) return;
      }
      this.invitation = setupInvite(this, hasSettings);
      this.setupReady = true;
      if (this.requestedSetup === this.profile.name) this.openQuickSetup();
      this.requestedSetup = undefined;
      this.mobileHome?.start();
      this.updateHubLabel();
      void this.reindexAll();
      void this.refreshSources();
      // Also advance the planner in vaults without any calendar permission.
      let planDay = localDay();
      const checkDay = () => {
        const day = localDay();
        if (day === planDay) return;
        planDay = day;
        this.engine.trigger("day-changed");
      };
      const foreground = () => {
        if (document.hidden || this.closed) return;
        checkDay();
        this.scheduleChanges();
        if (!this.app.workspace.getLeavesOfType(VIEW_TYPE_HUB).length) return;
        if (this.calendarDirty || this.replicasDirty) this.scheduleIncoming(this.calendarDirty);
        if (Date.now() - this.lastRefresh > (mobile ? 5000 : 60_000)) void this.refreshSources();
        else if (this.devices.stageOnly) this.scheduleIncoming();
      };
      this.registerDomEvent(document, "visibilitychange", () => {
        if (document.hidden) this.workspaceMemory?.flush();
        else foreground();
      });
      this.registerDomEvent(window, "focus", foreground);
      this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
        if (leaf?.view.getViewType() === VIEW_TYPE_HUB) foreground();
      }));
      this.registerInterval(window.setInterval(() => {
        if (this.closed || (mobile && this.app.workspace.activeLeaf?.view.getViewType() !== VIEW_TYPE_HUB)) return;
        // An authorized Mac publisher still needs its heartbeat when minimized.
        if (document.hidden && !this.feed.publishing) return;
        checkDay();
        if (mobile || Date.now() - this.lastRefresh >= 295_000) void this.refreshSources();
        else {
          void this.pullDevices(this.devices.stageOnly);
          if (this.feed.available && !document.hidden) this.updateMeetingClock();
        }
      }, 60_000));

      if (this.settings.openOnStartup) {
        void this.activateHubView();
      }
    });

    // File-open is a weaker signal than a real editor change. Never retain editor contents.
    this.registerEvent(this.app.workspace.on("editor-change", (_editor, info) => {
      const file = info.file;
      if (file && !this.isSyncFile(file.path) && this.engine.getNote(file.path) && this.work.edited(file.path)) {
        this.engine.trigger("recents-updated");
      }
    }));
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (!file || file.extension !== "md") return;
      const note = this.engine.getNote(file.path);
      if (!note || note.isIndexOrUtility) return;
      this.work.visit("note", file.path);
      this.engine.trigger("recents-updated");
    }));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        this.queueUpsert(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (file instanceof TFile) this.queueUpsert(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", file => {
        if (file instanceof TFile && (file.extension !== "md" || this.isSyncFile(file.path))) this.queueUpsert(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        this.mobileHome?.fileChanged(file, true);
        if (this.isSyncFile(file.path)) { this.syncFileChanged(file.path); return; }
        this.activity.movePath(file.path);
        this.work.movePath(file.path);
        this.meetings.movePath(file.path);
        if (file instanceof TFile) this.queueRemoval(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        this.mobileHome?.fileChanged(file, false);
        if (this.isSyncFile(oldPath) && this.isSyncFile(file.path)) {
          if (file instanceof TFile) this.queueUpsert(file);
          return;
        }
        this.activity.movePath(oldPath, file.path);
        this.work.movePath(oldPath, file.path);
        this.meetings.movePath(oldPath, file.path);
        if (file instanceof TFile) {
          this.queueRemoval(oldPath);
          this.queueUpsert(file);
        }
      })
    );
  }

  private registerDesktopTools(): void {
    this.addRibbonIcon("radar", "打开关联笔记与附件", () => void this.activateRadarView());
    this.addCommand({ id: "open-cdh-radar", name: "打开右侧伴随雷达（同公司跨成员纪要）", callback: () => void this.activateRadarView() });
    this.addCommand({ id: "open-claudian-from-hub", name: "打开 Claudian 侧边栏", callback: () => openClaudianSidebar(this.app) });
    const hub = this.addStatusBarItem();
    hub.addClass("cdh-statusbar-btn");
    setIcon(hub.createSpan(), "layers");
    this.hubStatusLabel = hub.createSpan();
    this.updateHubLabel();
    hub.setAttribute("aria-label", `打开工作台 (${shortcut("D")})`);
    hub.addEventListener("click", () => void this.activateHubView());
    const intake = this.addStatusBarItem();
    intake.addClass("cdh-statusbar-btn", "is-accent");
    setIcon(intake.createSpan(), "plus");
    intake.createSpan({ text: "归档笔记" });
    intake.setAttribute("aria-label", `上传会议纪要或资料 (${shortcut("U")})`);
    intake.addEventListener("click", () => this.openIntakeModal());
  }

  get work(): WorkspaceMemory {
    const mode = this.getVaultMode();
    if (!this.workspaceMemory || this.workspaceMemory.mode !== mode) {
      this.workspaceMemory?.flush();
      this.workspaceMemory = new WorkspaceMemory(this.app, mode);
    }
    return this.workspaceMemory;
  }

  public refreshMeetingLinks(immediate = false): void {
    this.meetings.apply(this.calendarData.events, this.engine);
    this.engine.trigger("calendar-updated", immediate);
    if (immediate && this.feed.publishing) void this.publishCalendar();
  }

  private async publishCalendar(): Promise<void> {
    if (!this.feed.publishing || this.closed) return;
    await this.feed.publish(this.calendarData);
    if (!this.closed) this.engine.trigger("calendar-status");
  }

  private updateMeetingClock(): void {
    const now = Date.now();
    let changed = false;
    for (const event of this.calendarData.events) {
      if (event.startMs > this.calendarClock && event.startMs <= now) changed = true;
      if (event.isPast !== (event.endMs <= now)) { event.isPast = event.endMs <= now; changed = true; }
    }
    this.calendarClock = now;
    if (changed) this.refreshMeetingLinks();
    else this.engine.trigger("calendar-clock");
  }

  public updateHubLabel(): void {
    this.hubStatusLabel?.setText(this.getVaultMode() === "general" ? "Everything Hub" : "Deal Hub");
  }

  onunload(): void {
    this.mobileHome?.dispose();
    if (this.flushTimer) window.clearTimeout(this.flushTimer);
    this.closed = true;
    this.setupReady = false;
    this.setup?.close();
    this.pendingFiles.clear();
    this.removedPaths.clear();
    this.preview = undefined;
    if (this.incomingTimer) window.clearTimeout(this.incomingTimer);
    this.calendarRequest++;
    this.activity?.flush();
    this.workspaceMemory?.flush();
    this.engine?.dispose();
  }

  public async refreshHub(): Promise<void> {
    await this.reindexAll();
    if (!this.closed) await this.refreshSources(true);
  }

  private async refreshSources(manual = false): Promise<void> {
    this.lastRefresh = Date.now();
    await Promise.all([this.pullDevices(manual || this.devices.stageOnly), this.refreshCalendar(manual)]);
  }

  public async refreshCalendar(showNotice = false, force = showNotice): Promise<void> {
    const request = ++this.calendarRequest;
    const data = this.feed.readsMac ? await fetchMacCalendarEvents(this.engine, 7, 14) : await this.feed.read(this.engine, force);
    if (request !== this.calendarRequest || this.closed) return;
    const now = Date.now();
    const previous = this.calendarData;
    const same = !macCalendar && !showNotice && !force && previous.error === data.error &&
      new Date(this.calendarClock).toDateString() === new Date(now).toDateString() &&
      previous.events.length === data.events.length && previous.events.every((event, i) => {
        const next = data.events[i];
        return event.id === next.id && event.startMs === next.startMs && event.endMs === next.endMs &&
          event.isToday === next.isToday && event.isPast === next.isPast && event.startLocal === next.startLocal &&
          event.endLocal === next.endLocal && event.allDay === next.allDay && event.summary === next.summary &&
          event.meetingUrl === next.meetingUrl && event.matchedCompany === next.matchedCompany &&
          event.isWorkMeeting === next.isWorkMeeting && event.isHoliday === next.isHoliday &&
          (event.startMs <= this.calendarClock) === (next.startMs <= now);
      });
    this.calendarClock = now;
    if (same) {
      previous.fetchedAt = data.fetchedAt;
      this.engine.trigger("calendar-clock");
      return;
    }
    this.calendarData = data;
    this.refreshMeetingLinks();
    await this.publishCalendar();
    if (showNotice && !this.closed && request === this.calendarRequest) {
      const count = data.events.filter(e => !this.settings.hideHolidayCalendars || !e.isHoliday).length;
      const description = this.feed.describe(data.fetchedAt);
      new Notice(!this.feed.available ? this.feed.describe(0) : data.error ||
        (macCalendar ? description || `已读取 Mac 日历：${count} 条近期日程` : `${description} · ${count} 场工作会议`));
    }
  }

  public openIntakeModal(prefill: IntakePrefill = {}): void {
    new IntakeDropzoneModal(this, prefill).open();
  }

  public getVaultMode(): VaultMode {
    if (this.settings.vaultMode === "cdh" || this.settings.vaultMode === "general") {
      return this.settings.vaultMode;
    }
    return this.profile.team ? "cdh" : "general";
  }

  public getEffectiveStage(company: CompanyEntity): BoardStage {
    return this.stageFrom(company, this.settings.stageOverrides);
  }

  private stageFrom(company: CompanyEntity, overrides: PluginSettings["stageOverrides"]): BoardStage {
    const mode = this.getVaultMode();
    const stage = overrides[company.key] || entityToDefaultStage(company, mode);
    // Legacy personal overrides can refer to the former standalone Quant lane.
    return mode === "general" && stage === "sourcing" ? "dropped" : stage;
  }

  public isStageOverridden(company: CompanyEntity): boolean {
    const ov = this.settings.stageOverrides[company.key];
    if (!ov) return false;
    return this.getEffectiveStage(company) !== entityToDefaultStage(company, this.getVaultMode());
  }

  public async setCompanyStage(
    company: CompanyEntity,
    newStage: BoardStage
  ): Promise<{ prevStage: BoardStage; hadOverride: boolean }> {
    const prevStage = this.getEffectiveStage(company);
    const hadOverride = Object.hasOwn(this.settings.stageOverrides, company.key);
    // On a paired board, explicitly record a move back to the local default:
    // another device may still be downloading the files that imply that stage.
    const implicit = !this.devices.stageOnly && newStage === entityToDefaultStage(company, this.getVaultMode());
    await this.changeStage(company.key, implicit ? undefined : newStage);
    this.work.stage(company.key, prevStage, newStage);
    return { prevStage, hadOverride };
  }

  private async changeStage(key: string, stage?: BoardStage): Promise<void> {
    const expected = this.settings.stageOverrides[key];
    await this.updateShared(current => {
      if (current.stageOverrides[key] !== expected) throw new Error("看板位置已更新，请重新选择。");
      const stageOverrides = { ...current.stageOverrides };
      if (stage) stageOverrides[key] = stage;
      else delete stageOverrides[key];
      return { stageOverrides };
    });
    this.engine.trigger("stage-updated", key);
  }

  public async restoreCompanyStage(key: string, prevStage: BoardStage, hadOverride: boolean, target: BoardStage): Promise<void> {
    const company = this.engine.getCompany(key);
    if (!company || this.getEffectiveStage(company) !== target) throw new Error("看板位置已更新，不能撤销其他设备的操作。");
    await this.changeStage(key, hadOverride ? prevStage : undefined);
    this.work.undoStage(key, prevStage);
  }

  private recordMoves(previous: PluginSettings["stageOverrides"], received: boolean): void {
    const next = this.settings.stageOverrides;
    if (previous === next || !this.engine.isMetadataReady) return;
    const record = (key: string) => {
      if (previous[key] === next[key]) return;
      const company = this.engine.getCompany(key);
      if (company) this.work.stage(key, this.stageFrom(company, previous), this.stageFrom(company, next), received);
    };
    for (const key of Object.keys(next)) record(key);
    for (const key of Object.keys(previous)) if (!Object.hasOwn(next, key)) record(key);
  }

  public async resetStages(): Promise<void> {
    const previous = this.settings.stageOverrides;
    await this.updateShared(() => ({ stageOverrides: {} }));
    this.recordMoves(previous, false);
    this.engine.trigger("stage-updated");
  }

  public isCompanyPinned(companyKey: string): boolean {
    return this.settings.pinnedCompanies.includes(companyKey);
  }

  public async togglePinCompany(key: string): Promise<boolean> {
    const pinned = !this.isCompanyPinned(key);
    await this.updateShared(({ pinnedCompanies }) => ({ pinnedCompanies: pinned
      ? pinnedCompanies.includes(key) ? pinnedCompanies : [...pinnedCompanies, key]
      : pinnedCompanies.filter(k => k !== key) }));
    return pinned;
  }

  public getCompanyMemo(companyKey: string): string {
    return this.settings.companyMemos[companyKey] || "";
  }

  public setCompanyMemo(key: string, memo: string, expected: string): Promise<void> {
    return this.updateShared(current => {
      const text = memo.trim();
      if (this.getCompanyMemo(key) === text) return {};
      if (this.getCompanyMemo(key) !== expected) throw new Error("备忘已有新版本。已保留草稿，请先对照两版内容。");
      const companyMemos = { ...current.companyMemos };
      if (text) companyMemos[key] = text;
      else delete companyMemos[key];
      return { companyMemos };
    });
  }

  public async updateFollowUp(key: string, edit: FollowUpEdit, passage?: Passage,
    flags?: { state?: ActionState; occurrence?: string; time?: string }): Promise<void> {
    const create = edit.kind === "save" && !edit.previous;
    const source = create ? edit.source : undefined;
    const newId = create ? uniqueId() : undefined;
    const unchanged = edit.kind === "save" && edit.previous && edit.text.trim() === edit.previous.text && edit.due === edit.previous.due;
    const work = this.work;
    const saveLocal = (id: string, due: string, time: string) => {
      work.plan.setTime(key, id, due, time, flags?.state ?? work.plan.state(key, id),
        create ? flags?.occurrence : work.plan.meeting(key, id));
    };
    await this.updateShared(current => {
      if (this.work !== work) throw new Error("工作台已切换，请重新选择行动。");
      const name = this.engine.getCompany(key)?.name ?? edit.previous?.project ?? key;
      const list = current.followUps[key] ?? [];
      if (unchanged && edit.previous) {
        if (!list.includes(edit.previous)) throw new Error("行动已在其他窗口修改，请重新打开后再试。");
        saveLocal(edit.previous.id, edit.due, flags?.time ?? work.plan.time(key, edit.previous));
        return {}; // Changing only a local label must not publish a new shared revision.
      }
      const actions = editActions(list, name, edit, new Date(), newId);
      const followUps = { ...current.followUps };
      if (actions.length) followUps[key] = actions;
      else delete followUps[key];
      return { followUps };
    });
    if (source && newId && /\.md$/i.test(source.path)) work.locations.track(key, newId, source, passage);
    if (edit.kind === "remove") work.locations.remove(key, edit.previous.id);
    if (unchanged) return;
    // Never report an accepted action as failed if only its local context failed.
    try {
      if (edit.kind === "save") {
        const id = newId ?? edit.previous!.id;
        saveLocal(id, edit.due, edit.due ? flags?.time ?? "" : "");
        if (create && flags?.occurrence) {
          const event = this.meetings.resolve(flags.occurrence, this.calendarData.events, this.engine);
          if (event) this.meetings.remember(event, key);
        }
      } else if (edit.kind === "later") {
        const time = work.plan.time(key, edit.previous);
        const current = this.settings.followUps[key]?.find(a => a.id === edit.previous.id);
        if (time && current) work.plan.setTime(key, current.id, current.due, time);
      } else if (edit.kind === "remove") work.plan.remove(key, edit.previous.id);
      else if (edit.kind === "toggle") work.plan.reconcile(localDay(), this.settings.followUps);
    } catch (e) { new Notice(`行动已更新，但本机标记未保存：${(e as Error).message}`); }
  }

  public getMovableFileCount(company: CompanyEntity, targetStage: BoardStage): number {
    if (mobile || this.getVaultMode() === "general") return 0;
    return buildCompanyMovePlan(this.app, company, targetStage, this.profile).length;
  }

  public openFolderMoveModal(
    company: CompanyEntity,
    targetStage: BoardStage,
    onDone?: () => void
  ): void {
    const mode = this.getVaultMode();
    if (mobile || mode === "general") {
      new Notice("此设备或工作台仅调整看板位置，不移动文件。");
      return;
    }
    const plan = buildCompanyMovePlan(this.app, company, targetStage, this.profile);
    if (plan.length === 0) {
      new Notice(`「${company.name}」的文件已在 ${getStageMeta(mode, targetStage).folderName} 或暂无可移动文件。`);
      return;
    }
    new FolderMoveConfirmModal(this.app, company, targetStage, plan, async () => {
      await this.reindexAll();
      const indexed = this.engine.getCompany(company.key);
      // Partial moves and skipped files must not undo the user's chosen board position.
      if (indexed && this.settings.stageOverrides[company.key] === targetStage &&
          entityToDefaultStage(indexed, this.getVaultMode()) === targetStage) {
        void this.changeStage(company.key).catch(() => new Notice("目录已移动，看板位置未清除。请刷新后检查。"));
      }
      onDone?.();
    }).open();
  }

  public reindexAll(): Promise<void> {
    if (this.rebuilding) return this.rebuilding;
    const start = async () => {
      if (this.flushing) await this.flushing;
      if (this.closed) return;
      this.pendingFiles.clear();
      this.removedPaths.clear();
      await this.engine.buildMetadataIndex(this.profile);
    };
    this.rebuilding = start().finally(() => {
      this.rebuilding = undefined;
      this.scheduleChanges();
    });
    return this.rebuilding;
  }

  private queueRemoval(path: string): void {
    if (!this.engine.isMetadataReady && !this.rebuilding) return;
    this.removedPaths.add(path);
    this.scheduleChanges();
  }

  public isSyncFile(path: string): boolean {
    return path.startsWith(`${PERSONAL_DIR}/`) || TEAM_SYNC_PATH.test(path);
  }

  private scheduleIncoming(calendar = false): void {
    if (calendar) this.calendarDirty = true;
    else this.replicasDirty = true;
    if (this.incomingTimer !== null || this.closed) return;
    this.incomingTimer = window.setTimeout(() => {
      this.incomingTimer = null;
      if (this.closed || document.hidden) return;
      const meetings = this.calendarDirty, replicas = this.replicasDirty;
      this.calendarDirty = this.replicasDirty = false;
      if (replicas) void this.pullDevices(true);
      if (meetings && !macCalendar) void this.refreshCalendar(false, true);
      if (meetings && this.feed.channel.sending) {
        const status = () => { if (!this.closed) this.engine.trigger("calendar-status"); };
        void this.feed.channel.readReceipts().then(status, status);
      }
    }, this.devices.stageOnly ? 180 : 700);
  }

  private syncFileChanged(path: string): void {
    const channel = this.feed.channel;
    if (channel.owns(path)) return;
    if (path === `${PERSONAL_DIR}/calendar.json` || channel.listens(path)) {
      if (!macCalendar || channel.sending) this.scheduleIncoming(true);
    } else if (!path.includes("/cal1-") && !this.devices.owns(path)) this.scheduleIncoming();
  }

  private queueUpsert(file: TFile): void {
    if (!this.engine.isMetadataReady && !this.rebuilding) return;
    if (this.isSyncFile(file.path)) {
      this.syncFileChanged(file.path);
      return;
    }
    this.pendingFiles.add(file);
    this.scheduleChanges();
  }

  private scheduleChanges(): void {
    if (this.rebuilding || this.flushing || this.closed || this.flushTimer !== null || (mobile && document.hidden) ||
        !(this.pendingFiles.size || this.removedPaths.size)) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      if (this.rebuilding || this.closed || (mobile && document.hidden) || !(this.pendingFiles.size || this.removedPaths.size)) return;
      const files = this.pendingFiles, paths = this.removedPaths;
      this.pendingFiles = new Set();
      this.removedPaths = new Set();
      this.flushing = this.engine.upsertFiles(files, paths).finally(() => {
        this.flushing = undefined;
        this.scheduleChanges();
      });
    }, 300);
  }

  /** Reuse only our own last preview, never a pinned tab, a closed leaf or a
   * tab the user has since navigated elsewhere. Modifier clicks stay explicit. */
  public async openMobileNote(file: TFile, newTab = false): Promise<void> {
    const workspace = this.app.workspace;
    const prev = newTab ? undefined : this.preview;
    const leaf = prev?.leaf.deref();
    if (leaf && prev && workspace.getLeavesOfType(prev.type).includes(leaf)) {
      const state = leaf.getViewState();
      if (!state.pinned && state.state?.file === prev.path) {
        if (prev.path !== file.path) await leaf.openFile(file);
        this.preview = { leaf: prev.leaf, path: file.path, type: leaf.getViewState().type };
        await workspace.revealLeaf(leaf);
        return;
      }
    }
    const next = workspace.getLeaf("tab");
    await next.openFile(file);
    if (!newTab) this.preview = { leaf: new WeakRef(next), path: file.path, type: next.getViewState().type };
  }

  public newProjectNote(key: string, seed: ProjectNoteSeed = {}): void {
    const project = this.engine.getCompany(key);
    if (this.closed || !this.engine.isMetadataReady || !project) {
      new Notice("项目不可用，请等待索引更新后再试。");
      return;
    }
    new ProjectNoteModal(this, project, seed).open();
  }

  public async openProjectEditor(file: TFile, key: string, cursor: number): Promise<void> {
    if (this.closed || !this.profile.current) throw new Error("工作台已关闭。");
    const desk = this.workspaceFor(key)?.projectDesk;
    if (desk) return desk.open(file, cursor);
    const leaf = this.app.workspace.getLeaf("tab");
    try {
      await leaf.openFile(file, { active: true, state: { mode: "source" } });
    } catch (error) {
      if (leaf.getViewState().type === "empty") leaf.detach();
      throw error;
    }
    focusProjectEditor(leaf, file, cursor);
  }

  private workspaceFor(key: string): DealHubView | undefined {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_HUB)) {
      if (leaf.view instanceof DealHubView && leaf.view.projectDesk?.key === key) return leaf.view;
    }
  }

  public async openProjectWorkspace(key: string, path?: string): Promise<void> {
    if (!this.engine.isMetadataReady || !this.engine.getCompany(key)) { new Notice("项目不可用，请稍后再试。"); return; }
    const current = this.workspaceFor(key);
    if (current) {
      await this.app.workspace.revealLeaf(current.leaf);
      const file = path && this.app.vault.getFileByPath(path);
      if (file) current.projectDesk?.follow(file);
      return;
    }
    const view = await this.activateHubView();
    view?.enterWorkspace(key, path);
  }

  public assignNote(preset: { key: string } | { file: TFile }): void {
    if (!this.engine.isMetadataReady) { new Notice("请等待索引更新后再试。"); return; }
    new AssignNoteModal(this, preset).open();
  }

  public hasWorkspace(key: string): boolean { return !!this.workspaceFor(key); }

  public async openOriginal(path: string): Promise<void> {
    const file = this.app.vault.getFileByPath(path);
    if (!file || this.isSyncFile(path)) { new Notice("找不到原件，请检查本机同步状态。"); return; }
    try { await this.app.workspace.getLeaf("tab").openFile(file); }
    catch { new Notice("未能打开原件，请检查文件是否已下载。"); }
  }

  public readNote(file: TFile, compare?: true, closeParent?: () => void): void {
    if (linkedFile(this, file, "") !== file) { new Notice("笔记已移动或尚未索引。"); return; }
    openFilePreview(this, file.path, path => void this.openOriginal(path), { compare, closeParent });
  }

  public showRelationships(key: string, start?: string | GraphPlace): void {
    new RelationshipModal(this, key, {
      project: next => void this.openProject(next), open: path => void this.openOriginal(path),
    }, start).open();
  }

  /** Resolve before closing the current surface. A missing destination must
   * not strand the user or cause a write to a native Markdown tab. */
  public resumeScene(scene: WorkScene, leave?: () => void, view?: DealHubView): void {
    if (this.closed || !this.profile.current || !this.engine.isMetadataReady) { new Notice("请等待本库索引就绪。"); return; }
    if (scene.kind === "reader") {
      const available = scene.articles.filter(place => {
        const file = this.app.vault.getFileByPath(place.path);
        return file && file.stat.size > 0 && file.stat.size <= textLimit && linkedFile(this, file, "") === file;
      });
      if (!available.length) { new Notice("现场中的笔记不可用，请检查同步、索引或文件大小。"); return; }
      if (available.length !== scene.articles.length) new Notice("另一篇笔记不可用，已恢复可读的一篇。");
      const compare = available[1] && this.app.vault.getFileByPath(available[1].path)!;
      leave?.();
      openFilePreview(this, available[0].path, path => void this.openOriginal(path), { compare,
        resume: { kind: "reader", articles: available, active: available.length === 1 ? 0 : scene.active } });
      return;
    }
    if (scene.kind === "eigen") {
      if (this.getVaultMode() !== "general" || !locateEigenTopic(this, scene.topic)) {
        new Notice("本库未找到这个 Eigen 主题，请检查资料是否已归档或移动。"); return;
      }
      leave?.();
      if (view?.containerEl.isConnected) view.restoreTopic(scene);
      else void this.activateHubView().then(hub => hub?.restoreTopic(scene));
      return;
    }
    const key = scene.kind === "graph" ? scene.place.key : scene.key;
    if (!this.engine.getCompany(key)) { new Notice("本库暂时找不到这个项目，请确认笔记已同步。"); return; }
    leave?.();
    if (scene.kind === "graph") this.showRelationships(key, scene.place);
    else if (view?.containerEl.isConnected) view.restoreProject(scene);
    else void this.activateHubView().then(hub => hub?.restoreProject(scene));
  }

  // A newly created file can become active before Obsidian emits its metadata.
  // Keep no editor contents and never follow this hint across a rename.
  public rememberCreatedNote(file: TFile, key: string): void {
    this.recentlyCreated.set(file, { path: file.path, key });
    this.queueUpsert(file);
  }

  public projectForNote(file: TFile): CompanyEntity | undefined {
    if (file.extension !== "md" || !this.engine.isMetadataReady) return;
    const pending = this.recentlyCreated.get(file);
    const note = this.engine.getNote(file.path);
    if (pending && pending.path === file.path && !note) return this.engine.getCompany(pending.key);
    if (pending) this.recentlyCreated.delete(file);
    return this.engine.getCompanyForFile(file.path);
  }

  public async openProject(key: string): Promise<void> {
    if (this.closed || !this.profile.current) return;
    if (!this.engine.isMetadataReady) {
      this.pendingProject = key;
      return;
    }
    if (!this.engine.getCompany(key)) { new Notice("此库中找不到这个项目，请检查笔记是否已同步。"); return; }
    const view = await this.activateHubView();
    view?.openCompanyDrawer(key);
  }
  public async openMeetingNote(file: TFile): Promise<void> {
    const view = await this.activateHubView();
    const id = this.meetings.idForPath(file.path);
    const event = id && this.feed.available && this.meetings.resolve(id, this.calendarData.events, this.engine);
    if (!view || !event || event.review?.path !== file.path || this.app.vault.getFileByPath(file.path) !== file) {
      new Notice("无法定位关联会议，请检查日程来源或重新核对纪要。");
      return;
    }
    view.showBrief(event);
  }


  private registerProjectActions(): void {
    const workspace = this.app.workspace;
    const activeNote = () => workspace.activeLeaf?.view.getViewType() === "markdown" ? workspace.getActiveFile() : null;
    this.addCommand({ id: "hub-meeting-from-note", name: "从纪要返回会议", icon: "calendar-days", checkCallback: checking => {
      const note = activeNote();
      if (!note || !this.feed.available || !this.meetings.idForPath(note.path)) return false;
      if (!checking) void this.openMeetingNote(note);
      return true;
    } });
    this.addCommand({ id: "hub-navigator", name: "Hub 导航与工作现场", icon: "compass", callback: () => {
      const view = workspace.activeLeaf?.view;
      if (view instanceof DealHubView) view.navigate();
      else new HubNavigator(this, { file: activeNote() ?? undefined }).open();
    } });
    this.addCommand({ id: "resume-hub-scene", name: "继续上次阅读或关系图", icon: "history", checkCallback: checking => {
      if (!this.engine.isMetadataReady) return false;
      const last = this.work.scenes.last;
      if (!last) return false;
      if (!checking) this.resumeScene(last);
      return true;
    } });
    const capture = (checking: boolean, editor: Editor, file: TFile | null) => {
      if (!file || !this.engine.isMetadataReady) return false;
      const a = editor.getCursor("from"), b = editor.getCursor("to");
      if ((a.line === b.line && a.ch === b.ch) || linkedFile(this, file, "") !== file) return false;
      if (!checking) {
        const clip = editorAction(this, editor, file);
        if (!clip) { new Notice("请先在正文中选择一段文字。"); return true; }
        new ActionComposer(this, { file, clip }).open();
      }
      return true;
    };
    this.addCommand({ id: "hub-selection-action", name: "选段转行动", icon: "list-plus",
      editorCheckCallback: (checking, editor, info) => capture(checking, editor, info.file) });
    this.registerEvent(workspace.on("editor-menu", (menu, editor, info) => {
      const file = info.file;
      if (capture(true, editor, file)) menu.addItem(item => item.setTitle("选段转行动").setIcon("list-plus").onClick(() => {
        if (info.file !== file || !capture(false, editor, file)) new Notice("选区已变化，请重新选择。");
      }));
    }));
    const currentProject = () => {
      const view = workspace.activeLeaf?.view;
      if (view instanceof DealHubView) return view.activeProjectKey;
      const file = activeNote();
      return file && this.projectForNote(file)?.key;
    };
    this.addCommand({
      id: "switch-hub-project", name: "切换项目档案", icon: "folder-search",
      checkCallback: checking => {
        if (!this.engine.isMetadataReady) return false;
        if (!checking) {
          const view = workspace.activeLeaf?.view;
          new ProjectSwitcher(this, view instanceof DealHubView ? view : undefined).open();
        }
        return true;
      },
    });
    this.addCommand({
      id: "assign-note-project", name: "将当前笔记归入项目", icon: "folder-input",
      checkCallback: checking => {
        const file = activeNote();
        if (!file || !canAssignNote(this, file)) return false;
        if (!checking) this.assignNote({ file });
        return true;
      },
    });
    this.addCommand({
      id: "open-project-workspace", name: "打开项目工作区", icon: "columns-2",
      checkCallback: checking => {
        const key = currentProject();
        if (!key || !this.engine.isMetadataReady) return false;
        if (!checking) void this.openProjectWorkspace(key, activeNote()?.path);
        return true;
      },
    });
    this.addCommand({
      id: "project-relationships", name: "查看项目关系图", icon: "network",
      checkCallback: checking => {
        const key = currentProject();
        if (!key || !this.engine.isMetadataReady) return false;
        if (!checking) this.showRelationships(key, activeNote()?.path);
        return true;
      },
    });
    this.addCommand({
      id: "new-project-note", name: "在当前项目新建笔记", icon: "file-plus-2",
      checkCallback: checking => {
        const key = currentProject();
        if (!key || !this.engine.isMetadataReady) return false;
        if (!checking) this.newProjectNote(key);
        return true;
      },
    });
    this.addCommand({
      id: "open-note-project", name: "打开所属项目档案", icon: "folder-open",
      checkCallback: checking => {
        const file = activeNote();
        const key = file && this.projectForNote(file)?.key;
        if (!key) return false;
        if (!checking) void this.openProject(key);
        return true;
      },
    });
    this.registerEvent(workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile)) return;
      if (this.mobileHome) menu.addItem(item => item.setIcon("corner-up-left").setTitle("返回 Hub 工作台")
        .onClick(() => this.mobileHome?.back()));
      if (file.extension === "md") addContextMenu(this, menu, { file }, workspace.activeLeaf?.view.containerEl.ownerDocument ?? document, true);
    }));
  }

  public dismissSetup(): void {
    if (!this.invitation) return;
    this.invitation = "";
    this.engine.trigger("setup-dismissed");
    try { this.app.saveLocalStorage(SETUP_KEY, "done"); }
    catch { new Notice("本次已收起提示。未能保存到本机，请检查存储空间。"); }
  }

  public openQuickSetup(returnToSettings?: () => void): void {
    if (this.closed || this.setup) return;
    if (!this.setupReady) { this.requestedSetup = this.app.vault.getName(); return; }
    this.setup = new QuickSetup(this, reload => {
      this.setup = undefined;
      if (this.closed) return;
      if (!reload) this.dismissSetup();
      else {
        this.invitation = "";
        this.engine.trigger("setup-dismissed");
      }
      returnToSettings?.();
    }, !!returnToSettings);
    this.setup.open();
  }

  public openDevicePanel(): void {
    new DevicePanel(this).open();
  }

  public openQuickSwitcher(): void {
    new QuickEntityModal(this).open();
  }

  public activateHubView(): Promise<DealHubView | null> {
    // Ribbon, command, return button and startup may all race the same async tab creation.
    return this.showingHub ??= this.revealHub().finally(() => { this.showingHub = undefined; });
  }

  private async revealHub(): Promise<DealHubView | null> {
    if (this.closed) return null;
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_HUB);
    let leaf = this.mobileHome?.preferred(existing) ?? existing[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_HUB, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (!this.closed && workspace.activeLeaf !== leaf) workspace.setActiveLeaf(leaf, { focus: true });
    return !this.closed && leaf.view instanceof DealHubView ? leaf.view : null;
  }

  private openHome(): void {
    if (this.mobileHome) void this.mobileHome.back();
    else void this.activateHubView();
  }

  public async activateRadarView(): Promise<ContextRadarView | null> {
    if (mobile) return null;
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_RADAR);
    if (existing.length > 0) {
      this.app.workspace.revealLeaf(existing[0]);
      return existing[0].view as ContextRadarView;
    }
    const rightLeaf = this.app.workspace.getRightLeaf(false);
    if (!rightLeaf) return null;
    await rightLeaf.setViewState({ type: VIEW_TYPE_RADAR, active: true });
    this.app.workspace.revealLeaf(rightLeaf);
    return rightLeaf.view as ContextRadarView;
  }

  private get devicePrefs(): string | undefined {
    if (mobile) return "cdh-deal-hub:mobile-settings";
    if (!macCalendar) return "cdh-deal-hub:desktop-settings";
  }

  async loadSettings(): Promise<boolean> {
    const loaded = (this.devicePrefs ? this.app.loadLocalStorage(this.devicePrefs) : await this.loadData()) || {};
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...loaded,
      enableFullTextIndex: !mobile && loaded.enableFullTextIndex !== false,
      stageOverrides: { ...(loaded.stageOverrides || {}) },
      pinnedCompanies: Array.isArray(loaded.pinnedCompanies) ? [...loaded.pinnedCompanies] : [],
      companyMemos: { ...(loaded.companyMemos || {}) },
      followUps: { ...(loaded.followUps || {}) },
    };
    return Object.keys(loaded).length > 0;
  }

  // Remote merges and user writes must observe each other, even when a blur
  // and a tap occur together. Never publish a failed local write to a view.
  private enqueue(write: () => Promise<void>): Promise<void> {
    this.saveQueue = this.saveQueue.then(write, write);
    return this.saveQueue;
  }

  private async storeLocal(data: PluginSettings): Promise<void> {
    if (this.devicePrefs) this.app.saveLocalStorage(this.devicePrefs, data);
    else await this.saveData(data);
  }

  saveSettings(): Promise<void> {
    return this.enqueue(() => this.storeLocal(this.devices.enabled ? { ...this.settings, ...this.original } : this.settings));
  }

  private updateShared(update: (before: SharedState) => Partial<SharedState>): Promise<void> {
    return this.enqueue(async () => {
      const changes = update(this.settings);
      if (!Object.keys(changes).length) return;
      if (this.devices.enabled) {
        await this.devices.commit(this.settings, { ...sharedFields(this.settings), ...changes });
        if (changes.stageOverrides) this.engine.trigger("device-status");
      }
      else {
        await this.storeLocal({ ...this.settings, ...changes });
        Object.assign(this.settings, changes);
        this.original = sharedFields(this.settings);
      }
    });
  }

  private async mergeDevices(force: boolean): Promise<void> {
    const { boardStatus, lastRead, pending, error } = this.devices;
    const previous = this.settings.stageOverrides;
    const changed = await this.devices.refresh(this.settings, force);
    if (this.closed) return;
    if (changed) {
      this.recordMoves(previous, true);
      if (!this.devices.stageOnly) {
        try { this.work.plan.reconcile(localDay(), this.settings.followUps); }
        catch (e) { new Notice((e as Error).message); }
      }
      this.engine.trigger("device-updated");
    }
    if (changed || lastRead !== this.devices.lastRead || error !== this.devices.error ||
        pending !== this.devices.pending || boardStatus !== this.devices.boardStatus) this.engine.trigger("device-status");
  }

  pullDevices(force = false): Promise<void> {
    return this.enqueue(async () => { if (!this.closed) await this.mergeDevices(force); });
  }

  pairDevice(code?: string, scope: SyncScope = "stages"): Promise<void> {
    return this.enqueue(async () => {
      await this.devices.pair(this.settings, code, scope, () => !this.closed);
      if (this.closed) return;
      this.engine.trigger("device-updated");
      this.engine.trigger("device-status");
    });
  }

  pauseDevices(paused: boolean): Promise<void> {
    return this.enqueue(async () => {
      this.devices.setPaused(paused);
      if (!paused) await this.mergeDevices(true);
      this.engine.trigger("device-status");
    });
  }

  resolveDevice(conflict: Conflict, actor: string): Promise<void> {
    return this.enqueue(async () => {
      const previous = this.settings.stageOverrides;
      await this.devices.resolve(this.settings, conflict, actor);
      if (conflict.field === "stage") this.recordMoves(previous, false);
      this.engine.trigger("device-status");
      this.engine.trigger("device-updated");
    });
  }
}

class CdhDealHubSettingTab extends PluginSettingTab {
  plugin: CdhDealHubPlugin;
  private stopEditing?: () => void;

  constructor(app: App, plugin: CdhDealHubPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    this.stopEditing?.();
    this.stopEditing = undefined;
    const code = this.containerEl.querySelector<HTMLInputElement>(".cdh-pair-code");
    if (code) code.value = "";
    super.hide();
  }

  display(): void {
    const { containerEl } = this;
    this.stopEditing?.();
    containerEl.empty();
    containerEl.createEl("h2", { text: "Deal / Vault Hub 设置" });
    deviceSettings(this.plugin, containerEl, () => this.display());
    if (containerEl.querySelector(".cdh-pair-code")) this.stopEditing = watchMobileEditing(containerEl, "settings");

    if (!mobile) new Setting(containerEl)
      .setName("工作台模式")
      .setDesc("按当前库的目录识别个人工作台或团队看板。切换视图不会启用跨设备同步，也不会改动文件。")
      .addDropdown((d) =>
        d
          .addOption("auto", "自动识别（推荐）")
          .addOption("cdh", "CDH 投资团队模式")
          .addOption("general", "全库通用模式（Eigen + Quant + 投资）")
          .setValue(this.plugin.settings.vaultMode)
          .onChange(async (v) => {
            this.plugin.settings.vaultMode = v as VaultModeSetting;
            this.plugin.updateHubLabel();
            await this.plugin.saveSettings();
            this.plugin.engine.trigger("index-updated");
          })
      );

    new Setting(containerEl)
      .setName("启动时打开工作台")
      .setDesc(mobile ? "也可在命令面板搜索「打开工作台」。" : `也可点击状态栏，或按 ${shortcut("D")} 打开。`)
      .addToggle((t) =>
        t.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
          this.plugin.settings.openOnStartup = v;
          await this.plugin.saveSettings();
        })
      );

    if (this.plugin.feed.available) new Setting(containerEl)
      .setName("在看板显示近期日程")
      .setDesc("一眼看到今天及近期的项目会议、库内历史纪要命中和待归档提醒。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showCalendarStripOnBoard).onChange(async (v) => {
          this.plugin.settings.showCalendarStripOnBoard = v;
          await this.plugin.saveSettings();
          this.plugin.engine.trigger("calendar-updated");
        })
      );

    if (this.plugin.feed.readsMac) new Setting(containerEl)
      .setName("隐藏节假日 / 生日日历")
      .setDesc("过滤 UK Holidays、Facebook Birthdays 等非工作日程。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.hideHolidayCalendars).onChange(async (v) => {
          this.plugin.settings.hideHolidayCalendars = v;
          await this.plugin.saveSettings();
          this.plugin.engine.trigger("calendar-updated");
        })
      );

    if (!mobile) new Setting(containerEl)
      .setName("启用按需正文检索")
      .setDesc("输入关键词后才分批读取笔记开头。清空关键词、退出最后一个检索窗口或闲置 3 分钟会释放索引。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.enableFullTextIndex).onChange(async (v) => {
          this.plugin.settings.enableFullTextIndex = v;
          await this.plugin.saveSettings();
          await this.plugin.reindexAll();
        })
      );

    new Setting(containerEl)
      .setName("单篇笔记检索中包含索引页/工作台页")
      .setDesc("默认隐藏各目录的「索引.md」「工作台.md」。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showIndexUtilityNotesInSearch).onChange(async (v) => {
          this.plugin.settings.showIndexUtilityNotesInSearch = v;
          await this.plugin.saveSettings();
        })
      );

    if (mobile) return;
    const overrideCount = Object.keys(this.plugin.settings.stageOverrides).length;
    let armed = false;
    new Setting(containerEl)
      .setName(`重置手动调整的看板位置（${overrideCount} 项）`)
      .setDesc("恢复按目录和标签分列。不移动文件，不修改置顶或备忘。")
      .addButton((b) =>
        b.setButtonText("全部重置").setWarning().setDisabled(overrideCount === 0)
          .onClick(async () => {
            if (!armed) {
              armed = true;
              b.setButtonText(`确认重置 ${overrideCount} 项`);
              b.buttonEl.ownerDocument.defaultView!.setTimeout(() => {
                armed = false;
                b.setButtonText("全部重置");
              }, 5000);
              return;
            }
            b.setDisabled(true);
            try { await this.plugin.resetStages(); }
            catch (error) {
              new Notice(error instanceof Error ? error.message : "未能重置看板位置。");
              b.setDisabled(false);
              return;
            }
            new Notice("已清除所有看板阶段覆写");
            this.plugin.engine.trigger("index-updated");
            this.display();
          })
      );
  }
}
