import { TFolder, type App, type TFile } from "obsidian";
import type { CalendarEventItem } from "./calendarService";
import { cleanCompanyDisplay, detectBucket, detectSpace, extractCompany, makeCompanyKey, shouldIgnorePath } from "./normalizer";
import { assertTemplateCurrent, fillTemplate, isNoteTemplate, readNoteTemplate, type NoteTemplate } from "./noteTemplates";
import { portableName } from "./runtime";
import type { BucketId, CompanyEntity } from "./types";
import { localDay } from "./ui";
import { VaultProfile } from "./vaultProfile";

export const NOTE_TYPES = {
  note: { label: "项目笔记", type: "project-note", sections: [] },
  meeting: { label: "会议纪要", type: "meeting-minutes", sections: ["会议要点", "待核实问题", "下一步"] },
  diligence: { label: "尽调访谈", type: "due-diligence", sections: ["访谈记录", "证据与分歧", "待补材料"] },
  research: { label: "研究记录", type: "research-note", sections: ["研究问题", "依据与验证", "结论与下一步"] },
} as const;
export type ProjectNoteKind = keyof typeof NOTE_TYPES;
export interface ProjectNoteSeed { kind?: ProjectNoteKind; date?: string; source?: string; meeting?: CalendarEventItem }
export interface NoteRequest {
  kind: ProjectNoteKind;
  title: string;
  date: string;
  folder: string;
  source?: string;
  template?: NoteTemplate;
  // Only the reviewed additions cross into the renderer, never an invitation or action record.
  minutes?: {
    time?: string;
    previous?: { path: string; file: TFile; mtime: number; link: string };
    topics?: readonly string[];
  };
}
export interface CreatedProjectNote { file: TFile; cursor: number }
interface Destination { folder: string; existing: boolean }

// Use physical ownership, never the active board mode, stage or frontmatter owner.
const BUCKETS: Record<BucketId, [string, string]> = {
  active: ["01-在手项目", "Active Deals"], pipeline: ["02-项目储备", "Deal Pipeline"],
  research: ["03-行业研究", "Industry Research"], internal: ["04-内部事务", "Internal"],
  portfolio: ["05-投后管理", "Portfolio"], lp: ["06-LP关系", "LP Relations"],
  dropped: ["07-已放弃项目", "Dropped Deals"], weekly_pb: ["04-内部事务", "Internal"], other: ["04-内部事务", "Project Notes"],
};
/** The folders of a shared and of a private vault that hold the same kind of notes. */
export const FOLDER_PAIRS = Object.values(BUCKETS).slice(0, 7);
const ARCHIVE = /^(?:\d+[. _-]*)?(?:归档|已归档|历史交接|废弃|archives?|archived|templates?|模板)(?:$|[. _-])/i;

function writableFolder(app: App, folder: string, profile: VaultProfile): boolean {
  const parts = folder.split("/");
  if (parts.some(p => !p || p.startsWith(".") || p !== p.trim() || /[\\\x00-\x1f]/.test(p) || ARCHIVE.test(p))) return false;
  if (shouldIgnorePath(`${folder}/`) || parts.some(p => /^(?:Hub Mobile|00-System|CDH Team)$/i.test(p)) ||
      isNoteTemplate(app, `${folder}/`)) return false;
  if (profile.team) return !!profile.ownerRoot && parts[0] === profile.ownerRoot && /^0[1-7]-/.test(parts[1] ?? "");
  return !/^(?:1\. Inbox|Recording|06-团队工作首页)$/i.test(parts[0]) && !/^[1-9]0-/.test(parts[0]);
}

function belongsTo(project: CompanyEntity, path: string, profile: VaultProfile): boolean {
  const attribution = extractCompany(path, detectBucket(path), detectSpace(path), { project: project.name }, [], profile);
  return attribution.companyKey === project.key;
}

/** A project without a note exists only in the form that writes its first one. Its name is what its folder can be called. Nothing if the index would not
 * take that for a project, or if a team vault, of which this device knows whose folder to use, has not arrived completely. */
