import type { App } from "obsidian";
import type { DetailTab } from "./HubView";
import type { GraphPlace } from "./RelationshipModal";
import type { VaultMode } from "./types";
import { shouldIgnorePath } from "./normalizer";
import { isNoteTemplate } from "./noteTemplates";

export interface ReadingPlace {
  path: string;
  mtime: number;
  top: number;
  width: number;
  height: number;
  properties?: boolean;
  section?: string;
  offset?: number;
}

export type WorkScene =
  | { kind: "eigen"; key: string; topic: string; label: string; sourcePage: number }
  | { kind: "project"; key: string; tab: DetailTab; desk: boolean; note?: string; reference?: string;
      referenceTop?: number; facet?: string; query: string; page: number; top: number; meetingsOpen: boolean }
  | { kind: "graph"; place: GraphPlace }
  | { kind: "reader"; articles: ReadingPlace[]; active: number };

export interface NamedScene { name: string; scene: WorkScene; at: number }
interface State { items: readonly NamedScene[]; last?: WorkScene }

const LIMIT = 12;
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const MAX_PIXEL = 100_000_000;
const NOTE_ID = "notes:";

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("工作现场的位置无效，请重新打开后再保存。");
}

function text(value: unknown, limit: number, blank = false): value is string {
  return typeof value === "string" && value.length <= limit && !UNSAFE.test(value) && (blank || !!value.trim());
}

function label(value: string): string {
  const name = typeof value === "string" ? value.trim().normalize("NFC") : "";
  if (!text(name, 28) || UNSAFE.test(value) || !/[^\s\u200b-\u200f\ufeff]/.test(name)) {
    throw new Error("请输入 1 到 28 个字的现场名。");
  }
  return name;
}

function allowed(app: App, path: string): boolean {
  if (!text(path, 1024) || !/\.md$/i.test(path) || /[\\:]/.test(path) || shouldIgnorePath(path)) return false;
  const config = app.vault?.configDir;
  if (config && path.toLowerCase().startsWith(`${config.toLowerCase()}/`)) return false;
  return path.split("/").every(part => part && part === part.trim() && !part.startsWith(".") &&
    !/^(?:00-System|Hub Mobile|Scripts|06-团队工作首页)$/i.test(part)) && !isNoteTemplate(app, path);
}

const pixels = (n: number) => Number.isFinite(n) && n >= 0 && n <= MAX_PIXEL;
const pageNumber = (n: number) => Number.isInteger(n) && n >= 1 && n <= 1_000_000;
const timestamp = (n: number) => Number.isFinite(n) && n >= 0 && n <= 8_640_000_000_000_000;

// Whitelist every nested field on both ingress paths. A bad column invalidates
// the whole snapshot; it must never silently shift focus to the other article.
function readArticle(app: App, value: ReadingPlace): ReadingPlace {
  check(value && typeof value === "object" && !Array.isArray(value));
  const { path, mtime, top, width, height, properties, section, offset } = value;
  check(allowed(app, path) && timestamp(mtime) && pixels(top) && pixels(width) && pixels(height));
  const article: ReadingPlace = { path, mtime, top, width, height };
  if (properties !== undefined) { check(typeof properties === "boolean"); article.properties = properties; }
  if (section !== undefined) { check(text(section, 160)); article.section = section; }
  if (offset !== undefined) {
    check(section !== undefined && Number.isFinite(offset) && Math.abs(offset) <= MAX_PIXEL);
    article.offset = offset;
  }
  return article;
}

