import { type App, Modal, TFile, loadPdfJs } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { mobile, PROJECT_IMAGES } from "./runtime";
import { formatFileSize } from "./ui";

const maxImagePixels = mobile ? 13_000_000 : 26_000_000;
const maxCanvasPixels = mobile ? 2_000_000 : 4_000_000;

const textLimit = mobile ? 512 * 1024 : 2 * 1024 * 1024;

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

class FilePreview extends Modal {
  private closed = false;
  private loading?: { destroy(): Promise<void> };
  private rendering?: { cancel(): void };
  private canvas?: HTMLCanvasElement;

  constructor(plugin: CdhDealHubPlugin, private path: string, private openOriginal: (path: string, newTab: boolean) => void) {
    super(plugin.app);
  }

  onOpen(): void {
    const root = this.contentEl;
    this.modalEl.addClass("cdh-preview-modal");
    root.addClass("cdh-intake-modal", "cdh-file-preview");
    const file = this.app.vault.getAbstractFileByPath(this.path);
    this.setTitle(file instanceof TFile ? file.name : "文件预览");
    const bar = root.createDiv({ cls: "cdh-preview-bar" });
    const info = bar.createSpan({ cls: "cdh-muted-text" });
    const original = bar.createEl("button", { cls: "cdh-btn-primary cdh-preview-original", text: "打开原件" });
    original.addEventListener("click", event => {
      this.close();
      this.openOriginal(this.path, event.metaKey || event.ctrlKey);
    });
    bar.createEl("button", { cls: "cdh-btn-secondary", text: "关闭" }).addEventListener("click", () => this.close());
    const status = root.createDiv({ cls: "cdh-preview-status", attr: { role: "status" } });
    if (!(file instanceof TFile)) {
      original.disabled = true;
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
    const limit = ext === "md" ? textLimit : 1024 * 1024 * (ext === "pdf" ? (mobile ? 16 : 40) : (mobile ? 8 : 16));
    if (size > limit) {
      status.setText(`文件超过本机预览上限（${formatFileSize(limit)}），请打开原件。`);
      return;
    }
    status.setText("正在读取本机文件…");
    const body = root.createDiv({ cls: "cdh-preview-body", attr: { tabindex: "0", role: "region", "aria-label": "文件内容" } });
    this.load(file, ext, limit, status, body).catch(() => {
      if (this.closed) return;
      this.release();
      body.empty();
      status.setText("无法预览，请确认文件已同步、未加密且格式正确，或打开原件。");
    });
  }

  private async load(file: TFile, ext: string, limit: number, status: HTMLElement, body: HTMLElement): Promise<void> {
    if (ext === "md") {
      const text = await readTextPreview(this.app, file);
      if (this.closed) return;
      // Never invoke the Markdown renderer, HTML parser, embeds or plugin postprocessors on untrusted text.
      body.createEl("pre", { cls: "cdh-preview-markdown", text });
      status.setText("纯文本预览，不加载嵌入内容。");
      return;
    }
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
    this.release();
    this.contentEl.empty();
  }
}

export function openFilePreview(plugin: CdhDealHubPlugin, path: string, open: (path: string, newTab: boolean) => void): void {
  new FilePreview(plugin, path, open).open();
}
