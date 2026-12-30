import MiniSearch from "minisearch";
import { App, Events, TFile, getFrontMatterInfo } from "obsidian";
import { inboxPending } from "./inboxQueue";
import { localDay } from "./ui";
import { macCalendar, mobile } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import {
  parseAttachmentRecord,
  parseNoteRecord,
  shouldIgnorePath,
} from "./normalizer";
import { plainNames, type NameTies, type PlainName } from "./sameCompany";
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
  entityToDefaultStage,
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
const SNIPPET_LIMIT = mobile ? 8 : 30;
const WEEK = 7 * 86400_000;
const MONTH = 30 * 86400_000;

/** Blank snippet queries are used for a short glance, not full-text search.
 * Do not normalize a whole document or show properties as the lead. */
function glanceLead(raw: string, note: NoteRecord): string {
  let s = raw.slice(0, 8192).replace(/^\uFEFF/, "");
  if (/^---\r?\n/.test(s)) {
    const meta = getFrontMatterInfo(s);
    if (!meta.exists) return "";
    s = s.slice(meta.contentStart);
  }
  s = s.trimStart();
  const heading = /^#\s+([^\n]+)(?:\n|$)/.exec(s);
  if (heading && (heading[1].trim() === note.title || heading[1].trim() === note.basename)) s = s.slice(heading[0].length);
  return s.replace(/%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?[a-z][^>\n]{0,256}>/gi, " ")
    .replace(/(!?)\[\[([^\]\n]+)\]\]/g, (_, embed: string, label: string) => embed ? " " : label.slice(label.lastIndexOf("|") + 1));
}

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

const topBucket = (notes: readonly NoteRecord[]): BucketId => notes.map(n => n.bucket).reduce((a, b) => BUCKET_META[b].priority < BUCKET_META[a].priority ? b : a);

function compareCompanies(a: CompanyEntity, b: CompanyEntity): number {
  return b.latestDateMs - a.latestDateMs || b.noteCount - a.noteCount;
}

// Cheap top windows for the quick switcher and the all-types overview. A
// preliminary low-ranked note must not displace a better note from its project.
function offerNote(rows: SearchNoteHit[], limit: number, byScore: boolean, note: NoteRecord,
  score: number, terms?: string[]) {
  let at = rows.length;
  if (Number.isFinite(limit)) {
    while (at > 0) {
      const prior = rows[at - 1];
      const diff = score - prior.score || (byScore ? note.dateMs - prior.note.dateMs : note.mtime - prior.note.mtime);
      if (diff <= 0) break;
      at--;
    }
    if (at >= limit) return;
    if (rows.length === limit) rows.pop();
  }
  const item = { note, score, snippet: note.stageNote, matchedTerms: terms ?? [] };
  if (at === rows.length) rows.push(item);
  else rows.splice(at, 0, item);
}

function companyOrder(a: SearchCompanyHit, b: SearchCompanyHit): number {
  return b.score - a.score || b.company.latestDateMs - a.company.latestDateMs ||
    (b.matchingNotes[0]?.note.dateMs ?? 0) - (a.matchingNotes[0]?.note.dateMs ?? 0);
}

/** Apply edits against one clock snapshot. Only a window boundary or a clock
 * rollback requires a recount; reading the dashboard never advances a timer. */
class IndexCounts {
  private readonly asOf = Date.now();
  private validThrough = Infinity;
  readonly values = {
    totalNotes: 0, notes7d: 0, notes30d: 0, needsReviewNotes: 0, setMeNotes: 0,
    activeCompanies: 0, portfolioCompanies: 0, pipelineCompanies: 0,
    crossMemberCompanies: 0, conflictCompanies: 0, activeCompanies30d: 0,
  };

  expired(now: number): boolean {
    return now < this.asOf || now > this.validThrough;
  }

  private recent(time: number, span: number): boolean {
    if (time < this.asOf - span) return false;
    this.validThrough = Math.min(this.validThrough, time + span);
    return true;
  }

