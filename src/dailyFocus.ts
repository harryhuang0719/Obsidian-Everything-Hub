import { Modal, Notice, setIcon } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { FOCUS_LIMIT, sameFocus, type FocusRef } from "./dayPlan";
import { projectChoices } from "./QuickModal";
import { watchMobileEditing } from "./mobileEditing";
import { mobile } from "./runtime";
import { localDay, navigateChoices } from "./ui";
import { dueLabel } from "./workflow";
import { actionEntries, liveFocus } from "./workday";

function setFocus(plugin: CdhDealHubPlugin, day: string, ref: FocusRef, wanted: boolean): void {
  const { plan } = plugin.work;
  if (day !== localDay()) throw new Error("已跨日，请重新选择今天的重点。");
  if (wanted) {
    const available = ref.id ? plugin.settings.followUps[ref.key]?.some(a => a.id === ref.id && !a.completedAt)
      : plugin.engine.getCompany(ref.key);
    if (!available) throw new Error("项目或行动已变化，请重新选择。");
    plan.reconcile(day, plugin.settings.followUps);
  }
  if (plan.focus(day).some(pin => sameFocus(pin, ref)) === wanted) return;
  plan.toggle(day, ref);
  plugin.engine.trigger("plan-updated", ref.key);
}

/** The menu may outlive the selection, the vault mode, or midnight. */
export function focusCommand(plugin: CdhDealHubPlugin, ref: FocusRef) {
  const work = plugin.work, day = localDay();
  const pinned = work.plan.focus(day).some(pin => sameFocus(pin, ref));
  return { label: pinned ? "移出今日重点" : "设为今日重点", icon: pinned ? "star-off" : "star", run: () => {
    try {
      if (plugin.work !== work) throw new Error("工作台已切换，请重新选择。");
      setFocus(plugin, day, ref, !pinned);
      new Notice(pinned ? "已移出今日重点" : work.today.hidden.includes("due") ?
        "已加入。请在「今日 → 布局」显示今日重点。" : "已加入今日重点 · 仅本机");
    } catch (e) { new Notice((e as Error).message); }
  } };
}

/** Rankings are edits to the local day, not due-date changes or board pins. */
export class DailyFocus extends Modal {
  private stopEditing?: () => void;
  constructor(private plugin: CdhDealHubPlugin) { super(plugin.app); }

