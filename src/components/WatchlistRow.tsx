/** A row of the watchlist: the symbol with its flag and logo, the columns, the last price with TradingView's tick colours. */
import React, { useEffect, useRef, useState } from 'react';
import { describeSymbol, useSymbolMetaVersion } from '../services/symbolMeta';
import { Quote, useQuote } from '../services/quotes';
import { WatchColumn } from '../services/watchlists';
import { DASH, formatCompact, formatPercent, formatPrice, formatSigned } from '../lib/format';
import { cx, SymbolLogo } from './ui';
import { PanelIcon } from '../tv/PanelIcon';
import { flagDef, FlagIcon, flagVars } from './WatchlistFlags';

export const COLUMNS: WatchColumn[] = ['last', 'chg', 'chgp', 'vol', 'ext'];

/** The watchlist prints a gain without a plus sign: "0.22", "0.25%". */
export function plain(text: string): string {
  return text.charAt(0) === '+' ? text.slice(1) : text;
}

/**
 * TradingView's tick display (the last cell of its watchlist, bundle 79972, and `LastPrice` of the
 * details, bundle 16121): on a new price the whole number takes the tick's colour for 500 ms, then
 * only the digits that changed keep it, until the next tick.
 */
export function useTick(text: string, price: number | undefined): { head: string; tail: string; dir: 'up' | 'down' | null; flash: boolean } {
  const prev = useRef<{ text: string; price: number } | null>(null);
  const timer = useRef<number | null>(null);
  const [tick, setTick] = useState<{ from: number; up: boolean; text: string } | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );
  useEffect(() => {
    if (price === undefined) return;
    const before = prev.current;
    prev.current = { text, price };
    if (!before || before.price === price) return;
    const n = Math.min(text.length, before.text.length);
    let i = 0;
    while (i < n && text[i] === before.text[i]) i++;
    setTick({ from: i, up: price > before.price, text });
    setFlash(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setFlash(false);
    }, 500);
  }, [text, price]);
  if (!tick || tick.text !== text) return { head: text, tail: '', dir: null, flash: false };
  return { head: text.slice(0, tick.from), tail: text.slice(tick.from), dir: tick.up ? 'up' : 'down', flash };
}

/** Last price with TradingView's tick colours. */
const LastCell: React.FC<{ quote: Quote | undefined; end: boolean; tile?: boolean }> = ({ quote, end, tile }) => {
  const text = quote ? formatPrice(quote.price, quote.precision) : DASH;
  const { head, tail, dir, flash } = useTick(text, quote?.price);
  const tone = dir === 'up' ? 'tv-wl-up' : 'tv-wl-down';
  return (
    <span className={cx('tv-wl-cell', tile ? 'tv-wl-tileitem' : 'tv-wl-cell-last', end && 'tv-wl-cell-end')} data-col="last" data-flash={flash && dir ? dir : undefined} data-tick={dir ?? undefined}>
      <span className={cx('tv-wl-inner', flash && dir && tone)}>
        {flash || !dir || !tail ? (
          text
        ) : (
          <>
            {head}
            <span className={tone}>{tail}</span>
          </>
        )}
      </span>
    </span>
  );
};

interface WatchRowProps {
  id: string;
  sectionId: string;
  active: boolean;
  /** Flag colour id. */
  flag: string | null;
  columns: Record<WatchColumn, boolean>;
  logo: boolean;
  label: 'ticker' | 'description';
  /** TradingView's tile view (table view off): the ticker over its description, the price over its change. */
  tile: boolean;
  dragging: boolean;
  /** The first item of the list: no line above it. */
  first: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onContext: (id: string, sectionId: string, x: number, y: number) => void;
  onDragStart: (id: string, e: React.MouseEvent | React.TouchEvent) => void;
  /** A click on the row's flag. */
  onFlag: (id: string, marker: HTMLElement) => void;
}

