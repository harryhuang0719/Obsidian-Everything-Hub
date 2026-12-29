// Notes that are deleted, replaced, renamed or moved: their meeting and their action go along, and never to another file.
const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, dayFrom, MINUTES, moveOutside, moveFolder } = require("./desk.cjs");
const { settle } = require("./plugin.cjs");
const { TFolder, mac } = require("./support.cjs");

const deal = name => `Active Deals/北辰光电/${name}`;
/** Minutes of one's own project. No two calls give the same size. */
let size = 500;
const minutes = more => ({ mtime: Date.now() - 60_000, size: size++, fields: { project: "北辰光电", type: "meeting", date: dayFrom(-4) }, ...more });

/** The desk with short names for what a person, or another program, does to a file. */
async function open(t, options) {
  const w = await desk(t, { platform: mac, ...options }), key = w.key("北辰光电");
  const event = title => w.hub.calendarData.events.find(e => e.summary === title);
  return Object.assign(w, {
    gone: path => { w.emit("delete", w.drop(path)); return settle(); },
    here: async (path, note) => { const file = w.put(path, note); w.emit("create", file); await settle(); return file; },
    rename: (from, to) => { const { stat } = w.drop(from); w.emit("rename", w.put(to, { ...stat, fields: w.meta.get(from) }), from); return settle(); },
    link: (title, path) => { w.hub.meetings.decide(event(title), path, w.hub.engine); w.hub.refreshMeetingLinks(true); },
    act: path => w.hub.addFollowUps([{ key, text: "寄合同", due: dayFrom(5), source: { path, label: "纪要", mtime: w.files.get(path).stat.mtime } }]),
    talk: () => event("北辰光电交流").review.path,
    visit: () => event("云岫来访").review.path,
    source: () => w.hub.work.locations.get(key, w.hub.settings.followUps[key].find(a => a.text === "寄合同")).path,
  });
}

test("another note that begins under the name of a deleted one gets neither its meeting nor its action", async t => {
  const w = await open(t), NEXT = deal("今天的纪要.md");
  w.link("北辰光电交流", MINUTES);
  await w.act(MINUTES);
  assert.deepEqual([w.talk(), w.source()], [MINUTES, MINUTES]);
  await w.gone(MINUTES);
  assert.deepEqual([w.talk(), w.source()], [undefined, null]);
  await w.here(MINUTES, minutes());
  await w.rename(MINUTES, NEXT);
  assert.deepEqual([w.talk(), w.source()], [undefined, null], "renamed in Obsidian");
  await moveOutside(w, NEXT, MINUTES);
  await moveOutside(w, MINUTES, NEXT);
  assert.deepEqual([w.talk(), w.source()], [undefined, null], "moved by another program");
});

test("a folder that is renamed after a note was deleted from it brings no link to a file that does not exist", async t => {
  const w = await open(t), renamed = path => path.replace("北辰光电", "北辰科技");
  w.link("北辰光电交流", MINUTES);
  await w.act(MINUTES);
  await w.gone(MINUTES);
  w.emit("rename", new TFolder("Active Deals/北辰科技"), "Active Deals/北辰光电");
  await w.rename(deal("plan.md"), renamed(deal("plan.md")));
  assert.deepEqual([w.hub.meetings.idForPath(renamed(MINUTES)), w.source()], [undefined, null]);
});

test("a text that comes back takes its own meeting and leaves the one of the note in its old place", async t => {
  const w = await open(t), { stat } = w.files.get(MINUTES), BACK = deal("旧/交流纪要.md"), old = { ...stat, fields: w.meta.get(MINUTES) };
  w.link("北辰光电交流", MINUTES);
  await w.act(MINUTES);
  await w.gone(MINUTES);
  await w.here(MINUTES, minutes());
  w.link("云岫来访", MINUTES);
  await w.here(BACK, old);
  assert.deepEqual([w.talk(), w.source(), w.visit()], [BACK, BACK, MINUTES]);
  const { meetings, work: { locations } } = w.hub, key = w.key("北辰光电"), action = w.hub.settings.followUps[key].find(a => a.text === "寄合同");
  assert.equal(new meetings.constructor(w.app).idForPath(BACK), meetings.idForPath(BACK), "after a restart");
  assert.equal(new locations.constructor(w.app, "general").get(key, action).path, BACK, "after a restart");
  // The same when the other one has gone again in between, and when it was given another name.
  await w.gone(BACK);
  await w.gone(MINUTES);
  await w.here(MINUTES, minutes());
  await w.rename(MINUTES, deal("云岫纪要.md"));
  await w.here(MINUTES, old);
  assert.deepEqual([w.talk(), w.source(), w.visit()], [MINUTES, MINUTES, undefined]);
  // Both stores let go at once, whoever asks them.
  const give = [meetings, locations].map(store => store.release(MINUTES));
  assert.deepEqual([meetings.idForPath(MINUTES), w.source()], [undefined, null]);
  for (const back of give) back(MINUTES);
  assert.deepEqual([typeof meetings.idForPath(MINUTES), w.source()], ["string", MINUTES]);
  // Nothing leads into a folder that the hub does not read.
  await w.gone(MINUTES);
  await w.here("00-System/备份/交流纪要.md", old);
  assert.deepEqual([meetings.idForPath("00-System/备份/交流纪要.md"), w.source()], [undefined, null]);
});

