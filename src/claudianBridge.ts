import { App, Notice, WorkspaceLeaf } from "obsidian";
import { CalendarEventItem } from "./calendarService";
import { CompanyEntity, VaultMode } from "./types";

import { mobile } from "./runtime";
import type { OtherVault } from "./otherVaults";
import { FOLDER_PAIRS } from "./projectNotes";
import type { VaultProfile } from "./vaultProfile";

export type AiAssistantTarget = "claudian" | "codex";

interface InternalApp extends App {
  commands?: {
    executeCommandById(id: string): boolean;
  };
  plugins?: {
    enabledPlugins?: Set<string>;
  };
}

function getClaudianCommandId(app: App): string | null {
  const enabled = (app as InternalApp).plugins?.enabledPlugins;
  if (enabled?.has("realclaudian")) return "realclaudian:open-view";
  if (enabled?.has("claudian")) return "claudian:open-view";
  return null;
}

/** Claudian, unless the Codex panel is the only one there. */
export function installedAssistant(app: App): AiAssistantTarget {
  return !getClaudianCommandId(app) && (app as InternalApp).plugins?.enabledPlugins?.has("codex-panel") ? "codex" : "claudian";
}

function findAssistantLeaf(app: App, target: AiAssistantTarget): WorkspaceLeaf | null {
  const typeCandidates =
    target === "claudian"
      ? ["claudian-view", "claudian"]
      : ["codex-panel", "codex-panel-view"];

  for (const vt of typeCandidates) {
    const leaves = app.workspace.getLeavesOfType(vt);
    if (leaves.length > 0) return leaves[0];
  }

  let matched: WorkspaceLeaf | null = null;
  app.workspace.iterateAllLeaves((leaf) => {
    if (matched) return;
    const vt = leaf.view.getViewType().toLowerCase();
    if (target === "claudian" && vt.includes("claudian")) matched = leaf;
    if (target === "codex" && vt.includes("codex")) matched = leaf;
  });
  return matched;
}

/** Several chats stay in the page. Only the one on screen may receive a prompt. */
function onScreen<T extends HTMLElement>(root: HTMLElement, selector: string): T | undefined {
  const view = root.ownerDocument.defaultView!;
  return Array.from(root.querySelectorAll<T>(selector)).find(el => {
    for (let e: HTMLElement | null = el; e && e !== root; e = e.parentElement) if (view.getComputedStyle(e).display === "none") return false;
    return true;
  });
}

/** Enter that is still down from the button would press the next one that gets the focus, or send what has just been filled in. */
function ignoreHeldKey(doc: Document): void {
  const seen = (event: KeyboardEvent) => {
    if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); }
    else doc.removeEventListener("keydown", seen, true); // the reader has let go and presses a key anew
  };
  doc.addEventListener("keydown", seen, true);
}

