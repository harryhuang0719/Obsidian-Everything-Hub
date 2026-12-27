import { type App, Modal, Notice, TFile, getFrontMatterInfo, loadPdfJs, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { mobile, PROJECT_IMAGES } from "./runtime";
import { formatFileSize, navigateChoices } from "./ui";
import { linkedFile, paintPreview, previewAnchor } from "./previewLinks";
import { VisitTrail, historyKeys, type Direction } from "./visitTrail";
import { watchMobileEditing } from "./mobileEditing";
import { comparisonChoices, currentFile, textLimit } from "./reading";
import { iconButton, showContents, showFind } from "./readerTools";
import { selectionButton } from "./FollowUpView";
import { HubNavigator, rememberScene, watchScene } from "./navigation";
import type { ReadingPlace, WorkScene } from "./workScenes";

const maxImagePixels = mobile ? 13_000_000 : 26_000_000;
const maxCanvasPixels = mobile ? 2_000_000 : 4_000_000;

export async function readTextPreview(app: App, file: TFile): Promise<string> {
  if (!file.stat.size) throw new Error("文件为空或还没有下载到本机。");
  if (file.stat.size > textLimit) throw new Error(`笔记超过预览上限（${formatFileSize(textLimit)}），请打开原件。`);
  const text = await app.vault.read(file);
  if (text.length > textLimit) throw new Error("文件已变大，请打开原件。");
  return text;
}

export function canPreview(path: string): boolean {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return ext === "md" || ext === "pdf" || PROJECT_IMAGES.has(ext);
}

// Reject oversized rasters before decoding. A small compressed file can still require a huge bitmap.
function imageDimensions(data: ArrayBuffer): [number, number] | undefined {
  const view = new DataView(data);
  if (data.byteLength < 10) return;
  const signature = view.getUint32(0);
  if (signature === 0x89504e47 && data.byteLength >= 24 && view.getUint32(12) === 0x49484452) {
    return [view.getUint32(16), view.getUint32(20)]; // PNG IHDR
  }
  if (signature === 0x47494638) return [view.getUint16(6, true), view.getUint16(8, true)]; // GIF
  if (signature === 0x52494646 && data.byteLength >= 30 && view.getUint32(8) === 0x57454250) {
    switch (view.getUint32(12)) {
      case 0x56503820: return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff]; // VP8
      case 0x5650384c: { // VP8L
        const packed = view.getUint32(21, true);
        return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
      }
      case 0x56503858: return [(view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1]; // VP8X
    }
  }
  if (view.getUint16(0) !== 0xffd8) return;
  // JPEG: skip metadata segments without allocating until the start-of-frame marker.
  let pos = 2;
  while (pos + 9 <= data.byteLength && view.getUint8(pos++) === 0xff) {
    while (pos < data.byteLength && view.getUint8(pos) === 0xff) pos++;
    if (pos + 8 > data.byteLength) return;
    const marker = view.getUint8(pos++);
    if (marker === 0xda || marker === 0xd9) return;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return [view.getUint16(pos + 5), view.getUint16(pos + 3)];
    }
    const length = view.getUint16(pos);
    if (length < 2) return;
    pos += length;
  }
}

function canvasScale(width: number, height: number): number {
  return Math.min(4096 / Math.max(width, height), Math.sqrt(maxCanvasPixels / (width * height)));
}

interface PreviewOptions {
  subpath?: string;
  compare?: TFile | true;
  compareSubpath?: string;
  resume?: Extract<WorkScene, { kind: "reader" }>;
  closeParent?: () => void;
  locate?: (key: string | undefined, path: string) => void;
}

interface ScrollPlace {
  properties?: boolean;
  top: number;
  width: number;
  height: number;
}

interface PreviewPlace extends ScrollPlace {
  path: string;
  label: string;
  file: WeakRef<TFile>;
}

/** One live document per column. Changing the layout never re-reads a file
 * or shares the other column's history, selection or pending read. */
class Reader {
  readonly el: HTMLElement;
  readonly trail = new VisitTrail<PreviewPlace>();
  private bar: HTMLElement;
  private status: HTMLElement;
  private pending?: { anchor?: HTMLElement; at?: ScrollPlace };
  body?: HTMLElement;
  loading = false;
  get article(): HTMLElement | null | undefined { return this.body?.querySelector<HTMLElement>(".cdh-preview-markdown"); }
  private path = "";
  private modified = 0;

