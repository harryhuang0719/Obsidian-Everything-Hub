const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { load, storage, TFile, ios } = require("./support.cjs");
const { plugin, settle } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");
const { assistant } = require("./desk.cjs");

const { inboxPending, noBody, InboxQueue, sameTalk, twinLabel } = load(["inboxQueue", "minutesRules"]);
const KEY = "cdh-deal-hub:inbox-dismissed:v1";

test("the queue lists what is waiting, not what a workflow already filed or wrote there", () => {
  for (const path of ["1. Inbox/memo.txt", "1. Inbox/Recording/a.webm", "Recording/Audio/b.m4a", "1. Inbox/Recording/processed/failed/c.webm",
    "1. Inbox/_Processed/2026/Failed/d.m4a", "1. Inbox/processed notes/e.md", "1. Inbox/Outlook/mail.eml", "1. Inbox/processed.md"]) {
    assert.equal(inboxPending(path), true, path);
  }
  for (const path of ["1. Inbox/Recording/processed/a.webm", "1. Inbox/Recording/processed/2026-05-01-北辰/b.webm", "Recording/Audio/_Processed/c.m4a",
    "1. Inbox/PROCESSED/d.txt", "1. Inbox/已处理/e.txt", "1. Inbox/Outlook/Outlook Scan - 2026-12-01.md", "1. Inbox/.hidden", "Active Deals/f.md", "Recording/g.m4a"]) {
    assert.equal(inboxPending(path), false, path);
  }
});

test("only a file without a sentence of its own counts as empty", () => {
  assert.equal(noBody("![[1. Inbox/Recording/a.webm]]\nundefined"), "转写失败，没有正文");
  assert.equal(noBody('---\n   title: "Memo - {当前日期}"\n   type: voice-capture\n   ---\n   \n   # Memo - {当前日期时间}\n   \n   [待处理：录音在 Inbox/audio/ 下]'), "模板没有填写");
  for (const text of ["", "\ufeff\n\n", "---\ntype: note\n---\n", "![[scan.png]]\n\n![](a.png)\n---\n"]) assert.equal(noBody(text), "没有正文", JSON.stringify(text));
  for (const text of ["给林夏回电话", "# 明天带合同", "3", "---\ntype: note\n---\n已转写并归档，见 [[北辰]]", "undefined 是什么意思", "[明天给林夏回电话]",
    "---\n没有闭合的属性，正文在这里", '{"a": 1}', "[[北辰]]"]) assert.equal(noBody(text), "", JSON.stringify(text));
});

function queue(paths, store = storage()) {
  const items = paths.map((path, i) => ({ path, name: path.slice(path.lastIndexOf("/") + 1), size: 10 + i, mtime: 1000 + i, ext: "md", subfolder: "" }));
  const engine = { list: items, getPendingInboxItems() { return this.list; } };
  const texts = new Map();
  const app = { ...store, vault: { getFileByPath: path => new TFile(path), cachedRead: async file => texts.get(file.path) } };
  return { items, engine, store, app, texts, inbox: new InboxQueue(app, engine) };
}
const names = list => list.map(item => item.path);

test("a dismissed file stays out of the queue until it changes, and a batch can be brought back on its own", () => {
  const q = queue(["a", "b", "c"]);
  const first = q.inbox.dismiss([q.items[0]]);
  const second = q.inbox.dismiss([q.items[1], { ...q.items[2], mtime: 1 }]);
  assert.deepEqual(names(q.inbox.pending), ["c"], "a row that changed after it was drawn is not dismissed");
  assert.equal(second.skipped, 1);
  assert.equal(q.inbox.dismissed, 2);
  // The decision is about one version, in this vault, on this device.
  assert.deepEqual(names(new InboxQueue(q.app, q.engine).pending), ["c"]);
  q.engine.list = [{ ...q.items[0], mtime: 5000 }, q.items[1], q.items[2]];
  assert.deepEqual(names(q.inbox.pending), ["a", "c"]);
  assert.equal(q.inbox.restore(first), 0, "it is already back");
  assert.equal(q.inbox.restore(second), 1);
  assert.deepEqual(names(q.inbox.pending), ["a", "b", "c"]);
});