/** Undefined while there is no input box yet. False when it must be left alone. */
function tryInjectIntoLeaf(leaf: WorkspaceLeaf, text: string): boolean | undefined {
  const root = leaf.view.containerEl;
  if (!root) return;

  // 1. Claudian 2.3+ (CodeMirror 6 contenteditable composer)
  const cmContent = onScreen(root, ".claudian-composer-editor .cm-content, .cm-content[contenteditable='true'], [role='textbox'][contenteditable='true']");
  if (cmContent) {
    // CodeMirror can render a non-empty placeholder inside an empty editor.
    if (cmContent.textContent?.trim()) {
      if (!cmContent.querySelector(".cm-placeholder")) return false;
      const content = cmContent.cloneNode(true) as HTMLElement;
      content.querySelectorAll(".cm-placeholder").forEach(el => el.remove());
      if (content.textContent?.trim()) return false;
    }
    cmContent.focus();
    const sel = root.ownerDocument.getSelection();
    if (sel) {
      const range = root.ownerDocument.createRange();
      range.selectNodeContents(cmContent);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return root.ownerDocument.execCommand("insertText", false, text);
  }
  // Since 2.3.58 the editor is built when its plain box first receives the focus.
  const asleep = onScreen(root, ".claudian-composer-editor[role='textbox']");
  if (asleep) { asleep.focus(); return; }

  // 2. Claudian 2.0.x & Codex Panel standard textarea
  const textarea = onScreen<HTMLTextAreaElement>(root, "textarea");
  if (!textarea) return;
  // In its "!" mode Claudian 2.0 hands the whole box to a shell on Enter.
  if (textarea.value.trim() || textarea.closest(".claudian-input-bang-bash-mode")) return false;
  textarea.focus();
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (nativeSetter) nativeSetter.call(textarea, text);
  else textarea.value = text;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

export async function sendPromptToAssistant(
  app: App,
  prompt: string,
  target: AiAssistantTarget = "claudian"
): Promise<boolean> {
  if (mobile) return false;
  ignoreHeldKey(activeDocument);
  const internal = app as InternalApp;
  const label = target === "claudian" ? "Claudian" : "Codex Panel";

  const copyInstead = async (reason: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      new Notice(`${reason} 提示词已复制，请在空白输入框中粘贴。`);
    } catch {
      new Notice(`${reason} 无法复制提示词，请检查剪贴板权限后重试。`);
    }
    return false;
  };

  const cmdId =
    target === "claudian"
      ? getClaudianCommandId(app) || "realclaudian:open-view"
      : "codex-panel:open-panel";

  const open = findAssistantLeaf(app, target);
  if (open) app.workspace.revealLeaf(open);
  else if (!internal.commands?.executeCommandById(cmdId) && !(target === "claudian" && internal.commands?.executeCommandById("claudian:open-view"))) {
    return copyInstead(`未检测到 ${label}。`);
  }
  // A panel builds its input box some time after it opens.
  let filled: boolean | undefined;
  for (const until = Date.now() + 1000; filled === undefined && Date.now() < until;) {
    await new Promise(done => setTimeout(done, 50));
    const leaf = findAssistantLeaf(app, target);
    if (!leaf) continue;
    filled = tryInjectIntoLeaf(leaf, prompt);
    if (filled) ignoreHeldKey(leaf.view.containerEl.ownerDocument); // it can be in another window
  }
  if (filled) {
    new Notice(`已将任务填入 ${label} 输入框（可直接按 Enter 发送）`);
    return true;
  }

  return copyInstead(`${label} 输入框不可用或已有草稿，未覆盖原文。`);
}

export function openClaudianSidebar(app: App): void {
  if (mobile) return;
  const internal = app as InternalApp;
  const existing = findAssistantLeaf(app, "claudian");
  if (existing) {
    app.workspace.revealLeaf(existing);
    return;
  }
  const cmdId = getClaudianCommandId(app);
  const ok =
    (cmdId && internal.commands?.executeCommandById(cmdId)) ||
    internal.commands?.executeCommandById("realclaudian:open-view") ||
    internal.commands?.executeCommandById("claudian:open-view");
  if (!ok) {
    new Notice("未检测到已启用的 Claudian 插件。");
  }
}

const RECORDING = /\.(?:m4a|webm|mp3|wav|ogg|opus|aac|flac|mp4)$/i;
interface Filing { profile: VaultProfile; mode?: VaultMode; copies?: readonly OtherVault[] }

/** How a file is put away in this vault. The path in `source` is how the inbox knows later what has been filed. */
function filingRules({ profile: { owner, ownerRoot }, mode }: Filing, paths: readonly string[]): string[] {
  const memberDir = ownerRoot ? `${ownerRoot}/` : "";
  const originals = [
    "- 先查库里是否已有用同一件原件整理的笔记；有就不要重复建档，把原件的完整路径补进那篇的 `source` 属性。那篇在同事目录或同步来的镜像（如 `CDH Team/`）里的，不要改动，汇报时写明。",
    ...(paths.some(path => RECORDING.test(path)) ? ["- 录音先找库里已有的转写；没有就用本机工具转写，不要上传到外部服务。转写不了的说明原因，不要补写内容。"] : []),
    "- 不要删除原件。录音、PDF 等留在原处的文件，在归档笔记的 `source` 属性里写明上面列出的完整路径；文字速记可以直接移到目标目录。",
  ];
  if (mode === "general") return [
    "- 请先读取上述文件，判断属于 Eigen Partner (`0. Eigen Partner/`)、量化研究 (`0. Quant Everything/` 或 `OpenClaw/`)、投资项目 (`Active Deals/`、`Deal Pipeline/`、`Portfolio/`)、开发工具 (`0. Coding Everything/`) 还是日常事务 (`Daily Mundane/`)，并归入对应子目录。",
    ...originals,
    `- 补全规范 YAML Frontmatter：\`title\`、\`date\`、\`type\`、\`owner: ${owner}\`、\`sector\`、\`tags\`（若为公司/项目补充 \`company\`、\`participants\`）。`,
    "- 正文结构清晰、保留关键数字与结论，不臆造事实；完成后汇报最终归档路径与核心摘要。",
  ];
  return [
    `- 请先读取上述文件，再检查 \`${memberDir}\` 下是否已有该公司或同赛道目录（如存在请直接归入同目录并保持命名一致：\`【公司名】- YYYYMMDD - 简短主题.md\`）。`,
    ...originals,
    `- 补全标准 YAML Frontmatter：\`title\`、\`date\`、\`company\`、\`sector\`、\`subsector\`、\`type\`、\`owner: ${owner}\`、\`participants\`、\`tags\`、\`review_status\`。`,
    "- 正文按投资纪要结构整理：核心结论 / 公司与团队 / 技术与产品 / 客户与订单 / 财务与融资估值 / 风险与下一步核实事项（数字和未核实口径明确标出，不臆造）。",
    "- 归档完成后，顺手更新对应目录的 `索引.md`（若存在），并在最后汇报归档路径和核心摘要。",
  ];
}

/** What goes into another vault once the note is filed here. The note names its original with the vault in front: the inbox there would take a bare path for a file of its own. */
function copyRules({ profile, copies = [] }: Filing): string[] {
  return copies.flatMap(({ name, path, team, root }) => {
    const pairs = team && profile.team ? [`\`${profile.ownerRoot}/\` → \`${root}/\`，下级目录相同`]
      : FOLDER_PAIRS.map(([shared, own]) => team ? `\`${own}/\` → \`${root}/${shared}/\`` : `\`${profile.ownerRoot}/${shared}/\` → \`${own}/\``);
    return ["", `【「${name}」也放一份】`,
      `- 在本库归档完成后，把这次新建的归档笔记在 \`${path}\` 里再放一份，文件名和 \`date\` 不变。${team ? `那是共享库，同事看得到，只在 \`${root}/\` 里查找和写入。` : ""}`,
      "- 补进本库已有笔记的，那篇不放，汇报时写明。",
      `- ${!team && !profile.team ? "放进和本库相同的目录" : `对应目录：${pairs.join("，")}。归入其他目录的笔记（个人事务等）不放，汇报时写明`}。项目和赛道目录沿用那边已有的，没有才新建；不要新建一级目录。`,
      `- 只新增。不要改动、移动或删除那边已有的文件，\`索引.md\` 也不更新。那边已有同名文件或同一场会的笔记${team ? "" : "（包括 `CDH Team/` 镜像里的）"}，就不再放，汇报时写明是哪一篇。`,
      "- 笔记正文引用的 PDF 和图片一起放，只限收件箱和上面这些目录里的；放过去的，属性和链接都写那边的路径。",
      `- 录音和其他没有一起放的原件留在本库，那篇的 \`source\` 一类属性写成 \`${profile.name}/\` 加原来的完整路径，只写文字，不做链接。`,
      `- 其余链接改成那边的路径，那边没有的改成纯文字${team ? "，指向上面这些目录以外的，连笔记名一起去掉" : ""}；标签和其他属性按那边同目录笔记的写法。`,
      "- 目录不存在或写不进去，就停在这一步并说明原因，不要改权限，也不要换别的位置。最后列出两个库里的路径。"];
  });
}

