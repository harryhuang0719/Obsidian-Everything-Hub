// The form of an action: what counts as a draft, and that nothing written in it is ever lost.
const test = require("node:test");
const assert = require("node:assert/strict");
const { archive, task, dayFrom } = require("./desk.cjs");
const { settle, wait, docs, elsewhere } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");

const PLAN = "Active Deals/北辰光电/plan.md", UNSAVED = /有未保存的修改，请先保存或取消/;
const done = (id, days) => task(id, dayFrom(days), { completedAt: Date.now() - 1000 });

const synced = { modules: ["sharedState"] };

/** Another device's change arrives, and the archive is drawn again as soon as nobody types in it. */
async function arrives(w, change) {
  elsewhere(w, docs(w), lists => { lists[w.project] = change(lists[w.project]); });
  w.screen.document.activeElement.blur();
  await w.hub.pullDevices(true);
  await wait(200);
}
const change = (id, more) => list => list.map(item => item.id === id ? { ...item, ...more } : item);

test("an action whose form was only looked at can be finished, one by one or with all the others", async t => {
  const w = await archive(t);
  w.show();
  w.edit("事项 late");
  assert.equal(w.field("text").value, "事项 late");
  assert.equal(w.draft(), false, "nothing was written, so there is no draft to point at");
  w.shut();
  w.press(w.check("事项 late"));
  await settle();
  assert.match(w.toast(), /已完成「事项 late」/);
  assert.equal(w.api.notices.length, 0);
  w.show();
  w.edit("事项 today");
  w.shut();
  const batch = await w.hub.updateFollowUps(["today", "next"].map(id => ({ key: w.project, item: w.item(id) })), "toggle");
  assert.equal(batch.skipped.length, 0);
  assert.deepEqual(w.open_(), ["someday"]);
});

for (const [name, value, back] of [["text", "事项 late，等样品", "事项 late"], ["date", dayFrom(4), dayFrom(-2)], ["time", "09:30", ""], ["state", "waiting", "doing"]]) {
  test(`a change to the ${name} makes the form a draft until it is taken back`, async t => {
    const w = await archive(t);
    w.show();
    w.edit("事项 late");
    w.put(name, value);
    assert.equal(w.draft(), true);
    w.shut();
    w.press(w.check("事项 late"));
    await settle();
    assert.ok(w.open_().includes("late"));
    assert.match(w.api.notices.at(-1), UNSAVED);
    assert.equal(w.field(name).value, value, "the archive is open again and shows what is not saved yet");
    assert.equal(w.screen.document.activeElement, w.field("text"));
    w.put(name, back);
    assert.equal(w.draft(), false);
    w.shut();
    w.press(w.check("事项 late"));
    await settle();
    assert.ok(!w.open_().includes("late"));
  });
}

test("a button for the date makes a draft too", async t => {
  const w = await archive(t);
  w.show();
  w.edit("事项 today");
  button(w.form(), "明天").click();
  assert.equal(w.draft(), true);
  button(w.form(), "今天").click();
  assert.equal(w.draft(), false);
});

test("looking at one action does not keep the next one from being edited, a change to it does", async t => {
  const w = await archive(t);
  w.show();
  w.edit("事项 late");
  w.edit("事项 next");
  assert.equal(w.field("text").value, "事项 next");
  assert.equal(w.api.notices.length, 0);
  w.put("text", "事项 next，改期");
  w.edit("事项 next");
  assert.equal(w.api.notices.length, 0, "its own form is the right place already");
  w.edit("事项 late");
  assert.equal(w.field("text").value, "事项 next，改期");
  assert.match(w.api.notices.at(-1), /请先保存或取消正在编辑的行动/);
  w.shut();
  w.view.openAction(w.project, "someday"); // from the menu of the day page
  assert.equal(w.field("text").value, "事项 next，改期", "the reader is taken to the draft that is in the way");
  assert.equal(w.screen.document.activeElement, w.field("text"));
});

