import { MarkdownView, Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { watchMobileEditing } from "./mobileEditing";
import { mobile } from "./runtime";
import { createProjectNote, NOTE_TYPES, projectDestinations, projectNoteName } from "./projectNotes";
import type { CreatedProjectNote, NoteRequest, ProjectNoteKind, ProjectNoteSeed } from "./projectNotes";
import type { CompanyEntity } from "./types";
import { localDay } from "./ui";
import type { VaultProfile } from "./vaultProfile";

// A device's inferred membership is not a write preference. Remember a
// successful confirmation only for this loaded profile, never for other vaults.
const confirmed = new WeakSet<VaultProfile>();

/** Pick a destination before creating a real file. Body editing belongs to Obsidian. */
export class ProjectNoteModal extends Modal {
  private stopEditing?: () => void;
  private dismissed = false;

  constructor(private plugin: CdhDealHubPlugin, private project: CompanyEntity, private seed: ProjectNoteSeed) {
    super(plugin.app);
  }

  onOpen(): void {
    const { plugin, project, seed, contentEl: root } = this;
    const profile = plugin.profile;
    const choices = projectDestinations(this.app, profile, project, seed.source);
    this.setTitle("新建笔记");
    this.modalEl.addClass("cdh-note-sheet");
    root.addClass("cdh-intake-modal", "cdh-note-composer");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const form = root.createDiv({ cls: "cdh-note-form" });
    form.toggleClass("cdh-mobile-intake", mobile);
    const heading = form.createDiv({ cls: "cdh-note-heading" });
    setIcon(heading.createSpan({ cls: "cdh-note-symbol" }), "folder-open");
    heading.createSpan({ text: project.name });
    if (profile.team) heading.createSpan({ cls: "cdh-note-shared", text: "团队可见" });
    if (!choices.length) {
      form.createDiv({ cls: "cdh-form-feedback", attr: { role: "alert" }, text: profile.team ?
        "找不到可用的本人目录。请在「设备与同步」中确认成员目录，重新启用插件后再试。" : "找不到合适的项目目录。请检查本机同步状态并刷新索引。" });
      form.createEl("button", { cls: "cdh-btn-secondary", text: "关闭" }).addEventListener("click", () => this.close());
      return;
    }
    const field = (parent: HTMLElement, label: string) => {
      const row = parent.createEl("label", { cls: "cdh-field" });
      row.createSpan({ text: label, cls: "cdh-field-label" });
      return row;
    };
    const title = field(form, "标题").createEl("input", { cls: "cdh-text-input cdh-new-title", type: "text",
      attr: { maxlength: "180", enterkeyhint: "done", autocomplete: "off" } });
    const fields = form.createDiv({ cls: "cdh-note-fields" });
    const kind = field(fields, "模板").createEl("select", { cls: "cdh-select cdh-note-kind" });
    for (const [value, type] of Object.entries(NOTE_TYPES)) kind.createEl("option", { value, text: type.label });
    kind.value = seed.kind ?? "note";
    const date = field(fields, "日期").createEl("input", { cls: "cdh-text-input cdh-new-date", type: "date",
      attr: { min: "2018-01-01", max: "2035-12-31" } });
    date.value = seed.date ?? localDay();
    const template = form.createDiv({ cls: "cdh-note-template" });
    let link: HTMLInputElement | undefined;
    if (seed.source) {
      const row = form.createEl("label", { cls: "cdh-note-check" });
      link = row.createEl("input", { type: "checkbox" });
      link.checked = true;
      row.createSpan({ text: `链接到：${seed.source.split("/").pop()!.replace(/\.md$/, "")}`, attr: { title: seed.source } });
    }
    const destination = form.createDiv({ cls: "cdh-note-destination" });
    let folders: HTMLSelectElement | undefined;
    if (choices.length > 1) {
      folders = field(destination, "项目目录").createEl("select", { cls: "cdh-select cdh-note-folder" });
      const common = choices[0].folder.split("/");
      for (const { folder } of choices) {
        const parts = folder.split("/");
        let i = 0;
        while (i < common.length && parts[i] === common[i]) i++;
        common.length = i;
      }
      for (const { folder } of choices) {
        const relative = folder.split("/").slice(common.length).join("/");
        folders.createEl("option", { value: folder, text: relative || "项目主目录", attr: { title: folder } });
      }
    }
    const where = destination.createDiv({ cls: "cdh-note-path" });
    const filename = destination.createDiv({ cls: "cdh-note-name" });
    let confirm: HTMLInputElement | undefined;
    if (profile.team && !profile.preferredOwner && !confirmed.has(profile)) {
      const label = form.createEl("label", { cls: "cdh-note-check" });
      confirm = label.createEl("input", { type: "checkbox" });
      label.createSpan({ text: `确认 ${profile.ownerRoot} 是我的成员目录` });
    }
    const feedback = form.createDiv({ cls: "cdh-form-feedback", attr: { role: "alert" } });
    const footer = form.createDiv({ cls: "cdh-modal-footer" });
    const cancel = footer.createEl("button", { cls: "cdh-btn-secondary cdh-note-cancel", text: "取消" });
    const create = footer.createEl("button", { cls: "cdh-btn-primary cdh-note-create", text: "创建并编辑" });
    const request = (): NoteRequest => ({ kind: kind.value as ProjectNoteKind, title: title.value, date: date.value,
      source: link?.checked ? seed.source : undefined, folder: folders?.value ?? choices[0].folder });
    let saved: CreatedProjectNote | undefined;
    let busy = false;
    const preview = () => {
      if (busy || saved) return;
      const values = request(), type = NOTE_TYPES[values.kind];
      title.placeholder = `${project.name} · ${type.label}`;
      template.setText(type.sections.length ? type.sections.join(" · ") : "");
      const isNew = !choices[folders?.selectedIndex ?? 0].existing;
      where.setText(`${isNew ? "新建目录" : "保存到"} · ${values.folder}/`);
      const name = `${projectNoteName(project, values)}.md`;
      const exists = this.app.vault.getAbstractFileByPath(`${values.folder}/${name}`);
      filename.setText(values.date ? name + (exists ? "（重名，将加序号）" : "") : "请选择日期");
      create.disabled = !!confirm && !confirm.checked;
    };
    form.addEventListener("input", preview);
    preview();
    cancel.addEventListener("click", () => this.close());
    title.addEventListener("keydown", e => {
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (mobile || create.disabled) title.blur();
      else create.click();
    });
    const current = () => !this.dismissed && plugin.engine.isMetadataReady && plugin.profile === profile ?
      plugin.engine.getCompany(project.key) : undefined;
    const inputs = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select");
    const submit = async () => {
      if (busy || create.disabled) return;
      const values = request();
      busy = true;
      create.disabled = cancel.disabled = true;
      inputs.forEach(f => f.disabled = true);
      feedback.empty();
      create.setText(saved ? "正在打开…" : "正在创建…");
      try {
        if (!saved) {
          saved = await createProjectNote(this.app, profile, project, values, current);
          if (confirm?.checked) confirmed.add(profile);
          plugin.rememberCreatedNote(saved.file, project.key);
        }
        const { file, cursor } = saved;
        if (this.dismissed) { new Notice(`笔记已创建：${file.path}`); return; }
        if (this.app.vault.getFileByPath(file.path) !== file) throw new Error("文件已移动或移除。");
        const leaf = this.app.workspace.getLeaf("tab");
        await leaf.openFile(file, { active: true, state: { mode: "source" } });
        this.close();
        const view = leaf.view;
        if (view instanceof MarkdownView && view.file === file && view.getMode() === "source" && this.app.workspace.activeLeaf === leaf) {
          view.editor.setCursor({ line: cursor, ch: 0 });
          view.editor.focus();
        }
      } catch (error) {
        if (this.dismissed) return;
        busy = false;
        create.disabled = cancel.disabled = false;
        if (saved) {
          cancel.setText("关闭");
          create.setText("重新打开");
          feedback.setText(`已创建 ${saved.file.path}。未能打开，重试不会重复创建。`);
        } else {
          inputs.forEach(f => f.disabled = false);
          create.setText("创建并编辑");
          feedback.setText(`未创建笔记：${error instanceof Error ? error.message : "请检查保存位置、空间和同步状态。"}`);
        }
        feedback.scrollIntoView({ block: "nearest" });
      }
    };
    create.addEventListener("click", () => void submit());
    if (!mobile) title.focus();
  }

  onClose(): void {
    this.dismissed = true;
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
