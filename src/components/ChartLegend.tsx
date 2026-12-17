import React, { useEffect, useRef, useState } from 'react';
import type { ChartEngine } from '../chart/engine';
import { withAlpha } from '../lib/color';
import type { ChartSettings } from '../lib/chartSettings';
import { compareSymbol, DataSource, indicatorDef, legendArgs, unavailableReason } from '../lib/indicators';
import { intervalDef } from '../lib/intervals';
import { formatFunding, formatPrice, formatUsd, MINUS } from '../lib/format';
import { describeSymbol, useSymbolMetaVersion } from '../services/symbolMeta';
import { sourceOf } from '../services/symbolIds';
import { useQuote } from '../services/quotes';
import { tvBarSources, tvBarSourceVersion, useTvStatus, type TvStatus } from '../services/tv';
import { LEGEND_MARKET_STATUS, MarketStatusIcon } from '../tv/marketStatus';
import { useStore } from '../lib/store';
import type { IndicatorInstance } from '../types';
import { cx, MenuItem, MenuSeparator, Popover, SymbolLogo } from './ui';
import { TvIcon } from '../tv/Icon';
import { FLAG_COLORS, useWatchlists, Watchlists, watchlistsStore } from '../services/watchlists';
import { LEGEND_MODES, LEGEND_TEXT } from '../tv/seriesMenu';
import { SeriesMenuIcon } from './SeriesMenu';
import { FlagPopup } from './WatchlistFlags';
import { formatUsdCompact } from '../shared/liqmap';

/** The heatmap's colour scale, bottom to top (src/shared/liqmap.ts `liqColor`). */
const LIQ_SCALE = 'linear-gradient(to top, rgba(68, 1, 84, 0.55) 0%, rgb(59, 82, 139) 25%, rgb(33, 145, 140) 50%, rgb(94, 201, 98) 75%, rgb(253, 231, 37) 100%)';

/**
 * The status line over the chart, TradingView style: symbol title with the
 * O/H/L/C values of the bar under the crosshair, then one row per indicator
 * (title, inputs, values) with its buttons on hover. Indicators that live in
 * their own pane get their row at the top of that pane.
 */

interface ChartLegendProps {
  engineRef: React.MutableRefObject<ChartEngine | null>;
  /** Redraw requests from the chart (crosshair moved, data changed, panes moved). */
  bus: Set<() => void>;
  hoverRef: React.MutableRefObject<number | null>;
  symbol: string;
  interval: string;
  indicators: IndicatorInstance[];
  compact: boolean;
  /** The layout has several charts: TradingView keeps the interval in the title of a narrow chart there. */
  multi?: boolean;
  settings: ChartSettings;
  axisWidth: number;
  /** Width of the second price axis on the other side of the pane (a compared symbol on a "New price scale"). */
  axis2Width?: number;
  /** Why a compared symbol has no line, by symbol. */
  compareErrors?: Record<string, string>;
  onOpenSymbolSearch?: () => void;
  /** "Change interval": a click on the interval in the title. */
  onOpenIntervalDialog?: () => void;
  /** A double click on the title: the chart settings on their Symbol tab. */
  onOpenSymbolSettings?: () => void;
  /** The main series is hidden ("Hide" in its menu): the title is greyed and the eye stays beside it. */
  seriesHidden?: boolean;
  onToggleSeries?: () => void;
  /** The main series is the selected source: its title block is framed in blue. */
  seriesSelected?: boolean;
  onSelectSeries?: () => void;
  /** The "More" button: open (or close) the series menu under it. */
  onSeriesMenu?: (button: HTMLElement) => void;
  seriesMenuOpen?: boolean;
  onToggleVisible: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onRemove: (id: string) => void;
  onMove?: (id: string, direction: -1 | 1) => void;
  /** A double click on the strip of a collapsed pane: maximize it, or open it again with Ctrl / ⌘. */
  onTogglePane?: (paneIndex: number, mod: boolean) => void;
}

function signed(value: number, precision: number): string {
  return `${value >= 0 ? '+' : MINUS}${formatPrice(Math.abs(value), precision)}`;
}

function signedPercent(value: number): string {
  return `${value >= 0 ? '+' : MINUS}${Math.abs(value).toFixed(2)}%`;
}

