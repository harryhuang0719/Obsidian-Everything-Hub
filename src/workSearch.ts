import type CdhDealHubPlugin from "./main";
import type { CalendarEventItem } from "./calendarService";
import type { AttachmentRecord, CompanyEntity, NoteRecord, SearchFilter, SpaceId } from "./types";
import { actionStateLabels } from "./dayPlan";
import { pendingMeeting } from "./meetingArchive";
import { shouldIgnorePath } from "./normalizer";
import { isNoteTemplate } from "./noteTemplates";
import { formatFileSize, localDay, matchRank } from "./ui";
import { compareActions, nextDay, type FollowUp } from "./workflow";

export type WorkKind = "meeting" | "action" | "file" | "person";
export type WorkHit = { title: string; detail: string; key?: string; score: number } & (
  | { kind: "meeting"; event: CalendarEventItem }
  | { kind: "action"; key: string; action: FollowUp }
  | { kind: "file"; file: AttachmentRecord }
  | { kind: "person"; sources: NoteRecord[]; total: number }
);

type Results = Record<WorkKind, { items: WorkHit[]; total: number }>;

function compare(a: WorkHit, b: WorkHit, now: number): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.kind === "action" && b.kind === "action") return compareActions(a.action, b.action);
  if (a.kind === "file" && b.kind === "file") return b.file.mtime - a.file.mtime;
  if (a.kind === "person" && b.kind === "person") {
    return b.total - a.total || b.sources[0].dateMs - a.sources[0].dateMs;
  }
  if (a.kind === "meeting" && b.kind === "meeting") {
    const past = a.event.endMs <= now;
    if (past !== (b.event.endMs <= now)) return past ? 1 : -1;
    return past ? b.event.startMs - a.event.startMs : a.event.startMs - b.event.startMs;
  }
  return 0;
}

function projectTerms(company?: CompanyEntity | null): string {
  return company ? `${company.name} ${company.key} ${company.aliases.join(" ")}` : "";
}

/** A disposable scan of the existing records. Only a scoped result page needs
 * every hit. In overview retain the best K of each kind, with exact totals. */
