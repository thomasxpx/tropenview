import type { KLineBar } from './binance';
import { aggregateBars, intervalPlan, supportedIntervals } from './marketIntervals';
import { describeSymbol, isTvCryptoRow } from './symbolMeta';
import { loadSymbolUniverse, peekBinanceCodes, searchSymbols } from './symbolUniverse';
import { type BarsPage, MarketData } from './market';
import { type SourceId, sourceOf, type SymbolMeta } from './symbolIds';
import { bucketStart, intervalDef, intervalMs, normalizeInterval } from '../lib/intervals';
import { isTvSymbolId } from '../shared/tvfeed';
import {
  combineSeries,
  factorOutBraces,
  formatExpression,
  isSpread,
  mapSymbols,
  parseExpression,
  parseSpreadId,
  parseToken,
  SPREAD_PREFIX,
  spreadIdOf,
  tokenize,
  type SpreadBar,
  type SpreadSpec,
} from '../shared/spread';

/**
 * Spread charts on the app's side: the names of an expression, the resolution of what the user typed into
 * OpenView's symbol ids, and the bars (history and live) built from the legs' bars.
 *
 * The rules themselves (grammar, bar rule) are in ../shared/spread.ts with their sources.
 */

type LegSource = Exclude<SourceId, 'spread'>;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** TradingView's exchange codes that mean one of OpenView's sources. */
export const EXCHANGE_SOURCES: Record<string, LegSource> = {
  BINANCE: 'binance',
  BYBIT: 'bybit',
  OKX: 'okx',
  HYPERLIQUID: 'hyperliquid',
  HL: 'hyperliquid',
  NASDAQ: 'alpaca',
  NYSE: 'alpaca',
  AMEX: 'alpaca',
  ALPACA: 'alpaca',
};

/**
 * A leg as the search field writes it, by TradingView's own name of the market where it has one (the names of the
 * Symbol info dialog): "BINANCE:XMRUSDT", "BYBIT:BTCUSDT.P", "OKX:BTCUSDT.P", "HYPERLIQUID:XMRUSDC.P",
 * "HYPERLIQUID:HYPEUSDC" (spot), "NASDAQ:AAPL". A builder dex's market keeps its dex ("HYPERLIQUID:XYZ:AAPL") and
 * an on-chain pool its address: neither has a TradingView name that leads back to it.
 */
export function legFullName(id: string): string {
  const meta = describeSymbol(id);
  switch (meta.source) {
    case 'binance':
      return `BINANCE:${meta.code}`;
    case 'bybit':
      return id;
    case 'okx':
      return `OKX:${meta.ticker}`;
    case 'hyperliquid':
      if (meta.dex) return `HYPERLIQUID:${meta.dex.toUpperCase()}:${meta.ticker}`;
      return meta.spot ? `HYPERLIQUID:${meta.ticker}` : `HYPERLIQUID:${meta.ticker}USDC.P`;
    case 'alpaca':
      return `${meta.tvSource ?? 'ALPACA'}:${meta.ticker}`;
    default:
      return id;
  }
}

/** The text of a spread id that does not parse (what was typed). */
function rawText(id: string): string {
  return id.startsWith(SPREAD_PREFIX) ? id.slice(SPREAD_PREFIX.length).replace(/^\?/, '') : id;
}

/** The whole expression as the search field shows it: "BINANCE:XMRUSDT/BINANCE:ZECUSDT" (TradingView's pro_name). */
export function spreadFullName(id: string): string {
  const spec = parseSpreadId(id);
  if (!spec) return rawText(id);
  return formatExpression(spec.ast, legFullName);
}

/**
 * The short expression of legend, toolbar and watchlist: "XMRUSDT/ZECUSDT". TradingView's server names a spread so
 * (name and description, exchange prefixes off, needless braces off).
 */
export function spreadShortName(id: string): string {
  const spec = parseSpreadId(id);
  if (!spec) return rawText(id);
  const text = formatExpression(spec.ast, (leg) => describeSymbol(leg).ticker);
  return factorOutBraces(tokenize(text))
    .map((t) => t.value)
    .join('');
}

/** What a symbol is called in the search field: a spread by its full expression, anything else by its ticker. */
export function searchFieldName(id: string): string {
  return sourceOf(id) === 'spread' ? spreadFullName(id) : describeSymbol(id).ticker;
}

// ---------------------------------------------------------------------------
// From text to ids
// ---------------------------------------------------------------------------

const eq = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

