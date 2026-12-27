import { Notice } from "obsidian";
import type CdhDealHubPlugin from "./main";
import type { CompanyEntity, NoteRecord } from "./types";
import { EIGEN_GROUPS, eigenTime, eigenTopics, type EigenGroup, type EigenTopic } from "./eigen";
import { mobile } from "./runtime";
import type { WorkScene } from "./workScenes";
import { localDay, renderBatch } from "./ui";
import { noteActions } from "./navigation";

interface DeskOptions {
  resume?: Extract<WorkScene, { kind: "eigen" }>;
  scene(scene: WorkScene): void;
  filters: { direction: number; status: number; query: string; page: number };
  open(path: string, newTab: boolean): void;
  project(key: string): void;
  followUp(company: CompanyEntity, note: NoteRecord): void;
}

const STATUS_KEY = "cdh-deal-hub:eigen-topics:v1";
const STATES = ["未标记", "进行中", "待验证", "已完成", "暂停"];
const GROUPS = Object.keys(EIGEN_GROUPS) as EigenGroup[];

// The index publishes a new array on each full or incremental company rebuild.
// Keep only references to metadata; filtering never visits the vault or reads bodies.
const snapshots = new WeakMap<readonly CompanyEntity[], EigenTopic[]>();
function snapshot(plugin: CdhDealHubPlugin): EigenTopic[] {
  const companies = plugin.engine.getAllCompanies();
  let topics = snapshots.get(companies);
  if (!topics) {
    topics = eigenTopics(companies);
    snapshots.set(companies, topics);
  }
  return topics;
}

