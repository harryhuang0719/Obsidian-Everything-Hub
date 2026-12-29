import { Menu, Modal, Notice, setIcon, type App, type TFile } from "obsidian";
import { kitFile, ProjectKitModal, toggleMaterial } from "./projectKit";
import type CdhDealHubPlugin from "./main";
import type { DealHubView, TabId } from "./HubView";
import type { NamedScene, WorkScene } from "./workScenes";
import { ActionComposer } from "./FollowUpView";
import { focusCommand } from "./dailyFocus";
import { projectChoices, ProjectSwitcher } from "./QuickModal";
import { canAssignNote } from "./noteAssignment";
import { linkedFile } from "./previewLinks";
import { mobile } from "./runtime";
import { watchMobileEditing } from "./mobileEditing";

export interface NavContext {
  key?: string;
  file?: TFile;
  subject?: string;
  view?: DealHubView;
  scene?: WorkScene;
  leave?: () => void;
}

/** The app's own search reads every note to its end. The hub's index only holds how a note begins. */
export function searchVault(app: App, words: readonly string[]): void {
  const { internalPlugins } = app as App & { internalPlugins?: { getPluginById?(id: string): { enabled?: boolean; instance?: { openGlobalSearch?(query: string): void } } | null } };
  const search = internalPlugins?.getPluginById?.("global-search");
  if (!search?.enabled || !search.instance?.openGlobalSearch) { new Notice("Obsidian 自带的「搜索」没有启用，请在「设置 → 核心插件」里打开。"); return; }
  search.instance.openGlobalSearch(words.map(word => `"${word.replace(/["\\]/g, "\\$&")}"`).join(" "));
}

interface Command { label: string; icon: string; run(): void; native?: boolean }

export function sceneTitle(plugin: CdhDealHubPlugin, scene: WorkScene): string {
  if (scene.kind === "eigen") return scene.label;
  if (scene.kind === "reader") return scene.articles.map(item => plugin.engine.getNote(item.path)?.title ??
    item.path.split("/").pop()!.replace(/\.md$/i, "")).join(" · ");
  if (scene.kind === "graph") {
    const name = plugin.engine.getCompany(scene.place.key)?.name;
    return name && scene.place.label !== name ? `${name} · ${scene.place.label}` : scene.place.label;
  }
  return plugin.engine.getCompany(scene.key)?.name ?? scene.key;
}

export function sceneKind(scene: WorkScene): string {
  if (scene.kind === "eigen") return "Eigen 主题";
  return scene.kind === "reader" ? (scene.articles.length === 2 ? "双篇对照" : "笔记预览") :
    scene.kind === "graph" ? "关系图" : scene.desk ? "工作区" : "项目档案";
}

export function rememberScene(plugin: CdhDealHubPlugin, scene: WorkScene | undefined): void {
  if (!scene) return;
  try { plugin.work.scenes.remember(scene); }
  catch (e) { new Notice((e as Error).message); return; }
  plugin.engine.trigger("recents-updated");
}

/** Only the frontmost reader/graph saves a position on backgrounding. No
 * scroll listener, timer, editor buffer, or hidden graph retained by the Hub. */
export function watchScene(plugin: CdhDealHubPlugin, modal: HTMLElement, current: () => WorkScene | undefined): () => void {
  const doc = modal.ownerDocument, work = plugin.work;
  const onHide = () => {
    if (!doc.hidden || !modal.isConnected || plugin.work !== work) return;
    const dialogs = doc.querySelectorAll(".modal");
    if (dialogs.item(dialogs.length - 1) === modal) rememberScene(plugin, current());
  };
  doc.addEventListener("visibilitychange", onHide);
  return () => doc.removeEventListener("visibilitychange", onHide);
}

function contextScene(plugin: CdhDealHubPlugin, ctx: NavContext): WorkScene | undefined {
  if (ctx.scene) return ctx.scene;
  const file = ctx.file;
  if (file && linkedFile(plugin, file, "") === file) return { kind: "reader", active: 0,
    articles: [{ path: file.path, mtime: file.stat.mtime, top: 0, width: 0, height: 0 }] };
  if (ctx.key) return { kind: "project", key: ctx.key, tab: "notes", desk: false, top: 0, page: 1, query: "", meetingsOpen: false };
}

function copy(doc: Document, value: string, success: string): void {
  const clipboard = doc.defaultView!.navigator.clipboard;
  if (!clipboard) { new Notice("当前窗口无法访问剪贴板。"); return; }
  void clipboard.writeText(value).then(() => new Notice(success), () => new Notice("未能复制，请检查剪贴板权限。"));
}

