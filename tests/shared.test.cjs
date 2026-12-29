// Two vaults on one device read the same calendar. A meeting that was handled in one of them needs nothing in the other.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, device, ios } = require("./support.cjs");
const { NOW, DAY, meeting, move, note } = require("./calendar.cjs");
const { desk, dayFrom, MINUTES } = require("./desk.cjs");
const { APPLE, settle } = require("./plugin.cjs");
const { page, text, button } = require("./dom.cjs");

const shelf = device();
const { MeetingArchive, reviewLabel, pendingMeeting } = load(["meetingArchive"], { globals: { localStorage: shelf.localStorage } });
const LEDGER = "cdh-deal-hub:meeting-history:v2", TEAM = "aaaa000000000001", HOME = "bbbb000000000002";
const kept = id => shelf.values.get(`${id}-${LEDGER}`);
test.beforeEach(() => shelf.values.clear());

/** A vault with its own window: its own notes, projects and copies of the calendar entries. */
function vault(id, name, { notes = [], projects = ["beichen"] } = {}) {
  const store = storage({}, { id, values: shelf.values });
  const app = { ...store, vault: { getName: () => name, getFileByPath: path => notes.some(n => n.path === path) ? {} : null } };
  const engine = { getNote: path => notes.find(n => n.path === path), getAllNotes: () => notes, getAllCompanies: () => [],
    getCompany: key => projects.includes(key) ? { key, name: key, notes: notes.filter(n => n.companyKey === key) } : undefined };
  const book = new MeetingArchive(app), mine = new Map();
  /** The entry as this vault shows it now. */
  const see = (event, restarted = false) => {
    if (!mine.has(event)) mine.set(event, { ...event });
    (restarted ? new MeetingArchive(app) : book).apply([mine.get(event)], engine, NOW);
    return mine.get(event);
  };
  return { notes, engine, book, store, see, decide: (event, path) => book.decide(see(event), path, engine) };
}
const pair = (team, home) => [vault(TEAM, "团队", team), vault(HOME, "个人", home)];
const minutes = (path, extra) => note(path, "2026-12-16", { companyKey: "beichen", ...extra });
const talk = (title = "北辰光电交流", start = "2026-12-16 10:00", extra) => meeting(title, start, { company: "beichen", ...extra });

test("a meeting that needs no minutes in one vault needs none in the other", () => {
  const [team, home] = pair(), sync = meeting("内部同步", "2026-12-16 10:00");
  assert.ok(pendingMeeting(home.see(sync)));
  team.decide(sync, null);
  for (const restarted of [false, true]) {
    const { review } = home.see(sync, restarted);
    assert.deepEqual([review.state, reviewLabel(review), review.decidedIn.vault, review.decidedIn.path], ["skipped", "无需归档", "团队", undefined]);
  }
  assert.equal(team.see(sync).review.decidedIn, undefined, "nothing changes where it was decided");
});

test("minutes that only the other vault has are named there, and nothing here is mistaken for them", () => {
  const path = "Meetings/2026-12-16.md";
  // Both vaults have a note of this name. They are two notes.
  const [team, home] = pair({ notes: [minutes(path)] }, { notes: [minutes(path, { companyKey: "", title: "日记", docType: "" })] }), event = talk();
  team.decide(event, path);
  const { review } = home.see(event);
  assert.deepEqual([review.state, review.path, review.decidedIn.path, reviewLabel(review)], ["skipped", undefined, path, "另一个库已关联"]);
  assert.equal(home.book.idForPath(path), undefined);
});

test("the copy in the mirrored folder is linked as well, whichever of the two was chosen", () => {
  const path = "10-A/北辰光电/交流.md", copy = `CDH Team/${path}`;
  const [team, home] = pair({ notes: [minutes(path)] }, { notes: [minutes(copy)] }), first = talk(), second = talk("北辰光电复盘", "2026-12-17 10:00");
  team.decide(first, path);
  const { review } = home.see(first);
  assert.deepEqual([review.state, review.path, reviewLabel(review), review.decidedIn], ["linked", copy, "已关联", { id: TEAM, vault: "团队", path }]);
  assert.equal(home.book.idForPath(copy), first.id);
  // The other way round.
  const next = "10-A/北辰光电/复盘.md";
  team.notes.push(minutes(next)); home.notes.push(minutes(`CDH Team/${next}`));
  home.decide(second, `CDH Team/${next}`);
  assert.deepEqual([team.see(second).review.state, team.see(second).review.path], ["linked", next]);
  // The copy is gone, or is still waiting in the inbox: then only the other vault can show it.
  home.notes.splice(0, 1);
  assert.equal(reviewLabel(home.see(first).review), "另一个库已关联");
  home.notes.push(minutes(copy, { stageNote: "intake-pending" }));
  assert.equal(reviewLabel(home.see(first).review), "另一个库已关联");
});

test("taking a decision back takes it back in both vaults", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }), linked = talk(), skipped = meeting("内部同步", "2026-12-16 14:00");
  team.decide(linked, "a.md"); team.decide(skipped, null);
  assert.deepEqual([linked, skipped].map(e => pendingMeeting(home.see(e))), [false, false]);
  team.decide(linked, undefined); team.decide(skipped, undefined);
  assert.deepEqual([linked, skipped].map(e => pendingMeeting(home.see(e))), [true, true]);
  // The same for the undo of a whole batch.
  const batch = team.book.decideMany([{ event: team.see(skipped), path: null }], team.engine);
  assert.equal(home.see(skipped).review.state, "skipped");
  team.book.undoMany(batch);
  assert.ok(pendingMeeting(home.see(skipped)));
});

test("what was decided in this vault comes first", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }, { notes: [minutes("b.md")] }), linked = talk(), skipped = talk("北辰光电复盘", "2026-12-16 14:00"), noted = talk("北辰光电补充", "2026-12-16 16:00");
  home.decide(linked, "b.md"); home.decide(skipped, null);
  home.book.remember(home.see(noted), "beichen"); // an action made from the meeting decides nothing about its minutes
  team.decide(linked, null); team.decide(skipped, "a.md");
  assert.deepEqual([home.see(linked).review, home.see(skipped).review], [{ state: "linked", path: "b.md", candidates: [] }, { state: "skipped", candidates: [] }]);
  team.decide(noted, null);
  assert.equal(home.see(noted).review.state, "skipped");
  // Taken back here, the other vault's word counts again.
  home.decide(linked, undefined);
  assert.equal(home.see(linked).review.decidedIn.vault, "团队");
  // A link of this vault whose note is gone is open again. It is not somebody else's.
  const lost = talk("北辰光电路演", "2026-12-15 10:00");
  home.decide(lost, "b.md");
  home.notes.length = 0;
  assert.deepEqual([pendingMeeting(home.see(lost)), home.see(lost).review.decidedIn], [true, undefined]);
});

