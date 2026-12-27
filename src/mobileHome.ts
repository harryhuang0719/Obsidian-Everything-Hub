import { Notice, Setting, setIcon, type TAbstractFile, type TFile, type WorkspaceLeaf } from "obsidian";
import { DealHubView, VIEW_TYPE_HUB } from "./HubView";
import type CdhDealHubPlugin from "./main";
import { phone } from "./runtime";

const PREFS = "cdh-deal-hub:mobile-ui:v1";
const FILE_VIEWS = new Set(["markdown", "pdf", "image", "canvas", "bases", "audio", "video", "empty"]);
type Dock = "right" | "left" | "off";

/** A single shortcut belongs to the active file pane, not its Markdown content.
 * Never patch the editor, keep notes alive, or install one listener per tab. */
export class MobileHome {
  private last?: WeakRef<WorkspaceLeaf>;
  private source?: { file: WeakRef<TFile>; leaf: WeakRef<WorkspaceLeaf>; type: string };
  private openingFile = false;
  private zone?: HTMLElement;
  private release?: () => void;
  private frame = 0;
  private dock: Dock;
  private height: number;
  private returning = false;
  private disposed = false;
  dense: boolean;

  constructor(private plugin: CdhDealHubPlugin) {
    const saved = plugin.app.loadLocalStorage(PREFS);
    this.dock = saved?.dock === "off" || saved?.dock === "left" ? saved.dock : "right";
    this.height = typeof saved?.height === "number" && saved.height >= 0 && saved.height <= 1 ? saved.height : .91;
    this.dense = saved?.dense !== false;
  }

  start(): void {
    const { plugin } = this, workspace = plugin.app.workspace;
    plugin.addCommand({
      id: "resume-mobile-file", name: "回到刚才的笔记或文件", icon: "corner-up-right",
      checkCallback: checking => {
        if (!(workspace.activeLeaf?.view instanceof DealHubView) || !this.previousFile) return false;
        if (!checking) void this.resumeFile();
        return true;
      },
    });
    plugin.registerEvent(workspace.on("active-leaf-change", leaf => {
      const previous = this.last?.deref();
      if (previous && previous !== leaf && previous.view instanceof DealHubView && this.inHub) this.remember(previous.view);
      this.inHub = leaf?.view instanceof DealHubView;
      if (leaf && this.inHub) this.last = new WeakRef(leaf);
      else this.trackFile(leaf);
      this.schedule();
    }));
    plugin.registerEvent(workspace.on("file-open", this.schedule));
    plugin.registerEvent(workspace.on("layout-change", this.schedule));
    plugin.registerDomEvent(document, "visibilitychange", () => {
      const leaf = workspace.activeLeaf;
      if (document.hidden && leaf?.view instanceof DealHubView) this.remember(leaf.view);
      else this.schedule();
    });
    this.schedule();
  }

