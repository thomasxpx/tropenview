import { isSpreadId, SPREAD_PREFIX } from '../shared/spread';
import { isTvSymbolId } from '../shared/tvfeed';

/**
 * Symbol ids: one string names a symbol and the source its data comes from.
 *
 *   "BTCUSDT"               Binance spot (bare ticker, as saved by older versions)
 *   "HL:BTC"                Hyperliquid perp on the main dex
 *   "HL:xyz:AAPL"           Hyperliquid HIP-3 market on builder dex "xyz"
 *   "HL:spot:@107"          Hyperliquid spot pair (the API's coin id; PURR/USDC is "HL:spot:PURR/USDC")
 *   "BYBIT:BTCUSDT"         Bybit spot; "BYBIT:BTCUSDT.P" its USDT perpetual (TradingView's names)
 *   "OKX:BTC-USDT"          OKX spot; "OKX:BTC-USDT-SWAP" its perpetual swap (OKX's instrument id)
 *   "DEX:solana:<pool>"     an on-chain pool (DexScreener chain id and pool address), priced in USD
 *   "ALPACA:AAPL"           a US stock or ETF from Alpaca
 *   "TVC:US10Y"             TradingView's own symbol, from its feed through the box service: any `EXCHANGE:NAME`
 *                           whose exchange is none of the above ("CBOE:VIX", "SP:SPX", "NASDAQ:AAPL", "ECONOMICS:USINTR")
 *   "=XMRUSDT/HL:ZEC"       a spread: "=" and an expression over the ids above (shared/spread.ts, services/spreads.ts)
 */
export type SourceId = 'binance' | 'hyperliquid' | 'bybit' | 'okx' | 'dex' | 'alpaca' | 'tv' | 'spread';
export type SymbolCategory = 'crypto' | 'stocks' | 'commodities' | 'indices' | 'fx' | 'bonds' | 'economy' | 'other';

export interface ParsedSymbol {
  id: string;
  source: SourceId;
  /** Exchange-side name: "BTCUSDT", "BTC", "xyz:AAPL", "@107", "BTC-USDT-SWAP", "solana:<pool>", "AAPL". */
  code: string;
  /** HIP-3 builder dex ('' everywhere else). */
  dex: string;
  /** Hyperliquid only: a spot pair. */
  spot?: boolean;
}

export interface SymbolMeta extends ParsedSymbol {
  /** Ticker shown in the UI, as TradingView writes it: "BTCUSDT", "BTCUSDT.P", "HYPE", "AAPL". */
  ticker: string;
  base: string;
  quote: string;
  description: string;
  /** The exchange as TradingView names it: "Binance", "Hyperliquid", "Bybit", "OKX", "Raydium Solana", "NASDAQ". */
  exchange: string;
  /** Small source badge: "BINANCE", "HL", "HL · XYZ". */
  badge: string;
  kind: 'spot' | 'perp' | 'stock' | 'fund' | 'spread' | 'index' | 'bond' | 'economy' | 'future' | 'forex' | 'other';
  category: SymbolCategory;
  /** Sub-label for the type column: "spot", "perp", "stock perp". */
  typeLabel: string;
  maxLeverage?: number;
  /** 24h volume in USD when known (used to rank search results). */
  volumeUsd?: number;
  /** TradingView's id of the exchange (its logo is `source/<id>.svg` on TradingView's logo CDN). */
  tvSource?: string;
  /** The exchange's logo where TradingView files it elsewhere ("provider/tvc"). */
  exchangeLogoId?: string;
  /** Where the symbol is listed when another venue prices it (NASDAQ for a stock whose bars come from Cboe One). */
  listedExchange?: string;
  /** TradingView's logo id of the symbol when it is known outright ("apple", "crypto/XTVCBTC"). */
  logoId?: string;
  /** A logo from elsewhere (DexScreener's token picture). */
  logoUrl?: string;
  /** Other names the search finds it by (Hyperliquid's UBTC for the pair TradingView calls BTCUSDC). */
  aliases?: string[];
  /** On-chain pools: "<dex>|<chain>|<version>", what the Sources view filters by. */
  venueKey?: string;
}

const HL_PREFIX = 'HL:';
const HL_SPOT_PREFIX = 'HL:spot:';

export function hlSymbolId(coin: string): string {
  return `${HL_PREFIX}${coin}`;
}

export function hlSpotSymbolId(coin: string): string {
  return `${HL_SPOT_PREFIX}${coin}`;
}

const PREFIXES: Array<[string, SourceId]> = [
  ['BYBIT:', 'bybit'],
  ['OKX:', 'okx'],
  ['DEX:', 'dex'],
  ['ALPACA:', 'alpaca'],
];

export function parseSymbolId(id: string): ParsedSymbol {
  if (isSpreadId(id)) return { id, source: 'spread', code: id.slice(SPREAD_PREFIX.length), dex: '' };
  if (id.startsWith(HL_SPOT_PREFIX)) return { id, source: 'hyperliquid', code: id.slice(HL_SPOT_PREFIX.length), dex: '', spot: true };
  if (id.startsWith(HL_PREFIX)) {
    const code = id.slice(HL_PREFIX.length);
    const colon = code.indexOf(':');
    return { id, source: 'hyperliquid', code, dex: colon >= 0 ? code.slice(0, colon) : '' };
  }
  for (const [prefix, source] of PREFIXES) {
    if (id.startsWith(prefix)) return { id, source, code: id.slice(prefix.length), dex: '' };
  }
  if (isTvSymbolId(id)) return { id, source: 'tv', code: id, dex: '' };
  return { id, source: 'binance', code: id.toUpperCase(), dex: '' };
}

export function sourceOf(id: string): SourceId {
  if (isSpreadId(id)) return 'spread';
  if (id.startsWith(HL_PREFIX)) return 'hyperliquid';
  for (const [prefix, source] of PREFIXES) if (id.startsWith(prefix)) return source;
  return isTvSymbolId(id) ? 'tv' : 'binance';
}

const SOURCE_LABELS: Record<SourceId, string> = {
  binance: 'Binance',
  hyperliquid: 'Hyperliquid',
  bybit: 'Bybit',
  okx: 'OKX',
  // The candles of an on-chain pool come from GeckoTerminal.
  dex: 'GeckoTerminal',
  alpaca: 'Alpaca',
  tv: 'TradingView',
  spread: 'This spread',
};

export function sourceLabel(source: SourceId): string {
  return SOURCE_LABELS[source];
}
