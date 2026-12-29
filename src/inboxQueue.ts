import { parseLinktext, type App } from "obsidian";
import { hourMinute } from "./calendarDay";
import type { PendingInboxItem, VaultIndexEngine } from "./indexEngine";
import { availableMeetingNote, commonNames, MIRROR, sameTalk, talkDays } from "./minutesRules";
import { parseDate } from "./normalizer";
import { storeLocal } from "./runtime";
import type { NoteRecord } from "./types";
import { localDay } from "./ui";

const KEY = "cdh-deal-hub:inbox-dismissed:v1";
const TIDY = 2000; // from here on, entries of files that have left the queue are dropped
const SMALL = 1024;
const FILED = /\/_?(?:processed|done|已处理|已归档)\//i;
const FAILED = /\/_?failed\//i;
/** Text, a recording, or a document that is called like a record. A deck or a contract from the day of a meeting is material, not a second record of it. */
const RECORD = /\.(?:md|txt|m4a|webm|mp3|wav|ogg|opus|aac|flac|mp4)$|(?:纪要|会议|访谈|交流|要点|录音|转写|逐字稿|minutes|meeting|transcript).*\.(?:docx?|pdf|rtf)$/i;
const MATERIAL = /材料|议程|邀请|通知/;
/** Properties that say where a note comes from: source, source_file, recording and the like. */
const ORIGIN = /^(?:source|recording|audio|original|原件|来源|录音)/i;

/** Files that still need someone. A workflow moves finished originals into a processed
 * folder and leaves failures below it. The mail scan writes its reports next to them. */
export function inboxPending(path: string): boolean {
  if (!path.startsWith("1. Inbox/") && !path.startsWith("Recording/Audio/")) return false;
  const cut = path.lastIndexOf("/");
  if (path[cut + 1] === ".") return false;
  const folder = path.slice(0, cut + 1), filed = FILED.exec(folder);
  if (filed && !FAILED.test(folder.slice(filed.index + filed[0].length - 1))) return false;
  return !(folder === "1. Inbox/Outlook/" && /\.md$/i.test(path));
}

/** Why a note has nothing to file, or "" when it holds even one line of its own.
 * Size cannot tell: a quick memo can be shorter than an unfilled template. */
export function noBody(text: string): string {
  const body = text.replace(/^\ufeff/, "").replace(/^\s*---[ \t]*\r?\n(?:[\s\S]*?\n)?[ \t]*---[ \t]*(?:\r?\n|$)/, "")
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "");
  let template = false, failed = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    if (/^(?:undefined|null)$/.test(line)) failed = true;
    else if (/^#+\s.*\{[\p{L}\s]+\}/u.test(line) || /^\[待处理[:：][^\]]*\]$/.test(line)) template = true;
    else return "";
  }
  return failed ? "转写失败，没有正文" : template ? "模板没有填写" : "没有正文";
}

/** The whole path on its own: "1. Inbox/a.doc" is neither in "1. Inbox/a.docx" nor in "CDH Team/1. Inbox/a.doc". */
function names(text: string, path: string): boolean {
  for (let i = text.indexOf(path); i >= 0; i = text.indexOf(path, i + 1)) {
    if (!/[\p{L}\p{N}_./\\-]/u.test(text[i - 1] ?? "") && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(text.slice(i + path.length))) return true;
  }
  return false;
}

/** Notes of the talk that a waiting file is about, and the day of that talk. */
export interface Twin { day: string; notes: readonly NoteRecord[] }
export const twinLabel = ({ day, notes }: Twin) => `${day.slice(day.startsWith(localDay().slice(0, 5)) ? 5 : 0)} 已有《${notes[0].title}》${notes.length > 1 ? `等 ${notes.length} 篇` : ""}`;

/** Why a file lies where it is, or its folder. */
export const placeOf = ({ path, subfolder }: Pick<PendingInboxItem, "path" | "subfolder">) => FAILED.test(path) ? "自动处理失败" : subfolder;

interface Dismissed { mtime: number; size: number }
type Version = Pick<PendingInboxItem, "path" | "mtime" | "size">;
const versionOf = ({ path, mtime, size }: Version) => `${mtime}:${size}:${path}`;
export interface DismissBatch { items: Version[]; skipped: number }
/** Why there is nothing to file in this version of a file. */
export type NoBody = (item: Version) => string | undefined;

/** Which waiting files this device no longer wants to be shown. The files stay where they are. */
export class InboxQueue {
  private hidden: Record<string, Dismissed>;
  private source?: readonly PendingInboxItem[];
  private shown: readonly PendingInboxItem[] = [];
  private readonly given = new Map<string, number>();

  constructor(private app: App, private engine: Pick<VaultIndexEngine, "getPendingInboxItems" | "getAllNotes">) {
    this.hidden = Object.assign(Object.create(null), app.loadLocalStorage?.(KEY));
  }

  private isHidden({ path, mtime, size }: Version): boolean {
    const entry = this.hidden[path];
    return !!entry && entry.mtime === mtime && entry.size === size;
  }

  get pending(): readonly PendingInboxItem[] {
    const all = this.engine.getPendingInboxItems();
    if (all !== this.source) {
      this.source = all;
      this.shown = all.filter(item => !this.isHidden(item));
    }
    return this.shown;
  }

  get dismissed(): number { return this.engine.getPendingInboxItems().length - this.pending.length; }

