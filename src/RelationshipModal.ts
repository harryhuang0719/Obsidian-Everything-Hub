import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { watchMobileEditing } from "./mobileEditing";
import { mobile } from "./runtime";
import { NotePeek } from "./notePeek";
import { currentFile } from "./reading";
import { buildRelationships, buildVaultNetwork, overviewNodes, type RelationGroup, type RelationNode, type RelationshipGraph } from "./relationships";
import type { CompanyEntity, NoteRecord } from "./types";
import { renderBatch } from "./ui";
import { layoutNetwork, type NeighborGroup, type NetworkPoint, type NoteNetwork } from "./noteNetwork";
import { NetworkCanvas, type Camera } from "./NetworkCanvas";
import { VisitTrail, historyKeys, type Direction } from "./visitTrail";
import { openFilePreview } from "./filePreview";
import { HubNavigator, rememberScene, watchScene } from "./navigation";
import type { WorkScene } from "./workScenes";

interface Actions {
  open(path: string): void;
  project(key: string): void;
}

type View = "overview" | RelationGroup;
const titles: Record<View, string> = {
  overview: "概览", people: "人物", links: "链接项目", chain: "上下游", peers: "同赛道", notes: "关联笔记",
};
const icons: Record<RelationGroup, string> = {
  people: "user", links: "link", chain: "git-branch", peers: "layers", notes: "file-text",
};
const PAGE = 8;
const stale = "项目或笔记已变化，请刷新索引后重新打开关系图。";

const scopes = { project: "项目图", vault: "全库链接", list: "关系列表" };
type Scope = keyof typeof scopes;

export interface GraphPlace {
  key: string;
  scope: Scope;
  label: string;
  path?: string;
  node?: string;
  camera?: Camera;
  category?: NetworkPoint["kind"];
  facet?: NeighborGroup;
  query?: string;
  group?: View;
  page?: number;
  evidencePage?: number;
  top?: number;
  sideTop?: number;
}

export class RelationshipModal extends Modal {
  private stopEditing?: () => void;
  private stopScene?: () => void;
  private skipLast = false;
  private timer?: number;
  private dismissed = false;
  private map?: NetworkCanvas;
  private peek!: NotePeek;

  private crumbs?: HTMLElement;
  private trail = new VisitTrail<GraphPlace>(() => this.breadcrumbs());
  private place: GraphPlace;
  private panel!: HTMLElement;
  private nav!: HTMLElement;
  private graph?: RelationshipGraph;
  private layouts = new Map<Scope, { net: NoteNetwork; positions: Float32Array }>();
  private capture?: () => GraphPlace;
  private restoreMap?: (place: GraphPlace) => void;
  private pathMode?: {
    origin: GraphPlace;
    choose: (id: number, locate: boolean) => boolean;
    remove: () => void;
  };
  private profile: CdhDealHubPlugin["profile"];

  constructor(private plugin: CdhDealHubPlugin, key: string, private actions: Actions, start?: string | GraphPlace) {
    super(plugin.app);
    this.profile = plugin.profile;
    this.place = typeof start === "object" ? start : { key, scope: "project", path: start, label: scopes.project };
  }

  onOpen(): void {
    this.dismissed = false;
    this.setTitle("项目关系图");
    this.modalEl.addClass("cdh-relation-modal");
    this.contentEl.addClass("cdh-intake-modal", "cdh-relations");
    this.stopScene = watchScene(this.plugin, this.modalEl, () => this.scene());
    const tools = this.titleEl.parentElement!.createDiv({ cls: "cdh-intake-modal cdh-graph-tools" });
    const navigation = tools.createEl("button", { cls: "cdh-ghost-btn cdh-graph-scenes", attr: {
      "aria-label": "导航与工作现场", title: "保存或切换图谱现场", "aria-haspopup": "dialog" } });
    setIcon(navigation, "compass");
    navigation.createSpan({ text: "现场" });
    navigation.addEventListener("click", () => this.navigate());
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    this.peek = new NotePeek(this.plugin, this.modalEl, () => {
      const path = this.snapshot().path;
      return path ? this.plugin.engine.getNote(path) : undefined;
    }, () => this.graph?.network.project.notes.find(note => !note.isIndexOrUtility),
    (note, compare) => this.fileAction(note, "preview", compare));
    const nav = this.nav = this.contentEl.createDiv({ cls: "cdh-network-nav", attr: { role: "group", "aria-label": "关系视图" } });
    this.trail.mount(nav, direction => this.travel(direction));
    historyKeys(this.contentEl, direction => this.travel(direction));
    const short = { project: "项目", vault: "全库", list: "列表" };
    for (const scope of Object.keys(scopes) as Scope[]) {
      const button = nav.createEl("button", { cls: "cdh-network-tab", attr: { "data-scope": scope, "aria-label": scopes[scope] } });
      button.createSpan({ text: scopes[scope], cls: "cdh-scope-long" });
      button.createSpan({ text: short[scope], cls: "cdh-scope-short" });
      button.addEventListener("click", () => {
        if (this.place.scope === scope) return;
        const here = this.snapshot();
        // Carry the selected file across scopes by path, not by node index.
        const path = scope === "vault" || (scope === "project" && here.path && this.graph?.network.files.has(here.path))
          ? here.path : undefined;
        this.visit({ key: here.key, scope, path, label: scopes[scope] });
      });
    }
    this.crumbs = nav.createDiv({ cls: "cdh-crumbs", attr: { role: "group", "aria-label": "最近浏览" } });
    nav.createEl("button", { cls: "cdh-ghost-btn cdh-rel-close", text: "关闭" }).addEventListener("click", () => this.close());
    this.panel = this.contentEl.createDiv({ cls: "cdh-network-panel" });
    this.visit(this.place, false);
  }

