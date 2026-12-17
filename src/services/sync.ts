/**
 * The person's setup follows their code: every `openview_*` localStorage key that is part of a setup
 * (src/shared/sync.ts says which) is kept on the box under the account, and every browser signed in with the code
 * holds the same.
 *
 * The app itself knows nothing of it. It reads and writes localStorage as it always did; this module watches the
 * writes (it wraps `Storage.setItem` / `removeItem` once), sends what changed a moment later, and writes what
 * other browsers changed back into localStorage, then tells the stores to read their keys again (`Sync.onRemote`).
 *
 * - A key travels on its own with a version; of two versions the box keeps the newer (`nextVersion`: the clock,
 *   but always above the version this browser last saw). Drawing documents instead use a base version and
 *   rebase per ID on a conflict (drawingMerge.ts).
 * - What this browser holds of the box's state is `openview_sync_meta_v1`: per key the version and a fingerprint
 *   of the value. A key whose value no longer matches its fingerprint was changed here and still has to go up: that
 *   is how changes made offline, or just before the tab closed, are found again at the next start.
 * - Offline the app works on; the changes go up when the box answers again (the event stream's `hello`, the
 *   browser's `online`, a timer that backs off to a minute).
 * - Another browser's change arrives as a `sync` event on the page's one event stream; the page then asks for what
 *   came after the revision it has.
 * - A store whose saved copy trails what it shows (the open layout's autosave, a timer) is asked to write it before
 *   every send (`Sync.beforeSend`): one send carries a change and what follows from it, "saved" is said of all of
 *   it, and nothing is left to be written after the last send, when the sync has stopped.
 *
 * `boot` runs before the app's own modules are loaded, so that they find the account's setup in localStorage when
 * they read it: it asks for the code when the browser has none, fetches the setup, and, on a browser that already
 * has a setup of its own, asks which of the two to keep.
 */
import { Store, useStore } from '../lib/store';
import { knownKey, mergeDrawings, type KnownKey } from './drawingMerge';
import { DRAWING_PREFIX, fingerprint, nextVersion, parseCode, syncable, type SyncChange } from '../shared/sync';
import { accountCode, boxFetch, onAccountLost, onStream, serviceUrl, setAccountCode } from './boxStream';

const META_KEY = 'openview_sync_meta_v1';
const BACKUP_KEY = 'openview_sync_backup_v1';
const ACCOUNT_KEY = 'openview_account_v1';
/** A change is sent this long after the last one (a drag writes many times), at the latest this long after the first. */
const FLUSH_MS = 1200;
const FLUSH_MAX_MS = 5000;
/** One request carries about this much; a larger setup goes up in several. */
const BATCH_CHARS = 1_500_000;
const BATCH_KEYS = 200;
/** A fingerprint no value has: the key is known to the box, and what this browser holds is not that. */
const NEVER = '\u0000';

interface Meta {
  code: string;
  epoch: string;
  /** The account's revision this browser has everything up to. */
  rev: number;
  /** Per key: the version this browser and the box agree on, and the fingerprint of its value (null: removed). */
  keys: Record<string, KnownKey>;
  /** Changed here, not yet taken by the box: key to the time of the change. */
  dirty: Record<string, number>;
}

export interface AccountInfo {
  owner: boolean;
  created: number;
  keys: number;
  bytes: number;
  limitBytes: number;
  epoch: string;
  rev: number;
  /** The app's address on the internet, when the box has one. */
  publicUrl: string | null;
}

type SyncStatus = 'off' | 'synced' | 'saving' | 'offline';

interface SyncState {
  status: SyncStatus;
  /** Keys changed here that the box has not taken yet. */
  pending: number;
  account: AccountInfo | null;
  /** Said once to the person (a setup that does not fit, a browser whose storage is full). */
  notice: string | null;
}

export const syncStore = new Store<SyncState>({ status: 'off', pending: 0, account: null, notice: null });

export function useSync(): SyncState {
  return useStore(syncStore);
}

// --- localStorage as it is, past this module's own watch ------------------------------------------------------------

const hasStorage = typeof Storage !== 'undefined' && typeof window !== 'undefined';
const nativeSet = hasStorage ? Storage.prototype.setItem : null;
const nativeRemove = hasStorage ? Storage.prototype.removeItem : null;

function rawGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function rawSet(key: string, value: string): boolean {
  try {
    (nativeSet as Storage['setItem']).call(window.localStorage, key, value);
    return true;
  } catch {
    return false;
  }
}

