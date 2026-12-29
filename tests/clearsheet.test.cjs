const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, task, dayFrom, MINUTES, assistant } = require("./desk.cjs");
const { settle, wait } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");
const { ios } = require("./support.cjs");

async function sheet(t, options) {
  const w = await desk(t, { ui: true, ...options });
  w.root = await w.open("today");
  w.top = () => w.screen.modals.at(-1)?.modalEl;
  w.group = name => [...w.top().querySelectorAll(".cdh-clear-group")].find(el => text(el.querySelector(".cdh-clear-head")).startsWith(name));
  w.row = title => [...w.top().querySelectorAll(".cdh-clear-row")].find(el => text(el).includes(title));
  w.box = title => w.row(title).querySelector("input[type=checkbox]");
  w.ticked = () => [...w.top().querySelectorAll(".cdh-clear-row")].filter(el => el.querySelector("input")?.checked).map(el => text(el.querySelector(".cdh-clear-title")));
  w.go = () => w.top().querySelector(".cdh-clear-run");
  w.start = async () => { button(w.root, "收尾").click(); await wait(20); return w.top(); };
  return w;
}
const key = w => w.key("北辰光电");
const openActions = w => w.hub.settings.followUps[key(w)].filter(a => !a.completedAt && a.due && a.due <= dayFrom(0)).map(a => a.id);

test("the day bar counts what waits and opens a list in which only the safe rows are ticked", async t => {
  const w = await sheet(t);
  const entry = button(w.root.querySelector(".cdh-day-brief"), "收尾");
  assert.match(text(entry), /9$/);
  await w.start();
  assert.equal(text(w.top().querySelector(".modal-title")), "一键收尾");
  assert.deepEqual(w.ticked(), ["事项 late", "事项 today", "北辰光电交流", "内部例会", "海若机器人", "北辰光电", "空白.md"]);
  assert.match(text(w.row("北辰光电交流")), /关联《交流纪要》/);
  assert.match(text(w.row("内部例会")), /无需归档.*只有标题/);
  assert.match(text(w.row("空白.md")), /没有正文/);
  assert.equal(w.row("云岫来访").querySelector("input"), null, "a meeting that needs a person cannot be ticked");
  assert.ok(button(w.row("云岫来访"), "核对"));
  assert.equal(w.box("访谈.md").checked, false);
  assert.match(text(w.top()), /1 场会议刚结束，等纪要/);
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /完成 2 项行动 · 关联 1 场会议 · 1 场会议无需归档 · 2 个项目动态标为已读 · 1 件文件不再提示/);
  assert.equal(text(w.go()), "处理 7 件");
  assert.deepEqual(openActions(w), ["late", "today"], "opening the list changes nothing");
});

test("one click handles the ticked rows, says what happened, and undo brings all of it back", async t => {
  const w = await sheet(t);
  await w.start();
  w.go().click();
  w.go()?.click();
  await settle();
  assert.match(text(w.top()), /2 项行动已完成.*1 场会议已关联纪要.*1 场会议设为无需归档.*2 个项目的动态已读.*1 件文件不再提示/);
  assert.deepEqual(openActions(w), []);
  assert.equal(w.hub.inbox.dismissed, 1);
  assert.match(text(button(w.root.querySelector(".cdh-day-brief"), "收尾")), /2$/, "the page behind the list is up to date");
  button(w.top(), "撤销").click();
  await settle();
  assert.match(text(w.top()), /已撤销/);
  assert.deepEqual(openActions(w), ["late", "today"]);
  assert.equal(w.ticked().length, 7);
  assert.match(text(button(w.root.querySelector(".cdh-day-brief"), "收尾")), /9$/);
});

