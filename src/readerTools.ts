import { setIcon } from "obsidian";
import { ReaderFind } from "./readerFind";

export function iconButton(host: HTMLElement, cls: string, label: string, icon: string, action: () => void): HTMLButtonElement {
  const button = host.createEl("button", { cls, attr: { "aria-label": label, title: label } });
  setIcon(button, icon);
  button.addEventListener("click", action);
  return button;
}

interface Section { label: string; heading: HTMLElement }
export interface Destination { column: number; heading?: HTMLElement }

/** Repeated labels have no automatic partner, even if their ordinals match. */
export function pairedSections(left: string[], right: string[]): Map<number, number> {
  const unique = (titles: string[]) => {
    const found = new Map<string, number>();
    titles.forEach((value, i) => {
      const key = value.trim().normalize("NFC");
      if (key) found.set(key, found.has(key) ? -1 : i);
    });
    return found;
  };
  const other = unique(right), pairs = new Map<number, number>();
  for (const [label, a] of unique(left)) {
    const b = other.get(label);
    if (a >= 0 && b !== undefined && b >= 0) pairs.set(a, b);
  }
  return pairs;
}

function visibleSection(body: HTMLElement, rows: Section[]): number {
  const top = body.getBoundingClientRect().top + 24;
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (hi + lo) >>> 1;
    if (rows[mid].heading.getBoundingClientRect().top <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Derive the outline from the exact visible titles, including link aliases.
 * Targets are elements, never searches by label. */
export function showContents(host: HTMLElement, bodies: HTMLElement[], jump: (targets: Destination[]) => void): void {
  const columns = bodies.map(body => Array.from(body.querySelectorAll<HTMLElement>(".cdh-note-heading-line"),
    heading => ({ heading, label: heading.textContent!.trim() })));
  const current = columns.map((rows, i) => visibleSection(bodies[i], rows));
  const limited = bodies.map(body => !!body.querySelector("[data-outline-limited]"));
  const pairs = bodies.length === 2 && !limited.includes(true) ?
    pairedSections(columns[0].map(row => row.label), columns[1].map(row => row.label)) : new Map<number, number>();
  const reverse = new Map(Array.from(pairs, ([a, b]) => [b, a]));
  columns.forEach((rows, column) => {
    const name = bodies[column].getAttribute("aria-label")!;
    const group = host.createDiv({ cls: "cdh-outline-column", attr: { role: "navigation", "aria-label": `${name} · 目录` } });
    const head = group.createDiv({ cls: "cdh-outline-head" });
    head.createEl("strong", { text: name, attr: { title: name } });
    if (limited[column]) head.createSpan({ text: "仅前 256 节", cls: "cdh-muted-text" });
    const top = head.createEl("button", { text: "回到篇首", cls: "cdh-link-btn cdh-outline-top" });
    top.addEventListener("click", () => jump([{ column }]));
    if (!rows.length) {
      group.createDiv({ cls: "cdh-outline-empty", text: "这篇笔记没有可用的标题，可用「查找」定位正文。" });
      return;
    }
    const list = group.createDiv({ cls: "cdh-outline-list" });
    const matches = column ? reverse : pairs;
    rows.forEach(({ heading, label }, index) => {
      const item = list.createDiv({ cls: "cdh-outline-item" });
      const button = item.createEl("button", { cls: "cdh-outline-jump", attr: { title: label } });
      const level = heading.getAttribute("aria-level")!;
      button.dataset.level = level;
      button.createSpan({ text: String(index + 1), cls: "cdh-section-number", attr: { "aria-hidden": "true" } });
      button.createSpan({ text: label });
      if (index === current[column]) button.setAttribute("aria-current", "location");
      const here = { column, heading };
      button.addEventListener("click", () => jump([here]));
      const twin = matches.get(index);
      if (twin !== undefined) {
        const together = iconButton(item, "cdh-ghost-btn cdh-outline-pair", `两篇都跳到「${label}」`, "columns-2", () =>
          jump([here, { column: 1 - column, heading: columns[1 - column][twin].heading }]));
        together.createSpan({ text: "两篇" });
      }
    });
    list.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const item = (event.target as HTMLElement).closest(".cdh-outline-item");
      if (!item) return;
      event.preventDefault();
      const next = event.key === "ArrowDown" ? item.nextElementSibling : item.previousElementSibling;
      next?.querySelector<HTMLButtonElement>(".cdh-outline-jump")?.focus();
    });
  });
}

export function showFind(host: HTMLElement, bodies: HTMLElement[], activate: (index: number) => void,
  done: () => void, initial: string): (keep: boolean) => void {
  const win = host.ownerDocument.defaultView!;
  const search = new ReaderFind(bodies, activate);
  const input = host.createEl("input", { type: "search", cls: "cdh-text-input cdh-read-query", placeholder: bodies.length === 2 ? "查找两篇正文" : "查找正文",
    attr: { "aria-label": "在当前正文内查找", maxlength: "120", autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "search" } });
  const counts = bodies.length === 2 ? bodies.map((body, i) => {
    const label = body.getAttribute("aria-label")!.replace(/\.md$/i, "");
    const btn = host.createEl("button", { cls: "cdh-read-count", attr: { title: `跳到「${label}」的第一处` } });
    btn.createSpan({ text: label });
    const count = btn.createSpan();
    btn.addEventListener("click", () => { search.firstIn(i); update(); });
    return { btn, count };
  }) : [];
  const tally = host.createSpan({ cls: "cdh-read-tally", attr: { role: "status", "aria-live": "polite" } });
  const move = (delta: number) => {
    if (run() && delta > 0) return;
    search.move(delta);
    update();
  };
  const prev = iconButton(host, "cdh-ghost-btn cdh-read-prev", "上一处 · Shift + Enter", "chevron-up", () => move(-1));
  const next = iconButton(host, "cdh-ghost-btn cdh-read-next", "下一处 · Enter", "chevron-down", () => move(1));
  host.createEl("button", { cls: "cdh-link-btn cdh-read-done", text: "完成" }).addEventListener("click", done);
  let timer: number | undefined, last = "";
  const update = () => {
    const { current, count } = search;
    prev.disabled = next.disabled = !count;
    tally.setText(count ? `${current}/${count}` : last ? "未找到" : "");
    counts.forEach(({ btn, count: number }, index) => {
      const n = search.countIn(index);
      btn.disabled = !n;
      btn.classList.toggle("is-hit", count > 0 && (current <= search.countIn(0) ? 0 : 1) === index);
      number.setText(String(n));
    });
  };
  const run = () => {
    win.clearTimeout(timer);
    const term = input.value.trim();
    if (term === last) return false;
    last = term;
    search.search(term);
    update();
    return true;
  };
  const queue = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(run, 90);
  };
  input.addEventListener("compositionstart", () => win.clearTimeout(timer));
  input.addEventListener("compositionend", queue);
  input.addEventListener("input", e => { if (!(e as InputEvent).isComposing) queue(); });
  input.addEventListener("keydown", e => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.stopPropagation(); e.preventDefault();
    move(e.shiftKey ? -1 : 1);
  });
  host.addEventListener("mousedown", e => {
    if (e.button === 0 && host.ownerDocument.activeElement === input && (e.target as Element).closest("button")) e.preventDefault();
  });
  const resize = new ResizeObserver(() => search.reflow());
  for (const body of bodies) resize.observe(body);
  input.value = initial;
  if (!run()) update();
  input.focus({ preventScroll: true });
  if (initial) input.select();
  return keep => {
    resize.disconnect();
    win.clearTimeout(timer);
    if (keep) search.reflow(true);
    search.clear();
  };
}
