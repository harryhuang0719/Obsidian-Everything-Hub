const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const { buildSync } = require("esbuild");

const component = buildSync({
  stdin: {
    contents: ["runtime", "vaultProfile", "calendarSnapshot", "calendarFeed", "sharedState", "deviceSync", "mobileEditing", "normalizer", "types"]
      .map(name => `export * from './src/${name}'`).join(";"),
    loader: "ts", resolveDir: process.cwd(),
  },
  write: false, platform: "browser", format: "cjs", bundle: true, external: ["obsidian"],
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