test("a very long inbox can be dismissed whole, and entries of files that have left make room", () => {
  const q = queue(Array.from({ length: 2300 }, (_, i) => `f-${i}`));
  assert.equal(q.inbox.dismiss(q.items).items.length, 2300);
  assert.deepEqual(names(q.inbox.pending), []);
  assert.deepEqual(names(new InboxQueue(q.app, q.engine).pending), []);
  // Most of them are filed, and new ones arrive.
  const fresh = queue(["n-1", "n-2"]).items;
  q.engine.list = [...q.items.slice(2000), ...fresh];
  assert.deepEqual(names(q.inbox.pending), ["n-1", "n-2"]);
  q.inbox.dismiss(fresh);
  assert.deepEqual(names(q.inbox.pending), []);
  assert.equal(Object.keys(q.store.loadLocalStorage("cdh-deal-hub:inbox-dismissed:v1")).length, 302);
});

test("restoring everything, moving a dismissed file and a full store", () => {
  const q = queue(["a", "b"]);
  q.inbox.dismiss(q.items);
  q.inbox.movePath("a", "sub/a");
  q.engine.list = [{ ...q.items[0], path: "sub/a" }, q.items[1]];
  assert.deepEqual(names(q.inbox.pending), []);
  assert.equal(q.inbox.restoreAll(), 2);
  assert.deepEqual(names(q.inbox.pending), ["sub/a", "b"]);
  q.store.limit = 5;
  assert.throws(() => q.inbox.dismiss(q.engine.list), /存储空间/);
  assert.deepEqual(names(q.inbox.pending), ["sub/a", "b"]);
});

test("only small text files are read to find the empty ones", async () => {
  const q = queue(["empty.md", "memo.txt", "large.md", "clip.webm", "broken.md"]);
  q.items[1].ext = "txt"; q.items[2].size = 90_000; q.items[3].ext = "webm";
  const read = [];
  q.app.vault.cachedRead = async file => {
    read.push(file.path);
    if (file.path === "broken.md") throw new Error("not downloaded");
    return file.path === "empty.md" ? "undefined" : "带合同";
  };
  const empty = await q.inbox.empties();
  assert.deepEqual(q.items.map(empty), q.items.map(({ path }) => path === "empty.md" ? "转写失败，没有正文" : undefined));
  assert.equal(empty({ ...q.items.find(({ path }) => path === "empty.md"), mtime: 7 }), undefined, "it has been written to since");
  assert.deepEqual(read, ["empty.md", "memo.txt", "broken.md"]);
});

/** Adds filed notes with properties, written after the files came in unless they say otherwise. A link leads where the host would lead it:
 * to the full path, or to the file of that name nearest to the note. */
function withNotes(q, notes, others = []) {
  const all = [...q.items.map(item => item.path), ...others, ...Object.keys(notes)];
  q.engine.getAllNotes = () => Object.entries(notes).map(([path, { stageNote = "", mtime = 9000 }]) => ({ path, mtime, title: path.slice(path.lastIndexOf("/") + 1, -3), stageNote, isIndexOrUtility: path.endsWith("索引.md") }));
  q.app.metadataCache = { getCache: path => notes[path].fields === null ? null : { frontmatter: notes[path].fields, frontmatterLinks: notes[path].links },
    getFirstLinkpathDest: (link, from) => {
      const near = path => path.slice(0, path.lastIndexOf("/")) === from.slice(0, from.lastIndexOf("/"));
      const [hit] = all.filter(path => [path, path.replace(/\.md$/, "")].some(p => p === link || p.endsWith(`/${link}`))).sort((a, b) => near(b) - near(a));
      return hit ? { path: hit } : null;
    } };
  return Object.fromEntries(q.inbox.filed());
}

