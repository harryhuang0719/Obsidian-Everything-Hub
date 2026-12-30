const test = require("node:test");
const assert = require("node:assert/strict");
const { plugin, settle, wait } = require("./plugin.cjs");
const { ios, win } = require("./support.cjs");
const { text } = require("./dom.cjs");

const LONG = "本轮融资用于扩产，客户以海外为主。".repeat(400);
const NOTES = {
  "Active Deals/北辰光电/【北辰光电】- 20260301 - 创始人交流.md": { fields: { company: "北辰光电", type: "meeting-note" }, body: `---\ncompany: 北辰光电\nsource: 密函\n---\n# 创始人交流\n${LONG}\n最后谈到**对赌**回购的安排，由 Lin 跟进 Liquid Cooling 方案。\n` },
  "Active Deals/海岬智造/【海岬智造】- 20260401 - 产线参观.md": { fields: { company: "海岬智造", type: "meeting-note" }, body: `${LONG}\n对赌条款暂缓，回购另议。\n![图](data:image/png;base64,${"QUJD".repeat(800)})\n` },
  "Active Deals/松果软件/【松果软件】- 20260501 - 对赌回购方案.md": { fields: { company: "松果软件", type: "meeting-note", tags: ["华东", "路演"] }, body: "只有一句话。" },
  "Active Deals/Anchorpoint/Anchorpoint - intro.md": { fields: { company: "Anchorpoint", type: "meeting-note" }, body: "First call." },
};
const filter = (query, more = {}) => ({ query, bucket: "all", member: "all", space: "all", sector: "all", subsector: "all", docType: "all", days: 0, onlyNeedsReview: false, groupByCompany: false, includeBody: true, ...more });

/** The search as the pages use it: say what is wanted, wait for the text, ask. */
async function library(t, options = {}) {
  const w = await plugin({ notes: Object.fromEntries(Object.entries(NOTES).map(([path, note]) => [path, { ...note }])), ...options }), { engine } = w.hub, read = [];
  t.after(w.close);
  const { cachedRead } = w.app.vault;
  w.app.vault.cachedRead = file => { read.push(file.path); return cachedRead(file); };
  const me = {};
  const ready = async () => { for (let i = 0; i < 200 && !engine.isFullTextReady; i++) await wait(5); assert.ok(engine.isFullTextReady); };
  const find = (query, more) => engine.searchNotes(filter(query, more)).map(hit => hit.note.company);
  return { ...w, engine, read, me, ready, find, use: (query, body = true) => engine.setSearchUsage(me, query, body) };
}

test("a search finds a word wherever it stands in a note", async t => {
  const w = await library(t);
  w.use("安排"); await w.ready();
  assert.deepEqual(w.find("安排"), ["北辰光电"], "far behind the first page");
  assert.deepEqual(w.find("对赌回购的安排"), ["北辰光电"], "bold type does not break a phrase");
  assert.deepEqual(w.find("liquid cooling"), ["北辰光电"], "small and capital letters are the same");
  assert.deepEqual(w.find("lin 海外"), ["北辰光电"], "every word has to be there");
  assert.deepEqual([w.find("lin跟进"), w.find("由lin")], [["北辰光电"], ["北辰光电"]], "with or without a space next to a Chinese sign");
  assert.deepEqual([w.find("海外客户的回购安排"), w.find("海外赌场回购")], [["北辰光电"], []], "a phrase is laid out from what is there, never from single signs");
  assert.deepEqual(w.find("coolliquid方案"), [], "nor from pieces of an English word");
  assert.deepEqual([w.find("会不会有"), w.find("l"), w.find("赌").sort()], [[], [], ["北辰光电", "松果软件", "海岬智造"].sort()], "small words alone say nothing, one letter is looked for in names, one Chinese sign everywhere");
  assert.deepEqual(w.find("安排", { includeBody: false }), [], "without the text if it is not wanted");
  assert.deepEqual([w.find("qui"), w.find("liq"), w.find("oint"), w.find("cho")], [[], ["北辰光电"], ["Anchorpoint"], []], "a few letters have to begin a word");
  assert.deepEqual(w.find("密函"), [], "properties are not text");
  assert.deepEqual(w.find("QUJDQUJD"), [], "nor is a picture that is written into the note");
});

