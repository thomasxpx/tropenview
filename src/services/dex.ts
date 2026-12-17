import type { KLineBar } from './binance';
import { bucketStart, intervalMs } from '../lib/intervals';
import { readJson, Store, writeJson } from '../lib/store';
import { netJson, netRequest } from './net';

/**
 * On-chain pairs (DEX coins, memecoins): DexScreener finds them and gives the live price, GeckoTerminal the candles.
 *
 * Neither has a socket, and GeckoTerminal allows 30 requests a minute, so:
 *   - candles are asked for on chart open and when scrolling back, cached, and never polled;
 *   - the live price is one DexScreener `pairs` request per chain every 15 s for all the pairs on screen, only while
 *     the tab is visible. The forming bar is built from those prices; when a bar closes (5 minutes and longer) its
 *     final candle is read back from GeckoTerminal once.
 *
 * Symbol id: DEX:<DexScreener chain>:<pool address>. Shown as TradingView shows a DEX pair: ticker
 * FARTCOINSOL_BZC9NZ.USD (base, quote, the first six characters of the pool, priced in USD), exchange
 * "Raydium Solana", description "Fartcoin / Wrapped SOL on Solana (<pool>) in USD".
 */

const DS = 'https://api.dexscreener.com';
const GT = 'https://api.geckoterminal.com/api/v2';

export const DEX_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '12h', '1d'];
const GT_TIMEFRAME: Record<string, [string, number]> = {
  '1m': ['minute', 1], '5m': ['minute', 5], '15m': ['minute', 15], '1h': ['hour', 1], '4h': ['hour', 4], '12h': ['hour', 12], '1d': ['day', 1],
};

/** DexScreener chain id -> [GeckoTerminal network id, the chain's name]. A chain that is not here has no candles. */
export const DEX_CHAINS: Record<string, [string, string]> = {
  solana: ['solana', 'Solana'], ethereum: ['eth', 'Ethereum'], bsc: ['bsc', 'BNB chain'], base: ['base', 'Base'],
  arbitrum: ['arbitrum', 'Arbitrum'], polygon: ['polygon_pos', 'Polygon'], avalanche: ['avax', 'Avalanche'],
  optimism: ['optimism', 'Optimism'], hyperevm: ['hyperevm', 'HyperEVM'], hyperliquid: ['hyperliquid', 'Hyperliquid'],
  sui: ['sui-network', 'Sui'], ton: ['ton', 'TON'], tron: ['tron', 'TRON'], pulsechain: ['pulsechain', 'PulseChain'],
  linea: ['linea', 'Linea'], sonic: ['sonic', 'Sonic'], berachain: ['berachain', 'Berachain'],
  abstract: ['abstract', 'Abstract'], unichain: ['unichain', 'Unichain'], mantle: ['mantle', 'Mantle'], zksync: ['zksync', 'zkSync'],
  scroll: ['scroll', 'Scroll'], cronos: ['cro', 'Cronos'], fantom: ['ftm', 'Fantom'], aptos: ['aptos', 'Aptos'], monad: ['monad', 'Monad'],
  plasma: ['plasma', 'Plasma'], worldchain: ['world-chain', 'World Chain'], seiv2: ['sei-evm', 'Sei'], ink: ['ink', 'Ink'],
  celo: ['celo', 'Celo'], near: ['near', 'NEAR'],
};

const DEX_NAMES: Record<string, string> = {
  uniswap: 'Uniswap', raydium: 'Raydium', orca: 'Orca', meteora: 'Meteora', pumpswap: 'PumpSwap', pumpfun: 'Pump.fun',
  pancakeswap: 'PancakeSwap', aerodrome: 'Aerodrome', sushiswap: 'SushiSwap', camelot: 'Camelot', traderjoe: 'Trader Joe',
  quickswap: 'QuickSwap', curve: 'Curve', balancer: 'Balancer', hyperswap: 'HyperSwap', kittenswap: 'KittenSwap',
  launchlab: 'Raydium LaunchLab', velodrome: 'Velodrome', thena: 'THENA', lfj: 'LFJ', fluid: 'Fluid', cetus: 'Cetus',
  stonfi: 'STON.fi', dedust: 'DeDust', sunswap: 'SunSwap', pulsex: 'PulseX', shadow: 'Shadow', hyperion: 'Hyperion',
};
/** Pool versions TradingView keeps in the exchange name ("Uniswap v3 Ethereum", "Raydium CLMM Solana"). */
const NAMED_LABELS = new Set(['v1', 'v2', 'v3', 'v4', 'CLMM', 'CPMM', 'DLMM']);