/** The file menu, Hub lists and the keyboard navigator share the same
 * destinations. Re-resolve identity at activation, not just at menu creation. */
function actionsFor(plugin: CdhDealHubPlugin, ctx: NavContext, doc: Document): Command[] {
  const { engine, app } = plugin;
  const file = ctx.file, path = file?.path;
  const project = file ? plugin.projectForNote(file) : ctx.key ? engine.getCompany(ctx.key) : undefined;
  const commands: Command[] = [];
  const add = (label: string, icon: string, run: () => void, native = false, exit = false) => {
    commands.push({ label, icon, native, run: () => {
      if (!engine.isMetadataReady || (file && (file.path !== path || app.vault.getFileByPath(path!) !== file ||
          plugin.projectForNote(file)?.key !== project?.key)) || (project && !engine.getCompany(project.key))) {
        new Notice("项目或笔记已变化，请刷新后重新选择。"); return;
      }
      if (exit) ctx.leave?.();
      run();
    } });
  };
  const key = project?.key;
  const subject = ctx.subject;
  if (subject) add(`检索「${subject}」`, "search", () => void plugin.activateHubView().then(view => view?.focusSearch(subject)), false, true);
  if (subject && ctx.key && key !== ctx.key && engine.getCompany(ctx.key)) {
    const target = ctx.key;
    add("打开关联项目", "folder-symlink", () => void plugin.openProject(target), false, true);
  }
  if (file) {
    if (linkedFile(plugin, file, "") !== file && !key) return commands;
    if (ctx.scene?.kind !== "reader") {
      add(subject ? "预览来源笔记" : "预览笔记", "file-search", () => plugin.readNote(file, undefined, ctx.leave));
      add("双篇对照", "columns-2", () => plugin.readNote(file, true, ctx.leave));
    }
    if (plugin.feed.available && plugin.meetings.idForPath(file.path)) {
      add("从纪要返回会议", "calendar-days", () => void plugin.openMeetingNote(file), true, true);
    }
    add("转为行动", "list-plus", () => new ActionComposer(plugin, { file, suggestion: subject && `跟进：${subject}` }).open(), true);
    add("复制内部链接", "link", () => copy(doc, app.fileManager.generateMarkdownLink(file, ""), "笔记链接已复制"));
    add("在新标签页打开", "square-arrow-out-up-right", () => void plugin.openOriginal(file.path), false, true);
    if (canAssignNote(plugin, file)) add("归入项目…", "folder-input", () => plugin.assignNote({ file }), true);
  }
  if (!key) return commands;
  add(file ? "打开所属项目档案" : "打开项目档案", "folder-open", () => {
    if (ctx.view) ctx.view.openCompanyDrawer(key);
    else void plugin.openProject(key);
  }, true, true);
  add(plugin.hasWorkspace(key) ? "回到项目工作区" : "打开项目工作区", "columns-2", () => void plugin.openProjectWorkspace(key, path), true, true);
  add(file ? "查看关联笔记图" : "查看关系图", "network", () => plugin.showRelationships(key, path), true, true);
  add(file ? "新建关联笔记" : "新建笔记", "file-plus-2", () => plugin.newProjectNote(key, { source: path }), true, true);
  if (path && kitFile(plugin, key, path)) {
    const pinned = plugin.work.kitPaths(key).includes(path);
    add(pinned ? "移出项目资料包" : "加入项目资料包", pinned ? "bookmark-minus" : "bookmark-plus", () => {
      try {
        toggleMaterial(plugin, key, path, pinned);
        new Notice(pinned ? "已移出资料包，原件保留。" : "已加入项目资料包。");
      } catch (error) { new Notice((error as Error).message); }
    }, true);
  }
  if (!file) add("项目资料包", "folder-heart", () => new ProjectKitModal(plugin, key).open());
  if (!file) {
    add("添加行动", "list-plus", () => new ActionComposer(plugin, { key }).open());
    const focus = focusCommand(plugin, { key });
    add(focus.label, focus.icon, focus.run);
    add("归入已有笔记…", "folder-input", () => plugin.assignNote({ key }));
    add("复制档案链接", "link", () => {
      const vault = encodeURIComponent(app.vault.getName());
      copy(doc, `obsidian://cdh-deal-hub?vault=${vault}&do=project&key=${encodeURIComponent(key)}`, "档案链接已复制");
    });
  }
  return commands;
}

