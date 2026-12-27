import type { TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { mobile } from "./runtime";
import { linkedFile } from "./previewLinks";
import type { NoteRecord } from "./types";
import { matchRank } from "./ui";

export const textLimit = mobile ? 512 * 1024 : 2 * 1024 * 1024;
const glanceLimit = 256 * 1024;
type Library = Pick<CdhDealHubPlugin, "app" | "engine">;

/** A graph, search result or picker can outlive its index entry. Never
 * substitute a different note at a reused path, even at the same mtime. */
export function currentFile(library: Library, note: NoteRecord): TFile | undefined {
  const { engine, app } = library;
  if (!engine.isMetadataReady || engine.getNote(note.path) !== note) return;
  const f = app.vault.getFileByPath(note.path);
  if (f && f.stat.mtime === note.mtime) return linkedFile(library, f, "");
}

/** One outstanding cache read and at most one waiting destination. The
 * engine already owns the bounded snippet LRU; the graph retains no text. */
export class GlanceReader {
  private queued?: () => void;
  private busy = false;
  constructor(private library: Library) {}

  cancel(): void { this.queued = undefined; }

  request(note: NoteRecord, render: (text: string) => void): void {
    const load = () => {
      const file = currentFile(this.library, note);
      if (!file || !file.stat.size) { this.cancel(); render("笔记不可用，请检查同步状态。"); return; }
      if (file.stat.size > glanceLimit) { this.cancel(); render("较大的笔记不自动读取。点预览或打开原件查看。"); return; }
      this.busy = true;
      void this.library.engine.loadSnippetForPath(note.path, "").then(text => {
        if (this.queued !== load) return;
        render(currentFile(this.library, note) !== file ? "笔记已变化，请重新选择。" :
          text || "暂无正文摘录，请点预览查看。");
      }).finally(() => {
        this.busy = false;
        if (this.queued === load) this.cancel();
        else this.queued?.();
      });
    };
    this.queued = load;
    if (!this.busy) load();
  }
}

const reasons = ["", "同项目", "链入", "链出", "双向", "刚读过"];
interface Choice { note: NoteRecord; reason: string; score: number; file: TFile }

/** Search a metadata snapshot only while the chooser is on screen. Rank
 * actual citations ahead of shared ownership. Never build a second link index. */
export function comparisonChoices(library: Library, notes: readonly NoteRecord[], base: string, replacing: string | undefined,
  recent: string | undefined, query: string): Choice[] {
  const terms = query.trim().normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const links = library.app.metadataCache.resolvedLinks;
  const key = library.engine.getNote(base)?.companyKey;
  const results: Choice[] = [];
  for (const note of notes) {
    const { path } = note;
    if (path === base || path === replacing || note.isIndexOrUtility) continue;
    const rank = terms.length ? matchRank(note.title, `${path} ${note.company}`, terms) : 0;
    if (rank < 0) continue;
    const incoming = links[path]?.[base] > 0, outgoing = links[base]?.[path] > 0;
    const preference = path === recent ? 5 : incoming && outgoing ? 4 : outgoing ? 3 : incoming ? 2 :
      key && note.companyKey === key ? 1 : 0;
    const score = rank * 6 + preference;
    let at = results.length;
    while (at && (results[at - 1].score < score ||
      (results[at - 1].score === score && results[at - 1].note.mtime < note.mtime))) at--;
    if (at >= 10) continue;
    const file = currentFile(library, note);
    if (!file || !file.stat.size || file.stat.size > textLimit) continue;
    const reason = reasons[preference];
    if (results.length === 10) results.pop();
    results.splice(at, 0, { note, reason, score, file });
  }
  return results;
}