test("what could not be undone yet is still offered, and the rest is no longer claimed as done", async t => {
  const w = await sheet(t), { isEditing } = w.hub, due = () => w.hub.settings.followUps[key(w)].find(a => a.id === "today").due;
  await w.start();
  button(w.group("行动"), "顺延到明天").click();
  w.go().click();
  await settle();
  w.hub.isEditing = (_key, id) => id === "today";
  button(w.top(), "撤销").click();
  await settle();
  assert.match(text(w.top().querySelector(".cdh-clear-note")), /1 项行动有未保存的修改，取消后可以再撤销：北辰光电/);
  assert.equal(due(), dayFrom(1));
  assert.doesNotMatch(text(w.top().querySelector(".cdh-clear-last")), /会议|顺延/);
  w.hub.isEditing = isEditing;
  button(w.top(), "撤销").click();
  await settle();
  assert.equal(due(), dayFrom(0));
  assert.equal(button(w.top(), "撤销"), undefined);
});

test("ticks and the action choice are followed exactly", async t => {
  const w = await sheet(t);
  await w.start();
  w.box("事项 late").click();
  assert.equal(w.group("行动").querySelector(".cdh-clear-head input").indeterminate, true);
  button(w.group("行动"), "顺延到明天").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /^1 项行动顺延到明天/);
  button(w.group("收件箱 · 待归档"), "不再提示").click();
  for (const name of ["会议", "动态", "收件箱 · 待归档"]) w.group(name).querySelector(".cdh-clear-head input").click();
  assert.deepEqual(w.ticked(), ["事项 today", "空白.md", "访谈.md"]);
  assert.equal(text(w.go()), "处理 3 件");
  w.go().click();
  await settle();
  assert.deepEqual(w.hub.settings.followUps[key(w)].map(a => [a.id, a.due]).filter(([id]) => id === "late" || id === "today"), [["late", dayFrom(-2)], ["today", dayFrom(1)]]);
  assert.equal(w.hub.inbox.pending.length, 0);
  assert.equal(w.hub.activity.changes.size, 2);
});

test("an action that waits for someone else is shown but not ticked", async t => {
  const w = await sheet(t);
  w.hub.work.plan.setState(key(w), "late", "waiting");
  await w.start();
  assert.equal(w.box("事项 late").checked, false);
  assert.match(text(w.row("事项 late")), /等回复/);
  assert.match(text(w.row("事项 late")), /已逾期/);
});

test("with nothing ticked the button does nothing, and says so", async t => {
  const w = await sheet(t);
  await w.start();
  for (const name of ["行动", "会议", "动态"]) w.group(name).querySelector(".cdh-clear-head input").click();
  w.box("空白.md").click();
  assert.equal(w.go().disabled, true);
  assert.equal(text(w.go()), "没有勾选");
});

test("a decision made in the review dialog updates the list and keeps the other ticks", async t => {
  const w = await sheet(t);
  await w.start();
  w.box("事项 late").click();
  button(w.row("云岫来访"), "核对").click();
  assert.equal(w.screen.modals.length, 2);
  button(w.top(), "无需归档").click();
  await wait(20);
  assert.equal(w.screen.modals.length, 1);
  assert.equal(w.row("云岫来访"), undefined);
  assert.equal(w.box("事项 late").checked, false);
  assert.equal(text(w.go()), "处理 6 件");
  assert.notEqual(w.screen.document.activeElement, w.go(), "a held Enter key must not run into the button that does everything");
});

test("notes that arrive in the meantime do not move the list under the pointer, with or without a calendar", async t => {
  const followUps = { 北辰光电: [task("late", dayFrom(-2)), task("today", dayFrom(0))] };
  for (const options of [{}, { stored: { "cdh-deal-hub:calendar-permissions": null } },
    { platform: ios, natives: {}, ui: { width: 390 }, stored: { "cdh-deal-hub:mobile-settings": { followUps, openOnStartup: false } } }]) {
    const w = await sheet(t, options);
    await w.start();
    const go = w.go(), box = w.box("事项 late");
    box.focus();
    const file = w.put("Active Deals/海若机器人/新来的.md", { mtime: Date.now(), fields: { project: "海若机器人" } });
    w.emit("create", file);
    w.changed(file);
    await settle();
    assert.equal(w.hub.engine.getNote(file.path)?.title, "新来的");
    assert.ok(w.go() === go && w.box("事项 late") === box && w.screen.document.activeElement === box);
  }
});