function rawRemove(key: string): void {
  try {
    (nativeRemove as Storage['removeItem']).call(window.localStorage, key);
  } catch {
    /* storage unavailable */
  }
}

/** Every key of the setup this browser holds. */
function localKeys(): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && syncable(key)) out.push(key);
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

// --- state ----------------------------------------------------------------------------------------------------------

let meta: Meta | null = null;
let running = false;
/** Writing a key that came from the box: not a change of this browser's. */
let applying = false;
let client: string | null = null;
let flushTimer: number | null = null;
let firstDirtyAt = 0;
let flushing: Promise<void> | null = null;
let pulling: Promise<void> | null = null;
let pullAgain = false;
let retryTimer: number | null = null;
let retryMs = 5000;
/** A key the box refused for its size: its fingerprint then. Not sent again until it changes. */
const refused = new Map<string, string | null>();
/** Keys written from the box lately: a store that writes its own reading of one straight back is not a change. */
const recentRemote = new Map<string, { at: number; echoes: number }>();

function loadMeta(): Meta | null {
  try {
    const raw = JSON.parse(rawGet(META_KEY) ?? 'null');
    if (!raw || typeof raw.code !== 'string' || typeof raw.keys !== 'object' || !raw.keys) return null;
    return {
      code: raw.code,
      epoch: typeof raw.epoch === 'string' ? raw.epoch : '',
      rev: Number(raw.rev) || 0,
      keys: raw.keys,
      dirty: raw.dirty && typeof raw.dirty === 'object' ? raw.dirty : {},
    };
  } catch {
    return null;
  }
}

function saveMeta(): void {
  if (meta) rawSet(META_KEY, JSON.stringify(meta));
}

function setState(patch: Partial<SyncState>): void {
  const prev = syncStore.get();
  const next = { ...prev, ...patch };
  if (next.status === prev.status && next.pending === prev.pending && next.account === prev.account && next.notice === prev.notice) return;
  syncStore.set(next);
}

function reflect(status?: SyncStatus): void {
  const pending = meta ? Object.keys(meta.dirty).length : 0;
  setState({ pending, status: status ?? (pending > 0 && syncStore.get().status === 'synced' ? 'saving' : syncStore.get().status) });
}

// --- this browser's changes -----------------------------------------------------------------------------------------

function fingerprintOf(key: string): string | null {
  const value = rawGet(key);
  return value === null ? null : fingerprint(value);
}

/** A key of the setup was written or removed by the app. */
function noteLocal(key: string): void {
  if (!running || applying || !meta || !syncable(key)) return;
  const now = Date.now();
  const echo = recentRemote.get(key);
  if (!key.startsWith(DRAWING_PREFIX) && echo && now - echo.at < 3000) {
    // A store read the box's value and wrote its own reading of it back (other key order, a default added). That
    // goes up once, and settles. Two browsers with different readings would send it to and fro: after two rounds
    // in a minute this browser keeps its reading to itself.
    echo.echoes++;
    if (echo.echoes > 2) {
      const known = meta.keys[key];
      if (known) meta.keys[key] = [known[0], fingerprintOf(key)];
      return;
    }
  }
  if (meta.dirty[key] === undefined) {
    meta.dirty[key] = now;
    // Written at once: a tab that closes before the send still knows at its next start that, and when, this changed.
    saveMeta();
    reflect();
  }
  scheduleFlush();
}

function scheduleFlush(delay = FLUSH_MS): void {
  if (!running) return;
  const now = Date.now();
  if (!firstDirtyAt) firstDirtyAt = now;
  const wait = Math.max(0, Math.min(delay, firstDirtyAt + FLUSH_MAX_MS - now));
  if (flushTimer !== null) window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flush();
  }, wait);
}

function scheduleRetry(afterMs?: number): void {
  if (retryTimer !== null) return;
  const wait = afterMs ?? retryMs;
  retryMs = Math.min(60_000, retryMs * 2);
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void flush().then(() => pull());
  }, wait);
}

