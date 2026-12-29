const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, TFile, ios } = require("./support.cjs");

const DAY = 86400_000;
const NOW = Date.UTC(2026, 11, 20, 4);
const SEEN = "cdh-deal-hub:seen-files:v1";
const { ProjectActivity } = load(["workflow"]);

/** A project whose files can be added, moved and edited, as the index would report them. */
function world(store = storage()) {
  const files = new Map(), owners = new Map();
  const app = { ...store, vault: { getFileByPath: path => files.get(path) ?? null, getFiles: () => [...files.values()] } };
  const put = (path, { key = "north", mtime = NOW - 30 * DAY, size = 100 } = {}) => {
    const file = new TFile(path, mtime, size);
    files.set(path, file); owners.set(path, key);
    return file;
  };
  const company = key => {
    const own = [...files.values()].filter(f => owners.get(f.path) === key);
    const row = f => ({ path: f.path, mtime: f.stat.mtime, member: "Mei" });
    const notes = own.filter(f => f.extension === "md").map(f => ({ ...row(f), title: f.basename }));
    if (!notes.length) return undefined;
    return { key, notes, attachments: own.filter(f => f.extension !== "md").map(f => ({ ...row(f), name: f.name, ext: f.extension })) };
  };
  const all = () => [...new Set(owners.values())].map(company).filter(Boolean);
  const drop = path => { const file = files.get(path); files.delete(path); owners.delete(path); return file; };
  const unread = activity => [...activity.changes.values()].flat().map(c => c.path).sort();
  const start = () => { const activity = new ProjectActivity(app); activity.refresh(all()); return activity; };
  return { app, store, files, put, drop, company, all, unread, start };
}
const clock = (t, now = NOW) => t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
/** A device that took its baseline two days ago. */
function settled(t, w) {
  clock(t, NOW - 2 * DAY);
  const activity = w.start();
  t.mock.timers.tick(2 * DAY);
  return activity;
}

test("images indexed for the first time after an upgrade join the baseline, and a new note beside them still shows", t => {
  clock(t);
  const w = world(storage({ [SEEN]: { "a/plan.md": NOW - 30 * DAY } }));
  w.put("a/plan.md"); w.put("a/shot-1.png"); w.put("a/shot-2.JPG"); w.put("a/fresh.md", { mtime: NOW - 5000 });
  const activity = w.start();
  assert.deepEqual(w.unread(activity), ["a/fresh.md"]);
  // Only the first pass is silent. A picture added afterwards is ordinary news.
  w.put("a/later.png", { mtime: NOW });
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), ["a/fresh.md", "a/later.png"]);
  t.mock.timers.tick(1000);
  assert.deepEqual(w.unread(w.start()), ["a/fresh.md", "a/later.png"]);
});

test("a baseline that could not be stored stays silent about the same images on the next start", t => {
  clock(t);
  const w = world(storage({ [SEEN]: { "a/plan.md": NOW - 30 * DAY } }));
  w.put("a/plan.md"); w.put("a/shot.png");
  w.store.limit = 20; // room for the list of kinds, not for the baseline
  assert.deepEqual(w.unread(w.start()), []);
  w.store.limit = Infinity;
  assert.deepEqual(w.unread(w.start()), []);
  assert.equal(w.store.loadLocalStorage(SEEN)["a/shot.png"], NOW - 30 * DAY);
});

for (const order of ["delete first", "create first"]) {
  test(`a folder moved outside Obsidian keeps every read state (${order})`, t => {
    const w = world();
    w.put("old/plan.md"); w.put("old/deck.pdf", { size: 900 });
    const activity = settled(t, w);
    w.put("old/new.md", { mtime: NOW - 60_000, size: 7 });
    activity.refreshCompany("north", w.company("north"));
    assert.deepEqual(w.unread(activity), ["old/new.md"]);
    const paths = ["plan.md", "deck.pdf", "new.md"];
    const steps = [() => paths.forEach(p => activity.forget(w.drop(`old/${p}`) ?? gone.get(p))),
      () => paths.forEach(p => { const f = gone.get(p); activity.adopt(w.put(`new/${p}`, { mtime: f.stat.mtime, size: f.stat.size })); })];
    const gone = new Map(paths.map(p => [p, w.files.get(`old/${p}`)]));
    if (order === "create first") steps.reverse();
    // A large folder can take minutes to arrive from another device.
    steps[0](); t.mock.timers.tick(20 * 60_000); steps[1]();
    activity.refresh(w.all());
    assert.deepEqual(w.unread(activity), ["new/new.md"], "only the file that was unread before the move is unread after it");
  });
}