test("names answer at once, before any text is read, and stay in front of the text", async t => {
  const w = await library(t);
  assert.deepEqual(w.find("北辰", { includeBody: false }), ["北辰光电"]);
  assert.deepEqual([w.find("路演 华东", { includeBody: false }), w.find("东路", { includeBody: false })], [["松果软件"], []], "one property ends where the next begins");
  assert.deepEqual(w.read, [], "a search in names reads no file");
  w.use("对赌回购");
  assert.equal(w.find("对赌回购")[0], "松果软件", "the title is known while the text is still being read");
  await w.ready();
  assert.deepEqual(w.find("对赌回购"), ["松果软件", "北辰光电", "海岬智造"], "title, then the phrase, then its words apart from each other");
  assert.equal(w.read.length, Object.keys(NOTES).length, "each file once");
  w.emit("create", w.put("Active Deals/海岬智造/【海岬智造】- 20260601 - 周报.md", { fields: { company: "海岬智造" }, body: "松果软件与 Anchorpoint 都在谈。", mtime: Date.now() })); await settle();
  assert.deepEqual([w.find("松果软件"), w.find("anchorpoint")], [["松果软件", "海岬智造"], ["Anchorpoint", "海岬智造"]], "a company in front of a newer note that speaks of it");
});

test("a name with one wrong letter is found if nothing else is", async t => {
  const w = await library(t);
  for (const typed of ["Anchorpiont", "anchrpoint", "ancorpoint", "anchorpoimt"]) assert.deepEqual(w.find(typed, { includeBody: false }), ["Anchorpoint"], typed);
  assert.deepEqual(w.find("北辰光点", { includeBody: false }), ["北辰光电"]);
  for (const typed of ["anchor", "ANCHORPOINT"]) assert.deepEqual(w.find(typed, { includeBody: false }), ["Anchorpoint"], typed);
  for (const typed of ["zz", "harbour", "mnchorpoint", "chorpiont", "北辰材料"]) assert.deepEqual(w.find(typed, { includeBody: false }), [], typed);
  w.emit("create", w.put("Active Deals/Anchorpaint/Anchorpaint - intro.md", { fields: { company: "Anchorpaint" }, body: "Second call." })); await settle();
  assert.deepEqual(w.find("anchorpaint", { includeBody: false }), ["Anchorpaint"], "a right name brings no other");
});

test("the search follows a note that is written, moved or removed", async t => {
  const w = await library(t), path = "Active Deals/松果软件/【松果软件】- 20260501 - 对赌回购方案.md";
  w.use("排期"); await w.ready();
  assert.deepEqual(w.find("排期"), []);
  w.text.set(path, "对方确认了排期。"); w.files.get(path).stat.mtime = Date.now();
  w.changed(w.files.get(path)); await settle();
  assert.deepEqual(w.find("排期"), ["松果软件"]);
  assert.deepEqual(w.find("只有一句话"), [], "what was there before is gone");
  assert.equal(w.read.length, Object.keys(NOTES).length + 1, "only that note is read again");
  w.emit("delete", w.drop(path)); await settle();
  assert.deepEqual(w.find("排期"), []);
});

test("a note that changes while it is read is searched as it is now", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2], { cachedRead } = w.app.vault;
  let answer;
  w.app.vault.cachedRead = file => file.path === path && !answer ? new Promise(done => { answer = done; }) : cachedRead(file);
  w.use("排期"); await wait(20);
  w.text.set(path, "对方确认了排期。"); w.files.get(path).stat.mtime = Date.now();
  w.changed(w.files.get(path)); await settle();
  answer("只有一句话。"); await w.ready();
  assert.deepEqual([w.find("排期"), w.find("只有一句话")], [["松果软件"], []]);
});

test("a text that changes without a new time is read again", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2];
  w.use("排期"); await w.ready();
  w.text.set(path, "对方确认了排期。");
  w.changed(w.files.get(path)); await settle();
  assert.deepEqual([w.find("排期"), w.find("只有一句话")], [["松果软件"], []]);
});

