import { Notice, parseLinktext, resolveSubpath, type App, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { isNoteTemplate } from "./noteTemplates";
import { shouldIgnorePath } from "./normalizer";

type Library = Pick<CdhDealHubPlugin, "app" | "engine">;

export function linkedFile({ app, engine }: Library, source: TFile, path: string): TFile | undefined {
  // Never pass URLs, protocols or rooted filesystem paths to a host opener.
  if (/^(?:[a-z][\w+.-]*:|[/\\])/i.test(path.trim())) return;
  const dest = path ? app.metadataCache.getFirstLinkpathDest(path, source.path) : source;
  if (!dest || dest.extension.toLowerCase() !== "md" || shouldIgnorePath(dest.path) || isNoteTemplate(app, dest.path)) return;
  const note = engine.getNote(dest.path);
  if (note && !note.isIndexOrUtility && app.vault.getFileByPath(dest.path) === dest) return dest;
}

/** Use cache offsets against exactly the bytes displayed. A stale cache,
 * an embed or an unresolved reference stays literal and never creates a note. */
export function* previewLinks(library: Library, file: TFile, raw: string, start = 0, end = raw.length) {
  const links = library.app.metadataCache.getFileCache(file)?.links;
  if (!links?.length) return;
  let cursor = start, count = 0;
  for (const item of links) {
    const from = item.position.start.offset, to = item.position.end.offset;
    if (from < cursor || from >= to || to > end || raw[from - 1] === "!" || !item.link ||
        to - from !== item.original.length || !raw.startsWith(item.original, from)) continue;
    const { path, subpath } = parseLinktext(item.link);
    const target = linkedFile(library, file, path);
    if (!target) continue;
    yield { from, to, path, subpath, target, label: item.displayText || item.link };
    cursor = to;
    if (++count >= 512) return;
  }
}

export function previewAnchor(app: App, file: TFile, subpath: string): number | undefined {
  const cache = app.metadataCache.getFileCache(file);
  return cache && subpath ? resolveSubpath(cache, subpath)?.start.offset : undefined;
}

/** Append inert text and native keyboard-accessible link controls only.
 * Offsets remain relative to the original file even for a cropped desk sample. */
export function paintPreview(library: Library, pre: HTMLElement, file: TFile, raw: string,
  follow: (target: TFile, subpath: string, alongside: boolean) => void, start = 0, end = raw.length, anchor?: number): HTMLElement | undefined {
  const { app } = library;
  const sourcePath = file.path, modified = file.stat.mtime;
  const fragment = pre.ownerDocument.createDocumentFragment();
  let marker: HTMLElement | undefined, cursor = start;
  const textUntil = (stop: number) => {
    if (anchor !== undefined && !marker && anchor >= cursor && anchor <= stop) {
      fragment.append(raw.slice(cursor, anchor));
      marker = pre.ownerDocument.createElement("span");
      marker.className = "cdh-preview-anchor";
      fragment.append(marker);
      cursor = anchor;
    }
    if (stop > cursor) fragment.append(raw.slice(cursor, stop));
  };
  for (const link of previewLinks(library, file, raw, start, end)) {
    textUntil(link.from);
    const el = pre.ownerDocument.createElement("a");
    el.className = "cdh-preview-link";
    el.tabIndex = 0;
    el.setAttribute("role", "link");
    // Preserve what the author chose to display, never parse it as markup.
    el.textContent = link.label;
    const path = link.target.path;
    el.title = `${path}${link.subpath}`;
    el.setAttribute("aria-label", `预览：${link.label}`);
    const activate = (alongside: boolean) => {
      if (!pre.isConnected) return;
      if (file.stat.mtime !== modified || app.vault.getFileByPath(sourcePath) !== file || link.target.path !== path ||
          linkedFile(library, file, link.path) !== link.target) {
        new Notice("笔记或链接已变化，请重新打开预览。");
        return;
      }
      follow(link.target, link.subpath, alongside);
    };
    el.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      if (pre.ownerDocument.getSelection()?.isCollapsed !== false) activate(event.shiftKey);
    });
    el.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing || event.repeat) return;
      event.preventDefault(); event.stopPropagation(); activate(event.shiftKey);
    });
    fragment.append(el);
    cursor = link.to;
  }
  textUntil(end);
  pre.replaceChildren(fragment);
  return marker;
}