  onOpen(): void {
    const { plugin, contentEl: root } = this;
    const { plan } = plugin.work, day = localDay();
    this.setTitle("今日重点");
    this.modalEl.addClass("cdh-note-sheet", "cdh-focus-picker-modal");
    root.addClass("cdh-intake-modal", "cdh-today-settings", "cdh-focus-picker");
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
    const summary = root.createDiv({ cls: "cdh-focus-summary", attr: { role: "status" } });
    const picked = root.createDiv({ cls: "cdh-priorities" });
    const error = root.createDiv({ cls: "cdh-action-error", attr: { role: "alert" } });
    const field = root.createEl("input", { type: "search", cls: "cdh-text-input cdh-focus-query", placeholder: "搜索未完成行动或项目",
      attr: { "aria-label": "搜索未完成行动或项目", maxlength: "160", autocapitalize: "off" } });
    const results = root.createDiv({ cls: "cdh-focus-results" });
    const finish = root.createDiv({ cls: "cdh-inline-edit-actions" }).createEl("button", { cls: "cdh-btn-primary", text: "完成" });
    finish.addEventListener("click", () => this.close());
    const candidates = actionEntries(plugin.settings.followUps, false);
    const selected = () => liveFocus(plugin.settings.followUps, plan.focus(day));
    const change = (ref: FocusRef, mode: "add" | "remove" | -1 | 1, index: number) => {
      error.empty();
      try {
        if (plan !== plugin.work.plan || day !== localDay()) throw new Error("日期或工作台已变更，请重新打开今日重点。");
        if (typeof mode === "number") {
          plan.reconcile(day, plugin.settings.followUps);
          plan.move(day, ref, mode);
          plugin.engine.trigger("plan-updated", ref.key);
        } else setFocus(plugin, day, ref, mode === "add");
        if (mode === "add") field.value = "";
        draw();
        if (mode === "add") {
          if (field.disabled) finish.focus();
          else if (!mobile) field.focus();
        } else {
          const next = Math.min(picked.children.length - 1, index + (mode === "remove" ? 0 : mode));
          const row = picked.children[next];
          const nextButton = row?.querySelector<HTMLButtonElement>(`[data-step="${mode}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>("button:not(:disabled)");
          (nextButton ?? field).focus({ preventScroll: true });
        }
      } catch (e) { error.setText((e as Error).message); }
    };
    const display = (el: HTMLElement, ref: FocusRef, prefix = "") => {
      const { key, id } = ref;
      const action = id ? plugin.settings.followUps[key]?.find(a => a.id === id) : undefined;
      const name = plugin.engine.getCompany(key)?.name ?? action?.project ?? `${key}（未索引）`;
      const title = action?.text ?? name;
      const text = el.createSpan({ cls: "cdh-fr-info" });
      text.createSpan({ cls: "cdh-fr-name", text: title });
      text.createSpan({ cls: "cdh-muted-text", text: prefix + (action ? `${name} · ${dueLabel(action.due, day)}` : "项目") });
      return title;
    };
    const suggest = () => {
      const current = selected();
      results.empty();
      if (current.length >= FOCUS_LIMIT) return;
      const term = field.value.normalize("NFKC").trim().toLowerCase();
      const offer = (ref: FocusRef, prefix = "") => {
        if (current.some(item => sameFocus(item, ref))) return;
        const row = results.createEl("button", { cls: "cdh-focus-option" });
        const title = display(row, ref, prefix);
        row.setAttribute("aria-label", `加入今日重点：${title}`);
        setIcon(row.createSpan({ cls: "cdh-xs-svg" }), "plus");
        row.addEventListener("click", () => change(ref, "add", 0));
      };
      const carry = term ? [] : liveFocus(plugin.settings.followUps, plan.yesterday(day));
      for (const ref of carry) if (ref.id || plugin.engine.getCompany(ref.key)) offer(ref, "昨日重点 · ");
      for (const { key, action } of candidates) {
        if (term && !`${action.project} ${action.text}`.normalize("NFKC").toLowerCase().includes(term)) continue;
        const ref = { key, id: action.id };
        if (!carry.some(item => sameFocus(item, ref))) offer(ref);
        if (results.childElementCount >= 8) break;
      }
      for (const { company } of projectChoices(plugin, null, term)) {
        if (!carry.some(ref => ref.key === company.key && !ref.id)) offer({ key: company.key });
        if (results.childElementCount >= 14) break;
      }
      if (!results.childElementCount) results.createDiv({ cls: "cdh-empty-small", text: term ? "没找到匹配项，换个关键词试试。" : "暂无可选项目或行动。" });
      results.scrollTop = 0;
    };
    const draw = () => {
      picked.empty();
      const current = selected();
      field.disabled = current.length >= FOCUS_LIMIT;
      summary.setText(`已选 ${current.length}/${FOCUS_LIMIT} · ${field.disabled ? "移除一件后可换选" : "不改变到期日"} · 仅本机`);
      current.forEach((ref, i) => {
        const row = picked.createDiv({ cls: "cdh-tool-item cdh-order-row" });
        row.createSpan({ cls: "cdh-focus-rank", text: String(i + 1) });
        const title = display(row, ref);
        for (const step of [-1, 1, "remove"] as const) {
          const label = step === -1 ? "上移" : step === 1 ? "下移" : "移出";
          const btn = row.createEl("button", { cls: "cdh-order-move", attr: { "aria-label": `${label}：${title}`, "data-step": String(step) } });
          setIcon(btn, step === -1 ? "chevron-up" : step === 1 ? "chevron-down" : "x");
          btn.disabled = (step === -1 && i === 0) || (step === 1 && i === current.length - 1);
          btn.addEventListener("click", () => change(ref, step, i));
        }
      });
      suggest();
    };
    navigateChoices(field, results);
    field.addEventListener("input", e => { if (!(e as InputEvent).isComposing) suggest(); });
    field.addEventListener("compositionend", suggest);
    draw();
    if (!mobile && !field.disabled) field.focus();
  }

  onClose(): void { this.stopEditing?.(); this.contentEl.empty(); }
}
