import { readJson, Store, useStore, writeJson } from '../lib/store';
import { getHlSnapshot, getHlUniverse, peekHlUniverse } from './hyperliquid';
import { describeSymbol } from './symbolMeta';
import { hlSymbolId, parseSymbolId } from './symbolIds';
import { peekSymbolUniverse } from './symbolUniverse';
import { alpacaEnabled } from './alpaca';
import type { WatchlistSection } from '../types';
import { isExpressionText, resolveExpression, spreadFullName } from './spreads';

/**
 * Watchlists as TradingView keeps them: several named lists, each a run of
 * sections ("###SECTION" in TradingView's own text format) holding symbols.
 * A section with an empty title holds the symbols above the first header.
 * Column choice, sort order and colour flags belong to the panel, not to a list.
 */

interface WatchlistDoc {
  id: string;
  name: string;
  sections: WatchlistSection[];
  /** Set on a flagged list ("Red list"): the symbols carrying that colour flag, in the order they were flagged. */
  flag?: string;
}

/** `ext` is TradingView's "Extended Hours" column (`SymbolListColumns.PrePostMarket`): the pre- or post-market change in percent. */
export type WatchColumn = 'last' | 'chg' | 'chgp' | 'vol' | 'ext';
export type WatchSortKey = 'symbol' | 'flag' | WatchColumn;
/** A column of the table, the symbol's own included (TradingView's `SymbolListColumns`). */
export type WatchColumnId = 'symbol' | WatchColumn;

interface WatchlistsState {
  lists: WatchlistDoc[];
  activeId: string;
  columns: Record<WatchColumn, boolean>;
  sort: { by: WatchSortKey; dir: 1 | -1 } | null;
  /** Symbol id to flag colour id, in the order the flags were set (that is the order of a flagged list). */
  flags: Record<string, string>;
  /** The colour a click on a row's flag sets: the one used last, red at first. */
  flagColor: string;
  logo: boolean;
  /** TradingView's "Table view": columns in a table; off, each symbol is a tile (ticker over its description, the price over its change). */
  tableView: boolean;
  /** What the symbol column prints. */
  label: 'ticker' | 'description';
  /**
   * Column widths set by dragging the header separators, as TradingView stores them: each column's
   * share of the list's width (`getColumnsPercentages`). Empty = its flex defaults.
   */
  colPct: Partial<Record<WatchColumnId, number>>;
  /** Width of the panel's content in px (TradingView's widget bar is dragged at its left edge). */
  panelWidth: number;
  /** Version of the panel width's default: 2 = TradingView's 300px (1 was OpenView's 340px). */
  panelV: number;
  /** Height of the details pane under the list in px; null = TradingView's half and half. */
  detailsHeight: number | null;
  /** Ids of the lists opened last, newest first, five at most (TradingView's "Recently used"). */
  recent: string[];
}

/**
 * TradingView's seven flag colours, in its order, with the colour of the marker and of the
 * marker under the pointer (bundle 19775, `.uiMarker-ZtIxWs3Z.red` ... `.pink`, dark theme):
 * ripe-red-a200, tv-blue-a400, iguana-green-300, banana-yellow-700, grapes-purple-300,
 * sky-blue-a400, berry-pink-200. Each colour is also a list: "Red list", "Blue list", ...
 */
export const FLAG_COLORS: Array<{ id: string; label: string; list: string; color: string; hover: string }> = [
  { id: 'red', label: 'red', list: 'Red list', color: '#ff5252', hover: '#f23645' },
  { id: 'blue', label: 'blue', list: 'Blue list', color: '#2979ff', hover: '#0c3299' },
  { id: 'green', label: 'green', list: 'Green list', color: '#81c784', hover: '#43a047' },
  { id: 'orange', label: 'orange', list: 'Orange list', color: '#fbc02d', hover: '#f57f17' },
  { id: 'purple', label: 'purple', list: 'Purple list', color: '#ba68c8', hover: '#7b1fa2' },
  { id: 'cyan', label: 'cyan', list: 'Cyan list', color: '#00e5ff', hover: '#00b8d4' },
  { id: 'pink', label: 'pink', list: 'Pink list', color: '#f48fb1', hover: '#ec407a' },
];

const FLAG_LIST_PREFIX = 'flag:';
/** Id of the list a flag colour makes up. */
function flagListId(color: string): string {
  return `${FLAG_LIST_PREFIX}${color}`;
}
/** The colour of a flagged list's id, or null for a list the user created. */
function flagOfListId(id: string | undefined | null): string | null {
  if (!id || !id.startsWith(FLAG_LIST_PREFIX)) return null;
  const color = id.slice(FLAG_LIST_PREFIX.length);
  return FLAG_COLORS.some((f) => f.id === color) ? color : null;
}

/**
 * TradingView's widget bar (decoded, ref/tv/code/kit/series-menu.json → widgetbar): the chart page
 * opens it 300px wide (`getDefaultState`), a drag cannot make it narrower than 200px (`MIN_WIDTH`),
 * a drag under 50px closes it (`MINIMIZE_THRESHOLD`), and the page keeps 300px for the chart
 * (`MinChartWidth`), which is the only upper limit.
 */