test("late minutes reopen a batch skip of the other vault but not a deliberate one", () => {
  const [team, home] = pair(), batch = talk(), single = talk("北辰光电复盘", "2026-12-17 10:00");
  team.book.decideMany([{ event: team.see(batch), path: null }], team.engine);
  team.decide(single, null);
  assert.deepEqual([batch, single].map(e => home.see(e).review.state), ["skipped", "skipped"]);
  home.notes.push(minutes("x.md"), minutes("y.md", { date: "2026-12-17" }));
  assert.deepEqual([batch, single].map(e => home.see(e).review.state), ["candidate", "skipped"]);
});

test("a batch skip here gives way to minutes that were linked in the other vault", () => {
  const path = "10-A/北辰光电/交流.md", [team, home] = pair({ notes: [minutes(path)] }), swept = talk(), refused = talk("北辰光电复盘", "2026-12-16 14:00");
  home.book.decideMany([{ event: home.see(swept), path: null }], home.engine);
  home.decide(refused, null);
  team.notes.push(minutes("other.md"));
  team.decide(swept, path); team.decide(refused, "other.md");
  home.notes.push(minutes(`CDH Team/${path}`), minutes("CDH Team/other.md"));
  assert.deepEqual([home.see(swept).review.path, home.see(refused).review.state], [`CDH Team/${path}`, "skipped"]);
});

test("a decision of the other vault belongs to its day too", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }), skipped = meeting("海若沟通", "2026-12-10 10:00"), linked = talk("北辰光电交流", "2026-12-16 14:00");
  team.decide(skipped, null); team.decide(linked, "a.md");
  assert.ok(!pendingMeeting(home.see(move(skipped, "2026-12-10 16:00"))), "another hour of the same day");
  for (const event of [move(skipped, "2026-12-18 10:00"), move(linked, "2026-12-18 14:00")]) assert.ok(pendingMeeting(home.see(event)));
});

test("minutes of a meeting that was handled in the other vault are not proposed for another one", () => {
  const path = "10-A/北辰光电/交流.md", copy = `CDH Team/${path}`;
  const [team, home] = pair({ notes: [minutes(path), minutes("unknown.md")] }, { notes: [minutes(copy)] }), first = talk(), second = talk("北辰光电复盘", "2026-12-16 15:00");
  const plans = () => home.book.plan([home.see(first), home.see(second)], home.engine, true, NOW).map(p => [p.event.id, p.action, p.path]);
  const proposed = () => [home.see(second).review.candidates, home.book.suggestions(home.see(second), home.engine)].map(list => list.map(({ path }) => path));
  team.decide(first, path);
  assert.deepEqual(proposed(), [[], []]);
  assert.deepEqual(plans(), [[second.id, "none", undefined]]);
  team.decide(first, undefined);
  assert.deepEqual(proposed(), [[copy], [copy]], "taken back there, it is free again");
  assert.equal(home.book.idForPath(copy), undefined);
  // A note that is here under another name may be the one that was linked there. That is for a person to say.
  team.decide(first, "unknown.md");
  home.see(first);
  assert.deepEqual(plans(), [[second.id, "ask", undefined]]);
  // A person may still give it to the other meeting.
  team.decide(first, path);
  home.decide(second, copy);
  assert.deepEqual([home.see(second).review.path, home.see(first).review.path, reviewLabel(home.see(first).review)], [copy, undefined, "另一个库已关联"]);
});

test("minutes of the other vault leave a note of that day in doubt, also when their meeting has left the calendar", () => {
  const projects = ["beichen", "qinghe"], [team, home] = pair({ notes: [minutes("q.md"), minutes("other.md", { companyKey: "qinghe" })], projects }, { notes: [minutes("mine.md")], projects });
  const first = talk(), second = talk("北辰光电复盘", "2026-12-16 15:00"), later = talk("北辰光电同步", "2026-12-17 10:00");
  /** The first meeting is not among those on screen. */
  const plan = (event = second) => home.book.plan([home.see(event)], home.engine, true, NOW).map(p => [p.action, p.path ?? p.reason])[0];
  const doubt = ["ask", "当天另一场会的纪要在「团队」"], sure = ["link", "mine.md"];
  assert.deepEqual(plan(), sure);
  team.decide(first, "q.md");
  assert.deepEqual(plan(), doubt);
  team.see(move(first, "2026-12-18 10:00"));
  assert.deepEqual(plan(), doubt, "they are still the minutes of the day they were linked for");
  team.see(first);
  home.decide(first, null);
  assert.deepEqual(plan(), doubt, "that nothing is filed here does not say whose note this is");
  home.notes.push(minutes("own.md"));
  home.decide(first, "own.md");
  assert.deepEqual(plan(), sure, "this vault knows the minutes of the first one");
  home.decide(first, undefined); home.notes.pop();
  // Minutes of another project, or of another day, are not this note. A skip has none.
  for (const path of [null, "other.md"]) {
    team.decide(first, path);
    assert.deepEqual(plan(), sure);
  }
  // A note without a project can be anybody's.
  home.notes.push(minutes("talk.md", { companyKey: "", title: "海若机器人访谈" }));
  assert.deepEqual(plan(meeting("海若机器人访谈", "2026-12-16 16:00")), doubt);
  team.decide(first, undefined); team.decide(later, "q.md");
  assert.deepEqual(plan(), sure);
  // The project has another name there. While the meeting is on screen, this vault's own match tells.
  const [there, here] = (shelf.values.clear(), pair({ notes: [minutes("q.md", { companyKey: "北辰" })], projects: ["北辰"] }, { notes: [minutes("mine.md")] }));
  there.decide(first, "q.md");
  assert.deepEqual(here.book.plan([here.see(second), here.see(first)], here.engine, true, NOW).map(p => [p.event.id, p.action]), [[second.id, "ask"]]);
});

test("a meeting that was handled in the other vault leaves the list after a week, and is back when that is taken back", () => {
  const [team, home] = pair(), old = talk("北辰光电交流", "2026-12-08 10:00"), listed = () => home.book.keepOpen([{ ...old }], home.engine, NOW).length;
  home.store.saveLocalStorage("cdh-deal-hub:meeting-since:v1", NOW - 21 * DAY);
  assert.equal(listed(), 1);
  team.decide(old, null);
  assert.equal(listed(), 0);
  team.decide(old, undefined);
  assert.equal(listed(), 1);
});

