import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { describeSymbol } from '../services/symbolMeta';
import { Quote, quoteHub, useQuoteVersion } from '../services/quotes';
import {
  activeList,
  canMoveItems,
  COLUMN_MIN,
  columnFlex,
  shownColumnIds,
  DropType,
  exportListText,
  FLAG_COLORS,
  flaggedLists,
  listById,
  isSectionKey,
  listSymbols,
  sectionKey,
  useWatchlists,
  WatchColumn,
  WatchColumnId,
  Watchlists,
  watchlistsStore,
  WatchSortKey,
} from '../services/watchlists';
import { compareExtraHours } from '../shared/prepost';
import { cx, MenuItem, MenuLabel, MenuSeparator, Popover, SubMenu, Switch, toast, useLatest } from './ui';
import { TvIcon } from '../tv/Icon';
import { PanelIcon } from '../tv/PanelIcon';
import { ConfirmDialog, NameDialog, OpenListDialog } from './WatchlistDialogs';
import { FlagColorSelector, flagDef, FlagIcon, FlagPopup } from './WatchlistFlags';
import { COLUMNS, WatchRow } from './WatchlistRow';

/**
 * TradingView's watchlist panel (lists, sections, columns, sorting, colour flags and their
 * flagged lists, drag to reorder, column and panel resizing). Its rows, flags, dialogs and the details pane under
 * it are the Watchlist*.tsx files beside this one.
 * Sizes and colours are TradingView's own CSS (see the watchlist block in index.css).
 */

const COLUMN_LABEL: Record<WatchColumn, string> = { last: 'Last', chg: 'Chg', chgp: 'Chg%', vol: 'Vol', ext: 'Ext' };

function sortValue(id: string, by: WatchSortKey, quote: Quote | undefined, flags: Record<string, string>): number | string | null {
  if (by === 'symbol') return describeSymbol(id).ticker;
  if (by === 'flag') {
    const at = FLAG_COLORS.findIndex((f) => f.id === flags[id]);
    return at < 0 ? null : at;
  }
  if (!quote) return null;
  if (by === 'last') return quote.price;
  if (by === 'chg') return quote.changeAbs;
  if (by === 'chgp') return quote.changePct;
  if (by === 'ext') return quote.ext?.changePct ?? null;
  return quote.volumeUsd;
}

function sortSymbols(symbols: string[], sort: { by: WatchSortKey; dir: 1 | -1 } | null, flags: Record<string, string>): string[] {
  if (!sort) return symbols;
  return [...symbols].sort((a, b) => {
    // The extended-hours column: the symbols in such a session first, whatever the direction (symbol-list-service).
    if (sort.by === 'ext') {
      const qa = quoteHub.get(a)?.ext;
      const qb = quoteHub.get(b)?.ext;
      return compareExtraHours({ ext: !!qa, value: qa?.changePct ?? null }, { ext: !!qb, value: qb?.changePct ?? null }, sort.dir);
    }
    const va = sortValue(a, sort.by, quoteHub.get(a), flags);
    const vb = sortValue(b, sort.by, quoteHub.get(b), flags);
    // Symbols without a value go last in both directions.
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb)) * sort.dir;
    return (va - vb) * sort.dir;
  });
}

type Dialog = { kind: 'copy'; id?: string } | { kind: 'create'; symbols?: string[] } | { kind: 'clear' } | { kind: 'unflag' } | { kind: 'open' };

/** A drag in the list: TradingView drags rows of one flat run, the section headers among them. */
interface DragState {
  /** The rows being dragged: symbol ids and section keys. */
  keys: string[];
  /** What the preview under the pointer says (TradingView's DragPreviewItem): the ticker, or the section's name. */
  label: string;
  section: boolean;
  /** Corner of the preview: the row's own corner, moved with the pointer; and the row's width. */
  x: number;
  y: number;
  width: number;
  /** The row the drop goes before or after, and the viewport y of the line. */
  drop: { target: string; type: DropType; y: number } | null;
}

interface WatchlistPanelProps {
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  /** Opens the add-symbol dialog; `after` puts the new symbols below that row. */
  onAddSymbol: (after?: string) => void;
  onClose: () => void;
}

