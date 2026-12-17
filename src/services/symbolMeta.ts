/** What a symbol id is called and what kind of market it is (`describeSymbol`), per source. */
import { useStore } from '../lib/store';
import { peekHlSpotUniverse, peekHlUniverse } from './hyperliquid';
import { parseBybitTicker } from './bybit';
import { parseOkxInstId } from './okx';
import { DEX_CHAINS, dexNames, dexPairsVersion, peekDexPair, splitDexCode } from './dex';
import { peekUsStock, usStocksVersion } from './alpaca';
import HL_SPOT_TABLE from '../data/hl-spot.json';
import { parseSpreadId } from '../shared/spread';
import { spreadFullName, spreadShortName } from './spreads';
import { peekTvSymbol, tvSymbolsVersion, type TvSearchRow } from './tv';
import { splitTvSymbol, type TvSymbolInfo } from '../shared/tvfeed';
import { type ParsedSymbol, parseSymbolId, type SymbolCategory, type SymbolMeta } from './symbolIds';

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const ASSET_NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano',
  AVAX: 'Avalanche', NEAR: 'NEAR Protocol', SUI: 'Sui', PEPE: 'Pepe', LINK: 'Chainlink', HYPE: 'Hyperliquid',
  TRX: 'TRON', DOT: 'Polkadot', LTC: 'Litecoin', BCH: 'Bitcoin Cash', UNI: 'Uniswap', AAVE: 'Aave', ATOM: 'Cosmos',
  XLM: 'Stellar', XMR: 'Monero', ZEC: 'Zcash', ETC: 'Ethereum Classic', FIL: 'Filecoin', APT: 'Aptos',
  ARB: 'Arbitrum', OP: 'Optimism', INJ: 'Injective', TIA: 'Celestia', SEI: 'Sei', TON: 'Toncoin', SHIB: 'Shiba Inu',
  WIF: 'dogwifhat', BONK: 'Bonk', FLOKI: 'Floki', ENA: 'Ethena', WLD: 'Worldcoin', TAO: 'Bittensor', ONDO: 'Ondo',
  JUP: 'Jupiter', PYTH: 'Pyth Network', RENDER: 'Render', FET: 'Fetch.ai', ICP: 'Internet Computer',
  HBAR: 'Hedera', ALGO: 'Algorand', VET: 'VeChain', MKR: 'Maker', LDO: 'Lido DAO', CRV: 'Curve DAO',
  PUMP: 'Pump.fun', PENGU: 'Pudgy Penguins', TRUMP: 'Official Trump', FARTCOIN: 'Fartcoin', LIT: 'Lighter',
  ZRO: 'LayerZero', VVV: 'Venice', GRAM: 'Gram', POL: 'Polygon', MATIC: 'Polygon', S: 'Sonic', KAS: 'Kaspa',
  STX: 'Stacks', IMX: 'Immutable', GALA: 'Gala', SAND: 'The Sandbox', MANA: 'Decentraland', EIGEN: 'EigenLayer',
  PAXG: 'PAX Gold', USDC: 'USD Coin', FDUSD: 'First Digital USD', USDT: 'TetherUS', EUR: 'Euro', TRY: 'Turkish Lira',
  BRL: 'Brazilian Real', JPY: 'Japanese Yen', GBP: 'British Pound', DAI: 'Dai', TUSD: 'TrueUSD',
  GOLD: 'Gold', SILVER: 'Silver', COPPER: 'Copper', PLATINUM: 'Platinum', PALLADIUM: 'Palladium',
  NATGAS: 'Natural Gas', BRENTOIL: 'Brent Crude Oil', CL: 'WTI Crude Oil', URANIUM: 'Uranium',
  ALUMINIUM: 'Aluminium', CORN: 'Corn', WHEAT: 'Wheat', SP500: 'S&P 500', XYZ100: 'XYZ 100 Index',
  DXY: 'US Dollar Index', VIX: 'Volatility Index', JP225: 'Japan 225', KR200: 'Korea 200', NIFTY: 'Nifty 50',
  IBOV: 'Ibovespa', AAPL: 'Apple', TSLA: 'Tesla', NVDA: 'NVIDIA', MSFT: 'Microsoft', GOOGL: 'Alphabet',
  AMZN: 'Amazon', META: 'Meta Platforms', AMD: 'Advanced Micro Devices', INTC: 'Intel', NFLX: 'Netflix',
  COIN: 'Coinbase', HOOD: 'Robinhood', PLTR: 'Palantir', MSTR: 'Strategy', ORCL: 'Oracle', MU: 'Micron',
  TSM: 'TSMC', BABA: 'Alibaba', COST: 'Costco', LLY: 'Eli Lilly', CRCL: 'Circle', GME: 'GameStop',
  RIVN: 'Rivian', ARM: 'Arm Holdings', ASML: 'ASML', AVGO: 'Broadcom', CRWD: 'CrowdStrike', IBM: 'IBM',
  QCOM: 'Qualcomm', SNAP: 'Snap', RDDT: 'Reddit', DELL: 'Dell', EBAY: 'eBay', ZM: 'Zoom',
};

