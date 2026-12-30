// Runs the real plugin class on an in-memory vault. Every note is made up.
const { load, storage, TFile, TFolder, Events, mac } = require("./support.cjs");
const { page } = require("./dom.cjs");

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Lets the 300 ms change queue and everything it starts run to completion. */
const settle = () => wait(360);

async function plugin({ name = "Personal", roots = [], notes = {}, stored = {}, platform = mac, base, data = {}, natives = {}, modules = [], globals = {}, ui, on } = {}) {
  const store = storage(stored, on && { id: on.id, values: on.device.values }), files = new Map(), folders = new Map([["", new TFolder("")]]);
  const folder = path => {
    if (folders.has(path)) return folders.get(path);
    const made = new TFolder(path), cut = path.lastIndexOf("/");
    folders.set(path, made);
    folder(cut < 0 ? "" : path.slice(0, cut)).children.push(made);
    return made;
  };
  roots.forEach(folder);
  const vaultEvents = new Events(), cacheEvents = new Events(), workspace = new Events();
  const meta = new Map(), text = new Map();
  const put = (path, { mtime = Date.now() - 10 * 86400_000, size, body = "", fields } = {}) => {
    const file = new TFile(path, mtime, size ?? body.length + 100), cut = path.lastIndexOf("/");
    files.set(path, file); text.set(path, body);
    folder(cut < 0 ? "" : path.slice(0, cut)).children.push(file);
    if (fields) meta.set(path, fields);
    return file;
  };
  const drop = path => {
    const file = files.get(path), cut = path.lastIndexOf("/"), list = folders.get(cut < 0 ? "" : path.slice(0, cut)).children;
    list.splice(list.indexOf(file), 1);
    files.delete(path);
    return file;
  };
  for (const [path, options] of Object.entries(notes)) put(path, options);
  Object.assign(workspace, { layoutReady: true, activeLeaf: null, onLayoutReady: run => run(), getLeavesOfType: () => [],
    getActiveFile: () => null, iterateAllLeaves() {}, getLeaf: () => ({ app, view: null, setViewState: async () => {} }), revealLeaf: async () => {}, setActiveLeaf() {} });
  const adapterFiles = new Map();
  const adapter = {
    exists: async path => adapterFiles.has(path) || folders.has(path),
    mkdir: async path => void folder(path),
    list: async dir => ({ files: [...adapterFiles.keys()].filter(p => p.startsWith(`${dir}/`)), folders: [] }),
    stat: async path => adapterFiles.has(path) ? { mtime: adapterFiles.get(path).at, size: adapterFiles.get(path).raw.length } : null,
    read: async path => adapterFiles.get(path).raw,
    write: async (path, raw) => void adapterFiles.set(path, { raw, at: Date.now() }),
    ...(base && { getBasePath: () => base }),
  };
  const app = { ...store, workspace, fileManager: {}, secretStorage: undefined, plugins: { enabledPlugins: new Set() },
    metadataCache: Object.assign(cacheEvents, { getCache: path => ({ frontmatter: meta.get(path) }), getFileCache: file => ({ frontmatter: meta.get(file.path) }), getFirstLinkpathDest: link => files.get(link) ?? null, resolvedLinks: {} }),
    vault: Object.assign(vaultEvents, { adapter, getName: () => name, getRoot: () => folders.get(""), getFiles: () => [...files.values()],
      getMarkdownFiles: () => [...files.values()].filter(f => f.extension === "md"),
      getFileByPath: path => files.get(path) ?? null, getAbstractFileByPath: path => files.get(path) ?? folders.get(path) ?? null,
      read: async file => text.get(file.path) ?? "", cachedRead: async file => text.get(file.path) ?? "" }) };
  app.saveLocalStorage = (...args) => store.saveLocalStorage(...args);
  const commands = new Map(), uris = new Map(), saved = [], heard = [];
  let settings;
  class Plugin {
    constructor(host) { this.app = host; this.manifest = { id: "cdh-deal-hub", version: "test" }; }
    loadData() { return Promise.resolve({ openOnStartup: false, ...data }); }
    saveData(value) { saved.push(JSON.parse(JSON.stringify(value))); return Promise.resolve(); }
    registerEvent() {} registerInterval(id) { clearInterval(id); return id; } registerDomEvent(target, name, run) { heard.push({ name, run }); } register() {}
    registerView() {} addSettingTab(tab) { settings = tab; } addRibbonIcon() {}
    addCommand(command) { commands.set(command.id, command); }
    registerObsidianProtocolHandler(id, run) { uris.set(id, run); }
    addStatusBarItem() { return element(); }
  }
  const element = () => ({ addClass() {}, setAttribute() {}, addEventListener() {}, setText() {}, createSpan: element });
  const screen = ui && page(ui === true ? {} : ui);
  const document = Object.assign(new Events(), { hidden: false, focused: true, hasFocus: () => document.focused });
  const api = load(["main", "workflow", "HubView", ...modules], { platform, natives, host: { ...screen?.host, Plugin },
    globals: { ...(screen?.globals ?? { document }), activeDocument: screen?.document ?? document, ...(on && { localStorage: on.device.localStorage }), ...globals } });
  const hub = new api.default(app);
  await hub.onload();
  for (let i = 0; i < 200 && !hub.engine.isMetadataReady; i++) await wait(5);
  await settle();
  let view;
  /** Opens the hub the way a tab does. */
  const open = async tab => {
    const leaf = { app, view: null, setViewState: async () => {} };
    view = leaf.view = new api.DealHubView(leaf, hub);
    workspace.getLeavesOfType = type => type === api.VIEW_TYPE_HUB ? [leaf] : [];
    await view.onOpen();
    if (tab) view.switchTab(tab);
    return view.containerEl;
  };
  const unread = () => [...hub.activity.changes.values()].flat().map(c => c.path).sort();
  app.vault.createFolder = async path => folder(path);
  app.vault.create = async (path, body) => { const file = put(path, { body, mtime: Date.now() }); vaultEvents.trigger("create", file); return file; };
  /** The host reports the same event for typing and for a note that is reloaded in its tab. */
  const typed = (file, { front = true } = {}) => {
    const tab = { file };
    workspace.activeEditor = front ? tab : null;
    workspace.trigger("editor-change", {}, tab);
  };
  /** What the browser reports to this window. */
  const hear = (name, event = {}) => { for (const item of heard) if (item.name === name) item.run(event); };
  return { hub, app, api, store, hear, files, put, drop, meta, text, commands, uris, saved, unread, adapterFiles, document, typed,
    emit: (event, ...args) => vaultEvents.trigger(event, ...args), changed: file => cacheEvents.trigger("changed", file), close: () => { view?.onClose(); hub.onunload(); screen?.window.close(); }, open, screen, settings, get view() { return view; } };
}