/** What differs between localStorage and what the box is known to hold: found again after a reload or a time offline. */
function scanLocal(): void {
  if (!meta) return;
  const now = Date.now();
  const seen = new Set<string>();
  for (const key of localKeys()) {
    seen.add(key);
    const known = meta.keys[key];
    const print = fingerprintOf(key);
    if ((!known || known[1] !== print) && meta.dirty[key] === undefined) meta.dirty[key] = now;
    // Older ledgers know only the document fingerprint. Seed the per-ID baseline from a verified clean copy.
    if (known && !known[2] && known[1] === print && key.startsWith(DRAWING_PREFIX)) {
      meta.keys[key] = knownKey(key, known[0], print, rawGet(key));
    }
  }
  // A key the box has and this browser no longer does was removed here.
  for (const [key, known] of Object.entries(meta.keys)) {
    if (!seen.has(key) && known[1] !== null && meta.dirty[key] === undefined && syncable(key)) meta.dirty[key] = now;
  }
}

class Lost extends Error {}

async function send(changes: SyncChange[], prints: Map<string, string | null>): Promise<void> {
  if (!meta) return;
  let res: Response;
  try {
    res = await boxFetch('alerts', '/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client, changes }) });
  } catch {
    throw new Error('offline');
  }
  if (res.status === 401) throw new Lost();
  if (res.status === 413 && changes.length > 1) {
    // Too much at once: in halves.
    const half = Math.ceil(changes.length / 2);
    await send(changes.slice(0, half), prints);
    await send(changes.slice(half), prints);
    return;
  }
  if (res.status === 413) {
    refused.set(changes[0].k, prints.get(changes[0].k) ?? null);
    delete meta.dirty[changes[0].k];
    setState({ notice: 'A part of this setup is too large to be kept on the box; it stays in this browser.' });
    return;
  }
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after')) * 1000;
    throw Object.assign(new Error('busy'), { wait: Number.isFinite(wait) && wait > 0 ? wait : 15_000 });
  }
  if (!res.ok) throw new Error('offline');
  const data = (await res.json()) as { epoch: string; prev: number; rev: number; results: Array<{ k: string; ok: boolean; v: number; s?: string; d?: 1; error?: string }> };
  const taken: SyncChange[] = [];
  const posted = new Map(changes.map(change => [change.k, change]));
  for (const r of data.results) {
    const sent = prints.get(r.k);
    if (sent === undefined) continue;
    if (r.ok) {
      if (meta.keys[r.k]?.[0] > r.v) continue;
      meta.keys[r.k] = knownKey(r.k, r.v, sent, posted.get(r.k)?.s ?? null);
      // Unless it changed again while the request was out, it is the box's now.
      if (fingerprintOf(r.k) === sent) delete meta.dirty[r.k];
      else meta.dirty[r.k] = Date.now();
    } else if (r.error) {
      refused.set(r.k, sent);
      delete meta.dirty[r.k];
      if (r.k.startsWith(DRAWING_PREFIX) && (r.error === 'invalid' || r.error === 'missing_base')) {
        setState({ notice: 'The service cannot safely save these drawings. They remain in this browser. Check the service version before editing elsewhere.' });
        continue;
      }
      setState({ notice: r.error === 'full' ? 'The box keeps up to 20 MB per code: the newest changes stay in this browser only. Remove old layouts or drawings to make room.' : 'A part of this setup is too large to be kept on the box; it stays in this browser.' });
    } else {
      // The box holds a newer version: it is the one that stays.
      taken.push(r.d ? { k: r.k, v: r.v, d: 1 } : { k: r.k, v: r.v, s: r.s ?? '' });
    }
  }
  if (taken.length > 0) applyChanges(taken, prints);
  // Nothing of another browser's came in between: this browser is up to the new revision. Else it asks.
  if (data.prev === meta.rev) meta.rev = data.rev;
  else pullAgain = true;
  saveMeta();
}

type BeforeSend = () => void;
const beforeSendListeners = new Set<BeforeSend>();

/**
 * The stores write what follows from the changes made so far (see `Sync.beforeSend`): it becomes part of the send
 * that comes next. Without this the open layout's saved copy went up one send late, and not at all when the send
 * was the last one before the browser let go of its code.
 */
function settleLocal(): void {
  beforeSendListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.warn('A store could not write its saved copy before a send', err);
    }
  });
}

