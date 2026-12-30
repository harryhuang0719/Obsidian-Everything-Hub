// One company under two spellings of its name is one card. No note is changed for it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { desk, task } = require("./desk.cjs");
const { settle } = require("./plugin.cjs");
const { load } = require("./support.cjs");
const { text } = require("./dom.cjs");

const DAY = 86400_000, STORE = "cdh-deal-hub:same-names:v1";
const note = (project, days = 40, more = {}) => ({ fields: { project }, mtime: Date.now() - days * DAY, ...more });
const pipeline = (folder, project, days, more) => ({ [`Deal Pipeline/AI/${folder}/${more?.name ?? "记录"}.md`]: note(project, days, more) });
const PLAIN = { ...pipeline("【海岬智造】", "海岬智造", 60), ...pipeline("【海岬智造】", "海岬智造", 50, { name: "二访" }) };
const LATIN = pipeline("【海岬智造（Haijia）】", "海岬智造（Haijia）", 3), LATIN_PATH = Object.keys(LATIN)[0];
const CHINESE = pipeline("【海岬智造（深圳）】", "海岬智造（深圳）", 4);

async function start(t, notes, options) {
  const w = await desk(t, { notes, ...options });
  w.cards = () => w.hub.engine.getAllCompanies().filter(c => /海岬|Haijia/i.test(c.name)).map(c => `${c.name}:${c.noteCount}`).sort();
  w.card = name => w.hub.engine.getAllCompanies().find(c => c.name === name);
  w.change = async (path, fields) => { const file = w.files.get(path); file.stat.mtime = Date.now(); w.meta.set(path, fields); w.changed(file); await settle(); };
  return w;
}
async function sheet(t, notes, options) {
  const w = await start(t, notes, { ui: true, ...options });
  w.root = await w.open("board");
  w.show = name => { w.view.openCompanyDrawer(w.card(name).key); return w.names(); };
  w.names = () => w.root.querySelector(".cdh-drawer .cdh-same-names");
  w.act = async (label, name) => { [...w.names().querySelectorAll("button")].find(b => b.getAttribute("aria-label") === `${label}：${name}`).click(); await settle(); };
  return w;
}

test("which spellings are one name for sure, and which are a question", async () => {
  const { plainNames } = load(["sameCompany"]);
  const sure = name => plainNames(name).filter(p => p.sure).map(p => p.key), ask = name => plainNames(name).filter(p => !p.sure).map(p => p.key);
  for (const name of ["海岬智造（Haijia）", "海岬智造(Haijia Robotics)", "海岬智造【Haijia】", "海岬智造有限公司（Haijia）", "海岬智造（苏州海岬智造科技有限公司）"]) assert.deepEqual(sure(name), ["海岬智造"], name);
  for (const name of ["Haijia Inc.", "Haijia, Inc", "Haijia Co., Ltd."]) assert.deepEqual(sure(name), ["haijia"], name);
  for (const name of ["海岬智造（深圳）", "海岬智造（B轮）", "海岬智造（Pre-A）", "海岬智造（Series B）", "海岬智造（SPV）", "海岬智造（2026）", "海岬智造（China）", "海岬智造（II）", "海岬智造（AI）", "海岬智造（苏州远岸有限公司）", "海岬智造（苏州）有限公司"]) {
    assert.deepEqual(sure(name), [], name);
    assert.ok(ask(name).includes("海岬智造"), name);
  }
  assert.ok(ask("Haijia（海岬智造）").includes("海岬智造") && ask("Haijia（海岬智造）").includes("haijia"));
  for (const name of ["海岬智造", "Haijia", "Inco", "", "（海岬）"]) assert.deepEqual(plainNames(name), [], name || "nothing");
});

