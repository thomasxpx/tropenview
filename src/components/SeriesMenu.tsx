import React from 'react';
import { describeSymbol } from '../services/symbolMeta';
import { sourceOf } from '../services/symbolIds';
import { activeList, listSymbols, useWatchlists, Watchlists } from '../services/watchlists';
import { formatPrice } from '../lib/format';
import { copyText } from '../lib/clipboard';
import { SERIES_MENU_ICONS, SERIES_MENU_ORDER, SERIES_MENU_ROWS, type SeriesMenuIconName } from '../tv/seriesMenu';
import { MenuItem, MenuSeparator, Popover, SubMenu, toast } from './ui';

/**
 * TradingView's menu of the main series: the legend's "More" button and the right click on the
 * series open the same list (`_contextMenuActionsForSeries` in its chunk `chart-actions-provider`).
 * Rows, order, separators, labels, shortcuts and icons are generated from its bundles into
 * ../tv/seriesMenu.ts (ref/tv/code/kit/series-menu.json says where each one comes from).
 *
 * Rows that have nothing behind them in OpenView stay in the menu and answer with a toast:
 * "Add order", "News", "Table view", the entries of "Move to" and "No scale (fullscreen)" (and "Add financial
 * metric" for a symbol TradingView would offer it for).
 */

type SeriesOrderOp = 'front' | 'back' | 'forward' | 'backward';

interface SeriesMenuProps {
  open: boolean;
  onClose: () => void;
  /** Viewport point of the menu's top-left corner. */
  point: { x: number; y: number } | null;
  symbol: string;
  /** The price the rows name: the last close from the legend, the price under the pointer on a right click. */
  price: number | null;
  precision: number;
  hidden: boolean;
  scaleSide: 'left' | 'right';
  /** Which "Visual order" steps are possible from where the series is. */
  order: Record<SeriesOrderOp, boolean>;
  /** "Move to" is offered when the series shares its pane or has a pane to merge with. */
  move: { paneAbove: boolean; paneBelow: boolean; shared: boolean };
  onAlert?: (price: number | null) => void;
  onIndicators?: () => void;
  onSymbolInfo: () => void;
  onPaste: () => void;
  onOrder: (op: SeriesOrderOp) => void;
  onPinScale: (side: 'left' | 'right') => void;
  onToggleHidden: () => void;
  onTextNote: (price: number | null) => void;
  /** "Create new list…": TradingView's create-watchlist dialog with the symbol in the new list (`userCreateWatchlistThunk`). */
  onCreateList: () => void;
  onSettings?: () => void;
}

export const SeriesMenuIcon: React.FC<{ name: SeriesMenuIconName; size?: number; className?: string }> = ({ name, size = 28, className }) => (
  <span
    className={className ? `tv-icon ${className}` : 'tv-icon'}
    style={{ width: size, height: size }}
    aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: SERIES_MENU_ICONS[name] }}
  />
);

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

/**
 * TradingView's rule for "Add financial metric for X…" (`_createActionAddFundamentals`): the symbol's type is not
 * `forex` and it has no `crypto` typespec. Every market OpenView draws is crypto-typed on TradingView: Binance pairs
 * are `spot` + `crypto`, Hyperliquid perpetuals `swap` + `perpetual`, `crypto`, and even its tokenized stocks are
 * `spot` + `crypto` (symbol search, exchange HYPERLIQUID). So the row shows for none of them today; a source of real
 * stocks would get it.
 */
function hasFinancials(symbol: string): boolean {
  // Alpaca's stocks and ETFs are the real ones (`stock` + `common`, `fund` + `etf`): they get the row.
  // A spread is `spread` + `dynamic` on TradingView (its resolve_symbol): no `crypto` typespec, so it gets the row too.
  const source = sourceOf(symbol);
  const typespecs = source === 'alpaca' ? [] : source === 'spread' ? ['dynamic'] : ['crypto'];
  return !typespecs.includes('crypto');
}