  note(n: NoteRecord, delta: 1 | -1): void {
    if (n.isIndexOrUtility) return;
    const v = this.values;
    v.totalNotes += delta;
    if (!n.path.startsWith("1. Inbox/") && this.recent(Math.max(n.dateMs, n.mtime), WEEK)) v.notes7d += delta;
    if (this.recent(n.dateMs, MONTH)) v.notes30d += delta;
    if (n.needsReview) v.needsReviewNotes += delta;
    if (n.hasSetMe) v.setMeNotes += delta;
  }

  company(c: CompanyEntity, delta: 1 | -1): void {
    const v = this.values;
    if (c.primaryBucket === "active") v.activeCompanies += delta;
    if (c.primaryBucket === "portfolio") v.portfolioCompanies += delta;
    if (c.primaryBucket === "pipeline") v.pipelineCompanies += delta;
    if (c.isCrossMember) v.crossMemberCompanies += delta;
    if (c.hasConflict) v.conflictCompanies += delta;
    if (this.recent(c.latestDateMs, MONTH)) v.activeCompanies30d += delta;
  }
}

export class VaultIndexEngine extends Events {
  private app: App;
  private notesByPath = new Map<string, NoteRecord>();
  private attachmentsByPath = new Map<string, AttachmentRecord>();
  private companiesByKey = new Map<string, CompanyEntity>();
  // Path references only. Keep attachment-only groups even when no project
  // is visible, and preserve insertion order for tied aliases and sectors.
  private companyPaths = new Map<string, Set<string>>();
  // One company in two spellings is one card. Membership above keeps the key as it is
  // written, the records and the cards have the key of the plainer name.
  private plainNames = new Map<string, PlainName[]>();
  private spellings = new Map<string, Set<string>>();
  private joined = new Map<string, string>();
  private written = new Map<string, string>();
  public ties?: NameTies;
  private building = 0;
  private regroupLater = false;
  private counts = new IndexCounts();
  private miniSearch: MiniSearch<IndexedDoc> | null = null;
  private sortedCompanies?: CompanyEntity[];
  private inbox = new Map<string, PendingInboxItem>();
  private sortedInbox?: PendingInboxItem[];
  private revision = 0;
  private searchUsers = new Map<object, boolean>();

  public isMetadataReady = false;
  public isFullTextReady = false;
  public isHydratingFullText = false;
  public fullTextProgress = { done: 0, total: 0 };

  private snippets = new Map<string, { query: string; mtime: number; text: string }>();
  private snippetReads = 0;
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
    this.trigger("search-cache");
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

  private resetMetadata(): void {
    this.isMetadataReady = false;
    this.inbox.clear();
    this.sortedInbox = undefined;
    this.notesByPath.clear();
    this.attachmentsByPath.clear();
    this.companyPaths.clear();
    for (const names of [this.plainNames, this.spellings, this.joined, this.written]) names.clear();
    this.companiesByKey.clear();
    this.sortedCompanies = undefined;
    this.counts = new IndexCounts();
    this.dropSearchIndex();
  }

  public dispose(): void {
    this.revision++;
    this.searchUsers.clear();
    this.resetMetadata();
  }

  private updateMembership(path: string, before: string | undefined, after: string | undefined): void {
    if (before === after) return;
    if (before) {
      const paths = this.companyPaths.get(before)!;
      paths.delete(path);
      if (!paths.size) this.companyPaths.delete(before);
    }
    if (after) {
      let paths = this.companyPaths.get(after);
      if (!paths) this.companyPaths.set(after, paths = new Set());
      paths.add(path);
    }
  }

  private storeNote(note: NoteRecord, old?: NoteRecord): void {
    if (old) this.counts.note(old, -1);
    this.counts.note(note, 1);
    this.updateMembership(note.path, this.keyAsWritten(old), note.companyKey);
    this.notesByPath.set(note.path, this.onCard(note));
  }

  private storeAttachment(att: AttachmentRecord, old?: AttachmentRecord): void {
    this.updateMembership(att.path, this.keyAsWritten(old), att.companyKey);
    this.attachmentsByPath.set(att.path, this.onCard(att));
  }

