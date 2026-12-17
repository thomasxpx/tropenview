/**
 * Accounts: whose setup a browser loads, and what the box keeps for each person.
 *
 * A person is known by a six digit code they keep (drawn at random, entered once per browser, behind the gate's
 * invite link). The box never stores the code: an account's id is the HMAC of the code under the box's own key
 * (`OPENVIEW_SYNC_KEY`), so the files say nothing about the codes. Under `~/.local/share/openview/accounts/<id>/`:
 *
 *   account.json            when it was made and through which invite, when it was last used, its revision
 *   keys/<name>.json        one file per synced localStorage key: version, revision, the value (src/shared/sync.ts)
 *   chats.json              the Telegram chats this person has proved to be theirs, and the checks under way
 *   images.json             the pasted images this person sent, and today's upload count
 *
 * A person's own API keys (the keys named in SECRET_KEYS) are written encrypted, AES-256-GCM under the box's key,
 * and leave the box only in the answers to that person's own code.
 *
 * One account is the owner's: the first one made from the LAN or through an invite marked as the
 * owner's, or the one named with the CLI. Only that account has the box's default Telegram chat and the box's own
 * Alpaca keys, and the alerts made before accounts existed.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_AHEAD_MS, SYNC_LIMITS, accepts, isSecretKey, parseCode, validChange, type SyncChange } from '../../src/shared/sync.ts';
import { DayCounter, Guard, dayOf } from './limits.ts';

export interface AccountLimits {
  /** Accounts on the box. */
  accounts: number;
  /** New accounts a day through one invite link, and from one address on the LAN. */
  createPerDay: number;
  createPerDayLan: number;
  /** Alerts one account keeps. */
  alerts: number;
  /** Pasted images a day, and their bytes; images an account keeps in all. */
  uploadsPerDay: number;
  uploadBytesPerDay: number;
  images: number;
  /** Telegram: check messages a day per account and per chat, verified chats per account, wrong checks per message. */
  checksPerDay: number;
  checksPerChatPerDay: number;
  chats: number;
  checkTries: number;
  checkMinutes: number;
  /** X posts and TradingView ideas read from their hosts a day (what the box already keeps is free). */
  linksPerDay: number;
}

export const ACCOUNT_LIMITS: AccountLimits = {
  accounts: 100,
  createPerDay: 3,
  createPerDayLan: 20,
  alerts: 100,
  uploadsPerDay: 200,
  uploadBytesPerDay: 200 * 1024 * 1024,
  images: 3000,
  checksPerDay: 5,
  checksPerChatPerDay: 3,
  chats: 10,
  checkTries: 5,
  checkMinutes: 10,
  linksPerDay: 100,
};

export interface Account {
  id: string;
  created: number;
  /** "inv:<invite id>" or "lan": where it was made from. */
  via: string;
  lastSeen: number;
  owner: boolean;
  label: string;
  /** Changes when an account is made anew under the same code: browsers then start over instead of merging. */
  epoch: string;
  /** Counts every accepted change; a browser asks for what came after the revision it has. */
  rev: number;
  /** The invites this code was entered through, and when last. */
  seenVia: Record<string, number>;
}

interface StoredKey {
  k: string;
  v: number;
  guarded?: true; // Once a drawing has a base version, older clients may read it but not overwrite it.
  /** The account's revision when this version was accepted. */
  r: number;
  /** The box's clock then. */
  t: number;
  d?: 1;
  s?: string;
  /** An encrypted value: AES-256-GCM, base64. */
  e?: { iv: string; tag: string; data: string };
}

interface AccountData {
  keys: Map<string, StoredKey>;
  bytes: number;
  loadedAt: number;
}

export interface VerifiedChat {
  id: string;
  title: string;
  at: number;
  /** "check": the person typed the check the bot sent there. "owner": the box's default chat or one of the owner's old alerts. */
  how: 'check' | 'owner';
}

interface PendingCheck {
  chatId: string;
  title: string;
  mac: string;
  expires: number;
  tries: number;
}

