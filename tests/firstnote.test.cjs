// A meeting with a company that has no project yet: its first note makes the project.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { desk, dayFrom } = require("./desk.cjs");
const { settle } = require("./plugin.cjs");
const { load } = require("./support.cjs");
const { text, button } = require("./dom.cjs");

const DAY = 86400_000, TITLE = "青黛材料交流";
const ROWS = [[TITLE, 1], ["北辰光电二期", 1.1], ["策略会", 1.2], ["青黛 聚餐", 1.3, { calendar_name: "家庭", location: null }], ["墨川软件来访", -3]];

async function brief(t, options) {
  const w = await desk(t, { ui: true, rows: ROWS, ...options });
  await w.open("today");
  w.opened = [];
  w.app.workspace.getLeaf = () => ({ app: w.app, view: null, getViewState: () => ({ type: "markdown" }), openFile: async file => void w.opened.push(file.path) });
  w.event = (title = TITLE) => w.hub.calendarData.events.find(e => e.summary === title);
  w.top = () => w.screen.modals.at(-1)?.modalEl;
  w.brief = title => { w.view.showBrief(w.event(title)); return w.top(); };
  w.search = () => w.top().querySelector(".cdh-meeting-project input");
  w.fresh = () => w.top().querySelector(".cdh-new-project");
  w.set = (el, value, name = "input") => { el.value = value; el.dispatchEvent(new w.screen.window.Event(name, { bubbles: true })); };
  w.type = value => w.set(w.search(), value);
  w.form = title => { w.brief(title); w.fresh().click(); return w.top(); };
  w.where = () => text(w.top().querySelector(".cdh-note-path:not(.cdh-note-meeting *)"));
  w.create = async () => { w.top().querySelector(".cdh-note-create").click(); await settle(); };
  w.made = () => [...w.files.keys()].filter(path => /青黛|墨川/.test(path));
  w.projects = () => w.hub.engine.getAllCompanies().map(c => c.name).sort();
  return w;
}

test("the brief of a meeting without a project already looks for the name in its title, and offers the first note", async t => {
  const w = await brief(t);
  w.brief();
  assert.equal(w.search().value, "青黛", "the short name finds more");
  assert.match(text(w.top().querySelector(".cdh-meeting-results")), /未找到项目/);
  assert.equal(text(w.fresh()), "新建项目「青黛材料」，写第一篇纪要", "the company has the whole name");
  w.type("青黛");
  assert.equal(text(w.fresh()), "新建项目「青黛」，写第一篇纪要");
  w.type("  ");
  assert.equal(w.fresh(), null, "without a name there is nothing to make");
  assert.deepEqual([w.made(), w.projects().length], [[], 2], "looking changes nothing");
});

test("the whole name is read from the title, without what the meeting is about", () => {
  const { nameInFull, titleNames } = load(["minutesRules"]);
  for (const [title, name] of [["青黛材料周二上午十点", "青黛材料"], ["墨川软件CEO / 远山资本MD", "墨川软件"], ["与青黛材料沟通", "青黛材料"], ["鼎石&青黛", "青黛"], ["Project Perseus", "Perseus"], ["海岬智造老股-鼎石投资", "海岬智造"], ["青黛 林夏", "青黛"], ["青黛材料周报", "青黛材料"], ["青黛材料月报讨论", "青黛材料"]]) {
    assert.equal(nameInFull(title, titleNames(title, word => word === "鼎石")[0]), name, title);
  }
  for (const title of ["月报", "周报", "年报讨论"]) assert.deepEqual(titleNames(title), [], title);
});

test("a project that exists is chosen, not made again", async t => {
  const w = await brief(t);
  w.brief();
  for (const name of ["北辰光电", " 北辰光电 ", "北辰光电有限公司", "【北辰光电】"]) {
    w.type(name);
    assert.equal(w.fresh(), null, name);
    assert.ok(button(w.top(), "北辰光电"), `${name} finds it`);
  }
  w.type("北辰");
  assert.ok(button(w.top(), "北辰光电"), "what is similar comes first");
  assert.ok(w.fresh(), "but a similar name can be another company");
});

test("nothing is offered where a first note has no place", async t => {
  const w = await brief(t);
  w.brief("青黛 聚餐");
  assert.equal(w.search().value, "", "a private appointment is not looked up");
  w.type("青黛");
  assert.equal(w.fresh(), null);
  w.screen.modals.at(-1).close();
  w.brief("策略会");
  assert.equal(w.search().value, "", "a title that names nobody leaves the search empty");
  for (const name of ["内部任务安排", "20261230", "青"]) { w.type(name); assert.equal(w.fresh(), null, name); }
  w.screen.modals.at(-1).close();
  w.hub.meetings.decide(w.event("墨川软件来访"), null, w.hub.engine);
  w.hub.refreshMeetingLinks(true);
  w.brief("墨川软件来访");
  assert.equal(w.fresh(), null, "a meeting that needs no minutes");
});

