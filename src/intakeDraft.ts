import type { App } from "obsidian";
import type { IntakePrefill } from "./IntakeModal";
import { uniqueId } from "./runtime";
import type { VaultMode } from "./types";
import type { VaultProfile } from "./vaultProfile";

const WEEK = 7 * 86_400_000;
const MAX_DRAFTS = 12;
const MAX_CHARS = 256 * 1024;

interface Fields {
  text: string;
  company: string;
  date: string;
  bucket: string;
  extra: string;
  files: number;
  written: number;
}

export interface IntakeDraftEntry extends Fields {
  source: string;
  revision: string;
  at: number;
}

function size(entry: IntakeDraftEntry): number {
  return entry.source.length + entry.text.length + entry.company.length + entry.date.length + entry.bucket.length + entry.extra.length;
}

function valid(entry: Partial<IntakeDraftEntry> | null): entry is IntakeDraftEntry {
  return !!entry && typeof entry.source === "string" && typeof entry.revision === "string" && entry.revision.length === 36 &&
    typeof entry.at === "number" && Number.isSafeInteger(entry.at) &&
    typeof entry.text === "string" && typeof entry.company === "string" &&
    typeof entry.date === "string" && typeof entry.bucket === "string" && typeof entry.extra === "string" &&
    typeof entry.files === "number" && Number.isSafeInteger(entry.files) && entry.files >= 0 &&
    typeof entry.written === "number" && Number.isSafeInteger(entry.written) && entry.written >= 0;
}

/** One bounded list per vault/device/mode. Never evict another unexpired draft to make room. */
export class IntakeDraft {
  private readonly key: string;
  private readonly source: string;
  private revision?: string;

  constructor(private app: App, mode: VaultMode, inline: boolean,
    private profile: Pick<VaultProfile, "team" | "owner" | "current">, prefill: IntakePrefill) {
    this.key = `cdh-deal-hub:intake:${mode}:v1`;
    // Use the opening context, not the editable fields or today's default date.
    this.source = JSON.stringify([profile.team, profile.owner, inline, prefill.company || "", prefill.date || "",
      prefill.bucketFolder || "", prefill.meetingId || "", prefill.meetingId ? "" : prefill.titleHint || ""]);
  }

  private list(prune = false): IntakeDraftEntry[] {
    if (this.profile.current === false) throw new Error("当前仓库已切换。");
    const entries: IntakeDraftEntry[] = this.app.loadLocalStorage(this.key) ?? [];
    const now = Date.now();
    if (!Array.isArray(entries) || entries.length > MAX_DRAFTS || !entries.every(valid) ||
        entries.reduce((sum, entry) => sum + size(entry), 0) > MAX_CHARS) throw new Error("无法读取本机草稿。");
    const recent = entries.filter(entry => entry.at > now - WEEK && entry.at <= now + 300_000);
    if (prune && recent.length !== entries.length) this.app.saveLocalStorage(this.key, recent.length ? recent : null);
    return recent;
  }

  load(): IntakeDraftEntry | undefined {
    // A failed re-read of a recovery prompt must not leave permission to replace that draft.
    this.revision = undefined;
    const entry = this.list(true).find(item => item.source === this.source);
    this.revision = entry?.revision;
    return entry;
  }

  save(fields: Fields | null): void {
    if (!fields && !this.revision) return;
    const entries = this.list();
    const index = entries.findIndex(item => item.source === this.source);
    // A second open form must not overwrite or delete a newer edit, even after an async Inbox write.
    if (entries[index]?.revision !== this.revision) throw new Error("本机草稿已在别处更改。");
    if (index >= 0) entries.splice(index, 1);
    const revision = fields ? uniqueId() : undefined;
    if (fields && revision) {
      const { text, company, date, bucket, extra, files, written } = fields;
      const next = { source: this.source, revision, at: Date.now(), text, company, date, bucket, extra, files, written };
      if (entries.length >= MAX_DRAFTS || entries.reduce((sum, item) => sum + size(item), size(next)) > MAX_CHARS) {
        throw new Error("本机草稿空间不足。");
      }
      entries.push(next);
    }
    this.app.saveLocalStorage(this.key, entries.length ? entries : null);
    const saved: IntakeDraftEntry[] | null = this.app.loadLocalStorage(this.key);
    if (saved?.find(item => item.source === this.source)?.revision !== revision) throw new Error("本机草稿写入失败。");
    this.revision = revision;
  }
}
