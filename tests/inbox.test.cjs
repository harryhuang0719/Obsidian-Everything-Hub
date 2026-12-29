const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, TFile } = require("./support.cjs");
const { plugin, settle } = require("./plugin.cjs");
const { text, button } = require("./dom.cjs");

const { inboxPending, noBody, InboxQueue } = load(["inboxQueue"]);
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
  const items = paths.map((path, i) => ({ path, name: path, size: 10 + i, mtime: 1000 + i, ext: "md", subfolder: "" }));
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
  assert.deepEqual([...await q.inbox.empties()], [["empty.md", "转写失败，没有正文"]]);
  assert.deepEqual(read, ["empty.md", "memo.txt", "broken.md"]);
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
