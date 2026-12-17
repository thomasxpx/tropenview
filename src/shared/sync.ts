/**
 * A person's setup, kept on the box under an account code and followed by every browser that enters that code.
 *
 * The setup is the browser's `openview_*` localStorage keys: layouts, panels and grid, the charts' symbols and
 * intervals, the drawings of every symbol, watchlists, chart settings and colours, templates, indicators, custom
 * intervals, the person's own Alpaca keys and the other preferences. Each key travels on its own with a version;
 * drawing documents require a matching base version, other keys use the newer clock (`accepts`). What is only a copy of something that can be
 * fetched again (caches, request ledgers) or belongs to one browser (its sign-in, its clipboard) stays local.
 *
 * Shared by the page (src/services/sync.ts) and the box service (server/alerts/accounts.ts): both must agree on
 * which keys are a setup, or one side would send what the other refuses.
 */

export const SYNC_PREFIX = 'openview_';
export const DRAWING_PREFIX = 'openview_drawings_v2_';
export const MAX_DRAWINGS = 500;

/** Kept in the browser, by prefix: what can be fetched again. */
export const LOCAL_ONLY_PREFIXES = [
  'openview_cache_v1_', // candles and answers of the exchanges
  'openview_net_v1_', // the request ledger of each host (the network budget)
  'openview_oi_v1_', // open interest series
  'openview_sync_', // the sync's own bookkeeping
];

/** Kept in the browser, by name. */
export const LOCAL_ONLY_KEYS = [
  'openview_hl_universe_v1', // Hyperliquid's list of markets
  'openview_tv_symbols_v1', // TradingView's symbol facts
  'openview_dex_pairs_v1', // on-chain pools looked up
  'openview_account_v1', // the code this browser is signed in with
  'openview_alerts_service_v1', // where this browser finds the box service (set by the checks)
  'openview_markets_service_v1',
  'openview_drawing_clipboard_v1', // a copied drawing: this browser's clipboard
  'openview_layout_pending', // a layout switch on its way across one reload
  'openview_oi_watch_v1', // which coins this browser last asked the box to record
  'openview_alerts_v1', // alerts of the versions before the box service, and their one move to it
  'openview_alerts_migrated_v1',
];

/** Kept on the box encrypted (AES-256-GCM): the person's own API keys. They are sent to that person's browsers only. */
export const SECRET_KEYS = ['openview_alpaca_keys_v1', 'openview_openrouter_api_key'];

export const SYNC_LIMITS = {
  /** A key's name, in characters. */
  keyChars: 160,
  /** One value, in bytes of UTF-8 (a browser gives a page about 5 MB of localStorage in all). */
  valueBytes: 6 * 1024 * 1024,
  /** Everything an account keeps. */
  accountBytes: 20 * 1024 * 1024,
  /** Keys per account (one per symbol drawn on, plus a few dozen). */
  keys: 5000,
  /** The body of one push. */
  pushBytes: 12 * 1024 * 1024,
  /** Changes in one push. */
  pushChanges: 500,
  /** A removed key is remembered this long, so that a browser that was away removes it too. */
  tombstoneMs: 180 * 24 * 3600 * 1000,
} as const;

const KEY_RE = /^openview_[\x21-\x7e]{1,151}$/;

/** Whether a localStorage key is part of the setup that follows the account. */
export function syncable(key: string): boolean {
  if (typeof key !== 'string' || key.length > SYNC_LIMITS.keyChars || !KEY_RE.test(key)) return false;
  if (LOCAL_ONLY_KEYS.includes(key)) return false;
  return !LOCAL_ONLY_PREFIXES.some((p) => key.startsWith(p));
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEYS.includes(key);
}

/** One key as it travels: its version, and either its value (the raw localStorage string) or the fact that it was removed. */
export interface SyncChange {
  k: string;
  /** Drawing writes only: compare with this version, allocating a fresh one on the box.
   * v=0 deliberately fails validation on old servers rather than falling through to clock wins. */
  base?: number;
  v: number;
  /** The value. */
  s?: string;
  /** 1: the key was removed. */
  d?: 1;
}

/** What a browser or the box holds of a key. */
export interface SyncEntry {
  v: number;
  d?: 1;
}

/**
 * The version a change made now gets: the clock, but always above the version it replaces. Two browsers that
 * change a key while apart are settled by their clocks; a browser that has seen a version always writes a newer
 * one, whatever its clock says.
 */
export function nextVersion(known: number, now: number): number {
  return Math.max(Math.floor(now), Math.floor(known) + 1);
}

/** Whether `incoming` replaces `current`: the newer version does. */
export function accepts(current: SyncEntry | null | undefined, incoming: SyncEntry): boolean {
  if (!Number.isFinite(incoming.v) || incoming.v <= 0) return false;
  if (!current) return true;
  return incoming.v > current.v;
}

/** Versions further ahead of the box's clock than this are pulled back to it: a browser's clock set to next year must not win for a year. */
export const MAX_AHEAD_MS = 24 * 3600 * 1000;

export function validChange(raw: unknown): raw is SyncChange {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as SyncChange;
  if (typeof c.k !== 'string' || !syncable(c.k)) return false;
  if (c.base !== undefined) {
    if (!c.k.startsWith(DRAWING_PREFIX) || c.v !== 0 || !Number.isSafeInteger(c.base) || c.base < 0) return false;
  } else if (typeof c.v !== 'number' || !Number.isFinite(c.v) || c.v <= 0 || c.v > 8.64e15) return false;
  if (c.d === 1) return c.s === undefined;
  return typeof c.s === 'string' && c.d === undefined;
}

/**
 * A short fingerprint of a value (cyrb53): the page keeps it per key to tell, without the value, whether what
 * localStorage holds is what was last sent or received. Not for security.
 */
export function fingerprint(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** "123 456": how a code is shown. */
export function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

export const CODE_RE = /^\d{6}$/;

/** A typed code without its spaces and dashes; null when it is not six digits. */
export function parseCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/[\s-]/g, '');
  return CODE_RE.test(digits) ? digits : null;
}
