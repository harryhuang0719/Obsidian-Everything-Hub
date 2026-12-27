import type { CompanyEntity, NoteRecord } from "./types";

export interface EigenUpdate {
  company: CompanyEntity;
  note: NoteRecord;
  topic: string;
  time: number;
}

export const EIGEN_GROUPS = {
  Research: "研究", Product: "产品", Fundraising: "募资", Operations: "运营", Other: "其他",
} as const;
export type EigenGroup = keyof typeof EIGEN_GROUPS;

export interface EigenTopic extends EigenUpdate {
  id: string;
  group: EigenGroup;
  sources: NoteRecord[];
}

const HISTORY = /(?:^|\/)[\s._-]*(?:\d+[.\s_-]*)?(?:已?归档|历史交接|archives?|archived|历史归档|历史版本|废弃|templates?|模板)(?:[.\s_-][^/]*)?\//i;
const ARCHIVED = /^(?:已?归档|archives?|archived)$/i;
const PLACEHOLDER = /^(?:(?:read[ _-]?me|next[ _-]?prompt|hand[ _-]?over|handoff|start[ _-]?here)(?:$|[\s._-])|(?:index|agents|template|untitled|未命名|交接|交接说明|说明|目录|索引|工作台|模板|占位|归档)(?:[\s._-]+v?\d+)*$)/i;
const NUMBERING = /^\d{1,3}(?:\.\d+)*[.\s、_-]+/;
const DATE_FOLDER = /^20\d\d(?:[-.]?\d\d){0,2}$/;

function placeholder(text: string): boolean {
  return PLACEHOLDER.test(text.trim().replace(/^20\d\d[-.]?\d\d[-.]?\d\d[ _-]+/, "").replace(NUMBERING, ""));
}

function progress(note: NoteRecord): boolean {
  return !note.isIndexOrUtility && note.bucket !== "dropped" && !HISTORY.test(note.path) &&
    !ARCHIVED.test(note.stageNote) && !ARCHIVED.test(note.reviewStatus) && !note.tags?.some(tag => ARCHIVED.test(tag)) &&
    !placeholder(note.title) && !placeholder(note.basename || note.path.slice(note.path.lastIndexOf("/") + 1, -3));
}

function classify(text: string): EigenGroup | undefined {
  if (/募资|募集|融资|路演|投资人|出资人|fund[ _-]?rais|investor relations|(?:^|[^a-z])lps?(?:$|[^a-z])/i.test(text)) return "Fundraising";
  if (/产品|官网|原型|前端|product|roadmap|prototype/i.test(text)) return "Product";
  if (/运营|运维|合规|法务|财务|行政|筹备|控制面|基金设立|内部事务|operations?|compliance|legal|(?:^|[^a-z])ops(?:$|[^a-z])/i.test(text)) return "Operations";
  if (/研究|策略|量化|回测|因子|模型|research|quant|strateg(?:y|ies)|backtest|factor/i.test(text)) return "Research";
}

function groupOf(company: CompanyEntity, note: NoteRecord, topic: string): EigenGroup {
  if (note.space === "Quant") return "Research";
  // Prefer the workstream over a passing mention in an individual title.
  return classify(company.name) ?? classify(topic) ?? classify(note.rawType) ?? classify(note.tags?.join(" ") ?? "") ??
    classify(note.title) ?? (note.bucket === "lp" ? "Fundraising" : note.bucket === "internal" ? "Operations" :
      note.docType === "research" || note.bucket === "research" ? "Research" : "Other");
}

function subtopic(company: CompanyEntity, path: string): string {
  // The project is normally the first subfolder. Some Quant roots are themselves
  // entities, so retain their first subfolder as well. Dated snapshots share state.
  const parts = path.split("/");
  const labels: string[] = [];
  const start = company.name === parts[0] ? 1 : 2;
  for (let i = start; i < parts.length - 1; i++) {
    if (DATE_FOLDER.test(parts[i])) continue;
    const name = parts[i].replace(NUMBERING, "").trim();
    if (name) labels.push(name);
  }
  return labels.join(" / ");
}

export function eigenTime(note: NoteRecord): number {
  return Math.max(note.dateMs, note.mtime);
}

/** Presentation only: retain the parent entity and exact source records for actions. */
export function eigenTopics(projects: readonly CompanyEntity[], includeQuant = true, cutoff = 0): EigenTopic[] {
  const topics = new Map<string, EigenTopic>();
  const seen = new Set<string>();
  for (const company of projects) {
    if (company.spaces && !company.spaces.includes("Eigen") && !(includeQuant && company.spaces.includes("Quant"))) continue;
    for (const note of company.notes) {
      if (note.space !== "Eigen" && !(includeQuant && note.space === "Quant")) continue;
      const time = eigenTime(note);
      if (time < cutoff || seen.has(note.path) || !progress(note)) continue;
      seen.add(note.path);
      const topic = subtopic(company, note.path);
      const id = JSON.stringify([note.space, company.key, topic]);
      const current = topics.get(id);
      if (!current) {
        topics.set(id, { id, topic, company, note, time, group: groupOf(company, note, topic), sources: [note] });
      } else {
        current.sources.push(note);
        if (time > current.time) {
          current.time = time;
          current.note = note;
          current.group = groupOf(company, note, topic);
        }
      }
    }
  }
  return [...topics.values()].sort((a, b) => b.time - a.time);
}

export function eigenUpdates(projects: readonly CompanyEntity[], days = 30): EigenUpdate[] {
  return eigenTopics(projects, false, Date.now() - days * 86400_000);
}

export function eigenHeadline(company: CompanyEntity): string {
  let current: NoteRecord | undefined;
  for (const n of company.notes) {
    if (n.space !== "Eigen" || (current && n.mtime <= current.mtime) || !progress(n)) continue;
    current = n;
  }
  if (!current) return "暂无非归档进展";
  const topic = subtopic(company, current.path);
  return topic && topic !== current.title ? `${topic} · ${current.title}` : current.title;
}