/** One task for files that have been waiting. Unlike an upload they need not belong together. */
export function buildInboxPrompt({ files, ...filing }: Filing & { files: readonly { path: string; date: string; beside?: readonly string[] }[] }): string {
  const several = files.length > 1;
  return [
    `请把收件箱里的这${several ? ` ${files.length} ` : ""}件资料按当前${filing.mode === "general" ? "个人库" : "团队库"}规范整理并归档：`,
    "",
    "【待处理文件】",
    ...files.map(({ path, date, beside }) => `- \`${path}\`（${date}${beside?.length ? `，同一天已有 ${beside.map(note => `\`${note}\``).join("、")}` : ""}）`),
    "",
    "【归档要求】",
    ...(several ? ["- 逐件处理，完成一件再开始下一件；同一场会议的录音、转写和要点合成一篇。没有正文的跳过。"] : []),
    ...(files.some(file => file.beside?.length) ? ["- 标了「同一天已有」的，先和那篇对照：是同一场会就把缺的内容补进那篇，在它的 `source` 属性里补上原件，不另建笔记。那篇在同事目录或同步来的镜像（如 `CDH Team/`）里的，不要改动，照常单独归档，在新笔记里链接那篇。不是同一场的，也单独归档。"] : []),
    ...filingRules(filing, files.map(file => file.path)),
    ...(several ? ["- 最后列出每件原件归档到哪里，没有完成的写明原因。"] : []),
    ...copyRules(filing),
  ].join("\n");
}