  constructor(private host: FilePreview, deck: HTMLElement, public file: TFile) {
    this.el = deck.createDiv({ cls: "cdh-reader" });
    this.bar = this.el.createDiv({ cls: "cdh-preview-bar" });
    this.status = this.el.createDiv({ cls: "cdh-preview-status", attr: { role: "status" } });
    const activate = () => { this.host.active = this; };
    this.el.addEventListener("focusin", activate);
    this.el.addEventListener("pointerdown", activate);
  }

  live(): boolean {
    return this.el.isConnected && this.file.path === this.path && this.host.app.vault.getFileByPath(this.path) === this.file;
  }

  comparable(): boolean {
    return this.live() && this.file.stat.mtime === this.modified && this.file.stat.size > 0 && this.file.stat.size <= textLimit &&
      linkedFile(this.host.plugin, this.file, "") === this.file;
  }

  position(): ScrollPlace | undefined {
    const body = this.body;
    if (body?.clientWidth) return { top: body.scrollTop, width: body.clientWidth, height: body.scrollHeight,
      properties: !!body.querySelector(".cdh-reader-fields[open]") };
  }

  place(): ReadingPlace | undefined {
    const at = this.position();
    if (!at || !this.body || !this.article || !this.comparable()) return;
    const result: ReadingPlace = { ...at, path: this.path, mtime: this.modified };
    if (at.top <= 0 || this.article.hasAttribute("data-outline-limited")) return result;
    const heads = Array.from(this.article.querySelectorAll<HTMLElement>(".cdh-note-heading-line"));
    const top = this.body.getBoundingClientRect().top;
    let lo = 0, hi = heads.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (heads[mid].getBoundingClientRect().top <= top + 20) lo = mid + 1;
      else hi = mid;
    }
    const anchor = heads[lo - 1];
    const name = anchor?.textContent?.trim();
    if (name && name.length <= 160 && !/[\x00-\x1f]/.test(name) &&
        !heads.some(other => other !== anchor && other.textContent?.trim() === name)) {
      result.section = name;
      result.offset = top - anchor.getBoundingClientRect().top;
    }
    return result;
  }

  private resume(place: ReadingPlace): void {
    const body = this.body!;
    if (place.mtime === this.modified) {
      body.scrollTop = place.height && place.width !== body.clientWidth ? place.top * body.scrollHeight / place.height : place.top;
      return;
    }
    // Don't replay an old pixel offset into a revised document. A unique
    // surviving section is stronger evidence; repeated labels are ambiguous.
    if (place.section && this.article && !this.article.hasAttribute("data-outline-limited")) {
      const matches = Array.from(this.article.querySelectorAll<HTMLElement>(".cdh-note-heading-line"))
        .filter(head => head.textContent?.trim() === place.section);
      if (matches.length === 1) {
        const head = matches[0];
        head.classList.add("is-section-target");
        body.scrollTop += head.getBoundingClientRect().top - body.getBoundingClientRect().top + (place.offset ?? -10);
        return;
      }
    }
    body.scrollTop = 0;
    if (place.top > 0) new Notice("笔记已有变化，未能唯一定位原章节，已回到篇首。");
  }
  here(): PreviewPlace {
    return { path: this.path, label: this.file.basename, file: new WeakRef(this.file),
      ...(this.position() ?? { top: 0, width: 0, height: 0 }) };
  }

  restore(at?: ScrollPlace): void {
    const body = this.body;
    if (!body?.clientWidth) return;
    const anchor = this.pending?.anchor;
    at = this.pending?.at ?? at;
    this.pending = undefined;
    if (anchor) body.scrollTop += anchor.getBoundingClientRect().top - body.getBoundingClientRect().top - 10;
    else if (at && "mtime" in at) this.resume(at as ReadingPlace);
    else if (at) body.scrollTop = at.height && at.width !== body.clientWidth ? at.top * body.scrollHeight / at.height : at.top;
  }

  focus(): void { (this.body ?? this.bar.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus({ preventScroll: true }); }

  remember(place: PreviewPlace): void {
    if (this.body && Math.abs(this.body.scrollTop - place.top) > 1) this.trail.push(place);
  }

  jump(heading?: HTMLElement): void {
    if (!this.body) return;
    const last = this.here();
    this.body.querySelector(".is-section-target")?.classList.remove("is-section-target");
    if (heading) {
      heading.classList.add("is-section-target");
      this.body.scrollTop += heading.getBoundingClientRect().top - this.body.getBoundingClientRect().top - 10;
    } else this.body.scrollTop = 0;
    this.remember(last);
  }

  travel(direction: Direction): void {
    if (!this.el.isConnected) return;
    this.host.endTool();
    if (!this.trail.peek(direction)) return;
    const entry = this.trail.step(direction, this.here(), item => {
      const file = item.file.deref();
      return !!file && this.host.app.vault.getFileByPath(item.path) === file;
    });
    if (!entry) { new Notice("先前的笔记已移动或删除，请重新选择。"); return; }
    const file = entry.file.deref()!;
    if (file === this.file && this.live() && file.stat.mtime === this.modified && this.body?.querySelector(".cdh-preview-markdown")) {
      // Section jumps and search history are positions in this same live text.
      const fields = this.body.querySelector<HTMLDetailsElement>(".cdh-reader-fields");
      if (fields) fields.open = !!entry.properties;
      this.body.querySelector(".is-section-target")?.classList.remove("is-section-target");
      this.restore(entry);
      this.focus();
    } else this.display(file, "", entry);
  }

  follow(file: TFile, subpath = ""): void {
    this.host.endTool();
    this.trail.push(this.here());
    this.display(file, subpath);
  }

  toolbar(): void {
    const { bar, host, file, path } = this;
    bar.empty();
    this.trail.mount(bar, direction => this.travel(direction));
    this.el.setAttribute("aria-label", file.name);
    if (host.split) {
      const change = bar.createEl("button", { cls: "cdh-reader-title", attr: { "aria-label": `换一篇：${file.name}`, title: `换一篇：${path}` } });
      change.createSpan({ text: file.basename });
      setIcon(change.createSpan({ cls: "cdh-xs-svg" }), "chevron-down");
      change.addEventListener("click", () => host.pick(this));
    } else {
      host.setTitle(file.name);
      bar.createSpan({ cls: "cdh-muted-text", text: `MD · ${formatFileSize(file.stat.size)}` });
      if (this.comparable()) bar.createEl("button", { cls: "cdh-btn-secondary cdh-preview-compare", text: "对照",
        attr: { title: "选另一篇笔记一起读" } }).addEventListener("click", () => host.pick());
    }
    const company = host.plugin.engine.getCompanyForFile(path);
    if (company || (host.options.locate && host.plugin.engine.getNote(path))) {
      const label = company ? `在「${company.name}」图中定位` : "在关联图中定位笔记";
      const graph = iconButton(bar, "cdh-btn-secondary cdh-preview-graph", label, "network", () => {
        if (!this.live() || host.plugin.engine.getCompanyForFile(path)?.key !== company?.key) {
          new Notice("项目归属已变化，请重新打开预览。");
          return;
        }
        host.close();
        if (host.options.locate) host.options.locate(company?.key, path);
        else if (company) host.plugin.showRelationships(company.key, path);
      });
      graph.createSpan({ text: "图中定位" });
    }
    host.originalButton(bar, file, path);
    if (host.split) iconButton(bar, "cdh-ghost-btn cdh-reader-remove", `收起这一栏：${file.name}`, "x", () => host.collapse(this));
    else iconButton(bar, "cdh-ghost-btn cdh-preview-close", "关闭预览", "x", () => host.close()).createSpan({ text: "关闭" });
  }

  display(file: TFile, subpath = "", at?: ScrollPlace): void {
    const { host, status } = this;
    this.file = file;
    this.path = file.path;
    const modified = this.modified = file.stat.mtime;
    this.body?.remove();
    this.body = undefined;
    this.pending = undefined;
    this.toolbar();
    this.loading = true;
    host.updateTools();
    status.removeClass("is-instruction");
    if (!file.stat.size || file.stat.size > textLimit) {
      status.setText(!file.stat.size ? "文件为空或尚未下载，请检查本机同步状态。" : `笔记超过预览上限（${formatFileSize(textLimit)}），请打开原件。`);
      this.loading = false;
      host.updateTools();
      return;
    }
    status.setText("正在读取本机文件…");
    const body = this.body = this.el.createDiv({ cls: "cdh-preview-body", attr: { tabindex: "0", role: "region", "aria-label": file.name } });
    readTextPreview(host.app, file).then(text => {
      if (this.body !== body || !body.isConnected) return;
      if (!this.live() || modified !== file.stat.mtime) {
        status.setText("笔记已变化，请重新打开预览。");
        return;
      }
      const meta = getFrontMatterInfo(text);
      const start = meta.exists ? meta.contentStart : 0;
      if (start) {
        const details = body.createEl("details", { cls: "cdh-reader-fields" });
        details.createEl("summary", { text: "笔记属性" });
        details.createEl("pre", { text: text.slice(0, start) });
        details.open = !!at?.properties;
      }
      const pre = body.createEl("pre", { cls: "cdh-preview-markdown" });
      const offset = subpath ? previewAnchor(host.app, file, subpath) : undefined;
      const anchor = paintPreview(host.plugin, pre, file, text, (target, section, alongside) => {
        if (this.body !== body) return;
        if (alongside && this.comparable()) host.beside(this, target, section);
        else this.follow(target, section);
      }, start, text.length, offset);
      if (subpath && !anchor) status.setText("未找到该段落，已显示笔记开头。");
      else {
        status.addClass("is-instruction");
        status.setText(pre.querySelector(".cdh-preview-link") ? (mobile ? "点内链继续阅读，点「对照」同时看两篇。" :
          "点击内链继续阅读，Shift + 点击在另一栏打开。") : "纯文本预览，不加载嵌入内容。");
      }
      if (anchor?.classList.contains("cdh-note-heading-line")) anchor.classList.add("is-section-target");
      this.pending = { anchor, at };
      this.restore();
      if (!host.picking && host.active === this && (this.trail.peek(-1) || this.trail.peek(1))) this.focus();
    }, () => {
      if (this.body === body && body.isConnected) status.setText("无法读取这篇笔记，请确认已同步，或打开原件。");
    }).finally(() => {
      if (this.body === body) {
        this.loading = false;
        host.updateTools();
      }
    });
  }
}

