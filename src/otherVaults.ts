import { Notice, type App } from "obsidian";
import type * as FS from "node:fs";
import type CdhDealHubPlugin from "./main";
import { mobile } from "./runtime";
import type { VaultProfile } from "./vaultProfile";

const PLACE = "cdh-deal-hub:place:v1";
/** Another vault on this computer that runs the hub. A shared one has `root`, the reader's own folder in it. */
export interface OtherVault { name: string; path: string; team: boolean; root: string }

const basePath = (app: App) => mobile ? "" : (app.vault.adapter as { getBasePath?(): string }).getBasePath?.() ?? "";

/** Tells the other vaults on this computer where this one is. Each vault writes only its own entry. */
export function notePlace(app: App, { name, team, owner, preferredOwner, ownerRoot }: VaultProfile): void {
  const path = basePath(app);
  // A folder that nobody has confirmed could be a colleague's.
  if (path) app.saveLocalStorage(PLACE, { name, path, team, root: owner === preferredOwner ? ownerRoot : "", at: Date.now() });
}

export function otherVaults(app: App): OtherVault[] {
  const here = basePath(app), latest = new Map<string, OtherVault & { at?: number }>();
  if (!here) return [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    if (!key.endsWith(`-${PLACE}`)) continue;
    try {
      const entry = JSON.parse(localStorage.getItem(key)!) as OtherVault & { at?: number }, { name, path, at = 0 } = entry;
      // A vault that was added to the host again has a new id. Its old entry stays.
      if (name && path && path !== here && at >= (latest.get(path)?.at ?? 0)) latest.set(path, entry);
    } catch { /* not an entry of the hub */ }
  }
  const { existsSync }: typeof FS = latest.size ? require("fs") : {};
  return [...latest.values()].filter(({ path, team, root }) => (!team || root) && existsSync(path)).map(({ name, path, team, root }) => ({ name, path, team, root }));
}

/** Where a filed note also goes. A tick is for one task: what gets into a shared vault is there for everyone to read. */
export class CopyChoice {
  /** As the line with the tick says it. */
  private readonly on = new Map<string, OtherVault>();
  private readonly boxes = new Map<string, HTMLInputElement>();
  private row?: HTMLElement;
  private shown = "";
  private changed?: () => void;
  constructor(private plugin: CdhDealHubPlugin) {}

  get names(): string[] { return [...this.on.values()].map(({ name }) => name); }

  draw(host: HTMLElement, changed?: () => void): HTMLElement {
    this.row = host.createDiv({ cls: "cdh-also", attr: { title: "助手归档后，把笔记在那个库里也存一份。只新增，不改动那边已有的文件。" } });
    this.changed = changed;
    this.shown = "";
    this.refresh();
    return this.row;
  }

  /** A tick goes when its line would say something else. */
  refresh(): void {
    const { app, profile } = this.plugin;
    // With the board of the other kind the task files into folders of that kind.
    const vaults = (this.plugin.getVaultMode() === "general") === profile.team ? [] : otherVaults(app), shown = JSON.stringify(vaults);
    for (const [path, old] of this.on) if (!vaults.some(vault => JSON.stringify(vault) === JSON.stringify(old))) this.on.delete(path);
    if (this.row && shown !== this.shown) {
      this.shown = shown;
      this.row.empty();
      this.boxes.clear();
      for (const vault of vaults) {
        const { name, path, team, root } = vault, label = this.row.createEl("label"), box = label.createEl("input", { type: "checkbox", attr: { "data-at": `also:${path}` } });
        this.boxes.set(path, box);
        box.addEventListener("change", () => { if (box.checked) this.on.set(path, vault); else this.on.delete(path); this.changed?.(); });
        label.createSpan({ text: `归档后「${name}」也放一份` });
        if (team) label.createSpan({ cls: "cdh-muted-text", text: `${root}/，同事可见` });
      }
    }
    for (const [path, box] of this.boxes) box.checked = this.on.has(path);
  }

  /** The ticked vaults, or undefined when a line no longer says where the note would go. */
  check(): OtherVault[] | undefined {
    const count = this.on.size;
    this.refresh();
    if (this.on.size === count) return [...this.on.values()];
    this.clear();
    new Notice("另一个库的位置或成员目录已变化，没有交出。请重新勾选。");
  }

  clear(): void {
    this.on.clear();
    this.refresh();
    this.changed?.();
  }
}