// Longest suffixes first so "FDUSD" wins over "USD".
const BINANCE_QUOTES = [
  'FDUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD1', 'USDP', 'AEUR', 'EURI', 'BIDR', 'DAI', 'BTC', 'ETH', 'BNB',
  'EUR', 'TRY', 'BRL', 'JPY', 'GBP', 'AUD', 'MXN', 'ARS', 'PLN', 'RON', 'UAH', 'ZAR', 'CZK', 'COP', 'IDR', 'NGN',
  'RUB', 'SOL', 'XRP', 'TRX', 'DOGE', 'DOT', 'VAI', 'PAX',
].sort((a, b) => b.length - a.length);

export function splitBinanceSymbol(symbol: string): { base: string; quote: string } {
  const s = symbol.toUpperCase();
  for (const q of BINANCE_QUOTES) {
    if (s.length > q.length && s.endsWith(q)) return { base: s.slice(0, -q.length), quote: q };
  }
  return { base: s, quote: '' };
}

function assetName(code: string): string {
  if (ASSET_NAMES[code]) return ASSET_NAMES[code];
  // Hyperliquid lists some coins per 1000 units: kPEPE, kSHIB, kBONK.
  if (/^k[A-Z0-9]+$/.test(code)) {
    const inner = code.slice(1);
    return `1000 ${ASSET_NAMES[inner] ?? inner}`;
  }
  if (/^1000[A-Z]+$/.test(code)) {
    const inner = code.slice(4);
    return `1000 ${ASSET_NAMES[inner] ?? inner}`;
  }
  return code;
}

const CATEGORY_TYPE: Record<string, { category: SymbolCategory; label: string }> = {
  crypto: { category: 'crypto', label: 'perp' },
  stocks: { category: 'stocks', label: 'stock perp' },
  preipo: { category: 'stocks', label: 'pre-IPO perp' },
  commodities: { category: 'commodities', label: 'commodity perp' },
  indices: { category: 'indices', label: 'index perp' },
  rates: { category: 'indices', label: 'rates perp' },
  fx: { category: 'fx', label: 'FX perp' },
  other: { category: 'other', label: 'perp' },
};

/**
 * Index perps on the HIP-3 dexes are named after the dex's own product (xyz's "SP500", "XYZ100"); people search them
 * by the index tickers TradingView uses (SPX, NDX…). Those names find them too.
 */
const INDEX_ALIASES: Record<string, string[]> = {
  SP500: ['SPX', 'US500', 'SPY', 'ES', 'S&P 500', 'S&P500'],
  XYZ100: ['NDX', 'NAS100', 'US100', 'QQQ', 'NQ', 'NASDAQ 100', 'NASDAQ100'],
  US500: ['SPX', 'SP500', 'SPY', 'ES'],
  US100: ['NDX', 'NAS100', 'QQQ', 'NQ'],
  US30: ['DJI', 'DJIA', 'YM', 'DOW'],
  JP225: ['NI225', 'NIKKEI'],
};