/** TradingView's source id of the DEXes whose logo its CDN has (`source/<id>.svg`, each one checked; Meteora and PumpSwap have none). */
const TV_SOURCE: Record<string, string> = {
  'raydium|solana': 'RAYDIUM', 'orca|solana': 'ORCA',
  'uniswap|ethereum|v3': 'UNISWAP3ETH', 'uniswap|ethereum|v2': 'UNISWAP', 'uniswap|base|v3': 'UNISWAP3BASE',
  'uniswap|arbitrum|v3': 'UNISWAP3ARBITRUM', 'uniswap|polygon|v3': 'UNISWAP3POLYGON', 'uniswap|optimism|v3': 'UNISWAP3OPTIMISM',
  'uniswap|bsc|v3': 'UNISWAP3BSC', 'pancakeswap|bsc|v2': 'PANCAKESWAP', 'pancakeswap|bsc|v3': 'PANCAKESWAP3BSC',
  'aerodrome|base': 'AERODROME', 'sushiswap|ethereum': 'SUSHISWAP', 'traderjoe|avalanche': 'TRADERJOE', 'quickswap|polygon': 'QUICKSWAP',
};

interface DexPair {
  /** DEX:<chain>:<pool address> */
  id: string;
  chain: string;
  address: string;
  dexId: string;
  labels: string[];
  base: { symbol: string; name: string; address: string };
  quote: { symbol: string; name: string };
  image?: string;
  at: number;
}

export interface DexQuote {
  price: number;
  changePct: number | null;
  volumeUsd: number | null;
  liquidityUsd: number | null;
  at: number;
}

function dexSymbolId(chain: string, address: string): string {
  return `DEX:${chain}:${address}`;
}

export function splitDexCode(code: string): { chain: string; address: string } {
  const cut = code.indexOf(':');
  return { chain: code.slice(0, cut), address: code.slice(cut + 1) };
}

// ---------------------------------------------------------------------------
// Pair metadata (what a pool is), remembered in this browser
// ---------------------------------------------------------------------------

const PAIRS_KEY = 'openview_dex_pairs_v1';
const MAX_REMEMBERED = 300;
const pairs = new Map<string, DexPair>(Object.entries(readJson<Record<string, DexPair>>(PAIRS_KEY, {})));
/** Bumped whenever a pair becomes known, so the legend and the watchlist row redraw with its name. */
export const dexPairsVersion = new Store<number>(0);
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function remember(pair: DexPair): void {
  const prev = pairs.get(pair.id);
  pairs.set(pair.id, pair);
  if (!prev || prev.base.symbol !== pair.base.symbol || prev.quote.symbol !== pair.quote.symbol || prev.dexId !== pair.dexId) {
    dexPairsVersion.set((v) => v + 1);
  }
  if (saveTimer !== null) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const kept = [...pairs.values()].sort((a, b) => b.at - a.at).slice(0, MAX_REMEMBERED);
    writeJson(PAIRS_KEY, Object.fromEntries(kept.map((p) => [p.id, p])));
  }, 500);
}

export function peekDexPair(id: string): DexPair | null {
  return pairs.get(id) ?? null;
}