function readStates(plugin: CdhDealHubPlugin): Record<string, string> {
  const value = plugin.app.loadLocalStorage(STATUS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function stateOf(states: Record<string, string>, topic: EigenTopic): string {
  const value = states[topic.id];
  return STATES.includes(value) ? value : STATES[0];
}

function topicName(topic: EigenTopic): string {
  const project = topic.company.name.replace(/^Eigen · /, "");
  return topic.topic && topic.topic !== project ? `${project} · ${topic.topic}` : project;
}

export function dailyEigenTopics(plugin: CdhDealHubPlugin): EigenTopic[] {
  const cutoff = Date.now() - 30 * 86400_000;
  const latest: EigenTopic[] = [];
  const research: EigenTopic[] = [];
  for (const topic of snapshot(plugin)) {
    if (topic.time < cutoff || latest.length === 3) break;
    if (topic.note.space === "Eigen") latest.push(topic);
    else if (research.length < 2) research.push(topic);
  }
  if (latest.length) for (const topic of research) if (latest.length < 3) latest.push(topic);
  return latest;
}

export function renderEigenDigest(host: HTMLElement, plugin: CdhDealHubPlugin, latest: readonly EigenTopic[],
  options: { open(path: string, newTab: boolean): void; all(): void }): void {
  if (!latest.length) return;
  const states = readStates(plugin);
  const section = host.createDiv({ cls: "cdh-day-section cdh-eigen-digest" });
  const head = section.createDiv({ cls: "cdh-fb-head" });
  head.createSpan({ cls: "cdh-block-title", text: "Eigen 进展" });
  head.createEl("button", { cls: "cdh-link-btn", text: "全部进展" }).addEventListener("click", () => options.all());
  for (const topic of latest) {
    const { note, time } = topic;
    const row = section.createEl("button", { cls: "cdh-brief-row", attr: { title: note.path } });
    const main = row.createSpan({ cls: "cdh-fr-info" });
    const state = stateOf(states, topic);
    main.createSpan({ cls: "cdh-muted-text", text: state === STATES[0] ? topicName(topic) : `${state} · ${topicName(topic)}` });
    main.createSpan({ cls: "cdh-fr-name", text: note.title });
    row.createSpan({ cls: "cdh-note-date", text: localDay(new Date(time)).slice(5) });
    row.addEventListener("click", e => options.open(note.path, e.metaKey || e.ctrlKey));
  }
}

function select(host: HTMLElement, label: string, values: readonly string[]): HTMLSelectElement {
  const el = host.createEl("select", { cls: "cdh-select", attr: { "aria-label": label } });
  for (const value of values) el.createEl("option", { text: value, value });
  return el;
}

function sourceRow(plugin: CdhDealHubPlugin, host: HTMLElement, company: CompanyEntity, note: NoteRecord, options: DeskOptions): void {
  const row = host.createDiv({ cls: "cdh-eigen-source" });
  const open = row.createEl("button", { cls: "cdh-update-title", attr: { title: note.path } });
  open.createSpan({ text: note.title });
  open.createSpan({ cls: "cdh-muted-text", text: `${localDay(new Date(eigenTime(note)))} · ${note.path}` });
  open.addEventListener("click", e => options.open(note.path, e.metaKey || e.ctrlKey));
  row.createEl("button", { cls: "cdh-link-btn", text: "转行动", attr: { "aria-label": `转行动：${note.title}` } })
    .addEventListener("click", () => options.followUp(company, note));
  noteActions(plugin, row, note.path, note.title);
}

/** A topic can move to a different page when newer material arrives. Resolve
 * its stable workstream ID instead of replaying an old result index. */
export function locateEigenTopic(plugin: CdhDealHubPlugin, id: string) {
  const topics = snapshot(plugin);
  const target = topics.find(item => item.id === id);
  if (!target) return;
  let index = 0;
  for (const item of topics) {
    if (item === target) break;
    if (item.group === target.group) index++;
  }
  return { direction: GROUPS.indexOf(target.group) + 1, status: 0, query: "", page: Math.floor(index / (mobile ? 5 : 10)) + 1 };
}
export function renderEigenDesk(host: HTMLElement, plugin: CdhDealHubPlugin, options: DeskOptions): void {
  const topics = snapshot(plugin);
  const desk = host.createDiv({ cls: "cdh-team-block cdh-eigen-desk" });
  const head = desk.createDiv({ cls: "cdh-fb-head" });
  const count = head.createSpan({ cls: "cdh-section-heading" });
  if (!topics.length) {
    count.setText("暂无主题");
    desk.createDiv({ cls: "cdh-day-clear", text: "Eigen 和 Quant 暂无非归档主题。" });
    return;
  }
  head.createSpan({ cls: "cdh-muted-text", text: "状态仅保存在本机" });
  const filters = desk.createDiv({ cls: "cdh-eigen-filters" });
  const group = select(filters, "筛选工作方向", ["全部方向", ...GROUPS.map(g => EIGEN_GROUPS[g])]);
  const status = select(filters, "筛选主题状态", ["全部状态", ...STATES]);
  const search = filters.createEl("input", { type: "search", cls: "cdh-text-input", placeholder: "搜索主题、标题或路径",
    attr: { "aria-label": "搜索主题、标题或路径" } });
  const results = desk.createDiv({ cls: "cdh-eigen-results" });
  let states = readStates(plugin);
  let resume = options.resume;
  const state = options.filters;
  group.selectedIndex = state.direction;
  status.selectedIndex = state.status;
  search.value = state.query;

  function renderTopic(list: HTMLElement, topic: EigenTopic, note: NoteRecord): void {
    const { company, sources } = topic;
    const name = topicName(topic);
    const row = list.createDiv({ cls: "cdh-eigen-work", attr: { "data-company-key": company.key } });
    const info = row.createDiv({ cls: "cdh-eigen-info" });
    info.createSpan({ cls: "cdh-eigen-work-name", text: name, attr: { title: name } });
    info.createSpan({ cls: "cdh-note-date", text: localDay(new Date(eigenTime(note))) });
    const open = info.createEl("button", { cls: "cdh-update-title", attr: { title: note.path } });
    open.createSpan({ text: note.title });
    open.addEventListener("click", e => options.open(note.path, e.metaKey || e.ctrlKey));
    const actions = row.createDiv({ cls: "cdh-eigen-tools" });
    const state = select(actions, `主题状态（仅本机）：${name}`, STATES);
    state.value = stateOf(states, topic);
    state.addEventListener("change", () => {
      const value = state.value;
      try {
        // Other leaves can edit different topics between rendering and saving.
        const next = readStates(plugin);
        if (value === STATES[0]) delete next[topic.id];
        else next[topic.id] = value;
        plugin.app.saveLocalStorage(STATUS_KEY, next);
        const saved = readStates(plugin);
        if (stateOf(saved, topic) !== value) throw new Error("Local state not persisted");
        states = saved;
      } catch {
        state.value = stateOf(states, topic);
        new Notice("未能保存主题状态，请检查本机存储空间。原笔记不受影响。");
        return;
      }
      if (status.selectedIndex > 0) {
        draw();
        status.focus({ preventScroll: true });
      }
    });
    const toggle = actions.createEl("button", { cls: "cdh-eigen-sources", text: `来源 ${sources.length}`,
      attr: { "aria-expanded": "false", "aria-label": `${name} 的 ${sources.length} 篇来源` } });
    actions.createEl("button", { cls: "cdh-eigen-project", text: "打开项目", attr: { title: company.name } })
      .addEventListener("click", () => options.project(company.key));
    actions.createEl("button", { cls: "cdh-link-btn", text: "转行动", attr: { "aria-label": `转行动：${note.title}` } })
      .addEventListener("click", () => options.followUp(company, note));
    noteActions(plugin, actions, note.path, note.title);
    const restoring = resume?.topic === topic.id;
    let sourcePage = restoring ? resume!.sourcePage : 1;
    let expanded: HTMLElement | undefined;
    const showSources = () => {
      if (expanded) {
        expanded.remove();
        expanded = undefined;
      } else {
        const panel = row.createDiv({ cls: "cdh-eigen-source-list" });
        expanded = panel;
        const tools = panel.createDiv({ cls: "cdh-eigen-place-bar" });
        tools.createSpan({ text: `${sources.length} 篇来源`, cls: "cdh-muted-text" });
        tools.createEl("button", { cls: "cdh-link-btn cdh-eigen-place", text: "主题现场", attr: { "aria-haspopup": "dialog" } })
          .addEventListener("click", () => options.scene({ kind: "eigen", key: company.key, topic: topic.id, label: name, sourcePage }));
        sources.sort((a, b) => eigenTime(b) - eigenTime(a));
        const size = mobile ? 4 : 8;
        sourcePage = Math.min(sourcePage, Math.ceil(sources.length / size));
        renderBatch(panel, sources, size, source => sourceRow(plugin, panel, company, source, options),
          page => { sourcePage = page; }, sourcePage);
      }
      toggle.setAttribute("aria-expanded", String(!!expanded));
    };
    toggle.addEventListener("click", showSources);
    if (restoring) {
      resume = undefined;
      row.addClass("is-restored-topic");
      showSources();
    }
  }

  function draw(): void {
    results.empty();
    let shown = 0;
    const selected = GROUPS[group.selectedIndex - 1];
    const query = search.value.trim().toLowerCase();
    const groups = new Map<EigenGroup, EigenTopic[]>();
    const matches = new Map<EigenTopic, NoteRecord>();
    const matchesNote = (n: NoteRecord) => n.title.toLowerCase().includes(query) || n.path.toLowerCase().includes(query);
    for (const topic of topics) {
      if (selected && topic.group !== selected) continue;
      if (status.selectedIndex && stateOf(states, topic) !== status.value) continue;
      if (query && !topicName(topic).toLowerCase().includes(query) && !matchesNote(topic.note)) {
        const match = topic.sources.find(matchesNote);
        if (!match) continue;
        matches.set(topic, match);
      }
      let items = groups.get(topic.group);
      if (!items) groups.set(topic.group, items = []);
      items.push(topic);
      shown++;
    }
    count.setText(shown === topics.length ? `${shown} 个主题` : `已筛选 ${shown} / ${topics.length}`);
    if (!groups.size) {
      results.createDiv({ cls: "cdh-empty-small", text: "没有匹配的主题。试试其他关键词或筛选条件。" });
      return;
    }
    for (const key of GROUPS) {
      const items = groups.get(key);
      if (!items) continue;
      const list = results.createDiv({ cls: "cdh-eigen-group" });
      const heading = list.createDiv({ cls: "cdh-fb-head" });
      const title = heading.createSpan({ cls: "cdh-block-title", text: EIGEN_GROUPS[key] });
      title.createSpan({ cls: "cdh-muted-text", text: ` ${key} · ${items.length}` });
      const render = (item: EigenTopic) => renderTopic(list, item, matches.get(item) ?? item.note);
      if (selected) {
        const pageSize = mobile ? 5 : 10;
        state.page = Math.min(state.page, Math.ceil(items.length / pageSize));
        renderBatch(list, items, pageSize, render, value => { state.page = value; }, state.page);
      } else {
        const preview = mobile ? 2 : 3;
        for (let i = 0; i < Math.min(items.length, preview); i++) render(items[i]);
        if (items.length > preview) {
          heading.createEl("button", { cls: "cdh-link-btn", text: `查看全部 ${items.length}`,
            attr: { "aria-label": `查看${EIGEN_GROUPS[key]}全部 ${items.length} 个主题` } })
            .addEventListener("click", () => {
              group.value = EIGEN_GROUPS[key];
              reset();
              group.focus({ preventScroll: true });
              desk.scrollIntoView({ block: "start" });
            });
        }
      }
    }
  }
  function reset(): void {
    state.direction = group.selectedIndex;
    state.status = status.selectedIndex;
    state.query = search.value;
    state.page = 1;
    draw();
  }
  group.addEventListener("change", reset);
  status.addEventListener("change", reset);
  search.addEventListener("input", e => { if (!(e as InputEvent).isComposing) reset(); });
  search.addEventListener("compositionend", reset);
  draw();
}
