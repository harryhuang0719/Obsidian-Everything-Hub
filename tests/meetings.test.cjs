const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, mac } = require("./support.cjs");
const { withCalendar, eventRow: row, APPLE } = require("./plugin.cjs");
const { text } = require("./dom.cjs");
const { DAY, NOW, meeting, move, note, own } = require("./calendar.cjs");

const { planMeetings, MeetingArchive, pendingMeeting, owedMeeting, reviewLabel, suggestMinutes, titleNames } = load(["minutesRules", "meetingArchive"]);

const bare = { meetingUrl: "" };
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
  assert.deepEqual(actions(plan([noon], [mine, mirror], { taken: [mine] })), ["none"]);
});

test("without a project only a counterparty's own name counts", () => {
  const event = title => meeting(title, "2026-12-17 10:00");
  const right = own("【存储专题】- 云岫算力管理层访谈", "2026-12-17", { companyKey: "storage" });
  assert.equal(plan([event("云岫算力 X 青禾资本 - 融资沟通")], [right])[0].path, right.path);
  const unrelated = own("远山控股与南浦科技创始人融资沟通", "2026-12-17", { companyKey: "nanpu" });
  assert.deepEqual(actions(plan([event("海若&远山控股")], [unrelated])), ["link"], "a name seen in one project is evidence");
  // The reader's own firm is in the title of every project.
  const others = ["a", "b"].map(key => own(`远山控股与${key}交流`, "2026-01-05", { companyKey: key }));
  assert.deepEqual(actions(plan([event("海若&远山控股"), event("创始人融资沟通会"), event("海若")], [unrelated, ...others])), ["none", "none", "none"]);
});

test("a meeting that is called after a person finds the minutes that are called so too", () => {
  const minutes = name => own(`${name}纪要`, "2026-12-17"), slot = title => meeting(title, "2026-12-17 10:00", bare);
  for (const [title, name, action] of [["陈博士访谈", "陈博士访谈", "link"], ["专家访谈：李教授", "李教授访谈", "link"], ["王总交流", "与王总交流", "ask"], ["孙总 电话", "孙总电话", "ask"]]) {
    const event = slot(title), notes = [minutes(name)];
    event.review.candidates = suggestMinutes(event, notes, new Set());
    assert.equal(event.review.candidates.length, 1, title);
    assert.deepEqual(actions(plan([event], notes)), [action], title);
  }
  // A time behind a name does not hide the minutes either, and does not count as a name.
  const late = slot("青禾算力周四上午十点");
  assert.deepEqual(actions(plan([late], [minutes("青禾算力交流")])), ["link"]);
  // What is left behind the time says what kind of meeting it is, and that is no name.
  assert.deepEqual(actions(plan([slot("青禾周四上午内部例会")], [minutes("内部例会")])), ["skip"]);
  assert.deepEqual(suggestMinutes(late, [minutes("海若交流")], new Set()), []);
  // Minutes that are called exactly like the meeting come before others about the same company.
  const [chosen] = plan([late], [minutes("青禾算力周四上午十点"), minutes("青禾算力专家访谈")]);
  assert.deepEqual([chosen.action, chosen.path], ["link", "Notes/青禾算力周四上午十点纪要.md"]);
  // Not even a time that stands before a person makes two titles alike.
  assert.deepEqual(actions(plan([slot("本周四赵院士 Bob 电话")], [minutes("海若本周四沟通会")])), ["skip"]);
  // One file in two folders stays one document.
  const twice = ["甲", "乙"].map(folder => note(`Notes/${folder}/王总交流纪要.md`, "2026-12-17", { companyKey: "beichen" }));
  assert.deepEqual(actions(plan([meeting("北辰光电", "2026-12-17 10:00", { company: "beichen" })], twice)), ["link"]);
});