const PANEL_WIDTH_DEFAULT = 300;
const PANEL_WIDTH_MIN = 200;
export const PANEL_MINIMIZE_THRESHOLD = 50;
const MIN_CHART_WIDTH = 300;
const PANEL_VERSION = 2;
/** The narrowest a dragged column gets (bundle 85096, `we`). */
export const COLUMN_MIN = 32;
/** TradingView's column order (`Te`). */
const COLUMN_ORDER: WatchColumnId[] = ['symbol', 'last', 'chg', 'chgp', 'vol', 'ext'];

/** The widest the panel may be in a window `windowWidth` px wide: the page keeps `MinChartWidth` for the chart. */
export function panelWidthMax(windowWidth: number): number {
  // Left toolbar 52px + 4px, right toolbar 45px, the panel's 1px border.
  return Math.max(PANEL_WIDTH_MIN, windowWidth - 56 - 45 - 1 - MIN_CHART_WIDTH);
}

/** TradingView keeps the five lists opened last. */
const RECENT_MAX = 5;

function withRecent(recent: string[], id: string): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, RECENT_MAX);
}

const KEY = 'openview_watchlists_v3';
const LEGACY_KEY = 'openview_watchlist_v2';
const SEEDED_KEY = 'openview_watchlist_hl_seeded';

const DEFAULT_SECTIONS: WatchlistSection[] = [
  {
    id: 'binance',
    title: 'Crypto',
    symbols: [
      'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT',
      'ADAUSDT', 'AVAXUSDT', 'NEARUSDT', 'SUIUSDT', 'PEPEUSDT', 'LINKUSDT',
    ],
  },
  { id: 'hyperliquid', title: 'Perps', symbols: ['HL:BTC', 'HL:ETH', 'HL:SOL', 'HL:HYPE'] },
  { id: 'stocks', title: 'Stocks', symbols: [] },
];

const DEFAULT_COLUMNS: Record<WatchColumn, boolean> = { last: true, chg: true, chgp: true, vol: false, ext: false };

function cloneSections(sections: WatchlistSection[]): WatchlistSection[] {
  return sections.map((s) => ({ ...s, symbols: [...s.symbols] }));
}

let seq = 0;
function newId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

function cleanSections(raw: unknown): WatchlistSection[] {
  if (!Array.isArray(raw)) return [];
  const out: WatchlistSection[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const s of raw) {
    if (!s || typeof s !== 'object' || !Array.isArray((s as WatchlistSection).symbols)) continue;
    const sec = s as WatchlistSection;
    let id = typeof sec.id === 'string' && sec.id ? sec.id : newId('sec');
    if (ids.has(id)) id = newId('sec');
    ids.add(id);
    const symbols: string[] = [];
    for (const v of sec.symbols) {
      if (typeof v !== 'string' || !v || seen.has(v)) continue;
      seen.add(v);
      symbols.push(v);
    }
    out.push({ id, title: typeof sec.title === 'string' ? sec.title : '', symbols, collapsed: !!sec.collapsed });
  }
  return out;
}

function load(): WatchlistsState {
  const raw = readJson<Partial<WatchlistsState> | null>(KEY, null);
  const lists: WatchlistDoc[] = [];
  if (raw && Array.isArray(raw.lists)) {
    for (const l of raw.lists) {
      if (!l || typeof l.id !== 'string' || typeof l.name !== 'string') continue;
      lists.push({ id: l.id, name: l.name || 'Watchlist', sections: cleanSections(l.sections) });
    }
  }
  if (lists.length === 0) {
    // The single list of the earlier versions becomes the first list.
    const legacy = cleanSections(readJson<unknown>(LEGACY_KEY, null));
    lists.push({ id: 'default', name: 'Watchlist', sections: legacy.length > 0 ? legacy : cloneSections(DEFAULT_SECTIONS) });
  }
  const columns = { ...DEFAULT_COLUMNS };
  if (raw?.columns && typeof raw.columns === 'object') {
    (Object.keys(columns) as WatchColumn[]).forEach((c) => {
      const v = (raw.columns as Record<string, unknown>)[c];
      if (typeof v === 'boolean') columns[c] = v;
    });
  }
  const sortBy = raw?.sort?.by;
  const sort =
    raw?.sort && (sortBy === 'symbol' || sortBy === 'flag' || sortBy === 'last' || sortBy === 'chg' || sortBy === 'chgp' || sortBy === 'vol')
      ? { by: sortBy, dir: raw.sort.dir === -1 ? (-1 as const) : (1 as const) }
      : null;
  const flags: Record<string, string> = {};
  if (raw?.flags && typeof raw.flags === 'object') {
    for (const [k, v] of Object.entries(raw.flags)) if (typeof v === 'string' && FLAG_COLORS.some((f) => f.id === v)) flags[k] = v;
  }
  const colPct: Partial<Record<WatchColumnId, number>> = {};
  if (raw?.colPct && typeof raw.colPct === 'object') {
    COLUMN_ORDER.forEach((c) => {
      const v = (raw.colPct as Record<string, unknown>)[c];
      if (typeof v === 'number' && isFinite(v) && v > 0 && v < 1) colPct[c] = v;
    });
  }
  // The panel used to open at OpenView's own 340px; a browser that still holds that default gets TradingView's.
  const storedWidth = typeof raw?.panelWidth === 'number' && isFinite(raw.panelWidth) ? raw.panelWidth : PANEL_WIDTH_DEFAULT;
  const width = raw?.panelV === PANEL_VERSION || storedWidth !== 340 ? storedWidth : PANEL_WIDTH_DEFAULT;
  const active = raw?.activeId;
  const activeId = lists.some((l) => l.id === active) || flagOfListId(active) ? (active as string) : lists[0].id;
  const known = (id: unknown): id is string => typeof id === 'string' && (lists.some((l) => l.id === id) || flagOfListId(id) !== null);
  const recent = withRecent(Array.isArray(raw?.recent) ? raw.recent.filter(known) : [], activeId);
  return {
    lists,
    activeId,
    columns,
    sort,
    flags,
    flagColor: FLAG_COLORS.some((f) => f.id === raw?.flagColor) ? (raw!.flagColor as string) : 'red',
    logo: raw?.logo !== false,
    tableView: raw?.tableView !== false,
    label: raw?.label === 'description' ? 'description' : 'ticker',
    colPct,
    panelWidth: Math.max(PANEL_WIDTH_MIN, Math.round(width)),
    panelV: PANEL_VERSION,
    detailsHeight: typeof raw?.detailsHeight === 'number' && raw.detailsHeight >= 80 ? Math.round(raw.detailsHeight) : null,
    recent,
  };
}