function parsePair(raw: any): { pair: DexPair; quote: DexQuote } | null {
  if (!raw || typeof raw.chainId !== 'string' || typeof raw.pairAddress !== 'string' || !raw.baseToken || !raw.quoteToken) return null;
  const price = parseFloat(raw.priceUsd);
  const pair: DexPair = {
    id: dexSymbolId(raw.chainId, raw.pairAddress),
    chain: raw.chainId,
    address: raw.pairAddress,
    dexId: String(raw.dexId || ''),
    labels: Array.isArray(raw.labels) ? raw.labels.map(String) : [],
    base: { symbol: String(raw.baseToken.symbol || '').trim(), name: String(raw.baseToken.name || '').trim(), address: String(raw.baseToken.address || '') },
    quote: { symbol: String(raw.quoteToken.symbol || '').trim(), name: String(raw.quoteToken.name || '').trim() },
    image: typeof raw.info?.imageUrl === 'string' ? raw.info.imageUrl : undefined,
    at: Date.now(),
  };
  if (!pair.base.symbol || !pair.quote.symbol) return null;
  const change = raw.priceChange?.h24;
  return {
    pair,
    quote: {
      price: isFinite(price) ? price : 0,
      changePct: typeof change === 'number' ? change : null,
      volumeUsd: typeof raw.volume?.h24 === 'number' ? raw.volume.h24 : null,
      liquidityUsd: typeof raw.liquidity?.usd === 'number' ? raw.liquidity.usd : null,
      at: Date.now(),
    },
  };
}

const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** How TradingView writes the pair: ticker, description, exchange. */
export function dexNames(pair: DexPair): { ticker: string; description: string; exchange: string; chainName: string; dexName: string; tvSource: string | null } {
  const chainName = DEX_CHAINS[pair.chain]?.[1] ?? pair.chain.charAt(0).toUpperCase() + pair.chain.slice(1);
  const dexName = DEX_NAMES[pair.dexId] ?? pair.dexId.charAt(0).toUpperCase() + pair.dexId.slice(1);
  const label = pair.labels.find((l) => NAMED_LABELS.has(l));
  const address = pair.address.replace(/^0x/i, '');
  const version = pair.labels.find((l) => /^v\d$/.test(l));
  return {
    ticker: `${clean(pair.base.symbol)}${clean(pair.quote.symbol)}_${address.slice(0, 6).toUpperCase()}.USD`,
    description: `${pair.base.name || pair.base.symbol} / ${pair.quote.name || pair.quote.symbol} on ${chainName} (${pair.address}) in USD`,
    exchange: `${dexName}${label ? ` ${label}` : ''} ${chainName}`,
    chainName,
    dexName,
    tvSource: TV_SOURCE[`${pair.dexId}|${pair.chain}${version ? `|${version}` : ''}`] ?? TV_SOURCE[`${pair.dexId}|${pair.chain}`] ?? null,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

interface DexSearchHit {
  pair: DexPair;
  quote: DexQuote;
}

const searchMemo = new Map<string, { at: number; hits: DexSearchHit[] }>();

/** Pairs matching a name, a ticker or a token / pool address (DexScreener returns its 30 best). Cached for a minute. */
export async function searchDexPairs(query: string): Promise<DexSearchHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const key = q.toLowerCase();
  const hit = searchMemo.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.hits;
  const res = await netJson<any>('dexscreener', `${DS}/latest/dex/search?q=${encodeURIComponent(q)}`);
  const hits: DexSearchHit[] = [];
  const seen = new Set<string>();
  for (const raw of res?.pairs ?? []) {
    const parsed = parsePair(raw);
    // Only chains GeckoTerminal has candles for, and pools with a price.
    if (!parsed || !DEX_CHAINS[parsed.pair.chain] || !(parsed.quote.price > 0) || seen.has(parsed.pair.id)) continue;
    seen.add(parsed.pair.id);
    remember(parsed.pair);
    hits.push(parsed);
  }
  if (searchMemo.size > 40) searchMemo.clear();
  searchMemo.set(key, { at: Date.now(), hits });
  return hits;
}

// ---------------------------------------------------------------------------
// Live price: one batched request per chain every 15 s, while the tab is visible
// ---------------------------------------------------------------------------

const POLL_MS = 15_000;
type QuoteListener = (quote: DexQuote) => void;
const watchers = new Map<string, Set<QuoteListener>>();
const lastQuotes = new Map<string, DexQuote>();
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let lastPollAt = 0;
let polling = false;
let visibilityHooked = false;

async function loadPairs(ids: string[]): Promise<void> {
  const byChain = new Map<string, string[]>();
  for (const id of ids) {
    const { chain, address } = splitDexCode(id.slice(4));
    if (!chain || !address) continue;
    if (!byChain.has(chain)) byChain.set(chain, []);
    byChain.get(chain)!.push(address);
  }
  for (const [chain, addresses] of byChain) {
    for (let i = 0; i < addresses.length; i += 30) {
      const res = await netJson<any>('dexscreener', `${DS}/latest/dex/pairs/${chain}/${addresses.slice(i, i + 30).join(',')}`);
      for (const raw of res?.pairs ?? []) {
        const parsed = parsePair(raw);
        if (!parsed) continue;
        remember(parsed.pair);
        if (!(parsed.quote.price > 0)) continue;
        lastQuotes.set(parsed.pair.id, parsed.quote);
        watchers.get(parsed.pair.id)?.forEach((l) => l(parsed.quote));
      }
    }
  }
}

/**
 * One timer for all pairs: the next poll is 15 s after the last one started (0.4 s after the first pair is watched,
 * so pairs that appear together share a request). A hidden tab does not poll; it starts again when it is shown.
 */
function schedulePoll(): void {
  if (!visibilityHooked) {
    visibilityHooked = true;
    document.addEventListener('visibilitychange', schedulePoll);
  }
  if (pollTimer !== null || polling || watchers.size === 0 || document.hidden) return;
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    if (watchers.size === 0 || document.hidden) return;
    polling = true;
    lastPollAt = Date.now();
    try {
      await loadPairs([...watchers.keys()]);
    } catch (err) {
      console.warn('DexScreener price request failed', err);
    } finally {
      polling = false;
      schedulePoll();
    }
  }, Math.max(400, lastPollAt + POLL_MS - Date.now()));
}

