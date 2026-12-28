import { Modal, Notice, setIcon, type TFile } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { canPreview, openFilePreview } from "./filePreview";
import { linkedFile } from "./previewLinks";
import { watchMobileEditing } from "./mobileEditing";
import { KIT_LIMIT } from "./workspaceMemory";
import { navigateChoices, localDay } from "./ui";
import type { CompanyEntity } from "./types";

interface Material { path: string; title: string; file: TFile }

/** Selection never grants access. Recheck project membership, current file identity
 * and usability again at every open, clipboard or comparison boundary. */
export function kitFile(plugin: CdhDealHubPlugin, key: string, path: string): Material | undefined {
  if (!plugin.profile.current || !plugin.engine.isMetadataReady || plugin.isSyncFile(path)) return;
  const file = plugin.app.vault.getFileByPath(path);
  if (!file) return;
  const note = plugin.engine.getNote(path);
  if (note) {
    if (note.companyKey !== key || linkedFile(plugin, file, "") !== file) return;
    return { path, title: note.title, file };
  }
  const attachment = plugin.engine.getAttachment(path);
  if (attachment?.companyKey === key) return { path, title: attachment.name, file };
}

export function kitSelections(plugin: CdhDealHubPlugin, key: string): Material[] {
  const rows: Material[] = [];
  for (const path of plugin.work.kitPaths(key)) {
    const item = kitFile(plugin, key, path);
    if (item) rows.push(item);
  }
  return rows;
}

function setSelection(plugin: CdhDealHubPlugin, key: string, items: readonly string[]) {
  plugin.work.setKit(key, items);
  plugin.engine.trigger("kit-updated", key);
}

export function toggleMaterial(plugin: CdhDealHubPlugin, key: string, path: string, expected: boolean) {
  const paths = plugin.work.kitPaths(key);
  if (paths.includes(path) !== expected) throw new Error("资料包已变更，请重新打开。");
  if (!expected && !kitFile(plugin, key, path)) throw new Error("文件已移动或不属于此项目，请刷新后再选。");
  setSelection(plugin, key, expected ? paths.filter(p => p !== path) : [...paths, path]);
}

export function syncKitButton(button: HTMLButtonElement, plugin: CdhDealHubPlugin, key: string) {
  const on = plugin.work.kitPaths(key).includes(button.dataset.path!);
  button.setAttribute("aria-pressed", String(on));
  button.title = on ? "移出项目资料包" : "加入项目资料包";
  button.setAttribute("aria-label", `${button.title}：${button.dataset.title}`);
  setIcon(button, on ? "bookmark-check" : "bookmark-plus");
}

export function kitToggle(host: HTMLElement, plugin: CdhDealHubPlugin, key: string, path: string, title: string) {
  const work = plugin.work;
  const file = plugin.app.vault.getFileByPath(path);
  if (!file) return;
  const button = host.createEl("button", { cls: "cdh-link-btn cdh-kit-toggle" });
  button.dataset.path = path;
  button.dataset.title = title;
  syncKitButton(button, plugin, key);
  button.addEventListener("click", e => {
    e.stopPropagation();
    try {
      if (work !== plugin.work || plugin.app.vault.getFileByPath(path) !== file) throw new Error("文件已变化，请重新选择。");
      toggleMaterial(plugin, key, path, button.getAttribute("aria-pressed") === "true");
    } catch (error) { new Notice((error as Error).message); }
    syncKitButton(button, plugin, key);
  });
}