test("of two readings of one note the later one counts", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2], { cachedRead } = w.app.vault, answers = [];
  w.app.vault.cachedRead = file => file.path === path ? new Promise(done => answers.push(done)) : cachedRead(file);
  w.use("排期"); await wait(20);
  w.changed(w.files.get(path)); await settle();
  answers[1]("对方确认了排期。"); await wait(5); answers[0]("只有一句话。"); await w.ready();
  assert.deepEqual([w.find("排期"), w.find("只有一句话")], [["松果软件"], []]);
});

test("a text that is out of date is not searched while the new one is on its way", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2], { setTimeout: later } = globalThis;
  w.text.set(path, "İzmir 只有一句话。");
  w.use("一句话"); await w.ready();
  assert.deepEqual([w.find("一句话"), w.find("İzmir")], [["松果软件"], ["松果软件"]]);
  globalThis.setTimeout = (run, ms, ...rest) => later(run, ms > 1000 && ms < 60_000 ? 30 : ms, ...rest);
  t.after(() => { globalThis.setTimeout = later; });
  w.app.vault.cachedRead = () => new Promise(() => {});
  w.files.get(path).stat.mtime++;
  let told = 0;
  w.engine.on("search-ready", () => told++);
  await w.engine.upsertFiles([w.files.get(path)]); await wait(120);
  assert.deepEqual([w.find("一句话"), told], [[], 1], "and an open page hears of it");
});

test("a new note does not answer for the one that was there before", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2], { cachedRead } = w.app.vault, first = w.files.get(path), answers = [];
  w.use("一句话"); await w.ready();
  w.app.vault.cachedRead = file => file.path === path ? new Promise(done => answers.push(done)) : cachedRead(file);
  first.stat.mtime++; void w.engine.upsertFiles([first]); await wait(5);
  await w.engine.upsertFiles([], [path]);
  answers[0]("只有一句话。"); await wait(5);
  void w.engine.upsertFiles([first]); await wait(5);
  assert.ok(w.engine.getNote(path));
  assert.deepEqual(w.find("一句话"), []);
  answers[1]("新的内容。"); await wait(5);
  assert.deepEqual(w.find("新的内容"), ["松果软件"]);
});

test("an earlier sentence does not come back", async t => {
  const w = await library(t), path = Object.keys(NOTES)[2], answers = [];
  w.app.vault.cachedRead = () => new Promise(done => answers.push(done));
  const early = w.engine.loadSnippetForPath(path, "一句话");
  await w.engine.upsertFiles([w.files.get(path)]);
  const late = w.engine.loadSnippetForPath(path, "一句话");
  answers[1]("现在是另一句话。"); await late; answers[0]("只有一句话。"); await early;
  assert.equal(await w.engine.loadSnippetForPath(path, "一句话"), "现在是另一句话。");
});

test("a search that begins while notes are still being sorted in misses none of them", async t => {
  const many = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`Deal Pipeline/AI/【样例${i}】/访谈 ${i}.md`, { fields: { company: `样例${i}` }, body: "结尾提到排期。" }]));
  const w = await library(t, { platform: win }), { engine } = w, own = performance.now.bind(performance), all = () => engine.searchNotes(filter("排期"), false, Infinity).length;
  let ticks = 0;
  t.mock.method(performance, "now", () => own() + 10 * ++ticks); // every look at the clock says that it is time for a pause
  const files = Object.entries(many).map(([path, note]) => w.put(path, note)), adding = engine.upsertFiles(files);
  await wait(1);
  assert.ok(engine.getAllNotes().length < 400, "it is still at work");
  w.use("排期"); await adding; await w.ready(); await wait(20);
  assert.equal(all(), 400);
  engine.releaseFullTextMemory();
  const building = engine.buildMetadataIndex(w.hub.profile);
  await wait(1); w.use("排期"); await building; await w.ready();
  assert.equal(all(), 400);
});

