const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const { buildSync } = require("esbuild");
const { load: parseYaml } = require("js-yaml");
const moment = require("moment");
class MarkdownView {}

const component = buildSync({
  stdin: {
    contents: ["runtime", "vaultProfile", "calendarSnapshot", "calendarFeed", "calendarChannel", "calendarDay", "sharedState", "deviceSync", "mobileEditing", "normalizer", "types",
      "workspaceMemory", "workScenes", "workflow", "passage", "actionSource", "FollowUpView", "calendarService", "dayPlan", "workday", "board", "eigen", "meetingBrief", "meetingArchive", "intakeDraft",
      "filePreview", "readerTools", "readerFind", "previewLinks", "reading", "visitTrail", "folderMover", "projectNotes", "noteTemplates", "noteAssignment", "relationships", "noteNetwork", "projectDesk", "mobileHome", "laneLayout", "QuickModal",
      "workSearch", "indexEngine", "periodReview", "weekAgenda", "projectKit", "setup"]
      .map(name => `export * from './src/${name}'`).join(";"),
    loader: "ts", resolveDir: process.cwd(),
  },
  write: false, platform: "browser", format: "cjs", bundle: true, external: ["obsidian", "child_process", "os", "path", "fs"],
}).outputFiles[0].text;

class FileEntry {
  constructor(path) { this.path = path; }
}
class Folder {
  constructor(name, children = []) { this.name = name; this.children = children; }
}
const win = { isWin: true, isDesktopApp: true, isMacOS: false };
const ios = { isIosApp: true, isMobile: true, isMobileApp: true, isMacOS: true };
const mac = { isDesktopApp: true, isMacOS: true };
function load(code, Platform) {
  const mod = { exports: {} };
  const host = { Platform, TFolder: Folder, TFile: FileEntry, Notice: class {}, MarkdownView, moment, parseYaml,
    parseLinktext: text => { const i = text.indexOf("#"); return i < 0 ? { path: text, subpath: "" } : { path: text.slice(0, i), subpath: text.slice(i) }; },
  };
  for (const name of ["Plugin", "ItemView", "Events", "SuggestModal", "Modal", "PluginSettingTab"]) host[name] = class {};
  compileFunction(code, ["module", "exports", "require"])(mod, mod.exports, id => {
    if (id !== "obsidian") throw new Error(`Unexpected native import on startup: ${id}`);
    return host;
  });
  return mod.exports;
}
function vault(name, roots) {
  const root = new Folder("", roots.map(s => new Folder(s)));
  const prefs = new Map();
  return { vault: { getName: () => name, getRoot: () => root,
    getAbstractFileByPath: path => root.children.find(c => c.name === path) },
    loadLocalStorage: key => prefs.get(key) ?? null, saveLocalStorage: (key, value) => value ? prefs.set(key, value) : prefs.delete(key) };
}

