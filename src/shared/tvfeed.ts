/**
 * TradingView's own data feed, the parts shared by the box service (which holds the one connection) and the app
 * (which reads the service): symbol ids, intervals, the wire frames, bar merging, sessions.
 *
 * The protocol was read from TradingView's chart bundle (module "chart-api", methods `chartCreateSession`,
 * `resolveSymbol`, `createSeries`, `requestMoreData`, `quoteAddSymbols`...) and measured from the box
 * (ref/tv/code/tv-feed.md). Erasable TypeScript without browser or Node globals: the service runs it as it is.
 */

// ---------------------------------------------------------------------------
// Symbol ids
// ---------------------------------------------------------------------------

/**
 * Prefixes that are OpenView's own sources (the exchanges themselves): everything else of the form `EXCHANGE:NAME`
 * is TradingView's symbol and comes from its feed (`TVC:US10Y`, `CBOE:VIX`, `SP:SPX`, `NASDAQ:AAPL`, `ECONOMICS:USINTR`).
 */
export const OWN_PREFIXES = ['HL', 'HYPERLIQUID', 'BYBIT', 'OKX', 'DEX', 'ALPACA', 'BINANCE'];

const TV_ID = /^([A-Z][A-Z0-9_]*):([A-Za-z0-9][A-Za-z0-9._!&*\-/]*)$/;

/** Whether `id` is a TradingView symbol (`EXCHANGE:NAME` on an exchange OpenView does not read itself). */
export function isTvSymbolId(id: string): boolean {
  const m = TV_ID.exec(id);
  return !!m && !OWN_PREFIXES.includes(m[1]);
}

/** `TVC:US10Y` → { exchange: 'TVC', name: 'US10Y' }. */
export function splitTvSymbol(id: string): { exchange: string; name: string } {
  const cut = id.indexOf(':');
  return cut < 0 ? { exchange: '', name: id } : { exchange: id.slice(0, cut), name: id.slice(cut + 1) };
}

// ---------------------------------------------------------------------------
// Intervals
// ---------------------------------------------------------------------------

/**
 * The intervals an account without a paid plan gets from the feed (TradingView's interval menu without the
 * seconds, ticks and custom ones): asked for anything else the server answers `series_error`.
 */
export const TV_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M'];

/** OpenView's interval ("15m", "4h", "1d") as the feed names it ("15", "240", "1D"); null when it is none. */
export function tvResolution(interval: string): string | null {
  const m = /^(\d{1,4})([smhdwM])$/.exec(interval);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!(n > 0)) return null;
  switch (m[2]) {
    case 's':
      return `${n}S`;
    case 'm':
      return String(n);
    case 'h':
      return String(n * 60);
    case 'd':
      return `${n}D`;
    case 'w':
      return `${n}W`;
    default:
      return `${n}M`;
  }
}

/** Seconds one bar of a feed resolution spans (a month counts 30 days: only used to size requests). */
export function resolutionSeconds(resolution: string): number {
  const m = /^(\d+)([SDWM]?)$/.exec(resolution);
  if (!m) return 60;
  const n = parseInt(m[1], 10);
  switch (m[2]) {
    case 'S':
      return n;
    case 'D':
      return n * 86_400;
    case 'W':
      return n * 7 * 86_400;
    case 'M':
      return n * 30 * 86_400;
    default:
      return n * 60;
  }
}

export function isDailyResolution(resolution: string): boolean {
  return /[DWM]$/.test(resolution);
}

// ---------------------------------------------------------------------------
// Wire frames: `~m~<length>~m~<payload>`, several per message; a payload `~h~<n>` is a heartbeat to send back.
// ---------------------------------------------------------------------------

export function encodeFrame(payload: string): string {
  return `~m~${payload.length}~m~${payload}`;
}

export function encodeMessage(method: string, params: unknown[]): string {
  return encodeFrame(JSON.stringify({ m: method, p: params }));
}

/** The payloads of one socket message. A frame whose length does not fit ends the reading (the rest is dropped). */
export function decodeFrames(data: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (at < data.length) {
    if (!data.startsWith('~m~', at)) break;
    const lenEnd = data.indexOf('~m~', at + 3);
    if (lenEnd < 0) break;
    const len = Number(data.slice(at + 3, lenEnd));
    if (!Number.isInteger(len) || len < 0) break;
    const start = lenEnd + 3;
    if (start + len > data.length) break;
    out.push(data.slice(start, start + len));
    at = start + len;
  }
  return out;
}

