const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const { buildSync } = require("esbuild");

const component = buildSync({
  stdin: {
    contents: ["runtime", "vaultProfile", "calendarSnapshot", "calendarFeed", "sharedState", "deviceSync", "mobileEditing", "normalizer", "types",
      "workspaceMemory", "calendarService", "workday", "board", "eigen", "meetingBrief", "meetingArchive", "intakeDraft",
      "filePreview", "folderMover", "projectNotes"]
      .map(name => `export * from './src/${name}'`).join(";"),
    loader: "ts", resolveDir: process.cwd(),
  },
  write: false, platform: "browser", format: "cjs", bundle: true, external: ["obsidian", "child_process", "os", "path"],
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
  const host = { Platform, TFolder: Folder, TFile: FileEntry, Notice: class {} };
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
  const entries = new Map(app.vault.getRoot().children.map(d => [d.name, d]));
  const saved = new Map();
  const folder = name => {
    let path = "";
    for (const part of name.split("/")) {
      path = path ? `${path}/${part}` : part;
      if (!entries.has(path)) entries.set(path, Object.assign(new Folder(part), { path }));
    }
    return entries.get(path);
  };
  const add = path => {
    folder(path.slice(0, path.lastIndexOf("/")));
    const f = Object.assign(new FileEntry(path), { basename: path.split("/").pop().slice(0, -3), stat: { mtime: 42 } });
    entries.set(path, f);
    return f;
  };
  app.fileManager = { generateMarkdownLink: f => `[[${f.path.slice(0, -3)}]]` };
  Object.assign(app.vault, {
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
  const project = (name, paths) => {
    const notes = paths.map(path => api.parseNoteRecord(add(path), { frontmatter: { project: name } }, profile));
    return { name, key: notes[0].companyKey, notes, primarySpace: notes[0].space,
      primaryBucket: notes[0].bucket, sector: "Others", subsector: "" };
  };
  const destinations = (c, source) => api.projectDestinations(app, profile, c, source).map(d => d.folder);
  const create = (c, opt = {}, current = () => c) => api.createProjectNote(app, profile, c,
    { date: "2026-12-27", title: "业务跟进", kind: "note", folder: destinations(c)[0], ...opt }, current);
  const reindex = file => {
    const lines = saved.get(file.path).split("\n---\n")[0].split("\n").slice(1);
    const frontmatter = Object.fromEntries(lines.map(line => {
      const colon = line.indexOf(": ");
      return [line.slice(0, colon), JSON.parse(line.slice(colon + 2))];
    }));
    return api.parseNoteRecord(file, { frontmatter }, profile);
  };
  return { app, entries, saved, project, create, destinations, reindex, profile };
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

function pairedVault(Platform, disk) {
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
  const open = () => new DeviceSync(app, new VaultProfile(app));
  return { sync: open(), open, data: {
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