export const WatchRow: React.FC<WatchRowProps> = React.memo(
  ({ id, sectionId, active, flag, columns, logo, label, tile, dragging, first, onSelect, onRemove, onContext, onDragStart, onFlag }) => {
    const quote = useQuote(id);
    useSymbolMetaVersion();
    const meta = describeSymbol(id);
    const tone = !quote || quote.changePct === null || quote.changePct === 0 ? undefined : quote.changePct > 0 ? 'tv-wl-up' : 'tv-wl-down';
    const lastColumn = [...COLUMNS].reverse().find((c) => columns[c]);
    const def = flagDef(flag);
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.altKey) onSelect(id);
          else if (e.key === 'Delete' || e.key === 'Backspace') onRemove(id);
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // The arrows walk the list and load each symbol, as on TradingView.
            const rows = Array.from(e.currentTarget.closest('[data-testid="watchlist"]')?.querySelectorAll<HTMLElement>('[data-testid="wl-row"]') ?? []);
            const next = rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)];
            if (!next) return;
            e.preventDefault();
            next.focus();
            const symbol = next.getAttribute('data-symbol');
            if (symbol) onSelect(symbol);
          }
        }}
        onMouseDown={(e) => {
          if (e.button === 0) onDragStart(id, e);
        }}
        onTouchStart={(e) => onDragStart(id, e)}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext(id, sectionId, e.clientX, e.clientY);
        }}
        className={cx('tv-wl-row', tile && 'tv-wl-row-tile', dragging && 'opacity-40')}
        data-testid="wl-row"
        data-wl-item={id}
        data-symbol={id}
        data-section={sectionId}
        data-source={meta.source}
        data-active={active ? 'true' : undefined}
        data-flag={def ? def.id : undefined}
        data-first={first ? '' : undefined}
        data-label={tile ? 'ticker' : label}
        data-view={tile ? 'tile' : 'table'}
        title={`${meta.description} · ${meta.exchange}`}
      >
        <div className="tv-wl-ind">
          <button
            type="button"
            tabIndex={-1}
            className="tv-wl-flag"
            style={flagVars(flag)}
            data-color={def ? def.id : undefined}
            data-testid="wl-flag"
            aria-label={def ? `Unflag ${meta.ticker}` : `Flag ${meta.ticker}`}
            aria-pressed={!!def}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onFlag(id, e.currentTarget);
            }}
          >
            <FlagIcon />
          </button>
        </div>
        {tile ? (
          <>
            <div className="tv-wl-sym tv-wl-sym-tile">
              {logo && <SymbolLogo symbol={id} size={24} />}
              <div className="tv-wl-tilewrap">
                <div className="tv-wl-tilename">
                  <span className="tv-wl-symtext" data-col="symbol">
                    {meta.ticker}
                  </span>
                </div>
                <div className="tv-wl-desc">{meta.description}</div>
              </div>
            </div>
            <div className="tv-wl-tilechanges">
              <LastCell quote={quote} end={false} tile />
              <div className="tv-wl-flexcell">
                <span className="tv-wl-cell tv-wl-tileitem tv-wl-tilechange" data-col="chg">
                  <span className={cx('tv-wl-inner', tone)}>{quote ? plain(formatSigned(quote.changeAbs, quote.precision)) : DASH}</span>
                </span>
                <span className="tv-wl-cell tv-wl-tileitem tv-wl-tilechange" data-col="chgp">
                  <span className={cx('tv-wl-inner', tone)}>{quote ? plain(formatPercent(quote.changePct)) : DASH}</span>
                </span>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="tv-wl-sym">
              {logo && <SymbolLogo symbol={id} size={18} />}
              <span className="tv-wl-symtext" data-col="symbol">
                {label === 'description' ? meta.description : meta.ticker}
              </span>
            </div>
            {columns.last && <LastCell quote={quote} end={lastColumn === 'last'} />}
            {columns.chg && (
              <span className={cx('tv-wl-cell', lastColumn === 'chg' && 'tv-wl-cell-end')} data-col="chg">
                <span className={cx('tv-wl-inner', tone)}>{quote ? plain(formatSigned(quote.changeAbs, quote.precision)) : DASH}</span>
              </span>
            )}
            {/* The percentage column stays in the DOM when hidden: the price check and the alerts read it. */}
            <span className={cx('tv-wl-cell', lastColumn === 'chgp' && 'tv-wl-cell-end', !columns.chgp && 'hidden')} data-col="chgp">
              <span className={cx('tv-wl-inner', tone)}>{quote ? plain(formatPercent(quote.changePct)) : DASH}</span>
            </span>
            {columns.vol && (
              <span className={cx('tv-wl-cell', lastColumn === 'vol' && 'tv-wl-cell-end')} data-col="vol">
                <span className="tv-wl-inner">{quote && quote.volumeUsd !== null ? formatCompact(quote.volumeUsd) : DASH}</span>
              </span>
            )}
            {/* TradingView's extended-hours cell: the change in percent of the pre- or post-market that runs, empty in any other session. */}
            {columns.ext && (
              <span className={cx('tv-wl-cell', lastColumn === 'ext' && 'tv-wl-cell-end')} data-col="ext" data-session={quote?.ext?.session} data-source={quote?.ext?.source}>
                {quote?.ext && quote.ext.changePct !== null && (
                  <span className={cx('tv-wl-inner', quote.ext.changePct > 0 ? 'tv-wl-up' : quote.ext.changePct < 0 ? 'tv-wl-down' : undefined)}>{plain(formatPercent(quote.ext.changePct))}</span>
                )}
              </span>
            )}
          </>
        )}
        <div className="tv-wl-end">
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Remove ${meta.ticker} from the watchlist`}
            data-testid="wl-remove"
            className="tv-wl-bin"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(id);
            }}
          >
            <PanelIcon name="wl/remove" size={18} />
          </button>
        </div>
      </div>
    );
  }
);
WatchRow.displayName = 'WatchRow';