  private save(next: Record<string, Dismissed>): void {
    if (!storeLocal(this.app, KEY, next)) throw new Error("收件箱状态未保存，请检查本机存储空间。没有改动任何一件。");
    this.hidden = next;
    this.source = undefined;
  }

  /** Those that are still waiting the way they were shown. */
  current(items: readonly Version[]): PendingInboxItem[] {
    const shown = new Set(items.map(versionOf));
    return this.pending.filter(item => shown.has(versionOf(item)));
  }

  /** Remembers that files went to the assistant. They keep waiting until they have been filed. */
  hand(items: readonly Version[], now = Date.now()): void { for (const item of items) this.given.set(versionOf(item), now); }
  handed(item: Version): string {
    const at = this.given.get(versionOf(item));
    if (at === undefined) return "";
    const day = localDay(new Date(at));
    return `${day === localDay() ? "" : `${day.slice(5)} `}${hourMinute(at)} 已交给助手`;
  }

  dismiss(items: readonly Version[]): DismissBatch {
    const done = this.current(items).map(({ path, mtime, size }) => ({ path, mtime, size }));
    if (done.length) {
      const next: Record<string, Dismissed> = Object.assign(Object.create(null), this.hidden);
      for (const { path, mtime, size } of done) next[path] = { mtime, size };
      if (Object.keys(next).length > TIDY) {
        const waiting = new Set(this.engine.getPendingInboxItems().map(item => item.path));
        for (const path in next) if (!waiting.has(path)) delete next[path];
      }
      this.save(next);
    }
    return { items: done, skipped: items.length - done.length };
  }

  private show(items: readonly Version[]): number {
    const back = items.filter(item => this.isHidden(item));
    if (!back.length) return 0;
    const next = Object.assign(Object.create(null), this.hidden);
    for (const { path } of back) delete next[path];
    this.save(next);
    return back.length;
  }

  /** Files that changed or left the queue since then no longer depend on this batch. */
  restore(batch: DismissBatch): number {
    const live = new Set(this.engine.getPendingInboxItems().map(versionOf));
    return this.show(batch.items.filter(item => live.has(versionOf(item))));
  }

  restoreAll(): number { return this.show(this.engine.getPendingInboxItems()); }

  movePath(from: string, to: string): void {
    const next: Record<string, Dismissed> = Object.create(null);
    let moved = false;
    for (const path in this.hidden) {
      const inside = path === from || path.startsWith(`${from}/`);
      if (inside) moved = true;
      next[inside ? to + path.slice(from.length) : path] = this.hidden[path];
    }
    if (!moved) return;
    try { this.save(next); }
    catch { this.hidden = next; this.source = undefined; } // still right for this session
  }

  /** Path and reason for waiting files that a filed note names as its source, by the whole path or with a link. */
  filed(): Map<string, string> {
    const { pending, app: { metadataCache } } = this, found = new Map<string, string>();
    if (!pending.length) return found;
    for (const note of this.engine.getAllNotes()) {
      // A mirrored note means the files in the team's own inbox.
      const cache = availableMeetingNote(note) && !note.path.startsWith(MIRROR) ? metadataCache.getCache(note.path) : null;
      if (!cache?.frontmatter) continue;
      const linked = new Set(cache.frontmatterLinks?.filter(({ key }) => ORIGIN.test(key)).map(({ link }) => metadataCache.getFirstLinkpathDest(parseLinktext(link).path, note.path)?.path));
      const text = Object.entries(cache.frontmatter).filter(([key]) => ORIGIN.test(key)).map(([, value]) => value).join("\n");
      if (!text) continue;
      for (const { path, mtime } of pending) {
        // What came in after the note has only taken the place of the file it means.
        if (mtime <= note.mtime && !found.has(path) && (linked.has(path) || names(text, path))) found.set(path, `《${note.title}》已注明来源`);
      }
    }
    return found;
  }

  /** Waiting files whose talk already has notes here, by the day and the name they carry. The file can still hold more than those notes. */
  twins(): Map<string, Twin> {
    const { pending, app: { metadataCache } } = this, found = new Map<string, Twin>();
    if (!pending.length) return found;
    const notes = this.engine.getAllNotes(), common = commonNames(() => notes), days = new Map<string, NoteRecord[]>();
    for (const note of notes) for (const day of talkDays(note)) (days.get(day) ?? days.set(day, []).get(day)!).push(note);
    for (const { path, name, mtime } of pending) {
      if (!RECORD.test(name) || MATERIAL.test(name)) continue;
      const title = name.replace(/\.[^.]+$/, ""), said = parseDate(undefined, title, mtime).date || parseDate(metadataCache.getCache(path)?.frontmatter, "", mtime).date;
      const day = said || localDay(new Date(mtime)), same = sameTalk(title, day, days.get(day) ?? [], common);
      if (same.length) found.set(path, { day, notes: same });
    }
    return found;
  }

  /** Opens only small text files, so nothing large is fetched from the cloud. */
  async empties(): Promise<NoBody> {
    const found = new Map<string, string>();
    for (const item of this.pending) {
      const { path, ext, size } = item;
      if (size > SMALL || (ext !== "md" && ext !== "txt")) continue;
      const file = this.app.vault.getFileByPath(path);
      if (!file) continue;
      try {
        const reason = noBody(await this.app.vault.cachedRead(file));
        if (reason) found.set(versionOf(item), reason);
      } catch { /* unreadable is not the same as empty */ }
    }
    return item => found.get(versionOf(item));
  }
}