export function hlMeta(parsed: ParsedSymbol): SymbolMeta {
  const universe = peekHlUniverse();
  const asset = universe?.assets.find((a) => a.coin === parsed.code);
  const name = parsed.dex ? parsed.code.slice(parsed.dex.length + 1) : parsed.code;
  const type = CATEGORY_TYPE[asset?.category ?? (parsed.dex ? 'other' : 'crypto')] ?? CATEGORY_TYPE.other;
  const dexFull = parsed.dex ? universe?.dexes.find((d) => d.name === parsed.dex)?.fullName ?? parsed.dex.toUpperCase() : '';
  const pretty = assetName(name);
  return {
    ...parsed,
    ticker: name,
    base: name,
    quote: 'USD',
    description: `${pretty === name ? name : pretty} / USD perpetual${dexFull ? ` · ${dexFull}` : ''}`,
    exchange: 'Hyperliquid',
    badge: parsed.dex ? `HL · ${parsed.dex.toUpperCase()}` : 'HL',
    tvSource: 'HYPERLIQUID',
    kind: 'perp',
    category: type.category,
    typeLabel: type.label,
    maxLeverage: asset?.maxLeverage,
    aliases: parsed.dex ? INDEX_ALIASES[name.toUpperCase()] : undefined,
  };
}

export function binanceMeta(parsed: ParsedSymbol): SymbolMeta {
  const { base, quote } = splitBinanceSymbol(parsed.code);
  const baseName = assetName(base);
  const quoteName = quote ? assetName(quote) : '';
  return {
    ...parsed,
    ticker: parsed.code,
    base,
    quote,
    description: quote ? `${baseName} / ${quoteName}` : baseName,
    exchange: 'Binance',
    badge: 'BINANCE',
    tvSource: 'BINANCE',
    kind: 'spot',
    category: 'crypto',
    typeLabel: 'spot',
  };
}

const HL_SPOT_NAMES = HL_SPOT_TABLE as unknown as Record<string, [string, string, string]>;
const HL_SPOT_QUOTES = ['USDT', 'USDC', 'USDH', 'USDE'];
const HL_QUOTE_NAMES: Record<string, string> = { USDC: 'USDC', USDT: 'Tether USDt', USDH: 'USDH', USDE: 'USDE' };

/** TradingView's name of a Hyperliquid spot token: USDT0 is USDT, a Unit token goes by its asset (UBTC is BTC). */
function hlSpotTvToken(name: string, fullName: string): string {
  if (name === 'USDT0') return 'USDT';
  return /^Unit /.test(fullName) && /^U[A-Z0-9]+$/.test(name) ? name.slice(1) : name;
}

/**
 * A Hyperliquid spot pair as TradingView lists it (exchange HYPERLIQUID, type spot): HYPE/USDC is HYPEUSDC
 * "Hyperliquid / USDC", UBTC/USDC is BTCUSDC "Bitcoin / USDC", HYPE/USDT0 is HYPEUSDT. The names come from the
 * table generated from TradingView's symbol search (scripts/gen-logoids.mjs); a pair listed since is named by the
 * same rules from Hyperliquid's own metadata.
 */
