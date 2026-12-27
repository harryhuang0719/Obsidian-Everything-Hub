import type { App } from "obsidian";
import type { VaultMode } from "./types";
import { nextDay, type FollowUp } from "./workflow";

export type ActionState = "doing" | "waiting" | "decision";
export const actionStateLabels: Record<ActionState, string> = { doing: "推进中", waiting: "等回复", decision: "待决策" };
export type FocusRef = { key: string; id?: string };

interface Mark { state: ActionState; meeting?: string }
type Marks = Record<string, Record<string, Mark>>;
type Days = Record<string, readonly FocusRef[]>;
interface Plan { days: Days; marks: Marks }

export const FOCUS_LIMIT = 3;
const EMPTY: readonly FocusRef[] = Object.freeze([]);

export function sameFocus(a: FocusRef, b: FocusRef): boolean {
  return a.key === b.key && a.id === b.id;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("计划内容无效，请重新选择。");
}

function identifier(value: string): boolean {
  return typeof value === "string" && !!value.trim();
}

function reference({ key, id }: FocusRef): FocusRef {
  check(identifier(key) && (id === undefined || identifier(id)));
  return Object.freeze(id === undefined ? { key } : { key, id });
}

function mark(state: ActionState, meeting?: string): Mark {
  check(typeof state === "string" && Object.hasOwn(actionStateLabels, state) && (meeting === undefined || identifier(meeting)));
  return { state, meeting };
}

function checkDay(day: string): void {
  check(/^\d{4}-\d\d-\d\d$/.test(day) && nextDay(day, 0) === day);
}

// Keys and ids are opaque, including names inherited by ordinary objects.
function dictionary<T>(source?: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null), source);
}

// Copy only identifiers and local flags, never an action, project or meeting body.
function readPlan(saved: Plan): Plan {
  const days: Days = dictionary(), marks: Marks = dictionary();
  check(saved.days && typeof saved.days === "object" && !Array.isArray(saved.days) && Object.keys(saved.days).length <= 2);
  for (const [day, refs] of Object.entries(saved.days)) {
    checkDay(day);
    check(Array.isArray(refs) && refs.length <= FOCUS_LIMIT);
    const pins: FocusRef[] = [];
    for (const ref of refs) {
      check(!pins.some(pin => sameFocus(pin, ref)));
      pins.push(reference(ref));
    }
    days[day] = Object.freeze(pins);
  }
  check(saved.marks && typeof saved.marks === "object" && !Array.isArray(saved.marks));
  for (const [key, group] of Object.entries(saved.marks)) {
    check(identifier(key) && group && typeof group === "object" && !Array.isArray(group));
    marks[key] = dictionary();
    for (const [id, item] of Object.entries(group)) {
      check(identifier(id));
      marks[key][id] = mark(item.state, item.meeting);
    }
  }
  return { days, marks };
}

/** Device-local priorities and action metadata. Only explicit edits write storage. */
export class DayPlan {
  private readonly key: string;
  private plan: Plan = { days: dictionary(), marks: dictionary() };
  private unreadable = false;

  constructor(private app: App, mode: VaultMode) {
    this.key = `cdh-deal-hub:day-plan:${mode}:v1`;
    try {
      const saved: Plan | null = app.loadLocalStorage(this.key);
      if (saved != null) this.plan = readPlan(saved);
    } catch { this.unreadable = true; }
  }

  private commit(days: Days, marks = this.plan.marks): void {
    if (days === this.plan.days && marks === this.plan.marks) return;
    if (this.unreadable) throw new Error("无法读取本机计划，请重新加载后再试。");
    const next = { days, marks };
    try {
      this.app.saveLocalStorage(this.key, next);
      if (JSON.stringify(this.app.loadLocalStorage(this.key)) !== JSON.stringify(next)) throw new Error("storage");
    } catch { throw new Error("无法保存本机计划，请检查存储空间后重试。"); }
    this.plan = next;
  }

  focus(day: string): readonly FocusRef[] { return this.plan.days[day] ?? EMPTY; }

  yesterday(day: string): readonly FocusRef[] {
    const today = this.focus(day), last = this.focus(nextDay(day, -1));
    return today.length ? last.filter(ref => !today.some(pin => sameFocus(ref, pin))) : last;
  }

