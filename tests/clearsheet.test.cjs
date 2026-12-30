const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, task, dayFrom, MINUTES, assistant } = require("./desk.cjs");
const { settle, wait } = require("./plugin.cjs");
const DAY = 86400_000;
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
  w.entry = () => w.root.querySelector(".cdh-header .cdh-open-clearing");
  w.count = () => { const el = w.entry().querySelector(".cdh-clear-count"); return el.hidden ? "" : text(el); };
  w.start = async () => { w.entry().click(); await wait(20); return w.top(); };
  return w;
}
const key = w => w.key("北辰光电");
const openActions = w => w.hub.settings.followUps[key(w)].filter(a => !a.completedAt && a.due && a.due <= dayFrom(0)).map(a => a.id);

test("the entry counts what waits and opens a list in which only the safe rows are ticked", async t => {
  const w = await sheet(t);
  assert.equal(w.count(), "9");
  await w.start();
  assert.equal(text(w.top().querySelector(".modal-title")), "一键收尾");
  assert.deepEqual(w.ticked(), ["事项 late", "事项 today", "北辰光电交流", "内部例会", "海若机器人", "北辰光电", "空白.md"]);
  assert.match(text(w.row("北辰光电交流")), /关联《交流纪要》/);
  assert.match(text(w.row("内部例会")), /无需归档.*只有标题/);
  assert.match(text(w.row("空白.md")), /没有正文/);
  assert.equal(w.box("云岫来访").checked, false, "whether minutes are still to come is for a person to say");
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
  assert.equal(w.count(), "2", "the page behind the list is up to date");
  button(w.top(), "撤销").click();
  await settle();
  assert.match(text(w.top()), /已撤销/);
  assert.deepEqual(openActions(w), ["late", "today"]);
  assert.equal(w.ticked().length, 7);
  assert.equal(w.count(), "9");
});

const PAGES = ["today", "board", "agenda", "search", "team", "archive"];
test("the entry is in the header of every page, once, and keeps up with what happens elsewhere", async t => {
  const w = await sheet(t), { hub } = w, meeting = title => hub.calendarData.events.find(e => e.summary === title);
  for (const tab of PAGES) {
    w.view.switchTab(tab);
    await wait(20);
    assert.deepEqual([w.count(), w.root.querySelectorAll(".cdh-open-clearing").length], ["9", 1], tab);
  }
  assert.equal(w.entry().getAttribute("aria-label"), "一键收尾，9 件待处理");
  // The board, the search and the archive redraw for some of these only.
  for (const tab of ["board", "search", "archive"]) {
    w.view.switchTab(tab);
    const change = async (count, run) => { await run(); await wait(90); assert.equal(w.count(), count, `${tab}: ${run}`); };
    const file = hub.inbox.pending[0], due = async day => {
      await hub.updateFollowUp(key(w), { kind: "save", previous: hub.settings.followUps[key(w)].find(a => a.id === "late"), text: "事项 late", due: dayFrom(day) });
      hub.engine.trigger("actions-updated", key(w));
    };
    await change("8", () => due(3));
    await change("7", () => { hub.meetings.decide(meeting("云岫来访"), null, hub.engine); hub.refreshMeetingLinks(true); });
    let batch;
    await change("6", () => { batch = hub.inbox.dismiss([file]); hub.engine.trigger("inbox-updated"); });
    await change("4", async () => { w.calendar.fail = true; await hub.refreshCalendar(); });
    await change("6", async () => { w.calendar.fail = false; await hub.refreshCalendar(); });
    await change("7", () => { hub.inbox.restore(batch); hub.engine.trigger("inbox-updated"); });
    await change("8", () => { hub.meetings.decide(meeting("云岫来访"), undefined, hub.engine); hub.refreshMeetingLinks(true); });
    await change("9", () => due(-2));
    const read = { key: key(w), path: MINUTES, mtime: hub.engine.getNote(MINUTES).mtime };
    await change("8", () => { batch = hub.activity.readAll([read], k => hub.engine.getCompany(k)); hub.engine.trigger("activity-reviewed", read.key); });
    await change("9", () => { hub.activity.undoRead(batch, k => hub.engine.getCompany(k)); hub.engine.trigger("activity-reviewed", read.key); });
    // Past midnight more is due, and another device can have changed what is on this one. Neither says what it was.
    const late = hub.settings.followUps[key(w)].find(a => a.id === "late");
    await change("8", () => { late.due = dayFrom(3); hub.engine.trigger("day-changed"); });
    await change("9", () => { late.due = dayFrom(-2); hub.engine.trigger("device-updated"); });
  }
});