test("the first note makes the project and belongs to this meeting", async t => {
  const w = await brief(t);
  w.form();
  assert.match(text(w.top().querySelector(".modal-title")), /新项目/);
  assert.match(text(w.top().querySelector(".cdh-note-heading")), /青黛材料/);
  assert.equal(w.top().querySelector(".cdh-note-kind").value, "meeting");
  assert.equal(w.where(), "新建目录 · Deal Pipeline/Others/【青黛材料】/");
  assert.deepEqual(w.made(), [], "opening the form writes nothing");
  await w.create();
  const [path, ...more] = w.made();
  assert.equal(path, `Deal Pipeline/Others/【青黛材料】/${dayFrom(1)} 青黛材料 · 会议纪要.md`);
  assert.deepEqual(more, []);
  assert.match(w.text.get(path), /^---\nproject: "青黛材料"\ntitle: "青黛材料 · 会议纪要"\ndate: "[\d-]+"\ntype: "meeting-minutes"\n---\n/);
  assert.doesNotMatch(w.text.get(path), /三楼|sector/, "the invitation and an open choice stay out of the note");
  assert.deepEqual(w.projects(), ["北辰光电", "海若机器人", "青黛材料"]);
  const { review, matchedCompany } = w.event();
  assert.deepEqual([review.state, review.path, matchedCompany?.name], ["linked", path, "青黛材料"]);
  assert.deepEqual([w.screen.modals.length, w.opened], [0, [path]], "the note is open for writing");
  w.brief();
  assert.ok(button(w.top(), "青黛材料"), "from now on the meeting has a project");
});

test("the name in the form is the one that was typed, even if the title says something else", async t => {
  const w = await brief(t);
  w.brief("策略会");
  w.type("墨川软件");
  w.fresh().click();
  await w.create();
  assert.equal(w.made().length, 1);
  assert.ok(w.projects().includes("墨川软件"));
  assert.equal(w.event("策略会").review.path, w.made()[0]);
});

