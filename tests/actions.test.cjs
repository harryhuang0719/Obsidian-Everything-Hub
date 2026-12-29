const test = require("node:test");
const assert = require("node:assert/strict");
const { plugin } = require("./plugin.cjs");
const { load, storage } = require("./support.cjs");

const DAY = 86400_000;
const dayFrom = n => { const d = new Date(Date.now() + n * DAY); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, "0")).join("-"); };
const [yesterday, today, tomorrow, later] = [-1, 0, 1, 9].map(dayFrom);
const task = (id, due = "", more = {}) => ({ id, project: "北辰光电", text: `事项 ${id}`, due, completedAt: 0, ...more });
const notes = Object.fromEntries(["北辰光电", "海若机器人"].map(name => [`Active Deals/${name}/plan.md`, { fields: { project: name } }]));
const copy = value => JSON.parse(JSON.stringify(value));
const PRIVATE = { "cdh-deal-hub:private-vault": "Personal" };
const STORE = "cdh-deal-hub:replicas-v1", PEER = "aaaaaaaa-0000-4000-8000-000000000001";

/** A personal vault that syncs between devices, with a count of what it publishes and announces. */
async function desk(t, followUps, options = {}) {
  const w = await plugin({ notes, data: { followUps }, modules: ["sharedState"], ...options, stored: { ...PRIVATE, ...options.stored } });
  t.after(w.close);
  w.keys = Object.fromEntries(w.hub.engine.getAllCompanies().map(c => [c.name, c.key]));
  w.list = name => w.hub.settings.followUps[w.keys[name]] ?? [];
  w.ref = (name, id) => ({ key: w.keys[name], item: w.list(name).find(a => a.id === id) });
  w.published = 0; w.announced = [];
  const { write } = w.app.vault.adapter;
  w.app.vault.adapter.write = (...args) => { w.published++; return write(...args); };
  w.hub.engine.on("actions-updated", keys => w.announced.push(typeof keys === "string" ? keys : [...keys].sort()));
  return w;
}
const docs = w => JSON.parse(w.store.values.get(STORE)).packets.map(p => p.doc);
/** What the same person's other device leaves in the sync folder after an edit. */
function elsewhere(w, seen, edit) {
  const before = w.api.project(seen).state, after = copy(before);
  edit(after.followUps);
  const doc = w.api.commitReplica({ schema: 1, actor: PEER, rows: {} }, seen, before, after);
  w.adapterFiles.set(`00-System/DealHub/personal-${PEER}.json`, { raw: JSON.stringify({ seq: 1, doc }), at: Date.now() + 5000 });
}

test("finishing several actions is one saved change, frees today's focus and can be undone completely", async t => {
  const start = { 北辰光电: [task("a", yesterday), task("b", today), task("c", later)], 海若机器人: [task("d", today)] };
  const w = await desk(t, start), [north, sea] = [w.keys["北辰光电"], w.keys["海若机器人"]];
  const { plan } = w.hub.work;
  for (const [key, id] of [[north, "a"], [north, "c"], [sea, "d"]]) plan.toggle(today, { key, id });
  plan.setTime(north, "b", today, "10:00", "waiting");
  const before = copy(w.hub.settings.followUps), untouched = w.ref("北辰光电", "c").item, focus = copy(plan.focus(today));

  const batch = await w.hub.updateFollowUps([w.ref("北辰光电", "a"), w.ref("北辰光电", "b"), w.ref("海若机器人", "d")], "toggle");
  assert.equal(batch.changes.length, 3);
  assert.deepEqual(batch.skipped, []);
  assert.equal(w.published, 1);
  assert.deepEqual(w.announced, [[north, sea].sort()]);
  assert.deepEqual(w.list("北辰光电").map(a => [a.id, !!a.completedAt]), [["c", false], ["a", true], ["b", true]]);
  assert.equal(w.ref("北辰光电", "c").item, untouched, "an open editor of another action stays valid");
  assert.deepEqual(copy(plan.focus(today)), [{ key: north, id: "c" }]);

  const undone = await w.hub.undoFollowUps(batch);
  assert.deepEqual(undone, { restored: 3, kept: 0, unpinned: 0, editing: [] });
  assert.equal(w.published, 2);
  assert.deepEqual(copy(w.hub.settings.followUps), before);
  assert.deepEqual(copy(plan.focus(today)), focus);
  assert.equal(plan.time(north, w.ref("北辰光电", "b").item), "10:00");
  assert.equal(plan.state(north, "b"), "waiting");
});