export function hlSpotMeta(parsed: ParsedSymbol): SymbolMeta {
  const row = HL_SPOT_NAMES[parsed.code];
  const live = peekHlSpotUniverse()?.find((p) => p.coin === parsed.code);
  let ticker = row?.[0] ?? '';
  let description = row?.[1] ?? '';
  if (!ticker && live) {
    const base = hlSpotTvToken(live.base, live.fullName);
    const quote = hlSpotTvToken(live.quote, '');
    ticker = `${base}${quote}`.toUpperCase();
    description = `${base} / ${HL_QUOTE_NAMES[quote] ?? quote}`;
  }
  if (!ticker) {
    ticker = parsed.code.replace('/', '');
    description = parsed.code;
  }
  const quote = HL_SPOT_QUOTES.find((q) => ticker.length > q.length && ticker.endsWith(q)) ?? '';
  const base = quote ? ticker.slice(0, -quote.length) : ticker;
  return {
    ...parsed,
    ticker,
    base,
    quote,
    description,
    exchange: 'Hyperliquid',
    badge: 'HL',
    kind: 'spot',
    category: 'crypto',
    typeLabel: 'spot',
    tvSource: 'HYPERLIQUID',
    logoId: row?.[2] || undefined,
    aliases: live && live.base.toUpperCase() !== base ? [live.base.toUpperCase()] : undefined,
  };
}

/** Bybit as TradingView lists it: "BTCUSDT SPOT", "BTCUSDT Perpetual Contract", "BTCPERP Perpetual Contract" (BTCUSDC.P). */
export function bybitMeta(parsed: ParsedSymbol): SymbolMeta {
  const m = parseBybitTicker(parsed.code);
  const perp = m.category === 'linear';
  return {
    ...parsed,
    ticker: parsed.code,
    base: m.base,
    quote: m.quote,
    description: perp ? `${m.symbol} Perpetual Contract` : `${m.symbol} SPOT`,
    exchange: 'Bybit',
    badge: 'BYBIT',
    kind: perp ? 'perp' : 'spot',
    category: 'crypto',
    typeLabel: perp ? 'perp' : 'spot',
    tvSource: 'BYBIT',
  };
}

/** OKX as TradingView lists it: "Bitcoin/USDT", "BTCUSDT Perpetual Swap Contract". */
export function okxMeta(parsed: ParsedSymbol): SymbolMeta {
  const inst = parseOkxInstId(parsed.code);
  const perp = inst.kind === 'perp';
  return {
    ...parsed,
    ticker: inst.ticker,
    base: inst.base,
    quote: inst.quote,
    description: perp ? `${inst.base}${inst.quote} Perpetual Swap Contract` : `${assetName(inst.base)}/${inst.quote}`,
    exchange: 'OKX',
    badge: 'OKX',
    kind: perp ? 'perp' : 'spot',
    category: 'crypto',
    typeLabel: perp ? 'perp' : 'spot',
    tvSource: 'OKX',
  };
}

/** An on-chain pool as TradingView lists DEX pairs: FARTCOINSOL_BZC9NZ.USD on "Raydium Solana". */
function dexMeta(parsed: ParsedSymbol): SymbolMeta {
  const pair = peekDexPair(parsed.id);
  const { chain, address } = splitDexCode(parsed.code);
  if (!pair) {
    // Not seen in this browser yet (a shared layout): the pool's address until DexScreener has named it.
    const chainName = DEX_CHAINS[chain]?.[1] ?? chain;
    return {
      ...parsed,
      ticker: `${address.replace(/^0x/i, '').slice(0, 6).toUpperCase()}.USD`,
      base: '',
      quote: 'USD',
      description: `Pool ${address} on ${chainName} in USD`,
      exchange: chainName,
      badge: 'DEX',
      kind: 'spot',
      category: 'crypto',
      typeLabel: 'spot',
    };
  }
  const names = dexNames(pair);
  return {
    ...parsed,
    ticker: names.ticker,
    base: pair.base.symbol.toUpperCase(),
    quote: 'USD',
    description: names.description,
    exchange: names.exchange,
    badge: 'DEX',
    kind: 'spot',
    category: 'crypto',
    typeLabel: 'spot',
    tvSource: names.tvSource ?? undefined,
    logoUrl: pair.image,
    aliases: [pair.base.name.toUpperCase(), pair.address.toUpperCase(), pair.base.address.toUpperCase()],
    venueKey: `${pair.dexId}|${pair.chain}|${pair.labels.find((l) => /^v\d$/.test(l)) ?? ''}`,
  };
}