/** Sends what changed here. */
function flush(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    if (!running || !meta) return;
    settleLocal();
    // (What the stores just wrote asked for a send of its own: this one is it.)
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    flushTimer = null;
    firstDirtyAt = 0;
    let offline = false;
    try {
      let batch: SyncChange[] = [];
      let prints = new Map<string, string | null>();
      let size = 0;
      for (const key of Object.keys(meta.dirty)) {
        const value = rawGet(key);
        const print = value === null ? null : fingerprint(value);
        const known = meta.keys[key];
        // Changed and changed back, or never on the box and gone again: nothing to send.
        if (known ? known[1] === print : value === null) {
          delete meta.dirty[key];
          continue;
        }
        if (refused.has(key) && refused.get(key) === print) {
          delete meta.dirty[key];
          continue;
        }
        const v = nextVersion(known ? known[0] : 0, meta.dirty[key]);
        const chars = (value?.length ?? 0) + key.length + 48;
        if (batch.length > 0 && (size + chars > BATCH_CHARS || batch.length >= BATCH_KEYS)) {
          await send(batch, prints);
          batch = [];
          prints = new Map();
          size = 0;
        }
        const version = key.startsWith(DRAWING_PREFIX) ? { v: 0, base: known?.[0] ?? 0 } : { v };
        batch.push(value === null ? { k: key, ...version, d: 1 } : { k: key, ...version, s: value });
        prints.set(key, print);
        size += chars;
      }
      if (batch.length > 0) await send(batch, prints);
      retryMs = 5000;
    } catch (err) {
      if (err instanceof Lost) {
        lost();
        return;
      }
      offline = true;
      scheduleRetry((err as { wait?: number }).wait);
    } finally {
      saveMeta();
      reflect(offline ? 'offline' : Object.keys(meta.dirty).length > 0 ? 'saving' : 'synced');
    }
    if (!offline && Object.keys(meta.dirty).length > 0) scheduleFlush();
    if (pullAgain) void pull();
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

// --- the other browsers' changes ------------------------------------------------------------------------------------

type RemoteListener = (keys: string[]) => void;
const remoteListeners = new Set<RemoteListener>();

function emitRemote(keys: string[]): void {
  if (keys.length === 0) return;
  remoteListeners.forEach((listener) => {
    try {
      listener(keys);
    } catch (err) {
      console.warn('A store could not take a change from another browser', err);
    }
  });
}

/**
 * Writes the box's versions into localStorage. A non-drawing key that was changed here too is settled by time: the later
 * change stays. `sent` (the fingerprints of what this browser just sent): the box answered that it holds something
 * newer than that, so the box's version stays, unless the key was changed here once more since it was sent.
 */
function applyChanges(changes: SyncChange[], sent?: Map<string, string | null>): void {
  if (!meta) return;
  const applied: string[] = [];
  const now = Date.now();
  for (const c of changes) {
    if (!c || typeof c.k !== 'string' || !syncable(c.k) || typeof c.v !== 'number') continue;
    const known = meta.keys[c.k];
    if (known && known[0] >= c.v) continue;
    const accepted = c.d ? null : c.s ?? '';
    const print = accepted === null ? null : fingerprint(accepted);
    const local = fingerprintOf(c.k);
    if (local === print) {
      // The same value on both sides.
      meta.keys[c.k] = knownKey(c.k, c.v, print, accepted);
      delete meta.dirty[c.k];
      continue;
    }
    const dirtyAt = meta.dirty[c.k];
    const changedHere = dirtyAt !== undefined || (known ? known[1] !== local : local !== null);
    let value = accepted;
    if (changedHere && c.k.startsWith(DRAWING_PREFIX)) {
      const base = !known || known[1] === null ? [] : known[2];
      const merged = base && mergeDrawings(base, rawGet(c.k), accepted);
      if (merged === undefined) {
        // Missing baseline (an already dirty pre-upgrade tab), unreadable document or capacity conflict.
        // Refuse to acknowledge either version: a later save still has to pass the same base check.
        refused.set(c.k, local);
        delete meta.dirty[c.k];
        setState({ notice: 'Drawing versions could not be merged safely. This browser kept its copy. Export both copies before continuing.' });
        continue;
      }
      value = merged;
    } else if (changedHere) {
      const at = dirtyAt ?? now;
      const mineStays = sent ? sent.get(c.k) !== local : nextVersion(known ? known[0] : 0, at) > c.v;
      if (mineStays) {
        // This browser's change is the later one: it goes up above the box's version.
        meta.keys[c.k] = [c.v, known ? known[1] : NEVER];
        meta.dirty[c.k] = Math.max(at, c.v + 1);
        continue;
      }
      // The other browser's change is the later one: it stays, this browser's is dropped.
    }
    applying = true;
    let ok = true;
    try {
      if (value === null) rawRemove(c.k);
      else ok = rawSet(c.k, value);
    } finally {
      applying = false;
    }
    if (!ok) {
      setState({ notice: 'This browser has no room left for the whole setup: free some of its storage for this site.' });
      continue;
    }
    meta.keys[c.k] = knownKey(c.k, c.v, print, accepted);
    if (value === accepted) delete meta.dirty[c.k];
    else meta.dirty[c.k] = now;
    const echo = recentRemote.get(c.k);
    recentRemote.set(c.k, { at: now, echoes: echo && now - echo.at < 60_000 ? echo.echoes : 0 });
    applied.push(c.k);
  }
  saveMeta();
  if (running) emitRemote(applied);
}

interface Pulled {
  epoch: string;
  rev: number;
  changes: SyncChange[];
}

/** A box that cannot be reached at all is given up on after this long (a browser waits minutes for a silent address). */
function giveUpAfter(ms: number): { signal?: AbortSignal; done: () => void } {
  if (typeof AbortController === 'undefined') return { done: () => undefined };
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => window.clearTimeout(timer) };
}