test("moving to tomorrow keeps each action's time, and undo returns both", async t => {
  const w = await desk(t, { 北辰光电: [task("a", yesterday), task("b", today)] }), key = w.keys["北辰光电"];
  const { plan } = w.hub.work;
  plan.setTime(key, "a", yesterday, "09:30");
  plan.setState(key, "b", "decision");
  const before = copy(w.hub.settings.followUps);
  const batch = await w.hub.updateFollowUps([w.ref("北辰光电", "a"), w.ref("北辰光电", "b")], "later");
  assert.deepEqual(w.list("北辰光电").map(a => [a.id, a.due]), [["a", tomorrow], ["b", tomorrow]]);
  assert.equal(plan.time(key, w.ref("北辰光电", "a").item), "09:30");
  assert.equal(plan.state(key, "b"), "decision");
  await w.hub.undoFollowUps(batch);
  assert.deepEqual(copy(w.hub.settings.followUps), before);
  assert.equal(plan.time(key, w.ref("北辰光电", "a").item), "09:30");
  // A local label or time chosen after the batch is newer than what the batch remembers, and follows the action back.
  const second = await w.hub.updateFollowUps([w.ref("北辰光电", "a")], "later");
  plan.setState(key, "a", "waiting");
  assert.equal((await w.hub.undoFollowUps(second)).restored, 1);
  assert.deepEqual([plan.state(key, "a"), plan.time(key, w.ref("北辰光电", "a").item)], ["waiting", "09:30"]);
  const third = await w.hub.updateFollowUps([w.ref("北辰光电", "a")], "later");
  plan.setTime(key, "a", tomorrow, "15:00");
  assert.equal((await w.hub.undoFollowUps(third)).restored, 1);
  assert.deepEqual([plan.state(key, "a"), plan.time(key, w.ref("北辰光电", "a").item)], ["waiting", "15:00"]);
  const fourth = await w.hub.updateFollowUps([w.ref("北辰光电", "b")], "later");
  plan.setTime(key, "b", tomorrow, "16:00", "decision");
  assert.equal((await w.hub.undoFollowUps(fourth)).restored, 1);
  assert.equal(plan.time(key, w.ref("北辰光电", "b").item), "16:00", "also when the action had no time before");
  plan.setTime(key, "b", later, "17:00"); // left over from another day, for example after a change on another device
  await w.hub.undoFollowUps(await w.hub.updateFollowUps([w.ref("北辰光电", "b")], "later"));
  assert.equal(plan.time(key, w.ref("北辰光电", "b").item), "", "a time that did not apply does not start to");
});

test("undo leaves an action alone while it is open for editing", async t => {
  const w = await desk(t, { 北辰光电: [task("a", today), task("b", today)] });
  const batch = await w.hub.updateFollowUps(["a", "b"].map(id => w.ref("北辰光电", id)), "later");
  w.hub.isEditing = (_key, id) => id === "a";
  const { editing, ...counts } = await w.hub.undoFollowUps(batch);
  assert.deepEqual([counts, editing.map(change => change.id)], [{ restored: 1, kept: 0, unpinned: 0 }, ["a"]]);
  assert.deepEqual([w.ref("北辰光电", "a").item.due, w.ref("北辰光电", "b").item.due], [tomorrow, today]);
});

test("ticking an action opens another device's file only after that has changed", async t => {
  const w = await desk(t, { 北辰光电: ["a", "b", "c", "d"].map(id => task(id, today)) }), key = w.keys["北辰光电"], { adapter } = w.app.vault, { read } = adapter;
  let opened = 0;
  adapter.read = path => { if (path.includes(PEER)) opened++; return read(path); };
  const tick = id => w.hub.updateFollowUps([w.ref("北辰光电", id)], "toggle");
  await tick("a");
  elsewhere(w, docs(w), items => { items[key].find(a => a.id === "d").text = "另一台改的"; });
  await tick("b");
  assert.deepEqual([opened, w.ref("北辰光电", "d").item.text], [1, "另一台改的"]);
  // A file that iCloud has taken off this Mac would have to be downloaded for every tick.
  await tick("c");
  assert.equal(opened, 1);
});