export function draftProject(profile: VaultProfile, raw: string, sector = "Others", subsector = ""): CompanyEntity | undefined {
  const typed = raw.length > 80 || /[\x00-\x1f]/.test(raw) || (!profile.team && !profile.personal && profile.preferredOwner) ? "" : cleanCompanyDisplay(raw);
  const name = typed && profile.canonicalCompany(portableName(typed)), key = makeCompanyKey(name);
  if (key.length < 2) return;
  return { key, name, aliases: [], primaryBucket: "pipeline", buckets: ["pipeline"], primarySpace: "Deals", spaces: ["Deals"], members: [], sector, subsector,
    noteCount: 0, attachmentCount: 0, latestDate: "", latestDateMs: 0, earliestDate: "", stageNote: "", hasConflict: false, isCrossMember: false, needsReviewCount: 0, notes: [], attachments: [] };
}

const pipelineRoot = (profile: VaultProfile) => profile.team ? `${profile.ownerRoot}/${BUCKETS.pipeline[0]}` : BUCKETS.pipeline[1];

/** The finer sectors this vault has folders for. */
export function subsectors(app: App, profile: VaultProfile, sector: string): string[] {
  const path = `${pipelineRoot(profile)}/${portableName(sector)}`, folder = app.vault.getAbstractFileByPath(path);
  return folder instanceof TFolder ? folder.children.filter(item => item instanceof TFolder && !/^(?:[【_]|访谈|file|image)/i.test(item.name) && writableFolder(app, `${path}/${item.name}`, profile))
    .map(item => item.name).sort() : [];
}

/** Only already indexed directories of this project, or a single proposed
 * project directory when all the originals are in another member's tree. */
export function projectDestinations(app: App, profile: VaultProfile, project: CompanyEntity, source?: string): Destination[] {
  const vault = app.vault;
  if (!profile.current || (profile.team && (!profile.ownerRoot ||
      (profile.preferredOwner && profile.preferredOwner !== profile.owner) ||
      !(vault.getAbstractFileByPath(profile.ownerRoot) instanceof TFolder)))) return [];
  const choices = new Map<string, Destination>();
  let preferred = "";
  for (const note of project.notes) {
    if (note.companyKey !== project.key || note.isIndexOrUtility) continue;
    const parts = note.path.split("/");
    parts.pop();
    const archive = parts.findIndex(s => ARCHIVE.test(s));
    if (archive >= 0) parts.length = archive;
    const folder = parts.join("/");
    if (source === note.path) preferred = folder;
    if (choices.has(folder) || !writableFolder(app, folder, profile) || !belongsTo(project, `${folder}/note.md`, profile)) continue;
    if (!(vault.getAbstractFileByPath(folder) instanceof TFolder)) continue;
    const file = vault.getFileByPath(note.path);
    // A reassigned note may still live in another project's directory.
    // Changing Hub membership never makes that old folder a write target.
    if (!file || app.metadataCache.getFileCache(file)?.frontmatter?.hub_project) continue;
    choices.set(folder, { folder, existing: true });
  }
  if (choices.size) {
    const first = choices.get(preferred);
    if (!first) return [...choices.values()];
    choices.delete(preferred);
    return [first, ...choices.values()];
  }
  const roots = BUCKETS[project.primaryBucket];
  let base = profile.team ? `${profile.ownerRoot}/${roots[0]}` : roots[1];
  if (project.primaryBucket === "pipeline" && (!profile.team || /^(20|30)-/.test(profile.ownerRoot))) {
    base += `/${portableName(project.sector || "Others")}`;
    if (project.subsector) base += `/${portableName(project.subsector)}`;
  }
  const folder = `${base}/【${portableName(project.name)}】`;
  if (!writableFolder(app, folder, profile) || !belongsTo(project, `${folder}/note.md`, profile)) return [];
  const entry = vault.getAbstractFileByPath(folder);
  return !entry || entry instanceof TFolder ? [{ folder, existing: !!entry }] : [];
}