async function fetchSetup(since: number, waitMs = 30_000): Promise<Pulled> {
  let res: Response;
  const wait = giveUpAfter(waitMs);
  try {
    res = await boxFetch('alerts', `/api/sync?since=${since}`, { signal: wait.signal });
  } catch {
    throw new Error('offline');
  } finally {
    wait.done();
  }
  if (res.status === 401) throw new Lost();
  if (res.status === 429) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (body?.code === 'locked') throw Object.assign(new Lost(), { locked: body.error ?? 'Too many wrong codes. Try again later.' });
    throw new Error('offline');
  }
  if (!res.ok) throw new Error('offline');
  return (await res.json()) as Pulled;
}

/** Asks for what came after the revision this browser has. */
function pull(): Promise<void> {
  if (pulling) {
    pullAgain = true;
    return pulling;
  }
  pulling = (async () => {
    if (!running || !meta) return;
    pullAgain = false;
    try {
      let data = await fetchSetup(meta.rev);
      // Resolve an in-flight write first: its acknowledgement is the base of any further local edits.
      if (flushing) await flushing;
      if (data.epoch !== meta.epoch) {
        // The account was made anew under this code: what this browser holds is all there is of the old one, and goes up.
        meta = { code: meta.code, epoch: data.epoch, rev: 0, keys: {}, dirty: {} };
        data = await fetchSetup(0);
        applyChanges(data.changes);
        meta.rev = data.rev;
        scanLocal();
        scheduleFlush(0);
      } else {
        applyChanges(data.changes);
        if (data.rev > meta.rev) meta.rev = data.rev;
      }
      saveMeta();
      if (syncStore.get().status === 'offline') reflect(Object.keys(meta.dirty).length > 0 ? 'saving' : 'synced');
      if (Object.keys(meta.dirty).length > 0) scheduleFlush();
    } catch (err) {
      if (err instanceof Lost) lost();
      else {
        reflect('offline');
        scheduleRetry();
      }
    }
  })().finally(() => {
    pulling = null;
    if (pullAgain && running) void pull();
  });
  return pulling;
}

/** The box does not know this code any more: back to the screen that asks for one (the setup stays in this browser). */
function lost(): void {
  if (!running) return;
  running = false;
  try {
    sessionStorage.setItem('openview_account_lost', '1');
  } catch {
    /* said without the note */
  }
  // The box's copy is gone: what this browser holds is all there is of the setup, not a copy of anything. The next
  // code is asked whether to take it.
  rawRemove(META_KEY);
  setAccountCode(null);
  window.location.reload();
}

/**
 * Whether everything this browser holds is on the box under the code it was signed in with before: then loading
 * another code's setup loses nothing, and the person who switches code is not asked which of the two to keep.
 */
function isCopyOf(held: Meta | null): boolean {
  if (!held || Object.keys(held.dirty).length > 0) return false;
  return localKeys().every((key) => held.keys[key] !== undefined && held.keys[key][1] === fingerprintOf(key));
}

// --- the watch on localStorage, the stream, the tab's life ----------------------------------------------------------