export const ChartLegend: React.FC<ChartLegendProps> = ({
  engineRef,
  bus,
  hoverRef,
  symbol,
  interval,
  indicators,
  compact,
  multi,
  settings,
  axisWidth,
  axis2Width = 0,
  compareErrors,
  onOpenSymbolSearch,
  onOpenIntervalDialog,
  onOpenSymbolSettings,
  seriesHidden,
  onToggleSeries,
  seriesSelected,
  onSelectSeries,
  onSeriesMenu,
  seriesMenuOpen,
  onToggleVisible,
  onOpenSettings,
  onRemove,
  onMove,
  onTogglePane,
}) => {
  const [, setTick] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [more, setMore] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  useEffect(() => {
    const redraw = () => setTick((t) => (t + 1) % 1_000_000);
    bus.add(redraw);
    return () => {
      bus.delete(redraw);
    };
  }, [bus]);

  const engine = engineRef.current;
  useSymbolMetaVersion();
  const meta = describeSymbol(symbol);
  // One of TradingView's own symbols: its market's state, its delay, and where the bars came from.
  const tvStatus = useTvStatus(symbol);
  useStore(tvBarSourceVersion);
  const barSource = tvStatus ? tvBarSources.get(symbol) ?? 'tradingview' : null;
  const source = sourceOf(symbol);
  const status = settings.statusLine;
  const bars = engine?.getViewBars() ?? [];
  const hover = hoverRef.current;
  const index = hover !== null && hover >= 0 && hover < bars.length ? hover : bars.length - 1;
  const bar = index >= 0 ? bars[index] : undefined;
  const prev = index > 0 ? bars[index - 1] : undefined;
  const precision = engine?.pricePrecision ?? 2;
  const paneWidth = engine?.mainPaneSize().width ?? 0;
  // TradingView's legend by the width it has (chart-widget-gui, `updateMode`; the width is the pane's less the 4px
  // of `css_value_chart_gui_wrapper_column_gap`): under 442px the exchange leaves the title, and the interval with
  // it unless the layout has several charts, where it stays down to 192px; under 542px the values go under the
  // title (`directionColumn`); at 272px and less Open, High and Low (its "unimportant" values) go. A phone keeps
  // the title and the close with its change (ref/tv/shots/45).
  const mobile = compact && !multi;
  const avail = paneWidth > 0 ? Math.max(0, paneWidth - LEGEND_MODES.columnGap) : Number.POSITIVE_INFINITY;
  const showExchange = !mobile && avail >= LEGEND_MODES.noExchangeProviderAndInterval;
  const showInterval = !mobile && avail >= (multi ? LEGEND_MODES.noIntervalForMultiChart : LEGEND_MODES.noExchangeProviderAndInterval);
  const column = mobile || avail < LEGEND_MODES.directionColumn;
  const narrow = mobile || avail <= LEGEND_MODES.hideUnimportantValues;

  const up = bar ? bar.close >= bar.open : true;
  const barColor = up ? settings.symbol.upColor : settings.symbol.downColor;
  const change = bar && prev ? bar.close - prev.close : bar ? bar.close - bar.open : 0;
  const changePct = bar && prev && prev.close ? (change / prev.close) * 100 : bar && bar.open ? (change / bar.open) * 100 : 0;
  const changeColor = change >= 0 ? settings.symbol.upColor : settings.symbol.downColor;

  const backdrop: React.CSSProperties | undefined = status.background
    ? { background: withAlpha(settings.canvas.background, 1 - status.backgroundTransparency / 100) }
    : undefined;

  // TradingView's title parts: symbol · interval · provider · exchange. A HIP-3 market is listed on a builder's dex of
  // Hyperliquid: the provider is Hyperliquid and the dex is the exchange, so the description leaves the dex out here.
  const dexName = meta.source === 'hyperliquid' && !!meta.dex && / · [^·]+$/.test(meta.description) ? meta.description.slice(meta.description.lastIndexOf(' · ') + 3) : '';
  const description = dexName ? meta.description.slice(0, meta.description.lastIndexOf(' · ')) : meta.description;
  const exchangeTitles = dexName ? [meta.exchange, dexName] : [meta.exchange];
  // A spread's name and description are one and the same expression.
  const title = status.titleMode === 'ticker' || meta.ticker === description ? meta.ticker : status.titleMode === 'both' ? `${meta.ticker} · ${description}` : description;
  const iv = intervalDef(interval);

  const mainRows: IndicatorInstance[] = [];
  const subRows: Array<{ inst: IndicatorInstance; top: number; height: number; index: number }> = [];
  for (const inst of indicators) {
    const def = indicatorDef(inst.type);
    if (!def) continue;
    const box = def.pane === 'sub' && engine ? engine.paneBox(inst.id) : null;
    if (box) subRows.push({ inst, top: box.top, height: box.height, index: box.index });
    else mainRows.push(inst);
  }
  const paneCount = engine ? engine.chart.panes().length : 1;
  // TradingView's pane states: a collapsed pane is a 33px strip with the first line of its legend and nothing drawn in
  // it; the panes around a maximized one are not shown at all.
  const paneBoxes = engine ? engine.paneBoxes() : [];
  const mainCollapsed = !!engine && engine.paneCollapsed(0);
  const mainHidden = !!engine && engine.paneHidden(0);

  const row = (inst: IndicatorInstance) => (
    <IndicatorRow
      key={inst.id}
      inst={inst}
      engine={engine}
      index={index}
      source={source}
      base={meta.base}
      settings={settings}
      backdrop={backdrop}
      onToggleVisible={onToggleVisible}
      onOpenSettings={onOpenSettings}
      onRemove={onRemove}
      onMore={(anchor) => setMore({ id: inst.id, anchor })}
      compareError={compareErrors?.[compareSymbol(inst) ?? ''] ?? null}
    />
  );

  // The legends live in the pane: right of the price scale when it sits on the left.
  const scaleOnLeft = settings.scales.placement === 'left';
  const paneSpan: React.CSSProperties = scaleOnLeft ? { left: axisWidth, right: axis2Width + 4 } : { left: axis2Width, right: axisWidth + 4 };

  const moreInst = more ? indicators.find((i) => i.id === more.id) : undefined;
  const moreIsSub = !!moreInst && subRows.some((r) => r.inst.id === moreInst.id);

  // The liquidation heatmap's colour scale, as Coinglass shows it beside the map: the largest cluster at the top.
  const heatMax = engine && !mainCollapsed && !mainHidden ? engine.heatmapMax() : null;
  const mainBox = paneBoxes[0];

  return (
    <>
      {heatMax !== null && mainBox && mainBox.height >= 280 && (
        <div
          className="pointer-events-none absolute z-[8] flex flex-col items-center gap-[2px] text-[11px] leading-[14px] tabular-nums text-tv-dim"
          style={{ left: (scaleOnLeft ? axisWidth : axis2Width) + 8, top: mainBox.top + mainBox.height - 196 }}
          data-testid="liqmap-scale"
          data-max={heatMax}
        >
          <span>{formatUsdCompact(heatMax)}</span>
          <span className="block h-[104px] w-[8px] rounded-[2px]" style={{ background: LIQ_SCALE }} />
          <span>0</span>
        </div>
      )}
      {paneBoxes.map((box, paneIndex) =>
        engine && engine.paneCollapsed(paneIndex) ? (
          <div
            key={paneIndex}
            className="absolute inset-x-0 z-[9]"
            style={{ top: box.top, height: box.height, background: settings.canvas.background }}
            data-testid="pane-collapsed"
            data-pane={paneIndex}
            onDoubleClick={(e) => onTogglePane?.(paneIndex, e.ctrlKey || e.metaKey)}
          />
        ) : null
      )}

      <div
        className={cx(
          'pointer-events-none absolute top-0 z-10 flex select-none flex-col items-start pl-[9px]',
          mainCollapsed ? 'h-[33px] overflow-hidden pt-[2px]' : 'pt-[7px]',
          mainHidden && 'hidden'
        )}
        style={paneSpan}
        data-testid="legend"
        data-collapsed={mainCollapsed ? 'true' : undefined}
      >
        <div
          className={cx('flex max-w-full gap-x-2', mainCollapsed ? 'flex-nowrap items-center' : column ? 'flex-col items-start' : 'flex-wrap items-center')}
          data-testid="legend-main-line"
          data-column={column && !mainCollapsed ? 'true' : undefined}
        >
          <MainTitle
            symbol={symbol}
            title={status.title ? title : null}
            logo={status.logo}
            ticker={meta.ticker}
            interval={showInterval ? iv.legend : null}
            exchange={showExchange ? exchangeTitles : []}
            exchangeName={meta.exchange}
            marketStatus={status.marketStatus}
            tv={tvStatus}
            barSource={barSource}
            backdrop={backdrop}
            hidden={!!seriesHidden}
            selected={!!seriesSelected}
            menuOpen={!!seriesMenuOpen}
            onChangeSymbol={onOpenSymbolSearch}
            onChangeInterval={onOpenIntervalDialog}
            onSettings={onOpenSymbolSettings}
            onSelect={onSelectSeries}
            onToggleHidden={onToggleSeries}
            onMore={onSeriesMenu}
          />

          {bar && (status.ohlc || status.barChange || status.volume) && (
            <div
              className="pointer-events-auto flex h-[30px] items-center gap-x-[8px] whitespace-nowrap rounded-[4px] text-[13px] leading-[18px] text-tv-dim tabular-nums"
              style={backdrop}
              data-testid="legend-ohlc"
            >
              {status.ohlc &&
                (narrow ? (['close'] as const) : (['open', 'high', 'low', 'close'] as const)).map((key) => (
                  <span key={key}>
                    {key.charAt(0).toUpperCase()}
                    <span style={{ color: barColor }}>{formatPrice(bar[key], precision)}</span>
                  </span>
                ))}
              {status.barChange && (
                <span style={{ color: changeColor }}>
                  {signed(change, precision)} ({signedPercent(changePct)})
                </span>
              )}
              {status.volume && !narrow && (
                <span>
                  Vol<span style={{ color: barColor }}> {formatUsdlessVolume(bar.volume)}</span>
                </span>
              )}
            </div>
          )}
        </div>

        {!mainCollapsed && status.lastDayChange && <DayChangeLine symbol={symbol} settings={settings} backdrop={backdrop} />}
        {!mainCollapsed && <PerpInfoLine symbol={symbol} backdrop={backdrop} />}

        {!collapsed && !mainCollapsed && mainRows.map(row)}

        {mainRows.length > 0 && !mainCollapsed && (
          <button
            type="button"
            className={cx(
              'pointer-events-auto mt-[2px] flex h-[20px] w-[26px] items-center justify-center rounded-[4px] border border-tv-border bg-tv-bg text-tv-dim transition-opacity hover:bg-tv-hover',
              !collapsed && 'opacity-0 focus-visible:opacity-100 group-hover/chart:opacity-100 max-md:opacity-100'
            )}
            aria-label={collapsed ? 'Show indicator legend' : 'Hide indicator legend'}
            data-tip={collapsed ? 'Show indicator legend' : 'Hide indicator legend'}
            data-tip-side="bottom-start"
            data-testid="legend-collapse"
            onClick={() => setCollapsed((c) => !c)}
          >
            <TvIcon name="legendCollapse" size={15} style={collapsed ? { transform: 'rotate(180deg)' } : undefined} />
            {collapsed && <span className="sr-only">{mainRows.length}</span>}
          </button>
        )}
      </div>

      {subRows.filter((r) => !engine || !engine.paneHidden(r.index)).map(({ inst, top, index: paneIndex }) => (
        <React.Fragment key={inst.id}>
          <div
            className="pointer-events-none absolute z-10 flex select-none flex-col items-start pl-[9px]"
            style={{ top: top + 3, ...paneSpan }}
            data-legend="pane"
          >
            {row(inst)}
          </div>
          {settings.canvas.paneButtons !== 'hidden' && onMove && (
            <div
              className={cx(
                'absolute z-10 flex items-center rounded-[4px] border border-tv-border bg-tv-bg transition-opacity',
                settings.canvas.paneButtons === 'always' ? 'opacity-100' : 'opacity-0 group-hover/chart:opacity-100'
              )}
              style={{ top: top + 5, right: scaleOnLeft ? axis2Width + 8 : axisWidth + 8 }}
              data-testid="pane-buttons"
            >
              {paneIndex > 1 && (
                <PaneButton icon="paneUp" label="Move pane up" onClick={() => onMove(inst.id, -1)} />
              )}
              {paneIndex < paneCount - 1 && (
                <PaneButton icon="paneDown" label="Move pane down" onClick={() => onMove(inst.id, 1)} />
              )}
              <PaneButton icon="paneDelete" label="Delete pane" onClick={() => onRemove(inst.id)} />
            </div>
          )}
        </React.Fragment>
      ))}

      <Popover open={!!more} onClose={() => setMore(null)} anchor={more?.anchor ?? null} minWidth={220} testId="legend-more-menu">
        {moreInst && (
          <>
            <MenuItem
              icon={<TvIcon name="settings" size={28} />}
              label="Settings…"
              onClick={() => {
                setMore(null);
                onOpenSettings(moreInst.id);
              }}
            />
            <MenuItem
              icon={<TvIcon name={moreInst.visible ? 'eyeOff' : 'eye'} size={18} />}
              label={moreInst.visible ? 'Hide' : 'Show'}
              onClick={() => {
                setMore(null);
                onToggleVisible(moreInst.id);
              }}
            />
            {moreIsSub && onMove && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={<TvIcon name="paneUp" size={15} />}
                  label="Move pane up"
                  onClick={() => {
                    setMore(null);
                    onMove(moreInst.id, -1);
                  }}
                />
                <MenuItem
                  icon={<TvIcon name="paneDown" size={15} />}
                  label="Move pane down"
                  onClick={() => {
                    setMore(null);
                    onMove(moreInst.id, 1);
                  }}
                />
              </>
            )}
            <MenuSeparator />
            <MenuItem
              icon={<TvIcon name="legendRemove" size={18} />}
              label="Remove"
              hint="Del"
              onClick={() => {
                setMore(null);
                onRemove(moreInst.id);
              }}
            />
          </>
        )}
      </Popover>
    </>
  );
};

