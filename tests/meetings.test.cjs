const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, mac } = require("./support.cjs");
const { withCalendar, eventRow: row, APPLE } = require("./plugin.cjs");
const { text } = require("./dom.cjs");

const HOUR = 3600_000, DAY = 24 * HOUR;
const NOW = new Date("2026-12-20T18:00:00").getTime();
const at = text => new Date(text.replace(" ", "T")).getTime();
const { planMeetings, MeetingArchive, pendingMeeting, owedMeeting, reviewLabel, suggestMinutes } = load(["minutesRules", "meetingArchive"]);

let serial = 0;
function meeting(summary, start, extra = {}) {
  const startMs = at(`${start}:00`), endMs = startMs + (extra.minutes ?? 60) * 60_000;
  const company = extra.company && { key: extra.company, name: extra.company };
  return { id: `m1:${++serial}`, summary, dateStr: start.slice(0, 10), startMs, endMs, startTime: start.slice(11), endTime: "", allDay: false, isHoliday: false,
    isWorkMeeting: true, isPast: endMs <= NOW, location: "", notes: "", meetingUrl: "https://meet.example.com/a", calendarName: "日历",
    matchedCompany: company || null, review: { state: "pending", candidates: [] }, ...extra };
}
const bare = { meetingUrl: "" };
function note(path, date, extra = {}) {
  const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return { path, basename, title: basename, date, hasExplicitDate: true, docType: "meeting", companyKey: "", company: "", isIndexOrUtility: false,
    stageNote: "", mtime: 1, ...extra };
}
const own = (name, date, extra) => note(`Notes/${name}.md`, date, extra);
const plan = (events, notes, options) => planMeetings(events, notes, NOW, options);
const actions = plans => plans.map(p => p.action);

test("one qualified note of the same day and project is the minutes, and its mirrored copy is the same note", () => {
  const talk = meeting("北辰光电交流", "2026-12-17 10:00", { company: "beichen" });
  const mirror = note("CDH Team/Notes/【北辰光电】- 20261217 - 交流.md", "2026-12-17", { companyKey: "beichen" });
  const mine = own("【北辰光电】- 20261217 - 交流", "2026-12-17", { companyKey: "beichen" });
  const copy = own("【北辰光电】- 20261217 - 交流 2", "2026-12-17", { companyKey: "beichen" });
  const [row] = plan([talk], [mirror, copy, mine, own("别家", "2026-12-17", { companyKey: "other" }), own("前一天", "2026-12-16", { companyKey: "beichen" })]);
  assert.deepEqual([row.action, row.path], ["link", mine.path]);
  assert.match(row.reason, /同日.*同项目/);
});

test("two notes, or one note for two meetings, are left to the person", () => {
  const morning = meeting("北辰光电交流", "2026-12-17 10:00", { company: "beichen" }), noon = meeting("北辰光电财务", "2026-12-17 14:00", { company: "beichen" });
  const a = own("交流", "2026-12-17", { companyKey: "beichen" }), b = own("财务访谈", "2026-12-17", { companyKey: "beichen" });
  // Numbered sessions of one day are different meetings, not copies.
  const first = own("专家访谈1", "2026-12-17", { companyKey: "beichen" }), second = own("专家访谈2", "2026-12-17", { companyKey: "beichen" });
  assert.deepEqual(actions(plan([morning], [a, b])), ["ask"]);
  assert.deepEqual(actions(plan([morning], [first, second])), ["ask"]);
  assert.deepEqual(actions(plan([morning], [own("专家访谈", "2026-12-17", { companyKey: "beichen" }), second])), ["ask"]);
  assert.deepEqual(actions(plan([morning, noon], [a])), ["ask", "ask"]);
});