function findIn(universe: SymbolMeta[], source: LegSource, name: string): SymbolMeta | undefined {
  const list = universe.filter((m) => m.source === source);
  return (
    list.find((m) => eq(m.code, name) || eq(m.id, name)) ??
    list.find((m) => eq(m.ticker, name) && !m.dex) ??
    list.find((m) => eq(m.ticker, name)) ??
    list.find((m) => m.aliases?.some((a) => eq(a, name)))
  );
}

/**
 * One operand of an expression to a symbol id; null when nothing is listed under that name.
 *
 * With an exchange ("BINANCE:XMRUSDT", "BYBIT:BTCUSDT.P", "OKX:BTCUSDT.P", "HYPERLIQUID:XMR", "NASDAQ:AAPL") the
 * symbol is looked up on that source; OpenView's own ids ("HL:xyz:AAPL", "OKX:BTC-USDT", "DEX:solana:<pool>") are
 * taken as they are. A bare ticker goes to the first exact match of the symbol search, which is how TradingView
 * picks a default exchange (its "XMRUSDT" is KUCOIN:XMRUSDT, its "BTCUSDT" BINANCE:BTCUSDT).
 */
export function resolveLegName(raw: string, universe: SymbolMeta[], found?: Map<string, string>): string | null {
  const name = raw.trim();
  if (!name) return null;
  const known = found?.get(name.toUpperCase());
  if (known) return known;
  if (/^DEX:[a-z0-9_-]+:[a-zA-Z0-9]+$/i.test(name)) return `DEX:${name.slice(4)}`;
  const byId = universe.find((m) => m.id === name) ?? universe.find((m) => eq(m.id, name));
  if (byId) return byId.id;
  const [prefix, rest] = parseToken({ value: name });
  if (prefix && rest) {
    const source = EXCHANGE_SOURCES[prefix.toUpperCase()];
    // An exchange OpenView does not read itself: TradingView's own symbol ("TVC:US10Y", "SP:SPX"), taken as it is;
    // its feed says whether it exists. The same for a US listing while no Alpaca keys list the stocks.
    const tvId = `${prefix.toUpperCase()}:${rest.toUpperCase()}`;
    if (!source) return isTvSymbolId(tvId) ? tvId : null;
    const hit = findIn(universe, source, rest);
    if (hit) return hit.id;
    // A pair Binance still lists without trades (delisted XMRUSDT) keeps its history, as on TradingView.
    if (source === 'binance' && peekBinanceCodes()?.has(rest.toUpperCase())) return rest.toUpperCase();
    if (source === 'hyperliquid') {
      // TradingView writes Hyperliquid's perpetuals "<COIN>USDC.P" (also seen: "<COIN>USD", "<COIN>USD.P").
      const coin = rest.replace(/\.P$/i, '').replace(/(USDC|USD)$/i, '');
      const perp = coin && coin !== rest ? universe.find((m) => m.source === 'hyperliquid' && !m.spot && !m.dex && eq(m.code, coin)) : undefined;
      if (perp) return perp.id;
    }
    return source === 'alpaca' && isTvSymbolId(tvId) ? tvId : null;
  }
  const q = name.toUpperCase();
  const exact = searchSymbols(universe, name, { limit: 40 }).find(
    (m) => m.ticker.toUpperCase() === q || m.code.toUpperCase() === q || m.base.toUpperCase() === q || !!m.aliases?.includes(q)
  );
  return exact ? exact.id : null;
}

export type ResolveResult = { ok: true; id: string } | { ok: false; error: string };

/** Whether a text is an expression rather than one symbol (TradingView's `isSpread` on its tokens). */
export function isExpressionText(text: string): boolean {
  return isSpread(tokenize(text));
}

/**
 * What the user typed (any case, spaces, TradingView's names or OpenView's ids) to a spread id, or the reason it
 * is not one. TradingView answers every such case with "invalid symbol"; the reason is OpenView's addition.
 */
