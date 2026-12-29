const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./support.cjs");
const { page } = require("./dom.cjs");

/** A side panel next to the hub. `build` fills it, now or some time after its command ran. */
function sidebar(t, build, { open = true, after = 0, ...globals } = {}) {
  const screen = page(), { document } = screen, copied = [], leaf = { view: { containerEl: document.body.createDiv(), getViewType: () => "claudian-view" } };
  t.after(() => screen.window.close());
  // The page has no editing commands of its own.
  document.execCommand = (_name, _ui, text) => { document.activeElement.textContent = text; return true; };
  let there = open;
  if (open) build(leaf.view.containerEl, document);
  const app = { plugins: { enabledPlugins: new Set(["claudian"]) }, workspace: { getLeavesOfType: type => there && type === "claudian-view" ? [leaf] : [], iterateAllLeaves() {}, revealLeaf() {} },
    commands: { executeCommandById: () => { setTimeout(() => { there = true; build(leaf.view.containerEl, document); }, after); return true; } } };
  const api = load(["claudianBridge"], { host: screen.host, globals: { ...screen.globals, ...globals, navigator: { clipboard: { writeText: async text => void copied.push(text) } }, HTMLTextAreaElement: screen.window.HTMLTextAreaElement } });
  return { root: leaf.view.containerEl, window: screen.window, copied, notices: api.notices, send: () => api.sendPromptToAssistant(app, "整理这篇纪要") };
}
const editor = (host, content = "") => { const box = host.createDiv("claudian-composer-editor"), cm = box.createDiv({ cls: "cm-content", attr: { contenteditable: "true", tabindex: "0" } }); cm.textContent = content; return cm; };
/** Newer versions put a plain box there and build the editor when it first gets the focus. */
const sleeping = host => {
  const box = host.createDiv({ cls: "claudian-composer-editor", attr: { role: "textbox", tabindex: "0" } });
  box.addEventListener("focus", () => setTimeout(() => { box.removeAttribute("role"); box.createDiv({ cls: "cm-content", attr: { contenteditable: "true", tabindex: "0" } }); }, 30), { once: true });
};

test("an input box that nobody has clicked yet is woken and filled", async t => {
  const w = sidebar(t, root => sleeping(root));
  assert.equal(await w.send(), true);
  assert.equal(w.root.querySelector(".cm-content").textContent, "整理这篇纪要");
  assert.deepEqual(w.copied, [], "the clipboard is left alone");
});

test("of several open chats only the one on screen is filled", async t => {
  const boxes = [];
  const w = sidebar(t, root => { const hidden = root.createDiv(); hidden.style.display = "none"; boxes.push(editor(hidden), editor(root.createDiv())); });
  assert.equal(await w.send(), true);
  assert.deepEqual(boxes.map(box => box.textContent), ["", "整理这篇纪要"]);
});

test("a panel that opens slowly is waited for", async t => {
  const w = sidebar(t, root => root.createEl("textarea"), { open: false, after: 500 });
  assert.equal(await w.send(), true);
  assert.equal(w.root.querySelector("textarea").value, "整理这篇纪要");
});

test("a box that would run its text as a command is never filled", async t => {
  const w = sidebar(t, root => root.createDiv("claudian-input-bang-bash-mode").createEl("textarea"));
  assert.equal(await w.send(), false);
  assert.equal(w.root.querySelector("textarea").value, "");
  assert.deepEqual(w.copied, ["整理这篇纪要"]);
});

test("a key that is still held down does not send what it has just filled in, in another window neither", async t => {
  for (const [held, activeDocument] of [[true], [false], [true, new EventTarget()]]) {
    let box;
    const side = sidebar(t, host => { box = editor(host); }, activeDocument && { activeDocument }), seen = [];
    box.addEventListener("keydown", event => seen.push(event.repeat));
    const press = (type, repeat = false, key = "Enter") => box.dispatchEvent(new side.window.KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true }));
    assert.equal(await side.send(), true);
    if (held) {
      assert.deepEqual([press("keydown", true), press("keydown", true)], [false, false], "nor does it add empty lines");
      press("keyup", false, "Shift"); // it was down as well, from Shift+Tab to the button
      assert.equal(press("keydown", true), false);
      assert.deepEqual(seen, []);
      press("keyup");
    }
    press("keydown");
    press("keydown", true);
    assert.deepEqual(seen, [false, true], "the next press is the reader's own");
  }
});

test("a draft is kept, and the text goes to the clipboard instead", async t => {
  for (const build of [root => editor(root, "写到一半"), root => { root.createEl("textarea").value = "写到一半"; }]) {
    const w = sidebar(t, build), started = Date.now();
    assert.equal(await w.send(), false);
    assert.ok(Date.now() - started < 500, "there is nothing to wait for");
    assert.equal(w.root.querySelector(".cm-content")?.textContent ?? w.root.querySelector("textarea").value, "写到一半");
    assert.deepEqual(w.copied, ["整理这篇纪要"]);
    assert.match(w.notices.at(-1), /已有草稿.*已复制/);
  }
});