test("one file name in two folders is a copy only if the name says which talk it was", () => {
  const talk = meeting("北辰光电交流", "2026-12-17 10:00", { company: "beichen" }), extra = { companyKey: "beichen" };
  const twice = name => ["管理层", "专家"].map(folder => note(`Deals/北辰/${folder}/${name}.md`, "2026-12-17", extra));
  assert.deepEqual(actions(plan([talk], twice("【北辰光电】- 20261217 - 交流"))), ["link"]);
  for (const name of ["会议纪要", "20261217 会议纪要", "Meeting minutes"]) assert.deepEqual(actions(plan([talk], twice(name))), ["ask"], name);
  assert.deepEqual(actions(plan([talk], [own("专家访谈", "2026-12-17", extra), own("专家访谈 2", "2026-12-17", extra)])), ["ask"], "the second talk of a day can be numbered like a sync copy");
});

test("a note that already belongs to one meeting is not offered to another through its copy", () => {
  const noon = meeting("北辰光电财务", "2026-12-17 14:00", { company: "beichen" });
  const mine = own("交流", "2026-12-17", { companyKey: "beichen" }), mirror = note("CDH Team/Notes/交流.md", "2026-12-17", { companyKey: "beichen" });
  assert.deepEqual(actions(plan([noon], [mine, mirror], { taken: [mine] })), ["ask"]);
});

test("without a project only a counterparty's own name counts", () => {
  const event = title => meeting(title, "2026-12-17 10:00");
  const right = own("【存储专题】- 云岫算力管理层访谈", "2026-12-17", { companyKey: "storage" });
  assert.equal(plan([event("云岫算力 X 青禾资本 - 融资沟通")], [right])[0].path, right.path);
  const unrelated = own("远山控股与南浦科技创始人融资沟通", "2026-12-17", { companyKey: "nanpu" });
  assert.deepEqual(actions(plan([event("海若&远山控股")], [unrelated])), ["link"], "a name seen in one project is evidence");
  // The reader's own firm is in the title of every project.
  const others = ["a", "b"].map(key => own(`远山控股与${key}交流`, "2026-01-05", { companyKey: key }));
  assert.deepEqual(actions(plan([event("海若&远山控股"), event("创始人融资沟通会"), event("海若")], [unrelated, ...others])), ["ask", "ask", "ask"]);
});

test("a Latin word in both titles is a hint, never a reason to tick", () => {
  for (const [title, name] of [["Call with Bob", "Dinner with Acme Robotics"], ["Arch Labs", "Research discussion"], ["Weekly sync", "海若 weekly"], ["Acme Robotics", "Acme Robotics 访谈"]]) {
    assert.deepEqual(actions(plan([meeting(title, "2026-12-17 10:00")], [own(name, "2026-12-17", { companyKey: "x" })])), ["ask"], title);
  }
});

test("question lists, drafts and working folders are not minutes", () => {
  const talk = meeting("北辰光电访谈", "2026-12-17 10:00", { company: "beichen" });
  const no = [own("管理层访谈问题清单", "2026-12-17"), own("访谈提纲", "2026-12-17"), own("minutes-draft", "2026-12-17"), own("访谈逐字稿", "2026-12-17"),
    note("CDH Team/Recording/访谈.md", "2026-12-17"), note("CDH Team/1. Inbox/访谈.md", "2026-12-17"), own("BP", "2026-12-17", { docType: "bp" })]
    .map(n => ({ ...n, companyKey: "beichen" }));
  assert.deepEqual(actions(plan([talk], no)), ["ask"]);
  assert.deepEqual(suggestMinutes(talk, no, new Set()), []);
  const agenda = own("访谈议程与交割清单", "2026-12-17", { companyKey: "beichen" });
  assert.equal(plan([talk], [agenda, ...no])[0].path, agenda.path);
});

test("a title-only slot can go after three days, a recurring one at once, and only where the calendar shows its details", () => {
  const old = meeting("内部同步", "2026-12-16 10:00", bare), recent = meeting("内部同步", "2026-12-18 14:00", bare);
  const weekly = meeting("晨会", "2026-12-20 09:00", { ...bare, seriesId: "s1:a" });
  const detailed = [meeting("客户来访", "2026-12-16 10:00", { ...bare, location: "三楼" }), meeting("客户来访", "2026-12-16 10:00", { ...bare, notes: "议题" }),
    meeting("客户来访", "2026-12-16 10:00"), meeting("北辰", "2026-12-16 10:00", { ...bare, company: "beichen" })];
  assert.deepEqual(actions(plan([old, recent, weekly, ...detailed], [])), ["skip", "ask", "skip", "ask", "ask", "ask", "ask"]);
  assert.deepEqual(actions(plan([old, weekly], [], { detailed: false })), ["ask", "wait"]);
});