export function isHeartbeat(payload: string): boolean {
  return payload.startsWith('~h~');
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

/** One bar as the service keeps and serves it: [open time, open, high, low, close, volume]. Seconds on the wire and in the cache, milliseconds towards the app. */
export type TvBar = [number, number, number, number, number, number];

/** A series point of the feed (`v` = [time, open, high, low, close, volume]; economic and yield series have no volume) as a bar, or null. */
export function barOfPoint(v: unknown): TvBar | null {
  if (!Array.isArray(v) || v.length < 5) return null;
  const [t, o, h, l, c] = v as number[];
  if (![t, o, h, l, c].every((x) => typeof x === 'number' && isFinite(x))) return null;
  const vol = typeof v[5] === 'number' && isFinite(v[5] as number) ? (v[5] as number) : 0;
  return [t, o, h, l, c, vol];
}

/**
 * `incoming` (sorted by time) merged into `bars` (sorted by time): a bar of a time already there replaces it (the
 * forming bar's update, an overlap of two pages), the rest is put in order. Returns the same array when it could
 * append or prepend in place.
 */
export function mergeBars(bars: TvBar[], incoming: TvBar[]): TvBar[] {
  if (incoming.length === 0) return bars;
  if (bars.length === 0) {
    bars.push(...incoming);
    return bars;
  }
  const first = incoming[0][0];
  const last = incoming[incoming.length - 1][0];
  const end = bars[bars.length - 1][0];
  if (first > end) {
    bars.push(...incoming);
    return bars;
  }
  if (first === end) {
    bars[bars.length - 1] = incoming[0];
    for (let i = 1; i < incoming.length; i++) bars.push(incoming[i]);
    return bars;
  }
  if (last < bars[0][0]) return incoming.concat(bars);
  const byTime = new Map<number, TvBar>();
  for (const b of bars) byTime.set(b[0], b);
  for (const b of incoming) byTime.set(b[0], b);
  return [...byTime.values()].sort((a, b) => a[0] - b[0]);
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/**
 * Midnight UTC of the trading day a daily (weekly, monthly) bar belongs to, in ms. The feed stamps such a bar with
 * the open of its session in UTC: 13:30 for a New York stock, 23:00 or 00:00 of the evening before for a yield
 * that trades from 19:00 New York. Twelve hours later the exchange's calendar shows the trading day in both cases.
 */
export function tradingDayMs(timeSec: number, timezone: string): number {
  let format = dayFormats.get(timezone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Etc/UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Etc/UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    dayFormats.set(timezone, format);
  }
  const parts: Record<string, number> = {};
  for (const p of format.formatToParts(new Date((timeSec + 12 * 3600) * 1000))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/**
 * The time the app shows a bar at, in ms: an intraday bar keeps its open, a daily bar sits at midnight UTC of its
 * trading day, a weekly one on that week's Monday, a monthly one on the 1st (the grid of the exchanges' own bars).
 */
export function appBarTime(timeSec: number, resolution: string, timezone: string): number {
  if (!isDailyResolution(resolution)) return timeSec * 1000;
  const day = tradingDayMs(timeSec, timezone);
  if (resolution.endsWith('W')) {
    const dow = new Date(day).getUTCDay();
    return day - ((dow + 6) % 7) * 86_400_000;
  }
  if (resolution.endsWith('M')) {
    const d = new Date(day);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  return day;
}

// ---------------------------------------------------------------------------
// Data mode and market status
// ---------------------------------------------------------------------------

/**
 * Seconds a symbol's data lags, from the feed's `update_mode` ("streaming", "delayed_streaming_900", "endofday")
 * and the `delay` of `symbol_resolved`; 0 for real-time. TradingView's own reading of it is
 * `/(delayed_streaming)_(\d+)/` (module 32560).
 */
export function delaySeconds(updateMode: unknown, delay?: unknown): number {
  if (typeof updateMode === 'string') {
    const m = /delayed_streaming_(\d+)/.exec(updateMode);
    if (m) return parseInt(m[1], 10);
  }
  return typeof delay === 'number' && delay > 0 ? delay : 0;
}

/** TradingView's data modes of a symbol (module 79972): the letter of the badge is D for both delayed modes, E for end of day. */
export type TvDataMode = 'streaming' | 'delayed_streaming' | 'delayed' | 'endofday' | 'snapshot';

export function dataMode(updateMode: unknown): TvDataMode {
  const mode = typeof updateMode === 'string' ? updateMode : '';
  if (mode.startsWith('delayed_streaming')) return 'delayed_streaming';
  if (mode === 'delayed') return 'delayed';
  if (mode === 'endofday') return 'endofday';
  if (mode === 'snapshot') return 'snapshot';
  return 'streaming';
}

/** `current_session` of a quote: the market's state now. */
export type TvMarketStatus = 'market' | 'pre_market' | 'post_market' | 'night' | 'out_of_session' | 'holiday';

/** TradingView's MarketStatus: Open "market", Pre, Post, Overnight "night", Close "out_of_session", Holiday. */
export function marketStatus(currentSession: unknown): TvMarketStatus | null {
  return currentSession === 'market' || currentSession === 'pre_market' || currentSession === 'post_market' || currentSession === 'night' || currentSession === 'out_of_session' || currentSession === 'holiday'
    ? currentSession
    : null;
}

/** One stretch of a session: minutes since midnight of the exchange's clock (a start after the end began the evening before), on these week days (1 = Sunday ... 7 = Saturday, TradingView's numbering). */
export interface TvSessionPart {
  start: number;
  end: number;
  days: number[];
}

const hhmm = (s: string): number => parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2, 4), 10);

/**
 * A session string of the feed: "24x7", "0930-1600", "1900-1730", "0400-0930,0930-1600:23456", with `|` or `,`
 * between stretches and the week days after a colon (Monday to Friday when left out).
 */
export function parseTvSession(spec: unknown): TvSessionPart[] {
  if (typeof spec !== 'string' || !spec) return [];
  if (spec === '24x7') return [{ start: 0, end: 1440, days: [1, 2, 3, 4, 5, 6, 7] }];
  const out: TvSessionPart[] = [];
  for (const group of spec.split('|')) {
    const [times, daySpec] = group.split(':');
    const days = daySpec ? [...daySpec].map((d) => parseInt(d, 10)).filter((d) => d >= 1 && d <= 7) : [2, 3, 4, 5, 6];
    for (const stretch of (times ?? '').split(',')) {
      const m = /^(\d{4})-(\d{4})$/.exec(stretch.trim());
      if (!m) continue;
      const start = hhmm(m[1]);
      const end = hhmm(m[2]);
      out.push({ start, end: end === 0 ? 1440 : end, days });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The connection's manners
// ---------------------------------------------------------------------------

/**
 * The wait before connecting again after the socket closed for the `attempt`-th time in a row (0 for the first):
 * 5 s doubling to 5 minutes, plus up to 30 % so that nothing reconnects in step. `refused` (a protocol error, an
 * HTTP refusal of the handshake) starts at a minute.
 */
export function backoffMs(attempt: number, random: number, refused = false): number {
  const base = refused ? 60_000 : 5_000;
  const wait = Math.min(300_000, base * 2 ** Math.max(0, Math.min(attempt, 10)));
  return Math.round(wait * (1 + 0.3 * Math.min(1, Math.max(0, random))));
}

/** The fields of a symbol the service hands to the app (a subset of `symbol_resolved` and of a quote). */
export interface TvSymbolInfo {
  symbol: string;
  name: string;
  description: string;
  /** The exchange as the legend names it (the listing exchange: NASDAQ for a stock priced by Cboe One). */
  exchange: string;
  /** Where it is listed when another venue prices it (NASDAQ for a stock whose bars come from Cboe One). */
  listedExchange?: string;
  /** The exchange's id on TradingView's logo CDN (`source/<id>.svg`). */
  sourceId?: string;
  /** The exchange's logo as the feed names it ("source/SP", "provider/tvc"). */
  sourceLogoid?: string;
  currencyLogoid?: string;
  baseCurrencyLogoid?: string;
  type: string;
  typespecs?: string[];
  /** 100 for two decimals. */
  pricescale: number;
  minmov?: number;
  timezone: string;
  session?: string;
  /** The session as displayed ("0930-1600"), with the week days when they are not Monday to Friday. */
  sessionDisplay?: string;
  subsessions?: Array<{ id: string; description: string; session: string }>;
  /** The stretches of the day the feed keeps out of the session menu: "premarket", "postmarket", "night", with their hours. */
  privateSessions?: Array<{ id: string; session: string }>;
  hasExtendedHours?: boolean;
  hasIntraday?: boolean;
  /** "ohlcv", "ohlc" or "c" (a line of closes: economic data). */
  plots?: string;
  /** "price", "percent", "volume". */
  format?: string;
  currency?: string;
  unit?: string;
  logoid?: string;
  country?: string;
  /** Seconds of delay, 0 for real-time. */
  delay: number;
  updateMode?: string;
}

export function decimalsOfScale(pricescale: number, minmov = 1): number {
  if (!(pricescale > 0)) return 2;
  let decimals = 0;
  let scale = pricescale;
  void minmov;
  while (scale > 1 && decimals < 12) {
    scale /= 10;
    decimals++;
  }
  return decimals;
}