export const watchlistsStore = new Store<WatchlistsState>(load());
/** While the store takes what localStorage holds (a change from another browser), it does not write it back. */
let reading = false;
watchlistsStore.subscribe(() => {
  if (!reading) writeJson(KEY, watchlistsStore.get());
});

/**
 * localStorage changed under the page (another browser of the account, another tab): the lists, flags and columns
 * are read again. What belongs to this window stays as it is: which list it shows, the panel's width and the
 * height of its details.
 */
export function reloadWatchlists(): void {
  const mine = watchlistsStore.get();
  const next = load();
  const activeId = next.lists.some((l) => l.id === mine.activeId) || flagOfListId(mine.activeId) ? mine.activeId : next.activeId;
  const merged: WatchlistsState = { ...next, activeId, panelWidth: mine.panelWidth, detailsHeight: mine.detailsHeight, recent: withRecent(next.recent, activeId) };
  if (JSON.stringify(merged) === JSON.stringify(mine)) return;
  reading = true;
  try {
    watchlistsStore.set(merged);
  } finally {
    reading = false;
  }
}

export function useWatchlists(): WatchlistsState {
  return useStore(watchlistsStore);
}

/** The list a flag colour makes up: every symbol flagged with it, oldest flag first. */
function flaggedList(color: string, state: WatchlistsState = watchlistsStore.get()): WatchlistDoc {
  const def = FLAG_COLORS.find((f) => f.id === color) ?? FLAG_COLORS[0];
  const symbols = Object.keys(state.flags).filter((id) => state.flags[id] === def.id);
  return { id: flagListId(def.id), name: def.list, flag: def.id, sections: [{ id: 'flagged', title: '', symbols }] };
}

/** The flagged lists that hold at least one symbol, in TradingView's colour order. */
export function flaggedLists(state: WatchlistsState = watchlistsStore.get()): WatchlistDoc[] {
  const used = new Set(Object.values(state.flags));
  return FLAG_COLORS.filter((f) => used.has(f.id)).map((f) => flaggedList(f.id, state));
}

const flaggedMemo = new WeakMap<Record<string, string>, Map<string, WatchlistDoc>>();

export function activeList(state: WatchlistsState = watchlistsStore.get()): WatchlistDoc {
  const color = flagOfListId(state.activeId);
  if (color) {
    // The same document for the same flags, so that a panel reading it does not re-render on every quote.
    let byColor = flaggedMemo.get(state.flags);
    if (!byColor) {
      byColor = new Map();
      flaggedMemo.set(state.flags, byColor);
    }
    let doc = byColor.get(color);
    if (!doc) {
      doc = flaggedList(color, state);
      byColor.set(color, doc);
    }
    return doc;
  }
  return state.lists.find((l) => l.id === state.activeId) ?? state.lists[0];
}

/** A list by id: one the user created or a flagged one. */
export function listById(id: string, state: WatchlistsState = watchlistsStore.get()): WatchlistDoc | null {
  const color = flagOfListId(id);
  if (color) return flaggedList(color, state);
  return state.lists.find((l) => l.id === id) ?? null;
}

const round1 = (n: number): number => Math.round(10 * n) / 10;
const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), hi);

/** The columns shown, in TradingView's order, the symbol's first. */
export function shownColumnIds(columns: Record<WatchColumn, boolean>): WatchColumnId[] {
  return COLUMN_ORDER.filter((c) => c === 'symbol' || columns[c]);
}

/**
 * The `flex` of each column in a list `width` px wide, as TradingView computes it (bundle 85096,
 * `pe`): without dragged widths every column keeps its CSS flex (they share spare room equally,
 * and the symbol, Last and Chg give way when the row is too narrow, so a long ticker is clipped).
 * A dragged column is `0 0 <its share × width>px`, at least 32px and at most what leaves 32px to
 * every column after it; the last column takes the rest (`1 1`).
 */