interface MainTitleProps {
  symbol: string;
  title: string | null;
  logo: boolean;
  ticker: string;
  interval: string | null;
  /** Provider and exchange, each its own title part ("Hyperliquid", "XYZ"). */
  exchange: string[];
  exchangeName: string;
  marketStatus: boolean;
  /** One of TradingView's symbols: the market's state and the data's delay (null for every other symbol: open, real-time). */
  tv?: TvStatus | null;
  /** Where its bars came from: "yahoo" or "fred" while TradingView's feed is away. */
  barSource?: string | null;
  backdrop?: React.CSSProperties;
  hidden: boolean;
  selected: boolean;
  menuOpen: boolean;
  onChangeSymbol?: () => void;
  onChangeInterval?: () => void;
  onSettings?: () => void;
  onSelect?: () => void;
  onToggleHidden?: () => void;
  onMore?: (button: HTMLElement) => void;
}

/**
 * The main series' title block, as TradingView's legend renders it (chunk `chart-widget-gui`, the
 * series item): symbol · interval · exchange in one box. Under the pointer the box gets its border
 * and the buttons (flag, eye of a hidden series, More); a click selects the series (blue border)
 * and a click on the symbol opens the symbol search, on the interval the interval dialog; a
 * double click opens the chart settings on Symbol. The flag is the watchlist's flag of the symbol.
 */
