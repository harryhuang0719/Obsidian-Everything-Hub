const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, dayFrom, task } = require("./desk.cjs");
const { APPLE, settle, wait } = require("./plugin.cjs");
const { ios, win } = require("./support.cjs");
const { text, button } = require("./dom.cjs");

const MINUTE = 60_000, ON = { vault: "Personal", meeting: true, evening: "" };

/** What both vault windows of one Mac share: the raw store and the notification centre. */
function machine({ refuses = false } = {}) {
  const values = new Map(), sent = [];
  let full = false;
  class Notification {
    constructor(title, { body = "" } = {}) { this.title = title; this.body = body; this.text = `${title} ${body}`; sent.push(this); if (!refuses) setTimeout(() => this.onshow?.(), 5); }
    close() { this.closed = true; }
  }
  return { sent, raised: 0, refuse: on => { refuses = on; }, fill: on => { full = on; }, globals: { Notification, localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { if (full) throw new Error("QuotaExceededError"); values.set(key, String(value)); }, removeItem: key => void values.delete(key) } },
    get stored() { return JSON.parse(values.get("cdh-deal-hub:reminders:v1") ?? "null"); }, choose(choice) { values.set("cdh-deal-hub:reminders:v1", JSON.stringify(choice)); } };
}
/** A meeting at a fixed moment, whenever the calendar is read. */
const meeting = (title, at, more) => { const start = Math.floor(at / 1000) - APPLE; return [title, 0, { occurrence: start, actual_start: start, actual_end: start + 3600, ...more }]; };

async function office(t, box, { rows = [], name = "Personal", ...options } = {}) {
  const electron = { remote: { getCurrentWindow: () => ({ show() { box.raised++; } }) } };
  return desk(t, { ui: true, name, notes: {}, followUps: {}, globals: box.globals, electron, ...options, rows });
}
const IN_AN_HOUR = () => Math.ceil((Date.now() + 60 * MINUTE) / MINUTE) * MINUTE;
const clock = at => new Date(at).toTimeString().slice(0, 5);

test("nothing is sent and nothing is asked of the system until a reminder is switched on", async t => {
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("北辰光电交流", at)] });
  await w.hub.reminders.tick(at - 9 * MINUTE);
  assert.deepEqual([box.sent.length, box.stored], [0, null]);
});

test("ten minutes before a work meeting there is one notification with the time and no name", async t => {
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("北辰光电秘密并购", at)] });
  box.choose(ON);
  await w.hub.reminders.tick(at - 11 * MINUTE);
  assert.equal(box.sent.length, 0);
  await w.hub.reminders.tick(at - 9.7 * MINUTE);
  assert.match(box.sent[0].text, new RegExp(`10 分钟后.*${clock(at)}`));
  assert.doesNotMatch(box.sent[0].text, /北辰|秘密|并购/);
  await w.hub.reminders.tick(at - 9.2 * MINUTE);
  assert.equal(box.sent.length, 1, "once is enough");
});

test("meetings that start together share one notification, and private or all-day entries get none", async t => {
  const box = machine(), at = IN_AN_HOUR();
  const w = await office(t, box, { rows: [meeting("甲交流", at), meeting("乙交流", at), meeting("接孩子", at, { calendar_name: "家庭", location: null }), meeting("出差", at, { all_day: 1 })] });
  box.choose(ON);
  await w.hub.reminders.tick(at - 9 * MINUTE);
  assert.equal(box.sent.length, 1);
  assert.match(box.sent[0].text, /2 场会议/);
});

test("after a late wake-up the minutes that are left are told, and a meeting that has begun is not announced", async t => {
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("甲交流", at), meeting("乙交流", at - 20 * MINUTE)] });
  box.choose(ON);
  await w.hub.reminders.tick(at - 3.5 * MINUTE);
  assert.equal(box.sent.length, 1);
  assert.match(box.sent[0].text, /4 分钟后/);
});

test("after a late wake-up meetings with different times are told apart", async t => {
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("甲交流", at), meeting("乙交流", at), meeting("丙交流", at + 5 * MINUTE)] });
  box.choose(ON);
  await w.hub.reminders.tick(at - 2 * MINUTE);
  assert.deepEqual(box.sent.map(n => n.text), [`2 分钟后有 2 场会议 ${clock(at)} 开始`, `7 分钟后有会议 ${clock(at + 5 * MINUTE)} 开始`]);
  await w.hub.reminders.tick(at - 1.5 * MINUTE);
  assert.equal(box.sent.length, 2);
});