test("a name with its translation shares the card of the plain name, with the newest note first", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN, ...CHINESE }), card = w.card("海岬智造");
  assert.deepEqual(w.cards(), ["海岬智造:3", "海岬智造（深圳）:1"]);
  assert.equal(card.notes[0].path, LATIN_PATH);
  assert.ok(card.notes.every(n => n.companyKey === card.key));
  assert.deepEqual(card.aliases, ["海岬智造（Haijia）"]);
  assert.equal(w.hub.engine.getCompany("海岬智造haijia"), card, "what was remembered under the old name still opens");
  assert.equal(w.hub.engine.searchCompanies({ query: "Haijia", bucket: "all", member: "all", space: "all", sector: "all", subsector: "all", docType: "all", days: 0, onlyNeedsReview: false, groupByCompany: true })[0].company, card);
  assert.equal(w.meta.get(LATIN_PATH).project, "海岬智造（Haijia）", "the note stays as it is");
});

test("without a card of the plain name a spelling keeps its own, and follows when that card comes or goes", async t => {
  const w = await start(t, LATIN), path = "Deal Pipeline/AI/【海岬智造】/首访.md";
  assert.deepEqual(w.cards(), ["海岬智造（Haijia）:1"]);
  w.emit("create", w.put(path, { fields: { project: "海岬智造" } }));
  await settle();
  assert.deepEqual(w.cards(), ["海岬智造:2"]);
  await w.change(LATIN_PATH, { project: "海岬智造（Haijia）", date: "2026-12-01" });
  assert.deepEqual(w.cards(), ["海岬智造:2"], "a change of the note keeps it there");
  await w.change(LATIN_PATH, { project: "远岸材料" });
  assert.deepEqual(w.cards(), ["海岬智造:1"]);
  await w.change(LATIN_PATH, { project: "海岬智造（Haijia）" });
  assert.deepEqual(w.cards(), ["海岬智造:2"]);
  w.emit("delete", w.drop(path));
  await settle();
  assert.deepEqual(w.cards(), ["海岬智造（Haijia）:1"]);
  assert.equal(w.hub.engine.getNote(LATIN_PATH).companyKey, "海岬智造haijia");
});

test("a spelling with something of its own is left alone, and joins when that is gone", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }, { data: { stageOverrides: { 海岬智造haijia: "active" }, followUps: {} } });
  const apart = ["海岬智造:2", "海岬智造（Haijia）:1"];
  assert.deepEqual(w.cards(), apart);
  assert.deepEqual(w.hub.engine.similarNames("海岬智造"), [], "and nothing is asked");
  await w.hub.resetStages();
  assert.deepEqual(w.cards(), ["海岬智造:3"]);
  await w.hub.updateShared(() => ({ stageOverrides: { 海岬智造haijia: "active" } }));
  w.hub.engine.trigger("device-updated");
  assert.deepEqual(w.cards(), apart, "a colleague moved that card on another device");
  for (const data of [{ pinnedCompanies: ["海岬智造haijia"] }, { companyMemos: { 海岬智造haijia: "判断" } }, { followUps: { 海岬智造haijia: [task("own")] } }]) {
    const held = await start(t, { ...PLAIN, ...LATIN }, { data: { followUps: {}, ...data } });
    assert.deepEqual(held.cards(), apart, Object.keys(data)[0]);
  }
});

test("a new file under the other spelling is news of the one card, once", async t => {
  const w = await start(t, { ...PLAIN, ...pipeline("【海岬智造（Haijia）】", "海岬智造（Haijia）", 1, { unseen: true }) });
  const news = [...w.hub.activity.changes].filter(([key]) => /海岬/.test(key));
  assert.deepEqual(news.map(([key, list]) => [key, list.map(c => c.path)]), [["海岬智造", [LATIN_PATH]]]);
  await w.change(LATIN_PATH, { project: "海岬智造（Haijia）", date: "2026-12-02" });
  assert.deepEqual([...w.hub.activity.changes.keys()].filter(key => /海岬/.test(key)), ["海岬智造"]);
});

test("the stage follows the larger part, and the archive says where the other one is", async t => {
  const dropped = { "Dropped Deals/【海岬智造】/a.md": note("海岬智造", 90), "Dropped Deals/【海岬智造】/b.md": note("海岬智造", 80) };
  const w = await sheet(t, { ...dropped, ...LATIN }), card = w.card("海岬智造");
  assert.equal(card.primaryBucket, "dropped");
  const box = w.show("海岬智造");
  assert.match(text(box.querySelector("summary")), /已合并 1 种写法，阶段不同/);
  assert.match(text(box.querySelector("details")), /海岬智造（Haijia） · 1 篇，按目录在「.+」，现在显示「.+」/);
});

