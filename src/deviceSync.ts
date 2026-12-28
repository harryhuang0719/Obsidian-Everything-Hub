import { Notice, Platform, TFile } from "obsidian";
import type { App, DataAdapter } from "obsidian";
import { PERSONAL_DIR, uniqueId } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import { commitReplica, emptyReplica, parseReplica, project, resolveReplica } from "./sharedState";
import type { Conflict, Replica, SharedState } from "./sharedState";

const STORE = "cdh-deal-hub:replicas-v1";
const PRIVATE_FIELDS = "cdh-deal-hub:local-annotations";
const SECRET = "cdh-hub-pairing";
const MAX_BYTES = 2_000_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export type SyncScope = "stages" | "all";
const deviceType = Platform.isWin ? "Windows" : Platform.isIosApp ? Platform.isTablet ? "iPad" : "iPhone" :
  Platform.isMobileApp ? "Android" : Platform.isMacOS ? "Mac" : "其他设备";

// seq counts file writes. revision counts board changes only, so a receipt
// never generates another receipt. No device name or account ID is exchanged.
interface BoardReceipt { revision: number; received: Record<string, number>; platform: string }
interface Packet { seq: number; doc: Replica; board?: BoardReceipt }
interface Cache { actor: string; packets: Packet[]; dirty: boolean; paused: boolean; channel: string; scope?: SyncScope }
const protocol = (scope: SyncScope = "all") => scope === "stages" ? "board1" : "hub1";
const empty = project([]).state;
const stagesOf = (s: SharedState): SharedState => ({ ...empty, stageOverrides: s.stageOverrides });
const annotationsOf = (s: SharedState) => ({ pinnedCompanies: s.pinnedCompanies, companyMemos: s.companyMemos, followUps: s.followUps });
const docs = (cache: Cache) => cache.packets.map(p => p.doc);
const own = (cache: Cache) => cache.packets.find(p => p.doc.actor === cache.actor)!;

export function sharedFields(s: SharedState): SharedState {
  return { stageOverrides: s.stageOverrides, companyMemos: s.companyMemos, pinnedCompanies: s.pinnedCompanies, followUps: s.followUps };
}