test("many changes at once are counted once", async t => {
  const w = await sheet(t), { hub } = w, { plan } = hub.meetings;
  w.view.switchTab("archive");
  await wait(90);
  let counted = 0;
  hub.meetings.plan = (...args) => { counted++; return plan.apply(hub.meetings, args); };
  for (let i = 0; i < 40; i++) hub.engine.trigger("actions-updated", key(w));
  assert.equal(counted, 0, "not while they come in");
  await wait(90);
  assert.equal(counted, 1);
});

test("with nothing left the entry stays, without a number", async t => {
  const w = await sheet(t);
  for (const event of w.hub.calendarData.events) if (event.summary === "云岫来访") w.hub.meetings.decide(event, null, w.hub.engine);
  w.hub.refreshMeetingLinks(true);
  await w.start();
  button(w.group("收件箱 · 待归档"), "不再提示").click();
  w.box("访谈.md").click();
  w.go().click();
  await settle();
  assert.equal(w.count(), "");
  assert.equal(w.entry().getAttribute("aria-label"), "一键收尾");
});

test("while the index is being read the entry claims nothing", async t => {
  const w = await sheet(t);
  w.hub.engine.isMetadataReady = false;
  w.hub.engine.trigger("index-updated");
  await settle();
  assert.equal(w.count(), "");
  w.hub.engine.isMetadataReady = true;
  w.hub.engine.trigger("index-updated");
  await settle();
  assert.equal(w.count(), "9");
});

const named = el => [...el.querySelectorAll(".cdh-clear-title")].map(text);
test("a meeting without minutes is ticked by hand, and those that just ended can be brought in", async t => {
  const w = await sheet(t), hint = /勾选后设为无需归档，来了纪要会再提示/;
  await w.start();
  assert.deepEqual([named(w.group("会议")), named(w.group("会议 · 没有纪要"))], [["北辰光电交流", "内部例会"], ["云岫来访"]]);
  assert.match(text(w.group("会议 · 没有纪要").querySelector(".cdh-clear-head")), hint);
  assert.equal(w.group("会议 · 刚结束"), undefined);
  w.box("云岫来访").click();
  assert.equal(text(w.go()), "处理 8 件");
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /2 场会议无需归档/);
  button(w.top(), "现在处理").click();
  const fresh = w.group("会议 · 刚结束");
  assert.deepEqual(named(fresh), ["青禾来访"]);
  assert.match(text(fresh.querySelector(".cdh-clear-head")), hint);
  assert.equal(w.screen.document.activeElement, w.box("青禾来访"), "the keyboard is on the first of them");
  assert.doesNotMatch(text(w.top()), /1 场会议刚结束/);
  assert.deepEqual([w.box("云岫来访").checked, w.box("青禾来访").checked, text(w.go())], [true, false, "处理 8 件"]);
  w.box("青禾来访").click();
  assert.equal(text(w.go()), "处理 9 件");
  w.go().click();
  await settle();
  assert.match(text(w.top()), /3 场会议设为无需归档/);
  assert.equal(w.count(), "1");
  button(w.top(), "撤销").click();
  await settle();
  assert.equal(w.count(), "9");
});

test("a meeting with several possible notes can only be looked at", async t => {
  const talk = name => [`Notes/${name}.md`, { fields: { type: "meeting", date: dayFrom(-4) } }];
  const w = await sheet(t, { notes: Object.fromEntries([talk("云岫来访上午"), talk("云岫来访下午")]) });
  await w.start();
  assert.deepEqual([w.row("云岫来访").querySelector("input"), w.group("会议 · 没有纪要")], [null, undefined]);
  assert.ok(button(w.row("云岫来访"), "核对"));
  w.group("会议").querySelector(".cdh-clear-head input").click();
  w.group("会议").querySelector(".cdh-clear-head input").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /关联 1 场会议 · 1 场会议无需归档/);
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

test("a tick belongs to what the row says would happen, and does not go over to anything else", async t => {
  // The note this meeting was to be linked with is given to another one: what is left is a meeting without minutes.
  const w = await sheet(t, { rows: [["墨川来访", -5.4]] });
  await w.start();
  w.box("北辰光电交流").click();
  w.box("北辰光电交流").click();
  assert.match(text(w.row("北辰光电交流")), /关联《交流纪要》/);
  button(w.row("墨川来访"), "核对").click();
  const query = w.top().querySelector("input[type=search]");
  query.value = "交流纪要";
  query.dispatchEvent(new w.screen.window.Event("input", { bubbles: true }));
  w.top().querySelector(".cdh-confirm-link").click();
  await settle();
  assert.match(text(w.row("北辰光电交流")), /没有找到纪要/);
  assert.deepEqual([w.box("北辰光电交流").checked, w.box("内部例会").checked, text(w.go())], [false, true, "处理 6 件"]);
  // The other way round: this one was to stay without minutes, and then there are some.
  w.box("云岫来访").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /2 场会议无需归档/);
  const path = "Active Deals/云岫科技/云岫来访纪要.md", file = w.put(path, { fields: { project: "云岫科技", type: "meeting", date: dayFrom(-4) }, mtime: Date.now() - DAY });
  w.emit("create", file);
  w.changed(file);
  await settle();
  button(w.row("内部例会"), "核对").click();
  button(w.top(), "取消").click();
  await settle();
  assert.match(text(w.row("云岫来访")), /关联《云岫来访纪要》/);
  assert.deepEqual([w.box("云岫来访").checked, text(w.go())], [false, "处理 6 件"]);
  w.go().click();
  await settle();
  assert.deepEqual(["北辰光电交流", "云岫来访"].map(title => w.hub.calendarData.events.find(e => e.summary === title).review.state), ["pending", "candidate"]);
});