function noteTitle(project: CompanyEntity, request: NoteRequest): string {
  return request.title.trim().replace(/\.md$/i, "").trim() || `${project.name} · ${NOTE_TYPES[request.kind].label}`;
}

export function projectNoteName(project: CompanyEntity, request: NoteRequest): string {
  const base = portableName(noteTitle(project, request));
  // These suffixes identify non-project utility files in the Hub's index.
  return `${request.date} ${base}${/(索引|协作入口)$/.test(base) ? " · 笔记" : ""}`;
}

function validateNote(request: NoteRequest) {
  if (!Object.hasOwn(NOTE_TYPES, request.kind) || !/^\d{4}-\d\d-\d\d$/.test(request.date) ||
      localDay(new Date(`${request.date}T12:00:00`)) !== request.date ||
      request.date < "2018-01-01" || request.date > "2035-12-31") throw new Error("请选择有效的笔记日期（2018 至 2035 年）。");
}

/** Recheck the same project and physical permissions after asynchronous work,
 * including the wait for vault.create before an occurrence can be linked. */
export function assertNoteProject(app: App, original: VaultProfile, project: CompanyEntity,
  live: CompanyEntity | undefined, request: NoteRequest): asserts live is CompanyEntity {
  const profile = new VaultProfile(app);
  if (!live || live.key !== project.key || live.name !== project.name || !original.current ||
      original.owner !== profile.owner || original.ownerRoot !== profile.ownerRoot || original.team !== profile.team ||
      original.preferredOwner !== profile.preferredOwner || original.directRoot !== profile.directRoot) {
    throw new Error("项目、仓库或成员目录已变化。请重新打开档案。");
  }
  if (request.minutes?.topics && (!original.personal || !profile.personal || profile.team)) {
    throw new Error("只有个人库可以写入未完成事项。请取消勾选后再试。");
  }
}

function checkPrevious(app: App, previous: NonNullable<NoteRequest["minutes"]>["previous"], path: string): void {
  if (!previous) return;
  const { file } = previous;
  if (file.path !== previous.path || app.vault.getFileByPath(previous.path) !== file || file.stat.mtime !== previous.mtime ||
      isNoteTemplate(app, file.path) || app.fileManager.generateMarkdownLink(file, path) !== previous.link) {
    throw new Error("上次纪要或链接已变化，请取消勾选或重新打开简报。");
  }
}

/** The picker and creator share one Markdown renderer. */
export function renderProjectNote(app: App, project: CompanyEntity, request: NoteRequest, path: string) {
  validateNote(request);
  const item = NOTE_TYPES[request.kind];
  const fields: Record<string, string> = { project: project.name, title: noteTitle(project, request), date: request.date, type: item.type };
  if (project.primarySpace === "Deals" && project.sector && project.sector !== "Others") {
    fields.sector = project.sector;
    if (project.subsector) fields.subsector = project.subsector;
  }
  const custom = request.template && fillTemplate(app, request.template, fields.title, fields.project, fields.date);
  const lines = ["---", ...Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)];
  if (custom) lines.push(...custom.fields);
  lines.push("---", "");
  if (request.source) {
    const source = app.vault.getFileByPath(request.source);
    if (!source || isNoteTemplate(app, request.source)) throw new Error("关联的笔记不可用，请重新选择。");
    lines.push(`相关笔记：${app.fileManager.generateMarkdownLink(source, path)}`, "");
  }
  if (request.kind === "meeting" && request.minutes) {
    const { time, previous, topics } = request.minutes;
    if (time) lines.push(`会议时间：${time}`, "");
    if (previous) {
      checkPrevious(app, previous, path);
      lines.push(`上次纪要：${previous.link}`, "");
    }
    if (topics?.length) {
      lines.push("未完成事项：");
      for (const topic of topics) lines.push(`- ${topic}`);
      lines.push("");
    }
  }
  if (custom) {
    const body = custom.body.endsWith("\n") ? custom.body : `${custom.body}\n`;
    // Prefer a blank line following a heading. Never land in the YAML,
    // overwrite existing text, or count the optional backlink as body.
    const heading = /^#{1,6}[ \t]+.*\n(?=\n|$)/m.exec(body);
    const end = heading ? heading.index + heading[0].length : body.length;
    let cursor = lines.length;
    for (let i = 0; i < end; i++) if (body[i] === "\n") cursor++;
    return { content: `${lines.join("\n")}\n${body}`, cursor };
  }
  if (item.sections.length) lines.push(`## ${item.sections[0]}`, "");
  const cursor = lines.length;
  lines.push("");
  for (const section of item.sections.slice(1)) lines.push("", `## ${section}`, "", "");
  return { content: lines.join("\n") + "\n", cursor };
}

