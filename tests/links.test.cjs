const test = require("node:test");
const assert = require("node:assert/strict");
const { plugin } = require("./plugin.cjs");
const { page } = require("./dom.cjs");

/** Obsidian picks the window from `vault`, removes it, and puts the link's own name into `action`. */
async function visit(w, url) {
  const link = new URL(url), params = Object.fromEntries(link.searchParams);
  delete params.vault;
  params.action = link.host;
  await w.uris.get("cdh-deal-hub")(params);
}
const notes = { "Active Deals/北辰/plan.md": { fields: { project: "北辰" } } };

test("a copied project link, an older copy of it and the setup button reach their target", async t => {
  const w = await plugin({ notes, modules: ["navigation"] });
  t.after(w.close);
  const calls = [];
  w.hub.openProject = async key => void calls.push(["project", key]);
  w.hub.openQuickSetup = () => calls.push(["setup"]);
  w.hub.activateHubView = async () => ({ switchTab: tab => calls.push(["tab", tab]), focusSearch: q => calls.push(["search", q]) });
  w.hub.openIntakeModal = fill => calls.push(["intake", fill.company]);
  const { document } = page(), copied = [], items = [];
  Object.defineProperty(document.defaultView.navigator, "clipboard", { value: { writeText: async text => void copied.push(text) } });
  const item = { setIcon: () => item, setTitle: title => { item.title = title; return item; }, onClick: run => { items.push([item.title, run]); return item; } };
  w.api.addContextMenu(w.hub, { setUseNativeMenu() {}, addItem: build => build(item) }, { key: "北辰" }, document);
  await items.find(([title]) => title === "复制档案链接")[1]();
  await new Promise(resolve => setTimeout(resolve));
  assert.equal(copied.length, 1);
  await visit(w, copied[0]);
  await visit(w, "obsidian://cdh-deal-hub?vault=Personal&action=project&key=%E5%8C%97%E8%BE%B0");
  await visit(w, require("node:fs").readFileSync("docs/index.html", "utf8").match(/href="(obsidian:\/\/cdh-deal-hub[^"]*)"/)[1].replaceAll("&amp;", "&"));
  await visit(w, "obsidian://cdh-deal-hub?do=agenda");
  await visit(w, "obsidian://cdh-deal-hub?do=search&q=%E5%8C%97%E8%BE%B0");
  await visit(w, "obsidian://cdh-deal-hub?do=intake&company=%E5%8C%97%E8%BE%B0");
  await visit(w, "obsidian://cdh-deal-hub");
  assert.deepEqual(calls, [["project", "北辰"], ["project", "北辰"], ["setup"], ["tab", "agenda"], ["search", "北辰"], ["intake", "北辰"]]);
});
