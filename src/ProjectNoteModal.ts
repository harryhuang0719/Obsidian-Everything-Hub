import { Modal, Notice, setIcon } from "obsidian";
import type { CalendarEventItem } from "./calendarService";
import { actionStateLabels } from "./dayPlan";
import type CdhDealHubPlugin from "./main";
import { availableMeetingNote, currentMeeting, vaultName } from "./meetingArchive";
import { watchMobileEditing } from "./mobileEditing";
import { mobile } from "./runtime";
import { assignmentCandidate } from "./noteAssignment";
import { readNoteTemplate, templateFiles, templateFolders, type NoteTemplate } from "./noteTemplates";
import { assertNoteProject, createProjectNote, draftProject, NOTE_TYPES, projectDestinations, projectNoteName, renderProjectNote, subsectors } from "./projectNotes";
import type { CreatedProjectNote, NoteRequest, ProjectNoteKind, ProjectNoteSeed } from "./projectNotes";
import { CANONICAL_SECTORS, type CompanyEntity } from "./types";
import { localDay } from "./ui";
import type { VaultProfile } from "./vaultProfile";
import type { FollowUp } from "./workflow";

// A device's inferred membership is not a write preference. Remember a
// successful confirmation only for this loaded profile, never for other vaults.
const confirmed = new WeakSet<VaultProfile>();

function field(parent: HTMLElement, label: string) {
  const row = parent.createEl("label", { cls: "cdh-field" });
  row.createSpan({ text: label, cls: "cdh-field-label" });
  return row;
}

function priorMinutes(plugin: CdhDealHubPlugin, event: CalendarEventItem, company: CompanyEntity) {
  const { confirmed } = plugin.meetings.previousMinutes(event, company, plugin.calendarData.events);
  if (!confirmed) return;
  const { note, day } = confirmed;
  if (note.companyKey !== company.key || !availableMeetingNote(note)) return;
  const file = assignmentCandidate(plugin, note);
  if (!file || file.stat.mtime !== note.mtime || /[<>\[\]`|#^]/.test(file.path)) return;
  return { file, path: file.path, mtime: note.mtime, day };
}

// Only explicit preparation for this occurrence and the project's open
// waiting/decision items. No source links, task checkboxes or active Markdown.
function openTopics(plugin: CdhDealHubPlugin, event: CalendarEventItem, key: string) {
  const topics: { item: FollowUp; occurrence?: string; line: string }[] = [];
  if (!plugin.profile.personal || plugin.profile.team) return topics;
  const { followUps } = plugin.settings;
  if (!Object.hasOwn(followUps, key)) return topics;
  const { plan } = plugin.work;
  const privateFields = [event.summary, event.location, event.meetingUrl, event.id, event.legacyId, event.seriesId]
    .map(value => value?.replace(/\s+/g, " ").trim());
  for (const item of followUps[key]) {
    if (item.completedAt) continue;
    const state = plan.state(key, item.id), occurrence = plan.meeting(key, item.id);
    if (state === "doing" && !(occurrence && (occurrence === event.id || occurrence === event.legacyId))) continue;
    const text = item.text.replace(/\s+/g, " ").trim();
    if (!text || text.length > 300 || /[<>\[\]`#\\@\x00-\x1f\u202a-\u202e\u2066-\u2069]|:\/\/|www\.|\{\{|\}\}|%%/i.test(text) ||
        privateFields.some(value => value && text.includes(value))) continue;
    const label = state === "doing" ? "本次准备" : actionStateLabels[state];
    topics.push({ item, occurrence, line: `${label}：${text.replace(/([*_~$|^])/g, "\\$1")}` });
  }
  return topics;
}