export function columnFlex(
  width: number,
  columns: Record<WatchColumn, boolean>,
  pct: Partial<Record<WatchColumnId, number>> = {}
): Partial<Record<WatchColumnId, string>> {
  const out: Partial<Record<WatchColumnId, string>> = {};
  const shown = shownColumnIds(columns);
  if (width <= 0) return out;
  const maxFor = (column: WatchColumnId): number => {
    let used = 16;
    let max = COLUMN_MIN;
    shown.forEach((c, i) => {
      const room = Math.max(COLUMN_MIN, width - used - COLUMN_MIN * (shown.length - i - 1));
      if (c === column) max = room;
      const share = pct[c];
      if (share) used += clamp(share * width, COLUMN_MIN, room);
    });
    return round1(max);
  };
  (Object.keys(pct) as WatchColumnId[]).forEach((c) => {
    const share = pct[c];
    if (share === undefined || !shown.includes(c)) return;
    if (shown.indexOf(c) === shown.length - 1) {
      out[c] = '1 1';
      return;
    }
    out[c] = `0 0 ${clamp(round1(share * width), COLUMN_MIN, maxFor(c))}px`;
  });
  return out;
}

export function listSymbols(list: WatchlistDoc): string[] {
  return list.sections.flatMap((s) => s.symbols);
}

// --- TradingView's flat list -------------------------------------------------
//
// TradingView keeps a list as one flat run of items, a section header being the item "###NAME"; a section is whatever
// follows its header up to the next one. Its drag and drop works on that run (decoded: watchlist-widget `canMove` and
// `onMove`, tree chunk 70231 `MOVE_NODES`, module 281121 `displaySymbolsSelector` / `displaySymbolsToActualSelector`).

const SECTION_KEY = '###';
/** The item of a section header in the flat run of a list (a symbol's item is its id). */
export function sectionKey(sectionId: string): string {
  return `${SECTION_KEY}${sectionId}`;
}
export function isSectionKey(key: string): boolean {
  return key.startsWith(SECTION_KEY);
}

export type DropType = 'before' | 'after';

/**
 * The rows a list shows, in order (TradingView's displaySymbolsSelector): every header, and the symbols that are not
 * under a collapsed one. A section without a title has no header: its symbols open the list.
 */
function displayItems(list: WatchlistDoc): string[] {
  const out: string[] = [];
  for (const s of list.sections) {
    if (s.title !== '') out.push(sectionKey(s.id));
    if (s.title === '' || !s.collapsed) out.push(...s.symbols);
  }
  return out;
}

/** TradingView's item types: 3 a symbol, 2 a collapsed header, 1 an open header with symbols, 0 an open header with none. */
function itemTypes(list: WatchlistDoc, display: string[]): Map<string, 0 | 1 | 2 | 3> {
  const collapsed = new Set(list.sections.filter((s) => s.title !== '' && s.collapsed).map((s) => sectionKey(s.id)));
  const types = new Map<string, 0 | 1 | 2 | 3>();
  display.forEach((key, i) => {
    if (!isSectionKey(key)) types.set(key, 3);
    else if (collapsed.has(key)) types.set(key, 2);
    else types.set(key, i === display.length - 1 || isSectionKey(display[i + 1]) ? 0 : 1);
  });
  return types;
}

/**
 * May `dragged` be dropped before or after the row `target`? TradingView's `canMove`: symbols and open headers go
 * anywhere (an open header is one row: it moves alone and the symbols around it change sections). A collapsed header
 * carries its symbols, so it cannot be dragged together with symbols or open headers, and it only lands between two
 * sections: before a header, after the last row, after a row that a header follows, or next to another collapsed header.
 */
export function canMoveItems(list: WatchlistDoc, dragged: string[], target: string, type: DropType): boolean {
  const display = displayItems(list);
  const at = display.indexOf(target);
  if (at < 0 || dragged.includes(target) || !dragged.some((key) => display.includes(key))) return false;
  const types = itemTypes(list, display);
  const has = (t: 1 | 2 | 3) => dragged.some((key) => types.get(key) === t);
  const collapsed = has(2);
  if (collapsed && (has(1) || has(3))) return false;
  if (collapsed) {
    if (types.get(target) === 2) return true;
    if (at === display.length - 1 && type === 'after') return true;
    return (at < display.length - 1 && isSectionKey(display[at + 1]) && type === 'after') || (isSectionKey(target) && type === 'before');
  }
  return true;
}

function patchList(id: string, fn: (list: WatchlistDoc) => WatchlistDoc): void {
  watchlistsStore.set((prev) => ({ ...prev, lists: prev.lists.map((l) => (l.id === id ? fn(l) : l)) }));
}

/** Flags with `symbol` set to `color` (null removes it); a new flag goes to the end of its list. */
function withFlag(flags: Record<string, string>, symbol: string, color: string | null): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(flags)) if (k !== symbol) next[k] = v;
  if (color) next[symbol] = color;
  return next;
}

function uniqueName(name: string, lists: WatchlistDoc[]): string {
  const base = name.trim() || 'Watchlist';
  if (!lists.some((l) => l.name === base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!lists.some((l) => l.name === candidate)) return candidate;
  }
}

/** TradingView's text format: `###Section,EXCHANGE:SYMBOL,…` (commas or new lines). */
export function exportListText(list: WatchlistDoc): string {
  const parts: string[] = [];
  for (const s of list.sections) {
    if (s.title) parts.push(`###${s.title}`);
    for (const id of s.symbols) {
      const p = parseSymbolId(id);
      // TradingView's own names where it has the market: BINANCE:BTCUSDT, BYBIT:BTCUSDT.P, OKX:BTCUSDT.P, NASDAQ:AAPL.
      if (p.source === 'spread') parts.push(spreadFullName(id));
      else if (p.source === 'binance') parts.push(`BINANCE:${p.code}`);
      else if (p.source === 'okx') parts.push(`OKX:${describeSymbol(id).ticker}`);
      else if (p.source === 'alpaca') parts.push(`${describeSymbol(id).tvSource ?? 'NASDAQ'}:${p.code}`);
      else parts.push(id);
    }
  }
  return parts.join(',');
}