class FilePreview extends Modal {
  private closed = false;
  private loading?: { destroy(): Promise<void> };
  private rendering?: { cancel(): void };
  private canvas?: HTMLCanvasElement;

  private deck!: HTMLElement;
  private panes: Reader[] = [];
  private picker?: HTMLElement;
  private stopEditing?: () => void;
  private commands?: HTMLElement;
  private stopSelection?: () => void;
  private readonly work: CdhDealHubPlugin["work"];
  private stopScene?: () => void;
  private tool?: { kind: "find" | "outline"; close: (cancel: boolean) => void };
  active?: Reader;

  constructor(readonly plugin: CdhDealHubPlugin, private path: string, private openOriginal: (path: string, newTab: boolean) => void,
    readonly options: PreviewOptions) { super(plugin.app); this.work = plugin.work; }

  get split(): boolean { return this.panes.length === 2; }
  get picking(): boolean { return !!this.picker; }

  onOpen(): void {
    this.modalEl.addClass("cdh-preview-modal");
    const root = this.contentEl;
    root.addClass("cdh-intake-modal", "cdh-file-preview");
    const file = this.app.vault.getFileByPath(this.path);
    if (file?.extension.toLowerCase() !== "md") { this.media(file); return; }
    historyKeys(root, direction => { if (!this.picking) this.active?.travel(direction); });
    this.modalEl.addClass("is-reading-note");
    this.commands = this.titleEl.parentElement!.createDiv({ cls: "cdh-intake-modal cdh-reader-commands" });
    this.controls();
    root.ownerDocument.defaultView!.addEventListener("keydown", this.shortcut, true);
    this.deck = root.createDiv({ cls: "cdh-reader-grid" });
    this.stopScene = watchScene(this.plugin, this.modalEl, () => this.scene());
    const { compare, resume } = this.options;
    const reader = this.add(file, this.options.subpath, resume?.articles[0]);
    if (compare === true) this.pick();
    else if (compare) this.beside(reader, compare, this.options.compareSubpath, resume?.articles[1]);
    if (resume) this.active = this.panes[resume.active] ?? reader;
  }

