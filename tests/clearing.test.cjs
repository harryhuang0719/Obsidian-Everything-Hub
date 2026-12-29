const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, task, dayFrom, MINUTES, moveOutside } = require("./desk.cjs");
const { mac } = require("./support.cjs");
const { settle } = require("./plugin.cjs");

const copy = value => JSON.parse(JSON.stringify(value));
const modules = ["clearing", "meetingArchive"];
const open = async (t, options) => desk(t, { modules, ...options });
/** What the program proposes for the meetings, and everything a person could tick in the other groups. */
const proposed = list => list.meetings.filter(p => p.action === "link" || p.action === "skip");
const everything = (w, list, later = false) => ({ later, actions: list.actions, meetings: proposed(list), projects: list.projects, inbox: list.inbox });
const only = meetings => ({ later: false, actions: [], meetings, projects: [], inbox: [] });
const waiting = w => {
  const list = w.api.collectClearing(w.hub);
  return { actions: list.actions.map(a => a.action.id), meetings: list.meetings.map(p => [p.event.summary, p.action]), waiting: list.waiting.map(p => p.event.summary),
    projects: list.projects.map(p => [p.company.name, p.items.length]), inbox: list.inbox.map(i => i.name).sort(), unread: list.unread };
};

test("the list holds what is due, undecided, unread and unfiled, and nothing else", async t => {
  const w = await open(t);
  assert.deepEqual(waiting(w), {
    actions: ["late", "today"],
    meetings: [["北辰光电交流", "link"], ["内部例会", "skip"], ["云岫来访", "none"]], waiting: ["青禾来访"],
    projects: [["海若机器人", 1], ["北辰光电", 1]], inbox: ["空白.md", "访谈.md"], unread: "" });
  const [link] = w.api.collectClearing(w.hub).meetings;
  assert.equal(link.path, MINUTES);
  assert.equal(link.mtime, w.files.get(MINUTES).stat.mtime);
});

test("a calendar that could not be read is reported, never taken for an empty one", async t => {
  const w = await open(t);
  w.calendar.fail = true;
  await w.hub.refreshCalendar();
  const list = w.api.collectClearing(w.hub);
  assert.deepEqual(list.meetings, []);
  assert.match(list.unread, /日历|日程/);
  const off = await open(t, { stored: { "cdh-deal-hub:calendar-permissions": null } });
  assert.match(off.api.collectClearing(off.hub).unread, /没有开启/);
});

test("one confirmation handles every group, says what it did and can be taken back completely", async t => {
  const w = await open(t), before = waiting(w), actions = copy(w.hub.settings.followUps);
  const heard = [];
  for (const name of ["actions-updated", "activity-reviewed", "calendar-updated", "inbox-updated"]) w.hub.engine.on(name, () => heard.push(name));
  const result = await w.api.runClearing(w.hub, everything(w, w.api.collectClearing(w.hub)));
  assert.deepEqual(result.done, ["2 项行动已完成", "1 场会议已关联纪要", "1 场会议设为无需归档", "2 个项目的动态已读", "2 件文件不再提示"]);
  assert.deepEqual(result.left, []);
  assert.deepEqual(waiting(w), { ...before, actions: [], meetings: [["云岫来访", "none"]], projects: [], inbox: [] });
  assert.deepEqual(heard.sort(), ["actions-updated", "activity-reviewed", "calendar-updated", "inbox-updated"]);
  assert.equal(w.hub.lastClearing, result);

  const undone = await w.api.undoClearing(w.hub);
  assert.deepEqual(undone.left, []);
  assert.deepEqual(waiting(w), before);
  assert.deepEqual(copy(w.hub.settings.followUps), actions);
  assert.equal(w.hub.lastClearing, undefined);
});

test("moving to tomorrow is said as such", async t => {
  const w = await open(t), list = w.api.collectClearing(w.hub);
  const result = await w.api.runClearing(w.hub, { later: true, actions: list.actions, meetings: [], projects: [], inbox: [] });
  assert.deepEqual(result.done, ["2 项行动顺延到明天"]);
  assert.deepEqual(w.hub.settings.followUps[w.key("北辰光电")].filter(a => a.due === dayFrom(1)).map(a => a.id).sort(), ["late", "today"]);
});

