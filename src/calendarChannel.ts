import { Platform, TFile, type App } from "obsidian";
import { decodeCalendar } from "./calendarSnapshot";
import { macCalendar, TEAM_SYNC_PATH, uniqueId } from "./runtime";
import { VaultProfile } from "./vaultProfile";

const STORE = "cdh-deal-hub:calendar-channel-v1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_FILE = 2_000_000, MAX_RECEIPT = 1024, MAX_DEVICES = 32;
const HEARTBEAT = 240_000;
const PLATFORMS = ["Windows", "iPhone", "iPad", "Android", "其他设备"];
const platform = Platform.isWin ? "Windows" : Platform.isIosApp ? Platform.isTablet ? "iPad" : "iPhone" :
  Platform.isMobileApp ? "Android" : "其他设备";
const INVALID = "日程文件校验失败，请核对配对码并等待同步完成。";
const BEHIND = "收到较旧的日程版本，请等待同步完成。";
const OFFLINE = "暂时无法读取加密日程，请等待库文件同步后重试。";
const WRITE = "未能写入加密日程，请检查同步目录和写入权限。";
const LOCAL = "未能保存本机日程配对记录，请检查本机存储空间。";
const KEY = "日程配对码不可用，请检查设备安全存储。";
const SCOPE = "请确认当前团队库和本人成员目录，重新加载插件后重试。";
const STOP = "已暂停发布，停止通知尚未写入。请恢复同步后再次断开。";
const STOP_PREFIX = "stopping:";
const REVOKED = "Mac 已停止此日程通道，请使用新的日程配对码。";

class ChannelError extends Error {}
function requireThat(ok: unknown, message = INVALID): asserts ok {
  if (!ok) throw new ChannelError(message);
}
function positive(n: number) { return Number.isSafeInteger(n) && n > 0; }
function secretId(channel: string) { return `cdh-hub-cal1-${channel}`; }
function channelOf(code: string): string {
  if (typeof code !== "string" || code.length !== 86) return "";
  const [scope, channel, secret] = code.split(".");
  return scope === "cal1" && UUID.test(channel) && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(secret) ? channel : "";
}

interface Receipt { actor: string; platform: string; revision: number }
interface Head { seq: number; revision: number; fetchedAt: number; tag: string }
// No snapshot, title, URL, project or key belongs in local storage. seq tracks
// packets; revision only advances for changes to the actual set of meetings.
interface Permission extends Head {
  vault: string;
  dir: string;
  role: "send" | "receive" | "stopping" | "detached" | "revoked";
  channel: string;
  actor: string;
  peers: Receipt[];
  outgoing?: string;
}
interface Snapshot { raw: string; events: string; fetchedAt: number }
interface Delivery extends Head { snapshot: Snapshot }
interface Halt { seq: number; stopped: true }
interface Session { code: string; key: CryptoKey; channel: string }

