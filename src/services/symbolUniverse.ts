import { BinanceService } from './binance';
import { getHlSnapshot, getHlSpotUniverse, getHlUniverse } from './hyperliquid';
import { getBybitUniverse } from './bybit';
import { getOkxUniverse } from './okx';
import { alpacaEnabled, loadUsStocks } from './alpaca';
import { cached } from './net';
import { hlSpotSymbolId, hlSymbolId, parseSymbolId, type SymbolMeta } from './symbolIds';
import { alpacaMeta, binanceMeta, bybitMeta, hlMeta, hlSpotMeta, okxMeta, splitBinanceSymbol } from './symbolMeta';

const STABLE_QUOTES = new Set(['USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USD1', 'USDP', 'DAI']);

// ---------------------------------------------------------------------------
// Symbol search universe
// ---------------------------------------------------------------------------

let universeMemo: { at: number; data: SymbolMeta[]; complete: boolean } | null = null;
/** Every pair Binance lists, traded or not (a delisted pair keeps its history: XMRUSDT ends in February 2024). */
let binanceCodes: Set<string> | null = null;

export function peekBinanceCodes(): Set<string> | null {
  return binanceCodes;
}

/** The symbol lists as last loaded (null before the first search or load). */
export function peekSymbolUniverse(): SymbolMeta[] | null {
  return universeMemo?.data ?? null;
}
let universeInFlight: Promise<SymbolMeta[]> | null = null;

/** A list that takes longer than this (a host waiting for its request budget) is left out of this search. */
const SOURCE_TIMEOUT_MS = 8000;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

type Ranked = SymbolMeta & { order?: number };

async function buildUniverse(): Promise<{ data: SymbolMeta[]; complete: boolean }> {
  const [binance, hl, hlSpot, bybit, okx, stocks] = await Promise.allSettled([
    within(BinanceService.fetchUniverse(), SOURCE_TIMEOUT_MS),
    within(getHlUniverse(), SOURCE_TIMEOUT_MS),
    within(getHlSpotUniverse(), SOURCE_TIMEOUT_MS),
    within(getBybitUniverse(), SOURCE_TIMEOUT_MS),
    within(getOkxUniverse(), SOURCE_TIMEOUT_MS),
    // Stocks are listed only once the user has entered Alpaca keys.
    alpacaEnabled() ? loadUsStocks() : Promise.resolve(null),
  ]);
  const out: SymbolMeta[] = [];
  let complete = true;
  const missing = (name: string, reason: unknown) => {
    complete = false;
    console.warn(`${name} symbol list unavailable`, reason);
  };

  if (binance.status === 'fulfilled') {
    binanceCodes = new Set(binance.value.map((t) => t.symbol.toUpperCase()));
    const usd = new Map<string, number>();
    binance.value.forEach((t) => {
      const { base, quote } = splitBinanceSymbol(t.symbol);
      if (quote === 'USDT' && t.lastPrice > 0) usd.set(base, t.lastPrice);
    });
    for (const t of binance.value) {
      if (!(t.quoteVolume > 0) || !(t.lastPrice > 0)) continue;
      const meta = binanceMeta(parseSymbolId(t.symbol));
      if (!meta.quote) continue;
      const rate = STABLE_QUOTES.has(meta.quote) ? 1 : usd.get(meta.quote) ?? 0;
      meta.volumeUsd = t.quoteVolume * rate;
      out.push(meta);
    }
  } else missing('Binance', binance.reason);

  if (hl.status === 'fulfilled') {
    // Main-dex volumes: one snapshot (weight 20) at most every 10 minutes, kept across reloads.
    const volumes = await within(
      cached<Record<string, number>>('hl-volumes', 10 * 60 * 1000, async () => {
        const snapshot = await getHlSnapshot('', 10 * 60 * 1000);
        const map: Record<string, number> = {};
        snapshot.forEach((ctx, coin) => {
          if (ctx.dayNtlVlm > 0) map[coin] = Math.round(ctx.dayNtlVlm);
        });
        return map;
      }),
      SOURCE_TIMEOUT_MS
    ).catch(() => ({} as Record<string, number>));
    hl.value.assets.forEach((asset, index) => {
      const meta: Ranked = hlMeta(parseSymbolId(hlSymbolId(asset.coin)));
      const vol = asset.dex === '' ? volumes[asset.coin] : undefined;
      meta.volumeUsd = vol && vol > 0 ? vol : undefined;
      meta.order = index;
      out.push(meta);
    });
  } else missing('Hyperliquid', hl.reason);

  if (hlSpot.status === 'fulfilled') {
    for (const pair of hlSpot.value) {
      if (!(pair.markPx > 0)) continue;
      const meta = hlSpotMeta(parseSymbolId(hlSpotSymbolId(pair.coin)));
      meta.volumeUsd = pair.dayNtlVlm > 0 ? pair.dayNtlVlm : undefined;
      out.push(meta);
    }
  } else missing('Hyperliquid spot', hlSpot.reason);

  if (bybit.status === 'fulfilled') {
    for (const l of bybit.value) {
      const meta = bybitMeta(parseSymbolId(`BYBIT:${l.ticker}`));
      meta.volumeUsd = l.volumeUsd > 0 ? l.volumeUsd : undefined;
      out.push(meta);
    }
  } else missing('Bybit', bybit.reason);

  if (okx.status === 'fulfilled') {
    for (const l of okx.value) {
      const meta = okxMeta(parseSymbolId(`OKX:${l.instId}`));
      meta.volumeUsd = l.volumeUsd > 0 ? l.volumeUsd : undefined;
      out.push(meta);
    }
  } else missing('OKX', okx.reason);

  if (stocks.status === 'fulfilled' && stocks.value) {
    for (const stock of stocks.value.values()) {
      const meta: Ranked = alpacaMeta(parseSymbolId(`ALPACA:${stock.ticker}`));
      meta.order = stock.rank;
      out.push(meta);
    }
  }

  if (out.length === 0) throw new Error('No symbol list could be loaded. Check the network connection.');
  return { data: out, complete };
}

