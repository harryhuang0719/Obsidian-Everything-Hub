const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, task, dayFrom } = require("./desk.cjs");
const { settle, wait } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");

const DAY = 86400_000;

/** The search that belongs to the app. It reads every word of every note. */
function appSearch(w, enabled = true) {
  const asked = [], plugin = { enabled, instance: { openGlobalSearch: query => asked.push(query) } };
  w.app.internalPlugins = { getPluginById: id => id === "global-search" ? plugin : null };
  return asked;
}

/** Panes the way the host keeps them: a split is new, empty and in front, a pane at work does not hear a second call, a link to another pane is
 * a field of the pane and not part of its state, and a file without a view of its own opens in another app. A split opens in the window where
 * the reader was last. A hub in a sidebar does not count for that, and has the main window as its own. */
const inWindow = name => ({ getContainer: () => name });
function panes(w) {
  const beside = { name: "tabs beside the hub" }, open = [];
  Object.assign(w.view.leaf, { parent: { name: "tabs of the hub" }, getRoot: () => "sidebar", ...inWindow("main") });
  w.slow = 5;
  w.last = inWindow("main");
  w.app.workspace.getMostRecentLeaf = () => w.last;
  w.app.workspace.getLeaf = kind => {
    const leaf = w.last = { app: w.app, kind, parent: beside, view: {}, pinned: false, group: null, state: { type: "empty" }, getRoot: () => "root", ...inWindow(w.last.getContainer()),
      getViewState: () => ({ ...leaf.state, ...(leaf.pinned && { pinned: true }) }),
      async openFile(file, options) {
        if (leaf.working) return;
        leaf.working = true;
        await wait(w.slow);
        leaf.working = false;
        leaf.options = options;
        if (file.extension === "docx") return;
        leaf.view = { file };
        leaf.state = { type: file.extension === "md" ? "markdown" : file.extension };
      },
      detach() { open.splice(open.indexOf(leaf), 1); leaf.parent = null; leaf.view = {}; } };
    open.push(leaf);
    return leaf;
  };
  return open;
}

async function archive(t, names) {
  const w = await desk(t, { ui: true, notes: Object.fromEntries(names.map(name => [`1. Inbox/${name}`, {}])) });
  const root = await w.open("archive"), open = panes(w);
  const row = name => [...root.querySelectorAll(".cdh-archive-left .cdh-fr-info")].find(el => text(el).includes(name));
  const click = async (name, options = {}) => { row(name).dispatchEvent(new w.screen.window.MouseEvent("click", { bubbles: true, ...options })); await wait(20); };
  return { w, open, click, shown: () => open.map(leaf => leaf.view.file?.name) };
}

test("notes open one after the other in the pane that the hub opened", async t => {
  const { open, click, shown } = await archive(t, ["a.md", "b.md", "c.md"]);
  await click("a.md");
  await click("b.md");
  assert.deepEqual(shown(), ["b.md"]);
  assert.equal(open[0].kind, "split");
  assert.equal(open[0].options.active, true, "it comes to the front like a new one");
  await click("c.md", { metaKey: true });
  assert.deepEqual(shown(), ["b.md", "c.md"]);
  assert.equal(open[1].kind, "tab");
  assert.equal(open[1].options, undefined, "whether a new tab comes to the front is a setting of the host");
  await click("a.md");
  assert.deepEqual(shown(), ["a.md", "c.md"], "a tab that was asked for stays");
});

test("a pane that the reader has taken over is left alone", async t => {
  const taken = {
    "pinned": leaf => { leaf.pinned = true; },
    "linked to another": leaf => { leaf.group = "g1"; },
    "used for another note": (leaf, w) => { leaf.view = { file: w.files.get("Active Deals/北辰光电/plan.md") }; },
    "moved to other tabs or another window": leaf => { leaf.parent = { name: "other tabs" }; },
    "joined by the hub, which a note would now cover": (leaf, w) => { w.view.leaf.parent = leaf.parent; },
    "left behind when the reader went to another window": (leaf, w) => { w.last = inWindow("second"); },
    "closed": leaf => leaf.detach(),
  };
  for (const [how, take] of Object.entries(taken)) {
    const { w, open, click } = await archive(t, ["a.md", "b.md"]);
    await click("a.md");
    const [first] = open;
    take(first, w);
    const kept = first.view.file;
    await click("b.md");
    assert.notEqual(open.at(-1), first, how);
    assert.equal(open.at(-1).view.file.name, "b.md", how);
    assert.equal(first.view.file, kept, how);
  }
});