export function resolveExpression(text: string, universe: SymbolMeta[], found?: Map<string, string>): ResolveResult {
  const parsed = parseExpression(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const ids = new Map<string, string>();
  for (const name of parsed.symbols) {
    const id = resolveLegName(name, universe, found);
    if (!id) return { ok: false, error: `Unknown symbol "${name}"` };
    if (sourceOf(id) === 'spread') return { ok: false, error: `"${name}" is a spread itself` };
    ids.set(name, id);
  }
  const ast = mapSymbols(parsed.ast, (name) => ids.get(name) as string);
  // The same leg under two names ("BTCUSDT" and "BINANCE:BTCUSDT") counts once.
  const again = parseExpression(formatExpression(ast));
  if (!again.ok) return { ok: false, error: again.error };
  if (ast.kind === 'sym') return { ok: true, id: ast.name };
  return { ok: true, id: spreadIdOf(again.ast) };
}

/**
 * resolveExpression, and for a bare name none of the exchanges lists ("BTC.D", "TOTAL3", "SPX") TradingView's symbol
 * search through the box, its first exact hit taken as TradingView takes its default exchange (BTC.D is
 * CRYPTOCAP:BTC.D). Coins' pairs stay on the exchanges.
 */
export async function resolveExpressionLive(text: string, universe: SymbolMeta[]): Promise<ResolveResult> {
  const first = resolveExpression(text, universe);
  const parsed = parseExpression(text);
  if (first.ok || !parsed.ok) return first;
  const missing = parsed.symbols.filter((n) => !parseToken({ value: n })[0] && !resolveLegName(n, universe));
  if (missing.length === 0) return first;
  const found = new Map<string, string>();
  try {
    const { tvSearch } = await import('./tv');
    for (const name of missing) {
      const q = name.replace(/^'|'$/g, '').trim().toUpperCase();
      const rows = await tvSearch(q);
      const hit = rows.find((row) => row.ticker.toUpperCase() === q && !isTvCryptoRow(row));
      if (hit) found.set(name.trim().toUpperCase(), hit.symbol);
    }
  } catch {
    return first;
  }
  return found.size ? resolveExpression(text, universe, found) : first;
}

/** The same with the symbol lists loaded first. */
export async function resolveExpressionText(text: string): Promise<ResolveResult> {
  const parsed = parseExpression(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  try {
    return await resolveExpressionLive(text, await loadSymbolUniverse());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'The symbol lists could not be loaded' };
  }
}

/**
 * The id under which an unusable expression is kept, so the chart can say "Invalid symbol" as TradingView does for
 * what its server refuses. The "?" makes sure it never reads as a spread.
 */
export function invalidSpreadId(text: string): string {
  return `${SPREAD_PREFIX}?${text.trim().replace(/\s+/g, ' ')}`;
}

// ---------------------------------------------------------------------------
// Intervals
// ---------------------------------------------------------------------------

/**
 * TradingView builds every intraday spread bar from the legs' 1 minute bars and every daily one from their daily
 * bars. Here the legs' history comes straight from the exchanges, so the base interval is the shortest one the
 * request budget allows: at most `MAX_FACTOR` base bars per spread bar and `CANDLE_CAP` base bars per leg and page.
 * That is 1 minute for charts up to 15 minutes on Binance and Bybit and up to 5 minutes on Hyperliquid and OKX;
 * longer intraday charts are built from 3 minute to 4 hour bars, daily and longer ones from daily bars.
 */
// TradingView's feed serves its bars from the box's cache: a spread of its symbols is computed on the chart's own
// interval (its bars follow the sessions, so shorter ones are not folded on the clock).
const CANDLE_CAP: Record<LegSource, number> = { binance: 5000, bybit: 5000, okx: 1500, hyperliquid: 2000, dex: 1000, alpaca: 1000, tv: 1000 };
const MAX_FACTOR: Record<LegSource, number> = { binance: 15, bybit: 15, okx: 5, hyperliquid: 5, dex: 1, alpaca: 1, tv: 1 };
const INTRADAY_BASES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h'];

export interface SpreadPlan {
  /** The legs' interval the spread bars are computed on. */
  base: string;
  /** Base bars per bar of the chart's interval (1 = computed on the chart's own interval). */
  factor: number;
  /** Bars of the chart's interval one page holds. */
  perPage: number;
}

const planCache = new Map<string, SpreadPlan | null>();

export function spreadPlan(id: string, interval: string): SpreadPlan | null {
  const iv = normalizeInterval(interval);
  const key = `${id}|${iv}`;
  const hit = planCache.get(key);
  if (hit !== undefined) return hit;
  const plan = computePlan(parseSpreadId(id), iv);
  if (planCache.size > 400) planCache.clear();
  planCache.set(key, plan);
  return plan;
}

function computePlan(spec: SpreadSpec | null, iv: string): SpreadPlan | null {
  if (!spec) return null;
  const def = intervalDef(iv);
  const sources = spec.legs.map((leg) => sourceOf(leg) as LegSource);
  const cap = Math.min(...sources.map((s) => CANDLE_CAP[s] ?? 1000));
  const page = (factor: number) => Math.max(50, Math.min(1000, Math.floor(cap / factor)));
  const every = (base: string) => spec.legs.every((leg) => intervalPlan(leg, base) !== null);
  if (def.unit === 'd' || def.unit === 'w' || def.unit === 'M') {
    if (!every('1d')) return null;
    const factor = def.unit === 'd' ? def.span : def.unit === 'w' ? 7 * def.span : 31 * def.span;
    return { base: '1d', factor, perPage: page(factor) };
  }
  if (def.unit === 's') {
    return every(iv) ? { base: iv, factor: 1, perPage: page(1) } : null;
  }
  const maxFactor = Math.min(...sources.map((s) => MAX_FACTOR[s] ?? 1));
  const native = (base: string) => spec.legs.every((leg) => supportedIntervals(leg).includes(base));
  const candidates = INTRADAY_BASES.filter((b) => intervalMs(b) < def.ms && def.ms % intervalMs(b) === 0 && native(b));
  // The shortest base within the factor; the chart's own interval when every leg has it; else the longest divisor.
  const within = candidates.find((b) => def.ms / intervalMs(b) <= maxFactor);
  if (within) return { base: within, factor: def.ms / intervalMs(within), perPage: page(def.ms / intervalMs(within)) };
  if (every(iv)) return { base: iv, factor: 1, perPage: page(1) };
  const longest = candidates[candidates.length - 1];
  if (!longest) return null;
  const factor = def.ms / intervalMs(longest);
  return factor <= 720 ? { base: longest, factor, perPage: page(factor) } : null;
}

/** The intervals every leg lists natively (the nearest of them stands in for one the spread cannot have). */
export function spreadNativeIntervals(id: string): string[] {
  const spec = parseSpreadId(id);
  if (!spec || spec.legs.length === 0) return ['1d'];
  const lists = spec.legs.map((leg) => supportedIntervals(leg));
  const common = lists[0].filter((iv) => lists.every((l) => l.includes(iv)));
  return common.length > 0 ? common : ['1d'];
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

/** A market that trades in sessions sets the spread's times when it comes first (TradingView: the first symbol's session). */
function hasSessions(leg: string): boolean {
  const source = sourceOf(leg);
  return source === 'alpaca' || source === 'tv';
}

/** A leg's bars on the base interval's own grid (a stock's day opens at New York's midnight, its hours at half past). */
function onGrid(bars: KLineBar[], base: string): SpreadBar[] {
  const out: SpreadBar[] = [];
  for (const b of bars) {
    const timestamp = bucketStart(b.timestamp, base);
    const last = out[out.length - 1];
    if (last && last.timestamp === timestamp) {
      if (b.high > last.high) last.high = b.high;
      if (b.low < last.low) last.low = b.low;
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
  }
  return out;
}

interface Forming {
  /** Each leg's base bars from the start of the chart bar that is still forming. */
  bars: Map<string, SpreadBar[]>;
  /** Each leg's close before those bars. */
  previous: Record<string, number | undefined>;
}

/** What the live feed starts from, per spread and interval (written by the load of the latest page). */
const forming = new Map<string, Forming>();

const DAY_MS = 86_400_000;
/**
 * A leg whose bars stop this long before another's has stopped trading (Binance's XMRUSDT, delisted in February
 * 2024): the spread ends with it, and has no live bar.
 */
const ENDED_AFTER_MS = 7 * DAY_MS;
const ended = new Set<string>();

export async function fetchSpreadBars(id: string, interval: string, opts: { limit?: number; endTime?: number } = {}): Promise<BarsPage> {
  const spec = parseSpreadId(id);
  if (!spec) throw new Error('Invalid symbol');
  const iv = normalizeInterval(interval);
  const plan = spreadPlan(id, iv);
  if (!plan) throw new Error(`${spreadShortName(id)} has no ${intervalDef(iv).label} data: not every symbol of it has that interval.`);
  const want = Math.max(1, Math.min(opts.limit ?? 1000, plan.perPage));
  const limit = Math.max(2, Math.ceil(want * plan.factor));
  // Each leg comes through the throttled, cached page loader: two spreads on one leg share its request.
  const pages = await Promise.all(spec.legs.map((leg) => MarketData.fetchBars(leg, plan.base, { limit, endTime: opts.endTime })));
  const precision = pages[0]?.precision ?? 2;
  const lists = pages.map((p) => onGrid(p.bars, plan.base));
  if (lists.some((l) => l.length === 0)) return { bars: [], precision, hasMore: false };

  if (opts.endTime === undefined) {
    const lasts = lists.map((l) => l[l.length - 1].timestamp);
    const stop = Math.min(...lasts);
    if (Math.max(...lasts) - stop > Math.max(ENDED_AFTER_MS, 3 * intervalMs(plan.base))) {
      // The latest page of the spread is the one that ends with the leg that stopped.
      const page = await fetchSpreadBars(id, iv, { limit: opts.limit, endTime: stop + intervalMs(plan.base) - 1 });
      ended.add(`${id}|${iv}`);
      return page;
    }
    ended.delete(`${id}|${iv}`);
  }

  // The page begins where the last leg's page begins: before that a leg has no price here.
  const firsts = lists.map((l) => l[0].timestamp);
  const start = Math.max(...firsts);
  const hasMore = pages.every((p, i) => p.hasMore || firsts[i] < start);
  const legs = new Map(spec.legs.map((leg, i) => [leg, lists[i]]));
  const baseBars = combineSeries(spec.ast, legs, { from: start, firstLegTimes: hasSessions(spec.legs[0]) });

  let bars: KLineBar[] = plan.base === iv ? baseBars.map((b) => ({ ...b })) : aggregateBars(baseBars as KLineBar[], iv);
  // The oldest bar of a page that was cut inside it is left to the next page.
  if (hasMore && plan.base !== iv && bars.length > 1 && baseBars[0].timestamp !== bars[0].timestamp) bars = bars.slice(1);

  if (opts.endTime === undefined && bars.length > 0) {
    const from = bars[bars.length - 1].timestamp;
    const state: Forming = { bars: new Map(), previous: {} };
    spec.legs.forEach((leg, i) => {
      const list = lists[i];
      const cut = list.findIndex((b) => b.timestamp >= from);
      state.bars.set(leg, (cut < 0 ? [] : list.slice(cut)).map((b) => ({ ...b })));
      const before = cut < 0 ? list[list.length - 1] : list[cut - 1];
      state.previous[leg] = before?.close;
    });
    forming.set(`${id}|${iv}`, state);
    if (forming.size > 60) forming.delete(forming.keys().next().value as string);
  }
  return { bars, precision, hasMore };
}

/**
 * Live bars of a spread: every leg's live bar of the base interval, recombined into the forming bar of the chart's
 * interval on each update. The legs ride on the sockets the charts and quotes already use. Returns the unsubscribe.
 */
export function subscribeSpreadBars(channel: string, id: string, interval: string, onBar: (bar: KLineBar) => void): () => void {
  const spec = parseSpreadId(id);
  const iv = normalizeInterval(interval);
  const plan = spec ? spreadPlan(id, iv) : null;
  if (!spec || !plan || ended.has(`${id}|${iv}`)) return () => {};
  const seed = forming.get(`${id}|${iv}`);
  const bars = new Map<string, SpreadBar[]>(spec.legs.map((leg) => [leg, (seed?.bars.get(leg) ?? []).map((b) => ({ ...b }))]));
  const previous: Record<string, number | undefined> = { ...(seed?.previous ?? {}) };
  const sessions = hasSessions(spec.legs[0]);
  const span = intervalMs(iv);
  let bucket = -Infinity;
  bars.forEach((list) => list.forEach((b) => (bucket = Math.max(bucket, bucketStart(b.timestamp, iv)))));

  const emit = () => {
    const made = combineSeries(spec.ast, bars, { previous, from: bucket, firstLegTimes: sessions });
    if (made.length === 0) return;
    const merged = plan.base === iv ? made[made.length - 1] : aggregateBars(made as KLineBar[], iv).pop();
    if (merged) onBar({ ...merged, closeTime: bucketStart(merged.timestamp, iv) + span - 1 });
  };

  const channels = spec.legs.map((leg, i) => {
    const sub = `${channel}~leg${i}`;
    const list = bars.get(leg) as SpreadBar[];
    const seedBar = list[list.length - 1] as KLineBar | undefined;
    MarketData.subscribeBars(
      sub,
      leg,
      plan.base,
      (raw) => {
        const timestamp = bucketStart(raw.timestamp, plan.base);
        const start = bucketStart(timestamp, iv);
        if (start < bucket) return;
        if (start > bucket) {
          // A new bar of the chart's interval: each leg keeps its last close for the minutes it has not traded yet.
          bars.forEach((legBars, name) => {
            const lastBar = legBars[legBars.length - 1];
            if (lastBar) previous[name] = lastBar.close;
            legBars.length = 0;
          });
          bucket = start;
        }
        const bar: SpreadBar = { timestamp, open: raw.open, high: raw.high, low: raw.low, close: raw.close, volume: raw.volume };
        const lastBar = list[list.length - 1];
        if (lastBar && lastBar.timestamp === timestamp) list[list.length - 1] = bar;
        else if (!lastBar || timestamp > lastBar.timestamp) list.push(bar);
        else return;
        emit();
      },
      seedBar
    );
    return sub;
  });
  return () => channels.forEach((sub) => MarketData.unsubscribeBars(sub));
}