test("the archive asks about a name in question, and one answer joins, parts or settles it", async t => {
  const w = await sheet(t, { ...PLAIN, ...CHINESE });
  assert.match(text(w.show("海岬智造")), /可能是同一家：海岬智造（深圳） · 1 篇/);
  assert.match(text(w.show("海岬智造（深圳）")), /可能是同一家：海岬智造 · 2 篇/, "asked from both sides");
  await w.act("合成一张", "海岬智造");
  assert.deepEqual(w.cards(), ["海岬智造:3"]);
  assert.match(w.root.querySelector(".cdh-drawer").getAttribute("aria-label"), /^海岬智造档案$/, "the open archive is that of the card now");
  assert.deepEqual({ ...w.app.loadLocalStorage(STORE) }, { "海岬智造深圳": "海岬智造" });
  assert.match(text(w.names()), /已合并 1 种写法(?!，阶段不同)/);
  await w.act("拆开", "海岬智造（深圳）");
  assert.deepEqual(w.cards(), ["海岬智造:2", "海岬智造（深圳）:1"]);
  assert.match(text(w.names()), /另有 1 个相近的名字/);
  assert.ok(!w.names().querySelector(":scope > .cdh-same-name"), "not asked again");
  await w.act("合成一张", "海岬智造（深圳）");
  assert.deepEqual(w.cards(), ["海岬智造:3"], "and it can be taken back");
});

test("an answer holds after a restart, also for a sure name that was parted", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN, ...CHINESE }, { stored: { [STORE]: { "海岬智造haijia": false, "海岬智造深圳": "海岬智造", "坏": 3 } } });
  assert.deepEqual(w.cards(), ["海岬智造:3", "海岬智造（Haijia）:1"]);
});

test("a full store keeps the cards as they are and says so", async t => {
  const w = await sheet(t, { ...PLAIN, ...CHINESE });
  w.show("海岬智造");
  const save = w.app.saveLocalStorage;
  w.app.saveLocalStorage = (key, value) => { if (key !== STORE) save(key, value); };
  await w.act("合成一张", "海岬智造（深圳）");
  assert.deepEqual(w.cards(), ["海岬智造:2", "海岬智造（深圳）:1"]);
});

test("a company without a second name has nothing about names in its archive", async t => {
  const w = await sheet(t, PLAIN);
  assert.equal(w.show("海岬智造"), null);
});

test("a note on a joined card can still be given to another project, and not to the card it is on", async t => {
  const body = "---\nproject: 海岬智造（Haijia）\n---\n正文", notes = { ...PLAIN, ...LATIN, "Deal Pipeline/AI/【远岸材料】/a.md": note("远岸材料") };
  notes[LATIN_PATH].body = body;
  const w = await start(t, notes, { modules: ["noteAssignment"] }), { engine } = w.hub, file = w.files.get(LATIN_PATH), written = [];
  w.app.workspace.getLeavesOfType = () => [];
  w.app.vault.process = async (f, run) => { const next = run(w.text.get(f.path)); w.text.set(f.path, next); written.push(next); };
  await assert.rejects(w.api.previewAssignment(w.hub, file, engine.getNote(file.path), w.card("海岬智造")), /已在该项目中/);
  const plan = await w.api.previewAssignment(w.hub, file, engine.getNote(file.path), w.card("远岸材料"));
  assert.equal(plan.from, "海岬智造");
  await plan.save(true, () => true);
  assert.match(written[0], /hub_project: "?远岸材料"?/);
});