export function addContextMenu(plugin: CdhDealHubPlugin, menu: Menu, ctx: NavContext, doc: Document, native = false): void {
  // Anchor Hub-owned popovers in the same window as their trigger. Leave
  // Obsidian's file and editor menus under the user's native-menu policy.
  if (!native && !mobile) menu.setUseNativeMenu(false);
  for (const option of actionsFor(plugin, ctx, doc)) {
    if (!native || option.native) menu.addItem(i => i.setIcon(option.icon).setTitle(option.label).onClick(option.run));
  }
  menu.addItem(i => i.setIcon("compass").setTitle("Hub 导航与工作现场").onClick(() => new HubNavigator(plugin, ctx).open()));
}

export function noteActions(plugin: CdhDealHubPlugin, host: HTMLElement, path: string, title: string, leave?: () => void): void {
  const more = host.createEl("button", { cls: "cdh-note-more cdh-context-more cdh-link-btn", attr: {
    "aria-haspopup": "menu", "aria-label": `更多操作：${title}`, title: "笔记操作" } });
  setIcon(more, "ellipsis");
  more.addEventListener("click", e => {
    e.stopPropagation();
    const file = plugin.app.vault.getFileByPath(path);
    if (!file) { new Notice("笔记已移动，请刷新后重试。"); return; }
    const menu = new Menu();
    addContextMenu(plugin, menu, { file, leave }, more.ownerDocument);
    const { right, bottom } = more.getBoundingClientRect();
    menu.showAtPosition({ x: right, y: bottom, left: true }, more.ownerDocument);
  });
}

/** Work scenes are a device-local shelf, not an additional Hub tab. */
export class HubNavigator extends Modal {
  private stopEditing?: () => void;
  private current?: WorkScene;
  private work: CdhDealHubPlugin["work"];
  private timer?: number;
  private filter = "";
  private files = new Map<string, TFile>();

  constructor(private plugin: CdhDealHubPlugin, private ctx: NavContext = {}) {
    super(plugin.app);
    this.work = plugin.work;
    this.current = contextScene(plugin, ctx);
    const place = this.current;
    const paths = place?.kind === "reader" ? place.articles.map(item => item.path) : place?.kind === "project" ?
      [place.note, place.reference] : place?.kind === "graph" ? [place.place.path] : [];
    for (const path of paths) {
      if (!path) continue;
      const file = plugin.app.vault.getFileByPath(path);
      if (file) this.files.set(path, file);
      else this.current = undefined;
    }
  }

  onOpen(): void {
    this.modalEl.addClass("cdh-navigator-modal");
    this.contentEl.addClass("cdh-intake-modal", "cdh-navigator");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.render();
  }

  private valid(): boolean {
    if (this.plugin.work === this.work && this.plugin.profile.current && this.plugin.engine.isMetadataReady) return true;
    new Notice("工作台或索引已变化，请稍后重新打开。");
    return false;
  }

