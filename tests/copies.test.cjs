// A filed note can also be put into another vault on this computer: only when the reader ticks it, and for one task.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { load, device, storage, ios } = require("./support.cjs");
const { plugin, settle, wait } = require("./plugin.cjs");
const { desk, assistant } = require("./desk.cjs");
const { text, button } = require("./dom.cjs");

const PLACE = "cdh-deal-hub:place:v1", OWN = "aaaa000000000001", OTHER = "bbbb000000000002";
const TEAM = { name: "远山团队", path: "/库/远山团队", team: true, root: "10-林夏" }, HOME = { name: "林夏资料", path: "/库/林夏资料", team: false, root: "" };
const place = (shelf, id, value) => shelf.values.set(`${id}-${PLACE}`, typeof value === "string" ? value : JSON.stringify(value));
const kept = (shelf, id) => JSON.parse(shelf.values.get(`${id}-${PLACE}`) ?? "null");
/** A computer on which other vaults have already said where they are. */
const computer = (...others) => { const shelf = device(); others.forEach((value, i) => place(shelf, `cccc00000000000${i}`, value)); return shelf; };

/** The folders that this computer still has. */
const disk = (...paths) => ({ fs: { existsSync: path => paths.includes(path) } });
const natives = disk(TEAM.path, HOME.path);

const waiting = [{ path: "1. Inbox/访谈.md", date: "2026-12-20" }];
const personal = { owner: "林夏", ownerRoot: "", name: "林夏资料", team: false }, team = { owner: "林夏", ownerRoot: "10-林夏", name: "远山团队", team: true };
const { buildInboxPrompt, buildArchivalPrompt } = load(["claudianBridge"]);
const upload = more => buildArchivalPrompt({ savedPaths: ["1. Inbox/访谈.md"], date: "2026-12-20", extraInstruction: "核对金额", ...more });

test("nothing is said about another vault unless one was chosen", () => {
  for (const copies of [undefined, []]) for (const task of [buildInboxPrompt({ profile: personal, mode: "general", files: waiting, copies }), upload({ profile: team, mode: "cdh", copies })]) assert.doesNotMatch(task, /也放一份|共享库/);
});

test("a copy for a shared vault goes into the reader's own folder, and only for work on investments", () => {
  for (const task of [buildInboxPrompt({ profile: personal, mode: "general", files: waiting, copies: [TEAM] }), upload({ profile: personal, mode: "general", copies: [TEAM] })]) {
    const part = task.slice(task.indexOf("【「远山团队」也放一份】"));
    assert.match(part, /^【「远山团队」也放一份】\n- 在本库归档完成后，把这次新建的归档笔记在 `\/库\/远山团队` 里再放一份，文件名和 `date` 不变/);
    assert.match(part, /共享库，同事看得到，只在 `10-林夏\/` 里查找和写入/);
    assert.match(part, /补进本库已有笔记的，那篇不放/, "an older note may be private on purpose");
    for (const [here, there] of [["Active Deals", "01-在手项目"], ["Deal Pipeline", "02-项目储备"], ["Industry Research", "03-行业研究"], ["Internal", "04-内部事务"], ["Portfolio", "05-投后管理"], ["LP Relations", "06-LP关系"], ["Dropped Deals", "07-已放弃项目"]])
      assert.equal(part.split(`\`${here}/\` → \`10-林夏/${there}/\``).length, 2, here);
    assert.match(part, /归入其他目录的笔记（个人事务等）不放/);
    assert.match(part, /只新增.*不要改动、移动或删除.*`索引\.md` 也不更新/);
    assert.match(part, /已有同名文件或同一场会的笔记.*不再放/);
    assert.match(part, /引用的 PDF 和图片一起放，只限收件箱和上面这些目录里的；放过去的，属性和链接都写那边的路径/);
    assert.match(part, /指向上面这些目录以外的，连笔记名一起去掉/);
    assert.match(part, /录音和其他没有一起放的原件留在本库.*写成 `林夏资料\/` 加原来的完整路径，只写文字，不做链接/);
    assert.match(part, /写不进去.*停在这一步.*不要改权限/);
    assert.match(part, /列出两个库里的路径/);
  }
});