test("a complete list and a report stay as they are when the calendar fails or comes back later", async t => {
  const w = await sheet(t), again = fail => { w.calendar.fail = fail; return w.hub.refreshCalendar(); }; // happens by itself every five minutes
  await w.start();
  const row = w.box("海若机器人");
  row.focus();
  for (const fail of [true, false]) {
    await again(fail);
    assert.equal(w.box("海若机器人"), row, "the same row under the same pointer");
    assert.equal(w.screen.document.activeElement, row);
    assert.ok(w.row("北辰光电交流"), "a meeting that was on screen stays on screen");
  }
  w.go().click();
  await settle();
  await again(true);
  assert.match(text(w.top().querySelector(".cdh-clear-result")), /场会议已关联纪要/);
  // The same for a list that had no meetings because the calendar could not be read.
  button(w.top(), "完成").click();
  await w.start();
  assert.match(text(w.top()), /会议没有检查/);
  button(w.group("收件箱 · 待归档"), "不再提示").click();
  w.box("访谈.md").click();
  w.go().click();
  await settle();
  await again(false);
  assert.match(text(w.top().querySelector(".cdh-clear-result")), /1 件文件不再提示/);
});

test("when the meetings come in, the keyboard stays on its own row, or in the window on top", async t => {
  const w = await sheet(t), { calendarData } = w.hub, arrive = data => { w.hub.calendarData = data; w.hub.engine.trigger("calendar-updated"); }, none = { events: [], error: null, fetchedAt: 0 };
  arrive(none);
  await w.start();
  w.box("海若机器人").focus();
  arrive(calendarData);
  assert.equal(w.screen.document.activeElement, w.box("海若机器人"), "the next press of Space must not change another row");
  w.screen.modals.at(-1).close();
  arrive(none);
  await w.start();
  const list = w.top();
  w.hub.openIntakeModal();
  const box = w.top().querySelector("textarea");
  box.focus();
  arrive(calendarData);
  assert.ok(list.querySelector(".cdh-clear-row .cdh-cc-btn"), "the list underneath has its meetings now");
  assert.equal(w.screen.document.activeElement, box);
});

test("what turns up while the inbox is being checked still belongs to the first list, and news do not disturb a run", async t => {
  const w = await sheet(t), { empties } = w.hub.inbox;
  w.hub.inbox.empties = async () => { await wait(700); return empties.call(w.hub.inbox); };
  w.calendar.fail = true; // so the list lacks its meetings, and would be redrawn once they are there
  await w.hub.refreshCalendar();
  await w.start();
  w.emit("create", w.put("Active Deals/青禾/plan.md", { mtime: Date.now(), fields: { project: "青禾" } }));
  await wait(800);
  assert.ok(w.ticked().includes("青禾"));
  const { updateFollowUps } = w.hub;
  let go;
  w.hub.updateFollowUps = async (...args) => { await new Promise(done => { go = done; }); return updateFollowUps.apply(w.hub, args); };
  w.go().click();
  await wait(10);
  w.calendar.fail = false;
  await w.hub.refreshCalendar();
  assert.ok([...w.top().querySelectorAll("input")].every(box => box.disabled), "it is still the list that is being carried out");
  go();
  await settle();
  assert.ok(w.top().querySelector(".cdh-clear-result"));
});

