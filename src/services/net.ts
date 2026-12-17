/**
 * Network budget: every REST call to a market-data host goes through `netFetch`.
 *
 * The home IP is shared (this app in several tabs, the ui-check runs, other readers of the same APIs), and an
 * exchange that sees too many requests blocks the IP for everyone. So each host has
 *   - one queue: a request at a time with a minimum gap,
 *   - a budget per rolling minute set well under the host's published limit (weight for Binance and Hyperliquid,
 *     requests for the others). A request that would go over waits for the window; it is never dropped or retried
 *     (one marked `background` is refused at once instead, with NetBusyError, and its caller comes back later),
 *   - a pause: on 429 / 418 (403 on Bybit) the host is closed app-wide until Retry-After (or a default that doubles on
 *     every further refusal). Requests made meanwhile fail at once without touching the network, with one toast.
 *   - the same for a host that cannot be reached (a refusal without CORS headers looks like that to a page): three
 *     failures in a row close it for 30 s, doubling up to 10 minutes while it stays unreachable.
 * Nothing here retries. A chart whose load failed that way asks again by itself, once, when `netRetryDelay` says so.
 *
 * The ledger lives in localStorage, so a reload and the other tabs of this browser spend from the same budget.
 * Live prices never come through here: they ride on WebSockets.
 */

export type NetHost = 'binance' | 'binancef' | 'hyperliquid' | 'bybit' | 'okx' | 'geckoterminal' | 'dexscreener' | 'alpaca';

interface NetBudget {
  label: string;
  /** Budget per rolling minute, in the host's unit (request weight for Binance and Hyperliquid, requests elsewhere). */
  perMinute: number;
  /** The host's own published limit per minute, for the record. */
  published: number;
  unit: 'weight' | 'requests';
  /** Minimum time between two requests. */
  gapMs: number;
  /** Statuses that mean \"slow down\": the host is paused. */
  pauseOn: number[];
}

const NET_BUDGETS: Record<NetHost, NetBudget> = {
  binance: { label: 'Binance', perMinute: 600, published: 6000, unit: 'weight', gapMs: 60, pauseOn: [429, 418] },
  // fapi.binance.com, read for open interest only (the liquidation heatmap): its `futures/data` statistics allow
  // 1000 requests per 5 minutes and IP; a chart needs two, then one per hour.
  binancef: { label: 'Binance Futures', perMinute: 40, published: 200, unit: 'requests', gapMs: 250, pauseOn: [429, 418] },
  hyperliquid: { label: 'Hyperliquid', perMinute: 300, published: 1200, unit: 'weight', gapMs: 250, pauseOn: [429] },
  bybit: { label: 'Bybit', perMinute: 120, published: 600 * 12, unit: 'requests', gapMs: 100, pauseOn: [429, 403] },
  okx: { label: 'OKX', perMinute: 120, published: 600, unit: 'requests', gapMs: 100, pauseOn: [429] },
  geckoterminal: { label: 'GeckoTerminal', perMinute: 20, published: 30, unit: 'requests', gapMs: 1200, pauseOn: [429] },
  dexscreener: { label: 'DexScreener', perMinute: 120, published: 300, unit: 'requests', gapMs: 250, pauseOn: [429] },
  alpaca: { label: 'Alpaca', perMinute: 100, published: 200, unit: 'requests', gapMs: 150, pauseOn: [429] },
};

/** The minute, with a margin: a request counts for 63 s here, so whoever counts real minutes (ui-check, the host) never sees more than the budget. */
const WINDOW_MS = 63_000;
const LEDGER_KEY = 'openview_net_v1_';

interface Ledger {
  /** [time, weight] of every request of the last minute. */
  spent: Array<[number, number]>;
  pausedUntil: number;
  /** Refusals in a row: each one doubles the default pause. */
  strikes: number;
  /** When the last refusal came. */
  struckAt: number;
  /** The pause is for a host that could not be reached, not for a refusal: the message says which. */
  unreachable?: boolean;
}

const memory = new Map<NetHost, Ledger>();

function emptyLedger(): Ledger {
  return { spent: [], pausedUntil: 0, strikes: 0, struckAt: 0 };
}