test("a title-only slot that could be a known project or already has a hint is never offered for skipping", () => {
  const short = title => meeting(title, "2026-12-15 10:00", bare);
  const companies = [{ key: "beichen", name: "北辰光电", aliases: [] }, { key: "acme", name: "Acme Robotics", aliases: ["竞界"] }];
  const events = ["北辰", "Acme", "竞界 - 复盘", "北辰来访", "和北辰王总吃饭", "竞界参观", "内部同步"].map(short);
  assert.deepEqual(actions(plan(events, [], { companies })), ["ask", "ask", "ask", "ask", "ask", "ask", "skip"]);
  // A project named like an everyday word must not hold back every plain title.
  const plain = ["项目管理平台", "公司治理研究"].map(name => ({ key: name, name, aliases: [] }));
  assert.deepEqual(actions(plan([short("项目例会"), short("公司年会")], [], { companies: plain })), ["skip", "skip"]);
  const hinted = short("海若");
  hinted.review = { state: "candidate", candidates: [{ path: "a.md", reason: "", score: 1 }] };
  assert.deepEqual(plan([hinted], []).map(p => [p.action, p.reason]), [["ask", "有 1 篇可能的纪要"]]);
  const fresh = meeting("青禾来访", "2026-12-20 15:00");
  assert.deepEqual(actions(plan([fresh], [])), ["wait"]);
  fresh.review = hinted.review;
  assert.deepEqual(actions(plan([fresh], [])), ["ask"], "a possible note is worth a look at once");
});

test("minutes are not owed in the first two days", () => {
  const plans = plan([meeting("海若来访", "2026-12-19 10:00"), meeting("海若来访", "2026-12-18 16:00")], []);
  assert.deepEqual(actions(plans), ["wait", "ask"]);
  assert.match(plans[0].reason, /等纪要/);
});

/** An archive over a mutable set of notes. */
function archive({ notes = [], store = storage() } = {}) {
  const app = { ...store, vault: { getFileByPath: path => notes.some(n => n.path === path) ? {} : null } };
  const engine = { list: notes, getNote: path => notes.find(n => n.path === path), getAllNotes: () => notes, getCompany: key => ({ key, name: key }), getAllCompanies: () => [] };
  return { store, app, engine, notes, open: () => new MeetingArchive(app) };
}
const states = events => events.map(e => e.review?.state ?? null);

test("a batch links and skips in one write, reports what it refused and can be undone", () => {
  const minutes = own("交流", "2026-12-17", { companyKey: "beichen" }), gone = own("已删", "2026-12-17");
  const w = archive({ notes: [minutes] }), book = w.open();
  const events = [meeting("北辰光电交流", "2026-12-17 10:00", { company: "beichen" }), meeting("内部同步", "2026-12-16 10:00", bare),
    meeting("另一场", "2026-12-17 15:00"), meeting("第三场", "2026-12-17 16:00")];
  book.apply(events, w.engine, NOW);
  const writes = w.store.writes;
  const edited = own("改过", "2026-12-17"), missing = own("未下载", "2026-12-17");
  w.notes.push(edited, missing);
  const available = w.app.vault.getFileByPath;
  w.app.vault.getFileByPath = path => path === missing.path ? null : available(path);
  const more = [meeting("第四场", "2026-12-17 17:00"), meeting("第五场", "2026-12-17 18:00")];
  book.apply(more, w.engine, NOW);
  const batch = book.decideMany([{ event: events[0], path: minutes.path, mtime: 1 }, { event: events[1], path: null }, { event: events[2], path: gone.path, mtime: 1 },
    { event: events[3], path: minutes.path, mtime: 1 }, { event: more[0], path: edited.path, mtime: 0 }, { event: more[1], path: missing.path, mtime: 1 }], w.engine);
  assert.equal(w.store.writes, writes + 1);
  assert.equal(batch.changes.length, 2);
  assert.deepEqual(batch.failed.map(f => f.event), [events[2], events[3], ...more]);
  assert.match(batch.failed[2].reason, /改过|修改/);
  book.apply(events, w.engine, NOW);
  assert.deepEqual(states(events), ["linked", "skipped", "pending", "pending"]);
  // One of them is decided again by hand before the undo.
  book.decide(events[1], undefined, w.engine);
  assert.equal(book.undoMany(batch), 1);
  const restarted = w.open();
  restarted.apply(events, w.engine, NOW);
  assert.equal(events[0].review.state, "candidate");
  assert.equal(events[1].review.state, "pending");
});