test("a project chosen in the other vault is used here, but makes no private entry public", () => {
  const [team, home] = pair({ projects: ["beichen", "qinghe", "yunxiu"] }, { projects: ["beichen", "qinghe"] });
  const plain = { company: undefined }, series = { ...plain, seriesId: "s1:a" };
  const once = meeting("专家电话", "2026-12-22 10:00"), wrong = talk("北辰光电与青禾", "2026-12-22 11:00"), weekly = meeting("周会", "2026-12-22 12:00", series), next = meeting("周会", "2026-12-29 12:00", series),
    unknown = talk("云岫交流", "2026-12-22 13:00"), home1 = meeting("晚饭", "2026-12-22 19:00", { isWorkMeeting: false });
  const key = event => home.see(event).matchedCompany?.key;
  const choose = (event, project, scope = "once") => team.book.assign(team.see(event), project, scope, team.engine);
  choose(once, "qinghe"); choose(wrong, "qinghe"); choose(weekly, "qinghe", "series"); choose(unknown, "yunxiu"); choose(home1, "qinghe");
  assert.deepEqual([once, wrong, weekly, next].map(key), ["qinghe", "qinghe", "qinghe", "qinghe"]);
  assert.equal(key(unknown), "beichen", "this vault does not have that project");
  const past = talk("北辰光电与青禾", "2026-12-16 10:00");
  choose(past, "qinghe");
  assert.deepEqual([key(past), pendingMeeting(home.see(past))], ["qinghe", true], "a project says nothing about the minutes");
  assert.deepEqual([key(home1), home.see(home1).isWorkMeeting, home.book.sharedProject(home.see(home1), home.engine)], [undefined, false, undefined]);
  assert.deepEqual(home.book.sharedProject(home.see(once), home.engine), { key: "qinghe", scope: "once", vault: "团队", chosen: true });
  assert.deepEqual(home.book.sharedProject(home.see(next), home.engine), { key: "qinghe", scope: "series", vault: "团队", chosen: true });
  // A choice of its own comes first, and one that was taken back leaves nothing behind.
  home.book.assign(home.see(wrong), "beichen", "once", home.engine);
  assert.equal(key(wrong), "beichen");
  choose(once, undefined);
  assert.equal(key(once), undefined);
});

test("the minutes say whose meeting it was, in both vaults", () => {
  const [team, home] = pair({ notes: [minutes("a.md", { companyKey: "qinghe" })], projects: ["beichen", "qinghe"] }, { projects: ["beichen", "qinghe", "青禾"] }), event = meeting("专家电话", "2026-12-16 10:00");
  team.decide(event, "a.md");
  assert.equal(home.see(event).matchedCompany.key, "qinghe");
  home.notes.push(minutes("CDH Team/a.md", { companyKey: "青禾" }));
  assert.equal(home.see(event).matchedCompany.key, "青禾", "the same project can have another name here");
});

test("a project chosen here stands once this vault has an answer of its own", () => {
  const projects = ["beichen", "qinghe"], path = "10-A/青禾/交流.md", theirs = { companyKey: "qinghe" };
  for (const scope of ["once", "series"]) {
    shelf.values.clear();
    const [team, home] = pair({ notes: [minutes(path, theirs)], projects }, { notes: [minutes(`CDH Team/${path}`, theirs)], projects });
    const event = meeting("三方会议", "2026-12-16 10:00", { seriesId: "s1:a" }), key = () => home.see(event).matchedCompany.key;
    home.book.assign(home.see(event), "beichen", scope, home.engine);
    team.decide(event, path);
    assert.equal(key(), "qinghe", "confirmed minutes say whose meeting it was, as they do within one vault");
    home.decide(event, null);
    assert.deepEqual([key(), home.see(event).review], ["beichen", { state: "skipped", candidates: [] }]);
    // A batch skip is no such answer.
    team.decide(event, undefined); home.decide(event, undefined);
    home.book.decideMany([{ event: home.see(event), path: null }], home.engine);
    assert.equal(key(), "beichen");
    team.decide(event, path);
    assert.deepEqual([key(), home.see(event).review.state], ["qinghe", "linked"]);
  }
});

test("a link of this vault that no longer holds gives way with its project, too", () => {
  const projects = ["beichen", "qinghe"], path = "10-A/青禾/交流.md", copy = `CDH Team/${path}`, theirs = { companyKey: "qinghe" };
  const [team, home] = pair({ notes: [minutes(path, theirs)], projects }, { notes: [minutes(copy, theirs), minutes("a.md"), minutes("b.md")], projects });
  const gone = meeting("三方会议", "2026-12-16 10:00"), moved = meeting("三方会议", "2026-12-16 14:00"), again = move(moved, "2026-12-18 14:00");
  const shown = event => { const { review, matchedCompany } = home.see(event); return [review.path, matchedCompany.key]; };
  home.decide(gone, "a.md"); home.decide(moved, "b.md");
  assert.deepEqual([gone, moved].map(shown), [["a.md", "beichen"], ["b.md", "beichen"]]);
  home.notes.splice(1, 1); // while the vault was closed
  team.decide(gone, path);
  assert.deepEqual(shown(gone), [copy, "qinghe"]);
  team.decide(gone, undefined); team.decide(again, path);
  assert.deepEqual(shown(again), [copy, "qinghe"], "the minutes of the new day count, not those of the old one");
});

test("a project's history and the last minutes include what was handled in the other vault", () => {
  const path = "10-A/北辰光电/交流.md", copy = `CDH Team/${path}`, [team, home] = pair({ notes: [minutes(path), minutes("b.md")] }, { notes: [minutes(copy)] });
  const old = talk(), elsewhere = talk("北辰光电复盘", "2026-12-16 15:00"), next = talk("北辰光电路演", "2026-12-22 10:00"), dropped = talk("北辰光电同步", "2026-12-16 16:00");
  team.decide(old, path); team.decide(elsewhere, "b.md");
  team.book.remember(team.see(dropped), "beichen"); team.decide(dropped, null); // the action is in the other vault, there is nothing to look up here
  home.see(next); // all of them have left the calendar here
  assert.deepEqual(home.book.forProject("beichen", [], home.engine).map(e => [e.id, e.archived, e.dateStr, e.review.path, e.review.decidedIn.vault]), [[old.id, true, "2026-12-16", copy, "团队"]]);
  assert.equal(home.book.resolve(old.id, [], home.engine).review.path, copy);
  const { confirmed } = home.book.previousMinutes(home.see(next), home.engine.getCompany("beichen"), [], NOW);
  assert.deepEqual([confirmed.note.path, confirmed.day], [copy, "2026-12-16"]);
  // An action that was made here from the same meeting keeps its place, and the minutes come along.
  home.book.remember(home.see(old), "beichen");
  assert.deepEqual(home.book.forProject("beichen", [], home.engine).map(e => e.review.path), [copy]);
});