function readGraph(app: App, value: GraphPlace): GraphPlace {
  check(value && typeof value === "object" && !Array.isArray(value));
  const { key, scope, label, path, node, camera, category, facet, query, group, page, evidencePage, top, sideTop } = value;
  check(text(key, 512) && ["project", "vault", "list"].includes(scope) && text(label, 520));
  const place: GraphPlace = { key, scope, label };
  if (path !== undefined) { check(allowed(app, path)); place.path = path; }
  if (node !== undefined) {
    check(text(node, 1030) && (node.startsWith(NOTE_ID) ? allowed(app, node.slice(NOTE_ID.length)) :
      node === "root" ? scope === "project" : /^(people|links|peers|chain):.+/.test(node)));
    place.node = node;
  }
  if (camera !== undefined) {
    check(camera && typeof camera === "object" && !Array.isArray(camera));
    const { zoom, x, y } = camera;
    check(Number.isFinite(zoom) && zoom >= 0.6 && zoom <= 10 && Number.isFinite(x) && Number.isFinite(y) &&
      Math.abs(x) <= MAX_PIXEL && Math.abs(y) <= MAX_PIXEL);
    place.camera = { zoom, x, y };
  }
  if (category !== undefined) { check(["project", "note", "linked", "people", "chain"].includes(category)); place.category = category; }
  if (facet !== undefined) { check(["incoming", "outgoing", "people", "chain"].includes(facet)); place.facet = facet; }
  if (query !== undefined) { check(text(query, 512, true)); place.query = query; }
  if (group !== undefined) { check(["overview", "people", "links", "chain", "peers", "notes"].includes(group)); place.group = group; }
  if (page !== undefined) { check(pageNumber(page)); place.page = page; }
  if (evidencePage !== undefined) { check(pageNumber(evidencePage)); place.evidencePage = evidencePage; }
  if (top !== undefined) { check(pixels(top)); place.top = top; }
  if (sideTop !== undefined) { check(pixels(sideTop)); place.sideTop = sideTop; }
  return place;
}

function readScene(app: App, value: WorkScene): WorkScene {
  check(value && typeof value === "object" && !Array.isArray(value));
  const { kind } = value;
  if (kind === "eigen") {
    const { key, topic, label, sourcePage } = value;
    check(text(key, 512) && text(topic, 1536) && text(label, 512) && pageNumber(sourcePage));
    return { kind, key, topic, label, sourcePage };
  }
  if (kind === "graph") return { kind, place: readGraph(app, value.place) };
  if (kind === "reader") {
    const { articles, active } = value;
    check(Array.isArray(articles) && articles.length >= 1 && articles.length <= 2 &&
      Number.isInteger(active) && active >= 0 && active < articles.length);
    return { kind, articles: Array.from(articles, article => readArticle(app, article)), active };
  }
  check(kind === "project");
  const { key, tab, desk, note, reference, referenceTop, query, page, top, meetingsOpen } = value;
  check(text(key, 512) && ["notes", "files", "updates", "review", "timeline", "materials"].includes(tab) &&
    typeof desk === "boolean" && text(query, 512, true) && pageNumber(page) && pixels(top) && typeof meetingsOpen === "boolean");
  const scene: WorkScene = { kind, key, tab, desk, query, page, top, meetingsOpen };
  if (value.facet !== undefined) { check(text(value.facet, 30)); scene.facet = value.facet; }
  if (note !== undefined) { check(allowed(app, note)); scene.note = note; }
  if (reference !== undefined) { check(allowed(app, reference)); scene.reference = reference; }
  if (referenceTop !== undefined) { check(reference && pixels(referenceTop)); scene.referenceTop = referenceTop; }
  return scene;
}

// Only called on fresh, bounded snapshots, never on the caller's objects.
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function relocate(scene: WorkScene, move: (path?: string) => string | undefined): WorkScene | undefined {
  if (scene.kind === "eigen") return scene;
  if (scene.kind === "project") {
    const note = move(scene.note), reference = move(scene.reference);
    if (note === scene.note && reference === scene.reference) return scene;
    return { ...scene, note, reference, referenceTop: reference ? scene.referenceTop : undefined };
  }
  if (scene.kind === "graph") {
    const { place } = scene;
    const path = move(place.path);
    // The list stores the same destination as a relation ID, not a file path.
    const source = place.node?.startsWith(NOTE_ID) ? place.node.slice(NOTE_ID.length) : undefined;
    const target = move(source);
    if (path === place.path && target === source) return scene;
    if ((place.path && !path) || (source && !target)) {
      const { key, scope, group, query } = place;
      return { kind: "graph", place: { key, scope, group, query, label: "关系图" } };
    }
    return { kind: "graph", place: { ...place, path, node: target ? NOTE_ID + target : place.node } };
  }
  const { articles } = scene;
  let next: ReadingPlace[] | undefined;
  for (let i = 0; i < articles.length; i++) {
    const article = articles[i];
    const path = move(article.path);
    if (path === article.path) next?.push(article);
    else {
      next ??= articles.slice(0, i);
      if (path) next.push({ ...article, path });
    }
  }
  if (!next) return scene;
  if (next.length) return { kind: "reader", articles: next, active: next.length === 1 ? 0 : scene.active };
}