function install(): void {
  if (!hasStorage) return;
  const w = window as unknown as { __openviewSyncNote?: (key: string) => void };
  const first = !w.__openviewSyncNote;
  // (A dev server that reloads this module keeps the one wrap and gives it the new module's ear.)
  w.__openviewSyncNote = noteLocal;
  if (!first) return;
  const proto = Storage.prototype;
  const set = proto.setItem;
  const remove = proto.removeItem;
  proto.setItem = function (this: Storage, key: string, value: string): void {
    set.call(this, key, value);
    if (this === window.localStorage) w.__openviewSyncNote?.(String(key));
  };
  proto.removeItem = function (this: Storage, key: string): void {
    remove.call(this, key);
    if (this === window.localStorage) w.__openviewSyncNote?.(String(key));
  };
  // Another tab of this browser: its changes are in localStorage already, the stores here read them again; and its
  // bookkeeping (it shares this browser's) is taken over, so this tab does not send or fetch the same twice.
  let batch: string[] = [];
  let batchTimer: number | null = null;
  window.addEventListener('storage', (e) => {
    if (e.storageArea !== window.localStorage || !e.key) return;
    if (e.key === ACCOUNT_KEY) {
      // Signed in with another code over there: this tab must not go on writing the old one's setup.
      if (running && e.newValue !== e.oldValue) window.location.reload();
      return;
    }
    if (e.key === META_KEY) {
      const other = loadMeta();
      if (!other || !meta || other.code !== meta.code || other.epoch !== meta.epoch) return;
      for (const [key, entry] of Object.entries(other.keys)) if (!meta.keys[key] || meta.keys[key][0] < entry[0]) meta.keys[key] = entry;
      if (other.rev > meta.rev) meta.rev = other.rev;
      return;
    }
    if (!running || !syncable(e.key)) return;
    batch.push(e.key);
    if (batchTimer === null) {
      batchTimer = window.setTimeout(() => {
        batchTimer = null;
        const keys = [...new Set(batch)];
        batch = [];
        const now = Date.now();
        for (const key of keys) recentRemote.set(key, { at: now, echoes: recentRemote.get(key)?.echoes ?? 0 });
        emitRemote(keys);
      }, 50);
    }
  });
  const wake = (): void => {
    if (!running) return;
    if (document.visibilityState === 'hidden') {
      if (meta && Object.keys(meta.dirty).length > 0) void flush();
      return;
    }
    if (syncStore.get().status === 'offline') {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = null;
      retryMs = 5000;
      void flush().then(() => pull());
    }
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('pagehide', () => {
    if (!running || !meta) return;
    settleLocal();
    if (Object.keys(meta.dirty).length > 0) void flush();
  });
  // The page's event stream: `hello` names this page (its own changes come back signed with that name) and says
  // the account's revision; `sync` says another browser changed something.
  onStream((es, url) => {
    if (url !== serviceUrl('alerts')) return;
    es.addEventListener('hello', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as { client?: string; rev?: number };
        client = typeof data.client === 'string' ? data.client : null;
        if (!running || !meta) return;
        // The stream is (again) up: what waited goes up, what was missed comes down.
        retryMs = 5000;
        if (Object.keys(meta.dirty).length > 0) void flush();
        if (typeof data.rev === 'number' && data.rev !== meta.rev) void pull();
        else if (syncStore.get().status === 'offline') reflect(Object.keys(meta.dirty).length > 0 ? 'saving' : 'synced');
      } catch {
        /* a broken frame */
      }
    });
    es.addEventListener('sync', (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as { rev?: number; from?: string | null };
        if (!running || !meta) return;
        if (data.from && data.from === client) return;
        if (typeof data.rev === 'number' && data.rev <= meta.rev) return;
        void pull();
      } catch {
        /* a broken frame */
      }
    });
  });
  onAccountLost(lost);
}

// --- the account ----------------------------------------------------------------------------------------------------

type AccountResult<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };

async function accountCall<T>(path: string, body: unknown, withCode = false): Promise<AccountResult<T>> {
  let res: Response;
  try {
    const init: RequestInit = { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) };
    res = withCode ? await boxFetch('alerts', path, init) : await fetch(`${serviceUrl('alerts')}${path}`, init);
  } catch {
    return { ok: false, error: 'The OpenView box does not answer. Check the connection and try again.', code: 'offline' };
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* no JSON */
  }
  if (!res.ok) return { ok: false, error: typeof data?.error === 'string' ? data.error : `The OpenView box answered ${res.status}.`, code: typeof data?.code === 'string' ? data.code : undefined };
  return { ok: true, value: data as T };
}