interface ChatsFile {
  chats: VerifiedChat[];
  pending: PendingCheck[];
  day: string;
  sent: number;
  perChat: Record<string, number>;
}

interface ImagesFile {
  ids: string[];
  day: string;
  uploads: number;
  bytes: number;
  links: number;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string; code?: string; retryAfterMs?: number };

export interface AccountsOptions {
  dir: string;
  /** 32 bytes: ids, encryption, checks. */
  key: Buffer;
  log: (line: string) => void;
  now?: () => number;
  limits?: Partial<AccountLimits>;
  /** The box's default chat: verified for the owner's account, refused to every other. */
  ownerChatId?: string | null;
  guard?: Guard;
  /** For tests: the code to draw next. */
  draw?: () => string;
}

export interface PushResult {
  k: string;
  ok: boolean;
  v: number;
  /** When refused because the box holds a newer version: that version. */
  s?: string;
  d?: 1;
  /** When refused for another reason: too_large, full, invalid. */
  error?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const fileOfKey = (key: string): string => `${Buffer.from(key, 'utf8').toString('base64url')}.json`;

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** A code that is too easy to guess first: one digit six times, or a run up or down. */
export function weakCode(code: string): boolean {
  if (/^(\d)\1{5}$/.test(code)) return true;
  const d = [...code].map(Number);
  const up = d.every((x, i) => i === 0 || x === (d[i - 1] + 1) % 10);
  const down = d.every((x, i) => i === 0 || x === (d[i - 1] + 9) % 10);
  return up || down;
}

export class Accounts {
  readonly limits: AccountLimits;
  readonly guard: Guard;
  private dir: string;
  private key: Buffer;
  private log: (line: string) => void;
  private now: () => number;
  private ownerChatId: string | null;
  private draw: () => string;
  private accounts = new Map<string, Account>();
  private data = new Map<string, AccountData>();
  private seenSavedAt = new Map<string, number>();
  /** The two small files of each account, as read: only this process writes them. */
  private chatsCache = new Map<string, ChatsFile>();
  private imagesCache = new Map<string, ImagesFile>();
  private created: DayCounter;
  private createdLan: DayCounter;
  private ownerListeners = new Set<(account: Account) => void>();
  private removedListeners = new Set<(id: string) => void>();

  constructor(options: AccountsOptions) {
    if (options.key.length !== 32) throw new Error('The sync key must be 32 bytes.');
    this.dir = options.dir;
    this.key = options.key;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.limits = { ...ACCOUNT_LIMITS, ...options.limits };
    this.guard = options.guard ?? new Guard({ now: this.now });
    this.ownerChatId = options.ownerChatId ?? null;
    this.draw = options.draw ?? (() => String(randomInt(0, 1_000_000)).padStart(6, '0'));
    this.created = new DayCounter(this.limits.createPerDay, this.now);
    this.createdLan = new DayCounter(this.limits.createPerDayLan, this.now);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(this.dir)) {
      if (!ID_RE.test(name)) continue;
      const meta = readJson<Partial<Account>>(join(this.dir, name, 'account.json'));
      if (!meta || meta.id !== name) continue;
      this.accounts.set(name, {
        id: name,
        created: Number(meta.created) || 0,
        via: typeof meta.via === 'string' ? meta.via : 'lan',
        lastSeen: Number(meta.lastSeen) || 0,
        owner: meta.owner === true,
        label: typeof meta.label === 'string' ? meta.label : '',
        epoch: typeof meta.epoch === 'string' ? meta.epoch : randomBytes(6).toString('hex'),
        rev: Number(meta.rev) || 0,
        seenVia: meta.seenVia && typeof meta.seenVia === 'object' ? (meta.seenVia as Record<string, number>) : {},
      });
    }
  }

  // --- ids and secrets ------------------------------------------------------------------------------------------

  private mac(text: string): Buffer {
    return createHmac('sha256', this.key).update(text).digest();
  }

  /** The id of the account a code opens. Without the box's key the id says nothing about the code. */
  idOf(code: string): string {
    return this.mac(`openview-account-v1:${code}`).toString('base64url').slice(0, 22);
  }