test("a note that cannot be read holds up neither the others nor the release", async t => {
  const w = await library(t), { cachedRead } = w.app.vault, path = Object.keys(NOTES)[2], { setTimeout: later } = globalThis;
  globalThis.setTimeout = (run, ms, ...rest) => later(run, ms > 1000 && ms < 60_000 ? 30 : ms, ...rest);
  t.after(() => { globalThis.setTimeout = later; });
  let answer;
  w.app.vault.cachedRead = file => file.path === path ? new Promise(done => { answer = done; }) : cachedRead(file);
  w.use("安排"); await w.ready();
  assert.deepEqual(w.find("安排"), ["北辰光电"]);
  let told = 0;
  w.engine.on("search-ready", () => told++);
  answer("这里也有安排。"); await wait(120);
  assert.equal(told, 1, "an open page hears of it");
  assert.deepEqual(w.find("安排").sort(), ["北辰光电", "松果软件"].sort(), "it counts once it is there");
  w.engine.releaseFullTextMemory();
  w.use("安排"); w.use("");
  assert.ok(w.engine.getDiagnostics().canRelease, "nobody waits for it any more");
  const more = [0, 1, 3].map(i => w.files.get(Object.keys(NOTES)[i]));
  for (const file of more) file.stat.mtime++;
  const { cachedRead: reading } = w.app.vault, crowd = Array.from({ length: 90 }, (_, i) => w.put(`Deal Pipeline/AI/【样例${i}】/访谈.md`, { fields: { company: `样例${i}` }, body: "安排" }));
  let count = 0;
  w.app.vault.cachedRead = file => { if (!count++) w.engine.releaseFullTextMemory(); return reading(file); };
  await w.engine.upsertFiles(crowd);
  assert.ok(count > 0 && count < 90, "what nobody wants any more is not read");

  w.app.vault.cachedRead = () => new Promise(() => {});
  w.use("安排"); await w.ready();
  for (const file of more) file.stat.mtime++;
  const done = w.engine.upsertFiles(more).then(() => "done");
  assert.equal(await Promise.race([done, wait(300)]), "done", "later changes do not wait for ever");
  assert.equal(await Promise.race([w.engine.loadSnippetForPath(path, "安排"), wait(300)]), "", "nor does the sentence");
  w.use("");
  assert.ok(w.engine.getDiagnostics().canRelease);
});

test("the text stays for the next search and leaves when nobody has searched for a while", async t => {
  const w = await library(t), count = Object.keys(NOTES).length, { setTimeout: later, clearTimeout: never } = globalThis, late = new Map();
  let id = 0;
  globalThis.setTimeout = (run, ms, ...rest) => ms < 60_000 ? later(run, ms, ...rest) : (late.set(`late ${++id}`, run), `late ${id}`);
  globalThis.clearTimeout = timer => { if (!late.delete(timer)) never(timer); };
  t.after(() => { Object.assign(globalThis, { setTimeout: later, clearTimeout: never }); });
  const pass = () => { const [[timer, run], ...more] = late; assert.deepEqual(more, []); late.delete(timer); run(); };
  w.use("安排"); await w.ready();
  const [begun] = late.keys();
  w.use("");
  assert.ok(!late.has(begun), "the time counts from the last search");
  assert.ok(w.engine.isFullTextReady, "an emptied field is not the end of the search");
  assert.ok(w.engine.getDiagnostics().canRelease);
  w.use("回购"); await w.ready();
  assert.equal(w.read.length, count, "nothing is read twice");
  pass();
  assert.ok(w.engine.isFullTextReady, "not while someone is searching");
  assert.equal(late.size, 1, "it asks again later");
  w.use(""); pass();
  assert.ok(!w.engine.isFullTextReady);
  assert.equal(late.size, 0);
  assert.ok(!w.engine.getDiagnostics().canRelease);
  w.use("安排"); await w.ready();
  assert.deepEqual(w.find("安排"), ["北辰光电"]);
  assert.equal(w.read.length, count * 2);
});