test("a waiting file counts as filed when a filed note names it as its source, by its full path or a link", () => {
  const files = ["1. Inbox/Recording/a.webm", "1. Inbox/b.pdf", "1. Inbox/c.m4a", "1. Inbox/Transcripts/d.md", "1. Inbox/e.docx", "1. Inbox/f.wav", "1. Inbox/h.pdf"];
  assert.deepEqual(withNotes(queue(files), {
    "Active Deals/北辰/1.md": { fields: { source: "1. Inbox/Recording/a.webm" } },
    "Active Deals/北辰/2.md": { fields: { sources: ["现场记录", "1. Inbox/b.pdf"] } },
    "Active Deals/北辰/3.md": { fields: { source_file: "会议录音：1. Inbox/c.m4a（二十分钟）" } },
    "Active Deals/北辰/4.md": { fields: { source: "[[d|转写]]" }, links: [{ key: "source", link: "d#要点", original: "[[d|转写]]" }] },
    "Active Deals/北辰/5.md": { fields: { 原件: "[[1. Inbox/e.docx]]" }, links: [{ key: "原件", link: "1. Inbox/e.docx" }], mtime: 1004 }, // written in the same moment
    "Active Deals/北辰/6.md": { fields: { recording: ["`1. Inbox/f.wav`、现场照片"] } },
    "Active Deals/北辰/7.md": { fields: { source: "1. Inbox/h.pdf" } }, // the full path is clear even with a file of that name next to the note
  }, ["Active Deals/北辰/h.pdf"]), Object.fromEntries(files.map((path, i) => [path, `《${i + 1}》已注明来源`])));
});

test("other mentions, unfiled notes and files of a similar or the same name are no evidence", () => {
  const files = ["1. Inbox/a.webm", "1. Inbox/b.md"];
  assert.deepEqual(withNotes(queue(files), {
    "Active Deals/1.md": { fields: { related: "1. Inbox/a.webm", title: "a.webm", tags: ["a.webm"] }, links: [{ key: "related", link: "1. Inbox/a.webm" }] },
    "Active Deals/2.md": { fields: { source: "beta.webm", related: "[[1. Inbox/a.webm]]" }, links: [{ key: "related", link: "1. Inbox/a.webm" }] },
    "Active Deals/北辰/3.md": { fields: { source: "a.webm" } }, // there is one next to it
    "1. Inbox/Transcripts/4.md": { fields: { source: "1. Inbox/a.webm" } },
    "Recording/5.md": { fields: { source: "1. Inbox/a.webm" } },
    "Active Deals/索引.md": { fields: { source: "1. Inbox/a.webm" } },
    "Active Deals/6.md": { fields: { source: "1. Inbox/a.webm" }, stageNote: "intake-pending" },
    "Active Deals/7.md": { fields: { source: null, sources: 3, source_file: { path: 4 }, audio: [null, 5, ["b"]] } },
    "Active Deals/8.md": { fields: null }, "Active Deals/9.md": {},
  }, ["Active Deals/北辰/a.webm"]), {});
});