test("only what was there at first is ticked by itself, and the first reading of the calendar belongs to it", async t => {
  const w = await sheet(t), { calendarData } = w.hub;
  w.hub.calendarData = { events: [], error: null, fetchedAt: 0 };
  await w.start();
  assert.match(text(w.top()), /会议没有检查：日程还在读取/);
  assert.equal(w.group("会议"), undefined);
  w.hub.calendarData = calendarData;
  w.hub.engine.trigger("calendar-updated");
  assert.ok(w.ticked().includes("北辰光电交流"));
  await w.hub.addFollowUps([{ key: key(w), text: "刚加的事", due: dayFrom(0) }]);
  button(w.row("云岫来访"), "核对").click();
  w.screen.modals.at(-1).close();
  assert.equal(w.box("刚加的事").checked, false);
  assert.equal(w.ticked().length, 7);
});

test("the keyboard stays in the list at every step, and never on the button that does everything", async t => {
  const w = await sheet(t), log = [], at = step => { log.push(`${step}: ${w.screen.active()}`); assert.notEqual(w.screen.document.activeElement, w.go()); };
  await w.start(); at("opened");
  w.go().focus(); w.go().click(); await settle(); at("done");
  button(w.top(), "撤销").focus(); button(w.top(), "撤销").click(); await settle(); at("undone");
  w.box("事项 late").click();
  w.go().focus(); w.go().click(); await settle();
  button(w.top(), "看余下").focus(); button(w.top(), "看余下").click(); at("rest");
  button(w.top(), "撤销").focus(); button(w.top(), "撤销").click(); await settle(); at("undone again");
  assert.deepEqual(log, ["opened: 全选行动", "done: 完成", "undone: 全选行动", "rest: 全选行动", "undone again: 全选行动"]);
});

test("after a look at a meeting the keyboard is back on it, and after a decision on the next one", async t => {
  for (const options of [{}, { ui: { width: 390 } }]) {
    const w = await sheet(t, { ...options, rows: [["沧澜来访", -3], ["青黛来访", -4.2]] });
    await w.start();
    const rows = () => [...w.group("会议").querySelectorAll(".cdh-clear-row")].map(el => text(el.querySelector(".cdh-clear-title"))), here = () => text(w.screen.document.activeElement.closest(".cdh-clear-row")?.querySelector(".cdh-clear-title"));
    const before = rows(), at = before.indexOf("云岫来访");
    assert.ok(at > 0 && at < before.length - 1);
    const look = () => { const open = button(w.row("云岫来访"), "核对"); open.focus(); open.click(); };
    look();
    await w.hub.updateFollowUp(key(w), { kind: "save", text: "刚加的事项", due: dayFrom(0) }); // one more row above it by now
    w.screen.modals.at(-1).close();
    await wait(20);
    assert.ok(w.row("刚加的事项"));
    assert.deepEqual([here(), w.screen.active()], ["云岫来访", "核对"]);
    look();
    button(w.top(), "无需归档").click();
    await wait(20);
    assert.deepEqual(rows(), before.filter(name => name !== "云岫来访"));
    assert.deepEqual([here(), w.screen.active()], [before[at + 1], "核对"]);
  }
});

test("a held Enter key presses one button only", async t => {
  const w = await sheet(t);
  await w.start();
  const { KeyboardEvent } = w.screen.window, press = (key, repeat) => w.go().dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  assert.deepEqual([press("Enter", false), press("Enter", true), press("ArrowDown", true)], [true, false, true]);
});

test("Enter that is still down when the list closes neither opens it again nor sends the task", async t => {
  const w = await sheet(t), panel = assistant(w), { document, window } = w.screen;
  button(w.root, "收尾").focus();
  await w.start();
  for (const name of ["行动", "会议", "动态", "收件箱 · 不用归档"]) w.group(name).querySelector(".cdh-clear-head input").click();
  w.box("访谈.md").click();
  w.go().click();
  while (w.screen.modals.length) await wait(0);
  const held = () => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, button(w.root, "收尾"));
  assert.equal(held(), false);
  await settle();
  assert.equal(document.activeElement, panel.box);
  assert.equal(held(), false);
});

