/**
 * TradingView's symbol search, asked by the box for the pages (it answers 403 to any origin but its own).
 *
 *   https://symbol-search.tradingview.com/symbol_search/v3/?text=<q>&search_type=<type>&exchange=<EX>...
 *
 * Kept polite: an answer is remembered for ten minutes, one request at a time, at least 400 ms apart, at most 30
 * a minute; over that the search answers "busy" and the page shows what it has. A refusal (403, 429) stops the
 * search for five minutes, doubling up to an hour.
 */

export interface TvSearchRow {
  /** TradingView's id: `SP:SPX`, `NASDAQ:AAPL`, `CME_MINI:ES1!`. */
  symbol: string;
  ticker: string;
  description: string;
  /** The exchange as the result row names it ("NASDAQ", "Euronext Paris"). */
  exchange: string;
  type: string;
  typespecs?: string[];
  logoid?: string;
  /** Two logos (a currency pair): base and quote. */
  logoids?: string[];
  sourceLogoid?: string;
  sourceId?: string;
  country?: string;
  currency?: string;
}

export class SearchBusyError extends Error {
  status = 429;
}

export interface TvSearchOptions {
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Searches a minute one account may have sent on to TradingView (the box as a whole sends at most 30). */
  perAccountPerMinute?: number;
}

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TTL_MS = 10 * 60_000;
const GAP_MS = 400;
const PER_MINUTE = 30;
/** One person's share of it: a few people typing at once must not add up to more than one. */
const PER_ACCOUNT_PER_MINUTE = 15;
/** TradingView's `search_type` values, by the tabs of its dialog. */
export const SEARCH_TYPES = new Set(['', 'stocks', 'funds', 'futures', 'forex', 'crypto', 'index', 'bond', 'economic', 'options']);

const strip = (s: unknown): string => String(s ?? '').replace(/<\/?em>/g, '');

/** One row of the search's answer as the app's row; a futures root is listed by its first (continuous) contract. */
export function searchRowOf(raw: any): TvSearchRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const contract = Array.isArray(raw.contracts) && raw.contracts.length > 0 ? raw.contracts[0] : null;
  const ticker = strip(contract?.symbol ?? raw.symbol);
  const exchange = strip(raw.exchange);
  // The id's exchange: the row's `prefix` where it has one ("EURONEXT" for "Euronext Paris"), else the exchange
  // itself when that is an id ("SP", "TVC", "ECONOMICS": the source of an economic series is its publisher, "USFR",
  // which is no part of the id), else the source.
  const prefix = strip(contract?.prefix ?? raw.prefix ?? (/^[A-Z][A-Z0-9_]*$/.test(exchange) ? exchange : raw.source_id ?? exchange));
  if (!ticker || !prefix) return null;
  const pair = raw['base-currency-logoid'] && raw['currency-logoid'] ? [String(raw['base-currency-logoid']), String(raw['currency-logoid'])] : undefined;
  return {
    symbol: `${prefix.toUpperCase().replace(/\s+/g, '_')}:${ticker}`,
    ticker,
    description: strip(raw.description),
    exchange,
    type: String(raw.type ?? ''),
    typespecs: Array.isArray(contract?.typespecs ?? raw.typespecs) ? (contract?.typespecs ?? raw.typespecs) : undefined,
    logoid: raw.logoid ? String(raw.logoid) : pair ? undefined : raw['base-currency-logoid'] ? String(raw['base-currency-logoid']) : undefined,
    logoids: raw.logoid ? undefined : pair,
    sourceLogoid: raw.source_logoid ? String(raw.source_logoid) : undefined,
    sourceId: raw.source_id ? String(raw.source_id) : undefined,
    country: raw.country ? String(raw.country) : undefined,
    currency: raw.currency_code ? String(raw.currency_code) : undefined,
  };
}

export class TvSearch {
  private log: (line: string) => void;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private cache = new Map<string, { at: number; rows: TvSearchRow[] }>();
  private inflight = new Map<string, Promise<TvSearchRow[]>>();
  private chain: Promise<unknown> = Promise.resolve();
  private recent: number[] = [];
  private recentBy = new Map<string, number[]>();
  private perAccount: number;
  private lastAt = 0;
  private pausedUntil = 0;
  private pauseMs = 0;
  requests = 0;