test("a file that was moved and then edited is news, and a deleted file is not remembered for an unrelated one", t => {
  const w = world();
  w.put("old/plan.md"); w.put("old/keep.md");
  const activity = settled(t, w);
  activity.forget(w.drop("old/plan.md"));
  activity.adopt(w.put("new/plan.md", { mtime: NOW }));
  activity.refresh(w.all());
  assert.deepEqual(w.unread(activity), ["new/plan.md"]);
  const file = w.drop("old/keep.md");
  activity.forget(file);
  t.mock.timers.tick(2 * 3600_000);
  activity.adopt(w.put("new/other.md", { mtime: file.stat.mtime, size: file.stat.size }));
  activity.refresh(w.all());
  assert.deepEqual(w.unread(activity), ["new/other.md", "new/plan.md"]);
});

test("a move made while Obsidian was closed is matched once at start, and unmatched paths stay in the baseline", t => {
  const w = world();
  w.put("old/plan.md"); w.put("old/deck.pdf"); w.put("old/cloud-only.md");
  settled(t, w);
  w.drop("old/plan.md"); w.drop("old/deck.pdf"); w.drop("old/cloud-only.md");
  w.put("new/plan.md"); w.put("new/deck.pdf"); w.put("new/really-new.md", { mtime: NOW });
  const activity = w.start();
  assert.deepEqual(w.unread(activity), ["new/really-new.md"]);
  t.mock.timers.tick(1000);
  const stored = w.store.loadLocalStorage(SEEN);
  assert.equal(stored["old/cloud-only.md"], NOW - 30 * DAY, "a file that has not downloaded yet must not become new later");
  assert.equal("old/plan.md" in stored, false);
});

test("a note saved while typing on this device is not news, and a later change from elsewhere is", t => {
  const w = world();
  const note = w.put("a/plan.md");
  const activity = settled(t, w);
  activity.typed("a/plan.md");
  note.stat.mtime = NOW + 2000;
  t.mock.timers.tick(2300);
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), []);
  // Typing continues past the save, so the last keystroke is later than the file time.
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(2500); activity.typed("a/plan.md"); }
  note.stat.mtime = NOW + 5000;
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), []);
  t.mock.timers.tick(600_000);
  note.stat.mtime = NOW + 600_000;
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), ["a/plan.md"]);
});

test("material that no page can show is silent if the baseline covers it, and news if it came later", t => {
  const START = NOW - 2 * DAY;
  clock(t, START);
  const w = world();
  w.put("a/plan.md"); w.put("b/scan-1.pdf", { key: "south" }); w.put("b/scan-2.pdf", { key: "south", mtime: START - 1000 });
  const activity = new ProjectActivity(w.app);
  const hold = (...paths) => activity.hold(paths.map(path => ({ path, mtime: w.files.get(path).stat.mtime })));
  hold("b/scan-1.pdf", "b/scan-2.pdf");
  activity.refresh(w.all());
  // On its first day a device still receives what was there before it.
  t.mock.timers.tick(3600_000);
  w.put("b/scan-3.pdf", { key: "south" }); w.put("b/same-day.pdf", { key: "south", mtime: START + 1000 });
  hold("b/scan-3.pdf", "b/same-day.pdf");
  t.mock.timers.tick(NOW - START);
  // A colleague files a deck before anybody has written a note. Sync keeps its old date.
  w.put("b/deck.pdf", { key: "south", mtime: NOW - 40 * DAY });
  hold("b/deck.pdf", "b/same-day.pdf");
  w.put("b/first.md", { key: "south", mtime: NOW });
  activity.refreshCompany("south", w.company("south"));
  assert.deepEqual(w.unread(activity), ["b/deck.pdf", "b/first.md", "b/same-day.pdf"]);
});

test("old files that reach a new device during its first day are not news, newer ones are", t => {
  clock(t);
  const w = world();
  w.put("a/plan.md");
  const activity = w.start();
  t.mock.timers.tick(3600_000);
  w.put("a/older.md", { mtime: NOW - 90 * DAY }); w.put("a/today.md", { mtime: NOW + 1000 });
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), ["a/today.md"]);
  t.mock.timers.tick(DAY);
  w.put("a/late-arrival.md", { mtime: NOW - 90 * DAY });
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), ["a/late-arrival.md", "a/today.md"]);
});

/** One added note, one edited note and one that is parked for later. */
function pile(t) {
  const w = world();
  const plan = w.put("a/plan.md"); w.put("a/calm.md");
  const activity = settled(t, w);
  plan.stat.mtime = NOW - 1000; w.put("a/new.md", { mtime: NOW - 500 }); w.put("a/parked.md", { mtime: NOW - 400 });
  activity.refreshCompany("north", w.company("north"));
  activity.mark(w.company("north"), { path: "a/parked.md", label: "", mtime: NOW - 400 }, "later");
  const shown = [...activity.changes].flatMap(([key, list]) => list.map(({ path, mtime }) => ({ key, path, mtime })));
  assert.equal(shown.length, 2);
  return { ...w, activity, shown };
}