test("another file, a name alone, the team's vault and an older note are no evidence", () => {
  const files = ["1. Inbox/BP.pdf", "1. Inbox/访谈.md", "1. Inbox/合同.doc", "1. Inbox/12月/新录音.m4a"];
  const sources = ["1. Inbox/海若机器人BP.pdf", "1. Inbox/2026-12-20 访谈.md", "1. Inbox/北辰光电-访谈.md", "1. Inbox/合同.docx", "1. Inbox/访谈.md.pdf", "1. Inbox/访谈.md_旧",
    "1. Inbox/11月/新录音.m4a", "新录音.m4a", "会议录音 BP.pdf", "11. Inbox/BP.pdf", "CDH Team/1. Inbox/BP.pdf", "极昼资料/1. Inbox/BP.pdf"];
  const notes = Object.fromEntries(sources.map((source, i) => [`Active Deals/北辰/${i}.md`, { fields: { source } }]));
  notes["CDH Team/01-在手项目/青禾/纪要.md"] = { fields: { source: "1. Inbox/BP.pdf" } }; // a mirrored note means the file in the team's own inbox
  notes["Active Deals/北辰/去年.md"] = { fields: { source: "1. Inbox/BP.pdf", sources: "[[BP.pdf]]" }, links: [{ key: "sources", link: "BP.pdf" }], mtime: 999 }; // the path is in use again
  assert.deepEqual(withNotes(queue(files), notes), {});
});

test("with an empty inbox no note is looked at", () => {
  const q = queue([]);
  q.engine.getAllNotes = () => assert.fail("there is nothing to look for");
  assert.equal(q.inbox.filed().size, 0);
  assert.equal(q.inbox.twins().size, 0);
});

const talk = (basename, company = "", extra) => ({ path: `Active Deals/${basename}.md`, basename, title: basename, company, companyKey: company, docType: "meeting", date: "2026-12-10", hasExplicitDate: true,
  mtime: 9000, stageNote: "", isIndexOrUtility: false, ...extra });
const found = (name, notes, day = "2026-12-10", common) => sameTalk(name, day, notes, common).map(n => n.basename);

test("a file and a note of one day are about the same talk when the name of the file holds whom the note is about", () => {
  for (const [name, title, company] of [["青黛科技-远山资本会议纪要", "【青黛科技】- 20261210 - 会议纪要", "青黛科技"], ["AI要点-海若投后会议纪要", "【海若机器人】- 20261210 - 投后会议", "海若机器人"],
    ["Hairuo-20261210-CEO林夏", "【Hairuo】- 20261210 - 林总", "Hairuo"], ["第一远山——墨川石油分享会会议纪要", "墨川石油 - 第一远山分享会纪要", ""], ["沧澜-林夏之", "【云岫】- 林夏之访谈", "云岫"],
    ["墨川药业（Mochuan）交流", "墨川药业 Mochuan", "墨川药业（Mochuan）"], ["时代玻璃交流纪要", "管理层访谈", "时代玻璃（Shidai）"]]) assert.deepEqual(found(name, [talk(title, company)]), [title], name);
  // The date in the name is the day of the talk. The property can be the day it was filed.
  const late = talk("【青黛科技】- 20261210 - 访谈", "青黛科技", { date: "2026-12-11" });
  assert.deepEqual(found("青黛科技访谈", [late]), [late.basename]);
  assert.deepEqual(found("青黛科技访谈", [late], "2026-12-11"), [late.basename]);
});

test("another day, another company, a shared field or the reader's own firm say nothing about a file", () => {
  const minutes = talk("【青黛科技】- 会议纪要", "青黛科技");
  for (const day of ["2026-12-09", ""]) assert.deepEqual(found("青黛科技会议纪要", [minutes], day), []);
  assert.deepEqual(found("会议纪要", [minutes]), []);
  assert.deepEqual(found("2026-12-10T02-43-17-472Z", [minutes]), []);
  assert.deepEqual(found("海若机器人会议纪要", [minutes]), []);
  assert.deepEqual(found("机器人周报", [talk("海若机器人交流", "海若机器人"), talk("行业交流", "机器人")]), []);
  assert.deepEqual(found("云岫-远山资本会议纪要", [talk("远山资本内部会议", "远山资本")], undefined, name => name.startsWith("远山")), []);
  assert.deepEqual(found("supermanager 访谈", [talk("Manager 访谈", "Manager"), talk("QX 访谈", "QX")]), []);
  assert.deepEqual(found("QX 访谈", [talk("QX 访谈", "QX")]), [], "two letters are in too many names");
  assert.deepEqual(found("青黛科技会议纪要", [talk("访谈", "青")]), []);
  for (const extra of [{ docType: "bp" }, { docType: "email" }, { docType: "research" }, { hasExplicitDate: false, date: "" }, { stageNote: "intake-pending" }, { isIndexOrUtility: true }, { path: "1. Inbox/青黛科技.md" }])
    assert.deepEqual(found("青黛科技会议纪要", [talk("【青黛科技】- 会议纪要", "青黛科技", extra)]), [], JSON.stringify(extra));
  assert.deepEqual(found("青黛科技访谈", [talk("【青黛科技】- 访谈提纲", "青黛科技")]), [], "a preparation is no record");
});

