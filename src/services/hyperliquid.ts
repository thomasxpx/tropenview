import type { KLineBar } from './binance';
import { decimalsOf } from '../lib/format';
import { intervalMs } from '../lib/intervals';
import { readJson, writeJson } from '../lib/store';
import { cached, netJson, peekCached } from './net';

/**
 * Hyperliquid perps: REST `info` requests and one shared WebSocket.
 *
 * The home IP also runs other Hyperliquid readers, so this client keeps the
 * request weight low: REST calls go through a serial queue, metadata is cached
 * (memory + localStorage), snapshots are never refreshed faster than every
 * 5 s, and all live data rides on a single socket.
 */

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const WS_URL = 'wss://api.hyperliquid.xyz/ws';

export const HL_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w', '1M'];

/** Hyperliquid keeps roughly this many candles per interval. */
export const HL_MAX_CANDLES = 5000;

interface HlDex {
  /** '' for the main dex, otherwise the builder dex name ("xyz"). */
  name: string;
  fullName: string;
}

interface HlAsset {
  /** API coin name: "BTC", "kPEPE", "xyz:AAPL". */
  coin: string;
  dex: string;
  /** Coin without the dex prefix. */
  name: string;
  szDecimals: number;
  maxLeverage: number;
  /** Category from perpCategories ("stocks", "commodities"...), "crypto" on the main dex. */
  category: string;
}

export interface HlAssetCtx {
  coin: string;
  markPx: number;
  markPxStr: string;
  midPx: number | null;
  oraclePx: number;
  prevDayPx: number;
  /** 24h notional volume in USD. */
  dayNtlVlm: number;
  /** Hourly funding rate (0.0000125 = 0.00125% per hour). */
  funding: number;
  /** Open interest in coins. */
  openInterest: number;
}

interface HlUniverse {
  dexes: HlDex[];
  assets: HlAsset[];
}

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

/** Request weight of an `info` call (Hyperliquid's rate limit docs): 2 for the light ones, 20 for the rest, and a
 * candle snapshot costs one more per 60 candles returned. */
const LIGHT_INFO = new Set(['allMids', 'l2Book', 'clearinghouseState', 'orderStatus', 'spotClearinghouseState', 'exchangeStatus']);

function hlWeight(body: Record<string, unknown>): number {
  const type = String(body.type);
  if (LIGHT_INFO.has(type)) return 2;
  if (type === 'candleSnapshot') {
    const req = body.req as { interval: string; startTime: number; endTime: number };
    const asked = Math.ceil((req.endTime - req.startTime) / intervalMs(req.interval));
    return 20 + Math.ceil(Math.max(0, Math.min(asked, HL_MAX_CANDLES)) / 60);
  }
  return 20;
}

/** Every Hyperliquid REST call: one at a time, 250 ms apart, inside the minute's weight budget (services/net.ts). */
function hlPost<T>(body: Record<string, unknown>): Promise<T> {
  return netJson<T>(
    'hyperliquid',
    INFO_URL,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    {
      weight: hlWeight(body),
      weightOf: body.type === 'candleSnapshot' ? (data) => 20 + Math.ceil((Array.isArray(data) ? data.length : 0) / 60) : undefined,
    }
  );
}

function num(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return isFinite(n) ? n : fallback;
}

function parseCtx(coin: string, raw: any): HlAssetCtx {
  const mid = raw?.midPx === null || raw?.midPx === undefined ? null : num(raw.midPx, NaN);
  return {
    coin,
    markPx: num(raw?.markPx),
    markPxStr: String(raw?.markPx ?? ''),
    midPx: mid !== null && isFinite(mid) ? mid : null,
    oraclePx: num(raw?.oraclePx),
    prevDayPx: num(raw?.prevDayPx),
    dayNtlVlm: num(raw?.dayNtlVlm),
    funding: num(raw?.funding),
    openInterest: num(raw?.openInterest),
  };
}

function normalizeCategory(raw: string | undefined, dex: string): string {
  const c = (raw || '').toLowerCase();
  if (c === 'stock' || c === 'stocks') return 'stocks';
  if (c === 'preipo') return 'preipo';
  if (c === 'commodities' || c === 'commodity') return 'commodities';
  if (c === 'indices' || c === 'index') return 'indices';
  if (c === 'fx' || c === 'forex') return 'fx';
  if (c === 'rates') return 'rates';
  if (c === 'crypto') return 'crypto';
  return dex === '' ? 'crypto' : 'other';
}