test("reading a batch marks exactly the versions that were shown and leaves the parked item alone", t => {
  const { activity, shown, company, unread, files, start } = pile(t);
  files.get("a/plan.md").stat.mtime = NOW + 9000; // saved again after the list was drawn
  activity.refreshCompany("north", company("north"));
  const batch = activity.readAll([...shown, { key: "north", path: "a/gone.md", mtime: 1 }], company);
  assert.deepEqual(batch.changes.map(c => c.path), ["a/new.md"]);
  assert.equal(batch.skipped, 2);
  assert.deepEqual(unread(activity), ["a/plan.md"]);
  assert.deepEqual(activity.later.get("north").map(c => c.path), ["a/parked.md"]);
  assert.deepEqual(activity.reviewed.get("north").map(c => c.path), ["a/new.md"], "it can still be looked up under 已读");
  assert.deepEqual(unread(start()), ["a/plan.md"], "the decision survives a restart");
});

test("undoing a read batch brings back added and edited items as they were, unless one was decided again", t => {
  const { activity, shown, company, unread, start } = pile(t);
  const batch = activity.readAll(shown, company);
  assert.equal(batch.changes.length, 2);
  assert.deepEqual(unread(activity), []);
  assert.equal(activity.undoRead(batch, company), 2);
  const again = activity.changes.get("north");
  assert.deepEqual(again.map(c => [c.path, c.added]).sort(), [["a/new.md", true], ["a/plan.md", false]]);
  assert.deepEqual(unread(start()), ["a/new.md", "a/plan.md"]);
  const second = activity.readAll(shown, company);
  activity.mark(company("north"), { path: "a/new.md", label: "", mtime: NOW - 500 }, "later");
  assert.equal(activity.undoRead(second, company), 1);
  assert.deepEqual(unread(activity), ["a/plan.md"]);
  assert.deepEqual(activity.later.get("north").map(c => c.path).sort(), ["a/new.md", "a/parked.md"]);
});

test("a batch that cannot be stored changes nothing and says so", t => {
  const { activity, shown, company, unread, store } = pile(t);
  store.limit = 20;
  assert.throws(() => activity.readAll(shown, company), /存储空间/);
  assert.deepEqual(unread(activity), ["a/new.md", "a/plan.md"]);
  store.limit = Infinity;
  assert.equal(activity.readAll(shown, company).changes.length, 2);
});

test("a note put aside stays aside when its reader types in it", t => {
  const w = world(), note = w.put("a/plan.md"), activity = settled(t, w);
  note.stat.mtime = NOW - 60_000;
  activity.refreshCompany("north", w.company("north"));
  assert.equal(activity.mark(w.company("north"), { path: "a/plan.md", label: "", mtime: NOW - 60_000 }, "later"), true);
  activity.typed("a/plan.md");
  note.stat.mtime = NOW + 2000;
  t.mock.timers.tick(2300);
  activity.refreshCompany("north", w.company("north"));
  const aside = list => list.later.get("north")?.map(c => [c.path, c.mtime]);
  assert.deepEqual([w.unread(activity), aside(activity)], [[], [["a/plan.md", NOW + 2000]]]);
  t.mock.timers.tick(1000);
  assert.deepEqual(aside(w.start()), [["a/plan.md", NOW + 2000]]);
});

test("typing is still one's own when the note is renamed before it is saved", t => {
  const w = world(), { stat } = w.put("a/plan.md"), activity = settled(t, w);
  activity.typed("a/plan.md");
  w.drop("a/plan.md");
  const renamed = w.put("a/plan-2.md", { mtime: stat.mtime });
  activity.movePath("a/plan.md", "a/plan-2.md");
  renamed.stat.mtime = NOW + 2000;
  t.mock.timers.tick(2300);
  activity.refreshCompany("north", w.company("north"));
  assert.deepEqual(w.unread(activity), []);
});