  /** What the gate proves itself to this service with: derived from the box's key, never stored. */
  static gateSecret(key: Buffer): string {
    return createHmac('sha256', key).update('openview-gate-v1').digest('base64url');
  }

  /** What the box's own CLI proves itself with (another secret than the gate's: the gate cannot give orders). */
  static adminSecret(key: Buffer): string {
    return createHmac('sha256', key).update('openview-admin-v1').digest('base64url');
  }

  private folder(id: string, sub = ''): string {
    const path = join(this.dir, id, sub);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  }

  private saveMeta(account: Account): void {
    writeAtomic(join(this.folder(account.id), 'account.json'), JSON.stringify(account, null, 1));
    this.seenSavedAt.set(account.id, this.now());
  }

  // --- accounts -------------------------------------------------------------------------------------------------

  get(id: string): Account | null {
    return this.accounts.get(id) ?? null;
  }

  list(): Account[] {
    return [...this.accounts.values()].sort((a, b) => a.created - b.created);
  }

  owner(): Account | null {
    for (const a of this.accounts.values()) if (a.owner) return a;
    return null;
  }

  ownerId(): string | null {
    return this.owner()?.id ?? null;
  }

  onOwner(listener: (account: Account) => void): void {
    this.ownerListeners.add(listener);
  }

  onRemoved(listener: (id: string) => void): void {
    this.removedListeners.add(listener);
  }

  /**
   * A new account with a code drawn at random. `via` is the invite it came through ("inv:<id>") or "lan:<address>";
   * `ownerInvite` marks an invite as the owner's own. The first account made from the LAN or through such an invite
   * becomes the owner's, when there is none yet.
   */
  create(via: string, ownerInvite = false): Outcome<{ code: string; account: Account }> {
    const lan = via.startsWith('lan');
    if (this.accounts.size >= this.limits.accounts) return { ok: false, status: 507, error: `This box keeps up to ${this.limits.accounts} accounts.`, code: 'full' };
    if (!(lan ? this.createdLan : this.created).take(via)) {
      return { ok: false, status: 429, error: 'Too many new codes today from here. Use the code you already have, or try again tomorrow.', code: 'limit' };
    }
    let code = '';
    for (let i = 0; i < 1000; i++) {
      const candidate = this.draw();
      if (!parseCode(candidate) || weakCode(candidate) || this.accounts.has(this.idOf(candidate))) continue;
      code = candidate;
      break;
    }
    if (!code) return { ok: false, status: 503, error: 'No free code could be drawn. Try again.', code: 'busy' };
    const now = this.now();
    const account: Account = {
      id: this.idOf(code),
      created: now,
      via: lan ? 'lan' : via,
      lastSeen: now,
      owner: false,
      label: '',
      epoch: randomBytes(6).toString('hex'),
      rev: 0,
      seenVia: { [lan ? 'lan' : via]: now },
    };
    this.accounts.set(account.id, account);
    this.data.set(account.id, { keys: new Map(), bytes: 0, loadedAt: now });
    this.saveMeta(account);
    this.log(`accounts: account ${account.id.slice(0, 6)}… made through ${account.via}`);
    if (!this.owner() && (lan || ownerInvite)) this.setOwner(account.id);
    return { ok: true, value: { code, account } };
  }