test("a batch that cannot be stored decides nothing", () => {
  const w = archive(), book = w.open(), event = meeting("内部同步", "2026-12-16 10:00", bare);
  book.apply([event], w.engine, NOW);
  w.store.limit = 10;
  assert.throws(() => book.decideMany([{ event, path: null }], w.engine), /存储空间/);
  book.apply([event], w.engine, NOW);
  assert.equal(event.review.state, "pending");
});

test("late minutes reopen a batch skip but not a deliberate one", () => {
  const w = archive(), book = w.open();
  const batchSkip = meeting("云岫算力", "2026-12-16 10:00", bare), single = meeting("云岫算力", "2026-12-15 10:00", bare);
  book.apply([batchSkip, single], w.engine, NOW);
  book.decideMany([{ event: batchSkip, path: null }], w.engine);
  book.decide(single, null, w.engine);
  w.notes.push(own("云岫算力访谈", "2026-12-16", { companyKey: "yunxiu" }), own("云岫算力初次交流", "2026-12-15", { companyKey: "yunxiu" }), own("无关", "2026-12-16", { companyKey: "x" }));
  const later = w.open();
  later.apply([batchSkip, single], w.engine, NOW);
  assert.deepEqual(states([batchSkip, single]), ["candidate", "skipped"]);
  assert.equal(batchSkip.review.candidates[0].path, "Notes/云岫算力访谈.md");
  // Whatever would have kept the meeting out of the batch brings it back, however short the name.
  const weekly = meeting("周会", "2026-12-14 10:00", bare);
  later.apply([weekly], w.engine, NOW);
  later.decideMany([{ event: weekly, path: null }], w.engine);
  later.apply([weekly], w.engine, NOW);
  assert.equal(weekly.review.state, "skipped");
  w.notes.push(own("周会纪要", "2026-12-14"));
  later.apply([weekly], w.engine, NOW);
  assert.equal(weekly.review.state, "candidate");
});

test("a decision belongs to the day it was made for, not to a rescheduled meeting", () => {
  const first = own("交流", "2026-12-10", { companyKey: "beichen" });
  const w = archive({ notes: [first] }), book = w.open();
  const skipped = meeting("海若沟通", "2026-12-10 10:00"), linked = meeting("北辰光电交流", "2026-12-10 14:00", { company: "beichen" });
  book.apply([skipped, linked], w.engine, NOW);
  book.decide(skipped, null, w.engine);
  book.decide(linked, first.path, w.engine);
  const move = (event, start) => ({ ...event, ...meeting("", start), id: event.id, summary: event.summary, matchedCompany: event.matchedCompany });
  // A change of hour on the same day keeps the decision.
  const sameDay = [move(skipped, "2026-12-10 16:00"), move(linked, "2026-12-10 17:00")];
  book.apply(sameDay, w.engine, NOW);
  assert.deepEqual(states(sameDay), ["skipped", "linked"]);
  const moved = [move(skipped, "2026-12-15 10:00"), move(linked, "2026-12-15 14:00")];
  w.open().apply(moved, w.engine, NOW);
  assert.deepEqual(states(moved), ["pending", "candidate"]);
  assert.match(reviewLabel(moved[0].review), /改期/);
  assert.equal(moved[1].review.candidates[0].path, first.path, "the earlier minutes stay at hand");
  // The new occurrence takes its own minutes.
  const second = own("第二次交流", "2026-12-15", { companyKey: "beichen" });
  w.notes.push(second);
  const again = w.open();
  again.attachCreated(moved[1], "beichen", second.path);
  again.apply(moved, w.engine, NOW);
  assert.equal(moved[1].review.path, second.path);
});