test("the place that is shown is the one that answers", async t => {
  const { api } = await library(t, { modules: ["textSearch"] }), raw = "---\ntitle: 回购\n---\n北辰光电的第一段。\n\n**对**赌暂缓，  Liquid *Cooling* 另议，回购照旧。";
  const at = (query, names) => { const found = api.placeInNote(raw, query, names); return found && raw.slice(...found); };
  assert.equal(at("对赌"), "对**赌", "marks between two signs do not matter");
  assert.equal(at("liquid cooling"), "Liquid *Cooling");
  assert.equal(at("北辰 回购", "北辰光电 创始人交流"), "回购", "what the name does not say, and not in the properties");
  assert.equal(at("对赌回购"), "对**赌", "else one of its parts");
  assert.equal(at("回购liquid"), "回购");
  assert.equal(at("ing"), undefined);
  assert.equal(at("coo"), "Coo");
  assert.equal(at("a+b(") ?? at(""), undefined);
  assert.equal(at("远岸材料回购", "远岸材料 交流"), "回购", "a part can be the name alone");
  assert.equal(api.placeInNote("Thai tech，AI", "ai tech")?.[0], 10, "a short word begins a word in a phrase too");
  assert.deepEqual(api.placeInNote("松果说到了 AI", "松果 ai", "松果软件|Taiwan"), [6, 8], "a name has to have the word as a word");
  const spot = (note, query) => { const found = api.placeInNote(note, query); return found && note.slice(...found); };
  assert.equal(spot("创[业](https://example.com)板", "创业板"), "创[业](https://example.com)板");
  assert.deepEqual(api.placeInNote("![样机](x.png) 实拍样机", "样机"), [15, 17], "not the name of a picture");
  assert.deepEqual(api.placeInNote("a b c 和 abc", "abc"), [8, 11]);
  assert.equal(spot(`a${"_".repeat(20_000)}! 见 a_b`, "a_b"), "a_b");
  const drawn = `![图](data:image/png;base64,${"QIPO".repeat(600)}) [表](https://example.com/qipo) 计划 QIPO。`;
  assert.deepEqual(api.placeInNote(drawn, "qipo"), [drawn.length - 5, drawn.length - 1], "not in a picture or an address");
  const plain = api.plainText(raw);
  assert.equal(plain.slice(api.placeInNote(plain, "北辰 回购", "北辰光电")[0]), "回购照旧。");
});

test("the text is given back as soon as it is switched off", async t => {
  const w = await library(t, { ui: true }), root = await w.open("search"), box = root.querySelector(".cdh-search-input");
  w.use("安排"); // a second page that has not asked again yet
  box.value = "安排"; box.dispatchEvent(new w.screen.window.Event("input", { bubbles: true })); await w.ready(); await settle();
  assert.equal(root.querySelectorAll(".cdh-match-row.is-note").length, 1);
  w.settings.containerEl ??= w.screen.document.body.createDiv();
  w.settings.display();
  const line = [...w.settings.containerEl.querySelectorAll(".setting-item")].find(el => text(el).startsWith("搜索正文")), sw = line.querySelector("input"), before = w.read.length;
  sw.checked = false; sw.dispatchEvent(new w.screen.window.Event("change")); await settle(); await settle();
  assert.equal(w.engine.isFullTextReady || w.engine.isHydratingFullText, false);
  assert.equal(root.querySelectorAll(".cdh-match-row.is-note").length, 0);
  assert.equal(w.read.length, before, "and nothing is read for it");
  w.changed(w.files.get(Object.keys(NOTES)[2])); await settle();
  assert.equal(w.read.length, before);
});

test("the place of every sign is known in the note as it is written", async t => {
  const { api } = await library(t, { modules: ["textSearch"] }), parts = ["回购", "条款", "AI", "芯片", " ", "  ", "\n", "\n\n", "**", "*", "`", "__", "_", "~~", "==", "#", "> ", "|", "[", "]", "(", ")", "![", "](", "](x)", "[图](y)", "![图](z)", "data:image/png;base64,QUJD", "İ", "，", "a", "b"];
  let seed = 3;
  const some = n => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 9) % n;
  for (let i = 0; i < 4000; i++) {
    const raw = (some(4) ? "" : "---\na: 回购\n---\n") + Array.from({ length: some(14) }, () => parts[some(parts.length)]).join(""), { text: told, back } = api.traced(raw);
    assert.equal(told, api.tight(api.plainText(raw)), JSON.stringify(raw));
    for (let at = 0; at < told.length; at++) if (told[at] !== " " && told[at] !== "i" && told[at] !== "\u0307") assert.equal(raw[back(at)].toLowerCase(), told[at], JSON.stringify([raw, at]));
  }
});