test("a list of companies is cut between them, never inside the bracket that explains one", async t => {
  const notes = Object.fromEntries([["海岬智造（同批：远岸材料、云岭设备）", "a"], ["海岬智造、远岸材料", "b"], ["云岭设备（Yunling, Inc.）, 远岸材料", "c"], ["松针传感/远山农业", "d"]]
    .map(([company, name]) => [`Deal Pipeline/AI/${name}.md`, { fields: { company }, mtime: Date.now() - 40 * DAY }]));
  const w = await start(t, notes), of = name => w.hub.engine.getNote(`Deal Pipeline/AI/${name}.md`).company;
  assert.deepEqual(["a", "b", "c", "d"].map(of), ["海岬智造（同批：远岸材料、云岭设备）", "海岬智造", "云岭设备（Yunling, Inc.）", "松针传感"]);
});

test("a place in Latin letters is a question, in any script", async () => {
  const { plainNames } = load(["sameCompany"]);
  for (const place of ["Shenzhen", "Hong Kong", "Singapore", "Suzhou Branch", "North America"]) {
    const found = plainNames(`海岬智造（${place}）`);
    assert.ok(found.some(p => p.key === "海岬智造" && !p.sure) && !found.some(p => p.sure), place);
  }
});

test("a spelling is judged by the name in its notes now, not by one it had before", async t => {
  const at = "Deal Pipeline/AI/记录.md", w = await start(t, { "Deal Pipeline/AI/a.md": note("Haijia"), [at]: note("Haijia Inc.") });
  assert.deepEqual(w.cards(), ["Haijia:2"]);
  await w.change(at, { project: "HaijiaInc" });
  assert.deepEqual(w.cards(), ["Haijia:1", "HaijiaInc:1"]);
  await w.change(at, { project: "Haijia Inc." });
  assert.deepEqual(w.cards(), ["Haijia:2"]);
});

test("the answer of the user goes before what a name suggests", async t => {
  const w = await start(t, { ...LATIN, "Deal Pipeline/AI/b.md": note("Haijia") }, { stored: { [STORE]: { "海岬智造haijia": "haijia" } } });
  assert.deepEqual(w.cards(), ["Haijia:2"]);
  w.emit("create", w.put("Deal Pipeline/AI/【海岬智造】/首访.md", { fields: { project: "海岬智造" } }));
  await settle();
  assert.deepEqual(w.cards(), ["Haijia:2", "海岬智造:1"]);
});

test("a pin, a memo or an action put on or taken off settles the cards at once", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }, { data: { pinnedCompanies: ["海岬智造haijia"], followUps: {} } }), key = "海岬智造haijia";
  const apart = ["海岬智造:2", "海岬智造（Haijia）:1"], one = ["海岬智造:3"];
  assert.deepEqual(w.cards(), apart);
  await w.hub.togglePinCompany(key);
  assert.deepEqual(w.cards(), one);
  await w.hub.setCompanyMemo(key, "判断", "");
  assert.deepEqual(w.cards(), apart);
  await w.hub.setCompanyMemo(key, "", "判断");
  assert.deepEqual(w.cards(), one);
});

test("a focus of the day or a kit under a spelling keeps its card until it is taken off", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }, { data: { stageOverrides: { 海岬智造haijia: "active" }, followUps: {} } }), key = "海岬智造haijia";
  const apart = ["海岬智造:2", "海岬智造（Haijia）:1"], one = ["海岬智造:3"], day = w.hub.work.plan, today = new Date().toLocaleDateString("sv");
  day.toggle(today, { key });
  await w.hub.resetStages();
  assert.deepEqual(w.cards(), apart);
  day.toggle(today, { key });
  w.hub.engine.trigger("plan-updated", key);
  assert.deepEqual(w.cards(), one);
  w.hub.work.setKit(key, [LATIN_PATH]);
  w.hub.engine.trigger("kit-updated", key);
  assert.deepEqual(w.cards(), apart);
  w.hub.work.setKit(key, []);
  w.hub.engine.trigger("kit-updated", key);
  assert.deepEqual(w.cards(), one);
});

