import { TFolder } from "obsidian";
import type { App } from "obsidian";
import { notePlace } from "./otherVaults";

// None of these preferences travels in data.json. In particular, a copied
// calendar or a board-mode change is not permission to publish a Mac calendar.
const PRIVATE_KEY = "cdh-deal-hub:private-vault";
const MEMBER_KEY = "cdh-deal-hub:my-folder";
const MEMBER = /^([1-9]0)-([\p{L}\p{N}_.-]{1,48})$/u;
const SHARED = /^(?:cdh[ _-]?tech)$/i;

function memberFolders(root: TFolder): Map<string, string> {
  const result = new Map<string, string>();
  for (const folder of root.children) {
    if (!(folder instanceof TFolder)) continue;
    const match = MEMBER.exec(folder.name);
    if (match && !["Team", "Other", "all", "cross"].includes(match[2])) result.set(match[2], folder.name);
  }
  return result;
}

export class VaultProfile {
  readonly name: string;
  readonly team: boolean;
  readonly personal: boolean;
  readonly folders: Map<string, string>;
  readonly owner: string;
  readonly preferredOwner: string;
  readonly members: string[];
  readonly directProject: string;
  readonly directRoot: string;
  private readonly canonical = new Map<string, string>();

  constructor(private app: App) {
    const vault = app.vault;
    this.name = vault.getName();
    const root = vault.getRoot();
    const teamFolders = memberFolders(root);
    const mirror = vault.getAbstractFileByPath("CDH Team");
    this.team = SHARED.test(this.name) || teamFolders.size >= 2 || !!vault.getAbstractFileByPath("06-团队工作首页");
    this.folders = !this.team && mirror instanceof TFolder ? memberFolders(mirror) : teamFolders;
    this.preferredOwner = app.loadLocalStorage(MEMBER_KEY) || "";
    const members = Array.from(this.folders.keys()).sort((a, b) => this.folders.get(a)!.localeCompare(this.folders.get(b)!));
    const previous = members.find(member => this.folders.get(member)!.startsWith("20-"));
    this.owner = this.folders.has(this.preferredOwner) ? this.preferredOwner : previous ?? "Me";
    this.members = [this.owner, ...members.filter(m => m !== this.owner)];
    for (const member of this.members) this.canonical.set(member.toLowerCase(), member);

    // Existing private profiles use an owner-prefixed name. New installations
    // can opt in on any platform, including Windows, without renaming a vault.
    const legacy = !!previous && this.name === `${previous}<>Everything`;
    this.personal = !this.team && (legacy || app.loadLocalStorage(PRIVATE_KEY) === this.name);
    const direct = root.children.filter(f => f instanceof TFolder && /^0\. [\p{Script=Han}]{2,20}$/u.test(f.name) && f.name !== "0. 个人一级投资");
    this.directRoot = !this.team && direct.length === 1 && (this.personal || !!vault.getAbstractFileByPath("0. Eigen Partner")) ? direct[0].name : "";
    this.directProject = this.directRoot.slice(3);
  }

  get ownerRoot(): string { return this.folders.get(this.owner) ?? ""; }
  get teamDir(): string { return this.ownerRoot ? `${this.ownerRoot}/Hub Mobile` : ""; }
  get current(): boolean { return this.app.vault.getName() === this.name; }

  // A delayed click must still refer to the same vault, ownership and folder.
  matchesSetup(member = ""): boolean {
    const live = new VaultProfile(this.app);
    return live.name === this.name && live.team === this.team && live.personal === this.personal &&
      live.preferredOwner === this.preferredOwner && live.owner === this.owner && live.ownerRoot === this.ownerRoot &&
      (!member || (this.folders.has(member) && live.folders.get(member) === this.folders.get(member)));
  }

  authorizePrivate(): void {
    if (this.team || !this.matchesSetup()) throw new Error("库已变化或属于共享库，不能开启个人同步。");
    this.app.saveLocalStorage(PRIVATE_KEY, this.name);
    if (this.app.loadLocalStorage(PRIVATE_KEY) !== this.name) throw new Error("个人库确认未保存，请检查本机存储空间。");
  }

  selectOwner(member: string): void {
    if (!this.team || !this.matchesSetup(member) || !member) throw new Error("成员目录已变化，请重新加载插件。");
    this.app.saveLocalStorage(MEMBER_KEY, member);
    if (this.app.loadLocalStorage(MEMBER_KEY) !== member) throw new Error("成员目录未保存，请检查本机存储空间。");
    notePlace(this.app, new VaultProfile(this.app));
  }

  member(path: string, value?: unknown): string {
    const localPath = path.startsWith("CDH Team/") ? path.slice(9) : path;
    if (localPath.startsWith("06-团队工作首页/")) return "Team";
    if (localPath[2] === "-") {
      const folder = localPath.slice(0, localPath.indexOf("/"));
      const member = folder.slice(3);
      if (this.folders.get(member) === folder) return member;
    }
    return typeof value === "string" ? this.canonical.get(value.trim().toLowerCase()) ?? this.owner : this.owner;
  }

  tone(member: string): string {
    if (member === this.owner) return "self";
    return this.folders.get(member)?.slice(0, 2) ?? "team";
  }

  isDirect(path: string): boolean { return !!this.directRoot && path.startsWith(`${this.directRoot}/`); }

  canonicalCompany(value: string): string {
    const project = this.directProject;
    if (project && (value === `${project}科技` || value === project.replace(/工业$/, ""))) return project;
    return value;
  }
}