test("only minutes count, and those about the company come before those that share a name", () => {
  const minutes = talk("【青黛科技】- 管理层访谈", "青黛科技"), todo = talk("待办", "青黛科技", { docType: "other" }), memo = talk("投资备忘录", "青黛科技", { docType: "portfolio" });
  assert.deepEqual(found("AI要点-青黛科技会议纪要", [todo, memo, minutes]), [minutes.basename]);
  assert.deepEqual(found("AI要点-青黛科技会议纪要", [todo, memo]), []);
  assert.deepEqual(found("AI要点-青黛科技会议纪要", [talk("青黛科技路演", "青黛科技", { docType: "sourcing" })]), ["青黛科技路演"], "a title can say it too");
  const other = talk("访谈-林夏之", "青黛科技"), right = talk("墨川药业管理层访谈", "墨川药业");
  assert.deepEqual(found("林夏之-墨川药业会议", [other, right]), [right.basename]);
  assert.deepEqual(found("林夏之-墨川药业会议", [other]), [other.basename]);
});

test("material from the day of a meeting is no second record of it", () => {
  const record = ["青黛科技访谈.md", "青黛科技.txt", "青黛科技.M4A", "青黛科技 0.webm", "AI要点-青黛科技.docx", "青黛科技会议纪要.pdf", "青黛科技录音转写.doc"];
  const material = ["青黛科技BP.pdf", "青黛科技融资计划书.pptx", "青黛科技会议纪要.pptx", "青黛科技财务模型.xlsx", "青黛科技投资协议.docx", "青黛科技访谈.jpg", "青黛科技交流材料.pdf", "青黛科技会议议程.docx", "青黛科技会议邀请.pdf", "青黛科技会议通知.pdf"];
  const q = queue([...record, ...material].map(name => `1. Inbox/${name}`)), at = new Date(2026, 11, 10, 9).getTime();
  for (const item of q.items) Object.assign(item, { mtime: at, ext: item.name.split(".").pop().toLowerCase() });
  q.engine.getAllNotes = () => [talk("【青黛科技】- 管理层访谈", "青黛科技")];
  q.app.metadataCache = { getCache: () => null };
  assert.deepEqual([...q.inbox.twins().keys()], record.map(name => `1. Inbox/${name}`));
});

test("the same note in the team's mirror is one note, and the reader's own copy comes first", () => {
  const own = talk("【青黛科技】- 会议纪要", "青黛科技"), other = talk("【青黛科技】- 管理层访谈", "青黛科技");
  assert.deepEqual(sameTalk("青黛科技会议纪要", "2026-12-10", [{ ...own, path: `CDH Team/${own.path}` }, other, own]).map(n => n.path), [own.path, other.path]);
});