test("a meeting about a field, a place or a colleague is not taken for one with a company", () => {
  const companies = ["海若机器人", "青黛医疗科技", "沧澜战略咨询"].map(name => ({ key: name, name, aliases: [] }));
  const notes = ["海若机器人访谈", "青黛医疗科技交流", "新加坡某基金沟通", "墨川药业访谈-林夏之", "远岸评审会"].map(name => own(`${name}纪要`, "2026-12-17", { companyKey: name }));
  const slot = (title, there) => Object.assign(meeting(title, "2026-12-17 09:00", bare), { review: { state: "pending", candidates: suggestMinutes(meeting(title, "2026-12-17 09:00"), there, new Set()) } });
  for (const title of ["机器人周会", "机器人例会周四上午", "机器人汇报", "医疗科技调研", "战略汇报", "战略周会", "新加坡出差", "新加坡考察周四下午", "林夏之周会", "云岫-评审会三点半"]) {
    for (const there of [[], notes]) assert.deepEqual(actions(plan([slot(title, there)], there, { companies })), ["skip"], title);
    const talk = meeting("海若机器人访谈", "2026-12-17 14:00");
    assert.deepEqual(actions(plan([slot(title, notes), talk], notes, { companies })), ["skip", "link"], `${title} does not get in the way of a talk`);
  }
});

test("a name with a visit or a time around it ticks only minutes that are about that name", () => {
  const minutes = name => own(`${name}纪要`, "2026-12-17"), slot = title => meeting(title, "2026-12-17 10:00", bare);
  const judge = (title, name) => { const event = slot(title), notes = [minutes(name)]; event.review.candidates = suggestMinutes(event, notes, new Set()); return plan([event], notes)[0].action; };
  for (const title of ["青黛科技来访", "青黛科技周四上午", "与王总见面：青黛科技参观"]) {
    for (const name of ["青黛科技交流", "与青黛科技沟通", "专家访谈：青黛科技", "20261217 王总 青黛科技苏州工厂"]) assert.equal(judge(title, name), "link", `${title} ${name}`);
    // The name stands in these too, but they are about somebody else, or that is not clear.
    for (const name of ["墨川药业访谈-青黛科技", "上海青黛科技交流"]) assert.equal(judge(title, name), "ask", `${title} ${name}`);
  }
  // Minutes belong to the meeting that is called like them, or that has their project. Another one about the same company does not change that.
  const called = plan([slot("青黛科技交流"), slot("青黛科技来访")], [minutes("青黛科技交流")]);
  assert.deepEqual(called.map(p => [p.action, p.reason]), [["link", "同日 · 标题有对方名称"], ["ask", "一篇纪要对应多场会议"]]);
  const known = meeting("财务沟通", "2026-12-17 14:00", { company: "qingdai" });
  const visit = slot("青黛科技来访"), theirs = own("青黛科技交流纪要", "2026-12-17", { companyKey: "qingdai" });
  visit.review.candidates = suggestMinutes(visit, [theirs], new Set());
  assert.deepEqual(actions(plan([visit, known], [theirs])), ["ask", "link"]);
  // Some people begin a title with their own name. The minutes of a project are then about that project, not about them.
  const report = slot("林夏之汇报"), talk = extra => own("林夏之-青黛科技访谈纪要", "2026-12-17", extra);
  report.review.candidates = suggestMinutes(report, [talk()], new Set());
  assert.deepEqual([{ companyKey: "qingdai" }, {}].map(extra => plan([report], [talk(extra)])[0].action), ["ask", "link"]);
  assert.deepEqual(actions(plan([slot("青黛科技来访"), slot("青黛科技周四上午")], [minutes("青黛科技交流")])), ["ask", "ask"]);
  // With a project only that project's minutes count, whatever the title says.
  assert.deepEqual(actions(plan([meeting("青黛科技来访", "2026-12-17 10:00", { company: "beichen" })], [minutes("青黛科技交流")])), ["none"]);
  assert.deepEqual(suggestMinutes(slot("海若 A 组"), [minutes("Alpha 交流")], new Set()), [], "a single letter says nothing");
});