/** Live price of a pair, at most one update per 15 s (never while the tab is hidden). */
export function watchDexPair(id: string, listener: QuoteListener): () => void {
  let set = watchers.get(id);
  if (!set) {
    set = new Set();
    watchers.set(id, set);
  }
  set.add(listener);
  const last = lastQuotes.get(id);
  if (last && Date.now() - last.at < POLL_MS + 5000) listener(last);
  schedulePoll();
  return () => {
    const current = watchers.get(id);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) watchers.delete(id);
    if (watchers.size === 0 && pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
}

/** The pair's metadata, asked from DexScreener once when this browser has not seen the pair (a shared layout). */
const pairFlights = new Map<string, Promise<DexPair | null>>();
function ensureDexPair(id: string): Promise<DexPair | null> {
  const known = pairs.get(id);
  if (known) return Promise.resolve(known);
  const flying = pairFlights.get(id);
  if (flying) return flying;
  const flight = loadPairs([id])
    .then(() => pairs.get(id) ?? null)
    .finally(() => pairFlights.delete(id));
  pairFlights.set(id, flight);
  return flight;
}

// ---------------------------------------------------------------------------
// Candles (GeckoTerminal)
// ---------------------------------------------------------------------------

interface CandlePage {
  bars: KLineBar[];
  precision: number;
  hasMore: boolean;
}

const candleCache = new Map<string, { at: number; page: CandlePage }>();

function pricePrecision(price: number): number {
  if (!(price > 0)) return 2;
  // Four significant figures after the leading zeros: 0.08896 -> 6 decimals, 63791 -> 2.
  return Math.max(2, Math.min(10, 4 - Math.floor(Math.log10(price))));
}

async function gtCandles(pair: DexPair, interval: string, limit: number, beforeSec?: number): Promise<KLineBar[]> {
  const tf = GT_TIMEFRAME[interval];
  const network = DEX_CHAINS[pair.chain]?.[0];
  if (!tf || !network) throw new Error(`GeckoTerminal has no ${interval} candles for ${pair.chain}.`);
  let url = `${GT}/networks/${network}/pools/${pair.address}/ohlcv/${tf[0]}?aggregate=${tf[1]}&limit=${Math.max(1, Math.min(limit, 1000))}&currency=usd`;
  // GeckoTerminal has its own idea of a pool's base token: name ours, so the price is the one DexScreener shows.
  url += `&token=${pair.base.address ? encodeURIComponent(pair.base.address) : 'base'}`;
  if (beforeSec) url += `&before_timestamp=${beforeSec}`;
  const { response } = await netRequest('geckoterminal', url);
  if (response.status === 404) throw new Error('GeckoTerminal has no candles for this pool.');
  if (!response.ok) throw new Error(`GeckoTerminal returned ${response.status}`);
  const res = await response.json();
  const list: number[][] = res?.data?.attributes?.ohlcv_list ?? [];
  const seen = new Set<number>();
  const bars: KLineBar[] = [];
  for (const row of list) {
    const timestamp = Number(row[0]) * 1000;
    if (!timestamp || seen.has(timestamp)) continue;
    seen.add(timestamp);
    bars.push({ timestamp, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) });
  }
  bars.sort((a, b) => a.timestamp - b.timestamp);
  return bars;
}