  // An older open view must not erase a plan already made after midnight.
  private latest(day: string): string {
    checkDay(day);
    for (const date in this.plan.days) {
      if (date <= day) continue;
      if (date !== nextDay(day)) throw new Error("计划日期已过，请刷新后再试。");
      return date;
    }
    return day;
  }

  private saveFocus(day: string, pins: FocusRef[]): void {
    const latest = this.latest(day), other = latest === day ? nextDay(day, -1) : latest;
    const days: Days = dictionary();
    if (this.plan.days[other]) days[other] = this.plan.days[other];
    if (pins.length) days[day] = Object.freeze(pins);
    this.commit(days);
  }

  toggle(day: string, ref: FocusRef): boolean {
    const pins = this.focus(day), index = pins.findIndex(pin => sameFocus(pin, ref));
    if (index < 0 && pins.length >= FOCUS_LIMIT) throw new Error("今天已选 3 件重点，请先移除一件。");
    const next = pins.slice();
    if (index < 0) next.push(reference(ref));
    else next.splice(index, 1);
    this.saveFocus(day, next);
    return index < 0;
  }

  move(day: string, ref: FocusRef, direction: -1 | 1): void {
    const pins = this.focus(day), index = pins.findIndex(pin => sameFocus(pin, ref)), target = index + direction;
    if (index < 0 || target < 0 || target >= pins.length) return;
    const next = pins.slice();
    [next[index], next[target]] = [next[target], next[index]];
    this.saveFocus(day, next);
  }

  state(key: string, id: string): ActionState { return this.plan.marks[key]?.[id]?.state ?? "doing"; }
  meeting(key: string, id: string): string | undefined { return this.plan.marks[key]?.[id]?.meeting; }

  private update(key: string, id: string, value: Mark | undefined, days = this.plan.days): void {
    check(identifier(key) && identifier(id));
    const old = this.plan.marks[key]?.[id];
    if (old?.state === value?.state && old?.meeting === value?.meeting) return this.commit(days);
    const marks = dictionary(this.plan.marks), group = dictionary(marks[key]);
    if (value) group[id] = value;
    else delete group[id];
    if (value || Object.keys(group).length) marks[key] = group;
    else delete marks[key];
    this.commit(days, marks);
  }

  setState(key: string, id: string, value: ActionState, meeting = this.meeting(key, id)): void {
    this.update(key, id, value === "doing" && !meeting ? undefined : mark(value, meeting));
  }

  private filterDays(keep: (ref: FocusRef, day: string) => boolean): Days {
    let next: Days | undefined;
    for (const [day, pins] of Object.entries(this.plan.days)) {
      const kept = pins.filter(ref => keep(ref, day));
      if (kept.length === pins.length) continue;
      next ??= dictionary(this.plan.days);
      if (kept.length) next[day] = Object.freeze(kept);
      else delete next[day];
    }
    return next ?? this.plan.days;
  }

  remove(key: string, id: string): void {
    const days = this.filterDays(ref => ref.key !== key || ref.id !== id);
    this.update(key, id, undefined, days);
  }

  reconcile(day: string, items: Record<string, FollowUp[]>): void {
    const latest = this.latest(day), last = nextDay(latest, -1);
    const days = this.filterDays(({ key, id }, date) => (date === latest || date === last) &&
      (id === undefined || (Object.hasOwn(items, key) && items[key].some(item => item.id === id && !item.completedAt))));

    // A remote deletion has no local remove() call. Completed actions still own their marks.
    let marks: Marks | undefined;
    for (const key in this.plan.marks) {
      const group = this.plan.marks[key];
      if (!Object.hasOwn(items, key)) {
        marks ??= dictionary(this.plan.marks);
        delete marks[key];
        continue;
      }
      const present = new Set<string>();
      for (const item of items[key]) present.add(item.id);
      let kept: Record<string, Mark> | undefined;
      for (const id in group) {
        if (present.has(id)) continue;
        kept ??= dictionary(group);
        delete kept[id];
      }
      if (!kept) continue;
      marks ??= dictionary(this.plan.marks);
      if (Object.keys(kept).length) marks[key] = kept;
      else delete marks[key];
    }
    this.commit(days, marks);
  }
}
