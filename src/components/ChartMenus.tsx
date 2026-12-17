/** The chart's right-click menus as TradingView has them: on the pane, on the legend and on the price scale. */
import React from 'react';
import { MenuItem, MenuSeparator, Popover, SubMenu, toast } from './ui';
import { TvIcon } from '../tv/Icon';
import { formatPrice } from '../lib/format';
import { copyText } from '../lib/clipboard';
import type { SettingsTab } from './Chart';
import { LEGEND_MENU } from '../tv/seriesMenu';
import { chartSettings, type ChartSettings } from '../lib/chartSettings';
import type { SymbolMeta } from '../services/symbolIds';
import type { IndicatorInstance, PriceScaleMode } from '../types';

type LabelMode = 'valueLine' | 'value' | 'line' | 'hidden';
const hasValue = (mode: LabelMode): boolean => mode === 'valueLine' || mode === 'value';
const hasLine = (mode: LabelMode): boolean => mode === 'valueLine' || mode === 'line';
const joinMode = (value: boolean, line: boolean): LabelMode => (value ? (line ? 'valueLine' : 'value') : line ? 'line' : 'hidden');

/** TradingView's chart menu, without the trading rows: Reset chart view shows only once the view was moved. */
export const ChartMenu: React.FC<{
  menu: { x: number; y: number; price: number | null; defaultView: boolean; drawings: number; } | null;
  precision: number;
  onCreateAlert?: ((price: number | null) => void);
  meta: SymbolMeta;
  drawingCount: number;
  frvpRange: { startTimestamp: number; endTimestamp: number; } | null;
  onRemoveAllIndicators?: (() => void);
  indicatorCount: number;
  onOpenObjectTree?: (() => void);
  setMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; price: number | null; defaultView: boolean; drawings: number; } | null>>;
  resetView: () => void;
  clearDrawings: () => void;
  onOpenSettings?: ((tab?: SettingsTab) => void);
}> = ({ menu, precision, onCreateAlert, meta, drawingCount, frvpRange, onRemoveAllIndicators, indicatorCount, onOpenObjectTree, setMenu, resetView, clearDrawings, onOpenSettings }) => (
  <Popover open={!!menu} onClose={() => setMenu(null)} point={menu} minWidth={280} testId="chart-menu">
    {menu && !menu.defaultView && (
      <>
        <MenuItem
          icon={<TvIcon name="resetView" size={18} />}
          label="Reset chart view"
          hint="Alt + R"
          testId="menu-reset-view"
          onClick={() => {
            setMenu(null);
            resetView();
          }}
        />
        <MenuSeparator />
      </>
    )}
    {menu?.price !== null && menu?.price !== undefined && (
      <>
        <MenuItem
          icon={null}
          label={`Copy price ${formatPrice(menu.price, precision)}`}
          testId="menu-copy-price"
          onClick={() => {
            const text = String(menu.price);
            setMenu(null);
            // Where the browser gives no way to copy, the toast carries the number.
            void copyText(text).then((copied) => toast(copied ? 'Price copied.' : `Price: ${text}`));
          }}
        />
        <MenuSeparator />
      </>
    )}
    {onCreateAlert && (
      <>
        <MenuItem
          icon={<TvIcon name="alert" size={28} />}
          label={
            menu?.price !== null && menu?.price !== undefined
              ? `Add alert on ${meta.ticker} at ${formatPrice(menu.price, precision)}…`
              : `Add alert on ${meta.ticker}…`
          }
          hint="Alt + A"
          testId="menu-add-alert"
          onClick={() => {
            const price = menu?.price ?? null;
            setMenu(null);
            onCreateAlert(price);
          }}
        />
        <MenuSeparator />
      </>
    )}
    {(drawingCount > 0 || !!frvpRange) && (
      <MenuItem
        icon={null}
        label={drawingCount === 1 ? 'Remove 1 drawing' : `Remove ${Math.max(1, drawingCount)} drawings`}
        testId="menu-remove-drawings"
        onClick={() => {
          setMenu(null);
          clearDrawings();
        }}
      />
    )}
    {onRemoveAllIndicators && indicatorCount > 0 && (
      <MenuItem
        icon={null}
        label={indicatorCount === 1 ? 'Remove 1 indicator' : `Remove ${indicatorCount} indicators`}
        testId="menu-remove-indicators"
        onClick={() => {
          setMenu(null);
          onRemoveAllIndicators();
        }}
      />
    )}
    {(drawingCount > 0 || !!frvpRange || (!!onRemoveAllIndicators && indicatorCount > 0)) && <MenuSeparator />}
    {onOpenObjectTree && (
      <>
        <MenuItem
          icon={<TvIcon name="railObjectTree" size={28} />}
          label="Object tree…"
          testId="menu-object-tree"
          onClick={() => {
            setMenu(null);
            onOpenObjectTree();
          }}
        />
        <MenuSeparator />
      </>
    )}
    <MenuItem
      icon={<TvIcon name="settings" size={28} />}
      label="Settings…"
      testId="menu-settings"
      onClick={() => {
        setMenu(null);
        onOpenSettings?.();
      }}
    />
  </Popover>
);