function meetingOptions(form: HTMLElement, plugin: CdhDealHubPlugin, company: CompanyEntity, event: CalendarEventItem) {
  // The calendar may reapply assignments and reviews to the same object.
  const expected = { ...event };
  const key = company.key, matched = expected.matchedCompany?.key;
  const { key: assigned, scope } = plugin.meetings.binding(expected) ?? {};
  const latest = (path?: string) => {
    // The first note of a project makes its name known, so the title of the meeting may match only now.
    const item = currentMeeting(plugin, expected) ?? (matched ? undefined : currentMeeting(plugin, { ...expected, matchedCompany: company }));
    if (!item || !item.isWorkMeeting || item.isHoliday || item.allDay || item.seriesId !== expected.seriesId) {
      throw new Error("日程已变化，请重新打开会议简报。");
    }
    if (item.review?.state === "linked" && (!path || item.review.path !== path)) {
      throw new Error(path ? "本次会议已关联另一篇纪要，请在简报中管理关联。" :
        "本次会议已有纪要。请先在简报中管理关联，或改选其他笔记类型。");
    }
    if (item.review?.state === "skipped") throw new Error(item.review.decidedIn ?
      "本次会议已在另一个库处理。如仍要新建，请改选其他笔记类型。" : "本次会议已跳过，请先在简报中恢复归档。");
    const elsewhere = plugin.meetings.writtenElsewhere(item);
    if (elsewhere) throw new Error(`本次会议已有纪要，在${vaultName(elsewhere.vault)}里。如仍要新建，请改选其他笔记类型。`);
    const binding = plugin.meetings.binding(item), now = item.matchedCompany?.key;
    if (assigned !== binding?.key || scope !== binding?.scope || (matched !== now && now !== key) ||
        (assigned && assigned !== key) || (matched && matched !== key)) {
      throw new Error("会议所属项目不一致，请先在简报中确认项目。");
    }
    return item;
  };
  const endDay = localDay(new Date(expected.endMs));
  const time = `${expected.dateStr} ${expected.startTime}–${expected.dateStr === endDay ? "" : endDay + " "}${expected.endTime}`;
  const group = form.createDiv({ cls: "cdh-note-meeting", attr: { role: "group", "aria-label": "本次会议" } });
  group.createDiv({ cls: "cdh-note-name", text: time });
  const hint = group.createDiv({ cls: "cdh-note-path" });
  const options = group.createDiv({ cls: "cdh-note-meeting-options" });
  const checkbox = (name: string, text: string) => {
    const row = options.createEl("label", { cls: "cdh-note-check" });
    const input = row.createEl("input", { type: "checkbox", cls: `cdh-minutes-${name}` });
    row.createSpan({ text });
    return input;
  };
  let issue = "";
  try { latest(); }
  catch (error) { issue = error instanceof Error ? error.message : "请重新打开会议简报。"; }
  const previous = !issue && priorMinutes(plugin, expected, company);
  const topics = issue ? [] : openTopics(plugin, expected, key);
  const includeTime = checkbox("time", "写入会议时间");
  const includePrevious = previous ? checkbox("previous", `链接上次已确认纪要 · ${previous.day}`) : undefined;
  const includeTopics = topics.length ? checkbox("topics", `写入未完成事项 · ${topics.length} 项（本次准备、等回复、待决策）`) : undefined;
  const preview = options.createEl("pre", { cls: "cdh-template-preview cdh-minutes-preview",
    attr: { tabindex: "0", "aria-label": "纪要正文预览" } });
  let selected: NoteRequest["minutes"];
  return {
    get selected() { return selected; },
    review(values: NoteRequest, path: string) {
      selected = undefined;
      preview.hidden = true;
      preview.empty();
      const active = values.kind === "meeting";
      options.hidden = !active || !!issue;
      hint.toggleClass("cdh-form-feedback", active && !!issue);
      hint.setText(!active ? "此类型不关联会议。" : issue ||
        `仅在本机关联这一次会议。勾选的内容会写入${plugin.profile.team ? "团队可见的" : ""}笔记。`);
      if (!active || issue) {
        includeTime.checked = false;
        if (includePrevious) includePrevious.checked = false;
        if (includeTopics) includeTopics.checked = false;
        return !active;
      }
      if (!includeTime.checked && !includePrevious?.checked && !includeTopics?.checked) return true;
      const details: NoteRequest["minutes"] = {};
      if (includeTime.checked) details.time = time;
      if (includePrevious?.checked && previous) {
        details.previous = { ...previous, link: plugin.app.fileManager.generateMarkdownLink(previous.file, path) };
      }
      if (includeTopics?.checked) details.topics = topics.map(topic => topic.line);
      selected = values.minutes = details;
      if (!values.template) {
        const { content } = renderProjectNote(plugin.app, company, values, path);
        preview.setText(content.slice(content.indexOf("\n---\n", 4) + 5).trimStart());
        preview.hidden = false;
      }
      return true;
    },
    validate(live: CompanyEntity) {
      const item = latest();
      if (selected?.previous) {
        const prior = priorMinutes(plugin, item, live);
        if (!prior || !previous || prior.file !== previous.file || prior.path !== previous.path ||
            prior.mtime !== previous.mtime || prior.day !== previous.day) {
          throw new Error("上次纪要已变化，请取消勾选或重新打开简报。");
        }
      }
      if (selected?.topics) {
        const now = openTopics(plugin, item, key);
        if (now.length !== topics.length || now.some((topic, i) => topic.item !== topics[i].item ||
            topic.occurrence !== topics[i].occurrence || topic.line !== topics[i].line)) {
          throw new Error("未完成事项已变化，请取消勾选或重新打开简报。");
        }
      }
    },
    latest,
  };
}