test("a copy for the reader's own vault goes the other way, and looks into the mirrored folder too", () => {
  const task = buildInboxPrompt({ profile: team, mode: "cdh", files: waiting, copies: [HOME] });
  assert.match(task, /把这次新建的归档笔记在 `\/库\/林夏资料` 里再放一份，文件名和 `date` 不变。\n/);
  assert.match(task, /`10-林夏\/01-在手项目\/` → `Active Deals\/`/);
  assert.match(task, /同一场会的笔记（包括 `CDH Team\/` 镜像里的）/);
  assert.doesNotMatch(task, /共享库，同事看得到|连笔记名一起去掉/);
});

test("vaults of the same kind use the same folders, and what the reader asked for stays last", () => {
  const task = upload({ profile: personal, mode: "general", copies: [{ ...HOME, name: "旧资料", path: "/库/旧资料" }] });
  assert.match(task, /放进和本库相同的目录/);
  assert.doesNotMatch(task, /→/);
  assert.match(task, /核对金额$/);
  const shared = upload({ profile: team, mode: "cdh", copies: [{ ...TEAM, name: "极昼团队", path: "/库/极昼团队", root: "30-林夏" }] });
  assert.match(shared, /对应目录：`10-林夏\/` → `30-林夏\/`，下级目录相同。归入其他目录/);
});

test("a vault says where it is, a shared one only with a folder that its reader has confirmed", async t => {
  const shelf = device(), roots = ["10-林夏", "20-远山"];
  const start = async (id, options) => { const w = await plugin({ on: { id, device: shelf }, ...options }); t.after(w.close); return w; };
  await start(OWN, { name: "林夏资料", base: "/库/林夏资料" });
  const said = id => { const { at, ...rest } = kept(shelf, id); assert.ok(Math.abs(Date.now() - at) < 60_000); return rest; };
  assert.deepEqual(said(OWN), HOME);
  await start(OTHER, { name: "远山团队", base: "/库/远山团队", roots });
  assert.equal(kept(shelf, OTHER).root, "", "a guess could be a colleague's folder");
  const w = await start(OTHER, { name: "远山团队", base: "/库/远山团队", roots, stored: { "cdh-deal-hub:my-folder": "远山" } });
  assert.equal(said(OTHER).root, "20-远山");
  w.hub.profile.selectOwner("林夏");
  assert.deepEqual(said(OTHER), TEAM, "a wrong choice is put right at once");
  await start("dddd000000000004", { name: "手机", base: "/库/手机", platform: ios, ui: true });
  assert.equal(kept(shelf, "dddd000000000004"), null);
});

test("only other vaults that can take a note are offered", () => {
  const shelf = computer(TEAM, { ...TEAM, name: "没选目录", path: "/库/没选目录", root: "" }, "{", { name: "", path: "/x", team: false }, { ...HOME, path: "/库/这里" }, HOME, "null");
  place(shelf, OWN, { ...HOME, name: "自己", path: "/库/这里" });
  const app = base => ({ ...storage({}, { id: OWN, values: shelf.values }), vault: { adapter: { getBasePath: () => base } } });
  const all = (platform, there = disk(TEAM.path, HOME.path, "/x", "/库/没选目录", "/库/这里")) => load(["otherVaults"], { platform, natives: there, globals: { localStorage: shelf.localStorage } }).otherVaults(app("/库/这里"));
  const names = (...args) => all(...args).map(v => v.name).sort();
  assert.deepEqual(names(), ["林夏资料", "远山团队"].sort());
  assert.deepEqual(names(ios), []);
  assert.deepEqual(names(undefined, natives), ["林夏资料", "远山团队"].sort());
  assert.deepEqual(names(undefined, disk(HOME.path)), ["林夏资料"], "a vault that was moved or deleted");
  // A vault that was added to the host again has a new id, and its old entry stays.
  place(shelf, "0000000000000001", { ...TEAM, root: "30-林夏", at: 9 });
  place(shelf, "eeee000000000001", { ...TEAM, root: "20-远山", at: 5 });
  assert.deepEqual(all().filter(v => v.team).map(v => v.root), ["30-林夏"]);
  place(shelf, "0000000000000002", { ...TEAM, root: "", at: 10 });
  assert.deepEqual(names(), ["林夏资料"], "the latest entry says that the folder is not confirmed");
});

