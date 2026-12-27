import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { watchMobileEditing } from "./mobileEditing";
import { isNoteTemplate } from "./noteTemplates";
import { buildRelationships, overviewNodes, type RelationGroup, type RelationNode, type RelationshipGraph } from "./relationships";
import type { CompanyEntity, NoteRecord } from "./types";
import { renderBatch } from "./ui";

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

  constructor(private plugin: CdhDealHubPlugin, private key: string, private actions: Actions) {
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
    const task = buildRelationships(this.app, engine, profile, project);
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
          this.renderGraph(status, project, result.value);
          return;
        }
      } while (performance.now() < until);
      this.timer = window.setTimeout(step, 0);
    };
    step();
  }

  private renderGraph(host: HTMLElement, project: CompanyEntity, graph: RelationshipGraph): void {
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
      const term = query.value.trim().toLowerCase();
      const all = view === "overview" ? overview : graph[view];
      const nodes = term ? all.filter(n => n.name.toLowerCase().includes(term) || n.label.includes(term)) : all;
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
      renderBatch(page, nodes, PAGE, (node, index) => {
        if (index % PAGE === 0) tree = page.createDiv({ cls: "cdh-rel-tree" });
        const branch = tree.createDiv({ cls: "cdh-rel-branch" });
        const button = branch.createEl("button", { cls: "cdh-rel-node", attr: { "aria-expanded": "false", title: node.name } });
        setIcon(button.createSpan({ cls: "cdh-svg" }), icons[node.group]);
        const text = button.createSpan({ cls: "cdh-rel-copy" });
        text.createSpan({ cls: "cdh-rel-name", text: node.name });
        const count = node.evidence.length;
        text.createSpan({ cls: "cdh-rel-kind", text: count > 1 ? `${node.label} · ${count} 条来源` : node.label });
        button.addEventListener("click", () => {
          const collapse = button === selected;
          resetDetail();
          if (collapse || this.dismissed) return;
          selected = button;
          button.setAttribute("aria-expanded", "true");
          this.inspect(detail, node, () => {
            resetDetail();
            button.focus();
          });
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

  private inspect(host: HTMLElement, node: RelationNode, back: () => void): void {
    const header = host.createDiv({ cls: "cdh-rel-line" });
    const heading = header.createEl("h3", { text: `${node.name} · ${node.label}`, attr: { tabindex: "-1" } });
    header.createEl("button", { cls: "cdh-ghost-btn", text: "回到节点" }).addEventListener("click", back);
    if (node.projectKey) {
      const key = node.projectKey;
      host.createEl("button", { cls: "cdh-btn-secondary", text: "打开项目" }).addEventListener("click", () => this.openProject(key));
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
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