const MainTitle: React.FC<MainTitleProps> = (p) => {
  const [hover, setHover] = useState(false);
  const [flagPop, setFlagPop] = useState<HTMLElement | null>(null);
  const flagRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const flag = useWatchlists().flags[p.symbol];
  const flagDef = flag ? FLAG_COLORS.find((f) => f.id === flag) : undefined;
  // Without a mouse the first tap selects the series and the second one runs the title's action.
  const touch = typeof window !== 'undefined' && window.matchMedia('(any-hover: none)').matches;

  const titleClick = (action?: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.detail > 1) return;
    const wasSelected = p.selected;
    p.onSelect?.();
    if (touch && !wasSelected) return;
    action?.();
  };

  /** A click on the flag, as the watchlist's (TradingView's `SymbolMarker`): a set flag goes; otherwise the current colour is set and the colour popup opens beside it. */
  const onFlag = (e: React.MouseEvent) => {
    e.stopPropagation();
    const now = watchlistsStore.get();
    if (now.flags[p.symbol] !== undefined) {
      setFlagPop(null);
      Watchlists.setFlag(p.symbol, null);
      return;
    }
    Watchlists.setFlag(p.symbol, now.flagColor);
    setFlagPop(flagRef.current);
  };

  const showTitle = p.logo || p.title !== null;
  return (
    <div
      className={cx(
        'tv-lg-item pointer-events-none -ml-[5px] h-[30px]',
        (hover || !!flagPop) && 'tv-lg-with-action',
        (p.selected || p.menuOpen) && 'tv-lg-selected',
        flag && 'tv-lg-flagged',
        p.hidden && 'tv-lg-disabled'
      )}
      data-testid="legend-item"
      data-selected={p.selected || p.menuOpen ? 'true' : undefined}
      data-flag={flag ?? undefined}
      data-hidden={p.hidden ? 'true' : undefined}
      role="toolbar"
    >
      {(showTitle || p.interval !== null) && (
        <div
          className="tv-lg-titles"
          style={p.backdrop}
          data-testid="legend-symbol"
          data-ticker={p.ticker}
          data-interval={p.interval ?? undefined}
          data-exchange={p.exchangeName}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          onClick={() => p.onSelect?.()}
          onDoubleClick={() => p.onSettings?.()}
        >
          {showTitle && (
            <div
              className={cx('tv-lg-title', p.onChangeSymbol && 'tv-lg-action')}
              data-tip={p.onChangeSymbol ? LEGEND_TEXT.changeSymbol : undefined}
              data-tip-side="bottom-start"
              data-testid="legend-title-symbol"
              onClick={titleClick(p.onChangeSymbol)}
            >
              {p.onChangeSymbol && <span className="tv-lg-hl" aria-hidden="true" />}
              {p.logo && (
                <span className="tv-lg-logo" data-snapshot-skip="">
                  <SymbolLogo symbol={p.symbol} size={18} />
                </span>
              )}
              {p.title !== null && (
                <button type="button" className="tv-lg-text" aria-label={LEGEND_TEXT.changeSymbol} tabIndex={-1}>
                  {p.title}
                </button>
              )}
            </div>
          )}
          {p.title !== null && p.interval !== null && (
            <div
              className={cx('tv-lg-title tv-lg-interval', p.onChangeInterval && !touch && 'tv-lg-action')}
              data-tip={p.onChangeInterval && !touch ? LEGEND_TEXT.changeInterval : undefined}
              data-tip-side="bottom-start"
              data-testid="legend-title-interval"
              onClick={touch ? undefined : titleClick(p.onChangeInterval)}
            >
              {p.onChangeInterval && !touch && <span className="tv-lg-hl" aria-hidden="true" />}
              <button type="button" className="tv-lg-text" aria-label={LEGEND_TEXT.changeInterval} tabIndex={-1}>
                {p.interval}
              </button>
            </div>
          )}
          {p.title !== null &&
            p.exchange.map((name, i) => (
              <div key={name} className="tv-lg-title tv-lg-exchange" data-testid={i === 0 ? 'legend-title-exchange' : 'legend-title-venue'}>
                <div className="tv-lg-text">{name}</div>
              </div>
            ))}
        </div>
      )}
      <div className="tv-lg-buttons-wrap" data-name="actions" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
        <div className="tv-lg-buttons" data-testid="legend-main-buttons" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
          <button
            ref={flagRef}
            type="button"
            className="tv-lg-btn tv-lg-flag"
            style={flagDef ? ({ '--flag': flagDef.color, '--flag-hover': flagDef.hover } as React.CSSProperties) : undefined}
            data-color={flag ?? undefined}
            data-testid="legend-flag"
            aria-label={flag ? LEGEND_TEXT.unflag : LEGEND_TEXT.flag}
            data-tip={flag ? LEGEND_TEXT.unflag : LEGEND_TEXT.flag}
            data-tip-side="bottom"
            tabIndex={-1}
            onClick={onFlag}
          >
            <span className="tv-lg-hl" aria-hidden="true" />
            <SeriesMenuIcon name="legendFlag" size={12} />
          </button>
          {p.hidden && (
            <button
              type="button"
              className="tv-lg-btn tv-lg-eye"
              data-testid="legend-main-eye"
              aria-label={LEGEND_TEXT.show}
              data-tip={LEGEND_TEXT.show}
              data-tip-side="bottom"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                p.onToggleHidden?.();
              }}
            >
              <span className="tv-lg-hl" aria-hidden="true" />
              <TvIcon name="eyeOff" size={18} />
            </button>
          )}
          <button
            ref={moreRef}
            type="button"
            className="tv-lg-btn tv-lg-more"
            data-active={p.menuOpen || undefined}
            data-testid="legend-main-more"
            aria-label={p.title ? `More options for ${p.title}` : LEGEND_TEXT.more}
            aria-haspopup="menu"
            aria-expanded={p.menuOpen}
            data-tip={LEGEND_TEXT.more}
            data-tip-side="bottom"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              if (moreRef.current) p.onMore?.(moreRef.current);
            }}
          >
            <span className="tv-lg-hl" aria-hidden="true" />
            <SeriesMenuIcon name={touch ? 'legendMoreTouch' : 'legendMore'} size={touch ? 24 : 18} />
          </button>
        </div>
      </div>
      {p.marketStatus && (!p.tv || p.tv.session) && (
        <span
          className="pointer-events-auto ml-2 flex h-[18px] w-[18px] flex-none items-center justify-center rounded-full"
          style={{ color: LEGEND_MARKET_STATUS[p.tv?.session ?? 'market'].color, background: LEGEND_MARKET_STATUS[p.tv?.session ?? 'market'].ground }}
          data-tip={LEGEND_MARKET_STATUS[p.tv?.session ?? 'market'].tip}
          data-tip-side="bottom"
          data-testid="legend-market-status"
          data-snapshot-skip=""
          data-status={p.tv?.session ?? 'market'}
        >
          {/* TradingView's status item: the state's glyph in its colour on a round tinted ground (a sun before the bell, a moon after it). */}
          <MarketStatusIcon session={p.tv?.session ?? 'market'} set="legend" />
        </span>
      )}
      {p.tv && (p.tv.delay > 0 || p.tv.mode === 'endofday' || (p.barSource && p.barSource !== 'tradingview')) && (
        <span
          className="pointer-events-auto ml-1 flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-tv-line px-[5px] text-[11px] font-semibold leading-none"
          style={{ color: DATA_MODE_COLOR }}
          data-tip={dataModeTip(p.symbol, p.tv, p.barSource ?? null)}
          data-tip-side="bottom"
          data-testid="legend-data-mode"
          data-delay={p.tv.delay}
          data-source={p.barSource ?? undefined}
        >
          {p.tv.mode === 'endofday' ? 'E' : 'D'}
        </span>
      )}
      {flagPop && flag && (
        <FlagPopup
          anchor={flagPop}
          color={flag}
          testId="legend-flag-popup"
          onPick={(color) => {
            Watchlists.setFlag(p.symbol, color);
            setFlagPop(null);
          }}
          onClose={() => setFlagPop(null)}
        />
      )}
    </div>
  );
};