test("a text that comes back does not undo what was decided since", async t => {
  const w = await open(t), NEXT = deal("定稿.md"), first = { ...w.files.get(MINUTES).stat, fields: w.meta.get(MINUTES) };
  w.link("北辰光电交流", MINUTES);
  await w.gone(MINUTES);
  const second = { ...(await w.here(NEXT, minutes())).stat, fields: w.meta.get(NEXT) };
  w.link("北辰光电交流", NEXT); // these are the right ones, and now they go as well
  await w.gone(NEXT);
  await w.here(MINUTES, first);
  assert.equal(w.talk(), undefined);
  await w.here(NEXT, second);
  assert.equal(w.talk(), NEXT);
});

test("one note never belongs to two meetings", async t => {
  const w = await open(t), NEXT = deal("云岫纪要.md");
  w.link("北辰光电交流", MINUTES);
  await w.gone(MINUTES);
  await w.here(MINUTES, minutes());
  w.link("云岫来访", MINUTES);
  await w.rename(MINUTES, NEXT);
  assert.deepEqual([w.talk(), w.visit()], [undefined, NEXT]);
  // The place that a text comes back to can be linked already, to a note that has not been reported as gone.
  const { stat } = await w.here(MINUTES, minutes()), old = { ...stat, fields: w.meta.get(MINUTES) };
  w.link("北辰光电交流", MINUTES);
  await w.gone(MINUTES);
  w.drop(NEXT);
  await w.here(NEXT, old);
  assert.deepEqual([w.talk(), w.visit()], [undefined, NEXT]);
});

test("minutes that came in a short while ago keep all that was settled when another program files them", async t => {
  for (const first of ["delete", "create"]) {
    const w = await open(t), key = w.key("北辰光电"), FROM = deal("新纪要.md"), TO = deal("纪要/新纪要.md");
    await w.here(FROM, minutes());
    await w.here("1. Inbox/录音.m4a", { mtime: Date.now() - 60_000, size: 4000 });
    w.link("云岫来访", FROM);
    await w.act(FROM);
    w.hub.activity.readAll([{ key, path: FROM, mtime: w.files.get(FROM).stat.mtime }], company => w.hub.engine.getCompany(company));
    w.hub.inbox.dismiss(w.hub.inbox.pending);
    assert.deepEqual([w.visit(), w.unread().includes(FROM), w.hub.inbox.pending], [FROM, false, []], first);
    await moveOutside(w, FROM, TO, first);
    await moveOutside(w, "1. Inbox/录音.m4a", "1. Inbox/待转写/录音.m4a", first);
    assert.deepEqual([w.visit(), w.source(), w.unread().includes(TO), w.hub.inbox.pending], [TO, TO, false, []], first);
  }
});

test("a project folder that is moved in Finder takes along all that belongs to the notes in its subfolders", async t => {
  const FROM = deal("纪要/云岫来访.md"), TO = FROM.replace("Active Deals", "Portfolio");
  const w = await open(t, { notes: { [FROM]: minutes({ mtime: Date.now() - 3 * 86400_000 }) } });
  w.link("云岫来访", FROM);
  await w.act(FROM);
  w.hub.work.toggleFavorite(FROM);
  await moveFolder(w, "Active Deals/北辰光电", "Portfolio/北辰光电");
  assert.deepEqual([w.visit(), w.source(), w.hub.work.state.favorites, w.unread().includes(TO)], [TO, TO, [TO], false]);
  // Thrown away with its folder, and put back.
  const { stat } = w.files.get(TO), old = { ...stat, fields: w.meta.get(TO) };
  w.emit("delete", new TFolder("Portfolio/北辰光电/纪要"));
  await w.gone(TO);
  assert.deepEqual([w.visit(), w.source()], [undefined, null]);
  await w.here(TO, old);
  assert.deepEqual([w.visit(), w.source()], [TO, TO]);
});

test("a note that a helper files and writes into at once keeps its meeting and its action", async t => {
  const FROM = deal("草稿/云岫来访.md"), w = await open(t, { notes: { [FROM]: minutes({ mtime: Date.now() - 3 * 86400_000 }) } });
  w.link("云岫来访", FROM);
  await w.act(FROM);
  for (const [from, to] of [[FROM, deal("云岫来访.md")], [deal("云岫来访.md"), deal("2026 云岫交流纪要.md")]]) {
    const file = await w.here(to, { ...w.files.get(from).stat, fields: w.meta.get(from) });
    Object.assign(file.stat, { mtime: Date.now(), size: file.stat.size + 20 });
    w.emit("modify", file);
    w.changed(file);
    await w.gone(from);
    assert.deepEqual([w.visit(), w.source()], [to, to]);
  }
});

test("a copy of a note does not get the meeting of another one that merely has the same size and time", async t => {
  const twin = { mtime: Date.now() - 6 * 86400_000, size: 900 };
  const w = await open(t, { notes: { [deal("甲.md")]: minutes(twin), [deal("乙.md")]: minutes(twin) } });
  w.link("北辰光电交流", deal("甲.md"));
  await w.gone(deal("甲.md"));
  await w.here(deal("乙 副本.md"), minutes(twin)); // a copy made in Finder keeps the time
  assert.equal(w.talk(), undefined);
  // The deleted one turns up again.
  await w.here(deal("旧/甲.md"), minutes(twin));
  assert.equal(w.talk(), deal("旧/甲.md"));
});