/** Reads TradingView's list format. Symbols of exchanges OpenView has no data for are counted as skipped. */
function parseListText(text: string): { sections: WatchlistSection[]; added: number; skipped: string[] } {
  const sections: WatchlistSection[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  let current: WatchlistSection | null = null;
  let added = 0;
  const hl = peekHlUniverse();
  const push = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (!current) {
      current = { id: newId('sec'), title: '', symbols: [] };
      sections.push(current);
    }
    current.symbols.push(id);
    added += 1;
  };
  for (const rawToken of text.split(/[\n,;]+/)) {
    const token = rawToken.trim();
    if (!token) continue;
    if (token.startsWith('###')) {
      current = { id: newId('sec'), title: token.slice(3).trim(), symbols: [] };
      sections.push(current);
      continue;
    }
    // An expression ("BINANCE:XMRUSDT/BINANCE:ZECUSDT"): a spread, when the symbol lists know all of its symbols.
    if (isExpressionText(token) && !/^(OKX:[A-Za-z0-9]+(-[A-Za-z0-9]+)+|HL:spot:\S+)$/i.test(token)) {
      const universe = peekSymbolUniverse();
      const made = universe ? resolveExpression(token, universe) : null;
      if (made?.ok) push(made.id);
      else skipped.push(token);
      continue;
    }
    if (/^HL:/i.test(token)) {
      push(`HL:${token.slice(3)}`);
      continue;
    }
    // An on-chain pool keeps its address as written (Solana addresses tell upper from lower case).
    if (/^DEX:[a-z0-9-]+:.+/i.test(token)) {
      push(`DEX:${token.slice(4)}`);
      continue;
    }
    const colon = token.indexOf(':');
    const exchange = colon >= 0 ? token.slice(0, colon).toUpperCase() : '';
    const code = (colon >= 0 ? token.slice(colon + 1) : token).toUpperCase().replace(/[^A-Z0-9.]/g, '');
    if (!code) continue;
    if (exchange === 'BINANCE' || exchange === '') {
      // TradingView names Binance perpetuals "BTCUSDT.P": the spot pair is what OpenView charts.
      push(code.replace(/\.P$/, ''));
      continue;
    }
    if (exchange === 'HYPERLIQUID') {
      const coin = code.replace(/USD[CT]?(\.P)?$/, '');
      push(hlSymbolId(coin));
      continue;
    }
    if (exchange === 'BYBIT') {
      push(`BYBIT:${code}`);
      continue;
    }
    if (exchange === 'OKX') {
      // TradingView's BTCUSDT.P is OKX's BTC-USDT-SWAP.
      const swap = code.endsWith('.P');
      const pair = swap ? code.slice(0, -2) : code;
      const quote = ['USDT', 'USDC', 'USD', 'EUR', 'BTC', 'ETH'].find((q) => pair.length > q.length && pair.endsWith(q));
      if (quote) {
        push(`OKX:${pair.slice(0, -quote.length)}-${quote}${swap ? '-SWAP' : ''}`);
        continue;
      }
    }
    if ((exchange === 'NASDAQ' || exchange === 'NYSE' || exchange === 'AMEX') && alpacaEnabled()) {
      push(`ALPACA:${code}`);
      continue;
    }
    // A stock, index or commodity: use the HIP-3 market with that ticker when Hyperliquid lists one.
    const match = hl?.assets.find((a) => a.dex && a.coin.slice(a.dex.length + 1).toUpperCase() === code);
    if (match) push(hlSymbolId(match.coin));
    else skipped.push(token);
  }
  return { sections, added, skipped };
}