test("an odd note does not hold up the window", async t => {
  const { api } = await library(t, { modules: ["textSearch"] }), n = 60_000, slow = [];
  const odd = { brackets: "[".repeat(n), pictures: "![".repeat(n), unclosed: "![a](".repeat(n / 5), links: "[a](b".repeat(n / 5), spaces: `融${" ".repeat(n)}资`, marks: `a${"*".repeat(n)}`, same: "啊".repeat(n) };
  for (const [name, note] of Object.entries(odd)) {
    const from = performance.now(), told = api.tight(api.plainText(note));
    api.placeInNote(note, "融资 啊啊啊啊吧");
    api.partsOf("啊啊啊啊啊啊啊啊啊啊啊啊吧", part => api.holds(told, part));
    if (performance.now() - from > 600) slow.push(name);
  }
  const from = performance.now();
  api.placeInNote(`a${" _".repeat(300)}c a_ _ _ _ _b`, "a_ _ _ _ _b");
  if (performance.now() - from > 300) slow.push("marks in the query");
  assert.deepEqual(slow, []);
  assert.equal(api.tight(api.plainText(odd.spaces)), "融资");
});

test("a phone searches names only and never reads the notes for it", async t => {
  const w = await library(t, { platform: ios, ui: true });
  w.use("安排"); await settle();
  await w.engine.buildMetadataIndex(w.hub.profile); await settle();
  assert.deepEqual([w.find("安排"), w.find("回购方案"), w.read], [[], ["松果软件"], []]);
});

test("a result that is only in the text shows the sentence and opens there", async t => {
  const w = await library(t, { ui: true, modules: ["QuickModal", "textSearch"] });
  const place = (how, content = w.text.get(Object.keys(NOTES)[0])) => { const { match } = how.eState, [[from, to]] = match.matches; assert.equal(match.content, content); return content.slice(from, to); };
  const root = await w.open("search"), field = root.querySelector('input[type="search"], .cdh-search-input');
  field.value = "回购的安排"; field.dispatchEvent(new w.screen.window.Event("input", { bubbles: true }));
  await w.ready(); await settle();
  const row = root.querySelector(".cdh-match-row.is-note");
  assert.match(text(row), /对赌回购的安排，由 Lin 跟进/, "the page searches the text without being told to");
  assert.doesNotMatch(text(root), /前一部分/);

  const modal = new w.api.QuickEntityModal(w.hub), items = modal.getSuggestions("回购的安排"), line = w.screen.document.body.createDiv();
  assert.deepEqual(items.map(item => item.kind), ["company", "note"]);
  modal.renderSuggestion(items[1], line); await settle();
  assert.match(text(line), /对赌回购的安排，由 Lin 跟进/);
  const other = { ...w.engine.getNote(Object.keys(NOTES)[1]), tags: ["华东"] };
  assert.equal(place(await w.api.openingAt(w.app, other, "华东回购"), NOTES[other.path].body), "回购", "a tag can be the other part");
  assert.match(await w.engine.loadSnippetForPath(Object.keys(NOTES)[2], "华东一句话"), /只有一句话/);
  w.text.set(Object.keys(NOTES)[2], "现在是另一句话。"); w.changed(w.files.get(Object.keys(NOTES)[2])); await settle();
  assert.match(await w.engine.loadSnippetForPath(Object.keys(NOTES)[2], "华东一句话"), /现在是另一句话/, "the sentence is the one of now");

  const opened = [], view = {};
  w.app.workspace.getLeaf = () => ({ view, parent: {}, openFile: async (file, how) => { view.file = file; opened.push(how); } });
  row.querySelector("button.cdh-match-main").click(); await settle();
  assert.equal(place(opened[0]), "回购的安排", "the note opens at the sentence");
  await modal.onChooseSuggestion(items[1], {});
  assert.equal(place(opened[1]), "回购的安排");
  const [, named] = modal.getSuggestions("北辰光电");
  await modal.onChooseSuggestion(named, {});
  assert.equal(opened[2]?.eState, undefined, "found by its name, it opens as always");
});