test("what the other vault has not settled, or settled without minutes, is not in the history here", () => {
  const [team, home] = pair(), history = w => w.book.forProject("beichen", [], w.engine).map(e => [e.id, e.review.state, e.review.decidedIn?.vault]);
  const noted = talk(), dinner = meeting("晚饭", "2026-12-16 19:00", { isWorkMeeting: false }), weekly = talk("周会", "2026-12-16 12:00", { seriesId: "s1:a" }), skipped = talk("北辰光电同步", "2026-12-16 16:00");
  team.book.remember(team.see(noted), "beichen");
  team.book.assign(team.see(dinner), "beichen", "once", team.engine);
  team.book.assign(team.see(weekly), "beichen", "series", team.engine);
  team.book.assign(team.see(skipped), "beichen", "once", team.engine); team.decide(skipped, null);
  home.see(talk("北辰光电路演", "2026-12-22 10:00")); // the four have left the calendar here
  assert.equal(history(team).length, 4);
  assert.deepEqual(history(home), []);
  assert.deepEqual([noted, dinner, skipped].map(({ id }) => home.book.resolve(id, [], home.engine)), [undefined, undefined, undefined]);
  // Someone made an action from it here. Then its place in the history is this vault's own.
  home.book.remember(home.see(noted), "beichen"); home.book.remember(home.see(skipped), "beichen");
  assert.deepEqual(history(home), [[noted.id, "pending", undefined], [skipped.id, "skipped", "团队"]]);
  home.book.decideMany([{ event: home.see(noted), path: null }], home.engine); team.decide(noted, null);
  home.see(skipped);
  assert.deepEqual(history(home)[0], [noted.id, "skipped", undefined], "both said so, and this vault needs no other");
});

test("a note leads to its meeting only if this vault puts the two together", () => {
  const path = "10-A/北辰光电/交流.md", copy = `CDH Team/${path}`, [team, home] = pair({ notes: [minutes(path)] }, { notes: [minutes(copy), minutes("own.md")] });
  const event = talk(), other = talk("北辰光电复盘", "2026-12-16 15:00"), next = talk("北辰光电路演", "2026-12-22 10:00");
  /** The meeting has left the calendar. */
  const past = () => { home.see(next); return [home.book.idForPath(copy) === event.id, home.book.forProject("beichen", [], home.engine).map(e => e.review.path),
    home.book.previousMinutes(home.see(next), home.engine.getCompany("beichen"), [], NOW).confirmed?.note.path]; };
  home.book.decideMany([{ event: home.see(event), path: null }], home.engine);
  team.decide(event, path);
  assert.deepEqual(past(), [true, [copy], copy], "a batch skip gives way here as well");
  home.decide(event, null);
  assert.deepEqual(past(), [false, [], undefined]);
  home.decide(event, "own.md");
  assert.deepEqual(past(), [false, ["own.md"], "own.md"]);
  assert.equal(home.book.idForPath("own.md"), event.id);
  assert.deepEqual(home.book.suggestions(home.see(other), home.engine), [], "it stays the note of that meeting");
});

test("each vault writes only its own record, and looking writes nothing", () => {
  const path = "10-A/北辰光电/交流.md", [team, home] = pair({ notes: [minutes(path)] }, { notes: [minutes(`CDH Team/${path}`), minutes("b.md")] }), first = talk(), second = talk("北辰光电复盘", "2026-12-16 15:00");
  team.decide(first, path); team.decide(second, null);
  const before = kept(TEAM);
  home.see(first); home.see(second); home.book.plan([home.see(second)], home.engine, true, NOW);
  assert.equal(kept(HOME), undefined);
  home.decide(second, "b.md"); home.decide(first, undefined);
  home.book.movePath("CDH Team", "Team"); home.book.release("b.md");
  assert.equal(kept(TEAM), before);
  assert.equal(JSON.parse(kept(HOME)).vault, "个人");
  assert.deepEqual(Object.keys(JSON.parse(kept(HOME)).records), [second.id], "a copy that is only known from the other vault leaves no record");
});

test("a record that cannot be read, or has no name, does no harm", () => {
  const event = talk(), [team, home] = pair(), at = id => `${id}-${LEDGER}`;
  shelf.values.set(at("cccc"), "{");
  shelf.values.set(`${TEAM}-another-plugin:history`, JSON.stringify({ records: { [event.id]: { day: "2026-12-16", path: null } } }));
  shelf.values.set(at("dddd"), "null");
  shelf.values.set(at("eeee"), JSON.stringify({ records: { [event.id]: { day: "someday", path: null }, other: null }, series: { "s1:a": 7 } }));
  shelf.values.set(at("ffff"), JSON.stringify({ records: { [event.id]: { day: "2026-12-16", path: "../secret.md" } } }));
  assert.ok(pendingMeeting(home.see(event)));
  team.decide(event, null);
  assert.equal(home.see(event).review.decidedIn.vault, "团队", "the others are still read");
  const { vault: _name, ...older } = JSON.parse(kept(TEAM));
  shelf.values.set(at(TEAM), JSON.stringify(older)); // written before vaults put their name in
  assert.deepEqual(home.see(event).review.decidedIn, { id: TEAM, vault: undefined, path: undefined });
  // This vault's own record can be as old. It is still its own: a link to a note that is gone is open again.
  const lost = talk("北辰光电复盘", "2026-12-16 15:00");
  home.notes.push(minutes("CDH Team/a.md"), minutes("a.md"));
  home.decide(lost, "a.md");
  const { vault: _mine, ...own } = JSON.parse(kept(HOME));
  shelf.values.set(at(HOME), JSON.stringify(own));
  home.notes.pop();
  assert.deepEqual([pendingMeeting(home.see(lost)), home.see(lost).review.decidedIn], [true, undefined]);
});

test("of three vaults, the one with the minutes is named", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }), event = talk();
  const third = vault("0000000000000003", "第三");
  third.book.assign(third.see(event), "beichen", "once", third.engine);
  team.decide(event, null);
  assert.equal(home.see(event).review.decidedIn.vault, "团队");
  third.decide(event, null); team.decide(event, "a.md");
  assert.deepEqual([home.see(event).review.decidedIn.vault, home.see(event).review.decidedIn.path], ["团队", "a.md"]);
  third.notes.push(minutes("c.md")); // whatever the order in which they are read
  team.decide(event, null); third.decide(event, "c.md");
  assert.deepEqual([home.see(event).review.decidedIn.vault, home.see(event).review.decidedIn.path], ["第三", "c.md"]);
});

test("a vault that was moved and got a new id is not another vault", () => {
  const before = vault("eeee000000000009", "个人", { notes: [minutes("a.md")] }), [team, home] = pair({}, { notes: [minutes("a.md")] }), event = talk();
  before.decide(event, "a.md");
  assert.deepEqual([pendingMeeting(home.see(event)), home.see(event).review.decidedIn], [true, undefined]);
  assert.equal(team.see(event).review.decidedIn.vault, "个人");
});