/** TradingView's exchange names of the US listings (its code AMEX covers NYSE Arca, where the ETFs trade). */
const STOCK_EXCHANGES: Record<string, string> = { NASDAQ: 'NASDAQ', NYSE: 'NYSE', AMEX: 'NYSE Arca' };

/** A US stock or ETF from Alpaca, shown under its listing exchange as on TradingView ("Apple Inc.", NASDAQ). */
export function alpacaMeta(parsed: ParsedSymbol): SymbolMeta {
  const stock = peekUsStock(parsed.code);
  const fund = stock?.kind === 'fund';
  return {
    ...parsed,
    ticker: parsed.code,
    base: parsed.code,
    quote: 'USD',
    description: stock?.name ?? parsed.code,
    exchange: stock ? STOCK_EXCHANGES[stock.exchange] ?? stock.exchange : 'Alpaca',
    badge: stock?.exchange ?? 'ALPACA',
    kind: fund ? 'fund' : 'stock',
    category: 'stocks',
    typeLabel: fund ? 'ETF' : 'stock',
    tvSource: stock?.exchange,
    logoId: stock?.logoId || undefined,
  };
}

/** TradingView's symbol types as OpenView's kinds, and the tab of the symbol search they show under. */
const TV_KINDS: Record<string, { kind: SymbolMeta['kind']; category: SymbolCategory }> = {
  stock: { kind: 'stock', category: 'stocks' },
  dr: { kind: 'stock', category: 'stocks' },
  fund: { kind: 'fund', category: 'stocks' },
  structured: { kind: 'fund', category: 'stocks' },
  index: { kind: 'index', category: 'indices' },
  bond: { kind: 'bond', category: 'bonds' },
  economic: { kind: 'economy', category: 'economy' },
  futures: { kind: 'future', category: 'other' },
  forex: { kind: 'forex', category: 'fx' },
  spot: { kind: 'spot', category: 'crypto' },
  swap: { kind: 'perp', category: 'crypto' },
  crypto: { kind: 'spot', category: 'crypto' },
};
/** The typespecs TradingView prints after the type in a result row ("index cfd", "fund etf", "bond government"). */
const TV_TAG_SPECS = new Set(['cfd', 'etf', 'etn', 'mutual', 'trust', 'reit', 'government', 'corporate', 'continuous', 'preferred', 'crypto', 'defi']);

/** TradingView's type tag of a symbol: "index", "index cfd", "stock", "fund etf", "bond government", "economy", "futures". */
function tvTypeTag(type: string, typespecs?: string[]): string {
  if (type === 'economic') return 'economy';
  const spec = (typespecs ?? []).find((s) => TV_TAG_SPECS.has(s));
  return [type, spec].filter(Boolean).join(' ');
}

/**
 * One of TradingView's own symbols, named by what its feed says of it (kept from the last time it was seen, see
 * services/tv.ts): "United States 10 Year Government Bonds Yield" on TVC, "Apple Inc." on Cboe One, listed on NASDAQ.
 */
function tvMeta(parsed: ParsedSymbol, known?: TvSymbolInfo | null): SymbolMeta {
  const info = known ?? peekTvSymbol(parsed.id);
  const { exchange: prefix, name } = splitTvSymbol(parsed.id);
  const type = info?.type ?? '';
  const kinds = TV_KINDS[type] ?? { kind: 'other' as const, category: 'other' as const };
  const ticker = info?.name || name;
  return {
    ...parsed,
    ticker,
    base: ticker,
    // A yield or a rate is in percent, an index in points: no currency then.
    quote: info?.currency ?? (info?.unit === 'PCT' || info?.format === 'percent' ? '%' : ''),
    description: info?.description || ticker,
    exchange: info?.exchange || info?.listedExchange || prefix,
    listedExchange: info?.listedExchange || info?.exchange || prefix,
    badge: prefix,
    kind: kinds.kind,
    category: kinds.category,
    typeLabel: tvTypeTag(type, info?.typespecs) || 'symbol',
    tvSource: info?.sourceId ?? prefix,
    exchangeLogoId: info?.sourceLogoid,
    logoId: info?.logoid,
  };
}

