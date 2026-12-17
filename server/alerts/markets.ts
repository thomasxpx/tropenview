/**
 * The markets side of the service: TradingView's feed for the pages.
 *
 *   GET  /api/tv/bars?symbol=TVC:US10Y&interval=1h&limit=1000[&before=<ms>][&session=extended]
 *   GET  /api/tv/symbol?symbol=TVC:US10Y         the symbol's facts (name, exchange, session, delay...)
 *   GET  /api/tv/search?text=SPX[&type=index][&exchange=TVC]
 *   POST /api/tv/watch   { client, series: [{ symbol, interval, session }], quotes: [symbol] }
 *   GET  /api/tv/status                          the connection, the open series, the counters
 *   GET  /api/recessions                         NBER recession periods (FRED USRECD)
 *
 * Live bars and quotes travel on the page's one event stream (/api/events): the stream says `hello` with a client
 * id, the page posts what it shows under that id (the whole set each time), and gets `tvbar` and `tvquote` events
 * for it until the stream closes. No page ever talks to TradingView.
 */
import { appBarTime, isTvSymbolId, TV_INTERVALS, tvResolution, type TvBar, type TvSymbolInfo } from '../../src/shared/tvfeed.ts';
import type { Fallback } from './fallback.ts';
import type { Fred } from './fred.ts';
import { RateLimiter } from './limits.ts';
import { TV_BOX, type TvFeed } from './tvfeed.ts';
import { TvError, type TvSeries, type TvSessionType } from './tvfeedModel.ts';
import { SearchBusyError, type TvSearch } from './tvsearch.ts';

export interface MarketsOptions {
  feed: TvFeed;
  search: TvSearch;
  fred: Fred;
  fallback: Fallback;
  log: (line: string) => void;
  /** Sends one event to one page's stream; false when that stream is gone. */
  sendTo: (client: string, event: string, data: unknown) => boolean;
}

export interface MarketsAnswer {
  status: number;
  body: unknown;
}

interface ClientState {
  /** Feed key (`symbol|resolution|session`) to the key the page knows the series by (`symbol|interval|session`). */
  series: Map<string, string>;
  quotes: Set<string>;
  /** The account the page belongs to. */
  who: string;
}

const MAX_SERIES_PER_CLIENT = 24;
const MAX_QUOTES_PER_CLIENT = 120;
/** One account's pages together follow at most this many quotes. */
const MAX_QUOTES_PER_ACCOUNT = 200;
/** Requests for older bars one account may have sent on to TradingView a minute. */
const PAGES_PER_MINUTE = 20;
const FALLBACK_POLL_MS = 60_000;

/** The quote fields a page gets (the rest of TradingView's answer stays on the box). */
const QUOTE_OUT = [
  'lp', 'ch', 'chp', 'lp_time', 'current_session', 'update_mode', 'description', 'exchange', 'listed_exchange', 'short_name', 'type', 'typespecs',
  'pricescale', 'minmov', 'logoid', 'base-currency-logoid', 'currency-logoid', 'source-logoid', 'currency_code', 'timezone', 'format', 'prev_close_price',
  'open_price', 'high_price', 'low_price', 'volume', 'rtc', 'rtc_time', 'rch', 'rchp', 'ntc', 'ntc_time', 'nch', 'nchp', 'country_code',
];

function pickQuote(q: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of QUOTE_OUT) if (q[key] !== undefined) out[key] = q[key];
  // A volume of 1e100 is the feed's "none".
  if (typeof out.volume === 'number' && out.volume > 1e50) delete out.volume;
  return out;
}

export class Markets {
  private options: MarketsOptions;
  private clients = new Map<string, ClientState>();
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackSent = new Map<string, number>();
  private pages = new RateLimiter(PAGES_PER_MINUTE, 60_000);

  constructor(options: MarketsOptions) {
    this.options = options;
    options.feed.onBars((series, bars) => this.onBars(series, bars));
    options.feed.onQuote((symbol, quote, changed) => this.onQuote(symbol, quote, changed));
  }

  /** A page's stream closed: what it showed is released (the series stay open a while for its reload). */
  clientClosed(client: string): void {
    if (!this.clients.delete(client)) return;
    this.options.feed.retain(`page:${client}`, []);
    this.options.feed.setQuotes(`page:${client}`, []);
    this.updateFallbackPoll();
  }

