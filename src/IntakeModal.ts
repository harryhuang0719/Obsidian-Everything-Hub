import { App, Modal, Notice, normalizePath, setIcon } from "obsidian";
import { hourMinute } from "./calendarDay";
import { AiAssistantTarget, buildArchivalPrompt, installedAssistant } from "./claudianBridge";
import { giveTask } from "./clearing";
import type CdhDealHubPlugin from "./main";
import { CopyChoice } from "./otherVaults";
import { formatFileSize, localDay } from "./ui";
import { addPasteButton, watchMobileEditing } from "./mobileEditing";
import { mobile, portableName, uniqueId } from "./runtime";
import { IntakeDraft, type IntakeDraftEntry } from "./intakeDraft";

export interface IntakePrefill {
  company?: string;
  date?: string;
  bucketFolder?: string;
  titleHint?: string;
  /** Local draft identity only. Never include this in an Inbox item or assistant prompt. */
  meetingId?: string;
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
  private form?: IntakeForm;
  constructor(private plugin: CdhDealHubPlugin, private prefill: IntakePrefill = {}) {
    super(plugin.app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.addClass("cdh-intake-modal");
    if (mobile) this.titleEl.setText("收集到 Inbox");
    this.form = new IntakeForm(this.contentEl, this.plugin, this.prefill, () => this.close());
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
  }

  onClose(): void {
    this.stopEditing?.();
    this.form?.dispose();
    this.form = undefined;
    this.contentEl.empty();
  }
}

/** The hub retains this form (including file handles) when switching tabs. */
export class IntakeForm {
  readonly el: HTMLElement;
  private readonly assistant?: HTMLSelectElement;
  private readonly droppedFiles: File[] = [];
  private readonly written: string[] = [];
  private saving = false;
  private disposed = false;
  private draft?: DraftBinding;
  readonly copies: CopyChoice;

  dispose(): void {
    this.disposed = true;
    this.draft?.dispose();
  }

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
    const root = this.el = parent.createDiv({
      cls: inline ? "cdh-intake-form cdh-inline-intake-card" : "cdh-intake-form",
    });
    if (mobile) {
      root.addClass("cdh-mobile-intake");
      if (inline) root.createEl("h3", { text: "收集到 Inbox", cls: "cdh-modal-title" });
    } else {
      const head = root.createDiv({ cls: "cdh-fb-head" });
      head.createEl("h3", { text: inline ? "快速归档" : "上传归档", cls: "cdh-modal-title" });
      const target = this.assistant = head.createEl("select", {
        cls: "cdh-select", attr: { "aria-label": "归档助手" },
      });
      target.createEl("option", { value: "claudian", text: "Claudian" });
      target.createEl("option", { value: "codex", text: "Codex Panel" });
      target.value = installedAssistant(app);
    }
    const { team: shared, owner } = plugin.profile;
    root.createDiv({
      text: mobile ? `保存到 ${INBOX}${shared ? "，团队库成员可见" : ""}。`
        : `原件保存在 ${INBOX}。助手会收到归档提示词，由你确认发送。`,
      cls: "cdh-modal-desc",
    });