  /**
   * The account a code opens, for a request that came through `via`. A wrong code counts against that invite (or
   * that LAN address): ten in ten minutes and it waits, longer each time.
   */
  resolve(rawCode: unknown, via: string): Outcome<Account> {
    const wait = this.guard.lockedFor(via);
    if (wait > 0) return { ok: false, status: 429, error: `Too many wrong codes. Try again in ${Math.ceil(wait / 60_000)} min.`, code: 'locked', retryAfterMs: wait };
    const code = parseCode(rawCode);
    if (!code) return { ok: false, status: 401, error: 'A code is six digits.', code: 'code' };
    const account = this.accounts.get(this.idOf(code));
    if (!account) {
      const pause = this.guard.fail(via);
      if (pause > 0) {
        this.log(`accounts: ${via} is paused for ${Math.round(pause / 60_000)} min after too many wrong codes`);
        return { ok: false, status: 429, error: `Too many wrong codes. Try again in ${Math.ceil(pause / 60_000)} min.`, code: 'locked', retryAfterMs: pause };
      }
      return { ok: false, status: 401, error: 'This code is not known here.', code: 'code' };
    }
    const now = this.now();
    const source = via.startsWith('lan') ? 'lan' : via;
    account.lastSeen = now;
    const first = account.seenVia[source] === undefined;
    account.seenVia[source] = now;
    // The file follows at most every ten minutes: a request is not worth a write.
    if (first || now - (this.seenSavedAt.get(account.id) ?? 0) > 600_000) this.saveMeta(account);
    return { ok: true, value: account };
  }

  /** Names the owner's account (one at a time). Its listeners take over what was the box's before accounts existed. */
  setOwner(id: string): boolean {
    const account = this.accounts.get(id);
    if (!account) return false;
    for (const other of this.accounts.values()) {
      if (other.owner && other.id !== id) {
        other.owner = false;
        this.saveMeta(other);
      }
    }
    account.owner = true;
    this.saveMeta(account);
    if (this.ownerChatId) this.grandfather(account.id, [this.ownerChatId]);
    this.log(`accounts: account ${id.slice(0, 6)}… is the owner's`);
    this.ownerListeners.forEach((fn) => fn(account));
    return true;
  }

  setLabel(id: string, label: string): boolean {
    const account = this.accounts.get(id);
    if (!account) return false;
    account.label = label.slice(0, 60);
    this.saveMeta(account);
    return true;
  }