export function workSearch(plugin: CdhDealHubPlugin, filter: SearchFilter, limit: number, kind?: WorkKind): Results {
  const result: Results = {
    meeting: { items: [], total: 0 }, action: { items: [], total: 0 },
    file: { items: [], total: 0 }, person: { items: [], total: 0 },
  };
  const query = filter.query.normalize("NFKC").trim().toLowerCase();
  if (!query && !kind) return result;
  if (!kind && limit === Infinity) limit = 12;
  const terms = query ? query.split(/\s+/) : [];
  const { engine, app } = plugin;
  const now = Date.now(), today = localDay(new Date(now));
  const cutoff = filter.days > 0 ? now - filter.days * 86400_000 : 0;
  const cutoffDay = cutoff ? localDay(new Date(cutoff)) : "";
  const tomorrow = nextDay(today), yesterday = nextDay(today, -1);
  const relative = (day: string) => day === today ? "今天" : day === tomorrow ? "明天" : day === yesterday ? "昨天" : "";
  const rank = (a: WorkHit, b: WorkHit) => compare(a, b, now);
  const offer = (hit: WorkHit) => {
    const group = result[hit.kind], items = group.items;
    group.total++;
    if (limit <= 0) return;
    if (limit === Infinity) { items.push(hit); return; }
    if (items.length === limit && rank(hit, items[limit - 1]) >= 0) return;
    let at = items.length;
    while (at && rank(hit, items[at - 1]) < 0) at--;
    items.splice(at, 0, hit);
    if (items.length > limit) items.pop();
  };

  const visible = (path: string) => !/(?:^|\/)(?:\.|Hub Mobile\/|00-System\/)/i.test(path) &&
    !shouldIgnorePath(path) && !isNoteTemplate(app, path);
  const inSpace = (space: SpaceId) => filter.space === "CodingDaily" ? space === "Coding" || space === "Daily" : space === filter.space;
  // A file or source note has its own member, folder and space. A meeting or
  // action only has the project's classifications; never infer a personal owner.
  const inScope = (project?: CompanyEntity | null, record?: AttachmentRecord | NoteRecord) => {
    if (filter.member === "cross") {
      if (!project?.isCrossMember) return false;
    } else if (filter.member !== "all" && !(record ? record.member === filter.member : project?.members.includes(filter.member))) return false;
    if (filter.bucket !== "all" && !(record ? record.bucket === filter.bucket : project?.buckets.includes(filter.bucket))) return false;
    if (filter.space !== "all" && !(record ? inSpace(record.space) : project?.spaces.some(inSpace))) return false;
    const classification = record && "sector" in record ? record : project;
    if (filter.sector !== "all" && classification?.sector !== filter.sector) return false;
    if (filter.subsector !== "all" && classification?.subsector !== filter.subsector) return false;
    return filter.docType !== "with_attachments" || !!(record && "ext" in record) || !!project?.attachmentCount;
  };
  const noteType = filter.docType !== "all" && filter.docType !== "with_attachments";

  if (!kind || kind === "action") {
    const groups = plugin.settings.followUps;
    for (const key in groups) {
      const company = engine.getCompany(key);
      if (!inScope(company)) continue;
      const aliases = query ? projectTerms(company) || key : "";
      for (const action of groups[key]) {
        const { completedAt, due, source } = action;
        if (cutoff && (completedAt ? completedAt < cutoff : due < cutoffDay)) continue;
        const note = source && engine.getNote(source.path);
        if (source && (!visible(source.path) || note?.isIndexOrUtility)) continue;
        if ((noteType && note?.docType !== filter.docType) || (filter.onlyNeedsReview && !note?.needsReview)) continue;
        const plan = plugin.work.plan;
        const state = completedAt ? "done" : plan.state(key, action.id);
        const status = state === "done" ? "已完成" : actionStateLabels[state];
        const completed = completedAt ? localDay(new Date(completedAt)) : "";
        const time = due ? plan.time(key, action) : "";
        const deadline = due ? `${due}${time ? ` ${time}` : ""}` : "未排期";
        const late = !completed && due && due < today ? "已逾期" : "";
        const score = query ? matchRank(action.text,
          `${aliases} ${action.project} ${status} ${state} ${completed || "待办 open"} ${deadline} ${late} ${relative(due)} ${relative(completed)}`, terms) : 0;
        if (score < 0) continue;
        const when = completed || (late ? `${late} ${deadline}` : deadline);
        offer({ kind: "action", key, action, title: action.text, score,
          detail: `${company?.name || action.project} · ${status} · ${when}` });
      }
    }
  }

  if ((!kind || kind === "meeting") && (!noteType || filter.docType === "meeting") && plugin.feed.available && !plugin.calendarData.error) {
    for (const event of plugin.calendarData.events) {
      if (!event.isWorkMeeting || event.archived || event.isHoliday || event.allDay || event.startMs < cutoff ||
          (!query && event.endMs <= now) || (filter.onlyNeedsReview && !pendingMeeting(event))) continue;
      const project = event.matchedCompany;
      if (!inScope(project)) continue;
      // Do not consult invitation fields, even for scoring. Some subjects also
      // contain a pasted join link; omit it from both title and searchable text.
      const title = event.summary.replace(/(?:[a-z][\w+.-]{0,31}:\/\/|www\.)[^\s<>]+/gi, "").trim() || "工作会议";
      const when = `${event.dateStr} ${event.startTime}–${event.endTime}`;
      const score = query ? matchRank(title, `${when} ${relative(event.dateStr)} ${projectTerms(project)}`, terms) : 0;
      if (score < 0) continue;
      offer({ kind: "meeting", key: project?.key, event, title, score, detail: project ? `${when} · ${project.name}` : when });
    }
  }

  if ((!kind || kind === "file") && !noteType && !filter.onlyNeedsReview) {
    for (const file of engine.attachmentValues()) {
      if (file.mtime < cutoff) continue;
      const company = file.companyKey ? engine.getCompany(file.companyKey) : undefined;
      if (!inScope(company, file)) continue;
      const score = query ? matchRank(file.name, `${file.ext} ${file.companyDisplay} ${projectTerms(company)}`, terms) : 0;
      if (score < 0 || !visible(file.path)) continue;
      offer({ kind: "file", file, key: file.companyKey || undefined, title: file.name, score, detail: company?.name || file.companyDisplay });
    }
    for (const hit of result.file.items) {
      if (hit.kind !== "file") continue;
      const file = hit.file;
      hit.detail = `${hit.detail || file.member} · ${localDay(new Date(file.mtime))} · ${formatFileSize(file.size)}`;
    }
  }

  if (!kind || kind === "person") {
    // One compact counter per matching display name, not a reverse index of
    // every occurrence. A shared label is a lead, never an identity assertion.
    const people = new Map<string, { title: string; score: number; total: number; latest: NoteRecord; last: NoteRecord }>();
    const visit = (each: (id: string, title: string, note: NoteRecord) => void) => {
      for (const note of engine.noteValues()) {
        if ((!note.participants.length && !note.contacts?.length) || note.isIndexOrUtility || note.dateMs < cutoff ||
            (noteType && note.docType !== filter.docType) || (filter.onlyNeedsReview && !note.needsReview)) continue;
        const company = note.companyKey ? engine.getCompany(note.companyKey) : undefined;
        if (!inScope(company, note) || !visible(note.path)) continue;
        for (const name of note.participants) each(name.normalize("NFKC").toLowerCase(), name, note);
        if (note.contacts) for (const name of note.contacts) each(name.normalize("NFKC").toLowerCase(), name, note);
      }
    };
    visit((id, title, note) => {
      const person = people.get(id);
      if (!person) {
        const score = id === query ? terms.length * 8 : query ? matchRank(title, "", terms) : 0;
        if (score >= 0) people.set(id, { title, score, total: 1, latest: note, last: note });
      } else if (person.last !== note) {
        person.last = note;
        person.total++;
        if (note.dateMs > person.latest.dateMs) person.latest = note;
      }
    });
    for (const { title, score, total, latest } of people.values()) {
      offer({ kind: "person", title, score, total, sources: [latest], detail: `${total} 篇来源 · ${latest.company || latest.title}` });
    }
    const expanded = new Map<string, NoteRecord[]>();
    for (const hit of result.person.items) {
      if (hit.kind !== "person" || hit.total === 1) continue;
      hit.sources.length = 0;
      expanded.set(hit.title.normalize("NFKC").toLowerCase(), hit.sources);
    }
    if (expanded.size) {
      visit((id, _, note) => {
        const sources = expanded.get(id);
        if (sources && sources[sources.length - 1] !== note) sources.push(note);
      });
      for (const sources of expanded.values()) sources.sort((a, b) => b.dateMs - a.dateMs || b.mtime - a.mtime);
    }
  }
  if (limit === Infinity) for (const group of Object.values(result)) group.items.sort(rank);
  return result;
}