function checkReceipt(r: Receipt, actor: string, revision: number): void {
  requireThat(r && Object.keys(r).length === 3 && r.actor === actor && UUID.test(actor) &&
    PLATFORMS.includes(r.platform) && positive(r.revision) && r.revision <= revision);
}
function snapshot(raw: string): Snapshot {
  const message = "只能发送经过筛选的工作会议，请在 Mac 上刷新日程。";
  requireThat(typeof raw === "string" && raw.length <= 640 * 1024, message);
  try {
    const source = JSON.parse(raw);
    const { fetchedAt, events } = source;
    // Validate at capture time so even rows since aged out of the reader's
    // display window must pass the work-only and stripped-title checks.
    requireThat(fetchedAt <= Date.now() + 300_000 && JSON.stringify(source) === raw);
    const decoded = decodeCalendar(raw, { getCompany: () => undefined }, fetchedAt);
    const titles = new Set(decoded.events.map(e => e.summary));
    for (const e of events) requireThat(e.isWorkMeeting === true && e.isHoliday === false &&
      titles.has(e.summary) && (!e.meetingUrl || e.end > fetchedAt));
    return { raw, events: JSON.stringify(events), fetchedAt };
  } catch { throw new ChannelError(message); }
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
function bytes(text: string) { return Uint8Array.from(atob(text), c => c.charCodeAt(0)); }
async function session(code: string): Promise<Session> {
  const channel = channelOf(code);
  requireThat(channel, "请使用 Mac 生成的完整日程配对码，不能使用看板配对码。");
  const key = await crypto.subtle.importKey("raw", bytes(code.slice(-44)), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { code, channel, key };
}
function cipher(path: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`cal1:${path}`) };
}
async function seal(path: string, key: CryptoKey, value: object): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(cipher(path, iv), key, new TextEncoder().encode(JSON.stringify(value)));
  return `cal1.${base64(iv)}.${base64(new Uint8Array(body))}\n`;
}
async function open(path: string, key: CryptoKey, text: string) {
  try {
    const parts = text.replace(/\r?\n$/, "").split(".");
    const [scope, nonce, body] = parts;
    requireThat(parts.length === 3 && scope === "cal1" && /^[A-Za-z0-9+/]{16}$/.test(nonce) &&
      body.length >= 24 && body.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(body) &&
      btoa(atob(body.slice(-4))) === body.slice(-4));
    const data = await crypto.subtle.decrypt(cipher(path, bytes(nonce)), key, bytes(body));
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const value = JSON.parse(raw);
    requireThat(value && JSON.stringify(value) === raw);
    return value;
  } catch { throw new ChannelError(INVALID); }
}
// Retain just the authenticated ending to reject two different packets claiming
// the same sequence number, including after a device restart.
function tag(text: string) { return text.trimEnd().slice(-24); }
async function delivery(path: string, key: CryptoKey, text: string): Promise<Delivery | Halt> {
  const value = await open(path, key, text);
  const { seq, revision, raw } = value;
  requireThat(positive(seq));
  if (value.stopped === true && Object.keys(value).length === 2) return { seq, stopped: true };
  requireThat(Object.keys(value).length === 3 && positive(revision) && revision <= seq);
  const data = snapshot(raw);
  return { seq, revision, tag: tag(text), fetchedAt: data.fetchedAt, snapshot: data };
}
function checkHead(previous: Head, next: Delivery) {
  requireThat(next.seq >= previous.seq && next.revision >= previous.revision && next.fetchedAt >= previous.fetchedAt, BEHIND);
  requireThat(next.seq !== previous.seq || next.tag === previous.tag);
}
function head({ seq, revision, fetchedAt, tag }: Head): Head { return { seq, revision, fetchedAt, tag }; }

/** One explicitly authorised Mac writes the feed. Each authorised reader writes
 * only its own receipt. Neither operation touches the board replica or grants
 * local calendar access. All operations share one queue, including revocation. */
export class CalendarChannel {
  private readonly dir: string;
  private readonly store: string;
  private state?: Permission;
  private serial = Promise.resolve();
  private warning = "";
  private blocked = false;
  private lastWrite = 0;
  private acknowledged = 0;
  private stamps = new Map<string, string>();
  #credential = "";
  #session?: Session;
  #last?: Snapshot;

  constructor(private app: App, private profile: VaultProfile) {
    this.dir = profile.teamDir;
    this.store = `${STORE}:${profile.name}:${this.dir}`;
    if (!this.supported) return;
    try {
      const p: Permission | null = app.loadLocalStorage(this.store);
      if (!p || p.vault !== profile.name || p.dir !== this.dir) return;
      requireThat(UUID.test(p.channel) && positive(p.seq) && positive(p.revision) && p.revision <= p.seq &&
        positive(p.fetchedAt) && typeof p.tag === "string" && p.tag.length === 24 &&
        ["send", "receive", "stopping", "detached", "revoked"].includes(p.role) &&
        (p.role === "revoked" || (p.role === "send" || p.role === "stopping" ? macCalendar && p.actor === "" : !macCalendar && UUID.test(p.actor))) &&
        Array.isArray(p.peers) && p.peers.length <= MAX_DEVICES, LOCAL);
      for (const r of p.peers) checkReceipt(r, r.actor, p.revision);
      this.state = p;
      if (p.role === "send" || p.role === "receive") {
        this.#credential = app.secretStorage.getSecret(secretId(p.channel)) ?? "";
        this.blocked = p.role === "send" && this.#credential.startsWith(STOP_PREFIX);
      }
    } catch { this.warning = LOCAL; }
  }