test("a Latin word in both titles is a hint, never a reason to tick", () => {
  for (const [title, name] of [["Call with Bob", "Dinner with Acme Robotics"], ["Arch Labs", "Research discussion"], ["Weekly sync", "海若 weekly"], ["Acme Robotics", "Acme Robotics 访谈"]]) {
    assert.deepEqual(actions(plan([meeting(title, "2026-12-17 10:00")], [own(name, "2026-12-17", { companyKey: "x" })])), ["none"], title);
  }
});

test("question lists, drafts and working folders are not minutes", () => {
  const talk = meeting("北辰光电访谈", "2026-12-17 10:00", { company: "beichen" });
  const no = [own("管理层访谈问题清单", "2026-12-17"), own("访谈提纲", "2026-12-17"), own("minutes-draft", "2026-12-17"), own("访谈逐字稿", "2026-12-17"),
    note("CDH Team/Recording/访谈.md", "2026-12-17"), note("CDH Team/1. Inbox/访谈.md", "2026-12-17"), own("BP", "2026-12-17", { docType: "bp" })]
    .map(n => ({ ...n, companyKey: "beichen" }));
  assert.deepEqual(actions(plan([talk], no)), ["none"]);
  assert.deepEqual(suggestMinutes(talk, no, new Set()), []);
  const agenda = own("访谈议程与交割清单", "2026-12-17", { companyKey: "beichen" });
  assert.equal(plan([talk], [agenda, ...no])[0].path, agenda.path);
});

test("a title-only slot can go after three days, a recurring one at once, and only where the calendar shows its details", () => {
  const old = meeting("内部同步", "2026-12-16 10:00", bare), recent = meeting("内部同步", "2026-12-18 14:00", bare);
  const weekly = meeting("晨会", "2026-12-20 09:00", { ...bare, seriesId: "s1:a" });
  const detailed = [meeting("客户来访", "2026-12-16 10:00", { ...bare, location: "三楼" }), meeting("客户来访", "2026-12-16 10:00", { ...bare, notes: "议题" }),
    meeting("客户来访", "2026-12-16 10:00"), meeting("北辰", "2026-12-16 10:00", { ...bare, company: "beichen" })];
  assert.deepEqual(actions(plan([old, recent, weekly, ...detailed], [])), ["skip", "none", "skip", "none", "none", "none", "none"]);
  assert.deepEqual(actions(plan([old, weekly], [], { detailed: false })), ["none", "wait"]);
});

test("a title-only slot that could be a known project or already has a hint is never offered for skipping", () => {
  const short = title => meeting(title, "2026-12-15 10:00", bare);
  const companies = [{ key: "beichen", name: "北辰光电", aliases: [] }, { key: "acme", name: "Acme Robotics", aliases: ["竞界"] }];
  const events = ["北辰", "Acme", "竞界 - 复盘", "北辰来访", "和北辰王总吃饭", "竞界参观", "内部同步"].map(short);
  assert.deepEqual(actions(plan(events, [], { companies })), ["none", "none", "none", "none", "none", "none", "skip"]);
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
  assert.deepEqual(actions(plans), ["wait", "none"]);
  assert.match(plans[0].reason, /等纪要/);
});

/** An archive over a mutable set of notes. */
function archive({ notes = [], store = storage() } = {}) {
  const app = { ...store, vault: { getName: () => "Personal", getFileByPath: path => notes.some(n => n.path === path) ? {} : null } };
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
  // A name left in the title brings it back too, but only for minutes about that name. A word they merely share does not.
  const settledLate = (title, name) => {
    const event = meeting(title, "2026-12-15 14:00", bare);
    later.apply([event], w.engine, NOW);
    later.decideMany([{ event, path: null }], w.engine);
    w.notes.push(own(`${name}纪要`, "2026-12-15", { companyKey: "z" }));
    later.apply([event], w.engine, NOW);
    w.notes.pop();
    return event.review.state;
  };
  for (const [title, name] of [["青黛科技来访", "青黛科技交流"], ["青黛来访", "与青黛科技沟通"]]) assert.equal(settledLate(title, name), "candidate", title);
  for (const [title, name] of [["产品汇报", "海若机器人产品交流"], ["战略汇报", "北辰光电战略沟通"], ["林夏之汇报", "青黛科技访谈-林夏之"]]) assert.equal(settledLate(title, name), "skipped", title);
});