  remove(id: string): boolean {
    if (!this.accounts.delete(id)) return false;
    this.data.delete(id);
    this.chatsCache.delete(id);
    this.imagesCache.delete(id);
    try {
      rmSync(join(this.dir, id), { recursive: true, force: true });
    } catch (err) {
      this.log(`accounts: could not remove the files of ${id.slice(0, 6)}…: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.log(`accounts: account ${id.slice(0, 6)}… removed`);
    this.removedListeners.forEach((fn) => fn(id));
    return true;
  }

  /** Writes the last-seen times that have not reached the disk (at shutdown). */
  flush(): void {
    for (const account of this.accounts.values()) {
      if (account.lastSeen > (this.seenSavedAt.get(account.id) ?? 0)) {
        try {
          this.saveMeta(account);
        } catch {
          /* the next start reads the older time */
        }
      }
    }
  }

  // --- the synced keys ------------------------------------------------------------------------------------------

  private seal(account: Account, key: string, value: string): StoredKey['e'] {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`${account.id}\n${key}`, 'utf8'));
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  private open(account: Account, key: string, sealed: NonNullable<StoredKey['e']>): string | null {
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(sealed.iv, 'base64'));
      decipher.setAAD(Buffer.from(`${account.id}\n${key}`, 'utf8'));
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  private valueOf(account: Account, entry: StoredKey): string | null {
    if (entry.d) return null;
    if (entry.e) return this.open(account, entry.k, entry.e);
    return entry.s ?? null;
  }

  private sizeOf(entry: StoredKey): number {
    if (entry.d) return 0;
    return entry.e ? entry.e.data.length : Buffer.byteLength(entry.s ?? '', 'utf8');
  }

  private load(account: Account): AccountData {
    const have = this.data.get(account.id);
    if (have) return have;
    const now = this.now();
    const keys = new Map<string, StoredKey>();
    let bytes = 0;
    let top = account.rev;
    const folder = this.folder(account.id, 'keys');
    for (const name of readdirSync(folder)) {
      if (!name.endsWith('.json')) continue;
      const entry = readJson<StoredKey>(join(folder, name));
      if (!entry || typeof entry.k !== 'string' || typeof entry.v !== 'number' || fileOfKey(entry.k) !== name) continue;
      // A removal is remembered for a while, for the browsers that were away; then its file goes.
      if (entry.d && !entry.guarded && now - (entry.t || 0) > SYNC_LIMITS.tombstoneMs) {
        try {
          unlinkSync(join(folder, name));
        } catch {
          /* next time */
        }
        continue;
      }
      keys.set(entry.k, entry);
      bytes += this.sizeOf(entry);
      top = Math.max(top, entry.r || 0);
    }
    // A change whose file was written just before a crash can be ahead of the account's own count.
    if (top > account.rev) account.rev = top;
    const data = { keys, bytes, loadedAt: now };
    this.data.set(account.id, data);
    return data;
  }

  usage(account: Account): { keys: number; bytes: number; limitBytes: number } {
    const data = this.load(account);
    let live = 0;
    for (const e of data.keys.values()) if (!e.d) live++;
    return { keys: live, bytes: data.bytes, limitBytes: SYNC_LIMITS.accountBytes };
  }

  /** Every key changed after revision `since` (all of them when the browser is ahead of the box, or has another epoch). */
  pull(account: Account, since: number): { epoch: string; rev: number; changes: SyncChange[] } {
    const data = this.load(account);
    const from = Number.isFinite(since) && since > 0 && since <= account.rev ? since : 0;
    const changes: SyncChange[] = [];
    for (const entry of data.keys.values()) {
      if (entry.r <= from) continue;
      if (entry.d) {
        changes.push({ k: entry.k, v: entry.v, d: 1 });
        continue;
      }
      const value = this.valueOf(account, entry);
      // A secret the box's key no longer opens is gone: the browser that has it will send it again.
      if (value === null) continue;
      changes.push({ k: entry.k, v: entry.v, s: value });
    }
    changes.sort((a, b) => a.k.localeCompare(b.k));
    return { epoch: account.epoch, rev: account.rev, changes };
  }

  /**
   * Takes a browser's changes: of two versions of a key the newer stays. `prev` is the revision before, so the
   * browser can tell whether anything of another browser's came in between.
   */
  push(account: Account, raw: unknown): Outcome<{ epoch: string; prev: number; rev: number; results: PushResult[]; accepted: string[] }> {
    if (!Array.isArray(raw)) return { ok: false, status: 400, error: 'changes must be a list.' };
    if (raw.length > SYNC_LIMITS.pushChanges) return { ok: false, status: 413, error: `At most ${SYNC_LIMITS.pushChanges} changes at once.` };
    const data = this.load(account);
    const now = this.now();
    const prev = account.rev;
    const results: PushResult[] = [];
    const accepted: string[] = [];
    const folder = this.folder(account.id, 'keys');
    for (const item of raw) {
      if (!validChange(item)) {
        results.push({ k: typeof (item as SyncChange)?.k === 'string' ? (item as SyncChange).k.slice(0, 200) : '', ok: false, v: 0, error: 'invalid' });
        continue;
      }
      const change = item;
      const current = data.keys.get(change.k) ?? null;
      const guarded = change.base !== undefined;
      if (!current && guarded && change.base !== 0) {
        results.push({ k: change.k, ok: false, v: 0, error: 'missing_base' });
        continue;
      }
      const stale = current && (guarded ? change.base !== current.v : current.guarded);
      const v = guarded ? Math.max(now, (current?.v ?? 0) + 1) : Math.min(Math.floor(change.v), now + MAX_AHEAD_MS);
      if (stale || !accepts(current, { v })) {
        const cur = current as StoredKey;
        const same = cur.v === v && (change.d === 1 ? cur.d === 1 : !cur.d && this.valueOf(account, cur) === change.s);
        if (same) results.push({ k: change.k, ok: true, v });
        else if (cur.d) results.push({ k: change.k, ok: false, v: cur.v, d: 1 });
        else results.push({ k: change.k, ok: false, v: cur.v, s: this.valueOf(account, cur) ?? '' });
        continue;
      }
      const entry: StoredKey = { k: change.k, v, r: 0, t: now };
      if (guarded) entry.guarded = true;
      if (change.d === 1) entry.d = 1;
      else {
        const value = change.s as string;
        const size = Buffer.byteLength(value, 'utf8');
        if (size > SYNC_LIMITS.valueBytes) {
          results.push({ k: change.k, ok: false, v: current?.v ?? 0, error: 'too_large' });
          continue;
        }
        if (isSecretKey(change.k)) entry.e = this.seal(account, change.k, value);
        else entry.s = value;
      }
      const size = this.sizeOf(entry);
      const before = current ? this.sizeOf(current) : 0;
      if (data.bytes - before + size > SYNC_LIMITS.accountBytes || (!current && data.keys.size >= SYNC_LIMITS.keys)) {
        results.push({ k: change.k, ok: false, v: current?.v ?? 0, error: 'full' });
        continue;
      }
      entry.r = ++account.rev;
      try {
        writeAtomic(join(folder, fileOfKey(change.k)), JSON.stringify(entry));
      } catch (err) {
        account.rev--;
        this.log(`accounts: could not write a key of ${account.id.slice(0, 6)}…: ${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, status: 500, error: 'The box could not write the setup.' };
      }
      data.keys.set(change.k, entry);
      data.bytes += size - before;
      results.push({ k: change.k, ok: true, v });
      accepted.push(change.k);
    }
    if (account.rev !== prev) this.saveMeta(account);
    return { ok: true, value: { epoch: account.epoch, prev, rev: account.rev, results, accepted } };
  }