const DATA_MODE_COLOR = '#fb8c00';

/** TradingView's texts of the data mode: "Data is delayed" with "{symbolName} data is delayed by {time} minutes because of exchange requirements." */
function dataModeTip(symbol: string, tv: TvStatus, barSource: string | null): string {
  if (barSource === 'yahoo') return "TradingView's feed is away: these bars are Yahoo Finance's, delayed by 15 minutes";
  if (barSource === 'fred') return "TradingView's feed is away: these bars are FRED's daily values";
  if (tv.mode === 'endofday') return 'End of day data';
  const minutes = Math.round(tv.delay / 60);
  return `Data is delayed: ${symbol} data is delayed by ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} because of exchange requirements.`;
}

/** TradingView's compact volume in the status line: "16.99 K". */
function formatUsdlessVolume(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  const trim = (n: number) => n.toFixed(2).replace(/\.?0+$/, '');
  if (abs >= 1e9) return `${trim(value / 1e9)} B`;
  if (abs >= 1e6) return `${trim(value / 1e6)} M`;
  if (abs >= 1e3) return `${trim(value / 1e3)} K`;
  return trim(value);
}

const PaneButton: React.FC<{ icon: 'paneUp' | 'paneDown' | 'paneDelete'; label: string; onClick: () => void }> = ({ icon, label, onClick }) => (
  <button
    type="button"
    className="flex h-[22px] w-[24px] items-center justify-center text-tv-dim hover:bg-tv-hover hover:text-white"
    aria-label={label}
    data-tip={label}
    data-tip-side="bottom-end"
    onClick={onClick}
  >
    <TvIcon name={icon} size={15} />
  </button>
);