const memos = { "1. Inbox/a.txt": { mtime: 3e12 }, "1. Inbox/b.txt": { mtime: 2e12 }, "1. Inbox/c.txt": { mtime: 1e12 } };
async function archive(t, shelf, options) {
  const w = await plugin({ ui: true, name: "林夏资料", base: HOME.path, notes: memos, natives, on: { id: OWN, device: shelf }, ...options });
  t.after(w.close);
  w.root = await w.open("archive");
  w.queue = () => w.root.querySelector(".cdh-archive-left .cdh-focus-box");
  w.filter = value => { const input = w.queue().querySelector("input[type=search]"); input.value = value; input.dispatchEvent(new w.screen.window.Event("input")); };
  w.also = (host = w.queue()) => host.querySelector(".cdh-also input");
  return w;
}

test("on the archive page the tick counts for the next task only", async t => {
  const w = await archive(t, computer(TEAM)), panel = assistant(w);
  assert.equal(w.also().checked, false);
  assert.match(text(w.queue().querySelector(".cdh-also")), /归档后「远山团队」也放一份.*10-林夏\/，同事可见/);
  const give = async (name = "归档") => { panel.box.value = ""; button(w.queue(), name).click(); await wait(120); return panel.box.value; };
  assert.doesNotMatch(await give(), /也放一份/);
  w.also().click();
  const before = w.also();
  w.queue().querySelector(".cdh-inbox-hide").click();
  await settle();
  assert.notEqual(w.also(), before, "the list was drawn again");
  assert.equal(w.also().checked, true);
  assert.match(await give(), /【「远山团队」也放一份】/);
  assert.equal(w.also().checked, false);
  assert.doesNotMatch(await give(), /也放一份/);
  w.filter("b.txt");
  await give();
  assert.ok(w.also(), "a file that was handed over can go again, so the offer stays");
  w.filter("没有这个文件");
  assert.equal(w.also(), null);
});

test("of several vaults only the ticked one gets a copy", async t => {
  const w = await archive(t, computer(HOME, TEAM), { base: "/库/旧资料", name: "旧资料" }), panel = assistant(w), rows = [...w.queue().querySelectorAll(".cdh-also label")];
  assert.deepEqual(rows.map(row => /同事可见/.test(text(row))), [false, true]);
  rows[0].querySelector("input").click();
  button(w.queue(), "归档").click();
  await wait(120);
  assert.match(panel.box.value, /【「林夏资料」也放一份】/);
  assert.doesNotMatch(panel.box.value, /远山团队/);
});

test("a task that ends in the clipboard has used up the tick, and so has the first of two quick clicks", async t => {
  const w = await archive(t, computer(TEAM)), panel = assistant(w, "草稿"), rows = () => [...w.queue().querySelectorAll(".cdh-focus-row .cdh-cc-btn")];
  w.also().click();
  rows()[0].click(); rows()[1].click();
  await wait(200);
  assert.deepEqual(panel.copied.map(task => /【「远山团队」也放一份】/.test(task)), [true, false]);
  assert.equal(w.also().checked, false);
});

