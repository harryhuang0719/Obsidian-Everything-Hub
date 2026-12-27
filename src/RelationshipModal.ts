import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { watchMobileEditing } from "./mobileEditing";
import { mobile } from "./runtime";
import { isNoteTemplate } from "./noteTemplates";
import { buildRelationships, buildVaultNetwork, overviewNodes, type RelationGroup, type RelationNode, type RelationshipGraph } from "./relationships";
import type { CompanyEntity, NoteRecord } from "./types";
import { renderBatch } from "./ui";
import { layoutNetwork, type NoteNetwork } from "./noteNetwork";
import { NetworkCanvas } from "./NetworkCanvas";

interface Actions {
  open(path: string): void;
  project(key: string): void;
  preview(path: string): void;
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

export class RelationshipModal extends Modal {
  private stopEditing?: () => void;
  private timer?: number;
  private dismissed = false;
  private map?: NetworkCanvas;

  constructor(private plugin: CdhDealHubPlugin, private key: string, private actions: Actions, private notePath?: string) {
    super(plugin.app);
  }

  onOpen(): void {
    this.dismissed = false;
    this.setTitle("项目关系图");
    this.modalEl.addClass("cdh-relation-modal");
    this.contentEl.addClass("cdh-intake-modal", "cdh-relations");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const { engine, profile } = this.plugin;
    const project = engine.getCompany(this.key);
    const status = this.contentEl.createDiv({ attr: { role: "status" }, text: "正在整理项目笔记与双向链接…" });
    this.contentEl.createEl("button", { cls: "cdh-ghost-btn cdh-rel-close", text: "关闭" })
      .addEventListener("click", () => this.close());
    if (!project || !engine.isMetadataReady) { status.setText(stale); return; }
    this.run(buildRelationships(this.app, engine, profile, project), status, project,
      graph => this.renderScopes(status, project, graph));
  }