test("undoing a large batch brings back the read history that it had pushed out", t => {
  const w = world();
  w.put("a/plan.md"); w.put("b/plan.md", { key: "south" });
  const activity = settled(t, w), rows = () => activity.changes.get("north").map(({ path, mtime }) => ({ key: "north", path, mtime }));
  const add = (name, count) => { for (let i = 0; i < count; i++) w.put(`a/${name}-${i}.md`, { mtime: NOW + i }); activity.refreshCompany("north", w.company("north")); };
  add("early", 10);
  for (const { path, mtime } of rows()) activity.mark(w.company("north"), { path, label: "", mtime }, "read");
  w.put("b/early.md", { key: "south", mtime: NOW });
  activity.refreshCompany("south", w.company("south"));
  activity.mark(w.company("south"), { path: "b/early.md", label: "", mtime: NOW }, "read");
  const history = () => activity.reviewed.get("north").map(c => c.path).sort(), before = history();
  assert.equal(before.length, 10);
  t.mock.timers.tick(5000);
  add("late", 60);
  w.store.limit = 20;
  assert.throws(() => activity.readAll(rows(), w.company), /存储空间/);
  assert.deepEqual(history(), before, "a refused batch pushes nothing out");
  w.store.limit = Infinity;
  const batch = activity.readAll(rows(), w.company);
  assert.deepEqual([history().length, activity.reviewed.has("south")], [50, false]);
  assert.equal(activity.undoRead(batch, w.company), 60);
  assert.deepEqual([history(), activity.reviewed.get("south").length], [before, 1]);
  assert.equal(w.unread(activity).length, 60);
  t.mock.timers.tick(1000);
  assert.equal(w.start().reviewed.get("north").length, 10);
  // Whatever was decided about an older item in the meantime stays decided.
  const again = activity.readAll(rows(), w.company), decide = (path, state) => activity.mark(w.company("north"), { path, label: "", mtime: w.files.get(path).stat.mtime }, state);
  decide("a/early-0.md", "unread");
  decide("a/early-1.md", "later");
  activity.undoRead(again, w.company);
  assert.deepEqual(history(), before.slice(2));
  assert.deepEqual([w.unread(activity).includes("a/early-0.md"), activity.later.get("north").map(c => c.path)], [true, ["a/early-1.md"]]);
});

test("the read history holds fifty items over all projects, on screen as well", t => {
  const w = world();
  w.put("a/plan.md"); w.put("b/plan.md", { key: "south" });
  const activity = settled(t, w);
  for (let i = 0; i < 50; i++) w.put(`a/new-${i}.md`, { mtime: NOW + i });
  w.put("b/new.md", { key: "south", mtime: NOW });
  activity.refresh(w.all());
  activity.readAll(activity.changes.get("north").map(({ path, mtime }) => ({ key: "north", path, mtime })), w.company);
  t.mock.timers.tick(1000);
  activity.mark(w.company("south"), { path: "b/new.md", label: "", mtime: NOW }, "read");
  assert.deepEqual(["north", "south"].map(key => activity.reviewed.get(key).length), [49, 1]);
});

test("a large batch keeps the newest fifty in the read history and still undoes all of them", t => {
  const w = world();
  w.put("a/plan.md");
  const activity = settled(t, w);
  for (let i = 0; i < 80; i++) w.put(`a/new-${i}.md`, { mtime: NOW + i });
  activity.refreshCompany("north", w.company("north"));
  const shown = activity.changes.get("north").map(({ path, mtime }) => ({ key: "north", path, mtime }));
  const batch = activity.readAll(shown, w.company);
  assert.equal(batch.changes.length, 80);
  assert.equal(activity.reviewed.get("north").length, 50);
  assert.equal(activity.undoRead(batch, w.company), 80);
  assert.equal(activity.changes.get("north").length, 80);
  assert.equal(activity.reviewed.has("north"), false);
});

const { plugin, settle, wait } = require("./plugin.cjs");
const { text } = require("./dom.cjs");
const deal = name => `Active Deals/${name}`;
const project = { project: "北辰", type: "meeting" };

/** The plugin on a device that has been in use for a while. */
async function installed(t, options) {
  const old = Date.now() - 30 * DAY;
  const seen = Object.fromEntries(Object.entries(options.notes).filter(([, o]) => !o.unseen).map(([path, o]) => [path, o.mtime ?? old]));
  for (const note of Object.values(options.notes)) note.mtime ??= old;
  const host = await plugin({ stored: { [SEEN]: seen, "cdh-deal-hub:seen-kinds:v1": ["doc", "image"] }, ...options });
  t.after(host.close);
  return host;
}

test("the plugin pairs outside moves, own typing and first notes with the files they belong to", async t => {
  const w = await installed(t, { notes: {
    [deal("北辰/plan.md")]: { fields: project }, [deal("北辰/deck.pdf")]: {}, [deal("空项目/scan-1.pdf")]: {}, [deal("空项目/scan-2.pdf")]: { unseen: true },
  } });
  assert.deepEqual([...w.hub.engine.attachmentValues()].map(a => a.companyKey), ["北辰", "空项目", "空项目"], "the samples must reach the project rules");
  assert.deepEqual(w.unread(), []);
  // The whole folder is renamed in Finder.
  for (const name of ["plan.md", "deck.pdf"]) {
    const file = w.drop(deal(`北辰/${name}`));
    w.emit("delete", file);
    const moved = w.put(deal(`北辰科技/${name}`), { mtime: file.stat.mtime, size: file.stat.size, fields: name.endsWith("md") ? { project: "北辰科技" } : undefined });
    w.emit("create", moved);
  }
  await settle();
  assert.equal(w.hub.engine.getCompany("北辰科技").attachments.length, 1);
  assert.deepEqual(w.unread(), []);
  // Typing and saving in this window.
  const plan = w.files.get(deal("北辰科技/plan.md"));
  w.typed(plan);
  plan.stat.mtime = Date.now() + 1000;
  w.changed(plan);
  await settle();
  assert.deepEqual(w.unread(), []);
  // A folder that only held scans gets its first note. The second scan came in while Obsidian was closed.
  w.emit("create", w.put(deal("空项目/first.md"), { mtime: Date.now(), fields: { project: "空项目" } }));
  await settle();
  assert.deepEqual(w.unread(), [deal("空项目/first.md"), deal("空项目/scan-2.pdf")]);
});

