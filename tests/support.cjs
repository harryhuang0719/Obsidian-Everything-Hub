// Shared stand-ins for the host. Every path, name and date in these tests is made up.
const { compileFunction } = require("node:vm");
const { buildSync } = require("esbuild");
const moment = require("moment");

const mac = { isDesktopApp: true, isMacOS: true };
const ios = { isIosApp: true, isMobile: true, isMobileApp: true, isMacOS: true, isPhone: true };
const win = { isWin: true, isDesktopApp: true, isMacOS: false };

class TFile {
  constructor(path, mtime = 1000, size = 100, ctime = mtime) {
    const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
    Object.assign(this, { path, name, basename: dot > 0 ? name.slice(0, dot) : name, extension: dot > 0 ? name.slice(dot + 1) : "",
      stat: { mtime, ctime, size } });
  }
}
class TFolder {
  constructor(path, children = []) { this.path = path; this.name = path.slice(path.lastIndexOf("/") + 1); this.children = children; }
}
class Events {
  constructor() { this.handlers = {}; }
  on(name, run) { (this.handlers[name] ??= []).push(run); return { name, run }; }
  off(name, run) { this.handlers[name] = (this.handlers[name] ?? []).filter(other => other !== run); }
  trigger(name, ...args) { for (const run of this.handlers[name] ?? []) run(...args); }
}

const bundles = new Map();
function bundle(modules) {
  const id = modules.join();
  if (!bundles.has(id)) bundles.set(id, buildSync({
    stdin: { contents: modules.map(name => name === "main" ? "export { default } from './src/main'" : `export * from './src/${name}'`).join(";"), loader: "ts", resolveDir: process.cwd() },
    write: false, platform: "browser", format: "cjs", bundle: true, external: ["obsidian", "electron", "child_process", "os", "path", "fs"],
  }).outputFiles[0].text);
  return bundles.get(id);
}

function getFrontMatterInfo(text) {
  const found = /^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n|$)/.exec(text);
  return { exists: !!found, frontmatter: found?.[1] ?? "", contentStart: found?.[0].length ?? 0 };
}

/** Loads real source against a small host. Node modules are refused unless a test hands them over. */
function load(modules, { platform = mac, host = {}, natives = {}, globals = {} } = {}) {
  const notices = [];
  const obsidian = { Platform: platform, parseYaml: require("js-yaml").load, TFile, TFolder, Events, moment, setIcon: (el, name) => el?.setAttribute?.("data-icon", name), setTooltip() {},
    normalizePath: path => path, debounce: run => run, getFrontMatterInfo, parseLinktext: link => ({ path: link.split("#")[0], subpath: link.slice(link.split("#")[0].length) }),
    Notice: class { constructor(text) { notices.push(String(text)); } }, ...host };
  for (const name of ["Plugin", "ItemView", "Component", "SuggestModal", "FuzzySuggestModal", "Modal", "Menu", "PluginSettingTab", "Setting", "MarkdownView", "MarkdownRenderer"]) {
    obsidian[name] ??= class { constructor(app) { this.app = app; } };
  }
  const mod = { exports: {} };
  const page = { window: globalThis, document: undefined, localStorage: undefined, ...globals };
  compileFunction(bundle(modules), ["module", "exports", "require", ...Object.keys(page)])(mod, mod.exports, id => {
    if (id === "obsidian") return obsidian;
    if (Object.hasOwn(natives, id)) return natives[id];
    throw new Error(`Unexpected native import: ${id}`);
  }, ...Object.values(page));
  return { ...mod.exports, notices, obsidian };
}

/** Same contract as the host: JSON in, a fresh object out, and a value over the remaining room is dropped without an error.
 * With an id the values are those of a whole device, where the host puts the vault's id in front of its keys. */
function storage(initial = {}, { id, values = new Map() } = {}) {
  const at = key => id ? `${id}-${key}` : key;
  for (const [key, value] of Object.entries(initial)) values.set(at(key), JSON.stringify(value));
  const store = { values, appId: id, limit: Infinity, writes: 0,
    loadLocalStorage: key => values.has(at(key)) ? JSON.parse(values.get(at(key))) : null,
    saveLocalStorage: (key, value) => {
      const json = JSON.stringify(value);
      if (json?.length > store.limit) return;
      store.writes++;
      if (value == null) values.delete(at(key));
      else values.set(at(key), json);
    } };
  return store;
}

/** One device: every vault on it keeps its values in the same browser storage. */
function device() {
  const values = new Map();
  return { values, localStorage: { get length() { return values.size; }, key: i => [...values.keys()][i] ?? null, getItem: key => values.get(key) ?? null } };
}

module.exports = { mac, ios, win, TFile, TFolder, Events, load, storage, device };