export const Watchlists = {
  setActive(id: string): void {
    watchlistsStore.set((prev) => (prev.lists.some((l) => l.id === id) || flagOfListId(id) ? { ...prev, activeId: id, recent: withRecent(prev.recent, id) } : prev));
  },

  /** New list, made the active one. Returns its id. */
  create(name: string, sections: WatchlistSection[] = []): string {
    const id = newId('wl');
    watchlistsStore.set((prev) => ({
      ...prev,
      lists: [...prev.lists, { id, name: uniqueName(name, prev.lists), sections: cleanSections(sections) }],
      activeId: id,
      recent: withRecent(prev.recent, id),
    }));
    return id;
  },

  rename(id: string, name: string): void {
    const next = name.trim();
    if (!next) return;
    patchList(id, (l) => ({ ...l, name: next }));
  },

  copy(id: string, name: string): string | null {
    const source = listById(id);
    if (!source) return null;
    return Watchlists.create(name, cloneSections(source.sections).map((s) => ({ ...s, id: newId('sec') })));
  },

  /** Deletes a list; the last one cannot go. */
  remove(id: string): void {
    watchlistsStore.set((prev) => {
      if (prev.lists.length <= 1) return prev;
      const lists = prev.lists.filter((l) => l.id !== id);
      const activeId = prev.activeId === id ? lists[0].id : prev.activeId;
      return { ...prev, lists, activeId, recent: withRecent(prev.recent.filter((r) => r !== id), activeId) };
    });
  },

  /** Empties a list. A flagged list is emptied by taking that flag off every symbol. */
  clear(id: string): void {
    const color = flagOfListId(id);
    if (color) {
      watchlistsStore.set((prev) => {
        const flags: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev.flags)) if (v !== color) flags[k] = v;
        return { ...prev, flags };
      });
      return;
    }
    patchList(id, (l) => ({ ...l, sections: [] }));
  },

  /** Adds a symbol to the end of a section (default: the last one), or right after `after`. */
  addSymbol(symbol: string, opts: { listId?: string; sectionId?: string; after?: string } = {}): 'added' | 'exists' {
    const state = watchlistsStore.get();
    const color = flagOfListId(opts.listId ?? state.activeId);
    if (color) {
      // Adding to "Red list" is flagging the symbol red.
      if (state.flags[symbol] === color) return 'exists';
      watchlistsStore.set((prev) => ({ ...prev, flags: withFlag(prev.flags, symbol, color) }));
      return 'added';
    }
    const list = state.lists.find((l) => l.id === (opts.listId ?? state.activeId));
    if (!list) return 'exists';
    if (listSymbols(list).includes(symbol)) return 'exists';
    patchList(list.id, (l) => {
      const sections = cloneSections(l.sections);
      if (sections.length === 0) sections.push({ id: newId('sec'), title: '', symbols: [] });
      const anchor = opts.after ? sections.find((s) => s.symbols.includes(opts.after as string)) : undefined;
      const target = anchor ?? sections.find((s) => s.id === opts.sectionId) ?? sections[sections.length - 1];
      target.collapsed = false;
      if (anchor) target.symbols.splice(target.symbols.indexOf(opts.after as string) + 1, 0, symbol);
      else target.symbols.push(symbol);
      return { ...l, sections };
    });
    return 'added';
  },

  removeSymbol(symbol: string, listId?: string): void {
    const color = flagOfListId(listId ?? watchlistsStore.get().activeId);
    if (color) {
      // Out of a flagged list = the flag comes off.
      watchlistsStore.set((prev) => (prev.flags[symbol] === color ? { ...prev, flags: withFlag(prev.flags, symbol, null) } : prev));
      return;
    }
    patchList(listId ?? watchlistsStore.get().activeId, (l) => ({
      ...l,
      sections: l.sections.map((s) => (s.symbols.includes(symbol) ? { ...s, symbols: s.symbols.filter((v) => v !== symbol) } : s)),
    }));
  },

  /** New section header: before `before` (the symbols from there on move under it) or at the end. */
  addSection(title: string, opts: { listId?: string; before?: string } = {}): string {
    const id = newId('sec');
    const name = title.trim() || 'Section';
    patchList(opts.listId ?? watchlistsStore.get().activeId, (l) => {
      const sections = cloneSections(l.sections);
      const at = opts.before ? sections.findIndex((s) => s.symbols.includes(opts.before as string)) : -1;
      if (at < 0) return { ...l, sections: [...sections, { id, title: name, symbols: [] }] };
      const host = sections[at];
      const cut = host.symbols.indexOf(opts.before as string);
      const moved = host.symbols.splice(cut);
      sections.splice(at + 1, 0, { id, title: name, symbols: moved });
      return { ...l, sections: sections.filter((s) => s.title || s.symbols.length > 0) };
    });
    return id;
  },

  renameSection(sectionId: string, title: string): void {
    const name = title.trim();
    if (!name) return;
    patchList(watchlistsStore.get().activeId, (l) => ({
      ...l,
      sections: l.sections.map((s) => (s.id === sectionId ? { ...s, title: name } : s)),
    }));
  },

  /** Removes a section header; its symbols join the section above, as on TradingView. */
  removeSection(sectionId: string): void {
    patchList(watchlistsStore.get().activeId, (l) => {
      const sections = cloneSections(l.sections);
      const at = sections.findIndex((s) => s.id === sectionId);
      if (at < 0) return l;
      const [gone] = sections.splice(at, 1);
      if (gone.symbols.length > 0) {
        if (at > 0) sections[at - 1].symbols.push(...gone.symbols);
        else sections.unshift({ id: newId('sec'), title: '', symbols: gone.symbols });
      }
      return { ...l, sections };
    });
  },

  toggleSection(sectionId: string): void {
    patchList(watchlistsStore.get().activeId, (l) => ({
      ...l,
      sections: l.sections.map((s) => (s.id === sectionId ? { ...s, collapsed: !s.collapsed } : s)),
    }));
  },

  /** Drag and drop: put `symbol` into `sectionId` before `before` (null = at the end). */
  moveSymbol(symbol: string, sectionId: string, before: string | null): void {
    if (before === symbol) return;
    const color = flagOfListId(watchlistsStore.get().activeId);
    if (color) {
      // A flagged list keeps its order in the order of the flags.
      watchlistsStore.set((prev) => {
        if (prev.flags[symbol] !== color) return prev;
        const keys = Object.keys(prev.flags).filter((k) => k !== symbol);
        const at = before ? keys.indexOf(before) : -1;
        if (at < 0) {
          // After the last symbol of this colour.
          let last = -1;
          keys.forEach((k, i) => {
            if (prev.flags[k] === color) last = i;
          });
          keys.splice(last + 1, 0, symbol);
        } else keys.splice(at, 0, symbol);
        const flags: Record<string, string> = {};
        keys.forEach((k) => {
          flags[k] = prev.flags[k];
        });
        return { ...prev, flags };
      });
      return;
    }
    patchList(watchlistsStore.get().activeId, (l) => {
      if (!l.sections.some((s) => s.id === sectionId)) return l;
      const sections = cloneSections(l.sections).map((s) => ({ ...s, symbols: s.symbols.filter((v) => v !== symbol) }));
      const target = sections.find((s) => s.id === sectionId)!;
      const at = before ? target.symbols.indexOf(before) : -1;
      if (at < 0) target.symbols.push(symbol);
      else target.symbols.splice(at, 0, symbol);
      return { ...l, sections };
    });
  },

  /**
   * Drag and drop as TradingView does it: the rows `dragged` (symbol ids and `sectionKey`s) leave the shown list and go
   * back in, in their order, before or after the row `target` (its tree's MOVE_NODES). The full list is then read from
   * the shown one: a collapsed header takes its hidden symbols along (displaySymbolsToActualSelector), so a collapsed
   * section moves whole, while an open header moves alone. Returns false when TradingView's `canMove` refuses the drop.
   */
  moveItems(dragged: string[], target: string, type: DropType, listId?: string): boolean {
    const state = watchlistsStore.get();
    const id = listId ?? state.activeId;
    const color = flagOfListId(id);
    const place = <T,>(rest: T[], moving: T[], anchor: T): T[] => {
      const next = [...rest];
      next.splice(next.indexOf(anchor) + (type === 'after' ? 1 : 0), 0, ...moving);
      return next;
    };
    if (color) {
      // A flagged list is the symbols of that colour in the order of the flags.
      const current = Object.keys(state.flags).filter((k) => state.flags[k] === color);
      const moving = current.filter((k) => dragged.includes(k));
      if (moving.length === 0 || moving.includes(target) || !current.includes(target)) return false;
      const order = place(current.filter((k) => !moving.includes(k)), moving, target);
      if (order.join('\n') === current.join('\n')) return false;
      watchlistsStore.set((prev) => {
        const flags: Record<string, string> = {};
        let n = 0;
        for (const k of Object.keys(prev.flags)) {
          const key = prev.flags[k] === color ? order[n++] ?? k : k;
          flags[key] = prev.flags[key];
        }
        return { ...prev, flags };
      });
      return true;
    }
    const list = state.lists.find((l) => l.id === id);
    if (!list || !canMoveItems(list, dragged, target, type)) return false;
    const display = displayItems(list);
    const moving = display.filter((key) => dragged.includes(key));
    const shown = place(display.filter((key) => !moving.includes(key)), moving, target);
    const byKey = new Map(list.sections.filter((sec) => sec.title !== '').map((sec) => [sectionKey(sec.id), sec]));
    const head = list.sections.find((sec) => sec.title === '');
    const sections: WatchlistSection[] = [];
    let current: WatchlistSection | null = null;
    for (const key of shown) {
      const sec = byKey.get(key);
      if (sec) {
        current = { ...sec, symbols: sec.collapsed ? [...sec.symbols] : [] };
        sections.push(current);
        continue;
      }
      if (!current) {
        // Symbols above the first header.
        current = { id: head?.id ?? newId('sec'), title: '', symbols: [] };
        sections.push(current);
      }
      current.symbols.push(key);
    }
    const flat = (secs: WatchlistSection[]) => secs.map((sec) => `${sec.title === '' ? '' : sectionKey(sec.id)}:${sec.symbols.join(',')}`).join('|');
    if (flat(sections) === flat(list.sections.filter((sec) => sec.title !== '' || sec.symbols.length > 0))) return false;
    patchList(list.id, (l) => ({ ...l, sections }));
    return true;
  },

  setColumn(column: WatchColumn, on: boolean): void {
    watchlistsStore.set((prev) => ({ ...prev, columns: { ...prev.columns, [column]: on } }));
  },

  /**
   * A click on a column header, as TradingView's `HeaderCell`: ascending, or descending when the
   * column is already sorted ascending. The list's own order comes back with `clearSort`.
   */
  toggleSort(by: WatchSortKey): void {
    watchlistsStore.set((prev) => ({ ...prev, sort: prev.sort && prev.sort.by === by && prev.sort.dir === 1 ? { by, dir: -1 } : { by, dir: 1 } }));
  },

  /** "Return to custom watchlist order". */
  clearSort(): void {
    watchlistsStore.set((prev) => (prev.sort === null ? prev : { ...prev, sort: null }));
  },

  /**
   * TradingView's `setSymbolsColor`: null takes the flag off; a colour flags the symbol and becomes
   * the colour of the next click on a flag. A symbol that already has the colour keeps its place.
   */
  setFlag(symbol: string, color: string | null): void {
    watchlistsStore.set((prev) => {
      if (color === null) return prev.flags[symbol] === undefined ? prev : { ...prev, flags: withFlag(prev.flags, symbol, null) };
      if (!FLAG_COLORS.some((f) => f.id === color)) return prev;
      if (prev.flags[symbol] === color) return prev.flagColor === color ? prev : { ...prev, flagColor: color };
      return { ...prev, flags: withFlag(prev.flags, symbol, color), flagColor: color };
    });
  },

  /** "Unflag all symbols": every flag of every colour goes. */
  clearFlags(): void {
    watchlistsStore.set((prev) => (Object.keys(prev.flags).length === 0 ? prev : { ...prev, flags: {} }));
  },

  /** A click on a row's flag, "Flag/Unflag" and Alt + Enter: a flagged symbol loses its flag, any other gets the current colour. */
  toggleFlag(symbol: string): void {
    watchlistsStore.set((prev) => ({ ...prev, flags: withFlag(prev.flags, symbol, prev.flags[symbol] === undefined ? prev.flagColor : null) }));
  },

  /** Column shares set by a drag on a header separator (TradingView's `saveColumnsPercentages`). */
  setColumnPct(pct: Partial<Record<WatchColumnId, number>>): void {
    watchlistsStore.set((prev) => ({ ...prev, colPct: { ...prev.colPct, ...pct } }));
  },

  /** Back to TradingView's flex defaults (it has no gesture for this; used by tests and imports). */
  resetColumnWidths(): void {
    watchlistsStore.set((prev) => (Object.keys(prev.colPct).length === 0 ? prev : { ...prev, colPct: {} }));
  },

  /** The panel's width after a drag at its left edge; null = TradingView's default. The caller applies the window's limit. */
  setPanelWidth(width: number | null): void {
    const next = width === null ? PANEL_WIDTH_DEFAULT : Math.max(PANEL_WIDTH_MIN, Math.round(width));
    watchlistsStore.set((prev) => (prev.panelWidth === next ? prev : { ...prev, panelWidth: next }));
  },

  setDetailsHeight(height: number | null): void {
    const next = height === null ? null : Math.max(80, Math.round(height));
    watchlistsStore.set((prev) => (prev.detailsHeight === next ? prev : { ...prev, detailsHeight: next }));
  },

  setDisplay(patch: Partial<Pick<WatchlistsState, 'logo' | 'label' | 'tableView'>>): void {
    watchlistsStore.set((prev) => ({ ...prev, ...patch }));
  },

  /** Imports a TradingView list file as a new list. Stock tickers are matched to HIP-3 markets, which needs the Hyperliquid universe. */
  async importText(name: string, text: string): Promise<{ id: string | null; added: number; skipped: string[] }> {
    await getHlUniverse().catch(() => null);
    const parsed = parseListText(text);
    if (parsed.added === 0 && parsed.sections.length === 0) return { id: null, added: 0, skipped: parsed.skipped };
    return { id: Watchlists.create(name, parsed.sections), added: parsed.added, skipped: parsed.skipped };
  },

  /** Back to the default list (main menu "reset"), then seed it again. */
  resetDefault(): void {
    try {
      localStorage.removeItem(SEEDED_KEY);
    } catch {
      /* storage unavailable */
    }
    patchList(watchlistsStore.get().activeId, (l) => ({ ...l, sections: cloneSections(DEFAULT_SECTIONS) }));
    void seedDefaultList();
  },
};