/** Every searchable symbol from all sources (cached for 10 minutes; 20 s when a source was missing). */
export function loadSymbolUniverse(): Promise<SymbolMeta[]> {
  if (universeMemo && Date.now() - universeMemo.at < (universeMemo.complete ? 10 * 60 * 1000 : 20 * 1000)) return Promise.resolve(universeMemo.data);
  if (universeInFlight) return universeInFlight;
  universeInFlight = buildUniverse()
    .then(({ data, complete }) => {
      universeMemo = { at: Date.now(), data, complete };
      return data;
    })
    .finally(() => {
      universeInFlight = null;
    });
  return universeInFlight;
}

/** Forget the list (the Alpaca keys were set or removed: stocks appear or go). */
export function resetSymbolUniverse(): void {
  universeMemo = null;
}

/** TradingView's symbol-search tabs, in its order. OpenView has data for five of them. */
export type SearchTab = 'all' | 'stocks' | 'funds' | 'futures' | 'forex' | 'crypto' | 'indices' | 'bonds' | 'economy' | 'options';

export const SEARCH_TABS: Array<{ id: SearchTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'funds', label: 'Funds' },
  { id: 'futures', label: 'Futures' },
  { id: 'forex', label: 'Forex' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'indices', label: 'Indices' },
  { id: 'bonds', label: 'Bonds' },
  { id: 'economy', label: 'Economy' },
  { id: 'options', label: 'Options' },
];

/**
 * 'all', a source ('binance', 'bybit', 'okx', 'alpaca', 'tv'), 'hyperliquid' (every dex), 'hl-main' (the main dex: perps
 * and spot), 'dex:<name>' (one HIP-3 builder dex), 'onchain' (every on-chain pool) or 'onchain:<dex>|<chain>|<version>'.
 */
export type SearchSource = string;

interface SearchOptions {
  tab?: SearchTab;
  source?: SearchSource;
  /** Crypto tab: spot pairs or perpetual swaps. */
  type?: 'all' | 'spot' | 'swap';
  /** Crypto tab: centralised (Binance, Bybit, OKX) or on-chain (Hyperliquid, DEX pools) venues. */
  venue?: 'all' | 'cex' | 'dex';
  limit?: number;
}

/** Crypto = every exchange's coins; Stocks = HIP-3 equities and Alpaca's stocks; Funds = ETFs; Futures = perpetuals. */
export function matchesTab(meta: SymbolMeta, tab: SearchTab): boolean {
  switch (tab) {
    case 'all':
      return true;
    case 'stocks':
      return meta.category === 'stocks' && meta.kind !== 'fund';
    case 'funds':
      return meta.kind === 'fund';
    case 'futures':
      return meta.kind === 'perp' || meta.kind === 'future';
    case 'forex':
      return meta.category === 'fx';
    case 'crypto':
      return meta.category === 'crypto';
    case 'indices':
      return meta.category === 'indices';
    case 'bonds':
      return meta.category === 'bonds';
    case 'economy':
      return meta.category === 'economy';
    default:
      return false;
  }
}