test("while the list is being carried out nothing in it can be changed", async t => {
  const w = await sheet(t);
  await w.start();
  const { write } = w.app.vault.adapter;
  w.app.vault.adapter.write = async (...args) => { await wait(80); return write(...args); };
  w.go().click();
  assert.equal([...w.top().querySelectorAll("input,button")].filter(el => !el.disabled).length, 0);
  await settle();
  assert.match(text(w.top()), /2 项行动已完成/);
});

test("a list opened during start-up fills in by itself once the index is there", async t => {
  const w = await sheet(t);
  w.hub.engine.isMetadataReady = false;
  await w.start();
  assert.match(text(w.top()), /正在读取库内索引/);
  assert.equal(w.go(), null);
  w.hub.engine.isMetadataReady = true;
  w.hub.engine.trigger("index-updated");
  await wait(20);
  assert.equal(w.ticked().length, 7);
  assert.equal(text(w.go()), "处理 7 件");
});

test("an empty desk is called clear, but not when the calendar could not be read", async t => {
  const w = await sheet(t);
  await w.start();
  button(w.group("收件箱 · 待归档"), "不再提示").click();
  w.box("访谈.md").click();
  w.go().click();
  await settle();
  w.hub.meetings.decide(w.hub.calendarData.events.find(e => e.summary === "云岫来访"), null, w.hub.engine);
  w.hub.refreshMeetingLinks(true);
  w.screen.modals.at(-1).close();
  await w.start();
  assert.match(text(w.top()), /今天已清完/);
  assert.match(text(w.top()), /上次处理/);
  assert.equal(w.go(), null);
  w.screen.modals.at(-1).close();
  w.calendar.fail = true;
  await w.hub.refreshCalendar();
  await w.start();
  assert.doesNotMatch(text(w.top()), /今天已清完/);
  assert.match(text(w.top()), /会议没有检查/);
  button(w.top(), "撤销").click();
  await settle();
  assert.deepEqual(openActions(w), ["late", "today"], "the last run can still be taken back later");
});

test("a list left open over midnight is redrawn instead of being carried out", async t => {
  const w = await sheet(t);
  await w.start();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 86400_000 });
  w.go().click();
  await settle();
  assert.equal(w.hub.lastClearing, undefined);
  assert.match(w.api.notices.at(-1), /日期已变化/);
  assert.ok(w.go());
});

test("long groups say how many more there are", async t => {
  const notes = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`1. Inbox/memo-${i}.md`, { body: "有内容的一行", mtime: Date.now() - i * 1000 }]));
  const w = await sheet(t, { notes });
  await w.start();
  const rest = () => w.group("收件箱 · 待归档");
  assert.equal(rest().querySelectorAll(".cdh-clear-row").length, 6);
  assert.match(text(rest().querySelector(".cdh-clear-head")), /0\/10/);
  button(rest(), "其余 4 件").click();
  assert.equal(rest().querySelectorAll(".cdh-clear-row").length, 10);
});

const RECORDING = "Recording/Audio/录音-1.webm";
/** The usual desk with a recording that the minutes name as their source. */
const recorded = () => ({ notes: { [RECORDING]: {}, [MINUTES]: { fields: { project: "北辰光电", type: "meeting", date: dayFrom(-5), source: RECORDING }, mtime: Date.now() - 4 * 86400_000, unseen: true } } });
const titles = root => [...root.querySelectorAll(".cdh-clear-title")].map(text);

