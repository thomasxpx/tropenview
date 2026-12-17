/**
 * What the charts fall back on while TradingView's feed refuses or drops the box: Yahoo Finance's chart endpoint
 * (unofficial; it answers the box with a browser's User-Agent, never a page) and FRED for daily and economic
 * series. Only for the configured symbols; everything else simply waits for the feed.
 *
 * Polite as well: one Yahoo request at a time, two seconds apart, an answer kept for a minute (a quarter of an
 * hour from daily bars up), a refusal pauses Yahoo for fifteen minutes.
 */
import type { TvBar, TvSymbolInfo } from '../../src/shared/tvfeed.ts';
import type { Fred } from './fred.ts';

interface FallbackSpec {
  yahoo?: string;
  fred?: string;
  info: Pick<TvSymbolInfo, 'name' | 'description' | 'exchange' | 'type' | 'pricescale' | 'timezone'> & Partial<TvSymbolInfo>;
}

const NY = 'America/New_York';

const FALLBACK_SYMBOLS: Record<string, FallbackSpec> = {
  'TVC:US10Y': { yahoo: '^TNX', fred: 'DGS10', info: { name: 'US10Y', description: 'United States 10 Year Government Bonds Yield', exchange: 'TVC', type: 'bond', pricescale: 1000, timezone: NY, format: 'percent', plots: 'ohlc' } },
  'TVC:US02Y': { fred: 'DGS2', info: { name: 'US02Y', description: 'United States 2 Year Government Bonds Yield', exchange: 'TVC', type: 'bond', pricescale: 1000, timezone: NY, format: 'percent', plots: 'ohlc' } },
  'TVC:VIX': { yahoo: '^VIX', info: { name: 'VIX', description: 'Volatility S&P 500 Index', exchange: 'TVC', type: 'index', pricescale: 100, timezone: NY, plots: 'ohlc' } },
  'CBOE:VIX': { yahoo: '^VIX', info: { name: 'VIX', description: 'CBOE Volatility Index', exchange: 'CBOE', type: 'index', pricescale: 100, timezone: 'America/Chicago', plots: 'ohlc' } },
  'SP:SPX': { yahoo: '^GSPC', info: { name: 'SPX', description: 'S&P 500', exchange: 'SP', type: 'index', pricescale: 100, timezone: NY, plots: 'ohlc' } },
  'TVC:SPX': { yahoo: '^GSPC', info: { name: 'SPX', description: 'S&P 500 Index', exchange: 'TVC', type: 'index', pricescale: 100, timezone: NY, plots: 'ohlc' } },
  'NASDAQ:NDX': { yahoo: '^NDX', info: { name: 'NDX', description: 'Nasdaq 100 Index', exchange: 'NASDAQ', type: 'index', pricescale: 100, timezone: NY, plots: 'ohlc' } },
  'TVC:NDQ': { yahoo: '^NDX', info: { name: 'NDQ', description: 'US 100 Index', exchange: 'TVC', type: 'index', pricescale: 100, timezone: NY, plots: 'ohlc' } },
  'TVC:DXY': { yahoo: 'DX-Y.NYB', info: { name: 'DXY', description: 'U.S. Dollar Index', exchange: 'TVC', type: 'index', pricescale: 1000, timezone: NY, plots: 'ohlc' } },
  'AMEX:SPY': { yahoo: 'SPY', info: { name: 'SPY', description: 'SPDR S&P 500 ETF Trust', exchange: 'NYSE Arca', type: 'fund', pricescale: 100, timezone: NY, plots: 'ohlcv' } },
  'NASDAQ:QQQ': { yahoo: 'QQQ', info: { name: 'QQQ', description: 'Invesco QQQ Trust Series I', exchange: 'NASDAQ', type: 'fund', pricescale: 100, timezone: NY, plots: 'ohlcv' } },
  'ECONOMICS:USINTR': { fred: 'DFEDTARU', info: { name: 'USINTR', description: 'United States Interest Rate', exchange: 'ECONOMICS', type: 'economic', pricescale: 100, timezone: 'Etc/UTC', format: 'volume', plots: 'c' } },
};

/** Feed resolution to Yahoo's interval and the range one request covers. */
const YAHOO: Record<string, { interval: string; range: string }> = {
  '1': { interval: '1m', range: '5d' },
  '5': { interval: '5m', range: '1mo' },
  '15': { interval: '15m', range: '1mo' },
  '30': { interval: '30m', range: '1mo' },
  '60': { interval: '60m', range: '6mo' },
  '1D': { interval: '1d', range: '10y' },
  '1W': { interval: '1wk', range: 'max' },
  '1M': { interval: '1mo', range: 'max' },
};

