import type { CalendarEventItem } from "./calendarService";
import { canPreview } from "./filePreview";
import type CdhDealHubPlugin from "./main";
import { reviewLabel } from "./meetingArchive";
import { mobile, phone } from "./runtime";
import { DOC_TYPE_LABELS, getStageMeta, type AttachmentRecord, type CompanyEntity, type NoteRecord } from "./types";
import { formatFileSize, localDay, renderBatch } from "./ui";
import type { FollowUp } from "./workflow";
import { actionStateLabels } from "./dayPlan";

const materials = ["BP", "财务", "访谈纪要", "尽调", "行研", "其他"] as const;
const timeline = ["笔记", "附件", "会议", "阶段", "待办", "已完成"] as const;
type Material = typeof materials[number];
type Tab = "timeline" | "materials";
interface Actions {
  page: number;
  facet?: string;
  position(facet: string, page: number): void;
  open(path: string, newTab: boolean): void;
  preview(path: string): void;
  meeting(event: CalendarEventItem): void;
  material(host: HTMLElement, path: string, title: string): void;
  followUp(id: string): void;
  source(action: FollowUp): void;
}

type Entry = { at: number } & (
  | { kind: "笔记"; note: NoteRecord; category: Material; explicit: boolean }
  | { kind: "附件"; file: AttachmentRecord; category: Material }
  | { kind: "会议"; event: CalendarEventItem; minutes?: NoteRecord }
  | { kind: "阶段"; title: string; received?: boolean }
  | { kind: "待办" | "已完成"; action: FollowUp; status: string }
);

function classify(text: string): Material | undefined {
  if (/访谈|纪要|路演|会议记录|专家交流|interview|(?:^|[^a-z])(?:meetings?|minutes)(?![a-z])/i.test(text)) return "访谈纪要";
  if (/财务|财报|财测|业绩|审计报告|损益表|资产负债表|利润表|现金流|估值模型|收入测算|营收预测|财务假设|现金流量表|financial|balance[ _-]*sheet|cash[ _-]*flow|(?:^|[^a-z])(?:p&l|dcf)(?![a-z])/i.test(text)) return "财务";
  if (/商业计划|融资计划书|项目推介|business[ _-]*plan|pitch[ _-]*deck|(?:^|[^a-z])bp(?:v\d|(?![a-z]))/i.test(text)) return "BP";
  if (/尽调|尽职调查|资料清单|due[ _-]*diligence|(?:^|[^a-z])(?:[flct]?ddq?|data[ _-]*room)(?![a-z])/i.test(text)) return "尽调";
  if (/行研|研报|行业研究|行业报告|行业分析|市场研究|市场分析|研究报告|research|market[ _-]*(?:report|analysis)/i.test(text)) return "行研";
}

// Specific file names take precedence over broad folders and inferred note types.
function category(item: NoteRecord | AttachmentRecord): Material {
  const note = "docType" in item ? item : undefined;
  const named = "title" in item
    ? classify(item.title) || (item.title !== item.basename && classify(item.basename)) || classify(item.rawType)
    : classify(item.name);
  if (named) return named;
  if (note?.docType === "meeting" || note?.docType === "expert") return "访谈纪要";
  const folder = classify(item.path);
  if (folder) return folder;
  if (note?.docType === "bp") return "BP";
  if (note?.docType === "dd") return "尽调";
  if (note?.docType === "research" || item.bucket === "research") return "行研";
  return "其他";
}

// Date-only fields are local calendar days, not UTC timestamps. Do not roll invalid days into the next month.
function dayTime(day: string): number {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return 0;
  const date = new Date(`${day}T00:00:00`);
  return localDay(date) === day ? date.getTime() : 0;
}

function timestamp(ms: number): number {
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : 0;
}

