import { Notice, parseLinktext, resolveSubpath, type App, type HeadingCache, type TFile } from "obsidian";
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

interface PreviewLink {
  from: number;
  to: number;
  path: string;
  subpath: string;
  target: TFile;
  label: string;
}

/** Use cache offsets against exactly the bytes displayed. A stale cache,
 * an embed or an unresolved reference stays literal and never creates a note. */
export function* previewLinks(library: Library, file: TFile, raw: string, start = 0, end = raw.length): Generator<PreviewLink> {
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

/** Coordinates stay in Markdown source space, including CRLF and properties.
 * Only format headings recognized by Obsidian and still matching this text. */
export function* previewHeadings(raw: string, headings: readonly HeadingCache[] | undefined, start = 0, end = raw.length) {
  if (!headings) return;
  let cursor = start;
  for (const { level, heading, position } of headings) {
    const from = position.start.offset;
    if (from < cursor || from >= end || (from && raw[from - 1] !== "\n") || !heading || level < 1 || level > 6) continue;
    const lineEnd = raw.indexOf("\n", from);
    let to = lineEnd < 0 ? raw.length : lineEnd;
    if (to > end || to - from > 1024) continue;
    const line = raw.slice(from, to).trimEnd();
    const prefix = /^ {0,3}(#{1,6})[ \t]+/.exec(line);
    let content = from, stop = from + line.length;
    if (prefix) {
      if (prefix[1].length !== level) continue;
      content += prefix[0].length;
      stop = content + line.slice(prefix[0].length).replace(/[ \t]+#+$/, "").length;
    } else {
      // Underlined (setext) headings are valid at levels one and two only.
      if (level > 2 || to >= end) continue;
      const next = raw.indexOf("\n", to + 1);
      const limit = next < 0 ? raw.length : next;
      if (limit > end || limit - to > 1024) continue;
      const rule = raw.slice(to + 1, limit).trim();
      if (!(level === 1 ? /^=+$/ : /^-+$/).test(rule)) continue;
      to = limit;
    }
    if (raw.slice(content, stop).trim() !== heading.trim()) continue;
    yield { from, content, stop, to, level };
    cursor = to;
  }
}

type Follow = (target: TFile, subpath: string, alongside: boolean) => void;

function linkControl(pre: HTMLElement, library: Library, file: TFile, sourcePath: string, modified: number,
  link: PreviewLink, follow: Follow): HTMLAnchorElement {
  const { app } = library;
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
  return el;
}

/** Map visible selections back to this exact paint. Inline aliases point at
 * their link token; we don't retain the Markdown string or rebuild innerHTML. */
const sourceRuns = new WeakMap<Node, { from: number; linkEnd?: number }>();
const paints = new WeakMap<HTMLElement, { file: TFile; mtime: number; path: string }>();

export function selectionArticle(root: HTMLElement): HTMLElement | undefined {
  const selected = root.ownerDocument.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return;
  const first = selected.anchorNode;
  const parent = first?.nodeType === Node.ELEMENT_NODE ? first as Element : first?.parentElement;
  const article = parent?.closest<HTMLElement>(".cdh-preview-markdown,.cdh-desk-body");
  if (article && root.contains(article) && article.contains(selected.focusNode) && paints.has(article)) return article;
}

export function selectedSource(root: HTMLElement) {
  const article = selectionArticle(root);
  if (!article) return;
  const range = article.ownerDocument.getSelection()!.getRangeAt(0);
  const paint = paints.get(article)!;
  const walker = article.ownerDocument.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  let node: Node | null, from: number | undefined, to = 0;
  while ((node = walker.nextNode())) {
    if (!range.intersectsNode(node)) continue;
    const start = range.startContainer === node ? range.startOffset : 0;
    const stop = range.endContainer === node ? range.endOffset : (node as Text).length;
    if (start === stop) continue;
    const part = sourceRuns.get(node);
    if (!part) return;
    from ??= part.linkEnd === undefined ? part.from + start : part.from;
    to = part.linkEnd ?? part.from + stop;
  }
  if (from === undefined || from >= to) return;
  const text = range.toString().trim();
  if (text) return { ...paint, from, to, text };
}
/** Append inert text and native keyboard-accessible link controls only.
 * Offsets remain relative to the original file even for a cropped desk sample. */
export function paintPreview(library: Library, pre: HTMLElement, file: TFile, raw: string,
  follow: Follow, start = 0, end = raw.length, anchor?: number): HTMLElement | undefined {
  const { app } = library;
  const sourcePath = file.path, modified = file.stat.mtime;
  paints.set(pre, { file, mtime: modified, path: sourcePath });
  const fragment = pre.ownerDocument.createDocumentFragment();
  const links = previewLinks(library, file, raw, start, end);
  let next = links.next();
  let marker: HTMLElement | undefined, cursor = start;
  const inSpan = (stop: number) => anchor !== undefined && !marker && anchor >= cursor && anchor < stop;
  const append = (parent: HTMLElement | DocumentFragment, stop: number) => {
    const copy = (to: number) => {
      if (to <= cursor) return;
      const node = pre.ownerDocument.createTextNode(raw.slice(cursor, to));
      sourceRuns.set(node, { from: cursor });
      parent.append(node);
      cursor = to;
    };
    const textUntil = (to: number) => {
      if (anchor !== undefined && inSpan(to)) {
        copy(anchor);
        marker = pre.ownerDocument.createElement("span");
        marker.className = "cdh-preview-anchor";
        parent.append(marker);
      }
      copy(to);
    };
    while (!next.done && next.value.from < stop) {
      const link = next.value;
      next = links.next();
      if (link.from < cursor || link.to > stop) continue;
      textUntil(link.from);
      const el = linkControl(pre, library, file, sourcePath, modified, link, follow);
      if (el.firstChild) sourceRuns.set(el.firstChild, { from: link.from, linkEnd: link.to });
      if (inSpan(link.to)) marker = el;
      parent.append(el);
      cursor = link.to;
    }
    textUntil(stop);
  };
  let headingCount = 0;
  for (const h of previewHeadings(raw, app.metadataCache.getFileCache(file)?.headings, start, end)) {
    if (headingCount++ === 256) { pre.dataset.outlineLimited = "true"; break; }
    append(fragment, h.from);
    const title = pre.ownerDocument.createElement("span");
    title.className = "cdh-note-heading-line";
    title.setAttribute("role", "heading");
    title.setAttribute("aria-level", String(h.level));
    if (inSpan(h.to)) marker = title;
    cursor = h.content;
    append(title, h.stop);
    fragment.append(title);
    cursor = h.to;
  }
  append(fragment, end);
  pre.replaceChildren(fragment);
  return marker;
}