const UNIVERSE_KEY = 'openview_hl_universe_v1';
const UNIVERSE_TTL_MS = 6 * 60 * 60 * 1000;

let universeMemo: { at: number; data: HlUniverse } | null = null;
let universeInFlight: Promise<HlUniverse> | null = null;

async function fetchUniverse(): Promise<HlUniverse> {
  let dexes: HlDex[] = [{ name: '', fullName: 'Hyperliquid' }];
  let metas: any[] = [];
  const categories = new Map<string, string>();

  try {
    const rawDexes = await hlPost<any[]>({ type: 'perpDexs' });
    if (Array.isArray(rawDexes)) {
      dexes = rawDexes.map((d, i) =>
        d && typeof d.name === 'string'
          ? { name: d.name, fullName: String(d.fullName || d.name) }
          : { name: i === 0 ? '' : `dex${i}`, fullName: 'Hyperliquid' }
      );
    }
    const allMetas = await hlPost<any[]>({ type: 'allPerpMetas' });
    if (Array.isArray(allMetas)) metas = allMetas;
  } catch (err) {
    console.warn('Hyperliquid builder dex list unavailable, using the main dex only', err);
  }

  if (metas.length === 0) {
    const meta = await hlPost<any>({ type: 'meta' });
    metas = [meta];
    dexes = [{ name: '', fullName: 'Hyperliquid' }];
  }

  try {
    const rawCategories = await hlPost<Array<[string, string]>>({ type: 'perpCategories' });
    if (Array.isArray(rawCategories)) {
      rawCategories.forEach((pair) => {
        if (Array.isArray(pair) && pair.length >= 2) categories.set(pair[0], pair[1]);
      });
    }
  } catch {
    /* categories are optional */
  }

  const assets: HlAsset[] = [];
  metas.forEach((meta, index) => {
    const dex = dexes[index]?.name ?? '';
    const universe: any[] = Array.isArray(meta?.universe) ? meta.universe : [];
    universe.forEach((u) => {
      if (!u || u.isDelisted || typeof u.name !== 'string') return;
      const coin: string = u.name;
      const colon = coin.indexOf(':');
      assets.push({
        coin,
        dex,
        name: colon >= 0 ? coin.slice(colon + 1) : coin,
        szDecimals: num(u.szDecimals),
        maxLeverage: num(u.maxLeverage),
        category: normalizeCategory(categories.get(coin), dex),
      });
    });
  });

  // Keep only dexes that list at least one live market (main dex first).
  const liveDexes = dexes.filter((d, i) => i === 0 || assets.some((a) => a.dex === d.name));
  return { dexes: liveDexes, assets };
}

/** All live perps on the main dex and on HIP-3 builder dexes. Cached for 6 hours. */
export function getHlUniverse(): Promise<HlUniverse> {
  if (universeMemo && Date.now() - universeMemo.at < UNIVERSE_TTL_MS) {
    return Promise.resolve(universeMemo.data);
  }
  if (!universeMemo) {
    const stored = readJson<{ at: number; data: HlUniverse } | null>(UNIVERSE_KEY, null);
    if (stored && stored.data && Array.isArray(stored.data.assets) && stored.data.assets.length > 0) {
      universeMemo = stored;
      if (Date.now() - stored.at < UNIVERSE_TTL_MS) return Promise.resolve(stored.data);
    }
  }
  if (universeInFlight) return universeInFlight;
  universeInFlight = fetchUniverse()
    .then((data) => {
      universeMemo = { at: Date.now(), data };
      writeJson(UNIVERSE_KEY, universeMemo);
      return data;
    })
    .catch((err) => {
      // Serve a stale copy rather than nothing.
      if (universeMemo) return universeMemo.data;
      throw err;
    })
    .finally(() => {
      universeInFlight = null;
    });
  return universeInFlight;
}

/** Universe already in memory (no request). */
export function peekHlUniverse(): HlUniverse | null {
  // After a reload the copy kept in localStorage serves the names and categories at once.
  if (!universeMemo && !storedUniverseChecked) {
    storedUniverseChecked = true;
    const stored = readJson<{ at: number; data: HlUniverse } | null>(UNIVERSE_KEY, null);
    if (stored && stored.data && Array.isArray(stored.data.assets) && stored.data.assets.length > 0) universeMemo = stored;
  }
  return universeMemo?.data ?? null;
}