  onHistoryBack(): void {
    if (this.peek.dismiss()) return;
    if (this.pathMode) { this.returnToOrigin(); return; }
    if (this.trail.peek(-1)) this.travel(-1);
    else this.close();
  }

  onHistoryForward(): void { this.travel(1); }

  private scene(): WorkScene | undefined {
    if (!this.capture || this.dismissed || this.plugin.profile !== this.profile) return;
    const place = this.snapshot();
    if (!this.plugin.engine.getCompany(place.key)) return;
    if (place.path && !this.plugin.engine.getNote(place.path)) return;
    return { kind: "graph", place };
  }

  private navigate(relation?: RelationNode): void {
    this.peek.dismiss();
    const place = this.snapshot();
    if (!relation && place.node && this.graph) {
      const groups: RelationGroup[] = ["people", "chain", "links", "peers", "notes"];
      for (const group of groups) {
        relation = this.graph[group].find(item => item.id === place.node);
        if (relation) break;
      }
    }
    const path = place.path ?? relation?.note?.path ?? relation?.evidence[0]?.source.path;
    const file = path && this.app.vault.getFileByPath(path);
    new HubNavigator(this.plugin, { key: relation?.projectKey ?? place.key, file: file || undefined, subject: relation && !relation.note ? relation.name : undefined,
      scene: this.scene(), leave: () => this.close() }).open();
  }

  close(): void {
    if (!this.dismissed && !this.skipLast) rememberScene(this.plugin, this.scene());
    super.close();
  }
  private snapshot(): GraphPlace { return this.capture?.() ?? this.place; }

  private breadcrumbs(): void {
    if (!this.crumbs) return;
    this.crumbs.empty();
    for (const distance of [2, 1]) {
      const place = this.trail.peek(-1, distance);
      if (!place) continue;
      const project = this.plugin.engine.getCompany(place.key);
      if (!project) continue;
      const caption = place.label === project.name ? place.label : `${project.name} · ${place.label}`;
      const item = this.crumbs.createEl("button", { cls: "cdh-crumb", attr: { title: caption, "aria-label": `回到${caption}` } });
      item.createSpan({ text: place.label });
      setIcon(item.createSpan({ cls: "cdh-xs-svg" }), "chevron-right");
      item.addEventListener("click", () => this.travel(-1, distance));
    }
  }

  private travel(direction: Direction, distance = 1): void {
    if (this.dismissed || !this.trail.peek(direction)) return;
    const target = this.trail.step(direction, this.snapshot(), place => !!this.plugin.engine.getCompany(place.key), distance);
    if (target) this.visit(target, false);
    else new Notice(stale);
  }

