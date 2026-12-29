import type { BoardStage } from "./types";
import type { FollowUp } from "./workflow";

export interface SharedState {
  stageOverrides: Record<string, BoardStage>;
  pinnedCompanies: string[];
  companyMemos: Record<string, string>;
  followUps: Record<string, FollowUp[]>;
}

type Field = "memo" | "stage" | "pin" | "action";
type Value = string | boolean | FollowUp | null;
type Clock = Record<string, number>;
interface Row { clock: Clock; value: Value; at: number }

// Each key encodes [field, companyKey, actionId?]. The clock is local to that
// key: seeing a memo does not acknowledge any edits to the company's actions.
export interface Replica {
  schema: 1;
  actor: string;
  rows: Record<string, Row>;
}

export interface Conflict {
  id: string;
  companyKey: string;
  field: Field;
  versions: { actor: string; value: Value; at: number }[];
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("共享数据格式无效，已停止合并。");
}

function record(input: unknown, keys?: readonly string[]): asserts input is Record<string, unknown> {
  check(input && typeof input === "object" && !Array.isArray(input));
  const proto = Object.getPrototypeOf(input);
  check(proto === null || proto === Object.prototype);
  if (keys) check(Object.keys(input).every(key => keys.includes(key)));
}

function actorId(id: unknown): asserts id is string {
  check(typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id));
}

function safeKey(key: unknown): asserts key is string {
  check(typeof key === "string" && key.length && key !== "prototype" && !Object.hasOwn(Object.prototype, key));
}

function timestamp(n: unknown): asserts n is number {
  check(typeof n === "number" && n >= 0 && n <= 8640000000000000);
}

function keyFor(field: Field, company: string, action?: string): string {
  safeKey(company);
  if (field !== "action") return JSON.stringify([field, company]);
  safeKey(action);
  return JSON.stringify([field, company, action]);
}

function decode(key: string): [Field, string, string?] {
  return JSON.parse(key);
}

function readValue(field: Field, action: string | undefined, value: unknown): Value {
  if (value === null) return null;
  if (field === "pin") {
    check(value === true);
    return true;
  }
  if (field !== "action") {
    check(typeof value === "string" && value.length);
    if (field === "stage") check(["sourcing", "dd", "active", "portfolio", "dropped"].includes(value));
    return value;
  }
  record(value, ["id", "project", "text", "due", "completedAt", "source"]);
  const { id, project, text, due, completedAt, source } = value;
  check(typeof id === "string" && id === action && typeof project === "string" && typeof text === "string" && text.trim());
  check(typeof due === "string");
  if (due) {
    check(/^\d{4}-\d\d-\d\d$/.test(due));
    const date = new Date(`${due}T00:00:00Z`);
    check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === due);
  }
  timestamp(completedAt);
  const item: FollowUp = { id, project, text, due, completedAt };
  if (source !== undefined) {
    record(source, ["path", "label", "mtime"]);
    const { path, label, mtime } = source;
    check(typeof path === "string" && typeof label === "string");
    timestamp(mtime);
    item.source = { path, label, mtime };
  }
  return item;
}

export function emptyReplica(actor: string): Replica {
  actorId(actor);
  return { schema: 1, actor, rows: Object.create(null) };
}

export function parseReplica(input: unknown): Replica {
  record(input, ["schema", "actor", "rows"]);
  check(input.schema === 1);
  actorId(input.actor);
  const replica = emptyReplica(input.actor);
  record(input.rows);
  for (const [key, row] of Object.entries(input.rows)) {
    const [field, company, action] = decode(key);
    check(["stage", "memo", "pin", "action"].includes(field) && keyFor(field, company, action) === key);
    record(row, ["clock", "at", "value"]);
    record(row.clock);
    const clock: Clock = Object.create(null);
    for (const [actor, n] of Object.entries(row.clock)) {
      actorId(actor);
      check(typeof n === "number" && Number.isSafeInteger(n) && n > 0);
      clock[actor] = n;
    }
    check(clock[replica.actor]);
    timestamp(row.at);
    replica.rows[key] = { clock, at: row.at, value: readValue(field, action, row.value) };
  }
  return replica;
}