function readLedger(host: NetHost): Ledger {
  const mem = memory.get(host) ?? emptyLedger();
  let stored: Ledger | null = null;
  try {
    const raw = localStorage.getItem(LEDGER_KEY + host);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.spent)) stored = parsed as Ledger;
    }
  } catch {
    /* private mode or a broken entry: the memory copy still counts */
  }
  const now = Date.now();
  const seen = new Set<number>();
  const spent: Array<[number, number]> = [];
  for (const entry of [...(stored?.spent ?? []), ...mem.spent]) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [t, w] = entry;
    if (!(now - t < WINDOW_MS) || t > now + 5000 || seen.has(t)) continue;
    seen.add(t);
    spent.push([t, w]);
  }
  spent.sort((a, b) => a[0] - b[0]);
  const struck = (stored?.struckAt ?? 0) > mem.struckAt ? stored! : mem;
  const paused = (stored?.pausedUntil ?? 0) > mem.pausedUntil ? stored! : mem;
  const ledger: Ledger = {
    spent,
    pausedUntil: paused.pausedUntil || 0,
    strikes: struck.strikes || 0,
    struckAt: struck.struckAt || 0,
    unreachable: paused.unreachable === true,
  };
  memory.set(host, ledger);
  return ledger;
}

function writeLedger(host: NetHost, ledger: Ledger): void {
  memory.set(host, ledger);
  try {
    localStorage.setItem(LEDGER_KEY + host, JSON.stringify(ledger));
  } catch {
    /* the memory copy still counts */
  }
}

function used(ledger: Ledger): number {
  let sum = 0;
  for (const [, w] of ledger.spent) sum += w;
  return sum;
}

/** Where pauses and long waits are announced (main.tsx points it at the toast). */
export const netEvents: { notify: (message: string, kind: 'info' | 'error') => void } = {
  notify: (message) => console.warn(message),
};

/** The host is closed: no request left. `until` is when it opens again. */
class NetPausedError extends Error {
  host: NetHost;
  until: number;
  constructor(host: NetHost, until: number, unreachable = false) {
    super(
      unreachable
        ? `${NET_BUDGETS[host].label} could not be reached. Trying again in ${formatWait(until - Date.now())}.`
        : `${NET_BUDGETS[host].label} asked for fewer requests. Its data is paused for ${formatWait(until - Date.now())}.`
    );
    this.name = 'NetPausedError';
    this.host = host;
    this.until = until;
  }
}

/** A background request found the host's minute spent: nothing was sent. `until` is when there is room again. */
export class NetBusyError extends Error {
  host: NetHost;
  until: number;
  constructor(host: NetHost, until: number) {
    super(`${NET_BUDGETS[host].label}: this minute's request budget is used.`);
    this.name = 'NetBusyError';
    this.host = host;
    this.until = until;
  }
}

/** The request left and got no answer the page may read: the network is down, or the host refused without CORS headers. */
class NetUnreachableError extends Error {
  host: NetHost;
  constructor(host: NetHost) {
    super(`${NET_BUDGETS[host].label} could not be reached. Check the network connection.`);
    this.name = 'NetUnreachableError';
    this.host = host;
  }
}

/**
 * When a load that failed may be asked again by itself, in ms, or null for an error that waiting does not cure.
 * A closed host: when it opens (a refusal then doubles the pause, so this backs off by itself). A host that could
 * not be reached: after 5 s, then every 15 s; the third failure in a row closes the host.
 */
export function netRetryDelay(err: unknown, attempt: number): number | null {
  if (err instanceof NetPausedError) return Math.max(1000, err.until - Date.now()) + 300 + Math.round(Math.random() * 500);
  if (err instanceof NetUnreachableError) return attempt === 0 ? 5000 : 15000;
  return null;
}