test("a decision belongs to the day it was made for, not to a rescheduled meeting", () => {
  const first = own("交流", "2026-12-10", { companyKey: "beichen" });
  const w = archive({ notes: [first] }), book = w.open();
  const skipped = meeting("海若沟通", "2026-12-10 10:00"), linked = meeting("北辰光电交流", "2026-12-10 14:00", { company: "beichen" });
  book.apply([skipped, linked], w.engine, NOW);
  book.decide(skipped, null, w.engine);
  book.decide(linked, first.path, w.engine);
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
  const again = move(held, "2026-12-15 14:00");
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

test("a time or a form of address behind a name does not hide it", () => {
  const w = archive();
  projects(w, [["青禾生物科技"], ["北辰光电"], ["今天国际"], ["周一鸣工作室"], ["一点资讯"]]);
  for (const title of ["青禾王总来访", "青禾来访", "与青禾交流", "和青禾王总、李总开会", "青禾投决会", "和青禾王总吃饭", "青禾二次交流", "青禾和远山对接", "青禾两点", "青禾李经理", "青禾周二上午十点", "青禾下周三", "青禾星期五下午两点", "青禾明天下午", "青禾明晚", "青禾三点半", "青禾王总交流", "青禾王博士 访谈", "周四 青禾"]) assert.deepEqual(named(w, [title]), ["青禾生物科技"], title);
  // The same signs can be part of a name.
  for (const [title, name] of [["今天国际 交流", "今天国际"], ["一点资讯 交流", "一点资讯"], ["青禾一点红", undefined], ["青禾周一鸣", undefined], ["王总 沟通", undefined], ["周二 上午十点", undefined]]) assert.deepEqual(named(w, [title]), [name], title);
});

test("a short name is what stands before the trade in a project's name, and nothing else", () => {
  const w = archive();
  projects(w, [["青禾生物科技股份有限公司"], ["远岸新材"], ["极昼"], ["大连云帆材料"], ["储能网联"], ["机器人工场"], ["具身智能装备"], ["昆山机电"], ["无锡市机电"], ["云岫算力"], ["林夏纪元"], ["光子聚变"], ["辰能源"],
    ["海若机器人 Hairuo Robotics"], ["青黛新材料（B 轮）"], ["墨川药业-二期"], ["德国精密制造"], ["亦庄光学设备"], ["远光纪元", { aliases: ["新远光电"] }], ["投资咨询"], ["栖岳时代"], ["沧澜微纳"], ["星野未来"], ["循环机电"], ["探索智能"], ["松果物流"], ["松针电机"]]);
  const right = { "青禾 沟通": "青禾生物科技股份有限公司", "远岸 交流": "远岸新材", "极昼 开会": "极昼", "大连云帆 拜访": "大连云帆材料",
    "海若 访谈": "海若机器人 Hairuo Robotics", "青黛 电话": "青黛新材料（B 轮）", "墨川 拜访": "墨川药业-二期", "栖岳 沟通": "栖岳时代", "沧澜 沟通": "沧澜微纳", "星野 沟通": "星野未来", "松果 沟通": "松果物流", "松针 沟通": "松针电机", // what follows the name itself does not count
    "循环 访谈": "循环机电", "探索交流": "探索智能" }; // some of these words are the beginning of another name
  assert.deepEqual(named(w, Object.keys(right)), Object.values(right));
  const wrong = ["储能 专家访谈", "机器人 行业交流", "具身智能 论坛", "光子 专家访谈", // a field
    "大连 出差", "昆山 看厂房", "无锡市 考察", "德国 出差", "亦庄 考察", // a place
    "远岸资本 交流", "远岸基金 沟通", "远岸投资 拜访", // a fund of that name is somebody else
    "林夏 沟通", // a person, and nothing in the project's name says that it is a company
    "远光 讨论", // the name goes on, and in the other name it is the middle
    "投资 周会", // money
    "辰 讨论", "见辰 讨论", "青山和辰"]; // one letter is no name
  assert.deepEqual(named(w, wrong), wrong.map(() => undefined));
});

test("a word for a meeting that only seems to stand in a title takes nothing from the name", () => {
  const w = archive();
  projects(w, [["未来陶瓷"], ["统一科技"], ["公开智能"], ["通过光电"], ["建立新材"], ["二次元科技"], ["一行智能"], ["对接光电"]]);
  const right = { "一行交流": "一行智能", "对接 沟通": "对接光电", "未来访谈": "未来陶瓷", "未来来访": "未来陶瓷", "未来公司交流": "未来陶瓷", "统一行业交流": "统一科技", "公开会议": "公开智能", "公开开会": "公开智能", "通过会议": "通过光电", "建立项目沟通": "建立新材", "二次元二次交流": "二次元科技" };
  assert.deepEqual(named(w, Object.keys(right)), Object.values(right));
});

test("a place, a field and a name that is everywhere point to no project", () => {
  const titles = ["甲", "乙", "丙"].map(key => own(`远山与${key}交流`, "2026-01-05", { companyKey: key }));
  const w = archive({ notes: titles });
  projects(w, [["深圳云图"], ["数字孪生科技", { sector: "新能源", subsector: "数字孪生" }], ["远山控股"], ["青禾生物科技"]]);
  assert.deepEqual(named(w, ["深圳 拜访", "数字孪生 专家访谈", "远山 会议"]), [undefined, undefined, undefined]);
  assert.deepEqual(named(w, ["青禾 X 远山"]), ["青禾生物科技"], "the reader's own firm does not get in the way");
  assert.deepEqual(named(w, ["浦东T1-青禾-某某航空XY5185|21:05起飞"]), [undefined], "an airport can be called like a project");
});

test("the names in a title are what is left without the kind of meeting, the time, the place and the trade", () => {
  const right = { "极昼科技老股沟通": ["极昼"], "远山＆墨川": ["远山", "墨川"], "青黛 Alex": ["青黛", "Alex"], "【线上】海若机器人-融资路演": ["海若"], "沧澜新材 - 工厂拜访": ["沧澜"],
    "远岸周二上午十点": ["远岸"], "云岫下周三下午三点半": ["云岫"], "云岫王总交流": ["云岫"], "今天国际": ["今天国际"], "王总": [], "云岫来访": ["云岫"], "Call with Bob (Acme Robotics)": ["Bob", "Acme Robotics"], "CDH x 青禾 管理层访谈": ["青禾"],
    "北京 云帆 拜访": ["云帆"], "周一鸣 来访": ["周一鸣"], "云来访谈": ["云来"], "北辰 / 青禾 / 云岫 / 远山": ["北辰", "青禾", "云岫"], "青禾 青禾科技": ["青禾"], "XX / 青禾": ["青禾"],
    // Small words before and between names. Some names begin with one of them.
    "与青黛交流": ["青黛"], "约青黛王总": ["青黛"], "去青黛参观": ["青黛"], "青黛和墨川": ["青黛", "墨川"], "与青黛、墨川及远山三方会谈": ["青黛", "墨川", "远山"], "和青黛交流": ["和青黛", "青黛"], "和利时交流": ["和利时", "利时"],
    "青黛开会": ["青黛"], "青黛二次交流": ["青黛"], "青黛第三次沟通会": ["青黛"], "青黛股东大会": ["青黛"], "青黛董事会": ["青黛"], "青黛B轮融资进展": ["青黛"], "青黛Pre-A轮": ["青黛"], "青黛 SPA讨论": ["青黛"], "腾讯会议：青黛": ["青黛"],
    "远岸下午两点交流": ["远岸"], "青黛周二10点半": ["青黛"], "青黛 3点": ["青黛"], "青黛周二和周三": ["青黛"], "青黛月底": ["青黛"], "青黛李经理来访": ["青黛"], "青黛来公司": ["青黛"], "青黛王总李总张总周二上午": ["青黛"], "青黛周二十点": ["青黛"], "iFlow 沟通": ["iFlow"],
    // Some words end one name and begin another. The beginning alone would be found everywhere, so the whole name is offered.
    "未来陶瓷来访": ["未来陶瓷"], "时代玻璃交流": ["时代玻璃"], "探索智能装备参观": ["探索智能装备"],
    // Of a longer word its beginning is offered too: it may hold more than the name.
    "沧澜资本 交流": ["沧澜资本", "沧澜"], "远山资本周三交流": ["远山资本", "远山"], "青黛扩产计划": ["青黛扩产", "青黛"], "青黛新厂房二期土建招标情况": ["青黛"] };
  assert.deepEqual(Object.fromEntries(Object.keys(right).map(title => [title, titleNames(title)])), right);
  for (const title of ["内部例会", "策略会", "周会", "投决会", "半导体行业交流", "上海 出差", "Weekly sync", "下周三 上午十点", "Team Meeting", "项目讨论", "10:30", "", "海外专家电话会", "关于召开董事会的通知", "首次沟通", "王总李总", "公开会议", "未来 讨论", "碳化硅专家访谈"]) assert.deepEqual(titleNames(title), [], title);
  // A trade can be read as one word or as two, 工业智能 or 工业 and 智能. In a long row of them that must not be tried out.
  const begun = Date.now();
  assert.deepEqual(titleNames(`${"工业智能工业软件".repeat(12)}某`), []);
  assert.ok(Date.now() - begun < 200, "a long title takes no time");
  assert.deepEqual(titleNames("青禾 与 远山 Alex", name => name === "远山" || name === "alex"), ["青禾"], "the reader's own people and firm");
});

test("none of the usual words stays on a name", () => {
  const w = archive();
  projects(w, [["青禾生物科技"]]);
  const visit = "来访 到访 回访 拜会 走访 参观 考察 调研 会面 见面 约见 约谈 会谈 座谈 面谈 洽谈 对接 尽调 访厂 开会 汇报 一行 吃饭 饭局 聚餐 早餐 午饭 投决会 立项会 过会 董事会 股东会 股东大会 二次 第三次".split(" ");
  const when = "早上 上午 中午 下午 傍晚 晚上 今早 明晚 昨晚 今天 明天 后天 昨天 周末 月初 月底 年底 周二 下周三 星期五 礼拜一 下周 本周 下个月 两点 三点钟 三点一刻 三点二十分 10点半".split(" ");
  const who = "王总 王总监 王董 王博士 王教授 王老师 王院士 王经理 王主任 王院长 王所长 王女士".split(" ");
  for (const word of [...visit, ...when, ...who]) assert.deepEqual(named(w, [`青禾${word}`]), ["青禾生物科技"], word);
  const kind = "来公司 讨论 介绍 工厂 现场 内部 团队 合作 出差 例会 周会 月会 晨会 早会 年会 晚宴 咖啡 评审会 预审会 论坛 峰会 展会 发布会 启动会 说明会 研讨会 视频会 飞书 钉钉 培训 面试 供应商 后续 跟进 进展 更新 计划 方案 情况 安排 通知 邀请函 新一轮 天使轮 B轮 A++轮".split(" ");
  const trade = "科技 电机 物流 充电 换电 太阳能 碳化硅 低温 循环 微纳 聚能 时代 未来 探索".split(" ");
  for (const word of [...visit, ...when, ...who, ...kind, ...trade]) assert.deepEqual(titleNames(`青禾${word}`), ["青禾"], word);
  for (const word of "投决 立项 董事 股东 启动 评审 预审 研讨 视频".split(" ")) assert.deepEqual(titleNames(`${word}会议青禾`), ["青禾"], word);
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
