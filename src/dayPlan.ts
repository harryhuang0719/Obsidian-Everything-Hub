import type { App } from "obsidian";
import type { VaultMode } from "./types";
import { nextDay, type ActionChange, type FollowUp } from "./workflow";

export type ActionState = "doing" | "waiting" | "decision";
export const actionStateLabels: Record<ActionState, string> = { doing: "推进中", waiting: "等回复", decision: "待决策" };
export type FocusRef = { key: string; id?: string };

interface Mark { state: ActionState; meeting?: string; due?: string; time?: string }
type Marks = Record<string, Record<string, Mark>>;
type Days = Record<string, readonly FocusRef[]>;
export interface Plan { days: Days; marks: Marks }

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

export function validPlanDay(day: string): boolean {
  return typeof day === "string" && /^\d{4}-\d\d-\d\d$/.test(day) && nextDay(day, 0) === day;
}

export function validActionTime(time: string): boolean {
  return typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

function mark(state: ActionState, meeting?: string, due?: string, time?: string): Mark | undefined {
  check(typeof state === "string" && Object.hasOwn(actionStateLabels, state) && (meeting === undefined || identifier(meeting)));
  if (due !== undefined || time !== undefined) {
    check(due && time && validPlanDay(due) && validActionTime(time));
    return { state, meeting, due, time };
  }
  return state === "doing" && !meeting ? undefined : { state, meeting };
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
    check(validPlanDay(day));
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
      const value = mark(item.state, item.meeting, item.due, item.time);
      if (value) marks[key][id] = value;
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

  hasFocus(key: string): boolean { return Object.values(this.plan.days).some(refs => refs.some(ref => ref.key === key)); }

  yesterday(day: string): readonly FocusRef[] {
    const today = this.focus(day), last = this.focus(nextDay(day, -1));
    return today.length ? last.filter(ref => !today.some(pin => sameFocus(ref, pin))) : last;
  }

  // An older open view must not erase a plan already made after midnight.
  private latest(day: string): string {
    check(validPlanDay(day));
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

  time(key: string, action: FollowUp): string {
    const value = this.plan.marks[key]?.[action.id];
    return action.due && value?.due === action.due ? value.time ?? "" : "";
  }

  private update(key: string, id: string, value: Mark | undefined, days = this.plan.days): void {
    check(identifier(key) && identifier(id));
    const old = this.plan.marks[key]?.[id];
    if (old?.state === value?.state && old?.meeting === value?.meeting &&
        old?.due === value?.due && old?.time === value?.time) return this.commit(days);
    this.commit(days, this.withMarks([[key, id, value]]));
  }

  private withMarks(edits: readonly [key: string, id: string, value: Mark | undefined][]): Marks {
    if (!edits.length) return this.plan.marks;
    const marks = dictionary(this.plan.marks);
    for (const [key, id, value] of edits) {
      const group = dictionary(marks[key]);
      if (value) group[id] = value;
      else delete group[id];
      if (Object.keys(group).length) marks[key] = group;
      else delete marks[key];
    }
    return marks;
  }

  /** Every edit replaces the plan, so an earlier one still says exactly what was there. */
  get snapshot(): Plan { return this.plan; }

  /** One write for a batch: a finished or removed action leaves the focus list, a moved one keeps its clock. */
  apply(changes: readonly ActionChange[]): void {
    const gone = (ref: FocusRef) => changes.some(({ key, id, after }) => key === ref.key && id === ref.id && (!after || after.completedAt));
    const edits = changes.flatMap(({ key, id, before, after }): [string, string, Mark | undefined][] => {
      const old = this.plan.marks[key]?.[id];
      if (!old) return [];
      if (!after) return [[key, id, undefined]];
      return old.time && old.due === before?.due && after.due !== old.due ? [[key, id, mark(old.state, old.meeting, after.due, old.time)]] : [];
    });
    this.commit(this.filterDays(ref => !gone(ref)), this.withMarks(edits));
  }

  /** Puts back what a batch took from these actions and keeps every later choice. Returns how many pins no longer fit. */
  restore([before, after]: readonly [Plan, Plan], undo: readonly ActionChange[]): number {
    // A clock that belongs to the day the batch had set goes back with its action, under any label or time chosen since.
    const edits = undo.flatMap(({ key, id, before: moved, after: item }): [string, string, Mark | undefined][] => {
      const now = this.plan.marks[key]?.[id];
      return now?.time && item?.due && now.due === moved?.due ? [[key, id, mark(now.state, now.meeting, item.due, now.time)]] : [];
    });
    const days: Days = dictionary(this.plan.days), has = (pins: readonly FocusRef[] = EMPTY, ref: FocusRef) => pins.some(pin => sameFocus(pin, ref));
    let lost = 0;
    // Newest first: only two days are kept, and midnight may have passed since.
    for (const day of Object.keys(before.days).sort().reverse()) before.days[day].forEach((ref, index) => {
      if (has(after.days[day], ref) || has(days[day], ref) || !undo.some(({ key, id }) => key === ref.key && id === ref.id)) return;
      const pins = (days[day] ?? EMPTY).slice();
      if (pins.length >= FOCUS_LIMIT || (!pins.length && Object.keys(days).length >= 2)) { lost++; return; }
      pins.splice(index, 0, ref);
      days[day] = Object.freeze(pins);
    });
    this.commit(days, this.withMarks(edits));
    return lost;
  }

  setState(key: string, id: string, value: ActionState, meeting = this.meeting(key, id)): void {
    const old = this.plan.marks[key]?.[id];
    this.update(key, id, mark(value, meeting, old?.due, old?.time));
  }

  setTime(key: string, id: string, due: string, time: string,
    state = this.state(key, id), meeting = this.meeting(key, id)): void {
    if (!time) check(time === "" && (!due || validPlanDay(due)));
    this.update(key, id, time ? mark(state, meeting, due, time) : mark(state, meeting));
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
      // A changed shared date invalidates only the local clock, even if the date is later restored.
      const present = new Map<string, string>();
      for (const item of items[key]) present.set(item.id, item.due);
      let kept: Record<string, Mark> | undefined;
      for (const id in group) {
        const due = present.get(id), old = group[id];
        if (due !== undefined && (!old.time || old.due === due)) continue;
        kept ??= dictionary(group);
        const remaining = due === undefined ? undefined : mark(old.state, old.meeting);
        if (remaining) kept[id] = remaining;
        else delete kept[id];
      }
      if (!kept) continue;
      marks ??= dictionary(this.plan.marks);
      if (Object.keys(kept).length) marks[key] = kept;
      else delete marks[key];
    }
    this.commit(days, marks);
  }
}
