import type { App } from "obsidian";
import type { VaultIndexEngine } from "./indexEngine";
import { cleanCompanyDisplay, makeCompanyKey } from "./normalizer";
import { isNoteTemplate } from "./noteTemplates";
import type { CompanyEntity, NoteRecord } from "./types";
import type { VaultProfile } from "./vaultProfile";
import { NoteNetwork } from "./noteNetwork";

export type RelationGroup = "people" | "links" | "chain" | "peers" | "notes";
export interface RelationEvidence {
  reason: string;
  source: NoteRecord;
  target?: NoteRecord;
}
export interface RelationNode {
  id: string;
  group: RelationGroup;
  label: string;
  name: string;
  projectKey?: string;
  note?: NoteRecord;
  evidence: RelationEvidence[];
}
export type RelationshipGraph = Record<RelationGroup, RelationNode[]> & { limited: boolean; network: NoteNetwork };

/** A project can appear both as a business relationship and as a wikilink.
 * Present it once in the overview, retaining both kinds of evidence. */
export function overviewNodes(graph: RelationshipGraph): RelationNode[] {
  const overview = graph.people.slice(0, 2);
  for (const group of [graph.chain, graph.links]) {
    for (const node of group.slice(0, 2)) {
      const index = node.projectKey ? overview.findIndex(n => n.projectKey === node.projectKey) : -1;
      if (index < 0) { overview.push(node); continue; }
      const previous = overview[index];
      overview[index] = { ...previous, label: `${previous.label} / ${node.label}`, evidence: previous.evidence.concat(node.evidence) };
    }
  }
  return overview.concat(graph.notes.slice(0, 2).filter(node => !node.projectKey));
}

// Only named properties create business edges. In particular, company, tags,
// owners, industry classifications and links never count as a supply claim.
const fields = new Map<string, string>();
for (const [label, names] of Object.entries({
  参与人: "参与者 参与人员 参会人 参会者 参会人员 与会人 与会人员 participant participants attendee attendees",
  联系人: "对接人 contact contacts contactperson contactpersons",
  上游: "上游企业 上游公司 上游厂商 upstream upstreamcompany upstreamcompanies",
  下游: "下游企业 下游公司 下游厂商 downstream downstreamcompany downstreamcompanies",
  供应商: "上游供应商 主要供应商 核心供应商 供应商名单 supplier suppliers vendor vendors keysuppliers upstreamsupplier upstreamsuppliers",
  客户: "下游客户 主要客户 核心客户 客户名单 client clients customer customers keyclients keycustomers downstreamclient downstreamclients downstreamcustomer downstreamcustomers",
})) for (const name of [label, ...names.split(" ")]) fields.set(name, label);

// A list item is already a name; keep its punctuation. In scalar lists,
// commas inside wikilinks (and before legal suffixes) belong to the name.
function* scalarNames(text: string): Generator<string> {
  let start = 0;
  for (const part of text.matchAll(/\[\[[^\]\n]*\]\]|[,，、;；\n]/g)) {
    if (part[0].length > 1 || (part[0] === "," && /^\s*(?:Inc|Ltd|LLC|Corp|Co)\b/i.test(text.slice(part.index! + 1)))) continue;
    yield text.slice(start, part.index);
    start = part.index! + 1;
  }
  yield text.slice(start);
}

const MAX_NOTES = 512;
const MAX_EVIDENCE = 32;
const MAX_LINK_WORK = 100_000;

function usableNote(app: App, note: NoteRecord) {
  return !note.isIndexOrUtility && !isNoteTemplate(app, note.path) && app.vault.getFileByPath(note.path);
}

/** Opt-in only. No vault enumeration, full text, unresolved stubs or reverse
 * link index. Both endpoints must be indexed, usable notes in this vault. */