  private keyAsWritten(record?: NoteRecord | AttachmentRecord): string | undefined {
    return record && (this.written.get(record.path) ?? record.companyKey);
  }

  /** The key of the card that has the notes written under this one. */
  public cardKey(key: string): string { return this.joined.get(key) ?? key; }

  /** The record itself changes: whoever is reading its body goes by its identity. */
  private onCard<T extends NoteRecord | AttachmentRecord>(record: T): T {
    const key = this.joined.get(record.companyKey);
    if (!key) this.written.delete(record.path);
    else {
      this.written.set(record.path, record.companyKey);
      record.companyKey = key;
    }
    return record;
  }

  /** The plainer names of a key, from the names in its notes as they are now. Workstreams are named after folders and have none. */
  private learnNames(key: string): void {
    for (const { key: base } of this.plainNames.get(key) ?? []) this.spellings.get(base)?.delete(key);
    const names = new Set<string>(), found = new Map<string, PlainName>();
    for (const path of this.companyPaths.get(key) ?? []) {
      const note = this.notesByPath.get(path);
      if (note && !/^(?:Eigen|Quant|Coding)$/.test(note.space)) names.add(note.company);
    }
    for (const name of names) for (const plain of plainNames(name)) if (plain.key.length < key.length && !found.get(plain.key)?.sure) found.set(plain.key, plain);
    if (!found.size) { this.plainNames.delete(key); return; }
    this.plainNames.set(key, [...found.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || b.key.length - a.key.length || (a.key < b.key ? -1 : 1)));
    for (const base of found.keys()) (this.spellings.get(base) ?? this.spellings.set(base, new Set()).get(base)!).add(key);
  }

  private hasNotes(key: string): boolean {
    for (const path of this.companyPaths.get(key) ?? []) if (this.notesByPath.has(path)) return true;
    return false;
  }

  /** Every plainer name is shorter, so this ends. */
  private plainCard(key: string): string | undefined {
    const plain = this.plainNames.get(key), said = this.ties?.choice(key);
    if (!plain || said === false || !this.hasNotes(key) || this.ties?.held(key)) return;
    // An answer goes before what the names suggest.
    const base = (plain.find(p => p.key === said && this.hasNotes(p.key)) ?? plain.find(p => p.sure && this.hasNotes(p.key)))?.key;
    return base && (this.plainCard(base) ?? base);
  }

  /** Settles which spellings share a card after these keys gained or lost notes. Returns the cards to build again. */
  private settleNames(keys: Iterable<string>, onlyMoved = false): Set<string> {
    const cards = new Set<string>(), queue = new Set(keys);
    for (const key of queue) { // a set also visits what is added on the way
      for (const spelling of this.spellings.get(key) ?? []) queue.add(spelling);
      const before = this.joined.get(key), now = this.plainCard(key);
      if (before !== now) {
        if (now) this.joined.set(key, now);
        else this.joined.delete(key);
        for (const path of this.companyPaths.get(key) ?? []) {
          const record = (this.notesByPath.get(path) ?? this.attachmentsByPath.get(path))!;
          record.companyKey = key;
          this.onCard(record);
        }
        cards.add(key);
        if (before) cards.add(before);
        if (now) cards.add(now);
      } else if (!onlyMoved) cards.add(now ?? key);
    }
    return cards;
  }

  /** An answer about two names, or something that another device put on one of them. */
  public regroup(): void {
    if (!this.isMetadataReady || this.building) { this.regroupLater = true; return; } // cards that are half built keep their parts until they are done
    this.regroupLater = false;
    const cards = this.settleNames(this.plainNames.keys(), true);
    if (!cards.size) return;
    for (const _ of this.rebuildCompanies(cards)) { /* a few cards, at once */ }
    this.trigger("index-updated", cards);
  }

