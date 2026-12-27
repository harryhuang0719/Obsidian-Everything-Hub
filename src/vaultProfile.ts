import { TFolder } from "obsidian";
import type { App } from "obsidian";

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

  authorizePrivate(): void {
    if (this.team || !this.current || memberFolders(this.app.vault.getRoot()).size >= 2) throw new Error("共享库不能开启个人同步。");
    this.app.saveLocalStorage(PRIVATE_KEY, this.name);
  }

  selectOwner(member: string): void {
    if (!this.folders.has(member)) throw new Error("未找到对应的成员目录。");
    this.app.saveLocalStorage(MEMBER_KEY, member);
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