test("a vault that does not know its own id shares nothing and works on", () => {
  const [team] = pair(), event = talk(), app = { ...storage(), vault: { getName: () => "无名", getFileByPath: () => null } };
  team.decide(event, null);
  const alone = new MeetingArchive(app), mine = { ...event };
  alone.apply([mine], team.engine, NOW);
  assert.ok(pendingMeeting(mine));
  alone.decide(mine, null, team.engine);
  alone.apply([mine], team.engine, NOW);
  assert.deepEqual(mine.review, { state: "skipped", candidates: [] });
});

/** One app with the windows of two vaults: the same calendar, one storage, their own notes. */
async function windows(t, { team = {}, home = {} } = {}) {
  const shared = device(), begun = Math.floor(Date.now() / 1000) - APPLE;
  const open = async (id, name, options) => {
    const w = await desk(t, { ui: true, name, begun, on: { id, device: shared }, modules: ["clearing"], ...options });
    w.root = await w.open("today");
    w.event = title => w.hub.calendarData.events.find(e => e.summary === title);
    w.review = title => w.event(title).review;
    w.decide = (title, path) => { w.hub.meetings.decide(w.event(title), path, w.hub.engine); w.hub.refreshMeetingLinks(true); };
    /** How many the schedule asks about. */
    w.asked = () => { w.view.switchTab("agenda"); return text(w.root.querySelector('[data-scope="pending"]')); };
    w.card = title => { w.view.switchTab("today"); return [...w.root.querySelectorAll(".cdh-cal-card")].find(el => text(el).includes(title)); };
    w.top = () => w.screen.modals.at(-1)?.modalEl;
    w.record = () => shared.values.get(`${id}-${LEDGER}`);
    w.opened = [];
    w.screen.window.open = url => void w.opened.push(url);
    return w;
  };
  const [a, b] = [await open(TEAM, "团队", team), await open(HOME, "个人", home)];
  /** The browser tells every window but the one that wrote. */
  const tell = (w, key = `${w === a ? HOME : TEAM}-${LEDGER}`) => { w.hear("storage", { key }); return settle(); };
  return { team: a, home: b, tell };
}

test("a decision in one window is on screen in the other at once, and nothing asks for that meeting again", async t => {
  const { team, home, tell } = await windows(t);
  assert.equal(home.asked(), "待归档3");
  let drawn = 0;
  home.hub.engine.on("calendar-updated", () => drawn++);
  await tell(home, `${TEAM}-cdh-deal-hub:reminders:v1`);
  assert.equal(drawn, 0, "other values of the other vault are no news");
  team.decide("云岫来访", null); team.decide("北辰光电交流", MINUTES);
  await tell(home);
  assert.equal(drawn, 1);
  assert.equal(text(home.root.querySelector('[data-scope="pending"]')), "待归档1", "without a click");
  assert.match(text(home.card("云岫来访")), /无需归档/);
  assert.match(text(home.card("北辰光电交流")), /另一个库已关联/);
  for (const title of ["云岫来访", "北辰光电交流"]) assert.equal(button(home.card(title), "上传纪要"), undefined);
  const { collectClearing } = home.api;
  assert.deepEqual(collectClearing(home.hub).meetings.map(plan => plan.event.summary), ["内部例会"]);
  // The storage was emptied: every decision is gone, and both windows ask again.
  team.store.values.delete(`${TEAM}-${LEDGER}`);
  await tell(home, null);
  assert.equal(home.asked(), "待归档3");
});

test("the dialog says where a meeting was handled, and this vault can still decide for itself", async t => {
  const { team, home, tell } = await windows(t);
  team.decide("云岫来访", null);
  await tell(home);
  assert.equal(button(home.card("云岫来访"), "恢复"), undefined, "it cannot be taken back from here");
  button(home.card("云岫来访"), "查看").click();
  assert.match(text(home.top()), /已在「团队」设为无需归档/);
  assert.equal(button(home.top(), "恢复待归档"), undefined);
  const before = team.record();
  button(home.top(), "在本库另行处理").click();
  assert.equal(home.record(), undefined, "asking for the choices decides nothing");
  const query = home.top().querySelector("input[type=search]");
  query.value = "交流";
  query.dispatchEvent(new home.screen.window.Event("input"));
  home.top().querySelector(".cdh-confirm-link").click();
  await settle();
  assert.deepEqual(home.review("云岫来访"), { state: "linked", path: MINUTES, candidates: [] });
  assert.equal(team.record(), before);
  assert.equal(team.review("云岫来访").state, "skipped");
});

test("the choices are the same as for a meeting nobody has handled", async t => {
  const { team, home, tell } = await windows(t);
  team.decide("北辰光电交流", null);
  await tell(home);
  button(home.card("北辰光电交流"), "查看").click();
  button(home.top(), "在本库另行处理").click();
  assert.match(text(home.top().querySelector(".cdh-review-list")), /交流纪要.*同日 · 同项目/);
  assert.ok(home.top().querySelector(".cdh-skip-meeting"));
  assert.ok(button(home.top(), "上传新纪要"));
  // While the dialog is open, the other vault takes its decision back.
  team.decide("北辰光电交流", undefined);
  await tell(home);
  home.top().querySelector(".cdh-confirm-link").click();
  assert.match(text(home.top()), /已变化/);
  assert.equal(home.record(), undefined);
});

test("minutes that are only in the other vault open there", async t => {
  const { team, home, tell } = await windows(t);
  team.decide("北辰光电交流", MINUTES);
  await tell(home);
  button(home.card("北辰光电交流"), "查看").click();
  assert.match(text(home.top()), /纪要在「团队」.*交流纪要/);
  home.top().querySelector(".cdh-open-elsewhere").click();
  // A computer knows a vault by its id. That holds after a new name, and with two vaults of one name.
  assert.deepEqual(home.opened, [`obsidian://open?vault=${TEAM}&file=${encodeURIComponent(MINUTES)}`]);
  // A phone knows the name only.
  const screen = page({ width: 390 }), opened = [], host = screen.document.body;
  screen.window.open = url => void opened.push(url);
  const { renderDecidedIn } = load(["meetingArchive"], { platform: ios, globals: { window: screen.window } });
  for (const vault of ["团队 & 资料", undefined]) renderDecidedIn(host, { state: "skipped", candidates: [], decidedIn: { id: TEAM, vault, path: "A/纪要.md" } });
  for (const el of host.querySelectorAll(".cdh-open-elsewhere")) el.click();
  assert.deepEqual(opened, [encodeURIComponent("团队 & 资料"), TEAM].map(vault => `obsidian://open?vault=${vault}&file=${encodeURIComponent("A/纪要.md")}`));
});