/** The legend's own menu: what the legend shows (TradingView's status line rows). */
export const LegendMenu: React.FC<{
  legendMenu: { x: number; y: number; } | null;
  setLegendMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; } | null>>;
  indicators: IndicatorInstance[];
  onOpenSettings?: ((tab?: SettingsTab) => void);
  settings: ChartSettings;
}> = ({ legendMenu, setLegendMenu, indicators, onOpenSettings, settings }) => (
  <Popover open={!!legendMenu} onClose={() => setLegendMenu(null)} point={legendMenu} className="tv-menu-ctx" testId="legend-menu">
    {(() => {
      const out: React.ReactNode[] = [];
      let sep = false;
      LEGEND_MENU.forEach((row, i) => {
        if (row === '-') {
          sep = out.length > 0;
          return;
        }
        // The indicator rows show once the chart has an indicator (a price source other than the symbol).
        if (row.key !== 'settings' && row.key.startsWith('ind') && indicators.length === 0) return;
        if (row.key === 'settings' && !onOpenSettings) return;
        if (sep) out.push(<MenuSeparator key={`sep-${i}`} />);
        sep = false;
        if (row.key === 'settings') {
          out.push(
            <MenuItem
              key={row.key}
              icon={<TvIcon name="settings" size={28} />}
              label={row.label}
              testId="legend-menu-settings"
              onClick={() => {
                setLegendMenu(null);
                onOpenSettings?.('status');
              }}
            />
          );
          return;
        }
        const key = row.key;
        out.push(
          <MenuItem
            key={key}
            checked={settings.statusLine[key]}
            label={row.label}
            testId={`legend-menu-${key}`}
            onClick={() => {
              setLegendMenu(null);
              chartSettings.update((s) => void (s.statusLine[key] = !s.statusLine[key]));
            }}
          />
        );
      });
      return out;
    })()}
  </Popover>
);

