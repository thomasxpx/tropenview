import { historyFor } from '../chart/history';
import React, { useRef, useState, useSyncExternalStore } from 'react';
import { isMacKeyboard } from '../lib/hotkeys';
import { INTERVAL_MENU, IntervalGroup, compareIntervals, intervalDef, normalizeInterval } from '../lib/intervals';
import { indicatorDef } from '../lib/indicators';
import { describeSymbol, useSymbolMetaVersion } from '../services/symbolMeta';
import { isIntervalSupported } from '../services/marketIntervals';
import { sourceLabel, sourceOf } from '../services/symbolIds';
import { Prefs } from '../services/prefs';
import type { ChartType, GridLayout } from '../types';
import type { SyncOptions } from '../services/layouts';
import { LayoutControls } from './LayoutMenus';
import { cx, MenuItem, MenuLabel, MenuSeparator, Modal, NumberField, Popover, Select, Switch, toast } from './ui';
import { IconName, TvIcon } from '../tv/Icon';
import { IconKey, IconSwitch } from './icons';
import { useSync } from '../services/sync';
import { formatCode } from '../shared/sync';
import { accountCode } from '../services/boxStream';
import type { SnapshotAction } from '../services/snapshot';

/**
 * The top toolbar, laid out like TradingView's: menu, symbol, compare,
 * intervals, chart type, indicators, alert, replay, undo/redo on the left;
 * layout, save, search, settings, fullscreen and snapshot on the right.
 */

interface TopToolbarProps {
  isMobile: boolean;
  symbol: string;
  onOpenSymbolSearch: () => void;
  interval: string;
  onSelectInterval: (interval: string) => void;
  favIntervals: string[];
  onToggleFavInterval: (interval: string) => void;
  customIntervals: string[];
  onChangeCustomIntervals: (list: string[]) => void;
  chartType: ChartType;
  onSelectChartType: (type: ChartType) => void;
  onOpenIndicators: () => void;
  favIndicators: string[];
  onAddIndicator: (type: string) => void;
  /** TradingView's "Compare or add symbol". */
  onOpenCompare: () => void;
  gridLayout: GridLayout;
  onSelectGridLayout: (layout: GridLayout) => void;
  sync: SyncOptions;
  onToggleSync: (key: keyof SyncOptions) => void;
  /** The focused chart ("Download chart data…"). */
  activeChartId: string;
  isReplaying: boolean;
  onToggleReplay: () => void;
  onOpenAlerts: () => void;
  watchlistOpen: boolean;
  onToggleWatchlist: () => void;
  onOpenGym: () => void;
  onSnapshot: (action: SnapshotAction) => void;
  onFullscreen: () => void;
  onResetAll: () => void;
  onOpenSettings: () => void;
  drawingsPanel: boolean;
  onToggleDrawingsPanel: () => void;
}

/** TradingView's chart-type menu: groups of rows; `type` is null for styles OpenView does not draw. */
const CHART_TYPES: Array<Array<{ name: string; type: ChartType | null }>> = [
  [
    { name: 'Bars', type: 'bars' },
    { name: 'Candles', type: 'candles' },
    { name: 'Hollow candles', type: 'hollow' },
    { name: 'Volume candles', type: null },
  ],
  [
    { name: 'Line', type: 'line' },
    { name: 'Line with markers', type: 'lineMarkers' },
    { name: 'Step line', type: 'stepLine' },
  ],
  [
    { name: 'Area', type: 'area' },
    { name: 'HLC area', type: null },
    { name: 'Baseline', type: 'baseline' },
  ],
  [
    { name: 'Columns', type: 'columns' },
    { name: 'High-low', type: 'highLow' },
  ],
  [
    { name: 'Volume footprint', type: null },
    { name: 'Time price opportunity', type: null },
    { name: 'Session volume profile', type: null },
  ],
  [
    { name: 'Heikin Ashi', type: 'heikin' },
    { name: 'Renko', type: null },
    { name: 'Line break', type: null },
    { name: 'Kagi', type: null },
    { name: 'Point & figure', type: null },
    { name: 'Range', type: null },
  ],
];

const CHART_TYPE_NAME = new Map(CHART_TYPES.flat().filter((t) => t.type).map((t) => [t.type as ChartType, t.name]));

