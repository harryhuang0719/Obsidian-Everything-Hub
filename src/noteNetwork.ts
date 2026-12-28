import type { RelationNode } from "./relationships";
import type { CompanyEntity, NoteRecord } from "./types";

export type NeighborGroup = "incoming" | "outgoing" | "people" | "chain";

export interface NetworkPoint {
  kind: "project" | "note" | "linked" | "people" | "chain";
  name: string;
  file?: NoteRecord;
  relation?: RelationNode;
  edges: number[];
}

interface Edge {
  from: number;
  to: number;
  kind: "link" | "member" | "property";
}

/** Temporary, path-keyed topology. Only positive, resolved note pairs are
 * citations. Project membership and explicit properties remain distinct. */
export class NoteNetwork {
  readonly points: NetworkPoint[] = [];
  readonly edges: Edge[] = [];
  readonly files = new Map<string, number>();
  links = 0;
  limited = false;

  constructor(readonly project: CompanyEntity, readonly vault = false) {
    if (!vault) this.points.push({ name: project.name, kind: "project", edges: [] });
  }

  private join(from: number, to: number, kind: Edge["kind"]): void {
    const id = this.edges.length;
    this.edges.push({ from, to, kind });
    this.points[from].edges.push(id);
    this.points[to].edges.push(id);
  }

  addFile(file: NoteRecord): number {
    const previous = this.files.get(file.path);
    if (previous !== undefined) return previous;
    const id = this.points.length;
    const own = file.companyKey === this.project.key;
    this.files.set(file.path, id);
    this.points.push({ kind: own ? "note" : "linked", name: file.title, file, edges: [] });
    if (own && !this.vault) this.join(0, id, "member");
    return id;
  }

  // The resolvedLinks cache has one entry per directed pair, regardless of
  // how many times that destination was linked inside the same source file.
  link(from: NoteRecord, to: NoteRecord): void {
    if (from.path === to.path) return;
    const extra = Number(!this.files.has(from.path)) + Number(!this.files.has(to.path));
    if (this.links >= 4096 || this.files.size + extra > (this.vault ? 1600 : 1024)) {
      this.limited = true;
      return;
    }
    this.join(this.addFile(from), this.addFile(to), "link");
    this.links++;
  }

  addProperties(nodes: RelationNode[], kind: "people" | "chain"): void {
    let remaining = 512;
    for (let i = 0; i < nodes.length; i++) {
      if (i >= 96 || remaining === 0) { this.limited = true; return; }
      const relation = nodes[i];
      const id = this.points.length;
      this.points.push({ name: relation.name, relation, kind, edges: [] });
      const seen = new Set<number>();
      for (const proof of relation.evidence) {
        const source = this.files.get(proof.source.path);
        if (source === undefined || seen.has(source)) continue;
        if (!remaining) { this.limited = true; return; }
        seen.add(source);
        this.join(source, id, "property");
        remaining--;
      }
    }
  }

  /** Shortest sequence of note IDs, including both endpoints. Walk links
   * either way; the original directed edges remain the source of proof. */
  citationPath(start: number, end: number): number[] | undefined {
    if (!this.points[start]?.file || !this.points[end]?.file) return;
    if (start === end) return [start];
    const previous = new Int32Array(this.points.length).fill(-1);
    previous[start] = start;
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      for (const index of this.points[id].edges) {
        const { kind, from, to } = this.edges[index];
        if (kind !== "link") continue;
        const next = from === id ? to : from;
        if (previous[next] !== -1) continue;
        previous[next] = id;
        if (next === end) {
          const path = [end];
          for (let at = id; at !== start; at = previous[at]) path.push(at);
          path.push(start);
          return path.reverse();
        }
        queue.push(next);
      }
    }
  }

  /** A reciprocal citation is one neighbor in All and is reachable from
   * either direction. Project membership never counts as a citation. */
  groups(id: number): Record<NeighborGroup, number[]> {
    const groups: Record<NeighborGroup, number[]> = { incoming: [], outgoing: [], people: [], chain: [] };
    const directions = new Map<number, number>();
    for (const index of this.points[id].edges) {
      const { from, to, kind } = this.edges[index];
      const peer = from === id ? to : from;
      if (kind === "link") directions.set(peer, (directions.get(peer) ?? 0) | (from === id ? 1 : 2));
      else if (kind === "property") {
        const type = this.points[peer].kind;
        if (type === "people" || type === "chain") groups[type].push(peer);
      }
    }
    // Keep mutual links on page one even if their reverse edge was read last.
    for (const [peer, mask] of directions) if (mask === 3) {
      groups.incoming.push(peer);
      groups.outgoing.push(peer);
    }
    for (const [peer, mask] of directions) {
      if (mask === 1) groups.outgoing.push(peer);
      if (mask === 2) groups.incoming.push(peer);
    }
    return groups;
  }

  neighborhood(id: number): Map<number, string> {
    const found = new Map<number, string>();
    for (const index of this.points[id].edges) {
      const { from, to, kind } = this.edges[index];
      const other = id === from ? to : from;
      if (kind === "member") found.set(other, id === from ? "项目笔记" : "所属项目");
      else if (kind === "property") found.set(other, this.points[to].relation!.label);
      else found.set(other, found.has(other) ? "双向" : id === from ? "链出" : "链入");
    }
    return found;
  }
}