test("a group that cannot be saved leaves the others done and stays available", async t => {
  const w = await open(t), before = waiting(w), save = w.app.saveLocalStorage;
  w.app.saveLocalStorage = (key, value) => { if (!/meeting-history|inbox-dismissed/.test(key)) save(key, value); };
  const result = await w.api.runClearing(w.hub, everything(w, w.api.collectClearing(w.hub)));
  assert.deepEqual(result.done, ["2 项行动已完成", "2 个项目的动态已读"]);
  assert.equal(result.left.length, 2);
  assert.match(result.left[0], /^会议没有处理：.*存储空间/);
  assert.match(result.left[1], /^收件箱没有处理：.*存储空间/);
  assert.deepEqual(waiting(w), { ...before, actions: [], projects: [] });
  w.app.saveLocalStorage = save;
  await w.api.undoClearing(w.hub);
  assert.deepEqual(waiting(w), before);
});

test("rows that changed after they were shown stay as they are and are counted", async t => {
  const w = await open(t, { rows: [["站台沟通", -5.3, { location: null }]] }), list = w.api.collectClearing(w.hub), key = w.key("北辰光电");
  const chosen = everything(w, list);
  // Meanwhile: one action edited, the minutes edited, one meeting moved, one project and one waiting file updated.
  await w.hub.updateFollowUp(key, { kind: "save", previous: w.hub.settings.followUps[key].find(a => a.id === "today"), text: "改过", due: dayFrom(0) });
  for (const path of [MINUTES, "Active Deals/海若机器人/参数.md", "1. Inbox/访谈.md"]) { w.files.get(path).stat.mtime = Date.now(); w.emit("modify", w.files.get(path)); w.changed(w.files.get(path)); }
  w.calendar.rows = w.calendar.rows.map(r => r[0] === "站台沟通" ? [r[0], -5.2, r[2]] : r);
  await w.hub.refreshCalendar();
  await settle();
  const result = await w.api.runClearing(w.hub, chosen);
  assert.deepEqual(result.done, ["1 项行动已完成", "1 场会议设为无需归档", "1 件文件不再提示"]);
  assert.deepEqual(result.left, ["1 项行动刚有改动", "北辰光电交流：纪要刚被移动、删除或修改过，请重新核对。", "站台沟通：日程已变化，请重新核对。", "2 条动态刚有更新", "1 件文件刚有变化"]);
});

test("no meeting is decided while the calendar cannot be read, and the reason is given", async t => {
  const w = await open(t), meetings = proposed(w.api.collectClearing(w.hub));
  w.calendar.fail = true;
  await w.hub.refreshCalendar();
  const { done, left } = await w.api.runClearing(w.hub, { later: false, actions: [], meetings, projects: [], inbox: [] });
  assert.deepEqual([done, left], [[], [`会议没有处理：${w.hub.calendarData.error}`]]);
});

test("a word for a field in the title does not bring in the minutes of a project whose name begins with it", async t => {
  const minutes = fields => ({ fields: { type: "meeting", date: dayFrom(-3), ...fields } }), right = "Industry Research/远岸材料访谈纪要.md";
  const w = await open(t, { rows: [["储能 远岸材料 访谈", -3]], notes: { "Active Deals/储能网联/plan.md": { fields: { project: "储能网联", sector: "储能" } },
    "Active Deals/储能网联/储能网联周会纪要.md": minutes({ project: "储能网联" }), [right]: minutes() } });
  assert.equal(w.hub.calendarData.events.find(e => e.summary.startsWith("储能")).matchedCompany ?? null, null);
  assert.equal(w.api.collectClearing(w.hub).meetings.find(p => p.event.summary.startsWith("储能")).path, right);
});