export const Account = {
  /** A new account: the box draws a free code. */
  create(): Promise<AccountResult<{ code: string; account: AccountInfo }>> {
    return accountCall('/api/account/create', {});
  },
  /** Whether the box knows a code. */
  enter(raw: string): Promise<AccountResult<{ account: AccountInfo }>> {
    const code = parseCode(raw);
    if (!code) return Promise.resolve({ ok: false, error: 'A code is six digits.', code: 'code' });
    return accountCall('/api/account/enter', { code });
  },
  /** The account of the code this browser is signed in with, asked again (its size, the public address). */
  async refresh(): Promise<AccountInfo | null> {
    const out = await accountCall<{ account: AccountInfo }>('/api/account', undefined, true);
    if (out.ok) setState({ account: out.value.account });
    return out.ok ? out.value.account : null;
  },
};

// --- the start ------------------------------------------------------------------------------------------------------

export interface BootUi {
  /** Asks for a code until the box accepts one (entered, or newly made). */
  askCode(options: { message?: string; prefill?: string; replaces?: string | null }): Promise<{ code: string; account: AccountInfo; created: boolean }>;
  /** This browser has a setup of its own and the code is new to it: which of the two stays. */
  askMerge(options: { code: string; accountKeys: number; localKeys: number; created: boolean }): Promise<'upload' | 'load'>;
  /** The box does not answer and this browser has never held this code's setup: resolves when the person wants another try. */
  askRetry(options: { code: string }): Promise<void>;
  /** A line while something takes a moment. */
  progress(text: string | null): void;
}

/** `?code=123456` of the address (the QR of a code), taken out of the address at once. */
function codeFromAddress(): string | null {
  try {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get('code');
    if (raw === null) return null;
    url.searchParams.delete('code');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    return parseCode(raw);
  } catch {
    return null;
  }
}

/** What this browser held is put aside (one copy, in this browser) before another setup replaces it. */
function putAside(keys: string[]): void {
  const data: Record<string, string> = {};
  for (const key of keys) {
    const value = rawGet(key);
    if (value !== null) data[key] = value;
  }
  // When it does not fit beside the rest, the setup is replaced without a copy: the person chose to.
  if (!rawSet(BACKUP_KEY, JSON.stringify({ at: Date.now(), data }))) rawRemove(BACKUP_KEY);
}

/**
 * Before the app: the code, the account's setup into localStorage, the watch on what the app writes from then on.
 * Resolves when the app can be loaded.
 */
export async function boot(ui: BootUi): Promise<void> {
  install();
  let code = accountCode();
  let message: string | undefined;
  let prefill: string | undefined;
  let account: AccountInfo | null = null;
  let created = false;
  try {
    if (sessionStorage.getItem('openview_account_lost')) {
      sessionStorage.removeItem('openview_account_lost');
      message = 'The box no longer knows the code this browser was signed in with. Enter your code again, or make a new one: the setup in this browser is still here.';
    }
  } catch {
    /* no note */
  }
  const named = codeFromAddress();
  let replaces: string | null = null;
  if (named && named !== code) {
    // A link with a code in it on a browser that is signed in with another: the person is asked before anything changes.
    prefill = named;
    replaces = code;
    code = null;
  }
  for (;;) {
    if (!code) {
      const answer = await ui.askCode({ message, prefill, replaces });
      code = answer.code;
      account = answer.account;
      created = answer.created;
      setAccountCode(code);
      message = undefined;
      prefill = undefined;
      replaces = null;
    }
    const held = loadMeta();
    const known = held && held.code === code ? held : null;
    ui.progress('Loading your setup…');
    let data: Pulled;
    try {
      data = await fetchSetup(known ? known.rev : 0, known ? 6000 : 15_000);
    } catch (err) {
      ui.progress(null);
      if (err instanceof Lost) {
        message = (err as { locked?: string }).locked ?? 'This code is not known on the box. Enter your code, or make a new one.';
        setAccountCode(null);
        code = null;
        continue;
      }
      if (known) {
        // The box does not answer: this browser has the setup from last time and works on with it.
        meta = known;
        scanLocal();
        saveMeta();
        running = true;
        reflect('offline');
        scheduleRetry();
        return;
      }
      await ui.askRetry({ code });
      continue;
    }
    if (known && known.epoch === data.epoch) {
      meta = known;
      // What changed here while the page was closed is found first, so that a later change on the box does not overwrite it unseen.
      scanLocal();
      applyChanges(data.changes);
      if (data.rev > meta.rev) meta.rev = data.rev;
    } else {
      const mine = localKeys();
      let choice: 'upload' | 'load' = 'load';
      if (mine.length > 0 && held && held.code !== code && isCopyOf(held)) {
        // Signed in with another code before, and all of it is on the box under that code: this code's setup takes its place.
        mine.forEach(rawRemove);
      } else if (mine.length > 0) {
        ui.progress(null);
        choice = await ui.askMerge({ code, accountKeys: data.changes.filter((c) => !c.d).length, localKeys: mine.length, created });
        ui.progress('Loading your setup…');
        if (choice === 'load') {
          putAside(mine);
          mine.forEach(rawRemove);
        }
      }
      meta = { code, epoch: data.epoch, rev: 0, keys: {}, dirty: {} };
      if (choice === 'upload') {
        // This browser's setup is the one that stays: where the box has the key too, this browser's value goes up as the newer version.
        const now = Date.now();
        for (const c of data.changes) {
          const local = fingerprintOf(c.k);
          if (local === null) continue;
          if (!c.d && local === fingerprint(c.s ?? '')) meta.keys[c.k] = knownKey(c.k, c.v, local, c.s ?? '');
          else {
            meta.keys[c.k] = [c.v, NEVER];
            meta.dirty[c.k] = Math.max(now, c.v + 1);
          }
        }
      }
      applyChanges(data.changes);
      meta.rev = data.rev;
      scanLocal();
    }
    saveMeta();
    running = true;
    const pending = Object.keys(meta.dirty).length;
    setState({ status: pending > 0 ? 'saving' : 'synced', pending, account });
    if (pending > 0) scheduleFlush(0);
    if (!account) void Account.refresh();
    ui.progress(null);
    return;
  }
}