test("the mirrored minutes open here, and the link to them is taken back where it was made", async t => {
  const copy = `CDH Team/${MINUTES}`, fields = { project: "北辰光电", type: "meeting", date: dayFrom(-5) };
  const { team, home, tell } = await windows(t, { home: { notes: { [copy]: { fields } } } });
  team.decide("北辰光电交流", MINUTES);
  await tell(home);
  assert.match(text(home.card("北辰光电交流")), /已关联/);
  button(home.card("北辰光电交流"), "查看关联").click();
  assert.match(text(home.top().querySelector(".cdh-review-row")), /交流纪要.*已在「团队」关联/);
  assert.equal(button(home.top(), "解除关联"), undefined);
  assert.ok(button(home.top(), "在本库另行处理"));
  assert.ok(button(home.top(), "创建跟进"), "an action can still be made from it");
});

test("the brief says where the minutes are and whose choice the project was", async t => {
  const { team, home, tell } = await windows(t);
  const key = home.key("海若机器人"), brief = async title => { home.view.showBrief(home.event(title)); await settle(); return home.top(); };
  team.hub.meetings.assign(team.event("云岫来访"), team.key("海若机器人"), "once", team.hub.engine);
  team.decide("北辰光电交流", MINUTES);
  await tell(home);
  assert.equal(home.event("云岫来访").matchedCompany.key, key);
  const chosen = await brief("云岫来访");
  assert.match(text(chosen.querySelector(".cdh-meeting-project")), /沿用「团队」里的选择/);
  assert.equal(button(chosen, "确认本次关联"), undefined, "it has been confirmed once");
  assert.equal(button(chosen, "恢复自动匹配"), undefined);
  assert.ok(button(chosen, "更换项目"));
  home.screen.modals.at(-1).close();
  const handled = await brief("北辰光电交流");
  assert.match(text(handled), /另一个库已关联.*纪要在「团队」/);
  assert.match(text(handled.querySelector(".cdh-meeting-project")), /项目来自「团队」里的纪要/, "nobody chose it, the minutes say so");
  for (const label of ["上传纪要", "新建并关联纪要", "恢复归档", "确认本次关联"]) assert.equal(button(handled, label), undefined, label);
  assert.ok(button(handled, "创建跟进"));
  button(handled, "查看处理结果").click();
  assert.ok(button(home.top(), "在本库另行处理"));
});

test("a private entry can be given the project that it has in the other vault", async t => {
  const rows = [["晚饭", 1, { calendar_name: "家庭", location: null }]], { team, home, tell } = await windows(t, { team: { rows }, home: { rows } });
  team.hub.meetings.assign(team.event("晚饭"), team.key("海若机器人"), "once", team.hub.engine);
  await tell(home);
  home.view.showBrief(home.event("晚饭"));
  const query = home.top().querySelector(".cdh-meeting-project input");
  query.value = "海若";
  query.dispatchEvent(new home.screen.window.Event("input"));
  home.top().querySelector(".cdh-meeting-choice").click();
  button(home.top(), "确认本次关联").click();
  await settle();
  assert.deepEqual([home.event("晚饭").isWorkMeeting, home.event("晚饭").matchedCompany.name], [true, "海若机器人"]);
  assert.match(text(home.top().querySelector(".cdh-meeting-project")), /本次已确认项目/);
});

test("nothing of one vault ends up in a file of the other", async t => {
  const rows = [["晚饭", 1, { calendar_name: "家庭", location: null }], ["海外专家电话会", 1.2]], owner = "cdh-deal-hub:private-vault", rights = "cdh-deal-hub:calendar-permissions";
  const minutes = (project, day) => ({ fields: { project, type: "meeting", date: dayFrom(day) } });
  const { team, home, tell } = await windows(t, {
    team: { rows, notes: { "Notes/青黛.md": minutes("海若机器人", -4), "Active Deals/极昼航天/plan.md": { fields: { project: "极昼航天" } } } },
    home: { rows, stored: { [owner]: "个人", [rights]: { vault: "个人", read: true, publish: true } }, notes: { "Notes/墨川.md": minutes("北辰光电", -5), "Active Deals/远岸生物/plan.md": { fields: { project: "远岸生物" } } } } });
  const give = (w, title, project) => { w.hub.meetings.assign(w.event(title), w.key(project), "once", w.hub.engine); w.hub.refreshMeetingLinks(true); };
  const files = [...team.files.keys()];
  team.decide("云岫来访", "Notes/青黛.md"); team.decide("内部例会", null);
  give(team, "海外专家电话会", "海若机器人"); give(team, "晚饭", "海若机器人"); give(team, "青禾来访", "极昼航天");
  home.decide("北辰光电交流", "Notes/墨川.md"); give(home, "下周会", "远岸生物");
  for (const w of [team, home]) { await tell(w); await w.hub.refreshCalendar(); await settle(); }
  assert.deepEqual([home.review("云岫来访").decidedIn.path, team.review("北辰光电交流").decidedIn.path], ["Notes/青黛.md", "Notes/墨川.md"]);
  const written = w => [...[...w.adapterFiles].map(([path, { raw }]) => path + raw), JSON.stringify(w.saved)].join("\n");
  const { events } = JSON.parse(home.adapterFiles.get("00-System/DealHub/calendar.json").raw), published = Object.fromEntries(events.map(e => [e.summary, e.projectKey]));
  assert.equal(published["海外专家电话会"], home.key("海若机器人"), "a project of its own, whoever chose it");
  assert.deepEqual([Object.hasOwn(published, "晚饭"), published["青禾来访"], published["下周会"]], [false, undefined, home.key("远岸生物")]);
  for (const word of ["青黛", "极昼", "团队", TEAM, "decidedIn"]) assert.ok(!written(home).includes(word), word);
  for (const word of ["墨川", "远岸", "个人", HOME]) assert.ok(!written(team).includes(word), word);
  assert.deepEqual([[...team.files.keys()], team.adapterFiles.size], [files, 0]);
});

test("taking back this vault's own link says that the other vault's word counts now", async t => {
  const { team, home, tell } = await windows(t);
  home.decide("北辰光电交流", MINUTES);
  team.decide("北辰光电交流", MINUTES);
  await tell(home);
  button(home.card("北辰光电交流"), "查看关联").click();
  button(home.top(), "解除关联").click();
  await settle();
  assert.match(home.api.notices.at(-1), /已撤回本库的处理，仍按「团队」的结果/);
  assert.equal(home.asked(), "待归档2");
});