/** Yahoo's chart answer as bars in seconds; rows without a close (a minute nobody traded) are left out. */
export function yahooBars(data: any): TvBar[] {
  const result = data?.chart?.result?.[0];
  const times: unknown[] = result?.timestamp ?? [];
  const q = result?.indicators?.quote?.[0] ?? {};
  const out: TvBar[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const c = q.close?.[i];
    if (typeof t !== 'number' || typeof c !== 'number' || !isFinite(c)) continue;
    const o = typeof q.open?.[i] === 'number' ? q.open[i] : c;
    const h = typeof q.high?.[i] === 'number' ? q.high[i] : Math.max(o, c);
    const l = typeof q.low?.[i] === 'number' ? q.low[i] : Math.min(o, c);
    const v = typeof q.volume?.[i] === 'number' ? q.volume[i] : 0;
    out.push([t, o, h, l, c, v]);
  }
  return out;
}

interface FallbackOptions {
  fred: Fred;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface FallbackBars {
  bars: TvBar[];
  info: TvSymbolInfo;
  source: 'yahoo' | 'fred';
}

export class Fallback {
  private options: FallbackOptions;
  private cache = new Map<string, { at: number; data: FallbackBars }>();
  private inflight = new Map<string, Promise<FallbackBars>>();
  private chain: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  private pausedUntil = 0;
  requests = 0;

  constructor(options: FallbackOptions) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Whether the fallback has bars of this symbol on this resolution. */
  covers(symbol: string, resolution: string): boolean {
    const spec = FALLBACK_SYMBOLS[symbol];
    if (!spec) return false;
    if (spec.yahoo && YAHOO[resolution]) return true;
    return !!spec.fred && (resolution === '1D' || resolution === '1W' || resolution === '1M');
  }

  status() {
    return { requests: this.requests, pausedUntil: this.pausedUntil > this.now() ? this.pausedUntil : null, symbols: Object.keys(FALLBACK_SYMBOLS) };
  }

  bars(symbol: string, resolution: string): Promise<FallbackBars> {
    const spec = FALLBACK_SYMBOLS[symbol];
    if (!spec || !this.covers(symbol, resolution)) return Promise.reject(new Error('No fallback for this symbol.'));
    const key = `${symbol}|${resolution}`;
    const now = this.now();
    const hit = this.cache.get(key);
    const ttl = /[DWM]$/.test(resolution) ? 15 * 60_000 : 60_000;
    if (hit && now - hit.at < ttl) return Promise.resolve(hit.data);
    const flying = this.inflight.get(key);
    if (flying) return flying;
    const info: TvSymbolInfo = { symbol, delay: 0, ...spec.info } as TvSymbolInfo;
    const useYahoo = !!spec.yahoo && !!YAHOO[resolution];
    const run = async (): Promise<FallbackBars> => {
      let data: FallbackBars;
      if (useYahoo) {
        if (this.now() < this.pausedUntil) {
          if (hit) return hit.data;
          throw new Error('Yahoo is paused.');
        }
        const wait = this.lastAt + 2000 - this.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        this.lastAt = this.now();
        this.requests++;
        const y = YAHOO[resolution];
        this.options.log(`fallback: yahoo ${spec.yahoo} ${y.interval} for ${symbol} (request ${this.requests} since start)`);
        const res = await (this.options.fetchImpl ?? fetch)(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.yahoo as string)}?interval=${y.interval}&range=${y.range}&includePrePost=false`,
          { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }, signal: AbortSignal.timeout(15_000) }
        );
        if (res.status === 429 || res.status === 403 || res.status === 999) {
          this.pausedUntil = this.now() + 15 * 60_000;
          this.options.log(`fallback: yahoo answered ${res.status}, paused for 15 min`);
          if (hit) return hit.data;
          throw new Error(`Yahoo answered ${res.status}.`);
        }
        if (!res.ok) throw new Error(`Yahoo answered ${res.status}.`);
        // Yahoo's data lags a quarter of an hour for the indices; said with the bars so that the badge shows it.
        data = { bars: yahooBars(await res.json()), info: { ...info, delay: /[DWM]$/.test(resolution) ? 0 : 900 }, source: 'yahoo' };
      } else {
        const rows = (await this.options.fred.series(spec.fred as string)).rows;
        data = { bars: fredBars(rows, resolution), info, source: 'fred' };
      }
      this.cache.set(key, { at: this.now(), data });
      return data;
    };
    const promise = useYahoo ? this.chain.then(run, run) : run();
    if (useYahoo) this.chain = promise.catch(() => {});
    this.inflight.set(key, promise);
    void promise.finally(() => this.inflight.delete(key)).catch(() => {});
    return promise;
  }
}

/** FRED's daily values as bars (open = high = low = close), folded into weeks (from Monday) or months when asked. */
export function fredBars(rows: Array<[number, number]>, resolution: string): TvBar[] {
  const out: TvBar[] = [];
  for (const [ms, value] of rows) {
    let start = ms;
    if (resolution === '1W') start = ms - ((new Date(ms).getUTCDay() + 6) % 7) * 86_400_000;
    else if (resolution === '1M') start = Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), 1);
    const t = start / 1000;
    const last = out[out.length - 1];
    if (last && last[0] === t) {
      if (value > last[2]) last[2] = value;
      if (value < last[3]) last[3] = value;
      last[4] = value;
    } else out.push([t, value, value, value, value, 0]);
  }
  return out;
}