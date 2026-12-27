import { Modal, TFile, TFolder, setIcon } from "obsidian";
import { DASHBOARD_ROOT } from "./runtime";
import type CdhDealHubPlugin from "./main";
import type { BoardPreset } from "./workspaceMemory";
import { SCOPE_LABELS, SORT_LABELS } from "./board";
import { getStageMeta } from "./types";
import { watchMobileEditing } from "./mobileEditing";
import { renderBatch } from "./ui";

type Tools = { preset: BoardPreset; apply: (preset: BoardPreset) => void } |
  { open: (path: string, newTab: boolean) => void };

/** Only explicit selections are persisted, never the list of search results. */
export class WorkspaceTools extends Modal {
  private stopEditing?: () => void;

  constructor(private plugin: CdhDealHubPlugin, private tools: Tools) { super(plugin.app); }

  onOpen(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("cdh-intake-modal", "cdh-work-tools");
    const work = this.plugin.work;
    const views = "preset" in this.tools;
    this.titleEl.setText(views ? "常用看板视图" : "常用笔记");
    const form = root.createDiv({ cls: "cdh-tool-form" });
    const input = form.createEl("input", { type: views ? "text" : "search", cls: "cdh-text-input",
      placeholder: views ? "给当前筛选取个名字" : "搜索笔记或路径，添加到常用",
      attr: { "aria-label": views ? "新视图名称" : "查找常用笔记", autocapitalize: "off" } });
    const message = root.createDiv({ cls: "cdh-tool-message", attr: { role: "status" } });
    const list = root.createDiv({ cls: "cdh-tool-list" });
    const feedback = (text: string, error = false) => {
      message.toggleClass("is-error", error);
      message.setText(text);
    };
    const row = (title: string, subtitle: string, run: (e: MouseEvent) => void) => {
      const item = list.createDiv({ cls: "cdh-tool-item" });
      const open = item.createEl("button", { cls: "cdh-tool-open" });
      open.createSpan({ cls: "cdh-fr-name", text: title });
      open.createSpan({ cls: "cdh-muted-text", text: subtitle });
      open.addEventListener("click", run);
      return item;
    };
    const tools = this.tools;
    if ("preset" in tools) {
      const description = (value: BoardPreset) => {
        const f = value.filters;
        return [value.mode === "sectors" ? "热力图" : f.stage ? getStageMeta(work.mode, f.stage).shortLabel : "看板",
          SCOPE_LABELS[f.scope], f.query, f.member !== "all" && f.member, f.sector !== "all" && f.sector,
          f.space !== "all" && f.space, value.mode === "kanban" && SORT_LABELS[value.sort]].filter(Boolean).join(" · ");
      };
      const render = () => {
        list.empty();
        for (const view of work.state.views) {
          const item = row(view.name, description(view), () => { this.close(); tools.apply(view); });
          const remove = item.createEl("button", { text: "移除", cls: "cdh-link-btn", attr: { "aria-label": `移除视图：${view.name}` } });
          let armed = false;
          remove.addEventListener("blur", () => { armed = false; remove.setText("移除"); });
          remove.addEventListener("click", () => {
            if (!armed) { armed = true; remove.setText("确认移除"); return; }
            work.state.views = work.state.views.filter(v => v !== view);
            work.schedule();
            render();
            feedback("视图已移除，项目不受影响。");
          });
        }
        if (!list.childElementCount) list.createDiv({ cls: "cdh-day-clear", text: "保存后可一键恢复筛选、排序、卡片密度和视图模式。仅本机可见。" });
      };
      feedback(`当前：${description(tools.preset)}`);
      input.maxLength = 28;
      const save = form.createEl("button", { cls: "cdh-btn-primary cdh-save-view", text: "保存视图" });
      save.addEventListener("click", () => {
        try { work.saveView(input.value, tools.preset); }
        catch (e) { feedback((e as Error).message, true); input.focus(); return; }
        feedback("视图已加入本机常用。");
        input.value = "";
        input.blur();
        render();
      });
      input.addEventListener("keydown", e => {
        if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); save.click(); }
      });
      render();
    } else {
      let timer: number | undefined;
      const render = () => {
        list.empty();
        const query = input.value.toLocaleLowerCase().trim();
        const show = (path: string, title: string) => {
          const file = this.app.vault.getAbstractFileByPath(path);
          const favorite = work.state.favorites.includes(path);
          const item = row(title, file instanceof TFile ? path : "文件不在本机，可移除收藏", e => {
            if (!(file instanceof TFile)) return;
            this.close();
            tools.open(path, e.ctrlKey || e.metaKey);
          });
          if (!(file instanceof TFile)) item.querySelector("button")!.disabled = true;
          const star = item.createEl("button", { cls: "cdh-link-btn cdh-favorite", attr: {
            "aria-pressed": String(favorite), "aria-label": `${favorite ? "取消收藏" : "收藏"}：${title}`,
          } });
          setIcon(star, "star");
          star.addEventListener("click", () => {
            try { work.toggleFavorite(path); }
            catch (e) { feedback((e as Error).message, true); return; }
            this.plugin.engine.trigger("recents-updated");
            render();
          });
        };
        if (query) {
          const results: { path: string; title: string }[] = this.plugin.engine.getAllNotes()
            .filter(n => n.path.toLocaleLowerCase().includes(query) || n.title.toLocaleLowerCase().includes(query));
          // The dashboard folder is intentionally outside the project index.
          // Search its filenames only when the user opens the favorite picker.
          const dashboards = this.app.vault.getAbstractFileByPath(DASHBOARD_ROOT.slice(0, -1));
          const scan = (folder: TFolder) => {
            for (const item of folder.children) {
              if (item instanceof TFolder) scan(item);
              else if (item instanceof TFile && item.extension === "md" && item.path.toLocaleLowerCase().includes(query)) {
                results.push({ path: item.path, title: item.basename });
              }
            }
          };
          if (dashboards instanceof TFolder) scan(dashboards);
          feedback(results.length ? `找到 ${results.length} 篇 · 点星标收藏` : "未找到笔记，试试文件名或目录名。");
          renderBatch(list, results, 8, note => show(note.path, note.title));
        } else {
          feedback(`本机已收藏 ${work.state.favorites.length}/12 · 输入关键词添加`);
          for (const path of work.state.favorites) show(path, this.plugin.engine.getNote(path)?.title ?? path.split("/").pop()!);
          if (!work.state.favorites.length) list.createDiv({ cls: "cdh-day-clear", text: "常用的 Dashboard、研究笔记和周报会固定在「今日」。" });
        }
      };
      input.addEventListener("input", e => {
        window.clearTimeout(timer);
        if (!(e as InputEvent).isComposing) timer = window.setTimeout(render, 100);
      });
      this.cancelSearch = () => window.clearTimeout(timer);
      render();
    }
    this.stopEditing = watchMobileEditing(this.modalEl, "dialog");
  }

  private cancelSearch?: () => void;

  onClose(): void {
    this.cancelSearch?.();
    this.stopEditing?.();
    this.contentEl.empty();
  }
}