export const Sync = {
  /** Called with the keys another browser (or another tab) changed, after they are in localStorage: stores read them again. */
  onRemote(listener: RemoteListener): () => void {
    remoteListeners.add(listener);
    return () => {
      remoteListeners.delete(listener);
    };
  },
  /**
   * Called before every send, and before the browser lets go of its code: a store that keeps a saved copy of what
   * it shows writes it now if it is behind (the open layout's autosave).
   */
  beforeSend(listener: BeforeSend): () => void {
    beforeSendListeners.add(listener);
    return () => {
      beforeSendListeners.delete(listener);
    };
  },
  /** Sends what waits now; resolves when the box has answered (or not). */
  flush(): Promise<void> {
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    flushTimer = null;
    return flush();
  },
  /** Asks the box for what other browsers changed. */
  pull,
  code: accountCode,
  pending(): number {
    return meta ? Object.keys(meta.dirty).length : 0;
  },
  /** Keys that are not sent when the app removes them all ("Reset saved settings" keeps the sign-in). */
  isLocalOnly(key: string): boolean {
    return !syncable(key);
  },
  /**
   * Signs this browser out of its code and shows the screen that asks for one. The setup stays in the browser: on
   * entering a code it is asked whether to send it up to that code or to load the code's own.
   */
  async switchCode(): Promise<void> {
    // Everything unsent goes up first, the stores' saved copies included: what is written after this is never sent,
    // and a browser that holds one item the box does not is asked, at its next code, which setup stays. (A second
    // round: a saved copy that was held back, see Layouts.changedOutside, can come due while the first is out.)
    // A box that does not answer is waited for 4 s in all: the change then stays in this browser, which is asked.
    const giveUpAt = Date.now() + 4000;
    for (let round = 0; round < 2 && running && meta; round++) {
      settleLocal();
      const left = giveUpAt - Date.now();
      if (Object.keys(meta.dirty).length === 0 || left <= 0) break;
      await Promise.race([Sync.flush(), new Promise((r) => window.setTimeout(r, left))]);
    }
    running = false;
    setAccountCode(null);
    window.location.reload();
  },
  dismissNotice(): void {
    setState({ notice: null });
  },
  /** For the checks: what this browser holds of the box's state. */
  debug(): { running: boolean; code: string | null; rev: number; keys: number; dirty: string[]; client: string | null; status: SyncStatus } {
    return { running, code: accountCode(), rev: meta?.rev ?? 0, keys: meta ? Object.keys(meta.keys).length : 0, dirty: meta ? Object.keys(meta.dirty) : [], client, status: syncStore.get().status };
  },
};