export function* buildVaultNetwork(app: App, engine: Pick<VaultIndexEngine, "getNote">,
  project: CompanyEntity): Generator<void, NoteNetwork> {
  const network = new NoteNetwork(project, true);
  const links = app.metadataCache.resolvedLinks;
  let work = 0;
  for (const path in links) {
    if (++work > MAX_LINK_WORK) { network.limited = true; break; }
    if (work % 128 === 0) yield;
    const source = engine.getNote(path);
    if (!source || !usableNote(app, source)) continue;
    for (const dest in links[path]) {
      if (++work > MAX_LINK_WORK) { network.limited = true; return network; }
      if (work % 128 === 0) yield;
      if (path === dest || !(links[path][dest] > 0)) continue;
      const target = engine.getNote(dest);
      if (!target || (!network.files.has(dest) && !usableNote(app, target))) continue;
      network.link(source, target);
      if (network.limited) return network;
    }
  }
  return network;
}

/** One disposable neighborhood. The caller schedules the chunks and can stop
 * advancing the generator when its modal closes. No reverse vault index. */
export function* buildRelationships(app: App, engine: Pick<VaultIndexEngine, "getNote" | "getCompany" | "getAllCompanies">,
  profile: Pick<VaultProfile, "canonicalCompany">, project: CompanyEntity): Generator<void, RelationshipGraph> {
  const graph: RelationshipGraph = { people: [], links: [], chain: [], peers: [], notes: [], limited: false, network: new NoteNetwork(project) };
  const nodes = new Map<string, RelationNode>();
  const own = new Map<string, NoteRecord>();
  const add = (group: RelationGroup, id: string, label: string, name: string, proof: RelationEvidence, projectKey?: string) => {
    const key = `${group}:${id}`;
    let node = nodes.get(key);
    if (!node) {
      if (graph[group].length >= (group === "notes" ? MAX_NOTES * 2 : MAX_NOTES)) { graph.limited = true; return; }
      node = { id: key, group, name, label, evidence: [], projectKey };
      if (group === "notes") node.note = proof.target?.path === id ? proof.target : proof.source;
      nodes.set(key, node);
      graph[group].push(node);
    } else if (node.label !== label) {
      node.label = group === "people" ? "参与人 / 联系人" : "双向链接";
    }
    if (node.evidence.length >= MAX_EVIDENCE) { graph.limited = true; return; }
    if (!node.evidence.some(e => e.source === proof.source && e.target === proof.target && e.reason === proof.reason)) {
      node.evidence.push(proof);
    }
  };
  const property = (source: NoteRecord, field: string, label: string, value: string) => {
    const raw = value.trim();
    const wiki = raw.match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/);
    const link = wiki?.[1].trim();
    const name = (wiki?.[2] || link?.split("/").pop()?.replace(/\.md$/i, "") || raw).trim().replace(/^#/, "");
    if (!name || /^(?:-|无|暂无|未知|待定|待补充|不详|null|none|unknown|n\/a|tbd|\[\])$|SET-ME|\{\{|\[object Object\]/i.test(name)) return;
    const proof = { source, reason: `${field}：${raw}` };
    if (label === "参与人" || label === "联系人") {
      add("people", (link || name).toLowerCase(), label, name, proof);
      return;
    }
    const file = link && app.metadataCache.getFirstLinkpathDest(link, source.path);
    const key = file ? engine.getNote(file.path)?.companyKey :
      makeCompanyKey(profile.canonicalCompany(cleanCompanyDisplay(link ? link.split("/").pop()!.replace(/\.md$/i, "") : name)));
    if (key === project.key) return;
    const company = key ? engine.getCompany(key) : undefined;
    add("chain", `${label}:${company?.key || (link || name).toLowerCase()}`, label, name, proof, company?.key);
  };

  let values = 0;
  let sectorSource: NoteRecord | undefined;
  for (let i = 0; i < project.notes.length; i++) {
    if (i >= MAX_NOTES) { graph.limited = true; break; }
    if (i % 16 === 0) yield;
    const source = project.notes[i];
    const file = usableNote(app, source);
    if (!file) continue;
    if (source.sector === project.sector) sectorSource ??= source;
    own.set(source.path, source);
    graph.network.addFile(source);
    add("notes", source.path, "项目笔记", source.title, { source, reason: `所属项目：${project.name}` });
    const fm: Record<string, unknown> = app.metadataCache.getFileCache(file)?.frontmatter ?? { participants: source.participants };
    let count = 0;
    for (const field in fm) {
      if (++count > 128 || values >= 8192) { graph.limited = true; break; }
      const label = fields.get(field.toLowerCase().replace(/[\s_-]/g, ""));
      if (!label) continue;
      const input: unknown = fm[field];
      if (typeof input === "string" && input.length > 4096) { graph.limited = true; continue; }
      const names = typeof input === "string" ? scalarNames(input) : Array.isArray(input) ? input : [];
      for (const name of names) {
        if (++values > 8192) { graph.limited = true; break; }
        if (values % 64 === 0) yield;
        if (typeof name !== "string") continue;
        if (name.length > 512) { graph.limited = true; continue; }
        property(source, field, label, name);
      }
    }
  }
  if (!own.size) return graph;

  // Read outgoing edges first, then stream incoming edges from Obsidian's
  // existing cache. Include same-project links without treating them as project-to-project claims.
  const links = app.metadataCache.resolvedLinks;
  let incident = 0;
  const connect = (local: NoteRecord, path: string, outgoing: boolean) => {
    const other = engine.getNote(path);
    if (!other || other.companyKey === project.key) return;
    if (++incident > 8192) { graph.limited = true; return; }
    if (!usableNote(app, other)) return;
    if (outgoing) graph.network.link(local, other);
    else graph.network.link(other, local);
    const company = other.companyKey ? engine.getCompany(other.companyKey) : undefined;
    const label = outgoing ? "本项目链出" : "链入本项目";
    const proof = { reason: label, source: outgoing ? local : other, target: outgoing ? other : local };
    if (company) add("links", company.key, label, company.name, proof, company.key);
    if (graph.network.files.has(path)) add("notes", path, label, other.title, proof, company?.key);
  };
  let work = 0;
  outgoing: for (const [path, local] of own) {
    const targets = links[path];
    for (const to in targets) {
      if (++work > MAX_LINK_WORK) { graph.limited = true; break outgoing; }
      if (work % 256 === 0) yield;
      if (to === path || !(targets[to] > 0)) continue;
      const sibling = own.get(to);
      if (sibling) graph.network.link(local, sibling);
      else connect(local, to, true);
    }
  }
  incoming: for (const path in links) {
    if (++work > MAX_LINK_WORK) { graph.limited = true; break; }
    if (work % 256 === 0) yield;
    if (own.has(path)) continue;
    const targets = links[path];
    for (const to in targets) {
      if (++work > MAX_LINK_WORK) { graph.limited = true; break incoming; }
      if (work % 256 === 0) yield;
      const local = own.get(to);
      if (local && targets[to] > 0) connect(local, path, false);
    }
  }

  // Peers use the board's normalized classification, backed by one matching
  // note on each side. Never group everything in the catch-all sector.
  if (project.sector && project.sector !== "Others") {
    const source = sectorSource;
    if (source) {
      let checked = 0;
      peers: for (const peer of engine.getAllCompanies()) {
        if (++checked > 16_384 || graph.peers.length >= MAX_NOTES) { graph.limited = true; break; }
        if (checked % 128 === 0) yield;
        if (peer.key === project.key || peer.sector !== project.sector) continue;
        for (const target of peer.notes) {
          if (++checked > 16_384) { graph.limited = true; break peers; }
          if (checked % 128 === 0) yield;
          if (target.sector !== project.sector || !usableNote(app, target)) continue;
          add("peers", peer.key, "同赛道", peer.name, { source, target, reason: `看板分类：${project.sector}` }, peer.key);
          break;
        }
      }
    }
  }
  for (const group of [graph.people, graph.links, graph.chain]) {
    group.sort((a, b) => b.evidence.length - a.evidence.length || b.evidence[0].source.dateMs - a.evidence[0].source.dateMs);
  }
  graph.network.addProperties(graph.people, "people");
  graph.network.addProperties(graph.chain, "chain");
  return graph;
}