let storedUniverseChecked = false;

interface SnapshotEntry {
  at: number;
  data: Map<string, HlAssetCtx>;
  inFlight: Promise<Map<string, HlAssetCtx>> | null;
}

const snapshots = new Map<string, SnapshotEntry>();
const SNAPSHOT_MIN_AGE_MS = 5000;

/**
 * Mark price, funding, open interest and 24h stats for every market of one
 * dex. Never refreshed more often than once per 5 seconds.
 */
export function getHlSnapshot(dex = '', maxAgeMs = SNAPSHOT_MIN_AGE_MS): Promise<Map<string, HlAssetCtx>> {
  const age = Math.max(maxAgeMs, SNAPSHOT_MIN_AGE_MS);
  let entry = snapshots.get(dex);
  if (entry && entry.data.size > 0 && Date.now() - entry.at < age) return Promise.resolve(entry.data);
  if (entry?.inFlight) return entry.inFlight;
  if (!entry) {
    entry = { at: 0, data: new Map(), inFlight: null };
    snapshots.set(dex, entry);
  }
  const current = entry;
  const body: Record<string, unknown> = dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' };
  current.inFlight = hlPost<any[]>(body)
    .then((raw) => {
      const universe: any[] = raw?.[0]?.universe ?? [];
      const ctxs: any[] = raw?.[1] ?? [];
      const map = new Map<string, HlAssetCtx>();
      universe.forEach((u, i) => {
        if (!u || u.isDelisted || !ctxs[i]) return;
        map.set(u.name, parseCtx(u.name, ctxs[i]));
      });
      current.data = map;
      current.at = Date.now();
      return map;
    })
    .finally(() => {
      current.inFlight = null;
    });
  return current.inFlight;
}

/** When the kept snapshot of a dex was taken (0: none yet). */
export function hlSnapshotTime(dex = ''): number {
  return snapshots.get(dex)?.at ?? 0;
}

// ---------------------------------------------------------------------------
// Spot
// ---------------------------------------------------------------------------

interface HlSpotPair {
  /** The API's coin id: "@107" (HYPE/USDC); only PURR/USDC goes by its name. Candles, mids and the socket use it. */
  coin: string;
  /** Hyperliquid's token names: "HYPE", "UBTC", "USDT0". */
  base: string;
  quote: string;
  /** The base token's full name ("Unit Bitcoin"), '' when it has none. */
  fullName: string;
  /** 24h notional volume in the quote currency. */
  dayNtlVlm: number;
  markPx: number;
  prevDayPx: number;
}

type SpotRow = [string, string, string, string, number, number, number];

const toSpotPairs = (rows: SpotRow[]): HlSpotPair[] =>
  rows.map(([coin, base, quote, fullName, dayNtlVlm, markPx, prevDayPx]) => ({ coin, base, quote, fullName, dayNtlVlm, markPx, prevDayPx }));

/**
 * Every spot pair with its 24h volume and mark price: one `spotMetaAndAssetCtxs` (weight 20) at most every
 * 10 minutes, kept in localStorage. A token can trade against USDC, USDT0, USDH and USDE: each pair is listed.
 */
export function getHlSpotUniverse(): Promise<HlSpotPair[]> {
  return cached<SpotRow[]>('hl-spot', 10 * 60 * 1000, async () => {
    const raw = await hlPost<any[]>({ type: 'spotMetaAndAssetCtxs' });
    const meta = raw?.[0];
    const tokens = new Map<number, any>((meta?.tokens ?? []).map((t: any) => [t.index, t]));
    const ctxs = new Map<string, any>((raw?.[1] ?? []).map((c: any) => [c.coin, c]));
    const rows: SpotRow[] = [];
    for (const pair of meta?.universe ?? []) {
      const base = tokens.get(pair.tokens?.[0]);
      const quote = tokens.get(pair.tokens?.[1]);
      if (!base || !quote || typeof pair.name !== 'string') continue;
      const ctx = ctxs.get(pair.name);
      rows.push([pair.name, String(base.name), String(quote.name), String(base.fullName || ''), Math.round(num(ctx?.dayNtlVlm)), num(ctx?.markPx), num(ctx?.prevDayPx)]);
    }
    return rows;
  }).then(toSpotPairs);
}