test("a row that could only be looked at is not ticked by itself when its note goes to another meeting", async t => {
  const w = await sheet(t, { rows: [["王总交流", -4.2, { location: null }], ["墨川来访", -5.4]],
    notes: { [`Notes/${dayFrom(-4.2)} 王总交流纪要.md`]: { fields: { type: "meeting", date: dayFrom(-4.2), title: "王总交流纪要" }, mtime: Date.now() - 4 * DAY } } });
  await w.start();
  assert.match(text(w.row("王总交流")), /有 1 篇可能的纪要/);
  const before = text(w.go());
  button(w.row("墨川来访"), "核对").click();
  const query = w.top().querySelector("input[type=search]");
  query.value = "王总交流";
  query.dispatchEvent(new w.screen.window.Event("input", { bubbles: true }));
  w.top().querySelector(".cdh-confirm-link").click();
  await settle();
  assert.match(text(w.row("王总交流")), /设为无需归档/);
  assert.deepEqual([w.box("王总交流").checked, w.box("内部例会").checked, text(w.go())], [false, true, before]);
});

test("the tick of a project is for the files that were listed, and does not go over to later ones", async t => {
  const w = await sheet(t), name = "海若机器人", add = (path, days = 0) => w.emit("create", w.put(`Active Deals/${name}/${path}`, { mtime: Date.now() - days * DAY, fields: { project: name } }));
  add("报价.md", 1);
  await settle();
  await w.start();
  const look = async () => { button(w.row("北辰光电交流"), "核对").click(); await settle(); w.screen.modals.at(-1).close(); await wait(20); };
  assert.equal(w.box(name).checked, true);
  await look();
  assert.equal(w.box(name).checked, true, "nothing new");
  add("新合同.md");
  await settle();
  await look();
  assert.equal(w.box(name).checked, false);
  assert.match(text(w.row(name)), /有新变化/);
  w.go().click();
  await settle();
  assert.equal(w.hub.activity.changes.get(w.key(name)).length, 3, "nothing of it was marked as read");
  button(w.top(), "看余下").click();
  w.box(name).click();
  assert.equal(w.box(name).checked, true, "a new look, a new tick");
  w.go().click();
  await settle();
  assert.equal(w.hub.activity.changes.has(w.key(name)), false);
});

test("a file that turns out to belong to another project is new there", async t => {
  const w = await sheet(t), path = "Active Deals/海若机器人/报价.md", put = fields => w.put(path, { mtime: Date.now() - Date.now() % DAY - DAY, fields });
  w.emit("create", put({ project: "海若机器人" }));
  await settle();
  await w.start();
  w.box("海若机器人").click();
  w.emit("create", put({ project: "海若机器人", hub_project: "北辰光电" }));
  await settle();
  assert.ok(w.hub.activity.changes.get(w.key("北辰光电")).some(item => item.path === path), "it is there now");
  button(w.row("北辰光电交流"), "核对").click();
  w.screen.modals.at(-1).close();
  await wait(20);
  const row = [...w.top().querySelectorAll(".cdh-clear-row")].find(el => /^北辰光电.*新增/.test(text(el)));
  assert.equal(row.querySelector("input[type=checkbox]").checked, false);
  assert.match(text(row), /有新变化.*报价/);
});