test("scans that were there at the upgrade stay silent, and a deck filed before the first note does not", async t => {
  const plan = deal("北辰/plan.md");
  const w = await installed(t, { notes: { [plan]: { fields: project }, [deal("空项目/scan.pdf")]: {} }, stored: { [SEEN]: { [plan]: Date.now() - 30 * DAY } } });
  w.emit("create", w.put(deal("空项目/deck.pdf"), { mtime: Date.now() - 60_000 }));
  await settle();
  w.emit("create", w.put(deal("空项目/first.md"), { mtime: Date.now(), fields: { project: "空项目" } }));
  await settle();
  assert.deepEqual(w.unread().filter(path => path !== plan), [deal("空项目/deck.pdf"), deal("空项目/first.md")]);
});

test("a folder renamed outside is no news even when its old paths go away later", async t => {
  const w = await installed(t, { notes: { [deal("北辰/plan.md")]: { fields: project }, [deal("北辰/deck.pdf")]: {} } });
  const old = ["plan.md", "deck.pdf"].map(name => w.files.get(deal(`北辰/${name}`)));
  for (const { name, extension, stat } of old) w.emit("create", w.put(deal(`北辰科技/${name}`), { mtime: stat.mtime, size: stat.size, fields: extension === "md" ? { project: "北辰科技" } : undefined }));
  await settle();
  for (const { path } of old) w.emit("delete", w.drop(path));
  await settle();
  assert.equal(w.hub.engine.getCompany("北辰科技").attachments.length, 1);
  assert.deepEqual(w.unread(), []);
});

test("the news count of a project goes away with the old half of its move, in one step for the whole folder", async t => {
  const files = ["plan.md", ...Array.from({ length: 40 }, (_, i) => `deck-${i}.pdf`)];
  const w = await installed(t, { ui: true, notes: { ...Object.fromEntries(files.map((name, i) => [deal(`北辰/${name}`), { mtime: Date.now() - 30 * DAY - i, fields: name === "plan.md" ? project : undefined }])), [deal("海若/plan.md")]: { fields: { project: "海若" } } } });
  const root = await w.open("board"), old = files.map(name => w.files.get(deal(`北辰/${name}`))), news = () => [...root.querySelectorAll("[data-company-key]")].map(text).filter(card => /条动态/.test(card));
  for (const { name, stat } of old) w.emit("create", w.put(deal(`北辰科技/${name}`), { mtime: stat.mtime, size: stat.size, fields: name === "plan.md" ? { project: "北辰科技" } : undefined }));
  await settle();
  await wait(100);
  assert.equal(news().length, 1, "until the old files are gone these could be copies");
  w.emit("delete", w.drop(old.shift().path)); // the only note goes first, so the rest stands for itself
  await settle();
  const { activity } = w.hub, { refreshCompany } = activity;
  let counted = 0;
  activity.refreshCompany = (...args) => { counted++; return refreshCompany.apply(activity, args); };
  for (const { path } of old) w.emit("delete", w.drop(path));
  await settle();
  await wait(100);
  assert.deepEqual([w.unread(), news()], [[], []]);
  assert.ok(counted <= 3, `counted ${counted} times`);
});

test("moves made outside are passed on once each, for files that nobody has read as well", t => {
  clock(t);
  const w = world(), told = [], start = () => new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
  w.put("A/plan.md");
  let activity = start();
  activity.refresh(w.all());
  const move = (from, to, order) => {
    const file = w.drop(from), next = w.put(to, { mtime: file.stat.mtime, size: file.stat.size });
    for (const half of order) half === "gone" ? activity.forget(file) : activity.adopt(next);
  };
  w.put("A/new.md", { mtime: NOW, size: 7 });
  move("A/new.md", "B/new.md", ["gone", "here"]);
  move("B/new.md", "C/new.md", ["here", "gone"]);
  assert.deepEqual(told.splice(0), ["A/new.md > B/new.md", "B/new.md > C/new.md"]);
  // Not a move: a copy, another file, a changed one, a file that came and went, and one whose new place is empty again.
  activity.adopt(w.put("C/copies/new.md", { mtime: NOW, size: 7 }));
  t.mock.timers.tick(2 * 3600_000);
  activity.forget(w.drop("C/new.md"));
  activity.adopt(w.put("C/other.md", { mtime: NOW + 1, size: 7 }));
  activity.forget(w.drop("C/other.md"));
  activity.adopt(w.put("D/copy.md", { mtime: NOW + 2, size: 9 }));
  w.drop("D/copy.md");
  activity.forget(w.put("D/first.md", { mtime: NOW + 2, size: 9 }));
  assert.deepEqual(told, []);
  // One made while Obsidian was closed is found at the next start.
  activity.flush();
  const file = w.drop("A/plan.md");
  w.put("E/plan.md", { mtime: file.stat.mtime, size: file.stat.size });
  activity = start();
  activity.refresh(w.all());
  assert.deepEqual(told, ["A/plan.md > E/plan.md"]);
});

