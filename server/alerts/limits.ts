/**
 * The counters that keep one person, or one invite link, from using more of the box than a person needs.
 *
 * - `RateLimiter`: at most `limit` in any `windowMs`, per key (an account, an invite, an address).
 * - `DayCounter`: at most `limit` per UTC day, per key (uploads, new accounts, check messages).
 * - `Guard`: wrong account codes. After `tries` wrong ones in `windowMs` the source waits `pauseMs`, twice as long
 *   each time it happens again (up to a day); a quiet day after a pause forgets the count.
 * - `Bucket`: a fair queue behind a token bucket: what TradingView is asked to open goes through it.
 *
 * All of it lives in memory: a restart of the service starts the counts again, which nobody outside can cause.
 */

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private limit: number;
  private windowMs: number;
  private now: () => number;
  private sweepAt = 0;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Counts one use; false (and nothing counted) when the key is over its limit. `retryAfterMs` says when to come back. */
  take(key: string, cost = 1): { ok: boolean; retryAfterMs: number; left: number } {
    const now = this.now();
    this.sweep(now);
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length + cost > this.limit) {
      this.hits.set(key, list);
      const oldest = list[Math.max(0, list.length + cost - this.limit - 1)] ?? now;
      return { ok: false, retryAfterMs: Math.max(1000, oldest + this.windowMs - now), left: Math.max(0, this.limit - list.length) };
    }
    for (let i = 0; i < cost; i++) list.push(now);
    this.hits.set(key, list);
    return { ok: true, retryAfterMs: 0, left: this.limit - list.length };
  }

  used(key: string): number {
    const now = this.now();
    return (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs).length;
  }

  private sweep(now: number): void {
    if (now < this.sweepAt) return;
    this.sweepAt = now + this.windowMs;
    for (const [key, list] of this.hits) {
      if (list.length === 0 || now - list[list.length - 1] >= this.windowMs) this.hits.delete(key);
    }
  }
}

export const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

export class DayCounter {
  private counts = new Map<string, { day: string; n: number }>();
  private limit: number;
  private now: () => number;

  constructor(limit: number, now: () => number = Date.now) {
    this.limit = limit;
    this.now = now;
  }

  take(key: string, cost = 1): boolean {
    const day = dayOf(this.now());
    const entry = this.counts.get(key);
    const n = entry && entry.day === day ? entry.n : 0;
    if (n + cost > this.limit) return false;
    this.counts.set(key, { day, n: n + cost });
    if (this.counts.size > 5000) for (const [k, e] of this.counts) if (e.day !== day) this.counts.delete(k);
    return true;
  }

  used(key: string): number {
    const entry = this.counts.get(key);
    return entry && entry.day === dayOf(this.now()) ? entry.n : 0;
  }
}

export interface GuardOptions {
  tries?: number;
  windowMs?: number;
  pauseMs?: number;
  maxPauseMs?: number;
  now?: () => number;
}

/** Wrong codes, per source (an invite link, or an address on the LAN). */
export class Guard {
  private state = new Map<string, { fails: number[]; lockedUntil: number; lockouts: number; lastLockAt: number }>();
  private tries: number;
  private windowMs: number;
  private pauseMs: number;
  private maxPauseMs: number;
  private now: () => number;

  constructor(options: GuardOptions = {}) {
    this.tries = options.tries ?? 10;
    this.windowMs = options.windowMs ?? 10 * 60_000;
    this.pauseMs = options.pauseMs ?? 10 * 60_000;
    this.maxPauseMs = options.maxPauseMs ?? 24 * 3600_000;
    this.now = options.now ?? Date.now;
  }

  /** Milliseconds this source still has to wait; 0 when it may try. */
  lockedFor(source: string): number {
    const s = this.state.get(source);
    if (!s) return 0;
    return Math.max(0, s.lockedUntil - this.now());
  }