export function renderKitStrip(host: HTMLElement, plugin: CdhDealHubPlugin, company: CompanyEntity, preview: (path: string) => void) {
  host.empty();
  const key = company.key, paths = plugin.work.kitPaths(key);
  const edit = host.createEl("button", { cls: "cdh-link-btn cdh-kit-open", attr: { "aria-haspopup": "dialog", title: "选择会前资料、对照笔记或复制链接" } });
  setIcon(edit.createSpan({ cls: "cdh-xs-svg" }), "folder-heart");
  edit.createSpan({ text: paths.length ? `资料包 ${paths.length}` : "选会前资料" });
  edit.addEventListener("click", () => new ProjectKitModal(plugin, key).open());
  if (!paths.length) return;
  const list = host.createDiv({ cls: "cdh-kit-shortcuts" });
  for (const item of kitSelections(plugin, key)) {
    const trigger = list.createEl("button", { cls: "cdh-kit-shortcut", attr: { title: item.path } });
    setIcon(trigger.createSpan({ cls: "cdh-xs-svg" }), item.file.extension === "md" ? "file-text" : "paperclip");
    trigger.createSpan({ text: item.title });
    trigger.addEventListener("click", () => {
      if (kitFile(plugin, key, item.path)?.file !== item.file) { new Notice("资料已变化，请重新打开资料包。"); return; }
      if (canPreview(item.path)) preview(item.path);
      else void plugin.openOriginal(item.path);
    });
  }
  if (!list.childElementCount) list.createSpan({ cls: "cdh-muted-text", text: "等待资料同步" });
}