test("the day of a file is in its name, else in its date property, else the day it was saved", () => {
  const files = ["1. Inbox/青黛科技-20261210-访谈.md", "1. Inbox/青黛科技访谈.md", "1. Inbox/AI要点-青黛科技.docx", "1. Inbox/青黛科技 2026-12-08.docx", "1. Inbox/录音.m4a"], q = queue(files);
  const at = new Date(2026, 11, 10, 9).getTime();
  q.items.forEach(item => { item.mtime = item.ext === "md" && item.path === files[1] ? new Date(2026, 11, 20).getTime() : at; item.ext = item.path.split(".").pop(); });
  q.engine.getAllNotes = () => [talk("【青黛科技】- 会议纪要", "青黛科技"), talk("【青黛科技】- 二次访谈", "青黛科技", { date: "2026-12-20" })];
  q.app.metadataCache = { getCache: path => path === files[1] ? { frontmatter: { date: "2026-12-10" } } : null };
  assert.deepEqual([...q.inbox.twins()].map(([path, { day, notes }]) => [path, day, notes.map(n => n.basename)]), files.slice(0, 3).map(path => [path, "2026-12-10", ["【青黛科技】- 会议纪要"]]));
  const title = notes => twinLabel({ day: `${new Date().getFullYear()}-03-05`, notes });
  assert.deepEqual([title([talk("甲")]), title([talk("甲"), talk("乙")]), twinLabel({ day: "2019-03-05", notes: [talk("甲")] })], ["03-05 已有《甲》", "03-05 已有《甲》等 2 篇", "2019-03-05 已有《甲》"]);
});

test("what went to the assistant is remembered for that version, and only what is still as shown can go", () => {
  const q = queue(["a", "b", "c"]), [a, b, c] = q.items;
  assert.deepEqual(names(q.inbox.current([a, { ...b, mtime: 1 }, { ...c, size: 1 }, { path: "gone", mtime: 1, size: 1 }])), ["a"]);
  const [today, yesterday] = [0, 1].map(days => { const at = new Date(); at.setDate(at.getDate() - days); at.setHours(9, 5, 0, 0); return at; });
  q.inbox.hand([a], today.getTime());
  q.inbox.hand([b], yesterday.getTime());
  const day = [yesterday.getMonth() + 1, yesterday.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  assert.deepEqual([q.inbox.handed(a), q.inbox.handed(b), q.inbox.handed(c), q.inbox.handed({ ...a, mtime: 7 })], ["09:05 已交给助手", `${day} 09:05 已交给助手`, "", ""]);
  assert.deepEqual(names(q.inbox.pending), ["a", "b", "c"], "it is still waiting until it has been filed");
});

test("the plugin keeps a dismissed file out of the queue when it is moved inside the inbox", async t => {
  const w = await plugin({ notes: { "1. Inbox/memo.txt": {}, "1. Inbox/Recording/processed/old.webm": {}, "1. Inbox/next.txt": {} } });
  t.after(w.close);
  assert.deepEqual(names(w.hub.inbox.pending).sort(), ["1. Inbox/memo.txt", "1. Inbox/next.txt"]);
  w.hub.inbox.dismiss(w.hub.inbox.pending.filter(item => item.name === "memo.txt"));
  assert.ok(w.store.values.has(KEY));
  const { stat } = w.drop("1. Inbox/memo.txt");
  const moved = w.put("1. Inbox/sub/memo.txt", { mtime: stat.mtime, size: stat.size });
  w.emit("rename", moved, "1. Inbox/memo.txt");
  await settle();
  assert.deepEqual(names(w.hub.inbox.pending), ["1. Inbox/next.txt"]);
  assert.equal(w.hub.inbox.dismissed, 1);
});

test("the archive page hides one file at a time, says how many are hidden and brings them back", async t => {
  const w = await plugin({ ui: true, notes: { "1. Inbox/memo.txt": {}, "1. Inbox/next.txt": {}, "1. Inbox/Recording/processed/old.webm": {} } });
  t.after(w.close);
  const root = await w.open("archive"), box = () => root.querySelector(".cdh-archive-left .cdh-focus-box");
  assert.match(text(box()), /待归档 · 2/);
  assert.equal(button(box(), "恢复"), undefined);
  const row = [...box().querySelectorAll(".cdh-focus-row")].find(el => text(el).includes("memo.txt"));
  button(row, "不再提示").click();
  assert.match(text(box()), /待归档 · 1/);
  assert.equal(text(box()).includes("memo.txt"), false);
  assert.match(text(box()), /已收起 1 件/);
  button(box(), "恢复").click();
  assert.match(text(box()), /待归档 · 2/);
  assert.equal(button(box(), "恢复"), undefined);
});

async function archive(t, notes, options) {
  const w = await plugin({ ui: true, notes, ...options });
  t.after(w.close);
  w.root = await w.open("archive");
  w.box = () => w.root.querySelector(".cdh-archive-left .cdh-focus-box");
  w.rows = () => [...w.box().querySelectorAll(".cdh-focus-row")];
  w.row = name => w.rows().find(el => text(el).includes(name));
  w.all = () => [...w.box().querySelectorAll(".cdh-inbox-handover")].find(el => !el.hidden);
  w.filter = value => { const input = w.box().querySelector("input[type=search]"); input.value = value; input.dispatchEvent(new w.screen.window.Event("input")); };
  return w;
}
const memos = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`1. Inbox/memo-${String(i).padStart(2, "0")}.txt`, { mtime: 1e12 - i * 1000 }]));