test("undo does not take back minutes that another meeting has claimed since", () => {
  const first = own("交流", "2026-12-10", { companyKey: "beichen" });
  const w = archive({ notes: [first] }), book = w.open();
  const held = meeting("北辰光电交流", "2026-12-10 14:00", { company: "beichen" });
  book.apply([held], w.engine, NOW);
  book.decide(held, first.path, w.engine);
  const again = { ...held, ...meeting("", "2026-12-15 14:00"), id: held.id, summary: held.summary, matchedCompany: held.matchedCompany };
  const other = meeting("北辰光电补充交流", "2026-12-10 16:00", { company: "beichen" });
  book.apply([again, other], w.engine, NOW);
  const batch = book.decideMany([{ event: again, path: null }], w.engine);
  book.decide(other, first.path, w.engine);
  assert.equal(book.undoMany(batch), 0);
  assert.equal(book.idForPath(first.path), other.id);
});

/** Projects by name, with other names, sector and subsector where they matter. */
function projects(w, list) {
  const all = list.map(([name, extra]) => ({ key: name, name, aliases: [], sector: "", subsector: "", notes: [], ...extra }));
  Object.assign(w.engine, { getAllCompanies: () => all, getCompany: key => all.find(c => c.key === key) });
}
const named = (w, titles, start = "2026-12-22 10:00") => {
  const events = titles.map(title => meeting(title, start));
  w.open().apply(events, w.engine, NOW);
  return events.map(e => e.matchedCompany?.key);
};

test("a meeting named by the beginning of just one project's name belongs to it", () => {
  const w = archive();
  projects(w, [["青禾生物科技"], ["北辰光电", { aliases: ["极昼光子"] }], ["云岫算力"], ["云岫存储"], ["海若机器人"], ["林夏机器"]]);
  const right = { "青禾 沟通": "青禾生物科技", "青禾交流会": "青禾生物科技", "光电 论坛": undefined, "【线上】青禾生物-融资交流": "青禾生物科技", "极昼&财务顾问": "北辰光电", "与 青禾、极昼 开会": undefined, "云岫 拜访": undefined, "机器 展会": undefined };
  assert.deepEqual(named(w, Object.keys(right)), Object.values(right));
  assert.deepEqual(named(w, ["青禾苗圃", "看青禾", "青", "Qinghe 沟通"]), [undefined, undefined, undefined, undefined], "part of another word is no name");
});

test("a short name is what stands before the trade in a project's name, and nothing else", () => {
  const w = archive();
  projects(w, [["青禾生物科技股份有限公司"], ["远岸新材"], ["极昼"], ["大连云帆材料"], ["储能网联"], ["机器人工场"], ["具身智能装备"], ["昆山机电"], ["无锡市机电"], ["云岫算力"], ["林夏纪元"], ["光子聚变"], ["辰能源"],
    ["海若机器人 Hairuo Robotics"], ["青黛新材料（B 轮）"], ["墨川药业-二期"], ["德国精密制造"], ["亦庄光学设备"], ["远光纪元", { aliases: ["新远光电"] }], ["投资咨询"]]);
  const right = { "青禾 沟通": "青禾生物科技股份有限公司", "远岸 交流": "远岸新材", "极昼 开会": "极昼", "大连云帆 拜访": "大连云帆材料",
    "海若 访谈": "海若机器人 Hairuo Robotics", "青黛 电话": "青黛新材料（B 轮）", "墨川 拜访": "墨川药业-二期" }; // what follows the name itself does not count
  assert.deepEqual(named(w, Object.keys(right)), Object.values(right));
  const wrong = ["储能 专家访谈", "机器人 行业交流", "具身智能 论坛", "光子 专家访谈", // a field
    "大连 出差", "昆山 看厂房", "无锡市 考察", "德国 出差", "亦庄 考察", // a place
    "远岸资本 交流", "远岸基金 沟通", "远岸投资 拜访", // a fund of that name is somebody else
    "林夏 沟通", // a person, and nothing in the project's name says that it is a company
    "远光 讨论", // the name goes on, and in the other name it is the middle
    "投资 周会", // money
    "辰 讨论"]; // one letter is no name
  assert.deepEqual(named(w, wrong), wrong.map(() => undefined));
});