test("a day on the time line and an unfinished note tell the same story", async t => {
  const { team, home, tell } = await windows(t), key = home.key("北辰光电"), event = home.event("北辰光电交流");
  home.hub.newProjectNote(key, { kind: "meeting", date: event.dateStr, meeting: event });
  const form = home.top(), create = form.querySelector(".cdh-note-create") ?? button(form, "创建");
  assert.doesNotMatch(text(form), /当前库关联/);
  team.decide("北辰光电交流", MINUTES);
  await tell(home);
  create.click();
  await settle();
  assert.match(text(form), /本次会议已在另一个库处理/);
  home.screen.modals.at(-1).close();
  home.view.openAgenda("all", event.dateStr);
  await settle();
  assert.match(text([...home.root.querySelectorAll(".cdh-schedule-toggle")].find(el => text(el).includes("北辰光电交流"))), /另一个库已关联/);
});

test("minutes there without a project leave a note here in doubt, and so does a link of this vault that has lapsed", () => {
  const [team, home] = pair({ notes: [minutes("q.md", { companyKey: "" })] }, { notes: [minutes("mine.md"), minutes("own.md")] });
  const first = talk(), second = talk("北辰光电复盘", "2026-12-16 15:00"), plan = () => home.book.plan([home.see(second)], home.engine, true, NOW)[0].action;
  home.decide(move(first, "2026-12-15 10:00"), "own.md");
  assert.equal(plan(), "link");
  team.decide(first, "q.md");
  home.see(first);
  assert.equal(plan(), "ask", "nobody can say here whose minutes these are");
  team.notes[0].companyKey = "beichen";
  team.decide(first, "q.md");
  assert.equal(plan(), "ask", "the link of this vault was for the day before");
  home.decide(first, "own.md");
  assert.equal(plan(), "link", "now it is for this day");
  home.notes.pop(); // deleted while this vault was closed
  assert.equal(plan(), "ask", "and now it is gone");
});

test("a batch skip here gives way to minutes that only the other vault has, on the project page as well", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }), event = talk(), later = () => home.book.forProject("beichen", [], home.engine).map(e => reviewLabel(e.review));
  home.book.remember(home.see(event), "beichen");
  home.book.decideMany([{ event: home.see(event), path: null }], home.engine);
  team.decide(event, "a.md");
  assert.deepEqual([reviewLabel(home.see(event).review), later()], ["另一个库已关联", ["另一个库已关联"]]);
  // They were linked for the day before the meeting was moved. That says nothing about the new day.
  const moved = move(event, "2026-12-17 10:00");
  home.book.decideMany([{ event: home.see(moved), path: null }], home.engine);
  assert.deepEqual([reviewLabel(home.see(moved).review), later()], ["无需归档", ["无需归档"]]);
});

test("an answer of this vault for the day before a meeting was moved does not hide minutes of the new day", () => {
  const event = talk(), moved = move(event, "2026-12-17 10:00"), copy = "CDH Team/a.md";
  for (const own of [null, "own.md"]) {
    shelf.values.clear();
    const [team, home] = pair({ notes: [minutes("a.md"), minutes("b.md")] }, { notes: [minutes(copy), minutes("own.md")] });
    const later = () => home.book.forProject("beichen", [], home.engine).map(e => [e.review.path, reviewLabel(e.review)]);
    home.book.remember(home.see(event), "beichen");
    home.decide(event, own); home.see(moved); team.decide(moved, "a.md");
    assert.equal(home.see(moved).review.path, copy);
    assert.equal(home.book.idForPath(copy), event.id, "the note leads to its meeting");
    assert.deepEqual(later(), [[copy, "已关联"]]);
    // Only the other vault has them: a skip says less than that, a note of this vault still leads to the meeting.
    team.decide(moved, "b.md");
    assert.equal(reviewLabel(home.see(moved).review), "另一个库已关联");
    assert.deepEqual(later(), own ? [[own, "已关联"]] : [[undefined, "另一个库已关联"]]);
    assert.equal(home.book.idForPath("own.md"), own ? event.id : undefined);
  }
});

test("a link of this vault whose note is gone gives way to minutes that only the other vault has", () => {
  const [team, home] = pair({ notes: [minutes("a.md")] }, { notes: [minutes("own.md")] }), event = talk();
  home.decide(event, "own.md"); team.decide(event, "a.md");
  const later = () => home.book.forProject("beichen", [], home.engine).map(e => [e.review.path, reviewLabel(e.review)]);
  assert.deepEqual([reviewLabel(home.see(event).review), later()], ["已关联", [["own.md", "已关联"]]]);
  home.notes.splice(0); // deleted while this vault was closed
  assert.deepEqual([reviewLabel(home.see(event).review), later()], ["另一个库已关联", [[undefined, "另一个库已关联"]]]);
});

test("the same minutes, linked here before a meeting was moved and there afterwards, are linked here", () => {
  const copy = "CDH Team/a.md", [team, home] = pair({ notes: [minutes("a.md")] }, { notes: [minutes(copy)] }), event = talk(), moved = move(event, "2026-12-17 10:00");
  home.decide(event, copy);
  assert.equal(reviewLabel(home.see(moved).review), "改期后待核对");
  team.decide(moved, "a.md");
  assert.deepEqual([home.see(moved).review.path, reviewLabel(home.see(moved).review)], [copy, "已关联"]);
});

test("minutes that were written before the meeting are known in the other vault at once", () => {
  const [team, home] = pair({ notes: [minutes("a.md"), minutes("b.md")] }, { notes: [minutes("CDH Team/a.md")] }), next = talk("北辰光电交流", "2026-12-22 10:00");
  const shown = event => { const mine = home.see(event); return [mine.review?.state, mine.review?.path, home.book.writtenElsewhere(mine)?.path]; };
  const none = [undefined, undefined, undefined], here = ["linked", "CDH Team/a.md", undefined], write = (event, path = "a.md") => team.book.attachCreated(team.see(event), "beichen", path);
  assert.deepEqual(shown(next), none);
  write(next);
  assert.deepEqual(shown(next), here);
  team.decide(next, null);
  assert.deepEqual([team.see(next).review, ...shown(next)], [null, ...none], "a skip says nothing before the meeting");
  write(next);
  const postponed = move(next, "2026-12-23 10:00");
  assert.deepEqual([team.see(postponed).review.state, ...shown(postponed)], ["linked", ...here], "as in the vault that linked them");
  const [copy] = home.notes.splice(0);
  assert.deepEqual(shown(next), [undefined, undefined, "a.md"], "only there");
  const held = { ...next, isPast: true };
  assert.deepEqual([...shown(held), reviewLabel(home.see(held).review)], ["skipped", undefined, undefined, "另一个库已关联"], "afterwards the list says so");
  home.notes.push(copy, minutes("own.md"));
  home.decide(next, "own.md");
  assert.deepEqual(shown(next), ["linked", "own.md", undefined], "this vault's own minutes come first");
  home.notes.pop();
  assert.deepEqual(shown(next), here, "its own are gone");
  assert.deepEqual(shown(postponed), [undefined, undefined, "a.md"], "both answers are for another day");
  const dinner = meeting("家庭聚餐", "2026-12-22 19:00", { isWorkMeeting: false });
  write(dinner, "b.md");
  assert.deepEqual([...shown(dinner), home.see(dinner).isWorkMeeting], [...none, false], "a private entry stays private");
});

