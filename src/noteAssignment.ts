import { MarkdownView, parseYaml, TFolder, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { makeCompanyKey, parseNoteRecord, shouldIgnorePath } from "./normalizer";
import { isNoteTemplate } from "./noteTemplates";
import { mobile } from "./runtime";
import type { CompanyEntity, NoteRecord } from "./types";
import { VaultProfile } from "./vaultProfile";

export class AssignmentError extends Error {}
const STALE = "笔记、项目或成员目录已变化。请确认同步完成后重新选择。";
const INVALID = "无法安全识别笔记开头的 YAML。请先在编辑器中检查属性和分隔线。";
const PROTECTED = /^(?:CDH Team|Hub Mobile|00-System|00-Announcement|01-Test|06-团队工作首页|2\. Deal Dashboard|Scripts|1\. Inbox|DealHub-Intake|Recording)$/i;
const UNSAFE_NAME = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

// Never use the board mode, indexed member or YAML owner as a write grant.
function currentProfile(plugin: CdhDealHubPlugin, original: VaultProfile): boolean {
  if (plugin.profile !== original || !original.current || !plugin.engine.isMetadataReady) return false;
  const live = new VaultProfile(plugin.app);
  if (live.ownerRoot !== original.ownerRoot || live.owner !== original.owner || live.team !== original.team ||
      live.preferredOwner !== original.preferredOwner || live.directRoot !== original.directRoot) return false;
  return !live.team || (!!live.ownerRoot && (!live.preferredOwner || live.preferredOwner === live.owner) &&
    plugin.app.vault.getAbstractFileByPath(live.ownerRoot) instanceof TFolder);
}

function reserved(fields?: Record<string, unknown>): boolean {
  return fields?.status === "intake-pending" || (typeof fields?.type === "string" &&
    /^(?:index|project-index|template|模板)$/i.test(fields.type.trim()));
}

/** Metadata-only predicate for the note picker. Recheck on the selected TFile before any I/O. */
export function assignmentCandidate(plugin: CdhDealHubPlugin, note: NoteRecord): TFile | undefined {
  const { app, profile } = plugin, { path } = note;
  if (note.isIndexOrUtility || shouldIgnorePath(path) || !path.endsWith(".md") || path.includes("\\") || UNSAFE_NAME.test(path)) return;
  const parts = path.split("/");
  if (parts.some(p => !p || p.startsWith(".") || p !== p.trim() || PROTECTED.test(p))) return;
  if (profile.team ? !profile.ownerRoot || parts[0] !== profile.ownerRoot : /^[1-9]0-/.test(parts[0])) return;
  const file = app.vault.getFileByPath(path);
  if (!file || file.path !== path || file.extension !== "md" || isNoteTemplate(app, path) ||
      reserved(app.metadataCache.getFileCache(file)?.frontmatter)) return;
  return file;
}

export function canAssignNote(plugin: CdhDealHubPlugin, file: TFile): boolean {
  const note = plugin.engine.getNote(file.path);
  return !!note && assignmentCandidate(plugin, note) === file && currentProfile(plugin, plugin.profile);
}

type Fields = Record<string, unknown>;
type Property = "project" | "hub_project";

function mapping(yaml: string): Fields {
  if (!/^(?![ \t]*(?:#|\r?$))/m.test(yaml)) return {};
  let data: unknown;
  try { data = parseYaml(yaml); }
  catch { throw new AssignmentError(INVALID); }
  if (!data || typeof data !== "object" || Array.isArray(data) || data instanceof Date) throw new AssignmentError(INVALID);
  return data as Fields;
}

// Splice just one property. Serialising the whole map would discard comments,
// quotes, date representations, block scalars and sometimes user-defined values.
function header(text: string) {
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  if (!opening) {
    if (/^\uFEFF?[ \t]*---(?:\s|$)/.test(text)) throw new AssignmentError(INVALID);
    return { fields: {} as Fields, put: (key: Property, value: string) =>
      text.slice(0, bom) + `---${eol}${key}: ${JSON.stringify(value)}${eol}---${eol}` + text.slice(bom) };
  }
  const start = opening[0].length;
  const end = /^---[ \t]*\r?$/gm;
  end.lastIndex = start;
  const close = end.exec(text);
  if (!close) throw new AssignmentError(INVALID);
  const yaml = text.slice(start, close.index);
  const fields = mapping(yaml);
  const put = (key: Property, value: string) => {
    const first = /^( *)(?=[^ #\r\n])/m.exec(yaml);
    const indent = first?.[1] ?? "", offset = (first?.index ?? 0) + indent.length;
    const flow = yaml[offset] === "{";
    const entry = `${key}: ${JSON.stringify(value)}`;
    let next: string;
    if (Object.hasOwn(fields, key)) {
      // Only replace an unambiguous, single-line string. Never consume an
      // anchor, block value, nested key, YAML comment or another flow entry.
      const source = flow ? yaml.slice(offset + 1) : yaml;
      const line = flow ? /^([ \t]*hub_project: )("(?:[^"\\\r\n]|\\.)*")(?=[ \t]*[,}])/ :
        /^( *(?:hub_project|'hub_project'|"hub_project")[ \t]*:[ \t]*)("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\r\n]|'')*'|[^\s!&*'"\[\]{},>|#][^\r\n]*?)(?=[ \t]+#|[ \t]*\r?$)/m;
      const match = line.exec(source);
      if (key !== "hub_project" || typeof fields[key] !== "string" || !match ||
          (!flow && match[1].match(/^ */)![0] !== indent) || mapping(match[0])[key] !== fields[key]) {
        throw new AssignmentError("hub_project 不是可安全替换的单行文本。请先在编辑器中检查此属性。");
      }
      const from = (flow ? offset + 1 : 0) + match.index + match[1].length;
      next = yaml.slice(0, from) + JSON.stringify(value) + yaml.slice(from + match[2].length);
    } else if (flow) {
      next = yaml.slice(0, offset + 1) + entry + (Object.keys(fields).length ? ", " : "") + yaml.slice(offset + 1);
    } else {
      next = indent + entry + eol + yaml;
    }
    if (mapping(next)[key] !== value) throw new AssignmentError(INVALID);
    return text.slice(0, start) + next + text.slice(close.index);
  };
  return { fields, put };
}

function checkEditors(plugin: CdhDealHubPlugin, file: TFile, text: string) {
  for (const { view } of plugin.app.workspace.getLeavesOfType("markdown")) {
    if (!(view instanceof MarkdownView) || view.file !== file || view.getMode() !== "source") continue;
    const buffer = view.editor.getValue();
    if (buffer !== text && buffer !== text.replace(/\r\n/g, "\n")) {
      throw new AssignmentError("编辑器和磁盘内容不一致。请先保存笔记，等待同步后再试。");
    }
  }
}

export const UNDO_SECONDS = 20;
export interface AssignmentPreview {
  path: string;
  title: string;
  from: string;
  key: string;
  name: string;
  property: Property;
  replacing: boolean;
  ownerRoot: string;
  save(confirmed: boolean, active: () => boolean): Promise<() => Promise<void>>;
}

/** Only the chosen note is read. The short-lived undo holds the exact pair of
 * strings in memory, never a saved backup or a mutable frontmatter object. */
export async function previewAssignment(plugin: CdhDealHubPlugin, file: TFile, note: NoteRecord, target: CompanyEntity): Promise<AssignmentPreview> {
  const { app, engine, profile } = plugin;
  const { path, companyKey: card } = note, { key, name } = target;
  const validate = () => {
    const current = engine.getNote(path), project = engine.getCompany(key);
    if (!currentProfile(plugin, profile) || !current || assignmentCandidate(plugin, current) !== file ||
        !key || !name || UNSAFE_NAME.test(name) || makeCompanyKey(name) !== key || project?.name !== name ||
        !project.notes.some(n => n.companyKey === key && !!app.vault.getFileByPath(n.path))) throw new AssignmentError(STALE);
  };
  validate();
  if (mobile && file.stat.size > 4 * 1024 * 1024) throw new AssignmentError("这篇笔记超过 4 MB，请在电脑上归入项目。");
  const before = await app.vault.read(file);
  validate();
  checkEditors(plugin, file, before);
  const { fields, put } = header(before);
  const record = (frontmatter: Fields) => parseNoteRecord(file,
    { tags: app.metadataCache.getFileCache(file)?.tags, frontmatter }, profile);
  const original = record(fields);
  if (reserved(fields) || original.isIndexOrUtility || engine.cardKey(original.companyKey) !== card ||
      original.title !== note.title || file.stat.mtime !== note.mtime) throw new AssignmentError(STALE);
  if (engine.cardKey(original.companyKey) === key) throw new AssignmentError("这篇笔记已在该项目中，无需更改。");
  const property: Property = !original.companyKey && !Object.hasOwn(fields, "project") && !Object.hasOwn(fields, "hub_project") &&
    record({ ...fields, project: name }).companyKey === key ? "project" : "hub_project";
  const changed = record({ ...fields, [property]: name });
  if (changed.companyKey !== key) throw new AssignmentError("无法将这篇笔记准确归入所选项目，请检查项目名称和笔记属性。");
  const after = put(property, name);
  const ownerRoot = profile.team && !profile.preferredOwner ? profile.ownerRoot : "";
  const from = engine.getCompany(original.companyKey)?.name || original.company;
  const save = async (confirmed: boolean, active: () => boolean) => {
    if (ownerRoot && !confirmed) throw new AssignmentError("请确认这是你的成员目录。");
    // The card of the note may have become the chosen one since the preview.
    const stale = () => { validate(); return !active() || engine.getNote(path)?.companyKey !== card; };
    if (stale()) throw new AssignmentError(STALE);
    await app.vault.process(file, text => {
      if (stale() || text !== before || record(fields).companyKey !== original.companyKey || file.stat.mtime !== note.mtime) {
        throw new AssignmentError(STALE);
      }
      checkEditors(plugin, file, text);
      return after;
    });
    const expires = Date.now() + UNDO_SECONDS * 1000;
    return async () => {
      validate();
      if (!active() || Date.now() >= expires) throw new AssignmentError("撤销时间已过。");
      await app.vault.process(file, text => {
        validate();
        if (!active() || Date.now() >= expires || text !== after) throw new AssignmentError("撤销已过期或笔记已有新修改，未覆盖当前内容。");
        checkEditors(plugin, file, text);
        return before;
      });
    };
  };
  return { path, title: original.title, from, key, name, property, replacing: Object.hasOwn(fields, property), ownerRoot, save };
}