  // --- Telegram chats -------------------------------------------------------------------------------------------

  private chatsFile(id: string): ChatsFile {
    const cached = this.chatsCache.get(id);
    if (cached) return cached;
    const raw = readJson<Partial<ChatsFile>>(join(this.folder(id), 'chats.json'));
    const file: ChatsFile = {
      chats: Array.isArray(raw?.chats) ? raw.chats.filter((c) => c && typeof c.id === 'string') : [],
      pending: Array.isArray(raw?.pending) ? raw.pending.filter((p) => p && typeof p.chatId === 'string') : [],
      day: typeof raw?.day === 'string' ? raw.day : '',
      sent: Number(raw?.sent) || 0,
      perChat: raw?.perChat && typeof raw.perChat === 'object' ? (raw.perChat as Record<string, number>) : {},
    };
    this.chatsCache.set(id, file);
    return file;
  }

  private saveChats(id: string, file: ChatsFile): void {
    this.chatsCache.set(id, file);
    writeAtomic(join(this.folder(id), 'chats.json'), JSON.stringify(file, null, 1));
  }

  /** The chats alerts of this account may go to. */
  chats(account: Account): VerifiedChat[] {
    return this.chatsFile(account.id).chats;
  }

  chatVerified(accountId: string, chatId: string): boolean {
    if (!this.accounts.has(accountId)) return false;
    return this.chatsFile(accountId).chats.some((c) => c.id === chatId);
  }

  /** The owner's chats from before accounts existed (the default chat, the chats of the old alerts) need no check. */
  grandfather(accountId: string, chatIds: string[]): void {
    const file = this.chatsFile(accountId);
    let added = false;
    for (const id of chatIds) {
      if (!id || file.chats.some((c) => c.id === id)) continue;
      file.chats.push({ id, title: '', at: this.now(), how: 'owner' });
      added = true;
    }
    if (added) this.saveChats(accountId, file);
  }

  setChatTitle(account: Account, chatId: string, title: string): void {
    const file = this.chatsFile(account.id);
    const chat = file.chats.find((c) => c.id === chatId);
    if (!chat || chat.title === title || !title) return;
    chat.title = title.slice(0, 120);
    this.saveChats(account.id, file);
  }

  forgetChat(account: Account, chatId: string): boolean {
    // The owner's default chat stays: alerts made without a choice go there.
    if (account.owner && chatId === this.ownerChatId) return false;
    const file = this.chatsFile(account.id);
    const before = file.chats.length + file.pending.length;
    file.chats = file.chats.filter((c) => c.id !== chatId);
    file.pending = file.pending.filter((p) => p.chatId !== chatId);
    if (file.chats.length + file.pending.length === before) return false;
    this.saveChats(account.id, file);
    return true;
  }