test("what this vault has said about the day of a meeting stands before the meeting as well", () => {
  const copy = "CDH Team/a.md", [team, home] = pair({ notes: [minutes("a.md")] }, { notes: [minutes(copy)] });
  const morning = talk("北辰光电交流", "2026-12-20 10:00"), evening = move(morning, "2026-12-20 20:00");
  const shown = event => { const mine = home.see(event); return [mine.review?.state, home.book.writtenElsewhere(mine)?.path, home.book.idForPath(copy)]; };
  home.decide(morning, null);
  team.book.attachCreated(team.see(evening), "beichen", "a.md");
  // The day view, the brief and the page of the note say the same.
  assert.deepEqual(shown(evening), [undefined, "a.md", undefined]);
  assert.deepEqual(shown({ ...evening, isPast: true }), ["skipped", undefined, undefined]);
  home.decide({ ...evening, isPast: true }, undefined);
  assert.deepEqual(shown(evening), ["linked", undefined, evening.id]);
});

test("before a meeting another note can be chosen here, but nothing can be settled yet", async t => {
  const title = "北辰光电下次交流", rows = [[title, 2]], copy = `CDH Team/${MINUTES}`;
  const { team, home, tell } = await windows(t, { team: { rows }, home: { rows, notes: { [copy]: { fields: { type: "meeting", project: "北辰光电", date: dayFrom(2) } } } } });
  team.hub.meetings.attachCreated(team.event(title), team.key("北辰光电"), MINUTES);
  team.hub.refreshMeetingLinks(true);
  await tell(home);
  assert.deepEqual([home.review(title).state, home.review(title).path], ["linked", copy]);
  home.view.showBrief(home.event(title));
  await settle();
  button(home.top(), "管理关联").click();
  button(home.top(), "在本库另行处理").click();
  assert.equal(home.top().querySelector(".cdh-skip-meeting"), null);
  const query = home.top().querySelector("input[type=search]");
  query.value = "交流纪要";
  query.dispatchEvent(new home.screen.window.Event("input"));
  const own = [...home.top().querySelectorAll(".cdh-review-row")].find(el => el.querySelector(".cdh-task-name").title === MINUTES);
  own.querySelector(".cdh-confirm-link").click();
  await settle();
  assert.deepEqual(home.review(title), { state: "linked", path: MINUTES, candidates: [] });
});

test("before a meeting the minutes in the other vault are offered instead of new ones", async t => {
  const title = "北辰光电下次交流", rows = [[title, 2]], { team, home, tell } = await windows(t, { team: { rows }, home: { rows } });
  const brief = async () => { home.view.showBrief(home.event(title)); await settle(); return home.top(); };
  const pane = async () => {
    home.view.openAgenda("all", home.event(title).dateStr);
    await settle();
    [...home.root.querySelectorAll(".cdh-schedule-toggle")].find(el => text(el).includes(title)).click();
    return home.root.querySelector(".cdh-day-prep");
  };
  assert.ok(button(await brief(), "新建并关联纪要"));
  home.screen.modals.at(-1).close();
  assert.ok(button(await pane(), "新建纪要"));
  team.hub.meetings.attachCreated(team.event(title), team.key("北辰光电"), MINUTES);
  team.hub.refreshMeetingLinks(true);
  await tell(home);
  const form = await brief();
  assert.match(text(form), /纪要在「团队」：交流纪要/);
  assert.equal(button(form, "新建并关联纪要"), undefined);
  assert.ok(button(form, "快速记录"), "a quick note is still possible");
  button(form, "打开").click();
  home.screen.modals.at(-1).close();
  const day = await pane();
  assert.match(text(day), /纪要在「团队」：交流纪要/);
  assert.equal(button(day, "新建纪要"), undefined);
  day.querySelector(".cdh-open-elsewhere").click();
  assert.deepEqual(home.opened, Array(2).fill(`obsidian://open?vault=${TEAM}&file=${encodeURIComponent(MINUTES)}`));
});

test("minutes that the other vault writes while the brief or the form is open here are not written twice", async t => {
  const title = "北辰光电下次交流", rows = [[title, 2]], here = w => [...w.files.keys()].filter(path => !w.before.includes(path));
  const start = async () => {
    const { team, home, tell } = await windows(t, { team: { rows }, home: { rows } });
    home.before = [...home.files.keys()];
    const write = async () => {
      team.hub.meetings.attachCreated(team.event(title), team.key("北辰光电"), MINUTES);
      team.hub.refreshMeetingLinks(true);
      await tell(home);
    };
    return { home, write };
  };
  const told = /本次会议已有纪要，在「团队」里。如仍要新建，请改选其他笔记类型。/;
  // The brief was open: its button leads to a form that says so.
  let { home, write } = await start();
  home.view.showBrief(home.event(title));
  await settle();
  await write();
  button(home.top(), "新建并关联纪要").click();
  await settle();
  assert.match(text(home.top()), told);
  assert.equal(button(home.top(), "创建并关联").disabled, true);
  // The form was open, and is sent.
  ({ home, write } = await start());
  home.hub.newProjectNote(home.key("北辰光电"), { kind: "meeting", date: dayFrom(2), meeting: home.event(title) });
  await settle();
  await write();
  button(home.top(), "创建并关联").click();
  await settle();
  assert.match(text(home.top().querySelector("[role=alert]")), told);
  assert.deepEqual([here(home), home.review(title)], [[], null]);
});

test("the day says where the minutes are, also when this vault does not have the project", async t => {
  const title = "青黛交流", rows = [[title, 2]], path = "Active Deals/青黛光学/青黛交流纪要.md";
  const { team, home, tell } = await windows(t, { home: { rows }, team: { rows, notes: { [path]: { fields: { project: "青黛光学", type: "meeting", date: dayFrom(2) } } } } });
  team.hub.meetings.attachCreated(team.event(title), team.key("青黛光学"), path);
  team.hub.refreshMeetingLinks(true);
  await tell(home);
  assert.equal(home.event(title).matchedCompany, null);
  home.view.openAgenda("all", home.event(title).dateStr);
  await settle();
  [...home.root.querySelectorAll(".cdh-schedule-toggle")].find(el => text(el).includes(title)).click();
  const day = home.root.querySelector(".cdh-day-prep");
  assert.match(text(day), /关联项目.*纪要在「团队」：青黛交流纪要/);
  day.querySelector(".cdh-open-elsewhere").click();
  assert.deepEqual(home.opened, [`obsidian://open?vault=${TEAM}&file=${encodeURIComponent(path)}`]);
});