function templatePicker(form: HTMLElement, plugin: CdhDealHubPlugin, live: () => boolean, update: () => void) {
  const { app, profile } = plugin;
  const bar = form.createDiv({ cls: "cdh-template-bar" });
  const sections = bar.createSpan({ cls: "cdh-note-template" });
  const toggle = bar.createEl("button", { cls: "cdh-link-btn cdh-use-template", text: "使用库内模板", attr: { "aria-expanded": "false" } });
  const library = form.createDiv({ cls: "cdh-template-library" });
  library.hidden = true;
  const folder = field(library, "模板目录").createEl("select", { cls: "cdh-select cdh-template-folder" });
  const manual = library.createDiv({ cls: "cdh-template-manual" });
  const custom = manual.createEl("input", { cls: "cdh-text-input cdh-template-custom", type: "text",
    placeholder: "本库相对路径，如 资料/模板", attr: { "aria-label": "模板目录相对路径", autocomplete: "off", enterkeyhint: "go" } });
  const list = manual.createEl("button", { cls: "cdh-btn-secondary cdh-template-list", text: "列出模板" });
  const fileRow = field(library, "模板文件");
  const file = fileRow.createEl("select", { cls: "cdh-select cdh-template-file" });
  const hint = library.createDiv({ cls: "cdh-template-hint" });
  const source = library.createDiv({ cls: "cdh-template-path" });
  const status = library.createDiv({ cls: "cdh-template-status", attr: { role: "status" } });
  const preview = library.createEl("pre", { cls: "cdh-template-preview", attr: { tabindex: "0", "aria-label": "新笔记预览" } });
  const properties = library.createEl("details", { cls: "cdh-template-properties" });
  properties.hidden = true;
  properties.createEl("summary", { text: "查看将写入的属性" });
  const yaml = properties.createEl("pre", { cls: "cdh-template-preview", attr: { tabindex: "0", "aria-label": "新笔记属性" } });
  let template: NoteTemplate | undefined;
  let revision = 0;
  let listedFolder = "";
  const reset = () => {
    revision++;
    template = undefined;
    preview.empty();
    yaml.empty();
    properties.hidden = true;
    properties.open = false;
    source.empty();
    status.empty();
    update();
  };
  const fail = (error: unknown) => {
    status.setText(error instanceof Error ? error.message : "无法加载模板，请重新选择。");
  };
  const showFiles = () => {
    reset();
    file.empty();
    fileRow.hidden = true;
    listedFolder = folder.value || custom.value.trim().replace(/\/+$/, "");
    try {
      const { paths, limited } = templateFiles(app, profile, listedFolder);
      hint.setText(limited ? "仅列出部分模板。可指定更深一级的目录。" : "");
      if (!paths.length) { status.setText("此目录没有可用的 Markdown 模板，请改选其他目录。"); return; }
      file.createEl("option", { text: "选择文件并预览…" }).value = "";
      for (const path of paths) file.createEl("option", { value: path, text: path.slice(listedFolder.length + 1) });
      fileRow.hidden = false;
    } catch (error) { fail(error); }
  };
  const chooseFolder = () => {
    manual.hidden = !!folder.value;
    if (folder.value) showFiles();
    else {
      reset();
      fileRow.hidden = true;
      hint.setText("请填写本库中的目录路径，仅本次使用。");
    }
  };
  toggle.addEventListener("click", () => {
    library.hidden = !library.hidden;
    toggle.setAttribute("aria-expanded", String(!library.hidden));
    toggle.setText(library.hidden ? "使用库内模板" : "改用内置模板");
    reset();
    if (library.hidden) return;
    folder.empty();
    try {
      const { paths, limited } = templateFolders(app, profile);
      for (const path of paths) folder.createEl("option", { value: path, text: path });
      folder.createEl("option", { text: "指定其他目录…" }).value = "";
      chooseFolder();
      if (!paths.length) hint.setText("未找到模板。请指定目录，或将 Markdown 模板放入 Templates 或「模板」文件夹。");
      else if (limited) hint.setText("仅列出部分目录。找不到时请选择「指定其他目录」。");
    } catch (error) { fail(error); }
  });
  folder.addEventListener("change", chooseFolder);
  custom.addEventListener("input", () => { reset(); fileRow.hidden = true; });
  list.addEventListener("click", showFiles);
  custom.addEventListener("keydown", e => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    custom.blur();
    showFiles();
  });
  file.addEventListener("change", async () => {
    reset();
    if (!file.value) return;
    const pending = revision;
    source.setText(`模板 · ${file.value}`);
    status.setText("正在读取模板…");
    try {
      const next = await readNoteTemplate(app, profile, listedFolder, file.value);
      if (pending !== revision || !live()) return;
      template = next;
      update();
    } catch (error) {
      if (pending === revision && live()) fail(error);
    }
  });
  return {
    library,
    get selected() { return template; },
    review(project: CompanyEntity, request: NoteRequest, path: string): boolean {
      const type = NOTE_TYPES[request.kind];
      sections.setText(library.hidden ? type.sections.join(" · ") || "内置空白笔记" : "库内模板");
      if (library.hidden) return true;
      if (!template) return false;
      try {
        const note = renderProjectNote(app, project, request, path);
        const boundary = note.content.indexOf("\n---\n", 4);
        preview.setText(note.content.slice(boundary + 5).trimStart() || "模板正文为空。");
        yaml.setText(note.content.slice(4, boundary));
        properties.hidden = false;
        status.setText(profile.team ? "正文预览 · 请确认内容及属性可以与团队共享" : "正文预览");
        return true;
      } catch (error) {
        preview.empty();
        properties.hidden = true;
        yaml.empty();
        fail(error);
        return false;
      }
    },
  };
}