export function same(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return a.id === b.id && a.project === b.project && a.text === b.text && a.due === b.due &&
    a.completedAt === b.completedAt && a.source?.path === b.source?.path &&
    a.source?.label === b.source?.label && a.source?.mtime === b.source?.mtime;
}

function covers(a: Clock, b: Clock): boolean {
  for (const actor in b) if (!(a[actor] >= b[actor])) return false;
  return true;
}

// Ignore dominated rows, including obsolete deliveries of a device file.
// A writer must have a single linear history for each key.
function frontier(replicas: readonly Replica[], key: string): Replica[] {
  const heads: Replica[] = [];
  next: for (const replica of replicas) {
    const row = replica.rows[key];
    if (!row) continue;
    for (let i = heads.length - 1; i >= 0; i--) {
      const other = heads[i];
      const old = other.rows[key];
      if (covers(old.clock, row.clock)) {
        if (covers(row.clock, old.clock)) check(other.actor === replica.actor && old.at === row.at && same(old.value, row.value));
        continue next;
      }
      if (covers(row.clock, old.clock)) heads.splice(i, 1);
      else check(other.actor !== replica.actor);
    }
    heads.push(replica);
  }
  // Prefer hiding a concurrently deleted item until the user restores it.
  // UUID order, not locale, delivery order or wall time, breaks other ties.
  if (heads.length < 2) return heads;
  return heads.sort((a, b) => Number(b.rows[key].value === null) - Number(a.rows[key].value === null) ||
    (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0));
}

function conflictFor(key: string, heads: Replica[]): Conflict | undefined {
  if (heads.length < 2 || !heads.some(replica => !same(heads[0].rows[key].value, replica.rows[key].value))) return;
  const [field, companyKey, action] = decode(key);
  // Include each write's dot so an edit-and-revert cannot validate a stale dialog.
  const id = JSON.stringify([key, ...heads.map(r => [r.actor, r.rows[key].clock[r.actor]])]);
  const versions = heads.map(({ actor, rows }) => ({ actor, at: rows[key].at, value: readValue(field, action, rows[key].value) }));
  return { id, field, companyKey, versions };
}

export function project(replicas: readonly Replica[], previous?: SharedState): { state: SharedState; conflicts: Conflict[] } {
  const state: SharedState = {
    stageOverrides: Object.create(null), companyMemos: Object.create(null),
    pinnedCompanies: [], followUps: Object.create(null),
  };
  const conflicts: Conflict[] = [];
  const keys = new Set<string>();
  for (const replica of replicas) for (const key of Object.keys(replica.rows)) keys.add(key);
  // Sorted action keys group each company's tasks together.
  let previousCompany: string | undefined;
  let previousActions: Map<string, FollowUp> | undefined;
  for (const key of [...keys].sort()) {
    const heads = frontier(replicas, key);
    const conflict = conflictFor(key, heads);
    if (conflict) conflicts.push(conflict);
    const value = heads[0].rows[key].value;
    if (value === null) continue;
    const [field, company, action] = decode(key);
    if (field === "pin") state.pinnedCompanies.push(company);
    else if (field === "stage") state.stageOverrides[company] = value as BoardStage;
    else if (field === "memo") state.companyMemos[company] = value as string;
    else {
      if (previousCompany !== company) {
        previousCompany = company;
        const items = previous?.followUps[company];
        previousActions = items && new Map(items.map(item => [item.id, item]));
      }
      const old = previousActions?.get(action!);
      (state.followUps[company] ??= []).push(old && same(old, value) ? old : readValue(field, action, value) as FollowUp);
    }
  }
  // Match editActions' due/completion order, retaining the sorted id tie-break.
  for (const items of Object.values(state.followUps)) items.sort((a, b) => {
    if (a.completedAt || b.completedAt) return a.completedAt && b.completedAt ? b.completedAt - a.completedAt : a.completedAt ? 1 : -1;
    return a.due === b.due ? 0 : !a.due || (b.due && a.due > b.due) ? 1 : -1;
  });
  return { state, conflicts };
}