interface IndicatorRowProps {
  inst: IndicatorInstance;
  engine: ChartEngine | null;
  index: number;
  source: DataSource;
  base: string;
  settings: ChartSettings;
  backdrop?: React.CSSProperties;
  onToggleVisible: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onRemove: (id: string) => void;
  onMore: (anchor: HTMLElement) => void;
  /** A compared symbol without a line: why. */
  compareError?: string | null;
}

/** A compared symbol's title: its ticker and its exchange, as TradingView writes it beside the line's values. */
function compareTitle(symbol: string): string {
  const info = describeSymbol(symbol);
  return info.exchange ? `${info.ticker} \u00b7 ${info.exchange}` : info.ticker;
}

const IndicatorRow: React.FC<IndicatorRowProps> = ({
  inst,
  engine,
  index,
  source,
  base,
  settings,
  backdrop,
  onToggleVisible,
  onOpenSettings,
  onRemove,
  onMore,
  compareError,
}) => {
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const def = indicatorDef(inst.type);
  if (!def) return null;
  const status = settings.statusLine;
  const compared = compareSymbol(inst);
  // The liquidation heatmap says where its open interest comes from and how much of it there is, or why there is none.
  const heat = def.type === 'LIQUIDATION_HEATMAP' ? engine?.heatmapInfo() ?? null : null;
  const heatHover = heat && heat.status === 'ready' && inst.visible ? engine?.heatHover() ?? null : null;
  const reason = compared ? compareError ?? null : heat && (heat.status === 'none' || heat.status === 'error') ? heat.note : unavailableReason(def, source);
  const args = status.indInputs && inst.args !== false ? legendArgs(def, inst) : [];
  const values = !reason && status.indValues && inst.values !== false && engine && index >= 0 ? engine.values(inst.id, index) : [];
  // A spread has no base coin (its volume is the legs' volumes added up): plain "Vol", as TradingView writes it for what has no base currency.
  const titleText = compared ? compareTitle(compared) : def.type === 'VOL' ? (base ? `Vol · ${base}` : 'Vol') : def.short;

  return (
    <div
      className={cx(
        'group/row pointer-events-auto flex h-[24px] max-w-full items-center rounded-[4px] border border-transparent text-[13px] leading-[18px] outline-none hover:border-tv-border focus-within:border-tv-border max-md:h-auto max-md:min-h-[24px]',
        !inst.visible && 'opacity-50'
      )}
      style={backdrop}
      data-testid="legend-indicator"
      data-type={inst.type}
      data-id={inst.id}
      data-symbol={compared ?? undefined}
      data-visible={inst.visible ? 'true' : 'false'}
      // Focusable, so a tap on a touch screen brings the row's buttons up (there is no hover to do it).
      tabIndex={0}
      onDoubleClick={() => onOpenSettings(inst.id)}
    >
      {/* Too wide for the pane: the values are cut off, the buttons stay (as on TradingView). */}
      {/* On a phone a long row (MACD) wraps instead: its values stay readable. */}
      <span className="flex min-w-0 items-center gap-x-[6px] overflow-hidden whitespace-nowrap px-[3px] max-md:flex-wrap">
        {status.indTitles && (
          <span className="text-tv-dim" data-testid="legend-title">
            {titleText}
          </span>
        )}
        {args.length > 0 && <span className="text-tv-dim">{args.join(' ')}</span>}
        {reason ? (
          <span className="text-tv-muted" data-testid="legend-unavailable" title={reason}>
            {/* "Not available for Hyperliquid" / "… for spreads": the reason up to its colon. */}
            {reason.split(':')[0]}
          </span>
        ) : heat ? (
          <>
            <span className="text-tv-dim" data-testid="legend-liq-source" data-status={heat.status}>
              {heat.status === 'loading' ? `${heat.label} OI \u00b7 loading` : `${heat.label} OI \u00b7 ${heat.note}`}
            </span>
            {heatHover && engine && (
              <span className="tabular-nums" style={{ color: engine.heatColor(heatHover.usd) }} data-testid="legend-liq-value" data-usd={heatHover.usd} data-side={heatHover.side}>
                {`${heatHover.side === 'long' ? 'Longs' : 'Shorts'} ${formatUsdCompact(heatHover.usd)} at ${formatPrice(heatHover.price, engine.pricePrecision)}`}
              </span>
            )}
          </>
        ) : (
          values.map((v) => (
            <span key={v.key} className="tabular-nums" style={{ color: v.color }}>
              {v.text}
            </span>
          ))
        )}
      </span>
      <span className="hidden h-full flex-none items-center group-hover/row:flex group-focus-within/row:flex" data-testid="legend-buttons">
        <button
          type="button"
          className="tv-legend-btn"
          aria-label={inst.visible ? 'Hide' : 'Show'}
          data-tip={inst.visible ? 'Hide' : 'Show'}
          data-tip-side="bottom"
          data-testid="legend-eye"
          onClick={() => onToggleVisible(inst.id)}
        >
          <TvIcon name={inst.visible ? 'eye' : 'eyeOff'} size={18} />
        </button>
        <button
          type="button"
          className="tv-legend-btn"
          aria-label="Settings"
          data-tip="Settings"
          data-tip-side="bottom"
          data-testid="legend-settings"
          onClick={() => onOpenSettings(inst.id)}
        >
          <TvIcon name="legendSettings" size={18} />
        </button>
        <button
          type="button"
          className="tv-legend-btn"
          aria-label="Remove"
          data-tip="Remove"
          data-tip-side="bottom"
          data-testid="legend-remove"
          onClick={() => onRemove(inst.id)}
        >
          <TvIcon name="legendRemove" size={18} />
        </button>
        <button
          ref={moreRef}
          type="button"
          className="tv-legend-btn"
          aria-label="More"
          data-tip="More"
          data-tip-side="bottom"
          data-testid="legend-more"
          onClick={() => moreRef.current && onMore(moreRef.current)}
        >
          <TvIcon name="more" size={18} />
        </button>
      </span>
    </div>
  );
};