function formatWait(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.ceil(s / 60);
  if (m < 90) return `${m} min`;
  return `${Math.ceil(m / 60)} h`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const queues = new Map<NetHost, Promise<unknown>>();
const lastRequestAt = new Map<NetHost, number>();
const lastWaitToast = new Map<NetHost, number>();
const pauseToasted = new Map<NetHost, number>();
const failures = new Map<NetHost, { count: number; at: number }>();
/** Times in a row the host was closed as unreachable, without an answer in between. */
const closedInARow = new Map<NetHost, number>();
const waiting = new Map<NetHost, number>();

/**
 * Takes `weight` from the host's minute, waiting for the window when it is spent (a background request does not
 * wait: it gets NetBusyError). Returns the entry's time (its id).
 */
async function acquire(host: NetHost, weight: number, background: boolean): Promise<number> {
  const budget = NET_BUDGETS[host];
  const w = Math.max(1, Math.min(weight, budget.perMinute));
  for (;;) {
    const now = Date.now();
    const ledger = readLedger(host);
    if (ledger.pausedUntil > now) throw new NetPausedError(host, ledger.pausedUntil, ledger.unreachable);
    const sum = used(ledger);
    if (sum + w <= budget.perMinute) {
      let t = now;
      while (ledger.spent.some((e) => e[0] === t)) t++;
      ledger.spent.push([t, w]);
      writeLedger(host, ledger);
      waiting.delete(host);
      return t;
    }
    // Over the minute's budget: wait until enough of the oldest requests have left the window.
    let over = sum + w - budget.perMinute;
    let freeAt = now + 1000;
    for (const [t, x] of ledger.spent) {
      over -= x;
      freeAt = t + WINDOW_MS;
      if (over <= 0) break;
    }
    if (background) throw new NetBusyError(host, freeAt);
    const wait = Math.max(100, freeAt - now + 30);
    waiting.set(host, freeAt);
    if (wait > 4000 && now - (lastWaitToast.get(host) ?? 0) > WINDOW_MS) {
      lastWaitToast.set(host, now);
      netEvents.notify(
        `${budget.label}: this minute's request budget is used (${budget.perMinute} ${budget.unit === 'weight' ? 'weight' : 'requests'}). Loading continues in ${formatWait(wait)}.`,
        'info'
      );
    }
    // Another tab may spend or free budget meanwhile: look again at least every 5 s.
    await sleep(Math.min(wait, 5000));
  }
}

function retryAfterMs(response: Response): number | null {
  let raw: string | null = null;
  try {
    raw = response.headers.get('retry-after');
  } catch {
    raw = null;
  }
  if (!raw) return null;
  const seconds = Number(raw);
  if (isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(raw);
  return isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

/** Closes the host until `Retry-After`, or for a default that doubles with every refusal in a row. */
function pause(host: NetHost, status: number, response: Response | null): number {
  const now = Date.now();
  const ledger = readLedger(host);
  // Refusals more than half an hour apart are separate incidents.
  const strikes = now - ledger.struckAt < 30 * 60_000 ? ledger.strikes : 0;
  const asked = response ? retryAfterMs(response) : null;
  // 418 is Binance's IP ban (2 minutes to 3 days), 403 is Bybit's 10 minute ban: without a readable Retry-After
  // (CORS hides the header on most hosts) stay away for long enough.
  const base = status === 418 || status === 403 ? 10 * 60_000 : 60_000;
  const cap = status === 418 || status === 403 ? 6 * 60 * 60_000 : 30 * 60_000;
  const fallback = Math.min(cap, base * 2 ** strikes);
  const ms = asked !== null ? Math.max(asked, 5000) : fallback;
  ledger.pausedUntil = Math.max(ledger.pausedUntil, now + ms);
  ledger.unreachable = false;
  ledger.strikes = strikes + 1;
  ledger.struckAt = now;
  writeLedger(host, ledger);
  if ((pauseToasted.get(host) ?? 0) < now) {
    pauseToasted.set(host, ledger.pausedUntil);
    netEvents.notify(
      `${NET_BUDGETS[host].label} answered ${status} (too many requests). Its data is paused for ${formatWait(ledger.pausedUntil - now)}; live prices keep coming over the socket.`,
      'error'
    );
  }
  return ledger.pausedUntil;
}

interface NetOptions {
  /** Weight charged before the request leaves (1 by default). */
  weight?: number;
  /**
   * A request nobody waits for (the numbers of a side panel): when the host's minute has no room left it fails at
   * once with NetBusyError instead of waiting, and announces nothing, so it never holds up a chart's load.
   */
  background?: boolean;
}

interface NetResponse {
  response: Response;
  /** Replaces the weight charged for this request once the true cost is known (rows returned, for example). */
  settle: (weight: number) => void;
}

/**
 * The one way out to a market-data REST host: queued per host, spaced, counted against the host's minute and
 * refused while the host is paused. Throws NetPausedError without touching the network during a pause.
 */
export function netRequest(host: NetHost, url: string, init?: RequestInit, opts: NetOptions = {}): Promise<NetResponse> {
  const budget = NET_BUDGETS[host];
  const run = async (): Promise<NetResponse> => {
    const gap = (lastRequestAt.get(host) ?? 0) + budget.gapMs - Date.now();
    if (gap > 0) await sleep(gap);
    const id = await acquire(host, opts.weight ?? 1, opts.background === true);
    lastRequestAt.set(host, Date.now());
    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      // An aborted request is the caller's own doing.
      if (err instanceof Error && err.name === 'AbortError') throw err;
      // A refusal without CORS headers looks like a network error. Three in a row close the host for 30 s, and for
      // twice as long each time it stays that way (10 minutes at most), so nothing can hammer a host that is down
      // or blocking us.
      const now = Date.now();
      const f = failures.get(host);
      const count = f && now - f.at < 30_000 ? f.count + 1 : 1;
      failures.set(host, { count, at: now });
      if (count >= 3) {
        const closures = closedInARow.get(host) ?? 0;
        const ms = Math.min(10 * 60_000, 30_000 * 2 ** closures);
        closedInARow.set(host, closures + 1);
        const ledger = readLedger(host);
        if (now + ms > ledger.pausedUntil) {
          ledger.pausedUntil = now + ms;
          ledger.unreachable = true;
        }
        writeLedger(host, ledger);
        failures.delete(host);
        console.warn(`${budget.label} is not reachable: no requests for ${formatWait(ms)}.`);
      }
      throw new NetUnreachableError(host);
    }
    failures.delete(host);
    closedInARow.delete(host);
    if (budget.pauseOn.includes(response.status)) {
      throw new NetPausedError(host, pause(host, response.status, response));
    }
    const settle = (weight: number) => {
      const ledger = readLedger(host);
      const entry = ledger.spent.find((e) => e[0] === id);
      if (!entry) return;
      entry[1] = Math.max(1, Math.min(Math.round(weight), budget.perMinute));
      writeLedger(host, ledger);
    };
    return { response, settle };
  };
  const result = (queues.get(host) ?? Promise.resolve()).then(run, run);
  queues.set(host, result.catch(() => undefined));
  return result;
}

export async function netFetch(host: NetHost, url: string, init?: RequestInit, opts: NetOptions = {}): Promise<Response> {
  return (await netRequest(host, url, init, opts)).response;
}

/** GET (or POST) JSON; a status outside 2xx throws \"<Host> returned <status>\". */
export async function netJson<T>(
  host: NetHost,
  url: string,
  init?: RequestInit,
  opts: NetOptions & { weightOf?: (data: T) => number } = {}
): Promise<T> {
  const { response, settle } = await netRequest(host, url, init, opts);
  if (!response.ok) throw new Error(`${NET_BUDGETS[host].label} returned ${response.status}`);
  const data = (await response.json()) as T;
  if (opts.weightOf) settle(opts.weightOf(data));
  return data;
}

/** What each host has spent in the last minute (test hook and the Sources view). */
export function netStatus(): Record<string, { used: number; budget: number; unit: string; pausedUntil: number; waitingUntil: number }> {
  const out: Record<string, { used: number; budget: number; unit: string; pausedUntil: number; waitingUntil: number }> = {};
  (Object.keys(NET_BUDGETS) as NetHost[]).forEach((host) => {
    const ledger = readLedger(host);
    out[host] = {
      used: used(ledger),
      budget: NET_BUDGETS[host].perMinute,
      unit: NET_BUDGETS[host].unit,
      pausedUntil: ledger.pausedUntil > Date.now() ? ledger.pausedUntil : 0,
      waitingUntil: waiting.get(host) ?? 0,
    };
  });
  return out;
}

/** Test hook: pause a host as a 429 would (ui-check asserts that no request leaves during the pause). */
export function netTestPause(host: NetHost, status = 429): number {
  return pause(host, status, null);
}

export function netTestResume(host: NetHost): void {
  const ledger = readLedger(host);
  ledger.pausedUntil = 0;
  ledger.unreachable = false;
  ledger.strikes = 0;
  ledger.struckAt = 0;
  pauseToasted.delete(host);
  closedInARow.delete(host);
  writeLedger(host, ledger);
}

// ---------------------------------------------------------------------------
// Static metadata: memory + localStorage with a TTL
// ---------------------------------------------------------------------------

const CACHE_KEY = 'openview_cache_v1_';
const cacheMemo = new Map<string, { at: number; data: unknown }>();
const cacheFlights = new Map<string, Promise<unknown>>();

function readCache<T>(key: string): { at: number; data: T } | null {
  const mem = cacheMemo.get(key);
  if (mem) return mem as { at: number; data: T };
  try {
    const raw = localStorage.getItem(CACHE_KEY + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.at !== 'number' || parsed.data === undefined || parsed.data === null) return null;
    cacheMemo.set(key, parsed);
    return parsed as { at: number; data: T };
  } catch {
    return null;
  }
}

/**
 * Universes, instrument lists and other data that changes rarely: asked for at most once per `ttlMs` (10 minutes
 * or more), kept in memory and in localStorage so a reload costs nothing. A failed refresh serves the old copy.
 */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = readCache<T>(key);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.data);
  const flying = cacheFlights.get(key);
  if (flying) return flying as Promise<T>;
  const flight = load()
    .then((data) => {
      const entry = { at: Date.now(), data };
      cacheMemo.set(key, entry);
      try {
        localStorage.setItem(CACHE_KEY + key, JSON.stringify(entry));
      } catch {
        /* too big for the quota: memory only */
      }
      return data;
    })
    .catch((err) => {
      if (hit) return hit.data;
      throw err;
    })
    .finally(() => {
      cacheFlights.delete(key);
    });
  cacheFlights.set(key, flight);
  return flight;
}

/** The cached copy whatever its age (no request). */
export function peekCached<T>(key: string): T | null {
  return readCache<T>(key)?.data ?? null;
}
