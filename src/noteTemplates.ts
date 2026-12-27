import { moment, parseYaml, TFolder, type App, type TFile } from "obsidian";
import { shouldIgnorePath } from "./normalizer";
import { VaultProfile } from "./vaultProfile";

const CONVENTIONAL = /^(?:\d+[. _-]*)?(?:templates?|模板)(?:$|[. _-])/i;
const MAX_BYTES = 64 * 1024;
const CHANGED = "模板已移动或更改，请重新选择并核对预览。";

// Core Templates has no public settings API. Keep this optional, read-only
// adapter separate from discovery; never read another profile's config files.
interface Options { folder?: string; dateFormat?: string; timeFormat?: string }
function coreOptions(app: App): Options {
  type Plugin = { instance?: { options?: Options } };
  const { internalPlugins } = app as App & { internalPlugins?: {
    getPluginById?(id: string): Plugin | null; plugins?: { templates?: Plugin };
  } };
  try {
    const plugin = internalPlugins?.getPluginById?.("templates") ?? internalPlugins?.plugins?.templates;
    return plugin?.instance?.options ?? {};
  } catch {
    // A disabled or unavailable core plugin must not block the built-ins.
    return {};
  }
}

function coreFolder(app: App): string {
  const folder = coreOptions(app).folder;
  return typeof folder === "string" ? folder.replace(/\/+$/, "") : "";
}

/** Exclusion check for association and destinations. No tree walk or file I/O. */
export function isNoteTemplate(app: App, path: string): boolean {
  const configured = coreFolder(app);
  if (configured && path.startsWith(`${configured}/`)) return true;
  return /(?:^|\/)(?:\d+[. _-]*)?(?:templates?|模板)(?:\/|[. _-][^/]*\/)/i.test(path);
}

const SHARED_ROOTS = ["00-System/模板", "00-System/Templates"];

function allowed(profile: VaultProfile, path: string): boolean {
  // Only these two shared libraries are readable inside the system tree.
  // They are seeded explicitly, never discovered by traversing 00-System.
  const shared = profile.team && SHARED_ROOTS.some(root => path === root || path.startsWith(`${root}/`));
  if (!shared && !/^Templates(?:\/|$)/.test(path) && shouldIgnorePath(`${path}/`)) return false;
  return path.split("/").every((part, i) => part && part === part.trim() && !/^[.]|[\\:\x00-\x1f]/.test(part) &&
    !(part.toLowerCase() === "00-system" && !(shared && i === 0)) &&
    !/^(?:Hub Mobile|CDH Team|1\. Inbox|Recording|Scripts|06-团队工作首页)$/i.test(part) &&
    (!/^[1-9]0-/.test(part) || (i === 0 && profile.team && part === profile.ownerRoot)));
}

function checkProfile(app: App, profile: VaultProfile): void {
  const live = new VaultProfile(app);
  if (!profile.current || live.team !== profile.team || live.ownerRoot !== profile.ownerRoot ||
      live.preferredOwner !== profile.preferredOwner || (live.team && (!live.ownerRoot ||
      (live.preferredOwner && live.preferredOwner !== live.owner)))) throw new Error("成员目录已变化，请重新打开项目。");
}

/** Traverse in-memory children only when the picker opens. A deeper folder can
 * always be selected directly, even if the initial listing reached its limit. */
function browse(profile: VaultProfile, start: TFolder, folders: boolean) {
  const queue = [start];
  const paths: string[] = [];
  let remaining = 12000;
  for (let i = 0; i < queue.length; i++) {
    for (const entry of queue[i].children) {
      if (--remaining < 0 || paths.length >= (folders ? 64 : 200)) return { paths, limited: true };
      if (entry instanceof TFolder) {
        if (!allowed(profile, entry.path)) continue;
        if (folders && CONVENTIONAL.test(entry.name)) paths.push(entry.path);
        else queue.push(entry);
      } else if (!folders && /\.md$/i.test(entry.name) && allowed(profile, entry.path)) paths.push(entry.path);
    }
  }
  return { paths, limited: false };
}

export function templateFolders(app: App, profile: VaultProfile) {
  checkProfile(app, profile);
  const list = browse(profile, app.vault.getRoot(), true);
  const preferred = [coreFolder(app), ...(profile.team ? SHARED_ROOTS : []), "Templates", "模板"]
    .filter(path => path && allowed(profile, path) && app.vault.getAbstractFileByPath(path) instanceof TFolder);
  list.paths = [...new Set([...preferred, ...list.paths.sort()])];
  return list;
}