test("a meeting that was moved is announced for its new time, also when the window was in the background", async t => {
  const same = { uuid: "3F2504E0-4F89-41D3-9A0C-0305E82C3301" };
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("甲交流", at, same)] });
  const id = () => w.hub.calendarData.events.find(event => event.summary === "甲交流").id, before = id();
  box.choose(ON);
  await w.hub.reminders.tick(at - 9 * MINUTE);
  w.calendar.rows = [meeting("甲交流", at + 60 * MINUTE, same)];
  await w.hub.reminders.tick(at + 51 * MINUTE);
  assert.equal(id(), before);
  assert.equal(box.sent.length, 2);
  assert.match(box.sent[1].text, new RegExp(clock(at + 60 * MINUTE)));
});

test("of two open vaults only the chosen one sends, and the choice can move", async t => {
  const box = machine(), at = IN_AN_HOUR(), rows = [meeting("甲交流", at)];
  const one = await office(t, box, { rows }), two = await office(t, box, { rows, name: "Team" });
  assert.equal(one.hub.reminders.set({ meeting: true }), true);
  assert.equal(box.stored.vault, "Personal");
  assert.equal(two.hub.reminders.set({ evening: "19:00" }), true);
  assert.deepEqual(box.stored, { vault: "Personal", meeting: true, evening: "19:00" }, "changing a time does not move the sender");
  one.hub.reminders.set({ evening: "" }); // or it would be due as well when the tests run in the evening
  for (const w of [one, two]) await w.hub.reminders.tick(at - 9 * MINUTE);
  assert.equal(box.sent.length, 1);
  two.hub.reminders.set({ vault: "Team" });
  for (const w of [one, two]) await w.hub.reminders.tick(at - 8 * MINUTE);
  assert.equal(box.sent.length, 2, "the new sender does not know what the other has said");
  one.hub.reminders.set({ meeting: false, evening: "" });
  one.hub.reminders.set({ evening: "18:00" });
  assert.equal(box.stored.vault, "Personal", "with nothing switched on the next one to ask becomes the sender");
});

const WEDNESDAY = new Date("2026-12-30T19:00:00").getTime();
test("the evening reminder comes once on a working day, with a number, and only when something waits", async t => {
  const box = machine(), w = await office(t, box, { followUps: { 北辰光电: [task("late", dayFrom(-2), { text: "给出报价" })] } });
  box.choose({ vault: "Personal", meeting: false, evening: "19:00" });
  await w.hub.reminders.tick(WEDNESDAY - MINUTE);
  assert.equal(box.sent.length, 0);
  await w.hub.reminders.tick(WEDNESDAY + 40 * MINUTE);
  assert.match(box.sent[0].text, /还有 \d+ 件/);
  assert.doesNotMatch(box.sent[0].text, /报价|北辰/);
  await w.hub.reminders.tick(WEDNESDAY + 41 * MINUTE);
  assert.equal(box.sent.length, 1);
  const again = await office(t, box, { followUps: { 北辰光电: [task("late", dayFrom(-2))] } });
  await again.hub.reminders.tick(WEDNESDAY + 60 * MINUTE);
  assert.equal(box.sent.length, 1, "a restart on the same evening does not repeat it");
  await w.hub.reminders.tick(WEDNESDAY + 3 * 24 * 60 * MINUTE);
  assert.equal(box.sent.length, 1, "not on a Saturday");
  await w.hub.reminders.tick(WEDNESDAY + 24 * 60 * MINUTE);
  assert.equal(box.sent.length, 2);
});

test("the evening reminder comes once even when the store is full", async t => {
  const box = machine(), w = await office(t, box, { followUps: { 北辰光电: [task("late", dayFrom(-2))] } });
  box.choose({ vault: "Personal", meeting: false, evening: "19:00" });
  box.fill(true);
  for (const later of [0, 1, 2]) await w.hub.reminders.tick(WEDNESDAY + later * MINUTE);
  assert.equal(box.sent.length, 1);
  await w.hub.reminders.tick(WEDNESDAY + 24 * 60 * MINUTE);
  assert.equal(box.sent.length, 2);
});

test("an evening with nothing left is quiet, and one without an index waits for it", async t => {
  const box = machine(), w = await office(t, box, { notes: { "Active Deals/海若机器人/参数.md": { fields: { project: "海若机器人" } }, "Active Deals/北辰光电/交流纪要.md": { fields: { project: "北辰光电" } } } });
  for (const path of ["1. Inbox/空白.md", "1. Inbox/访谈.md"]) w.emit("delete", w.drop(path));
  w.calendar.rows = [];
  await w.hub.refreshCalendar();
  await settle();
  box.choose({ vault: "Personal", meeting: false, evening: "19:00" });
  const { engine } = w.hub, ready = Object.getOwnPropertyDescriptor(engine, "isMetadataReady");
  Object.defineProperty(engine, "isMetadataReady", { configurable: true, get: () => false });
  await w.hub.reminders.tick(WEDNESDAY);
  if (ready) Object.defineProperty(engine, "isMetadataReady", ready); else delete engine.isMetadataReady;
  assert.equal(box.stored.told, undefined);
  await w.hub.reminders.tick(WEDNESDAY + MINUTE);
  assert.deepEqual([box.sent.length, box.stored.told], [0, "2026-12-30"]);
});