  constructor(options: TvSearchOptions) {
    this.log = options.log;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.perAccount = options.perAccountPerMinute ?? PER_ACCOUNT_PER_MINUTE;
  }

  status() {
    return { requests: this.requests, cached: this.cache.size, pausedUntil: this.pausedUntil > this.now() ? this.pausedUntil : null };
  }

  /** `who` is the account that asks: each has its own share of the minute's searches. */
  search(text: string, type: string, exchange: string, who = 'box'): Promise<TvSearchRow[]> {
    const q = text.trim().slice(0, 64);
    const kind = SEARCH_TYPES.has(type) ? type : '';
    const ex = /^[A-Za-z0-9_]{0,24}$/.test(exchange) ? exchange.toUpperCase() : '';
    const key = `${q.toUpperCase()}|${kind}|${ex}`;
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit && now - hit.at < TTL_MS) return Promise.resolve(hit.rows);
    const flying = this.inflight.get(key);
    if (flying) return flying;
    if (now < this.pausedUntil) return hit ? Promise.resolve(hit.rows) : Promise.reject(new SearchBusyError("TradingView's symbol search is paused."));
    this.recent = this.recent.filter((t) => now - t < 60_000);
    if (this.recent.length >= PER_MINUTE) return hit ? Promise.resolve(hit.rows) : Promise.reject(new SearchBusyError('Too many searches in a minute.'));
    const mine = (this.recentBy.get(who) ?? []).filter((t) => now - t < 60_000);
    // (The box's own searches, which no account asked for, have the whole minute.)
    if (who !== 'box' && mine.length >= this.perAccount) {
      this.recentBy.set(who, mine);
      return hit ? Promise.resolve(hit.rows) : Promise.reject(new SearchBusyError('Too many searches in a minute.'));
    }
    mine.push(now);
    this.recentBy.set(who, mine);
    if (this.recentBy.size > 500) for (const [k, list] of this.recentBy) if (list.every((t) => now - t >= 60_000)) this.recentBy.delete(k);
    this.recent.push(now);
    const run = async (): Promise<TvSearchRow[]> => {
      const wait = this.lastAt + GAP_MS - this.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastAt = this.now();
      this.requests++;
      const url = `https://symbol-search.tradingview.com/symbol_search/v3/?text=${encodeURIComponent(q)}&hl=1&exchange=${encodeURIComponent(ex)}&lang=en&search_type=${kind || 'undefined'}&domain=production&sort_by_country=US&promo=true`;
      const res = await this.fetchImpl(url, { headers: { Origin: 'https://www.tradingview.com', Referer: 'https://www.tradingview.com/', 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      if (res.status === 403 || res.status === 429) {
        this.pauseMs = Math.min(3_600_000, Math.max(300_000, this.pauseMs * 2));
        this.pausedUntil = this.now() + this.pauseMs;
        this.log(`tv search: HTTP ${res.status}, paused for ${Math.round(this.pauseMs / 60_000)} min`);
        throw new SearchBusyError(`TradingView's symbol search answered ${res.status}.`);
      }
      if (!res.ok) throw new Error(`TradingView's symbol search answered ${res.status}.`);
      this.pauseMs = 0;
      const data: any = await res.json();
      const rows: TvSearchRow[] = [];
      const seen = new Set<string>();
      for (const raw of Array.isArray(data?.symbols) ? data.symbols : []) {
        const row = searchRowOf(raw);
        if (!row || seen.has(row.symbol)) continue;
        seen.add(row.symbol);
        rows.push(row);
      }
      this.cache.set(key, { at: this.now(), rows });
      if (this.cache.size > 500) {
        const cut = this.now() - TTL_MS;
        for (const [k, v] of this.cache) if (v.at < cut) this.cache.delete(k);
      }
      return rows;
    };
    const promise = this.chain.then(run, run);
    this.chain = promise.catch(() => {});
    this.inflight.set(key, promise);
    void promise.finally(() => this.inflight.delete(key)).catch(() => {});
    return promise;
  }
}