test("the timeline of a project leads to the draft that is in the way as well", async t => {
  const w = await archive(t);
  w.show("timeline");
  w.edit("事项 late");
  w.put("text", "事项 late，补充");
  const title = [...w.drawer.querySelectorAll(".cdh-trail-title")].find(el => text(el).includes("事项 next"));
  title.focus();
  title.click();
  assert.equal(w.screen.document.activeElement, w.field("text"));
  assert.equal(w.field("text").value, "事项 late，补充");
});

test("adding an action gives an empty form, also when another one was only looked at", async t => {
  const w = await archive(t);
  w.show();
  w.edit("事项 late");
  w.drawer.querySelector(".cdh-action-add").click();
  assert.equal(w.field("text").value, "");
  assert.equal(w.draft(), false);
  w.edit("事项 next");
  assert.equal(w.field("text").value, "事项 next");
  w.put("text", "事项 next，改期");
  w.drawer.querySelector(".cdh-action-add").click();
  assert.equal(w.field("text").value, "事项 next，改期", "what was typed stays");
});

test("a form that was started from an update is a draft, although its text was suggested", async t => {
  const w = await archive(t);
  w.view.actions.start(w.project, { path: PLAN, label: "周会", mtime: 1 });
  w.show();
  assert.equal(w.field("text").value, "跟进：周会");
  assert.equal(w.draft(), true);
  w.edit("事项 late");
  assert.equal(w.field("text").value, "跟进：周会");
});

test("a form without changes follows its action, and can still be saved", async t => {
  const w = await archive(t, synced);
  w.hub.work.plan.setTime(w.project, "late", dayFrom(-2), "15:00");
  w.show();
  w.edit("事项 late");
  assert.equal(w.field("time").value, "15:00");
  await arrives(w, change("late", { text: "事项 late，另一台设备改过" }));
  assert.deepEqual(["text", "time"].map(name => w.field(name).value), ["事项 late，另一台设备改过", "15:00"]);
  assert.equal(w.draft(), false);
  w.put("text", "事项 late，已约");
  await w.save();
  assert.deepEqual([w.item("late").text, w.clock("late")], ["事项 late，已约", "15:00"]);
});

for (const [what, edit] of [["changed", change("late", { text: "另一台设备写的" })], ["finished", change("late", { completedAt: Date.now() })], ["removed", list => list.filter(item => item.id !== "late")]]) {
  test(`what was written in a form stays there when its action is ${what} elsewhere, and does not overwrite that`, async t => {
    const w = await archive(t, synced);
    w.show();
    w.edit("事项 late");
    w.put("text", "事项 late，写了一段");
    await arrives(w, edit);
    const now = JSON.stringify(w.item("late"));
    assert.doesNotMatch(now ?? "", /"text":"事项 late","due":"[^"]+","completedAt":0/, "the change has arrived");
    assert.equal(w.field("text").value, "事项 late，写了一段");
    await w.save();
    assert.match(text(w.form()), /已在其他窗口修改/);
    assert.equal(w.field("text").value, "事项 late，写了一段", "it can still be copied");
    assert.equal(w.form().inert, false);
    assert.equal(JSON.stringify(w.item("late")), now);
  });
  if (what !== "changed") test(`a form without changes goes when its action is ${what} elsewhere`, async t => {
    const w = await archive(t, synced);
    w.show();
    w.edit("事项 late");
    await arrives(w, edit);
    assert.equal(w.form(), null);
  });
}

test("finishing or reopening an action in the archive takes its unchanged form away", async t => {
  const w = await archive(t, { followUps: { 北辰光电: [task("late", dayFrom(-2)), done("old", -3)] } });
  w.show();
  w.edit("事项 late");
  w.press(w.line("事项 late").querySelector(".cdh-task-check"));
  await settle();
  assert.ok(w.item("late").completedAt);
  assert.equal(w.form(), null);
  w.edit("事项 old");
  assert.equal(w.field("text").value, "事项 old", "a finished one can be edited too");
  w.press(w.line("事项 old").querySelector(".cdh-task-check"));
  await settle();
  assert.equal(w.item("old").completedAt, 0);
  assert.equal(w.form(), null);
});

