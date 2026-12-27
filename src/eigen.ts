import type { CompanyEntity, NoteRecord } from "./types";

const HISTORY = /\/(?:\d+[. ]*\s*)?(?:归档|历史交接|archive|archives)\//i;

export interface EigenUpdate {
  company: CompanyEntity;
  note: NoteRecord;
  topic: string;
  time: number;
}

/** Presentation only. Keep the parent entity key, archive, pins and actions intact. */
export function eigenUpdates(projects: readonly CompanyEntity[], days = 30): EigenUpdate[] {
  const cutoff = Date.now() - days * 86400_000;
  const newest = new Map<string, EigenUpdate>();
  for (const company of projects) {
    for (const note of company.notes) {
      if (note.space !== "Eigen" || HISTORY.test(note.path)) continue;
      const time = Math.max(note.dateMs, note.mtime);
      if (time < cutoff) continue;
      const parts = note.path.split("/");
      const topic = parts.length > 3 ? parts[2].replace(/^\d+[. ]+/, "") : "";
      const key = `${company.key}/${topic}`;
      const previous = newest.get(key);
      if (!previous || time > previous.time) newest.set(key, { company, note, topic, time });
    }
  }
  return [...newest.values()].sort((a, b) => b.time - a.time);
}

export function eigenHeadline(company: CompanyEntity): string {
  let current: NoteRecord | undefined;
  for (const n of company.notes) {
    if (n.space !== "Eigen" || HISTORY.test(n.path)) continue;
    if (!current || n.mtime > current.mtime) current = n;
  }
  if (!current) return company.notes[0].title;
  const parts = current.path.split("/");
  if (parts.length < 4) return current.title;
  const topic = parts[2].replace(/^\d+[. ]+/, "");
  return /^(?:next_prompt|handover|readme)$/i.test(current.title) ? topic : `${topic} · ${current.title}`;
}
