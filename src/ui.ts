import { setIcon } from "obsidian";

export function localDay(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Custom rows contain block content. Do not steal keys from controls within the row. */
export function actionable(el: HTMLElement, label?: string): void {
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  if (label) el.setAttribute("aria-label", label);
  el.addEventListener("keydown", (event) => {
    if (event.target !== el || event.isComposing || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) el.dispatchEvent(new MouseEvent("click", {
      bubbles: true, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey,
    }));
  });
}

/** Bound the DOM to one page, leaving any preceding heading or controls in place. */
export function renderBatch<T>(
  host: HTMLElement, items: readonly T[], size: number, render: (item: T, index: number) => void,
  onPage?: (page: number) => void, initialPage = 1
): void {
  const pages = Math.ceil(items.length / size);
  if (!pages) return;
  const anchor = host.lastElementChild;
  let page = Math.min(initialPage, pages);
  const draw = () => {
    const end = Math.min(page * size, items.length);
    for (let i = (page - 1) * size; i < end; i++) render(items[i], i);
  };
  draw();
  if (pages === 1) return;
  const pager = host.createDiv({ cls: "cdh-pager", attr: { role: "group", "aria-label": "翻页" } });
  const back = pager.createEl("button", { cls: "cdh-page-btn", attr: { "aria-label": "上一页" } });
  setIcon(back, "chevron-left");
  const jump = pager.createEl("input", {
    cls: "cdh-page-number", type: "number", attr: { min: "1", max: String(pages), "aria-label": "页码", title: "输入页码后按回车跳转" },
  });
  pager.createSpan({ text: `/ ${pages}`, cls: "cdh-muted-text" });
  const next = pager.createEl("button", { cls: "cdh-page-btn", attr: { "aria-label": "下一页" } });
  setIcon(next, "chevron-right");
  const update = () => {
    jump.value = String(page);
    back.disabled = page === 1;
    next.disabled = page === pages;
  };
  const go = (value: number) => {
    const target = Number.isInteger(value) ? Math.max(1, Math.min(value, pages)) : page;
    if (target === page) { update(); return; }
    page = target;
    onPage?.(page);
    while (host.lastElementChild && host.lastElementChild !== anchor) host.lastElementChild.remove();
    draw();
    host.appendChild(pager);
    update();
    const first = (anchor ? anchor.nextElementSibling : host.firstElementChild) as HTMLElement;
    const focus = first.matches("[tabindex='0'],button") ? first : first.querySelector<HTMLElement>("button,[tabindex='0']");
    focus?.focus({ preventScroll: true });
    const lane = host.closest<HTMLElement>(".cdh-kanban-list");
    if (lane && !lane.closest(".is-phone-list")) lane.scrollTop = 0;
    else first.scrollIntoView({ block: "start", inline: "nearest" });
  };
  back.addEventListener("click", () => go(page - 1));
  next.addEventListener("click", () => go(page + 1));
  jump.addEventListener("focus", () => jump.select());
  jump.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      go(jump.valueAsNumber);
    } else if (event.key === "Escape") {
      event.stopPropagation();
      update();
    }
  });
  jump.addEventListener("blur", update);
  update();
}