test("files that need nothing are ticked, and the others go to the assistant as one task", async t => {
  const w = await sheet(t, recorded()), panel = assistant(w);
  button(w.root, "收尾").focus(); // closing a window gives the keyboard back to where it was
  await w.start();
  assert.deepEqual(titles(w.group("收件箱 · 不用归档")).sort(), ["录音-1.webm", "空白.md"].sort());
  assert.match(text(w.row("录音-1.webm")), /《交流纪要》已注明来源/);
  assert.ok(w.box("录音-1.webm").checked && w.box("空白.md").checked);
  const rest = w.group("收件箱 · 待归档");
  assert.deepEqual(titles(rest), ["访谈.md"]);
  assert.equal(w.box("访谈.md").checked, false, "what to hand over is for the reader to say");
  assert.deepEqual([...rest.querySelectorAll(".cdh-clear-choice")].map(el => [text(el), el.getAttribute("aria-pressed")]), [["交给助手", "true"], ["不再提示", "false"]]);
  w.box("访谈.md").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /2 件文件不再提示 · 1 件交给助手归档$/);
  assert.equal(text(w.go()), "处理 9 件");
  w.go().click();
  await settle();
  assert.equal(w.screen.modals.length, 0, "the list makes room for the assistant");
  assert.match(panel.box.value, /^请把收件箱里的这件资料[^]*- `1\. Inbox\/访谈\.md`（\d{4}-\d\d-\d\d）/);
  assert.equal(w.screen.document.activeElement, panel.box, "one press of Enter sends it, and only the reader does that");
  assert.match(w.api.notices.join("\n"), /2 项行动已完成.*2 件文件不再提示.*撤销/);
  assert.deepEqual(w.hub.inbox.pending.map(item => item.name), ["访谈.md"], "it waits until it has been filed");
  await w.start();
  assert.match(text(w.row("访谈.md")), /\d\d:\d\d 已交给助手/);
  assert.equal(w.box("访谈.md").checked, false);
});

test("the open files can be hidden instead, and that is taken back like everything else", async t => {
  const w = await sheet(t, recorded()), panel = assistant(w), all = () => w.group("收件箱 · 待归档").querySelector(".cdh-clear-head input");
  await w.start();
  all().click();
  button(w.group("收件箱 · 待归档"), "不再提示").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /3 件文件不再提示$/);
  w.go().click();
  await settle();
  assert.equal(panel.box.value, "");
  assert.equal(w.hub.inbox.pending.length, 0);
  w.emit("create", w.put("Active Deals/北辰光电/访谈整理.md", { fields: { project: "北辰光电", source: "1. Inbox/访谈.md" } }));
  await settle();
  button(w.top(), "撤销").click();
  await settle();
  assert.equal(w.hub.inbox.pending.length, 3);
  assert.match(text(w.row("访谈.md")), /《访谈整理》已注明来源/, "the list that comes back knows what was filed in the meantime");
});

test("handing over alone changes nothing in the hub, and leaves nothing to take back", async t => {
  const w = await sheet(t), panel = assistant(w);
  await w.start();
  for (const name of ["行动", "会议", "动态", "收件箱 · 不用归档"]) w.group(name).querySelector(".cdh-clear-head input").click();
  w.box("访谈.md").click();
  assert.equal(text(w.go()), "处理 1 件");
  w.go().click();
  await settle();
  assert.match(panel.box.value, /访谈\.md/);
  assert.equal(w.hub.lastClearing, undefined);
  assert.deepEqual(w.api.notices, ["已将任务填入 Claudian 输入框（可直接按 Enter 发送）"], "nothing else happened, so nothing else is said");
  assert.deepEqual(openActions(w), ["late", "today"]);
});

test("a draft in the assistant's box stays, the task goes to the clipboard, and the file is not called handed over", async t => {
  const w = await sheet(t), panel = assistant(w, "写到一半");
  await w.start();
  w.box("访谈.md").click();
  w.go().click();
  await settle();
  assert.equal(panel.box.value, "写到一半");
  assert.match(panel.copied[0], /访谈\.md/);
  await w.start();
  assert.doesNotMatch(text(w.row("访谈.md")), /已交给助手/);
});