/** 24h change of the symbol ("Last day change values"). */
const DayChangeLine: React.FC<{ symbol: string; settings: ChartSettings; backdrop?: React.CSSProperties }> = ({ symbol, settings, backdrop }) => {
  const quote = useQuote(symbol);
  if (!quote || quote.changeAbs === null || quote.changePct === null) return null;
  const color = quote.changeAbs >= 0 ? settings.symbol.upColor : settings.symbol.downColor;
  return (
    <div className="pointer-events-auto flex h-[22px] items-center gap-x-2 rounded-[4px] text-[13px] tabular-nums text-tv-dim" style={backdrop} data-testid="legend-day-change">
      <span>{formatPrice(quote.price, quote.precision)}</span>
      <span style={{ color }}>
        {signed(quote.changeAbs, quote.precision)} ({signedPercent(quote.changePct)})
      </span>
    </div>
  );
};

/** Mark price, funding and open interest for Hyperliquid perps. */
const PerpInfoLine: React.FC<{ symbol: string; backdrop?: React.CSSProperties }> = ({ symbol, backdrop }) => {
  const quote = useQuote(symbol);
  if (!quote || quote.funding === undefined) return null;
  const funding = formatFunding(quote.funding);
  const fundingColor = quote.funding > 0 ? 'text-tv-up' : quote.funding < 0 ? 'text-tv-down' : 'text-tv-text';
  return (
    <div
      className="pointer-events-auto flex min-h-[22px] flex-wrap items-center gap-x-3 rounded-[4px] text-[13px] leading-[18px] text-tv-muted"
      style={backdrop}
      data-testid="legend-perp-info"
    >
      <span>
        Mark <span className="tabular-nums text-tv-dim">{formatPrice(quote.markPx ?? quote.price, quote.precision)}</span>
      </span>
      <span title="Hourly funding rate and the same rate annualised">
        Funding <span className={cx('tabular-nums', fundingColor)}>{funding.hourly}</span>
        <span className="tabular-nums"> / 1h · {funding.annual} APR</span>
      </span>
      {quote.openInterestUsd !== undefined && (
        <span>
          OI <span className="tabular-nums text-tv-dim">{formatUsd(quote.openInterestUsd)}</span>
        </span>
      )}
    </div>
  );
};