  /** Cards that may be the same company as this one. Something of its own keeps a spelling apart, without a question. */
  public similarNames(card: string): { key: string; plain: string; name: string; count: number; choice: string | false | undefined }[] {
    const found = new Map<string, { key: string; plain: string; name: string; count: number; choice: string | false | undefined }>();
    const offer = (key: string, plain: string, other: string) => {
      const company = this.companiesByKey.get(other);
      if (!company || other === card || this.ties?.held(key)) return;
      found.set(other, { key, plain, name: company.name, count: company.noteCount, choice: this.ties?.choice(key) });
    };
    for (const spelling of this.spellings.get(card) ?? []) if (!this.joined.has(spelling)) offer(spelling, card, spelling);
    for (const { key } of this.plainNames.get(card) ?? []) offer(card, key, this.cardKey(key));
    return [...found.values()];
  }

  /** Local Mac calendar matching expects the index synchronously. On other
   * hosts, yield between bounded chunks, including the grouping pass. */
  public async buildMetadataIndex(profile: VaultProfile): Promise<void> {
    this.profile = profile;
    const revision = ++this.revision;
    this.resetMetadata();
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
        this.storeNote(parseNoteRecord(file, cache, this.profile), this.notesByPath.get(file.path));
      } else {
        const att = parseAttachmentRecord(file, this.profile);
        if (att) this.storeAttachment(att, this.attachmentsByPath.get(file.path));
      }
    }
    for (const key of this.companyPaths.keys()) {
      if (!macCalendar && ++i % 48 === 0 && performance.now() >= until) {
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (revision !== this.revision) return;
        until = performance.now() + 5;
      }
      this.learnNames(key);
    }
    this.regroupLater = false;
    this.settleNames(this.plainNames.keys());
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
    if (this.regroupLater) this.regroup();
  }

  /** A quick switcher can be open over a search tab. Only the last user releases the index. */
  public setSearchUsage(owner: object, query: string, includeBody: boolean): void {
    const wasBusy = this.searchUsers.size > 0;
    const active = !!query.trim();
    if (!active) {
      if (!this.searchUsers.delete(owner)) return;
    } else {
      this.searchUsers.set(owner, !mobile && includeBody);
    }
    if (wasBusy !== (this.searchUsers.size > 0)) this.trigger("search-cache");
    // Mobile tracks ownership solely to protect previews. It never hydrates bodies.
    if (mobile) return;
    if (!this.searchUsers.size) {
      this.releaseFullTextMemory();
      return;
    }
    if (active && includeBody && !this.isFullTextReady && !this.isHydratingFullText) {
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
    this.idleReleaseTimer = window.setTimeout(() => {
      this.idleReleaseTimer = null;
      if (!this.releaseIdleSearchMemory() && this.snippetReads) this.bumpIdleReleaseTimer();
    }, SEARCH_IDLE_MS);
  }

  public releaseFullTextMemory(): void {
    this.dropSearchIndex();
    this.trigger("fulltext-progress", this.fullTextProgress);
  }

  public getDiagnostics() {
    const searchInUse = this.searchUsers.size > 0 || this.isHydratingFullText || this.snippetReads > 0;
    return {
      metadataReady: this.isMetadataReady,
      notes: this.notesByPath.size,
      projects: this.companiesByKey.size,
      attachments: this.attachmentsByPath.size,
      inbox: this.inbox.size,
      snippets: this.snippets.size,
      snippetLimit: SNIPPET_LIMIT,
      searchIndex: !!this.miniSearch,
      bodyDisabledOnMobile: mobile,
      searchInUse,
      canRelease: !searchInUse && (!!this.miniSearch || this.snippets.size > 0),
    };
  }

  /** Recheck at click time: a second view may have started a search. */
  public releaseIdleSearchMemory(): boolean {
    if (!this.getDiagnostics().canRelease) return false;
    this.releaseFullTextMemory();
    return true;
  }

  /** Called on an explicit preview, or for visible desktop body results. */
  public async loadSnippetForPath(path: string, query: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "";
    const mtime = file.stat.mtime;
    const note = this.notesByPath.get(path);
    const cached = this.snippets.get(path);
    if (cached?.mtime === mtime && cached.query === query) {
      this.snippets.delete(path);
      this.snippets.set(path, cached);
      return cached.text;
    }
    const token = this.hydrateAbortToken;
    this.snippetReads++;
    if (this.snippetReads === 1) this.trigger("search-cache");
    try {
      const raw = await this.app.vault.cachedRead(file);
      if (this.hydrateAbortToken !== token || mtime !== file.stat.mtime || path !== file.path ||
          this.notesByPath.get(path) !== note || this.app.vault.getAbstractFileByPath(path) !== file) return "";
      const body = stripFrontmatterAndMarkdown(!query && note ? glanceLead(raw, note) : raw);

      const terms = query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 1);
      const lowerBody = terms.length ? body.toLowerCase() : "";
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
      if (query.length <= 256) {
        this.snippets.delete(path);
        if (this.snippets.size >= SNIPPET_LIMIT) this.snippets.delete(this.snippets.keys().next().value!);
        this.snippets.set(path, { query, mtime, text });
      }
      return text;
    } catch {
      return "";
    } finally {
      this.snippetReads--;
      if (!this.snippetReads) this.trigger("search-cache");
    }
  }

  /** Apply deletes, renames and arrivals from one sync burst together.
   * `also` names projects whose files are the same, but not what is known about them. */
  public async upsertFiles(files: Iterable<TFile>, removals: Iterable<string> = [], also: Iterable<string> = []): Promise<void> {
    const token = this.hydrateAbortToken;
    let bodies: Array<[NoteRecord, TFile]> = [];
    this.building++;
    try { bodies = await this.takeFiles(files, removals, also); }
    finally { this.building--; }
    if (this.regroupLater) this.regroup();
    for (const [note, file] of bodies) {
      if (token !== this.hydrateAbortToken) return;
      await this.indexBody(note, file, token);
    }
    if (bodies.length && token === this.hydrateAbortToken) this.trigger("search-ready");
  }

  /** Returns the notes whose text has yet to be read for the search. */
  private async takeFiles(files: Iterable<TFile>, removals: Iterable<string>, also: Iterable<string>): Promise<Array<[NoteRecord, TFile]>> {
    const revision = this.revision;
    const bodies: Array<[NoteRecord, TFile]> = [];
    const affected = new Set(also);
    let changed = affected.size > 0;
    for (const path of removals) {
      const note = this.notesByPath.get(path);
      const old = note ?? this.attachmentsByPath.get(path);
      if (this.inbox.delete(path)) { this.sortedInbox = undefined; changed = true; }
      this.snippets.delete(path);
      if (!old) continue;
      const key = this.keyAsWritten(old);
      if (key) affected.add(key);
      this.updateMembership(path, key, undefined);
      this.written.delete(path);
      if (note) {
        this.counts.note(note, -1);
        this.notesByPath.delete(path);
        if (this.miniSearch?.has(path)) this.miniSearch.discard(path);
      } else this.attachmentsByPath.delete(path);
      changed = true;
    }
    let i = 0;
    let until = performance.now() + 5;
    for (const file of files) {
      if (!macCalendar && ++i % 48 === 0 && performance.now() >= until) {
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (revision !== this.revision) return [];
        until = performance.now() + 5;
      }
      const path = file.path;
      if (shouldIgnorePath(path) || this.app.vault.getAbstractFileByPath(path) !== file) continue;
      if (this.trackInbox(file)) changed = true;
      if (file.extension === "md") {
        const old = this.notesByPath.get(path);
        const note = parseNoteRecord(file, this.app.metadataCache.getFileCache(file), this.profile);
        const before = this.keyAsWritten(old);
        if (before === note.companyKey && unchanged(old, { ...note, companyKey: this.cardKey(before) })) continue;
        if (before) affected.add(before);
        if (note.companyKey) affected.add(note.companyKey);
        this.snippets.delete(path);
        this.storeNote(note, old);
        if (this.miniSearch) {
          if (this.miniSearch.has(path)) this.miniSearch.discard(path);
          this.miniSearch.add(this.toIndexedDoc(note));
          if (this.isFullTextReady || this.isHydratingFullText) bodies.push([note, file]);
        }
      } else {
        const att = parseAttachmentRecord(file, this.profile);
        const old = this.attachmentsByPath.get(path);
        const before = this.keyAsWritten(old);
        if (!att || (before === att.companyKey && unchanged(old, { ...att, companyKey: this.cardKey(before) }))) continue;
        if (before) affected.add(before);
        if (att.companyKey) affected.add(att.companyKey);
        this.storeAttachment(att, old);
      }
      changed = true;
    }
    if (!changed) return [];
    for (const key of affected) this.learnNames(key);
    const cards = this.settleNames(affected);
    if (cards.size) {
      for (const _ of this.rebuildCompanies(cards)) {
        if (!macCalendar && performance.now() >= until) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
          if (revision !== this.revision) return [];
          until = performance.now() + 5;
        }
      }
    }
    if (!this.isHydratingFullText) this.fullTextProgress = {
      done: this.isFullTextReady ? this.notesByPath.size : 0, total: this.notesByPath.size,
    };
    this.trigger("index-updated", cards);
    return bodies;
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
    // Publish the changed entities together. A view never observes a partial group.
    const result = new Map<string, CompanyEntity>();
    let i = 0;
    for (const key of affected ?? this.companyPaths.keys()) {
      if (!macCalendar && ++i % 96 === 0) yield;
      const paths = this.companyPaths.get(key);
      if (!paths || this.joined.has(key)) continue;
      const group = { notes: [] as NoteRecord[], attachments: [] as AttachmentRecord[] };
      const parts = new Map<string, NoteRecord[]>([[key, []]]);
      for (const spelling of this.spellings.get(key) ?? []) if (this.joined.get(spelling) === key) parts.set(spelling, []);
      // A name with two brackets can be joined over a name between them.
      for (const spelling of parts.keys()) for (const more of this.spellings.get(spelling) ?? []) if (this.joined.get(more) === key) parts.set(more, parts.get(more) ?? []);
      for (const [part, own] of parts) for (const path of this.companyPaths.get(part)!) {
        if (!macCalendar && ++i % 384 === 0) yield;
        const note = this.notesByPath.get(path);
        if (note) { group.notes.push(note); own.push(note); }
        else group.attachments.push(this.attachmentsByPath.get(path)!);
      }
      if (!group.notes.length) continue;
      const [name, ...others] = ranked(parts.get(key)!, "company");
      const aliases = parts.size > 1 ? [...new Set([...others, ...ranked(group.notes, "company")])].filter(other => other !== name) : others;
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
      // One stray note under another spelling does not move a card: the larger part says where it is.
      const largest = parts.size > 1 ? [...parts].reduce((a, b) => b[1].length > a[1].length || (b[1].length === a[1].length && a[0] !== key && b[0] < a[0]) ? b : a)[1] : undefined;
      const primaryBucket = (largest ? topBucket(largest) : buckets[0]) || "pipeline";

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
      if (parts.size > 1) {
        const company = result.get(key)!;
        const [plain, ...rest] = parts;
        rest.sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
        company.joined = [plain, ...rest].map(([part, notes]) => ({ key: part, name: ranked(notes, "company")[0], count: notes.length,
          stage: mode => entityToDefaultStage({ ...company, primaryBucket: topBucket(notes) }, mode) }));
      }
    }

    if (!affected) {
      this.companiesByKey = result;
      this.sortedCompanies = undefined;
      for (const company of result.values()) this.counts.company(company, 1);
      return;
    }

    // Keep small edits in sorted order without re-sorting the vault. For a
    // bulk move, defer a single sort until a consumer needs the ordered list.
    let sorted = this.sortedCompanies;
    for (const key of affected) {
      const old = this.companiesByKey.get(key);
      const company = result.get(key);
      if (!old && !company) continue;
      if (old) this.counts.company(old, -1);
      if (company) {
        this.companiesByKey.set(key, company);
        this.counts.company(company, 1);
      } else this.companiesByKey.delete(key);

      if (!sorted) continue;
      if (affected.size > 16) { sorted = undefined; continue; }
      if (sorted === this.sortedCompanies) sorted = sorted.slice();
      if (old) {
        const pos = sorted.indexOf(old);
        if (company && !compareCompanies(old, company)) {
          sorted[pos] = company;
          continue;
        }
        sorted.splice(pos, 1);
      }
      if (company) {
        let lo = 0, hi = sorted.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (compareCompanies(sorted[mid], company) <= 0) lo = mid + 1;
          else hi = mid;
        }
        sorted.splice(lo, 0, company);
      }
    }
    this.sortedCompanies = sorted;
  }

  public noteValues(): Iterable<NoteRecord> { return this.notesByPath.values(); }
  public attachmentValues(): Iterable<AttachmentRecord> { return this.attachmentsByPath.values(); }
  public getAttachment(path: string): AttachmentRecord | undefined { return this.attachmentsByPath.get(path); }

  public getAllNotes(): NoteRecord[] {
    return Array.from(this.notesByPath.values());
  }

  public getAllAttachments(): AttachmentRecord[] {
    return Array.from(this.attachmentsByPath.values());
  }

  private trackInbox(file: TFile): boolean {
    const { path, name, stat } = file;
    if (!inboxPending(path)) return false;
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
    return this.sortedCompanies ??= Array.from(this.companiesByKey.values()).sort(compareCompanies);
  }

  public getCompany(key: string): CompanyEntity | undefined {
    return this.companiesByKey.get(key) ?? this.companiesByKey.get(this.cardKey(key));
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
    if (this.counts.expired(Date.now())) {
      const counts = new IndexCounts();
      for (const n of this.notesByPath.values()) counts.note(n, 1);
      for (const c of this.companiesByKey.values()) counts.company(c, 1);
      this.counts = counts;
    }
    return {
      ...this.counts.values,
      totalCompanies: this.companiesByKey.size,
      totalAttachments: this.attachmentsByPath.size,
    };
  }

  private noteFilter(filter: SearchFilter, includeUtility: boolean) {
    const cutoff = filter.days > 0 ? Date.now() - filter.days * 86400_000 : 0;
    return (n: NoteRecord): boolean => {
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
  }

  private directNames(filter: SearchFilter, offer: (company: CompanyEntity, score: number) => void): void {
    const query = filter.query.normalize("NFKC").toLowerCase().trim();
    if (!query) return;
    const match = this.noteFilter(filter, false);
    for (const c of this.companiesByKey.values()) {
      const exact = c.name.normalize("NFKC").toLowerCase() === query;
      if (!exact && !c.aliases.some(alias => alias.normalize("NFKC").toLowerCase() === query)) continue;
      if (c.notes.some(match)) offer(c, exact ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1);
    }
  }

  private visitMatches(
    filter: SearchFilter,
    includeUtility: boolean,
    emit: (note: NoteRecord, score: number, terms?: string[]) => void
  ): void {
    const q = filter.query.trim();
    const matchesFilter = this.noteFilter(filter, includeUtility);

    if (!q) {
      for (const n of this.notesByPath.values()) {
        if (matchesFilter(n)) emit(n, n.dateMs);
      }
      return;
    }

    // Mobile already owns normalized metadata. Scan it on demand instead of
    // retaining a second copy in MiniSearch, even for the quick switcher.
    if (mobile) {
      const terms = q.toLowerCase().split(/\s+/);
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
        if (score) emit(n, score, terms);
      }
      return;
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

    const lowQ = q.toLowerCase();

    for (const res of finalRaw) {
      const note = this.notesByPath.get(res.id);
      if (!note || !matchesFilter(note)) continue;

      let boosted = res.score;
      if (note.company.toLowerCase().includes(lowQ)) boosted *= 2.4;
      else if (note.title.toLowerCase().includes(lowQ)) boosted *= 1.6;

      emit(note, boosted, res.terms);
    }
  }

  public searchOverview(filter: SearchFilter, includeUtility = false, limit = 4) {
    const terms = !!filter.query.trim();
    const projects: SearchCompanyHit[] = [], notes: SearchNoteHit[] = [];
    const seen = new Set<string>();
    let count = 0;
    const offer = (company: CompanyEntity, score: number, note?: NoteRecord) => {
      seen.add(company.key);
      if (limit <= 0) return;
      const last = projects[limit - 1];
      if (last && last.score > score) return;
      const prev = projects.findIndex(p => p.company.key === company.key);
      if (prev >= 0) {
        const existing = projects[prev];
        const best = existing.matchingNotes[0];
        if (note && !best) {
          offerNote(existing.matchingNotes, 1, terms, note, score);
          return;
        }
        if (existing.score > score || (existing.score === score && (best?.note.dateMs ?? 0) >= (note?.dateMs ?? 0))) return;
        projects.splice(prev, 1);
      }
      const row: SearchCompanyHit = { company, score, matchingNotes: [] };
      if (note) offerNote(row.matchingNotes, 1, terms, note, score);
      let at = projects.length;
      while (at && companyOrder(row, projects[at - 1]) < 0) at--;
      if (at >= limit) return;
      if (projects.length === limit) projects.pop();
      projects.splice(at, 0, row);
    };
    if (terms) this.directNames(filter, offer);
    this.visitMatches(filter, includeUtility, (note, score, matched) => {
      count++;
      offerNote(notes, limit, terms, note, score, matched);
      if (!note.companyKey || note.isIndexOrUtility) return;
      const company = this.companiesByKey.get(note.companyKey);
      if (company) offer(company, score, note);
    });
    return { projects: { items: projects, total: seen.size }, notes: { items: notes, total: count } };
  }

  public searchNotes(filter: SearchFilter, includeUtility = false, limit = 150): SearchNoteHit[] {
    const hits: SearchNoteHit[] = [];
    const byScore = !!filter.query.trim();
    this.visitMatches(filter, includeUtility, (note, score, terms) => offerNote(hits, limit, byScore, note, score, terms));
    if (!Number.isFinite(limit)) {
      hits.sort((a, b) => b.score - a.score || (byScore ? b.note.dateMs - a.note.dateMs : b.note.mtime - a.note.mtime));
    }
    return hits;
  }

  public searchCompanies(filter: SearchFilter, limit = 120): SearchCompanyHit[] {
    // Keep just three previews per project, without sorting or retaining
    // every matching note. Apply the result limit only after grouping.
    const byScore = !!filter.query.trim();
    const grouped = new Map<string, SearchCompanyHit>();
    this.visitMatches(filter, false, (note, score, terms) => {
      if (!note.companyKey) return;
      let entry = grouped.get(note.companyKey);
      if (!entry) {
        const company = this.companiesByKey.get(note.companyKey);
        if (!company) return;
        entry = { company, score, matchingNotes: [] };
        grouped.set(company.key, entry);
      }
      const hits = entry.matchingNotes;
      let pos = 0;
      for (const hit of hits) {
        const diff = score - hit.score || (byScore ? note.dateMs - hit.note.dateMs : note.mtime - hit.note.mtime);
        if (diff > 0) break;
        pos++;
      }
      if (pos === 3) return;
      if (hits.length === 3) hits.pop();
      hits.splice(pos, 0, { note, score, snippet: note.stageNote, matchedTerms: terms ?? [] });
      if (!pos) entry.score = score;
    });

    if (byScore) this.directNames(filter, (company, score) => {
      const hit = grouped.get(company.key);
      if (hit) hit.score = score;
      else grouped.set(company.key, { company, score, matchingNotes: [] });
    });
    const list = Array.from(grouped.values());
    if (byScore) {
      list.sort(companyOrder);
    } else {
      list.sort((a, b) => compareCompanies(a.company, b.company) || b.score - a.score ||
        b.matchingNotes[0].note.mtime - a.matchingNotes[0].note.mtime);
    }
    if (list.length > limit) list.length = limit;
    return list;
  }
}