  private run<T>(task: Generator<void, T>, status: HTMLElement, project: CompanyEntity, ready: (value: T) => void): void {
    const { engine, profile } = this.plugin;
    const step = () => {
      this.timer = undefined;
      if (this.dismissed) return;
      if (!engine.isMetadataReady || this.plugin.profile !== profile || engine.getCompany(this.key) !== project) {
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
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.map?.destroy();
    this.map = undefined;
  }

  private renderScopes(host: HTMLElement, project: CompanyEntity, graph: RelationshipGraph): void {
    this.setTitle(`关系图 · ${project.name}`);
    const nav = host.createDiv({ cls: "cdh-network-nav", attr: { role: "group", "aria-label": "关系视图" } });
    const panel = host.createDiv({ cls: "cdh-network-panel" });
    const labels = { project: "项目图", vault: "全库链接", list: "关系列表" };
    type Scope = keyof typeof labels;
    const buttons = new Map<Scope, HTMLButtonElement>();
    const layouts = new Map<Scope, { net: NoteNetwork; positions: Float32Array }>();
    const show = (scope: Scope, path?: string) => {
      this.stopMap();
      panel.empty();
      this.contentEl.scrollTop = 0;
      for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(scope === key));
      if (scope === "list") {
        this.renderList(panel, project, graph, note => show("project", note.path));
        return;
      }
      const render = ({ net, positions }: { net: NoteNetwork; positions: Float32Array }) => {
        if (!net.files.size) {
          panel.createDiv({ cls: "cdh-rel-hint", text: net.vault ? "还没有可显示的链接。在笔记中用 [[笔记名]] 指向另一篇已索引的笔记。" : "暂无可显示的项目笔记。" });
          return;
        }
        this.renderNetwork(panel, net, positions, path, !net.vault && graph.limited);
      };
      const cached = layouts.get(scope);
      if (cached) { render(cached); return; }
      panel.setAttribute("role", "status");
      panel.setText(scope === "vault" ? "正在整理库内已解析的链接…" : "正在排列项目节点…");
      const prepare = (net: NoteNetwork) => this.run(layoutNetwork(net), panel, project, positions => {
        const item = { net, positions };
        layouts.set(scope, item);
        render(item);
      });
      if (scope === "project") prepare(graph.network);
      else this.run(buildVaultNetwork(this.app, this.plugin.engine, project), panel, project, prepare);
    };
    for (const scope of Object.keys(labels) as Scope[]) {
      const button = nav.createEl("button", { cls: "cdh-network-tab", text: labels[scope], attr: { "data-scope": scope } });
      button.addEventListener("click", () => {
        if (button.getAttribute("aria-pressed") !== "true") show(scope);
      });
      buttons.set(scope, button);
    }
    nav.appendChild(this.contentEl.querySelector(".cdh-rel-close")!);
    show("project", this.notePath);
  }

  private renderNetwork(host: HTMLElement, net: NoteNetwork, positions: Float32Array, path?: string, partial = false): void {
    const { points, project } = net;
    const shell = host.createDiv({ cls: "cdh-net-shell" });
    const figure = shell.createDiv({ cls: "cdh-net-figure" });
    const plot = figure.createDiv({ cls: "cdh-net-plot" });
    const tools = figure.createDiv({ cls: "cdh-net-tools" });
    const count = tools.createSpan({ cls: "cdh-net-count", text: `${net.files.size} 篇笔记 · ${net.links} 条链接` });
    if (partial || net.limited) count.createSpan({ text: " · 部分", attr: { title: "已达到本次图谱上限，仅显示部分节点或链接" } });
    const legend = figure.createDiv({ cls: "cdh-net-legend" });
    const names = { project: "当前项目", note: "项目笔记", linked: net.vault ? "其他笔记" : "外部笔记", people: "人物", chain: "上下游" };
    const kinds = new Set(points.map(point => point.kind));
    for (const kind of Object.keys(names) as (keyof typeof names)[]) {
      if (kinds.has(kind)) legend.createSpan({ cls: `cdh-net-key is-${kind}`, text: names[kind] });
    }
    const side = shell.createDiv({ cls: "cdh-net-side" });
    const query = side.createEl("input", { cls: "cdh-text-input cdh-net-search", type: "search",
      placeholder: net.vault ? "查找笔记或路径" : "查找笔记、人物或企业", attr: { "aria-label": "查找图中节点", autocapitalize: "off", enterkeyhint: "search" } });
    const info = side.createDiv({ cls: "cdh-net-info" });
    // Mobile WebViews synthesize mouse events after touchend. Dismissing the
    // keyboard on mousedown would move the result before its click arrives.
    info.addEventListener("mousedown", event => {
      if (event.button === 0 && query.ownerDocument.activeElement === query && (event.target as Element).closest("button")) {
        event.preventDefault();
      }
    });
    const degrees = new Uint16Array(points.length);
    for (const edge of net.edges) if (edge.kind === "link") { degrees[edge.from]++; degrees[edge.to]++; }
    const order = points.map((_, i) => i).filter(i => points[i].kind !== "project")
      .sort((a, b) => degrees[b] - degrees[a] || points[b].edges.length - points[a].edges.length);
    let matches: number[] | undefined;
    const show = (id: number, locate = false) => {
      query.value = "";
      query.blur();
      matches = undefined;
      map.focus(id, locate);
      describe(id);
      // A phone stacks details below the map. Keep the selected actions in
      // reach without scrolling the underlying note, even after IME dismissal.
      if (id >= 0 || locate) this.contentEl.ownerDocument.defaultView!.requestAnimationFrame(() => {
        if (this.map !== map || !info.isConnected || this.contentEl.clientWidth >= 660) return;
        const target = info.querySelector<HTMLElement>(".cdh-net-actions,.cdh-net-summary") ?? info.firstElementChild!;
        const delta = target.getBoundingClientRect().bottom - this.contentEl.getBoundingClientRect().bottom + 10;
        if (locate || delta > 0) this.contentEl.scrollTop += delta;
      });
      else this.contentEl.scrollTop = 0;
    };
    const map = this.map = new NetworkCanvas(plot, net, positions, show);
    tools.appendChild(plot.querySelector(".cdh-net-controls")!);
    const describe = (id: number) => {
      info.empty();
      info.scrollTop = 0;
      const point = points[id];
      const heading = info.createDiv({ cls: "cdh-rel-line cdh-net-heading" });
      const title = heading.createEl("h3", { attr: { role: "status" } });
      const related = point ? net.neighborhood(id) : undefined;
      const visible = related ? Array.from(related.keys()) : matches ?? order;
      const back = () => {
        heading.createEl("button", { cls: "cdh-link-btn", text: "全部节点" }).addEventListener("click", () => show(-1));
      };
      if (point) {
        title.setText(point.name);
        back();
        const key = point.kind === "project" ? project.key : point.relation?.projectKey ?? point.file?.companyKey;
        if (point.file) {
          const note = point.file;
          const meta = info.createDiv({ cls: "cdh-net-path", text: note.path });
          meta.title = note.path;
          const buttons = info.createDiv({ cls: "cdh-rel-line cdh-net-actions" });
          this.fileActions(buttons, note);
          if (key && this.plugin.engine.getCompany(key)) this.projectButton(buttons, key);
        } else {
          if (key) this.projectButton(info, key);
          if (point.relation) info.createDiv({ cls: "cdh-net-path", text: `属性来源 · ${point.relation.evidence[0].reason}` });
        }
        info.createDiv({ cls: "cdh-net-summary", text: visible.length ? `直接关联 · ${visible.length}` : "暂无其他直接关联" });
      } else if (matches) {
        title.setText(visible.length ? `匹配节点 · ${visible.length}` : "没有匹配的节点");
        back();
      } else {
        title.setText(net.vault ? "已链接的笔记" : "关联节点");
        this.projectButton(heading, project.key);
        info.createDiv({ cls: "cdh-net-summary", text: net.vault ? "仅显示已解析的笔记链接。点选节点看链入和链出。" :
          "实线是笔记链接，虚线是项目归属或笔记属性。" });
      }
      const rows = info.createDiv({ cls: "cdh-net-rows" });
      renderBatch(rows, visible, 10, index => {
        const other = points[index];
        const label = related?.get(index) ?? other.relation?.label ?? (degrees[index] ? `${degrees[index]} 条链接` : names[other.kind]);
        const row = rows.createEl("button", { cls: `cdh-net-row is-${other.kind}`, attr: { title: other.file?.path ?? other.name } });
        row.createSpan({ cls: "cdh-net-row-name", text: other.name });
        row.createSpan({ cls: "cdh-net-row-meta", text: label });
        row.addEventListener("click", () => show(index, true));
      });
    };
    const search = () => {
      const term = query.value.normalize("NFKC").trim().toLowerCase();
      matches = undefined;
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
    query.addEventListener("input", event => { if (!(event as InputEvent).isComposing) search(); });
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
    const initial = path ? net.files.get(path) : undefined;
    if (path && initial === undefined) new Notice("当前笔记不在本次图谱内，已显示项目全图。");
    show(initial ?? -1, initial !== undefined);
  }

  private projectButton(host: HTMLElement, key: string): void {
    host.createEl("button", { cls: "cdh-link-btn cdh-net-project", text: "打开项目" })
      .addEventListener("click", () => this.openProject(key));
  }

  private renderList(host: HTMLElement, project: CompanyEntity, graph: RelationshipGraph, locate: (note: NoteRecord) => void): void {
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
    const resetDetail = () => {
      selected?.setAttribute("aria-expanded", "false");
      selected = undefined;
      detail.empty();
    };
    const draw = () => {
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
        setIcon(button.createSpan({ cls: "cdh-svg" }), icons[node.group]);
        const text = button.createSpan({ cls: "cdh-rel-copy" });
        text.createSpan({ cls: "cdh-rel-name", text: node.name });
        const count = node.evidence.length;
        const meta = view === "notes" && node.note && !node.evidence[0].target
          ? [node.note.date, node.note.member].filter(Boolean).join(" · ") : "";
        text.createSpan({ cls: "cdh-rel-kind", text: meta || (count > 1 ? `${node.label} · ${count} 条来源` : node.label) });
        button.addEventListener("click", () => {
          const collapse = button === selected;
          resetDetail();
          if (collapse || this.dismissed) return;
          selected = button;
          button.setAttribute("aria-expanded", "true");
          this.inspect(detail, node, () => {
            resetDetail();
            button.focus();
          }, locate);
        });
      }, resetDetail);
    };
    const choose = (next: View) => {
      view = next;
      for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === next));
      query.value = "";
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
      draw();
    };
    for (const key of Object.keys(titles) as View[]) {
      const button = nav.createEl("button", { cls: "cdh-rel-filter", text: titles[key] });
      if (key !== "overview") button.createSpan({ text: String(graph[key].length) });
      button.addEventListener("click", () => choose(key));
      buttons.set(key, button);
    }
    query.addEventListener("input", draw);
    query.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) query.blur();
    });
    choose("overview");
  }

  private inspect(host: HTMLElement, node: RelationNode, back: () => void, locate: (note: NoteRecord) => void): void {
    const header = host.createDiv({ cls: "cdh-rel-line" });
    const heading = header.createEl("h3", { text: `${node.name} · ${node.label}`, attr: { tabindex: "-1" } });
    header.createEl("button", { cls: "cdh-ghost-btn", text: "回到节点" }).addEventListener("click", back);
    if (node.projectKey) {
      const key = node.projectKey;
      host.createEl("button", { cls: "cdh-btn-secondary", text: "打开项目" }).addEventListener("click", () => this.openProject(key));
    }
    const note = node.note;
    if (note) {
      host.createEl("button", { cls: "cdh-btn-secondary cdh-rel-locate", text: "图上定位" })
        .addEventListener("click", () => locate(note));
    }
    renderBatch(host, node.evidence, 3, proof => {
      const item = host.createDiv({ cls: "cdh-rel-evidence" });
      item.createDiv({ text: proof.reason });
      const peers = node.group === "peers";
      this.fileRow(item, proof.source, !proof.target ? "来源" : peers ? "本项目" : "链接来源");
      if (proof.target) this.fileRow(item, proof.target, peers ? "同赛道项目" : "链接目标");
    });
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  }

  private fileRow(host: HTMLElement, note: NoteRecord, label: string): void {
    const row = host.createDiv({ cls: "cdh-rel-line" });
    const file = row.createDiv({ cls: "cdh-rel-file" });
    file.createDiv({ text: `${label}：${note.title}` });
    file.createDiv({ cls: "cdh-muted-text", text: note.path });
    this.fileActions(row, note);
  }

  private fileActions(row: HTMLElement, note: NoteRecord): void {
    for (const action of ["preview", "open"] as const) {
      const text = action === "preview" ? "预览" : "打开";
      const button = row.createEl("button", { cls: "cdh-ghost-btn", text, attr: { "aria-label": `${text}：${note.title}` } });
      button.addEventListener("click", () => {
        if (this.dismissed) return;
        const { engine } = this.plugin;
        if (!engine.isMetadataReady || engine.getNote(note.path) !== note || this.app.vault.getFileByPath(note.path)?.stat.mtime !== note.mtime ||
            isNoteTemplate(this.app, note.path)) { new Notice(stale); return; }
        if (action === "open") this.close();
        this.actions[action](note.path);
      });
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
    this.stopMap();
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