    const contentEl = mobile ? root.createDiv({ cls: "cdh-capture-editor" }) : root;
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
          this.draft?.filesChanged();
        });
      }
    };

    const addFiles = (fl: FileList | null) => {
      if (!fl?.length || this.saving || this.disposed) return;
      for (let i = 0; i < fl.length; i++) {
        const f = fl.item(i);
        if (f && (mobile || !this.droppedFiles.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified))) {
          this.droppedFiles.push(f);
        }
      }
      if (this.droppedFiles.length) feedback.empty();
      renderFileChips();
      this.draft?.filesChanged();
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
        rows: mobile || inline ? "4" : "6",
        placeholder: prefill.titleHint ? `粘贴「${prefill.titleHint}」的纪要或转写稿` : "可直接粘贴笔记或转写稿，也可和文件一起保存",
      },
    });
    if (mobile) {
      const row = record.createDiv({ cls: "cdh-record-head" });
      row.createSpan({ text: "原始记录", cls: "cdh-field-label" });
      addPasteButton(row, paste, "粘贴文字");
      record.prepend(row);
      picker.before(record);
    }
    const details = contentEl.createEl("details", { cls: "cdh-extra" });
    const summary = details.createEl("summary", { text: "补充归档要求" });
    if (mobile) details.appendChild(meta);
    const extra = (mobile ? field(details, "补充归档要求") : details).createEl("input", {
      cls: "cdh-text-input", type: "text", placeholder: "例如：单列下一步要核实的问题",
      attr: { "aria-label": "补充归档要求" },
    });
    const feedback = contentEl.createDiv({ cls: "cdh-form-feedback", attr: { role: "status" } });
    paste.addEventListener("input", () => { if (feedback.hasChildNodes() && /\S/.test(paste.value)) feedback.empty(); });
    const copies = this.copies = new CopyChoice(plugin);
    copies.draw(contentEl);
    const footer = contentEl.createDiv({ cls: "cdh-modal-footer" });
    const inbox = footer.createEl("button", {
      text: mobile ? shared ? "保存到团队 Inbox" : "保存到 Inbox" : "仅存 Inbox",
      cls: mobile ? "cdh-btn-primary" : "cdh-btn-secondary",
    });

    if (mobile) {
      this.draft = bindDraft(new IntakeDraft(app, mode, inline, plugin.profile, prefill), root, contentEl,
        { paste, company, date, bucket, extra, details, summary, feedback, filesListEl },
        this.droppedFiles, this.written, renderFileChips);
    }
    const save = async (withPrompt: boolean) => {
      if (this.saving || this.disposed || contentEl.hidden) return;
      if (mobile && (plugin.profile.current === false || plugin.getVaultMode() !== mode ||
          plugin.profile.team !== shared || plugin.profile.owner !== owner)) {
        feedback.setText("仓库或身份已切换，请返回原来的仓库和身份后再保存。");
        return;
      }
      const raw = mobile ? paste.value : paste.value.trim();
      if (!/\S/.test(raw) && !this.droppedFiles.length && !this.written.length) {
        feedback.setText("请先添加文件或粘贴原始记录。");
        paste.focus();
        return;
      }
      const others = withPrompt ? copies.check() : [];
      if (!others) return;
      const day = date.value || localDay();
      const name = company.value.trim();
      const folder = bucket.value;
      const assistant = this.target;
      this.draft?.flush();
      this.saving = true;
      root.inert = true;
      root.setAttribute("aria-busy", "true");
      feedback.setText("正在保存原件…");
      let prompt = "", saved: string[] = [];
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
          // A calendar hint helps identify the editor. It isn't part of the user's mobile submission.
          const title = mobile ? "移动速记" : shared ? "" : prefill.titleHint;
          const label = portableName(name || title || "会议速记");
          // No later memo may take this path over. A filed note can name it as its source.
          const suffix = mobile ? uniqueId().slice(0, 12) : hourMinute(Date.now()).replace(":", "");
          const dest = uniquePath(app, `${INBOX}/${day}_${label}_${suffix}_待归档.md`);
          const md = [
            "---", `date: ${JSON.stringify(day)}`,
            ...(name ? [`company: ${JSON.stringify(name)}`] : []),
            ...(folder ? [`target_bucket: ${JSON.stringify(folder)}`] : []),
            ...(mobile && extra.value.trim() ? [`archive_request: ${JSON.stringify(extra.value.trim())}`] : []),
            'status: "intake-pending"', "---", "",
            `# ${name ? `【${name}】` : ""}${title || "原始会议记录"} (${day})`, "", raw, "",
            ...(mobile ? this.written.map(path => `- [[${path}]]`) : []),
          ].join("\n");
          await app.vault.create(dest, md);
          this.written.push(dest);
        }
        if (withPrompt && assistant) {
          prompt = buildArchivalPrompt({
            profile: plugin.profile, savedPaths: this.written, mode, company: name, bucketFolder: folder, date: day,
            extraInstruction: extra.value, copies: others,
          });
        }
        new Notice(`已保存 ${this.written.length} 项到 ${INBOX}`);
        saved = this.written.splice(0);
        paste.value = company.value = extra.value = "";
        date.value = localDay();
        copies.clear();
        details.open = false;
        bucket.selectedIndex = 0;
        feedback.empty();
        this.draft?.saved();
      } catch (error) {
        this.draft?.filesChanged();
        const message = error instanceof Error ? error.message : String(error);
        feedback.setText(`已保存 ${this.written.length} 项。请重试剩余内容：${message}`);
        new Notice(`保存中断：${message}`);
        return;
      } finally {
        this.saving = false;
        root.inert = false;
        root.removeAttribute("aria-busy");
        renderFileChips();
      }
      if (!this.disposed) onSaved();
      if (prompt && assistant) await giveTask(plugin, prompt, saved.flatMap(path => {
        const stat = app.vault.getFileByPath(path)?.stat;
        return stat ? { path, mtime: stat.mtime, size: stat.size } : [];
      }), assistant);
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