/** The spot pairs already in memory or localStorage (no request). */
export function peekHlSpotUniverse(): HlSpotPair[] | null {
  if (spotMemo && spotMemo.rows === peekCached<SpotRow[]>('hl-spot')) return spotMemo.pairs;
  const rows = peekCached<SpotRow[]>('hl-spot');
  if (!rows) return null;
  spotMemo = { rows, pairs: toSpotPairs(rows) };
  return spotMemo.pairs;
}

let spotMemo: { rows: SpotRow[]; pairs: HlSpotPair[] } | null = null;

function parseCandle(c: any): KLineBar {
  return {
    timestamp: num(c.t),
    open: num(c.o),
    high: num(c.h),
    low: num(c.l),
    close: num(c.c),
    volume: num(c.v),
    closeTime: num(c.T),
  };
}

function candlePrecision(c: any): number {
  return Math.max(decimalsOf(c.o), decimalsOf(c.h), decimalsOf(c.l), decimalsOf(c.c));
}

interface HlCandlePage {
  bars: KLineBar[];
  precision: number;
  /** False once Hyperliquid has no older candles for this request. */
  hasMore: boolean;
}

/** Candles ending at `endTime` (default now), newest `limit` bars, oldest first. */
export async function fetchHlCandles(
  coin: string,
  interval: string,
  opts: { endTime?: number; limit?: number } = {}
): Promise<HlCandlePage> {
  const ms = intervalMs(interval);
  const limit = Math.max(1, Math.min(opts.limit ?? 1000, HL_MAX_CANDLES));
  const endTime = opts.endTime ?? Date.now();

  // 1000 monthly bars reach back before 1970: Hyperliquid answers a negative startTime with 422.
  const request = (startTime: number) =>
    hlPost<any[]>({ type: 'candleSnapshot', req: { coin, interval, startTime: Math.max(0, Math.floor(startTime)), endTime } });

  let raw = await request(endTime - limit * ms);
  if ((!Array.isArray(raw) || raw.length === 0) && opts.endTime) {
    // An empty window can be a quiet stretch (stock perps at the weekend): look further back once.
    raw = await request(endTime - limit * ms * 4);
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { bars: [], precision: 0, hasMore: false };
  }

  let precision = 0;
  const seen = new Set<number>();
  const bars: KLineBar[] = [];
  for (const c of raw) {
    const bar = parseCandle(c);
    if (!bar.timestamp || seen.has(bar.timestamp)) continue;
    seen.add(bar.timestamp);
    bars.push(bar);
    const p = candlePrecision(c);
    if (p > precision) precision = p;
  }
  bars.sort((a, b) => a.timestamp - b.timestamp);
  // A window that already starts at 1970 has nothing older to page in.
  return { bars, precision, hasMore: bars.length > 0 && endTime - limit * ms > 0 };
}

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------

type HlHandler = (data: any) => void;

interface HlSubscription {
  subscription: Record<string, unknown>;
  handlers: Set<HlHandler>;
}

function routeKey(sub: Record<string, unknown>): string {
  switch (sub.type) {
    case 'candle':
      return `candle:${sub.coin}:${sub.interval}`;
    case 'activeAssetCtx':
      return `activeAssetCtx:${sub.coin}`;
    case 'allMids':
      return `allMids:${sub.dex ?? ''}`;
    default:
      return JSON.stringify(sub);
  }
}

/**
 * Single Hyperliquid socket for every subscription. Sends a ping every 30 s
 * (Hyperliquid drops idle sockets), reconnects with backoff and resubscribes.
 */
class HyperliquidStream {
  private ws: WebSocket | null = null;
  private subs = new Map<string, HlSubscription>();
  private active = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryMs = 1000;
  private lastMessageAt = 0;
  private statusListeners = new Set<(connected: boolean) => void>();

  subscribe(subscription: Record<string, unknown>, handler: HlHandler): () => void {
    const key = routeKey(subscription);
    let entry = this.subs.get(key);
    if (!entry) {
      entry = { subscription, handlers: new Set() };
      this.subs.set(key, entry);
    }
    entry.handlers.add(handler);
    this.scheduleFlush();
    return () => {
      const current = this.subs.get(key);
      if (!current) return;
      current.handlers.delete(handler);
      if (current.handlers.size === 0) this.subs.delete(key);
      this.scheduleFlush();
    };
  }

