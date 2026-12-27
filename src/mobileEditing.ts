import { Notice } from "obsidian";
import { mobile } from "./runtime";

type Editor = HTMLInputElement | HTMLTextAreaElement;
const editable = "textarea,input:is([type=text],[type=search],[type=password],[type=number],:not([type]))";

// A native sheet can already end at the keyboard. Intersect its actual bounds
// with the visible window, rather than subtracting the same inset twice.
export function editingBounds(box: Pick<DOMRect, "top" | "bottom">, height: number, keyboard: number,
  viewport?: Pick<VisualViewport, "height" | "offsetTop" | "scale"> | null, resizedBy = 0) {
  const panned = viewport && viewport.scale === 1 && height - viewport.height > 70;
  const top = panned ? viewport.offsetTop : 0;
  const bottom = panned ? top + viewport.height : height - Math.max(0, keyboard - resizedBy);
  const start = Math.max(0, Math.ceil(top - box.top));
  const end = Math.max(0, Math.ceil(box.bottom - bottom));
  return { start, end, room: Math.max(0, box.bottom - box.top - start - end), typing: !!panned || keyboard > 70 || resizedBy > 70 };
}

async function copyText(field: Editor) {
  const from = field.selectionStart, to = field.selectionEnd;
  const selected = from !== null && to !== null && from !== to;
  const text = selected ? field.value.slice(from, to) : field.value;
  if (!text) { new Notice("输入框里还没有文字。"); return; }
  try {
    await field.ownerDocument.defaultView!.navigator.clipboard.writeText(text);
    new Notice(selected ? "已复制所选文字" : "已复制全部文字");
  } catch {
    if (!selected) field.select();
    new Notice("请长按所选文字，点「复制」。");
  }
}