test("the archive page gives everything it lists to the assistant as one task, without what has been filed already", async t => {
  const w = await archive(t, { ...memos(3), "1. Inbox/速记.txt": {}, "Recording/Audio/a.webm": {}, "Active Deals/北辰/纪要.md": { fields: { project: "北辰", source: "Recording/Audio/a.webm" } } });
  const panel = assistant(w);
  assert.equal(text(w.all()), "交给助手 4 件");
  assert.match(text(w.row("a.webm")), /《纪要》已注明来源/);
  w.filter("memo-01");
  assert.equal(w.all(), undefined, "one file has a button of its own");
  w.filter("memo");
  assert.equal(text(w.all()), "交给助手 3 件", "a search picks the ones to hand over");
  w.all().click();
  await settle();
  assert.match(panel.box.value, /^请把收件箱里的这 3 件资料/);
  assert.deepEqual(panel.box.value.match(/memo-\d\d/g), ["memo-00", "memo-01", "memo-02"]);
  assert.doesNotMatch(panel.box.value, /a\.webm/);
  assert.match(text(w.row("memo-02")), /\d\d:\d\d 已交给助手/);
  assert.match(text(w.box()), /待归档 · 3 \/ 5/, "they wait until they have been filed");
  assert.equal(w.all(), undefined, "nothing goes out twice by accident");
  w.emit("create", w.put("1. Inbox/新的.txt", { mtime: Date.now() }));
  await settle();
  await settle();
  w.filter("");
  assert.equal(text(w.all()), "交给助手 2 件", "only what is new");
});

test("the archive page says which files have a note already and which failed, and the task names that note", async t => {
  const at = Date.now() - 20 * 86400_000, date = new Date(at - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10), NOTE = "Active Deals/北辰光电/【北辰光电】- 管理层访谈.md";
  const FILE = `1. Inbox/${date} AI要点-北辰光电会议纪要.docx`; // saved again a week later
  const w = await archive(t, { [FILE]: { mtime: at + 7 * 86400_000 }, "1. Inbox/Recording/processed/failed/录音-9.webm": { mtime: at },
    [NOTE]: { fields: { project: "北辰光电", type: "meeting", date }, mtime: at + 1000 } }), panel = assistant(w), { row } = w;
  assert.match(text(row("AI要点")), new RegExp(`${date.slice(5)} 已有《【北辰光电】- 管理层访谈》`));
  assert.match(text(row("录音-9")), /自动处理失败/);
  assert.doesNotMatch(text(row("录音-9")), /processed/);
  button(row("AI要点"), "归档").click();
  await settle();
  assert.ok(panel.box.value.includes(`- \`${FILE}\`（${date}，同一天已有 \`${NOTE}\`）\n`), panel.box.value);
});

