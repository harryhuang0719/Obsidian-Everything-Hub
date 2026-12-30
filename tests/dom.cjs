// A page with the element helpers Obsidian adds, so tests can open the real views.
const { JSDOM } = require("jsdom");

function page({ width = 1280 } = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "app://obsidian.md/" });
  const { window } = dom, { document } = window, proto = window.HTMLElement.prototype;
  const fill = (el, options) => {
    const o = typeof options === "string" ? { cls: options } : options ?? {};
    if (o.cls) el.className = [o.cls].flat().join(" ");
    if (o.text !== undefined) el.textContent = o.text;
    for (const [name, value] of Object.entries(o.attr ?? {})) if (value !== null && value !== undefined && value !== false) el.setAttribute(name, String(value));
    for (const name of ["title", "type", "value", "placeholder", "href"]) if (o[name] !== undefined) el[name] = o[name];
    return el;
  };
  const create = (tag, options, then) => { const el = fill(document.createElement(tag), options); then?.(el); return el; };
  Object.assign(proto, {
    createEl(tag, options, then) { const el = create(tag, options, then); if (options?.prepend) this.prepend(el); else this.append(el); return el; },
    createDiv(options, then) { return this.createEl("div", options, then); },
    createSpan(options, then) { return this.createEl("span", options, then); },
    empty() { this.replaceChildren(); },
    appendText(text) { this.append(text); },
    setText(text) { this.textContent = text; },
    addClass(...names) { this.classList.add(...names); },
    removeClass(...names) { this.classList.remove(...names); },
    toggleClass(names, on) { for (const name of [names].flat()) this.classList.toggle(name, !!on); },
    hasClass(name) { return this.classList.contains(name); },
    setCssStyles(style) { Object.assign(this.style, style); },
    scrollIntoView() {}, scrollTo() {}, scrollBy() {},
  });
  Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 900 });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    ResizeObserver: Observer, IntersectionObserver: Observer, moment: require("moment") });
  Object.assign(window.document, { win: window });

  class Component {
    constructor() { this.cleanups = []; }
    register(run) { this.cleanups.push(run); }
    registerEvent() {}
    registerDomEvent(el, name, run, options) { el.addEventListener(name, run, options); }
    registerInterval(id) { return id; }
    addChild(child) { return child; }
    load() {} unload() {}
  }
  class ItemView extends Component {
    constructor(leaf) {
      super();
      this.leaf = leaf; this.app = leaf.app;
      this.containerEl = document.body.createDiv();
      this.containerEl.createDiv();
      this.contentEl = this.containerEl.createDiv();
    }
  }
  const modals = [], phone = width < 600;
  const usable = root => [...root.querySelectorAll("a[href],button,input,select,textarea,[contenteditable],[tabindex]")].find(el => !el.disabled && el.tabIndex !== -1 && !el.closest("[hidden]"));
  /** Takes the keyboard and gives it back the way Obsidian 1.16 does: a phone closes with an animation, and only then calls onClose. */
  class Modal {
    constructor(app) {
      this.app = app;
      this.containerEl = create("div", "modal-container");
      this.modalEl = this.containerEl.createDiv("modal");
      this.titleEl = this.modalEl.createDiv("modal-title");
      this.contentEl = this.modalEl.createDiv("modal-content");
      this.scope = { register() {}, unregister() {} };
    }
    setTitle(text) { this.titleEl.setText(text); return this; }
    open() {
      this.before = document.activeElement;
      this.before?.blur();
      document.body.append(this.containerEl);
      modals.push(this);
      this.onOpen?.();
      if (!phone) usable(this.modalEl)?.focus();
    }
    close() {
      if (!modals.includes(this)) return;
      modals.splice(modals.indexOf(this), 1);
      const end = () => { this.containerEl.remove(); this.onClose?.(); };
      if (phone) setTimeout(end, 10); else end();
      if (document.contains(this.before)) this.before.focus();
    }
  }
  class PluginSettingTab { constructor(app) { this.app = app; this.containerEl = document.body.createDiv(); } hide() {} }
  class Setting {
    constructor(host) {
      this.settingEl = host.createDiv("setting-item");
      for (const name of ["name", "desc", "control"]) this[`${name}El`] = this.settingEl.createDiv(`setting-item-${name}`);
    }
    setName(text) { this.nameEl.setText(text); return this; }
    setDesc(text) { this.descEl.setText(text); return this; }
    addToggle(run) {
      const el = this.controlEl.createEl("input", { type: "checkbox" }), control = { toggleEl: el, setValue(on) { el.checked = on; return control; }, setDisabled(off) { el.disabled = off; return control; },
        onChange(then) { el.addEventListener("change", () => then(el.checked)); return control; } };
      run(control);
      return this;
    }
    addButton(run) {
      const el = this.controlEl.createEl("button"), control = { buttonEl: el, setButtonText(text) { el.setText(text); return control; }, setDisabled(off) { el.disabled = off; return control; },
        setWarning: () => control, onClick(then) { el.addEventListener("click", then); return control; } };
      run(control);
      return this;
    }
    addDropdown(run) {
      const el = this.controlEl.createEl("select"), control = { selectEl: el, addOption(value, text) { el.createEl("option", { value, text }); return control; }, setValue(value) { el.value = value; return control; },
        onChange(then) { el.addEventListener("change", () => then(el.value)); return control; } };
      run(control);
      return this;
    }
  }
  /** The menus that were opened. One can still be used after the page behind it has changed: menus.at(-1).pick("…"). */
  const menus = [];
  class Menu {
    items = [];
    addItem(build) {
      const item = { title: "", run() {}, setTitle(text) { item.title = text; return item; }, onClick(run) { item.run = run; return item; } };
      for (const name of ["setIcon", "setDisabled", "setWarning"]) item[name] = () => item;
      build(item);
      this.items.push(item);
      return this;
    }
    addSeparator() { return this; }
    setUseNativeMenu() { return this; }
    pick(title) { this.items.find(item => item.title.includes(title)).run(); }
    showAtPosition() { menus.push(this); }
    showAtMouseEvent() { menus.push(this); }
  }
  class SuggestModal extends Modal { setPlaceholder() {} setInstructions() {} }
  const globals = { window, document, activeDocument: document, navigator: window.navigator, getComputedStyle: el => window.getComputedStyle(el), requestAnimationFrame: run => setTimeout(run, 0), cancelAnimationFrame: clearTimeout,
    CSS: { escape: text => text }, createDiv: options => create("div", options), createSpan: options => create("span", options),
    createEl: create, createFragment: () => document.createDocumentFragment() };
  for (const name of ["HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLTextAreaElement", "HTMLSelectElement", "Element", "Node", "Event", "MouseEvent",
    "KeyboardEvent", "MutationObserver", "ResizeObserver", "IntersectionObserver"]) globals[name] = window[name];
  /** What has the keyboard. Nothing, if that element is gone or cannot be used any more. */
  const active = () => { const el = document.activeElement; return !el || el === document.body || el.disabled ? "" : text(el) || el.getAttribute("aria-label") || text(el.closest("label")) || el.tagName; };
  return { dom, window, document, globals, modals, menus, active, host: { Component, ItemView, Modal, Menu, Setting, PluginSettingTab, SuggestModal, FuzzySuggestModal: SuggestModal } };
}

/** What a person would read. */
const text = el => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (root, label) => [...root.querySelectorAll("button")].find(el => text(el).includes(label) || el.getAttribute("aria-label")?.includes(label));

module.exports = { page, text, button };