function entries(plugin: CdhDealHubPlugin, company: CompanyEntity, tab: Tab, term: string): Entry[] {
  const result: Entry[] = [];
  const linked = new Map<string, NoteRecord>();
  const matches = (text?: string) => text?.toLowerCase().includes(term);
  const dateQuery = /^[\d-]+$/.test(term);
  const noteMatches = (n: NoteRecord) => matches(n.title) || matches(n.path) || matches(n.member) ||
    matches(n.rawType) || matches(DOC_TYPE_LABELS[n.docType]) || n.tags?.some(matches);
  const add = (entry: Entry) => {
    if (term && !matches(entry.kind) && !(dateQuery && entry.at && matches(localDay(new Date(entry.at)))) &&
        !("category" in entry && matches(entry.category))) {
      switch (entry.kind) {
        case "笔记": if (!noteMatches(entry.note)) return; break;
        case "附件": if (!matches(entry.file.name) && !matches(entry.file.path) && !matches(entry.file.member)) return; break;
        case "会议": if (!matches(entry.event.summary) && !matches(entry.event.location) &&
          !(entry.minutes && (matches("访谈纪要") || noteMatches(entry.minutes)))) return; break;
        case "阶段": if (!matches(entry.title) && !matches(entry.received ? "本机收到" : "本机调整")) return; break;
        default: if (!matches(entry.action.text) && !matches(entry.action.source?.label)) return;
      }
    }
    result.push(entry);
  };

  const meetings = plugin.feed.available ? plugin.meetings.forProject(company.key, plugin.calendarData.events, plugin.engine) : [];
  for (const event of meetings) {
    if (plugin.settings.hideHolidayCalendars && event.isHoliday) continue;
    const path = event.review?.state === "linked" ? event.review.path : undefined;
    const minutes = path ? plugin.engine.getNote(path) : undefined;
    if (minutes) linked.set(minutes.path, minutes);
    if (tab === "timeline") add({ kind: "会议", event, minutes, at: timestamp(event.startMs) || dayTime(event.dateStr) });
  }
  const addNote = (note: NoteRecord, category: Material) => {
    const explicit = note.hasExplicitDate ? dayTime(note.date) : 0;
    add({ kind: "笔记", note, category, explicit: !!explicit, at: explicit || timestamp(note.mtime) });
  };
  for (const note of company.notes) {
    if (!linked.has(note.path)) addNote(note, category(note));
  }
  for (const file of company.attachments) add({ kind: "附件", file, category: category(file), at: timestamp(file.mtime) });
  if (tab === "materials") {
    // A confirmed link can point outside the project's folder. List it once, with its own note date.
    for (const note of linked.values()) addNote(note, "访谈纪要");
  } else {
    const mode = plugin.getVaultMode();
    for (const change of plugin.work.state.stages) {
      if (change.key !== company.key) continue;
      const from = getStageMeta(mode, change.from)?.shortLabel;
      const to = getStageMeta(mode, change.to)?.shortLabel;
      if (from && to) add({ kind: "阶段", title: `从「${from}」调整为「${to}」`, received: change.received, at: timestamp(change.at) });
    }
    for (const action of plugin.settings.followUps[company.key] ?? []) {
      const time = !action.completedAt && plugin.work.plan.time(company.key, action);
      const at = action.completedAt ? timestamp(action.completedAt) : time ? new Date(`${action.due}T${time}:00`).getTime() : dayTime(action.due);
      if (at || (!action.completedAt && !action.due)) {
        const state = plugin.work.plan.state(company.key, action.id);
        const status = [time, state === "doing" ? "" : actionStateLabels[state]].filter(Boolean).join(" · ");
        add({ kind: action.completedAt ? "已完成" : "待办", action, at, status });
      }
    }
  }
  return result.sort((a, b) => b.at - a.at);
}