  private render(): void {
    const { plugin, contentEl: host, ctx, work } = this;
    const { scenes } = work;
    host.empty();
    this.setTitle("导航与工作现场");
    const bar = host.createDiv({ cls: "cdh-jump-bar" });
    const input = bar.createEl("input", { type: "search", cls: "cdh-text-input cdh-jump-search", value: this.filter,
      placeholder: "搜索项目、操作或现场", attr: { "aria-label": "搜索项目、操作或现场", maxlength: "128", autocapitalize: "off", enterkeyhint: "go" } });
    bar.createEl("button", { cls: "cdh-link-btn cdh-jump-close", text: "关闭" }).addEventListener("click", () => this.close());
    const list = host.createDiv({ cls: "cdh-jump-list" });
    let expanded = false;
    const local = actionsFor(plugin, ctx, host.ownerDocument);
    const jump = (tab: TabId) => {
      ctx.leave?.();
      if (ctx.view) ctx.view.switchTab(tab);
      else void plugin.activateHubView().then(view => view?.switchTab(tab));
    };
    const global: Command[] = [];
    const tabs: [TabId, string, string][] = [["today", "今日", "sun"], ["board", "看板", "kanban"], ["agenda", "日程", "calendar"],
      ["search", "检索", "search"], ["team", work.mode === "general" ? "空间 · Eigen" : "团队", work.mode === "general" ? "grid" : "users"], ["archive", "归档", "inbox"]];
    for (const [id, label, icon] of tabs) global.push({ label, icon, run: () => jump(id) });
    global.push({ label: "切换项目", icon: "folder-search", run: () => { ctx.leave?.(); new ProjectSwitcher(plugin, ctx.view).open(); } },
      { label: "快捷检索", icon: "search", run: () => { ctx.leave?.(); plugin.openQuickSwitcher(); } },
      { label: "设备与同步", icon: "refresh-cw", run: () => plugin.openDevicePanel() });
    const draw = () => {
      window.clearTimeout(this.timer);
      this.timer = undefined;
      this.filter = input.value;
      const term = this.filter.normalize("NFKC").trim().toLowerCase();
      const match = (s: string) => s.normalize("NFKC").toLowerCase().includes(term);
      list.empty();
      const group = (name: string) => list.createDiv({ cls: "cdh-jump-group", text: name });
      const button = (parent: HTMLElement, label: string, icon: string, run: () => void, stay = false) => {
        const btn = parent.createEl("button", { cls: "cdh-jump-link", attr: { title: label } });
        setIcon(btn.createSpan({ cls: "cdh-jump-icon" }), icon);
        btn.createSpan({ text: label, cls: "cdh-jump-label" });
        btn.addEventListener("click", () => { if (!this.valid()) return; if (!stay) this.close(); run(); });
        return btn;
      };
      if (this.current && !term) {
        const scene = this.current;
        const now = list.createDiv({ cls: "cdh-jump-now" });
        const meta = now.createDiv();
        meta.createEl("strong", { text: sceneTitle(plugin, scene) });
        meta.createDiv({ text: `${sceneKind(scene)} · 仅本机`, cls: "cdh-muted-text" });
        const save = now.createEl("button", { cls: "cdh-btn-primary cdh-save-scene", text: "保存现场" });
        save.addEventListener("click", () => this.edit("save"));
      }
      const commands = (name: string, options: Command[]) => {
        const shown = options.filter(item => match(item.label));
        if (!shown.length) return;
        group(name);
        const grid = list.createDiv({ cls: "cdh-jump-grid" });
        for (const item of shown) button(grid, item.label, item.icon, item.run);
      };
      if (term) {
        const projects = projectChoices(plugin, null, term).slice(0, 5);
        if (projects.length) group("项目");
        for (const { company } of projects) button(list, company.name, "folder-open", () => {
          ctx.leave?.();
          if (ctx.view) ctx.view.openCompanyDrawer(company.key);
          else void plugin.openProject(company.key);
        });
      }
      const saved = scenes.items.filter(item => match(`${item.name} ${sceneTitle(plugin, item.scene)} ${sceneKind(item.scene)}`));
      const last = scenes.last;
      const showLast = last && match(`继续上次 ${sceneTitle(plugin, last)} ${sceneKind(last)}`);
      if (showLast || saved.length) {
        group(scenes.items.length ? `工作现场 · ${scenes.items.length}/12` : "继续工作");
        const sceneRow = (scene: WorkScene, label: string, item?: NamedScene) => {
          const row = list.createDiv({ cls: "cdh-scene-row" });
          const el = button(row, label, item ? "bookmark" : "history", () => {
            if (item ? !scenes.items.includes(item) : last !== scenes.last) { draw(); return; }
            plugin.resumeScene(scene, () => { this.close(); ctx.leave?.(); }, ctx.view);
          }, true);
          el.createSpan({ text: sceneKind(scene), cls: "cdh-scene-type" });
          if (!item) return;
          const more = row.createEl("button", { cls: "cdh-link-btn cdh-scene-edit", attr: { "aria-label": `管理现场：${label}` } });
          setIcon(more, "ellipsis");
          more.addEventListener("click", () => this.edit("rename", item));
        };
        if (showLast) sceneRow(last, `继续上次 · ${sceneTitle(plugin, last)}`);
        const compact = !term && !expanded && saved.length > 4;
        for (const item of compact ? saved.slice(0, 3) : saved) sceneRow(item.scene, item.name, item);
        if (compact) list.createEl("button", { cls: "cdh-link-btn cdh-show-scenes", text: `查看全部 ${saved.length} 个现场` })
          .addEventListener("click", () => { expanded = true; draw(); });
      }
      commands(ctx.subject ?? ctx.file?.basename ?? "当前项目", local);
      commands("前往", global);
      if (!term && plugin.devices.stageOnly) {
        const sync = plugin.devices;
        const pending = sync.receipts.filter(item => !item.received).map(item => item.device.split(" · ")[0]);
        const detail = pending.length ? ` · 等待 ${pending.join("、")} 回执` : "";
        const status = list.createEl("button", { cls: "cdh-link-btn cdh-jump-sync", text: sync.boardStatus + detail,
          attr: { title: "仅同步看板阶段，回执不代表当前在线。查看设备与同步" } });
        status.addEventListener("click", () => { this.close(); plugin.openDevicePanel(); });
      }
      if (!list.childElementCount) list.createDiv({ cls: "cdh-jump-empty", text: "没有匹配的项目、操作或现场。" });
      list.scrollTop = 0;
    };
    input.addEventListener("input", e => {
      window.clearTimeout(this.timer);
      if ((e as InputEvent).isComposing) return;
      this.timer = window.setTimeout(draw, mobile ? 90 : 40);
    });
    input.addEventListener("compositionend", draw);
    input.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229 || e.repeat) return;
      if (e.key === "Enter" || e.key === "ArrowDown") {
        e.preventDefault();
        if (this.timer !== undefined) draw();
        const first = list.querySelector<HTMLButtonElement>(".cdh-jump-link");
        if (e.key === "Enter") first?.click(); else first?.focus();
      }
    });
    list.addEventListener("keydown", e => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const choices = Array.from(list.querySelectorAll<HTMLElement>("button"));
      const index = choices.indexOf(e.target as HTMLElement) + (e.key === "ArrowUp" ? -1 : 1);
      if (index < 0) input.focus(); else choices[index]?.focus();
    });
    list.addEventListener("mousedown", e => { if (!e.button && input === host.ownerDocument.activeElement) e.preventDefault(); });
    draw();
    if (!mobile) input.focus({ preventScroll: true });
  }

  private edit(mode: "save" | "rename", item?: NamedScene): void {
    window.clearTimeout(this.timer);
    if (!this.valid()) return;
    const scene = item?.scene ?? this.current!;
    const { contentEl: host, plugin, work } = this;
    this.setTitle(mode === "save" ? "保存工作现场" : "管理工作现场");
    host.empty();
    host.createDiv({ cls: "cdh-scene-caption", text: `${sceneKind(scene)} · ${sceneTitle(plugin, scene)}` });
    const name = host.createEl("input", { type: "text", cls: "cdh-text-input cdh-scene-name",
      value: item?.name ?? sceneTitle(plugin, scene).slice(0, 28), attr: { maxlength: "28", "aria-label": "现场名称", enterkeyhint: "done" } });
    host.createDiv({ cls: "cdh-muted-text", text: "只在本机当前库记录位置。不会保存笔记正文、编辑草稿或正文查找词。" });
    const error = host.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const footer = host.createDiv({ cls: "cdh-scene-footer" });
    const commit = (remove = false) => {
      if (!this.valid()) return;
      try {
        if (item && !work.scenes.items.includes(item)) throw new Error("现场已变化，请返回后重选。");
        if (item && remove) work.scenes.remove(item.name);
        else if (item) work.scenes.rename(item.name, name.value);
        else {
          for (const [path, file] of this.files) {
            if (plugin.app.vault.getFileByPath(path) !== file) throw new Error("笔记已移动或删除，请返回后重新保存。");
          }
          work.scenes.save(name.value, scene);
        }
      } catch (e) { error.setText((e as Error).message); return; }
      plugin.engine.trigger("recents-updated");
      new Notice(remove ? "已移除本机现场，原文件未改动。" : "工作现场已保存在本机。");
      if (item) { this.filter = ""; this.render(); } else this.close();
    };
    if (item) {
      const remove = footer.createEl("button", { cls: "cdh-ghost-btn cdh-scene-delete", text: "移除" });
      let armed = false;
      remove.addEventListener("blur", () => { armed = false; remove.setText("移除"); });
      remove.addEventListener("click", () => { if (armed) commit(true); else { armed = true; remove.setText("确认移除"); } });
    }
    footer.createEl("button", { cls: "cdh-link-btn cdh-scene-back", text: "取消" }).addEventListener("click", () => this.render());
    footer.createEl("button", { cls: "cdh-btn-primary cdh-scene-confirm", text: item ? "改名" : "保存" }).addEventListener("click", () => commit());
    name.addEventListener("keydown", e => { if (!e.isComposing && e.keyCode !== 229 && e.key === "Enter" && !e.repeat) { e.preventDefault(); commit(); } });
    if (!mobile) { name.focus(); name.select(); }
  }

  onHistoryBack(): void {
    if (this.contentEl.querySelector(".cdh-scene-name")) this.render();
    else this.close();
  }

  onClose(): void {
    window.clearTimeout(this.timer);
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