test("the state is the one the reader chose last, in the menu or in the form", async t => {
  const w = await archive(t);
  w.show();
  w.edit("事项 late");
  w.more("事项 late")("改为等回复");
  assert.equal(w.field("state").value, "waiting");
  assert.equal(w.draft(), false);
  w.put("text", "事项 late，等客户");
  w.more("事项 late")("改为待决策");
  assert.equal(w.field("text").value, "事项 late，等客户");
  // A tap on a phone leaves the keyboard in the form, which is then not drawn again and still shows the old state.
  w.field("text").focus();
  w.hub.work.plan.setState(w.project, "late", "waiting");
  w.hub.engine.trigger("plan-updated", w.project, true);
  assert.equal(w.field("state").value, "decision");
  w.put("state", "doing");
  w.put("state", "decision");
  await w.save();
  assert.deepEqual([w.item("late").text, w.state("late")], ["事项 late，等客户", "decision"]);
});

test("editing from a menu that stayed open while the list was drawn again shows that form, and keeps what is typed", async t => {
  const w = await archive(t);
  w.hub.work.plan.setTime(w.project, "next", dayFrom(3), "15:00");
  w.view.restoreProject({ kind: "project", key: w.project, tab: "notes", top: 0, desk: true });
  w.edit("事项 late");
  const file = w.files.get(PLAN); // the note next to the workspace is saved
  Object.assign(file.stat, { mtime: Date.now(), size: 321 });
  w.emit("modify", file);
  w.changed(file);
  await wait(700);
  const row = w.line("事项 next"), choose = w.more("事项 next");
  await wait(400);
  assert.equal(row.isConnected, false, "the menu belongs to a row that is gone");
  choose("编辑内容与日期");
  assert.ok(w.view.rootEl.classList.contains("cdh-work-mode"), "the workspace stays");
  assert.deepEqual([w.field("text").value, w.field("time").value], ["事项 next", "15:00"]);
  assert.equal(w.screen.document.activeElement, w.field("text"));
  w.put("text", "事项 next，写了很长的一段话");
  assert.ok(w.hub.isEditing(w.project, "next"));
  w.view.closeCompanyDrawer();
  w.show();
  assert.equal(w.field("text").value, "事项 next，写了很长的一段话");
});

for (const [what, open] of [["another action", w => w.edit("事项 next")], ["a new action", w => w.drawer.querySelector(".cdh-action-add").click()]]) {
  test(`${what} cannot be opened in the place of a form that is just being saved`, async t => {
    const w = await archive(t), { adapter } = w.app.vault, { write } = adapter;
    adapter.write = async (...args) => { await wait(300); return write(...args); }; // iCloud takes a moment
    w.show();
    w.edit("事项 late");
    w.field("remove").click();
    w.field("remove").click();
    await wait(50);
    assert.equal(w.form().inert, true);
    open(w);
    assert.equal(w.field("text").value, "事项 late");
    assert.equal(w.form().inert, true);
    await wait(700);
    assert.equal(w.item("late"), undefined);
    assert.equal(w.form(), null);
  });
}