test("whatever changed since the list was drawn is left alone and named", async t => {
  const w = await desk(t, { 北辰光电: ["edited", "gone", "remote", "disputed", "typing", "fine"].map(id => task(id, today)) });
  const key = w.keys["北辰光电"], refs = w.list("北辰光电").map(item => ({ key, item }));
  const pick = id => refs.find(r => r.item.id === id);
  await w.hub.updateFollowUp(key, { kind: "save", previous: pick("edited").item, text: "改过", due: today });
  await w.hub.updateFollowUp(key, { kind: "remove", previous: pick("gone").item });
  const seen = docs(w);
  await w.hub.updateFollowUp(key, { kind: "save", previous: w.ref("北辰光电", "disputed").item, text: "这台改的", due: today });
  // Both edits below are in the sync folder but have not been read here yet.
  elsewhere(w, seen, items => { for (const a of items[key]) if (a.id === "remote" || a.id === "disputed") a.text = "另一台改的"; });
  refs[refs.indexOf(pick("disputed"))] = w.ref("北辰光电", "disputed");
  w.hub.isEditing = (_key, id) => id === "typing";

  const batch = await w.hub.updateFollowUps(refs, "toggle");
  assert.deepEqual(batch.changes.map(c => c.id), ["fine"]);
  assert.deepEqual(Object.fromEntries(batch.skipped.map(s => [s.ref.item.id, s.reason])),
    { edited: "changed", gone: "changed", remote: "changed", disputed: "conflict", typing: "editing" });
  assert.equal(w.ref("北辰光电", "remote").item.text, "另一台改的");
  assert.equal(w.ref("北辰光电", "edited").item.completedAt, 0);
});

test("undo leaves later changes alone and says how many", async t => {
  const w = await desk(t, { 北辰光电: ["a", "b", "c"].map(id => task(id, today)) }), key = w.keys["北辰光电"], { plan } = w.hub.work;
  for (const id of ["a", "b", "c"]) plan.toggle(today, { key, id });
  const batch = await w.hub.updateFollowUps(["a", "b", "c"].map(id => w.ref("北辰光电", id)), "toggle");
  await w.hub.updateFollowUps([w.ref("北辰光电", "a")], "toggle");
  await w.hub.updateFollowUp(key, { kind: "save", text: "新的一件", due: today });
  await w.hub.updateFollowUp(key, { kind: "save", text: "新的两件", due: today });
  for (const text of ["新的一件", "新的两件"]) plan.toggle(today, { key, id: w.list("北辰光电").find(a => a.text === text).id });
  const undone = await w.hub.undoFollowUps(batch);
  assert.deepEqual(undone, { restored: 2, kept: 1, unpinned: 1, editing: [] });
  assert.equal(w.list("北辰光电").filter(a => !a.completedAt).length, 5);
  assert.equal(plan.focus(today).length, 3);
  assert.deepEqual(await w.hub.undoFollowUps(batch), { restored: 0, kept: 3, unpinned: 0, editing: [] });
});

test("a refused save changes nothing on screen, in storage or in the focus list", async t => {
  const w = await desk(t, { 北辰光电: [task("a", today)] }), key = w.keys["北辰光电"];
  w.hub.work.plan.toggle(today, { key, id: "a" });
  const before = copy(w.hub.settings.followUps), saved = w.store.values.get(STORE);
  w.store.limit = 10;
  await assert.rejects(w.hub.updateFollowUps([w.ref("北辰光电", "a")], "toggle"), /存储空间/);
  assert.deepEqual(copy(w.hub.settings.followUps), before);
  assert.equal(w.store.values.get(STORE), saved);
  assert.equal(w.hub.work.plan.focus(today).length, 1);
  assert.deepEqual(w.announced, []);
});