export function buildArchivalPrompt(params: {
  profile: VaultProfile;
  savedPaths: string[];
  mode?: VaultMode;
  company?: string;
  bucketFolder?: string;
  date?: string;
  extraInstruction?: string;
  copies?: readonly OtherVault[];
}): string {
  const isGeneral = params.mode === "general";
  const memberDir = params.profile.ownerRoot ? `${params.profile.ownerRoot}/` : "";

  const lines: string[] = [
    isGeneral
      ? "请帮我将刚上传的笔记/资料按当前个人库规范整理并归档："
      : "请帮我将刚上传的会议资料/笔记按当前团队库规范整理并归档：",
    "",
    "【待处理文件】",
    ...params.savedPaths.map((p) => `- \`${p}\``),
    "",
    "【归档要求】",
  ];

  if (params.company) lines.push(`- 关联项目/主题：${params.company}`);
  if (params.date) lines.push(`- 日期：${params.date}`);
  if (params.bucketFolder) {
    lines.push(
      isGeneral
        ? `- 目标目录：\`${params.bucketFolder}/\``
        : `- 目标栏目：\`${memberDir}${params.bucketFolder}/\``
    );
  }

  lines.push(...filingRules(params, params.savedPaths), ...copyRules(params));

  if (params.extraInstruction?.trim()) {
    lines.push("", `【额外重点要求】\n${params.extraInstruction.trim()}`);
  }

  return lines.join("\n");
}

export function buildCompanyBriefPrompt(comp: CompanyEntity, mode: VaultMode = "cdh"): string {
  const topPaths = comp.notes.slice(0, 12).map((n) => `- \`${n.path}\` (${n.date || "无日期"}, ${n.member})`);
  const attPaths = comp.attachments.slice(0, 5).map((a) => `- \`${a.path}\``);

  if (mode === "general" && (comp.primarySpace === "Eigen" || comp.primarySpace === "Quant" || comp.primarySpace === "Coding")) {
    return [
      `请帮我综合梳理「${comp.name}」（所属领域：${comp.sector}）的最新状态与核心脉络：`,
      "",
      "【最近相关文档】",
      ...topPaths,
      ...(attPaths.length ? ["", "【相关附件】", ...attPaths] : []),
      "",
      "请输出一份高密度进展速览：",
      "1. 当前最新状态与已完成的关键里程碑",
      "2. 核心架构/策略结论与关键指标数据",
      "3. 悬而未决的问题、风险与卡点",
      "4. 建议的下一步最高优先级行动项（3–5条）",
    ].join("\n");
  }

  return [
    `请帮我综合梳理「${comp.name}」（赛道：${comp.sector}${comp.subsector ? " / " + comp.subsector : ""}）的完整投研进展：`,
    "",
    "【库内全团队相关笔记（按时间倒序）】",
    ...topPaths,
    ...(attPaths.length ? ["", "【相关附件】", ...attPaths] : []),
    "",
    "请输出一份高密度的投资备忘速览：",
    "1. 公司核心业务与技术壁垒（一句话定位 + 核心差异化）",
    "2. 历次接触时间线与融资/估值口径变化",
    "3. 核心财务/订单/客户验证进展（标注数据来源与待核实点）",
    "4. 团队跨成员覆盖情况与尚存争议/风险",
    "5. 下一步建议推进动作及 5 个最关键的追问问题（QL）",
  ].join("\n");
}

export function buildMeetingPrepPrompt(ev: CalendarEventItem): string {
  const comp = ev.matchedCompany;
  const lines = [
    `我即将参加会议「${ev.summary}」（时间：${ev.dateStr} ${ev.startTime}–${ev.endTime}）。`,
  ];

  if (comp) {
    lines.push(
      `库内已命中「${comp.name}」（${comp.sector}，共 ${comp.noteCount} 篇历史记录）：`,
      ...comp.notes.slice(0, 8).map((n) => `- \`${n.path}\` (${n.date || "无日期"})`)
    );
  } else {
    lines.push("请先在 Vault 中检索是否有相关主题或标的的历史纪要。");
  }

  lines.push(
    "",
    "请帮我快速准备一份 3 分钟会前速览：",
    "1. 上次沟通的核心结论与遗留未决问题",
    "2. 相关参考/对标信息",
    "3. 本次会议最值得重点追问的 5–8 个核心问题清单（QL）"
  );
  return lines.join("\n");
}