test("a meeting whose evidence has changed since the list was drawn is left for another look", async t => {
  const minutes = () => ({ fields: { project: "海若机器人", type: "meeting", date: dayFrom(-4.2) }, mtime: Date.now() });
  const w = await open(t, { rows: [["云澜", -4, { location: null }], ["竞界", -4.1, { location: null }], ["海若机器人沟通", -4.2]], notes: { "Active Deals/海若机器人/上午场.md": minutes() } });
  const titles = ["云澜", "竞界", "海若机器人沟通"], shown = w.api.collectClearing(w.hub).meetings.filter(p => titles.includes(p.event.summary));
  assert.deepEqual(shown.map(p => p.action).sort(), ["link", "skip", "skip"]);
  // Meanwhile: possible minutes arrive, a project gets its first note, and that day has a second set of minutes.
  for (const [path, note] of [["Notes/云澜沟通纪要.md", { fields: { type: "meeting", date: dayFrom(-4) } }], ["Active Deals/竞界/plan.md", { fields: { project: "竞界" } }],
    ["Active Deals/海若机器人/下午场.md", minutes()]]) w.emit("create", w.put(path, note));
  await settle();
  const result = await w.api.runClearing(w.hub, { later: false, actions: [], meetings: shown, projects: [], inbox: [] });
  assert.deepEqual(result.done, []);
  assert.deepEqual(result.left.slice().sort(), titles.map(title => `${title}：依据有变化，请重新核对。`).sort());
  assert.ok(w.hub.calendarData.events.filter(e => titles.includes(e.summary)).every(e => ["pending", "candidate"].includes(e.review.state)));
});

test("a meeting without minutes, and one that just ended, can be settled in the list, and minutes that come later open them again", async t => {
  const w = await open(t), before = waiting(w), list = w.api.collectClearing(w.hub), [guest] = list.meetings.filter(p => p.action === "none"), [fresh] = list.waiting;
  assert.deepEqual([guest, fresh].map(p => [p.event.summary, p.action]), [["云岫来访", "none"], ["青禾来访", "wait"]]);
  const settle_ = () => w.api.runClearing(w.hub, only([guest, fresh]));
  assert.deepEqual(await settle_().then(({ done, left }) => [done, left]), [["2 场会议设为无需归档"], []]);
  const rest = waiting(w);
  assert.deepEqual([rest.meetings.map(([title]) => title), rest.waiting], [["北辰光电交流", "内部例会"], []]);
  await w.api.undoClearing(w.hub);
  assert.deepEqual(waiting(w), before);
  await settle_();
  for (const [title, day] of [["云岫来访", -4], ["青禾来访", -0.4]]) w.emit("create", w.put(`Notes/${title}纪要.md`, { fields: { type: "meeting", date: dayFrom(day) } }));
  await settle();
  assert.deepEqual(waiting(w).meetings.filter(([title]) => /来访/.test(title)).map(([title]) => title), ["云岫来访", "青禾来访"]);
});

test("minutes that turn up between the list and the click keep their meeting from being settled without them", async t => {
  const w = await open(t), list = w.api.collectClearing(w.hub), shown = [...list.meetings.filter(p => p.action === "none"), ...list.waiting];
  // Two notes for the first, which need a choice, and one for the second.
  for (const [name, day] of [["云岫来访纪要", -4], ["云岫来访补充", -4], ["青禾来访纪要", -0.4]]) w.emit("create", w.put(`Notes/${name}.md`, { fields: { type: "meeting", date: dayFrom(day) } }));
  await settle();
  const { done, left } = await w.api.runClearing(w.hub, only(shown));
  assert.deepEqual([done, left], [[], ["云岫来访：依据有变化，请重新核对。", "青禾来访：依据有变化，请重新核对。"]]);
});

test("that time has passed since the list was drawn is no new evidence", async t => {
  const w = await open(t), list = w.api.collectClearing(w.hub), by = title => list.meetings.find(p => p.event.summary === title);
  // Two days are over, so what was waiting counts as missing. Three days are over, so it is even proposed.
  const shown = [{ ...by("云岫来访"), action: "wait" }, { ...by("内部例会"), action: "none" }];
  assert.deepEqual((await w.api.runClearing(w.hub, only(shown))).done, ["2 场会议设为无需归档"]);
});

