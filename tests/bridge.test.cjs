const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./support.cjs");
const { page } = require("./dom.cjs");

/** A side panel next to the hub. `build` fills it, now or some time after its command ran. */
function sidebar(t, build, { open = true, after = 0 } = {}) {
  const screen = page(), { document } = screen, copied = [], leaf = { view: { containerEl: document.body.createDiv(), getViewType: () => "claudian-view" } };
  t.after(() => screen.window.close());
  // The page has no editing commands of its own.
  document.execCommand = (_name, _ui, text) => { document.activeElement.textContent = text; return true; };
  let there = open;
  if (open) build(leaf.view.containerEl, document);
  const app = { plugins: { enabledPlugins: new Set(["claudian"]) }, workspace: { getLeavesOfType: type => there && type === "claudian-view" ? [leaf] : [], iterateAllLeaves() {}, revealLeaf() {} },
    commands: { executeCommandById: () => { setTimeout(() => { there = true; build(leaf.view.containerEl, document); }, after); return true; } } };
  const api = load(["claudianBridge"], { host: screen.host, globals: { ...screen.globals, navigator: { clipboard: { writeText: async text => void copied.push(text) } }, HTMLTextAreaElement: screen.window.HTMLTextAreaElement } });
  return { root: leaf.view.containerEl, copied, notices: api.notices, send: () => api.sendPromptToAssistant(app, "整理这篇纪要") };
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