test("when the line no longer says where the note would go, nothing is handed over", async t => {
  const shelf = computer(TEAM), w = await archive(t, shelf), panel = assistant(w), form = w.root.querySelector(".cdh-intake-form"), move = root => place(shelf, "cccc000000000000", { ...TEAM, root });
  w.also().click();
  move("20-远山");
  button(w.queue(), "归档").click();
  await wait(120);
  assert.equal(panel.box.value, "");
  assert.match(w.api.notices.at(-1), /成员目录已变化.*请重新勾选/);
  assert.equal(w.also().checked, false);
  assert.match(text(w.queue().querySelector(".cdh-also")), /20-远山\//);
  // The form is kept while the page is drawn again: what it says and offers keeps up.
  assert.match(text(form.querySelector(".cdh-also")), /10-林夏\//);
  w.also(form).click();
  form.querySelector("textarea").value = "对方确认了样机时间。";
  button(form, "保存并交给 Claudian").click();
  await wait(200);
  assert.equal(panel.box.value, "");
  assert.equal(form.querySelector("textarea").value, "对方确认了样机时间。", "nothing was saved either");
  assert.match(text(form.querySelector(".cdh-also")), /20-远山\//);
  move("30-林夏");
  place(shelf, "dddd000000000001", { ...HOME, name: "极昼资料", path: "/库/极昼资料" });
  w.view.switchTab("board"); w.view.switchTab("archive");
  assert.match(text(form.querySelector(".cdh-also")), /30-林夏\//);
  w.also(form).click();
  move("20-远山");
  button(form, "仅存 Inbox").click();
  await wait(200);
  assert.equal(form.querySelector("textarea").value, "", "keeping it here needs no other vault");
});

test("a vault whose board shows the other kind of work offers nothing, for the folders would not match", async t => {
  const w = await archive(t, computer(TEAM), { data: { vaultMode: "cdh" } });
  assert.equal(w.also(), null);
});

test("without another vault, and on a phone, there is nothing to tick", async t => {
  assert.equal((await archive(t, device())).root.querySelector(".cdh-also input"), null);
  const phone = await archive(t, computer(TEAM), { platform: ios });
  assert.equal(phone.root.querySelector(".cdh-also input"), null);
  button(phone.root, "待整理").click();
  assert.equal(phone.root.querySelector(".cdh-also input"), null);
});

test("the upload form has its own tick, and starts anew after it was saved", async t => {
  const w = await archive(t, computer(TEAM), { notes: {} }), panel = assistant(w), form = w.root.querySelector(".cdh-intake-form");
  const save = async name => { form.querySelector("textarea").value = "对方确认了样机时间。"; button(form, name).click(); await wait(200); };
  w.also(form).click();
  await save("保存并交给 Claudian");
  assert.match(panel.box.value, /【「远山团队」也放一份】/);
  assert.equal(w.also(form).checked, false);
  panel.box.value = "";
  await save("保存并交给 Claudian");
  assert.match(panel.box.value, /待处理文件/);
  assert.doesNotMatch(panel.box.value, /也放一份/);
});

test("the clearing list offers it for files that go to the assistant, and says so before anything happens", async t => {
  const shelf = computer(TEAM), w = await desk(t, { ui: true, name: "Personal", base: HOME.path, also: natives, on: { id: OWN, device: shelf } }), root = await w.open("today"), panel = assistant(w);
  root.querySelector(".cdh-header .cdh-open-clearing").click();
  await wait(30);
  const top = w.screen.modals.at(-1).modalEl, also = top.querySelector(".cdh-also"), summary = () => text(top.querySelector(".cdh-clear-summary"));
  const box = title => [...top.querySelectorAll(".cdh-clear-row")].find(el => text(el).includes(title)).querySelector("input");
  assert.equal(also.querySelector("input").checked, false);
  also.querySelector("input").click();
  assert.doesNotMatch(summary(), /也放一份/, "no file goes anywhere yet");
  box("访谈.md").click();
  assert.match(summary(), /1 件交给助手归档，「远山团队」也放一份$/);
  button(top, "不再提示").click();
  assert.equal(also.hidden, true);
  assert.doesNotMatch(summary(), /也放一份/);
  button(top, "交给助手").click();
  assert.equal(also.hidden, false);
  for (const said of [false, true]) { also.querySelector("input").click(); assert.equal(/也放一份/.test(summary()), said); }
  place(shelf, "cccc000000000000", { ...TEAM, root: "20-远山" });
  top.querySelector(".cdh-clear-run").click();
  await settle();
  assert.equal(panel.box.value, "");
  assert.equal(w.screen.modals.length, 1);
  assert.doesNotMatch(summary(), /也放一份/);
  assert.ok(w.hub.inbox.pending.some(item => item.name === "空白.md"), "nothing else was done either");
  place(shelf, "cccc000000000000", TEAM);
  also.querySelector("input").click(); // what it says is old again
  top.querySelector(".cdh-clear-run").click();
  await settle();
  also.querySelector("input").click();
  top.querySelector(".cdh-clear-run").click();
  await settle();
  assert.match(panel.box.value, /【「远山团队」也放一份】/);
});

test("a hidden offer is not on the screen", async t => {
  const w = await archive(t, computer(TEAM)), style = w.screen.document.head.createEl("style"), row = w.queue().querySelector(".cdh-also");
  style.textContent = readFileSync("styles.css", "utf8");
  const shown = () => w.screen.window.getComputedStyle(row).display !== "none";
  assert.equal(shown(), true);
  row.hidden = true;
  assert.equal(shown(), false);
  row.hidden = false; row.empty();
  assert.equal(shown(), false);
});