export class ProjectKitModal extends Modal {
  private stopEditing?: () => void;
  private origin: CdhDealHubPlugin["work"];
  private first?: Material;
  constructor(private plugin: CdhDealHubPlugin, private key: string) {
    super(plugin.app);
    this.origin = plugin.work;
  }
  onOpen(): void {
    const { contentEl: root, plugin, key, origin: work } = this;
    const company = plugin.engine.getCompany(key);
    if (!company || !plugin.profile.current) { new Notice("项目已变化，请重新打开。"); this.close(); return; }
    this.setTitle(`项目资料包 · ${company.name}`);
    this.modalEl.addClass("cdh-note-sheet", "cdh-kit-modal");
    root.addClass("cdh-intake-modal", "cdh-kit");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const bar = root.createDiv({ cls: "cdh-kit-head" });
    const status = bar.createSpan({ cls: "cdh-muted-text", attr: { role: "status" } });
    const copy = bar.createEl("button", { cls: "cdh-link-btn cdh-kit-copy", text: "复制内部链接" });
    bar.createEl("button", { cls: "cdh-btn-primary cdh-kit-finish", text: "完成" }).addEventListener("click", () => this.close());
    const message = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const chosen = root.createDiv({ cls: "cdh-kit-picked" });
    const field = root.createEl("input", { type: "search", cls: "cdh-text-input cdh-kit-query", placeholder: "搜索本项目的笔记和附件",
      attr: { "aria-label": "搜索项目资料", maxlength: "160", autocapitalize: "off", enterkeyhint: "go" } });
    const results = root.createDiv({ cls: "cdh-kit-results" });
    const valid = () => plugin.work === work && plugin.profile.current && plugin.engine.getCompany(key) === company;
    const apply = (fn: () => void, target?: number) => {
      message.empty();
      if (!valid()) { message.setText("项目或索引已更新，请重新打开资料包。"); return; }
      try { fn(); }
      catch (e) { message.setText((e as Error).message); }
      draw();
      if (target !== undefined) (chosen.children[target]?.querySelector<HTMLElement>("button:not(:disabled)") ?? field).focus({ preventScroll: true });
    };
    const options = () => {
      results.empty();
      const paths = work.kitPaths(key);
      if (paths.length === KIT_LIMIT) { results.createDiv({ cls: "cdh-muted-text", text: "移出一份后可继续添加，原文件不会删除。" }); return; }
      const term = field.value.trim().normalize("NFKC").toLowerCase();
      const offer = (path: string, title: string, label: string) => {
        if (paths.includes(path) || (term && !`${title} ${path}`.normalize("NFKC").toLowerCase().includes(term))) return;
        const item = kitFile(plugin, key, path);
        if (!item) return;
        const add = results.createEl("button", { cls: "cdh-kit-option", attr: { title: path, "aria-label": `加入资料包：${title}` } });
        setIcon(add.createSpan({ cls: "cdh-xs-svg" }), "plus");
        add.createSpan({ cls: "cdh-fr-name", text: title });
        add.createSpan({ cls: "cdh-muted-text", text: label });
        add.addEventListener("click", () => apply(() => {
          if (kitFile(plugin, key, path)?.file !== item.file) throw new Error("资料已变化，请重新选择。");
          toggleMaterial(plugin, key, path, false);
          field.value = "";
        }));
      };
      for (const n of company.notes) {
        if (!n.isIndexOrUtility) offer(n.path, n.title, (n.date || localDay(new Date(n.mtime))).slice(5));
        if (results.childElementCount >= 7) break;
      }
      for (const a of company.attachments) {
        offer(a.path, a.name, a.ext.toUpperCase());
        if (results.childElementCount >= 12) break;
      }
      if (!results.childElementCount) results.createDiv({ cls: "cdh-muted-text", text: term ? "没找到可添加的资料，换个关键词。" : "本项目没有其他可添加的资料。" });
    };
    const draw = () => {
      const paths = work.kitPaths(key);
      if (this.first && !paths.includes(this.first.path)) this.first = undefined;
      status.setText(this.first ? "再选一篇笔记对照" : `${paths.length} / ${KIT_LIMIT} · 仅本机`);
      copy.disabled = !paths.length;
      chosen.empty();
      if (!paths.length) chosen.createDiv({ cls: "cdh-muted-text", text: "加入常看的笔记或附件，项目档案和会前准备都会显示。" });
      paths.forEach((path, index) => {
        const item = kitFile(plugin, key, path);
        const title = item?.title ?? `${path.split("/").pop()}（未就绪）`;
        const line = chosen.createDiv({ cls: "cdh-kit-row" });
        const open = line.createEl("button", { cls: "cdh-kit-file", text: title, attr: { title: path } });
        open.disabled = !item;
        open.addEventListener("click", () => {
          if (!item || !valid() || kitFile(plugin, key, path)?.file !== item.file) { message.setText("资料已变化，请重新打开。"); return; }
          if (canPreview(path)) openFilePreview(plugin, path, f => void plugin.openOriginal(f));
          else { this.close(); void plugin.openOriginal(path); }
        });
        if (item?.file.extension === "md") {
          const anchor = this.first?.path === path;
          line.createEl("button", { text: anchor ? "取消" : this.first ? "与它对照" : "对照", cls: "cdh-link-btn cdh-kit-compare",
            attr: { "aria-pressed": String(anchor) } }).addEventListener("click", () => apply(() => {
              if (anchor) { this.first = undefined; return; }
              if (kitFile(plugin, key, path)?.file !== item.file) throw new Error("资料已变化，请重新选择。");
              if (!this.first) { this.first = item; return; }
              const left = this.first;
              this.first = undefined;
              if (kitFile(plugin, key, left.path)?.file !== left.file) throw new Error("第一篇笔记已变化，请重新选择。");
              openFilePreview(plugin, left.path, f => void plugin.openOriginal(f), { compare: item.file });
            }));
        }
        for (const up of [true, false]) {
          const label = up ? "移到首位" : "移出资料包";
          const btn = line.createEl("button", { cls: `cdh-kit-icon ${up ? "cdh-kit-first" : "cdh-kit-remove"}`, attr: { title: label, "aria-label": `${label}：${title}` } });
          setIcon(btn, up ? "arrow-up-to-line" : "x");
          btn.disabled = up && !index;
          btn.addEventListener("click", () => apply(() => {
            if (paths !== work.kitPaths(key)) throw new Error("资料包已变化，请再试。");
            const next = paths.filter(p => p !== path);
            if (up) next.unshift(path);
            setSelection(plugin, key, next);
          }, up ? 0 : Math.max(0, index - 1)));
        }
      });
      options();
    };
    copy.addEventListener("click", async () => {
      const items = kitSelections(plugin, key);
      if (!valid() || !items.length || items.length !== work.kitPaths(key).length) {
        message.setText("有资料未就绪，请先完成同步或移出失效项。"); return;
      }
      const links = items.map(item => `- ${this.app.fileManager.generateMarkdownLink(item.file, "").replace(/^!/, "")}`);
      try { await navigator.clipboard.writeText(links.join("\n")); new Notice(`已复制 ${links.length} 个库内链接`); }
      catch { message.setText("无法访问剪贴板，请授权后重试。"); }
    });
    field.addEventListener("input", e => { if (!(e as InputEvent).isComposing) options(); });
    field.addEventListener("compositionend", options);
    navigateChoices(field, results);
    draw();
  }
  onClose(): void { this.stopEditing?.(); this.first = undefined; this.contentEl.empty(); }
}