  private checkMac(accountId: string, chatId: string, check: string): string {
    return this.mac(`openview-check-v1:${accountId}:${chatId}:${check}`).toString('base64url');
  }

  /**
   * Begins the proof that a chat is this person's: draws a six digit check for the bot to send there. Nothing is
   * sent here: the caller sends `check` to the chat (and only there). The default chat of the box is the owner's
   * alone. Few a day: the bot must not be a way to write to strangers.
   */
  startCheck(account: Account, chatId: string, title = ''): Outcome<{ check: string; expires: number }> {
    if (this.ownerChatId && chatId === this.ownerChatId && !account.owner) {
      return { ok: false, status: 403, error: 'This chat belongs to another account.', code: 'chat_taken' };
    }
    const file = this.chatsFile(account.id);
    if (file.chats.some((c) => c.id === chatId)) return { ok: false, status: 409, error: 'This chat is verified already.', code: 'verified' };
    if (file.chats.length >= this.limits.chats) return { ok: false, status: 400, error: `An account has up to ${this.limits.chats} chats. Remove one first.`, code: 'limit' };
    const now = this.now();
    const day = dayOf(now);
    if (file.day !== day) Object.assign(file, { day, sent: 0, perChat: {} });
    if (file.sent >= this.limits.checksPerDay || (file.perChat[chatId] ?? 0) >= this.limits.checksPerChatPerDay) {
      return { ok: false, status: 429, error: 'Too many check messages today. Try again tomorrow.', code: 'limit' };
    }
    const check = String(randomInt(0, 1_000_000)).padStart(6, '0');
    file.sent++;
    file.perChat[chatId] = (file.perChat[chatId] ?? 0) + 1;
    file.pending = file.pending.filter((p) => p.chatId !== chatId && p.expires > now);
    const expires = now + this.limits.checkMinutes * 60_000;
    file.pending.push({ chatId, title: title.slice(0, 120), mac: this.checkMac(account.id, chatId, check), expires, tries: 0 });
    this.saveChats(account.id, file);
    return { ok: true, value: { check, expires } };
  }

  /** The check the person typed: right, and the chat is theirs. Five wrong ones end the check. */
  confirmCheck(account: Account, chatId: string, rawCheck: unknown): Outcome<VerifiedChat> {
    const file = this.chatsFile(account.id);
    const now = this.now();
    const pending = file.pending.find((p) => p.chatId === chatId);
    if (!pending || pending.expires <= now) {
      file.pending = file.pending.filter((p) => p !== pending && p.expires > now);
      this.saveChats(account.id, file);
      return { ok: false, status: 400, error: 'No check is waiting for this chat (it lasts ten minutes). Ask for a new one.', code: 'no_check' };
    }
    const check = parseCode(rawCheck);
    const given = Buffer.from(this.checkMac(account.id, chatId, check ?? 'x'));
    const wanted = Buffer.from(pending.mac);
    const right = check !== null && given.length === wanted.length && timingSafeEqual(given, wanted);
    if (!right) {
      pending.tries++;
      const over = pending.tries >= this.limits.checkTries;
      if (over) file.pending = file.pending.filter((p) => p !== pending);
      this.saveChats(account.id, file);
      return over
        ? { ok: false, status: 400, error: 'Too many wrong checks. Ask for a new one.', code: 'no_check' }
        : { ok: false, status: 400, error: 'This is not the check that was sent to the chat.', code: 'wrong_check' };
    }
    const chat: VerifiedChat = { id: chatId, title: pending.title, at: now, how: 'check' };
    file.pending = file.pending.filter((p) => p !== pending);
    file.chats = [...file.chats.filter((c) => c.id !== chatId), chat];
    this.saveChats(account.id, file);
    this.log(`accounts: chat ${chatId} verified for account ${account.id.slice(0, 6)}…`);
    return { ok: true, value: chat };
  }