  status() {
    return { feed: this.options.feed.status(), search: this.options.search.status(), fallback: this.options.fallback.status(), fred: { requests: this.options.fred.requests }, pages: this.clients.size };
  }

  private toApp(series: TvSeries, bar: TvBar): TvBar {
    return [appBarTime(bar[0], series.resolution, series.info?.timezone ?? 'Etc/UTC'), bar[1], bar[2], bar[3], bar[4], bar[5]];
  }

  private onBars(series: TvSeries, bars: TvBar[]): void {
    for (const [client, state] of this.clients) {
      const key = state.series.get(series.key);
      if (!key) continue;
      for (const bar of bars) {
        this.options.sendTo(client, 'tvbar', { k: key, b: this.toApp(series, bar), ct: series.closeTime ? series.closeTime * 1000 : null });
      }
    }
  }

  private onQuote(symbol: string, quote: Record<string, any>, changed: Record<string, any>): void {
    const body = pickQuote(changed);
    if (Object.keys(body).length === 0 && quote.__status === 'ok') return;
    for (const [client, state] of this.clients) {
      if (!state.quotes.has(symbol)) continue;
      this.options.sendTo(client, 'tvquote', { s: symbol, q: body, ok: quote.__status === 'ok' });
    }
  }

  /** `who` is the account that asks (the LAN's pages without a code count as one): TradingView's limits are per account. */
  async handle(method: string, path: string, query: URLSearchParams, payload: unknown, who: string = TV_BOX): Promise<MarketsAnswer | null> {
    try {
      if (method === 'GET' && path === '/api/tv/status') return { status: 200, body: this.status() };
      if (method === 'GET' && path === '/api/tv/bars') return await this.bars(query, who);
      if (method === 'GET' && path === '/api/tv/symbol') return await this.symbol(query);
      if (method === 'GET' && path === '/api/tv/search') return await this.search(query, who);
      if (method === 'POST' && path === '/api/tv/watch') return this.watch(payload, who);
      if (method === 'GET' && path === '/api/recessions') return { status: 200, body: await this.options.fred.recessions() };
    } catch (err) {
      if (err instanceof TvError) return { status: err.status, body: { error: err.message, code: err.code } };
      if (err instanceof SearchBusyError) return { status: 429, body: { error: err.message, code: 'busy' } };
      const message = err instanceof Error ? err.message : String(err);
      this.options.log(`markets: ${method} ${path} failed: ${message}`);
      return { status: 502, body: { error: message } };
    }
    return null;
  }

  private seriesParams(query: URLSearchParams): { symbol: string; interval: string; resolution: string; session: TvSessionType } {
    const symbol = (query.get('symbol') ?? '').trim();
    const interval = (query.get('interval') ?? '').trim();
    if (!isTvSymbolId(symbol)) throw new TvError(400, 'invalid_symbol', 'Not a TradingView symbol id (EXCHANGE:NAME).');
    const resolution = TV_INTERVALS.includes(interval) ? tvResolution(interval) : null;
    if (!resolution) throw new TvError(400, 'no_data', `TradingView's feed has no ${interval || '?'} bars without a paid plan.`);
    return { symbol, interval, resolution, session: query.get('session') === 'extended' ? 'extended' : 'regular' };
  }