test("a hub in a sidebar needs one pane only, in another window too", async t => {
  const { w, click, shown } = await archive(t, ["a.md", "b.md"]);
  w.last = inWindow("second");
  await click("a.md");
  await click("b.md");
  assert.deepEqual(shown(), ["b.md"]);
});

test("a note that was renamed in the meantime does not cost the pane", async t => {
  const { w, click, shown } = await archive(t, ["a.md", "b.md"]);
  await click("a.md");
  const file = w.files.get("1. Inbox/a.md");
  Object.assign(file, { path: "1. Inbox/neu.md", name: "neu.md", basename: "neu" });
  await click("b.md");
  assert.deepEqual(shown(), ["b.md"]);
});

test("a file for another app leaves no empty pane and the hub's pane as it was", async t => {
  const { click, shown } = await archive(t, ["a.md", "b.md", "合同.docx"]);
  await click("合同.docx");
  assert.deepEqual(shown(), []);
  await click("a.md");
  await click("合同.docx");
  await click("b.md");
  assert.deepEqual(shown(), ["b.md"]);
});

test("another note clicked while the pane is at work is shown all the same", async t => {
  const { w, click, shown } = await archive(t, ["a.md", "b.md", "c.md"]);
  await click("a.md");
  w.slow = 40;
  await click("b.md");
  await click("c.md");
  await wait(40);
  assert.deepEqual(shown(), ["b.md", "c.md"]);
  w.slow = 5;
  await click("a.md");
  assert.deepEqual(shown(), ["b.md", "a.md"], "one of them is the hub's pane again");
});

test("a pane that is ready late does not take the place of a newer one", async t => {
  const { w, click, shown } = await archive(t, ["a.md", "b.md", "c.md", "合同.docx"]);
  await click("a.md");
  w.slow = 60;
  await click("合同.docx"); // its app opens it, and the pane still shows a.md
  w.slow = 5;
  await click("b.md");
  await wait(40);
  await click("c.md");
  assert.deepEqual(shown(), ["a.md", "c.md"]);
});

test("a double click opens one pane", async t => {
  const { open, click, shown } = await archive(t, ["a.md"]);
  await Promise.all([click("a.md", { detail: 1 }), click("a.md", { detail: 2 })]);
  assert.deepEqual(shown(), ["a.md"]);
  open[0].detach();
  await click("a.md");
  assert.deepEqual(shown(), ["a.md"], "a later click opens it again");
});

test("a double click opens one pane while another note is still opening", async t => {
  const { w, click, shown } = await archive(t, ["a.md", "b.md"]);
  w.slow = 30;
  await click("a.md");
  w.slow = 60;
  await click("b.md"); // a.md is there before the second half comes
  await click("b.md");
  await wait(60);
  assert.deepEqual(shown(), ["a.md", "b.md"]);
});

/** The day page with many unread notes: the newest first, and those of 北辰光电 merged into its actions. */
async function feed(t) {
  const notes = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`Active Deals/青禾/更新-${String(i).padStart(2, "0")}.md`, { fields: { project: "青禾" }, mtime: Date.now() - DAY - i * 1000, unseen: true }]));
  const w = await desk(t, { ui: true, notes });
  w.root = await w.open("today");
  w.feed = () => w.root.querySelector(".cdh-feed-list");
  w.rows = () => [...w.feed().querySelectorAll(".cdh-update-title")].map(text);
  w.page = () => w.feed().querySelector(".cdh-page-number")?.value;
  return w;
}

test("an update that did not open stays unread, with a double click too", async t => {
  const w = await feed(t), [first] = w.rows();
  const press = async () => {
    const title = w.feed().querySelector(".cdh-update-title");
    for (const detail of [1, 2]) title.dispatchEvent(new w.screen.window.MouseEvent("click", { bubbles: true, detail }));
    await wait(20);
    await settle();
  };
  w.app.workspace.getLeaf = () => ({ view: {}, getViewState: () => ({ type: "empty" }), detach() {}, openFile: async () => { await wait(5); throw new Error("not downloaded"); } });
  await press();
  assert.equal(w.rows()[0], first);
  panes(w);
  await press();
  assert.notEqual(w.rows()[0], first);
});