test("the body of a note on a joined card is found, also after the note changed", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }), { engine } = w.hub, owner = {};
  t.after(() => engine.setSearchUsage(owner, "", false));
  const find = term => engine.searchNotes({ query: term, bucket: "all", member: "all", space: "all", sector: "all", subsector: "all", docType: "all", days: 0, onlyNeedsReview: false, groupByCompany: false }).map(r => r.note.path);
  w.text.set(LATIN_PATH, "正文 quartzite");
  engine.setSearchUsage(owner, "quartzite", true);
  await settle();
  assert.deepEqual(find("quartzite"), [LATIN_PATH]);
  w.text.set(LATIN_PATH, "正文 feldspar");
  await w.change(LATIN_PATH, { project: "海岬智造（Haijia）", date: "2026-12-01" });
  await settle();
  assert.deepEqual(find("feldspar"), [LATIN_PATH]);
});

test("after any row of changes every path is on the card a fresh index gives it", async t => {
  const names = ["海岬智造", "海岬智造（Haijia）", "海岬智造（深圳）", "海岬智造 Inc.", "Haijia", "Haijia Inc.", "HaijiaInc", "Haijia Inc. Ltd.", "HaijiaInc Ltd.", "远岸材料"], keys = ["海岬智造haijia", "海岬智造深圳", "海岬智造inc", "haijiainc", "haijiaincltd"];
  const w = await start(t, { ...PLAIN, ...LATIN, ...CHINESE }), { engine, sameNames } = w.hub;
  let seed = Number(process.env.SEED) || 7, step = 0;
  const pick = list => list[(seed = seed * 48271 % 2147483647) % list.length];
  const state = e => e.getAllCompanies().map(c => `${c.key}|${c.primaryBucket}|${c.notes.map(n => n.path).sort()}|${c.attachments.map(a => a.path).sort()}|${(c.joined ?? []).map(p => `${p.key}:${p.count}`)}`).sort();
  const made = new Set();
  for (; step < 150; step++) {
    const put = [], gone = [], done = [];
    for (let n = pick([1, 1, 2, 4]); n > 0; n--) {
      const what = pick(["note", "note", "note", "drop", "answer", "file"]), path = what === "file" ? `Deal Pipeline/AI/【${pick(names)}】/资料.pdf` : `${pick(["Deal Pipeline", "Dropped Deals"])}/AI/第${pick([1, 2, 3, 4])}份.md`;
      if (what === "answer") { sameNames.choose(pick(keys), pick([undefined, false, "海岬智造", "haijia"])); engine.regroup(); }
      else if (what === "note" || (what === "file" && !made.has(path))) { put.push(w.put(path, { fields: what === "note" ? { project: pick(names) } : {}, mtime: Date.now() + step })); made.add(path); }
      else if (made.delete(path)) { w.drop(path); gone.push(path); }
      done.push(`${what} ${path}`);
    }
    await engine.upsertFiles(put, gone);
    const fresh = new engine.constructor(w.app);
    fresh.ties = sameNames;
    await fresh.buildMetadataIndex(engine.profile);
    assert.deepEqual(state(engine), state(fresh), `step ${step}: ${done.join(", ")}`);
    const paths = engine.getAllCompanies().flatMap(c => [...c.notes, ...c.attachments].map(r => r.path));
    assert.equal(new Set(paths).size, paths.length, "no path is on two cards");
  }
});

test("two ways to shorten one key lead to the nearer card, in any order of the notes", async t => {
  const at = name => `Deal Pipeline/AI/${name}.md`, w = await start(t, { [at("a")]: note("Haijia"), [at("b")]: note("HaijiaCo"), [at("c")]: note("远岸材料"), [at("d")]: note("HaijiaCo Ltd.") });
  await w.change(at("c"), { project: "Haijia Co. Ltd." });
  assert.deepEqual(w.cards(), ["Haijia:1", "HaijiaCo:3"]);
  await w.hub.engine.buildMetadataIndex(w.hub.engine.profile);
  assert.deepEqual(w.cards(), ["Haijia:1", "HaijiaCo:3"]);
});

test("a change while cards are being built waits until they are done", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }), { engine } = w.hub;
  engine.building++;
  await w.hub.setCompanyMemo("海岬智造haijia", "判断", "");
  assert.deepEqual(w.cards(), ["海岬智造:3"]);
  engine.building--;
  await w.change(LATIN_PATH, { project: "海岬智造（Haijia）", date: "2026-12-03" });
  assert.deepEqual(w.cards(), ["海岬智造:2", "海岬智造（Haijia）:1"]);
});