/** TradingView's layout menu rows; `layout` is set for the grids OpenView has. */
const LAYOUT_ROWS: Array<{ count: string; items: Array<{ id: string; layout?: GridLayout }> }> = [
  { count: '1', items: [{ id: 's', layout: '1x1' }] },
  { count: '2', items: [{ id: '2h', layout: '1x2' }, { id: '2v', layout: '2x1' }] },
  {
    count: '3',
    items: [{ id: '3h', layout: '1x3' }, { id: '3v', layout: '3x1' }, { id: '3s', layout: '1+2' }, { id: '3r', layout: '2+1' }, { id: '2-1', layout: '2/1' }, { id: '1-2', layout: '1/2' }],
  },
  {
    count: '4',
    items: [{ id: '4', layout: '2x2' }, { id: '4v', layout: '4x1' }, { id: '4h', layout: '1x4' }, { id: '4s' }, { id: '4s-l' }, { id: '1-3', layout: '1+3' }, { id: '3-1' }, { id: '2-2-l' }, { id: '2-2-r' }, { id: '2-2' }],
  },
  { count: '5', items: ['1-4', '5h', '5v', '5s', '5s-l', '2-3', '3-2', '4-1', '2-3-l', '2-3-r'].map((id) => ({ id })) },
  { count: '6', items: ['6', '6h', '6v', '6c', '2-4', '4-2'].map((id) => ({ id })) },
  { count: '7', items: ['4-3', '7h', '7s'].map((id) => ({ id })) },
  { count: '8', items: ['8', '8c', '8h', '8v'].map((id) => ({ id })) },
  { count: '9', items: ['9s', '5-4', '9h', '9v'].map((id) => ({ id })) },
  { count: '10', items: ['10c5', '10h', '10v'].map((id) => ({ id })) },
  { count: '12', items: ['12c6', '12c4', '12h'].map((id) => ({ id })) },
  { count: '14', items: [{ id: '14c7' }] },
  { count: '16', items: ['16c8', '16c4'].map((id) => ({ id })) },
];

const LAYOUT_ICON = Object.fromEntries(LAYOUT_ROWS.flatMap((row) => row.items.filter((i) => i.layout).map((i) => [i.layout, i.id]))) as Record<GridLayout, string>;

const SYNC_ROWS: Array<{ key: keyof SyncOptions; label: string; tip: string }> = [
  { key: 'symbol', label: 'Symbol', tip: 'Every chart of the layout shows the same symbol' },
  { key: 'interval', label: 'Interval', tip: 'Every chart of the layout uses the same interval' },
  { key: 'crosshair', label: 'Crosshair', tip: 'The crosshair is shown on every chart at the same time' },
  { key: 'time', label: 'Time', tip: 'Scrolling one chart scrolls the others to the same time' },
  { key: 'dateRange', label: 'Date range', tip: 'A date range picked on one chart applies to all of them' },
];

const UNIT_OPTIONS = [
  { value: 's', label: 'seconds' },
  { value: 'm', label: 'minutes' },
  { value: 'h', label: 'hours' },
  { value: 'd', label: 'days' },
  { value: 'w', label: 'weeks' },
  { value: 'M', label: 'months' },
];

type MenuId = 'main' | 'interval' | 'type' | 'favs' | 'layout' | 'snapshot' | null;

/** The camera menu's rows, TradingView's order; Copy link and Post image need TradingView's snapshot server. */
const SNAPSHOT_ROWS: Array<{ action: SnapshotAction; label: string; icon: IconName; hint?: { pc: string; mac: string } }> = [
  { action: 'download', label: 'Download image', icon: 'snapshotDownload', hint: { pc: 'Ctrl + Alt + S', mac: '⌘ ⌥ S' } },
  { action: 'copy', label: 'Copy image', icon: 'snapshotCopy', hint: { pc: 'Ctrl + Shift + S', mac: '⌘ ⇧ S' } },
  { action: 'link', label: 'Copy link', icon: 'snapshotLink', hint: { pc: 'Alt + S', mac: '⌥ S' } },
  { action: 'tab', label: 'Open in new tab', icon: 'snapshotNewTab' },
  { action: 'post', label: 'Post image', icon: 'snapshotPost' },
];