test("a place, a field and a name that is everywhere point to no project", () => {
  const titles = ["甲", "乙", "丙"].map(key => own(`远山与${key}交流`, "2026-01-05", { companyKey: key }));
  const w = archive({ notes: titles });
  projects(w, [["深圳云图"], ["数字孪生科技", { sector: "新能源", subsector: "数字孪生" }], ["远山控股"], ["青禾生物科技"]]);
  assert.deepEqual(named(w, ["深圳 拜访", "数字孪生 专家访谈", "远山 会议"]), [undefined, undefined, undefined]);
  assert.deepEqual(named(w, ["青禾 X 远山"]), ["青禾生物科技"], "the reader's own firm does not get in the way");
  assert.deepEqual(named(w, ["浦东T1-青禾-某某航空XY5185|21:05起飞"]), [undefined], "an airport can be called like a project");
});

test("a short name neither beats what is known better nor turns a private entry into work", () => {
  const w = archive({ notes: [own("交流", "2026-12-17", { companyKey: "云岫算力" })] }), book = w.open();
  projects(w, [["青禾生物科技"], ["云岫算力"], ["北辰光电"]]);
  const full = meeting("青禾 北辰光电", "2026-12-22 10:00", { company: "北辰光电" }), linked = meeting("青禾 沟通", "2026-12-17 10:00"), home = meeting("青禾 沟通", "2026-12-22 10:00", { isWorkMeeting: false });
  book.apply([full, linked, home], w.engine, NOW);
  assert.deepEqual([full, linked, home].map(e => e.matchedCompany?.key), ["北辰光电", "青禾生物科技", undefined]);
  book.decide(linked, "Notes/交流.md", w.engine);
  book.apply([linked], w.engine, NOW);
  assert.equal(linked.matchedCompany.key, "云岫算力", "the minutes say whose meeting it was");
  // A new project with the same beginning makes the short name unclear, and nothing of the guess stays behind.
  const open = meeting("青禾 财务", "2026-12-22 10:00");
  book.apply([open], w.engine, NOW);
  assert.equal(open.matchedCompany.key, "青禾生物科技");
  projects(w, [["青禾生物科技"], ["青禾农业"]]);
  book.restoreSource([open], w.engine);
  assert.equal(open.matchedCompany, null);
  book.apply([open], w.engine, NOW);
  assert.equal(open.matchedCompany, null);
});