test("a team vault that shares only the board keeps the same batch and undo on this Mac", async t => {
  const actor = "bbbbbbbb-0000-4000-8000-000000000002";
  const followUps = { 北辰光电: [task("a", today), task("b", today)] };
  const w = await desk(t, {}, { name: "Team Vault", roots: ["10-Ada", "20-Lin"], stored: {
    [STORE]: { actor, channel: "cccccccc-0000-4000-8000-000000000003", dirty: false, paused: false, scope: "stages",
      packets: [{ seq: 1, doc: { schema: 1, actor, rows: {} }, board: { revision: 1, received: {}, platform: "Mac" } }] },
    "cdh-deal-hub:local-annotations": { pinnedCompanies: [], companyMemos: {}, followUps } } });
  assert.equal(w.hub.devices.stageOnly, true);
  const local = () => JSON.parse(w.store.values.get("cdh-deal-hub:local-annotations")).followUps;
  const shared = w.store.values.get(STORE);
  const refs = Object.entries(w.hub.settings.followUps).flatMap(([key, list]) => list.map(item => ({ key, item })));
  const batch = await w.hub.updateFollowUps(refs, "toggle");
  assert.equal(local()["北辰光电"].filter(a => a.completedAt).length, 2);
  await w.hub.undoFollowUps(batch);
  assert.deepEqual(local(), followUps);
  assert.equal(w.store.values.get(STORE), shared, "nothing about actions reaches the shared board");
  assert.equal(w.published, 0);
});

test("several new actions are added in one change with their sources, and undo removes only the untouched ones", async t => {
  const w = await desk(t, { 北辰光电: [task("a", later)] }), [north, sea] = [w.keys["北辰光电"], w.keys["海若机器人"]];
  const source = { path: "Active Deals/北辰光电/plan.md", label: "计划", mtime: 5 };
  const batch = await w.hub.addFollowUps([
    { key: north, text: "  核对交付时间 ", due: tomorrow, source }, { key: north, text: "约第二次访谈", due: "" }, { key: sea, text: "要样机参数", due: today }]);
  assert.equal(w.published, 1);
  assert.deepEqual(w.announced, [[north, sea].sort()]);
  assert.deepEqual(w.list("北辰光电").map(a => [a.text, a.due, a.project]), [["核对交付时间", tomorrow, "北辰光电"], ["事项 a", later, "北辰光电"], ["约第二次访谈", "", "北辰光电"]]);
  const added = w.list("北辰光电")[0];
  assert.deepEqual(copy(added.source), source);
  assert.equal(w.hub.work.locations.get(north, added).path, source.path);
  w.hub.work.plan.setState(north, added.id, "waiting");
  await w.hub.updateFollowUp(sea, { kind: "save", previous: w.list("海若机器人")[0], text: "要样机参数和报价", due: today });
  assert.deepEqual(await w.hub.undoFollowUps(batch), { restored: 2, kept: 1, unpinned: 0, editing: [] });
  assert.deepEqual(w.list("北辰光电").map(a => a.id), ["a"]);
  assert.equal(w.hub.work.locations.get(north, added), undefined);
  assert.equal(w.hub.work.plan.state(north, added.id), "doing");
  assert.equal(w.list("海若机器人").length, 1);
  const before = copy(w.hub.settings.followUps);
  await assert.rejects(w.hub.addFollowUps([{ key: north, text: "好的", due: "" }, { key: north, text: "  ", due: "" }]), /行动/);
  assert.deepEqual(copy(w.hub.settings.followUps), before);
});

test("undo after midnight puts the newest pins back first and never stores a third day", () => {
  const { DayPlan } = load(["dayPlan"]), app = storage(), plan = new DayPlan(app, "general");
  const [first, second] = ["1", "2"].map(id => ({ key: "north", id }));
  plan.toggle("2026-12-28", first);
  plan.toggle("2026-12-29", second);
  const before = plan.snapshot;
  const changes = [first, second].map(({ key, id }) => ({ key, id, before: task(id), after: task(id, "", { completedAt: 5 }) }));
  plan.apply(changes);
  const taken = [before, plan.snapshot];
  plan.toggle("2026-12-30", { key: "sea" });
  assert.equal(plan.restore(taken, changes), 1);
  assert.deepEqual(copy(plan.focus("2026-12-29")), [second]);
  const reopened = new DayPlan(app, "general");
  assert.deepEqual(["2026-12-28", "2026-12-29", "2026-12-30"].map(day => reopened.focus(day).length), [0, 1, 1]);
});