  private scene(): WorkScene | undefined {
    if (this.closed || this.work !== this.plugin.work || this.picking || !this.active || this.panes.some(pane => pane.loading)) return;
    const articles: ReadingPlace[] = [];
    for (const pane of this.panes) {
      const place = pane.place();
      if (!place) return;
      articles.push(place);
    }
    return { kind: "reader", articles, active: this.panes.indexOf(this.active) };
  }

  private navigate(): void {
    this.endTool();
    const scene = this.scene();
    if (!scene || !this.active) { new Notice("请等笔记加载完成，或确认原件仍在当前库。"); return; }
    new HubNavigator(this.plugin, { file: this.active.file, scene, leave: () => {
      this.close();
      this.options.closeParent?.();
    } }).open();
  }

  close(): void {
    if (!this.closed && this.panes.length) {
      this.endTool(true);
      rememberScene(this.plugin, this.scene());
    }
    super.close();
  }
  private controls(): void {
    const head = this.commands!;
    head.empty();
    head.classList.toggle("cdh-compare-title", this.split);
    const outline = iconButton(head, "cdh-ghost-btn cdh-open-outline", "章节目录", "list-tree", () => this.openTool("outline"));
    outline.createSpan({ text: "目录" });
    const find = iconButton(head, "cdh-ghost-btn cdh-open-find", "查找正文 · Ctrl / ⌘ + F", "search", () => this.openTool("find"));
    find.createSpan({ text: "查找" });
    this.stopSelection?.();
    const more = head.createEl("button", { cls: "cdh-ghost-btn cdh-reader-scenes", attr: {
      title: "导航与工作现场 · 选中文字可转行动", "aria-label": "导航与工作现场", "aria-haspopup": "dialog" } });
    setIcon(more.createSpan({ cls: "cdh-scene-symbol" }), "compass");
    more.createSpan({ cls: "cdh-scene-word", text: "现场" });
    more.createSpan({ cls: "cdh-selection-word", text: "转行动" });
    this.stopSelection = selectionButton(this.plugin, this.contentEl, more, () => this.navigate());
    this.updateTools();
    if (!this.split) return;
    const swap = iconButton(head, "cdh-ghost-btn cdh-compare-swap", "交换两栏", "arrow-right-left", () => {
      if (!this.split || this.picking) return;
      this.endTool();
      // Moving a mounted scrollport resets its offset in Chromium and WebKit.
      this.panes.reverse();
      const first = this.panes[0], at = first.position();
      this.deck.prepend(first.el);
      first.restore(at);
    });
    swap.createSpan({ text: "交换" });
    head.createEl("button", { cls: "cdh-ghost-btn cdh-preview-close", text: "关闭" }).addEventListener("click", () => this.close());
  }

