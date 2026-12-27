import { App, Modal, Notice, TFile, TFolder, normalizePath } from "obsidian";
import type { VaultProfile } from "./vaultProfile";
import { portableName, PROJECT_IMAGES } from "./runtime";
import {
  BOARD_STAGE_META,
  BoardStage,
  CompanyEntity,

  MemberId,
} from "./types";

export interface PlannedFileMove {
  file: TFile;
  fromPath: string;
  toPath: string;
  member: MemberId;
  selected: boolean;
}

/** Only files in an identified member root may be offered for moving. */
export function buildCompanyMovePlan(
  app: App,
  company: CompanyEntity,
  targetStage: BoardStage,
  profile: VaultProfile
): PlannedFileMove[] {
  const meta = BOARD_STAGE_META[targetStage];
  const targetBucketFolder = meta.folderName;
  const companyFolder = `【${portableName(company.name)}】`;

  const allPaths = new Map<string, MemberId>();
  for (const n of company.notes) {
    if (n.bucket === "weekly_pb" || n.bucket === "research" || n.bucket === "internal") continue;
    allPaths.set(n.path, n.member);
  }
  for (const a of company.attachments) {
    // Images are indexed for preview only; keep the move plan's original scope.
    if (PROJECT_IMAGES.has(a.ext)) continue;
    if (a.bucket === "weekly_pb" || a.bucket === "research" || a.bucket === "internal") continue;
    allPaths.set(a.path, a.member);
  }

  const moves: PlannedFileMove[] = [];

  for (const [fromPath, member] of allPaths.entries()) {
    const af = app.vault.getAbstractFileByPath(fromPath);
    if (!(af instanceof TFile)) continue;

    // Already inside target bucket folder? Skip!
    if (fromPath.includes(`/${targetBucketFolder}/`)) continue;

    const root = profile.folders.get(member);
    if (!profile.team || !root || !fromPath.startsWith(`${root}/`)) continue;
    let destDir: string;

    if (targetBucketFolder === "02-项目储备" && /^(20|30)-/.test(root)) {
      const sec = portableName(company.sector || "Others");
      destDir = company.subsector
        ? `${root}/${targetBucketFolder}/${sec}/${portableName(company.subsector)}/${companyFolder}`
        : `${root}/${targetBucketFolder}/${sec}/${companyFolder}`;
    } else {
      destDir = `${root}/${targetBucketFolder}/${companyFolder}`;
    }

    const toPath = normalizePath(`${destDir}/${af.name}`);
    if (toPath === fromPath) continue;

    moves.push({
      file: af,
      fromPath,
      toPath,
      member,
      selected: member === profile.owner && root === profile.ownerRoot,
    });
  }

  return moves;
}

async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  const parts = filePath.split("/");
  parts.pop();
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(cur);
    if (!existing) {
      await app.vault.createFolder(cur);
    }
  }
}

export async function executeFileMoves(
  app: App,
  moves: PlannedFileMove[]
): Promise<{ moved: number; skipped: number }> {
  let moved = 0;
  let skipped = 0;
  const candidateEmptyFolders = new Set<string>();

  for (const m of moves) {
    if (!m.selected) continue;
    try {
      const existingTarget = app.vault.getAbstractFileByPath(m.toPath);
      if (existingTarget) {
        skipped++;
        continue;
      }
      const parent = m.file.parent;
      if (parent) candidateEmptyFolders.add(parent.path);

      await ensureParentFolder(app, m.toPath);
      // Uses Obsidian's fileManager.renameFile so ALL [[wikilinks]] update automatically!
      await app.fileManager.renameFile(m.file, m.toPath);
      moved++;
    } catch (err) {
      console.error("[CDH Deal Hub] Failed to move file:", m.fromPath, err);
      skipped++;
    }
  }

  // Clean up now-empty 【Company】 folders safely
  for (const folderPath of candidateEmptyFolders) {
    const f = app.vault.getAbstractFileByPath(folderPath);
    if (f instanceof TFolder && f.children.length === 0 && f.name.includes("【")) {
      try {
        await app.vault.delete(f);
      } catch {
        // ignore
      }
    }
  }

  return { moved, skipped };
}

export class FolderMoveConfirmModal extends Modal {
  private company: CompanyEntity;
  private targetStage: BoardStage;
  private moves: PlannedFileMove[];
  private onCompleted: () => void;

  constructor(
    app: App,
    company: CompanyEntity,
    targetStage: BoardStage,
    moves: PlannedFileMove[],
    onCompleted: () => void
  ) {
    super(app);
    this.company = company;
    this.targetStage = targetStage;
    this.moves = moves;
    this.onCompleted = onCompleted;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("cdh-move-modal");

    const meta = BOARD_STAGE_META[this.targetStage];

    contentEl.createEl("h3", {
      text: `同步移动「${this.company.name}」到 ${meta.folderName}`,
      cls: "cdh-modal-title",
    });

    contentEl.createDiv({
      text: "仅移动勾选的文件。默认只选本人目录的文件，同事的文件需逐个勾选。取消不影响看板阶段。",
      cls: "cdh-modal-desc",
    });

    // List of planned moves with checkboxes
    const listEl = contentEl.createDiv({ cls: "cdh-move-list" });
    const countBtnText = () => {
      const n = this.moves.filter((m) => m.selected).length;
      return `确认移动 ${n} 个文件并更新双链`;
    };

    let confirmBtn!: HTMLButtonElement;

    for (const m of this.moves) {
      const row = listEl.createDiv({ cls: "cdh-move-row" });
      const cb = row.createEl("input", { type: "checkbox", attr: { "aria-label": `移动 ${m.fromPath}` } });
      cb.checked = m.selected;
      cb.addEventListener("change", () => {
        m.selected = cb.checked;
        confirmBtn.setText(countBtnText());
        confirmBtn.disabled = this.moves.filter((x) => x.selected).length === 0;
      });

      const info = row.createDiv({ cls: "cdh-move-info" });
      const line1 = info.createDiv({ cls: "cdh-move-from" });
      line1.createSpan({
        text: m.member,
        cls: "cdh-member-pill",
      });
      line1.createSpan({ text: m.fromPath });
      info.createDiv({ text: `→ ${m.toPath}`, cls: "cdh-move-to" });
    }

    const foot = contentEl.createDiv({ cls: "cdh-modal-footer" });
    const cancelBtn = foot.createEl("button", { text: "取消", cls: "cdh-btn-secondary" });
    cancelBtn.addEventListener("click", () => this.close());

    confirmBtn = foot.createEl("button", {
      text: countBtnText(),
      cls: "cdh-btn-primary",
    });
    confirmBtn.disabled = this.moves.filter((x) => x.selected).length === 0;

    confirmBtn.addEventListener("click", async () => {
      confirmBtn.disabled = true;
      confirmBtn.setText("移动中…");
      listEl.inert = true;
      cancelBtn.disabled = true;
      const { moved, skipped } = await executeFileMoves(this.app, this.moves);
      new Notice(
        `已移动 ${moved} 个文件到 ${meta.folderName}${skipped ? `（${skipped} 个同名或移动失败）` : ""}`
      );
      this.close();
      if (moved > 0) this.onCompleted();
    });
  }
}