  get supported(): boolean {
    const p = this.profile;
    if (!p.current || !p.team || p.personal || !p.ownerRoot || p.owner !== p.preferredOwner || p.teamDir !== this.dir ||
        !TEAM_SYNC_PATH.test(`${this.dir}/`) || !this.app.secretStorage || !globalThis.crypto?.subtle) return false;
    try {
      const live = new VaultProfile(this.app);
      return live.team && live.current && live.owner === p.owner && live.preferredOwner === p.owner && live.teamDir === this.dir;
    } catch { return false; }
  }
  private get bound(): boolean {
    if (!this.supported) return false;
    try {
      const local = this.app.loadLocalStorage(this.store);
      return this.state ? JSON.stringify(local) === JSON.stringify(this.state) : !local;
    } catch { return false; }
  }
  get enabled(): boolean {
    const role = this.state?.role;
    return (role === "send" || role === "receive" || role === "stopping") && this.bound;
  }
  private get active(): boolean {
    const p = this.state;
    if (!p || this.blocked || p.role === "stopping" || !this.enabled || channelOf(this.#credential) !== p.channel) return false;
    try { return this.app.secretStorage.getSecret(secretId(p.channel)) === this.#credential; }
    catch { return false; }
  }
  get sending(): boolean { return macCalendar && this.state?.role === "send" && this.active; }
  get receiving(): boolean { return !macCalendar && this.state?.role === "receive" && this.active; }
  get code(): string { return this.sending ? this.#credential : ""; }
  get receipts(): readonly { platform: string; received: boolean }[] {
    const p = this.state;
    return p && this.sending ? p.peers.map(r => ({ platform: r.platform, received: r.revision === p.revision })) : [];
  }
  get error(): string {
    if (this.warning) return this.warning;
    if (!this.enabled) return "";
    if (this.state?.role === "stopping" || this.blocked) return STOP;
    return this.active ? "" : KEY;
  }
  get status(): string {
    if (this.error) return "加密日程需检查";
    if (this.receiving) return "已连接 Mac 加密日程";
    if (!this.sending) return "加密日程未连接";
    const peers = this.receipts;
    return peers.length ? `加密日程 · ${peers.filter(r => r.received).length}/${peers.length} 台已接收` : "加密日程 · 等待其他设备配对";
  }

  private path(channel: string, actor = "") { return `${this.dir}/cal1-${channel}${actor ? `-${actor}` : ""}.md`; }
  private actor(path: string, channel: string) {
    const id = path.slice(-39, -3);
    return UUID.test(id) && path === this.path(channel, id) ? id : "";
  }
  owns(path: string): boolean {
    const p = this.state;
    return !!p && path === this.path(p.channel, p.actor) && this.enabled;
  }
  listens(path: string): boolean {
    const p = this.state;
    if (!p || !(p.actor ? path === this.path(p.channel) : this.actor(path, p.channel)) || !this.active) return false;
    // Sync can replace content without changing the file's size or mtime.
    this.stamps.delete(path);
    return true;
  }

  private run<T>(fallback: string, work: () => Promise<T>): Promise<T> {
    const task = this.serial.then(async () => {
      this.warning = "";
      try { return await work(); }
      catch (e) {
        // Never pass through an adapter, storage, JSON or crypto exception.
        this.warning = e instanceof ChannelError ? e.message : fallback;
        throw new ChannelError(this.warning);
      }
    });
    this.serial = task.then(() => undefined, () => undefined);
    return task;
  }
  private save(p: Permission) {
    requireThat(this.bound, SCOPE);
    this.app.saveLocalStorage(this.store, p);
    requireThat(JSON.stringify(this.app.loadLocalStorage(this.store)) === JSON.stringify(p), LOCAL);
    this.state = p;
  }
  private remember(s: Session) {
    const storage = this.app.secretStorage;
    const id = secretId(s.channel);
    const before = storage.getSecret(id);
    requireThat(!before || before === s.code, KEY);
    if (!before) storage.setSecret(id, s.code);
    requireThat(storage.getSecret(id) === s.code, KEY);
  }
  private check(s: Session, stopping = false) {
    requireThat(this.bound && (stopping || !this.blocked), SCOPE);
    const stored = this.app.secretStorage.getSecret(secretId(s.channel));
    requireThat(stored === s.code || (stopping && stored === STOP_PREFIX + s.code), KEY);
  }
  private async currentSession() {
    const s = this.#session ?? await session(this.#credential);
    this.check(s);
    this.#session = s;
    return s;
  }
  private async stat(path: string, limit: number) {
    const stat = await this.app.vault.adapter.stat(path);
    if (!stat) return "";
    requireThat(positive(stat.size) && stat.size <= limit);
    return `${stat.mtime}:${stat.size}`;
  }
  private async text(path: string, limit: number) {
    const text = await this.app.vault.adapter.read(path);
    requireThat(text.length > 0 && text.length <= limit);
    return text;
  }
  private async write(s: Session, path: string, value: string, previous: string, stopping = false) {
    const vault = this.app.vault;
    const max = path === this.path(s.channel) ? MAX_FILE : MAX_RECEIPT;
    requireThat(value.length <= max && await this.stat(path, max) === previous, WRITE);
    this.check(s, stopping);
    if (previous) {
      const file = vault.getAbstractFileByPath(path);
      requireThat(file instanceof TFile && file.path === path, WRITE);
      await vault.modify(file, value);
    } else await vault.create(path, value);
    requireThat(await this.stat(path, max) && await this.text(path, max) === value, WRITE);
    this.check(s, stopping);
  }
  private reset() {
    this.#last = undefined;
    this.#credential = "";
    this.#session = undefined;
    this.lastWrite = this.acknowledged = 0;
    this.stamps.clear();
  }

  enable(raw: string): Promise<void> {
    return this.run(WRITE, async () => {
      requireThat(macCalendar && this.bound, SCOPE);
      requireThat(!this.enabled, "请先断开现有日程通道。");
      const data = snapshot(raw);
      const s = await session(`cal1.${uniqueId()}.${base64(crypto.getRandomValues(new Uint8Array(32)))}`);
      const path = this.path(s.channel);
      const value = await seal(path, s.key, { seq: 1, revision: 1, raw });
      requireThat(this.bound && !this.enabled, SCOPE);
      this.remember(s);
      try {
        this.blocked = false;
        const vault = this.app.vault;
        if (!await vault.adapter.exists(this.dir)) {
          this.check(s);
          await vault.createFolder(this.dir);
        }
        await this.write(s, path, value, "");
        this.save({ vault: this.profile.name, dir: this.dir, channel: s.channel, actor: "", role: "send", peers: [],
          seq: 1, revision: 1, fetchedAt: data.fetchedAt, tag: tag(value) });
      } catch (e) {
        if (this.bound && this.app.secretStorage.getSecret(secretId(s.channel)) === s.code) this.app.secretStorage.setSecret(secretId(s.channel), "");
        throw e;
      }
      this.reset();
      this.#credential = s.code;
      this.#session = s;
      this.#last = data;
      this.lastWrite = Date.now();
    });
  }

  publish(raw: string, force = false): Promise<void> {
    return this.run(WRITE, async () => {
      requireThat(this.sending, this.state?.role === "stopping" ? STOP : KEY);
      let p = this.state!;
      const data = this.#last?.raw === raw ? this.#last : snapshot(raw);
      requireThat(data.fetchedAt >= p.fetchedAt, BEHIND);
      const s = await this.currentSession();
      if (force || p.outgoing || this.#last?.events !== data.events || Date.now() - this.lastWrite >= HEARTBEAT) {
        const path = this.path(p.channel);
        const stamp = await this.stat(path, MAX_FILE);
        requireThat(stamp, WRITE);
        const current = await delivery(path, s.key, await this.text(path, MAX_FILE));
        this.check(s);
        if ("stopped" in current) return this.revoke(p, current);
        checkHead(p, current);
        // A previous modify may have reached disk even if its read-back failed.
        requireThat(current.seq === p.seq || current.tag === p.outgoing, "日程发布版本冲突，请检查原 Mac。");
        requireThat(data.fetchedAt >= current.fetchedAt, BEHIND);
        const seq = current.seq + 1;
        requireThat(positive(seq));
        const revision = current.snapshot.events === data.events ? current.revision : seq;
        const value = await seal(path, s.key, { seq, revision, raw });
        this.check(s);
        p = { ...p, ...head(current), outgoing: tag(value) };
        this.save(p);
        await this.write(s, path, value, stamp);
        this.save({ ...p, seq, revision, fetchedAt: data.fetchedAt, tag: tag(value), outgoing: undefined });
        this.#last = data;
        this.lastWrite = Date.now();
      }
      await this.scan(s, force);
    });
  }

  readReceipts(): Promise<void> {
    return this.run("暂时无法核对日程回执，请稍后刷新。", async () => {
      requireThat(this.sending, KEY);
      await this.scan(await this.currentSession(), true);
    });
  }
  private async scan(s: Session, force: boolean) {
    this.check(s);
    const p = this.state!;
    const { files } = await this.app.vault.adapter.list(this.dir);
    const stamps = new Map<string, string>();
    const peers = p.peers.slice();
    let changed = false;
    for (const path of files) {
      const actor = this.actor(path, p.channel);
      if (!actor) continue;
      requireThat(!stamps.has(path) && stamps.size < MAX_DEVICES);
      const stamp = await this.stat(path, MAX_RECEIPT);
      requireThat(stamp);
      stamps.set(path, stamp);
      if (!force && this.stamps.get(path) === stamp) continue;
      const r: Receipt = await open(path, s.key, await this.text(path, MAX_RECEIPT));
      checkReceipt(r, actor, p.revision);
      const i = peers.findIndex(peer => peer.actor === actor);
      if (i < 0) {
        requireThat(peers.length < MAX_DEVICES);
        peers.push(r);
      } else {
        requireThat(peers[i].platform === r.platform && peers[i].revision <= r.revision);
        if (peers[i].revision === r.revision) continue;
        peers[i] = r;
      }
      changed = true;
    }
    this.check(s);
    if (changed) this.save({ ...p, peers });
    this.stamps = stamps;
  }

  connect(code: string): Promise<void> {
    return this.run(OFFLINE, async () => {
      requireThat(!macCalendar && this.bound, SCOPE);
      requireThat(typeof code === "string" && code.length <= 256, "请粘贴完整的日程配对码。");
      const s = await session(code.trim());
      requireThat(this.bound, SCOPE);
      const p = this.state;
      const previous = p?.channel === s.channel ? p : undefined;
      requireThat(!this.enabled || (previous?.role === "receive" && !this.receiving), "请先断开现有日程通道，或用原配对码恢复。");
      const closed = this.app.loadLocalStorage(`${this.store}:${s.channel}`);
      requireThat(previous?.role !== "revoked" && !closed?.stopped, REVOKED);
      // Rejoining an explicitly detached feed reuses this device's one file
      // and replay floor, even after temporarily pairing with another Mac.
      const prior: (Head & { actor: string }) | undefined = previous ?? closed;
      if (prior) requireThat(UUID.test(prior.actor) && positive(prior.seq) && positive(prior.revision) &&
        positive(prior.fetchedAt) && typeof prior.tag === "string", LOCAL);
      const path = this.path(s.channel);
      const stamp = await this.stat(path, MAX_FILE);
      requireThat(stamp, "尚未收到 Mac 日程文件，请等待团队库同步后重试。");
      const next = await delivery(path, s.key, await this.text(path, MAX_FILE));
      requireThat(this.bound, SCOPE);
      if ("stopped" in next) {
        if (previous) return this.revoke(previous, next);
        throw new ChannelError(REVOKED);
      }
      if (prior) checkHead(prior, next);
      this.remember(s);
      this.save({ vault: this.profile.name, dir: this.dir, channel: s.channel, actor: prior?.actor || uniqueId(),
        role: "receive", peers: [], ...head(next) });
      this.reset();
      this.blocked = false;
      this.#credential = s.code;
      this.#session = s;
      this.#last = next.snapshot;
      this.stamps.set(path, stamp);
      await this.ack(s);
    });
  }

  read(force = false): Promise<string> {
    return this.run(OFFLINE, async () => {
      requireThat(this.receiving, this.state?.role === "revoked" ? REVOKED : KEY);
      const p = this.state!;
      const s = await this.currentSession();
      const path = this.path(s.channel);
      try {
        const stamp = await this.stat(path, MAX_FILE);
        requireThat(stamp, OFFLINE);
        if (force || !this.#last || stamp !== this.stamps.get(path)) {
          const next = await delivery(path, s.key, await this.text(path, MAX_FILE));
          this.check(s);
          if ("stopped" in next) return this.revoke(p, next);
          checkHead(p, next);
          requireThat(!this.#last || p.revision !== next.revision || this.#last.events === next.snapshot.events);
          if (next.seq > p.seq) this.save({ ...p, ...head(next) });
          this.#last = next.snapshot;
          this.stamps.set(path, stamp);
        }
      } catch (e) {
        this.stamps.delete(path);
        if (!this.receiving || !this.#last || (e instanceof ChannelError && e.message !== BEHIND && e.message !== OFFLINE)) throw e;
        this.warning = "日程尚未更新，当前显示上次可用快照。";
      }
      await this.ack(s);
      requireThat(this.receiving && this.#last && this.#last.fetchedAt <= Date.now() + 300_000, OFFLINE);
      return this.#last.raw;
    });
  }
  private async ack(s: Session) {
    const p = this.state!;
    if (this.acknowledged === p.revision) return;
    try {
      const path = this.path(p.channel, p.actor);
      const stamp = await this.stat(path, MAX_RECEIPT);
      let sent = false;
      if (stamp) {
        const old: Receipt = await open(path, s.key, await this.text(path, MAX_RECEIPT));
        checkReceipt(old, p.actor, p.revision);
        requireThat(old.platform === platform);
        sent = old.revision === p.revision;
      }
      if (!sent) {
        const value = await seal(path, s.key, { actor: p.actor, revision: p.revision, platform });
        await this.write(s, path, value, stamp);
      }
      this.acknowledged = p.revision;
    } catch { this.warning = "日程已接收，回执待重试。请检查同步目录。"; }
    this.check(s);
  }

  private detach(p: Permission, role: "detached" | "revoked") {
    this.blocked = true;
    this.reset();
    try {
      this.save({ ...p, role, peers: [], outgoing: undefined });
      const closed = role === "revoked" ? { stopped: true } : { actor: p.actor, ...head(p) };
      this.app.saveLocalStorage(`${this.store}:${p.channel}`, closed);
      requireThat(JSON.stringify(this.app.loadLocalStorage(`${this.store}:${p.channel}`)) === JSON.stringify(closed), LOCAL);
    } finally {
      const id = secretId(p.channel);
      this.app.secretStorage.setSecret(id, "");
      requireThat(!this.app.secretStorage.getSecret(id), KEY);
    }
  }
  private revoke(p: Permission, halt: Halt): never {
    requireThat(halt.seq > p.seq);
    this.detach(p, "revoked");
    throw new ChannelError(REVOKED);
  }
  disconnect(): Promise<void> {
    // Suppress queued publication immediately, even while another write is in
    // flight. The durable stopping state permits only a retry, never a feed.
    this.blocked = true;
    return this.run(macCalendar ? STOP : LOCAL, async () => {
      requireThat(this.bound, SCOPE);
      if (!this.enabled) return;
      const p = this.state!;
      if (!macCalendar) return this.detach(p, "detached");
      this.reset();
      try {
        const id = secretId(p.channel);
        const stored = this.app.secretStorage.getSecret(id) ?? "";
        const code = stored.startsWith(STOP_PREFIX) ? stored.slice(STOP_PREFIX.length) : stored;
        if (p.role !== "stopping") {
          try { this.save({ ...p, role: "stopping" }); }
          catch (e) {
            // A full local store must not silently restore publication on the
            // next launch. Keep the key recoverable solely to sign the stop.
            if (this.bound && stored === code && channelOf(code) === p.channel) {
              this.app.secretStorage.setSecret(id, STOP_PREFIX + code);
            }
            throw e;
          }
        }
        requireThat(channelOf(code) === p.channel, KEY);
        const s = await session(code);
        this.check(s, true);
        const path = this.path(p.channel);
        const stamp = await this.stat(path, MAX_FILE);
        let seq = p.seq;
        if (stamp) {
          const current = await delivery(path, s.key, await this.text(path, MAX_FILE));
          this.check(s, true);
          if ("stopped" in current) {
            requireThat(current.seq > seq);
            this.detach(p, "revoked");
            return;
          }
          seq = Math.max(seq, current.seq);
        }
        requireThat(positive(seq + 1));
        const value = await seal(path, s.key, { seq: seq + 1, stopped: true });
        await this.write(s, path, value, stamp, true);
        this.detach(p, "revoked");
      } catch { throw new ChannelError(STOP); }
    });
  }
}