const STOCK_PICKS = ['AAPL', 'TSLA', 'NVDA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'COIN'];

/**
 * First run: the busiest Hyperliquid perps join the "Perps" section and the HIP-3 equities
 * Hyperliquid lists fill "Stocks". Two cached requests, done once per browser.
 */
export function seedDefaultList(): Promise<void> {
  // One run at a time: two callers (React runs effects twice in development) would both pass the
  // "seeded" test before either finishes, and the second would add the next four perps.
  if (!seeding) {
    seeding = seedOnce().finally(() => {
      seeding = null;
    });
  }
  return seeding;
}

let seeding: Promise<void> | null = null;

async function seedOnce(): Promise<void> {
  try {
    if (localStorage.getItem(SEEDED_KEY) === '1') return;
  } catch {
    return;
  }
  try {
    const [snapshot, universe] = await Promise.all([getHlSnapshot(''), getHlUniverse()]);
    const top = [...snapshot.values()]
      .filter((c) => c.dayNtlVlm > 0)
      .sort((a, b) => b.dayNtlVlm - a.dayNtlVlm)
      .map((c) => hlSymbolId(c.coin));
    const stocks = universe.assets.filter((a) => a.dex && a.category === 'stocks');
    const byTicker = new Map<string, string>();
    // The first dex that lists a ticker wins (listing order = Hyperliquid's own order).
    stocks.forEach((a) => {
      const ticker = a.coin.slice(a.dex.length + 1).toUpperCase();
      if (!byTicker.has(ticker)) byTicker.set(ticker, hlSymbolId(a.coin));
    });
    const picks = STOCK_PICKS.map((t) => byTicker.get(t)).filter((v): v is string => !!v);
    const stockIds = (picks.length >= 3 ? picks : [...byTicker.values()]).slice(0, 6);
    watchlistsStore.set((prev) => ({
      ...prev,
      lists: prev.lists.map((l) => {
        if (l.id !== 'default') return l;
        const have = new Set(listSymbols(l));
        return {
          ...l,
          sections: l.sections
            .map((s) => {
              if (s.id === 'hyperliquid') return { ...s, symbols: [...s.symbols, ...top.filter((id) => !have.has(id)).slice(0, 4)] };
              if (s.id === 'stocks' && s.symbols.length === 0) return { ...s, symbols: stockIds.filter((id) => !have.has(id)) };
              return s;
            })
            .filter((s) => s.id !== 'stocks' || s.symbols.length > 0),
        };
      }),
    }));
    localStorage.setItem(SEEDED_KEY, '1');
  } catch {
    /* offline: the next start tries again */
  }
}
