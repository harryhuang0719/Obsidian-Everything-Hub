/** Keep one offset per 128 literal matches, not a DOM Range per hit. Match
 * against the displayed string so an occurrence can cross a link alias. */
const stride = 128;
export class TextMatches {
  readonly count: number;
  private checkpoints: number[] = [];
  private pattern: RegExp;

  constructor(private text: string, readonly query: string) {
    this.pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    let count = 0;
    if (query) {
      while (this.pattern.test(text)) {
        if (count % stride === 0) this.checkpoints.push(this.pattern.lastIndex - query.length);
        count++;
      }
    }
    this.count = count;
  }

  offset(index: number): number {
    if (index < 0 || index >= this.count) return -1;
    let offset = this.checkpoints[Math.floor(index / stride)];
    this.pattern.lastIndex = offset + this.query.length;
    for (let i = index % stride; i > 0; i--) {
      this.pattern.test(this.text);
      offset = this.pattern.lastIndex - this.query.length;
    }
    return offset;
  }
}

/** A snapshot of the mounted, inert preview, not Markdown source or property
 * text. Existing links, text selection and the editor stay untouched. */
class Column {
  last?: Range;
  width = 0;
  private runs: { node: Text; start: number }[] = [];
  readonly hits: TextMatches;
  constructor(readonly body: HTMLElement, query: string) {
    const pre = body.querySelector<HTMLElement>(".cdh-preview-markdown")!;
    this.hits = new TextMatches(pre.textContent ?? "", query);
    if (!this.hits.count) return;
    const walker = pre.ownerDocument.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let node: Node | null, length = 0;
    while ((node = walker.nextNode())) {
      const text = node as Text;
      if (!text.length) continue;
      this.runs.push({ node: text, start: length });
      length += text.length;
    }
  }

  private run(at: number) {
    let lo = 0, hi = this.runs.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.runs[mid].start <= at) lo = mid;
      else hi = mid;
    }
    return this.runs[lo];
  }

  range(index: number): Range {
    const from = this.hits.offset(index), to = from + this.hits.query.length;
    const a = this.run(from), b = this.run(to - 1);
    const range = this.body.ownerDocument.createRange();
    range.setStart(a.node, from - a.start);
    range.setEnd(b.node, to - b.start);
    return range;
  }
}

/** CSS highlights are document-wide. Only own our two registrations; never
 * clear another view's highlights or put markup inside the note. */
export class ReaderFind {
  private columns: Column[] = [];
  private boxes: HTMLElement[] = [];
  private painted = new Map<string, Highlight>();
  private registry: Map<string, Highlight>;
  private win: Window & typeof globalThis;
  private index = 0;
  private total = 0;

  constructor(private bodies: HTMLElement[], private activate: (column: number) => void) {
    this.win = bodies[0].ownerDocument.defaultView!;
    this.registry = this.win.CSS.highlights as HighlightRegistry & Map<string, Highlight>;
  }

  private highlight(name: string, ranges: Range[]): boolean {
    if (!this.registry || !this.win.Highlight || (this.registry.has(name) && this.registry.get(name) !== this.painted.get(name))) return false;
    const paint = new this.win.Highlight(...ranges);
    if (name === "cdh-read-current") paint.priority = 1;
    this.registry.set(name, paint);
    this.painted.set(name, paint);
    return true;
  }

  private clearBoxes(): void {
    for (const box of this.boxes) box.remove();
    this.boxes.length = 0;
  }

  private reveal(column: Column, range: Range, current: boolean): void {
    const { body } = column;
    column.last = range;
    column.width = body.clientWidth;
    const bounds = body.getBoundingClientRect();
    const line = range.getBoundingClientRect();
    if (line.top < bounds.top + 6 || line.bottom > bounds.bottom - 6) {
      body.scrollTop += line.top - bounds.top - Math.max(6, (body.clientHeight - line.height) / 3);
    }
    if (!current || this.highlight("cdh-read-current", [range])) return;
    // Older WebViews: a noninteractive overlay follows the scrollport. Never
    // use the system text selection to fake a highlight.
    for (const rect of Array.from(range.getClientRects())) {
      if (!rect.width || !rect.height) continue;
      const box = body.createSpan({ cls: "cdh-read-hit-box", attr: { "aria-hidden": "true" } });
      Object.assign(box.style, { top: `${rect.top - bounds.top + body.scrollTop}px`, left: `${rect.left - bounds.left}px`,
        width: `${rect.width}px`, height: `${rect.height}px` });
      this.boxes.push(box);
    }
  }

  search(query: string): void {
    this.clear();
    if (!query) return;
    this.columns = this.bodies.map(body => new Column(body, query));
    const marks: Range[] = [];
    for (const col of this.columns) {
      this.total += col.hits.count;
      for (let i = 0; i < Math.min(64, col.hits.count); i++) marks.push(col.range(i));
    }
    if (!this.total) return;
    this.highlight("cdh-read-found", marks);
    // Bring both documents to the first occurrence without coupling their scroll.
    if (this.countIn(0) && this.countIn(1)) this.reveal(this.columns[1], this.columns[1].range(0), false);
    this.move(0);
  }

  get current(): number { return this.total ? this.index + 1 : 0; }
  get count(): number { return this.total; }
  countIn(column: number): number { return this.columns[column]?.hits.count ?? 0; }

  firstIn(column: number): void {
    if (!this.countIn(column)) return;
    this.index = column ? this.countIn(0) : 0;
    this.move(0);
  }

  move(delta: number): void {
    if (!this.total) return;
    this.index = (this.index + delta + this.total) % this.total;
    const at = this.index < this.countIn(0) ? 0 : 1;
    const col = this.columns[at];
    this.clearBoxes();
    this.activate(at);
    this.reveal(col, col.range(this.index - (at ? this.countIn(0) : 0)), true);
  }

  /** Keyboard insets may reflow long paragraphs, especially on a landscape
   * phone. Follow the same text, not the old pixel coordinate, in both panes. */
  reflow(finishing = false): void {
    if (!this.total) return;
    this.clearBoxes();
    const selected = this.index < this.countIn(0) ? 0 : 1;
    this.columns.forEach((column, i) => {
      if (column.last && (!finishing || column.width !== column.body.clientWidth)) {
        this.reveal(column, column.last, !finishing && i === selected);
      }
    });
  }

  clear(): void {
    this.clearBoxes();
    for (const [name, paint] of this.painted) {
      if (this.registry.get(name) === paint) this.registry.delete(name);
    }
    this.painted.clear();
    this.columns = [];
    this.index = this.total = 0;
  }
}