test("the feed stays on its page while updates are read", async t => {
  const w = await feed(t);
  button(w.feed(), "下一页").click();
  assert.equal(w.page(), "2");
  const [first] = w.rows();
  button([...w.feed().querySelectorAll(".cdh-update-row")][0], "已读").click();
  await settle();
  assert.equal(w.page(), "2");
  assert.ok(!w.rows().includes(first));
  button(w.root.querySelector(".cdh-feed-filters"), "已读").click();
  button(w.root.querySelector(".cdh-feed-filters"), "未读").click();
  assert.equal(w.page(), "2", "a look at another list does not lose the place");
  w.view.openCompanyDrawer(w.key("青禾"), "updates");
  assert.equal(w.root.querySelector(".cdh-drawer .cdh-page-number").value, "1", "the list of a project has a place of its own");
  w.view.switchTab("agenda");
  w.view.switchTab("today");
  assert.equal(w.page(), "1", "a new visit starts at the top");
});

test("when the last pages of the feed have emptied, what is new is on the page that is left", async t => {
  const w = await feed(t), rows = () => [...w.feed().querySelectorAll(".cdh-update-row")];
  button(w.feed(), "下一页").click();
  button(w.feed(), "下一页").click();
  assert.equal(w.page(), "3");
  while (w.page()) { button(rows()[0], "已读").click(); await wait(0); }
  for (let i = 0; i < 9; i++) w.emit("create", w.put(`Active Deals/青禾/下午-${i}.md`, { fields: { project: "青禾" }, mtime: Date.now() - i * 1000 }));
  await settle();
  await settle();
  assert.equal(w.page(), "1");
  assert.equal(w.rows()[0], "下午-0");
});

test("merged updates stay open until the reader folds them, and only where something is merged", async t => {
  const w = await feed(t), more = () => w.feed().querySelector(".cdh-merged-updates");
  assert.match(text(more()), /已合并 1 条未读/);
  more().click();
  assert.match(text(more()), /收起/);
  button([...w.feed().querySelectorAll(".cdh-update-row")][0], "已读").click();
  await settle();
  assert.match(text(more()), /收起/, "reading one does not fold the rest");
  w.view.openCompanyDrawer(w.key("北辰光电"), "updates");
  assert.equal(w.root.querySelector(".cdh-drawer .cdh-merged-updates"), null);
  more().click();
  assert.match(text(more()), /已合并 1 条未读/);
  more().click();
  while (!w.rows().includes("交流纪要")) button(w.feed(), "下一页").click();
  button([...w.feed().querySelectorAll(".cdh-update-row")].find(row => /交流纪要/.test(text(row))), "已读").click();
  await settle();
  assert.equal(more(), null, "with nothing merged there is nothing to fold");
});

test("a long list of actions stays on its page, and the day page says how many there are", async t => {
  const followUps = { 北辰光电: Array.from({ length: 30 }, (_, i) => task(`a${String(i).padStart(2, "0")}`, dayFrom(-3))) };
  const w = await desk(t, { ui: true, followUps }), root = await w.open("today");
  const all = root.querySelector('.cdh-day-shortcuts [data-filter="open"]');
  assert.equal(text(all), "全部行动 30");
  all.click();
  const list = () => root.querySelector(".cdh-agenda-results"), page = () => list().querySelector(".cdh-page-number")?.value;
  button(list(), "下一页").click();
  assert.equal(page(), "2");
  const rows = () => [...list().querySelectorAll(".cdh-action-row")], before = text(rows()[0]);
  rows()[0].querySelector("input,button").click();
  await settle();
  assert.equal(page(), "2");
  assert.notEqual(text(rows()[0]), before);
});