/** Pick a destination before creating a real file. Body editing belongs to Obsidian. */
export class ProjectNoteModal extends Modal {
  private stopEditing?: () => void;
  private dismissed = false;

  /** `fresh`: a project that this note is going to make. */
  constructor(private plugin: CdhDealHubPlugin, private project: CompanyEntity, private seed: ProjectNoteSeed, private fresh = false) {
    super(plugin.app);
  }

  onOpen(): void {
    const { plugin, seed, fresh, contentEl: root } = this;
    const profile = plugin.profile;
    let { project } = this;
    let choices = projectDestinations(this.app, profile, project, seed.source);
    this.setTitle(fresh ? "新项目 · 第一篇笔记" : "新建笔记");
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
    const title = field(form, "标题").createEl("input", { cls: "cdh-text-input cdh-new-title", type: "text",
      attr: { maxlength: "180", enterkeyhint: "done", autocomplete: "off" } });
    const fields = form.createDiv({ cls: "cdh-note-fields" });
    const kind = field(fields, "笔记类型").createEl("select", { cls: "cdh-select cdh-note-kind" });
    for (const [value, type] of Object.entries(NOTE_TYPES)) kind.createEl("option", { value, text: type.label });
    kind.value = seed.kind ?? "note";
    const date = field(fields, seed.meeting ? "笔记日期" : "日期").createEl("input", { cls: "cdh-text-input cdh-new-date", type: "date",
      attr: { min: "2018-01-01", max: "2035-12-31" } });
    date.value = seed.date ?? seed.meeting?.dateStr ?? localDay();
    if (fresh) {
      const place = form.createDiv({ cls: "cdh-note-fields" });
      const sector = field(place, "行业").createEl("select", { cls: "cdh-select cdh-note-sector" });
      for (const name of ["Others", ...CANONICAL_SECTORS.filter(name => name !== "Others")]) sector.createEl("option", { value: name, text: name === "Others" ? "暂不分类" : name });
      const row = field(place, "细分"), finer = row.createEl("select", { cls: "cdh-select cdh-note-subsector" });
      const move = () => {
        project = draftProject(profile, project.name, sector.value, finer.value)!;
        choices = projectDestinations(this.app, profile, project);
      };
      const list = () => {
        finer.empty();
        const names = sector.value === "Others" ? [] : subsectors(this.app, profile, sector.value);
        for (const name of ["", ...names]) finer.createEl("option", { value: name, text: name || "不细分" });
        row.hidden = !names.length;
        move();
      };
      list();
      // These come before the form's own listener, which draws the preview.
      sector.addEventListener("input", list);
      finer.addEventListener("input", move);
    }
    const meeting = seed.meeting && meetingOptions(form, plugin, project, seed.meeting);
    const picker = templatePicker(form, plugin, () => !this.dismissed && plugin.profile === profile, () => preview());
    let link: HTMLInputElement | undefined;
    if (seed.source && !meeting) {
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
      source: link?.checked ? seed.source : undefined, folder: folders?.value ?? choices[0]?.folder ?? "", template: picker.selected });
    let submitLabel = "创建并编辑";
    let saved: CreatedProjectNote | undefined;
    let savedPath = "";
    let stage: "create" | "link" | "refresh" | "open" = "create";
    let busy = false;
    const preview = () => {
      if (busy || saved) return;
      const values = request(), type = NOTE_TYPES[values.kind];
      title.placeholder = `${project.name} · ${type.label}`;
      feedback.empty();
      if (!choices.length) { create.disabled = true; where.setText("这个目录不能保存，请换一个行业。"); return; }
      const isNew = !choices[folders?.selectedIndex ?? 0].existing;
      where.setText(`${isNew ? "新建目录" : "保存到"} · ${values.folder}/`);
      const name = `${projectNoteName(project, values)}.md`;
      const path = `${values.folder}/${name}`;
      const exists = this.app.vault.getAbstractFileByPath(path);
      filename.setText(values.date ? name + (exists ? "（重名，将加序号）" : "") : "请选择日期");
      submitLabel = meeting && values.kind === "meeting" ? "创建并关联" : "创建并编辑";
      create.setText(submitLabel);
      try {
        const allowed = meeting?.review(values, path) ?? true;
        create.disabled = !picker.review(project, values, path) || !allowed || (!!confirm && !confirm.checked);
      } catch (error) {
        create.disabled = true;
        feedback.setText(error instanceof Error ? error.message : "请重新核对纪要内容。");
      }
    };
    form.addEventListener("input", e => { if (!picker.library.contains(e.target as Node)) preview(); });
    preview();
    cancel.addEventListener("click", () => this.close());
    title.addEventListener("keydown", e => {
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (e.repeat) return;
      if (mobile || create.disabled) title.blur();
      else create.click();
    });
    const current = () => !this.dismissed && plugin.engine.isMetadataReady && plugin.profile === profile ?
      plugin.engine.getCompany(project.key) ?? (fresh && (!project.subsector || subsectors(this.app, profile, project.sector).includes(project.subsector)) ? project : undefined) : undefined;
    const inputs = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,.cdh-use-template,.cdh-template-list");
    const submit = async () => {
      if (busy || create.disabled || this.dismissed) return;
      const values = request();
      const capture = values.kind === "meeting" ? meeting : undefined;
      if (capture) values.minutes = capture.selected;
      busy = true;
      create.disabled = cancel.disabled = true;
      inputs.forEach(f => f.disabled = true);
      feedback.empty();
      create.setText(stage === "create" ? "正在创建…" : stage === "open" ? "正在打开…" : "正在关联…");
      try {
        if (!saved) {
          if (fresh) await plugin.caughtUp();
          saved = await createProjectNote(this.app, profile, project, values, () => {
            if (fresh && plugin.behind) throw new Error("库内文件正在更新，请稍后再试。");
            const live = current();
            if (live) capture?.validate(live);
            return live;
          });
          savedPath = saved.file.path;
          stage = capture ? "link" : "open";
          if (confirm?.checked) confirmed.add(profile);
          plugin.rememberCreatedNote(saved.file, project.key);
        }
        const { file, cursor } = saved;
        if (this.dismissed) { new Notice(`笔记已创建${capture ? "，未关联会议" : ""}：${file.path}`); return; }
        if (file.path !== savedPath || this.app.vault.getFileByPath(savedPath) !== file) throw new Error("文件已移动或移除。");
        if (capture && stage === "link") {
          const live = current();
          assertNoteProject(this.app, profile, project, live, values);
          const indexed = plugin.engine.getNote(savedPath);
          const fields = this.app.metadataCache.getFileCache(file)?.frontmatter;
          // The editor and the local link may legitimately precede the first metadata event.
          if ((indexed && (indexed.companyKey !== project.key || !availableMeetingNote(indexed))) ||
              fields?.hub_project || (fields?.project !== undefined && fields.project !== project.name) ||
              savedPath.slice(0, savedPath.lastIndexOf("/")) !== values.folder ||
              !projectDestinations(this.app, profile, live).some(d => d.folder === values.folder)) {
            throw new Error("笔记归属或保存位置已变化，请在简报中重新核对。");
          }
          const item = capture.latest(savedPath);
          if (item.review?.state !== "linked") plugin.meetings.attachCreated(item, project.key, savedPath);
          stage = "refresh";
        }
        if (stage === "refresh") {
          plugin.refreshMeetingLinks(true);
          stage = "open";
        }
        await plugin.openProjectEditor(file, project.key, cursor);
        this.close();
      } catch (error) {
        if (this.dismissed) return;
        busy = false;
        create.disabled = cancel.disabled = false;
        if (saved) {
          cancel.setText("关闭");
          const retry = "重试不会重复创建。";
          if (stage === "link") {
            create.setText("重试关联");
            const reason = error instanceof Error ? error.message : "请核对会议与笔记归属。";
            feedback.setText(`已创建 ${savedPath}，未能关联会议。${reason}${retry}`);
          } else if (stage === "refresh") {
            create.setText("重试刷新");
            feedback.setText(`已创建并关联 ${savedPath}，未能刷新日程。${retry}`);
          } else {
            create.setText("重新打开");
            feedback.setText(`已创建${capture ? "并关联" : ""} ${savedPath}。未能打开，${retry}`);
          }
        } else {
          inputs.forEach(f => f.disabled = false);
          create.setText(submitLabel);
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