  isConnected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  onStatus(listener: (connected: boolean) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private notifyStatus(): void {
    const connected = this.isConnected();
    this.statusListeners.forEach((l) => l(connected));
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 80);
  }

  private send(payload: unknown): void {
    try {
      this.ws?.send(JSON.stringify(payload));
    } catch (err) {
      console.warn('Hyperliquid stream send failed', err);
    }
  }

  private flush(): void {
    if (this.subs.size === 0) {
      this.close();
      return;
    }
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
      if (this.reconnectTimer === null) this.connect();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    for (const [key, entry] of this.subs) {
      if (!this.active.has(key)) {
        this.send({ method: 'subscribe', subscription: entry.subscription });
        this.active.add(key);
      }
    }
    for (const key of [...this.active]) {
      if (!this.subs.has(key)) {
        const sub = this.subscriptionFromKey(key);
        if (sub) this.send({ method: 'unsubscribe', subscription: sub });
        this.active.delete(key);
      }
    }
  }

  private subscriptionFromKey(key: string): Record<string, unknown> | null {
    if (key.startsWith('candle:')) {
      const rest = key.slice('candle:'.length);
      const cut = rest.lastIndexOf(':');
      return { type: 'candle', coin: rest.slice(0, cut), interval: rest.slice(cut + 1) };
    }
    if (key.startsWith('activeAssetCtx:')) {
      return { type: 'activeAssetCtx', coin: key.slice('activeAssetCtx:'.length) };
    }
    if (key.startsWith('allMids:')) {
      const dex = key.slice('allMids:'.length);
      return dex ? { type: 'allMids', dex } : { type: 'allMids' };
    }
    try {
      return JSON.parse(key);
    } catch {
      return null;
    }
  }

  private connect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch (err) {
      console.warn('Hyperliquid stream connect failed', err);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.active.clear();

    ws.onopen = () => {
      this.retryMs = 1000;
      this.lastMessageAt = Date.now();
      this.startPing();
      this.flush();
      this.notifyStatus();
    };
    ws.onmessage = (event) => {
      this.lastMessageAt = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(event.data as string);
      } catch {
        return;
      }
      const data = msg?.data;
      let key: string | null = null;
      switch (msg?.channel) {
        case 'candle':
          if (data) key = `candle:${data.s}:${data.i}`;
          break;
        case 'activeAssetCtx':
        // A spot pair answers the same subscription on its own channel.
        case 'activeSpotAssetCtx':
          if (data) key = `activeAssetCtx:${data.coin}`;
          break;
        case 'allMids':
          key = `allMids:${data?.dex ?? ''}`;
          break;
        case 'error':
          console.warn('Hyperliquid stream error:', data);
          break;
        default:
          break;
      }
      if (key) {
        const entry = this.subs.get(key);
        if (entry) entry.handlers.forEach((h) => h(data));
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.active.clear();
      this.stopPing();
      this.notifyStatus();
      if (this.subs.size > 0) this.scheduleReconnect();
    };
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // No message (not even a pong) for 75 s: the socket is dead, reconnect.
      if (Date.now() - this.lastMessageAt > 75000) {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        return;
      }
      this.send({ method: 'ping' });
    }, 30000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.subs.size > 0) this.connect();
    }, wait);
  }

  private close(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    this.active.clear();
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }
}

export const hyperliquidStream = new HyperliquidStream();

/** Live candle for one coin and interval. */
export function subscribeHlCandle(coin: string, interval: string, onBar: (bar: KLineBar) => void): () => void {
  return hyperliquidStream.subscribe({ type: 'candle', coin, interval }, (data) => {
    if (!data || data.s !== coin) return;
    const bar = parseCandle(data);
    if (bar.timestamp > 0 && isFinite(bar.close)) onBar(bar);
  });
}

/** Live mark price, funding, open interest and 24h stats for one coin. */
export function subscribeHlAssetCtx(coin: string, onCtx: (ctx: HlAssetCtx) => void): () => void {
  return hyperliquidStream.subscribe({ type: 'activeAssetCtx', coin }, (data) => {
    if (!data || data.coin !== coin || !data.ctx) return;
    onCtx(parseCtx(coin, data.ctx));
  });
}