test("a meeting that needs a choice is not settled by the list, whoever asks for it", async t => {
  const talk = name => [`Notes/${name}.md`, { fields: { type: "meeting", date: dayFrom(-4) } }];
  const w = await open(t, { notes: Object.fromEntries([talk("云岫来访上午"), talk("云岫来访下午")]) }), [ask] = w.api.collectClearing(w.hub).meetings.filter(p => p.event.summary === "云岫来访");
  assert.equal(ask.action, "ask");
  const { done, left } = await w.api.runClearing(w.hub, only([ask]));
  assert.deepEqual([done, left], [[], []]);
});

test("undoing a decision on an older meeting lists it again at once", async t => {
  const w = await open(t, { rows: [["远岫来访", -10, { location: null }]], stored: { "cdh-deal-hub:meeting-since:v1": Date.now() - 15 * 86400_000 } });
  const listed = () => waiting(w).meetings.some(([title]) => title === "远岫来访");
  const meetings = w.api.collectClearing(w.hub).meetings.filter(p => p.event.summary === "远岫来访");
  assert.deepEqual((await w.api.runClearing(w.hub, { later: false, actions: [], meetings, projects: [], inbox: [] })).done, ["1 场会议设为无需归档"]);
  await w.hub.refreshCalendar();
  assert.equal(w.hub.calendarData.events.some(e => e.summary === "远岫来访"), false, "a decided meeting leaves the calendar after a week");
  assert.deepEqual(await w.api.undoClearing(w.hub), { done: ["1 场会议已恢复"], left: [] });
  assert.equal(listed(), true);
});

const KEPT = "Active Deals/北辰光电/纪要/交流纪要.md";
const talk = w => w.hub.calendarData.events.find(e => e.summary === "北辰光电交流").review;

test("what was settled stays settled when its files are moved outside Obsidian, whichever half is reported first", async t => {
  for (const first of ["delete", "create"]) {
    const w = await open(t, { platform: mac }), key = w.key("北辰光电"), source = { path: MINUTES, label: "交流纪要", mtime: w.files.get(MINUTES).stat.mtime };
    await w.hub.addFollowUps([{ key, text: "寄出合同", due: dayFrom(5), source }]);
    await w.api.runClearing(w.hub, everything(w, w.api.collectClearing(w.hub)));
    assert.equal(talk(w).path, MINUTES, "the sample must be linked first");
    await moveOutside(w, MINUTES, KEPT, first);
    await moveOutside(w, "1. Inbox/空白.md", "1. Inbox/待分类/空白.md", first);
    assert.deepEqual([talk(w).state, talk(w).path], ["linked", KEPT], first);
    assert.equal(w.hub.work.locations.get(key, w.hub.settings.followUps[key].find(a => a.text === "寄出合同")).path, KEPT, first);
    assert.deepEqual([waiting(w).projects, waiting(w).inbox], [[], []], first);
  }
});

test("a link does not pass to another file in the same place, and a later decision outlives the return of the note", async t => {
  const w = await open(t), decide = path => w.hub.meetings.decide(w.hub.calendarData.events.find(e => e.summary === "北辰光电交流"), path, w.hub.engine);
  const { stat } = w.files.get(MINUTES), more = { fields: w.meta.get(MINUTES), size: stat.size };
  decide(MINUTES);
  w.emit("delete", w.drop(MINUTES));
  w.emit("create", w.put(MINUTES, { ...more, mtime: Date.now() }));
  await settle();
  assert.notEqual(talk(w).state, "linked", "another version was put there, and nobody has confirmed that one");
  decide(null);
  w.emit("create", w.put(KEPT, { ...more, mtime: stat.mtime }));
  await settle();
  assert.equal(talk(w).state, "skipped");
});

