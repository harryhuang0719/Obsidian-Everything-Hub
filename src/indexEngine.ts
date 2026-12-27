import MiniSearch from "minisearch";
import { App, Events, TFile } from "obsidian";
import { localDay } from "./ui";
import { macCalendar, mobile } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import {
  parseAttachmentRecord,
  parseNoteRecord,
  shouldIgnorePath,
} from "./normalizer";
import {
  AttachmentRecord,
  BUCKET_META,
  BucketId,
  CompanyEntity,
  MemberId,
  NoteRecord,
  SearchCompanyHit,
  SearchFilter,
  SearchNoteHit,
} from "./types";

interface IndexedDoc {
  id: string;
  title: string;
  company: string;
  sector: string;
  participants: string;
  tags: string;
  body: string;
}

export interface PendingInboxItem {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  subfolder: string;
}

const CJK_STOPWORDS = new Set(
  "的了在是有和与为对等不也都就上下中个人年月日一二三四五六七八九十这那之以于及或被把从到将可会要能大很多更最非常".split(
    ""
  )
);

const zhSegmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

/**
 * Memory-efficient symmetric CJK + Latin tokenizer using native Intl.Segmenter.
 * Deduplicates repeated tokens in body text to cut MiniSearch heap by ~70% while keeping 0-4ms recall.
 */
export function tokenizeSearchText(text: string, maxTokens = 999): string[] {
  if (!text) return [];
  const out: string[] = [];
  const dedup = maxTokens < 999;
  const seen = dedup ? new Set<string>() : null;

  if (zhSegmenter) {
    for (const { segment, isWordLike } of zhSegmenter.segment(text)) {
      if (!isWordLike) continue;
      const tok = segment.toLowerCase();
      if (tok.length === 1 && CJK_STOPWORDS.has(tok)) continue;
      if (tok.length < 2 && /^[a-z0-9]$/.test(tok)) continue;
      if (seen) {
        if (seen.has(tok)) continue;
        seen.add(tok);
      }
      out.push(tok);
      if (out.length >= maxTokens) break;
    }
    return out;
  }

  // Fallback regex bigram tokenizer if Intl.Segmenter unavailable
  const lower = text.toLowerCase();
  const segments = lower.match(/[\u4e00-\u9fff]+|[a-z0-9_]+/g);
  if (!segments) return [];
  for (const seg of segments) {
    if (/^[\u4e00-\u9fff]+$/.test(seg)) {
      if (seg.length === 1) {
        if (!CJK_STOPWORDS.has(seg)) out.push(seg);
      } else {
        for (let i = 0; i < seg.length - 1; i++) {
          const bg = seg.slice(i, i + 2);
          if (seen) {
            if (seen.has(bg)) continue;
            seen.add(bg);
          }
          out.push(bg);
          if (out.length >= maxTokens) return out;
        }
      }
    } else if (seg.length >= 2) {
      if (seen) {
        if (seen.has(seg)) continue;
        seen.add(seg);
      }
      out.push(seg);
      if (out.length >= maxTokens) return out;
    }
  }
  return out;
}

function isPureCjk(q: string): boolean {
  return /^[\u4e00-\u9fff\s]+$/.test(q.trim());
}

const METADATA_FIELDS = ["company", "title", "tags", "participants", "sector"];
const READ_BATCH = 8;
const SEARCH_IDLE_MS = 3 * 60 * 1000;

function stripFrontmatterAndMarkdown(raw: string): string {
  let s = raw;
  if (s.startsWith("---\n") || s.startsWith("---\r\n")) {
    const end = s.indexOf("\n---", 3);
    if (end !== -1) s = s.slice(end + 4);
  }
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A single file can produce create, metadata-ready and sync notifications.
// A changed cache can carry new fields even if iCloud preserved the mtime.
function unchanged<T extends NoteRecord | AttachmentRecord>(old: T | undefined, next: T): boolean {
  if (!old || old.mtime !== next.mtime) return false;
  for (const key in next) {
    const a = old[key], b = next[key];
    if (a === b) continue;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.some((v, i) => v !== b[i])) return false;
  }
  return true;
}

