/**
 * The invite links: who may see the app from the internet at all.
 *
 * One link per person, `https://<site>/i/<token>`. The token is 32 random bytes; the box keeps only its SHA-256, so
 * the file `~/.local/share/openview/invites.json` (mode 0600) cannot be turned back into links:
 *
 *   { "invites": [ { "id", "label", "hash", "created", "lastSeen", "revoked", "owner"?, "upstream"? } ] }
 *
 * The CLI (cli.ts) adds, lists and revokes; the gate (gate.ts) reads the file again whenever it changed and writes
 * the last-seen times back once a minute. Both write the whole file under a lock file, through a rename.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Invite {
  id: string;
  /** "sample", "friend-1": for the person who runs the box. */
  label: string;
  /** SHA-256 of the token, hex. */
  hash: string;
  created: number;
  lastSeen: number | null;
  revoked: number | null;
  /** The owner's own link: the first account made through it is the owner's. */
  owner?: boolean;
  /** For the checks: another address of the API for this link (a throw-away service on this box). */
  upstream?: string;
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const LOCAL_UPSTREAM_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

export const hashToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class Invites {
  private file: string;
  private now: () => number;
  private cache: Invite[] = [];
  private cacheStamp = '';
  private checkedAt = 0;
  private pendingSeen = new Map<string, number>();

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  private read(): Invite[] {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return [];
    }
    const list = (raw as { invites?: unknown })?.invites;
    if (!Array.isArray(list)) return [];
    const out: Invite[] = [];
    for (const i of list as Array<Partial<Invite>>) {
      if (!i || typeof i.id !== 'string' || typeof i.hash !== 'string' || !/^[0-9a-f]{64}$/.test(i.hash)) continue;
      out.push({
        id: i.id,
        label: typeof i.label === 'string' ? i.label : '',
        hash: i.hash,
        created: Number(i.created) || 0,
        lastSeen: typeof i.lastSeen === 'number' ? i.lastSeen : null,
        revoked: typeof i.revoked === 'number' ? i.revoked : null,
        ...(i.owner === true ? { owner: true } : {}),
        ...(typeof i.upstream === 'string' && LOCAL_UPSTREAM_RE.test(i.upstream) ? { upstream: i.upstream } : {}),
      });
    }
    return out;
  }

  private write(list: Invite[]): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ invites: list }, null, 1)}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    this.cacheStamp = '';
  }

  /** One writer at a time (the CLI and the gate are two processes). */
  private locked<T>(fn: () => T): T {
    const lock = `${this.file}.lock`;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    let fd = -1;
    for (let i = 0; i < 150 && fd < 0; i++) {
      try {
        fd = openSync(lock, 'wx', 0o600);
      } catch {
        // A lock left by a process that died: older than ten seconds, it is nobody's.
        try {
          if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock);
        } catch {
          /* gone meanwhile */
        }
        sleepSync(20);
      }
    }
    if (fd < 0) throw new Error(`The invites file is locked (${lock}).`);
    try {
      return fn();
    } finally {
      closeSync(fd);
      try {
        unlinkSync(lock);
      } catch {
        /* gone */
      }
    }
  }

  /** The invites as the file has them now (read again at most once a second, and only when the file changed). */
  list(): Invite[] {
    const now = Date.now();
    if (this.cacheStamp && now - this.checkedAt < 1000) return this.cache;
    this.checkedAt = now;
    let stamp = 'none';
    try {
      const st = statSync(this.file);
      stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      /* no file: no invites */
    }
    if (stamp !== this.cacheStamp) {
      this.cache = stamp === 'none' ? [] : this.read();
      this.cacheStamp = stamp;
    }
    return this.cache;
  }

  /** A new link. The token is returned once, here; the file keeps its hash. */
  add(label: string, options: { owner?: boolean; upstream?: string } = {}): { invite: Invite; token: string } {
    const clean = label.trim().slice(0, 60);
    if (!clean) throw new Error('An invite needs a label.');
    if (options.upstream !== undefined && !LOCAL_UPSTREAM_RE.test(options.upstream)) throw new Error('An upstream is http://127.0.0.1:<port>.');
    const token = randomBytes(32).toString('base64url');
    const invite: Invite = {
      id: randomBytes(4).toString('hex'),
      label: clean,
      hash: hashToken(token).toString('hex'),
      created: this.now(),
      lastSeen: null,
      revoked: null,
      ...(options.owner ? { owner: true } : {}),
      ...(options.upstream ? { upstream: options.upstream } : {}),
    };
    this.locked(() => this.write([...this.read(), invite]));
    return { invite, token };
  }

  /** Ends a link (by its id, or by its label when only one live invite has it). Its cookie stops working at once. */
  revoke(idOrLabel: string): Invite | null {
    return this.locked(() => {
      const list = this.read();
      const live = list.filter((i) => i.revoked === null);
      const byLabel = live.filter((i) => i.label === idOrLabel);
      const target = live.find((i) => i.id === idOrLabel) ?? (byLabel.length === 1 ? byLabel[0] : null);
      if (!target) return null;
      target.revoked = this.now();
      this.write(list);
      return target;
    });
  }

  /** Takes one link out of the file for good, live or revoked (the checks remove the link they made for themselves). */
  remove(id: string): boolean {
    return this.locked(() => {
      const list = this.read();
      const keep = list.filter((i) => i.id !== id);
      if (keep.length === list.length) return false;
      this.write(keep);
      return true;
    });
  }

  /** Removes the revoked links from the file for good. */
  prune(): number {
    return this.locked(() => {
      const list = this.read();
      const keep = list.filter((i) => i.revoked === null);
      if (keep.length !== list.length) this.write(keep);
      return list.length - keep.length;
    });
  }

  /**
   * The invite a token belongs to, or null. Every stored hash is compared, in constant time each, whether or not
   * one matched before: the time this takes says nothing about how close a guess was.
   */
  verify(token: string | null | undefined): Invite | null {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const given = hashToken(token);
    let found: Invite | null = null;
    for (const invite of this.list()) {
      const stored = Buffer.from(invite.hash, 'hex');
      const same = stored.length === given.length && timingSafeEqual(stored, given);
      if (same && invite.revoked === null) found = invite;
    }
    return found;
  }

  /** An invite was used now: remembered here, written by `flushSeen`. */
  seen(id: string): void {
    this.pendingSeen.set(id, this.now());
  }

  flushSeen(): void {
    if (this.pendingSeen.size === 0) return;
    const pending = new Map(this.pendingSeen);
    this.pendingSeen.clear();
    try {
      this.locked(() => {
        const list = this.read();
        let changed = false;
        for (const invite of list) {
          const at = pending.get(invite.id);
          if (at !== undefined && (invite.lastSeen === null || at > invite.lastSeen)) {
            invite.lastSeen = at;
            changed = true;
          }
        }
        if (changed) this.write(list);
      });
    } catch {
      // The next round writes them.
      for (const [id, at] of pending) if (!this.pendingSeen.has(id)) this.pendingSeen.set(id, at);
    }
  }
}