test("a click brings the window up and opens the brief, the agenda or the clearing list", async t => {
  const box = machine(), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("甲交流", at), meeting("乙交流", at + 30 * MINUTE), meeting("丙交流", at + 30 * MINUTE)] });
  await w.open("today");
  const seen = [];
  w.view.showBrief = event => seen.push(event.summary);
  const { switchTab } = w.view;
  w.view.switchTab = tab => { seen.push(tab); switchTab.call(w.view, tab); };
  box.choose({ vault: "Personal", meeting: true, evening: "19:00" });
  await w.hub.reminders.tick(at - 9 * MINUTE);
  await w.hub.reminders.tick(at + 21 * MINUTE);
  for (const item of box.sent.filter(n => /会议/.test(n.text))) { item.onclick(); await wait(20); }
  assert.deepEqual(seen, ["甲交流", "agenda"]);
  assert.equal(box.raised, 2);
});

test("a notification the system does not show is said inside the app", async t => {
  const box = machine({ refuses: true }), at = IN_AN_HOUR(), w = await office(t, box, { rows: [meeting("甲交流", at)] });
  w.hub.reminders.patience = 20;
  box.choose(ON);
  await w.hub.reminders.tick(at - 9 * MINUTE);
  await wait(60);
  assert.match(w.api.notices.at(-1), new RegExp(`${clock(at)}.*通知`));
});

test("the settings switch it on with a test notification, and explain what to do when none appears", async t => {
  const box = machine(), w = await office(t, box);
  w.hub.reminders.patience = 20;
  const row = name => { w.settings.display(); return [...w.settings.containerEl.querySelectorAll(".setting-item")].find(el => text(el).includes(name)); };
  assert.equal(row("会前 10 分钟提醒").querySelector("input").checked, false);
  assert.equal(box.sent.length, 0);
  row("会前 10 分钟提醒").querySelector("input").click();
  await wait(60);
  assert.equal(box.stored.meeting, true);
  assert.equal(box.sent.length, 1);
  assert.doesNotMatch(box.sent[0].text, /已开启/, "the button sends the same test, also with everything switched off");
  assert.match(text(w.settings.containerEl), /测试通知已发出/);
  box.refuse(true);
  button(w.settings.containerEl, "测试").click();
  await wait(60);
  assert.match(text(w.settings.containerEl), /系统设置 → 通知（Notifications）→ Obsidian/);
});

test("a switch that could not be saved goes back", async t => {
  const box = machine(), w = await office(t, box);
  w.settings.display();
  box.fill(true);
  const row = name => [...w.settings.containerEl.querySelectorAll(".setting-item")].find(el => text(el).includes(name));
  row("会前 10 分钟提醒").querySelector("input").click();
  assert.match(w.api.notices.at(-1), /没有保存/);
  assert.equal(row("会前 10 分钟提醒").querySelector("input").checked, false);
  const list = row("工作日收尾提醒").querySelector("select");
  list.value = "19:00";
  list.dispatchEvent(new w.screen.window.Event("change"));
  assert.equal(row("工作日收尾提醒").querySelector("select").value, "");
  assert.equal(box.sent.length, 0);
});

test("another vault that already sends is named, and can be relieved", async t => {
  const box = machine();
  box.choose({ vault: "Team", meeting: true, evening: "" });
  const w = await office(t, box);
  w.settings.display();
  assert.match(text(w.settings.containerEl), /由「Team」发送/);
  button(w.settings.containerEl, "改由本库发送").click();
  assert.equal(box.stored.vault, "Personal");
  assert.doesNotMatch(text(w.settings.containerEl), /由「Team」发送/);
});

test("phones and Windows have no reminders of this kind", async t => {
  const box = machine(), at = IN_AN_HOUR();
  box.choose({ ...ON, evening: "19:00" });
  for (const platform of [ios, win]) {
    const w = await office(t, box, { platform, natives: {}, rows: [meeting("甲交流", at)] });
    for (const now of [at - 9 * MINUTE, WEDNESDAY]) await w.hub.reminders.tick(now);
    w.settings.display();
    assert.doesNotMatch(text(w.settings.containerEl), /会前 10 分钟提醒/);
  }
  assert.equal(box.sent.length, 0);
});