  updateTools(): void {
    if (!this.commands || this.closed) return;
    const ready = !this.panes.some(p => p.loading) && this.panes.some(p => p.article);
    for (const name of ["outline", "find"]) {
      const button = this.commands.querySelector<HTMLButtonElement>(`.cdh-open-${name}`)!;
      button.disabled = !ready;
      button.setAttribute("aria-expanded", String(this.tool?.kind === name));
    }
  }

  private shortcut = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || this.picking || this.closed) return;
    const find = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
    if (!find && !(this.tool && e.key === "Escape")) return;
    const doc = this.modalEl.ownerDocument;
    const dialogs = doc.querySelectorAll(".modal");
    if (dialogs.item(dialogs.length - 1) !== this.modalEl || doc.querySelector(".menu")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!find) this.endTool(true, true);
    else if (this.tool?.kind === "find") {
      const input = this.contentEl.querySelector<HTMLInputElement>(".cdh-read-query")!;
      input.focus(); input.select();
    } else this.openTool("find");
  };

  private openTool(kind: "outline" | "find"): void {
    if (this.picking || this.panes.some(pane => pane.loading)) return;
    if (this.tool?.kind === kind) { this.endTool(false, true); return; }
    this.endTool();
    const panes = this.panes.filter(pane => pane.article);
    if (!panes.length) return;
    const bodies = panes.map(pane => pane.body!);
    const original = this.active;
    const positions = panes.map(pane => pane.here());
    const panel = this.contentEl.createDiv({ cls: `cdh-read-${kind}` });
    let release: ((keep: boolean) => void) | undefined;
    const finish = (cancel: boolean) => {
      this.stopEditing?.();
      this.stopEditing = undefined;
      panel.remove();
      this.modalEl.removeClass("is-reading-outline", "is-reading-find");
      release?.(!this.closed && !cancel);
      if (this.closed) return;
      if (cancel) this.active = original;
      panes.forEach((pane, i) => {
        if (cancel || kind === "outline") pane.restore(positions[i]);
        else pane.remember(positions[i]);
      });
    };
    this.tool = { kind, close: finish };
    this.updateTools();
    if (kind === "outline") {
      showContents(panel, bodies, targets => {
        this.endTool();
        for (const { column, heading } of targets) panes[column].jump(heading);
        this.active = panes[targets[0].column];
        this.active.focus();
      });
      this.contentEl.prepend(panel);
      this.modalEl.addClass("is-reading-outline");
      const lists = panel.querySelectorAll<HTMLElement>(".cdh-outline-column");
      lists.forEach((item, i) => {
        const button = item.querySelector<HTMLElement>("[aria-current]") ?? item.querySelector<HTMLElement>(".cdh-outline-jump") ?? item.querySelector<HTMLElement>(".cdh-outline-top")!;
        if (panes[i] === original) button.focus({ preventScroll: true });
        const list = item.querySelector<HTMLElement>(".cdh-outline-list");
        if (list && list.contains(button)) list.scrollTop = button.getBoundingClientRect().top - list.getBoundingClientRect().top - 36;
      });
    } else {
      const selection = panel.ownerDocument.getSelection();
      const term = selection && !selection.isCollapsed && panes.some(p => p.article?.contains(selection.anchorNode) &&
        p.article.contains(selection.focusNode)) ? selection.toString().trim().slice(0, 120) : "";
      this.modalEl.addClass("is-reading-find");
      this.contentEl.prepend(panel);
      this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
      release = showFind(panel, bodies, column => { this.active = panes[column]; }, () => this.endTool(false, true), term);
    }
  }

  endTool(cancel = false, focus = false): void {
    if (!this.tool) return;
    this.tool.close(cancel);
    this.tool = undefined;
    this.updateTools();
    if (focus) this.active?.focus();
  }

  private add(file: TFile, subpath?: string, resume?: ReadingPlace): Reader {
    const reader = this.active = new Reader(this, this.deck, file);
    this.panes.push(reader);
    reader.display(file, subpath, resume);
    return reader;
  }

  onHistoryBack(): void {
    if (this.picking) this.endPick();
    else if (this.tool) this.endTool(true, true);
    else if (this.active?.trail.peek(-1)) this.active.travel(-1);
    else if (this.split) this.collapse(this.panes[1]);
    else this.close();
  }

  onHistoryForward(): void { if (!this.picking && !this.tool) this.active?.travel(1); }

  beside(base: Reader, file: TFile, subpath = "", resume?: ReadingPlace): void {
    this.endTool();
    if (!base.comparable() || linkedFile(this.plugin, file, "") !== file) {
      new Notice("笔记已变化，请重新选择。");
      return;
    }
    if (!file.stat.size || file.stat.size > textLimit) {
      new Notice(!file.stat.size ? "请先下载这篇笔记。" : "这篇笔记超过对照上限，请打开原件。");
      return;
    }
    const other = this.panes.find(pane => pane !== base);
    if (other) {
      this.active = other;
      other.follow(file, subpath);
      return;
    }
    const at = base.position();
    this.modalEl.addClass("is-comparing");
    this.setTitle("笔记对照");
    this.add(file, subpath, resume);
    this.controls();
    base.toolbar();
    base.restore(at);
  }

  collapse(remove: Reader): void {
    this.endTool();
    if (!this.split) return;
    const keep = this.panes.find(pane => pane !== remove)!;
    const at = keep.position();
    remove.el.remove();
    this.panes = [keep];
    this.active = keep;
    this.modalEl.removeClass("is-comparing");
    this.controls();
    keep.toolbar();
    keep.restore(at);
    keep.focus();
  }

  /** The picker replaces the surface, not either reader. Nothing beyond
   * indexed paths and cached links is requested until the choice is made. */
  pick(replacing?: Reader): void {
    this.endTool();
    if (this.picking) return;
    const base = this.panes.find(pane => pane !== replacing)!;
    if (!base.comparable()) { new Notice("当前笔记已变化，请重新打开预览。"); return; }
    this.deck.hidden = true;
    this.modalEl.addClass("is-choosing-note");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const picker = this.picker = this.contentEl.createDiv({ cls: "cdh-compare-picker" });
    const bar = picker.createDiv({ cls: "cdh-compare-search" });
    const input = bar.createEl("input", { cls: "cdh-text-input", type: "search", placeholder: "搜索标题、项目或路径",
      attr: { "aria-label": "选择对照笔记", maxlength: "120", autocapitalize: "off", enterkeyhint: "search" } });
    const cancel = bar.createEl("button", { cls: "cdh-ghost-btn cdh-compare-cancel", text: "取消" });
    cancel.addEventListener("click", () => this.endPick());
    const hint = picker.createDiv({ cls: "cdh-compare-hint", attr: { role: "status" } });
    const list = picker.createDiv({ cls: "cdh-compare-results" });
    const notes = this.plugin.engine.getAllNotes();
    let lastQuery: string | undefined;
    const previous = base.trail.peek(-1);
    const recent = previous && previous.file.deref() === this.app.vault.getFileByPath(previous.path) ? previous.path : undefined;
    const draw = () => {
      if (lastQuery === input.value) return;
      lastQuery = input.value;
      const choices = comparisonChoices(this.plugin, notes, base.file.path, replacing?.file.path, recent, input.value);
      list.empty();
      list.scrollTop = 0;
      hint.setText(choices.length ? `与「${base.file.basename}」对照` : input.value.trim() ?
        "没有匹配的笔记，试试文件名或路径。" : "没有其他可对照的笔记。请确认文件已同步且在预览上限内。");
      for (const { file, note, reason } of choices) {
        const row = list.createEl("button", { cls: "cdh-compare-option", attr: { title: note.path } });
        row.createSpan({ cls: "cdh-option-name", text: note.title });
        if (reason) row.createSpan({ cls: "cdh-option-reason", text: reason });
        row.createSpan({ cls: "cdh-option-path", text: note.path });
        row.addEventListener("click", () => {
          if (!row.isConnected || this.picker !== picker) return;
          if (currentFile(this.plugin, note) !== file || !base.comparable()) {
            hint.setText("笔记已变化，请重新选择或返回后刷新。");
            row.disabled = true;
            return;
          }
          this.endPick(false);
          this.beside(base, file);
        });
      }
    };
    navigateChoices(input, list);
    input.addEventListener("input", event => { if (!(event as InputEvent).isComposing) draw(); });
    input.addEventListener("compositionend", draw);
    // Let the first tap reach a result before the native keyboard resizes the sheet.
    list.addEventListener("mousedown", event => { if (event.button === 0 && input === input.ownerDocument.activeElement) event.preventDefault(); });
    this.modalEl.ownerDocument.defaultView!.addEventListener("keydown", this.cancelPick, true);
    draw();
    if (!mobile) input.focus({ preventScroll: true });
  }

  private cancelPick = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    this.endPick();
  };

  private endPick(focus = true): void {
    if (!this.picker) return;
    this.modalEl.ownerDocument.defaultView!.removeEventListener("keydown", this.cancelPick, true);
    this.stopEditing?.();
    this.stopEditing = undefined;
    this.picker.remove();
    this.picker = undefined;
    this.modalEl.removeClass("is-choosing-note");
    this.deck.hidden = false;
    if (this.closed) return;
    for (const pane of this.panes) pane.restore();
    if (focus) this.active?.focus();
  }

  originalButton(bar: HTMLElement, file: TFile | null, path: string): void {
    const button = bar.createEl("button", { cls: "cdh-btn-primary cdh-preview-original", attr: { "aria-label": "打开原件", title: "打开原件" } });
    setIcon(button, "arrow-up-right");
    button.createSpan({ text: "打开原件" });
    button.disabled = !file;
    button.addEventListener("click", event => {
      if (!file || this.closed || this.app.vault.getFileByPath(path) !== file) { new Notice("原文件已变化，请重新打开预览。"); return; }
      this.close();
      this.openOriginal(path, event.metaKey || event.ctrlKey);
    });
  }

  private media(file: TFile | null): void {
    const root = this.contentEl;
    this.setTitle(file ? file.name : "文件预览");
    const bar = root.createDiv({ cls: "cdh-preview-bar" });
    const info = bar.createSpan({ cls: "cdh-muted-text" });
    this.originalButton(bar, file, this.path);
    bar.createEl("button", { cls: "cdh-btn-secondary cdh-preview-close", text: "关闭" }).addEventListener("click", () => this.close());
    const status = root.createDiv({ cls: "cdh-preview-status", attr: { role: "status" } });
    if (!file) {
      status.setText("未找到文件，请检查是否已移动或尚未同步到本机。");
      return;
    }
    const ext = file.extension.toLowerCase();
    const size = file.stat.size;
    info.setText(`${ext.toUpperCase()} · ${formatFileSize(size)}`);
    if (!canPreview(file.path)) {
      status.setText("此格式不支持预览，请打开原件。");
      return;
    }
    if (!size) {
      status.setText("文件为空或尚未下载，请检查本机同步状态。");
      return;
    }
    const limit = 1024 * 1024 * (ext === "pdf" ? (mobile ? 16 : 40) : (mobile ? 8 : 16));
    if (size > limit) {
      status.setText(`文件超过本机预览上限（${formatFileSize(limit)}），请打开原件。`);
      return;
    }
    status.setText("正在读取本机文件…");
    const body = root.createDiv({ cls: "cdh-preview-body", attr: { tabindex: "0", role: "region", "aria-label": "文件内容" } });
    this.loadBinary(file, ext, limit, status, body).catch(() => {
      if (this.closed) return;
      this.release();
      body.empty();
      status.setText("无法预览，请确认文件已同步、未加密且格式正确，或打开原件。");
    });
  }

  private async loadBinary(file: TFile, ext: string, limit: number, status: HTMLElement, body: HTMLElement): Promise<void> {
    const data = await this.app.vault.readBinary(file);
    if (this.closed) return;
    if (data.byteLength > limit) {
      status.setText("文件已变大，请打开原件。");
      return;
    }
    if (ext === "pdf") return this.pdf(data, status, body);
    const dimensions = imageDimensions(data);
    if (!dimensions || !dimensions[0] || !dimensions[1]) {
      status.setText("无法识别图片格式，请打开原件。");
      return;
    }
    if (dimensions[0] * dimensions[1] > maxImagePixels) {
      status.setText("图片分辨率超过本机预览上限，请打开原件。");
      return;
    }
    // Decode only a still frame; do not keep an animated image or a blob URL alive.
    const bitmap = await createImageBitmap(new Blob([data]));
    try {
      if (this.closed) return;
      const scale = Math.min(1, canvasScale(bitmap.width, bitmap.height));
      const canvas = this.canvas = body.createEl("canvas", { cls: "cdh-preview-image", attr: { role: "img", "aria-label": file.name } });
      canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
      canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      status.setText(`${bitmap.width} × ${bitmap.height} · 静态预览`);
    } finally {
      bitmap.close();
    }
  }

  private async pdf(data: ArrayBuffer, status: HTMLElement, body: HTMLElement): Promise<void> {
    status.setText("正在加载 PDF…");
    const pdfjs = await loadPdfJs();
    if (this.closed) return;
    const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, enableXfa: false,
      useWorkerFetch: false, maxImageSize: maxImagePixels, canvasMaxAreaInBytes: maxCanvasPixels * 4 });
    this.loading = task;
    const doc = await task.promise;
    if (this.closed) return;
    const pages = body.createDiv({ cls: "cdh-preview-pages", attr: { role: "group", "aria-label": "PDF 翻页" } });
    const back = pages.createEl("button", { text: "上一页", cls: "cdh-btn-secondary" });
    const count = pages.createSpan({ attr: { "aria-live": "polite" } });
    const next = pages.createEl("button", { text: "下一页", cls: "cdh-btn-secondary" });
    const canvas = this.canvas = body.createEl("canvas", { cls: "cdh-preview-pdf", attr: { role: "img" } });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    let current = 1;
    const show = async (number: number) => {
      back.disabled = next.disabled = true;
      canvas.hidden = true;
      body.scrollTop = 0;
      current = number;
      count.setText(`${number} / ${doc.numPages}`);
      status.setText(`正在读取第 ${number} 页…`);
      try {
        const page = await doc.getPage(number);
        if (this.closed) return;
        try {
          const { width, height } = page.getViewport({ scale: 1 });
          const scale = Math.min((mobile ? 1050 : 1600) / width, canvasScale(width, height));
          if (!Number.isFinite(scale) || scale <= 0 || !(height > 0)) throw new Error("Invalid PDF page size");
          const viewport = page.getViewport({ scale });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const render = page.render({ canvasContext: context, viewport });
          this.rendering = render;
          await render.promise;
          if (this.closed) return;
          canvas.setAttribute("aria-label", `PDF 第 ${number} 页，共 ${doc.numPages} 页`);
          canvas.hidden = false;
          status.setText("单页预览，超大图片可能省略。请以原件为准。");
        } finally {
          this.rendering = undefined;
          page.cleanup();
        }
      } catch {
        if (!this.closed) status.setText(`无法显示第 ${number} 页，请翻页或打开原件。`);
      } finally {
        if (!this.closed) {
          back.disabled = number <= 1;
          next.disabled = number >= doc.numPages;
        }
      }
    };
    back.addEventListener("click", () => void show(current - 1));
    next.addEventListener("click", () => void show(current + 1));
    await show(1);
  }

  private release(): void {
    this.rendering?.cancel();
    this.rendering = undefined;
    if (this.canvas) {
      this.canvas.width = this.canvas.height = 0;
      this.canvas = undefined;
    }
    void this.loading?.destroy().catch(() => console.warn("PDF 预览未能正常关闭。"));
    this.loading = undefined;
  }

  onClose(): void {
    this.closed = true;
    this.stopSelection?.();
    this.stopScene?.();
    this.modalEl.ownerDocument.defaultView!.removeEventListener("keydown", this.shortcut, true);
    this.endTool();
    this.commands?.remove();
    this.endPick(false);
    this.active = undefined;
    this.panes.length = 0;
    this.deck?.empty();
    this.release();
    this.contentEl.empty();
  }
}

export function openFilePreview(plugin: CdhDealHubPlugin, path: string, open: (path: string, newTab: boolean) => void,
  options: PreviewOptions = {}): void {
  new FilePreview(plugin, path, open, options).open();
}