/** A row of TradingView's symbol search as a search result. */
export function tvRowMeta(row: TvSearchRow): SymbolMeta {
  return tvMeta(parseSymbolId(row.symbol), {
    symbol: row.symbol,
    name: row.ticker,
    description: row.description,
    exchange: row.exchange,
    listedExchange: row.exchange,
    type: row.type,
    typespecs: row.typespecs,
    pricescale: 100,
    timezone: 'Etc/UTC',
    delay: 0,
    logoid: row.logoid ?? row.logoids?.[0],
    sourceLogoid: row.sourceLogoid,
    sourceId: row.sourceId,
    currency: row.currency,
  });
}

/** Whether a row of TradingView's search is a crypto market: those stay on the exchanges' own feeds. */
export function isTvCryptoRow(row: TvSearchRow): boolean {
  // A coin's pair stays on the exchanges; TradingView's crypto indexes (CRYPTOCAP:TOTAL2, USDT.D, STABLE.C) are its own.
  if (row.type === 'index' || row.exchange === 'CRYPTOCAP') return false;
  // TradingView's own computed prices (CRYPTO:BTCUSD back to 2009, CRYPTO:ETHUSD to 2015) are no exchange's pair.
  if ((row.typespecs ?? []).includes('synthetic')) return false;
  return row.type === 'spot' || row.type === 'swap' || row.type === 'crypto' || (row.typespecs ?? []).includes('crypto') || (row.typespecs ?? []).includes('defi');
}

/**
 * A spread as TradingView's server describes one (its `resolve_symbol` for "BINANCE:BTCUSDT/BYBIT:ETHUSDT"): name
 * and description are the short expression "BTCUSDT/ETHUSDT", type "spread", and exchange, session and price
 * scale are those of the first symbol.
 */
function spreadMeta(parsed: ParsedSymbol): SymbolMeta {
  const spec = parseSpreadId(parsed.id);
  const first = spec ? describeSymbol(spec.legs[0]) : null;
  const short = spreadShortName(parsed.id);
  return {
    ...parsed,
    ticker: short,
    // No base coin: a spread's volume is the legs' volumes added up, in no one unit.
    base: '',
    quote: '',
    description: short,
    exchange: first?.exchange ?? '',
    badge: first?.badge ?? 'SPREAD',
    kind: 'spread',
    category: first?.category ?? 'other',
    typeLabel: 'spread',
    tvSource: first?.tvSource,
    logoId: first?.logoId,
    logoUrl: first?.logoUrl,
    aliases: spec ? [spreadFullName(parsed.id).toUpperCase()] : undefined,
  };
}

/** Metadata for a symbol id. Works before any network data has loaded. */
export function describeSymbol(id: string): SymbolMeta {
  const parsed = parseSymbolId(id);
  switch (parsed.source) {
    case 'hyperliquid':
      return parsed.spot ? hlSpotMeta(parsed) : hlMeta(parsed);
    case 'bybit':
      return bybitMeta(parsed);
    case 'okx':
      return okxMeta(parsed);
    case 'dex':
      return dexMeta(parsed);
    case 'alpaca':
      return alpacaMeta(parsed);
    case 'tv':
      return tvMeta(parsed);
    case 'spread':
      return spreadMeta(parsed);
    default:
      return binanceMeta(parsed);
  }
}

/**
 * Changes when a symbol's name becomes known after the fact: an on-chain pool named by DexScreener, the US stock
 * listing (a chunk of its own) once it has loaded, or one of TradingView's symbols named by its feed. A component that prints `describeSymbol` reads this, so it draws
 * again with the name.
 */
export function useSymbolMetaVersion(): number {
  return useStore(dexPairsVersion) * 1000 + useStore(usStocksVersion) + useStore(tvSymbolsVersion) * 1_000_000;
}