test("the brief of a meeting without a project looks up in the whole vault whom the title names", async t => {
  const w = await desk(t, { ui: true, rows: [["极昼科技老股沟通", 1], ["青黛 Alex / 墨川 / Bob", 1.1], ["极昼 聚餐", 1.2, { calendar_name: "家庭", location: null }], ["策略会", 1.3], ["海若机器人二期", 1.4], ["鼎石 x 极昼", 1.5]],
    // One firm in the titles of three projects: the reader's own.
    notes: Object.fromEntries(["北辰光电", "海若机器人", "沧澜新材"].map(name => [`Active Deals/${name}/鼎石内部讨论.md`, { fields: { project: name } }])) });
  const asked = appSearch(w);
  await w.open("today");
  const brief = title => { w.view.showBrief(w.hub.calendarData.events.find(e => e.summary === title)); return w.screen.modals.at(-1); };
  const names = title => { const modal = brief(title), found = [...modal.modalEl.querySelectorAll(".cdh-meeting-lookup button")].map(text); modal.close(); return found; };
  assert.deepEqual(names("青黛 Alex / 墨川 / Bob"), ["青黛", "Alex", "墨川"]);
  w.hub.profile.members.push("Alex");
  assert.deepEqual(names("青黛 Alex / 墨川 / Bob"), ["青黛", "墨川", "Bob"], "one's own people need no looking up");
  assert.deepEqual(names("鼎石 x 极昼"), ["极昼"], "nor does one's own firm");
  for (const title of ["海若机器人二期", "极昼 聚餐", "策略会"]) assert.deepEqual(names(title), [], title);
  const other = brief("海若机器人二期");
  button(other.modalEl, "更换项目").click();
  assert.equal(other.modalEl.querySelector(".cdh-meeting-lookup"), null, "another project is chosen from a list");
  other.close();
  const modal = brief("极昼科技老股沟通");
  assert.match(text(modal.modalEl.querySelector(".cdh-meeting-lookup")), /全库/);
  button(modal.modalEl.querySelector(".cdh-meeting-lookup"), "极昼").click();
  assert.deepEqual([asked, w.screen.modals.length], [['"极昼"'], 0]);
});

test("what is typed on the search page can be looked up in every note in full", async t => {
  const w = await desk(t, { ui: true }), asked = appSearch(w), root = await w.open("search"), full = () => button(root, "Obsidian 搜索");
  const type = async value => { const box = root.querySelector(".cdh-search-input"); box.value = value; box.dispatchEvent(new w.screen.window.Event("input", { bubbles: true })); await wait(400); };
  assert.equal(full().hidden, true, "there is nothing to look up yet");
  await type('北辰 "估值" a\\b');
  assert.equal(full().hidden, false);
  full().click();
  assert.deepEqual(asked, ['"北辰" "\\"估值\\"" "a\\\\b"'], "every word as it is typed");
  root.querySelector('[data-scope="action"]').click();
  assert.equal(full().hidden, true, "actions are not in the notes");
  root.querySelector('[data-scope="note"]').click();
  assert.equal(full().hidden, false);
  for (const off of [() => appSearch(w, false), () => { w.app.internalPlugins = undefined; }]) {
    off();
    full().click();
    assert.match(w.api.notices.pop(), /「搜索」.*核心插件/);
  }
  assert.equal(asked.length, 1);
});

test("with nothing to do today the action block is one line", async t => {
  const block = w => w.root.querySelector(".cdh-today-due");
  const idle = await desk(t, { ui: true, followUps: { 北辰光电: [task("next", dayFrom(3))] } });
  idle.root = await idle.open("today");
  assert.equal(block(idle).childElementCount, 1);
  assert.match(text(block(idle)), /今日重点.*全部行动 1.*选重点.*行动/);
  button(block(idle), "全部行动").click();
  assert.equal(idle.view.activeTab, "agenda");
  const busy = await desk(t, { ui: true });
  busy.root = await busy.open("today");
  assert.ok(block(busy).childElementCount > 1);
  assert.match(text(block(busy)), /事项 late/);
});

test("the last projects come first in the row of recent work, with their stage", async t => {
  const w = await desk(t, { ui: true }), key = w.key("海若机器人"), other = w.key("北辰光电");
  w.root = await w.open("today");
  for (const id of [other, key]) { w.view.openCompanyDrawer(id); w.view.closeCompanyDrawer?.(); }
  w.view.switchTab("board");
  w.view.switchTab("today");
  const row = [...w.root.querySelectorAll(".cdh-resume-btn")], stage = w.hub.getEffectiveStage(w.hub.engine.getCompany(key));
  assert.match(text(row[0]), /^海若机器人/);
  assert.match(text(row[1]), /^北辰光电/);
  assert.deepEqual([stage, text(row[0].querySelector(".cdh-resume-stage"))], ["active", "CDH重点"]);
  assert.equal(row.filter(el => text(el).startsWith("海若机器人")).length, 1, "each project once");
});