// Only called by a user-initiated paste button. Clipboard access may display
// an OS prompt; never apply its late result over a newer draft or selection.
async function pasteText(field: Editor, button: HTMLButtonElement) {
  if (button.disabled || field.readOnly || field.disabled) return;
  const password = field.type === "password";
  const value = field.value, from = field.selectionStart, to = field.selectionEnd;
  if (from === null || to === null) return;
  button.disabled = true;
  let text: string;
  try {
    text = await field.ownerDocument.defaultView!.navigator.clipboard.readText();
  } catch {
    new Notice("无法直接读取剪贴板。请长按输入框，点「粘贴」。");
    return;
  } finally { button.disabled = false; }
  if (!button.isConnected || !field.isConnected || field.disabled || field.readOnly || field.closest("[inert]") || field.value !== value ||
      field.selectionStart !== from || field.selectionEnd !== to) return;
  if (password) text = text.trim();
  if (!text) { new Notice("剪贴板里没有文字。"); return; }
  if (password) {
    const calendar = field.classList.contains("cdh-calendar-code");
    if (!(calendar ? /^cal1\./ : /^(board1|hub1)\./).test(text)) {
      new Notice(calendar ? "请从 Mac 的「日程来源与配对」复制日程码，不是看板配对码。" : "请先在电脑的「设备与同步」中复制配对码。");
      return;
    }
  }
  if (field.maxLength >= 0 && value.length - (to - from) + text.length > field.maxLength) {
    new Notice(`内容超过 ${field.maxLength} 字，请缩短后再粘贴。`);
    return;
  }
  field.setRangeText(text, password ? 0 : from, password ? value.length : to, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  if (password) field.blur();
}

export function addPasteButton(host: HTMLElement, field: Editor, label: string) {
  const button = host.createEl("button", { cls: "cdh-paste", text: label, attr: { type: "button" } });
  button.addEventListener("pointerdown", e => e.preventDefault());
  button.addEventListener("click", () => void pasteText(field, button));
}

function editBar(root: HTMLElement, field: Editor) {
  const bar = root.createDiv({ cls: "cdh-edit-bar", attr: { role: "group", "aria-label": "文本编辑" } });
  // Moving focus would save the memo on blur and dismiss the native selection.
  bar.addEventListener("pointerdown", e => e.preventDefault());
  if (field.type !== "number") {
    const copy = bar.createEl("button", { text: "复制", attr: { type: "button", "aria-label": "复制选中文字，未选择时复制全部" } });
    copy.addEventListener("click", () => void copyText(field));
    addPasteButton(bar, field, "粘贴");
  }
  bar.createEl("button", { text: "收起键盘", attr: { type: "button" } }).addEventListener("click", () => field.blur());
  return bar;
}

function reveal(field: Editor, region: HTMLElement, start = 0, end = 0) {
  const bounds = region.getBoundingClientRect();
  const header = region.matches(".cdh-drawer") ? region.querySelector<HTMLElement>(".cdh-drawer-head") : null;
  const inset = bounds.height - start - end < 90 ? 4 : 10;
  const top = Math.max(bounds.top + start, header?.getBoundingClientRect().bottom ?? 0) + inset;
  const bottom = bounds.bottom - end - inset;
  const group = field.closest(".cdh-action-editor,.cdh-inline-memo,.cdh-drawer-memo-box,.cdh-pair-entry .setting-item-control,.cdh-field")?.getBoundingClientRect();
  const target = group && group.height <= bottom - top ? group : field.getBoundingClientRect();
  if (target.top < top) region.scrollTop += target.top - top;
  else if (target.bottom > bottom) region.scrollTop += Math.min(target.top - top, target.bottom - bottom);
}

export function watchMobileEditing(root: HTMLElement, surface: "hub" | "dialog" | "settings") {
  if (!mobile) return;
  const doc = root.ownerDocument, win = doc.defaultView!, viewport = win.visualViewport;
  const hub = surface === "hub", dialog = surface === "dialog";
  if (dialog) root.addClass("cdh-edit-dialog");
  if (surface === "settings") root.addClass("cdh-edit-settings");
  let frame = 0;
  let width = win.innerWidth, height = win.innerHeight;
  let current: Editor | null = null;
  let bar: HTMLElement | undefined;
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(fit); };
  const resized = new ResizeObserver(schedule);
  const nativeInsets = new MutationObserver(schedule);
  const fit = () => {
    frame = 0;
    if (!root.isConnected) return;
    const field = doc.activeElement && root.contains(doc.activeElement) && doc.activeElement.matches(editable)
      ? doc.activeElement as Editor : null;
    if (field !== current) {
      bar?.remove();
      bar = undefined;
      current = field;
      nativeInsets.disconnect();
      // Obsidian can update just --keyboard-height, with no window resize.
      if (field) for (const node of [doc.documentElement, doc.body]) {
        nativeInsets.observe(node, { attributes: true, attributeFilter: ["style", "class"] });
      }
    }
    const box = (dialog ? root.parentElement! : root).getBoundingClientRect();
    const px = (key: string, value: number) => {
      const v = `${value}px`;
      if (root.style.getPropertyValue(key) !== v) root.style.setProperty(key, v);
    };
    if (hub) {
      px("--cdh-host-left", Math.max(0, box.left));
      px("--cdh-host-right", Math.max(0, win.innerWidth - box.right));
      px("--cdh-host-bottom", Math.max(0, win.innerHeight - box.bottom));
    }
    const style = field ? win.getComputedStyle(root) : null;
    const keyboard = parseFloat(style?.getPropertyValue("--keyboard-height") ?? "") || 0;
    // Some WebViews resize the entire layout. Discard that baseline on rotation.
    if (!field || width !== win.innerWidth) { width = win.innerWidth; height = win.innerHeight; }
    const bounds = editingBounds(box, win.innerHeight, keyboard, field ? viewport : null, Math.max(0, height - win.innerHeight));
    const { end, typing } = bounds;
    const safeTop = dialog && typing ? parseFloat(style!.getPropertyValue("--safe-area-inset-top")) || 0 : 0;
    const start = Math.max(bounds.start, safeTop - box.top);
    const room = Math.max(0, bounds.room - (start - bounds.start));
    // In a short landscape window the editor and its tools fit side by side,
    // but stacking them would leave less than one line for the caret.
    const beside = typing && room < (dialog ? 180 : 132) && root.clientWidth >= 560;
    const showBar = field && field.type !== "password" && typing && (beside || room >= (dialog ? 150 : 104));
    if (showBar && !bar?.isConnected) bar = editBar(root, field);
    if (!showBar && bar) { bar.remove(); bar = undefined; }
    root.toggleClass("is-typing", typing);
    root.toggleClass("cdh-tight-edit", typing && room < 235);
    root.toggleClass("cdh-side-edit", beside);
    px("--cdh-covered", typing ? end : 0);
    px("--cdh-panned", typing ? start : 0);
    px("--cdh-room", room);
    if (!field) return;
    const region = field.closest<HTMLElement>(".cdh-drawer,.cdh-body,.modal-content,.vertical-tab-content") ?? root;
    const nested = field.closest<HTMLElement>(".cdh-kanban-grid:not(.is-phone-list) .cdh-kanban-list,.cdh-archive-left .cdh-focus-box");
    if (nested && nested.scrollHeight > nested.clientHeight) reveal(field, nested);
    if (surface === "settings") reveal(field, root, start, end);
    else reveal(field, region);
  };
  resized.observe(root);
  root.addEventListener("focusin", schedule);
  root.addEventListener("focusout", schedule);
  win.addEventListener("resize", schedule);
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  return () => {
    resized.disconnect();
    nativeInsets.disconnect();
    root.removeEventListener("focusin", schedule);
    root.removeEventListener("focusout", schedule);
    win.removeEventListener("resize", schedule);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    if (frame) win.cancelAnimationFrame(frame);
    bar?.remove();
    root.removeClass("is-typing", "cdh-tight-edit", "cdh-side-edit", "cdh-edit-dialog", "cdh-edit-settings");
  };
}