test("an undecided meeting stays past the weekly window, without raising anything older than the upgrade week", () => {
  const w = archive(), day = offset => new Date(NOW + offset * DAY);
  const text = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 10:00`;
  const make = offset => meeting(`第 ${offset} 天`, text(day(offset)));
  const events = [make(-12), make(-7), make(-3), make(2)];
  const book = w.open();
  assert.deepEqual(book.keepOpen(events, w.engine, NOW).map(e => e.summary), ["第 -7 天", "第 -3 天", "第 2 天"]);
  const later = NOW + 5 * DAY;
  for (const event of events) event.isPast = event.endMs <= later;
  const next = w.open();
  assert.deepEqual(next.keepOpen(events, w.engine, later).map(e => e.summary), ["第 -7 天", "第 -3 天", "第 2 天"]);
  next.decide(events[1], null, w.engine);
  assert.deepEqual(next.keepOpen(events, w.engine, later).map(e => e.summary), ["第 -3 天", "第 2 天"]);
});

test("a meeting that just ended waits for its minutes and is not counted as owed", () => {
  const w = archive({ notes: [own("海若访谈", "2026-12-20", { companyKey: "hairuo" })] }), book = w.open();
  const events = [meeting("青禾来访", "2026-12-20 10:00"), meeting("青禾来访", "2026-12-17 10:00"), meeting("海若访谈", "2026-12-20 14:00", { company: "hairuo" })];
  book.apply(events, w.engine, NOW);
  assert.deepEqual(events.map(pendingMeeting), [true, true, true]);
  assert.deepEqual(events.map(owedMeeting), [false, true, true]);
  assert.deepEqual(events.map(e => reviewLabel(e.review)), ["等纪要", "待归档", "待核对"]);
  book.apply(events, w.engine, NOW + 2 * DAY);
  assert.deepEqual(events.map(owedMeeting), [true, true, true]);
});

/** The reader against rows the calendar store would return. */
async function calendar(rows, { fail } = {}) {
  let sql;
  const execFile = (_bin, args, _options, done) => { sql = args.at(-1); if (fail) done(new Error("denied"), "", fail); else done(null, JSON.stringify(rows), ""); };
  const api = load(["calendarService"], { platform: mac, natives: { child_process: { execFile }, os: { homedir: () => "/home" }, path: require("node:path") } });
  const result = await api.fetchMacCalendarEvents({ getAllCompanies: () => [] }, 21, 14);
  return { ...result, sql };
}
/** A calendar store with the columns that are read, so that the query itself runs. */
async function invitations(items) {
  const { DatabaseSync } = require("node:sqlite"), db = new DatabaseSync(":memory:"), start = Math.floor(Date.now() / 1000) - APPLE + 3600;
  db.exec(`CREATE TABLE Calendar (title, color); INSERT INTO Calendar VALUES ('工作', '#123456'); CREATE TABLE Location (title);
    CREATE TABLE CalendarItem (UUID, unique_identifier, orig_item_id, orig_date, has_recurrences, recurrence_set, calendar_id, summary, all_day, location_id, description);
    CREATE TABLE OccurrenceCache (event_id, calendar_id, occurrence_date, occurrence_start_date, occurrence_end_date);`);
  items.forEach(({ title, place = "", body = "" }, i) => {
    db.prepare("INSERT INTO Location VALUES (?)").run(place);
    db.prepare("INSERT INTO CalendarItem VALUES (?, ?, 0, NULL, 0, 0, 1, ?, 0, ?, ?)").run(`U-${i}`, `I-${i}`, title, i + 1, body);
    db.prepare("INSERT INTO OccurrenceCache VALUES (?, 1, ?, ?, ?)").run(i + 1, start + i * 60, start + i * 60, start + 3600);
  });
  let seen;
  const execFile = (_bin, args, options, done) => { seen = { sql: args.at(-1), options }; done(null, JSON.stringify(db.prepare(args.at(-1)).all()), ""); };
  const api = load(["calendarService"], { platform: mac, natives: { child_process: { execFile }, os: { homedir: () => "/home" }, path: require("node:path") } });
  const { events, error } = await api.fetchMacCalendarEvents({ getAllCompanies: () => [] }, 21, 14);
  assert.equal(error, null);
  return { ...seen, of: title => events.find(e => e.summary === title) };
}
test("the link of a call is found at the end of a long invitation too, and never in half", async () => {
  const link = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0", other = "https://zoom.us/j/123456789";
  const { of, sql, options } = await invitations([
    { title: "短", body: `会议链接 ${link}` },
    { title: "长", body: `${"转发的往来邮件。\n".repeat(1100)}${link}` },
    { title: "跨过第五百字", body: `${"议".repeat(480)} ${link}` },
    { title: "地点优先", place: other, body: link },
    { title: "没有", body: "参见 https://example.com/agenda" },
  ]);
  assert.deepEqual(["短", "长", "跨过第五百字", "地点优先", "没有"].map(title => of(title).meetingUrl), [link, link, link, other, ""]);
  assert.ok(of("长").notes.length <= 500, "the text itself is not kept");
  const rows = Number(/LIMIT (\d+)/.exec(sql)[1]), letters = Number(/description, ''\), 1, (\d+)/.exec(sql)[1]);
  assert.ok(options.maxBuffer >= rows * letters * 4, "even a store full of long invitations fits, or there would be no calendar at all");
});

test("a call across midnight is one meeting, and separate occurrences stay separate", async () => {
  const start = Math.floor(NOW / 1000) - APPLE - 5 * 86400;
  const { events } = await calendar([row(7, start, { occurrence: start + 1800 }), row(7, start), row(8, start, { has_recurrences: 1 }),
    row(8, start + 86400, { has_recurrences: 1 }), row(8, start + 86400, { has_recurrences: 1, occurrence: start + 90000 })]);
  assert.equal(events.length, 3);
  assert.match(events[0].id, /^m1:/, "it keeps the lasting identity instead of falling back to the row number");
  assert.equal(events[0].legacyId, `7:${start}`);
  assert.equal(new Set(events.map(e => e.id)).size, 3);
});

test("a refused calendar names the permission it needs, and three weeks of rows fit", async () => {
  const { error, sql } = await calendar([], { fail: "authorization denied" });
  assert.match(error, /系统设置 → 隐私与安全（Privacy & Security）→ 完全磁盘访问权限（Full Disk Access）/);
  assert.ok(Number(/LIMIT (\d+)/.exec(sql)[1]) >= 500);
});

test("the plugin keeps an undecided meeting beyond a week and lets go of it once it is decided", async t => {
  const since = Date.now() - 15 * DAY;
  const w = await withCalendar([["很早", -18], ["上上周", -10], ["昨天", -1], ["明天", 1]], { stored: { "cdh-deal-hub:meeting-since:v1": since } });
  t.after(w.close);
  const titles = () => w.hub.calendarData.events.map(e => e.summary);
  assert.deepEqual(titles(), ["上上周", "昨天", "明天"]);
  w.hub.meetings.decide(w.hub.calendarData.events[0], null, w.hub.engine);
  await w.hub.refreshCalendar();
  assert.deepEqual(titles(), ["昨天", "明天"]);
});

test("the agenda counts what is owed and labels a fresh meeting as waiting", async t => {
  const w = await withCalendar([["海若来访", -4], ["青禾来访", -0.5], ["云岫来访", 1]], { ui: true });
  t.after(w.close);
  const root = await w.open("agenda");
  const scope = name => root.querySelector(`[data-scope="${name}"]`);
  assert.equal(text(scope("pending")), "待归档1");
  scope("pending").click();
  assert.match(text(root), /海若来访/);
  assert.match(text(root.querySelector(".cdh-agenda-main")), /另有 1 场刚结束，等纪要/);
  await w.view.switchTab("today");
  assert.match(text(root.querySelector(".cdh-cal-section")), /1 场待归档/);
  assert.match(text(root.querySelector(".cdh-cal-section")), /等纪要/);
});

test("a meeting that ends before it begins keeps its place, and the other devices still get all of them", async t => {
  const start = Math.floor(Date.now() / 1000) - APPLE + 86400;
  const w = await withCalendar([["海若来访", 1, { actual_end: start - 1800 }], ["青禾来访", 2]], { modules: ["calendarSnapshot"] });
  t.after(w.close);
  const { events } = w.hub.calendarData, [odd] = events;
  assert.deepEqual([odd.summary, odd.endMs - odd.startMs, odd.endTime], ["海若来访", 0, odd.startTime]);
  const sent = JSON.parse(w.api.encodeCalendar(w.hub.calendarData));
  assert.deepEqual(sent.events.map(e => e.summary), ["海若来访", "青禾来访"]);
});