test("a second run replaces what can be undone, and a failed undo can be tried again", async t => {
  const w = await open(t), list = w.api.collectClearing(w.hub), none = { later: false, actions: [], meetings: [], projects: [], inbox: [] };
  await w.api.runClearing(w.hub, { ...none, inbox: list.inbox });
  await w.api.runClearing(w.hub, { ...none, projects: list.projects });
  const idle = await w.api.runClearing(w.hub, { ...none, projects: list.projects });
  assert.deepEqual([idle.done, idle.left], [[], ["2 条动态刚有更新"]]);
  const save = w.app.saveLocalStorage;
  w.app.saveLocalStorage = () => {};
  const failed = await w.api.undoClearing(w.hub);
  assert.match(failed.left[0], /动态.*存储空间/);
  w.app.saveLocalStorage = save;
  assert.deepEqual((await w.api.undoClearing(w.hub)).left, []);
  assert.deepEqual(waiting(w).projects.length, 2);
  assert.deepEqual(waiting(w).inbox, [], "the first run is history once a second one has been made");
});

test("undo names what has been touched since and leaves it", async t => {
  const w = await open(t), key = w.key("北辰光电");
  await w.api.runClearing(w.hub, everything(w, w.api.collectClearing(w.hub)));
  await w.hub.updateFollowUp(key, { kind: "remove", previous: w.hub.settings.followUps[key].find(a => a.id === "late") });
  const undone = await w.api.undoClearing(w.hub);
  assert.deepEqual(undone.left, ["1 项行动之后又有改动，保持现状"]);
  assert.deepEqual(waiting(w).actions, ["today"]);
});

test("actions with an unsaved change stay, and the result names the project where the form is", async t => {
  const w = await open(t);
  w.hub.isEditing = () => true;
  const { done, left } = await w.api.runClearing(w.hub, { ...everything(w, w.api.collectClearing(w.hub)), meetings: [], projects: [], inbox: [] });
  assert.deepEqual([done, left], [[], ["2 项行动有未保存的修改，请到项目档案保存或取消：北辰光电"]]);
  assert.deepEqual(waiting(w).actions, ["late", "today"]);
});

test("an action with an unsaved change during the undo can be taken back once that is cancelled", async t => {
  const w = await open(t), key = w.key("北辰光电"), { isEditing } = w.hub, { plan } = w.hub.work;
  plan.setTime(key, "today", dayFrom(0), "09:30");
  await w.api.runClearing(w.hub, everything(w, w.api.collectClearing(w.hub), true));
  await w.hub.updateFollowUp(key, { kind: "remove", previous: w.hub.settings.followUps[key].find(a => a.id === "late") });
  w.hub.isEditing = (_key, id) => id === "today";
  assert.deepEqual((await w.api.undoClearing(w.hub)).left, ["1 项行动之后又有改动，保持现状", "1 项行动有未保存的修改，取消后可以再撤销：北辰光电"]);
  assert.deepEqual(waiting(w).actions, []);
  w.hub.isEditing = isEditing;
  assert.deepEqual(await w.api.undoClearing(w.hub), { done: ["1 项行动已恢复"], left: [] });
  assert.deepEqual(waiting(w).actions, ["today"]);
  assert.equal(plan.time(key, w.hub.settings.followUps[key].find(a => a.id === "today")), "09:30");
  assert.equal(w.hub.lastClearing, undefined);
});

test("a meeting is not linked to the note on screen once another one fits it", async t => {
  const w = await open(t), shown = w.api.collectClearing(w.hub).meetings.filter(p => p.event.summary === "北辰光电交流"), other = "Active Deals/北辰光电/正式纪要.md";
  // The date in the first note is corrected, and the note that was written for this talk arrives.
  w.meta.get(MINUTES).date = dayFrom(-20);
  w.changed(w.files.get(MINUTES));
  w.emit("create", w.put(other, { fields: { project: "北辰光电", type: "meeting", date: dayFrom(-5) }, mtime: Date.now() }));
  await settle();
  assert.deepEqual(w.api.collectClearing(w.hub).meetings.filter(p => p.event.summary === "北辰光电交流").map(p => [p.action, p.path]), [["link", other]], "the sample must reach the comparison");
  assert.deepEqual(await w.api.runClearing(w.hub, { later: false, actions: [], meetings: shown, projects: [], inbox: [] }).then(({ done, left }) => [done, left]), [[], ["北辰光电交流：依据有变化，请重新核对。"]]);
});
