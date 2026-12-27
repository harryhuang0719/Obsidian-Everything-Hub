import { setIcon } from "obsidian";

export type Direction = -1 | 1;

/** A modal owns one short trail. Entries are locations, never document
 * content, graph objects, DOM subtrees or snapshots of the vault. */
export class VisitTrail<T extends { label: string }> {
  private past: T[] = [];
  private future: T[] = [];
  private back?: HTMLButtonElement;
  private next?: HTMLButtonElement;

  constructor(private changed?: () => void) {}

  push(here: T): void {
    this.past.push(here);
    if (this.past.length > 32) this.past.shift();
    this.future.length = 0;
    this.refresh();
  }

  peek(direction: Direction, distance = 1): T | undefined {
    return (direction < 0 ? this.past : this.future).at(-distance);
  }

  step(direction: Direction, here: T, available?: (place: T) => boolean, distance = 1): T | undefined {
    const source = direction < 0 ? this.past : this.future;
    const destination = direction < 0 ? this.future : this.past;
    let target: T | undefined;
    while (source.length && distance > 0) {
      const candidate = source.pop()!;
      if (available && !available(candidate)) continue;
      destination.push(target ?? here);
      target = candidate;
      distance--;
    }
    this.refresh();
    return target;
  }

  mount(parent: HTMLElement, go: (direction: Direction) => void): void {
    const button = (direction: Direction) => {
      const el = parent.createEl("button", { cls: `cdh-visit ${direction < 0 ? "cdh-visit-back" : "cdh-visit-next"}` });
      setIcon(el, direction < 0 ? "arrow-left" : "arrow-right");
      el.addEventListener("click", () => go(direction));
      return el;
    };
    this.back = button(-1);
    this.next = button(1);
    this.refresh();
  }

  private refresh(): void {
    const update = (button: HTMLButtonElement | undefined, direction: Direction) => {
      if (!button) return;
      const target = this.peek(direction);
      const action = direction < 0 ? "后退" : "前进";
      button.disabled = !target;
      button.title = target ? `${action}：${target.label}` : action;
      button.setAttribute("aria-label", button.title);
    };
    update(this.back, -1);
    update(this.next, 1);
    this.changed?.();
  }
}

export function historyKeys(root: HTMLElement, go: (direction: Direction) => void): void {
  root.addEventListener("keydown", event => {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing || event.defaultPrevented ||
        (event.target as Element).closest("input,textarea,select,[contenteditable=true]")) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    go(event.key === "ArrowLeft" ? -1 : 1);
  });
}