function templateRoot(app: App, profile: VaultProfile, folder: string): TFolder {
  checkProfile(app, profile);
  const entry = allowed(profile, folder) && app.vault.getAbstractFileByPath(folder);
  if (!(entry instanceof TFolder) || entry.path !== folder || (profile.team && !folder.startsWith(`${profile.ownerRoot}/`) &&
      !isNoteTemplate(app, `${folder}/`))) throw new Error("请指定本库内可用的模板目录。团队库仅支持本人目录或公共模板目录。");
  return entry;
}

export function templateFiles(app: App, profile: VaultProfile, folder: string) {
  const list = browse(profile, templateRoot(app, profile, folder), false);
  list.paths.sort();
  return list;
}

interface Variable { name: string; format?: string }
export interface NoteTemplate {
  folder: string; path: string; file: TFile; mtime: number; raw: string;
  properties: Record<string, unknown>; body: string; variables: Variable[];
}

function sourceFile(app: App, profile: VaultProfile, folder: string, path: string): TFile {
  templateRoot(app, profile, folder);
  const file = path.startsWith(`${folder}/`) && allowed(profile, path) && /\.md$/i.test(path) && app.vault.getFileByPath(path);
  if (!file || file.path !== path) throw new Error(CHANGED);
  if (file.stat.size > MAX_BYTES) throw new Error("模板超过 64 KB，请选择较小的 Markdown 文件。");
  return file;
}

export function assertTemplateCurrent(app: App, profile: VaultProfile, template: NoteTemplate): void {
  const file = sourceFile(app, profile, template.folder, template.path);
  if (file !== template.file || file.stat.mtime !== template.mtime) throw new Error(CHANGED);
}

