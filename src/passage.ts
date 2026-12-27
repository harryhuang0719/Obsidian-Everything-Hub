/** Local text identity only, not a security digest. Keep neither the text
 * nor an old offset that could silently point at a different occurrence. */
export interface Passage { v: 1; length: number; rolling: number; check: number }

const noteLimit = 2 * 1024 * 1024;
const passageLimit = 64 * 1024;
const base = 65599;

function uint(value: unknown): value is number {
  return typeof value === "number" && value === (value >>> 0);
}

export function isPassage(value: unknown): value is Passage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Partial<Passage>;
  return p.v === 1 && uint(p.length) && p.length > 0 && p.length <= passageLimit &&
    uint(p.rolling) && uint(p.check) && Object.keys(p).length === 4;
}

// Always keep raw UTF-16 coordinates. Reading the last unit of each step
// folds CRLF into LF without allocating a normalized note or an offset map.
function next(raw: string, at: number): number {
  return at + (raw.charCodeAt(at) === 13 && raw.charCodeAt(at + 1) === 10 ? 2 : 1);
}

function splitsPair(raw: string, at: number): boolean {
  const before = raw.charCodeAt(at - 1), after = raw.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

// Independent, non-rolling second check for candidate windows only.
function checksum(raw: string, from: number, to: number): number {
  let hash = 2166136261;
  while (from < to) {
    from = next(raw, from);
    hash = Math.imul(hash ^ raw.charCodeAt(from - 1), 16777619);
  }
  return hash >>> 0;
}

export function capturePassage(raw: string, from: number, to: number): Passage | undefined {
  if (typeof raw !== "string" || raw.length > noteLimit || !uint(from) || !uint(to) || from >= to || to > raw.length) return;
  while (from < to && /\s/.test(raw[from])) from++;
  while (from < to && /\s/.test(raw[to - 1])) to--;
  if (from === to || splitsPair(raw, from) || splitsPair(raw, to)) return;
  let length = 0, rolling = 0;
  for (let i = from; i < to;) {
    if (++length > passageLimit) return;
    i = next(raw, i);
    rolling = Math.imul(rolling + raw.charCodeAt(i - 1), base);
  }
  const passage: Passage = { v: 1, length, rolling: rolling >>> 0, check: checksum(raw, from, to) };
  // A duplicate at capture could become a misleading unique hit after deletion.
  return resolvePassage(raw, passage)?.from === from ? passage : undefined;
}

export function resolvePassage(raw: string, passage: Passage): { from: number; to: number } | undefined {
  if (typeof raw !== "string" || raw.length > noteLimit || !isPassage(passage) || raw.length < passage.length) return;
  let match: { from: number; to: number } | undefined;
  let from = 0, rolling = 0, power = 1, checks = 0;
  // Include overlapping occurrences. Cap rescans even if the rolling filter
  // repeatedly collides; inability to establish uniqueness means file only.
  for (let to = 0, count = 0; to < raw.length;) {
    if (count === passage.length) {
      from = next(raw, from);
      rolling -= Math.imul(raw.charCodeAt(from - 1), power);
    } else {
      power = Math.imul(power, base);
      count++;
    }
    to = next(raw, to);
    rolling = Math.imul(rolling + raw.charCodeAt(to - 1), base);
    if (count !== passage.length || (rolling >>> 0) !== passage.rolling) continue;
    if (++checks > 8) return;
    if (checksum(raw, from, to) !== passage.check) continue;
    if (match || splitsPair(raw, from) || splitsPair(raw, to)) return;
    match = { from, to };
  }
  return match;
}