const APPLE = 978307200;
/** One line of the calendar store. */
const eventRow = (event_id, start, extra = {}) => ({ event_id, occurrence: start, calendar_id: 1, uuid: `U-${event_id}`, unique_identifier: `I-${event_id}`, has_recurrences: 0,
  orig_item_id: 0, orig_date: null, summary: "海外专家电话会", actual_start: start, actual_end: start + 3600, all_day: 0, calendar_name: "日历", calendar_color: "#123456",
  location: null, description: null, ...extra });

/** The plugin on a Mac that may read the calendar. Rows are [title, days from now, extra]. */
async function withCalendar(rows, { electron, also, begun = Math.floor(Date.now() / 1000) - APPLE, ...options } = {}) { // a meeting does not move while a test runs
  const calendar = { fail: false, rows };
  const read = () => calendar.rows.map(([title, days, extra], i) =>
    eventRow(i + 1, begun + Math.round(days * 86400), { summary: title, location: "三楼", ...extra }));
  const execFile = (_bin, _args, _options, done) => calendar.fail ? done(new Error("denied"), "", "denied") : done(null, JSON.stringify(read()), "");
  const w = await plugin({ natives: { child_process: { execFile }, os: { homedir: () => "/home" }, path: require("node:path"), ...(electron && { electron }), ...also }, ...options,
    stored: { "cdh-deal-hub:calendar-permissions": { vault: options.name ?? "Personal", read: true, publish: false }, ...options.stored } });
  await w.hub.refreshCalendar();
  return Object.assign(w, { calendar });
}

const STORE = "cdh-deal-hub:replicas-v1", PEER = "aaaaaaaa-0000-4000-8000-000000000001";
/** What this device knows so far, its own changes and those of others. Needs the module "sharedState". */
const docs = w => JSON.parse(w.store.values.get(STORE)).packets.map(p => p.doc);
/** What the same person's other device leaves in the sync folder after an edit. */
function elsewhere(w, seen, edit) {
  const before = w.api.project(seen).state, after = JSON.parse(JSON.stringify(before));
  edit(after.followUps);
  const doc = w.api.commitReplica({ schema: 1, actor: PEER, rows: {} }, seen, before, after);
  w.adapterFiles.set(`00-System/DealHub/personal-${PEER}.json`, { raw: JSON.stringify({ seq: 1, doc }), at: Date.now() + 5000 });
}

module.exports = { plugin, withCalendar, docs, elsewhere, STORE, PEER, eventRow, APPLE, settle, wait };