test("a panel without an input box ends in the clipboard after about a second", async t => {
  const w = sidebar(t, () => {}), started = Date.now();
  assert.equal(await w.send(), false);
  assert.ok(Date.now() - started < 1800);
  assert.deepEqual(w.copied, ["整理这篇纪要"]);
});

const filing = load(["claudianBridge"]), personal = { owner: "林夏", ownerRoot: "", team: false }, team = { owner: "林夏", ownerRoot: "10-林夏", team: true };
const waiting = [{ path: "1. Inbox/访谈.md", date: "2026-12-20" }, { path: "1. Inbox/Recording/a.webm", date: "2026-12-21" }];

test("one task covers all waiting files, one after the other, and says where each of them comes from", () => {
  for (const [mode, profile] of [["general", personal], ["cdh", team]]) {
    const task = filing.buildInboxPrompt({ profile, mode, files: waiting });
    assert.match(task, /^请把收件箱里的这 2 件资料/);
    assert.match(task, /- `1\. Inbox\/访谈\.md`（2026-12-20）\n- `1\. Inbox\/Recording\/a\.webm`（2026-12-21）\n/);
    assert.match(task, /逐件处理.*同一场会议的录音、转写和要点合成一篇/);
    assert.match(task, /没有正文的跳过/);
    assert.match(task, /没有完成的写明原因/);
  }
  assert.match(filing.buildInboxPrompt({ profile: team, mode: "cdh", files: waiting }), /检查 `10-林夏\/` 下/);
});

test("a file whose talk already has a note goes along with that note, to be completed instead of doubled", () => {
  const files = [{ ...waiting[0], beside: ["Active Deals/青禾/【青禾】- 访谈.md", "CDH Team/青禾/二次访谈.md"] }, waiting[1]];
  for (const [mode, profile] of [["general", personal], ["cdh", team]]) {
    const task = filing.buildInboxPrompt({ profile, mode, files });
    assert.match(task, /- `1\. Inbox\/访谈\.md`（2026-12-20，同一天已有 `Active Deals\/青禾\/【青禾】- 访谈\.md`、`CDH Team\/青禾\/二次访谈\.md`）\n- `1\. Inbox\/Recording\/a\.webm`（2026-12-21）\n/);
    assert.match(task, /标了「同一天已有」的，先和那篇对照：是同一场会就把缺的内容补进那篇，在它的 `source` 属性里补上原件，不另建笔记。/);
    // A colleague's note must stay as it is, and the file must not be left lying either.
    assert.match(task, /那篇在同事目录或同步来的镜像（如 `CDH Team\/`）里的，不要改动，照常单独归档，在新笔记里链接那篇。不是同一场的，也单独归档。/);
    assert.doesNotMatch(filing.buildInboxPrompt({ profile, mode, files: waiting }), /同一天已有/);
  }
});

test("a task for one file has none of the rules about several", () => {
  const task = filing.buildInboxPrompt({ profile: personal, mode: "general", files: waiting.slice(0, 1) });
  assert.match(task, /^请把收件箱里的这件资料/);
  assert.doesNotMatch(task, /逐件|合成一篇|录音先找/);
});

test("every filing task keeps the originals, and has the note name the ones that stay", () => {
  const upload = filing.buildArchivalPrompt({ profile: personal, mode: "general", savedPaths: ["1. Inbox/材料.pdf"], date: "2026-12-20", company: "北辰光电", extraInstruction: "核对金额" });
  assert.match(upload, /^请帮我将刚上传的/);
  assert.match(upload, /日期：2026-12-20/);
  assert.match(upload, /核对金额$/);
  for (const task of [upload, filing.buildInboxPrompt({ profile: team, mode: "cdh", files: waiting })]) {
    assert.match(task, /不要删除原件/);
    assert.match(task, /`source` 属性里写明上面列出的完整路径/);
    assert.match(task, /已有用同一件原件整理的笔记.*不要重复建档.*补进.*`source`.*同事目录或同步来的镜像.*不要改动/);
  }
});

test("a recording is written down on this computer, never sent somewhere, and never made up", () => {
  const single = path => filing.buildArchivalPrompt({ profile: personal, mode: "general", savedPaths: [path] });
  for (const path of ["a.webm", "b.M4A", "c.mp3", "d.wav", "e.opus"]) assert.match(single(path), /先找库里已有的转写.*本机工具.*不要上传到外部服务/, path);
  for (const path of ["a.md", "webm.pdf", "访谈.docx"]) assert.doesNotMatch(single(path), /转写/, path);
  assert.match(filing.buildInboxPrompt({ profile: team, mode: "cdh", files: waiting }), /不要上传到外部服务/);
});

test("the assistant that is there is asked, and Claudian when both or none are", () => {
  const pick = (...ids) => filing.installedAssistant({ plugins: { enabledPlugins: new Set(ids) } });
  assert.deepEqual([pick("claudian"), pick("realclaudian", "codex-panel"), pick("codex-panel"), pick(), filing.installedAssistant({})],
    ["claudian", "claudian", "codex", "claudian", "claudian"]);
});