test("a memo that has been written to since is no longer called empty in the open list", async t => {
  const w = await sheet(t);
  await w.start();
  assert.ok(w.box("空白.md").checked);
  w.drop("1. Inbox/空白.md");
  w.changed(w.put("1. Inbox/空白.md", { mtime: Date.now(), body: "对方明天上午十点来签合同。" }));
  await settle();
  button(w.row("云岫来访"), "核对").click();
  w.screen.modals.at(-1).close(); // the list is drawn again
  await wait(20);
  assert.deepEqual(titles(w.group("收件箱 · 待归档")).sort(), ["空白.md", "访谈.md"].sort());
  assert.equal(w.box("空白.md").checked, false);
  w.go().click();
  await settle();
  assert.ok(w.hub.inbox.pending.some(item => item.name === "空白.md"));
});

test("a file that changed while the list was open is not handed over", async t => {
  const w = await sheet(t, { notes: { "1. Inbox/备忘.md": { body: "寄出样品" } } }), panel = assistant(w);
  await w.start();
  w.group("收件箱 · 待归档").querySelector(".cdh-clear-head input").click();
  w.drop("1. Inbox/访谈.md");
  w.changed(w.put("1. Inbox/访谈.md", { mtime: Date.now(), body: "对方改了时间，下周再定。" }));
  await settle();
  w.go().click();
  await settle();
  assert.match(panel.box.value, /备忘\.md/);
  assert.doesNotMatch(panel.box.value, /访谈\.md/);
  assert.match(w.api.notices.join("\n"), /1 件文件刚有变化，没有交出/);
});

test("the command and the link only open the list", async t => {
  const w = await sheet(t);
  await w.commands.get("clear-cdh-day").callback();
  await wait(20);
  assert.equal(text(w.top().querySelector(".modal-title")), "一键收尾");
  w.screen.modals.at(-1).close();
  await w.uris.get("cdh-deal-hub")({ action: "cdh-deal-hub", do: "clear" });
  await wait(20);
  assert.ok(w.go());
  await w.uris.get("cdh-deal-hub")({ action: "cdh-deal-hub", do: "clear" });
  assert.equal(w.screen.modals.length, 1, "a second link does not stack another list");
  assert.deepEqual(openActions(w), ["late", "today"]);
  assert.equal(w.hub.lastClearing, undefined);
});

test("closing the list during a slow save still reports the result", async t => {
  const w = await sheet(t);
  await w.start();
  const { write } = w.app.vault.adapter;
  w.app.vault.adapter.write = async (...args) => { await wait(80); return write(...args); };
  w.go().click();
  w.screen.modals.at(-1).close();
  await settle();
  assert.match(w.api.notices.at(-1), /2 项行动已完成.*撤销/);
  assert.deepEqual(openActions(w), []);
});

test("a phone gets the same list with a short day bar, and says that meetings were not checked", async t => {
  const followUps = { 北辰光电: [task("late", dayFrom(-2)), task("today", dayFrom(0))] };
  const w = await sheet(t, { ...recorded(), platform: ios, natives: {}, ui: { width: 390 }, stored: { "cdh-deal-hub:mobile-settings": { followUps, openOnStartup: false } } });
  assert.equal(text(w.root.querySelector(".cdh-first-action")), "逾期 1 · 今天 1");
  await w.start();
  assert.equal([...w.top().querySelectorAll(".cdh-clear-group")].length, 3);
  assert.equal(titles(w.group("收件箱"))[2], "访谈.md", "the ticked rows come first");
  assert.match(text(w.group("收件箱")), /勾选后本机不再提示，文件保留/);
  assert.equal(button(w.top(), "交给助手"), undefined, "there is no assistant on a phone");
  assert.equal(w.group("会议"), undefined);
  assert.match(text(w.top()), /会议没有检查：/);
  w.box("访谈.md").click();
  assert.equal(text(w.go()), "处理 7 件");
  w.go().click();
  await settle();
  assert.match(text(w.top()), /2 项行动已完成.*3 件文件不再提示/);
  assert.deepEqual(openActions(w), []);
});