function notebook({ team = true, roots = team ? ["20-Mei", "30-Lin"] : [], platform = ios } = {}) {
  const api = load(component, platform);
  const app = vault(team ? "Shared" : "Personal", team ? [...roots, "06-团队工作首页"] : roots);
  const entries = new Map(app.vault.getRoot().children.map(d => [d.name, Object.assign(d, { path: d.name })]));
  const saved = new Map();
  const folder = name => {
    let parent = app.vault.getRoot(), path = "";
    if (!name) return parent;
    for (const part of name.split("/")) {
      path = path ? `${path}/${part}` : part;
      if (!entries.has(path)) {
        const next = Object.assign(new Folder(part), { path });
        parent.children.push(next);
        entries.set(path, next);
      }
      parent = entries.get(path);
    }
    return parent;
  };
  const add = (path, text = "") => {
    const parent = folder(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
    const name = path.split("/").pop();
    const f = Object.assign(new FileEntry(path), { name, basename: name.slice(0, -3), extension: "md", stat: { mtime: 42, size: text.length } });
    parent.children.push(f);
    entries.set(path, f);
    if (text) saved.set(path, text);
    return f;
  };
  app.fileManager = { generateMarkdownLink: f => `[[${f.path.slice(0, -3)}]]` };
  app.workspace = { getLeavesOfType: () => [] };
  app.metadataCache = { resolvedLinks: {}, getFileCache: f => ({ frontmatter: f.meta }) };
  Object.assign(app.vault, {
    read: async f => saved.get(f.path),
    process: async (f, update) => saved.set(f.path, update(saved.get(f.path))),
    getAbstractFileByPath: path => entries.get(path),
    getFileByPath: path => entries.get(path) instanceof FileEntry ? entries.get(path) : null,
    adapter: { exists: async path => saved.has(path) },
    createFolder: async path => folder(path),
    create: async (path, content) => {
      if (entries.has(path) || saved.has(path)) throw new Error("already exists");
      if (!entries.has(path.slice(0, path.lastIndexOf("/")))) throw new Error("missing folder");
      saved.set(path, content);
      return add(path);
    },
  });
  const profile = new api.VaultProfile(app);
  const project = (name, paths, body = "") => {
    const notes = paths.map(path => api.parseNoteRecord(add(path, body), { frontmatter: { project: name } }, profile));
    return { name, key: notes[0].companyKey, notes, primarySpace: notes[0].space,
      primaryBucket: notes[0].bucket, sector: "Others", subsector: "" };
  };
  const destinations = (c, source) => api.projectDestinations(app, profile, c, source).map(d => d.folder);
  const create = (c, opt = {}, current = () => c) => api.createProjectNote(app, profile, c,
    { date: "2026-12-27", title: "业务跟进", kind: "note", folder: destinations(c)[0], ...opt }, current);
  const reindex = file => {
    const head = /^\uFEFF?---\r?\n([\s\S]*?)^---\r?$/m.exec(saved.get(file.path) || "");
    file.meta = head ? parseYaml(head[1]) : {};
    return api.parseNoteRecord(file, { frontmatter: file.meta }, profile);
  };
  const library = (...all) => {
    const notes = new Map(all.flatMap(c => c.notes).map(n => [n.path, n]));
    return { app, profile, engine: {
      isMetadataReady: true, getAllCompanies: () => all, getNote: p => notes.get(p),
      getCompany: k => all.find(c => c.key === k), cardKey: k => k, getCompanyForFile: p => all.find(c => c.key === notes.get(p)?.companyKey),
    }, work: { state: { edited: [] } } };
  };
  return { api, app, entries, saved, project, create, destinations, reindex, profile, add, library };
}

test("the note editor round-trips project identity, date, meeting template and a source link without copying private text", async () => {
  const { project, create, reindex, saved } = notebook();
  const source = "20-Mei/01-在手项目/北辰/初访.md";
  const c = project("北辰", [source]);
  saved.set(source, "sensitive source contents");
  const title = '沟通: 预算 #2 "补充"';
  const { file, cursor } = await create(c, { source, title, kind: "meeting" });
  const n = reindex(file);
  assert.equal(n.companyKey, c.key);
  assert.equal(n.title, title);
  assert.equal(n.date, "2026-12-27");
  assert.equal(n.docType, "meeting");
  assert.equal(n.member, "Mei");
  const body = saved.get(file.path);
  assert.match(body, /\[\[20-Mei\/01-在手项目\/北辰\/初访\]\]/);
  assert.doesNotMatch(body, /sensitive source contents/);
  assert.equal(saved.get(source), "sensitive source contents");
  assert.match(body.split("\n")[cursor - 2], /^## 会议要点/);
  assert.equal(body.split("\n")[cursor], "");
});

test("personal workstreams keep their own topic directory; a mirror-only project writes outside the mirror", async () => {
  const { project, create, destinations, reindex } = notebook({ team: false, platform: win });
  const path = "0. Eigen Partner/1. Research/策略/信号.md";
  const c = project("Eigen · Research", ["0. Eigen Partner/1. Research/复核/假设.md", path]);
  const [preferred, alternate] = destinations(c, path);
  assert.equal(preferred, "0. Eigen Partner/1. Research/策略");
  assert.equal(alternate, "0. Eigen Partner/1. Research/复核");
  const { file } = await create(c, { title: "【异名】/索引.md", kind: "research", folder: preferred });
  assert.equal(reindex(file).companyKey, c.key);
  assert.equal(reindex(file).docType, "research");
  assert.equal(file.path.split("/").slice(0, -1).join("/"), preferred);
  const mirror = project("南山", ["CDH Team/30-Lin/05-投后管理/南山/例会.md"]);
  await assert.rejects(create(mirror, { folder: "CDH Team/30-Lin/05-投后管理/南山" }));
  const local = await create(mirror);
  assert.match(local.file.path, /^Portfolio\/【南山】\//);
  assert.equal(reindex(local.file).companyKey, mirror.key);
});

test("cross-member, packet, traversal and stale profile paths cannot receive a new note", async () => {
  const { project, create, destinations, entries, saved, profile } = notebook();
  const others = "30-Lin/01-在手项目/北辰";
  const local = "20-Mei/01-在手项目/北辰";
  const c = project("北辰", [`${others}/原文.md`, `${local}/跟进.md`]);
  c.notes[0].member = "Mei";
  assert.deepEqual(destinations(c, c.notes[0].path), [local]);
  for (const folder of [others, "20-Mei/Hub Mobile", "20-Mei/01-在手项目/../../30-Lin", ".obsidian", "/"]) {
    await assert.rejects(create(c, { folder }));
  }
  await assert.rejects(create(c, {}, () => undefined));
  await assert.rejects(create(c, { date: "2026-02-29" }));
  await assert.rejects(create(c, { source: "20-Mei/不相关.md" }));
  entries.delete(c.notes[0].path);
  await assert.rejects(create(c, { source: c.notes[0].path }));
  profile.selectOwner("Lin");
  await assert.rejects(create(c));
  assert.equal(saved.size, 0);
  const missing = notebook({ roots: ["30-Lin"] });
  const missingProject = missing.project("北辰", [`${others}/原文.md`]);
  assert.deepEqual(missing.destinations(missingProject), []);
  await assert.rejects(missing.create(missingProject));
  assert.equal(missing.saved.size, 0);
});

test("only an approved member folder is proposed for a teammate's project; collisions and disk errors preserve originals", async () => {
  const { project, create, reindex, app, saved } = notebook({ platform: mac });
  const c = project("云川", ["30-Lin/02-项目储备/云川/初访.md"]);
  const { file } = await create(c, { kind: "diligence" });
  assert.match(file.path, /^20-Mei\/02-项目储备\/Others\/【云川】\//);
  assert.equal(reindex(file).docType, "dd");
  const original = saved.get(file.path);
  const unsynced = file.path.replace(/\.md$/, " (2).md");
  saved.set(unsynced, "not yet indexed");
  const copy = await create(c);
  assert.equal(copy.file.path, file.path.replace(/\.md$/, " (3).md"));
  assert.equal(saved.get(file.path), original);
  assert.equal(saved.get(unsynced), "not yet indexed");
  app.vault.create = async () => { throw new Error("no space"); };
  await assert.rejects(create(c), /no space/);
  assert.equal(saved.size, 3);
  assert.equal(saved.get(file.path), original);
});

test("assigning a standalone note preserves the BOM, CRLF, body, YAML comments and exact undo", async () => {
  const { api, add, project, reindex, library, saved } = notebook({ team: false });
  const target = project("南辰", ["Active Deals/南辰/初访.md"]);
  for (const [i, before] of ["开头\n\n正文\n", "\uFEFF---\r\n# 保留\r\nother:\r\n  note: '1' # comment\r\n---\r\n[[资料]]\r\n"].entries()) {
    const f = add(`临时/${i}.md`, before), note = reindex(f);
    const p = library(target, { notes: [note] });
    const plan = await api.previewAssignment(p, f, note, target);
    assert.equal(saved.get(f.path), before);
    assert.equal(plan.property, "project");
    const undo = await plan.save(false, () => true);
    assert.equal(reindex(f).companyKey, target.key);
    const prefix = i ? '\uFEFF---\r\nproject: "南辰"\r\n' : '---\nproject: "南辰"\n---\n';
    assert.equal(saved.get(f.path), prefix + (i ? before.slice(6) : before));
    await undo();
    assert.equal(saved.get(f.path), before);
  }
});

test("reassignment preserves company and folder, refuses late edits, and never seeds a wrong save folder", async () => {
  const { api, add, project, reindex, library, saved, destinations } = notebook({ team: false, platform: win });
  const target = project("白帆", ["Active Deals/白帆/投研.md"]);
  const text = "---\ncompany: 旧名\nhub_project: '蓝山'  # 旧记录\ntags: [保留]\n---\n正文";
  const f = add("Active Deals/蓝山/原稿.md", text), note = reindex(f);
  const plugin = library(target, { key: note.companyKey, name: note.company, notes: [note] });
  const plan = await api.previewAssignment(plugin, f, note, target);
  assert.equal(plan.property, "hub_project");
  const undo = await plan.save(false, () => true);
  const assigned = reindex(f);
  assert.equal(assigned.companyKey, target.key);
  assert.equal(saved.get(f.path), text.replace("'蓝山'", '"白帆"'));
  assert.deepEqual(destinations({ ...target, notes: [assigned, ...target.notes] }), ["Active Deals/白帆"]);
  const edited = saved.get(f.path) + "\n另一个设备的修改";
  saved.set(f.path, edited);
  await assert.rejects(undo());
  assert.equal(saved.get(f.path), edited);
  const arc = add("0. Eigen Partner/1. Strategy/复核.md", "正文");
  const pinned = reindex(arc);
  const move = await api.previewAssignment(library(target, { notes: [pinned] }), arc, pinned, target);
  await move.save(false, () => true);
  assert.equal(reindex(arc).companyKey, target.key);
  assert.equal(reindex(arc).space, "Eigen");
});

test("assignment blocks stale editor buffers, corrupt YAML, team boundaries, declined confirmation and concurrent saves", async () => {
  const { api, app, project, add, saved, reindex, library, profile } = notebook();
  const target = project("天幕", ["20-Mei/01-在手项目/天幕/汇报.md"]);
  const file = add("20-Mei/临时/会议.md", "未整理"), note = reindex(file);
  const plugin = library(target, { notes: [note] });
  for (const path of ["30-Lin/原稿.md", "20-Mei/Hub Mobile/文件.md", "20-Mei/模板/示例.md", "1. Inbox/DealHub-Intake/暂存.md"]) {
    const other = add(path, "原文"), rec = reindex(other);
    assert.equal(api.canAssignNote(library(target, { notes: [rec] }), other), false);
  }
  const preview = () => api.previewAssignment(plugin, file, note, target);
  const md = Object.assign(new MarkdownView(), { file, getMode: () => "source", editor: { getValue: () => "正在写" } });
  app.workspace.getLeavesOfType = () => [{ view: md }];
  await assert.rejects(preview, /编辑器/);
  app.workspace.getLeavesOfType = () => [];
  saved.set(file.path, "---\nbroken: [oops\n---\n正文");
  await assert.rejects(preview, /YAML/);
  saved.set(file.path, "未整理");
  const plan = await preview();
  await assert.rejects(plan.save(false, () => true), /成员目录/);
  await assert.rejects(plan.save(true, () => false));
  saved.set(file.path, "同步中");
  await assert.rejects(plan.save(true, () => true));
  assert.equal(saved.get(file.path), "同步中");
  saved.set(file.path, "未整理");
  profile.selectOwner("Lin");
  await assert.rejects(plan.save(true, () => true));
  assert.equal(saved.get(file.path), "未整理");
});

test("personal templates expand only literal tokens and sanitize project routing without changing the template", async () => {
  const { api, app, profile, add, saved, create, project, reindex } = notebook({ team: false, platform: mac });
  const raw = `---
title: <% tp.date.now("YYYYMMDD") %> 讨论记录
date: <% tp.date.now("YYYY-MM-DD") %>
company: 另一家公司
owner: 其他人
hub_project: 不相关
status: SET-ME
tags: [项目/错误, 重点]
review: "{{title}}"
---
## {{project}} · {{date:YYYY/MM/DD}}

<% tp.file.title %> | <% tp.date.now("YYYY/MM/DD HH:mm") %>
`;
  const file = add("Templates/沟通/访谈.md", raw);
  add("CDH Team/00-System/模板/团队.md", "只读镜像");
  const roots = api.templateFolders(app, profile);
  assert.deepEqual(roots.paths, ["Templates"]);
  assert.deepEqual(api.templateFiles(app, profile, "Templates").paths, [file.path]);
  const template = await api.readNoteTemplate(app, profile, "Templates", file.path);
  const target = project("青舟", ["Active Deals/青舟/记录.md"]);
  const title = '尽调: 回访 #2 "关键"';
  const doc = await create(target, { title, kind: "meeting", template });
  const body = saved.get(doc.file.path);
  assert.equal(reindex(doc.file).companyKey, target.key);
  assert.equal(doc.file.meta.review, title);
  assert.equal(doc.file.meta.status, "SET-ME");
  assert.deepEqual(doc.file.meta.tags, ["重点"]);
  assert.doesNotMatch(body, /<%|\{\{|其他人|不相关|另一家公司/);
  assert.match(body, /## 青舟 · 2026\/12\/27/);
  assert.match(body, /2026\/12\/27 \d\d:\d\d/);
  assert.equal(body.split("\n")[doc.cursor], "");
  assert.equal(saved.get(file.path), raw);
  saved.set(file.path, "已由其他设备更新");
  await assert.rejects(create(target, { template }), /模板已移动或更改/);
  assert.equal(saved.size, 3);
});

test("a stale core template path falls back to the team's designated read-only library; reject code, oversized and out-of-scope files", async () => {
  const { api, app, profile, add, saved, create, project } = notebook();
  app.internalPlugins = { getPluginById: () => ({ instance: { options: { folder: "已删除" } } }) };
  const folder = "00-System/模板";
  const file = add(`${folder}/项目.md`, "## {{project}}\n\nSET-ME");
  const target = project("天幕", ["20-Mei/01-在手项目/天幕/汇报.md"]);
  assert.ok(api.templateFolders(app, profile).paths.includes(folder));
  const template = await api.readNoteTemplate(app, profile, folder, file.path);
  const { file: generated } = await create(target, { template });
  assert.match(generated.path, /^20-Mei\//);
  assert.match(saved.get(generated.path), /## 天幕/);
  assert.equal(saved.get(file.path), "## {{project}}\n\nSET-ME");
  for (const [i, text] of ["<%* doWork() %>", "{{unsupported}}", '```dataviewjs\nconsole.log(1)\n```', "---\nbad: [\n---", "x".repeat(65537)].entries()) {
    const bad = add(`${folder}/${i}.md`, text);
    await assert.rejects(api.readNoteTemplate(app, profile, folder, bad.path));
  }
  for (const place of ["30-Lin/模板", "20-Mei/Hub Mobile", "00-System/私密", "CDH Team/模板"]) {
    const other = add(`${place}/来源.md`, "内容");
    await assert.rejects(api.readNoteTemplate(app, profile, place, other.path));
  }
});

test("a circular visit trail restores positions, discards a branched future and evicts only old locations", () => {
  const { VisitTrail } = load(component, win);
  const trail = new VisitTrail();
  const a = { label: "A", path: "访谈/记录.md", top: 304 }, b = { label: "B", path: "研究/记录.md", top: 678 };
  trail.push(a);
  trail.push(b);
  const newest = { ...a, top: 44 };
  const previous = trail.step(-1, newest);
  assert.deepEqual(previous, b);
  assert.deepEqual(trail.step(-1, previous), a);
  assert.deepEqual(trail.step(1, a), b);
  assert.equal(trail.peek(1).top, 44);
  trail.push(b);
  assert.equal(trail.peek(1), undefined);
  for (let i = 0; i < 40; i++) trail.push({ label: String(i), top: i });
  for (let i = 39; i >= 8; i--) assert.equal(trail.step(-1, a).top, i);
  assert.equal(trail.step(-1, b), undefined);
  assert.equal(trail.peek(1).top, a.top);
});

test("a two-stop breadcrumb preserves Forward and skips files removed in the meantime", () => {
  const { VisitTrail } = load(component, ios);
  const trail = new VisitTrail();
  for (const label of ["origin", "supply", "gone", "customer"]) trail.push({ label });
  const current = { label: "note" };
  assert.equal(trail.step(-1, current, item => item.label !== "gone", 2).label, "supply");
  assert.equal(trail.peek(1).label, "customer");
  assert.equal(trail.peek(1, 2).label, "note");
  assert.equal(trail.step(1, { label: "supply" }).label, "customer");
  assert.equal(trail.step(1, { label: "customer" }).label, "note");
});

test("only cache-confirmed headings inside the displayed body are styled, without consuming adjacent links", () => {
  const { previewHeadings } = load(component, ios);
  const raw = "---\r\n# 仅属性\r\n---\r\n# 概览\r\n## 交付 [[计划|节点]] ###\r\n```sh\n# 代码\n```\n重复\n---\n## 重复\n### 已经更改\n";
  const at = (heading, level, start) => ({ heading, level, position: { start: { offset: raw.indexOf(start) } } });
  const cached = [at("仅属性", 1, "# 仅属性"), at("概览", 1, "# 概览"), at("交付 [[计划|节点]]", 2, "## 交付"),
    at("重复", 2, "重复\n---"), at("重复", 2, "## 重复"), at("旧标题", 3, "### 已经更改")];
  const from = raw.indexOf("# 概览");
  const chapters = [...previewHeadings(raw, cached, from)];
  assert.deepEqual(chapters.map(h => [h.level, raw.slice(h.content, h.stop)]),
    [[1, "概览"], [2, "交付 [[计划|节点]]"], [2, "重复"], [2, "重复"]]);
  assert.notEqual(chapters[2].from, chapters[3].from);
  assert.deepEqual([...previewHeadings(raw, cached, from, raw.indexOf("[[计划"))], chapters.slice(0, 1));
  assert.deepEqual([...previewHeadings(raw, undefined)], []);
});

test("a shared section must be unique on both sides, independently of order and heading level", () => {
  const { pairedSections } = load(component, win);
  const left = ["交付节奏", "财务", "交付节奏", "验收", "产能", "Cafe\u0301", ""], right = ["产能", "交付节奏", "产能", "验收", " 营收 ", "Café", ""];
  assert.deepEqual([...pairedSections(left, right)], [[3, 3], [5, 5]]);
  assert.deepEqual([...pairedSections(["甲", "乙"], ["丙", "乙", "甲"])], [[0, 2], [1, 1]]);
  assert.deepEqual([...pairedSections(left, [])], []);
});

test("in-note find preserves UTF-16 positions for aliases, mixed case, punctuation and literal patterns", () => {
  const { TextMatches } = load(component, mac);
  const text = "İ\u{20000}验收[Q4]+ · 验收[q4]+，有(.*)吗？\\a";
  const hits = new TextMatches(text, "验收[q4]+");
  assert.equal(hits.count, 2);
  assert.equal(hits.offset(0), text.indexOf("验收"));
  assert.equal(hits.offset(1), text.lastIndexOf("验收"));
  assert.equal(new TextMatches(text, "(.*)").offset(0), text.indexOf("(.*)"));
  assert.equal(new TextMatches(text, "\\a").count, 1);
  assert.equal(new TextMatches(text, "").count, 0);
  assert.equal(new TextMatches(text, "其他").offset(0), -1);
});

test("repeated terms remain fully navigable past a highlight window in either direction", () => {
  const { TextMatches } = load(component, ios);
  const text = "验收+".repeat(30000);
  const hits = new TextMatches(text, "验收");
  assert.equal(hits.count, 30000);
  for (const i of [0, 127, 128, 129, 256, 29999, 15301, 1]) assert.equal(hits.offset(i), i * 3);
  assert.equal(hits.offset(30000), -1);
  assert.equal(hits.offset(-1), -1);
  assert.equal(new TextMatches("aaa", "aa").count, 1);
});

test("preview link ranges use the source directory and cache, preserving aliases and heading or block destinations", () => {
  const { api, app, project, entries, library } = notebook({ team: false });
  const p = project("北辰", ["Active Deals/北辰/来源.md", "Active Deals/北辰/会议.md", "其他/会议.md"]);
  const { engine } = library(p);
  const [source, dest] = p.notes.map(n => entries.get(n.path));
  const pieces = [["[[会议#预算|核对金额]]", "会议#预算"], ["[详情](会议.md#^a)", "会议.md#^a"], ["[[#小结]]", "#小结"]];
  const raw = "---\nproject: 北辰\n---\n正文\n" + pieces.map(([s]) => s).join("\r\n");
  const links = pieces.map(([original, link]) => {
    const offset = raw.indexOf(original);
    return { original, link, position: { start: { offset }, end: { offset: offset + original.length } } };
  });
  app.metadataCache.getFileCache = () => ({ links });
  app.metadataCache.getFirstLinkpathDest = (path, from) => from === source.path && /^会议(?:\.md)?$/.test(path) ? dest : null;
  const all = [...api.previewLinks({ app, engine }, source, raw)];
  assert.deepEqual(all.map(e => [e.target.path, e.subpath]), [[dest.path, "#预算"], [dest.path, "#^a"], [source.path, "#小结"]]);
  assert.deepEqual(all.map(e => raw.slice(e.from, e.to)), pieces.map(([text]) => text));
  const crop = [...api.previewLinks({ app, engine }, source, raw, links[1].position.start.offset, links[2].position.end.offset - 1)];
  assert.deepEqual(crop.map(e => raw.slice(e.from, e.to)), [pieces[1][0]]);
  assert.deepEqual([...api.previewLinks({ app, engine }, source, "错位" + raw)], []);
  const noCache = { ...app, metadataCache: { getFileCache: () => null } };
  assert.deepEqual([...api.previewLinks({ app: noCache, engine }, source, raw)], []);
});

test("inert preview excludes embeds, unindexed notes, missing targets, templates, sync files and URL schemes", () => {
  const { api, app, project, library, entries, add } = notebook({ team: false });
  const p = project("北辰", ["Active Deals/北辰/文本.md", "Active Deals/北辰/可读.md"]);
  const { engine } = library(p);
  const [source, dest] = p.notes.map(n => entries.get(n.path));
  const files = new Map([["正常", dest], ["未索引", add("未索引.md")], ["模板", add("Templates/模板.md")],
    ["同步", add("20-Mei/Hub Mobile/状态.md")], ["配置", add("00-System/状态.md")]]);
  const raw = "![[正常]] [[未索引]] [[模板]] [[同步]] [[配置]] [[不存在]] https://example.org";
  const links = [...raw.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => ({ link: m[1], original: m[0],
    position: { start: { offset: m.index }, end: { offset: m.index + m[0].length } } }));
  app.metadataCache.getFileCache = () => ({ links });
  app.metadataCache.getFirstLinkpathDest = path => files.get(path) ?? null;
  assert.deepEqual([...api.previewLinks({ app, engine }, source, raw)], []);
  app.metadataCache.getFirstLinkpathDest = () => dest;
  for (const url of ["http://example.org", "https://example.org", "file:///private", "obsidian://open", "javascript:void(0)", "//host/path"]) {
    assert.equal(api.linkedFile({ app, engine }, source, url), undefined);
  }
  entries.delete(dest.path);
  assert.equal(api.linkedFile({ app, engine }, source, "正常"), undefined);
});

test("one pending excerpt coalesces rapid target changes, and closing suppresses late text", async () => {
  const { api, project, library, entries } = notebook({ team: false });
  const p = project("北辰", ["项目/起点.md", "项目/经过.md", "项目/终点.md"], "笔记正文");
  const [a, b, c] = p.notes;
  const lib = library(p);
  const calls = [], delivered = [], finish = [];
  lib.engine.loadSnippetForPath = path => new Promise(resolve => { calls.push(path); finish.push(resolve); });
  const peek = new api.GlanceReader(lib);
  const next = note => peek.request(note, text => delivered.push(text));
  next(a);
  next(b);
  next(c);
  assert.deepEqual(calls, [a.path]);
  finish.shift()("过期内容");
  await new Promise(setImmediate);
  assert.deepEqual(calls, [a.path, c.path]);
  finish.shift()("当前摘录");
  await new Promise(setImmediate);
  assert.deepEqual(delivered, ["当前摘录"]);
  next(a);
  entries.set(a.path, Object.assign(new FileEntry(a.path), entries.get(a.path)));
  finish.shift()("原文件内容");
  await new Promise(setImmediate);
  assert.match(delivered.at(-1), /变化/);
  next(b);
  next(c);
  peek.cancel();
  finish.shift()("窗口已关闭");
  await new Promise(setImmediate);
  assert.equal(calls.length, 4);
  assert.equal(delivered.length, 2);
});

test("hover blocks large, missing, stale, template and sync notes without a body read", async () => {
  const { api, project, library, entries } = notebook({ team: true });
  const p = project("星云", ["项目/刚好.md", "项目/超限.md", "项目/未下载.md", "项目/更新中.md", "Templates/模板.md", "20-Mei/Hub Mobile/副本.md"], "已下载");
  const [ok, large, empty, stale] = p.notes;
  entries.get(ok.path).stat.size = 256 * 1024;
  entries.get(large.path).stat.size = 256 * 1024 + 1;
  entries.get(empty.path).stat.size = 0;
  entries.get(stale.path).stat.mtime++;
  const lib = library(p), reads = [];
  lib.engine.loadSnippetForPath = async path => { reads.push(path); return "一段正文"; };
  const reader = new api.GlanceReader(lib);
  for (const note of p.notes.slice(1)) reader.request(note, text => assert.doesNotMatch(text, /一段正文/));
  assert.deepEqual(reads, []);
  const excerpt = await new Promise(done => reader.request(ok, done));
  assert.equal(excerpt, "一段正文");
  assert.deepEqual(reads, [ok.path]);
});

test("comparison ranks real links, resolves duplicate titles by path and never reads candidates", () => {
  const { app, api, project, entries, library } = notebook({ team: false });
  const p = project("星云", ["星云/项目备忘.md", "星云/会议.md"], "星云会议");
  const q = project("远川", ["远川/会议.md", "远川/客户.md", "远川/上游.md", "远川/前次.md"], "交流记录");
  const [base, same] = p.notes, [pair, out, source, recent] = q.notes;
  app.metadataCache.resolvedLinks = {
    [base.path]: { [out.path]: 1, [pair.path]: 1 }, [pair.path]: { [base.path]: 1 }, [source.path]: { [base.path]: 1 },
  };
  const lib = library(p, q);
  const notes = [...p.notes, ...q.notes];
  let reads = 0;
  app.vault.read = app.vault.cachedRead = () => { reads++; };
  const choices = (query, replacing) => api.comparisonChoices(lib, notes, base.path, replacing, recent.path, query);
  assert.deepEqual(choices("").map(e => e.reason), ["刚读过", "双向", "链出", "链入", "同项目"]);
  assert.deepEqual(choices("会议").map(e => e.file.path), [pair.path, same.path]);
  assert.deepEqual(choices("星云 会议").map(e => e.file.path), [same.path]);
  assert.deepEqual(choices("会议", pair.path).map(e => e.file.path), [same.path]);
  entries.delete(same.path);
  assert.deepEqual(choices("星云 会议"), []);
  assert.equal(reads, 0);
});

test("reading limits are device-local; a later exact match beats the first page of candidates", () => {
  for (const [platform, limit] of [[ios, 512 * 1024], [win, 2 * 1024 * 1024]]) {
    const { api, project, entries, library } = notebook({ team: false, platform });
    const p = project("远川", ["资料/来源.md", ...Array.from({ length: 12 }, (_, i) => `资料/会议记录${i}.md`),
      "资料/会议.md", "Templates/会议.md", "00-System/会议.md", "资料/其他.md"], "记录");
    const base = p.notes[0], exact = p.notes[13];
    const lib = library(p);
    const choices = () => api.comparisonChoices(lib, p.notes, base.path, undefined, undefined, "会议");
    const file = entries.get(exact.path);
    file.stat.size = limit;
    assert.equal(choices()[0].file, file);
    assert.equal(choices().length, 10);
    file.stat.size++;
    assert.ok(choices().every(e => e.file.path.includes("记录")));
    file.stat.size = 0;
    assert.ok(choices().every(e => e.file !== file));
  }
});

function finishGraph(task) {
  let result = task.next();
  while (!result.done) result = task.next();
  return result.value;
}

test("project network distinguishes real note links, membership and properties, including same-project reciprocal links", () => {
  const { api, app, entries, profile, project, library } = notebook({ team: false });
  const a = project("河岸", ["Active Deals/河岸/记录.md", "Active Deals/河岸/复盘.md"]);
  const b = project("青山", ["Active Deals/青山/记录.md", "Active Deals/青山/补充.md"]);
  const c = project("北辰", ["Active Deals/北辰/同赛道.md"]);
  for (const p of [a, b, c]) for (const n of p.notes) n.sector = p.sector = "Robotics";
  const [one, two] = a.notes, [three, four] = b.notes;
  entries.get(two.path).meta = { 参与人: ["方工", "方工"], 供应商: ["青山"] };
  app.metadataCache.resolvedLinks = {
    [one.path]: { [two.path]: 3, [one.path]: 2, [three.path]: 1, [four.path]: 0, "失效.md": 1 },
    [two.path]: { [one.path]: 1 }, [three.path]: { [four.path]: 1 }, [four.path]: { [two.path]: 1 },
  };
  app.vault.read = app.vault.cachedRead = () => { throw new Error("no body reads"); };
  const { engine } = library(a, b, c);
  const graph = finishGraph(api.buildRelationships(app, engine, profile, a));
  const net = graph.network, id = n => net.files.get(n.path);
  assert.notEqual(id(one), id(three));
  assert.equal(net.neighborhood(id(one)).get(id(two)), "双向");
  assert.deepEqual(net.groups(id(one)).incoming, [id(two)]);
  assert.deepEqual(net.groups(id(one)).outgoing, [id(two), id(three)]);
  assert.ok(!net.groups(id(one)).incoming.includes(0));
  assert.equal(net.neighborhood(id(one)).get(id(three)), "链出");
  assert.equal(net.neighborhood(id(two)).get(id(four)), "链入");
  assert.deepEqual(new Set(graph.notes.map(node => node.note.path)), new Set([one.path, two.path, three.path, four.path]));
  assert.equal(graph.notes.find(node => node.note === four).projectKey, b.key);
  assert.equal(net.neighborhood(id(two)).get(0), "所属项目");
  assert.equal(net.links, 4);
  assert.equal(net.neighborhood(id(three)).has(id(four)), false);
  assert.equal(net.files.has(c.notes[0].path), false);
  const person = net.points.findIndex(p => p.kind === "people" && p.name === "方工");
  assert.deepEqual([...net.neighborhood(person).keys()], [id(two)]);
  const supplier = net.points.find(p => p.kind === "chain");
  const groups = net.groups(id(two));
  assert.deepEqual(groups.people, [person]);
  assert.deepEqual(groups.chain.map(i => net.points[i].name), ["青山"]);
  assert.equal(supplier.relation.evidence[0].reason, "供应商：青山");
  const vault = finishGraph(api.buildVaultNetwork(app, engine, a));
  assert.equal(vault.links, 5);
  assert.equal(vault.neighborhood(vault.files.get(three.path)).get(vault.files.get(four.path)), "链出");
  assert.ok(vault.edges.every(e => e.kind === "link"));
  assert.equal(vault.files.has(c.notes[0].path), false);
  entries.delete(four.path);
  assert.equal(finishGraph(api.buildVaultNetwork(app, engine, a)).files.has(four.path), false);
});

test("reciprocal notes outrank earlier one-way sources in the incoming link filter", () => {
  const { NoteNetwork } = load(component, win);
  const project = { key: "a", name: "甲" };
  const net = new NoteNetwork(project);
  const note = name => ({ title: name, path: name + ".md", companyKey: project.key });
  const center = note("中枢"), mutual = note("回访");
  for (let i = 0; i < 16; i++) net.link(note("材料" + i), center);
  net.link(center, mutual);
  net.link(mutual, center);
  const groups = net.groups(net.files.get(center.path));
  assert.equal(net.points[groups.incoming[0]].file, mutual);
  assert.deepEqual(groups.outgoing, [net.files.get(mutual.path)]);
  assert.equal(new Set(groups.incoming).size, 17);
});

test("network caps never insert dangling endpoints or create links for isolated notes", () => {
  const { api, app, project, profile, library } = notebook({ team: false });
  const p = project("试验", ["Active Deals/试验/独立笔记.md"]);
  const { engine } = library(p);
  const local = finishGraph(api.buildRelationships(app, engine, profile, p)).network;
  assert.equal(local.files.size, 1);
  assert.equal(local.links, 0);
  assert.equal(finishGraph(api.buildVaultNetwork(app, engine, p)).points.length, 0);
  const many = new api.NoteNetwork(p, true);
  for (let i = 0; i < 2200; i++) many.link(p.notes[0], { ...p.notes[0], path: `目标${i}.md` });
  assert.ok(many.limited && many.files.size < 2200);
  assert.ok(many.edges.every(e => many.points[e.from]?.file && many.points[e.to]?.file));
  assert.equal(many.points.length, many.links + 1);
  const cluster = new api.NoteNetwork(p);
  for (let i = 0; i < 34; i++) cluster.link(p.notes[0], { ...p.notes[0], path: `会议${i}.md` });
  const first = finishGraph(api.layoutNetwork(cluster));
  assert.ok(first.every(Number.isFinite));
  assert.deepEqual(first, finishGraph(api.layoutNetwork(cluster)));
  assert.equal(new Set(cluster.points.map((_, i) => `${first[2*i]},${first[2*i+1]}`)).size, cluster.points.length);
});

test("relationship nodes retain real inbound/outbound evidence, separating sector peers from explicit supply claims", () => {
  const { api, app, entries, profile, project, library } = notebook({ team: false });
  const a = project("青舟", ["Active Deals/青舟/项目.md"]), b = project("北辰", ["Active Deals/北辰/项目.md"]);
  const c = project("近岸", ["Active Deals/近岸/项目.md"]);
  for (const p of [a, b, c]) p.notes[0].sector = p.sector = "Robotics";
  const [src, dst] = [a.notes[0].path, b.notes[0].path];
  const fm = entries.get(src).meta = { participants: ["林工", "林工", "SET-ME"], 联系人: "苏经理", suppliers: ["北辰"], 客户: "待定" };
  app.metadataCache.resolvedLinks = { [src]: { [dst]: 2 }, [dst]: { [src]: 1 } };
  app.vault.read = () => { throw new Error("must not read bodies"); };
  const { engine } = library(a, b, c);
  const collect = () => {
    const build = api.buildRelationships(app, engine, profile, a);
    let step = build.next();
    while (!step.done) step = build.next();
    return step.value;
  };
  const graph = collect();
  assert.deepEqual(graph.people.map(n => n.name), ["林工", "苏经理"]);
  assert.deepEqual(graph.chain.map(n => n.projectKey), [b.key]);
  assert.equal(graph.chain[0].evidence[0].source.path, src);
  assert.equal(graph.links[0].label, "双向链接");
  assert.deepEqual(graph.links[0].evidence.map(e => [e.source.path, e.target.path]), [[src, dst], [dst, src]]);
  const combined = api.overviewNodes(graph).filter(n => n.projectKey === b.key);
  assert.equal(combined.length, 1);
  assert.deepEqual(combined[0].evidence.map(e => e.reason), ["suppliers：北辰", "本项目链出", "链入本项目"]);
  assert.equal(graph.chain[0].evidence.length, 1);
  assert.ok(graph.peers.some(n => n.projectKey === c.key));
  delete fm.suppliers;
  assert.deepEqual(collect().chain, []);
  fm.participants = Array.from({ length: 900 }, (_, i) => `参与人${i}`);
  const limited = collect();
  assert.ok(limited.limited && limited.people.length < fm.participants.length);
});

test("the project workspace reuses only its own unchanged editor and leaves pinned and repurposed tabs intact", async () => {
  const { api, app, project, entries, library } = notebook({ team: false, platform: win });
  const paths = ["A", "B", "C", "D"].map(k => `Active Deals/千树/${k}.md`);
  const c = project("千树", paths), p = library(c);
  const root = {}, hub = { getRoot: () => root, view: { containerEl: { clientWidth: 950 } } };
  const leaves = [];
  const w = app.workspace;
  w.getLeavesOfType = () => leaves;
  w.revealLeaf = async l => { w.activeLeaf = l; };
  w.createLeafBySplit = () => {
    const leaf = { parent: {}, getRoot: () => root, getViewState: () => ({ state: { file: leaf.view.file.path }, pinned: leaf.pinned }),
      async openFile(file) {
        this.view = Object.assign(new MarkdownView(), { app, file, getMode: () => "source", editor: { focus() {} } });
        w.activeLeaf = this;
      } };
    leaves.push(leaf);
    return leaf;
  };
  p.work.state.edited = [paths[1]];
  const session = new api.ProjectDesk(p, hub, c.key, {});
  assert.equal(session.path, paths[1]);
  const [a, b, third, fourth] = paths.map(path => entries.get(path));
  await session.open(b);
  await session.open(a);
  assert.deepEqual(leaves.map(l => l.view.file), [a]);
  leaves[0].pinned = true;
  await session.open(b);
  assert.deepEqual(leaves.map(l => l.view.file), [a, b]);
  await leaves[1].openFile(third);
  await session.open(fourth);
  assert.deepEqual(leaves.map(l => l.view.file), [a, third, fourth]);
  leaves[2].group = "g1"; // linked to another pane, which the host keeps on the leaf
  await session.open(b);
  assert.deepEqual(leaves.map(l => l.view.file), [a, third, fourth, b]);
  session.dispose();
  await assert.rejects(session.open(a));
  assert.deepEqual(leaves.map(l => l.view.file), [a, third, fourth, b]);
});

test("same-day newly written project notes outrank earlier undated files without promoting backfilled minutes", () => {
  const { parseDate } = load(component, ios);
  const morning = new Date(2026, 11, 27, 8, 30).getTime();
  const afternoon = new Date(2026, 11, 27, 15, 10).getTime();
  const earlier = parseDate({}, "原有记录", morning);
  const later = parseDate({ date: "2026-12-27" }, "新建记录", afternoon);
  const backfill = parseDate({ date: "2026-12-25" }, "补录纪要", afternoon + 1000);
  assert.ok(later.dateMs > earlier.dateMs);
  assert.ok(backfill.dateMs < earlier.dateMs);
  assert.equal(backfill.date, "2026-12-25");
  assert.equal(later.hasExplicitDate, true);
  assert.equal(earlier.hasExplicitDate, false);
});

function desktopBoard() {
  const { boardWheel } = load(component, win);
  const grid = new EventTarget();
  let left = 0;
  Object.assign(grid, { clientWidth: 620, scrollWidth: 1510,
    classList: { contains: name => name === "is-sizing" && grid.sizing },
    closest: () => grid.editing ? grid : null });
  // Some Windows display scales expose rounded positions even for fractional input.
  Object.defineProperty(grid, "scrollLeft", { get: () => left, set: x => { left = Math.round(x); } });
  grid.addEventListener("wheel", boardWheel(grid));
  const wheel = (deltaX, deltaY, options = {}) => {
    const event = Object.assign(new Event("wheel", { cancelable: true }), { deltaMode: 0, deltaX, deltaY, ...options });
    grid.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { grid, wheel };
}

test("Windows board pans on short trackpad swipes and Shift+wheel without doubling translated deltas", () => {
  const { grid, wheel } = desktopBoard();
  for (let n = 0; n < 12; n++) assert.equal(wheel(0.25, 0), true);
  assert.equal(grid.scrollLeft, 3);
  wheel(41, -6);
  assert.equal(grid.scrollLeft, 44);
  wheel(0, 3, { shiftKey: true, deltaMode: 1 });
  assert.equal(grid.scrollLeft, 92);
  wheel(-20, 0, { shiftKey: true });
  assert.equal(grid.scrollLeft, 72);
  wheel(1, 0, { deltaMode: 2 });
  assert.equal(grid.scrollLeft, 692);
  wheel(500, 0);
  assert.equal(grid.scrollLeft, 890);
  wheel(-15, 0);
  assert.equal(grid.scrollLeft, 875);
  wheel(-1000, 0);
  assert.equal(grid.scrollLeft, 0);
});

test("board leaves vertical scrolling, pinch zoom, history gestures, inputs and fitting layouts to the host", () => {
  const { grid, wheel } = desktopBoard();
  grid.scrollLeft = 112;
  assert.equal(wheel(2, -39), false);
  assert.equal(wheel(0, 125), false);
  for (const key of ["ctrlKey", "metaKey", "altKey"]) assert.equal(wheel(72, 0, { [key]: true }), false);
  grid.editing = true;
  assert.equal(wheel(42, 0), false);
  grid.editing = false;
  grid.sizing = true;
  assert.equal(wheel(42, 0), false);
  assert.equal(grid.scrollLeft, 112);
  grid.sizing = false;
  grid.scrollLeft = 0;
  grid.scrollWidth = grid.clientWidth;
  assert.equal(wheel(42, 0), false);
  assert.equal(grid.scrollLeft, 0);
});

test("mobile editors account for the OS keyboard exactly once in leaves, sheets and resized windows", () => {
  const { editingBounds } = load(component, ios);
  const sheet = { top: 0, bottom: 844 };
  const keyboard = 336;
  const leaf = { top: 96, bottom: 508 };
  const keyboardViewport = { offsetTop: 0, height: 508, scale: 1 };
  assert.equal(editingBounds(sheet, 844, keyboard).end, keyboard);
  assert.deepEqual(editingBounds(leaf, 844, keyboard, keyboardViewport),
    { start: 0, end: 0, room: 412, typing: true });
  const resized = editingBounds(leaf, 508, keyboard, keyboardViewport, keyboard);
  assert.equal(resized.room, 412);
  assert.equal(resized.end, 0);
  assert.equal(editingBounds(leaf, 508, 0, keyboardViewport, keyboard).typing, true);
});

test("a panned visual viewport protects both edges; zoom and a short pane alone do not hide navigation", () => {
  const { editingBounds } = load(component, ios);
  const box = { top: 52, bottom: 669 };
  const view = { offsetTop: 92, height: 340, scale: 1 };
  assert.deepEqual(editingBounds(box, 669, 0, view), { start: 40, end: 237, room: 340, typing: true });
  assert.equal(editingBounds(box, 669, 0, { ...view, scale: 2 }).typing, false);
  assert.equal(editingBounds({ top: 48, bottom: 338 }, 390, 0).typing, false);
});
test("release bootstrap on Windows and iOS never loads the Mac calendar driver", () => {
  const code = readFileSync("main.js", "utf8");
  for (const platform of [win, ios]) {
    const Hub = load(code, platform).default;
    const app = vault("Shared", ["10-A", "20-B"]);
    const plugin = new Hub();
    const { CalendarFeed, VaultProfile, macCalendar } = load(component, platform);
    const profile = new VaultProfile(app);
    plugin.profile = profile;
    assert.equal(plugin.getVaultMode(), "cdh");
    assert.equal(macCalendar, false);
    assert.equal(new CalendarFeed(app, profile).available, false);
  }
});

test("Windows intake preserves extensions and removes unsafe file name components", () => {
  const { portableName, shortcut } = load(component, win);
  assert.equal(shortcut("K"), "Ctrl+Shift+K");
  const name = portableName('会议:标题<>|?*\\/\u0001' + "附件".repeat(120) + '.pdf', true);
  assert.doesNotMatch(name, /[\\/:*?"<>|\x00-\x1f]/);
  assert.match(name, /\.pdf$/);
  assert.ok(name.length < 80);
  assert.equal(portableName(".."), "记录");
  assert.equal(portableName("材料. "), "材料");
});

test("calendar access requires device consent; private scope cannot be forced on a shared vault", () => {
  const { VaultProfile, CalendarFeed } = load(component, mac);
  const app = vault("Personal", ["Projects"]);
  const profile = new VaultProfile(app);
  assert.equal(profile.personal, false);
  profile.authorizePrivate();
  const authorized = new VaultProfile(app);
  assert.equal(authorized.personal, true);
  const feed = new CalendarFeed(app, authorized);
  assert.equal(feed.readsMac, false);
  assert.equal(feed.publishing, false);
  const shared = new VaultProfile(vault("Shared", ["10-A", "20-B"]));
  assert.throws(() => shared.authorizePrivate(), /共享库/);
  assert.equal(shared.member("10-A/项目/笔记.md"), "A");
  assert.equal(shared.member("20-B/项目/笔记.md"), "B");
  assert.equal(shared.teamDir, "20-B/Hub Mobile");
});

test("calendar consent survives reloads even when the host removes falsy values", async () => {
  const { VaultProfile, CalendarFeed } = load(component, mac);
  const app = vault("Personal", []);
  const files = new Map();
  app.vault.adapter = { exists: async () => true, write: async (path, data) => files.set(path, data) };
  new VaultProfile(app).authorizePrivate();
  const reopen = () => new CalendarFeed(app, new VaultProfile(app));
  const data = { events: [], fetchedAt: 1798000000000, error: null };
  await reopen().setLocalSource(true, data);
  assert.equal(reopen().publishing, false);
  await reopen().setPublished(true, data);
  assert.equal(reopen().publishing, true);
  assert.equal(JSON.parse([...files.values()][0]).fetchedAt, data.fetchedAt);
  await reopen().setLocalSource(false, data);
  assert.equal(JSON.parse([...files.values()][0]).paused, true);
  assert.equal(reopen().readsMac, false);
  assert.equal(reopen().publishing, false);
});
test("meeting snapshots reject unrelated links and omit private calendar fields", () => {
  const { encodeCalendar, decodeCalendar, safeMeetingUrl } = load(component, win);
  assert.equal(safeMeetingUrl("https://zoom.us.invalid/j/123"), "");
  assert.equal(safeMeetingUrl("https://zoom.us@host.invalid/j/123"), "");
  const at = 1798000000000;
  const entry = { id: "x:1", startMs: at + 1000, endMs: at + 2000, summary: "Review", isHoliday: false,
    allDay: false, isWorkMeeting: true, notes: "confidential text", location: "private room", meetingUrl: "https://zoom.us/j/123" };
  const raw = encodeCalendar({ events: [entry], error: null, fetchedAt: at });
  assert.doesNotMatch(raw, /private room|confidential text/);
  assert.equal(decodeCalendar(raw, {}, at).events[0].meetingUrl, entry.meetingUrl);
  const past = decodeCalendar(raw, {}, at + 3000).events[0];
  assert.equal(past.meetingUrl, "");
  assert.equal(past.review.state, "pending");
});

test("offline delete and edit retain both versions; old deliveries cannot resurrect a resolved deletion", () => {
  const { emptyReplica, commitReplica, resolveReplica, project } = load(component, win);
  const a = emptyReplica("00000000-0000-4000-8000-000000000001");
  const b = emptyReplica("00000000-0000-4000-8000-000000000002");
  const none = project([]).state;
  const initial = { ...none, companyMemos: { alpha: "initial" } };
  const start = commitReplica(a, [], none, initial);
  const deleted = commitReplica(start, [start], initial, none);
  const edited = commitReplica(b, [start], initial, { ...initial, companyMemos: { alpha: "offline edit" } });
  const conflict = project([deleted, edited]).conflicts[0];
  assert.deepEqual(project([edited, deleted]).conflicts[0], conflict);
  assert.equal(conflict.versions.length, 2);
  const resolved = resolveReplica(edited, [edited, deleted], conflict, a.actor);
  const result = project([start, deleted, resolved]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.state.companyMemos.alpha, undefined);
  assert.throws(() => resolveReplica(resolved, [resolved, deleted], conflict, b.actor), /冲突/);
});

function pairedVault(Platform, disk, confirm = true) {
  const app = vault("Shared", ["10-A", "20-B"]);
  const { DeviceSync, VaultProfile } = load(component, Platform);
  const prefs = new Map();
  app.secretStorage = { getSecret: k => prefs.get(k), setSecret: (k, v) => prefs.set(k, v) };
  app.vault.adapter = {
    exists: async () => true,
    list: async () => ({ files: [...disk.keys()] }),
    stat: async p => disk.has(p) ? { mtime: 1, size: disk.get(p).length } : null,
    read: async p => disk.get(p),
  };
  const getRoot = app.vault.getAbstractFileByPath;
  app.vault.getAbstractFileByPath = p => disk.has(p) ? new FileEntry(p) : getRoot(p);
  app.vault.create = async (path, data) => { disk.set(path, data); };
  app.vault.modify = async (file, data) => { disk.set(file.path, data); };
  if (confirm) new VaultProfile(app).selectOwner("B");
  const open = () => new DeviceSync(app, new VaultProfile(app));
  return { app, sync: open(), open, data: {
    stageOverrides: {}, pinnedCompanies: [], companyMemos: {}, followUps: {},
  } };
}

test("stage-only peers acknowledge real deliveries without sharing annotations or creating receipt loops", async () => {
  const files = new Map();
  const a = pairedVault(mac, files), b = pairedVault(ios, files), c = pairedVault(win, files);
  const key = "example";
  a.data.stageOverrides[key] = "active";
  a.data.companyMemos[key] = "private notes";
  a.data.pinnedCompanies = [key];
  a.data.followUps[key] = [{ id: "task", project: key, text: "private task", completedAt: 0, due: "" }];
  await a.sync.pair(a.data);
  assert.equal(a.sync.peerCount, 0);
  await assert.rejects(b.sync.pair(b.data, a.sync.code, "all"), /范围/);
  await b.sync.pair(b.data, a.sync.code);
  await c.sync.pair(c.data, a.sync.code);
  const receive = async d => d.sync.refresh(d.data, true);
  await receive(a);
  assert.equal(a.sync.receipts.filter(r => r.received).length, 2);
  assert.equal(b.data.stageOverrides[key], "active");
  assert.deepEqual(b.data.companyMemos, {});
  assert.deepEqual(b.data.pinnedCompanies, []);
  assert.deepEqual(c.data.followUps, {});
  const before = [...files];
  await b.sync.commit(b.data, { ...b.data, companyMemos: { [key]: "local only" }, pinnedCompanies: [key] });
  assert.deepEqual([...files], before);
  b.sync = b.open();
  await b.sync.load(b.data);
  assert.equal(b.data.companyMemos[key], "local only");
  await a.sync.commit(a.data, { ...a.data, stageOverrides: { [key]: "dd" } });
  assert.equal(a.sync.receipts.filter(r => r.received).length, 0);
  await receive(b); await receive(a);
  assert.equal(a.sync.receipts.filter(r => r.received).length, 1);
  await receive(c); await receive(a);
  assert.equal(a.sync.receipts.filter(r => r.received).length, 2);
  assert.equal(c.data.stageOverrides[key], "dd");
  await c.sync.commit(c.data, { ...c.data, stageOverrides: { [key]: "portfolio" } });
  await receive(a); await receive(b); await receive(c);
  assert.equal(a.data.stageOverrides[key], "portfolio");
  assert.equal(b.data.stageOverrides[key], "portfolio");
  assert.equal(b.data.companyMemos[key], "local only");
  assert.equal(a.data.companyMemos[key], "private notes");
  const settled = [...files];
  await receive(a); await receive(b); await receive(c);
  assert.deepEqual([...files], settled);
  assert.equal(files.size, 3);
  for (const [path, data] of files) {
    assert.match(path, /^20-B\/Hub Mobile\/.+\.md$/);
    assert.doesNotMatch(data, /example|private task|local only|portfolio/);
  }
});

test("concurrent moves keep both choices; a selected stage supersedes both versions", async () => {
  const files = new Map();
  const a = pairedVault(mac, files), b = pairedVault(ios, files);
  await a.sync.pair(a.data);
  await b.sync.pair(b.data, a.sync.code);
  await a.sync.refresh(a.data, true);
  await a.sync.commit(a.data, { ...a.data, stageOverrides: { sample: "dd" } });
  await b.sync.commit(b.data, { ...b.data, stageOverrides: { sample: "active" } });
  await a.sync.refresh(a.data, true); await b.sync.refresh(b.data, true);
  const conflict = a.sync.conflicts[0];
  assert.equal(conflict.field, "stage");
  assert.equal(conflict.versions.length, 2);
  assert.deepEqual(b.sync.conflicts, a.sync.conflicts);
  await a.sync.resolve(a.data, conflict, conflict.versions.find(v => v.value === "dd").actor);
  await b.sync.refresh(b.data, true);
  assert.equal(b.sync.conflicts.length, 0);
  assert.equal(b.data.stageOverrides.sample, "dd");
});

function calendarPeer(platform, disk, confirm = true) {
  const api = load(component, platform), { app, sync, data } = pairedVault(platform, disk, confirm);
  const reopen = () => new api.CalendarFeed(app, new api.VaultProfile(app));
  return { api, app, sync, data, reopen, feed: reopen() };
}

function workFeed(at, summary = "投前讨论", key = "Orchid") {
  const one = { id: "example:1", summary, startMs: at + 3600000, endMs: at + 5400000, allDay: false,
    isWorkMeeting: true, isHoliday: false, matchedCompany: key ? { key } : null,
    notes: "private description", location: "private room", meetingUrl: "https://zoom.us/j/789" };
  return { fetchedAt: at, error: null, events: [one, { ...one, id: "personal:2", summary: "private errand", isWorkMeeting: false },
    { ...one, id: "holiday:3", isHoliday: true }, { ...one, id: "daily:4", allDay: true }] };
}

function setupDevice(platform, app = vault("Personal", [])) {
  const api = load(component, platform);
  const profile = new api.VaultProfile(app);
  const feed = new api.CalendarFeed(app, profile);
  const devices = new api.DeviceSync(app, profile);
  const plugin = { app, profile, feed, devices, activity: new api.ProjectActivity(app),
    calendarData: { fetchedAt: 0, error: null, events: [] },
    async refreshCalendar() { this.calendarData = workFeed(Date.now()); } };
  return { ...api, plugin, app, plan: new api.SetupPlan(plugin, () => true) };
}

test("setup is optional and per device: old workspaces, activity, settings and dismissal suppress first-use hints", async () => {
  const { setupInvite, SETUP_KEY, plugin, plan, app } = setupDevice(ios);
  assert.equal(setupInvite(plugin, false), "first");
  assert.equal(setupInvite(plugin, true), "");
  assert.match((await plan.apply({})).message, /未选择/);
  assert.equal(app.loadLocalStorage(SETUP_KEY), null);
  assert.equal(plugin.feed.available, false);
  assert.equal(plugin.devices.enabled, false);
  app.saveLocalStorage(SETUP_KEY, "done");
  assert.equal(setupInvite(plugin, false), "");
  const other = setupDevice(ios);
  assert.equal(setupInvite(other.plugin, false), "first");
  other.app.saveLocalStorage("cdh-deal-hub:workspace:cdh:v1", {});
  assert.equal(setupInvite(other.plugin, false), "");
  const existing = vault("Existing", []);
  existing.saveLocalStorage("cdh-deal-hub:seen-files:v1", {});
  assert.equal(setupInvite(setupDevice(mac, existing).plugin, false), "");
});

test("one Mac apply can grant local reading and confirm a private vault; restart does not silently publish", async () => {
  const { app, plan, plugin, SETUP_KEY } = setupDevice(mac);
  const files = new Map();
  app.vault.adapter = { exists: async () => true, write: async (path, data) => files.set(path, data) };
  const result = await plan.apply({ read: true, personal: true });
  assert.equal(result.reload, true);
  assert.equal(result.warning, false);
  assert.equal(plugin.feed.readsMac, true);
  assert.equal(plugin.profile.personal, false);
  assert.equal(plugin.devices.enabled, false);
  assert.equal(app.loadLocalStorage(SETUP_KEY), "resume");
  const restarted = setupDevice(mac, app);
  assert.equal(restarted.setupInvite(restarted.plugin, true), "resume");
  assert.equal(restarted.plugin.profile.personal, true);
  assert.equal(restarted.plugin.feed.publishing, false);
  assert.equal(files.size, 0);
  const published = await restarted.plan.apply({ publish: true });
  assert.equal(published.warning, false);
  const snapshot = files.get("00-System/DealHub/calendar.json");
  assert.match(snapshot, /投前讨论/);
  assert.doesNotMatch(snapshot, /private description|private errand|private room/);
  assert.equal((await restarted.plan.apply({ publish: true })).warning, true);
  assert.equal(files.get("00-System/DealHub/calendar.json"), snapshot);
});

test("new private Mac can explicitly choose connection, local read and publication together; no permission is inferred", async () => {
  const { app, plugin, plan } = setupDevice(mac);
  const writes = [];
  app.vault.adapter = { exists: async () => true, write: async (path, data) => writes.push({ path, data }) };
  assert.equal((await plan.apply({ personal: true, publish: true })).warning, true);
  assert.equal((await plan.apply({ read: true, publish: true })).warning, true);
  assert.equal(plugin.feed.readsMac, false);
  assert.equal(setupDevice(mac, app).plugin.profile.personal, false);
  const result = await plan.apply({ personal: true, read: true, publish: true });
  assert.equal(result.warning, false);
  assert.equal(result.reload, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, "00-System/DealHub/calendar.json");
  assert.match(writes[0].data, /投前讨论/);
  assert.doesNotMatch(writes[0].data, /private description|private room|private errand/);
  assert.equal(setupDevice(mac, app).plugin.feed.publishing, true);
  assert.equal((await plan.apply({ personal: true, read: true, publish: true })).warning, true);
  assert.equal(writes.length, 1);
  for (const reason of ["identity", "denied", "replicas"]) {
    const t = setupDevice(mac);
    t.app.vault.adapter = app.vault.adapter;
    const store = t.app.saveLocalStorage;
    if (reason === "identity") t.app.saveLocalStorage = (key, value) => {
      if (!key.endsWith(":private-vault")) store(key, value);
    };
    if (reason === "denied") t.plugin.refreshCalendar = async () => { t.plugin.calendarData = { ...workFeed(Date.now()), error: "denied" }; };
    if (reason === "replicas") t.plugin.refreshCalendar = async () => {
      t.plugin.calendarData = workFeed(Date.now());
      store("cdh-deal-hub:replicas-v1", { channel: "existing" });
    };
    assert.equal((await t.plan.apply({ read: true, personal: true, publish: true })).warning, true);
    assert.equal(setupDevice(mac, t.app).plugin.feed.publishing, false);
    assert.equal(writes.length, 1);
  }
});

test("Mac refusal is not success: keep the chosen identity and read consent, never grant publication on failed refresh", async () => {
  const { plugin, app, plan } = setupDevice(mac);
  const refuse = async function () { this.calendarData = { events: [], fetchedAt: Date.now(), error: "denied" }; };
  plugin.refreshCalendar = refuse;
  const result = await plan.apply({ personal: true, read: true });
  assert.equal(result.reload, true);
  assert.equal(result.warning, true);
  assert.match(result.message, /已保存本机读取授权.*未能读取/);
  assert.equal(plugin.feed.readsMac, true);
  const retry = setupDevice(mac, app);
  retry.plugin.refreshCalendar = refuse;
  assert.match((await retry.plan.apply({ publish: true })).message, /未开启日程发布/);
  assert.equal(setupDevice(mac, app).plugin.feed.publishing, false);
});

test("publication requires a fresh source, survives failed writes truthfully and does not hide a failed local save", async () => {
  const { app, VaultProfile } = setupDevice(mac);
  new VaultProfile(app).authorizePrivate();
  const first = setupDevice(mac, app);
  assert.equal((await first.plan.apply({ publish: true })).warning, true);
  assert.equal(first.plugin.feed.readsMac, false);
  app.vault.adapter = { exists: async () => true, write: async () => { throw new Error("private path"); } };
  const failed = await first.plan.apply({ read: true, publish: true });
  assert.equal(failed.warning, true);
  assert.match(failed.message, /已允许发布.*未写入/);
  assert.doesNotMatch(failed.message, /private path/);
  assert.equal(setupDevice(mac, app).plugin.feed.publishing, true);
  const denied = setupDevice(mac);
  denied.app.saveLocalStorage = () => {};
  const unavailable = await denied.plan.apply({ read: true, personal: true });
  assert.equal(unavailable.warning, true);
  assert.equal(unavailable.reload, false);
  assert.equal(denied.plugin.feed.readsMac, false);
  assert.equal(setupDevice(mac, denied.app).plugin.profile.personal, false);
});

test("a team marker arriving while preparing a personal calendar directory prevents a plaintext write", async () => {
  const { app, VaultProfile } = setupDevice(mac);
  new VaultProfile(app).authorizePrivate();
  const { plan } = setupDevice(mac, app);
  const files = new Map();
  app.vault.adapter = {
    exists: async path => {
      if (path === "00-System/DealHub") app.vault.getRoot().children.push(new Folder("06-团队工作首页"));
      return true;
    },
    write: async (path, data) => files.set(path, data),
  };
  const first = plan.apply({ read: true, publish: true });
  assert.equal((await plan.apply({ read: true, publish: true })).warning, true);
  assert.equal((await first).warning, true);
  assert.equal(files.size, 0);
  assert.equal(setupDevice(mac, app).plugin.feed.personal, false);
});

test("a changed vault, closed sheet or intervening consent change blocks further grants during a calendar refresh", async () => {
  for (const reason of ["closed", "changed", "revoked", "superseded"]) {
    const { app, plugin, SetupPlan } = setupDevice(mac);
    let active = true;
    const plan = new SetupPlan(plugin, () => active);
    plugin.refreshCalendar = async () => {
      if (reason === "closed") active = false;
      if (reason === "changed") app.vault.getRoot().children.push(new Folder("06-团队工作首页"));
      if (reason === "revoked") await setupDevice(mac, app).plugin.feed.setLocalSource(false, plugin.calendarData);
      if (reason === "superseded") plugin.feed = setupDevice(mac, app).plugin.feed;
      plugin.calendarData = workFeed(Date.now());
    };
    assert.equal((await plan.apply({ read: true, personal: true })).warning, true);
    assert.equal(app.loadLocalStorage("cdh-deal-hub:private-vault"), null);
    assert.equal(setupDevice(mac, app).plugin.feed.publishing, false);
  }
  const { app, plan } = setupDevice(mac);
  app.vault.getRoot().children.push(new Folder("06-团队工作首页"));
  assert.equal((await plan.apply({ personal: true, read: true })).warning, true);
  assert.equal(app.loadLocalStorage("cdh-deal-hub:calendar-permissions"), null);
});

test("Windows and iPad cannot grant Mac access; a team identity requires a live explicit selection and fresh bind", async () => {
  for (const platform of [win, ios, { ...ios, isTablet: true }]) {
    const disk = new Map();
    const { app, sync, data } = pairedVault(platform, disk, false);
    const { plan, plugin } = setupDevice(platform, app);
    assert.equal(plan.confirmed, false);
    assert.equal((await plan.apply({ read: true, owner: "A" })).warning, true);
    assert.equal((await plan.apply({ personal: true })).warning, true);
    assert.equal((await plan.apply({ owner: "missing" })).warning, true);
    assert.equal(app.loadLocalStorage("cdh-deal-hub:my-folder"), null);
    await assert.rejects(sync.pair(data), /确认自己的成员目录/);
    assert.equal((await plan.apply({ owner: "A" })).reload, true);
    assert.equal(plugin.profile.preferredOwner, "");
    assert.equal(plugin.feed.channel.supported, false);
    const resumed = setupDevice(platform, app);
    assert.equal(resumed.plugin.profile.ownerRoot, "10-A");
    assert.equal(resumed.plugin.feed.channel.supported, true);
    assert.equal(resumed.plugin.feed.available, false);
    assert.equal(resumed.plugin.devices.enabled, false);
    assert.equal(disk.size, 0);
  }
  const old = setupDevice(win, vault("Shared", ["10-A", "20-B", "30-C"]));
  old.app.vault.getRoot().children[0] = new Folder("40-A");
  assert.equal((await old.plan.apply({ owner: "A" })).warning, true);
  assert.equal(old.app.loadLocalStorage("cdh-deal-hub:my-folder"), null);
});

test("a stage device cannot silently create a replacement key, widen scope, or commit an in-flight pairing after ownership changes", async () => {
  const files = new Map();
  const a = pairedVault(mac, files), b = pairedVault(ios, files);
  await a.sync.pair(a.data);
  const before = a.sync.code;
  await assert.rejects(a.open().pair(a.data), /已有配对记录/);
  const current = setupDevice(mac, a.app);
  await current.plugin.devices.load(a.data);
  for (const choice of [{ owner: "A" }, { personal: true }, { read: true, publish: true }]) {
    assert.equal((await new current.SetupPlan(current.plugin, () => true).apply(choice)).warning, true);
  }
  assert.equal(current.plugin.devices.stageOnly, true);
  assert.equal(a.sync.code, before);
  const read = b.app.vault.adapter.read;
  b.app.vault.adapter.read = async path => {
    b.app.saveLocalStorage("cdh-deal-hub:my-folder", "A");
    return read(path);
  };
  await assert.rejects(b.sync.pair(b.data, before), /成员目录/);
  assert.equal(b.sync.enabled, false);
  assert.equal(b.sync.code, "");
  assert.equal(files.size, 1);
});

test("an unconfirmed folder, missing consent or a board code cannot authorize the calendar", async () => {
  const disk = new Map(), at = Date.now();
  const noOwner = calendarPeer(mac, disk, false), sender = calendarPeer(mac, disk), receiver = calendarPeer(ios, disk);
  await assert.rejects(() => sender.feed.enableChannel(workFeed(at)), /本机日程/);
  await noOwner.feed.setLocalSource(true, workFeed(at));
  await assert.rejects(() => noOwner.feed.enableChannel(workFeed(at)), /成员目录/);
  assert.equal(disk.size, 0);
  await sender.sync.pair(sender.data);
  await assert.rejects(() => receiver.feed.channel.connect(sender.sync.code), /日程配对码/);
  assert.equal(receiver.feed.available, false);
  await sender.feed.setLocalSource(true, workFeed(at));
  assert.equal(sender.feed.readsMac, true);
  assert.equal(sender.feed.publishing, false);
  assert.equal(sender.sync.stageOnly, true);
  const before = [...disk];
  await sender.feed.publish(workFeed(at));
  assert.deepEqual([...disk], before);
  const personal = vault("Personal", []);
  new sender.api.VaultProfile(personal).authorizePrivate();
  assert.equal(new sender.api.CalendarFeed(personal, new sender.api.VaultProfile(personal)).channel.supported, false);
});

test("private work meetings reach three independently authorized platforms without writing plaintext or changing the stage pairing", async () => {
  const disk = new Map(), m = calendarPeer(mac, disk), at = Date.now() - 60000;
  const users = [ios, { ...ios, isTablet: true }, win].map(platform => calendarPeer(platform, disk));
  const engine = { getCompany: key => ({ key }) };
  await m.sync.pair(m.data);
  const board = [...disk], before = m.sync.code, feed = m.feed, first = workFeed(at);
  await feed.setLocalSource(true, first);
  await feed.enableChannel(first);
  assert.equal(feed.publishing, true);
  const code = feed.channel.code;
  assert.ok(code.startsWith("cal1.") && before !== code);
  const files = () => [...disk].filter(([p]) => p.includes("/cal1-"));
  const path = files()[0][0], encrypted = disk.get(path);
  assert.equal(feed.channel.owns(path), true);
  assert.equal(feed.channel.receipts.length, 0);
  for (const reader of users) {
    assert.equal(reader.feed.available, false);
    await reader.feed.channel.connect(code);
    const got = await reader.reopen().read(engine, false);
    assert.equal(got.error, null);
    assert.deepEqual(got.events.map(e => e.summary), ["投前讨论"]);
    assert.equal(got.events[0].matchedCompany.key, "Orchid");
    assert.equal(got.events[0].location + got.events[0].notes + got.events[0].calendarName, "");
    assert.equal(got.events[0].meetingUrl, first.events[0].meetingUrl);
    assert.equal(reader.feed.readsMac || reader.feed.publishing, false);
  }
  assert.equal(files().length, 4);
  for (const [p, text] of files()) {
    assert.equal(m.api.shouldIgnorePath(p), true);
    assert.equal(text.startsWith("cal1."), true);
    assert.equal(/Orchid|投前讨论|private|zoom\.us/.test(text) || text.includes(code), false);
  }
  await feed.channel.readReceipts();
  assert.deepEqual(feed.channel.receipts.filter(r => r.received).map(r => r.platform).sort(), ["Windows", "iPad", "iPhone"]);
  const synced = files();
  await feed.publish(first);
  for (const r of users) await r.feed.read(engine, false);
  assert.deepEqual(files(), synced);
  const changed = workFeed(at + 1000, "尽调讨论");
  await feed.publish(changed);
  assert.equal(feed.channel.receipts.filter(r => r.received).length, 0);
  const second = disk.get(path);
  assert.equal(second.length, encrypted.length);
  assert.equal(users[0].feed.channel.listens(path), true);
  const got = await users[0].feed.read(engine, false);
  assert.equal(got.events[0].summary, "尽调讨论");
  await feed.channel.readReceipts();
  assert.deepEqual(feed.channel.receipts.filter(r => r.received).map(r => r.platform), ["iPhone"]);
  disk.set(path, encrypted);
  assert.equal((await users[0].feed.read(engine, true)).events[0].summary, "尽调讨论");
  assert.match(users[0].feed.describe(got.fetchedAt), /快照/);
  assert.equal((await users[0].reopen().read(engine, true)).events.length, 0);
  disk.set(path, second);
  await users[1].feed.channel.disconnect();
  assert.equal(users[1].feed.available, false);
  assert.equal(users[1].feed.relink(engine), null);
  await users[1].feed.channel.connect(code);
  assert.equal(files().length, 4);
  await feed.setLocalSource(false, changed);
  assert.equal(feed.publishing || feed.readsMac, false);
  for (const r of users) {
    assert.equal((await r.feed.read(engine, true)).events.length, 0);
    assert.equal(r.feed.available, false);
    assert.equal(r.feed.relink(engine), null);
    await assert.rejects(() => r.reopen().channel.connect(code));
  }
  assert.ok(m.sync.code === before && m.sync.stageOnly);
  for (const [key, value] of board) assert.ok(disk.get(key) === value);
});

test("invalid or moved snapshots fail closed, receipts retry, and a failed stop stays blocked after reload", async () => {
  const disk = new Map(), m = calendarPeer(mac, disk), reader = calendarPeer(win, disk), data = workFeed(Date.now() - 8000);
  const engine = { getCompany: () => undefined };
  await m.feed.setLocalSource(true, data);
  await m.feed.enableChannel(data);
  const code = m.feed.channel.code, [path, wire] = [...disk][0];
  const other = calendarPeer(mac, new Map());
  await other.feed.setLocalSource(true, data);
  await other.feed.enableChannel(data);
  const mismatch = code.split(".").slice(0, 2).join(".") + "." + other.feed.channel.code.split(".")[2];
  await assert.rejects(() => reader.feed.channel.connect(mismatch));
  disk.set(path, JSON.stringify(data));
  await assert.rejects(() => reader.feed.channel.connect(code));
  disk.set(path, wire.slice(0, -16));
  await assert.rejects(() => reader.feed.channel.connect(code));
  disk.set(path, "x".repeat(2000001));
  await assert.rejects(() => reader.feed.channel.connect(code));
  assert.equal(reader.feed.available, false);
  disk.set(path, wire);
  const write = reader.app.vault.create;
  reader.app.vault.create = async () => { throw new Error("offline"); };
  await reader.feed.channel.connect(code);
  assert.match(reader.feed.channel.error, /回执/);
  reader.app.vault.create = write;
  await reader.feed.read(engine, true);
  await m.feed.channel.readReceipts();
  assert.equal(m.feed.channel.receipts[0].received, true);
  const modify = m.app.vault.modify;
  m.app.vault.modify = async () => { throw new Error("offline"); };
  await assert.rejects(() => m.feed.channel.disconnect());
  const retry = m.reopen();
  assert.equal(retry.publishing, false);
  assert.equal(retry.channel.code, "");
  await retry.publish(workFeed(data.fetchedAt + 1, "撤回中"));
  assert.ok(disk.get(path) === wire);
  m.app.vault.modify = modify;
  await retry.channel.disconnect();
  assert.equal((await reader.feed.read(engine, true)).events.length, 0);
  await retry.enableChannel(data);
  assert.ok(retry.channel.code !== code);
  await assert.rejects(() => reader.reopen().channel.connect(code));
  await reader.feed.channel.connect(retry.channel.code);
  reader.app.vault.getName = () => "Different";
  assert.equal(reader.feed.available, false);
  assert.equal((await reader.feed.read(engine, true)).events.length, 0);
});

test("calendar identity follows a moved occurrence but never merges recurring slots or falls back to a title", async () => {
  const api = load(component, mac), { macEventIdentity: identity } = api;
  const row = { event_id: 10, calendar_id: 4, occurrence: 820000000, uuid: "private-source-uid", has_recurrences: 0 };
  const a = await identity(row), moved = await identity({ ...row, occurrence: row.occurrence + 7200 });
  assert.equal(a.id, moved.id);
  assert.notEqual(a.legacyId, moved.legacyId);
  assert.notEqual(a.id, (await identity({ ...row, calendar_id: 9 })).id);
  const recurring = { ...row, has_recurrences: 1 }, slot = await identity(recurring);
  const next = await identity({ ...recurring, occurrence: row.occurrence + 604800 });
  const exception = await identity({ ...row, event_id: 11, occurrence: row.occurrence + 3600,
    uuid: "replacement", parent_uuid: row.uuid, orig_item_id: row.event_id, orig_date: row.occurrence });
  assert.ok(slot.seriesId && slot.seriesId === next.seriesId && slot.id !== next.id);
  assert.equal(exception.id, slot.id);
  assert.deepEqual(await identity({ event_id: 10, occurrence: 111 }), { id: "10:111" });
  const at = Date.now(), event = workFeed(at).events[0];
  const raw = api.encodeCalendar({ error: null, fetchedAt: at, events: [{ ...event, ...exception }, { ...event, ...next }, { ...event, archived: true }] });
  assert.doesNotMatch(raw, /private-source-uid|replacement|seriesId|legacyId|archived/);
  assert.ok(JSON.parse(raw).events.every(e => e.id.length <= 96 && /^[\w.:-]+$/.test(e.id)));
  const decoded = api.decodeCalendar(raw, { getCompany: () => undefined }, at);
  assert.deepEqual(decoded.events.map(e => [e.id, e.seriesId, e.legacyId]), [exception, next].map(e => [e.id, e.seriesId, e.legacyId]));
  assert.throws(() => api.encodeCalendar({ error: null, fetchedAt: at, events: [{ ...event, ...slot }, { ...event, ...exception }] }));
});

test("aliases are normalized, ambiguous hits never choose by vault order, and receivers can match untagged meetings", () => {
  const api = load(component, ios), match = api.matchCompanyFromTitle;
  const a = { key: "a", name: "Orchid Micro", aliases: ["ＯＲＣ", "AI", "同名集团"] };
  const b = { key: "b", name: "Orchid Devices", aliases: ["同名集团"] };
  assert.equal(match("ORC 交流", [b, a]), a);
  assert.equal(match("ORCHID—Micro 会议", [b, a]), a);
  for (const term of ["同名集团 访谈", "TORCH 交流", "AI 访谈"]) assert.equal(match(term, [a, b]), null);
  const at = Date.now(), e = workFeed(at, "同名集团 访谈", null).events[0];
  const raw = api.encodeCalendar({ fetchedAt: at, error: null, events: [e] });
  const engine = { getCompany: key => key === a.key ? a : undefined, getAllCompanies: () => [a] };
  assert.equal(api.decodeCalendar(raw, engine, at).events[0].matchedCompany.key, "a");
  assert.ok(api.relinkMacEvents([e], engine, new Set([b.key])));
  assert.equal(e.matchedCompany, a);
});

test("series assignments respect individual overrides, reset to original evidence and retain only explicitly linked history", () => {
  const { app, api } = notebook({ team: false });
  const a = { key: "a", name: "Alpha" }, b = { key: "b", name: "Beta" };
  const engine = { getCompany: key => ({ a, b })[key], getNote: () => undefined, getAllNotes: () => [] };
  const startMs = new Date(2021, 1, 19, 9).getTime();
  const event = id => ({ id, seriesId: "group", dateStr: "2021-02-19", summary: "confidential invite", startMs,
    endMs: startMs + 1800000, isPast: true, matchedCompany: a, isWorkMeeting: true, location: "private room", meetingUrl: "https://example.org/private" });
  const one = event("one"), two = event("two"), three = { ...event("three"), seriesId: undefined };
  const list = [one, two, three], archive = new api.MeetingArchive(app);
  archive.apply(list, engine);
  archive.assign(one, "b", "series", engine);
  archive.apply(list, engine);
  assert.deepEqual(list.map(e => e.matchedCompany.key), ["b", "b", "a"]);
  archive.assign(two, "a", "once", engine);
  archive.apply(list, engine);
  assert.deepEqual(list.map(e => e.matchedCompany.key), ["b", "a", "a"]);
  archive.assign(two, undefined, "once", engine);
  archive.apply(list, engine);
  assert.equal(two.matchedCompany.key, "b");
  archive.assign(one, undefined, "series", engine);
  archive.apply(list, engine);
  assert.equal(two.matchedCompany.key, "a");
  assert.throws(() => archive.assign(three, "b", "series", engine), /系列/);
  archive.remember(three, "a");
  const moved = { ...three, startMs: startMs + 3600000, endMs: startMs + 5400000 };
  archive.apply([moved], engine);
  const restored = new api.MeetingArchive(app);
  const event3 = restored.resolve(three.id, [], engine);
  assert.ok(event3.archived && event3.startMs === moved.startMs);
  assert.equal(event3.meetingUrl + event3.notes + event3.location, "");
  assert.doesNotMatch(JSON.stringify(event3), /confidential invite|private room|example.org/);
  assert.equal(restored.forProject("a", [moved], engine).filter(e => e.id === three.id).length, 1);
  assert.equal(restored.forProject("a", [], engine).find(e => e.id === three.id).archived, true);
});

test("notes bind before indexing; later project correction, duplicate claims, deletion and legacy paths stay safe", () => {
  const { api, app, entries, add } = notebook({ team: false });
  const path = "项目/纪要.md", prior = "项目/既有纪要.md";
  const docs = new Map([[prior, { path: prior, companyKey: "a", title: "旧资料" }]]);
  add(prior); add(path);
  const engine = { getCompany: key => ({ key, name: key }), getNote: path => docs.get(path), getAllNotes: () => [...docs.values()] };
  app.saveLocalStorage("cdh-deal-hub:meeting-links:v1", { "10:123": { day: "2021-04-01", path: prior } });
  const archive = new api.MeetingArchive(app);
  const event = { id: "one", legacyId: "10:123", startMs: 1617253200000, endMs: 1617256800000, dateStr: "2021-04-01", isPast: true, isWorkMeeting: true, matchedCompany: { key: "b" } };
  const other = { ...event, id: "two", legacyId: undefined, isPast: false };
  archive.apply([event, other], engine);
  assert.equal(event.review.path, prior);
  assert.equal(event.matchedCompany.key, "a");
  assert.equal(archive.resolve("10:123", [event], engine), event);
  assert.throws(() => archive.assign(event, "b", "once", engine), /解除/);
  assert.throws(() => archive.attachCreated(other, "b", prior), /变化/);
  archive.attachCreated(other, "b", path);
  archive.apply([other], engine);
  assert.equal(other.review.state, "linked");
  assert.equal(archive.idForPath(path), "two");
  assert.throws(() => archive.attachCreated(other, "b", prior), /变化/);
  const renamed = "项目/复盘.md";
  archive.movePath(path, renamed);
  docs.set(renamed, { path: renamed, title: "复盘", companyKey: "b" });
  archive.apply([other], engine);
  assert.equal(other.review.path, renamed);
  archive.movePath(renamed);
  archive.apply([other], engine);
  assert.equal(other.review, null);
  assert.equal(archive.idForPath(renamed), undefined);
  assert.ok(entries.has(path));
  assert.equal(archive.idForPath(prior), "one");
});

test("a timed action occupies only its chosen date and never enters the shared action, calendar or another mode", () => {
  const { api, app } = notebook({ team: false });
  const plan = new api.DayPlan(app, "general"), day = "2026-12-29";
  const at = time => new Date(`${day}T${time}:00`).getTime();
  const a = { key: "p", action: { id: "t", project: "p", text: "next", due: day, completedAt: 0 } };
  const b = { key: "p", action: { ...a.action, id: "date-only" } };
  plan.setState("p", "t", "decision", "event1");
  plan.setTime("p", "t", day, "09:45");
  plan.setState("p", "t", "waiting");
  assert.equal(plan.meeting("p", "t"), "event1");
  assert.equal(plan.time("p", a.action), "09:45");
  assert.equal(new api.DayPlan(app, "cdh").time("p", a.action), "");
  assert.equal(plan.time("p", { ...a.action, due: "2026-12-30" }), "");
  assert.throws(() => plan.setTime("p", "t", day, "24:10"));
  const slots = [{ startMs: at("10:00"), endMs: at("11:00") }, { startMs: at("11:00"), endMs: at("11:30") },
    { startMs: at("00:00") - 30 * 60000, endMs: at("00:00") }];
  const q = api.daySchedule(day, slots, [a, b], plan, at("09:01"));
  assert.deepEqual(q.lines.map(e => [e.start, e.conflict]), [[at("09:45"), true], [at("10:00"), true], [at("11:00"), false]]);
  assert.deepEqual(q.free, [{ start: "09:15", end: "09:45" }, { start: "11:30", end: "18:00" }]);
  assert.equal(q.untimed[0], b);
  assert.equal(api.daySchedule(day, [{ allDay: true, startMs: at("00:00"), endMs: at("23:59") }], [], plan, at("08:00")).free.length, 0);
  assert.equal(api.daySchedule(day, slots, [], plan, at("18:00")).free.length, 0);
  assert.equal(a.action.time, undefined);
  plan.reconcile(day, { p: [{ ...a.action, due: "" }] });
  assert.equal(plan.time("p", a.action), "");
  assert.equal(plan.state("p", "t"), "waiting");
});

test("pre-upgrade minute links stay navigable after the calendar window without inventing a clock time", () => {
  const { api, app } = notebook({ team: false });
  const path = "纪要/周会.md";
  app.saveLocalStorage("cdh-deal-hub:meeting-links:v1", { "past:1": { day: "2020-02-29", path } });
  const archive = new api.MeetingArchive(app);
  const engine = { getCompany: key => ({ key }), getNote: () => ({ path, companyKey: "p", title: "周会纪要" }) };
  const historic = archive.resolve(archive.idForPath(path), [], engine);
  assert.deepEqual([historic.dateStr, historic.startTime, historic.endTime, historic.meetingUrl], ["2020-02-29", "", "", ""]);
  assert.equal(archive.forProject("p", [], engine)[0].review.path, path);
  archive.movePath(path);
  assert.equal(archive.resolve("past:1", [], engine), undefined);
});

test("priorities keep their own order, expire at midnight and carry only by choice across a year boundary", () => {
  const { api, app } = notebook({ team: false });
  const plan = new api.WorkspaceMemory(app, "general").plan;
  const first = { key: "a", id: "same" }, project = { key: "a" }, other = { key: "b", id: "same" };
  const dec = "2026-12-31", jan = "2027-01-01";
  plan.toggle(dec, first);
  plan.toggle(dec, project);
  plan.toggle(dec, other);
  plan.move(dec, other, -1);
  plan.move(dec, first, -1);
  assert.throws(() => plan.toggle(dec, { key: "fourth" }), /3/);
  const restored = new api.WorkspaceMemory(app, "general").plan;
  assert.deepEqual(restored.focus(dec), [first, other, project]);
  assert.deepEqual(restored.focus(jan), []);
  assert.deepEqual(restored.yesterday(jan), [first, other, project]);
  restored.toggle(jan, other);
  assert.deepEqual(restored.yesterday(jan), [first, project]);
  assert.deepEqual(new api.WorkspaceMemory(app, "cdh").plan.focus(jan), []);
  restored.toggle("2027-01-02", project);
  assert.deepEqual(restored.focus(dec), []);
  assert.deepEqual(restored.yesterday("2027-01-02"), [other]);
});

test("local task marks survive deferral and reopening; completion and deletion free exactly their own priority slots", () => {
  const { api, app } = notebook({ team: true });
  const plan = new api.DayPlan(app, "cdh"), day = "2026-12-27", now = new Date(2026, 11, 27, 12);
  const make = project => api.editActions([], project, { kind: "save", text: "private promise", due: "" }, now, "shared-id");
  const all = { a: make("project alpha"), b: make("project beta") };
  plan.setState("a", "shared-id", "waiting", "event:2");
  plan.setState("b", "shared-id", "decision");
  for (const key of ["a", "b"]) plan.toggle(day, { key, id: "shared-id" });
  plan.toggle(day, { key: "a" });
  const edit = kind => { all.a = api.editActions(all.a, "project alpha", { kind, previous: all.a[0] }, now); plan.reconcile(day, all); };
  edit("later");
  assert.equal(all.a[0].due, "2026-12-28");
  assert.equal(plan.state("a", "shared-id"), "waiting");
  assert.equal(plan.state("b", "shared-id"), "decision");
  assert.equal(plan.meeting("b", "shared-id"), undefined);
  edit("toggle");
  assert.deepEqual(plan.focus(day), [{ key: "b", id: "shared-id" }, { key: "a" }]);
  edit("toggle");
  assert.equal(plan.state("a", "shared-id"), "waiting");
  plan.setState("a", "shared-id", "doing");
  assert.equal(new api.DayPlan(app, "cdh").meeting("a", "shared-id"), "event:2");
  assert.deepEqual(Object.keys(all.a[0]).sort(), ["completedAt", "due", "id", "project", "source", "text"]);
  assert.equal(JSON.stringify(app.loadLocalStorage("cdh-deal-hub:day-plan:cdh:v1")).includes("private promise"), false);
  edit("remove");
  assert.equal(plan.meeting("a", "shared-id"), undefined);
  plan.remove("b", "shared-id");
  assert.deepEqual(plan.focus(day), [{ key: "a" }]);
  assert.equal(plan.state("b", "shared-id"), "doing");
});

test("an unavailable device store must not silently change a priority or its action label", () => {
  const { api, app } = notebook({ team: false });
  const day = "2026-12-27", ref = { key: "one", id: "today" };
  const plan = new api.DayPlan(app, "general");
  plan.toggle(day, ref);
  plan.setState(ref.key, ref.id, "waiting");
  app.saveLocalStorage = () => {};
  assert.throws(() => plan.toggle(day, ref), /保存/);
  assert.throws(() => plan.setState(ref.key, ref.id, "decision"), /保存/);
  assert.deepEqual(plan.focus(day), [ref]);
  assert.equal(plan.state(ref.key, ref.id), "waiting");
  app.loadLocalStorage = () => ({ days: { bad: [ref] }, marks: {} });
  assert.throws(() => new api.DayPlan(app, "general").toggle(day, ref), /读取/);
});

test("Today folds signals by exact project and occurrence while retaining all due work, hidden-module fallbacks and unread receipts", () => {
  const { api, app } = notebook({ team: false });
  const work = new api.WorkspaceMemory(app, "general"), day = "2026-12-27";
  const item = (id, due = day) => ({ id, text: "相同的行动", due, completedAt: 0 });
  const followUps = { a: [item("one"), item("two"), item("three", "2026-12-23")], b: [item("one"), item("future", "2027-01-10")], c: [item("todo", "")] };
  const changes = new Map([["a", [{ path: "A" }, { path: "B" }]], ["b", [{ path: "C" }]], ["else", [{ path: "D" }]]]);
  const plugin = { work, settings: { followUps }, engine: { getCompany: key => ({ key }) }, activity: { changes } };
  const meeting = (key, id, state = "pending") => ({ id, summary: "同名周会", matchedCompany: key ? { key } : null, review: { state } });
  const events = [meeting("a", "first"), meeting("a", "second", "candidate"), meeting("a", "first"), meeting("b", "rail"),
    meeting("b", "linked", "linked"), meeting("c", "other"), meeting(null, "unknown1"), meeting(null, "unknown2")];
  const collect = () => api.todayQueue(plugin, day, events, new Set(["rail"]));
  work.plan.toggle(day, { key: "a", id: "one" });
  work.plan.toggle(day, { key: "c" });
  work.plan.setState("a", "one", "decision");
  work.plan.setState("c", "todo", "waiting");
  const q = collect();
  assert.deepEqual(q.focus.map(g => [g.key, g.actions.map(a => a.id)]), [["a", ["one"]], ["c", []]]);
  assert.deepEqual(q.due.map(g => [g.key, g.actions.map(a => a.id)]), [["a", ["three", "two"]], ["b", ["one"]]]);
  assert.deepEqual([q.remaining, q.dueCount, q.late, q.waiting, q.decision], [3, 4, 1, 1, 1]);
  assert.deepEqual(q.due[0].meetings.map(e => e.id), ["first", "second"]);
  assert.deepEqual(q.focus[1].meetings.map(e => e.id), ["other"]);
  assert.deepEqual(q.meetings.map(g => g.meetings[0].id), ["unknown1", "unknown2"]);
  assert.deepEqual(q.folded, new Set(["a", "b"]));
  assert.equal(q.focus[0].updates, 0);
  assert.equal(q.due[0].updates, 2);
  work.today.hidden.push("due");
  const fallback = collect();
  assert.equal(fallback.focus.length + fallback.due.length, 0);
  assert.deepEqual(fallback.meetings.flatMap(g => g.meetings.map(e => e.id)), ["first", "second", "other", "unknown1", "unknown2"]);
  assert.deepEqual(fallback.folded, new Set(["a"]));
  work.today.hidden.push("meetings");
  assert.equal(collect().folded.size, 0);
  work.today.hidden = ["feed"];
  assert.equal(collect().due[0].updates, 0);
  followUps.a[0].completedAt = 123;
  delete followUps.b;
  assert.deepEqual(collect().focus.map(g => g.key), ["c"]);
  assert.deepEqual([...changes.values()].map(group => group.length), [2, 1, 1]);
});

test("briefs use an explicit occurrence before a confirmed source and never infer a task by meeting title or a reused path", () => {
  const { api, app, project } = notebook({ team: false });
  const p = project("小川", ["资料/会议.md"]), work = new api.WorkspaceMemory(app, "general");
  const note = p.notes[0], source = { label: note.title, mtime: note.mtime, path: note.path };
  const task = { id: "one", text: "周会", due: "", completedAt: 0, source };
  const meeting = (id, path, state = "linked") => ({ id, summary: "周会", review: { state, path } });
  const plugin = { work, engine: { getNote: path => ({ ...note, path }) } };
  const matches = event => api.isMeetingAction(plugin, event, p.key, task);
  assert.equal(matches(meeting("first", source.path, "candidate")), false);
  assert.equal(matches(meeting("first", source.path)), true);
  assert.equal(api.isMeetingAction(plugin, meeting("first", source.path), "other", task), false);
  work.locations.track(p.key, task.id, source);
  work.locations.movePath(source.path, "资料/新名.md");
  assert.equal(matches(meeting("first", source.path)), false);
  assert.equal(matches(meeting("first", "资料/新名.md")), true);
  work.locations.movePath("资料/新名.md");
  assert.equal(matches(meeting("first", source.path)), false);
  work.plan.setState(p.key, task.id, "waiting", "second");
  assert.equal(matches(meeting("second", undefined, "pending")), true);
  assert.equal(matches(meeting("first", source.path)), false);
});

test("today promotes live work meetings over all-day, ended and later events", () => {
  const { focusMeeting, weekStart } = load(component, ios);
  const now = new Date(2026, 11, 27, 17).getTime();
  const live = { startMs: now - 1, endMs: now + 1, isWorkMeeting: true };
  const next = { ...live, startMs: now + 3600000, endMs: now + 7200000 };
  const skip = [{ ...live, allDay: true }, { ...live, endMs: now }, { ...live, isHoliday: true },
    { ...live, isWorkMeeting: false }, { ...next, startMs: next.startMs + 1 }];
  assert.equal(focusMeeting(skip, now), undefined);
  assert.equal(focusMeeting([...skip, next, live], now), live);
  assert.equal(focusMeeting([live, next], now + 1), next);
  assert.equal(weekStart(new Date(now)), new Date(2026, 11, 21).getTime());
  assert.equal(weekStart(new Date(2027, 0, 1)), new Date(2026, 11, 28).getTime());
});

test("follow-up cycle respects DD, active, portfolio, received moves, future meetings and assigned dates", () => {
  const { quietProjects, projectRadar } = load(component, ios);
  const day = 86400000, now = new Date(2026, 11, 27).getTime();
  const project = { key: "x", latestDateMs: now - 9 * day };
  const p = { getVaultMode: () => "cdh", getEffectiveStage: () => "dd", work: { state: { stages: [] } },
    engine: { getAllCompanies: () => [project] }, activity: { changes: new Map() }, profile: { owner: "me" },
    settings: { followUps: {}, pinnedCompanies: [], stageOverrides: {} }, calendarData: { events: [] } };
  const quiet = quietProjects(p, now);
  assert.equal(quiet(project, "dd"), true);
  assert.equal(quiet(project, "active"), false);
  assert.equal(quiet({ ...project, latestDateMs: now - 16 * day }, "active"), true);
  assert.equal(quiet({ ...project, latestDateMs: now - 29 * day }, "portfolio"), false);
  project.latestDateMs = now - 31 * day;
  assert.equal(quiet(project, "portfolio"), true);
  assert.equal(quiet(project, "dropped"), false);
  p.settings.followUps.x = [{ completedAt: now - day }];
  assert.equal(quiet(project, "dd"), false);
  p.settings.followUps.x = [{ completedAt: 0, due: "2026-12-29" }];
  assert.equal(quiet(project, "active"), false);
  p.settings.followUps.x = [];
  p.calendarData.events.push({ matchedCompany: project, endMs: now + 1 });
  assert.equal(quietProjects(p, now)(project, "dd"), false);
  p.calendarData.events.length = 0;
  p.work.state.stages.push({ key: "x", at: now - day, received: true });
  assert.equal(projectRadar(p, now, 3).waiting, 0);
  p.activity.changes.set("x", [{ mtime: now, added: true, member: "me" }]);
  assert.match(projectRadar(p, now, 3).leads[0].reason, /新增 1 篇笔记/);
});

test("return to file reveals the same pinned tab and never replaces a navigated tab or a different file at the same path", async () => {
  const { MobileHome } = load(component, ios);
  const { app, add, entries } = notebook({ team: false });
  const file = add("笔记/现场.md", "正文"), other = add("笔记/其他.md", "另一篇");
  const reader = { path: file.path, offset: 827, getViewState() { return { type: "markdown", state: { file: this.path }, pinned: true }; },
    view: { getViewType: () => "markdown" } };
  const hub = {}, opened = [];
  const w = app.workspace = { activeLeaf: reader, getLeavesOfType: type => type === "markdown" ? [reader] : [hub],
    revealLeaf: async leaf => { w.activeLeaf = leaf; } };
  const plugin = { app, work: { state: {} }, isSyncFile: p => p.startsWith("00-System/"),
    activateHubView: async () => { w.activeLeaf = hub; },
    openMobileNote: async (f, fresh) => opened.push([f, fresh]) };
  const original = globalThis.window;
  globalThis.window = { requestAnimationFrame: f => setTimeout(f, 0), cancelAnimationFrame: clearTimeout };
  const home = new MobileHome(plugin);
  try {
    await home.back();
    assert.equal(home.previousFile, file);
    await home.resumeFile();
    assert.equal(w.activeLeaf, reader);
    assert.equal(w.activeLeaf.offset, 827);
    assert.deepEqual(opened, []);
    await home.back();
    reader.path = other.path;
    await Promise.all([home.resumeFile(), home.resumeFile()]);
    assert.deepEqual(opened, [[file, true]]);
    assert.equal(reader.path, other.path);
    entries.set(file.path, new FileEntry(file.path));
    assert.equal(home.previousFile, undefined);
    await home.resumeFile();
    assert.equal(opened.length, 1);
  } finally {
    home.dispose();
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});

test("project switcher skips stale, duplicate and current entries and ranks exact names and aliases above partial matches", () => {
  const { projectChoices } = load(component, win);
  const company = (key, name, aliases = []) => ({ key, name, aliases, sector: "制造", subsector: "光学" });
  const current = company("current", "当前"), last = company("last", "昨晚项目"), pin = company("pin", "常用项目");
  const partial = Array.from({ length: 20 }, (_, i) => company(`camera-${i}`, `Camera ${i}`));
  const alias = company("lens", "镜片", ["CAMERA"]), exact = company("original", "Camera");
  const all = [current, ...partial, last, pin, alias, exact];
  const plugin = {
    work: { state: { recent: ["current", "removed", "last"].map(id => ({ kind: "project", id })) } },
    settings: { pinnedCompanies: ["last", "pin", "removed"] },
    engine: { getCompany: id => all.find(p => p.key === id), getAllCompanies: () => all },
  };
  const names = q => projectChoices(plugin, current.key, q).map(item => item.company.key);
  const recent = names("");
  assert.deepEqual(recent.slice(0, 2), ["last", "pin"]);
  assert.equal(new Set(recent).size, recent.length);
  assert.ok(!recent.includes("removed") && !recent.includes("current"));
  assert.deepEqual(names("ＣＡＭＥＲＡ").slice(0, 3), ["original", "lens", "camera-0"]);
  assert.deepEqual(names("光学 昨晚"), ["last"]);
  assert.deepEqual(names("当前"), []);
  assert.deepEqual(names("没有结果"), []);
});

test('passage locators survive prefix edits and mixed line endings without storing Markdown', () => {
  const { api } = notebook({team:false});
  const heading = '# Sample heading\r\n';
  const text = '𠮷甲\r\n下一行';
  const original = heading + '  ' + text + '\t\r\n尾注';
  const saved = JSON.stringify(api.capturePassage(original, heading.length, original.indexOf('尾注')));
  assert.doesNotMatch(saved, /Sample|𠮷|下一行|尾注/);
  const passage = JSON.parse(saved);
  assert.ok(api.isPassage(passage));
  for (const current of [original, '新段落𠮷\r\n另一段\n' + text.replace('\r\n', '\n'), text + '\n尾注']) {
    const range = api.resolvePassage(current, passage);
    assert.equal(range.from, current.indexOf('𠮷甲'));
    assert.equal(range.to, current.indexOf('下一行') + 3);
  }
});

test('passages fail closed on duplicate, overlapping, edited or missing text and corrupt storage', () => {
  const { api } = notebook({team:false});
  const raw = '甲:核对金额。';
  const passage = api.capturePassage(raw, 2, 6);
  assert.ok(passage);
  for (const current of [raw + '\n乙:核对金额。', '甲:核对余额。', '甲:。']) {
    assert.equal(api.resolvePassage(current, passage), undefined);
  }
  assert.equal(api.capturePassage(raw + raw, 2, 6), undefined);
  assert.equal(api.capturePassage('aaaa', 0, 3), undefined);
  assert.equal(api.capturePassage('𠮷甲', 1, 3), undefined);
  assert.equal(api.capturePassage(' \n\t', 0, 3), undefined);
  for (const invalid of [null, {...passage, length: 0}, {...passage, check: -1}, {...passage, snippet: raw}]) {
    assert.equal(api.isPassage(invalid), false);
    assert.equal(api.resolvePassage(raw, invalid), undefined);
  }
});

test('work scenes isolate modes, strip transient text and publish only successful writes', () => {
  const { api, app } = notebook({ team: false });
  const store = new Map();
  app.loadLocalStorage = key => JSON.parse(store.get(key) ?? 'null');
  app.saveLocalStorage = (key, value) => store.set(key, JSON.stringify(value));
  const scenes = new api.WorkScenes(app, 'general');
  assert.equal(store.size, 0);
  const article = { path: 'A.md', top: 48, height: 1024, width: 360, mtime: 7, section: '小结', offset: -4, body: 'PRIVATE' };
  const reader = { kind: 'reader', articles: [article], active: 0, query: 'PRIVATE' };
  scenes.save(' 阅读 ', reader);
  scenes.remember({ kind: 'graph', place: { key: 'alpha', scope: 'project', label: '图', query: 'beta',
    camera: { zoom: 2, x: 0, y: -3, text: 'PRIVATE' }, preview: 'PRIVATE' } });
  article.top = 0;
  assert.equal(scenes.items[0].scene.articles[0].top, 48);
  assert.doesNotMatch([...store.values()].join(''), /PRIVATE/);
  const reload = new api.WorkScenes(app, 'general');
  assert.equal(reload.items[0].scene.articles[0].offset, -4);
  assert.equal(reload.last.place.query, 'beta');
  assert.equal(new api.WorkScenes(app, 'cdh').items.length, 0);
  assert.throws(() => scenes.save('阅读', reader));
  assert.throws(() => scenes.save('  ', reader));
  for (let i = 1; i < 12; i++) scenes.save(`位置${i}`, reader);
  assert.throws(() => scenes.save('第十三个', reader));
  assert.throws(() => scenes.rename('阅读', '位置1'));
  scenes.rename('阅读', '小结');
  app.saveLocalStorage = () => { throw new Error('quota'); };
  assert.throws(() => scenes.remove('小结'), /存储/);
  assert.throws(() => scenes.remember(undefined), /存储/);
  assert.equal(scenes.items.at(-1).name, '小结');
  assert.equal(scenes.last.place.camera.y, -3);
});

test('path changes preserve the surviving column and detach both kinds of graph selection', () => {
  const { api, app } = notebook({ team: false });
  const scenes = new api.WorkScenes(app, 'general');
  const article = path => ({ path, mtime: 10, top: 17, width: 400, height: 900 });
  scenes.save('对照', { kind: 'reader', articles: [article('Old/A.md'), article('B.md')], active: 1 });
  scenes.save('关系', { kind: 'graph', place: { key: 'alpha', scope: 'list', label: 'A', group: 'notes', node: 'notes:Old/A.md' } });
  scenes.save('项目', { kind: 'project', key: 'alpha', tab: 'notes', desk: true, note: 'B.md', reference: 'Old/A.md',
    referenceTop: 40, page: 2, top: 80, meetingsOpen: true, query: 'beta' });
  scenes.remember({ kind: 'graph', place: { key: 'alpha', scope: 'vault', label: 'A', path: 'Old/A.md', facet: 'incoming' } });
  scenes.movePath('Old', 'New');
  assert.equal(scenes.items[1].scene.place.node, 'notes:New/A.md');
  assert.equal(scenes.last.place.path, 'New/A.md');
  scenes.movePath('New/A.md');
  scenes.movePath('Other.md', 'New/A.md');
  const restored = new api.WorkScenes(app, 'general');
  const [project, graph, reader] = restored.items.map(item => item.scene);
  assert.equal(project.reference, undefined);
  assert.equal(project.referenceTop, undefined);
  assert.equal(graph.place.node, undefined);
  assert.equal(restored.last.place.path, undefined);
  assert.equal(restored.last.place.facet, undefined);
  assert.equal(reader.active, 0);
  assert.equal(reader.articles.length, 1);
  assert.equal(reader.articles[0].path, 'B.md');
  restored.movePath('B.md');
  assert.equal(restored.items.some(entry => entry.name === '对照'), false);
  assert.equal(restored.items[0].scene.note, undefined);
});

test('unsafe paths and malformed comparison state cannot replace an intact scene', () => {
  const { api, app } = notebook({ team: false });
  const scenes = new api.WorkScenes(app, 'general');
  const article = { path: 'A.md', mtime: 3, top: 170, width: 375, height: 1200 };
  const pair = path => ({ kind: 'reader', articles: [article, { ...article, path }], active: 1 });
  scenes.remember(pair('B.md'));
  for (const path of ['/A.md', 'A/../B.md', 'A\\B.md', 'file:///A.md', '.obsidian/A.md', '00-System/A.md', '10-A/Hub Mobile/B.md', 'Notes/Templates/A.md']) {
    assert.throws(() => scenes.remember(pair(path)));
    assert.throws(() => scenes.save('图', { kind: 'graph', place: { key: 'alpha', scope: 'list', label: '图', node: `notes:${path}` } }));
  }
  assert.throws(() => scenes.remember({ ...pair('B.md'), active: 2 }));
  assert.equal(scenes.last.articles[1].path, 'B.md');
  app.loadLocalStorage = () => ({ items: [], last: pair('../A.md') });
  assert.equal(new api.WorkScenes(app, 'general').last, undefined);
});

test("actions from one note version stay independent and source anchors remain local after a rename", () => {
  const { api, app, project, library, entries } = notebook({ team: false });
  const raw = "复核发货日，再确认验收时间。";
  const p = project("北辰", ["资料/核对.md"], raw);
  const file = entries.get(p.notes[0].path), plugin = library(p);
  const editor = (from, to) => ({ getSelection: () => raw.slice(from, to), getValue: () => raw,
    getCursor: side => side === "from" ? from : to, posToOffset: offset => offset });
  const a = api.editorAction(plugin, editor(0, 5), file), b = api.editorAction(plugin, editor(6, 13), file);
  const add = (items, clip, id) => api.editActions(items, p.name, { kind: "save", source: clip.source, text: clip.text, due: "" }, new Date(), id);
  const items = add(add([], a, "first"), b, "second");
  const work = new api.WorkspaceMemory(app, "general");
  work.locations.track(p.key, "first", a.source, a.passage);
  work.locations.track(p.key, "second", b.source, b.passage);
  assert.deepEqual(items.map(i => i.text), [a.text, b.text]);
  assert.equal(new Set(items.map(i => i.id)).size, 2);
  for (const action of items) assert.deepEqual(Object.keys(action.source).sort(), ["label", "mtime", "path"]);
  work.movePath("资料", "复核");
  const again = new api.WorkspaceMemory(app, "general");
  const first = again.locations.get(p.key, items[0]), second = again.locations.get(p.key, items[1]);
  assert.equal(first.path, "复核/核对.md");
  assert.equal(api.resolvePassage(raw, first.passage).from, 0);
  assert.equal(api.resolvePassage(raw, second.passage).from, 6);
  assert.equal(items[0].source.path, "资料/核对.md");
  assert.equal(new api.WorkspaceMemory(app, "cdh").locations.get(p.key, items[1]), undefined);
  again.locations.remove(p.key, "first");
  assert.equal(again.locations.get(p.key, items[0]), undefined);
  again.movePath("复核/核对.md");
  assert.equal(again.locations.get(p.key, items[1]).path, null);
});

test("clearing recents keeps named scenes; a deleted file must not be opened by its earlier action", async () => {
  const { api, app, entries, project, library, add } = notebook({ team: false });
  const priorWindow = global.window;
  global.window = { setTimeout, clearTimeout };
  try {
    const company = project("北辰", ["资料/记录.md"], "待确认的原文");
    const p = library(company), file = entries.get(company.notes[0].path);
    p.work = new api.WorkspaceMemory(app, "general");
    p.isSyncFile = () => false;
    const record = { kind: "reader", active: 0, articles: [{ path: file.path, mtime: 42, top: 89, width: 310, height: 940 }] };
    p.work.scenes.save("访谈对照", record);
    p.work.scenes.remember(record);
    const action = { id: "a", source: { path: file.path, label: "记录", mtime: 42 } };
    p.work.locations.track(company.key, action.id, action.source, api.capturePassage("待确认的原文", 0, 3));
    p.work.clearRecent();
    p.work.flush();
    assert.equal(p.work.scenes.last, undefined);
    assert.equal(p.work.scenes.items[0].name, "访谈对照");
    p.work.movePath(file.path);
    add(file.path, "同名替代文件");
    let fallback = 0;
    await api.openActionSource(p, company.key, action, () => { fallback++; });
    assert.equal(fallback, 0);
    assert.equal(p.work.scenes.items.length, 0);
  } finally { if (priorWindow === undefined) delete global.window; else global.window = priorWindow; }
});

test("project facets and research positions survive relaunch without copying topic notes", () => {
  const { api, app } = notebook({ team: false });
  const saved = new Map();
  app.loadLocalStorage = k => structuredClone(saved.get(k));
  app.saveLocalStorage = (k, v) => saved.set(k, structuredClone(v));
  const first = new api.WorkScenes(app, "general");
  first.save("材料", { kind: "project", key: "a", tab: "materials", facet: "访谈纪要", desk: false, page: 2, top: 70,
    query: "到货", meetingsOpen: false, notes: ["PRIVATE"] });
  const topic = JSON.stringify(["Eigen", "a", "研究 / 实验"]);
  first.save("研究进度", { kind: "eigen", key: "a", label: "实验", topic, sourcePage: 4, sources: ["PRIVATE"] });
  const reloaded = new api.WorkScenes(app, "general");
  assert.equal(reloaded.items[0].scene.topic, topic);
  assert.equal(reloaded.items[0].scene.sourcePage, 4);
  assert.equal(reloaded.items[1].scene.facet, "访谈纪要");
  assert.equal(reloaded.items[1].scene.page, 2);
  assert.doesNotMatch(JSON.stringify([...saved.values()]), /PRIVATE/);
  assert.throws(() => reloaded.save("越界", { ...reloaded.items[0].scene, sourcePage: -1 }));
});

test("a Today layout survives reopening and clearing history, stays local to its mode, and recovers missing modules", () => {
  const { WorkspaceMemory } = load(component, ios);
  const local = new Map();
  const app = { loadLocalStorage: k => structuredClone(local.get(k)), saveLocalStorage: (k, v) => local.set(k, structuredClone(v)) };
  const open = mode => new WorkspaceMemory(app, mode);
  const previous = globalThis.window;
  globalThis.window = globalThis;
  try {
    const personal = open("general"), originalTeam = open("cdh").today;
    const draft = { order: ["inbox", "projects", "meetings", "feed", "due"], hidden: ["meetings"] };
    personal.setToday(draft);
    draft.order.reverse();
    draft.hidden.push("due");
    personal.clearRecent();
    personal.flush();
    const reopened = open("general");
    assert.deepEqual(reopened.today.order, ["inbox", "projects", "meetings", "feed", "due"]);
    assert.deepEqual(reopened.today.hidden, ["meetings"]);
    assert.deepEqual(open("cdh").today, originalTeam);
    const value = [...local.values()][0];
    value.today = { order: ["projects", "obsolete", "projects", "inbox"], hidden: ["obsolete", "inbox", "inbox"] };
    const restored = open("general").today;
    assert.deepEqual(restored.order.slice(0, 2), ["projects", "inbox"]);
    assert.deepEqual(restored.order.slice().sort(), ["due", "feed", "inbox", "meetings", "projects"]);
    assert.deepEqual(restored.hidden, ["inbox"]);
    delete value.today;
    assert.deepEqual(open("general").today.hidden, []);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("a discarded mobile workspace follows renamed notes, stays vault-mode local, and clears with recent history", () => {
  const { WorkspaceMemory } = load(component, ios);
  const store = new Map();
  const app = { loadLocalStorage: k => structuredClone(store.get(k)), saveLocalStorage: (k, v) => store.set(k, structuredClone(v)) };
  const open = (mode = "general") => new WorkspaceMemory(app, mode);
  const old = globalThis.window;
  globalThis.window = globalThis;
  try {
    const first = open();
    first.state.mobilePlace = { tab: "board", lane: "dd", label: "工作区", top: 420,
      sheet: { key: "research", desk: true, tab: "materials", top: 137, note: "Draft.md" } };
    first.movePath("Draft.md", "Research/Reviewed.md");
    first.flush();
    const next = open();
    assert.equal(next.state.mobilePlace.sheet.note, "Research/Reviewed.md");
    assert.equal(next.state.mobilePlace.sheet.top, 137);
    assert.equal(open("cdh").state.mobilePlace, undefined);
    next.movePath("Research/Reviewed.md"); next.flush();
    assert.equal(open().state.mobilePlace.sheet.note, undefined);
    assert.equal(open().state.mobilePlace.sheet.key, "research");
    next.clearRecent(); next.flush();
    assert.equal(open().state.mobilePlace, undefined);
  } finally {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  }
});

test("local history keeps favorites through clear, rename and restart, without mutating stored board filters", () => {
  const { WorkspaceMemory, clearFilters } = load(component, win);
  const store = new Map();
  const app = { loadLocalStorage: k => structuredClone(store.get(k) ?? null), saveLocalStorage: (k, v) => store.set(k, structuredClone(v)) };
  const old = globalThis.window;
  globalThis.window = globalThis;
  try {
    const w = new WorkspaceMemory(app, "general");
    const base = { filters: { ...clearFilters(), scope: "changes", sector: "Energy" }, mode: "kanban", sort: "due" };
    w.saveView("Unread", base);
    base.filters.scope = "all";
    assert.throws(() => w.saveView(" Unread ", base), /存在/);
    w.toggleFavorite("Desk.md");
    w.edited("Desk.md"); w.visit("note", "Other.md");
    w.movePath("Desk.md", "Updated.md");
    assert.deepEqual(w.state.edited, ["Updated.md"]);
    w.stage("x", "dd", "active");
    w.stage("x", "active", "portfolio", true);
    w.undoStage("x", "dd");
    assert.deepEqual(w.state.stages.map(m => m.received), [true, false]);
    w.clearRecent(); w.flush();
    const restored = new WorkspaceMemory(app, "general");
    assert.equal(restored.state.views[0].filters.scope, "changes");
    assert.deepEqual(restored.state.favorites, ["Updated.md"]);
    assert.deepEqual(restored.state.edited, []);
    assert.deepEqual(new WorkspaceMemory(app, "cdh").state.favorites, []);
    restored.movePath("Updated.md"); restored.flush();
    assert.deepEqual(new WorkspaceMemory(app, "general").state.favorites, []);
  } finally {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  }
});

test("relinking an edited project prefers the longest match and clears a removed project without another calendar fetch", () => {
  const { relinkMacEvents } = load(component, mac);
  const short = { key: "s", name: "Solar", aliases: [] };
  const long = { key: "l", name: "Solar Field", aliases: [] };
  const map = new Map([[short.key, short], [long.key, long]]);
  const index = { getAllCompanies: () => [...map.values()], getCompany: key => map.get(key) };
  const event = { summary: "Solar Field", calendarName: "Team", meetingUrl: "", isPast: true, matchedCompany: short };
  assert.equal(relinkMacEvents([event], index, new Set([long.key])), true);
  assert.equal(event.matchedCompany, long);
  assert.equal(event.review.state, "pending");
  map.clear();
  relinkMacEvents([event], index, new Set([long.key, short.key]));
  assert.equal(event.matchedCompany, null);
  assert.equal(event.isWorkMeeting, false);
  assert.equal(event.review, null);
});

test('Eigen keeps topic identity across dated sources, ignoring duplicates, admin and archive metadata', () => {
  const { eigenTopics, eigenHeadline, eigenUpdates } = load(component, {});
  const note = (path, title, time) => ({ path: `Root/1. Research/${path}.md`, title, space: 'Eigen', dateMs: time, mtime: time });
  const first = note('模型/分组/2026-01/初稿', '初稿', 1);
  const latest = note('模型/分组/2026-02/新样本', '新样本', 2);
  const project = { key: 'research', name: 'Eigen · Research', notes: [first] };
  const [before] = eigenTopics([project]);
  const changed = { ...project, notes: [first, latest, latest, note('模型/分组/HANDOVER', '交接更新', 6),
    note('模型/99. 历史交接/记录', '旧记录', 7), note('模型/Archive/副本', '副本', 8),
    { ...note('模型/分组/结束记录', '结束记录', 9), reviewStatus: 'archived' }] };
  const topics = eigenTopics([changed]);
  assert.equal(topics.length, 1);
  assert.equal(topics[0].id, before.id);
  assert.equal(topics[0].group, 'Research');
  assert.equal(topics[0].sources.length, 2);
  assert.equal(topics[0].note, latest);
  assert.equal(eigenHeadline(changed), '模型 / 分组 · 新样本');
  assert.equal(eigenUpdates([changed], Infinity)[0].company, changed);
});

test('Quant subfolders share Research on the desk but never become Eigen board updates', () => {
  const { eigenTopics, eigenUpdates } = load(component, {});
  const quant = { key: 'lab', name: 'Lab', spaces: ['Quant'], notes: ['A', 'B'].map(folder => ({
    path: `Lab/${folder}/产品复盘.md`, title: '产品复盘', space: 'Quant', dateMs: 1, mtime: 1,
  })) };
  const topics = eigenTopics([quant]);
  assert.equal(topics.length, 2);
  assert.notEqual(topics[0].id, topics[1].id);
  assert.ok(topics.every(t => t.group === 'Research' && t.company === quant));
  assert.equal(eigenUpdates([quant], Infinity).length, 0);
});

test('meeting phases change at exact boundaries even with a stale calendar flag', () => {
  const { meetingPhase } = load(component, { isMobile: true });
  const event = { startMs: 1000, endMs: 2000, isPast: false };
  assert.equal(meetingPhase(event, 999), 'before');
  assert.equal(meetingPhase(event, 1000), 'during');
  assert.equal(meetingPhase(event, 2000), 'after');
});

test('only prior completed links count; current candidates and undated or same-day guesses do not', () => {
  const { MeetingArchive } = load(component, { isMobile: true });
  const archive = new MeetingArchive({ loadLocalStorage: () => ({ older: { day: '2026-06-01', path: 'old.md' } }) });
  const at = hour => new Date(2026, 5, 20, hour).getTime();
  const event = { id: 'current', startMs: at(12), endMs: at(13), dateStr: '2026-06-20', review: { state: 'candidate', candidates: [{ path: 'maybe.md' }] } };
  const link = (path, start, end) => ({ ...event, id: path, startMs: at(start), endMs: at(end), review: { state: 'linked', path, candidates: [] } });
  const events = [event, link('noon.md', 11, 13), link('later.md', 15, 16), link('early.md', 9, 10)];
  const note = (path, date) => ({ path, date, hasExplicitDate: !!date, docType: 'meeting', companyKey: 'example' });
  const company = { key: 'example', notes: [note('maybe.md', '2026-06-19'), note('later.md', '2026-06-20'), note('noon.md', '2026-06-20'), note('early.md', '2026-06-20'), note('old.md', '2026-06-01'), note('guess.md', '2026-06-18'), note('future.md', '2026-06-22'), note('ambiguous.md', '2026-06-20'), note('1. Inbox/draft.md', '2026-06-19'), note('unknown.md', '')] };
  const prior = archive.previousMinutes(event, company, events, at(14));
  assert.equal(prior.confirmed.note.path, 'early.md');
  assert.equal(prior.inferred.path, 'guess.md');
  assert.equal(archive.previousMinutes(event, company, events, at(8)).confirmed.note.path, 'old.md');
});

test('temporary project choices never rewrite the calendar; an explicit link outranks a title match', () => {
  const { meetingProject } = load(component, { isMobile: false });
  const engine = { getCompany: key => ({ key }), getNote: path => ({ path, companyKey: 'linked' }) };
  const event = Object.freeze({ matchedCompany: { key: 'title' }, review: { state: 'linked', path: 'minutes.md' } });
  assert.equal(meetingProject(engine, event, 'manual').company.key, 'manual');
  assert.equal(meetingProject(engine, event).company.key, 'linked');
  assert.equal(meetingProject(engine, { matchedCompany: null, review: null }).company, undefined);
});

test('project updates merge attachments by modification time and exclude future, duplicate and pending files', () => {
  const { recentMeetingUpdates } = load(component, { isMobile: false });
  const at = hour => new Date(2026, 5, 20, hour).getTime();
  const file = (path, hour) => ({ path, companyKey: 'example', mtime: at(hour) });
  const note = (path, hour) => ({ ...file(path, hour), date: '2026-06-20', title: path });
  const company = { key: 'example', notes: [note('early.md', 8), note('current.md', 12), { ...note('draft.md', 11), stageNote: 'intake-pending' }, note('future.md', 15), note('new.md', 10)], attachments: [file('slides.pdf', 9)] };
  const files = recentMeetingUpdates(company, new Set(['current.md']), at(13));
  assert.equal(files.map(file => file.path).join(','), 'new.md,slides.pdf,early.md');
});

test('mobile drafts separate entry points, projects, meetings and modes without persisting attachments or invite details', () => {
  const { IntakeDraft } = load(component, { isMobile: true });
  const local = new Map();
  const app = {
    loadLocalStorage: key => local.has(key) ? JSON.parse(local.get(key)) : null,
    saveLocalStorage: (key, data) => data == null ? local.delete(key) : local.set(key, JSON.stringify(data)),
  };
  const profile = { team: true, owner: 'member-a', current: true };
  const prefill = { date: '2026-12-01', company: '甲', meetingId: 'occurrence-1', titleHint: 'private summary', notes: 'private notes', location: 'private location' };
  const open = (changes = {}, inline = false, mode = 'cdh', owner = profile.owner) =>
    new IntakeDraft(app, mode, inline, { ...profile, owner }, { ...prefill, ...changes });
  const fields = { text: '  原文\n\n', company: '修正的公司', date: '2026-12-02', bucket: '01-在手项目', extra: '列出下一步', files: 2, written: 1 };
  open().save({ ...fields, attachments: ['private binary data'] });
  assert.equal(open({ meetingId: 'occurrence-2' }).load(), undefined);
  assert.equal(open({ company: '乙' }).load(), undefined);
  assert.equal(open({}, true).load(), undefined);
  assert.equal(open({}, false, 'general').load(), undefined);
  assert.equal(open({}, false, 'cdh', 'member-b').load(), undefined);
  assert.doesNotMatch([...local.values()].join(''), /private/);
  const reopened = open({ titleHint: '改过的标题' });
  const restored = reopened.load();
  for (const key of Object.keys(fields)) assert.equal(restored[key], fields[key]);
  open({ meetingId: 'occurrence-2' }).save({ ...fields, text: '另一场会议' });
  reopened.save(null);
  assert.equal(open().load(), undefined);
  assert.equal(open({ meetingId: 'occurrence-2' }).load().text, '另一场会议');
});

test('draft conflicts, oversize text and failed storage retain the last good draft; expiry clears it', () => {
  const { IntakeDraft } = load(component, { isMobile: true });
  let data = null, blocked = false;
  const app = {
    loadLocalStorage: () => JSON.parse(JSON.stringify(data)),
    saveLocalStorage: (_, value) => { if (!blocked) data = value; },
  };
  const open = () => new IntakeDraft(app, 'general', true, { team: false, current: true, owner: 'local' }, {});
  const fields = { text: '第一版', company: '', date: '2026-12-01', bucket: '', extra: '', files: 0, written: 0 };
  const editor = open();
  editor.save(fields);
  const stale = open();
  stale.load();
  editor.save({ ...fields, text: '第二版' });
  assert.throws(() => stale.save(null));
  assert.throws(() => stale.save(fields));
  assert.throws(() => editor.save({ ...fields, text: '文'.repeat(300000) }));
  blocked = true;
  assert.throws(() => editor.save(fields));
  assert.equal(open().load().text, '第二版');
  blocked = false;
  data[0].at = Date.now() - 8 * 86400000;
  assert.equal(open().load(), undefined);
  assert.equal(data, null);
});

test("project photos can be previewed but never extend desktop move plans or capture an unrelated photo library", () => {
  const { parseAttachmentRecord, canPreview, buildCompanyMovePlan } = load(component, mac);
  const image = new FileEntry("20-B/01-在手项目/Solar/现场.JPG");
  Object.assign(image, { name: "现场.JPG", extension: "JPG", stat: { size: 1072, mtime: 3000 } });
  const profile = { team: true, member: () => "B", isDirect: () => false, canonicalCompany: v => v,
    owner: "B", ownerRoot: "20-B", folders: new Map([["B", "20-B"]]) };
  // Solar is an industry folder unless the path identifies it as a project.
  assert.equal(parseAttachmentRecord(image, profile), null);
  image.path = "20-B/01-在手项目/【Solar】/现场.JPG";
  const item = parseAttachmentRecord(image, profile);
  assert.equal(item.companyDisplay, "Solar");
  assert.equal(canPreview(item.path), true);
  assert.equal(canPreview("report.jpeg.html"), false);
  assert.equal(canPreview("linked.svg"), false);
  assert.equal(parseAttachmentRecord({ ...image, path: "Screenshots/Shot.jpg" }, profile), null);
  assert.deepEqual(buildCompanyMovePlan({ vault: { getAbstractFileByPath: () => image } },
    { name: "Solar", attachments: [item], notes: [] }, "portfolio", profile), []);
});

function searchFilter(query) {
  return { query, bucket: "all", member: "all", space: "all", sector: "all", subsector: "all",
    docType: "all", days: 0, onlyNeedsReview: false, groupByCompany: true, includeBody: false };
}

test("overview matches aliases without inventing evidence, limits hits but not counts and respects note facets on iOS", () => {
  const { api, app, project } = notebook({ team: false });
  const first = project("松林", ["研究/交付.md", "研究/验证.md"]), second = project("小溪", ["研究/验证记录.md"]);
  first.aliases = ["Pine Labs"]; second.aliases = [];
  const engine = new api.VaultIndexEngine(app);
  engine.getSearchIndex = () => assert.fail("mobile queries must not allocate a full-text index");
  for (const p of [first, second]) {
    engine.companiesByKey.set(p.key, p);
    for (const note of p.notes) engine.notesByPath.set(note.path, note);
  }
  const alias = searchFilter("pine labs");
  assert.equal(engine.searchOverview(alias).projects.items[0].company, first);
  assert.deepEqual(engine.searchCompanies(alias, 1)[0].matchingNotes, []);
  assert.equal(engine.searchOverview({ ...alias, member: "absent" }).projects.total, 0);
  const overview = engine.searchOverview(searchFilter("验证"), false, 1);
  assert.equal(overview.notes.total, 2);
  assert.equal(overview.projects.total, 2);
  assert.deepEqual(overview.notes.items.map(n => n.note), [first.notes[1]]);
  assert.equal(overview.projects.items[0].company, first);
  assert.equal(engine.searchOverview(searchFilter(""), false, 0).notes.total, 3);
});

test("one work query resolves visible meetings, actions, files and independent same-name sources but not invitations", () => {
  const { api, app, profile, project, add } = notebook({ team: false });
  const p = project("青松", ["项目/概况.md"]);
  Object.assign(p, { aliases: ["青松实验"], members: ["Lin"], spaces: ["Eigen"], attachmentCount: 1 });
  const notes = ["源一", "源二"].map((title, i) => {
    const f = add(`项目/${title}.md`);
    const n = api.parseNoteRecord(f, { frontmatter: { project: p.name, participants: i ? [] : ["青松"], 联系人: "青松" } }, profile);
    return { ...n, member: "Lin", dateMs: 5 + i };
  });
  const one = { path: "项目/预算.pdf", ext: "pdf", name: "预算.pdf", companyKey: p.key, mtime: 20, size: 45, member: "Lin" };
  const files = [one, { ...one, path: "20-Lin/Hub Mobile/附件.pdf" }, { ...one, path: "00-System/私有.pdf" }];
  const action = { text: "核对单价", project: p.name, id: "1", due: "", completedAt: 0 };
  const event = { id: "meeting", summary: "进度核对 https://office.invalid/secret", meetingUrl: "https://office.invalid/token",
    dateStr: "2031-01-01", isWorkMeeting: true, matchedCompany: p, startMs: Date.now() + 60000, endMs: Date.now() + 7200000 };
  const data = { events: [event, { ...event, isWorkMeeting: false }, { ...event, archived: true }, { ...event, isHoliday: true }] };
  const work = new api.WorkspaceMemory(app, "general");
  const plugin = { app, work, calendarData: data, settings: { followUps: { [p.key]: [action, { ...action, id: "2", text: "核对交付" }] } },
    feed: { available: true }, engine: { getCompany: key => key === p.key ? p : undefined,
      noteValues: () => [...notes, { ...notes[0], isIndexOrUtility: true }], attachmentValues: () => files } };
  const hits = api.workSearch(plugin, searchFilter("青松"), 1);
  assert.deepEqual([hits.meeting.total, hits.action.total, hits.file.total, hits.person.total], [1, 2, 1, 1]);
  assert.equal(hits.action.items.length, 1);
  assert.equal(hits.file.items[0].file, one);
  assert.equal(hits.meeting.items[0].title, "进度核对");
  assert.deepEqual(hits.person.items[0].sources, [notes[1], notes[0]]);
  assert.equal(api.workSearch(plugin, searchFilter("青松 核对"), Infinity, "action").action.total, 2);
  for (const q of ["secret", "token"]) assert.equal(api.workSearch(plugin, searchFilter(q), 4).meeting.total, 0);
  assert.equal(api.workSearch(plugin, { ...searchFilter("青松"), member: "Mei" }, 4).person.total, 0);
  data.error = "disconnected";
  assert.equal(api.workSearch(plugin, searchFilter("青松"), 4).meeting.total, 0);
  delete data.error; plugin.feed.available = false;
  assert.equal(api.workSearch(plugin, searchFilter(""), Infinity, "meeting").meeting.total, 0);
});

test("saved queries and selected files survive older local state and folder moves, not vault mode changes or removal", () => {
  const { WorkspaceMemory } = load(component, ios);
  const local = new Map([["cdh-deal-hub:workspace:general:v1", { recent: [], stages: [], favorites: ["私用.md"] }]]);
  const app = { loadLocalStorage: k => structuredClone(local.get(k)), saveLocalStorage: (k,v) => local.set(k, structuredClone(v)) };
  const open = (mode = "general") => new WorkspaceMemory(app, mode);
  const old = globalThis.window; globalThis.window = globalThis;
  try {
    const w = open(), filter = searchFilter("  供应 核对  ");
    w.saveSearch(" 会前 ", "action", filter);
    filter.query = "changed";
    assert.throws(() => w.saveSearch("会前", "meeting", filter), /同名/);
    for (let i = 1; i < 10; i++) w.saveSearch(`范围${i}`, "all", filter);
    assert.throws(() => w.saveSearch("多出的", "company", filter), /10/);
    w.removeSearch(w.state.searches[0]);
    const kit = ["材料/简报.md", "材料/模型.xlsx", "材料二/合同.pdf"];
    w.setKit("p", kit); kit.reverse();
    for (const bad of [["../越界.md"], [".obsidian/data.json"], ["00-System/calendar.json"], ["20-Lin/Hub Mobile/file.md"], ["a.md", "a.md"]]) {
      assert.throws(() => w.setKit("p", bad));
    }
    assert.throws(() => w.setKit("p", Array.from({ length: 9 }, (_, i) => `${i}.md`)), /8/);
    w.movePath("材料", "会议/已核"); w.clearRecent(); w.flush();
    const restored = open();
    assert.deepEqual(restored.kitPaths("p"), ["会议/已核/简报.md", "会议/已核/模型.xlsx", "材料二/合同.pdf"]);
    assert.deepEqual(restored.state.searches.at(-1), { name: "会前", scope: "action", filter: searchFilter("供应 核对") });
    assert.deepEqual(restored.state.favorites, ["私用.md"]);
    assert.deepEqual(open("cdh").kitPaths("p"), []);
    assert.deepEqual(open("cdh").state.searches, []);
    restored.movePath("会议"); restored.flush();
    assert.deepEqual(open().kitPaths("p"), ["材料二/合同.pdf"]);
  } finally { if (old === undefined) delete globalThis.window; else globalThis.window = old; }
});

test("the shortest citation path may follow a reverse link but never crosses a shared project node", () => {
  const { NoteNetwork } = load(component, win);
  const net = new NoteNetwork({ name: "设计", key: "p" });
  const [a,b,c,d,e] = ["报告", "确认", "底稿", "另一稿", "孤立"].map(title => ({ title, path: title + ".md", companyKey: "p" }));
  net.link(a,b); net.link(b,a); net.link(b,d); net.link(d,c); net.link(c,b);
  const ids = [a,b,c,d,e].map(file => net.addFile(file));
  assert.deepEqual(net.citationPath(ids[0], ids[2]), ids.slice(0,3));
  assert.deepEqual(net.citationPath(ids[2], ids[0]), ids.slice(0,3).reverse());
  assert.deepEqual(net.citationPath(ids[2], ids[2]), [ids[2]]);
  assert.equal(net.citationPath(0, ids[1]), undefined);
  assert.equal(net.citationPath(ids[0], ids[4]), undefined);
});

test("cross-stage list sorts global pins once, selects the matching non-first task and excludes stale or unlinked meetings", () => {
  const api = load(component, win), now = Date.now();
  const data = ["A", "B", "C"].map((key,i) => ({ key, name: key, latestDateMs: now-i, noteCount: 1,
    stage: i ? "dd" : "active", aliases: [], primaryBucket: "active" }));
  const [a,b,c] = data;
  const first = { id: "1", due: "2031-04-30", completedAt: 0 }, waiting = { id: "2", due: "2031-04-02", completedAt: 0 };
  const past = { isWorkMeeting: true, startMs: now-7200000, endMs: now-3600000, matchedCompany: a };
  const call = { ...past, startMs: now-120000, endMs: now+3600000, matchedCompany: b };
  const future = { ...past, startMs: now+7200000, endMs: now+10800000, matchedCompany: c };
  const events = [past, { ...future, matchedCompany: b }, { ...call, archived: true, matchedCompany: a }, call, future,
    { ...future, matchedCompany: undefined }, { ...future, matchedCompany: a, startMs: now+9*86400000, endMs: now+10*86400000 }];
  const plugin = { engine: { getAllCompanies: () => data }, devices: {}, settings: { pinnedCompanies: ["C"], followUps: { A: [first,waiting], B: [first] } },
    getEffectiveStage: c => c.stage, feed: { available: true }, calendarData: { events },
    work: { plan: { state: (_,id) => id === "2" ? "waiting" : "doing", focus: () => [{ key: "A", id: "2" }, { key: "B", id: "gone" }] } } };
  const board = scope => api.buildBoard(plugin, "general", { ...api.clearFilters(), scope }, "recent");
  assert.deepEqual(api.boardListData(plugin, board("all"), "name").items, [c,a,b]);
  assert.equal(board("waiting").selectedActions.get("A"), waiting);
  assert.equal(board("focus").count, 1);
  assert.equal(board("decision").count, 0);
  plugin.settings.pinnedCompanies = [];
  const meetings = api.boardListData(plugin, board("meetings"), "meeting");
  assert.deepEqual(meetings.items, [b,c]);
  assert.equal(meetings.meetings.get("B"), call);
  plugin.calendarData.error = "stale";
  assert.equal(board("meetings").count, 0);
});

test("local weeks cross New Year, history stops at midnight and Markdown does not export invitations or source passages", () => {
  const api = load(component, ios), now = new Date(2027, 0, 4, 10, 0);
  const last = api.reviewWindow("lastWeek", now), current = api.reviewWindow("week", now);
  assert.deepEqual(api.weekDates("2027-01-03"), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
  assert.equal(last.end + 1, current.start);
  assert.equal(current.start, api.reviewWindow("today", now).start);
  const project = { name: "示例", key: "example" }, note = { path: "内部/产品.md", companyKey: project.key, title: "未公开产品摘要" };
  const event = { startMs: last.start, summary: "保密会议", id: "private-id", review: { state: "candidate" }, meetingUrl: "https://secret.invalid" };
  const action = { project: project.name, text: "隐私片段", completedAt: last.end, source: { path: note.path }, id: "1" };
  const plugin = { engine: { getCompany: () => project, noteValues: () => [note], attachmentValues: () => [] },
    settings: { followUps: { example: [action, { ...action, id: "2", completedAt: current.start },
      { project: project.name, text: "密码 12345", id: "3", due: "2027-01-04" }] } },
    app: { vault: { getFileByPath: () => ({ stat: { ctime: last.start, mtime: current.start } }) } },
    feed: { available: true }, calendarData: { events: [event] }, getVaultMode: () => "general",
    work: { state: { stages: [] }, plan: { state: () => "decision", meeting: () => false }, locations: { get: () => undefined } } };
  const review = api.collectReview(plugin, last);
  assert.equal(review.done[0].action, action);
  assert.equal(review.projects[0].done, 1);
  assert.equal(review.projects[0].materials, 1);
  assert.equal(review.decision.length, 1);
  assert.equal(api.collectReview(plugin, current).materials.length, 0);
  const md = api.reviewMarkdown(review);
  assert.match(md, /会议待办 1 场/);
  assert.doesNotMatch(md, /保密会议|secret|private-id|隐私片段|内部|密码|12345|未公开产品摘要|\[\[/);
  assert.match(api.reviewMarkdown(review, () => "产品"), /\[\[产品\]\]/);
  assert.doesNotMatch(api.reviewMarkdown(review, () => "内部/产品"), /\[\[/);
  plugin.feed.available = false;
  assert.equal(api.collectReview(plugin, last).meetings.length, 0);
});