  private async bars(query: URLSearchParams, who: string): Promise<MarketsAnswer> {
    const { symbol, interval, resolution, session } = this.seriesParams(query);
    const limit = Math.max(1, Math.min(5000, Math.round(Number(query.get('limit')) || 1000)));
    const beforeRaw = query.get('before');
    const before = beforeRaw !== null && beforeRaw !== '' && isFinite(Number(beforeRaw)) ? Number(beforeRaw) : null;
    const { feed, fallback } = this.options;
    let series: TvSeries | null = null;
    let failure: unknown = null;
    try {
      series = await feed.ensure(symbol, resolution, session, Math.max(300, limit), who);
    } catch (err) {
      if (err instanceof TvError && (err.code === 'invalid_symbol' || err.code === 'no_data' || err.code === 'limit')) throw err;
      failure = err;
    }
    // The feed is away: Yahoo or FRED for the symbols they cover, else what the disk holds.
    if ((!series || !series.live) && session === 'regular' && fallback.covers(symbol, resolution)) {
      try {
        const fb = await fallback.bars(symbol, resolution);
        const tz = fb.info.timezone;
        const mapped = fb.bars.map((b) => [appBarTime(b[0], resolution, tz), b[1], b[2], b[3], b[4], b[5]] as TvBar);
        const end = before === null ? mapped.length : firstAtOrAfter(mapped, before);
        const start = Math.max(0, end - limit);
        return { status: 200, body: { symbol, interval, session, bars: mapped.slice(start, end), hasMore: start > 0, info: fb.info, live: false, closeTime: null, source: fb.source } };
      } catch (err) {
        this.options.log(`markets: fallback for ${symbol} ${interval} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!series) throw failure ?? new TvError(503, 'unavailable', "TradingView's feed is not reachable.");
    const tz = series.info?.timezone ?? 'Etc/UTC';
    const endOf = (s: TvSeries): number => {
      if (before === null) return s.bars.length;
      let i = s.bars.length;
      while (i > 0 && appBarTime(s.bars[i - 1][0], resolution, tz) >= before) i--;
      return i;
    };
    let end = endOf(series);
    // Older bars are one more request to TradingView: an account has so many a minute, then it gets what there is.
    if (end < limit && !series.complete && series.live && this.pages.take(who).ok) {
      try {
        await feed.more(series, limit - end + 10);
      } catch (err) {
        this.options.log(`markets: older bars of ${symbol} ${interval} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      end = endOf(series);
    }
    const start = Math.max(0, end - limit);
    const bars = series.bars.slice(start, end).map((b) => this.toApp(series as TvSeries, b));
    return {
      status: 200,
      body: {
        symbol, interval, session, bars,
        hasMore: start > 0 || (!series.complete && series.live),
        info: series.info ?? feed.info(symbol),
        live: series.live,
        closeTime: series.closeTime ? series.closeTime * 1000 : null,
        source: 'tradingview',
      },
    };
  }

  /** A symbol's facts: from a series or a quote already there, else from a quote asked for now (kept two minutes). */
  private async symbol(query: URLSearchParams): Promise<MarketsAnswer> {
    const symbol = (query.get('symbol') ?? '').trim();
    if (!isTvSymbolId(symbol)) throw new TvError(400, 'invalid_symbol', 'Not a TradingView symbol id (EXCHANGE:NAME).');
    const { feed, fallback } = this.options;
    let info: TvSymbolInfo | null = feed.info(symbol);
    if (!info && feed.enabled()) {
      const owner = `info:${symbol}`;
      feed.setQuotes(owner, [symbol]);
      const until = Date.now() + 6000;
      while (Date.now() < until && !feed.quote(symbol)) await new Promise((resolve) => setTimeout(resolve, 150));
      setTimeout(() => feed.setQuotes(owner, []), 5000).unref?.();
      const quote = feed.quote(symbol);
      if (quote?.__status === 'error') throw new TvError(404, 'invalid_symbol', `TradingView does not know ${symbol}.`);
      info = feed.info(symbol);
    }
    if (!info && fallback.covers(symbol, '1D')) info = (await fallback.bars(symbol, '1D')).info;
    if (!info) throw new TvError(503, 'unavailable', "TradingView's feed is not reachable.");
    return { status: 200, body: { info, quote: pickQuote(feed.quote(symbol) ?? {}) } };
  }

  private async search(query: URLSearchParams, who: string): Promise<MarketsAnswer> {
    // Without a text TradingView answers with its own default list for the type (the popular indices, bonds...).
    const text = (query.get('text') ?? '').trim();
    const rows = await this.options.search.search(text, query.get('type') ?? '', query.get('exchange') ?? '', who);
    return { status: 200, body: { rows } };
  }

  private watch(payload: unknown, who: string): MarketsAnswer {
    const body = (payload ?? {}) as { client?: unknown; series?: unknown; quotes?: unknown };
    const client = typeof body.client === 'string' ? body.client : '';
    if (!client || !this.options.sendTo(client, 'tvwatch', { ok: true })) return { status: 409, body: { error: 'No such stream: open /api/events first and use its client id.' } };
    const state: ClientState = { series: new Map(), quotes: new Set(), who };
    // What the account's other pages follow already leaves this one the rest of the account's quotes.
    const others = new Set<string>();
    for (const [id, c] of this.clients) if (id !== client && c.who === who) for (const q of c.quotes) others.add(q);
    const list: Array<{ symbol: string; resolution: string; session: TvSessionType }> = [];
    for (const raw of Array.isArray(body.series) ? body.series.slice(0, MAX_SERIES_PER_CLIENT) : []) {
      const symbol = String(raw?.symbol ?? '');
      const interval = String(raw?.interval ?? '');
      const session: TvSessionType = raw?.session === 'extended' ? 'extended' : 'regular';
      const resolution = TV_INTERVALS.includes(interval) ? tvResolution(interval) : null;
      if (!isTvSymbolId(symbol) || !resolution) continue;
      state.series.set(`${symbol}|${resolution}|${session}`, `${symbol}|${interval}|${session}`);
      list.push({ symbol, resolution, session });
    }
    for (const raw of Array.isArray(body.quotes) ? body.quotes.slice(0, MAX_QUOTES_PER_CLIENT) : []) {
      const symbol = String(raw ?? '');
      if (!isTvSymbolId(symbol)) continue;
      if (!others.has(symbol) && others.size + state.quotes.size >= MAX_QUOTES_PER_ACCOUNT) continue;
      state.quotes.add(symbol);
    }
    const before = this.clients.get(client);
    this.clients.set(client, state);
    const { feed } = this.options;
    const dropped = feed.retain(`page:${client}`, list, who);
    feed.setQuotes(`page:${client}`, [...state.quotes]);
    // What is known already goes out at once: a symbol added to a watchlist shows its price without waiting for a tick.
    for (const symbol of state.quotes) {
      if (before?.quotes.has(symbol)) continue;
      const quote = feed.quote(symbol);
      if (quote) this.options.sendTo(client, 'tvquote', { s: symbol, q: pickQuote(quote), ok: quote.__status !== 'error', snapshot: true });
    }
    this.updateFallbackPoll();
    return { status: 200, body: { ok: true, series: list.length - dropped, dropped, quotes: state.quotes.size, connected: feed.connected() } };
  }

  /** While the feed is away, the series the pages show that the fallback covers are refreshed once a minute. */
  private updateFallbackPoll(): void {
    const needed = this.clients.size > 0;
    if (needed && this.fallbackTimer === null) {
      this.fallbackTimer = setInterval(() => void this.fallbackRound(), FALLBACK_POLL_MS);
      this.fallbackTimer.unref?.();
    } else if (!needed && this.fallbackTimer !== null) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private async fallbackRound(): Promise<void> {
    const { feed, fallback } = this.options;
    if (feed.connected()) return;
    const wanted = new Map<string, { symbol: string; resolution: string; keys: Array<[string, string]> }>();
    for (const [client, state] of this.clients) {
      for (const [feedKey, appKey] of state.series) {
        const [symbol, resolution, session] = feedKey.split('|');
        if (session !== 'regular' || !fallback.covers(symbol, resolution)) continue;
        const id = `${symbol}|${resolution}`;
        const entry = wanted.get(id) ?? { symbol, resolution, keys: [] };
        entry.keys.push([client, appKey]);
        wanted.set(id, entry);
      }
    }
    for (const [id, entry] of wanted) {
      try {
        const fb = await fallback.bars(entry.symbol, entry.resolution);
        const last = fb.bars[fb.bars.length - 1];
        if (!last) continue;
        const stamp = last[0] * 1e6 + Math.round(last[4] * 1000);
        if (this.fallbackSent.get(id) === stamp) continue;
        this.fallbackSent.set(id, stamp);
        const bar: TvBar = [appBarTime(last[0], entry.resolution, fb.info.timezone), last[1], last[2], last[3], last[4], last[5]];
        for (const [client, appKey] of entry.keys) this.options.sendTo(client, 'tvbar', { k: appKey, b: bar, ct: null });
      } catch {
        /* the next round tries again */
      }
    }
  }

  close(): void {
    if (this.fallbackTimer !== null) clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
  }
}

/** Index of the first bar at or after `time` (bars sorted by time). */
function firstAtOrAfter(bars: TvBar[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid][0] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