interface CaptureFields {
  paste: HTMLTextAreaElement;
  company: HTMLInputElement;
  date: HTMLInputElement;
  bucket: HTMLSelectElement;
  extra: HTMLInputElement;
  details: HTMLDetailsElement;
  summary: HTMLElement;
  feedback: HTMLElement;
  filesListEl: HTMLElement;
}

interface DraftBinding {
  flush(): void;
  filesChanged(): void;
  saved(): void;
  dispose(): void;
}

function bindDraft(store: IntakeDraft, root: HTMLElement, editor: HTMLElement, fields: CaptureFields,
  files: File[], written: string[], renderFiles: () => void): DraftBinding {
  const { paste, company, date, bucket, extra, details, summary, feedback, filesListEl } = fields;
  const initial = { company: company.value, date: date.value, bucket: bucket.value };
  const doc = root.ownerDocument, win = doc.defaultView!;
  const panel = root.createDiv({ cls: "cdh-draft-panel" });
  const status = panel.createDiv({ cls: "cdh-draft-status", attr: { role: "status" } });
  const actions = panel.createDiv({ cls: "cdh-draft-actions" });
  const restore = actions.createEl("button", { cls: "cdh-btn-secondary", text: "恢复草稿", type: "button" });
  const discard = actions.createEl("button", { cls: "cdh-draft-discard", text: "放弃草稿", type: "button" });
  const cancel = actions.createEl("button", { cls: "cdh-btn-secondary", text: "取消", type: "button" });
  const fileNote = editor.createDiv({ cls: "cdh-draft-files", attr: { role: "status" } });
  filesListEl.after(fileNote);
  let pending: IntakeDraftEntry | undefined;
  let missing = 0, previous = 0;
  let dirty = false, active = false, warned = false;
  let timer: number | undefined;

  const context = () => {
    summary.setText(`${company.value.trim() || "项目与归档要求"} · ${date.value || localDay()}`);
  };
  const attachments = () => {
    const saved = previous ? `已有 ${previous} 个附件存入 Inbox。` : "";
    const remaining = missing - files.length - written.length;
    fileNote.setText(saved + (remaining > 0 ? `请重新添加 ${remaining} 个附件。` :
      files.length ? "草稿不含附件，关闭后需重新选择。" : ""));
  };
  const show = (message: string, warning = false) => {
    status.setText(message);
    status.toggleClass("is-warning", warning);
    editor.hidden = !!pending;
    restore.hidden = !pending;
    discard.hidden = !pending && !active;
    discard.setText("放弃草稿");
    cancel.hidden = true;
  };
  const ready = () => {
    warned = false;
    context();
    attachments();
    show(active ? "已暂存本机，保留 7 天。" : "草稿仅存本机，保留 7 天。");
  };
  const offer = () => {
    try {
      pending = store.load();
      if (!pending) { ready(); return; }
      const { company, date, files, written } = pending;
      show(`本机有未提交的草稿：${company || "未填项目"} · ${date || "未填日期"}。` +
        (written ? `已存入 ${written} 个附件。` : "") + (files ? `${files} 个附件需重新添加。` : ""));
    } catch {
      pending = undefined;
      show("无法读取本机草稿。关闭前请复制文字或保存到 Inbox。", true);
    }
  };

  const stop = () => {
    if (timer === undefined) return;
    win.clearTimeout(timer);
    timer = undefined;
    doc.removeEventListener("visibilitychange", flush);
    win.removeEventListener("pagehide", flush);
    win.removeEventListener("blur", flush);
  };
  function flush() {
    stop();
    if (!dirty || pending) return;
    try {
      store.save({ text: paste.value, company: company.value, date: date.value, bucket: bucket.value, extra: extra.value,
        files: Math.max(files.length, missing - written.length), written: previous + written.length });
      dirty = false;
      ready();
    } catch {
      const message = "最新内容未暂存。关闭前请复制文字或保存到 Inbox。";
      show(message, true);
      if (!warned) new Notice(message);
      warned = true;
    }
  }
  const change = (event: Event) => {
    if (pending || (event.target as HTMLInputElement).type === "file") return;
    if (event.target === company || event.target === date) context();
    active = dirty = true;
    if (timer === undefined) {
      doc.addEventListener("visibilitychange", flush);
      win.addEventListener("pagehide", flush);
      win.addEventListener("blur", flush);
    } else win.clearTimeout(timer);
    timer = win.setTimeout(flush, 350);
  };
  editor.addEventListener("input", change);
  editor.addEventListener("change", change);
  editor.addEventListener("blur", flush, true);
  restore.addEventListener("click", () => {
    const revision = pending?.revision;
    offer();
    if (!pending || pending.revision !== revision) return;
    paste.value = pending.text;
    company.value = pending.company;
    date.value = pending.date;
    bucket.value = pending.bucket;
    extra.value = pending.extra;
    details.open = !!pending.extra || pending.bucket !== initial.bucket;
    if (bucket.selectedIndex < 0 || date.value !== pending.date) {
      details.open = true;
      feedback.setText("草稿中的日期或归档位置已失效，请重新选择。");
    }
    missing = pending.files;
    previous = pending.written;
    active = true;
    pending = undefined;
    ready();
    paste.focus();
  });

  const clear = (saved: boolean) => {
    stop();
    try {
      store.save(null);
    } catch {
      if (!saved) { show("草稿已变更或无法删除，请重新打开后检查。", true); return; }
      new Notice("已存入 Inbox，但本机草稿可能仍在，请勿重复提交。");
    }
    if (!saved) {
      company.value = initial.company;
      date.value = initial.date;
      bucket.value = initial.bucket;
      paste.value = extra.value = "";
      details.open = false;
      files.length = written.length = 0;
      renderFiles();
      feedback.empty();
    }
    active = dirty = false;
    pending = undefined;
    previous = missing = 0;
    ready();
  };
  discard.addEventListener("click", () => {
    if (!cancel.hidden) { clear(false); return; }
    status.setText("放弃后无法恢复，已存入 Inbox 的文件不受影响。");
    restore.hidden = true;
    discard.setText("确认放弃");
    cancel.hidden = false;
  });
  cancel.addEventListener("click", () => {
    if (pending) offer();
    else if (dirty) flush();
    else ready();
  });
  context();
  offer();

  return {
    flush,
    filesChanged() {
      active = dirty = true;
      flush();
      if (dirty) attachments();
    },
    saved() { clear(true); },
    dispose() {
      editor.removeEventListener("input", change);
      editor.removeEventListener("change", change);
      editor.removeEventListener("blur", flush, true);
      flush();
      if (dirty) new Notice("最新内容未能暂存到本机。");
    },
  };
}
