import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CompareMode } from '../lib/indicators';
import { describeSymbol, isTvCryptoRow, tvRowMeta } from '../services/symbolMeta';
import {
  loadSymbolUniverse, matchesSource, matchesTab, resetSymbolUniverse, SEARCH_TABS, SearchSource, searchSymbols,
  SearchTab, searchTag,
} from '../services/symbolUniverse';
import { SourceId, SymbolMeta } from '../services/symbolIds';
import { keepTvSymbol, tvSearch, type TvSearchRow } from '../services/tv';
import { peekHlUniverse } from '../services/hyperliquid';
import { searchDexPairs } from '../services/dex';
import { setAlpacaKeys, testAlpacaKeys, useAlpacaKeys } from '../services/alpaca';
import { exchangeLogoById, exchangeLogoUrl } from '../services/logos';
import { activeList, listSymbols, useWatchlists, Watchlists } from '../services/watchlists';
import { cx, MenuItem, Popover, Spinner, SymbolLogo, toast, useLatest, useLogoPicture } from './ui';
import { TvIcon } from '../tv/Icon';
import { PanelIcon } from '../tv/PanelIcon';
import { getTokenAtPos, isSpread, parseToken, reciprocalText, symbolOfToken, symbolTokenEscapeRe, tokenize, validateTokens, type ExpressionState } from '../shared/spread';
import { EXCHANGE_SOURCES, invalidSpreadId, legFullName, resolveExpressionLive } from '../services/spreads';

/**
 * TradingView's symbol search dialog over every source: Binance, Bybit and OKX, Hyperliquid (spot, perps and the
 * HIP-3 builder dexes), on-chain pools (found through DexScreener as the query is typed) and, once the user has
 * entered Alpaca keys in the Sources view, US stocks and ETFs. Asset tabs, the Sources view, and the
 * add-to-watchlist mode of the watchlist "+".
 */

interface SymbolSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (symbolId: string) => void;
  /** 'watchlist': rows add to / remove from the active list and the dialog stays open. */
  /**
   * 'compare': TradingView's "Compare symbol" dialog. A row adds its symbol to the chart on the same % scale (the
   * buttons on the row: on a price scale of its own, in a pane of its own) and the dialog stays open.
   */
  mode?: 'chart' | 'watchlist' | 'compare';
  /** Watchlist mode: new symbols go below this row. */
  after?: string;
  /** Compare mode: the symbols compared on the chart already ("Added symbols"). */
  compared?: string[];
  onCompare?: (symbolId: string, how: CompareMode) => void;
  onUncompare?: (symbolId: string) => void;
  initialQuery?: string;
  /** The field's text is selected on opening (a spread's expression: typing replaces it). */
  selectQuery?: boolean;
  currentSymbol?: string;
}

/**
 * TradingView's spread operators (symbol search, `spread_operator_button`; icons are its modules 806024, 14333,
 * 221839, 241277, 78498, 633922): the four operators and the power put their sign at the end of the text, the
 * reciprocal rewrites it. A button is live when the text can take it (the dialog's own state machine).
 */
const SPREAD_OPERATORS: Array<{ name: string; title: string; insert?: string; icon: string }> = [
  { name: 'division', title: 'Division', insert: '/', icon: '<path fill="none" stroke="currentColor" stroke-linecap="square" d="M2.5 6.5h9"/><circle fill="currentColor" cx="7" cy="3" r="1"/><circle fill="currentColor" cx="7" cy="10" r="1"/>' },
  { name: 'subtraction', title: 'Subtraction', insert: '-', icon: '<path fill="none" stroke="currentColor" stroke-linecap="square" d="M2.5 6.5h8"/>' },
  { name: 'addition', title: 'Addition', insert: '+', icon: '<path fill="none" stroke="currentColor" stroke-linecap="square" d="M2.5 6.5h8m-4-4v8"/>' },
  { name: 'multiplication', title: 'Multiplication', insert: '*', icon: '<path fill="none" stroke="currentColor" stroke-linecap="square" d="M3 10l7-7M3 3l7 7"/>' },
  { name: 'exponentiation', title: 'Exponentiation', insert: '^', icon: '<path fill="none" stroke="currentColor" stroke-linecap="square" d="M3 7l3.5-3.5L10 7"/>' },
  {
    name: 'reciprocal',
    title: 'Reciprocal',
    icon: '<g fill="none" fill-rule="evenodd" stroke="currentColor"><path stroke-linecap="square" stroke-linejoin="round" d="M3.5 10V2.5L1 5"/><path stroke-linecap="square" d="M1.5 10.5h4"/><path d="M8 12l3-11"/></g>',
  },
];

function operatorDisabled(op: { insert?: string }, state: ExpressionState): boolean {
  if (state.errors.length) return true;
  return op.insert ? state.currentState !== 'var' : state.warnings.length > 0;
}

interface SourceEntry {
  id: SearchSource;
  name: string;
  detail: string;
  group: 'cex' | 'main' | 'hip3' | 'onchain' | 'stocks' | 'tv';
  source: SourceId;
  dex?: string;
  /** TradingView's source id: its logo is on TradingView's logo CDN. */
  tvSource?: string;
  /** The logo where TradingView files it under another path ("provider/tvc"). */
  logoId?: string;
}

/** TradingView's `search_type` for each tab of the dialog; a tab without one asks TradingView nothing. */
const TV_TAB_TYPE: Partial<Record<SearchTab, string>> = { all: '', stocks: 'stocks', funds: 'funds', futures: 'futures', forex: 'forex', indices: 'index', bonds: 'bond', economy: 'economic' };