test("files that look alike keep their own marks when they are moved outside, in whatever order the halves arrive", t => {
  clock(t);
  // Written in one go: the same size and the same time, and two of them with the same name.
  const names = ["a.md", "1/minutes.md", "b.md", "2/minutes.md"], back = [...names].reverse();
  const gone = name => ["gone", name], here = name => ["here", name];
  for (const [what, steps] of Object.entries({
    "old ones first": [...names.map(gone), ...back.map(here)],
    "new ones first": [...names.map(here), ...back.map(gone)],
    "one by one": names.flatMap(name => [gone(name), here(name)]),
    "crossed, old first": names.flatMap((name, i) => [gone(name), here(names[i ^ 1])]),
    "crossed, new first": names.flatMap((name, i) => [here(name), gone(names[i ^ 1])]),
    "the same name crossed, old first": names.flatMap((name, i) => [gone(name), here(names[i ^ 2])]),
    "the same name crossed, new first": names.flatMap((name, i) => [here(name), gone(names[i ^ 2])]),
  })) {
    const w = world(), told = [];
    for (const name of names) w.put(`old/${name}`);
    const activity = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
    activity.refresh(w.all());
    for (const name of ["b.md", "1/minutes.md"]) activity.mark(w.company("north"), { path: `old/${name}`, mtime: NOW - 30 * DAY }, "later");
    for (const [half, name] of steps) half === "gone" ? activity.forget(w.drop(`old/${name}`)) : activity.adopt(w.put(`new/${name}`));
    activity.refresh(w.all());
    assert.deepEqual(told.sort(), names.map(name => `old/${name} > new/${name}`).sort(), what);
    assert.deepEqual([w.unread(activity), [...activity.later.values()].flat().map(c => c.path).sort()], [[], ["new/1/minutes.md", "new/b.md"]], what);
  }
});

test("a copy that stays where it is keeps nobody from following the other one", t => {
  for (const first of ["old", "new"]) {
    const w = world(), told = [];
    w.put("a/minutes.md"); w.put("copy/minutes.md");
    settled(t, w).flush();
    const activity = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
    activity.refresh(w.all());
    const halves = [() => activity.forget(w.drop("a/minutes.md")), () => activity.adopt(w.put("b/minutes.md"))];
    for (const half of first === "old" ? halves : halves.reverse()) half();
    assert.deepEqual(told, ["a/minutes.md > b/minutes.md"], first);
    t.mock.timers.reset();
  }
});

test("a new name is followed as long as nothing else can be meant", t => {
  const w = world(), told = [];
  w.put("a/one.md"); w.put("a/two.md"); w.put("a/four.md"); w.put("a/three.md", { size: 7 }); w.put("a/five.md", { size: 8 }); w.put("a/six.md", { size: 8 });
  settled(t, w).flush();
  const activity = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
  activity.refresh(w.all());
  w.put("a/three.pdf", { size: 7 }); w.put("a/later.md", { size: 7, mtime: NOW }); // neither of these two looks the same
  activity.forget(w.drop("a/three.md"));
  activity.adopt(w.put("b/third.md", { size: 7 }));
  activity.adopt(w.put("c/drei.md", { size: 7 }));
  activity.forget(w.drop("b/third.md"));
  assert.deepEqual(told.splice(0), ["a/three.md > b/third.md", "b/third.md > c/drei.md"]);
  // One has gone, and two that look the same are still there. It can be a copy of those. Then they go as well.
  activity.forget(w.drop("a/one.md"));
  activity.adopt(w.put("b/first.md"));
  activity.forget(w.drop("a/two.md"));
  activity.forget(w.drop("a/four.md"));
  assert.deepEqual(told, []);
  activity.adopt(w.put("b/two.md"));
  assert.deepEqual(told.splice(0), ["a/two.md > b/two.md"]);
  // Two that look the same have gone, and nothing else is left of them. Whose new name is it?
  activity.forget(w.drop("a/five.md"));
  activity.forget(w.drop("a/six.md"));
  activity.adopt(w.put("b/fifth.md", { size: 8 }));
  assert.deepEqual(told, []);
  activity.refresh(w.all());
  assert.deepEqual(w.unread(activity), ["a/later.md", "a/three.pdf", "b/fifth.md", "b/first.md"], "shown as new, not taken for one of the others");
});

