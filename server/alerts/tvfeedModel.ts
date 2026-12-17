/** TradingView's feed (tvfeed.ts), its vocabulary: the socket as the feed sees it, a series and its state, the feed's options, and what a resolved symbol says. */
import { delaySeconds, type TvBar, type TvSymbolInfo } from '../../src/shared/tvfeed.ts';

/** What the service needs of a WebSocket (Node's own, or a stand-in in the tests). */
export interface TvSocket {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type TvSocketFactory = (url: string) => TvSocket;

export class TvError extends Error {
  status: number;
  code: 'invalid_symbol' | 'no_data' | 'unavailable' | 'timeout' | 'busy' | 'limit';
  constructor(status: number, code: TvError['code'], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type TvSessionType = 'regular' | 'extended';

export interface TvSeries {
  key: string;
  symbol: string;
  resolution: string;
  session: TvSessionType;
  /** Sorted by time, seconds. */
  bars: TvBar[];
  info: TvSymbolInfo | null;
  /** Nothing older to get: the series' first bar is reached ("end") or the plan's depth is ("limit"). */
  complete: 'end' | 'limit' | null;
  /** Close time of the last bar, seconds (the feed's `lbs.bar_close_time`). */
  closeTime: number | null;
  /** Open on the socket and loaded: the bars follow the market. */
  live: boolean;
  lastUsed: number;
}

export interface Waiter {
  resolve: (series: SeriesState) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SeriesState extends TvSeries {
  cs: string | null;
  open: boolean;
  loaded: boolean;
  /** The oldest bar this socket's series holds (older ones in `bars` are from the disk). */
  sessionOldest: number | null;
  wantCount: number;
  waiters: Waiter[];
  /** The request for older bars that is out. */
  paging: { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> } | null;
  pageChain: Promise<void>;
  refs: Set<string>;
  /** The accounts that use it, and when last: what each account's cap counts. Emptied when the series closes. */
  users: Map<string, number>;
  /** Waiting its turn to be opened (the limit on new series a minute): takes it out of the queue. */
  cancelQueue: (() => void) | null;
  error: TvError | null;
  errorAt: number;
  dirty: boolean;
  savedAt: number;
  /** The first answer of a series opened over a cache has not been checked against it yet. */
  checkCache: boolean;
  loadTimer: ReturnType<typeof setTimeout> | null;
}

export interface TvFeedOptions {
  /** The feed's address; null or "off" leaves the feed off (nothing ever connects). */
  url?: string | null;
  /** Where bars and symbol names are kept; null keeps nothing. */
  cacheDir: string | null;
  log: (line: string) => void;
  socketFactory?: TvSocketFactory;
  now?: () => number;
  maxSeries?: number;
  /** How long a series nobody shows stays open, ms. */
  lingerMs?: number;
  random?: () => number;
  /** New series opened a minute, for the whole box whoever asks; what comes beyond waits its turn. */
  openPerMinute?: number;
  /** How many may be opened at once after a quiet minute (the same number, unless a test says otherwise). */
  openBurst?: number;
  /** Series one account has open at once. */
  maxPerAccount?: number;
}

export function nodeSocket(url: string): TvSocket {
  // Node's WebSocket (undici) takes the handshake's headers in an options object: TradingView refuses a socket
  // without its own Origin.
  const Ctor = (globalThis as unknown as { WebSocket: new (url: string, options?: unknown) => TvSocket }).WebSocket;
  return new Ctor(url, { headers: { Origin: 'https://www.tradingview.com' } });
}

/** `symbol_resolved` (and a quote's fields, which carry the logo) as the app's symbol facts. */
export function symbolInfoOf(symbol: string, resolved: Record<string, any> | null, quote: Record<string, any> | null, updateMode?: string): TvSymbolInfo {
  const r = resolved ?? {};
  const q = quote ?? {};
  let subsessions = r.subsessions ?? q.subsessions;
  if (typeof subsessions === 'string') {
    try {
      subsessions = JSON.parse(subsessions);
    } catch {
      subsessions = undefined;
    }
  }
  const mode = updateMode ?? q.update_mode ?? r.update_mode;
  return {
    symbol,
    name: String(r.name ?? q.short_name ?? symbol.slice(symbol.indexOf(':') + 1)),
    description: String(r.description ?? q.description ?? ''),
    exchange: String(r.exchange ?? q.exchange ?? symbol.slice(0, Math.max(0, symbol.indexOf(':')))),
    listedExchange: String(r.listed_exchange ?? q.listed_exchange ?? '') || undefined,
    sourceId: r.source_id ?? r.source2?.id ?? q.source2?.id,
    sourceLogoid: q['source-logoid'] ?? r['source-logoid'],
    type: String(r.type ?? q.type ?? ''),
    typespecs: Array.isArray(r.typespecs ?? q.typespecs) ? (r.typespecs ?? q.typespecs) : undefined,
    pricescale: Number(r.pricescale ?? q.pricescale) || 100,
    minmov: Number(r.minmov ?? q.minmov) || 1,
    timezone: String(r.timezone ?? q.timezone ?? 'Etc/UTC'),
    session: r.session,
    sessionDisplay: r.session_display ?? r.session,
    subsessions: Array.isArray(subsessions)
      ? subsessions.filter((s: any) => s && !s.private).map((s: any) => ({ id: String(s.id), description: String(s.description ?? ''), session: String(s['session-display'] ?? s.session ?? '') }))
      : undefined,
    privateSessions: Array.isArray(subsessions)
      ? subsessions.filter((s: any) => s && s.private).map((s: any) => ({ id: String(s.id), session: String(s['session-display'] ?? s.session ?? '') }))
      : undefined,
    hasExtendedHours: r.has_extended_hours === true,
    hasIntraday: r.has_intraday !== false,
    plots: r.visible_plots_set,
    format: r.format ?? r.formatter ?? q.format,
    currency: r.currency_code ?? q.currency_code,
    unit: r.value_unit_id ?? q.value_unit_id,
    logoid: q.logoid ?? r.logoid,
    currencyLogoid: q['currency-logoid'],
    baseCurrencyLogoid: q['base-currency-logoid'],
    country: r.country ?? q.country_code,
    delay: delaySeconds(mode, r.delay),
    updateMode: typeof mode === 'string' ? mode : undefined,
  } as TvSymbolInfo;
}
