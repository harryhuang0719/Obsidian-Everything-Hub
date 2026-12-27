const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { compileFunction } = require("node:vm");
const { buildSync } = require("esbuild");

const component = buildSync({
  stdin: {
    contents: ["runtime", "vaultProfile", "calendarSnapshot", "calendarFeed", "sharedState", "normalizer", "types"]
      .map(name => `export * from './src/${name}'`).join(";"),
    loader: "ts", resolveDir: process.cwd(),
  },
  write: false, platform: "browser", format: "cjs", bundle: true, external: ["obsidian"],
}).outputFiles[0].text;

class Folder {
  constructor(name, children = []) { this.name = name; this.children = children; }
}
const win = { isWin: true, isDesktopApp: true, isMacOS: false };
const ios = { isIosApp: true, isMobile: true, isMobileApp: true, isMacOS: true };
const mac = { isDesktopApp: true, isMacOS: true };
function load(code, Platform) {
  const mod = { exports: {} };
  const host = { Platform, TFolder: Folder };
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