test("one row goes to the assistant that is chosen on the page", async t => {
  const w = await archive(t, memos(2)), panel = assistant(w, "", "codex-panel");
  w.root.querySelector(".cdh-inline-intake-card select").value = "codex";
  button(w.row("memo-01"), "归档").click();
  await settle();
  assert.match(panel.box.value, /^请把收件箱里的这件资料[^]*memo-01/);
  assert.match(text(w.row("memo-01")), /已交给助手/);
  assert.doesNotMatch(text(w.row("memo-00")), /已交给助手/);
});

test("a phone has no assistant to hand files to", async t => {
  const w = await archive(t, memos(3), { platform: ios });
  button(w.root, "待整理").click();
  assert.equal(w.rows().length, 3);
  assert.equal(w.all(), undefined);
});

test("a button that is not offered is not on the screen either", async t => {
  const shown = w => {
    const style = w.screen.document.head.createEl("style");
    style.textContent = readFileSync("styles.css", "utf8");
    return w.screen.window.getComputedStyle(w.box().querySelector(".cdh-inbox-handover")).display !== "none";
  };
  assert.equal(shown(await archive(t, memos(2))), true);
  assert.equal(shown(await archive(t, memos(1))), false);
  const phone = await archive(t, memos(2), { platform: ios });
  button(phone.root, "待整理").click();
  assert.equal(shown(phone), false);
});

test("the queue stays on its page while files are dealt with, and starts over for a new search or visit", async t => {
  const w = await archive(t, memos(40)), page = () => w.box().querySelector(".cdh-page-number")?.value;
  button(w.box(), "下一页").click();
  assert.equal(page(), "2");
  assert.ok(w.row("memo-15"));
  button(w.row("memo-15"), "不再提示").click();
  assert.equal(page(), "2");
  assert.ok(w.row("memo-16") && !w.row("memo-14"));
  w.filter("memo");
  assert.equal(page(), "1");
  button(w.box(), "下一页").click();
  w.view.switchTab("today");
  w.view.switchTab("archive");
  assert.equal(page(), "1");
});

test("what is saved and given to the assistant in one go is marked like the rest", async t => {
  const w = await archive(t, memos(1)), panel = assistant(w), form = w.root.querySelector(".cdh-inline-intake-card");
  form.querySelector("textarea").value = "对方下周寄样品。";
  button(form, "保存并交给 Claudian").click();
  await settle(); // the file is written and the task is in the box
  await settle(); // the index has the file and the page shows it
  assert.match(panel.box.value, /待归档\.md/);
  assert.match(text(w.row("待归档.md")), /\d\d:\d\d 已交给助手/);
  assert.doesNotMatch(text(w.row("memo-00")), /已交给助手/);
  form.querySelector("textarea").value = "第二条。";
  const clock = () => new Date().toTimeString().slice(0, 5).replace(":", ""), times = [clock()];
  button(form, "仅存 Inbox").click();
  await settle();
  times.push(clock());
  await settle();
  assert.equal(w.rows().length, 3);
  assert.equal(w.rows().filter(row => /已交给助手/.test(text(row))).length, 1, "kept for later is not handed over");
  assert.ok(times.some(time => w.rows().some(row => text(row).includes(`会议速记_${time}_待归档`))), "a note may name this path as its source, so the next memo of the day needs another one");
});

test("with only the Codex panel installed the page starts with it", async t => {
  const w = await plugin({ ui: true, notes: memos(1) });
  t.after(w.close);
  w.app.plugins.enabledPlugins.add("codex-panel");
  const root = await w.open("archive"), panel = assistant(w, "", "codex-panel");
  button(root.querySelector(".cdh-archive-left .cdh-focus-box"), "归档").click();
  await settle();
  assert.match(panel.box.value, /memo-00/);
});