export async function ensureSyncDir(adapter: DataAdapter, dir: string): Promise<void> {
  let path = "";
  for (const part of dir.split("/")) {
    path = path ? `${path}/${part}` : part;
    if (!await adapter.exists(path)) {
      try { await adapter.mkdir(path); }
      catch (error) { if (!await adapter.exists(path)) throw error; }
    }
  }
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
function fromBase64(text: string) {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

// The opaque channel locates the correct set of notes. The key is a separate
// random value kept in Obsidian SecretStorage, never in the shared vault.
async function pairing(code: string) {
  const parts = code.trim().split(".");
  if (parts.length !== 3 || !["hub1", "board1"].includes(parts[0]) || !UUID.test(parts[1]) || !/^[A-Za-z0-9+/]{43}=$/.test(parts[2])) {
    throw new Error("配对码格式不正确。请复制桌面端显示的完整配对码。");
  }
  const scope: SyncScope = parts[0] === "board1" ? "stages" : "all";
  const key = await crypto.subtle.importKey("raw", fromBase64(parts[2]), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { channel: parts[1], key, scope };
}

function cipher(path: string, iv: Uint8Array<ArrayBuffer>, scope?: SyncScope) {
  return { name: "AES-GCM", additionalData: new TextEncoder().encode(`${protocol(scope)}:${path}`), iv };
}

function validateBoard(packet: Packet): void {
  const b = packet.board;
  if (!b || !Number.isSafeInteger(b.revision) || b.revision < 1 || b.revision > packet.seq ||
      !["Mac", "Windows", "iPad", "iPhone", "Android", "其他设备"].includes(b.platform) ||
      !b.received || typeof b.received !== "object" || Array.isArray(b.received) ||
      Object.entries(b.received).some(([id, n]) => !UUID.test(id) || !Number.isSafeInteger(n) || n < 1) ||
      Object.keys(packet.doc.rows).some(k => JSON.parse(k)[0] !== "stage")) {
    throw new Error("阶段通道只接受看板位置和接收回执。");
  }
}

async function pack(packet: Packet, path: string, key: CryptoKey | null, scope?: SyncScope) {
  if (scope === "stages") {
    if (!key) throw new Error("看板尚未完成配对。");
    validateBoard(packet);
  }
  const raw = JSON.stringify(packet);
  if (!key) return raw;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(cipher(path, iv, scope), key, new TextEncoder().encode(raw));
  return `${protocol(scope)}.${toBase64(iv)}.${toBase64(new Uint8Array(body))}\n`;
}

async function unpack(raw: string, path: string, key: CryptoKey | null, scope?: SyncScope): Promise<Packet> {
  if (key) {
    const parts = raw.trim().split(".");
    if (parts.length !== 3 || parts[0] !== protocol(scope)) throw new Error("配对范围不匹配");
    const iv = fromBase64(parts[1]);
    if (iv.length !== 12) throw new Error("配对文件不完整");
    const data = await crypto.subtle.decrypt(cipher(path, iv, scope), key, fromBase64(parts[2]));
    raw = new TextDecoder().decode(data);
  }
  const { seq, doc, board } = JSON.parse(raw);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error("设备版本无效");
  const packet: Packet = { seq, doc: parseReplica(doc) };
  if (scope === "stages") {
    packet.board = board;
    validateBoard(packet);
  }
  return packet;
}

function acknowledge(cache: Cache): Cache {
  if (cache.scope !== "stages") return cache;
  const local = own(cache);
  const board = local.board!;
  let received = board.received;
  for (const peer of cache.packets) {
    const id = peer.doc.actor;
    if (id === cache.actor || (received[id] ?? 0) >= peer.board!.revision) continue;
    if (received === board.received) received = { ...received };
    received[id] = peer.board!.revision;
  }
  if (received === board.received) return cache;
  const packet = { ...local, seq: local.seq + 1, board: { ...board, received } };
  return { ...cache, dirty: true, packets: cache.packets.map(p => p === local ? packet : p) };
}

/** One writer per file. The local outbox is durable before a vault write is
 * attempted. Delayed downloads, missing peers and old files never clear it. */
export class DeviceSync {
  readonly personal: boolean;
  readonly team: boolean;
  conflicts: Conflict[] = [];
  error = "";
  lastRead = 0;
  private cache?: Cache;
  private key: CryptoKey | null = null;
  private readonly stamps = new Map<string, string>();

  constructor(private app: App, private profile: VaultProfile) {
    this.personal = profile.personal;
    this.team = profile.team;
  }
  get enabled() { return !!this.cache; }
  get paused() { return !!this.cache?.paused; }
  get pending() { return !!this.cache?.dirty; }
  get peerCount() { return (this.cache?.packets.length ?? 1) - 1; }
  get canPair() { return this.team && !!this.profile.teamDir && this.profile.current && !!this.app.secretStorage && !!crypto.subtle; }
  get paired() { return !!this.key; }
  get code() { return this.app.secretStorage?.getSecret(SECRET) ?? ""; }
  get dir() { return this.personal ? PERSONAL_DIR : this.profile.teamDir; }

  get stageOnly() { return this.cache?.scope === "stages"; }

  get receipts() {
    const cache = this.cache;
    if (!cache || !this.stageOnly) return [];
    const revision = own(cache).board!.revision;
    return cache.packets.filter(p => p.doc.actor !== cache.actor).map(({ doc, board }) => ({
      device: `${board!.platform} · ${doc.actor.slice(0, 6)}`,
      received: (board!.received[cache.actor] ?? 0) >= revision,
    }));
  }

  get boardStatus(): string {
    if (!this.stageOnly) return "";
    if (this.error || !this.paired) return "看板同步需检查";
    if (this.paused) return "看板同步已暂停";
    if (this.pending) return "看板待写入";
    if (!this.peerCount) return "看板 · 等待其他设备配对";
    const count = this.receipts.filter(r => r.received).length;
    return `看板 · ${count}/${this.peerCount} 台已接收`;
  }

  owns(path: string): boolean {
    return !!this.cache && path === this.path(this.cache.channel, this.cache.actor);
  }

  private seed(initial: SharedState, channel: string, announce = false, scope: SyncScope = "all"): Cache {
    const actor = uniqueId();
    const blank = emptyReplica(actor);
    const doc = commitReplica(blank, [], empty, scope === "stages" ? stagesOf(initial) : initial);
    const dirty = announce || doc !== blank;
    const packet: Packet = { seq: dirty ? 1 : 0, doc };
    if (scope === "stages") packet.board = { revision: 1, received: {}, platform: deviceType };
    return { actor, channel, dirty, scope, paused: false, packets: [packet] };
  }

  private persist(cache: Cache): void {
    this.app.saveLocalStorage(STORE, cache);
    // Obsidian can silently drop a write at the local storage quota. Never
    // acknowledge another device until the corresponding version is durable.
    const stored: Cache | null = this.app.loadLocalStorage(STORE);
    if (stored?.actor !== cache.actor || stored.channel !== cache.channel || stored.dirty !== cache.dirty ||
        stored.paused !== cache.paused || stored.packets.length !== cache.packets.length ||
        cache.packets.some((p, i) => stored.packets[i].seq !== p.seq || stored.packets[i].doc.actor !== p.doc.actor)) {
      throw new Error("本机未能保存设备记录，请检查存储空间后重试。");
    }
  }

  private install(cache: Cache, settings: SharedState, persist = true) {
    const merged = project(docs(cache), settings);
    if (persist) this.persist(cache);
    this.cache = cache;
    this.conflicts = merged.conflicts;
    if (cache.scope === "stages") settings.stageOverrides = merged.state.stageOverrides;
    else Object.assign(settings, merged.state);
  }

  async load(settings: SharedState): Promise<void> {
    if (!this.personal && !this.team) return;
    const saved: Cache | null = this.app.loadLocalStorage(STORE);
    if (saved && (this.personal ? saved.channel === "personal" : UUID.test(saved.channel))) {
      if (saved.scope === "stages") {
        for (const packet of saved.packets) validateBoard(packet);
        const local = this.app.loadLocalStorage(PRIVATE_FIELDS);
        if (local) Object.assign(settings, annotationsOf(local));
      }
      this.install(saved, settings, false);
      if (this.team && this.canPair && this.code) {
        const pair = await pairing(this.code).catch(() => null);
        if (pair?.channel === saved.channel && pair.scope === (saved.scope ?? "all")) this.key = pair.key;
      }
    } else if (this.personal) {
      const cache = this.seed(settings, "personal");
      this.install(cache, settings, cache.dirty);
    }
  }

  /** Creation is explicit. A joining device authenticates a peer before it
   * publishes anything, including its own pre-pairing local edits. */
  async pair(settings: SharedState, supplied?: string, requested: SyncScope = "stages", active = () => true): Promise<void> {
    const check = () => {
      if (!active() || !this.canPair || this.key || !this.profile.matchesSetup()) throw new Error("配对状态或成员目录已变化，请重新检查。");
      if (!this.cache && this.profile.owner !== this.profile.preferredOwner) throw new Error("请先确认自己的成员目录。");
      if (!this.cache && (this.app.loadLocalStorage(STORE) || (this.code && this.code !== supplied?.trim()))) {
        throw new Error("本机已有配对记录，请检查原配对码，不要重复创建。");
      }
    };
    check();
    if (this.cache && supplied === undefined) throw new Error("请使用最初的配对码恢复此设备。");
    const code = supplied === undefined ? `${protocol(requested)}.${uniqueId()}.${toBase64(crypto.getRandomValues(new Uint8Array(32)))}` : supplied.trim();
    const { channel, key, scope } = await pairing(code);
    if (scope !== requested) throw new Error("配对码的同步范围不符，请核对后重新选择。");
    if (this.cache && (this.cache.channel !== channel || (this.cache.scope ?? "all") !== scope)) throw new Error("请使用最初的配对码恢复此设备。");
    let cache = this.cache ?? this.seed(settings, channel, true, scope);
    if (supplied !== undefined) {
      const packets = await this.scan(cache, key, true).catch(() => { throw new Error("配对码与同步文件不匹配。请核对配对码，等待 Obsidian Sync 完成后再试。"); });
      if (packets.length < 2) throw new Error("尚未收到桌面端的配对文件。请先完成 Obsidian Sync，再重试。");
      cache = { ...cache, packets };
    }
    check();
    this.app.secretStorage.setSecret(SECRET, code);
    if (this.code !== code) throw new Error("本机未能保存配对码，请检查设备安全存储。");
    this.install(acknowledge(cache), settings);
    this.key = key;
    await this.refresh(settings, true);
  }

  setPaused(paused: boolean): void {
    const cache = { ...this.cache!, paused };
    this.persist(cache);
    this.cache = cache;
  }

  async commit(settings: SharedState, next: SharedState): Promise<void> {
    const cache = this.cache!;
    if (this.stageOnly && settings.stageOverrides === next.stageOverrides) {
      const local = annotationsOf(next);
      this.app.saveLocalStorage(PRIVATE_FIELDS, local);
      if (JSON.stringify(this.app.loadLocalStorage(PRIVATE_FIELDS)) !== JSON.stringify(local)) {
        throw new Error("本机记录未保存，请检查本机存储空间。");
      }
      Object.assign(settings, local);
      return;
    }
    const doc = commitReplica(own(cache).doc, docs(cache), this.stageOnly ? stagesOf(settings) : settings,
      this.stageOnly ? stagesOf(next) : next);
    if (doc !== own(cache).doc) await this.push(doc, settings);
  }

  async resolve(settings: SharedState, conflict: Conflict, actor: string): Promise<void> {
    const cache = this.cache!;
    await this.push(resolveReplica(own(cache).doc, docs(cache), conflict, actor), settings);
  }

  private async push(doc: Replica, settings: SharedState) {
    const cache = this.cache!;
    const packets = cache.packets.map(p => {
      if (p.doc.actor !== cache.actor) return p;
      const updated: Packet = { seq: p.seq + 1, doc };
      if (p.board) updated.board = { ...p.board, revision: p.board.revision + 1 };
      return updated;
    });
    this.install({ ...cache, packets, dirty: true }, settings);
    await this.flush();
  }

  private path(channel: string, actor: string) {
    return `${this.dir}/${channel}-${actor}.${this.personal ? "json" : "md"}`;
  }

  private async scan(cache: Cache, key: CryptoKey | null, force: boolean): Promise<Packet[]> {
    const fs = this.app.vault.adapter;
    if (!await fs.exists(this.dir)) return cache.packets;
    const { files } = await fs.list(this.dir);
    const next = cache.packets.slice();
    const stamps = new Map<string, string>();
    for (const path of files) {
      const actor = path.slice(this.dir.length + cache.channel.length + 2).split(".")[0];
      if (!UUID.test(actor) || path !== this.path(cache.channel, actor)) continue;
      const stat = await fs.stat(path);
      if (!stat || stat.size > MAX_BYTES) throw new Error("设备文件大小异常");
      const stamp = `${stat.mtime}:${stat.size}`;
      if (!force && this.stamps.get(path) === stamp) continue;
      const packet = await unpack(await fs.read(path), path, key, cache.scope);
      if (packet.doc.actor !== actor) throw new Error("设备标识不匹配");
      const index = next.findIndex(p => p.doc.actor === actor);
      if (index < 0) next.push(packet);
      else if (packet.seq > next[index].seq) {
        if (actor === cache.actor && cache.dirty) throw new Error("设备标识已在另一台设备使用");
        next[index] = packet;
      } else if (packet.seq === next[index].seq && JSON.stringify(packet) !== JSON.stringify(next[index])) {
        throw new Error("设备版本冲突");
      }
      stamps.set(path, stamp);
    }
    for (const [path, stamp] of stamps) this.stamps.set(path, stamp);
    return next.every((p, i) => cache.packets[i] === p) ? cache.packets : next;
  }

  private get available() {
    return this.profile.current && (this.personal || (this.team && !!this.profile.teamDir && !!this.key));
  }

  private warn(text: string) {
    if (text !== this.error) new Notice(text);
    this.error = text;
  }

  async refresh(settings: SharedState, force = false): Promise<boolean> {
    const cache = this.cache;
    if (!cache || cache.paused) return false;
    if (!this.available) { this.warn("Hub 同步已暂停。请在插件设置中检查配对码和库名。"); return false; }
    try {
      const packets = await this.scan(cache, this.key, force);
      if (packets !== cache.packets) {
        const prev = this.conflicts.length;
        this.install(acknowledge({ ...cache, packets }), settings);
        if (this.conflicts.length > prev) new Notice("有不同设备的同时修改。两个版本均已保留，请在 Hub 设置中选择。");
      }
      this.lastRead = Date.now();
      if (!cache.dirty) this.error = "";
      await this.flush();
      return packets !== cache.packets && (!this.stageOnly || packets.some((p, i) => p.board!.revision !== cache.packets[i]?.board?.revision));
    } catch {
      this.stamps.clear();
      this.warn("未能合并设备文件，已保留本机记录。请检查同步文件或配对码并刷新。");
      return false;
    }
  }

  private async flush(): Promise<void> {
    const cache = this.cache!;
    if (!cache.dirty || cache.paused || !this.available) return;
    const vault = this.app.vault;
    const fs = vault.adapter;
    const path = this.path(cache.channel, cache.actor);
    const packet = own(cache);
    try {
      const raw = await pack(packet, path, this.key, cache.scope);
      if (new TextEncoder().encode(raw).length > MAX_BYTES) throw new Error("设备文件过大");
      if (this.personal) await ensureSyncDir(fs, this.dir);
      else if (!await fs.exists(this.dir)) await vault.createFolder(this.dir);
      const existing = await fs.stat(path);
      if (existing) {
        if (existing.size > MAX_BYTES) throw new Error("设备文件大小异常");
        const prev = await unpack(await fs.read(path), path, this.key, cache.scope);
        if (prev.doc.actor !== cache.actor || prev.seq > packet.seq ||
            (prev.seq === packet.seq && JSON.stringify(prev) !== JSON.stringify(packet))) throw new Error("设备版本冲突");
      }
      if (this.personal) await fs.write(path, raw);
      else if (existing) {
        const file = vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error("正在同步配对文件");
        await vault.modify(file, raw);
      } else await vault.create(path, raw);
      const saved = { ...cache, dirty: false };
      this.persist(saved);
      this.cache = saved;
      this.error = "";
    } catch {
      this.warn("变更已保存在本机，暂未写入同步目录。恢复连接后点刷新重试。");
    }
  }
}