  private inHub = false;
  private schedule = () => {
    if (this.frame || this.disposed) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      const leaf = this.plugin.app.workspace.activeLeaf;
      if (leaf?.view instanceof DealHubView) {
        this.inHub = true;
        this.last = new WeakRef(leaf);
        leaf.view.refreshFileShortcut();
      } else this.trackFile(leaf);
      const root = leaf && !leaf.isDeferred && FILE_VIEWS.has(leaf.view.getViewType()) ? leaf.view.containerEl : undefined;
      if (root && this.zone?.parentElement === root && this.dock !== "off") return;
      this.unmount();
      if (root?.isConnected && this.dock !== "off") this.mount(root);
    });
  };

  /** Only the live source tab and file identity are needed. Never serialize the
   * editor, cursor, note path or selection for this shortcut. */
  private trackFile(leaf: WorkspaceLeaf | null): void {
    if (!leaf || leaf.isDeferred || !FILE_VIEWS.has(leaf.view.getViewType())) return;
    const state = leaf.getViewState();
    const path = state.state?.file;
    if (typeof path !== "string") return;
    if (this.plugin.isSyncFile(path)) { this.source = undefined; return; }
    const file = this.plugin.app.vault.getFileByPath(path);
    if (!file || (this.source?.leaf.deref() === leaf && this.source.file.deref() === file)) return;
    this.source = { leaf: new WeakRef(leaf), file: new WeakRef(file), type: state.type };
  }

  get previousFile(): TFile | undefined {
    const file = this.source?.file.deref();
    if (!file || this.plugin.isSyncFile(file.path) || this.plugin.app.vault.getFileByPath(file.path) !== file) return;
    return file;
  }

  forgetFile(): void {
    this.source = undefined;
    this.schedule();
  }

  fileChanged(file: TAbstractFile, removed: boolean): void {
    if (file !== this.source?.file.deref()) return;
    if (removed || this.plugin.isSyncFile(file.path)) this.forgetFile();
    else this.schedule();
  }

  async resumeFile(): Promise<void> {
    if (this.openingFile || this.disposed) return;
    const file = this.previousFile;
    const source = this.source;
    if (!file || !source) {
      this.forgetFile();
      new Notice("原文件已移除或不可用。");
      return;
    }
    this.openingFile = true;
    try {
      const w = this.plugin.app.workspace;
      const tabs = w.getLeavesOfType(source.type);
      const original = source.leaf.deref();
      const same = (leaf: WorkspaceLeaf) => leaf.getViewState().state?.file === file.path;
      const target = original && tabs.includes(original) && same(original) ? original : tabs.find(same);
      if (target) {
        // Revealing instead of reopening preserves the native scroll position,
        // selection and unsaved editor state, including on pinned tabs.
        await w.revealLeaf(target);
        if (!this.disposed && w.activeLeaf !== target && same(target)) w.setActiveLeaf(target, { focus: false });
      } else {
        // A closed or repurposed tab never authorizes replacing another file.
        await this.plugin.openMobileNote(file, true);
      }
    } catch {
      new Notice("未能回到原文件，请确认文件已下载到本机。");
    } finally {
      this.openingFile = false;
    }
  }

  preferred(leaves: WorkspaceLeaf[]): WorkspaceLeaf | undefined {
    const leaf = this.last?.deref();
    return leaf && leaves.includes(leaf) ? leaf : leaves[0];
  }

  remember(view: DealHubView): void {
    const previous = this.last?.deref();
    if (!this.disposed && (!previous || previous === view.leaf)) view.rememberMobilePlace();
  }

  async back(): Promise<void> {
    if (this.returning || this.disposed) return;
    const { plugin } = this;
    this.trackFile(plugin.app.workspace.activeLeaf);
    const existing = this.preferred(plugin.app.workspace.getLeavesOfType(VIEW_TYPE_HUB));
    const restore = !existing || existing.isDeferred ? plugin.work.state.mobilePlace : undefined;
    this.returning = true;
    try {
      const view = await plugin.activateHubView();
      if (!this.disposed && view && restore) view.restoreMobilePlace(restore);
    } catch {
      new Notice("未能返回工作台。请在命令面板中选择「打开工作台」。");
    } finally {
      this.returning = false;
      this.schedule();
    }
  }

  private mount(root: HTMLElement): void {
    const doc = root.ownerDocument, win = doc.defaultView!, viewport = win.visualViewport;
    const zone = this.zone = root.createDiv({ cls: "cdh-return-zone" });
    const button = zone.createEl("button", { cls: "cdh-mobile-back", attr: { type: "button", "aria-label": "返回 Hub 工作台", title: "返回 Hub · 可拖至两侧" } });
    const pill = button.createSpan({ cls: "cdh-return-pill" });
    setIcon(pill.createSpan({ cls: "cdh-return-icon" }), "corner-up-left");
    pill.createSpan({ text: "Hub" });
    const subtitle = this.plugin.work.state.mobilePlace?.label;
    if (!phone && subtitle) pill.createSpan({ cls: "cdh-return-place", text: subtitle });
    const dock = () => {
      button.style.removeProperty("transform");
      button.style.removeProperty("left");
      button.style.removeProperty("top");
      button.style.setProperty("--cdh-return-y", `${this.height * 100}%`);
      button.toggleClass("is-left", this.dock === "left");
    };
    dock();
    let frame = 0, keyboard = false, screenWidth = win.innerWidth, screenHeight = win.innerHeight;
    const visibility = () => {
      const selection = doc.getSelection();
      const selecting = selection && !selection.isCollapsed && root.contains(selection.anchorNode);
      button.hidden = keyboard || !!selecting;
    };
    const layout = () => {
      frame = 0;
      const box = root.getBoundingClientRect();
      const field = root.querySelector(":focus:is(input,textarea,[contenteditable=true])");
      if (!field || screenWidth !== win.innerWidth) { screenWidth = win.innerWidth; screenHeight = win.innerHeight; }
      const style = win.getComputedStyle(doc.body);
      const height = parseFloat(style.getPropertyValue("--keyboard-height")) || 0;
      keyboard = height > 70 || screenHeight - win.innerHeight > 70 || !!(viewport && viewport.scale === 1 && win.innerHeight - viewport.height > 70);
      // On iPhone Markdown overrides --view-top-spacing with a unitless 0.
      // Use the window chrome, skipping numbers that invalidate length math,
      // and subtract space that Obsidian already reserved outside this pane.
      const inset = (side: string, outside: number, ...extras: string[]) => {
        let size = "0px";
        for (const name of [`--safe-area-inset-${side}`, ...extras]) {
          const value = style.getPropertyValue(name).trim();
          if (value && value !== "0") size += `, ${value}`;
        }
        zone.style.setProperty(side, `max(7px, calc(max(${size}) + 7px - ${Math.max(0, outside)}px))`);
      };
      inset("left", box.left);
      inset("right", win.innerWidth - box.right);
      inset("bottom", win.innerHeight - box.bottom, "--view-bottom-spacing");
      inset("top", box.top, "--view-top-spacing", "--view-top-spacing-markdown", "--native-header-bottom");
      visibility();
    };
    const fit = () => { if (!frame) frame = win.requestAnimationFrame(layout); };
    const resize = new ResizeObserver(fit);
    resize.observe(root);
    const insets = new MutationObserver(fit);
    for (const node of [doc.body, doc.documentElement]) insets.observe(node, { attributes: true, attributeFilter: ["style", "class"] });
    win.addEventListener("resize", fit);
    viewport?.addEventListener("resize", fit);
    doc.addEventListener("selectionchange", visibility);
    root.addEventListener("focusout", fit);
    layout();

    let dragged = false;
    button.addEventListener("click", event => {
      event.stopPropagation();
      if (!dragged || event.detail === 0) void this.back();
    });
    button.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0 || this.returning) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = zone.getBoundingClientRect(), start = button.getBoundingClientRect();
      const dx = event.clientX - start.left, dy = event.clientY - start.top;
      const pointer = event.pointerId;
      const maxY = Math.max(0, bounds.height - start.height), maxX = Math.max(0, bounds.width - start.width);
      let x = 0, y = 0;
      dragged = false;
      button.setPointerCapture(pointer);
      button.onpointermove = e => {
        if (e.pointerId !== pointer || (!dragged && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 7)) return;
        dragged = true;
        x = Math.min(maxX, Math.max(0, e.clientX - bounds.left - dx));
        y = Math.min(maxY, Math.max(0, e.clientY - bounds.top - dy));
        button.style.left = `${x}px`;
        button.style.top = `${y}px`;
        button.style.transform = "none";
      };
      const finish = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        button.onpointerup = button.onpointermove = button.onpointercancel = button.onlostpointercapture = null;
        if (dragged && e.type === "pointerup") {
          this.dock = x < maxX / 2 ? "left" : "right";
          this.height = maxY ? y / maxY : .91;
          this.save();
        }
        dock();
      };
      button.onpointerup = button.onpointercancel = button.onlostpointercapture = finish;
    });
    this.release = () => {
      if (frame) win.cancelAnimationFrame(frame);
      resize.disconnect();
      insets.disconnect();
      win.removeEventListener("resize", fit);
      viewport?.removeEventListener("resize", fit);
      doc.removeEventListener("selectionchange", visibility);
      root.removeEventListener("focusout", fit);
      zone.remove();
    };
  }

  private unmount(): void {
    this.release?.();
    this.release = undefined;
    this.zone = undefined;
  }

  private save(): void {
    try { this.plugin.app.saveLocalStorage(PREFS, { dock: this.dock, height: this.height, dense: this.dense }); }
    catch { new Notice("本次设置已生效，但未能保存到本机。"); }
  }

  settings(el: HTMLElement): void {
    el.createEl("h3", { text: "本机显示" });
    new Setting(el).setName("笔记页的 Hub 按钮").setDesc("点按返回上次的位置，拖动可贴靠两侧。键盘弹出或选中文字时暂时隐藏。")
      .addDropdown(d => d.addOption("right", "靠右").addOption("left", "靠左").addOption("off", "隐藏")
        .setValue(this.dock).onChange(value => {
          this.dock = value === "off" || value === "left" ? value : "right";
          this.height = .91;
          this.save();
          this.unmount();
          this.schedule();
        }));
    new Setting(el).setName("高密度排版").setDesc("仅缩小本机 Hub 字号和间距，不改变笔记正文或输入框字号。")
      .addToggle(t => t.setValue(this.dense).onChange(enabled => {
        this.dense = enabled;
        this.save();
        for (const leaf of this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE_HUB)) {
          if (leaf.view instanceof DealHubView) leaf.view.setMobileDensity(enabled);
        }
      }));
  }

  dispose(): void {
    this.disposed = true;
    if (this.frame) window.cancelAnimationFrame(this.frame);
    this.unmount();
    this.last = undefined;
    this.source = undefined;
  }
}