/** True while two devices disagree about this action. A batch leaves the choice to the person. */
export function disputed(conflicts: readonly Conflict[], company: string, action: string): boolean {
  const key = keyFor("action", company, action);
  return conflicts.some(conflict => JSON.parse(conflict.id)[0] === key);
}

function writeRow(own: Replica, observed: readonly Replica[], key: string, value: Value): Row {
  const clock: Clock = { ...own.rows[key]?.clock };
  for (const replica of observed) {
    const seen = replica.rows[key]?.clock;
    if (!seen) continue;
    for (const actor in seen) clock[actor] = Math.max(clock[actor] ?? 0, seen[actor]);
  }
  clock[own.actor] = (clock[own.actor] ?? 0) + 1;
  check(Number.isSafeInteger(clock[own.actor]));
  return { clock, at: Date.now(), value };
}

export function commitReplica(own: Replica, observed: readonly Replica[], before: SharedState, after: SharedState): Replica {
  let result = own;
  let basis: readonly Replica[] | undefined;
  function change(field: Field, company: string, from: Value, to: Value, action?: string): void {
    if (same(from, to)) return;
    const key = keyFor(field, company, action);
    // Don't let an editor opened before a refresh overwrite a newer value or delete.
    basis ??= observed.includes(own) ? observed : [own, ...observed];
    const heads = frontier(basis, key);
    if (conflictFor(key, heads)) throw new Error("此项有多个版本，请先在 Hub 设置中选择要保留的版本。");
    const latest = heads[0]?.rows[key];
    if (latest && !same(latest.value, from)) throw new Error("其他设备已修改此项，请刷新后重试。");
    if (result === own) result = { ...own, rows: { ...own.rows } };
    result.rows[key] = writeRow(own, observed, key, readValue(field, action, to));
  }
  for (const [field, name] of [["memo", "companyMemos"], ["stage", "stageOverrides"]] as const) {
    const left = before[name], right = after[name];
    if (left === right) continue;
    for (const company of new Set([...Object.keys(left), ...Object.keys(right)])) {
      change(field, company, left[company] ?? null, right[company] ?? null);
    }
  }
  if (before.pinnedCompanies !== after.pinnedCompanies) {
    const left = new Set(before.pinnedCompanies), right = new Set(after.pinnedCompanies);
    for (const company of left) if (!right.has(company)) change("pin", company, true, null);
    for (const company of right) if (!left.has(company)) change("pin", company, null, true);
  }
  if (before.followUps !== after.followUps) {
    for (const company of new Set([...Object.keys(before.followUps), ...Object.keys(after.followUps)])) {
      const left = before.followUps[company], right = after.followUps[company];
      if (left === right) continue;
      const old = new Map(left?.map(item => [item.id, item]));
      check(old.size === (left?.length ?? 0));
      const seen = new Set<string>();
      for (const item of right ?? []) {
        check(!seen.has(item.id));
        seen.add(item.id);
        change("action", company, old.get(item.id) ?? null, item, item.id);
        old.delete(item.id);
      }
      for (const [id, item] of old) change("action", company, item, null, id);
    }
  }
  return result;
}

export function resolveReplica(own: Replica, observed: readonly Replica[], conflict: Conflict, actor: string): Replica {
  const action = conflict.versions.find(v => v.value !== null)?.value;
  const key = keyFor(conflict.field, conflict.companyKey, action && typeof action === "object" ? action.id : undefined);
  const current = conflictFor(key, frontier([own, ...observed], key));
  const selected = current?.versions.find(v => v.actor === actor);
  if (!current || !selected || current.id !== conflict.id || current.versions.length !== conflict.versions.length ||
    !current.versions.every((v, i) => {
      const old = conflict.versions[i];
      return old.actor === v.actor && old.at === v.at && same(old.value, v.value);
    })) throw new Error("同步冲突已变化，请刷新后重新选择。");
  return { ...own, rows: { ...own.rows, [key]: writeRow(own, observed, key, selected.value) } };
}
