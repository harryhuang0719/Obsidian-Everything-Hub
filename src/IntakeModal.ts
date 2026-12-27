import { App, Modal, Notice, normalizePath, setIcon } from "obsidian";
import { AiAssistantTarget, buildArchivalPrompt, sendPromptToAssistant } from "./claudianBridge";
import type CdhDealHubPlugin from "./main";
import { formatFileSize, localDay } from "./ui";
import { addPasteButton, watchMobileEditing } from "./mobileEditing";
import { mobile, portableName, uniqueId } from "./runtime";

export interface IntakePrefill {
  company?: string;
  date?: string;
  bucketFolder?: string;
  titleHint?: string;
}


async function ensureFolder(app: App, folderPath: string): Promise<void> {
  const norm = normalizePath(folderPath);
  const parts = norm.split("/");
  let cur = "";
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    if (!app.vault.getAbstractFileByPath(cur)) {
      await app.vault.createFolder(cur);
    }
  }
}

function uniquePath(app: App, desiredPath: string): string {
  const norm = normalizePath(desiredPath);
  const dot = norm.lastIndexOf(".");
  const stem = dot > norm.lastIndexOf("/") ? norm.slice(0, dot) : norm;
  const ext = norm.slice(stem.length);
  let candidate = norm;
  for (let i = 2; app.vault.getAbstractFileByPath(candidate); i++) {
    candidate = `${stem}-${i}${ext}`;
  }
  return candidate;
}

const INBOX = "1. Inbox/DealHub-Intake";

// Both entry points use exactly the same destination choices and write path.
const BUCKETS = {
  general: [
    "0. Eigen Partner", "0. Quant Everything", "0. 个人一级投资",
    "Active Deals", "Deal Pipeline", "Portfolio", "Dropped Deals", "Industry Research",
    "0. Coding Everything", "Daily Mundane",
  ],
  cdh: ["02-项目储备", "01-在手项目", "05-投后管理", "03-行业研究", "06-LP关系", "07-已放弃项目"],
};

export class IntakeDropzoneModal extends Modal {
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin, private prefill: IntakePrefill = {}) {
    super(plugin.app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.addClass("cdh-intake-modal");
    if (mobile) this.titleEl.setText("收集到 Inbox");
    new IntakeForm(this.contentEl, this.plugin, this.prefill, () => this.close());
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
  }

  onClose(): void {
    this.stopEditing?.();
    this.contentEl.empty();
  }
}

/** Kept by the hub view, never serialized: a refresh or tab change must not lose a draft. */
export class IntakeForm {
  readonly el: HTMLElement;
  private readonly assistant?: HTMLSelectElement;
  private readonly droppedFiles: File[] = [];
  private readonly written: string[] = [];
  private saving = false;

  get target(): AiAssistantTarget | undefined {
    return this.assistant?.value as AiAssistantTarget | undefined;
  }

  constructor(
    parent: HTMLElement,
    plugin: CdhDealHubPlugin,
    prefill: IntakePrefill,
    onSaved: () => void,
    inline = false
  ) {
    const { app } = plugin;
    const mode = plugin.getVaultMode();
    const isGeneral = mode === "general";
    const contentEl = this.el = parent.createDiv({
      cls: inline ? "cdh-intake-form cdh-inline-intake-card" : "cdh-intake-form",
    });
    if (mobile) {
      contentEl.addClass("cdh-mobile-intake");
      if (inline) contentEl.createEl("h3", { text: "收集到 Inbox", cls: "cdh-modal-title" });
    } else {
      const head = contentEl.createDiv({ cls: "cdh-fb-head" });
      head.createEl("h3", { text: inline ? "快速归档" : "上传归档", cls: "cdh-modal-title" });
      const target = this.assistant = head.createEl("select", {
        cls: "cdh-select", attr: { "aria-label": "归档助手" },
      });
      target.createEl("option", { value: "claudian", text: "Claudian" });
      target.createEl("option", { value: "codex", text: "Codex Panel" });
    }
    const shared = plugin.profile.team;
    contentEl.createDiv({
      text: mobile ? `${shared ? "团队库成员可见。" : ""}存入 ${INBOX}，回到电脑再归档。`
        : `原件保存在 ${INBOX}。助手会收到归档提示词，由你确认发送。`,
      cls: "cdh-modal-desc",
    });

    const picker = mobile ? contentEl.createDiv({ cls: "cdh-mobile-picker" }) : contentEl;
    const dropzone = picker.createEl("button", {
      cls: `cdh-dropzone${inline ? " cdh-dropzone-compact" : ""}`, attr: { type: "button" },
    });
    const dzIcon = dropzone.createSpan({ cls: "cdh-dz-icon" });
    setIcon(dzIcon, mobile ? "paperclip" : "upload-cloud");
    dropzone.createSpan({ text: mobile ? "选照片或文件" : "拖入文件，或点此多选", cls: "cdh-dz-title" });
    if (!mobile) dropzone.createSpan({ text: "笔记、文档、演示文稿或录音", cls: "cdh-dz-sub" });

    const fileInput = contentEl.createEl("input", {
      type: "file",
      cls: "cdh-hidden-file-input",
      attr: { multiple: "true" },
    });

    const filesListEl = contentEl.createDiv({ cls: "cdh-intake-files" });

    const renderFileChips = () => {
      filesListEl.empty();
      for (const path of this.written) {
        filesListEl.createDiv({ cls: "cdh-intake-file-chip", text: `已保存 · ${path.split("/").pop()}` });
      }
      for (let i = 0; i < this.droppedFiles.length; i++) {
        const f = this.droppedFiles[i];
        const chip = filesListEl.createDiv({ cls: "cdh-intake-file-chip" });
        chip.createSpan({ text: f.name, cls: "cdh-ifc-name" });
        chip.createSpan({
          text: formatFileSize(f.size),
          cls: "cdh-muted-text",
        });
        const rm = chip.createEl("button", { cls: "cdh-ifc-rm", attr: { "aria-label": `移除 ${f.name}` } });
        setIcon(rm, "x");
        rm.addEventListener("click", (e) => {
          e.stopPropagation();
          this.droppedFiles.splice(i, 1);
          renderFileChips();
        });
      }
    };

    const addFiles = (fl: FileList | null) => {
      if (!fl || this.saving) return;
      for (let i = 0; i < fl.length; i++) {
        const f = fl.item(i);
        if (f && (mobile || !this.droppedFiles.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified))) {
          this.droppedFiles.push(f);
        }
      }
      if (this.droppedFiles.length) feedback.empty();
      renderFileChips();
    };