export function matchesSource(meta: SymbolMeta, source: SearchSource): boolean {
  if (source === 'all') return true;
  if (source === 'hl-main') return meta.source === 'hyperliquid' && meta.dex === '';
  if (source.startsWith('dex:')) return meta.source === 'hyperliquid' && meta.dex === source.slice(4);
  if (source === 'onchain') return meta.source === 'dex';
  if (source.startsWith('onchain:')) {
    if (meta.source !== 'dex' || !meta.venueKey) return false;
    const want = source.slice(8).split('|');
    const have = meta.venueKey.split('|');
    return want[0] === have[0] && want[1] === have[1] && (!want[2] || want[2] === have[2]);
  }
  return meta.source === source;
}

function isCex(meta: SymbolMeta): boolean {
  return meta.source === 'binance' || meta.source === 'bybit' || meta.source === 'okx';
}

/** TradingView's type tag of a result row ("SPOT CRYPTO", "SWAP CRYPTO", "SWAP STOCK", "STOCK", "FUND ETF"). */
export function searchTag(meta: SymbolMeta): string {
  // TradingView's own symbols carry TradingView's own tag.
  if (meta.source === 'tv') return meta.typeLabel;
  if (meta.kind === 'stock') return 'stock';
  if (meta.kind === 'fund') return 'fund etf';
  const asset =
    meta.category === 'stocks' ? 'stock' : meta.category === 'commodities' ? 'commodity' : meta.category === 'indices' ? 'index' : meta.category === 'fx' ? 'forex' : 'crypto';
  return `${meta.kind === 'spot' ? 'spot' : 'swap'} ${asset}`;
}

function matchScore(meta: SymbolMeta, q: string): number {
  if (!q) return 1;
  const ticker = meta.ticker.toUpperCase();
  const base = meta.base.toUpperCase();
  const code = meta.code.toUpperCase();
  if (ticker === q || base === q || code === q) return 100;
  if (meta.aliases && meta.aliases.includes(q)) return 100;
  if (base.startsWith(q)) return 80;
  if (ticker.startsWith(q) || code.startsWith(q)) return 70;
  if (meta.aliases && meta.aliases.some((a) => a.startsWith(q))) return 60;
  if (ticker.includes(q) || code.includes(q)) return 40;
  if (meta.description.toUpperCase().replace(/[\s/-]+/g, '').includes(q)) return 20;
  if (meta.badge.toUpperCase().includes(q) || meta.exchange.toUpperCase().includes(q)) return 5;
  return 0;
}

/**
 * Rank the universe for a query: match quality; then Binance and Hyperliquid's main dex (perps, and spot pairs
 * trading a million a day) by 24h volume, Alpaca's stocks by size, the builder dexes in listing order, then Bybit,
 * OKX and the rest of Hyperliquid's spot pairs by volume.
 */
export function searchSymbols(universe: SymbolMeta[], query: string, opts: SearchOptions = {}): SymbolMeta[] {
  const { tab = 'all', source = 'all', type = 'all', venue = 'all', limit = 120 } = opts;
  const q = query.trim().toUpperCase().replace(/[\s/-]+/g, '');
  const scored: Array<{ meta: SymbolMeta; score: number }> = [];
  for (const meta of universe) {
    if (!matchesSource(meta, source)) continue;
    if (!matchesTab(meta, tab)) continue;
    if (type !== 'all' && (type === 'spot') !== (meta.kind === 'spot')) continue;
    if (venue !== 'all' && (venue === 'cex') !== isCex(meta)) continue;
    const score = matchScore(meta, q);
    if (score > 0) scored.push({ meta, score });
  }
  // The real listing of a stock (Alpaca, by market capitalisation) comes before its HIP-3 perpetuals and before the
  // thin spot pairs of Hyperliquid (its tokenized AAPL), which rank with Bybit and OKX by volume.
  const rank = (m: SymbolMeta) => {
    if (m.source === 'binance') return 0;
    if (m.source === 'hyperliquid') return m.dex ? 2 : !m.spot || (m.volumeUsd ?? 0) >= 1_000_000 ? 0 : 3;
    return m.source === 'alpaca' ? 1 : 3;
  };
  const order = (m: SymbolMeta) => (m as Ranked).order ?? 0;
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ra = rank(a.meta);
    const rb = rank(b.meta);
    if (ra !== rb) return ra - rb;
    if (ra === 1 || ra === 2) return order(a.meta) - order(b.meta);
    return (b.meta.volumeUsd ?? 0) - (a.meta.volumeUsd ?? 0);
  });
  return scored.slice(0, limit).map((s) => s.meta);
}