  // --- images and links -----------------------------------------------------------------------------------------

  private imagesFile(id: string): ImagesFile {
    const cached = this.imagesCache.get(id);
    if (cached) return cached;
    const raw = readJson<Partial<ImagesFile>>(join(this.folder(id), 'images.json'));
    const file: ImagesFile = {
      ids: Array.isArray(raw?.ids) ? raw.ids.filter((x) => typeof x === 'string') : [],
      day: typeof raw?.day === 'string' ? raw.day : '',
      uploads: Number(raw?.uploads) || 0,
      bytes: Number(raw?.bytes) || 0,
      links: Number(raw?.links) || 0,
    };
    this.imagesCache.set(id, file);
    return file;
  }

  private today(file: ImagesFile): ImagesFile {
    const day = dayOf(this.now());
    if (file.day !== day) Object.assign(file, { day, uploads: 0, bytes: 0, links: 0 });
    return file;
  }

  ownsImage(accountId: string, imageId: string): boolean {
    if (!this.accounts.has(accountId)) return false;
    return this.imagesFile(accountId).ids.includes(imageId);
  }

  /** Whether any account sent this image. */
  imageKnown(imageId: string): boolean {
    for (const id of this.accounts.keys()) if (this.ownsImage(id, imageId)) return true;
    return false;
  }

  /** Whether this account may send one more image of `bytes` today; null when it may, else why not. */
  uploadRefusal(account: Account, bytes: number): string | null {
    const file = this.today(this.imagesFile(account.id));
    if (file.ids.length >= this.limits.images) return `An account keeps up to ${this.limits.images} images.`;
    if (file.uploads >= this.limits.uploadsPerDay || file.bytes + bytes > this.limits.uploadBytesPerDay) return 'Too many images today. Try again tomorrow.';
    return null;
  }

  /** An image this account sent (or sent again): it may read it from now on. */
  addImage(account: Account, imageId: string, bytes: number, isNew: boolean): void {
    const file = this.today(this.imagesFile(account.id));
    const had = file.ids.includes(imageId);
    if (!had) file.ids.push(imageId);
    if (isNew || !had) {
      file.uploads++;
      file.bytes += bytes;
    }
    writeAtomic(join(this.folder(account.id), 'images.json'), JSON.stringify(file));
  }

  /** One more post or idea read from X or TradingView for this account today; false when it has had its share. */
  takeLink(account: Account): boolean {
    const file = this.today(this.imagesFile(account.id));
    if (file.links >= this.limits.linksPerDay) return false;
    file.links++;
    writeAtomic(join(this.folder(account.id), 'images.json'), JSON.stringify(file));
    return true;
  }
}

/** The box's sync key from its base64 (or hex) text; null when it is not 32 bytes. */
export function parseSyncKey(text: string | null | undefined): Buffer | null {
  if (!text) return null;
  const t = text.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64');
  return buf.length === 32 ? buf : null;
}

/**
 * The key from the env file, made once when the file has none (`OPENVIEW_SYNC_KEY=<base64>` is added to it; the
 * key is never printed). Losing it loses the way from a code to its account and the stored API keys.
 */
export function ensureSyncKey(envFile: string, readValue: (text: string, key: string) => string | null): Buffer {
  let text = '';
  try {
    text = readFileSync(envFile, 'utf8');
  } catch {
    /* no file yet */
  }
  const have = parseSyncKey(readValue(text, 'OPENVIEW_SYNC_KEY'));
  if (have) return have;
  const key = randomBytes(32);
  const fd = openSync(envFile, 'a', 0o600);
  try {
    writeSync(fd, `${text && !text.endsWith('\n') ? '\n' : ''}OPENVIEW_SYNC_KEY=${key.toString('base64')}\n`);
  } finally {
    closeSync(fd);
  }
  // Two processes starting at once could both have added a line: the first line in the file is the key.
  const again = parseSyncKey(readValue(readFileSync(envFile, 'utf8'), 'OPENVIEW_SYNC_KEY'));
  return again ?? key;
}