test("a sector and a finer one can be chosen, from the folders that are there", async t => {
  const w = await brief(t, { roots: ["Deal Pipeline/New Material/Membrane", "Deal Pipeline/New Material/【旧项目】", "Deal Pipeline/New Material/file", "Deal Pipeline/New Material/_old", "Deal Pipeline/Battery"] });
  w.form();
  const sector = w.top().querySelector(".cdh-note-sector"), finer = w.top().querySelector(".cdh-note-subsector"), row = finer.closest("label");
  assert.deepEqual([sector.value, row.hidden], ["Others", true]);
  assert.equal(text(sector.options[0]), "暂不分类");
  // A field is laid out as a column, which would show it although it is hidden.
  const css = readFileSync(join(__dirname, "../styles.css"), "utf8").split("\n").filter(line => /^\.cdh-field[ []/.test(line)).join("\n");
  w.screen.document.head.createEl("style", { text: css });
  assert.deepEqual([w.screen.window.getComputedStyle(sector.closest("label")).display, w.screen.window.getComputedStyle(row).display], ["flex", "none"]);
  w.set(sector, "New Material");
  assert.deepEqual([...finer.options].map(o => o.value), ["", "Membrane"]);
  assert.equal(row.hidden, false);
  assert.equal(w.where(), "新建目录 · Deal Pipeline/New Material/【青黛材料】/");
  w.set(finer, "Membrane");
  assert.equal(w.where(), "新建目录 · Deal Pipeline/New Material/Membrane/【青黛材料】/");
  w.set(sector, "Battery");
  assert.deepEqual([row.hidden, w.where()], [true, "新建目录 · Deal Pipeline/Battery/【青黛材料】/"], "the finer choice does not go along");
  w.set(sector, "New Material");
  w.set(finer, "Membrane");
  await w.create();
  assert.match(w.made()[0], /^Deal Pipeline\/New Material\/Membrane\/【青黛材料】\//);
  assert.match(w.text.get(w.made()[0]), /\nsector: "New Material"\nsubsector: "Membrane"\n/);
});

test("a project that arrives while the form is open is not made a second time", async t => {
  const w = await brief(t);
  w.form();
  const file = w.put("Active Deals/青黛材料/plan.md", { fields: { project: "青黛材料" }, mtime: Date.now() - DAY });
  w.emit("create", file);
  await settle();
  await w.create();
  assert.deepEqual(w.made(), [file.path]);
  assert.match(text(w.top()), /未创建笔记/);
  w.screen.modals.at(-1).close();
  w.brief();
  assert.ok(button(w.top(), "青黛材料"), "it can be used at once");
});

test("a project that has only just arrived counts too, before the index has taken it in", async t => {
  const w = await brief(t);
  w.form();
  w.emit("create", w.put("Active Deals/青黛材料/plan.md", { fields: { project: "青黛材料" }, mtime: Date.now() - DAY }));
  await w.create();
  await settle();
  assert.deepEqual(w.made(), ["Active Deals/青黛材料/plan.md"]);
  assert.match(text(w.top()), /未创建笔记/);
});

test("a project that arrives while the note is being written stops it", async t => {
  const w = await brief(t);
  w.form();
  const { exists } = w.app.vault.adapter;
  w.app.vault.adapter.exists = async path => {
    w.emit("create", w.put("Active Deals/青黛材料/plan.md", { fields: { project: "青黛材料" }, mtime: Date.now() - DAY }));
    return exists.call(w.app.vault.adapter, path);
  };
  await w.create();
  assert.deepEqual(w.made(), ["Active Deals/青黛材料/plan.md"]);
  assert.match(text(w.top()), /未创建笔记：库内文件正在更新/);
});

test("with files that keep arriving the form gives up after a while and can be sent again", async t => {
  const w = await brief(t);
  w.form();
  const { caughtUp } = w.hub;
  w.hub.caughtUp = () => caughtUp.call(w.hub, 100);
  const file = w.put("Active Deals/北辰光电/log.md", { fields: { project: "北辰光电" }, mtime: Date.now() });
  w.emit("create", file);
  await w.create();
  assert.match(text(w.top()), /未创建笔记：库内文件正在更新/);
  await settle();
  await w.create();
  assert.equal(w.made().length, 1);
});

test("a meeting can still be linked when that failed at first and the project is known by then", async t => {
  const w = await brief(t);
  w.form();
  const { attachCreated } = w.hub.meetings;
  w.hub.meetings.attachCreated = () => { throw new Error("存储空间不足。"); };
  await w.create();
  await settle();
  assert.match(text(w.top()), /已创建 .*未能关联会议。存储空间不足。/);
  assert.equal(w.event().matchedCompany?.name, "青黛材料", "the title matches the new project now");
  w.hub.meetings.attachCreated = attachCreated;
  await w.create();
  assert.deepEqual([w.screen.modals.length, w.made().length, w.event().review.state], [0, 1, "linked"], text(w.top()));
});

test("a name is offered as its folder can be called", async t => {
  const w = await brief(t);
  w.brief();
  w.type("AC#ME/墨川");
  assert.equal(text(w.fresh()), "新建项目「AC-ME-墨川」，写第一篇纪要");
  w.fresh().click();
  assert.equal(w.where(), "新建目录 · Deal Pipeline/Others/【AC-ME-墨川】/");
  await w.create();
  assert.match(w.text.get(w.made()[0]), /^---\nproject: "AC-ME-墨川"\n/);
  w.brief("策略会");
  w.type("AC#ME/墨川");
  assert.ok(button(w.top(), "AC-ME-墨川"), "the first spelling finds it");
  assert.equal(w.fresh(), null);
});

test("a finer sector that was renamed meanwhile is not made again", async t => {
  const w = await brief(t, { roots: ["Deal Pipeline/New Material/Membrane"] });
  w.form();
  w.set(w.top().querySelector(".cdh-note-sector"), "New Material");
  w.set(w.top().querySelector(".cdh-note-subsector"), "Membrane");
  w.app.vault.getAbstractFileByPath("Deal Pipeline/New Material").children.length = 0;
  await w.create();
  assert.deepEqual(w.made(), []);
  assert.match(text(w.top()), /未创建笔记/);
});

test("a key that is held down on the button does not also send the form", async t => {
  const w = await brief(t);
  w.form();
  const title = w.top().querySelector(".cdh-new-title"), enter = repeat => title.dispatchEvent(new w.screen.window.KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true }));
  enter(true);
  await settle();
  assert.deepEqual(w.made(), []);
  enter(false);
  await settle();
  assert.equal(w.made().length, 1);
});

test("a closed form leaves nothing behind", async t => {
  const w = await brief(t);
  w.form();
  button(w.top(), "取消").click();
  await settle();
  assert.deepEqual([w.made(), w.projects().length, w.event().review?.state], [[], 2, undefined]);
});

test("in a team vault the first note goes to the member's own folder", async t => {
  const own = { fields: { project: "云岭设备" } };
  const w = await brief(t, { name: "Team", roots: ["10-Mia", "20-Leo/02-项目储备/Robotics", "20-Leo/01-在手项目", "30-Zoe"], notes: { "20-Leo/01-在手项目/云岭设备/plan.md": own },
    stored: { "cdh-deal-hub:my-folder": "Leo", "cdh-deal-hub:private-vault": null } });
  w.form();
  assert.equal(w.where(), "新建目录 · 20-Leo/02-项目储备/Others/【青黛材料】/");
  assert.match(text(w.top()), /团队可见/);
  await w.create();
  assert.deepEqual(w.made().map(path => path.slice(0, path.lastIndexOf("/"))), ["20-Leo/02-项目储备/Others/【青黛材料】"]);
});

test("a team vault that has not arrived completely gets no project", async t => {
  const w = await brief(t, { name: "Team", roots: ["20-Leo"], stored: { "cdh-deal-hub:my-folder": "Leo", "cdh-deal-hub:private-vault": null } });
  assert.equal(w.hub.profile.team, false, "it cannot be told from a private one");
  w.brief();
  assert.equal(w.fresh(), null);
  const own = await brief(t, { name: "Team", roots: ["20-Leo"], stored: { "cdh-deal-hub:my-folder": "Leo", "cdh-deal-hub:private-vault": "Team" } });
  own.brief();
  assert.ok(own.fresh(), "unless its owner has said that it is private");
});