export const SeriesMenu: React.FC<SeriesMenuProps> = (p) => {
  const watchlists = useWatchlists();
  const meta = describeSymbol(p.symbol);
  const title = meta.ticker;
  const priceText = p.price !== null ? formatPrice(p.price, p.precision) : '';
  const done = (fn?: () => void) => () => {
    p.onClose();
    fn?.();
  };
  const unavailable = (what: string) => done(() => toast(`${what} is not available in OpenView yet.`));

  const copyPrice = () => {
    if (p.price === null) return;
    // TradingView copies the number without the locale's grouping.
    const text = String(Number(p.price.toFixed(p.precision)));
    // Where the browser gives no way to copy, the toast carries the number.
    void copyText(text).then((copied) => toast(copied ? 'Price copied.' : `Price: ${text}`));
  };

  // "Add X to watchlist": the open list first with the shortcut, then the others by name; a row adds or removes the
  // symbol and keeps the menu open (`doNotCloseOnClick`), then "Create new list…" (the watchlist's own name dialog).
  const active = activeList(watchlists);
  const lists = [...watchlists.lists].sort((a, b) => (a.id === active.id ? -1 : b.id === active.id ? 1 : a.name.localeCompare(b.name)));
  const toggleInList = (listId: string, has: boolean) => {
    if (has) Watchlists.removeSymbol(p.symbol, listId);
    else Watchlists.addSymbol(p.symbol, { listId });
  };
  const pin = SERIES_MENU_ROWS.pinToScale;
  const touch = typeof window !== 'undefined' && window.matchMedia('(any-hover: none)').matches;
  const rows: Record<string, React.ReactNode> = {
    alert: p.onAlert && (
      <MenuItem
        key="alert"
        icon={<SeriesMenuIcon name="alert" />}
        label={p.price !== null ? fill(SERIES_MENU_ROWS.alert.label, { title, price: priceText }) : fill(SERIES_MENU_ROWS.alert.labelNoPrice, { title })}
        hint={SERIES_MENU_ROWS.alert.shortcut}
        testId="series-menu-alert"
        onClick={done(() => p.onAlert?.(p.price))}
      />
    ),
    order: p.price !== null && (
      <MenuItem
        key="order"
        icon={<SeriesMenuIcon name="order" />}
        label={fill(SERIES_MENU_ROWS.order.label, { displaySymbol: title, formattedPrice: priceText })}
        hint={SERIES_MENU_ROWS.order.shortcut}
        testId="series-menu-order"
        onClick={unavailable('Trading')}
      />
    ),
    indicator: (
      <MenuItem
        key="indicator"
        icon={<SeriesMenuIcon name="indicator" />}
        label={fill(SERIES_MENU_ROWS.indicator.label, { studyTitle: title })}
        testId="series-menu-indicator"
        onClick={done(p.onIndicators)}
      />
    ),
    financials: hasFinancials(p.symbol) && (
      <MenuItem
        key="financials"
        icon={<SeriesMenuIcon name="financials" />}
        label={fill(SERIES_MENU_ROWS.financials.label, { instrumentName: title })}
        testId="series-menu-financials"
        onClick={unavailable('Financial metrics')}
      />
    ),
    symbolInfo: (
      <MenuItem key="symbolInfo" icon={<SeriesMenuIcon name="symbolInfo" />} label={SERIES_MENU_ROWS.symbolInfo.label} testId="series-menu-symbol-info" onClick={done(p.onSymbolInfo)} />
    ),
    news: <MenuItem key="news" icon={<SeriesMenuIcon name="news" />} label={SERIES_MENU_ROWS.news.label} testId="series-menu-news" onClick={unavailable('News')} />,
    copyPrice: p.price !== null && (
      <MenuItem key="copyPrice" icon={null} label={fill(SERIES_MENU_ROWS.copyPrice.label, { price: priceText })} testId="series-menu-copy-price" onClick={done(copyPrice)} />
    ),
    paste: <MenuItem key="paste" icon={null} label={SERIES_MENU_ROWS.paste.label} hint={SERIES_MENU_ROWS.paste.shortcut} testId="series-menu-paste" onClick={done(p.onPaste)} />,
    // TradingView leaves "Table view" out on a touch device (its `mobiletouch`).
    tableView: !touch && <MenuItem key="tableView" icon={null} label={SERIES_MENU_ROWS.tableView.label} testId="series-menu-table-view" onClick={unavailable('Table view')} />,
    visualOrder: (
      <SubMenu key="visualOrder" icon={<SeriesMenuIcon name="visualOrder" />} label={SERIES_MENU_ROWS.visualOrder.label} minWidth={180} testId="series-menu-visual-order">
        {(['front', 'back', 'forward', 'backward'] as SeriesOrderOp[]).map((op, i) => (
          <MenuItem key={op} label={SERIES_MENU_ROWS.visualOrder.sub[i]} disabled={!p.order[op]} testId={`series-menu-order-${op}`} onClick={done(() => p.onOrder(op))} />
        ))}
      </SubMenu>
    ),
    moveTo: (p.move.shared || p.move.paneAbove || p.move.paneBelow) && (
      <SubMenu key="moveTo" icon={<SeriesMenuIcon name="moveTo" />} label={SERIES_MENU_ROWS.moveTo.label} minWidth={200} testId="series-menu-move-to">
        {/* TradingView: merge up, unmerge up, merge down, unmerge down, each only where it applies. */}
        {p.move.paneAbove && <MenuItem label={SERIES_MENU_ROWS.moveTo.sub[0]} testId="series-menu-move-existing-above" onClick={unavailable('Moving the main series to another pane')} />}
        {p.move.shared && <MenuItem label={SERIES_MENU_ROWS.moveTo.sub[1]} testId="series-menu-move-new-above" onClick={unavailable('Moving the main series to another pane')} />}
        {p.move.paneBelow && <MenuItem label={SERIES_MENU_ROWS.moveTo.sub[2]} testId="series-menu-move-existing-below" onClick={unavailable('Moving the main series to another pane')} />}
        {p.move.shared && <MenuItem label={SERIES_MENU_ROWS.moveTo.sub[3]} testId="series-menu-move-new-below" onClick={unavailable('Moving the main series to another pane')} />}
      </SubMenu>
    ),
    pinToScale: (
      <SubMenu
        key="pinToScale"
        icon={<SeriesMenuIcon name="pinToScale" />}
        label={p.scaleSide === 'left' ? pin.labels.left : pin.labels.right}
        minWidth={220}
        testId="series-menu-pin-to-scale"
      >
        {p.scaleSide === 'right' ? (
          <MenuItem checked label={pin.sub.pinnedRight} testId="series-menu-pin-right" onClick={done()} />
        ) : (
          <MenuItem checked={false} label={pin.sub.newRight} testId="series-menu-pin-right" onClick={done(() => p.onPinScale('right'))} />
        )}
        {/* A scale of its own on the side it is on already: the series cannot be detached from the scale it shares. */}
        {p.scaleSide === 'right' && <MenuItem checked={false} label={pin.sub.newRight} disabled testId="series-menu-pin-new-right" />}
        <MenuSeparator />
        {p.scaleSide === 'left' ? (
          <MenuItem checked label={pin.sub.pinnedLeft} testId="series-menu-pin-left" onClick={done()} />
        ) : (
          <MenuItem checked={false} label={pin.sub.newLeft} testId="series-menu-pin-left" onClick={done(() => p.onPinScale('left'))} />
        )}
        {p.scaleSide === 'left' && <MenuItem checked={false} label={pin.sub.newLeft} disabled testId="series-menu-pin-new-left" />}
        <MenuSeparator />
        <MenuItem checked={false} label={pin.sub.noScale} testId="series-menu-no-scale" onClick={unavailable('A series without a scale')} />
      </SubMenu>
    ),
    hide: (
      <MenuItem
        key="hide"
        icon={<SeriesMenuIcon name={p.hidden ? 'hideHidden' : 'hide'} />}
        label={p.hidden ? SERIES_MENU_ROWS.hide.labelHidden : SERIES_MENU_ROWS.hide.label}
        testId="series-menu-hide"
        onClick={done(p.onToggleHidden)}
      />
    ),
    watchlist: (
      <SubMenu
        key="watchlist"
        icon={<SeriesMenuIcon name="watchlist" />}
        label={fill(SERIES_MENU_ROWS.watchlist.label, { symbol: title })}
        minWidth={220}
        testId="series-menu-watchlist"
      >
        {lists.map((list) => {
          const has = listSymbols(list).includes(p.symbol);
          return (
            <MenuItem
              key={list.id}
              checked={has}
              label={list.name}
              hint={list.id === active.id ? SERIES_MENU_ROWS.watchlist.shortcut : undefined}
              testId="series-menu-watchlist-list"
              onClick={() => toggleInList(list.id, has)}
            />
          );
        })}
        <MenuSeparator />
        <MenuItem checked={false} label={SERIES_MENU_ROWS.watchlist.sub[3]} testId="series-menu-watchlist-new" onClick={done(p.onCreateList)} />
      </SubMenu>
    ),
    textNote: (
      <MenuItem
        key="textNote"
        icon={<SeriesMenuIcon name="textNote" />}
        label={fill(SERIES_MENU_ROWS.textNote.label, { symbol: title })}
        hint={SERIES_MENU_ROWS.textNote.shortcut}
        testId="series-menu-text-note"
        onClick={done(() => p.onTextNote(p.price))}
      />
    ),
    settings: p.onSettings && (
      <MenuItem key="settings" icon={<SeriesMenuIcon name="settings" />} label={SERIES_MENU_ROWS.settings.label} testId="series-menu-settings" onClick={done(p.onSettings)} />
    ),
  };

  // Separators as TradingView places them: never first, never last, never two in a row.
  const out: React.ReactNode[] = [];
  let pendingSep = false;
  SERIES_MENU_ORDER.forEach((key, i) => {
    if (key === '-') {
      pendingSep = out.length > 0;
      return;
    }
    const row = rows[key];
    if (!row) return;
    if (pendingSep) out.push(<MenuSeparator key={`sep-${i}`} />);
    pendingSep = false;
    out.push(row);
  });

  return (
    <Popover open={p.open} onClose={p.onClose} point={p.point} className="tv-menu-ctx tv-menu-series" testId="series-menu">
      {out}
    </Popover>
  );
};