/** A fixed number of spring passes with local repulsion, not a live physics
 * loop. Yield between passes for the modal's time budget. Coordinates stay
 * independent of screen size, so rotation and zoom never rerun layout. */
export function* layoutNetwork(net: NoteNetwork): Generator<void, Float32Array> {
  const count = net.points.length;
  const pos = new Float32Array(2 * count);
  if (count < 2) return pos;
  const offset = net.vault ? 0 : 1;
  const force = new Float32Array(pos.length);
  const weights = new Float32Array(count);
  const radius = Math.sqrt(count) * 1.4 + 5;
  const side = Math.ceil(radius * 2 / 3) + 3;
  const bins = new Int32Array(side * side);
  const next = new Int32Array(count);
  // Seed a hub and its actual neighbors together. A global spiral alone
  // leaves long chords across large maps after the bounded relaxation.
  const hubs = net.points.map((_, i) => i).sort((a, b) => net.points[b].edges.length - net.points[a].edges.length);
  const placed = new Uint8Array(count);
  const angle = 2.39996323;
  let used = offset;
  if (offset) placed[0] = 1;
  for (const i of hubs) {
    weights[i] = 1 / Math.sqrt(Math.max(1, net.points[i].edges.length));
    if (placed[i]) continue;
    const d = Math.sqrt(used++) * 1.05;
    const x = Math.cos(i * angle) * d, y = Math.sin(i * angle) * d;
    placed[i] = 1;
    pos[2 * i] = x;
    pos[2 * i + 1] = y;
    let local = 0;
    for (const edge of net.points[i].edges) {
      const { from, to } = net.edges[edge];
      const j = from === i ? to : from;
      if (placed[j]) continue;
      placed[j] = 1;
      used++;
      const r = Math.sqrt(++local);
      pos[j * 2] = Math.max(-radius, Math.min(radius, x + r * Math.cos(local * angle)));
      pos[j * 2 + 1] = Math.max(-radius, Math.min(radius, y + r * Math.sin(local * angle)));
    }
  }
  const passes = count > 400 ? 32 : 64;
  for (let pass = 0; pass < passes; pass++) {
    yield;
    bins.fill(-1);
    force.fill(0);
    for (let i = 0; i < count; i++) {
      const a = 2 * i, x = pos[a], y = pos[a + 1];
      const cell = 1 + Math.floor((x + radius) / 3) + side * (1 + Math.floor((y + radius) / 3));
      for (let row = cell - side; row <= cell + side; row += side) {
        for (let b = row - 1; b <= row + 1; b++) {
          for (let j = bins[b]; j !== -1; j = next[j]) {
            const k = j * 2, dx = x - pos[k], dy = y - pos[k + 1];
            const d2 = dx * dx + dy * dy;
            if (d2 >= 9) continue;
            const repel = 0.38 * (1 / Math.max(0.001, d2) - 1 / 9);
            force[a] += dx * repel;
            force[a + 1] += dy * repel;
            force[k] -= dx * repel;
            force[k + 1] -= dy * repel;
          }
        }
      }
      next[i] = bins[cell];
      bins[cell] = i;
    }
    for (const { from, to, kind } of net.edges) {
      const a = from * 2, b = to * 2, dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1];
      const distance = Math.max(0.1, Math.sqrt(dx * dx + dy * dy));
      const pull = kind === "member" ? 0.012 : Math.min(0.25 * (1 - 1.1 / distance), 0.48 / distance);
      force[a] += dx * pull * weights[from];
      force[a + 1] += dy * pull * weights[from];
      force[b] -= dx * pull * weights[to];
      force[b + 1] -= dy * pull * weights[to];
    }
    const speed = 0.82 - 0.68 * pass / passes;
    for (let a = offset * 2; a < pos.length; a++) {
      const change = Math.max(-1, Math.min(1, force[a] - pos[a] * 0.004));
      pos[a] = Math.max(-radius, Math.min(radius, pos[a] + change * speed));
    }
  }
  return pos;
}