test("the open fold and the keyboard stay in the names after an answer", async t => {
  const w = await sheet(t, { ...PLAIN, ...LATIN, ...CHINESE });
  const box = w.show("海岬智造"), fold = box.querySelector("details"), { document } = w.root.ownerDocument.defaultView;
  fold.open = true;
  fold.dispatchEvent(new (document.defaultView.Event)("toggle"));
  const button = [...fold.querySelectorAll("button")].find(b => /^拆开/.test(b.getAttribute("aria-label")));
  button.focus();
  button.click();
  await settle();
  assert.ok(w.names().querySelector("details").open);
  assert.ok(w.names().contains(document.activeElement), document.activeElement?.outerHTML.slice(0, 120));
});

test("a pin that goes while a batch is being read joins the cards after it, never two at a time", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN, "Deal Pipeline/AI/c.md": note("远岸材料") }, { data: { pinnedCompanies: ["海岬智造haijia"], followUps: {} } }), { engine } = w.hub;
  const twice = () => { const paths = engine.getAllCompanies().flatMap(c => c.notes.map(n => n.path)); return paths.length - new Set(paths).size; };
  let seen = 0;
  engine.on("index-updated", () => { seen += twice(); });
  const files = [w.put("Deal Pipeline/AI/c.md", { fields: { project: "海岬智造（Haijia）" }, mtime: Date.now() })], batch = {
    *[Symbol.iterator]() { yield files[0]; w.hub.settings.pinnedCompanies = []; engine.regroup(); assert.equal(twice(), 0); } };
  await engine.upsertFiles(batch);
  assert.equal(seen, 0);
  assert.deepEqual(w.cards(), ["海岬智造:4"]);
});

test("a memo cleared in the archive joins the card with the draft gone, and minutes keep the spelling a meeting was given to", async t => {
  const w = await sheet(t, { ...PLAIN, ...LATIN }, { data: { companyMemos: { 海岬智造haijia: "判断" }, followUps: {} } }), key = "海岬智造haijia";
  w.view.openCompanyDrawer(key);
  w.view.memoDrafts.set(key, "");
  w.view.memoBases.set(key, "判断");
  await w.view.saveMemo(w.card("海岬智造（Haijia）"), "");
  await settle();
  assert.deepEqual(w.cards(), ["海岬智造:3"]);
  const api = load(["meetingArchive"]), saved = new Map(), startMs = Date.now() - 3 * DAY;
  const app = { vault: { getName: () => "资料库", getFileByPath: path => ({ path }) }, loadLocalStorage: k => saved.get(k) ?? null, saveLocalStorage: (k, v) => { v == null ? saved.delete(k) : saved.set(k, structuredClone(v)); } };
  const plain = { key: "haijia", name: "Haijia", aliases: [], notes: [] }, minutes = { path: "Deal Pipeline/AI/m.md", title: "交流", companyKey: "haijia", docType: "meeting-note", bucket: "pipeline", date: "", mtime: startMs };
  const engine = { getCompany: k => k.startsWith("haijia") ? plain : undefined, getNote: path => path === minutes.path ? minutes : undefined, getAllNotes: () => [minutes], getAllCompanies: () => [plain], cardKey: () => "haijia" };
  const event = { id: "one", dateStr: new Date(startMs).toLocaleDateString("sv"), summary: "交流", startMs, endMs: startMs + 1800000, isPast: true, matchedCompany: plain, isWorkMeeting: true }, archive = new api.MeetingArchive(app);
  archive.apply([event], engine);
  archive.assign(event, "haijiainc", "once", engine);
  archive.apply([event], engine);
  archive.decide(event, minutes.path, engine);
  assert.equal(archive.records.one.project, "haijiainc");
});