function plainMarkdown(text: string): void {
  if (/<%|%>|<\?|\{%|\{#|\{\{\{|\}\}\}|\0|<\s*\/?[a-z][\w:-]*(?:\s|\/?>)|!\[|(?:obsidian|file|data):\/\/|(?:java|vb)script:|(?:```|~~~)[ \t]*[.{]?(?:dataview|js\b|javascript|templater|button|meta-bind|run-|execute|tasks\b)|`[ \t]*\$?=/i.test(text)) {
    throw new Error("请选择纯 Markdown 模板，不支持 Templater、脚本、动态查询、HTML 或嵌入内容。");
  }
}

function propertiesOf(yaml: string): Record<string, unknown> {
  if (!yaml.trim()) return {};
  if (yaml.length > 12288 || /(?:^|[\s,[{])(?:[&*!]\S|<<\s*:)/m.test(yaml)) throw new Error("请简化模板属性，不支持 YAML 引用、锚点或自定义类型。");
  let fields: unknown;
  try { fields = parseYaml(yaml); }
  catch { throw new Error("模板开头的 YAML 属性格式有误，请检查缩进、引号和重复字段。"); }
  if (!fields || typeof fields !== "object" || (Object.getPrototypeOf(fields) !== null && Object.getPrototypeOf(fields) !== Object.prototype)) {
    throw new Error("模板开头必须是 YAML 属性列表。");
  }
  return fields as Record<string, unknown>;
}

/** Tokenize before parsing YAML. User-supplied text is only ever substituted
 * into parsed values, never into YAML syntax, keys or another expression. */
export async function readNoteTemplate(app: App, profile: VaultProfile, folder: string, path: string,
  reviewed?: NoteTemplate): Promise<NoteTemplate> {
  const file = sourceFile(app, profile, folder, path);
  const mtime = file.stat.mtime;
  let raw: string;
  try { raw = await app.vault.read(file); }
  catch { throw new Error("无法读取模板，请检查文件是否已同步到本机。"); }
  if (raw.length > MAX_BYTES || (raw.length > MAX_BYTES / 3 && new Blob([raw]).size > MAX_BYTES)) throw new Error("模板超过 64 KB，请选择较小的 Markdown 文件。");
  if (reviewed && (reviewed.file !== file || reviewed.raw !== raw)) throw new Error(CHANGED);
  const variables: Variable[] = [];
  // Translate two literal spellings only. No plugin calls, expressions,
  // offsets, evaluation or access to the active note's metadata.
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
    .replace(/<%[ \t]*tp\.file\.title[ \t]*%>/g, "{{title}}")
    .replace(/<%[ \t]*tp\.date\.now\([ \t]*(["'])([^"'\\{}<>%\r\n]{1,80})\1[ \t]*\)[ \t]*%>/g,
      (_, quote, format: string) => `{{date:${format}}}`);
  plainMarkdown(text);
  if (/[\uE000\uE001]/.test(text)) throw new Error("模板中含有不支持的特殊字符。");
  const marked = text.replace(/\{\{[ \t]*(title|project|date|time)(?::([^{}\r\n]{1,80}))?[ \t]*\}\}/g,
    (token, name: string, format?: string) => {
      if (format && (name === "title" || name === "project" || !format.trim())) return token;
      if (variables.length >= 256) throw new Error("模板变量过多，请精简为 256 处以内。");
      return `\uE000${variables.push({ name, format }) - 1}\uE001`;
    });
  if (/\{\{|\}\}/.test(marked)) throw new Error("模板变量有误。仅支持 {{title}}、{{project}}、{{date}}、{{time}} 及日期时间格式。");
  let properties: Record<string, unknown> = {};
  let body = marked;
  if (/^---[ \t]*(?:\n|$)/.test(marked)) {
    const header = /^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(marked);
    if (!header) throw new Error("请用单独一行 --- 结束模板的 YAML 属性。");
    properties = propertiesOf(header[1]);
    body = marked.slice(header[0].length);
  }
  const result = { folder, path, file, mtime, raw, properties, body, variables };
  assertTemplateCurrent(app, profile, result);
  return result;
}

// Never inherit attribution, routing, template identity or private integration
// metadata. Other ordinary Obsidian properties (scalars and lists) survive.
const RESERVED = /^(?:title|type|date|sector|subsector|bucket|space|stage|position|index|isindex|isindexorutility|istemplate|proto|prototype|constructor|项目|公司|成员|模板|索引)$|^(?:project|company|owner|member|hub|cdh|template|sync|calendar|acl|permission|access|visibility|author|creator|createdby|modifiedby|sharewith|private|sourcepath)|(?:secret|password|token|apikey|privatekey)/i;
const ROUTING_TAG = /(?:^|[\s,，;；、])#?(?:项目\/|个人一级投资|personal-primary\b|templates?\b|模板|index\b|索引)/i;

export function fillTemplate(app: App, template: NoteTemplate, title: string, project: string, day: string) {
  const now = new Date();
  const date = new Date(`${day}T12:00:00`);
  date.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
  const options = coreOptions(app);
  const clock = moment.unix(date.getTime() / 1000);
  const values = template.variables.map(({ name, format }) => {
    if (name === "title") return title;
    if (name === "project") return project;
    const pattern = format || (name === "date" ? options.dateFormat || "YYYY-MM-DD" : options.timeFormat || "HH:mm");
    if (typeof pattern !== "string" || pattern.length > 80) throw new Error("请检查模板的日期和时间格式。");
    return clock.format(pattern);
  });
  const expand = (value: string) => {
    const result = value.replace(/\uE000(\d+)\uE001/g, (marker, i: string) => values[Number(i)] ?? marker);
    plainMarkdown(result);
    if (/\{\{|\}\}|[\uE000\uE001]/.test(result)) throw new Error("模板中有无法替换的变量。");
    return result;
  };
  const scalar = (value: unknown) => {
    if (typeof value === "string") return expand(value);
    if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
    if (value instanceof Date) return value.toISOString();
    throw new Error("模板属性仅支持文字、数字、日期、复选框及简单列表。");
  };
  const fields: string[] = [];
  for (const [key, value] of Object.entries(template.properties)) {
    if (RESERVED.test(key.replace(/[\s_.-]/g, ""))) continue;
    if (!/^[\p{L}\p{N}_][\p{L}\p{N} _.-]{0,79}$/u.test(key)) throw new Error("请使用固定的文字或数字作为模板属性名。");
    let property = Array.isArray(value) ? value.map(scalar) : scalar(value);
    if (/^tags?$/i.test(key)) {
      const tags = Array.isArray(property) ? property : typeof property === "string" ? property.split(/[,，;；、]/) : [];
      property = tags.filter(tag => typeof tag === "string" && !ROUTING_TAG.test(tag));
    }
    const name = /^[a-z][a-z_-]*$/i.test(key) && !/^(?:true|false|null|yes|no|on|off)$/i.test(key) ? key : JSON.stringify(key);
    fields.push(`${name}: ${JSON.stringify(property)}`);
  }
  const body = expand(template.body);
  if (/(?:^|\s)#(?:项目\/|个人一级投资|personal-primary\b|templates?\b|模板|index\b|索引)/i.test(body)) {
    throw new Error("模板正文含有项目、模板或索引标签，请移除后重试。");
  }
  return { fields, body };
}
