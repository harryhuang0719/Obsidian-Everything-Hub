// One made-up desk with something waiting in every group, for the clearing tests.
const { withCalendar, settle } = require("./plugin.cjs");
const { TFolder } = require("./support.cjs");

const DAY = 86400_000;
const dayFrom = n => { const d = new Date(Date.now() + n * DAY); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, "0")).join("-"); };
const task = (id, due = "", more = {}) => ({ id, project: "北辰光电", text: `事项 ${id}`, due, completedAt: 0, ...more });
const MINUTES = "Active Deals/北辰光电/交流纪要.md";

async function desk(t, { rows = [], notes = {}, stored = {}, followUps, ...options } = {}) {
  const old = Date.now() - 30 * DAY;
  const all = {
    "Active Deals/北辰光电/plan.md": { fields: { project: "北辰光电" } },
    "Active Deals/海若机器人/plan.md": { fields: { project: "海若机器人" } },
    [MINUTES]: { fields: { project: "北辰光电", type: "meeting", date: dayFrom(-5) }, mtime: Date.now() - 4 * DAY, unseen: true },
    "Active Deals/海若机器人/参数.md": { fields: { project: "海若机器人" }, mtime: Date.now() - 2 * DAY, unseen: true },
    "1. Inbox/空白.md": { body: "---\ntype: note\n---\n" },
    "1. Inbox/访谈.md": { body: "对方确认下周交付样机。" },
    ...notes,
  };
  for (const note of Object.values(all)) note.mtime ??= old;
  const seen = Object.fromEntries(Object.entries(all).filter(([, note]) => !note.unseen).map(([path, note]) => [path, note.mtime]));
  const w = await withCalendar([["北辰光电交流", -5], ["内部例会", -5.1, { location: null }], ["云岫来访", -4], ["青禾来访", -0.4], ["下周会", 6], ...rows], {
    data: { followUps: followUps ?? { 北辰光电: [task("late", dayFrom(-2)), task("today", dayFrom(0)), task("next", dayFrom(3)), task("someday")] } },
    notes: all, ...options,
    stored: { "cdh-deal-hub:private-vault": "Personal", "cdh-deal-hub:seen-files:v1": seen, "cdh-deal-hub:seen-kinds:v1": ["doc", "image"], ...stored },
  });
  t.after(w.close);
  w.key = name => w.hub.engine.getAllCompanies().find(c => c.name === name).key;
  return w;
}

/** An assistant's side panel next to the hub, and what went to the clipboard instead. Call it once the hub is open. */
function assistant(w, draft = "", type = "claudian-view") {
  const { document, window } = w.screen, { workspace } = w.app, others = workspace.getLeavesOfType, copied = [];
  const panel = document.body.createDiv(), box = panel.createEl("textarea"), leaf = { view: { containerEl: panel, getViewType: () => type } };
  box.value = draft;
  workspace.getLeavesOfType = kind => kind === type ? [leaf] : others(kind);
  Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText: async text => void copied.push(text) } });
  return { box, copied };
}

/** Finder, a shell, iCloud or another device moves a file: the host reports one delete and one create, in either order. */
async function moveOutside(w, from, to, first = "delete") {
  const { stat } = w.files.get(from), more = { mtime: stat.mtime, size: stat.size, fields: w.meta.get(from), body: w.text.get(from) };
  const halves = [() => w.emit("delete", w.drop(from)), () => w.emit("create", w.put(to, more))];
  for (const half of first === "delete" ? halves : halves.reverse()) { half(); await settle(); }
}

/** Finder moves a folder. The host reports what is new at once, and what is missing a moment later:
 * a subfolder before the files in it, the folder itself last. */
async function moveFolder(w, from, to) {
  const below = [...w.files.values()].filter(file => file.path.startsWith(`${from}/`)), old = below.map(file => file.path);
  for (const { path, stat } of below) w.emit("create", w.put(to + path.slice(from.length), { ...stat, fields: w.meta.get(path), body: w.text.get(path) }));
  await settle();
  const told = new Set([from]);
  for (const path of old) {
    const folder = path.slice(0, path.lastIndexOf("/"));
    if (!told.has(folder)) w.emit("delete", new TFolder(folder));
    told.add(folder);
    w.emit("delete", w.drop(path));
  }
  w.emit("delete", new TFolder(from));
  await settle();
}

module.exports = { desk, task, dayFrom, MINUTES, assistant, moveOutside, moveFolder };