test("an action being written over a note keeps the card of its spelling until the form closes", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }), { hub } = w;
  hub.composing = "海岬智造haijia";
  hub.engine.regroup();
  assert.deepEqual(w.cards(), ["海岬智造:2", "海岬智造（Haijia）:1"]);
  hub.composing = undefined;
  hub.engine.regroup();
  assert.deepEqual(w.cards(), ["海岬智造:3"]);
});

test("a workspace kept under a spelling opens on the card that has its notes", async t => {
  const w = await sheet(t, { ...PLAIN, ...LATIN });
  w.view.restoreProject({ kind: "project", key: "海岬智造haijia", tab: "notes", top: 0, desk: true, note: LATIN_PATH });
  await settle();
  assert.equal(w.view.projectDesk.key, "海岬智造");
  assert.equal(w.view.projectDesk.path, LATIN_PATH);
});

test("a preview made before the cards were joined does not write the note", async t => {
  const notes = { ...PLAIN, ...LATIN };
  notes[LATIN_PATH].body = "---\nproject: 海岬智造（Haijia）\n---\n正文";
  const w = await start(t, notes, { modules: ["noteAssignment"], data: { pinnedCompanies: ["海岬智造haijia"], followUps: {} } }), { engine } = w.hub, file = w.files.get(LATIN_PATH);
  let written = 0;
  w.app.workspace.getLeavesOfType = () => [];
  w.app.vault.process = async (f, run) => { run(w.text.get(f.path)); written++; };
  const plan = await w.api.previewAssignment(w.hub, file, engine.getNote(file.path), w.card("海岬智造"));
  await w.hub.togglePinCompany("海岬智造haijia");
  await assert.rejects(plan.save(true, () => true));
  assert.equal(written, 0);
});

test("two entries of the past for one card are one button under 继续工作", async t => {
  const w = await start(t, { ...PLAIN, ...LATIN }, { ui: true });
  const { recent } = w.hub.work.state;
  recent.unshift({ kind: "project", id: "海岬智造haijia", at: Date.now() }, { kind: "project", id: "海岬智造", at: Date.now() - 1000 });
  const root = await w.open("today");
  assert.equal([...root.querySelectorAll("button")].filter(b => b.getAttribute("title") === "打开档案：海岬智造" || b.getAttribute("aria-label") === "打开档案：海岬智造").length, 1);
});

test("a first note is not offered for the translation of a name that has a card", async t => {
  const w = await desk(t, { ui: true, notes: PLAIN, rows: [["海岬智造（Haijia）交流", 1]] });
  await w.open("today");
  const event = w.hub.calendarData.events.find(e => e.summary.includes("Haijia"));
  assert.equal(event.matchedCompany?.name, "海岬智造");
});

test("a past meeting confirmed for a spelling is in the archive of its card", async () => {
  const api = load(["meetingArchive"]), saved = new Map();
  const app = { vault: { getName: () => "资料库" }, loadLocalStorage: key => saved.get(key) ?? null, saveLocalStorage: (key, value) => { value == null ? saved.delete(key) : saved.set(key, structuredClone(value)); } };
  const plain = { key: "haijia", name: "Haijia", aliases: [] }, spelling = { key: "haijiainc", name: "Haijia Inc.", aliases: [] };
  const engine = cards => ({ getCompany: key => cards[key], getNote: () => undefined, getAllNotes: () => [], getAllCompanies: () => [...new Set(Object.values(cards))], cardKey: key => cards[key]?.key ?? key });
  const startMs = Date.now() - 3 * DAY, archive = new api.MeetingArchive(app), apart = engine({ haijia: plain, haijiainc: spelling });
  const event = { id: "one", dateStr: new Date(startMs).toLocaleDateString("sv"), summary: "交流", startMs, endMs: startMs + 1800000, isPast: true, matchedCompany: null, isWorkMeeting: true };
  archive.apply([event], apart);
  archive.assign(event, "haijiainc", "once", apart);
  archive.apply([event], apart);
  const past = cards => new api.MeetingArchive(app).forProject("haijia", [], engine(cards)).map(e => e.id);
  assert.deepEqual(past({ haijia: plain, haijiainc: spelling }), []);
  assert.deepEqual(past({ haijia: plain, haijiainc: plain }), ["one"]);
});