test("a file that came in a short while ago is followed too, and never mistaken for another one", t => {
  for (const first of ["old", "new"]) {
    const w = world(), told = [], fresh = { mtime: NOW, size: 7 };
    w.put("A/plan.md");
    settled(t, w).flush();
    const activity = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
    activity.refresh(w.all());
    const move = (from, to) => {
      const halves = [() => activity.forget(w.drop(from)), () => activity.adopt(w.put(to, fresh))];
      for (const half of first === "old" ? halves : halves.reverse()) half();
    };
    const rename = (from, to) => { const { stat } = w.drop(from); w.put(to, stat); activity.movePath(from, to); };
    activity.adopt(w.put("In/minutes.md", fresh));
    move("In/minutes.md", "A/minutes.md");
    assert.deepEqual(told.splice(0), ["In/minutes.md > A/minutes.md"], first);
    // Given a name in Obsidian, whose old one the next file gets. That one is not the first.
    activity.adopt(w.put("In/recording.md", { mtime: NOW + 1, size: 9 }));
    rename("In/recording.md", "A/talk.md");
    activity.adopt(w.put("In/recording.md", { mtime: NOW + 2, size: 11 }));
    activity.forget(w.drop("A/talk.md"));
    assert.deepEqual(told, [], first);
    // Filed in Obsidian, and put back by the other program to where it came in.
    activity.adopt(w.put("In/list.md", fresh));
    rename("In/list.md", "A/list.md");
    move("A/list.md", "In/list.md");
    assert.deepEqual(told.splice(0), ["A/list.md > In/list.md"], first);
    // Two that came in together are two, whatever they have in common.
    activity.adopt(w.put("In/one.md", { mtime: NOW + 3, size: 5 }));
    activity.adopt(w.put("In/two.md", { mtime: NOW + 3, size: 5 }));
    activity.forget(w.drop("In/one.md"));
    assert.deepEqual(told, [], first);
    t.mock.timers.reset();
  }
});

test("a file whose old place is reported empty right after its new one is known by that, and later only by its name", t => {
  const w = world(), told = [], MOMENT = 100, WHILE = 10 * 60_000;
  w.put("A/plan.md");
  settled(t, w).flush();
  const activity = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
  activity.refresh(w.all());
  let size = 1;
  /** Comes in, gets another place after a while, perhaps with something written into it, and its old one is reported empty after `pause`. */
  const story = (from, to, pause, written) => {
    const stat = { mtime: NOW, size: ++size };
    activity.adopt(w.put(from, stat));
    t.mock.timers.tick(WHILE);
    const file = w.put(to, stat);
    activity.adopt(file);
    if (written) file.stat = { ...file.stat, mtime: NOW + size, size: 1000 + size };
    t.mock.timers.tick(pause);
    activity.forget(w.drop(from));
    return told.splice(0).join();
  };
  assert.equal(story("In/recording 1.md", "A/talk.md", MOMENT), "In/recording 1.md > A/talk.md");
  assert.equal(story("In/recording 2.md", "A/visit.md", MOMENT, true), "In/recording 2.md > A/visit.md");
  assert.equal(story("In/list.md", "A/list.md", WHILE, true), "In/list.md > A/list.md");
  // Two that lay side by side for a while are two, and more so when one of them was written into.
  assert.equal(story("In/recording 3.md", "A/call.md", WHILE), "");
  assert.equal(story("In/recording 4.md", "A/draft.md", WHILE, true), "");
  // One that came in as a copy and has become another document since stands in nobody's way.
  const twin = { mtime: NOW + 900, size: 900 }, draft = w.put("In/draft.md", twin);
  activity.adopt(draft);
  activity.adopt(w.put("In/recording 5.md", twin));
  draft.stat = { mtime: NOW + 901, size: 901 };
  t.mock.timers.tick(WHILE);
  activity.adopt(w.put("A/summary.md", twin));
  t.mock.timers.tick(MOMENT);
  activity.forget(w.drop("In/recording 5.md"));
  assert.deepEqual(told.splice(0), ["In/recording 5.md > A/summary.md"]);
  // An old file that was copied, and whose copy has become another document.
  activity.adopt(w.put("A/plan 2.md", { ...w.files.get("A/plan.md").stat }));
  w.files.get("A/plan 2.md").stat = { mtime: NOW + 5, size: 5000 };
  t.mock.timers.tick(WHILE);
  activity.forget(w.drop("A/plan.md"));
  assert.deepEqual(told, []);
});

