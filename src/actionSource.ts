import { MarkdownView, Notice, type App, type Editor, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { VaultMode } from "./types";
import type { ActionSource, FollowUp } from "./workflow";
import { capturePassage, isPassage, resolvePassage, type Passage } from "./passage";
import { linkedFile, selectedSource } from "./previewLinks";
import { isNoteTemplate } from "./noteTemplates";
import { shouldIgnorePath } from "./normalizer";
import { textLimit } from "./reading";

interface Location {
  id: string;
  key: string;
  origin: string;
  mtime: number;
  path: string | null;
  passage?: Passage;
}

function allowed(app: App, path: string): boolean {
  return !!path && !/[\\:\x00-\x1f]/.test(path) && /\.md$/i.test(path) && !shouldIgnorePath(path) &&
    !path.split("/").some(part => !part || part.startsWith(".")) && !isNoteTemplate(app, path);
}

/** The synchronized follow-up schema stays unchanged. The lookup contains
 * numeric text identity only; movement never edits an action or its source. */
export class ActionLocations {
  private store: string;
  private records = new Map<string, Location>();
  private unavailable = false;

  constructor(private app: App, mode: VaultMode) {
    this.store = `cdh-deal-hub:action-locations:${mode}:v1`;
    let raw: unknown;
    try { raw = app.loadLocalStorage?.(this.store); }
    catch { this.unavailable = true; }
    if (Array.isArray(raw)) for (const item of raw) {
      if (!item || typeof item.key !== "string" || typeof item.id !== "string" || typeof item.origin !== "string" ||
          !Number.isFinite(item.mtime) || (item.path !== null && (typeof item.path !== "string" || !allowed(app, item.path))) ||
          (item.passage !== undefined && !isPassage(item.passage))) continue;
      const { id, key, origin, path, mtime, passage } = item;
      this.records.set(id, { id, key, origin, path, mtime, passage });
    }
  }

  get(key: string, action: FollowUp): Location | undefined {
    const source = action.source, item = this.records.get(action.id);
    return source && item && item.key === key && item.origin === source.path && item.mtime === source.mtime ? item : undefined;
  }

  private write(): void {
    try {
      if (this.unavailable) throw new Error("storage");
      this.app.saveLocalStorage(this.store, Array.from(this.records.values()));
    }
    catch { new Notice("行动已保留，但本机未能保存来源位置。请检查存储空间。"); }
  }

  track(key: string, id: string, source: ActionSource, passage?: Passage): void {
    this.records.set(id, { key, id, origin: source.path, path: source.path, mtime: source.mtime, passage });
    this.write();
  }

  remove(key: string, id: string): void {
    if (this.records.get(id)?.key !== key) return;
    this.records.delete(id);
    this.write();
  }

  /** For a note that goes now: it is no source any more. The result makes it one again in the place where it turns up. */
  release(path: string): (to: string) => void {
    const items = Array.from(this.records.values()).filter(item => item.path === path);
    this.movePath(path);
    return to => {
      if (!items.length || !allowed(this.app, to)) return;
      for (const item of items) item.path = to;
      this.write();
    };
  }

  movePath(from: string, to?: string): void {
    if (!from || from === to) return;
    let changed = false;
    for (const item of this.records.values()) {
      if (!item.path || (item.path !== from && !item.path.startsWith(`${from}/`))) continue;
      const next = to && to + item.path.slice(from.length);
      item.path = next && allowed(this.app, next) ? next : null;
      changed = true;
    }
    if (changed) this.write();
  }
}

export interface CapturedAction {
  file: TFile;
  source: ActionSource;
  text: string;
  truncated: boolean;
  passage?: Passage;
}

function captured(plugin: CdhDealHubPlugin, file: TFile, text: string, raw: string, from: number, to: number): CapturedAction | undefined {
  if (!text.trim() || linkedFile(plugin, file, "") !== file) return;
  const note = plugin.engine.getNote(file.path)!;
  const visible = text.trim().replace(/\s+/g, " ");
  return { file, text: visible.slice(0, 300).replace(/[\ud800-\udbff]$/, ""), truncated: visible.length > 300,
    source: { path: file.path, label: note.title || file.basename, mtime: file.stat.mtime }, passage: capturePassage(raw, from, to) };
}

export function editorAction(plugin: CdhDealHubPlugin, editor: Editor, file: TFile): CapturedAction | undefined {
  const text = editor.getSelection();
  if (!text.trim()) return;
  const start = editor.getCursor("from"), end = editor.getCursor("to");
  return captured(plugin, file, text, file.stat.size <= textLimit ? editor.getValue() : "", editor.posToOffset(start), editor.posToOffset(end));
}

export async function previewAction(plugin: CdhDealHubPlugin, range: NonNullable<ReturnType<typeof selectedSource>>): Promise<CapturedAction | undefined> {
  const { file, path, mtime, text, from, to } = range;
  const current = () => file.path === path && file.stat.mtime === mtime && file.stat.size <= textLimit && linkedFile(plugin, file, "") === file;
  if (!current()) return;
  // The reader deliberately does not retain raw Markdown. Only a confirmed
  // click needs the source text to locate the selection across aliases.
  const raw = await plugin.app.vault.read(file);
  return current() ? captured(plugin, file, text, raw, from, to) : undefined;
}

export async function openActionSource(plugin: CdhDealHubPlugin, key: string, action: FollowUp,
  fallback: (path: string) => void): Promise<void> {
  const source = action.source;
  if (!source) return;
  const saved = plugin.work.locations.get(key, action);
  const path = saved ? saved.path : source.path;
  const file = path && plugin.app.vault.getFileByPath(path);
  if (!path || !file || plugin.isSyncFile(path) || (saved && linkedFile(plugin, file, "") !== file)) {
    new Notice("来源笔记已移除或尚未同步，无法定位。行动仍保留。");
    return;
  }
  const w = plugin.app.workspace;
  if (!saved?.passage) { fallback(path); return; }
  // Never navigate an unrelated or pinned file tab. An existing editor for
  // this exact TFile is the source of truth, including its unsaved changes.
  const existing = w.getLeavesOfType("markdown").find(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file &&
    leaf.view.getMode() === "source" && !leaf.getViewState().pinned);
  const leaf = existing ?? w.getLeaf("tab");
  try {
    if (existing) await w.revealLeaf(existing);
    else await leaf.openFile(file, { active: true, state: { mode: "source" } });
  } catch {
    if (!existing && leaf.getViewState().type === "empty") leaf.detach();
    new Notice("未能打开来源，请检查文件是否已同步。");
    return;
  }
  if (w.activeLeaf !== leaf || !(leaf.view instanceof MarkdownView) || leaf.view.file !== file ||
      plugin.app.vault.getFileByPath(path) !== file || leaf.view.getMode() !== "source") return;
  const editor = leaf.view.editor;
  const range = resolvePassage(editor.getValue(), saved.passage);
  if (!range) { new Notice("原段落已更改或有多处相同内容，仅打开来源笔记。"); return; }
  const from = editor.offsetToPos(range.from), to = editor.offsetToPos(range.to);
  editor.setSelection(from, to);
  editor.scrollIntoView({ from, to }, true);
  editor.focus();
}
