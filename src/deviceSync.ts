import { Notice, TFile } from "obsidian";
import type { App, DataAdapter } from "obsidian";
import { PERSONAL_DIR, uniqueId } from "./runtime";
import type { VaultProfile } from "./vaultProfile";
import { commitReplica, emptyReplica, parseReplica, project, resolveReplica } from "./sharedState";
import type { Conflict, Replica, SharedState } from "./sharedState";

const STORE = "cdh-deal-hub:replicas-v1";
const SECRET = "cdh-hub-pairing";
const MAX_BYTES = 2_000_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
interface Packet { seq: number; doc: Replica }
interface Cache { actor: string; packets: Packet[]; dirty: boolean; paused: boolean; channel: string }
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
  if (parts.length !== 3 || parts[0] !== "hub1" || !UUID.test(parts[1]) || !/^[A-Za-z0-9+/]{43}=$/.test(parts[2])) {
    throw new Error("配对码格式不正确。请复制 桌面端显示的完整配对码。");
  }
  const key = await crypto.subtle.importKey("raw", fromBase64(parts[2]), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { channel: parts[1], key };
}

function cipher(path: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", additionalData: new TextEncoder().encode(`hub1:${path}`), iv };
}

async function pack(packet: Packet, path: string, key: CryptoKey | null) {
  const raw = JSON.stringify(packet);
  if (!key) return raw;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(cipher(path, iv), key, new TextEncoder().encode(raw));
  return `hub1.${toBase64(iv)}.${toBase64(new Uint8Array(body))}\n`;
}

async function unpack(raw: string, path: string, key: CryptoKey | null): Promise<Packet> {
  if (key) {
    const parts = raw.trim().split(".");
    if (parts.length !== 3 || parts[0] !== "hub1") throw new Error("无法识别配对文件");
    const iv = fromBase64(parts[1]);
    if (iv.length !== 12) throw new Error("配对文件不完整");
    const data = await crypto.subtle.decrypt(cipher(path, iv), key, fromBase64(parts[2]));
    raw = new TextDecoder().decode(data);
  }
  const { seq, doc } = JSON.parse(raw);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error("设备版本无效");
  return { seq, doc: parseReplica(doc) };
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

  private seed(initial: SharedState, channel: string, announce = false): Cache {
    const actor = uniqueId();
    const empty = emptyReplica(actor);
    const doc = commitReplica(empty, [], project([]).state, initial);
    const dirty = announce || doc !== empty;
    return { actor, channel, dirty, paused: false, packets: [{ seq: dirty ? 1 : 0, doc }] };
  }

  private install(cache: Cache, settings: SharedState, persist = true) {
    const merged = project(docs(cache), settings);
    if (persist) this.app.saveLocalStorage(STORE, cache);
    this.cache = cache;
    this.conflicts = merged.conflicts;
    Object.assign(settings, merged.state);
  }

  async load(settings: SharedState): Promise<void> {
    if (!this.personal && !this.team) return;
    const saved: Cache | null = this.app.loadLocalStorage(STORE);
    if (saved && (this.personal ? saved.channel === "personal" : UUID.test(saved.channel))) {
      this.install(saved, settings, false);
      if (this.team && this.canPair && this.code) {
        const pair = await pairing(this.code).catch(() => null);
        if (pair?.channel === saved.channel) this.key = pair.key;
      }
    } else if (this.personal) {
      const cache = this.seed(settings, "personal");
      this.install(cache, settings, cache.dirty);
    }
  }

  /** Creation is explicit. A joining device authenticates a peer before it
   * publishes anything, including its own pre-pairing local edits. */
  async pair(settings: SharedState, supplied?: string): Promise<void> {
    if (!this.canPair || this.key) throw new Error("此设备不支持新配对或已连接。");
    if (this.cache && supplied === undefined) throw new Error("请使用最初的配对码恢复此设备。");
    const code = supplied === undefined ? `hub1.${uniqueId()}.${toBase64(crypto.getRandomValues(new Uint8Array(32)))}` : supplied.trim();
    const { channel, key } = await pairing(code);
    if (this.cache && this.cache.channel !== channel) throw new Error("请使用最初的配对码恢复此设备。");
    let cache = this.cache ?? this.seed(settings, channel, true);
    if (supplied !== undefined) {
      const packets = await this.scan(cache, key, true).catch(() => { throw new Error("配对码与同步文件不匹配。请核对配对码，等待 Obsidian Sync 完成后再试。"); });
      if (packets.length < 2) throw new Error("尚未收到 桌面端的配对文件。请先完成 Obsidian Sync，再重试。");
      cache = { ...cache, packets };
    }
    this.app.secretStorage.setSecret(SECRET, code);
    this.install(cache, settings);
    this.key = key;
    await this.refresh(settings, true);
  }

  setPaused(paused: boolean): void {
    const cache = { ...this.cache!, paused };
    this.app.saveLocalStorage(STORE, cache);
    this.cache = cache;
  }

  async commit(settings: SharedState, next: SharedState): Promise<void> {
    const cache = this.cache!;
    const doc = commitReplica(own(cache).doc, docs(cache), settings, next);
    if (doc !== own(cache).doc) await this.push(doc, settings);
  }

  async resolve(settings: SharedState, conflict: Conflict, actor: string): Promise<void> {
    const cache = this.cache!;
    await this.push(resolveReplica(own(cache).doc, docs(cache), conflict, actor), settings);
  }

  private async push(doc: Replica, settings: SharedState) {
    const cache = this.cache!;
    const packets = cache.packets.map(p => p.doc.actor === cache.actor ? { seq: p.seq + 1, doc } : p);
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
      const packet = await unpack(await fs.read(path), path, key);
      if (packet.doc.actor !== actor) throw new Error("设备标识不匹配");
      const index = next.findIndex(p => p.doc.actor === actor);
      if (index < 0) next.push(packet);
      else if (packet.seq > next[index].seq) {
        if (actor === cache.actor && cache.dirty) throw new Error("设备标识已在另一台设备使用");
        next[index] = packet;
      } else if (packet.seq === next[index].seq && JSON.stringify(packet.doc) !== JSON.stringify(next[index].doc)) {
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
        this.install({ ...cache, packets }, settings);
        if (this.conflicts.length > prev) new Notice("有不同设备的同时修改。两个版本均已保留，请在 Hub 设置中选择。");
      }
      this.lastRead = Date.now();
      if (!cache.dirty) this.error = "";
      await this.flush();
      return packets !== cache.packets;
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
      const raw = await pack(packet, path, this.key);
      if (new TextEncoder().encode(raw).length > MAX_BYTES) throw new Error("设备文件过大");
      await ensureSyncDir(fs, this.dir);
      const existing = await fs.stat(path);
      if (existing) {
        if (existing.size > MAX_BYTES) throw new Error("设备文件大小异常");
        const prev = await unpack(await fs.read(path), path, this.key);
        if (prev.doc.actor !== cache.actor || prev.seq > packet.seq ||
            (prev.seq === packet.seq && JSON.stringify(prev.doc) !== JSON.stringify(packet.doc))) throw new Error("设备版本冲突");
      }
      if (this.personal) await fs.write(path, raw);
      else if (existing) {
        const file = vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error("正在同步配对文件");
        await vault.modify(file, raw);
      } else await vault.create(path, raw);
      const saved = { ...cache, dirty: false };
      this.app.saveLocalStorage(STORE, saved);
      this.cache = saved;
      this.error = "";
    } catch {
      this.warn("变更已保存在本机，暂未写入同步目录。恢复连接后点刷新重试。");
    }
  }
}