test("files with the same name and time that were moved while Obsidian was closed keep their own marks too", t => {
  const w = world(), told = [];
  const parked = (activity, ...paths) => paths.forEach(path => activity.mark(w.company("north"), { path, mtime: w.files.get(path).stat.mtime }, "later"));
  for (const path of ["old/1/minutes.md", "old/2/minutes.md", "p/plan.md", "q/plan.md", "one/deck.md", "two/deck.md", "one/memo.md", "one/list.md"]) w.put(path);
  const activity = settled(t, w);
  w.put("old/idea.md", { mtime: NOW }); w.put("two/memo.md"); // new since then
  activity.refresh(w.all());
  parked(activity, "old/1/minutes.md", "old/idea.md", "two/memo.md");
  activity.flush();
  for (const path of ["old/1/minutes.md", "old/2/minutes.md", "old/idea.md", "p/plan.md", "q/plan.md", "one/deck.md", "one/memo.md", "one/list.md"]) w.drop(path);
  w.put("new/1/minutes.md"); w.put("new/2/minutes.md"); w.put("new/idea.md", { mtime: NOW }); w.put("r/plan.md"); w.put("new/list.md"); w.put("copy/list.md");
  const next = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
  next.refresh(w.all());
  assert.deepEqual(told.sort(), ["old/1/minutes.md > new/1/minutes.md", "old/2/minutes.md > new/2/minutes.md", "old/idea.md > new/idea.md", "one/list.md > new/list.md"].sort());
  assert.deepEqual([w.unread(next), [...next.later.values()].flat().map(c => c.path).sort()],
    [["copy/list.md", "r/plan.md"], ["new/1/minutes.md", "new/idea.md", "two/memo.md"]], "a copy is new, and nobody can say which of the two plans it was");
});

test("a note that was read and then edited here is still known when it is moved while Obsidian is closed", t => {
  const w = world(), told = [];
  w.put("a/plan.md");
  const activity = settled(t, w);
  w.put("a/minutes.md", { mtime: NOW - 60_000 });
  activity.refresh(w.all());
  activity.mark(w.company("north"), { path: "a/minutes.md", mtime: NOW - 60_000 }, "read");
  activity.typed("a/minutes.md");
  w.put("a/minutes.md", { mtime: NOW + 1000, size: 120 });
  activity.refresh(w.all());
  assert.deepEqual(w.unread(activity), [], "one's own edit is no news");
  activity.flush();
  w.drop("a/minutes.md");
  w.put("b/minutes.md", { mtime: NOW + 1000, size: 120 });
  const next = new ProjectActivity(w.app, (from, to) => told.push(`${from} > ${to}`));
  next.refresh(w.all());
  assert.deepEqual([told, w.unread(next)], [["a/minutes.md > b/minutes.md"], []]);
});

test("on a phone, where the page may not count as focused, typing is still one's own", async t => {
  const w = await installed(t, { platform: ios, ui: { width: 390 }, notes: { [deal("北辰/plan.md")]: { fields: project } } }), plan = w.files.get(deal("北辰/plan.md"));
  w.screen.document.hasFocus = () => false;
  w.typed(plan);
  plan.stat.mtime = Date.now() + 1000;
  w.changed(plan);
  await settle();
  assert.deepEqual(w.unread(), []);
});

test("a note that somebody else keeps changing is news although it is open here", async t => {
  for (const [name, place, focused] of [["behind another tab", { front: false }, true], ["in front, with Obsidian in the background", {}, false]]) {
    const w = await installed(t, { notes: { [deal("北辰/plan.md")]: { fields: project } } }), plan = w.files.get(deal("北辰/plan.md"));
    w.document.focused = focused;
    // Every save arrives here moments later and reloads the open tab.
    for (let i = 0; i < 2; i++) {
      plan.stat.mtime = Date.now();
      w.typed(plan, place);
      w.changed(plan);
      await settle();
    }
    assert.deepEqual(w.unread(), [plan.path], name);
  }
});

test("an upgrade says once how many old pictures it stopped counting", async t => {
  const notes = { [deal("北辰/plan.md")]: { fields: project }, [deal("北辰/a.png")]: { unseen: true }, [deal("北辰/b.jpg")]: { unseen: true } };
  const first = await installed(t, { notes, stored: { [SEEN]: { [deal("北辰/plan.md")]: Date.now() } } });
  assert.deepEqual(first.unread(), [deal("北辰/plan.md")]);
  assert.deepEqual(first.api.notices.filter(n => /2 张/.test(n)).length, 1);
  const kept = Object.fromEntries([...first.store.values].map(([key, value]) => [key, JSON.parse(value)]));
  const again = await installed(t, { notes, stored: kept });
  assert.equal(again.api.notices.some(n => /张/.test(n)), false);
});