/**
 * Candles in USD ending at `endTime` (default now), newest `limit` bars (1000 per request). The latest page is
 * kept for 30 s, older pages for 10 minutes, so going back and forth between intervals costs no request.
 * Volume is the pool's traded volume in USD.
 */
export async function fetchDexCandles(code: string, interval: string, opts: { endTime?: number; limit?: number } = {}): Promise<CandlePage> {
  const { chain, address } = splitDexCode(code);
  const id = dexSymbolId(chain, address);
  const pair = await ensureDexPair(id);
  if (!pair) throw new Error('DexScreener does not know this pair.');
  const limit = Math.max(1, Math.min(opts.limit ?? 1000, 1000));
  const before = opts.endTime !== undefined ? Math.floor(opts.endTime / 1000) + 1 : undefined;
  const key = `${id}|${interval}|${limit}|${before ?? 'now'}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < (before ? 10 * 60_000 : 30_000)) return hit.page;
  const bars = await gtCandles(pair, interval, limit, before);
  const last = bars[bars.length - 1];
  const page: CandlePage = { bars, precision: pricePrecision(last ? last.close : 0), hasMore: bars.length >= limit };
  if (candleCache.size > 60) candleCache.clear();
  candleCache.set(key, { at: Date.now(), page });
  return page;
}

/**
 * The forming bar, moved by the 15 s price. When a bar of 5 minutes or longer closes, its final candle is read back
 * from GeckoTerminal once (a 15 s sample misses the wicks and has no volume).
 */
export function subscribeDexCandle(code: string, interval: string, onBar: (bar: KLineBar) => void, initialBar?: KLineBar): () => void {
  const { chain, address } = splitDexCode(code);
  const id = dexSymbolId(chain, address);
  let bar: KLineBar | null = initialBar ? { ...initialBar } : null;
  let alive = true;
  const off = watchDexPair(id, (quote) => {
    const price = quote.price;
    const start = bucketStart(quote.at, interval);
    if (bar && start > bar.timestamp) {
      const closed = bar;
      const opened: KLineBar = { timestamp: start, open: closed.close, high: Math.max(closed.close, price), low: Math.min(closed.close, price), close: price, volume: 0 };
      bar = opened;
      const pair = pairs.get(id);
      if (pair && intervalMs(interval) >= 5 * 60_000 && !document.hidden) {
        gtCandles(pair, interval, 3)
          .then((rows) => {
            if (!alive || bar !== opened) return;
            const final = rows.find((r) => r.timestamp === closed.timestamp);
            if (final) onBar(final);
            const live = rows.find((r) => r.timestamp === opened.timestamp);
            if (live) {
              opened.open = live.open;
              opened.high = Math.max(live.high, opened.high);
              opened.low = Math.min(live.low, opened.low);
              opened.volume = live.volume;
            }
            onBar({ ...opened });
          })
          .catch(() => {
            if (alive && bar === opened) onBar({ ...opened });
          });
        return;
      }
    } else if (bar && start === bar.timestamp) {
      bar.close = price;
      if (price > bar.high) bar.high = price;
      if (price < bar.low) bar.low = price;
    } else if (!bar) {
      bar = { timestamp: start, open: price, high: price, low: price, close: price, volume: 0 };
    } else {
      return;
    }
    onBar({ ...bar });
  });
  return () => {
    alive = false;
    off();
  };
}