test("a tick stays when a file of the project was read in the meantime", async t => {
  const w = await sheet(t), name = "海若机器人", file = w.put(`Active Deals/${name}/报价.md`, { mtime: Date.now() - DAY, fields: { project: name } });
  w.emit("create", file);
  await settle();
  await w.start();
  w.hub.activity.readAll([{ key: w.key(name), path: file.path, mtime: file.stat.mtime }], k => w.hub.engine.getCompany(k));
  button(w.row("北辰光电交流"), "核对").click();
  w.screen.modals.at(-1).close();
  await wait(20);
  assert.equal(w.box(name).checked, true);
  assert.doesNotMatch(text(w.row(name)), /有新变化/);
});

test("all files of a project can be read in the list before they are marked as read", async t => {
  const names = ["报价", "合同", "样机", "周报"], name = "海若机器人";
  const w = await sheet(t, { notes: Object.fromEntries(names.map((title, i) => [`Active Deals/${name}/${title}.md`, { fields: { project: name }, mtime: Date.now() - (i + 3) * DAY / 2, unseen: true }])) });
  await w.start();
  const all = () => w.row(name).querySelector(".cdh-clear-more"), items = () => [...w.top().querySelectorAll(".cdh-clear-items > *")].map(text);
  assert.equal(text(all()), "全部 5 条");
  assert.deepEqual([all().getAttribute("aria-expanded"), items()], ["false", []]);
  assert.equal(w.row("北辰光电").querySelector(".cdh-clear-more"), null, "one file is on the row already");
  all().click();
  assert.equal(items().length, 5);
  for (const title of [...names, "参数"]) assert.ok(items().some(item => item.includes(title)), title);
  assert.equal(w.box(name).checked, true, "looking does not change the tick");
  button(w.row("北辰光电交流"), "核对").click();
  w.screen.modals.at(-1).close();
  await wait(20);
  assert.deepEqual([all().getAttribute("aria-expanded"), items().length], ["true", 5], "it is still open after another window");
  all().click();
  assert.deepEqual(items(), []);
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
    const rows = () => [...w.group("会议 · 没有纪要").querySelectorAll(".cdh-clear-row")].map(el => text(el.querySelector(".cdh-clear-title"))), here = () => text(w.screen.document.activeElement.closest(".cdh-clear-row")?.querySelector(".cdh-clear-title"));
    const before = rows(), at = before.indexOf("沧澜来访");
    assert.ok(at > 0 && at < before.length - 1);
    const look = () => { const open = button(w.row("沧澜来访"), "核对"); open.focus(); open.click(); };
    look();
    await w.hub.updateFollowUp(key(w), { kind: "save", text: "刚加的事项", due: dayFrom(0) }); // one more row above it by now
    w.screen.modals.at(-1).close();
    await wait(20);
    assert.ok(w.row("刚加的事项"));
    assert.deepEqual([here(), w.screen.active()], ["沧澜来访", "核对"]);
    look();
    button(w.top(), "无需归档").click();
    await wait(20);
    assert.deepEqual(rows(), before.filter(name => name !== "沧澜来访"));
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
  w.entry().focus();
  await w.start();
  for (const name of ["行动", "会议", "动态", "收件箱 · 不用归档"]) w.group(name).querySelector(".cdh-clear-head input").click();
  w.box("访谈.md").click();
  w.go().click();
  while (w.screen.modals.length) await wait(0);
  const held = () => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, w.entry());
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
  button(w.top(), "现在处理").click();
  assert.deepEqual([named(w.top()), text(w.go())], [["青禾来访"], "没有勾选"], "a meeting that just ended can still be brought in");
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
  w.entry().focus(); // closing a window gives the keyboard back to where it was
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

const SUMMARY = "1. Inbox/AI要点-北辰光电会议纪要.md", TALK = "Active Deals/北辰光电/【北辰光电】- 管理层访谈.md";
const twice = () => ({ notes: { [SUMMARY]: { fields: { date: dayFrom(-20) }, mtime: Date.now() - 6 * DAY, body: "对方介绍了扩产计划。" }, "1. Inbox/AI要点-北辰光电.docx": { mtime: Date.now() - 20 * DAY },
  [TALK]: { fields: { project: "北辰光电", type: "meeting", date: dayFrom(-20) }, mtime: Date.now() - 19 * DAY, body: "逐字记录。" } } });

test("a file whose talk already has a note is set apart, and is neither ticked by itself nor given to the assistant", async t => {
  const w = await sheet(t, twice()), panel = assistant(w), NAME = "收件箱 · 可能已有纪要";
  await w.start();
  assert.deepEqual(titles(w.group(NAME)).sort(), ["AI要点-北辰光电.docx", "AI要点-北辰光电会议纪要.md"].sort());
  // The day of the talk, not the day the file was saved.
  for (const name of ["AI要点-北辰光电会议纪要.md", "AI要点-北辰光电.docx"]) assert.match(text(w.row(name).querySelector(".cdh-muted-text")), new RegExp(`^(?:\\d{4}-)?${dayFrom(-20).slice(5)} 已有《【北辰光电】- 管理层访谈》$`));
  assert.match(text(w.group(NAME).querySelector(".cdh-clear-head")), /0\/2.*勾选后本机不再提示，文件保留/);
  assert.deepEqual(titles(w.group("收件箱 · 待归档")), ["访谈.md"]);
  for (const box of [...w.top().querySelectorAll("input[type=checkbox]")].filter(el => el.checked && !el.dataset.at.startsWith("all:"))) box.click();
  w.box("访谈.md").click();
  w.group(NAME).querySelector(".cdh-clear-head input").click();
  assert.match(text(w.top().querySelector(".cdh-clear-summary")), /^2 件文件不再提示 · 1 件交给助手归档$/);
  w.go().click();
  await settle();
  assert.match(panel.box.value, /这件资料[^]*访谈\.md/);
  assert.deepEqual(w.hub.inbox.pending.map(item => item.name).sort(), ["空白.md", "访谈.md"].sort());
});

test("a file that its note names as the source needs nothing, whatever else is known about it", async t => {
  const { notes } = twice();
  Object.assign(notes[TALK], { mtime: Date.now() - DAY }).fields.source = SUMMARY;
  const w = await sheet(t, { notes });
  await w.start();
  assert.ok(titles(w.group("收件箱 · 不用归档")).includes("AI要点-北辰光电会议纪要.md"));
  assert.deepEqual(titles(w.group("收件箱 · 可能已有纪要")), ["AI要点-北辰光电.docx"]);
});

test("such a file can be read next to the note, and the list is still there afterwards", async t => {
  const w = await sheet(t, twice());
  await w.start();
  w.box("AI要点-北辰光电会议纪要.md").click();
  const look = title => button(w.row(title), "对照");
  look("AI要点-北辰光电会议纪要.md").click();
  await settle();
  assert.equal(w.screen.modals.length, 2);
  assert.equal(w.top().querySelectorAll(".cdh-reader").length, 2, "both records side by side");
  assert.match(text(w.top()), /AI要点-北辰光电会议纪要[^]*管理层访谈/);
  w.screen.modals.at(-1).close();
  assert.ok(w.box("AI要点-北辰光电会议纪要.md").checked, "the ticks are as they were");
  look("AI要点-北辰光电.docx").click();
  await settle();
  assert.equal(w.top().querySelectorAll(".cdh-reader").length, 1, "a file that cannot be shown here leaves the note alone");
  assert.match(text(w.top()), /管理层访谈/);
  w.screen.modals.at(-1).close();
  w.emit("delete", w.drop(TALK));
  await settle();
  look("AI要点-北辰光电会议纪要.md").click();
  assert.equal(w.screen.modals.length, 1);
  assert.match(w.api.notices.at(-1), /那篇笔记已移动或删除，清单已更新/);
  assert.equal(w.group("收件箱 · 可能已有纪要"), undefined);
  assert.equal(w.box("AI要点-北辰光电会议纪要.md").checked, false, "it was ticked because of that note");
});

test("a tick for one note does not go over to another", async t => {
  const w = await sheet(t, twice());
  await w.start();
  w.box("AI要点-北辰光电会议纪要.md").click();
  w.emit("delete", w.drop(TALK));
  w.emit("create", w.put("Active Deals/北辰光电/二次访谈.md", { fields: { project: "北辰光电", type: "meeting", date: dayFrom(-20) } }));
  await settle();
  w.screen.modals.at(-1).refresh();
  assert.match(text(w.row("AI要点-北辰光电会议纪要.md")), /已有《二次访谈》/);
  assert.equal(w.box("AI要点-北辰光电会议纪要.md").checked, false);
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
  // Ticked by the list or by hand: that was a tick for not asking again, not for handing the file over.
  for (const clicks of [0, 2]) {
    const w = await sheet(t), { box } = assistant(w);
    await w.start();
    for (let i = 0; i < clicks; i++) w.box("空白.md").click();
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
    assert.equal(box.value, "");
  }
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
