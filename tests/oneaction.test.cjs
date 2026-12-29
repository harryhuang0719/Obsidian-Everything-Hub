const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, dayFrom } = require("./desk.cjs");
const { settle, wait } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");

async function day(t, options) {
  const w = await desk(t, { ui: true, rows: [], ...options });
  w.root = await w.open("today");
  w.row = title => [...w.root.querySelectorAll(".cdh-action-row")].find(el => text(el).includes(title));
  w.check = title => w.row(title).querySelector(".cdh-task-check");
  w.toast = () => { const el = w.root.querySelector(".cdh-toast"); return el.classList.contains("is-hidden") ? "" : text(el); };
  w.open_ = () => w.hub.settings.followUps[w.key("北辰光电")].filter(a => !a.completedAt).map(a => a.id).sort();
  w.press = (el, options) => el.dispatchEvent(new w.screen.window.MouseEvent("click", { bubbles: true, detail: 1, ...options }));
  return w;
}

test("finishing one action offers an undo that brings it back where it was", async t => {
  const w = await day(t);
  w.press(w.check("事项 late"));
  await settle();
  assert.deepEqual(w.open_(), ["next", "someday", "today"]);
  assert.equal(w.row("事项 late"), undefined);
  assert.match(w.toast(), /已完成「事项 late」.*撤销/);
  button(w.root.querySelector(".cdh-toast"), "撤销").click();
  await settle();
  assert.deepEqual(w.open_(), ["late", "next", "someday", "today"]);
  assert.ok(w.row("事项 late"));
  assert.equal(w.toast(), "");
});

test("moving one action to tomorrow can be undone too", async t => {
  const w = await day(t);
  w.press(w.row("事项 late").querySelector(".cdh-task-later"));
  await settle();
  assert.match(w.toast(), new RegExp(`已移到 ${dayFrom(1).slice(5)}「事项 late」`));
  button(w.root.querySelector(".cdh-toast"), "撤销").click();
  await settle();
  assert.equal(w.hub.settings.followUps[w.key("北辰光电")].find(a => a.id === "late").due, dayFrom(-2));
});

for (const [how, one, two] of [["mouse", { clientX: 5, clientY: 40 }, { clientX: 5, clientY: 80 }], ["keyboard", { detail: 0 }, { detail: 0 }]]) {
  test(`two actions of one project ticked right after each other by ${how} are both finished`, async t => {
    const w = await day(t);
    const [first, second] = [w.check("事项 late"), w.check("事项 today")];
    w.press(first, one);
    w.press(second, two);
    await settle();
    assert.deepEqual(w.open_(), ["next", "someday"]);
  });
}

test("the second half of a double click never finishes the action that moved under the pointer", async t => {
  const w = await day(t);
  w.press(w.check("事项 late"), { clientX: 20, clientY: 40 });
  await new Promise(done => setTimeout(done, 60));
  assert.equal(w.row("事项 late"), undefined, "the list has already moved up");
  w.press(w.check("事项 today"), { clientX: 20, clientY: 40, detail: 2 });
  w.press(w.check("事项 today"), { clientX: 21, clientY: 42 }); // a double tap on a phone counts one by one
  await settle();
  w.press(w.check("事项 today"), { clientX: 20, clientY: 40, detail: 2 }); // some people double-click slowly
  await settle();
  assert.deepEqual(w.open_(), ["next", "someday", "today"]);
  w.press(w.check("事项 today"), { clientX: 20, clientY: 40 });
  await settle();
  assert.deepEqual(w.open_(), ["next", "someday"], "a deliberate click later on counts");
});

test("an action that changed since it was drawn is left alone, and the reason is given", async t => {
  const w = await day(t);
  const key = w.key("北辰光电"), check = w.check("事项 late");
  const list = w.hub.settings.followUps[key];
  await w.hub.updateFollowUp(key, { kind: "save", text: "改过的事项", due: dayFrom(0), previous: list.find(a => a.id === "late") });
  w.press(check);
  await settle();
  assert.ok(w.open_().includes("late"));
  assert.equal(w.toast(), "");
  assert.match(w.api.notices.at(-1), /刚有改动/);
});