const Sep: React.FC = () => <span className="tv-sep" aria-hidden="true" />;

/** Whether this browser's setup is on the box: the hint of the main menu's "Show my code" row. */
const SyncHint: React.FC = () => {
  const { status, pending } = useSync();
  if (status === 'off') return null;
  return <span data-testid="sync-status" data-status={status} data-pending={pending}>{status === 'offline' ? 'Offline' : status === 'saving' ? 'Saving…' : 'Synced'}</span>;
};

export const TopToolbar: React.FC<TopToolbarProps> = ({
  isMobile,
  symbol,
  onOpenSymbolSearch,
  interval,
  onSelectInterval,
  favIntervals,
  onToggleFavInterval,
  customIntervals,
  onChangeCustomIntervals,
  chartType,
  onSelectChartType,
  onOpenIndicators,
  favIndicators,
  onAddIndicator,
  onOpenCompare,
  gridLayout,
  onSelectGridLayout,
  sync,
  onToggleSync,
  activeChartId,
  isReplaying,
  onToggleReplay,
  onOpenAlerts,
  watchlistOpen,
  onToggleWatchlist,
  onOpenGym,
  onSnapshot,
  onFullscreen,
  onResetAll,
  onOpenSettings,
  drawingsPanel,
  onToggleDrawingsPanel,
}) => {
  const [menu, setMenu] = useState<MenuId>(null);
  const [collapsed, setCollapsed] = useState<string[]>(() => Prefs.getCollapsedIntervalGroups());
  const [customDraft, setCustomDraft] = useState<{ unit: string; span: number } | null>(null);
  const mainRef = useRef<HTMLButtonElement | null>(null);
  const intervalRef = useRef<HTMLButtonElement | null>(null);
  const typeRef = useRef<HTMLButtonElement | null>(null);
  const favsRef = useRef<HTMLButtonElement | null>(null);
  const layoutRef = useRef<HTMLButtonElement | null>(null);
  const snapshotRef = useRef<HTMLButtonElement | null>(null);
  useSymbolMetaVersion();
  const history = historyFor(activeChartId, symbol);
  const canUndo = useSyncExternalStore(history.subscribe, history.canUndo);
  const canRedo = useSyncExternalStore(history.subscribe, history.canRedo);
  const meta = describeSymbol(symbol);
  const toggle = (id: Exclude<MenuId, null>) => setMenu((m) => (m === id ? null : id));
  const close = () => setMenu(null);

  const favs = [...new Set(favIntervals.map((v) => normalizeInterval(v)))].sort(compareIntervals);
  const quick = isMobile ? [] : favs;
  const showCurrent = !quick.includes(interval);

  const toggleGroup = (group: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(group) ? prev.filter((g) => g !== group) : [...prev, group];
      Prefs.setCollapsedIntervalGroups(next);
      return next;
    });
  };

  const pickInterval = (value: string) => {
    close();
    onSelectInterval(value);
  };

  const menuRows = (group: IntervalGroup, base: Array<{ label: string; value: string | null }>) => {
    const extra = customIntervals
      .filter((v) => intervalDef(v).group === group && !base.some((b) => b.value === v))
      .map((v) => ({ label: intervalDef(v).label, value: v as string | null, custom: true }));
    return [...base.map((b) => ({ ...b, custom: false })), ...extra].sort((a, b) =>
      a.value && b.value ? compareIntervals(a.value, b.value) : 0
    );
  };

  return (
    <header className="relative flex h-[38px] flex-none items-stretch bg-tv-bg" data-testid="top-toolbar">
      <div className="flex w-[52px] flex-none items-center justify-center max-md:w-[44px]">
        <button
          ref={mainRef}
          type="button"
          className="tv-tb"
          aria-label="Open menu"
          data-pressed={menu === 'main' || undefined}
          data-testid="main-menu"
          onClick={() => toggle('main')}
        >
          <TvIcon name="menu" size={28} />
        </button>
      </div>

      <div className="no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto pl-1">
        {/* Symbol pill with the data-type switch inside it */}
        <div className="relative flex flex-none items-center">
          <button
            type="button"
            className="tv-pill min-w-[128px] pl-3 pr-[34px] font-semibold max-md:min-w-0"
            data-tip="Symbol search"
            data-tip-side="bottom-start"
            aria-label="Symbol search"
            data-testid="symbol-button"
            onClick={onOpenSymbolSearch}
          >
            <span className="max-w-[150px] truncate">{meta.ticker}</span>
          </button>
          <button
            type="button"
            className="absolute right-0 top-0 flex h-[28px] w-[32px] items-center justify-center rounded-full text-tv-dim hover:bg-[#464646]"
            data-tip={`${meta.exchange} · ${meta.typeLabel}`}
            data-tip-side="bottom"
            aria-label="Data source"
            onClick={onOpenSymbolSearch}
          >
            <TvIcon name="switchDataType" size={18} />
          </button>
        </div>
        <button
          type="button"
          className="tv-tb ml-1"
          data-tip="Compare or add symbol"
          data-tip-side="bottom"
          aria-label="Compare symbols"
          data-testid="compare-button"
          onClick={onOpenCompare}
        >
          <TvIcon name="compare" size={28} />
        </button>
        <Sep />

        {/* Intervals */}
        {quick.map((v) => (
          <button
            key={v}
            type="button"
            className="tv-tb !min-w-0 !px-[10px]"
            data-active={v === interval || undefined}
            data-tip={intervalDef(v).label}
            data-tip-side="bottom"
            data-testid="interval-button"
            data-interval={v}
            disabled={!isIntervalSupported(symbol, v)}
            onClick={() => onSelectInterval(v)}
          >
            {intervalDef(v).short}
          </button>
        ))}
        {showCurrent ? (
          <button
            ref={intervalRef}
            type="button"
            className="tv-tb !min-w-0 !px-[10px]"
            data-active={quick.length > 0 || undefined}
            data-pressed={menu === 'interval' || undefined}
            data-tip="Chart interval"
            data-tip-side="bottom"
            aria-label="Chart interval"
            data-testid="interval-menu-button"
            data-interval={interval}
            onClick={() => toggle('interval')}
          >
            {intervalDef(interval).short}
            {quick.length > 0 && <TvIcon name="caret16" size={11} className="ml-[6px] text-tv-dim" />}
          </button>
        ) : (
          <button
            ref={intervalRef}
            type="button"
            className="tv-tb tv-tb-narrow"
            data-pressed={menu === 'interval' || undefined}
            data-tip="Chart interval"
            data-tip-side="bottom"
            aria-label="Chart interval"
            data-testid="interval-menu-button"
            onClick={() => toggle('interval')}
          >
            <TvIcon name="caret16" size={11} />
          </button>
        )}
        <Sep />

        <button
          ref={typeRef}
          type="button"
          className="tv-tb"
          data-pressed={menu === 'type' || undefined}
          data-tip={CHART_TYPE_NAME.get(chartType) ?? 'Chart type'}
          data-tip-side="bottom"
          aria-label="Chart type"
          data-testid="chart-type-button"
          data-type={chartType}
          onClick={() => toggle('type')}
        >
          <TvIcon name={`ct:${CHART_TYPE_NAME.get(chartType) ?? 'Candles'}` as IconName} size={28} />
        </button>
        <Sep />

        <button
          type="button"
          className="tv-tb tv-tb-text"
          data-tip="Indicators, metrics, and strategies"
          data-tip-side="bottom"
          aria-label="Indicators, metrics, and strategies"
          data-testid="open-indicators"
          onClick={onOpenIndicators}
        >
          <TvIcon name="indicators" size={28} />
          <span className="ml-1 max-lg:hidden">Indicators</span>
        </button>
        <button
          ref={favsRef}
          type="button"
          className="tv-tb tv-tb-narrow"
          data-pressed={menu === 'favs' || undefined}
          data-tip="Favorite indicators"
          data-tip-side="bottom"
          aria-label="Favorite indicators"
          data-testid="fav-indicators-button"
          onClick={() => toggle('favs')}
        >
          <TvIcon name="caret16" size={11} />
        </button>
        <Sep />

        <button
          type="button"
          className="tv-tb tv-tb-text"
          data-tip="Create alert"
          data-tip-side="bottom"
          aria-label="Create alert"
          data-testid="open-alerts"
          onClick={onOpenAlerts}
        >
          <TvIcon name="alert" size={28} />
          <span className="ml-1 max-lg:hidden">Alert</span>
        </button>
        <button
          type="button"
          className="tv-tb tv-tb-text"
          data-active={isReplaying || undefined}
          data-tip="Bar replay"
          data-tip-side="bottom"
          aria-label="Bar replay"
          aria-pressed={isReplaying}
          data-testid="toggle-replay"
          onClick={onToggleReplay}
        >
          <TvIcon name="replay" size={28} />
          <span className="ml-1 max-lg:hidden">Replay</span>
        </button>
        <Sep />

        <button type="button" className="tv-tb !p-0 max-md:hidden" aria-label="Undo" data-tip="Undo" disabled={!canUndo} onClick={history.undo}>
          <TvIcon name="undo" size={28} />
        </button>
        <button type="button" className="tv-tb !p-0 max-md:hidden" aria-label="Redo" data-tip="Redo" disabled={!canRedo} onClick={history.redo}>
          <TvIcon name="redo" size={28} />
        </button>

        <span className="min-w-2 flex-1" />

        {/* Right group */}
        <button
          ref={layoutRef}
          type="button"
          className="tv-tb !p-0 max-md:hidden"
          data-pressed={menu === 'layout' || undefined}
          data-tip="Layout setup"
          data-tip-side="bottom"
          aria-label="Layout setup"
          data-testid="layout-button"
          onClick={() => toggle('layout')}
        >
          <TvIcon name={`layout:${LAYOUT_ICON[gridLayout]}` as IconName} size={21} />
        </button>
        <LayoutControls chartId={activeChartId} />
        <span className="tv-sep max-md:hidden" aria-hidden="true" />
        <button
          type="button"
          className="tv-tb max-md:hidden"
          data-tip="Quick search"
          data-tip-side="bottom"
          aria-label="Quick search"
          onClick={onOpenSymbolSearch}
        >
          <TvIcon name="quickSearch" size={28} />
        </button>
        <button
          type="button"
          className="tv-tb"
          data-tip="Settings"
          data-tip-side="bottom"
          aria-label="Settings"
          data-testid="open-settings"
          onClick={onOpenSettings}
        >
          <TvIcon name="settings" size={28} />
        </button>
        <button
          type="button"
          className="tv-tb max-md:hidden"
          data-tip="Fullscreen mode"
          data-tip-side="bottom"
          aria-label="Fullscreen mode"
          data-testid="fullscreen-button"
          onClick={onFullscreen}
        >
          <TvIcon name="fullscreen" size={28} />
        </button>
        <button
          type="button"
          className="tv-tb !p-0 max-md:hidden"
          data-tip="Take a snapshot"
          data-tip-side="bottom"
          aria-label="Take a snapshot"
          data-testid="snapshot-button"
          ref={snapshotRef}
          data-pressed={menu === 'snapshot' || undefined}
          onClick={() => toggle('snapshot')}
        >
          <TvIcon name="snapshot" size={28} />
        </button>
        <button type="button" className="tv-tb !p-0 max-md:hidden" aria-label="Publish" tabIndex={-1}>
          <TvIcon name="publish" size={28} />
        </button>
        <span className="ml-1 flex h-[28px] flex-none items-center rounded-[14px] border border-tv-border px-[11px] text-[14px] text-tv-dim max-md:hidden" aria-hidden="true">
          Trade
        </span>
        <span className="ml-2 mr-1 flex h-[28px] flex-none items-center gap-1 rounded-[14px] bg-tv-white pl-[9px] pr-[12px] text-[14px] font-medium text-black max-lg:hidden" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path fill="currentColor" d="M9.4 1.5c.5 2.3-.5 3.700-1.800 5-1.400 1.400-2.600 2.800-2.600 5a4 4 0 0 0 2.600 3.800c-.5-1-.5-2.300.4-3.300.3 1 1 1.500 1.700 1.500-.6-2.200.6-3.700 1.800-4.500-.2 1.500.5 2.200 1 3 .5.800.6 2 .1 3.300A4 4 0 0 0 14 11.500c0-1.500-.6-2.500-1.300-3.500-.4.500-.7.800-1.200.9.300-2.800-.4-5.700-2.100-7.400Z" />
          </svg>
          Upgrade
        </span>
        {isMobile && (
          <button
            type="button"
            className="tv-tb"
            data-active={watchlistOpen || undefined}
            aria-label="Watchlist"
            data-testid="watchlist-toggle"
            onClick={onToggleWatchlist}
          >
            <TvIcon name="railWatchlist" size={36} />
          </button>
        )}
      </div>

      {/* Main menu */}
      {/* TradingView's main menu opens over the toolbar, right of the menu button. */}
      <Popover open={menu === 'main'} onClose={close} anchor={mainRef.current} point={isMobile ? null : { x: 52, y: 0 }} offset={2} width={262} tall testId="main-menu-popover">
        <div className="flex h-[34px] items-center px-2 text-[20px] font-bold tracking-tight text-white">OpenView</div>
        <MenuSeparator />
        <MenuItem
          icon={<TvIcon name="replay" size={28} />}
          label="Price Action Gym"
          testId="open-gym"
          onClick={() => {
            close();
            onOpenGym();
          }}
        />
        <MenuSeparator />
        <div className="tv-menu-item cursor-default hover:!bg-transparent">
          <span className="flex w-7 flex-none justify-center">
            <TvIcon name="darkTheme" size={28} />
          </span>
          <span className="min-w-0 flex-1 truncate">Dark theme</span>
          <span className="pointer-events-none opacity-60">
            <Switch checked onChange={() => undefined} label="Dark theme" />
          </span>
        </div>
        <div className="tv-menu-item cursor-pointer" role="menuitem" onClick={onToggleDrawingsPanel}>
          <span className="flex w-7 flex-none justify-center">
            <TvIcon name="drawingsPanel" size={28} />
          </span>
          <span className="min-w-0 flex-1 truncate">Drawings panel</span>
          <Switch checked={drawingsPanel} onChange={onToggleDrawingsPanel} label="Drawings panel" testId="toggle-drawings-panel" />
        </div>
        <MenuItem
          icon={<TvIcon name="keyboard" size={28} />}
          label="Keyboard shortcuts"
          hint={isMacKeyboard ? '⌘ /' : 'Ctrl + /'}
          testId="menu-shortcuts"
          onClick={() => {
            close();
            window.dispatchEvent(new Event('openview:shortcuts'));
          }}
        />
        <MenuSeparator />
        {/* The code this browser is signed in with: the setup follows it to every device. */}
        <MenuItem
          icon={<IconKey />}
          label="Show my code"
          hint={<SyncHint />}
          testId="menu-show-code"
          onClick={() => {
            close();
            window.dispatchEvent(new Event('openview:show-code'));
          }}
        />
        <MenuItem
          icon={<IconSwitch />}
          label="Switch code…"
          hint={accountCode() ? formatCode(accountCode() as string) : undefined}
          testId="menu-switch-code"
          onClick={() => {
            close();
            window.dispatchEvent(new Event('openview:switch-code'));
          }}
        />
        <MenuSeparator />
        <MenuItem
          icon={<TvIcon name="resetView" size={18} />}
          label="Reset saved settings…"
          testId="reset-all"
          onClick={() => {
            close();
            onResetAll();
          }}
        />
      </Popover>

      {/* Interval menu */}
      <Popover open={menu === 'interval'} onClose={close} anchor={intervalRef.current} width={199} testId="interval-menu">
        {/* TradingView lets this label run to the edge of the row instead of cutting it off. */}
        <button
          type="button"
          role="menuitem"
          className="tv-menu-item !pr-0"
          data-testid="interval-add-custom"
          onClick={() => {
            close();
            setCustomDraft({ unit: 'm', span: 7 });
          }}
        >
          <span className="flex w-7 flex-none justify-center">
            <TvIcon name="plus" size={28} />
          </span>
          <span className="whitespace-nowrap">Add custom interval…</span>
        </button>
        {INTERVAL_MENU.map((section) => {
          const closed = collapsed.includes(section.group);
          return (
            <React.Fragment key={section.group}>
              <MenuSeparator />
              <button
                type="button"
                className="tv-menu-label w-full justify-between rounded-md hover:bg-tv-hover"
                aria-expanded={!closed}
                data-testid="interval-group"
                data-group={section.group}
                onClick={() => toggleGroup(section.group)}
              >
                {section.group}
                <TvIcon name="sectionCaret" size={18} style={closed ? { transform: 'rotate(180deg)' } : undefined} />
              </button>
              {!closed &&
                menuRows(section.group, section.items).map((item) => {
                  const supported = !!item.value && isIntervalSupported(symbol, item.value);
                  const fav = !!item.value && favs.includes(item.value);
                  return (
                    <div key={item.label} className="group/iv relative">
                      <button
                        type="button"
                        role="menuitem"
                        className="tv-menu-item pr-9"
                        data-active={(item.value === interval) || undefined}
                        data-testid="interval-item"
                        data-interval={item.value ?? item.label}
                        disabled={!supported}
                        title={supported ? undefined : item.value ? `${sourceLabel(sourceOf(symbol))} has no ${item.label} data` : 'Not available'}
                        onClick={() => item.value && pickInterval(item.value)}
                      >
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      </button>
                      {item.value && (
                        <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center">
                          {item.custom && (
                            <button
                              type="button"
                              className={cx(
                                'flex h-6 w-6 items-center justify-center rounded opacity-0 group-hover/iv:opacity-100',
                                item.value === interval ? 'text-black' : 'text-tv-dim hover:text-white'
                              )}
                              aria-label="Remove custom interval"
                              onClick={() => onChangeCustomIntervals(customIntervals.filter((v) => v !== item.value))}
                            >
                              <TvIcon name="legendRemove" size={18} />
                            </button>
                          )}
                          <button
                            type="button"
                            className={cx(
                              'flex h-6 w-6 items-center justify-center rounded',
                              fav ? 'text-[#ff9800]' : cx('opacity-0 group-hover/iv:opacity-100 max-md:opacity-100', item.value === interval ? 'text-black' : 'text-tv-dim hover:text-white')
                            )}
                            aria-label={fav ? 'Remove from favorites' : 'Add to favorites'}
                            aria-pressed={fav}
                            data-testid="interval-star"
                            data-interval={item.value}
                            onClick={() => item.value && onToggleFavInterval(item.value)}
                          >
                            <TvIcon name={fav ? 'starFilled' : 'star'} size={18} />
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })}
            </React.Fragment>
          );
        })}
      </Popover>

      {/* Chart type menu */}
      <Popover open={menu === 'type'} onClose={close} anchor={typeRef.current} width={276} tall testId="chart-type-menu">
        {CHART_TYPES.map((group, gi) => (
          <React.Fragment key={gi}>
            {gi > 0 && <MenuSeparator />}
            {group.map((t) => (
              <MenuItem
                key={t.name}
                icon={<TvIcon name={`ct:${t.name}` as IconName} size={28} />}
                label={t.name}
                active={t.type === chartType}
                disabled={!t.type}
                title={t.type ? undefined : 'Not available in OpenView'}
                testId="chart-type-item"
                onClick={() => {
                  close();
                  if (t.type) onSelectChartType(t.type);
                }}
              />
            ))}
          </React.Fragment>
        ))}
      </Popover>

      {/* Favourite indicators */}
      <Popover open={menu === 'favs'} onClose={close} anchor={favsRef.current} minWidth={260} testId="fav-indicators-menu">
        <div className="tv-menu-label">Favorites</div>
        {favIndicators.filter((t) => indicatorDef(t)).length === 0 ? (
          <div className="max-w-[260px] px-2 py-2 text-[13px] leading-[18px] text-tv-muted">
            Star an indicator in the Indicators dialog to add it here.
          </div>
        ) : (
          favIndicators
            .filter((t) => indicatorDef(t))
            .map((type) => (
              <MenuItem
                key={type}
                label={indicatorDef(type)!.name}
                testId="fav-indicator-item"
                onClick={() => {
                  close();
                  onAddIndicator(type);
                }}
              />
            ))
        )}
      </Popover>

      {/* Layout menu */}
      {/* TradingView's "Chart snapshot" menu (23454 module 795229): its rows, icons and shortcuts. */}
      <Popover open={menu === 'snapshot'} onClose={close} anchor={snapshotRef.current} align="end" minWidth={240} testId="snapshot-menu">
        <MenuLabel>Chart snapshot</MenuLabel>
        {SNAPSHOT_ROWS.map((row) => (
          <MenuItem
            key={row.action}
            icon={<TvIcon name={row.icon} size={28} />}
            label={row.label}
            hint={row.hint && (isMacKeyboard ? row.hint.mac : row.hint.pc)}
            testId={`snapshot-${row.action}`}
            onClick={() => {
              close();
              onSnapshot(row.action);
            }}
          />
        ))}
      </Popover>

      <Popover open={menu === 'layout'} onClose={close} anchor={layoutRef.current} align="end" width={438} className="!px-3 !py-2" testId="layout-menu">
        {LAYOUT_ROWS.map((row, ri) => (
          <div key={row.count} className={cx('flex h-[41px] items-center', ri > 0 && 'border-t border-tv-border')}>
            <span className="w-[22px] flex-none text-[13px] text-tv-muted">{row.count}</span>
            {row.items.map((item) => {
              const active = item.layout === gridLayout;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={cx(
                    'mr-[5px] flex h-[30px] w-[34px] flex-none items-center justify-center rounded-md',
                    active ? 'bg-tv-white text-black' : item.layout ? 'text-tv-dim hover:bg-tv-hover' : 'text-tv-faint'
                  )}
                  disabled={!item.layout}
                  aria-label={`Layout ${item.id}`}
                  aria-pressed={active}
                  title={item.layout ? undefined : 'Not available yet'}
                  data-testid={item.layout ? `layout-${item.layout}` : undefined}
                  onClick={() => {
                    close();
                    if (item.layout) onSelectGridLayout(item.layout);
                  }}
                >
                  <TvIcon name={`layout:${item.id}` as IconName} size={21} />
                </button>
              );
            })}
          </div>
        ))}
        <div className="tv-section mt-2 flex h-[34px] items-center border-t border-tv-border">Sync in layout</div>
        {SYNC_ROWS.map((row) => (
          <div key={row.key} className="flex h-[32px] items-center justify-between text-[14px]">
            <span className="flex items-center gap-2">
              {row.label}
              <span className="flex" data-tip={row.tip} data-tip-side="right">
                <TvIcon name="info" size={18} className="text-tv-muted" />
              </span>
            </span>
            <Switch checked={sync[row.key]} onChange={() => onToggleSync(row.key)} label={`Sync ${row.label.toLowerCase()}`} testId={`sync-${row.key}`} />
          </div>
        ))}
      </Popover>

      {customDraft && (
        <Modal
          title="Add custom interval"
          onClose={() => setCustomDraft(null)}
          width={360}
          testId="custom-interval-dialog"
          footer={
            <>
              <span className="flex-1" />
              <button type="button" className="tv-secondary" onClick={() => setCustomDraft(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tv-primary"
                data-testid="custom-interval-add"
                onClick={() => {
                  const value = normalizeInterval(`${Math.max(1, Math.round(customDraft.span))}${customDraft.unit}`);
                  setCustomDraft(null);
                  if (!customIntervals.includes(value)) onChangeCustomIntervals([...customIntervals, value]);
                  if (isIntervalSupported(symbol, value)) onSelectInterval(value);
                  else toast(`${sourceLabel(sourceOf(symbol))} has no ${intervalDef(value).label} data. It was added to the menu.`);
                }}
              >
                Add
              </button>
            </>
          }
        >
          <div className="grid grid-cols-[max-content_1fr] items-center gap-x-6 gap-y-3 px-5 pb-2">
            <span>Type</span>
            <Select value={customDraft.unit} options={UNIT_OPTIONS} width={150} testId="custom-interval-unit" onChange={(unit) => setCustomDraft((d) => (d ? { ...d, unit } : d))} />
            <span>Interval</span>
            <NumberField value={customDraft.span} min={1} max={9999} width={150} testId="custom-interval-span" onChange={(span) => setCustomDraft((d) => (d ? { ...d, span } : d))} />
          </div>
        </Modal>
      )}
    </header>
  );
};
