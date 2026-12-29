import type { App } from "obsidian";
import type { PendingInboxItem, VaultIndexEngine } from "./indexEngine";
import { storeLocal } from "./runtime";

const KEY = "cdh-deal-hub:inbox-dismissed:v1";
const TIDY = 2000; // from here on, entries of files that have left the queue are dropped
const SMALL = 1024;
const FILED = /\/_?(?:processed|done|已处理|已归档)\//i;
const FAILED = /\/_?failed\//i;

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

interface Dismissed { mtime: number; size: number }
type Version = Pick<PendingInboxItem, "path" | "mtime" | "size">;
export interface DismissBatch { items: Version[]; skipped: number }

/** Which waiting files this device no longer wants to be shown. The files stay where they are. */
export class InboxQueue {
  private hidden: Record<string, Dismissed>;
  private source?: readonly PendingInboxItem[];
  private shown: readonly PendingInboxItem[] = [];

  constructor(private app: App, private engine: Pick<VaultIndexEngine, "getPendingInboxItems">) {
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

  dismiss(items: readonly Version[]): DismissBatch {
    const current = new Map(this.pending.map(item => [item.path, item]));
    const done = items.filter(item => {
      const live = current.get(item.path);
      return live?.mtime === item.mtime && live.size === item.size;
    }).map(({ path, mtime, size }) => ({ path, mtime, size }));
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
    const live = new Set(this.engine.getPendingInboxItems().map(item => `${item.mtime}:${item.size}:${item.path}`));
    return this.show(batch.items.filter(item => live.has(`${item.mtime}:${item.size}:${item.path}`)));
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

  /** Path and reason. Opens only small text files, so nothing large is fetched from the cloud. */
  async empties(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const { path, ext, size } of this.pending) {
      if (size > SMALL || (ext !== "md" && ext !== "txt")) continue;
      const file = this.app.vault.getFileByPath(path);
      if (!file) continue;
      try {
        const reason = noBody(await this.app.vault.cachedRead(file));
        if (reason) found.set(path, reason);
      } catch { /* unreadable is not the same as empty */ }
    }
    return found;
  }
}