/** The on-chain venues listed in the Sources view, as TradingView names them ("Raydium on Solana"). */
const ONCHAIN_SOURCES: Array<[string, string, string]> = [
  ['raydium|solana|', 'Raydium on Solana', 'RAYDIUM'],
  ['orca|solana|', 'Orca on Solana', 'ORCA'],
  ['meteora|solana|', 'Meteora on Solana', ''],
  ['pumpswap|solana|', 'PumpSwap on Solana', ''],
  ['uniswap|ethereum|v3', 'Uniswap v3 on Ethereum', 'UNISWAP3ETH'],
  ['uniswap|ethereum|v2', 'Uniswap v2 on Ethereum', 'UNISWAP'],
  ['uniswap|base|v3', 'Uniswap v3 on Base', 'UNISWAP3BASE'],
  ['aerodrome|base|', 'Aerodrome on Base', 'AERODROME'],
  ['uniswap|arbitrum|v3', 'Uniswap v3 on Arbitrum', 'UNISWAP3ARBITRUM'],
  ['pancakeswap|bsc|v2', 'PancakeSwap v2 on BNB chain', 'PANCAKESWAP'],
  ['pancakeswap|bsc|v3', 'PancakeSwap v3 on BNB chain', 'PANCAKESWAP3BSC'],
];

const VENUE_LABEL = { all: 'All exchange types', cex: 'CEX', dex: 'DEX' } as const;
const TYPE_LABEL = { all: 'All types', spot: 'Spot', swap: 'Swap' } as const;

/**
 * The exchange's mark. Binance and Hyperliquid are drawn inline; the others come from TradingView's logo CDN
 * (`source/BYBIT.svg`), with the exchange's initial in a circle until the picture is there or when it has none.
 */
const ExchangeLogo: React.FC<{ source: SourceId; dex?: string; tvSource?: string; logoId?: string; name?: string; size?: number }> = ({ source, dex, tvSource, logoId, name, size = 20 }) => {
  const url = source === 'binance' || source === 'hyperliquid' ? null : logoId ? exchangeLogoById(logoId) : exchangeLogoUrl(tvSource);
  const { state, picture } = useLogoPicture(url);
  if (source === 'binance') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="flex-none">
        <circle cx="10" cy="10" r="10" fill="#f0b90b" />
        <path
          fill="#131313"
          d="M10 4.2 7.6 6.6l.9.9L10 6l1.5 1.5.9-.9L10 4.2Zm-3.9 3.9-.9.9.9.9.9-.9-.9-.9Zm7.8 0-.9.9.9.9.9-.9-.9-.9ZM10 8.1 8.1 10l1.9 1.9 1.9-1.9L10 8.1Zm-2.4 4.4-.9.9L10 15.800l3.300-3.300-.9-.9L10 14l-1.500-1.500Z"
        />
      </svg>
    );
  }
  if (source === 'hyperliquid') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="flex-none">
        <circle cx="10" cy="10" r="10" fill={dex ? '#1d3b36' : '#0f2e2a'} />
        <path
          fill="#97fce4"
          d="M16 9.800c0 2.100-.9 3.500-2.200 3.500-1.500 0-2-1.300-2.700-2.400-.4-.6-.7-1-1.100-1-.4 0-.7.4-1.100 1-.7 1.100-1.200 2.400-2.700 2.400C4.900 13.300 4 11.900 4 9.800 4 8 4.700 6.700 5.800 6.700c1.300 0 1.900 1.300 2.600 2.300.5.800 1 1.300 1.600 1.300s1.100-.5 1.600-1.300c.7-1 1.300-2.300 2.600-2.300C15.300 6.700 16 8 16 9.800Z"
        />
      </svg>
    );
  }
  return (
    <span className="tv-logo" style={{ width: size, height: size, minWidth: size, fontSize: 11 }} data-testid="exchange-logo" data-logo={state} aria-hidden="true">
      {state === 'missing' && (name ?? tvSource ?? '?').charAt(0).toUpperCase()}
      {picture}
    </span>
  );
};

function sourcesOf(universe: SymbolMeta[], stocksOn: boolean): SourceEntry[] {
  const out: SourceEntry[] = [];
  const counts = new Map<string, number>();
  for (const m of universe) {
    const key = m.source === 'hyperliquid' ? (m.dex ? `dex:${m.dex}` : 'hl-main') : m.source;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.has('binance')) out.push({ id: 'binance', name: 'Binance', detail: 'Binance · spot', group: 'cex', source: 'binance' });
  if (counts.has('bybit')) out.push({ id: 'bybit', name: 'Bybit', detail: 'Bybit · spot and perpetuals', group: 'cex', source: 'bybit', tvSource: 'BYBIT' });
  if (counts.has('okx')) out.push({ id: 'okx', name: 'OKX', detail: 'OKX · spot and perpetual swaps', group: 'cex', source: 'okx', tvSource: 'OKX' });
  if (counts.has('hl-main')) out.push({ id: 'hl-main', name: 'Hyperliquid', detail: 'Hyperliquid · spot and perpetuals', group: 'main', source: 'hyperliquid' });
  const dexes = peekHlUniverse()?.dexes ?? [];
  [...counts.keys()]
    .filter((k) => k.startsWith('dex:'))
    .forEach((k) => {
      const dex = k.slice(4);
      const full = dexes.find((d) => d.name === dex)?.fullName;
      out.push({ id: k, name: `Hyperliquid ${dex.toUpperCase()}`, detail: full && full.toLowerCase() !== dex.toLowerCase() ? full : `HIP-3 · ${dex}`, group: 'hip3', source: 'hyperliquid', dex });
    });
  // On-chain pools are found as the query is typed (DexScreener), so they are listed whatever the universe holds.
  out.push({ id: 'onchain', name: 'All DEXes', detail: 'On-chain pools · every chain', group: 'onchain', source: 'dex' });
  for (const [key, name, tvSource] of ONCHAIN_SOURCES) out.push({ id: `onchain:${key}`, name, detail: 'DEX', group: 'onchain', source: 'dex', tvSource: tvSource || undefined });
  out.push({ id: 'alpaca', name: 'Alpaca', detail: stocksOn ? 'US stocks and ETFs · IEX' : 'US stocks and ETFs · off until API keys are added', group: 'stocks', source: 'alpaca' });
  // TradingView's own feed, read by the box: every exchange it carries, found as the query is typed.
  out.push({ id: 'tv', name: 'TradingView', detail: 'Indices, yields, stocks, ETFs, futures, forex, economy', group: 'tv', source: 'tv', logoId: 'provider/tvc' });
  return out;
}