/** Atomic Markdown creation: metadata, template and optional backlink are all
 * present in the first version. No modify/append, including on name conflicts. */
export async function createProjectNote(app: App, original: VaultProfile, project: CompanyEntity,
  request: NoteRequest, current: () => CompanyEntity | undefined): Promise<CreatedProjectNote> {
  const vault = app.vault;
  validateNote(request);
  const validate = () => {
    const live = current();
    assertNoteProject(app, original, project, live, request);
    if (request.source && (!vault.getFileByPath(request.source) || !live.notes.some(n => n.path === request.source && n.companyKey === live.key))) {
      throw new Error("关联的笔记已移动或不再属于这个项目，请重新选择。");
    }
    const previous = request.minutes?.previous;
    if (previous) {
      // Historical minutes can be linked even when their archive is not a write destination.
      const { path } = previous;
      if (shouldIgnorePath(path) || /(?:^|\/)(?:CDH Team|Hub Mobile|00-System|1\. Inbox|Recording|DealHub-Intake)\//i.test(path) ||
          (original.team ? !path.startsWith(`${original.ownerRoot}/`) : /^[1-9]0-/.test(path)) ||
          !live.notes.some(note => note.path === path && note.companyKey === live.key &&
            !note.isIndexOrUtility && note.stageNote !== "intake-pending")) {
        throw new Error("上次纪要不在可用的项目目录，请取消勾选或重新打开简报。");
      }
    }
    if (request.template) {
      assertTemplateCurrent(app, original, request.template);
      if (`${request.folder}/`.startsWith(`${request.template.folder}/`)) throw new Error("请勿将项目笔记保存到模板目录。");
    }
    const choice = projectDestinations(app, original, live, request.source).find(d => d.folder === request.folder);
    if (!choice) throw new Error("保存位置不可用。请重新打开项目并确认目录。");
    return choice;
  };
  const choice = validate();
  const stem = projectNoteName(project, request);
  let path = `${request.folder}/${stem}.md`;
  // The adapter may already contain a synced file missing from the in-memory tree.
  for (let n = 2; vault.getAbstractFileByPath(path) || await vault.adapter.exists(path); n++) {
    path = `${request.folder}/${stem} (${n}).md`;
  }
  validate();
  if (request.template) {
    const { folder, path: source } = request.template;
    request = { ...request, template: await readNoteTemplate(app, original, folder, source, request.template) };
    validate();
  }
  if (!belongsTo(project, path, original)) throw new Error("当前目录无法正确关联这个项目，请改选其他目录。");
  const { content, cursor } = renderProjectNote(app, project, request, path);
  if (!choice.existing) {
    let parent = "";
    for (const part of choice.folder.split("/")) {
      parent = parent ? `${parent}/${part}` : part;
      const entry = vault.getAbstractFileByPath(parent);
      if (entry instanceof TFolder) continue;
      if (entry || (original.team && parent === original.ownerRoot)) throw new Error("目录不可用，请核对位置和同步状态。");
      await vault.createFolder(parent);
      validate();
    }
    checkPrevious(app, request.minutes?.previous, path);
  }
  const file = await vault.create(path, content);
  return { file, cursor };
}