  private visit(target: GraphPlace, remember = true): void {
    if (this.dismissed) return;
    const { engine, profile } = this.plugin;
    const project = engine.getCompany(target.key);
    if (!project || !engine.isMetadataReady || profile !== this.profile) {
      if (this.graph) new Notice(stale);
      else this.panel.setText(stale);
      return;
    }
    if (remember) this.trail.push(this.snapshot());
    const same = this.graph?.network.project === project;
    const inPlace = same && this.place.scope === target.scope && this.restoreMap;
    this.place = target;
    if (inPlace) { inPlace(target); return; }
    this.stopMap();
    this.panel.empty();
    this.contentEl.scrollTop = 0;
    this.nav.querySelectorAll<HTMLButtonElement>("[data-scope]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.scope === target.scope));
    });
    this.setTitle(`关系图 · ${project.name}`);
    if (same) { this.renderScope(project, this.graph!); return; }
    // Don't retain a vault of previously visited subgraphs. A cross-project
    // return rebuilds one neighborhood and resolves stable file/property IDs.
    this.graph = undefined;
    this.layouts.clear();
    this.panel.setAttribute("role", "status");
    this.panel.setText("正在整理项目笔记与双向链接…");
    this.run(buildRelationships(this.app, engine, profile, project), this.panel, project, graph => {
      this.graph = graph;
      this.renderScope(project, graph);
    });
  }

  private run<T>(task: Generator<void, T>, status: HTMLElement, project: CompanyEntity, ready: (value: T) => void): void {
    const { engine, profile } = this.plugin;
    const step = () => {
      this.timer = undefined;
      if (this.dismissed) return;
      if (!engine.isMetadataReady || this.plugin.profile !== profile || engine.getCompany(this.place.key) !== project) {
        status.setText(stale);
        return;
      }
      const until = performance.now() + 6;
      do {
        const result = task.next();
        if (result.done) {
          status.empty();
          status.removeAttribute("role");
          ready(result.value);
          return;
        }
      } while (performance.now() < until);
      this.timer = window.setTimeout(step, 0);
    };
    step();
  }

  private stopMap(): void {
    this.pathMode = undefined;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.map?.destroy();
    this.map = undefined;
    this.capture = undefined;
    this.restoreMap = undefined;
  }

  private renderScope(project: CompanyEntity, graph: RelationshipGraph): void {
    const { scope } = this.place, panel = this.panel;
    panel.removeAttribute("role");
    if (scope === "list") {
      this.renderList(panel, project, graph);
      return;
    }
    const render = ({ net, positions }: { net: NoteNetwork; positions: Float32Array }) => {
      if (!net.files.size) {
        panel.createDiv({ cls: "cdh-rel-hint", text: net.vault ? "还没有可显示的链接。在笔记中用 [[笔记名]] 指向另一篇已索引的笔记。" : "暂无可显示的项目笔记。" });
        return;
      }
      this.renderNetwork(panel, net, positions, !net.vault && graph.limited);
    };
    const cached = this.layouts.get(scope);
    if (cached) { render(cached); return; }
    panel.setAttribute("role", "status");
    panel.setText(scope === "vault" ? "正在整理库内已解析的链接…" : "正在排列项目节点…");
    const prepare = (net: NoteNetwork) => this.run(layoutNetwork(net), panel, project, positions => {
      const item = { net, positions };
      this.layouts.set(scope, item);
      render(item);
    });
    if (scope === "project") prepare(graph.network);
    else this.run(buildVaultNetwork(this.app, this.plugin.engine, project), panel, project, prepare);
  }

  private renderNetwork(host: HTMLElement, net: NoteNetwork, positions: Float32Array, partial = false): void {
    const { points, project } = net;
    const shell = host.createDiv({ cls: "cdh-net-shell" });
    const figure = shell.createDiv({ cls: "cdh-net-figure" });
    const plot = figure.createDiv({ cls: "cdh-net-plot" });
    const tools = figure.createDiv({ cls: "cdh-net-tools" });
    const count = tools.createSpan({ cls: "cdh-net-count", text: `${net.files.size} 篇笔记 · ${net.links} 条链接` });
    if (partial || net.limited) count.createSpan({ text: " · 部分", attr: { title: "已达到本次图谱上限，仅显示部分节点或链接" } });
    const legend = figure.createDiv({ cls: "cdh-net-legend", attr: { role: "group", "aria-label": "按节点类型查看" } });
    const names = { project: "当前项目", note: "项目笔记", linked: net.vault ? "其他笔记" : "外部笔记", people: "人物", chain: "上下游" };
    const kinds = new Set(points.map(point => point.kind));
    let category: NetworkPoint["kind"] | undefined;
    const markCategory = (kind?: NetworkPoint["kind"]) => {
      if (kind === category) return;
      category = kind;
      legend.querySelectorAll<HTMLButtonElement>("button").forEach(el => el.setAttribute("aria-pressed", String(el.dataset.kind === kind)));
    };
    for (const kind of Object.keys(names) as (keyof typeof names)[]) {
      if (!kinds.has(kind)) continue;
      const button = legend.createEl("button", { cls: `cdh-net-key is-${kind}`, text: names[kind],
        attr: { "aria-pressed": "false", "data-kind": kind, title: `查看${names[kind]}` } });
      button.addEventListener("click", () => {
        if (kind === "project") { show(0, true); return; }
        if (kind === category) { show(-1, false, "reset"); return; }
        this.trail.push(this.snapshot());
        query.value = "";
        map.restore({ zoom: 1, x: 0, y: 0 });
        search(1, kind);
      });
    }
    const side = shell.createDiv({ cls: "cdh-net-side" });
    const query = side.createEl("input", { cls: "cdh-text-input cdh-net-search", type: "search",
      placeholder: net.vault ? "查找笔记或路径" : "查找笔记、人物或企业", attr: { "aria-label": "查找图中节点", autocapitalize: "off", enterkeyhint: "search" } });
    const info = side.createDiv({ cls: "cdh-net-info" });
    // Mobile WebViews synthesize mouse events after touchend. Dismissing the
    // keyboard on mousedown would move the result before its click arrives.
    info.addEventListener("mousedown", event => {
      const editing = query.ownerDocument.activeElement;
      if (event.button === 0 && editing?.matches(".cdh-net-search") && side.contains(editing) && (event.target as Element).closest("button")) {
        event.preventDefault();
      }
    });
    shell.addEventListener("keydown", event => {
      if (!this.pathMode || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      this.returnToOrigin();
    });
    const degrees = new Uint16Array(points.length);
    for (const edge of net.edges) if (edge.kind === "link") { degrees[edge.from]++; degrees[edge.to]++; }
    const order = points.map((_, i) => i).filter(i => points[i].kind !== "project")
      .sort((a, b) => degrees[b] - degrees[a] || points[b].edges.length - points[a].edges.length);
    let matches: number[] | undefined;
    let active = -1, page = 1;
    let facet: NeighborGroup | undefined;
    const show = (id: number, locate = false, action?: "preview" | "open" | "reset", restore?: GraphPlace) => {
      this.peek.dismiss();
      const point = points[id];
      if (!restore && point && action && action !== "reset") {
        if (point.file) { this.fileAction(point.file, action); return; }
        if (point.relation?.projectKey) { this.followProject(point.relation.projectKey); return; }
        if (point.relation) { this.fileAction(point.relation.evidence[0].source, action); return; }
        if (point.kind === "project") { this.openProject(project.key); return; }
      }
      if (!restore && (id !== active || query.value || category || action === "reset")) this.trail.push(this.snapshot());
      this.pathMode?.remove();
      active = id;
      markCategory();
      facet = restore?.facet;
      page = restore?.page ?? 1;
      query.value = "";
      query.blur();
      matches = undefined;
      map.focus(id, locate);
      if (action === "reset") map.restore({ zoom: 1, x: 0, y: 0 });
      describe(id);
      if (restore?.camera) return;
      // A phone stacks details below the map. Keep the selected actions in
      // reach without scrolling the underlying note, even after IME dismissal.
      if (id >= 0 || locate) this.contentEl.ownerDocument.defaultView!.requestAnimationFrame(() => {
        if (this.map !== map || this.pathMode || active !== id || !info.isConnected || this.contentEl.clientWidth >= 660) return;
        const target = info.querySelector<HTMLElement>(".cdh-net-facets") ??
          info.querySelector<HTMLElement>(".cdh-net-actions,.cdh-net-summary") ?? info.firstElementChild!;
        const delta = target.getBoundingClientRect().bottom - this.contentEl.getBoundingClientRect().bottom + 10;
        if (locate || delta > 0) this.contentEl.scrollTop += delta;
      });
      else this.contentEl.scrollTop = 0;
    };
    const map = this.map = new NetworkCanvas(plot, net, positions, (id, locate, action) => {
      if (!action && this.pathMode?.choose(id, locate)) return;
      show(id, locate, action);
    }, this.peek);
    tools.appendChild(plot.querySelector(".cdh-net-controls")!);
    const describe = (id: number) => {
      info.empty();
      info.scrollTop = 0;
      const point = points[id];
      const heading = info.createDiv({ cls: "cdh-rel-line cdh-net-heading" });
      const title = heading.createEl("h3", { attr: { role: "status" } });
      const related = point ? net.neighborhood(id) : undefined;
      const visible = related ? Array.from(related.keys()) : matches ?? order;
      const groups = point?.file ? net.groups(id) : undefined;
      const back = () => {
        heading.createEl("button", { cls: "cdh-link-btn", text: "全部节点" }).addEventListener("click", () => show(-1));
      };
      if (point) {
        title.setText(point.name);
        if (point.file) {
          heading.createEl("button", { cls: "cdh-link-btn cdh-trace-start", text: "找路径",
            attr: { "aria-label": `从「${point.name}」找路径` } })
            .addEventListener("click", () => this.startPath(net, id, order, partial || net.limited, query, info, map));
        }
        back();
        const key = point.kind === "project" ? project.key : point.relation?.projectKey ?? point.file?.companyKey;
        if (point.file) {
          const note = point.file;
          if (key) this.graphButton(info, key, note.path);
          const meta = info.createDiv({ cls: "cdh-net-path", text: note.path });
          meta.title = note.path;
          const buttons = info.createDiv({ cls: "cdh-rel-line cdh-net-actions" });
          this.fileActions(buttons, note);
          const compare = buttons.createEl("button", { cls: "cdh-ghost-btn cdh-net-compare", text: "对照",
            attr: { "aria-label": `对照另一篇笔记：${note.title}` } });
          compare.addEventListener("click", () => this.fileAction(note, "preview", true));
          if (key && this.plugin.engine.getCompany(key)) this.projectButton(buttons, key);
        } else {
          if (key) {
            this.graphButton(info, key);
            this.projectButton(info, key);
          }
          const relation = point.relation;
          if (relation) {
            info.createDiv({ cls: "cdh-net-path", text: `属性来源 · ${relation.evidence[0].reason}` });
            if (relation.group === "people") this.personButton(info, relation.name);
            info.createEl("button", { cls: "cdh-link-btn cdh-related-actions", text: "来源与操作" })
              .addEventListener("click", () => this.navigate(relation));
          }
        }
        if (groups && (groups.people.length || groups.chain.length || (groups.incoming.length && groups.outgoing.length))) {
          const controls = info.createDiv({ cls: "cdh-net-facets", attr: { role: "group", "aria-label": "筛选直接关联" } });
          const labels = { all: "全部", incoming: "链入", outgoing: "链出", people: "人物", chain: "上下游" };
          if (facet && !groups[facet].length) facet = undefined;
          for (const kind of Object.keys(labels) as (keyof typeof labels)[]) {
            const size = kind === "all" ? visible.length : groups[kind].length;
            if (!size) continue;
            const chosen = (facet ?? "all") === kind;
            const button = controls.createEl("button", { cls: "cdh-net-facet", attr: {
              "data-facet": kind, "aria-pressed": String(chosen), "aria-label": `${labels[kind]} ${size}`,
            } });
            button.createSpan({ text: labels[kind] });
            button.createSpan({ text: String(size) });
            button.addEventListener("click", () => {
              if ((facet ?? "all") === kind) return;
              facet = kind === "all" ? undefined : kind;
              page = 1;
              controls.querySelectorAll("button").forEach(el => el.setAttribute("aria-pressed", String(el === button)));
              renderRows();
            });
          }
        } else {
          facet = undefined;
          info.createDiv({ cls: "cdh-net-summary", text: visible.length ? `${point.relation ? "来源笔记" : "直接关联"} · ${visible.length}` : "暂无其他直接关联" });
        }
      } else if (matches) {
        title.setText(category ? `${names[category]} · ${visible.length}` : visible.length ? `匹配节点 · ${visible.length}` : "没有匹配的节点");
        back();
      } else {
        title.setText(net.vault ? "已链接的笔记" : "关联节点");
        this.projectButton(heading, project.key);
        const glance = mobile ? "长按节点看摘录。" : "悬停看摘录，再点已选笔记可预览。";
        info.createDiv({ cls: "cdh-net-summary", text: (net.vault ? "仅显示已解析的笔记链接。" : "实线为链接，虚线为归属或属性。") + glance });
      }
      const rows = info.createDiv({ cls: "cdh-net-rows" });
      const renderRows = () => {
        const subset = groups && facet ? groups[facet] : undefined;
        map.highlight(subset);
        rows.empty();
        renderBatch(rows, subset ?? visible, 10, index => {
          const other = points[index];
          const label = related?.get(index) ?? other.relation?.label ?? (degrees[index] ? `${degrees[index]} 条链接` : names[other.kind]);
          const line = rows.createDiv({ cls: "cdh-net-item" });
          const row = line.createEl("button", { cls: `cdh-net-row is-${other.kind}`, attr: { "aria-label": `${other.name}，${label}` } });
          row.createSpan({ cls: "cdh-net-row-name", text: other.name });
          row.createSpan({ cls: "cdh-net-row-meta", text: label });
          this.peek.bind(row, other);
          row.addEventListener("click", event => show(index, true, event.metaKey || event.ctrlKey ? "open" : undefined));
          const file = other.file;
          if (file) {
            const preview = line.createEl("button", { cls: "cdh-net-peek", attr: { title: "预览笔记", "aria-label": `预览：${other.name}` } });
            setIcon(preview, "file-search");
            preview.addEventListener("click", () => this.fileAction(file, "preview"));
          }
        }, current => { page = current; }, page);
      };
      renderRows();
    };
    const search = (initialPage = 1, filter?: NetworkPoint["kind"]) => {
      this.peek.dismiss();
      this.pathMode?.remove();
      active = -1;
      facet = undefined;
      markCategory(filter);
      page = initialPage;
      const term = query.value.normalize("NFKC").trim().toLowerCase();
      matches = filter ? order.filter(id => points[id].kind === filter) : undefined;
      if (term) {
        const exact: number[] = [], partial: number[] = [];
        for (const id of order) {
          const point = points[id];
          const name = point.name.normalize("NFKC").toLowerCase();
          if (name === term) exact.push(id);
          else if (name.includes(term) || point.file?.path.normalize("NFKC").toLowerCase().includes(term) || point.relation?.label.includes(term)) partial.push(id);
        }
        matches = exact.length ? exact.concat(partial) : partial;
      }
      map.filter(matches ? new Set(matches) : undefined);
      describe(-1);
    };
    query.addEventListener("input", event => {
      if ((event as InputEvent).isComposing) return;
      if (active >= 0) this.trail.push({ ...this.snapshot(), query: "" });
      search();
    });
    query.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && query.value) {
        event.stopPropagation(); event.preventDefault(); query.value = ""; search();
      } else if (event.key === "Enter" && matches?.length) {
        event.preventDefault(); show(matches[0], true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault(); info.querySelector<HTMLElement>(".cdh-net-row")?.focus();
      }
    });
    this.capture = () => {
      // A path is a temporary inspection, never a saved search or graph scene.
      if (this.pathMode) return this.pathMode.origin;
      const point = points[active];
      const label = point?.name ?? (category ? names[category] : query.value ? `搜索：${query.value}` : net.vault ? scopes.vault : project.name);
      return { key: project.key, scope: net.vault ? "vault" : "project", label,
        path: point?.file?.path, node: point?.relation?.id ?? (point?.kind === "project" ? "root" : undefined),
        query: query.value, category, facet, page, camera: map.camera, top: this.contentEl.scrollTop, sideTop: info.scrollTop };
    };
    this.restoreMap = place => {
      if (place.query || place.category) {
        query.value = place.query ?? "";
        search(place.page, place.category);
      } else {
        const id = place.path ? net.files.get(place.path) : place.node === "root" ? 0 :
          place.node ? points.findIndex(p => p.relation?.id === place.node) : -1;
        if ((place.path || place.node) && (id === undefined || id < 0)) new Notice("此节点不在当前图中，已返回全图。");
        show(id ?? -1, id !== undefined && id >= 0 && !place.camera, undefined, place);
      }
      if (place.camera) {
        map.restore(place.camera);
        info.scrollTop = place.sideTop ?? 0;
        this.contentEl.scrollTop = place.top ?? 0;
      }
    };
    this.restoreMap(this.place);
  }

  private returnToOrigin(): void {
    if (!this.pathMode) return;
    this.restoreMap?.(this.pathMode.origin);
    this.panel.querySelector<HTMLButtonElement>(".cdh-trace-start")?.focus({ preventScroll: true });
  }

  private startPath(net: NoteNetwork, start: number, order: number[], partial: boolean,
    query: HTMLInputElement, info: HTMLElement, map: NetworkCanvas): void {
    this.peek.dismiss();
    const origin = this.snapshot();
    const { points } = net;
    const bar = query.parentElement!.createDiv({ cls: "cdh-rel-line cdh-trace-bar" });
    query.replaceWith(bar);
    const clear = () => {
      this.peek.dismiss();
      bar.empty();
      info.empty();
      info.scrollTop = 0;
      map.focus(start, false);
      if (origin.camera) map.restore(origin.camera);
    };
    const warn = () => {
      if (partial) info.createDiv({ cls: "cdh-net-summary cdh-trace-warning", text: "图谱不完整，结果仅限已显示的链接。" });
    };
    const back = (text: string) => {
      const button = bar.createEl("button", { cls: "cdh-link-btn cdh-trace-clear", text, attr: { title: "返回起点笔记" } });
      button.addEventListener("click", () => this.returnToOrigin());
    };
    let picking = true, current = start;
    let nodes: number[] | undefined;
    const select = (id: number, locate: boolean) => {
      this.peek.dismiss();
      current = id;
      map.focus(id, locate, true);
      info.querySelector("[aria-current]")?.removeAttribute("aria-current");
      info.querySelector(`[data-step-id="${id}"]`)?.setAttribute("aria-current", "step");
    };
    this.pathMode = {
      origin,
      choose: (id, locate) => {
        if (picking && points[id]?.file && id !== start) result(id);
        else if (nodes?.includes(id)) select(id, locate);
        else return false;
        return true;
      },
      remove: () => { bar.replaceWith(query); this.pathMode = undefined; },
    };
    const pick = () => {
      clear();
      picking = true;
      nodes = undefined;
      const input = bar.createEl("input", { cls: "cdh-text-input cdh-net-search cdh-trace-search", type: "search",
        placeholder: "终点：标题、项目或路径", attr: { "aria-label": "查找终点笔记", autocomplete: "off",
          autocapitalize: "off", enterkeyhint: "search", spellcheck: "false" } });
      back("取消");
      info.createDiv({ cls: "cdh-net-heading", text: `起点：${points[start].name}` });
      warn();
      const status = info.createDiv({ cls: "cdh-net-summary", attr: { role: "status" } });
      const rows = info.createDiv({ cls: "cdh-net-rows cdh-trace-options" });
      const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
      const projectName = (file: NoteRecord) => {
        if (!file.companyKey) return "";
        return this.plugin.engine.getCompany(file.companyKey)?.name ?? file.companyKey;
      };
      const draw = () => {
        this.peek.dismiss();
        rows.empty();
        info.scrollTop = 0;
        const term = normalize(input.value.trim());
        const exact: number[] = [], others: number[] = [];
        for (const id of order) {
          const file = points[id].file;
          if (!file || id === start) continue;
          if (!term) { others.push(id); continue; }
          const title = normalize(file.title);
          if (title === term) exact.push(id);
          else if (title.includes(term) || normalize(file.path).includes(term) ||
            normalize(file.companyKey ?? "").includes(term) || normalize(projectName(file)).includes(term)) others.push(id);
        }
        const found = exact.length ? exact.concat(others) : others;
        status.setText(found.length ? `${found.length} 篇可选 · 只沿笔记链接查找，可逆向` :
          term ? "没有匹配的笔记，试试项目名或文件路径。" : "当前图中没有其他笔记。");
        renderBatch(rows, found, 8, id => {
          const file = points[id].file!;
          const row = rows.createEl("button", { cls: `cdh-net-row cdh-trace-note is-${points[id].kind}`, attr: { title: file.path } });
          row.createSpan({ cls: "cdh-net-row-name", text: file.title });
          const company = projectName(file);
          row.createSpan({ cls: "cdh-net-row-meta", text: company ? `${company} · ${file.path}` : file.path });
          row.addEventListener("click", () => result(id));
        }, () => { info.scrollTop = 0; }, 1);
      };
      input.addEventListener("input", e => { if (!(e as InputEvent).isComposing) draw(); });
      const keys = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key === "Escape" && input.value) {
          event.preventDefault(); event.stopPropagation();
          input.value = ""; draw(); input.focus();
        } else if (event.key === "Enter" && event.target === input) {
          event.preventDefault();
          rows.querySelector<HTMLButtonElement>(".cdh-trace-note")?.click();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const options = rows.querySelectorAll<HTMLButtonElement>(".cdh-trace-note");
          const at = Array.prototype.indexOf.call(options, event.target);
          const next = event.key === "ArrowDown" ? at + 1 : at < 0 ? options.length - 1 : at - 1;
          event.preventDefault();
          (options[next] ?? input).focus();
        }
      };
      input.addEventListener("keydown", keys);
      rows.addEventListener("keydown", keys);
      draw();
      input.focus();
    };
    const result = (end: number) => {
      picking = false;
      current = start;
      nodes = net.citationPath(start, end);
      clear();
      const title = bar.createEl("h3", { text: nodes ? `最短路径 · ${nodes.length - 1} 步` : "未找到路径",
        attr: { tabindex: "-1", role: "status" } });
      bar.createEl("button", { cls: "cdh-ghost-btn", text: "换终点" }).addEventListener("click", pick);
      back("清除路径");
      warn();
      if (nodes) map.trace(nodes);
      else info.createDiv({ cls: "cdh-net-summary", text: "当前图中没有连接这两篇笔记的引用链。请换个终点。" });
      const rows = info.createDiv({ cls: "cdh-net-rows cdh-trace-steps" });
      renderBatch(rows, nodes ?? [start, end], 10, (id, index) => {
        const file = points[id].file!;
        const line = rows.createDiv({ cls: "cdh-net-item cdh-trace-step" });
        const row = line.createEl("button", { cls: `cdh-net-row cdh-trace-note is-${points[id].kind}`,
          attr: { title: file.path, "data-step-id": String(id) } });
        if (id === current) row.setAttribute("aria-current", "step");
        const position = id === start ? "起点" : id === end ? "终点" : `第 ${index} 步`;
        row.createSpan({ cls: "cdh-net-row-name", text: `${position} · ${file.title}` });
        if (nodes && index > 0) {
          const prev = nodes[index - 1];
          let outgoing = false, incoming = false;
          for (const edge of points[prev].edges) {
            const { kind, from, to } = net.edges[edge];
            if (kind !== "link") continue;
            if (from === prev && to === id) outgoing = true;
            if (from === id && to === prev) incoming = true;
          }
          const proof = outgoing && incoming ? `与「${points[prev].name}」互引` :
            outgoing ? `被「${points[prev].name}」引用` : `引用「${points[prev].name}」`;
          row.createSpan({ cls: "cdh-trace-proof", text: proof });
        }
        row.createSpan({ cls: "cdh-net-row-meta", text: file.path });
        this.peek.bind(row, points[id]);
        row.addEventListener("click", event => {
          if (event.ctrlKey || event.metaKey) this.fileAction(file, "open");
          else select(id, true);
        });
        const preview = line.createEl("button", { cls: "cdh-net-peek", attr: { title: "预览笔记", "aria-label": `预览：${file.title}` } });
        setIcon(preview, "file-search");
        preview.addEventListener("click", () => this.fileAction(file, "preview"));
      }, () => { this.peek.dismiss(); info.scrollTop = 0; }, 1);
      title.focus();
    };
    pick();
  }

  private personButton(host: HTMLElement, name: string): void {
    host.createEl("button", { cls: "cdh-link-btn cdh-net-person", text: "全库查同名",
      attr: { "aria-label": `在当前库查找「${name}」的同名记录` } }).addEventListener("click", () => {
      const { plugin, profile } = this;
      if (this.dismissed || plugin.profile !== profile || !plugin.engine.isMetadataReady) { new Notice(stale); return; }
      this.close();
      void plugin.activateHubView().then(view => { if (plugin.profile === profile) view?.findPerson(name); });
    });
  }

  private followProject(key: string, path?: string): void {
    const project = this.plugin.engine.getCompany(key);
    if (!project) { new Notice(stale); return; }
    this.visit({ key, path, scope: "project", label: project.name });
  }

  private jumpNote(note: NoteRecord): void {
    if (!this.currentNote(note)) return;
    const key = this.graph?.network.files.has(note.path) ? this.place.key : note.companyKey;
    if (key) this.followProject(key, note.path);
    else this.visit({ key: this.place.key, scope: "vault", path: note.path, label: note.title });
  }

  private graphButton(host: HTMLElement, key: string, path?: string): void {
    const project = this.plugin.engine.getCompany(key);
    if (!project || (this.place.scope === "project" && key === this.place.key)) return;
    const link = host.createEl("button", { cls: "cdh-net-hop", attr: { title: `切换到「${project.name}」关系图` } });
    setIcon(link.createSpan({ cls: "cdh-xs-svg" }), "network");
    link.createSpan({ text: `${project.name} · 项目图` });
    setIcon(link.createSpan({ cls: "cdh-xs-svg" }), "chevron-right");
    link.addEventListener("click", () => this.followProject(key, path));
  }

  private projectButton(host: HTMLElement, key: string): void {
    host.createEl("button", { cls: "cdh-link-btn cdh-net-project", text: "打开档案" })
      .addEventListener("click", () => this.openProject(key));
  }

  private renderList(host: HTMLElement, project: CompanyEntity, graph: RelationshipGraph): void {
    const overview = overviewNodes(graph);
    const nav = host.createDiv({ cls: "cdh-rel-nav", attr: { role: "group", "aria-label": "关系类型" } });
    const buttons = new Map<View, HTMLButtonElement>();
    const description = host.createDiv({ cls: "cdh-rel-hint" });
    const query = host.createEl("input", { cls: "cdh-text-input", type: "search", attr: { enterkeyhint: "done" } });
    const results = host.createDiv({ cls: "cdh-rel-results", attr: { role: "status" } });
    const page = host.createDiv({ cls: "cdh-rel-map" });
    const detail = host.createDiv({ cls: "cdh-rel-detail" });
    if (graph.limited) host.createDiv({ cls: "cdh-rel-hint", text: "数据量较大，只展示本次整理到的部分关系和来源。" });
    let view: View = "overview";
    let selected: HTMLButtonElement | undefined;
    let picked: RelationNode | undefined;
    let pageNumber = 1, sourcePage = 1;
    this.capture = () => ({ key: project.key, scope: "list", label: picked?.name ?? titles[view], group: view,
      node: picked?.id, query: query.value, top: this.contentEl.scrollTop, page: pageNumber, evidencePage: sourcePage });
    const resetDetail = () => {
      selected?.setAttribute("aria-expanded", "false");
      selected = undefined;
      picked = undefined;
      sourcePage = 1;
      detail.empty();
    };
    const draw = (place?: GraphPlace) => {
      pageNumber = place?.page ?? 1;
      resetDetail();
      page.empty();
      page.toggleClass("is-documents", view === "notes");
      const term = query.value.trim().toLowerCase();
      const all = view === "overview" ? overview : graph[view];
      const nodes = term ? all.filter(n => n.name.toLowerCase().includes(term) || n.label.includes(term) || n.note?.path.toLowerCase().includes(term)) : all;
      results.setText(term ? `找到 ${nodes.length} 项` : "");
      const center = page.createEl("button", { cls: "cdh-rel-root", attr: { "aria-label": `打开当前项目：${project.name}` } });
      setIcon(center.createSpan({ cls: "cdh-svg" }), "folder-open");
      center.createSpan({ text: project.name });
      center.addEventListener("click", () => this.openProject(project.key));
      if (!nodes.length) {
        const empty: Record<View, string> = {
          overview: "没有可用的项目笔记，请检查同步状态和索引。",
          notes: "没有可用的项目笔记，请检查同步状态和索引。",
          people: "在项目笔记的属性中填写「参与人」「联系人」或 participants。多个人名请用列表。",
          links: "还没有跨项目链接。在项目笔记中用 [[笔记名]] 链接另一个项目的笔记。",
          chain: "在项目笔记的属性中填写「供应商」「客户」「上游」或「下游」。多个名称请用列表。",
          peers: project.sector === "Others" ? "本项目尚未分类。请在笔记属性中填写 sector，再查看同赛道项目。" : "还没有其他项目归入这个赛道。",
        };
        page.createDiv({ cls: "cdh-rel-hint", text: term ? "请换个名称或清空搜索。" : empty[view] });
        return;
      }
      let tree: HTMLElement;
      const perPage = view === "notes" ? (mobile ? 12 : 24) : PAGE;
      renderBatch(page, nodes, perPage, (node, index) => {
        if (index % perPage === 0) tree = page.createDiv({ cls: "cdh-rel-tree" });
        const branch = tree.createDiv({ cls: "cdh-rel-branch" });
        const button = branch.createEl("button", { cls: "cdh-rel-node", attr: { "aria-expanded": "false", title: node.name } });
        this.peek.bind(button, { name: node.name, relation: node });
        setIcon(button.createSpan({ cls: "cdh-svg" }), icons[node.group]);
        const text = button.createSpan({ cls: "cdh-rel-copy" });
        text.createSpan({ cls: "cdh-rel-name", text: node.name });
        const count = node.evidence.length;
        const meta = view === "notes" && node.note && !node.evidence[0].target
          ? [node.note.date, node.note.member].filter(Boolean).join(" · ") : "";
        text.createSpan({ cls: "cdh-rel-kind", text: meta || (count > 1 ? `${node.label} · ${count} 条来源` : node.label) });
        const expand = (restore?: GraphPlace) => {
          const collapse = button === selected;
          resetDetail();
          if (collapse || this.dismissed) return;
          selected = button;
          picked = node;
          sourcePage = restore?.evidencePage ?? 1;
          button.setAttribute("aria-expanded", "true");
          this.inspect(detail, node, () => {
            resetDetail();
            button.focus();
          }, sourcePage, current => { sourcePage = current; });
        };
        button.addEventListener("click", () => expand());
        if (place?.node === node.id) expand(place);
      }, current => { pageNumber = current; resetDetail(); }, pageNumber);
    };
    const choose = (next: View, place?: GraphPlace) => {
      view = next;
      for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === next));
      query.value = place?.query ?? "";
      query.hidden = next === "overview" || graph[next].length <= PAGE;
      query.placeholder = `在${titles[next]}中查找名称`;
      query.setAttribute("aria-label", query.placeholder);
      description.empty();
      if (view === "peers") {
        description.setText(`按看板分类「${project.sector}」比较，不代表上下游或交易关系。`);
      } else if ((view === "overview" || view === "chain") && !graph.chain.length) {
        description.createSpan({ text: view === "overview" ? "选择节点查看来源。暂无明确的上下游记录。" : "笔记属性中未找到明确的上下游关系。" });
        description.createEl("button", { cls: "cdh-ghost-btn", text: "查看同赛道" }).addEventListener("click", () => {
          choose("peers");
          buttons.get("peers")?.focus();
        });
      } else {
        description.setText(view === "overview" ? "每类最多展示两项，选择节点查看来源。" : "选择节点查看来源。");
      }
      draw(place);
    };
    for (const key of Object.keys(titles) as View[]) {
      const button = nav.createEl("button", { cls: "cdh-rel-filter", text: titles[key] });
      if (key !== "overview") button.createSpan({ text: String(graph[key].length) });
      button.addEventListener("click", () => choose(key));
      buttons.set(key, button);
    }
    query.addEventListener("input", () => draw());
    query.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) query.blur();
    });
    choose(this.place.group ?? "overview", this.place);
    if (this.place.top !== undefined) this.contentEl.scrollTop = this.place.top;
  }

  private inspect(host: HTMLElement, node: RelationNode, back: () => void, sourcePage: number, changePage: (page: number) => void): void {
    const header = host.createDiv({ cls: "cdh-rel-line" });
    const heading = header.createEl("h3", { text: `${node.name} · ${node.label}`, attr: { tabindex: "-1" } });
    header.createEl("button", { cls: "cdh-ghost-btn", text: "回到节点" }).addEventListener("click", back);
    header.createEl("button", { cls: "cdh-link-btn cdh-related-actions", text: "相关操作" })
      .addEventListener("click", () => this.navigate(node));
    if (node.projectKey) {
      const key = node.projectKey;
      this.graphButton(host, key, node.note?.path);
      this.projectButton(host, key);
    }
    if (node.group === "people") this.personButton(header, node.name);
    const note = node.note;
    if (note) {
      host.createEl("button", { cls: "cdh-btn-secondary cdh-rel-locate", text: "图上定位" })
        .addEventListener("click", () => this.jumpNote(note));
    }
    renderBatch(host, node.evidence, 3, proof => {
      const item = host.createDiv({ cls: "cdh-rel-evidence" });
      item.createDiv({ text: proof.reason });
      const peers = node.group === "peers";
      this.fileRow(item, proof.source, !proof.target ? "来源" : peers ? "本项目" : "链接来源");
      if (proof.target) this.fileRow(item, proof.target, peers ? "同赛道项目" : "链接目标");
      if (proof.target) {
        const target = proof.target;
        item.createEl("button", { cls: "cdh-link-btn cdh-proof-compare", text: "对照这两篇" })
          .addEventListener("click", () => this.fileAction(proof.source, "preview", target));
      }
    }, changePage, sourcePage);
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  }

  private fileRow(host: HTMLElement, note: NoteRecord, label: string): void {
    const row = host.createDiv({ cls: "cdh-rel-line" });
    const file = row.createDiv({ cls: "cdh-rel-file" });
    const jump = file.createEl("button", { cls: "cdh-link-btn cdh-proof-jump", text: `${label}：${note.title}`,
      attr: { title: "在图中定位这篇笔记" } });
    jump.addEventListener("click", () => this.jumpNote(note));
    this.peek.bind(jump, { name: note.title, file: note });
    file.createDiv({ cls: "cdh-muted-text", text: note.path });
    this.fileActions(row, note);
  }

  private currentNote(note: NoteRecord): boolean {
    if (this.dismissed) return false;
    if (this.plugin.profile !== this.profile || !currentFile(this.plugin, note)) {
      new Notice(stale);
      return false;
    }
    return true;
  }

  private fileAction(note: NoteRecord, action: "preview" | "open", compare?: NoteRecord | true): void {
    this.peek.dismiss();
    if (!this.currentNote(note)) return;
    if (compare && compare !== true && !this.currentNote(compare)) return;
    const original = (path: string) => {
      if (this.dismissed) return;
      this.close();
      this.actions.open(path);
    };
    if (action === "open") original(note.path);
    else openFilePreview(this.plugin, note.path, original, {
      compare: compare === true ? true : compare && this.app.vault.getFileByPath(compare.path)!,
      closeParent: () => { this.skipLast = true; this.close(); },
      locate: (key, path) => {
        if (this.dismissed) return;
        const current = this.snapshot();
        if (current.path === path && (!key || current.key === key)) return;
        if (key) this.followProject(key, path);
        else {
          const linked = this.plugin.engine.getNote(path);
          if (linked) this.jumpNote(linked);
        }
      },
    });
  }

  private fileActions(row: HTMLElement, note: NoteRecord): void {
    for (const action of ["preview", "open"] as const) {
      const text = action === "preview" ? "预览" : "打开";
      const button = row.createEl("button", { cls: "cdh-ghost-btn", text, attr: { "aria-label": `${text}：${note.title}` } });
      button.addEventListener("click", () => this.fileAction(note, action));
    }
  }

  private openProject(key: string): void {
    if (this.dismissed) return;
    const { engine } = this.plugin;
    if (!engine.isMetadataReady || !engine.getCompany(key)) { new Notice(stale); return; }
    this.close();
    this.actions.project(key);
  }

  onClose(): void {
    this.dismissed = true;
    this.stopScene?.();
    this.peek.destroy();
    this.stopMap();
    this.graph = undefined;
    this.layouts.clear();
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