/** The price scale's menu: auto, the scale modes, invert, and the Labels and Lines submenus. */
export const ScaleMenu: React.FC<{
  scaleMenu: { x: number; y: number; pane?: number; } | null;
  autoScale: boolean;
  settings: ChartSettings;
  shownScale: PriceScaleMode;
  menuPane: number;
  scale: PriceScaleMode;
  axisOnRight: boolean;
  prePostRows: boolean;
  setScaleMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; pane?: number; } | null>>;
  onToggleAuto: () => void;
  selectScale: (mode: PriceScaleMode) => void;
  onOpenSettings?: ((tab?: SettingsTab) => void);
}> = ({ scaleMenu, autoScale, settings, shownScale, menuPane, scale, axisOnRight, prePostRows, setScaleMenu, onToggleAuto, selectScale, onOpenSettings }) => (
  <Popover open={!!scaleMenu} onClose={() => setScaleMenu(null)} point={scaleMenu} minWidth={268} testId="scale-menu">
    <MenuItem
      checked={autoScale}
      label="Auto (fits data to screen)"
      testId="scale-menu-auto"
      onClick={() => {
        setScaleMenu(null);
        onToggleAuto();
      }}
    />
    <MenuItem checked={false} label="Lock price to bar ratio" disabled title="Not available in OpenView" testId="scale-lock-ratio" />
    <MenuItem
      checked={settings.scales.priceChartOnly}
      label="Scale price chart only"
      testId="scale-price-only"
      onClick={() => {
        setScaleMenu(null);
        chartSettings.update((s) => {
          s.scales.priceChartOnly = !s.scales.priceChartOnly;
        });
      }}
    />
    <MenuItem
      checked={settings.scales.invert}
      label="Invert scale"
      hint="Alt + I"
      testId="scale-invert"
      onClick={() => {
        setScaleMenu(null);
        chartSettings.update((s) => {
          s.scales.invert = !s.scales.invert;
        });
      }}
    />
    <MenuSeparator />
    <MenuItem checked={shownScale === 'normal'} label="Regular" testId="scale-regular" onClick={() => selectScale('normal')} />
    <MenuItem checked={shownScale === 'percent'} label="Percent" hint={menuPane > 0 ? undefined : 'Alt + P'} testId="scale-percent" onClick={() => selectScale(shownScale === 'percent' ? 'normal' : 'percent')} />
    {menuPane === 0 && <MenuItem checked={scale === 'indexed'} label="Indexed to 100" testId="scale-indexed" onClick={() => selectScale(scale === 'indexed' ? 'normal' : 'indexed')} />}
    <MenuItem checked={shownScale === 'log'} label="Logarithmic" hint={menuPane > 0 ? undefined : 'Alt + L'} testId="scale-menu-log" onClick={() => selectScale(shownScale === 'log' ? 'normal' : 'log')} />
    <MenuSeparator />
    <MenuItem
      checked={false}
      label={axisOnRight ? 'Move scale to left' : 'Move scale to right'}
      testId="scale-move"
      onClick={() => {
        setScaleMenu(null);
        chartSettings.update((s) => {
          s.scales.placement = axisOnRight ? 'left' : 'right';
        });
      }}
    />
    <MenuSeparator />
    <SubMenu label="Labels" indent minWidth={290} testId="scale-labels">
      <MenuItem
        checked={hasValue(settings.scales.symbolLabel)}
        label="Symbol last price label"
        testId="scale-label-symbol"
        onClick={() => chartSettings.update((s) => void (s.scales.symbolLabel = joinMode(!hasValue(s.scales.symbolLabel), hasLine(s.scales.symbolLabel))))}
      />
      <MenuItem
        checked={hasValue(settings.scales.prePostLabel)}
        label="Pre/post/night market price label"
        disabled={!prePostRows}
        testId="scale-label-pre-post"
        onClick={() => chartSettings.update((s) => void (s.scales.prePostLabel = joinMode(!hasValue(s.scales.prePostLabel), hasLine(s.scales.prePostLabel))))}
      />
      <MenuItem
        checked={hasValue(settings.scales.highLowLabel)}
        label="High and low price labels"
        testId="scale-label-high-low"
        onClick={() => chartSettings.update((s) => void (s.scales.highLowLabel = joinMode(!hasValue(s.scales.highLowLabel), hasLine(s.scales.highLowLabel))))}
      />
      <MenuItem
        checked={settings.scales.indLabel === 'value'}
        label="Indicators and financials value labels"
        testId="scale-label-indicators"
        onClick={() => chartSettings.update((s) => void (s.scales.indLabel = s.scales.indLabel === 'value' ? 'hidden' : 'value'))}
      />
      <MenuSeparator />
      <MenuItem
        checked={settings.scales.countdown}
        label="Countdown to bar close"
        testId="scale-label-countdown"
        onClick={() => chartSettings.update((s) => void (s.scales.countdown = !s.scales.countdown))}
      />
      <MenuItem
        checked={settings.scales.noOverlap}
        label="No overlapping labels"
        testId="scale-label-no-overlap"
        onClick={() => chartSettings.update((s) => void (s.scales.noOverlap = !s.scales.noOverlap))}
      />
    </SubMenu>
    <SubMenu label="Lines" indent minWidth={250} testId="scale-lines">
      <MenuItem
        checked={hasLine(settings.scales.symbolLabel)}
        label="Symbol price line"
        testId="scale-line-symbol"
        onClick={() => chartSettings.update((s) => void (s.scales.symbolLabel = joinMode(hasValue(s.scales.symbolLabel), !hasLine(s.scales.symbolLabel))))}
      />
      <MenuItem
        checked={hasLine(settings.scales.prePostLabel)}
        label="Pre/post/night market price line"
        disabled={!prePostRows}
        testId="scale-line-pre-post"
        onClick={() => chartSettings.update((s) => void (s.scales.prePostLabel = joinMode(hasValue(s.scales.prePostLabel), !hasLine(s.scales.prePostLabel))))}
      />
      <MenuItem
        checked={hasLine(settings.scales.highLowLabel)}
        label="High and low price lines"
        testId="scale-line-high-low"
        onClick={() => chartSettings.update((s) => void (s.scales.highLowLabel = joinMode(hasValue(s.scales.highLowLabel), !hasLine(s.scales.highLowLabel))))}
      />
    </SubMenu>
    <MenuItem
      checked={settings.scales.plusButton}
      label="Plus button"
      testId="scale-plus"
      onClick={() => {
        chartSettings.update((s) => {
          s.scales.plusButton = !s.scales.plusButton;
        });
      }}
    />
    <MenuSeparator />
    <MenuItem
      icon={<TvIcon name="settings" size={28} />}
      label="More settings…"
      testId="scale-more-settings"
      onClick={() => {
        setScaleMenu(null);
        onOpenSettings?.('scales');
      }}
    />
  </Popover>
);