function ranked(notes: NoteRecord[], field: "space" | "sector" | "subsector" | "company"): string[] {
  if (notes.length === 1) return [notes[0][field]];
  const counts = new Map<string, number>();
  for (const note of notes) {
    const value = note[field];
    if (!value || (field === "sector" && value === "Others")) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
}

export class VaultIndexEngine extends Events {
  private app: App;
  private notesByPath = new Map<string, NoteRecord>();
  private attachmentsByPath = new Map<string, AttachmentRecord>();
  private companiesByKey = new Map<string, CompanyEntity>();
  private miniSearch: MiniSearch<IndexedDoc> | null = null;
  private sortedCompanies: CompanyEntity[] = [];
  private inbox = new Map<string, PendingInboxItem>();
  private sortedInbox?: PendingInboxItem[];
  private revision = 0;
  private searchUsers = new Map<object, boolean>();

  public isMetadataReady = false;
  public isFullTextReady = false;
  public isHydratingFullText = false;
  public fullTextProgress = { done: 0, total: 0 };

  private snippets = new Map<string, { query: string; mtime: number; text: string }>();
  private hydrateAbortToken = 0;
  private idleReleaseTimer: number | null = null;

  private profile!: VaultProfile;

  constructor(app: App) {
    super();
    this.app = app;
  }

  private getSearchIndex(): MiniSearch<IndexedDoc> {
    if (this.miniSearch) return this.miniSearch;
    const index = new MiniSearch<IndexedDoc>({
      fields: [...METADATA_FIELDS, "body"],
      storeFields: [],
      tokenize: (text: string, fieldName?: string) =>
        tokenizeSearchText(text, fieldName === "body" ? 220 : 999),
      searchOptions: {
        boost: {
          company: 7,
          title: 4.5,
          tags: 3,
          participants: 2.8,
          sector: 2.2,
          body: 1,
        },
      },
    });
    for (const note of this.notesByPath.values()) index.add(this.toIndexedDoc(note));
    this.miniSearch = index;
    return index;
  }

  private dropSearchIndex(): void {
    this.hydrateAbortToken++;
    if (this.idleReleaseTimer !== null) window.clearTimeout(this.idleReleaseTimer);
    this.idleReleaseTimer = null;
    this.isHydratingFullText = false;
    this.isFullTextReady = false;
    this.miniSearch = null;
    this.snippets.clear();
    this.fullTextProgress = { done: 0, total: this.notesByPath.size };
  }

  public dispose(): void {
    this.revision++;
    this.isMetadataReady = false;
    this.inbox.clear();
    this.sortedInbox = undefined;
    this.dropSearchIndex();
    this.searchUsers.clear();
    this.notesByPath.clear();
    this.attachmentsByPath.clear();
    this.companiesByKey.clear();
    this.sortedCompanies = [];
  }

  /** Local Mac calendar matching expects the index synchronously. On other
   * hosts, yield between bounded chunks, including the grouping pass. */
  public async buildMetadataIndex(profile: VaultProfile): Promise<void> {
    this.profile = profile;
    const revision = ++this.revision;
    this.isMetadataReady = false;
    this.dropSearchIndex();
    this.notesByPath.clear();
    this.attachmentsByPath.clear();
    this.inbox.clear();
    this.sortedInbox = undefined;
    if (mobile) {
      await new Promise(resolve => window.setTimeout(resolve, 0));
      if (revision !== this.revision) return;
    }
    let until = performance.now() + 5;
    let i = 0;
    for (const file of this.app.vault.getFiles()) {
      if (!macCalendar && ++i % 48 === 0 && performance.now() >= until) {
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (revision !== this.revision) return;
        until = performance.now() + 5;
      }
      if (shouldIgnorePath(file.path)) continue;
      this.trackInbox(file);
      if (file.extension === "md") {
        const cache = this.app.metadataCache.getFileCache(file);
        this.notesByPath.set(file.path, parseNoteRecord(file, cache, this.profile));
      } else {
        const att = parseAttachmentRecord(file, this.profile);
        if (att) this.attachmentsByPath.set(file.path, att);
      }
    }
    for (const _ of this.rebuildCompanies()) {
      if (!macCalendar && performance.now() >= until) {
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (revision !== this.revision) return;
        until = performance.now() + 5;
      }
    }
    this.isMetadataReady = true;
    this.fullTextProgress = { done: 0, total: this.notesByPath.size };
    this.trigger("index-updated");
  }

  /** A quick switcher can be open over a search tab. Only the last user releases the index. */
  public setSearchUsage(owner: object, query: string, includeBody: boolean): void {
    if (mobile) return;
    if (!query.trim()) {
      if (!this.searchUsers.delete(owner)) return;
    } else {
      this.searchUsers.set(owner, includeBody);
    }
    if (!this.searchUsers.size) {
      this.releaseFullTextMemory();
      return;
    }
    if (query.trim() && includeBody && !this.isFullTextReady && !this.isHydratingFullText) {
      void this.hydrateFullText();
    } else if (this.isFullTextReady || this.isHydratingFullText) {
      for (const needsBody of this.searchUsers.values()) if (needsBody) return;
      this.releaseFullTextMemory();
    }
  }

  private async indexBody(note: NoteRecord, file: TFile, token: number): Promise<void> {
    let raw: string;
    try {
      raw = await this.app.vault.cachedRead(file);
    } catch {
      // Offline iCloud files remain searchable by metadata.
      return;
    }
    const index = this.miniSearch;
    if (!index || token !== this.hydrateAbortToken || this.notesByPath.get(note.path) !== note) return;
    const text = stripFrontmatterAndMarkdown(raw);
    if (!text) return;
    const doc = this.toIndexedDoc(note);
    // The previous document is metadata-only. Remove its exact postings instead of
    // leaving a discarded copy of every file for a later vacuum.
    index.remove(doc);
    doc.body = text.slice(0, 2400);
    index.add(doc);
  }

  private async hydrateFullText(): Promise<void> {
    if (this.isHydratingFullText || this.isFullTextReady) return;
    this.getSearchIndex();
    this.isHydratingFullText = true;
    const token = this.hydrateAbortToken;
    const notes = Array.from(this.notesByPath.values());
    this.fullTextProgress = { done: 0, total: notes.length };
    this.trigger("fulltext-progress", this.fullTextProgress);
    for (let i = 0; i < notes.length; i += READ_BATCH) {
      if (token !== this.hydrateAbortToken) return;
      const batch: Promise<void>[] = [];
      const end = Math.min(notes.length, i + READ_BATCH);
      for (let j = i; j < end; j++) {
        const note = notes[j];
        if (this.notesByPath.get(note.path) !== note) continue;
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (file instanceof TFile) batch.push(this.indexBody(note, file, token));
      }
      await Promise.all(batch);
      if (token !== this.hydrateAbortToken) return;
      if (end % 48 === 0 || end === notes.length) {
        this.fullTextProgress = { done: end, total: notes.length };
        this.trigger("fulltext-progress", this.fullTextProgress);
        if (end < notes.length) await new Promise(resolve => setTimeout(resolve, 12));
      }
    }
    if (token !== this.hydrateAbortToken) return;
    this.isHydratingFullText = false;
    this.isFullTextReady = true;
    this.bumpIdleReleaseTimer();
    this.trigger("fulltext-progress", this.fullTextProgress);
    this.trigger("search-ready");
  }

  private bumpIdleReleaseTimer(): void {
    if (this.idleReleaseTimer !== null) window.clearTimeout(this.idleReleaseTimer);
    this.idleReleaseTimer = window.setTimeout(() => this.releaseFullTextMemory(), SEARCH_IDLE_MS);
  }

  public releaseFullTextMemory(): void {
    this.dropSearchIndex();
    this.trigger("fulltext-progress", this.fullTextProgress);
  }

  /**
   * Read on visibility; cache only the last 30 excerpts, not note bodies.
   */
  public async loadSnippetForPath(path: string, query: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "";
    const mtime = file.stat.mtime;
    const cached = this.snippets.get(path);
    if (cached?.mtime === mtime && cached.query === query) {
      this.snippets.delete(path);
      this.snippets.set(path, cached);
      return cached.text;
    }
    const token = this.hydrateAbortToken;
    try {
      const raw = await this.app.vault.cachedRead(file);
      if (this.hydrateAbortToken !== token || mtime !== file.stat.mtime || path !== file.path) return "";
      const body = stripFrontmatterAndMarkdown(raw);

      const terms = query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 1);
      const lowerBody = body.toLowerCase();
      let bestIdx = -1;
      for (const term of terms) {
        const idx = lowerBody.indexOf(term);
        if (idx !== -1) {
          bestIdx = idx;
          break;
        }
      }
      const start = Math.max(0, bestIdx - 44);
      const end = Math.min(body.length, bestIdx + 116);
      // V8 can keep a large source string alive through a tiny substring.
      const part = bestIdx === -1 ? body.slice(0, 140) : body.slice(start, end);
      const text = (start > 0 ? "…" : "") + Array.from(part).join("") + (bestIdx >= 0 && end < body.length ? "…" : "");
      this.snippets.delete(path);
      if (this.snippets.size >= 30) this.snippets.delete(this.snippets.keys().next().value!);
      this.snippets.set(path, { query, mtime, text });
      return text;
    } catch {
      return "";
    }
  }

  /** Apply deletes, renames and arrivals from one sync burst together. */
  public async upsertFiles(files: Iterable<TFile>, removals: Iterable<string> = []): Promise<void> {
    const token = this.hydrateAbortToken;
    const revision = this.revision;
    const bodies: Array<[NoteRecord, TFile]> = [];
    const affected = new Set<string>();
    let changed = false;
    for (const path of removals) {
      const old = this.notesByPath.get(path) ?? this.attachmentsByPath.get(path);
      if (this.inbox.delete(path)) { this.sortedInbox = undefined; changed = true; }
      if (!old) continue;
      if (old.companyKey) affected.add(old.companyKey);
      this.snippets.delete(path);
      this.notesByPath.delete(path);
      this.attachmentsByPath.delete(path);
      if (this.miniSearch?.has(path)) this.miniSearch.discard(path);
      changed = true;
    }
    let i = 0;
    let until = performance.now() + 5;
    for (const file of files) {
      if (!macCalendar && ++i % 48 === 0 && performance.now() >= until) {
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (revision !== this.revision) return;
        until = performance.now() + 5;
      }
      const path = file.path;
      if (shouldIgnorePath(path) || this.app.vault.getAbstractFileByPath(path) !== file) continue;
      if (this.trackInbox(file)) changed = true;
      if (file.extension === "md") {
        const old = this.notesByPath.get(path);
        const note = parseNoteRecord(file, this.app.metadataCache.getFileCache(file), this.profile);
        if (unchanged(old, note)) continue;
        if (old?.companyKey) affected.add(old.companyKey);
        if (note.companyKey) affected.add(note.companyKey);
        this.snippets.delete(path);
        this.notesByPath.set(path, note);
        if (this.miniSearch) {
          if (this.miniSearch.has(path)) this.miniSearch.discard(path);
          this.miniSearch.add(this.toIndexedDoc(note));
          if (this.isFullTextReady || this.isHydratingFullText) bodies.push([note, file]);
        }
      } else {
        const att = parseAttachmentRecord(file, this.profile);
        const old = this.attachmentsByPath.get(path);
        if (!att || unchanged(old, att)) continue;
        if (old?.companyKey) affected.add(old.companyKey);
        if (att.companyKey) affected.add(att.companyKey);
        this.attachmentsByPath.set(path, att);
      }
      changed = true;
    }
    if (!changed) return;
    if (affected.size) {
      for (const _ of this.rebuildCompanies(affected)) {
        if (!macCalendar && performance.now() >= until) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
          if (revision !== this.revision) return;
          until = performance.now() + 5;
        }
      }
    }
    this.trigger("index-updated", affected);
    for (const [note, file] of bodies) {
      if (token !== this.hydrateAbortToken) return;
      await this.indexBody(note, file, token);
    }
    if (bodies.length && token === this.hydrateAbortToken) this.trigger("search-ready");
  }


  private toIndexedDoc(rec: NoteRecord): IndexedDoc {
    return {
      id: rec.path,
      title: rec.title,
      company: rec.company,
      sector: `${rec.sector} ${rec.subsector} ${rec.rawSector}`,
      participants: rec.participants.join(" "),
      tags: rec.tags.join(" "),
      body: "",
    };
  }

  private *rebuildCompanies(affected?: ReadonlySet<string>): Generator<void> {
    const map = new Map<string, { notes: NoteRecord[]; attachments: AttachmentRecord[] }>();
    let i = 0;
    for (const note of this.notesByPath.values()) {
      if (!macCalendar && ++i % 384 === 0) yield;
      if (!note.companyKey || note.isIndexOrUtility || (affected && !affected.has(note.companyKey))) continue;
      let group = map.get(note.companyKey);
      if (!group) map.set(note.companyKey, group = { notes: [], attachments: [] });
      group.notes.push(note);
    }
    for (const att of this.attachmentsByPath.values()) {
      if (att.companyKey) map.get(att.companyKey)?.attachments.push(att);
    }
    // Publish the changed entities together. A view never observes a partial group.
    const result = new Map<string, CompanyEntity>();
    for (const [key, group] of map) {
      if (!macCalendar && ++i % 96 === 0) yield;
      const [name, ...aliases] = ranked(group.notes, "company");
      const topSector = ranked(group.notes, "sector")[0] || "Others";
      const topSubsector = ranked(group.notes, "subsector")[0] || "";
      const spaces = ranked(group.notes, "space") as CompanyEntity["spaces"];
      const primarySpace = spaces[0];
      group.notes.sort((a, b) => b.dateMs - a.dateMs || b.mtime - a.mtime);
      group.attachments.sort((a, b) => b.mtime - a.mtime);


      const bucketSet = new Set<BucketId>();
      const memberSet = new Set<MemberId>();
      let needsReviewCount = 0;
      let latestDate = "";
      let latestDateMs = 0;
      let earliestDate = "";
      let stageNote = "";

      for (const n of group.notes) {
        bucketSet.add(n.bucket);
        if (n.member !== "Other") memberSet.add(n.member);
        if (n.needsReview) needsReviewCount++;
        if (n.dateMs > latestDateMs) {
          latestDateMs = n.dateMs;
          latestDate = n.date || localDay(new Date(n.mtime));
        }
        if (n.date && (!earliestDate || n.date < earliestDate)) {
          earliestDate = n.date;
        }
        if (!stageNote && n.stageNote && !/^(reviewed|reference|archived|draft)$/i.test(n.stageNote)) {
          stageNote = n.stageNote;
        }
      }

      const buckets = [...bucketSet].sort(
        (a, b) => BUCKET_META[a].priority - BUCKET_META[b].priority
      );
      const primaryBucket = buckets[0] || "pipeline";

      const members = [...memberSet];
      const humanMembers = members.filter((m) => m !== "Team");
      const isCrossMember =
        humanMembers.length >= 2 || (humanMembers.length >= 1 && members.includes("Team"));
      const hasConflict =
        buckets.includes("dropped") &&
        (buckets.includes("active") || buckets.includes("portfolio"));



      result.set(key, {
        key,
        name,
        aliases,
        primaryBucket,
        buckets,
        primarySpace,
        spaces,
        members,
        sector: topSector,
        subsector: topSubsector,
        noteCount: group.notes.length,
        attachmentCount: group.attachments.length,
        latestDate,
        latestDateMs,
        earliestDate,
        stageNote,
        hasConflict,
        isCrossMember,
        needsReviewCount,
        notes: group.notes,
        attachments: group.attachments,
      });
    }

    if (affected) {
      for (const key of affected) {
        const company = result.get(key);
        if (company) this.companiesByKey.set(key, company);
        else this.companiesByKey.delete(key);
      }
    } else this.companiesByKey = result;
    this.sortedCompanies = Array.from(this.companiesByKey.values()).sort(
      (a, b) => b.latestDateMs - a.latestDateMs || b.noteCount - a.noteCount
    );
  }

  public getAllNotes(): NoteRecord[] {
    return Array.from(this.notesByPath.values());
  }

  public getAllAttachments(): AttachmentRecord[] {
    return Array.from(this.attachmentsByPath.values());
  }

  private trackInbox(file: TFile): boolean {
    const { path, name, stat } = file;
    if (!(path.startsWith("1. Inbox/") || path.startsWith("Recording/Audio/")) || name.startsWith(".")) return false;
    const old = this.inbox.get(path);
    if (old && old.mtime === stat.mtime && old.size === stat.size) return false;
    this.inbox.set(path, { path, name, size: stat.size, mtime: stat.mtime,
      ext: file.extension.toLowerCase(), subfolder: path.slice(0, path.lastIndexOf("/")) });
    this.sortedInbox = undefined;
    return true;
  }

  public getPendingInboxItems(): readonly PendingInboxItem[] {
    return this.sortedInbox ??= [...this.inbox.values()].sort((a, b) => b.mtime - a.mtime);
  }

  public getNote(path: string): NoteRecord | undefined {
    return this.notesByPath.get(path);
  }

  public getAllCompanies(): readonly CompanyEntity[] {
    return this.sortedCompanies;
  }

  public getCompany(key: string): CompanyEntity | undefined {
    return this.companiesByKey.get(key);
  }

  public getCompanyForFile(path: string): CompanyEntity | undefined {
    const rec = this.notesByPath.get(path);
    if (!rec || !rec.companyKey) return undefined;
    return this.companiesByKey.get(rec.companyKey);
  }

  public getPeerCompanies(company: CompanyEntity, limit = 12): CompanyEntity[] {
    const all = this.getAllCompanies();
    const sameSub: CompanyEntity[] = [];
    const sameSec: CompanyEntity[] = [];

    for (const c of all) {
      if (c.key === company.key) continue;
      if (company.subsector && c.subsector === company.subsector) {
        sameSub.push(c);
        if (sameSub.length === limit) return sameSub;
      } else if (sameSec.length < limit && company.sector !== "Others" && c.sector === company.sector) sameSec.push(c);
    }
    return [...sameSub, ...sameSec].slice(0, limit);
  }

  public getSubsectorsForSector(sector: string): string[] {
    const counts = new Map<string, number>();
    for (const c of this.companiesByKey.values()) {
      if (sector === "all" || c.sector === sector) {
        if (c.subsector) counts.set(c.subsector, (counts.get(c.subsector) || 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  }

  public getStats() {
    const now = Date.now();
    const d7 = now - 7 * 86400_000;
    const d30 = now - 30 * 86400_000;

    let totalNotes = 0;
    let notes7d = 0;
    let notes30d = 0;
    let needsReviewNotes = 0;
    let setMeNotes = 0;

    for (const n of this.notesByPath.values()) {
      if (n.isIndexOrUtility) continue;
      totalNotes++;
      if ((n.dateMs >= d7 || n.mtime >= d7) && !n.path.startsWith("1. Inbox/")) notes7d++;
      if (n.dateMs >= d30) notes30d++;
      if (n.needsReview) needsReviewNotes++;
      if (n.hasSetMe) setMeNotes++;
    }

    let activeCompanies = 0;
    let portfolioCompanies = 0;
    let pipelineCompanies = 0;
    let crossMemberCompanies = 0;
    let conflictCompanies = 0;
    let activeCompanies30d = 0;

    for (const c of this.companiesByKey.values()) {
      if (c.primaryBucket === "active") activeCompanies++;
      if (c.primaryBucket === "portfolio") portfolioCompanies++;
      if (c.primaryBucket === "pipeline") pipelineCompanies++;
      if (c.isCrossMember) crossMemberCompanies++;
      if (c.hasConflict) conflictCompanies++;
      if (c.latestDateMs >= d30) activeCompanies30d++;
    }

    return {
      totalNotes,
      totalCompanies: this.companiesByKey.size,
      totalAttachments: this.attachmentsByPath.size,
      notes7d,
      notes30d,
      activeCompanies,
      portfolioCompanies,
      pipelineCompanies,
      crossMemberCompanies,
      conflictCompanies,
      activeCompanies30d,
      needsReviewNotes,
      setMeNotes,
    };
  }

  public searchNotes(
    filter: SearchFilter,
    includeUtility = false,
    limit = 150
  ): SearchNoteHit[] {
    const q = filter.query.trim();
    const now = Date.now();
    const cutoff = filter.days > 0 ? now - filter.days * 86400_000 : 0;

    const matchesFilter = (n: NoteRecord): boolean => {
      if (!includeUtility && n.isIndexOrUtility) return false;
      if (filter.bucket !== "all" && n.bucket !== filter.bucket) return false;
      if (filter.member === "cross") {
        const comp = n.companyKey ? this.companiesByKey.get(n.companyKey) : undefined;
        if (!comp || !comp.isCrossMember) return false;
      } else if (filter.member !== "all" && n.member !== filter.member) {
        return false;
      }
      if (filter.space === "CodingDaily") {
        if (n.space !== "Coding" && n.space !== "Daily") return false;
      } else if (filter.space !== "all" && n.space !== filter.space) return false;
      if (filter.sector !== "all" && n.sector !== filter.sector) return false;
      if (filter.subsector !== "all" && n.subsector !== filter.subsector) return false;
      if (filter.docType === "with_attachments") {
        const comp = n.companyKey ? this.companiesByKey.get(n.companyKey) : undefined;
        if (!comp || comp.attachmentCount === 0) return false;
      } else if (filter.docType !== "all" && n.docType !== filter.docType) {
        return false;
      }
      if (cutoff > 0 && n.dateMs < cutoff) return false;
      if (filter.onlyNeedsReview && !n.needsReview) return false;
      return true;
    };

    if (!q) {
      const filtered: SearchNoteHit[] = [];
      for (const n of this.notesByPath.values()) {
        if (!matchesFilter(n)) continue;
        filtered.push({
          note: n,
          score: n.dateMs,
          snippet: n.stageNote,
          matchedTerms: [],
        });
      }
      filtered.sort((a, b) => b.note.dateMs - a.note.dateMs || b.note.mtime - a.note.mtime);
      return filtered.length > limit ? filtered.slice(0, limit) : filtered;
    }

    // Mobile already owns normalized metadata. Scan it on demand instead of
    // retaining a second copy in MiniSearch, even for the quick switcher.
    if (mobile) {
      const terms = q.toLowerCase().split(/\s+/);
      const hits: SearchNoteHit[] = [];
      for (const n of this.notesByPath.values()) {
        if (!matchesFilter(n)) continue;
        const company = n.company.toLowerCase();
        const title = n.title.toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (company.includes(term)) score += company === term ? 12 : 7;
          else if (title.includes(term)) score += title === term ? 10 : 5;
          else if (n.sector.toLowerCase().includes(term) || n.subsector.toLowerCase().includes(term) ||
              n.tags.some(tag => tag.toLowerCase().includes(term)) ||
              n.participants.some(name => name.toLowerCase().includes(term))) score += 2;
          else { score = 0; break; }
        }
        if (score) hits.push({ note: n, score, snippet: n.stageNote, matchedTerms: terms });
      }
      hits.sort((a, b) => b.score - a.score || b.note.dateMs - a.note.dateMs);
      if (hits.length > limit) hits.length = limit;
      return hits;
    }
    const index = this.getSearchIndex();
    this.bumpIdleReleaseTimer();
    const fields = filter.includeBody === false ? METADATA_FIELDS : undefined;
    const pureCjk = isPureCjk(q);
    const rawResults = index.search(q, {
      fields,
      prefix: true,
      fuzzy: pureCjk ? false : (term) => (term.length >= 4 ? 0.18 : false),
      combineWith: "AND",
      tokenize: (t) => tokenizeSearchText(t, 999),
    });

    const finalRaw =
      rawResults.length >= 3
        ? rawResults
        : [
            ...rawResults,
            ...index
              .search(q, {
                fields,
                prefix: true,
                fuzzy: pureCjk ? false : 0.15,
                combineWith: "OR",
                tokenize: (t) => tokenizeSearchText(t, 999),
              })
              .filter((r) => !rawResults.some((x) => x.id === r.id)),
          ];

    const hits: SearchNoteHit[] = [];
    const lowQ = q.toLowerCase();

    for (const res of finalRaw) {
      const note = this.notesByPath.get(res.id);
      if (!note || !matchesFilter(note)) continue;

      let boosted = res.score;
      if (note.company.toLowerCase().includes(lowQ)) boosted *= 2.4;
      else if (note.title.toLowerCase().includes(lowQ)) boosted *= 1.6;

      hits.push({
        note,
        score: boosted,
        snippet: note.stageNote,
        matchedTerms: res.terms,
      });
    }

    hits.sort((a, b) => b.score - a.score || b.note.dateMs - a.note.dateMs);
    return hits.length > limit ? hits.slice(0, limit) : hits;
  }

  public searchCompanies(filter: SearchFilter, limit = 120): SearchCompanyHit[] {
    // Limit after grouping: a single busy workstream must not crowd out other matches.
    const noteHits = this.searchNotes(filter, false, Infinity);
    const grouped = new Map<string, { company: CompanyEntity; score: number; hits: SearchNoteHit[] }>();

    for (const h of noteHits) {
      if (!h.note.companyKey) continue;
      const comp = this.companiesByKey.get(h.note.companyKey);
      if (!comp) continue;

      let entry = grouped.get(comp.key);
      if (!entry) {
        entry = { company: comp, score: h.score, hits: [] };
        grouped.set(comp.key, entry);
      } else {
        entry.score = Math.max(entry.score, h.score);
      }
      // The result row previews three notes; the sheet reads the complete timeline.
      if (entry.hits.length < 3) entry.hits.push(h);
    }

    const list = Array.from(grouped.values()).map((x) => ({
      company: x.company,
      score: x.score,
      matchingNotes: x.hits,
    }));

    if (filter.query.trim()) {
      list.sort((a, b) => b.score - a.score || b.company.latestDateMs - a.company.latestDateMs);
    } else {
      list.sort((a, b) => b.company.latestDateMs - a.company.latestDateMs || b.company.noteCount - a.company.noteCount);
    }

    return list.length > limit ? list.slice(0, limit) : list;
  }
}
