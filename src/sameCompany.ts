import { Notice, type App } from "obsidian";
import type CdhDealHubPlugin from "./main";
import { makeCompanyKey } from "./normalizer";
import { getStageMeta, type CompanyEntity, type JoinedName } from "./types";

/** A plainer way to write the name of a company. Only a sure one joins two cards without a question. */
export interface PlainName { key: string; sure: boolean }
/** What this device knows of two spellings: the answer to the question, and whether a spelling has something of its own. */
export interface NameTies { choice(key: string): string | false | undefined; held(key: string): boolean }

const BRACKET = /[（(【\[]([^（()）【】\[\]]*)[）)】\]]/, BRACKETS = new RegExp(BRACKET, "g");
const SUFFIX = /[\s,，]+(?:incorporated|inc|ltd|limited|corporation|corp|llc|co)\.?$/i;
// A name in Latin letters is a translation. A round, a place, a vehicle or a version can be another matter.
const FOREIGN = /^[A-Za-z][A-Za-z.&'’\- ]{2,39}$/;
const PLACE = /\b(?:beijing|shanghai|shenzhen|guangzhou|hangzhou|suzhou|nanjing|wuxi|changzhou|nantong|hefei|wuhan|chengdu|chongqing|xi'?an|tianjin|qingdao|dalian|xiamen|ningbo|jiaxing|changsha|zhuhai|dongguan|foshan|hong ?kong|hongkong|macau|taiwan|taipei|singapore|malaysia|thailand|vietnam|indonesia|australia|canada|mexico|brazil|germany|france|italy|spain|poland|hungary|israel|turkey|dubai|uae|saudi|switzerland|netherlands|sweden|norway|america|north|south|east|west|international|overseas|domestic|onshore|offshore)\b/i;
const MATTER = /\b(?:pre|series|round|seed|angel|fund|spv|jv|lp|gp|phase|part|vol|old|new|copy|draft|test|demo|team|group|holdings?|china|japan|korea|india|asia|europe|global|us|usa|uk|hk|sg|ii|iii|iv|vi|vii|viii|ix)\b/i;
const CHINESE = /[\u3400-\u9fff].*[\u3400-\u9fff]/;

export function plainNames(name: string): PlainName[] {
  const found: PlainName[] = [], own = makeCompanyKey(name);
  const add = (text: string, sure: boolean) => {
    const key = makeCompanyKey(text);
    if (key.length > 1 && key.length < own.length && !found.some(plain => plain.key === key)) found.push({ key, sure });
  };
  const outside = name.replace(BRACKETS, " ").trim(), short = (text: string) => {
    let last;
    do { last = text; text = text.replace(SUFFIX, ""); } while (text !== last);
    return text;
  };
  const translated = (inside: string) => FOREIGN.test(inside) && !MATTER.test(inside) && !PLACE.test(inside);
  // Its registered name is no other company either: 海岬智造（苏州海岬智造科技有限公司）.
  const same = (inside: string) => translated(inside) || (/公司$/.test(inside) && inside.includes(outside));
  if (CHINESE.test(outside)) add(name.replace(BRACKETS, (all, inside: string) => same(inside.trim()) ? "" : all), true);
  add(short(name), true);
  add(short(outside), false);
  const inside = name.match(BRACKET)?.[1].trim();
  if (inside && (CHINESE.test(inside) || translated(inside))) add(short(inside), false);
  return found;
}

const STORE = "cdh-deal-hub:same-names:v1";
type Choices = Record<string, string | false>;

/** Answers stay in this vault on this device. No note is changed for them. */
export class SameNames implements NameTies {
  private choices: Choices = Object.create(null);

  constructor(private app: App, public held: (key: string) => boolean) {
    const saved: unknown = app.loadLocalStorage?.(STORE);
    if (saved && typeof saved === "object") for (const [key, value] of Object.entries(saved)) if (value === false || typeof value === "string") this.choices[key] = value;
  }

  choice(key: string): string | false | undefined { return this.choices[key]; }

  /** `undefined` takes the answer back. */
  choose(key: string, value: string | false | undefined): void {
    const next: Choices = Object.assign(Object.create(null), this.choices);
    if (value === undefined) delete next[key];
    else next[key] = value;
    this.app.saveLocalStorage(STORE, next);
    if (JSON.stringify(this.app.loadLocalStorage(STORE)) !== JSON.stringify(next)) throw new Error("没有保存，请检查本机存储空间。");
    this.choices = next;
  }
}

/** The names of one company in its archive: a question for each that may be the same, and what has been joined or kept apart, folded.
 * `at` keeps the fold and the keyboard over a redraw. */
export function renderSameNames(host: HTMLElement, plugin: CdhDealHubPlugin, company: CompanyEntity, at: { open: boolean; focus: boolean }, redraw: () => void): void {
  const { engine, sameNames } = plugin, mode = plugin.getVaultMode();
  const others = engine.similarNames(company.key), asked = others.filter(o => o.choice !== false), apart = others.filter(o => o.choice === false), [plain, ...joined] = company.joined ?? [];
  if (!asked.length && !apart.length && !joined.length) return;
  const box = host.createDiv({ cls: "cdh-same-names" });
  const act = (row: HTMLElement, label: string, about: string, key: string, value: string | false) => row.createEl("button", { cls: "cdh-link-btn", text: label, attr: { type: "button", "aria-label": `${label}：${about}` } })
    .addEventListener("click", () => {
      if (value && sameNames.held(key)) { new Notice("这个写法有自己的阶段、备忘、行动或草稿，请先处理再合并。"); return; }
      try { sameNames.choose(key, value); }
      catch (e) { new Notice((e as Error).message); return; }
      engine.regroup();
      redraw();
    });
  for (const { key, plain, name, count } of asked) {
    const row = box.createDiv({ cls: "cdh-same-name" });
    row.createSpan({ text: `可能是同一家：${name} · ${count} 篇` });
    act(row, "合成一张", name, key, plain);
    act(row, "不是", name, key, false);
  }
  const focus = () => { if (at.focus) box.querySelector<HTMLElement>("button,summary")?.focus({ preventScroll: true }); };
  if (!apart.length && !joined.length) { focus(); return; }
  const own = getStageMeta(mode, plugin.getEffectiveStage(company)).shortLabel;
  const elsewhere = (part: JoinedName) => { const stage = getStageMeta(mode, part.stage(mode)).shortLabel; return stage === own ? "" : `，按目录在「${stage}」，现在显示「${own}」`; };
  const more = box.createEl("details", { attr: at.open ? { open: "" } : {} }), differs = !!plain && [plain, ...joined].some(elsewhere);
  more.createEl("summary", { text: [joined.length && `已合并 ${joined.length} 种写法${differs ? "，阶段不同" : ""}`, apart.length && `另有 ${apart.length} 个相近的名字`].filter(Boolean).join(" · ") });
  if (plain && elsewhere(plain)) more.createDiv({ cls: "cdh-same-name", text: `${plain.name} · ${plain.count} 篇${elsewhere(plain)}` });
  for (const part of joined) {
    const row = more.createDiv({ cls: "cdh-same-name" });
    row.createSpan({ text: `${part.name} · ${part.count} 篇${elsewhere(part)}` });
    act(row, "拆开", part.name, part.key, false);
  }
  for (const { key, plain, name, count } of apart) {
    const row = more.createDiv({ cls: "cdh-same-name" });
    row.createSpan({ text: `${name} · ${count} 篇，按两家处理` });
    act(row, "合成一张", name, key, plain);
  }
  more.addEventListener("toggle", () => { at.open = more.open; });
  if (at.focus && at.open && !asked.length) more.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  else focus();
}