test("undo leaves an action alone that was edited after it was finished", async t => {
  const w = await day(t);
  const key = w.key("北辰光电");
  w.press(w.check("事项 late"));
  await settle();
  await w.hub.updateFollowUp(key, { kind: "save", text: "补充结论", due: "", previous: w.hub.settings.followUps[key].find(a => a.id === "late") });
  button(w.root.querySelector(".cdh-toast"), "撤销").click();
  await settle();
  assert.ok(!w.open_().includes("late"));
  assert.match(w.api.notices.at(-1), /之后又有改动，没有撤销/);
});

/** The bar stays for less than a second instead of twelve. */
function hurry(w) {
  const { window } = w.screen, { setTimeout } = window;
  window.setTimeout = (run, ms, ...rest) => setTimeout.call(window, run, ms === 12_000 ? 900 : ms, ...rest);
}

test("undo waits for an action that is open for editing, for as long as that takes", async t => {
  const w = await day(t), { isEditing } = w.hub, toast = w.root.querySelector(".cdh-toast");
  hurry(w);
  w.press(w.row("事项 late").querySelector(".cdh-task-later"));
  await settle();
  w.hub.isEditing = () => true; // the form is opened to look at the new date
  button(toast, "撤销").click();
  await settle();
  assert.match(w.api.notices.at(-1), /正在编辑，关闭后可以再撤销/);
  await wait(900);
  w.hub.isEditing = isEditing; // and closed without a change
  button(toast, "撤销").click();
  await settle();
  assert.equal(w.hub.settings.followUps[w.key("北辰光电")].find(a => a.id === "late").due, dayFrom(-2));
  assert.equal(w.toast(), "");
});

test("an undo that could not be saved can be tried again at any time, and a later bar still goes away by itself", async t => {
  const w = await day(t), { undoFollowUps } = w.hub, toast = w.root.querySelector(".cdh-toast");
  hurry(w);
  w.press(w.check("事项 late"));
  await settle();
  w.hub.undoFollowUps = async () => { throw new Error("磁盘已满"); };
  button(toast, "撤销").click();
  await wait(1200);
  assert.match(w.api.notices.at(-1), /撤销未保存：磁盘已满/);
  w.hub.undoFollowUps = undoFollowUps;
  button(toast, "撤销").click();
  await settle();
  assert.deepEqual(w.open_(), ["late", "next", "someday", "today"]);
  // The answer for one bar comes when the next one is already there.
  let refuse;
  w.press(w.check("事项 late"));
  await settle();
  w.hub.undoFollowUps = () => new Promise(done => { refuse = done; });
  button(toast, "撤销").click();
  w.press(w.check("事项 today"), { clientX: 20, clientY: 200 });
  await settle();
  refuse({ restored: 0, kept: [], editing: ["事项 late"] });
  assert.match(w.toast(), /事项 today/);
  await wait(900);
  assert.equal(w.toast(), "");
});

test("in a project's own list the keyboard stays in the list after finishing an action", async t => {
  const w = await day(t);
  w.view.openCompanyDrawer(w.key("北辰光电"));
  const drawer = w.root.querySelector(".cdh-drawer");
  const check = [...drawer.querySelectorAll(".cdh-action-row")].find(el => text(el).includes("事项 next")).querySelector(".cdh-task-check");
  check.focus();
  w.press(check, { detail: 0 });
  await settle();
  assert.deepEqual(w.open_(), ["late", "someday", "today"]);
  assert.ok(w.screen.document.activeElement.classList.contains("cdh-action-add"));
  assert.match(w.toast(), /已完成「事项 next」/);
});