for (const [what, again] of [["choosing the same action once more", (w, title) => w.edit(title)], ["a change to the list", w => w.hub.engine.trigger("actions-updated", w.project)]]) {
  test(`a form that is being saved takes no text, also when ${what} draws it again`, async t => {
    const w = await archive(t), { adapter } = w.app.vault, { write } = adapter;
    adapter.write = async (...args) => { await wait(300); return write(...args); };
    w.show();
    w.edit("事项 late");
    w.put("text", "事项 late，已约");
    w.field("save").click();
    await wait(50);
    again(w, "事项 late");
    assert.equal(w.field("text").value, "事项 late，已约");
    assert.equal(w.form().inert, true);
    await wait(700);
    assert.equal(w.item("late").text, "事项 late，已约");
    assert.equal(w.form(), null);

    w.edit("事项 next");
    w.put("text", "事项 next，改期");
    void w.hub.togglePinCompany(w.project); // on its way first, so the form has to wait
    w.field("save").click();
    await wait(50);
    again(w, "事项 next");
    w.store.limit = 10; // no room left on this device
    await wait(700);
    assert.match(w.api.notices.at(-1), /行动未保存：.*存储空间/);
    assert.equal(w.item("next").text, "事项 next");
    assert.equal(w.field("text").value, "事项 next，改期");
    assert.ok(!w.form().inert, "it can be saved again");
    w.store.limit = Infinity;
    w.field("save").click();
    await wait(700);
    assert.equal(w.item("next").text, "事项 next，改期");
  });
}

test("a refused tick next to the open archive leaves its tab and filter alone", async t => {
  const w = await archive(t);
  Object.defineProperty(w.view.rootEl, "clientWidth", { value: 1400 }); // room for both side by side
  w.show("timeline");
  const filter = () => w.drawer.querySelector(".cdh-library-controls input");
  filter().value = "纪要";
  filter().dispatchEvent(new w.screen.window.Event("input", { bubbles: true }));
  await wait(400);
  w.edit("事项 late");
  w.put("text", "事项 late，补充");
  w.press(w.check("事项 late"));
  await settle();
  assert.equal(w.screen.document.activeElement, w.field("text"));
  assert.deepEqual([w.field("text").value, w.view.detailTab, filter().value], ["事项 late，补充", "timeline", "纪要"]);
});

test("a draft in another tab of the hub is named as such, and no empty form is opened for it", async t => {
  const w = await archive(t), first = w.view.leaf, leaf = { app: w.app, view: null, setViewState: async () => {} };
  const view = leaf.view = new w.api.DealHubView(leaf, w.hub);
  w.app.workspace.getLeavesOfType = type => type === w.api.VIEW_TYPE_HUB ? [first, leaf] : [];
  await view.onOpen();
  t.after(() => view.onClose());
  view.switchTab("today");
  w.show();
  w.edit("事项 late");
  w.put("text", "事项 late，写在第一个标签页");
  const row = [...view.containerEl.querySelectorAll(".cdh-body .cdh-action-row")].find(el => text(el).includes("事项 late"));
  w.press(row.querySelector(".cdh-task-check"));
  await settle();
  assert.match(w.api.notices.at(-1), /在另一个工作台标签页里有未保存的修改/);
  assert.equal(view.containerEl.querySelector(".cdh-action-editor"), null);
});

test("finished actions are only unfolded in the archive where one was just finished", async t => {
  const w = await archive(t, { followUps: { 北辰光电: ["late", "today", "next"].map((id, i) => task(id, dayFrom(i - 1))),
    海若机器人: [{ ...done("old", 0), project: "海若机器人" }] } });
  const toggle = () => w.drawer.querySelector(".cdh-completed-toggle"), open = () => toggle().getAttribute("aria-expanded");
  const tick = async id => { w.press(w.line(`事项 ${id}`).querySelector(".cdh-task-check")); await settle(); };
  w.press(w.check("事项 late"));
  await settle();
  w.show();
  assert.equal(open(), "false", "it was finished on the day page");
  w.edit("事项 today");
  w.put("text", "事项 today，补充");
  await tick("today");
  assert.match(w.api.notices.at(-1), UNSAVED);
  w.show();
  assert.equal(open(), "false", "nothing was finished");
  toggle().click();
  await tick("today");
  w.show();
  assert.equal(open(), "true", "the reader had opened it");
  toggle().click();
  button(w.form(), "取消").click();
  await tick("next");
  assert.equal(open(), "true", "here the row would be gone otherwise");
  w.view.openCompanyDrawer(w.key("海若机器人"));
  assert.equal(open(), "false");
});