/** App storage is scoped to this vault on this device. Never resolve paths
 * during startup: the index and even the vault may not yet be ready. */
export class WorkScenes {
  private readonly key: string;
  private state: State = freeze({ items: [] });
  private unreadable = false;

  constructor(private app: App, mode: VaultMode) {
    this.key = `cdh-deal-hub:scenes:${mode}:v1`;
    let stored: State | null;
    try { stored = app.loadLocalStorage(this.key); }
    catch { this.unreadable = true; return; }
    if (stored == null) return;
    try {
      check(Array.isArray(stored.items) && stored.items.length <= LIMIT);
      const items: NamedScene[] = [];
      for (const item of stored.items) {
        check(item && timestamp(item.at));
        const name = label(item.name);
        check(!items.some(entry => entry.name === name));
        items.push({ name, at: item.at, scene: readScene(app, item.scene) });
      }
      const last = stored.last === undefined ? undefined : readScene(app, stored.last);
      this.state = freeze({ items, last });
    } catch {
      // Never overwrite unreadable scene data on a passive close.
      this.unreadable = true;
    }
  }

  get items(): readonly NamedScene[] { return this.state.items; }
  get last(): WorkScene | undefined { return this.state.last; }

  private commit(items: readonly NamedScene[], last: WorkScene | undefined): void {
    if (this.unreadable) throw new Error("无法读取本机现场，请重新加载后再试。");
    const next = freeze({ items, last });
    try {
      this.app.saveLocalStorage(this.key, next);
      if (JSON.stringify(this.app.loadLocalStorage(this.key)) !== JSON.stringify(next)) throw new Error("storage");
    }
    catch { throw new Error("无法保存本机现场，请检查存储空间后重试。"); }
    this.state = next;
  }

  private find(name: string): NamedScene {
    const target = label(name);
    const item = this.items.find(entry => entry.name === target);
    if (!item) throw new Error("找不到这个现场，请重新选择。");
    return item;
  }

  private available(value: string, current?: NamedScene): string {
    const name = label(value);
    if (this.items.some(entry => entry !== current && entry.name === name)) throw new Error("现场名已存在，请换一个名字。");
    return name;
  }

  save(name: string, scene: WorkScene): void {
    const title = this.available(name);
    if (this.items.length >= LIMIT) throw new Error("已保存 12 个现场，请先移除一个。");
    this.commit([{ name: title, scene: readScene(this.app, scene), at: Date.now() }, ...this.items], this.last);
  }

  rename(name: string, next: string): void {
    const item = this.find(name);
    const title = this.available(next, item);
    if (item.name === title) return;
    this.commit(this.items.map(entry => entry === item ? { ...entry, name: title } : entry), this.last);
  }

  remove(name: string): void {
    const item = this.find(name);
    this.commit(this.items.filter(entry => entry !== item), this.last);
  }

  remember(scene: WorkScene | undefined): void {
    if (scene === undefined && !this.last) return;
    this.commit(this.items, scene === undefined ? undefined : readScene(this.app, scene));
  }

  movePath(from: string, to?: string): void {
    if (!from || from === to || (!this.items.length && !this.last)) return;
    const prefix = `${from}/`;
    const move = (path?: string) => {
      if (!path || (path !== from && !path.startsWith(prefix))) return path;
      if (!to) return;
      const next = to + path.slice(from.length);
      return allowed(this.app, next) ? next : undefined;
    };
    const last = this.last && relocate(this.last, move);
    let items: NamedScene[] | undefined;
    for (let i = 0; i < this.items.length; i++) {
      const entry = this.items[i];
      const scene = relocate(entry.scene, move);
      if (scene === entry.scene) items?.push(entry);
      else {
        items ??= this.items.slice(0, i);
        if (scene) items.push({ ...entry, scene });
      }
    }
    if (items || last !== this.last) this.commit(items ?? this.items, last);
  }
}