export const WatchlistPanel: React.FC<WatchlistPanelProps> = ({ activeSymbol, onSelectSymbol, onAddSymbol, onClose }) => {
  const state = useWatchlists();
  const list = activeList(state);
  const flagged = flagDef(list.flag);
  const [menu, setMenu] = useState<'list' | 'more' | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [ctx, setCtx] = useState<{ symbol: string; sectionId: string; x: number; y: number } | null>(null);
  const [secCtx, setSecCtx] = useState<{ id: string; title: string; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [renamingList, setRenamingList] = useState<string | null>(null);
  const [flagPop, setFlagPop] = useState<{ symbol: string; anchor: HTMLElement } | null>(null);
  const [resizing, setResizing] = useState<WatchColumn | null>(null);
  // TradingView marks the sorted column (blue label, arrow) for five seconds after the sort is set.
  const [sortLit, setSortLit] = useState(false);
  const sortKey = state.sort ? `${state.sort.by}:${state.sort.dir}` : '';
  useEffect(() => {
    if (!sortKey) return;
    setSortLit(true);
    const timer = window.setTimeout(() => setSortLit(false), 5000);
    return () => {
      window.clearTimeout(timer);
      setSortLit(false);
    };
  }, [sortKey]);
  const [width, setWidth] = useState(0);
  const listBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const colsRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const suppressClick = useRef(false);
  const activeRef = useRef(activeSymbol);
  activeRef.current = activeSymbol;
  // Sorting by a live column follows the quotes.
  useQuoteVersion();

  const liveSort = state.sort && state.sort.by !== 'symbol' && state.sort.by !== 'flag';
  const sections = useMemo(
    () => list.sections.map((s) => ({ ...s, shown: sortSymbols(s.symbols, state.sort, state.flags) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list.sections, state.sort, state.flags, liveSort ? quoteHub.getVersion() : 0]
  );
  const total = list.sections.reduce((n, s) => n + s.symbols.length, 0);

  // The columns are laid out for the width the list really has (the panel can be dragged wider).
  useLayoutEffect(() => {
    const el = colsRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.round(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // TradingView's columns are CSS flex; a dragged separator turns them into fixed shares of the list's width.
  const listWidth = width || state.panelWidth;
  const flex = useMemo(() => columnFlex(listWidth, state.columns, state.colPct), [listWidth, state.columns, state.colPct]);
  const colVars = {
    ...(flex.symbol ? { '--wl-symbol-flex': flex.symbol } : null),
    ...(flex.last ? { '--wl-last-flex': flex.last } : null),
    ...(flex.chg ? { '--wl-chg-flex': flex.chg } : null),
    ...(flex.chgp ? { '--wl-chgp-flex': flex.chgp } : null),
    ...(flex.vol ? { '--wl-vol-flex': flex.vol } : null),
    ...(flex.ext ? { '--wl-ext-flex': flex.ext } : null),
  } as React.CSSProperties;

  // Shift + W opens the list of watchlists; Alt + Enter flags or unflags the chart's symbol, as on TradingView.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'Enter') {
        const row = target?.closest?.('[data-testid="wl-row"]');
        // In a grid of charts Alt + Enter maximizes the chart (TradingView's "Toggle maximize chart") unless a row has the focus.
        if (!row && document.querySelectorAll('[data-testid="chart-panel"]').length > 1) return;
        e.preventDefault();
        e.stopPropagation();
        Watchlists.toggleFlag(row?.getAttribute('data-symbol') || activeRef.current);
        return;
      }
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.code !== 'KeyW') return;
      e.preventDefault();
      e.stopPropagation();
      setMenu(null);
      setDialog({ kind: 'open' });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const select = (id: string) => {
    if (suppressClick.current) return;
    onSelectSymbol(id);
  };

  /**
   * A click on a row's flag, as TradingView's `SymbolMarker`: a flagged symbol loses its flag; any
   * other takes the current colour, and the colour popup opens beside the flag to change it.
   * On a phone (TradingView: up to 440px) the row menu with the colours opens instead.
   */
  const onFlag = (symbol: string, marker: HTMLElement) => {
    const now = watchlistsStore.get();
    if (window.matchMedia('(max-width: 440px)').matches) {
      const r = marker.getBoundingClientRect();
      setCtx({ symbol, sectionId: marker.closest('[data-testid="wl-row"]')?.getAttribute('data-section') ?? '', x: r.right, y: r.bottom });
      return;
    }
    if (now.flags[symbol] !== undefined) {
      setFlagPop(null);
      Watchlists.setFlag(symbol, null);
      return;
    }
    Watchlists.setFlag(symbol, now.flagColor);
    setFlagPop({ symbol, anchor: marker });
  };

  /** TradingView names a new section "SECTION 1", "SECTION 2", ... and lets you type its name in place. */
  const addSection = (before?: string) => {
    const titles = new Set(list.sections.map((sec) => sec.title));
    let n = 1;
    while (titles.has(`SECTION ${n}`)) n++;
    const title = `SECTION ${n}`;
    const id = Watchlists.addSection(title, { before });
    setRenaming({ id, value: title });
  };

  // --- drag to reorder ------------------------------------------------------
  // TradingView's list is one flat run of rows with the section headers among them (services/watchlists `moveItems`).
  // A row is dropped before or after the row under the pointer, by the half the pointer is in. An open header moves
  // alone; a collapsed one takes its symbols along and only lands between two sections.
  const listRef = useLatest(list);
  const dropAt = (clientY: number, keys: string[], last: DragState['drop']): DragState['drop'] => {
    const root = scrollRef.current;
    const rows = root ? Array.from(root.querySelectorAll<HTMLElement>('[data-wl-item]')) : [];
    if (rows.length === 0) return last;
    let row = rows.find((el) => {
      const r = el.getBoundingClientRect();
      return clientY >= r.top && clientY < r.bottom;
    });
    if (!row) {
      // Past either end of the list the nearest row is meant; between two rows the line stays.
      if (clientY < rows[0].getBoundingClientRect().top) row = rows[0];
      else if (clientY >= rows[rows.length - 1].getBoundingClientRect().bottom) row = rows[rows.length - 1];
      else return last;
    }
    const key = row.getAttribute('data-wl-item') ?? '';
    // No drop on a dragged row: TradingView hides the line there.
    if (keys.includes(key)) return null;
    const r = row.getBoundingClientRect();
    const type: DropType = clientY < r.top + r.height / 2 ? 'before' : 'after';
    // Where the drop is refused the line stays where it was.
    if (!canMoveItems(listRef.current, keys, key, type)) return last;
    return { target: key, type, y: type === 'before' ? r.top : r.bottom };
  };

  const startDrag = (key: string, e: React.MouseEvent | React.TouchEvent) => {
    // A sorted list keeps the order of its sort.
    if (state.sort) return;
    const touch = 'touches' in e;
    if (touch ? e.touches.length !== 1 : e.button !== 0) return;
    const section = isSectionKey(key);
    // The buttons and the name field of a header are not handles.
    if (section && (e.target as HTMLElement).closest('button, input')) return;
    const start = touch ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : { x: e.clientX, y: e.clientY };
    const box = e.currentTarget.getBoundingClientRect();
    const keys = [key];
    const label = section ? (list.sections.find((sec) => sectionKey(sec.id) === key)?.title ?? '') : describeSymbol(key).ticker;
    let active = false;
    // A finger must rest on the row first (TradingView's touch backend: delayTouchStart 100); moving sooner scrolls.
    let armed = !touch;
    let drop: DragState['drop'] = null;
    let last = start;
    const timer = touch
      ? window.setTimeout(() => {
          armed = true;
        }, 100)
      : 0;
    const update = () => {
      drop = dropAt(last.y, keys, drop);
      setDrag({ keys, label, section, x: box.left + last.x - start.x, y: box.top + last.y - start.y, width: box.width, drop });
    };
    // Near its top or bottom edge the list scrolls under the dragged row.
    const scroller = window.setInterval(() => {
      const root = scrollRef.current;
      if (!active || !root) return;
      const r = root.getBoundingClientRect();
      const step = last.y < r.top + 28 ? -8 : last.y > r.bottom - 28 ? 8 : 0;
      if (step === 0) return;
      const before = root.scrollTop;
      root.scrollTop += step;
      if (root.scrollTop !== before) update();
    }, 16);
    const end = (commit: boolean) => {
      window.clearTimeout(timer);
      window.clearInterval(scroller);
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('touchmove', onTouchMove, true);
      window.removeEventListener('touchend', onTouchEnd, true);
      window.removeEventListener('touchcancel', onTouchCancel, true);
      if (!active) return;
      setDrag(null);
      if (commit && drop) Watchlists.moveItems(keys, drop.target, drop.type);
      // The click that ends the drag must not select the row.
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    const move = (x: number, y: number, ev: Event) => {
      if (!active) {
        if (touch && !armed) {
          end(false);
          return;
        }
        // A mouse drag starts after a few px, as the browser's own drag does.
        if (!touch && Math.abs(y - start.y) < 5 && Math.abs(x - start.x) < 5) return;
        active = true;
      }
      last = { x, y };
      if (ev.cancelable) ev.preventDefault();
      update();
    };
    const onMouseMove = (ev: MouseEvent) => move(ev.clientX, ev.clientY, ev);
    const onMouseUp = () => end(true);
    const onTouchMove = (ev: TouchEvent) => {
      const t = ev.touches[0];
      if (t) move(t.clientX, t.clientY, ev);
    };
    const onTouchEnd = () => end(true);
    const onTouchCancel = () => end(false);
    if (touch) {
      window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
      window.addEventListener('touchend', onTouchEnd, true);
      window.addEventListener('touchcancel', onTouchCancel, true);
    } else {
      window.addEventListener('mousemove', onMouseMove, true);
      window.addEventListener('mouseup', onMouseUp, true);
    }
  };

  // The rows are memoised: their callbacks must not change with every quote.
  const handlers = useLatest({ select, startDrag, onFlag });
  const selectStable = useCallback((id: string) => handlers.current.select(id), [handlers]);
  const startDragStable = useCallback((id: string, e: React.MouseEvent | React.TouchEvent) => handlers.current.startDrag(id, e), [handlers]);
  const onFlagStable = useCallback((id: string, marker: HTMLElement) => handlers.current.onFlag(id, marker), [handlers]);
  const onRowContext = useCallback((symbol: string, sectionId: string, x: number, y: number) => setCtx({ symbol, sectionId, x, y }), []);

  const dropLineTop = (() => {
    const root = scrollRef.current;
    if (!drag?.drop || !root) return null;
    return drag.drop.y - root.getBoundingClientRect().top + root.scrollTop;
  })();

  // --- column separators ----------------------------------------------------
  // The tile view has no columns: its header is the symbol's alone.
  const shownColumns = state.tableView ? COLUMNS.filter((c) => state.columns[c]) : [];
  /**
   * Drag the line left of `column`, as TradingView does (bundle 85096): the column before the line
   * and the one after it trade width, each keeps 32px, and every column's width is then stored as
   * its share of the list's width (the header cells are measured once, when the drag starts).
   */
  const startResize = (column: WatchColumn, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ids = shownColumnIds(state.columns);
    const at = ids.indexOf(column);
    const head = colsRef.current;
    if (at < 1 || !head || listWidth <= 0) return;
    const before = ids[at - 1];
    const initial: Partial<Record<WatchColumnId, number>> = {};
    ids.forEach((id) => {
      const cell = head.querySelector<HTMLElement>(`[data-col-head="${id}"]`);
      if (cell) initial[id] = cell.getBoundingClientRect().width / listWidth;
    });
    const a = initial[before];
    const r = initial[column];
    if (a === undefined || r === undefined) return;
    const x0 = e.clientX;
    const left = a * listWidth;
    const pair = left + r * listWidth;
    if (pair < 2 * COLUMN_MIN) return;
    setResizing(column);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(Math.max(Math.round(10 * (left + (ev.clientX - x0))) / 10, COLUMN_MIN), pair - COLUMN_MIN);
      Watchlists.setColumnPct({ ...initial, ...watchlistsStore.get().colPct, [before]: next / listWidth, [column]: (pair - next) / listWidth });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      setResizing(null);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  };

  // --- import / export ------------------------------------------------------
  const onImportFile = (file: File | undefined) => {
    if (!file) return;
    file
      .text()
      .then((text) => Watchlists.importText(file.name.replace(/\.[^.]+$/, '') || 'Imported list', text))
      .then((result) => {
        if (!result.id) {
          toast(result.skipped.length > 0 ? 'None of the symbols in that file are on Binance or Hyperliquid.' : 'That file has no symbols.', 'error');
          return;
        }
        toast(
          result.skipped.length > 0
            ? `Imported ${result.added} symbols. ${result.skipped.length} are not on Binance or Hyperliquid and were skipped.`
            : `Imported ${result.added} symbols.`
        );
      })
      .catch(() => toast('The file could not be read.', 'error'));
  };

  const exportList = () => {
    const blob = new Blob([exportListText(list)], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${list.name.replace(/[^\w.-]+/g, '_') || 'watchlist'}.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const closeMenu = () => setMenu(null);
  const sortDir = (name: WatchSortKey) => (state.sort?.by === name ? (state.sort.dir === 1 ? 'asc' : 'desc') : undefined);
  const headCell = (name: WatchSortKey, label: string, end: boolean) => {
    const dir = sortDir(name);
    const numeric = name !== 'symbol';
    return (
      <span
        key={name}
        className={cx('tv-wl-col', numeric ? 'tv-wl-col-num' : 'tv-wl-col-symbol', end && 'tv-wl-col-end')}
        data-col={name}
        data-dir={dir}
        data-lit={dir && sortLit ? '' : undefined}
        data-col-head={name}
      >
        <span className="tv-wl-sort-arrow">
          <PanelIcon name="wl/sortArrow" size={18} />
        </span>
        <button
          type="button"
          className="tv-wl-col-label"
          data-testid="wl-sort"
          data-sort={name}
          data-dir={dir}
          title={`Click to sort by ${label}`}
          onClick={() => Watchlists.toggleSort(name)}
        >
          {label}
        </button>
      </span>
    );
  };
  const ctxTicker = ctx ? describeSymbol(ctx.symbol).ticker : '';
  const otherLists = state.lists.filter((l) => l.id !== list.id);
  const commitRename = () => {
    if (renaming && renaming.value.trim()) Watchlists.renameSection(renaming.id, renaming.value);
    setRenaming(null);
  };
  const commitListRename = () => {
    if (renamingList !== null && renamingList.trim()) Watchlists.rename(list.id, renamingList);
    setRenamingList(null);
  };
  /** TradingView's "Recently used": the five lists opened last, the current one among them; here the flagged lists that hold symbols follow, so that every colour can be reached from the menu. */
  const recentLists = [
    ...state.recent.map((id) => listById(id, state)).filter((l): l is NonNullable<typeof l> => l !== null && (!l.flag || l.id === list.id || listSymbols(l).length > 0)),
    ...flaggedLists(state).filter((l) => !state.recent.includes(l.id)),
  ];

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col" style={colVars} data-testid="watchlist-widget">
        <div className="tv-wl-head">
          {renamingList !== null && (
            <input
              autoFocus
              className="tv-input tv-wl-rename"
              value={renamingList}
              maxLength={128}
              spellCheck={false}
              autoComplete="off"
              aria-label="Watchlist name"
              data-testid="watchlist-rename-input"
              onChange={(e) => setRenamingList(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={commitListRename}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') commitListRename();
                else if (e.key === 'Escape') setRenamingList(null);
              }}
            />
          )}
          <div className={cx('tv-wl-head-inner', renamingList !== null && 'hidden')}>
            <button
              ref={listBtnRef}
              type="button"
              className="tv-wl-name"
              data-open={menu === 'list' || undefined}
              data-testid="watchlist-name"
              data-flag={flagged ? flagged.id : undefined}
              aria-haspopup="menu"
              onClick={() => setMenu((m) => (m === 'list' ? null : 'list'))}
            >
              {flagged && <FlagIcon className="-mr-[2px] flex-none" style={{ color: flagged.color }} />}
              <span className="max-w-[150px] truncate">{list.name}</span>
              <TvIcon name="caret16" size={10} className="flex-none" style={{ transform: menu === 'list' ? 'rotate(180deg)' : undefined }} />
            </button>
            <div className="-mr-2 flex h-[38px] flex-none items-center">
              <button
                type="button"
                className="tv-wl-btn"
                data-tip="Add symbol"
                data-tip-side="bottom"
                aria-label="Add symbol"
                data-testid="watchlist-add"
                onClick={() => onAddSymbol()}
              >
                <PanelIcon name="wl/add" size={28} />
              </button>
              <button
                type="button"
                className="tv-wl-btn max-md:hidden"
                data-tip="Advanced view"
                data-tip-side="bottom"
                aria-label="Advanced view"
                onClick={() => toast('The advanced view (a full-page table) is not part of OpenView.')}
              >
                <PanelIcon name="wl/advanced" size={28} />
              </button>
              <button
                ref={moreRef}
                type="button"
                className="tv-wl-btn"
                data-tip="Settings"
                data-tip-side="bottom-end"
                aria-label="Settings"
                data-testid="watchlist-settings"
                data-open={menu === 'more' || undefined}
                onClick={() => setMenu((m) => (m === 'more' ? null : 'more'))}
              >
                <PanelIcon name="wl/more" size={28} />
              </button>
              <button type="button" className="tv-wl-btn md:hidden" aria-label="Close" data-testid="sidebar-close" onClick={onClose}>
                <TvIcon name="closeDialog" size={18} />
              </button>
            </div>
          </div>
        </div>

        <div ref={colsRef} className="tv-wl-cols" data-testid="wl-columns" data-resizing={resizing ?? undefined}>
          <button
            type="button"
            className="tv-wl-cols-flag"
            data-testid="wl-sort-flag"
            data-dir={sortDir('flag')}
            aria-label="Sort by flag"
            title="Click to sort by Flag"
            onClick={() => Watchlists.toggleSort('flag')}
          >
            <FlagIcon />
          </button>
          {headCell('symbol', 'Symbol', false)}
          {state.sort && (
            <button
              type="button"
              className="tv-wl-sort-reset"
              data-testid="wl-sort-reset"
              aria-label="Return to custom watchlist order"
              data-tip="Return to custom watchlist order"
              data-tip-side="bottom-end"
              onClick={() => Watchlists.clearSort()}
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
                <path fill="currentColor" d="M10 6.13V8L6 5.5 10 3v2.1A5 5 0 1 1 4 10a.5.5 0 0 1 1 0 4 4 0 1 0 5-3.87Z" />
              </svg>
            </button>
          )}
          {shownColumns.map((c, i) => (
            <React.Fragment key={c}>
              <span className="tv-wl-resize" data-active={resizing === c || undefined}>
                <span
                  data-testid="wl-col-resize"
                  data-column={c}
                  onPointerDown={(e) => startResize(c, e)}
                />
              </span>
              {headCell(c, COLUMN_LABEL[c], i === shownColumns.length - 1)}
            </React.Fragment>
          ))}
        </div>

        <div ref={scrollRef} className="tv-wl-list relative min-h-0 flex-1 overflow-y-auto" data-testid="watchlist" data-list={list.id} data-list-name={list.name}>
          {total === 0 && list.sections.every((s) => !s.title) && (
            <div className="px-4 py-8 text-center text-[14px] leading-relaxed text-tv-muted" data-testid="wl-empty">
              {flagged ? `No symbol carries the ${flagged.label} flag yet.` : 'This list has no symbols yet.'}
              <div className="mt-3">
                <button type="button" className="tv-secondary" onClick={() => onAddSymbol()}>
                  Add symbol
                </button>
              </div>
            </div>
          )}
          {/* TradingView leaves 6px above the list; the first item has no line above it. */}
          <div className="h-[6px]" />
          {sections.map((section, sectionIndex) => (
            <div key={section.id} data-testid="wl-section" data-section={section.id} data-title={section.title}>
              {section.title !== '' && (
                <div
                  className={cx('tv-wl-sec', drag?.keys.includes(sectionKey(section.id)) && 'opacity-40')}
                  data-collapsed={section.collapsed ? 'true' : 'false'}
                  data-first={sectionIndex === 0 ? '' : undefined}
                  data-wl-item={sectionKey(section.id)}
                  onMouseDown={(e) => startDrag(sectionKey(section.id), e)}
                  onTouchStart={(e) => startDrag(sectionKey(section.id), e)}
                >
                  <div
                    className="tv-wl-sec-inner"
                    data-wl-head=""
                    data-testid="wl-section-head"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSecCtx({ id: section.id, title: section.title, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <button
                      type="button"
                      aria-label={section.collapsed ? `Expand ${section.title}` : `Collapse ${section.title}`}
                      aria-expanded={!section.collapsed}
                      data-testid="wl-section-toggle"
                      onClick={() => Watchlists.toggleSection(section.id)}
                      className="tv-wl-sec-btn tv-wl-sec-toggle"
                    >
                      <PanelIcon name="wl/chevron" size={18} style={{ transform: section.collapsed ? 'rotate(-90deg)' : undefined }} />
                    </button>
                    {renaming?.id === section.id ? (
                      <input
                        autoFocus
                        className="tv-wl-sec-input"
                        value={renaming.value}
                        maxLength={64}
                        spellCheck={false}
                        autoComplete="off"
                        data-testid="wl-section-input"
                        onChange={(e) => setRenaming({ id: section.id, value: e.target.value })}
                        onFocus={(e) => e.target.select()}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') commitRename();
                          else if (e.key === 'Escape') setRenaming(null);
                        }}
                      />
                    ) : (
                      <span
                        className="tv-wl-sec-label"
                        data-testid="wl-section-title"
                        title="Double-click to rename"
                        onDoubleClick={() => setRenaming({ id: section.id, value: section.title })}
                      >
                        {section.title}
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove section ${section.title}`}
                      data-testid="wl-section-remove"
                      onClick={() => Watchlists.removeSection(section.id)}
                      className="tv-wl-sec-btn tv-wl-sec-remove"
                    >
                      <PanelIcon name="wl/remove" size={18} />
                    </button>
                  </div>
                </div>
              )}
              {!section.collapsed &&
                section.shown.map((id, rowIndex) => (
                  <WatchRow
                    key={id}
                    id={id}
                    sectionId={section.id}
                    active={id === activeSymbol}
                    flag={state.flags[id] ?? null}
                    columns={state.columns}
                    logo={state.logo}
                    label={state.label}
                    tile={!state.tableView}
                    dragging={!!drag && drag.keys.includes(id)}
                    first={sectionIndex === 0 && rowIndex === 0 && section.title === ''}
                    onSelect={selectStable}
                    onRemove={Watchlists.removeSymbol}
                    onContext={onRowContext}
                    onDragStart={startDragStable}
                    onFlag={onFlagStable}
                  />
                ))}
            </div>
          ))}
          {dropLineTop !== null && drag?.drop && (
            <div className="tv-wl-drop" style={{ top: dropLineTop }} data-testid="wl-drop-line" data-target={drag.drop.target} data-type={drag.drop.type} />
          )}
          {drag &&
            createPortal(
              <div className="tv-wl-drag" style={{ transform: `translate(${drag.x}px, ${drag.y}px)`, width: drag.width }} data-testid="wl-drag-preview">
                <div className={cx('tv-wl-drag-node', drag.section && 'tv-wl-drag-sep')}>{drag.label}</div>
              </div>,
              document.body
            )}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".txt,.csv,text/plain"
        className="hidden"
        data-testid="watchlist-file"
        onChange={(e) => {
          onImportFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* List menu */}
      <Popover open={menu === 'list'} onClose={closeMenu} anchor={listBtnRef.current} offset={4} minWidth={209} className="tv-menu-ctx" testId="watchlist-menu">
        <div className="flex h-[32px] items-center justify-between pl-[8px] pr-[8px] text-[14px] text-tv-dim">
          <span>Share list</span>
          <Switch checked={false} onChange={() => toast('Sharing a list needs a TradingView account; OpenView keeps lists in this browser.')} label="Share list" />
        </div>
        <MenuItem
          icon={<PanelIcon name="list/alert" size={28} />}
          label="Add alert on the list…"
          onClick={() => {
            closeMenu();
            toast('Alerts on a whole list are not part of OpenView. Use the alert button for one symbol.');
          }}
        />
        <MenuItem icon={<PanelIcon name="list/copy" size={28} />} label="Make a copy…" testId="wl-menu-copy" onClick={() => { closeMenu(); setDialog({ kind: 'copy' }); }} />
        <MenuItem
          icon={<PanelIcon name="list/rename" size={28} />}
          label="Rename"
          testId="wl-menu-rename"
          disabled={!!flagged}
          title={flagged ? 'A flagged list is named after its colour' : undefined}
          onClick={() => { closeMenu(); setRenamingList(list.name); }}
        />
        <MenuItem
          icon={<PanelIcon name="list/section" size={28} />}
          label="Add section"
          testId="wl-menu-section"
          disabled={!!flagged}
          title={flagged ? 'A flagged list has no sections' : undefined}
          onClick={() => {
            closeMenu();
            // Above the chart's symbol when the list holds it, else at the end (TradingView).
            addSection(listSymbols(list).includes(activeSymbol) ? activeSymbol : undefined);
          }}
        />
        <MenuItem icon={<PanelIcon name="list/clear" size={28} />} label="Clear list" testId="wl-menu-clear" onClick={() => { closeMenu(); setDialog({ kind: 'clear' }); }} />
        <MenuSeparator />
        <MenuItem icon={<PanelIcon name="list/create" size={28} />} label="Create new list…" testId="wl-menu-create" onClick={() => { closeMenu(); setDialog({ kind: 'create' }); }} />
        <MenuItem icon={<PanelIcon name="list/upload" size={28} />} label="Upload list…" testId="wl-menu-upload" onClick={() => { closeMenu(); fileRef.current?.click(); }} />
        <MenuItem
          icon={<PanelIcon name="list/upload" size={28} style={{ transform: 'rotate(180deg)' }} />}
          label="Download list as TXT"
          testId="wl-menu-download"
          onClick={() => {
            closeMenu();
            exportList();
          }}
        />
        {recentLists.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Recently used</MenuLabel>
            {recentLists.map((l) => (
              <MenuItem
                key={l.id}
                icon={<span />}
                label={
                  <span className="flex min-w-0 items-center">
                    <span className="truncate">{l.name}</span>
                    {l.flag && <FlagIcon className="ml-[6px] flex-none" style={{ color: flagDef(l.flag)?.color }} />}
                  </span>
                }
                active={l.id === list.id}
                testId="wl-menu-list"
                onClick={() => {
                  closeMenu();
                  Watchlists.setActive(l.id);
                }}
              />
            ))}
          </>
        )}
        <MenuSeparator />
        <MenuItem icon={<PanelIcon name="list/open" size={28} />} label="Open list…" hint="Shift + W" testId="wl-menu-open" onClick={() => { closeMenu(); setDialog({ kind: 'open' }); }} />
      </Popover>

      {/* Settings: TradingView's menu (watchlist-widget bundle): the table view switch, then, in the table view, the columns and the symbol display. */}
      <Popover open={menu === 'more'} onClose={closeMenu} anchor={moreRef.current} align="end" offset={4} minWidth={210} testId="watchlist-settings-menu">
        <div className="flex h-[32px] items-center justify-between gap-3 pl-[8px] pr-[8px] text-[14px] text-tv-dim">
          <span>Table view</span>
          <Switch checked={state.tableView} onChange={(next) => Watchlists.setDisplay({ tableView: next })} label="Table view" testId="wl-table-view" />
        </div>
        {state.tableView && (
          <>
            <MenuSeparator />
            <MenuLabel>Customize columns</MenuLabel>
            {(
              [
                ['last', 'Last'],
                ['chg', 'Change'],
                ['chgp', 'Change %'],
                ['vol', 'Volume'],
                ['ext', 'Extended Hours'],
              ] as Array<[WatchColumn, string]>
            ).map(([id, label]) => (
              <MenuItem key={id} label={label} checked={state.columns[id]} testId={`wl-col-${id}`} onClick={() => Watchlists.setColumn(id, !state.columns[id])} />
            ))}
            <MenuSeparator />
            <MenuLabel>Symbol display</MenuLabel>
            <MenuItem label="Logo" checked={state.logo} testId="wl-display-logo" onClick={() => Watchlists.setDisplay({ logo: !state.logo })} />
            <MenuItem label="Ticker" checked={state.label === 'ticker'} testId="wl-display-ticker" onClick={() => Watchlists.setDisplay({ label: 'ticker' })} />
            <MenuItem label="Description" checked={state.label === 'description'} testId="wl-display-description" onClick={() => Watchlists.setDisplay({ label: 'description' })} />
          </>
        )}
      </Popover>

      {/* Row menu: TradingView's symbol-list context menu (bundle 52094) and the watchlist's own rows (ref/tv 51). */}
      <Popover open={!!ctx} onClose={() => setCtx(null)} point={ctx ? { x: ctx.x, y: ctx.y } : null} minWidth={254} className="tv-menu-ctx" testId="wl-row-menu">
        {ctx && (
          <>
            <MenuItem
              icon={<span />}
              label={`Flag/Unflag ${ctxTicker}`}
              hint="Alt + ↵"
              testId="wl-ctx-flag"
              onClick={() => {
                Watchlists.toggleFlag(ctx.symbol);
                setCtx(null);
              }}
            />
            <div className="tv-wl-dots">
              <FlagColorSelector
                value={state.flags[ctx.symbol] ?? null}
                testId="wl-ctx-flag-color"
                onPick={(color) => {
                  Watchlists.setFlag(ctx.symbol, color);
                  setCtx(null);
                }}
              />
            </div>
            <MenuItem
              icon={<span />}
              label="Unflag all symbols"
              testId="wl-ctx-unflag-all"
              disabled={Object.keys(state.flags).length === 0}
              onClick={() => {
                setCtx(null);
                setDialog({ kind: 'unflag' });
              }}
            />
            <MenuSeparator />
            <SubMenu icon={<PanelIcon name="ctx/addToList" size={28} />} label={`Add ${ctxTicker} to watchlist`} minWidth={200} testId="wl-ctx-add-to">
              {/* Every list, the open one first; a tick marks the lists that hold the symbol, a click adds or removes it. */}
              {[...state.lists.filter((l) => l.id === list.id), ...otherLists].map((l) => {
                const has = listSymbols(l).includes(ctx.symbol);
                return (
                  <MenuItem
                    key={l.id}
                    label={l.name}
                    checked={has}
                    testId="wl-ctx-add-to-list"
                    onClick={() => {
                      if (has) Watchlists.removeSymbol(ctx.symbol, l.id);
                      else Watchlists.addSymbol(ctx.symbol, { listId: l.id });
                    }}
                  />
                );
              })}
              <MenuSeparator />
              <MenuItem
                label="Create new list…"
                checked={false}
                testId="wl-ctx-add-to-new"
                onClick={() => {
                  const symbol = ctx.symbol;
                  setCtx(null);
                  setDialog({ kind: 'create', symbols: [symbol] });
                }}
              />
            </SubMenu>
            <MenuItem
              icon={<PanelIcon name="ctx/compare" size={28} />}
              label={`Add ${ctxTicker} to compare`}
              onClick={() => {
                setCtx(null);
                toast('Comparing symbols on one chart is not part of OpenView yet.');
              }}
            />
            <MenuItem
              icon={<PanelIcon name="ctx/note" size={28} />}
              label={`Add note for ${ctxTicker}`}
              onClick={() => {
                setCtx(null);
                toast('Notes are not part of OpenView.');
              }}
            />
            <MenuSeparator />
            <MenuItem
              icon={<PanelIcon name="list/section" size={28} />}
              label="Add section"
              testId="wl-ctx-section"
              disabled={!!flagged}
              onClick={() => {
                const before = ctx.symbol;
                setCtx(null);
                addSection(before);
              }}
            />
            <MenuItem
              icon={<PanelIcon name="ctx/plus" size={28} />}
              label="Add symbol"
              testId="wl-ctx-add-symbol"
              onClick={() => {
                const after = ctx.symbol;
                setCtx(null);
                onAddSymbol(after);
              }}
            />
          </>
        )}
      </Popover>

      {/* Section menu */}
      <Popover open={!!secCtx} onClose={() => setSecCtx(null)} point={secCtx ? { x: secCtx.x, y: secCtx.y } : null} minWidth={200} className="tv-menu-ctx" testId="wl-section-menu">
        {secCtx && (
          <>
            <MenuItem
              icon={<PanelIcon name="list/rename" size={28} />}
              label="Rename section"
              testId="wl-section-rename"
              onClick={() => {
                setRenaming({ id: secCtx.id, value: secCtx.title });
                setSecCtx(null);
              }}
            />
            <MenuItem
              icon={<PanelIcon name="wl/remove" size={18} />}
              label="Remove section"
              onClick={() => {
                Watchlists.removeSection(secCtx.id);
                setSecCtx(null);
              }}
            />
          </>
        )}
      </Popover>

      {dialog?.kind === 'copy' && (
        <NameDialog
          title="Make copy of watchlist"
          label="New watchlist name"
          initial=""
          action="Make copy"
          testId="wl-copy-dialog"
          onSubmit={(name) => {
            Watchlists.copy(dialog.id ?? list.id, name);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'create' && (
        <NameDialog
          title="Create watchlist"
          label="New watchlist name"
          initial=""
          action="Create"
          testId="wl-create-dialog"
          onSubmit={(name) => {
            Watchlists.create(name, dialog.symbols ? [{ id: 'first', title: '', symbols: dialog.symbols }] : []);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'clear' && (
        <ConfirmDialog
          title="Clear all symbols?"
          text={flagged ? `Doing this will take the ${flagged.label} flag off all its symbols.` : 'Doing this will remove all symbols from your watchlist.'}
          action="Clear"
          danger
          testId="wl-clear-dialog"
          onConfirm={() => Watchlists.clear(list.id)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'unflag' && (
        <ConfirmDialog
          title="Unflag all symbols?"
          text="Doing this will unflag all symbols from all your watchlists."
          action="Unflag"
          danger
          testId="wl-unflag-dialog"
          onConfirm={() => Watchlists.clearFlags()}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'open' && <OpenListDialog onClose={() => setDialog(null)} onCopy={(id) => setDialog({ kind: 'copy', id })} />}
      {flagPop && state.flags[flagPop.symbol] !== undefined && flagPop.anchor.isConnected && (
        <FlagPopup
          anchor={flagPop.anchor}
          color={state.flags[flagPop.symbol]}
          onPick={(color) => {
            Watchlists.setFlag(flagPop.symbol, color);
            setFlagPop(null);
          }}
          onClose={() => setFlagPop(null)}
        />
      )}
    </>
  );
};
