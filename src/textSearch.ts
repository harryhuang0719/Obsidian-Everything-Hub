import type { App, OpenViewState } from "obsidian";
import type { NoteRecord } from "./types";

const FILLERS = new Set("的了在是有和与为对等不也都就上下中个这那之以于及或被把从到将可会要能很更最非常");
const LONGEST = 24;
export const latin = (sign?: string) => !!sign && /[a-z0-9]/.test(sign);
const cjk = (word: string) => /[\u3400-\u9fff]/.test(word);
/** "ai" is not meant in "training": a few letters have to begin a word. */
const short = (word: string) => /^[a-z0-9]{1,3}(?![a-z0-9])/.test(word);

type Rule = [pattern: RegExp, to: " " | "" | "$1"];
// Every pattern has an end: a note full of open brackets must not hold up the window.
/** No marks, no addresses, no picture that is written into the note. A phrase stays whole across bold type. */
const READING: Rule[] = [
  [/data:[\w/+.-]{1,100};base64,[\w+/=]+/g, " "],
  [/!\[[^\]\n]{0,400}\]\([^)\n]{0,2000}\)/g, " "],
  [/\[([^\]\n]{1,400})\]\([^)\n]{0,2000}\)/g, "$1"],
  [/[*`]+|__|~~|==/g, ""],
  [/[#>|]+/g, " "],
  [/\s+/g, " "],
  [/^ | $/g, ""],
];
/** No space next to a Chinese sign, because the same word is written with and without. */
const COMPARING: Rule[] = [[/\s+/g, " "], [/([\u3400-\u9fff]) /g, "$1"], [/ ([\u3400-\u9fff])/g, "$1"]];

const apply = (text: string, rules: readonly Rule[]) => rules.reduce((told, [pattern, to]) => told.replace(pattern, to), text);
/** Small letters, one for one: this is the only letter that would become two. */
export const small = (text: string) => text.replace(/\u0130/g, "i").toLowerCase();

/** What is known of a note without its text. One property ends where the next begins. */
export const propertiesOf = (note: NoteRecord): string => [note.sector, note.subsector, note.rawSector, ...note.tags, ...note.participants].join("|");
export const namesOf = (note: NoteRecord): string => [note.company, note.title, propertiesOf(note)].join("|");

/** Where the text begins, behind the properties. */
function textStart(raw: string): number {
  const end = /^\uFEFF?---\r?\n/.test(raw) ? raw.indexOf("\n---", 3) : -1;
  return end < 0 ? 0 : end + 4;
}

/** A note as it is read. */
export const plainText = (raw: string): string => apply(raw.slice(textStart(raw)), READING);

/** A text as it is compared. */
export const tight = (text: string): string => apply(small(text), COMPARING);

/** A note as it is compared, and for every sign in it the place in the note as it is written. */
export function traced(raw: string): { text: string; back(at: number): number } {
  const start = textStart(raw), steps: [now: number, before: number][][] = [];
  let text = small(raw.slice(start));
  for (const [pattern, to] of [...READING, ...COMPARING]) {
    const cuts: [number, number][] = [[0, 0]];
    let length = 0, last = 0;
    text = text.replace(pattern, (all: string, ...found) => {
      const said = to === "$1" ? found[0] as string : to, at = found.find(value => typeof value === "number") as number;
      length += at - last;
      last = at + all.length;
      cuts.push([length, to === "$1" ? at + all.indexOf(said) : at], [length += said.length, last]);
      return said;
    });
    steps.push(cuts);
  }
  return { text, back: at => start + steps.reduceRight((place, cuts) => {
    let low = 0, high = cuts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (cuts[middle][0] <= place) low = middle;
      else high = middle - 1;
    }
    return cuts[low][1] + place - cuts[low][0];
  }, at) };
}

function placeIn(text: string, word: string): number {
  let at = text.indexOf(word);
  if (short(word)) while (at > 0 && latin(text[at - 1])) at = text.indexOf(word, at + 1);
  return at;
}

/** Whether a text, made tight, has the word. */
export const holds = (text: string, word: string): boolean => placeIn(text, word) >= 0;

/** Whether a word can be looked for in parts: a Chinese phrase that was typed in one go. */
export const divisible = (word: string): boolean => word.length >= 4 && word.length <= LONGEST && cjk(word);

/** The phrase laid out from what is there: every part has two signs or more, and only small words can be missing. */
export function partsOf(word: string, has: (part: string) => boolean): string[] | undefined {
  if (!divisible(word)) return;
  const dead = new Set<number>();
  const lay = (from: number): string[] | undefined => {
    if (from === word.length) return [];
    if (dead.has(from)) return;
    for (let end = from + 2; end <= word.length && has(word.slice(from, end)); end++) {
      const rest = latin(word[end - 1]) && latin(word[end]) ? undefined : lay(end);
      if (rest) return [word.slice(from, end), ...rest];
    }
    const rest = FILLERS.has(word[from]) ? lay(from + 1) : undefined;
    if (!rest) dead.add(from);
    return rest;
  };
  const parts = lay(0);
  return parts?.length ? parts : undefined;
}

/** Where a note answers: at the phrase, else at one of its words, first of all at one that the names do not have. */
export function placeInNote(raw: string, query: string, names = ""): [from: number, to: number] | undefined {
  const phrase = tight(query).trim(), terms = small(query).trim().split(/\s+/), known = tight(names);
  if (!phrase) return;
  const { text, back } = traced(raw), has = (part: string) => holds(text, part) || holds(known, part);
  for (const words of [[phrase], terms, terms.flatMap(term => partsOf(term, has) ?? [])]) {
    for (const word of [...words.filter(word => !holds(known, word)), ...words.filter(word => holds(known, word))]) {
      const at = placeIn(text, word);
      if (at >= 0) return [back(at), back(at + word.length - 1) + 1];
    }
  }
}

/** Opens a note where it answers, the way the search of the host does. */
export async function openingAt(app: App, note: NoteRecord, query: string): Promise<OpenViewState | undefined> {
  const file = app.vault.getFileByPath(note.path), content = file ? await app.vault.cachedRead(file).catch(() => "") : "", place = placeInNote(content, query, namesOf(note));
  return place && app.vault.getFileByPath(note.path) === file ? { eState: { match: { content, matches: [place] } } } : undefined;
}

/** Whether the name has the word with one sign wrong, missing, too many or swapped with the next one. The first sign has to be right. */
export function nearly(name: string, word: string): boolean {
  if (word.length < 4) return false;
  for (let from = name.indexOf(word[0]); from >= 0; from = name.indexOf(word[0], from + 1)) {
    if (latin(word[0]) && latin(name[from - 1])) continue;
    let n = 1;
    while (n < word.length && name[from + n] === word[n]) n++;
    const at = from + n, rest = (skipped: number, typed: number) => name.startsWith(word.slice(n + typed), at + skipped);
    if (rest(1, 1) || rest(1, 0) || rest(0, 1) || (name[at] === word[n + 1] && name[at + 1] === word[n] && rest(2, 2))) return true;
  }
  return false;
}
