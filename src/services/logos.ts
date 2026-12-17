import { describeSymbol } from './symbolMeta';
import LOGO_IDS from '../data/logoids.json';
import LOGO_IDS_EX from '../data/logoids-ex.json';
import { spreadLegs } from '../shared/spread';

/** Coin to TradingView logo id, from TradingView's symbol search (scripts/gen-logoids.mjs): ids are not always
 * `XTVC<ticker>` (Hyperliquid's HYPE is XTVCHYPEH; XTVCHYPE is another coin). */
const COIN_LOGO_IDS = LOGO_IDS as Record<string, string>;
/** Bybit and OKX coins whose logo differs from the table above (the same ticker can be another coin there). */
const EXCHANGE_LOGO_IDS = LOGO_IDS_EX as Record<string, Record<string, string>>;

/**
 * Symbol logos from TradingView's own logo CDN (`s3-symbol-logo.tradingview.com`, plain
 * `<img>` requests, `access-control-allow-origin: *`). Coins use the `crypto/XTVC<COIN>.svg`
 * scheme TradingView's watchlist uses; companies, indices and commodities are filed under a
 * name, so the HIP-3 tickers need the table below. A ticker without an entry, or a file the
 * CDN does not have, falls back to TradingView's letter circle.
 */

const BASE = 'https://s3-symbol-logo.tradingview.com/';

/** HIP-3 equities: ticker to TradingView's logo id (each one checked against the CDN). */
const COMPANIES: Record<string, string> = {
  AAPL: 'apple', TSLA: 'tesla', NVDA: 'nvidia', MSFT: 'microsoft', AMZN: 'amazon', GOOGL: 'alphabet', GOOG: 'alphabet',
  META: 'meta-platforms', COIN: 'coinbase', NFLX: 'netflix', AMD: 'advanced-micro-devices', INTC: 'intel',
  PLTR: 'palantir', MSTR: 'microstrategy', HOOD: 'robinhood', ORCL: 'oracle', BABA: 'alibaba',
  TSM: 'taiwan-semiconductor', GME: 'gamestop', COST: 'costco-wholesale', LLY: 'eli-lilly', MU: 'micron-technology',
  RIVN: 'rivian', AVGO: 'broadcom', IBM: 'international-bus-mach', DELL: 'dell', QCOM: 'qualcomm', ARM: 'arm',
  ASML: 'asml', CRWD: 'crowdstrike', RDDT: 'reddit', MRNA: 'moderna', CVX: 'chevron', EBAY: 'ebay',
  ZM: 'zoom-video-communications', DKNG: 'draftkings', BX: 'blackstone', NOW: 'servicenow', NOK: 'nokia',
  WDC: 'western-digital', AMAT: 'applied-materials', LRCX: 'lam-research', MRVL: 'marvell-tech', GLW: 'corning',
  HIMS: 'hims-and-hers-health', SNDK: 'sandisk', CRWV: 'coreweave', IREN: 'iren', BE: 'bloom-energy',
  ICE: 'intercontinental-exchange', SMSN: 'samsung', SOFTBANK: 'softbank', HYUNDAI: 'hyundai', KIOXIA: 'kioxia',
};

/** Indices, commodities and currencies listed on the HIP-3 dexes. */
const OTHER: Record<string, string> = {
  XYZ100: 'indices/nasdaq-100', NDX: 'indices/nasdaq-100', US100: 'indices/nasdaq-100',
  SP500: 'indices/s-and-p-500', SPX: 'indices/s-and-p-500', US500: 'indices/s-and-p-500',
  JP225: 'indices/nikkei-225', NIFTY: 'indices/nifty-50',
  GOLD: 'metal/gold', SILVER: 'metal/silver', COPPER: 'metal/copper', PLATINUM: 'metal/platinum', PALLADIUM: 'metal/palladium',
  CL: 'crude-oil', BRENTOIL: 'crude-oil', OIL: 'crude-oil', NATGAS: 'natural-gas',
  EUR: 'country/EU', JPY: 'country/JP', GBP: 'country/GB',
};

/** Hyperliquid's "kPEPE" and Binance's "1000PEPE" are PEPE. */
export function logoCoin(base: string): string {
  return base.replace(/^k(?=[A-Z])/, '').replace(/^1000(?=[A-Z])/, '');
}

/** URL of the symbol's logo, or null when TradingView's naming gives no way to tell it. */
export function logoUrl(symbolId: string): string | null {
  // A spread shows the logo of its first symbol (TradingView's lists key a spread's row by that symbol).
  const first = spreadLegs(symbolId)[0];
  if (first) return logoUrl(first);
  const meta = describeSymbol(symbolId);
  // Known outright: a stock's logo from TradingView's screener, a Hyperliquid spot pair's from its symbol search,
  // an on-chain token's picture from DexScreener.
  if (meta.logoId) return `${BASE}${meta.logoId}.svg`;
  if (meta.logoUrl) return meta.logoUrl;
  // TradingView's symbols carry their logo id; one without has none.
  if (meta.source === 'alpaca' || meta.source === 'dex' || meta.source === 'tv') return null;
  const own = EXCHANGE_LOGO_IDS[meta.source]?.[meta.base.toUpperCase()];
  if (own) return `${BASE}${own}.svg`;
  const ticker = meta.ticker.toUpperCase();
  if (meta.source === 'hyperliquid' && meta.dex) {
    // A builder dex lists equities, indices, commodities and a few coins.
    const named = COMPANIES[ticker] ?? OTHER[ticker];
    if (named) return `${BASE}${named}.svg`;
    if (meta.category !== 'crypto') return null;
  }
  const coin = logoCoin(meta.base || meta.ticker).toUpperCase();
  const id = COIN_LOGO_IDS[coin];
  if (id) return `${BASE}${id}.svg`;
  // Not in the table: guessing XTVC<ticker> would show another coin that shares the ticker, so show the letter.
  return null;
}

/** The exchange's own mark on TradingView's logo CDN (`source/BYBIT.svg`), or null when TradingView's id is not known. */
export function exchangeLogoUrl(tvSource: string | undefined): string | null {
  return tvSource ? `${BASE}source/${tvSource}.svg` : null;
}

/** The same by the logo's own path ("source/SP", "provider/tvc": what TradingView's feed names). */
export function exchangeLogoById(logoId: string): string {
  return `${BASE}${logoId}.svg`;
}

/** Logos the CDN answered with an error for: not asked again in this session. */
const missing = new Set<string>();
/** Logos already shown once: drawn at once the next time (the browser has them cached). */
const loaded = new Set<string>();

export const LogoCache = {
  isMissing: (url: string): boolean => missing.has(url),
  isLoaded: (url: string): boolean => loaded.has(url),
  markMissing(url: string): void {
    missing.add(url);
  },
  markLoaded(url: string): void {
    loaded.add(url);
  },
};