    if (mobile) {
      const camera = contentEl.createEl("input", { type: "file", cls: "cdh-hidden-file-input",
        attr: { accept: "image/*", capture: "environment", "aria-label": "拍摄照片" } });
      const take = picker.createEl("button", { cls: "cdh-dropzone", attr: { type: "button" } });
      setIcon(take.createSpan({ cls: "cdh-dz-icon" }), "camera");
      take.createSpan({ text: "拍照", cls: "cdh-dz-title" });
      take.addEventListener("click", () => camera.click());
      camera.addEventListener("change", () => {
        addFiles(camera.files);
        camera.value = "";
      });
    }
    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      addFiles(fileInput.files);
      fileInput.value = "";
    });

    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.addClass("is-drag-over");
    });
    dropzone.addEventListener("dragleave", (e) => {
      const rel = e.relatedTarget as Node | null;
      if (rel && dropzone.contains(rel)) return;
      dropzone.removeClass("is-drag-over");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.removeClass("is-drag-over");
      addFiles(e.dataTransfer?.files || null);
    });

    const field = (host: HTMLElement, label: string) => {
      const wrap = host.createEl("label", { cls: "cdh-field" });
      wrap.createSpan({ cls: "cdh-field-label", text: label });
      return wrap;
    };
    const meta = contentEl.createDiv({ cls: "cdh-intake-meta-grid" });
    const company = field(meta, isGeneral ? "项目或主题" : "公司名").createEl("input", {
      type: "text", cls: "cdh-text-input", placeholder: mobile ? "选填" : "留空自动识别", value: prefill.company ?? "",
    });
    const date = field(meta, "日期").createEl("input", {
      type: "date", cls: "cdh-text-input", value: prefill.date || localDay(),
    });
    const bucket = field(meta, isGeneral ? "目标空间" : "目标栏目").createEl("select", {
      cls: "cdh-select cdh-full-select",
    });
    if (isGeneral) bucket.createEl("option", { value: "", text: "按内容判断" });
    const choices = isGeneral && plugin.profile.directRoot ? [...BUCKETS.general, plugin.profile.directRoot] : BUCKETS[mode];
    for (const b of choices) bucket.createEl("option", { value: b, text: b });
    if (prefill.bucketFolder && choices.includes(prefill.bucketFolder)) bucket.value = prefill.bucketFolder;

    const record = mobile ? contentEl.createDiv({ cls: "cdh-field" }) : field(contentEl, "原始记录");
    const paste = record.createEl("textarea", {
      cls: "cdh-intake-textarea",
      attr: {
        "aria-label": "原始记录",
        rows: inline ? "4" : "6",
        placeholder: prefill.titleHint ? `粘贴「${prefill.titleHint}」的纪要或转写稿` : "可直接粘贴笔记或转写稿，也可和文件一起保存",
      },
    });
    if (mobile) {
      const row = record.createDiv({ cls: "cdh-record-head" });
      row.createSpan({ text: "原始记录", cls: "cdh-field-label" });
      addPasteButton(row, paste, "粘贴文字");
      record.prepend(row);
    }
    const details = contentEl.createEl("details", { cls: "cdh-extra" });
    details.createEl("summary", { text: "补充归档要求" });
    const extra = details.createEl("input", {
      cls: "cdh-text-input", type: "text", placeholder: "例如：单列下一步要核实的问题",
      attr: { "aria-label": "补充归档要求" },
    });
    const feedback = contentEl.createDiv({ cls: "cdh-form-feedback", attr: { role: "status" } });
    paste.addEventListener("input", () => { if (paste.value.trim()) feedback.empty(); });
    const footer = contentEl.createDiv({ cls: "cdh-modal-footer" });
    const inbox = footer.createEl("button", {
      text: mobile ? shared ? "保存到团队 Inbox" : "保存到 Inbox" : "仅存 Inbox",
      cls: mobile ? "cdh-btn-primary" : "cdh-btn-secondary",
    });

    const save = async (withPrompt: boolean) => {
      if (this.saving) return;
      const raw = paste.value.trim();
      if (!raw && !this.droppedFiles.length && !this.written.length) {
        feedback.setText("请先添加文件或粘贴原始记录。");
        paste.focus();
        return;
      }
      const day = date.value || localDay();
      const name = company.value.trim();
      const folder = bucket.value;
      const assistant = this.target;
      this.saving = true;
      contentEl.inert = true;
      contentEl.setAttribute("aria-busy", "true");
      feedback.setText("正在保存原件…");
      let prompt = "";
      try {
        await ensureFolder(app, INBOX);
        // Checkpoint each successful write. On retry create only the missing files.
        while (this.droppedFiles.length) {
          const file = this.droppedFiles[0];
          if (mobile && file.size > 64 * 1024 * 1024) throw new Error("单个文件超过 64 MB。请移除此项，用电脑导入大文件。");
          const bytes = await file.arrayBuffer();
          const filename = portableName(file.name, true);
          const suffix = mobile ? `${uniqueId().slice(0, 12)}_${filename}` : filename;
          const dest = uniquePath(app, `${INBOX}/${day}_${suffix}`);
          await app.vault.createBinary(dest, bytes);
          this.written.push(dest);
          this.droppedFiles.shift();
        }
        if (raw || (mobile && this.written.length)) {
          const label = portableName(name || prefill.titleHint || (mobile ? "移动速记" : "会议速记"));
          const suffix = mobile ? `_${uniqueId().slice(0, 12)}` : "";
          const dest = uniquePath(app, `${INBOX}/${day}_${label}${suffix}_待归档.md`);
          const md = [
            "---", `date: ${JSON.stringify(day)}`,
            ...(name ? [`company: ${JSON.stringify(name)}`] : []),
            ...(folder ? [`target_bucket: ${JSON.stringify(folder)}`] : []),
            ...(mobile && extra.value.trim() ? [`archive_request: ${JSON.stringify(extra.value.trim())}`] : []),
            'status: "intake-pending"', "---", "",
            `# ${name ? `【${name}】` : ""}${prefill.titleHint || (mobile ? "移动速记" : "原始会议记录")} (${day})`, "", raw, "",
            ...(mobile ? this.written.map(path => `- [[${path}]]`) : []),
          ].join("\n");
          await app.vault.create(dest, md);
          this.written.push(dest);
        }
        if (withPrompt && assistant) {
          prompt = buildArchivalPrompt({
            profile: plugin.profile, savedPaths: this.written, mode, company: name, bucketFolder: folder, date: day,
            extraInstruction: extra.value,
          });
        }
        new Notice(`已保存 ${this.written.length} 项到 ${INBOX}`);
        this.written.length = 0;
        paste.value = company.value = extra.value = "";
        date.value = localDay();
        details.open = false;
        bucket.selectedIndex = 0;
        feedback.empty();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        feedback.setText(`已保存 ${this.written.length} 项。请重试剩余内容：${message}`);
        new Notice(`保存中断：${message}`);
        return;
      } finally {
        this.saving = false;
        contentEl.inert = false;
        contentEl.removeAttribute("aria-busy");
        renderFileChips();
      }
      onSaved();
      if (prompt && assistant) await sendPromptToAssistant(app, prompt, assistant);
    };
    inbox.addEventListener("click", () => void save(false));
    const target = this.assistant;
    if (target) {
      const dispatch = footer.createEl("button", { cls: "cdh-btn-primary" });
      const updateTarget = () => dispatch.setText(`保存并交给 ${target.selectedOptions[0].text}`);
      updateTarget();
      target.addEventListener("change", updateTarget);
      dispatch.addEventListener("click", () => void save(true));
    }
  }
}