function sourceName(source: SearchSource, entries: SourceEntry[]): string {
  if (source === 'all') return 'All sources';
  if (source === 'hyperliquid') return 'Hyperliquid';
  return entries.find((e) => e.id === source)?.name ?? 'All sources';
}

/** A pool or token address (EVM hex, or base58 of a Solana key): only DexScreener can answer it. */
const looksLikeAddress = (q: string) => /^0x[0-9a-fA-F]{6,}$/.test(q) || /^[1-9A-HJ-NP-Za-km-z]{30,}$/.test(q);

/**
 * Alpaca's API keys: entered here, kept only in this browser's localStorage and sent only to Alpaca. The keys are
 * tried with one small request before they are saved.
 */
const AlpacaKeysForm: React.FC<{ onChange: () => void }> = ({ onChange }) => {
  const keys = useAlpacaKeys();
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const next = { keyId: keyId.trim(), secret: secret.trim() };
    if (!next.keyId || !next.secret) {
      setError('Enter both the key ID and the secret key.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await testAlpacaKeys(next);
      setAlpacaKeys(next);
      setKeyId('');
      setSecret('');
      onChange();
      toast('Alpaca connected: US stocks and ETFs are in the symbol search.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Alpaca could not be reached.');
    } finally {
      setBusy(false);
    }
  };
  const field = 'h-[34px] min-w-0 flex-1 rounded-lg border border-tv-border bg-transparent px-[10px] text-[14px] text-tv-text outline-none placeholder:text-tv-faint focus:border-[#2962ff]';
  return (
    <div className="mx-5 mb-2 mt-[6px] rounded-lg border border-tv-line px-3 py-[10px]" data-testid="alpaca-keys" data-state={keys ? 'on' : 'off'}>
      {keys ? (
        <div className="flex items-center gap-3 text-[13px] text-tv-dim">
          <span className="min-w-0 flex-1 truncate" data-testid="alpaca-status">
            On · key {keys.keyId.slice(0, 4)}… is stored in this browser only
          </span>
          <button
            type="button"
            className="tv-secondary"
            data-testid="alpaca-remove"
            onClick={() => {
              setAlpacaKeys(null);
              onChange();
              toast('Alpaca keys removed from this browser.');
            }}
          >
            Remove keys
          </button>
        </div>
      ) : (
        <>
          <div className="mb-[8px] text-[13px] leading-[18px] text-tv-dim" data-testid="alpaca-status">
            Off. Stocks come from Alpaca's market data API (free plan, IEX feed) and need your own API key pair. It is stored only in this browser and sent only to Alpaca.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className={field} placeholder="API key ID" value={keyId} spellCheck={false} autoComplete="off" data-testid="alpaca-key-id" onChange={(e) => setKeyId(e.target.value)} />
            <input className={field} placeholder="Secret key" type="password" value={secret} spellCheck={false} autoComplete="off" data-testid="alpaca-secret" onChange={(e) => setSecret(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
            <button type="button" className="tv-secondary" disabled={busy} data-testid="alpaca-save" onClick={() => void save()}>
              {busy ? 'Checking…' : 'Connect'}
            </button>
          </div>
          {error && (
            <div className="mt-[6px] text-[13px] text-tv-down" data-testid="alpaca-error">
              {error}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/** The ticker with the typed part in TradingView's blue. */
const Highlight: React.FC<{ text: string; query: string }> = ({ text, query }) => {
  const q = query.trim().toUpperCase();
  const at = q ? text.toUpperCase().indexOf(q) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="text-[#2962ff]">{text.slice(at, at + q.length)}</span>
      {text.slice(at + q.length)}
    </>
  );
};

const FilterPill: React.FC<{ label: string; testId: string; active?: boolean; onClick: (el: HTMLButtonElement) => void }> = ({ label, testId, active, onClick }) => (
  <button
    type="button"
    data-testid={testId}
    data-active={active || undefined}
    onClick={(e) => onClick(e.currentTarget)}
    className={cx(
      'flex h-[28px] flex-none items-center gap-[2px] rounded-full pl-[12px] pr-[6px] text-[14px] max-md:h-9',
      active ? 'bg-tv-active text-tv-text' : 'bg-tv-hover text-tv-dim hover:bg-tv-active'
    )}
  >
    <span className="whitespace-nowrap">{label}</span>
    <PanelIcon name="search/pillArrow" size={18} />
  </button>
);

/** TradingView's Compare dialog: the three places a symbol can be added to (its own labels). */
const COMPARE_ACTIONS: Array<{ how: CompareMode; label: string }> = [
  { how: 'percent', label: 'Same % scale' },
  { how: 'scale', label: 'New price scale' },
  { how: 'pane', label: 'New pane' },
];

const CLOSE_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 17 17" width="17" height="17" fill="none" aria-hidden="true">
    <path stroke="currentColor" strokeWidth="1.2" d="m1.5 1.5 14 14m0-14-14 14" />
  </svg>
);

export const SymbolSearchModal: React.FC<SymbolSearchModalProps> = ({ open, onClose, onSelect, mode = 'chart', after, initialQuery = '', selectQuery, currentSymbol, compared, onCompare, onUncompare }) => {
  const [query, setQuery] = useState(initialQuery);
  const [tab, setTab] = useState<SearchTab>('all');
  const [source, setSource] = useState<SearchSource>('all');
  const [type, setType] = useState<'all' | 'spot' | 'swap'>('all');
  const [venue, setVenue] = useState<'all' | 'cex' | 'dex'>('all');
  const [view, setView] = useState<'results' | 'sources'>('results');
  const [sourceQuery, setSourceQuery] = useState('');
  const [universe, setUniverse] = useState<SymbolMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [pillMenu, setPillMenu] = useState<{ kind: 'type' | 'venue'; anchor: HTMLElement } | null>(null);
  // Spread expressions (TradingView's symbol search): the operator buttons, and where the caret is in the text.
  const [spreadOps, setSpreadOps] = useState(false);
  const [caret, setCaret] = useState(initialQuery.length);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lists = useWatchlists();
  const alpacaKeys = useAlpacaKeys();
  // On-chain pools matching the query (DexScreener), fetched 450 ms after the last key stroke.
  const [dexHits, setDexHits] = useState<{ query: string; rows: SymbolMeta[] } | null>(null);
  const [dexBusy, setDexBusy] = useState(false);
  // TradingView's own symbols matching the query (its symbol search through the box), 250 ms after the last key stroke.
  const [tvHits, setTvHits] = useState<{ key: string; rows: TvSearchRow[] } | null>(null);
  const [tvBusy, setTvBusy] = useState(false);
  /** Enter was pressed while TradingView's answer for the text was on its way: the pick waits for it. */
  const enterWaits = useRef(false);
  const inList = useMemo(() => new Set(listSymbols(activeList(lists))), [lists]);
  const comparedSet = useMemo(() => new Set(compared ?? []), [compared]);
  // Symbols added in this session go one below the other, starting under the row the dialog was opened from.
  const lastAdded = useRef<string | undefined>(after);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setCaret(initialQuery.length);
    setSpreadOps(false);
    setHighlight(0);
    setView('results');
    setSourceQuery('');
    lastAdded.current = after;
    if (selectQuery) window.requestAnimationFrame(() => inputRef.current?.select());
  }, [open, initialQuery, after, selectQuery]);

  // The symbol list: on opening, on "Try again", and when the Alpaca keys change (the dialog stays where it is).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    loadSymbolUniverse()
      .then((data) => {
        if (!cancelled) setUniverse(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'The symbol list could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, attempt]);

  // An expression is searched one operand at a time: the one under the caret (TradingView's `getTokenAtPos`).
  const tokens = useMemo(() => tokenize(query), [query]);
  const spreadMode = isSpread(tokens);
  const operand = spreadMode ? getTokenAtPos(tokens, Math.min(caret, query.length)) : null;
  const typed = spreadMode ? (operand && operand.type !== 'number' ? symbolOfToken(operand).replace(/^'/, '') : '') : query;
  // "BINANCE:XM" looks for XM on Binance: an exchange in front of the operand is the source to search.
  const [typedExchange, typedName] = parseToken({ value: typed.trim() });
  const prefixSource = typedExchange && typedName !== undefined ? EXCHANGE_SOURCES[typedExchange.toUpperCase()] : undefined;
  // TradingView writes a Hyperliquid perpetual "<COIN>USDC.P"; here it is listed by its coin.
  const searchText = prefixSource ? (prefixSource === 'hyperliquid' ? (typedName ?? '').replace(/(USDC|USD)?\.P$/i, '') : typedName ?? '') : typed;
  const listed = useMemo(
    () =>
      universe
        ? searchSymbols(universe, searchText, { tab, source: prefixSource ?? source, type: tab === 'crypto' ? type : 'all', venue: tab === 'crypto' ? venue : 'all', limit: 120 })
        : [],
    [universe, searchText, prefixSource, tab, source, type, venue]
  );
  // On-chain pools are spot crypto on a DEX: asked for only where such a row could show.
  const wantsDex =
    open &&
    (tab === 'all' || tab === 'crypto') &&
    (source === 'all' || source.startsWith('onchain')) &&
    (tab !== 'crypto' || (type !== 'swap' && venue !== 'cex')) &&
    !prefixSource &&
    searchText.trim().length >= 2;
  useEffect(() => {
    if (!wantsDex) {
      setDexBusy(false);
      return;
    }
    const q = searchText.trim();
    let cancelled = false;
    setDexBusy(true);
    const timer = window.setTimeout(() => {
      searchDexPairs(q)
        .then((hits) => {
          if (cancelled) return;
          setDexHits({
            query: q,
            rows: hits.map((h) => ({ ...describeSymbol(h.pair.id), volumeUsd: h.quote.volumeUsd ?? undefined })),
          });
        })
        .catch((err) => {
          if (!cancelled) console.warn('DexScreener search failed', err);
        })
        .finally(() => {
          if (!cancelled) setDexBusy(false);
        });
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [wantsDex, searchText]);
  // TradingView's symbols: asked for where such a row could show. "TVC:US1" looks for US1 on TVC, as on TradingView.
  const tvType = TV_TAB_TYPE[tab];
  const tvExchange = typedExchange && typedName !== undefined && !prefixSource ? typedExchange.toUpperCase() : '';
  const tvText = (tvExchange ? typedName ?? '' : searchText).trim();
  const wantsTv =
    open &&
    tvType !== undefined &&
    (source === 'all' || source === 'tv') &&
    !prefixSource &&
    !looksLikeAddress(tvText) &&
    (tvText.length >= 1 || source === 'tv' || tab === 'indices' || tab === 'bonds' || tab === 'economy' || tab === 'forex');
  const tvKey = `${tvText.toUpperCase()}|${tvType ?? ''}|${tvExchange}`;
  useEffect(() => {
    if (!wantsTv) {
      setTvBusy(false);
      return;
    }
    let cancelled = false;
    setTvBusy(true);
    const timer = window.setTimeout(() => {
      tvSearch(tvText, tvType ?? '', tvExchange)
        .then((rows) => {
          if (!cancelled) setTvHits({ key: tvKey, rows });
        })
        .catch((err) => {
          // The box service is away or TradingView's search is paused: the exchanges' own rows stay.
          if (!cancelled) console.warn("TradingView's symbol search failed", err);
        })
        .finally(() => {
          if (!cancelled) setTvBusy(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [wantsTv, tvKey, tvText, tvType, tvExchange]);
  const results = useMemo(() => {
    const pools = wantsDex && dexHits && dexHits.query === searchText.trim() ? dexHits.rows.filter((m) => matchesSource(m, source)) : [];
    const have = new Set(listed.map((m) => m.id));
    const extra = pools.filter((m) => !have.has(m.id));
    // An address can only be a pool or its token: those rows lead. Otherwise the exchanges' rows come first.
    const own = pools.length === 0 ? listed : looksLikeAddress(searchText.trim()) ? [...extra, ...listed] : [...listed, ...extra];
    const rows = wantsTv && tvHits && tvHits.key === tvKey ? tvHits.rows : [];
    if (rows.length === 0) return own;
    // Crypto stays on the exchanges' own feeds; the rest of TradingView's rows are its own symbols. They lead when
    // TradingView's first hit is one of them (SPX, VIX, US10Y, DXY), as on tradingview.com, and follow the
    // exchanges' rows when its first hit is a coin's pair on an exchange. TradingView's own computed price of a coin
    // (CRYPTO:BTCUSD, the chart back to 2009) is one of its own symbols: as its first hit for "BTC" it leads, with the
    // exchanges' pairs after it.
    const theirs = rows.filter((r) => !isTvCryptoRow(r)).map(tvRowMeta).filter((m) => tab === 'all' || matchesTab(m, tab));
    if (source === 'tv' || own.length === 0) return theirs;
    if (isTvCryptoRow(rows[0])) return [...own, ...theirs];
    // TradingView lists every exchange's symbol of that name (fifty rows for SPX): its first hit and the next ones
    // of the same name and type lead (SP:SPX, TVC:SPX), then the exchanges' own rows (the xyz perp, the memecoin),
    // then the rest of TradingView's.
    const top = rows[0];
    const lead = theirs.filter((m, i) => i === 0 || (m.ticker.toUpperCase() === top.ticker.toUpperCase() && m.typeLabel.split(' ')[0] === top.type)).slice(0, 3);
    const leading = new Set(lead.map((m) => m.id));
    return [...lead, ...own, ...theirs.filter((m) => !leading.has(m.id))];
  }, [listed, dexHits, wantsDex, searchText, source, wantsTv, tvHits, tvKey, tab]);
  const sources = useMemo(() => (universe ? sourcesOf(universe, !!alpacaKeys) : []), [universe, alpacaKeys]);

  useEffect(() => {
    // An expression is sent as typed: no row is picked for it (TradingView's selected index of -1).
    setHighlight(spreadMode ? -1 : 0);
    listRef.current?.scrollTo({ top: 0 });
  }, [query, spreadMode, tab, source, type, venue]);

  const viewRef = useLatest(view);
  const closeRef = useLatest(onClose);
  const chooseRef = useRef<(meta: SymbolMeta) => void>(() => {});
  useEffect(() => {
    if (tvBusy || !enterWaits.current) return;
    enterWaits.current = false;
    const pick = results[Math.max(0, highlight)];
    if (pick) chooseRef.current(pick);
  }, [tvBusy, results, highlight]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.tv-menu')) return;
      if (viewRef.current === 'sources') setView('results');
      else closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, viewRef, closeRef]);

  if (!open) return null;

  /** A row picked while an expression is typed stands in for the operand under the caret (TradingView's `Lt`). */
  const insertOperand = (meta: SymbolMeta) => {
    const input = inputRef.current;
    const at = Math.min(input?.selectionStart ?? caret, query.length);
    const token = getTokenAtPos(tokens, at);
    const full = legFullName(meta.id);
    const name = symbolTokenEscapeRe.test(full) ? `'${full}'` : full;
    const from = token ? token.offset : at;
    const to = token ? token.offset + token.value.length : at;
    const next = query.slice(0, from) + name + query.slice(to);
    setQuery(next);
    setCaret(from + name.length);
    window.requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(from + name.length, from + name.length);
    });
  };

  /** Enter on an expression: it becomes the chart's symbol (or a row of the list) as it stands. */
  const submitExpression = async () => {
    if (!universe) return;
    const made = await resolveExpressionLive(query, universe);
    if (mode === 'watchlist') {
      if (!made.ok) {
        toast(`Invalid symbol: ${made.error}`, 'error');
        return;
      }
      if (!inList.has(made.id)) Watchlists.addSymbol(made.id, { after: lastAdded.current });
      onClose();
      return;
    }
    if (mode === 'compare') {
      if (!made.ok) {
        toast(`Invalid symbol: ${made.error}`, 'error');
        return;
      }
      onCompare?.(made.id, 'percent');
      return;
    }
    // TradingView hands whatever was typed to the chart, which says "Invalid symbol" for what its server refuses.
    if (!made.ok) toast(`Invalid symbol: ${made.error}`, 'error');
    onSelect(made.ok ? made.id : invalidSpreadId(query));
    onClose();
  };

  const pressOperator = (op: (typeof SPREAD_OPERATORS)[number]) => {
    const next = op.insert ? query + op.insert : reciprocalText(query);
    setQuery(next);
    setCaret(next.length);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.length, next.length);
    });
  };

  const choose = (meta: SymbolMeta) => {
    // A symbol of TradingView's picked from its search: its name and exchange are kept for the next visit.
    if (meta.source === 'tv') keepTvSymbol(meta.id);
    if (spreadMode) {
      insertOperand(meta);
      return;
    }
    if (mode === 'watchlist') {
      if (inList.has(meta.id)) Watchlists.removeSymbol(meta.id);
      else {
        Watchlists.addSymbol(meta.id, { after: lastAdded.current });
        lastAdded.current = meta.id;
      }
      return;
    }
    if (mode === 'compare') {
      // The row itself: on the main symbol's scale in percent; a row that is on the chart already comes off it.
      if (comparedSet.has(meta.id)) onUncompare?.(meta.id);
      else onCompare?.(meta.id, 'percent');
      return;
    }
    onSelect(meta.id);
    onClose();
  };
  /** One of the three buttons of a row of the Compare dialog. */
  const compareAs = (meta: SymbolMeta, how: CompareMode) => {
    if (meta.source === 'tv') keepTvSymbol(meta.id);
    onCompare?.(meta.id, how);
  };

  chooseRef.current = choose;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(results.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (spreadMode) {
        submitExpression();
        return;
      }
      // TradingView's rows for this text are on their way and may lead the list: the pick waits for them.
      if (wantsTv && tvBusy) {
        enterWaits.current = true;
        return;
      }
      const pick = results[highlight];
      if (pick) choose(pick);
    }
  };
  const readCaret = (e: React.SyntheticEvent<HTMLInputElement>) => {
    const at = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
    if (at !== caret) setCaret(at);
  };
  const expression = validateTokens(tokens);

  const pickTab = (next: SearchTab) => {
    setTab(next);
    setSource('all');
    setType('all');
    setVenue('all');
    inputRef.current?.focus();
  };

  const sq = sourceQuery.trim().toLowerCase();
  const shownSources = sources.filter((s) => !sq || s.name.toLowerCase().includes(sq) || s.detail.toLowerCase().includes(sq));
  const sourceGroups: Array<{ title: string; items: SourceEntry[] }> = [
    { title: 'Cryptocurrency', items: shownSources.filter((s) => s.group === 'cex' || s.group === 'main') },
    { title: 'Hyperliquid HIP-3 dexes', items: shownSources.filter((s) => s.group === 'hip3') },
    { title: 'DEX', items: shownSources.filter((s) => s.group === 'onchain') },
    { title: 'Stocks', items: shownSources.filter((s) => s.group === 'stocks') },
    { title: 'Indices, bonds, stocks, economy', items: shownSources.filter((s) => s.group === 'tv') },
  ].filter((g) => g.items.length > 0);
  const pickSource = (id: SearchSource) => {
    setSource(id);
    setView('results');
    setSourceQuery('');
  };
  const tabLabel = SEARCH_TABS.find((t) => t.id === tab)?.label ?? 'All';

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center max-md:items-stretch"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'watchlist' ? 'Add symbol' : mode === 'compare' ? 'Compare symbol' : 'Symbol search'}
        data-testid="symbol-search"
        data-mode={mode}
        data-view={view}
        className="tv-dialog flex w-full flex-col overflow-hidden max-md:h-full max-md:rounded-none max-md:border-0 md:h-[680px] md:max-h-[calc(100vh-40px)] md:w-[840px]"
      >
        {view === 'sources' ? (
          <>
            <div className="flex h-[62px] flex-none items-center pl-[17px] pr-5">
              <button
                type="button"
                className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg text-tv-dim hover:bg-tv-hover"
                aria-label="Back"
                data-testid="sources-back"
                onClick={() => setView('results')}
              >
                <PanelIcon name="search/back" size={18} />
              </button>
              <h2 className="ml-[17px] text-[20px] font-semibold leading-7 text-tv-dim">Sources</h2>
            </div>
            <div className="relative flex-none border-b border-tv-line">
              <PanelIcon name="search/icon" size={28} className="pointer-events-none absolute left-[13px] top-1/2 -translate-y-1/2 text-tv-dim" />
              <input
                autoFocus
                type="text"
                placeholder="Search"
                value={sourceQuery}
                spellCheck={false}
                autoComplete="off"
                data-testid="sources-search"
                onChange={(e) => setSourceQuery(e.target.value)}
                className="h-[44px] w-full bg-transparent pl-[47px] pr-5 text-[16px] text-tv-dim outline-none placeholder:text-tv-faint focus:outline-none focus-visible:outline-none"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-3 pt-[14px]" data-testid="sources-list">
              <div className="grid grid-cols-2 px-3 max-md:grid-cols-1">
                <button
                  type="button"
                  data-testid="source-row"
                  data-source="all"
                  data-selected={source === 'all' || undefined}
                  onClick={() => pickSource('all')}
                  className={cx('flex h-[46px] items-center gap-3 rounded-lg px-2 text-left text-[14px]', source === 'all' ? 'bg-tv-white text-black' : 'text-tv-dim hover:bg-tv-hover')}
                >
                  <PanelIcon name="search/globe" size={18} className="mx-[3px] flex-none" />
                  All sources
                </button>
              </div>
              {sourceGroups.map((group) => (
                <div key={group.title}>
                  <div className="flex h-[24px] items-start pl-5 pt-0 text-[11px] uppercase tracking-[0.4px] text-tv-muted mt-[24px]">{group.title}</div>
                  <div className="grid grid-cols-2 px-3 max-md:grid-cols-1">
                    {group.items.map((s) => {
                      const selected = source === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          data-testid="source-row"
                          data-source={s.id}
                          data-selected={selected || undefined}
                          onClick={() => pickSource(s.id)}
                          className={cx('flex h-[46px] min-w-0 items-center gap-3 rounded-lg px-2 text-left', selected ? 'bg-tv-white text-black' : 'text-tv-dim hover:bg-tv-hover')}
                        >
                          <span className="mx-[2px] flex-none">
                            <ExchangeLogo source={s.source} dex={s.dex} tvSource={s.tvSource} logoId={s.logoId} name={s.name} size={20} />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-[14px] leading-[22px]">{s.name}</span>
                            <span className={cx('block truncate text-[11px] leading-[14px]', selected ? 'text-[#4a4a4a]' : 'text-tv-muted')}>{s.detail}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {group.title === 'Stocks' && (
                    <AlpacaKeysForm
                      onChange={() => {
                        // Stocks appear in, or leave, the symbol list.
                        resetSymbolUniverse();
                        if (source === 'alpaca') setSource('all');
                        setAttempt((a) => a + 1);
                      }}
                    />
                  )}
                </div>
              ))}
              {universe && sourceGroups.length === 0 && <div className="px-5 py-10 text-center text-[14px] text-tv-muted">No sources match your search.</div>}
            </div>
          </>
        ) : (
          <>
            {mode === 'compare' && (
              <div className="flex h-[58px] flex-none items-center justify-between pl-5 pr-[14px]">
                <h2 className="text-[20px] font-semibold leading-7 text-tv-text" data-testid="compare-title">
                  Compare symbol
                </h2>
                <button
                  type="button"
                  className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg text-tv-dim hover:bg-tv-hover"
                  aria-label="Close"
                  data-testid="compare-close"
                  onClick={onClose}
                >
                  {CLOSE_ICON}
                </button>
              </div>
            )}
            <div className={cx('relative flex h-[62px] flex-none items-center border-b border-tv-line pl-5 pr-5', mode === 'compare' && 'border-t')}>
              <PanelIcon name="search/icon" size={28} className="pointer-events-none flex-none text-tv-dim" />
              <input
                ref={inputRef}
                autoFocus
                type="text"
                inputMode="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="Symbol or name"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setCaret(e.target.selectionStart ?? e.target.value.length);
                }}
                onKeyDown={onKeyDown}
                onKeyUp={readCaret}
                onClick={readCaret}
                onSelect={readCaret}
                data-spread={spreadMode || undefined}
                data-testid="symbol-search-input"
                className="ml-1 h-[34px] min-w-0 flex-1 bg-transparent text-[16px] uppercase text-tv-dim outline-none placeholder:normal-case placeholder:text-tv-faint focus:outline-none focus-visible:outline-none"
              />
              {query && (
                <button
                  type="button"
                  className="mr-1 flex h-[28px] w-[28px] flex-none items-center justify-center rounded-lg text-tv-muted hover:bg-tv-hover hover:text-tv-text"
                  aria-label="Clear"
                  data-testid="symbol-search-clear"
                  onClick={() => {
                    setQuery('');
                    setCaret(0);
                    inputRef.current?.focus();
                  }}
                >
                  <PanelIcon name="search/clear" size={18} />
                </button>
              )}
              {spreadOps && (
                <span className="relative mr-1 flex flex-none gap-[2px] max-md:hidden" data-testid="spread-operators">
                  {SPREAD_OPERATORS.map((op) => {
                    const disabled = operatorDisabled(op, expression);
                    return (
                      <button
                        key={op.name}
                        type="button"
                        title={op.title}
                        aria-label={op.title}
                        disabled={disabled}
                        data-testid="spread-operator"
                        data-name={op.name}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pressOperator(op)}
                        className={cx('flex h-[24px] w-[24px] flex-none items-center justify-center rounded-[6px]', disabled ? 'cursor-default text-tv-faint' : 'text-tv-text hover:bg-tv-hover')}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 13 13" width="13" height="13" dangerouslySetInnerHTML={{ __html: op.icon }} />
                      </button>
                    );
                  })}
                </span>
              )}
              <button
                type="button"
                className={cx('flex h-[28px] w-[28px] flex-none items-center justify-center rounded-lg max-md:hidden', spreadOps ? 'bg-tv-active text-tv-text' : 'text-tv-dim hover:bg-tv-hover', !spreadOps && 'ml-[2px]')}
                title={spreadOps ? 'Hide spread operators' : 'Show spread operators'}
                aria-label={spreadOps ? 'Hide spread operators' : 'Show spread operators'}
                aria-pressed={spreadOps}
                data-testid="spread-operators-toggle"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSpreadOps((v) => !v)}
              >
                <PanelIcon name="search/spread" size={18} />
              </button>
              <button type="button" className="ml-1 flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg text-tv-dim hover:bg-tv-hover md:hidden" aria-label="Close" data-testid="modal-close" onClick={onClose}>
                <TvIcon name="closeDialog" size={18} />
              </button>
            </div>

            <div className="no-scrollbar flex flex-none items-center gap-1 overflow-x-auto px-5 pb-[17px] pt-[5px]" data-testid="search-tabs">
              {tab === 'all' ? (
                SEARCH_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    data-testid="search-tab"
                    data-tab={t.id}
                    data-active={t.id === tab || undefined}
                    onClick={() => pickTab(t.id)}
                    className={cx(
                      'h-[28px] flex-none rounded-full px-[11px] text-[14px] max-md:h-9',
                      t.id === tab ? 'bg-tv-white text-black' : 'bg-tv-hover text-tv-dim hover:bg-tv-active'
                    )}
                  >
                    {t.label}
                  </button>
                ))
              ) : (
                <>
                  <span className="flex h-[28px] flex-none items-center rounded-full bg-tv-white text-[14px] text-black max-md:h-9" data-testid="search-tab" data-tab={tab} data-active="true">
                    <button type="button" className="h-full rounded-l-full pl-[12px] pr-[8px]" onClick={() => pickTab('all')}>
                      {tabLabel}
                    </button>
                    <span className="h-[16px] w-px bg-[#b8b8b8]" />
                    <button type="button" className="flex h-full w-[28px] items-center justify-center rounded-r-full" aria-label="Reset the filter" data-testid="search-tab-reset" onClick={() => pickTab('all')}>
                      <PanelIcon name="search/reset" size={18} />
                    </button>
                  </span>
                  <span className="mx-[6px] h-[18px] w-px flex-none bg-tv-border" />
                  <span className="flex flex-none items-center gap-2">
                    <FilterPill label={sourceName(source, sources)} testId="search-sources" active={source !== 'all'} onClick={() => setView('sources')} />
                    {tab === 'crypto' && (
                      <>
                        <FilterPill label={TYPE_LABEL[type]} testId="search-type" active={type !== 'all'} onClick={(anchor) => setPillMenu({ kind: 'type', anchor })} />
                        <FilterPill label={VENUE_LABEL[venue]} testId="search-venue" active={venue !== 'all'} onClick={(anchor) => setPillMenu({ kind: 'venue', anchor })} />
                      </>
                    )}
                  </span>
                </>
              )}
            </div>

            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="search-results">
              {mode === 'compare' && comparedSet.size > 0 && !searchText.trim() && !spreadMode && (
                <div data-testid="compare-added">
                  <div className="px-5 pb-1 pt-3 text-[13px] leading-[18px] text-tv-muted max-md:px-4">Added symbols</div>
                  {[...comparedSet].map((id) => {
                    const m = describeSymbol(id);
                    return (
                      <div key={id} className="flex h-[58px] w-full items-center px-5 max-md:px-4" data-testid="compare-added-row" data-symbol={id}>
                        <SymbolLogo symbol={id} size={36} />
                        <span className="ml-4 min-w-0 flex-1">
                          <span className="block truncate text-[16px] leading-[24px] text-tv-text">{m.ticker}</span>
                          <span className="block truncate text-[13px] leading-[18px] text-tv-dim">{m.description}</span>
                        </span>
                        <span className="ml-3 flex-none text-[14px] text-tv-dim max-md:hidden">{m.source === 'tv' ? m.listedExchange ?? m.exchange : m.exchange}</span>
                        <button
                          type="button"
                          className="ml-3 flex h-[28px] w-[28px] flex-none items-center justify-center rounded-md text-tv-dim hover:bg-tv-hover hover:text-tv-text"
                          aria-label="Remove"
                          data-tip="Remove"
                          data-testid="compare-remove"
                          onClick={() => onUncompare?.(id)}
                        >
                          {CLOSE_ICON}
                        </button>
                      </div>
                    );
                  })}
                  <div className="mx-5 my-1 border-t border-tv-line max-md:mx-4" />
                </div>
              )}
              {!universe && !error && (
                <div className="flex h-40 items-center justify-center">
                  <Spinner />
                </div>
              )}
              {error && (
                <div className="flex h-40 flex-col items-center justify-center gap-3 px-6 text-center text-[14px] text-tv-dim">
                  <span>{error}</span>
                  <button type="button" className="tv-secondary" onClick={() => setAttempt((a) => a + 1)}>
                    Try again
                  </button>
                </div>
              )}
              {universe && results.length === 0 && (
                <div className="flex h-full min-h-40 items-center justify-center px-6 text-center text-[16px] text-tv-muted" data-testid="search-empty">
                  {tvBusy
                    ? 'Searching…'
                    : dexBusy
                    ? 'Searching on-chain pools…'
                    : source.startsWith('onchain') && searchText.trim().length < 2
                      ? 'Type a token name, a ticker or an address to find its on-chain pools'
                      : source === 'alpaca' && !alpacaKeys
                        ? 'Stocks are off: add your Alpaca API keys in Sources'
                        : 'No symbols match your criteria'}
                </div>
              )}
              {results.map((m, i) => {
                const added = mode === 'compare' ? comparedSet.has(m.id) : inList.has(m.id);
                return (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={-1}
                    data-testid="search-row"
                    data-symbol={m.id}
                    data-source={m.source}
                    data-dex={m.dex}
                    data-ticker={m.ticker}
                    data-category={m.category}
                    data-kind={m.kind}
                    data-exchange={m.exchange}
                    data-added={(mode === 'watchlist' || mode === 'compare') && !spreadMode ? String(added) : undefined}
                    onClick={() => choose(m)}
                    onMouseMove={() => {
                      if (highlight !== i) setHighlight(i);
                    }}
                    className={cx('flex h-[58px] w-full cursor-pointer items-center px-5 text-left max-md:px-4', i === highlight && 'bg-tv-hover')}
                  >
                    <SymbolLogo symbol={m.id} size={36} />
                    <span className="ml-4 min-w-0 flex-1">
                      <span className={cx('block truncate text-[16px] leading-[24px]', m.id === currentSymbol && mode === 'chart' ? 'text-tv-text' : 'text-tv-dim')}>
                        <Highlight text={m.ticker} query={searchText} />
                      </span>
                      <span className="flex min-w-0 items-center gap-2 text-[13px] leading-[18px] text-tv-dim">
                        <span className="min-w-0 truncate">{m.description}</span>
                        <span className="flex-none rounded-[4px] bg-tv-hover px-[4px] text-[10px] font-semibold uppercase leading-[14px] tracking-[0.4px] text-tv-dim" data-testid="search-tag">
                          {searchTag(m)}
                        </span>
                      </span>
                    </span>
                    {/* Compare: on the row under the pointer the three buttons take the exchange's place (not on a phone, which has no pointer and no buttons). */}
                    <span className={cx('ml-3 flex flex-none items-center gap-[10px] text-[14px] text-tv-dim', mode === 'compare' && !spreadMode && i === highlight && 'md:hidden')}>
                      <span className="max-md:hidden" data-testid="search-exchange">
                        {m.source === 'tv' ? m.listedExchange ?? m.exchange : m.exchange}
                        {m.dex ? ` ${m.dex.toUpperCase()}` : ''}
                      </span>
                      <ExchangeLogo source={m.source} dex={m.dex} tvSource={m.tvSource} logoId={m.exchangeLogoId} name={m.exchange} size={20} />
                    </span>
                    {mode === 'compare' && !spreadMode && (
                      // TradingView's three ways to add the row's symbol, on the row under the pointer.
                      <span className={cx('ml-[10px] flex-none items-center gap-[6px] max-md:hidden', i === highlight ? 'flex' : 'hidden')} data-testid="compare-actions">
                        {COMPARE_ACTIONS.map((a) => (
                          <button
                            key={a.how}
                            type="button"
                            tabIndex={-1}
                            className="h-[28px] whitespace-nowrap rounded-md border border-tv-border px-[9px] text-[13px] leading-[18px] text-tv-dim hover:border-tv-dim hover:text-tv-text"
                            data-testid={`compare-${a.how}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              compareAs(m, a.how);
                            }}
                          >
                            {a.label}
                          </button>
                        ))}
                      </span>
                    )}
                    {(mode === 'watchlist' || (mode === 'compare' && added)) && !spreadMode && (
                      <span className={cx('ml-[10px] flex h-[28px] w-[28px] flex-none items-center justify-center', added ? 'text-tv-text' : 'text-tv-dim')} data-testid="search-add">
                        <PanelIcon name={added ? 'search/added' : 'search/add'} size={28} />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      <Popover open={!!pillMenu} onClose={() => setPillMenu(null)} anchor={pillMenu?.anchor ?? null} offset={4} minWidth={170} testId="search-pill-menu">
        {pillMenu?.kind === 'type' &&
          (Object.keys(TYPE_LABEL) as Array<keyof typeof TYPE_LABEL>).map((id) => (
            <MenuItem
              key={id}
              label={TYPE_LABEL[id]}
              active={type === id}
              testId="search-type-option"
              onClick={() => {
                setType(id);
                setPillMenu(null);
              }}
            />
          ))}
        {pillMenu?.kind === 'venue' &&
          (Object.keys(VENUE_LABEL) as Array<keyof typeof VENUE_LABEL>).map((id) => (
            <MenuItem
              key={id}
              label={VENUE_LABEL[id]}
              active={venue === id}
              testId="search-venue-option"
              onClick={() => {
                setVenue(id);
                setPillMenu(null);
              }}
            />
          ))}
      </Popover>
    </div>,
    document.body
  );
};