  /** A wrong code from this source. Returns how long it is now paused (0: not yet). */
  fail(source: string): number {
    const now = this.now();
    let s = this.state.get(source);
    if (!s) {
      s = { fails: [], lockedUntil: 0, lockouts: 0, lastLockAt: 0 };
      this.state.set(source, s);
      if (this.state.size > 10_000) this.prune(now);
    }
    // A day without a wrong code after its last pause ended forgets how often it was paused before.
    if (s.lockouts > 0 && now - s.lockedUntil > this.maxPauseMs) s.lockouts = 0;
    s.fails = s.fails.filter((t) => now - t < this.windowMs);
    s.fails.push(now);
    if (s.fails.length < this.tries) return 0;
    s.fails = [];
    s.lockouts++;
    s.lastLockAt = now;
    const pause = Math.min(this.maxPauseMs, this.pauseMs * 2 ** (s.lockouts - 1));
    s.lockedUntil = now + pause;
    return pause;
  }

  /** Wrong codes this source has left before its pause. */
  left(source: string): number {
    const now = this.now();
    const s = this.state.get(source);
    if (!s) return this.tries;
    return Math.max(0, this.tries - s.fails.filter((t) => now - t < this.windowMs).length);
  }

  private prune(now: number): void {
    for (const [key, s] of this.state) {
      if (s.lockedUntil < now && (s.fails.length === 0 || now - s.fails[s.fails.length - 1] > this.windowMs) && now - s.lastLockAt > this.maxPauseMs) this.state.delete(key);
    }
  }
}

interface Waiting {
  owner: string;
  run: () => void;
  cancelled: boolean;
}

/**
 * At most `perMinute` starts a minute, `burst` at once after a quiet minute; what comes beyond waits its turn.
 * The waiting are served one owner after the other (an account that queued twenty does not hold up the one that
 * queued one).
 */
export class Bucket {
  private tokens: number;
  private last: number;
  private queue: Waiting[] = [];
  private lastOwner = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private perMinute: number;
  private burst: number;
  private now: () => number;
  /** Starts let through, and starts that had to wait, since the service started. */
  stats = { passed: 0, queued: 0 };

  constructor(perMinute: number, burst: number = perMinute, now: () => number = Date.now) {
    this.perMinute = Math.max(1, perMinute);
    this.burst = Math.max(1, burst);
    this.now = now;
    this.tokens = this.burst;
    this.last = now();
  }

  private refill(): void {
    const now = this.now();
    const add = ((now - this.last) / 60_000) * this.perMinute;
    if (add > 0) {
      this.tokens = Math.min(this.burst, this.tokens + add);
      this.last = now;
    }
  }

  waiting(): number {
    return this.queue.filter((w) => !w.cancelled).length;
  }

  /** How long a start queued now would wait, ms. */
  waitEstimate(): number {
    this.refill();
    const ahead = this.waiting();
    if (this.tokens >= 1 && ahead === 0) return 0;
    return Math.ceil(((ahead + 1 - this.tokens) * 60_000) / this.perMinute);
  }

  /** Runs `run` now when there is room, else in its turn. Returns a function that takes it out of the queue. */
  schedule(owner: string, run: () => void): () => void {
    this.refill();
    if (this.tokens >= 1 && this.waiting() === 0) {
      this.tokens -= 1;
      this.stats.passed++;
      this.lastOwner = owner;
      run();
      return () => undefined;
    }
    const entry: Waiting = { owner, run, cancelled: false };
    this.queue.push(entry);
    this.stats.queued++;
    this.arm();
    return () => {
      entry.cancelled = true;
    };
  }

  private arm(): void {
    if (this.timer !== null) return;
    this.queue = this.queue.filter((w) => !w.cancelled);
    if (this.queue.length === 0) return;
    this.refill();
    const wait = this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) * 60_000) / this.perMinute);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain();
    }, wait);
    this.timer.unref?.();
  }

  private drain(): void {
    this.refill();
    this.queue = this.queue.filter((w) => !w.cancelled);
    while (this.tokens >= 1 && this.queue.length > 0) {
      // The next owner in turn: the first one waiting that is not the owner served last, else whoever is first.
      let index = this.queue.findIndex((w) => w.owner !== this.lastOwner);
      if (index < 0) index = 0;
      const [entry] = this.queue.splice(index, 1);
      this.lastOwner = entry.owner;
      this.tokens -= 1;
      this.stats.passed++;
      try {
        entry.run();
      } catch {
        /* the caller's own failure: the queue goes on */
      }
    }
    this.arm();
  }

  close(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }
}