function renderEntry(host: HTMLElement, entry: Entry, actions: Actions, today: string): void {
  const row = host.createDiv({ cls: "cdh-trail-row", attr: { "data-kind": entry.kind } });
  const meta = row.createDiv({ cls: "cdh-trail-meta" });
  const day = entry.at ? localDay(new Date(entry.at)) : entry.kind === "待办" ? "未排期" : "日期未知";
  const date = meta.createSpan({ text: day, cls: "cdh-note-date" });
  const describe = (...labels: string[]) => meta.createSpan({ text: labels.filter(Boolean).join(" · ") });
  const title = (label: string) => row.createEl("button", { cls: "cdh-trail-title", text: label });
  const document = (path: string, name: string) => {
    const open = title(name);
    open.setAttribute("title", path);
    open.setAttribute("aria-label", `打开原件：${name}`);
    open.addEventListener("click", e => actions.open(path, e.metaKey || e.ctrlKey));
    actions.material(meta, path, name);
    if (canPreview(path)) {
      row.createEl("button", { cls: "cdh-link-btn cdh-trail-preview", text: "预览",
        attr: { "aria-label": `预览：${name}`, "aria-haspopup": "dialog" } })
        .addEventListener("click", () => actions.preview(path));
    }
  };
  switch (entry.kind) {
    case "笔记": {
      const n = entry.note;
      describe(entry.explicit ? "笔记日期" : "笔记修改", entry.category, n.member, n.needsReview ? "待核" : "");
      document(n.path, n.title || n.basename || n.path);
      break;
    }
    case "附件": {
      const f = entry.file;
      describe("附件修改", entry.category, f.member, Number.isFinite(f.size) ? formatFileSize(f.size) : "");
      document(f.path, f.name || f.path);
      break;
    }
    case "会议": {
      const { event, minutes } = entry;
      describe(event.archived ? "历史会议" : event.allDay ? "全天会议" : "会议", event.allDay ? "" : event.startTime,
        event.review?.state === "linked" && !minutes ? "关联纪要暂不可用" : event.review ? reviewLabel(event.review.state) : "");
      const meeting = title(event.summary || "未命名会议");
      meeting.addEventListener("click", () => actions.meeting(event));
      if (minutes) document(minutes.path, `纪要：${minutes.title || minutes.basename || minutes.path}`);
      break;
    }
    case "阶段":
      describe("阶段变更", entry.received ? "本机收到" : "本机调整");
      row.createDiv({ cls: "cdh-trail-stage", text: entry.title });
      break;
    case "待办":
    case "已完成": {
      const late = entry.kind === "待办" && !!entry.at && day < today;
      describe(entry.kind === "已完成" ? "行动已完成" : !entry.at ? "待办" : late ? "待办到期 · 已逾期" : "待办到期", entry.kind === "待办" ? entry.status : "");
      if (late) date.addClass("is-overdue");
      title(entry.action.text).addEventListener("click", () => actions.followUp(entry.action.id));
      if (entry.action.source) row.createEl("button", { cls: "cdh-link-btn cdh-trail-origin", text: "来源",
        attr: { title: entry.action.source.label } }).addEventListener("click", () => actions.source(entry.action));
      break;
    }
  }
}

/** The drawer owns the tab, query and position, including named scenes. */
export function renderProjectTrail(host: HTMLElement, plugin: CdhDealHubPlugin, company: CompanyEntity,
  tab: Tab, query: string, actions: Actions): void {
  const term = query.trim().toLowerCase();
  const items = entries(plugin, company, tab, term);
  const facet = (item: Entry) => tab === "materials" && "category" in item ? item.category : item.kind;
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = facet(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const labels = tab === "timeline" ? timeline : materials;
  const root = host.createDiv({ cls: "cdh-project-trail", attr: { "data-tab": tab } });
  const group = root.createDiv({ cls: "cdh-trail-filters", attr: { role: "group", "aria-label": tab === "timeline" ? "按记录类型筛选" : "按材料类别筛选" } });
  const status = root.createDiv({ cls: "cdh-trail-status cdh-muted-text", attr: { role: "status" } });
  const list = root.createDiv({ cls: "cdh-trail-list" });
  const select = (label: string, page = 1) => {
    group.querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === label)));
    const shown = label === "全部" ? items : items.filter(item => facet(item) === label);
    const size = phone ? 6 : mobile ? 10 : 16;
    const current = Math.min(page, Math.max(1, Math.ceil(shown.length / size)));
    actions.position(label, current);
    list.empty();
    if (!shown.length) {
      status.setText(term ? "没有匹配内容，请换个关键词或类别。" : label !== "全部" ? "本类暂无记录，可切换到全部。" :
        tab === "timeline" ? "暂无项目记录。" : "暂无关联笔记或附件。");
      return;
    }
    status.setText(`${label} · ${shown.length} 条，按日期从新到旧`);
    const today = localDay();
    renderBatch(list, shown, size, item => renderEntry(list, item, actions, today),
      next => actions.position(label, next), current);
  };
  for (const label of ["全部", ...labels]) {
    const count = label === "全部" ? items.length : counts.get(label) ?? 0;
    const button = group.createEl("button", { cls: "cdh-trail-filter", text: `${label} ${count}`, attr: { "data-filter": label } });
    button.addEventListener("click", () => select(label));
  }
  const previous = labels.find(label => label === actions.facet);
  select(previous ?? "全部", actions.page);
}
