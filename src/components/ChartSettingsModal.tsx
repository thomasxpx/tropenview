import React, { useEffect, useRef, useState } from 'react';
import { ButtonsVisibility, ChartSettings, DATE_FORMATS, TvLineStyle, chartSettings, useChartSettings } from '../lib/chartSettings';
import { zoneMenu } from '../lib/timezones';
import type { ChartType } from '../types';
import type { SettingsTab } from './Chart';
import { Checkbox, ColorButton, cx, MenuItem, MenuLabel, MenuSeparator, Modal, NumberField, OpacitySlider, Popover, Select, toast } from './ui';
import { IconName, TvIcon } from '../tv/Icon';
import { useStore } from '../lib/store';
import { peekTvSymbol, tvSessionOf, tvSessionStore, tvSymbolsVersion } from '../services/tv';
import { isTvSymbolId } from '../shared/tvfeed';
import { overnightAvailable, prePostAvailable, prePostBackgroundsOn, type PrePostContext } from '../shared/prepost';

/**
 * TradingView's chart "Settings" dialog: Symbol, Status line, Scales and lines,
 * Canvas. Every change shows on the chart at once; Ok keeps it, Cancel puts
 * the settings back as they were when the dialog opened.
 */

interface ChartSettingsModalProps {
  initialTab?: SettingsTab;
  chartType: ChartType;
  /** The focused chart: some rows exist only for what it shows (a stock's pre- and post-market price, extended hours). */
  symbol?: string;
  interval?: string;
  onClose: () => void;
}

/** The session facts of the focused chart that TradingView's pre/post market rows depend on. */
function usePrePostContext(symbol: string | undefined, interval: string | undefined): PrePostContext | null {
  useStore(tvSymbolsVersion);
  useStore(tvSessionStore);
  if (!symbol || !interval || !isTvSymbolId(symbol)) return null;
  return { info: peekTvSymbol(symbol), interval, sessionId: tvSessionOf(symbol, interval) };
}

const TABS: Array<{ id: SettingsTab; label: string; icon: IconName; activeIcon: IconName }> = [
  { id: 'symbol', label: 'Symbol', icon: 'tabSymbol', activeIcon: 'tabSymbolActive' },
  { id: 'status', label: 'Status line', icon: 'tabStatus', activeIcon: 'tabStatusActive' },
  { id: 'scales', label: 'Scales and lines', icon: 'tabScales', activeIcon: 'tabScalesActive' },
  { id: 'canvas', label: 'Canvas', icon: 'tabCanvas', activeIcon: 'tabCanvasActive' },
];

const BUTTON_MODES: Array<{ value: ButtonsVisibility; label: string }> = [
  { value: 'hover', label: 'Visible on mouse over' },
  { value: 'always', label: 'Always visible' },
  { value: 'hidden', label: 'Always invisible' },
];

const PRECISION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: '0', label: '1' },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: String(n), label: `1/${10 ** n}` })),
];

const FONT_SIZES = [10, 11, 12, 14, 16, 20, 24, 28, 32, 40].map((n) => ({ value: n, label: String(n) }));

type Update = (mutate: (draft: ChartSettings) => void) => void;

// Measured on ref/tv/styles/15..18: rows 34px high on a 50px pitch, the control column 20px
// right of the widest label, section titles 40px above the centre of their first row, and
// nested rows ("Inputs", the second Symbol dropdown) 8px closer to their parent.
const Grid: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-5 gap-y-4 max-md:gap-x-4">{children}</div>
);
const Head: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="tv-section col-span-2 -mb-px flex h-[26px] items-end [&:not(:first-child)]:mt-[7px]">{children}</div>
);
const Full: React.FC<{ children: React.ReactNode; indent?: boolean }> = ({ children, indent }) => (
  <div className={cx('col-span-2 flex min-h-[34px] items-center', indent && '-mt-2 pl-[26px]')}>{children}</div>
);
const Unit: React.FC<{ children: React.ReactNode }> = ({ children }) => <span className="pl-[2px] text-tv-dim">{children}</span>;
const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex min-h-[34px] items-center text-[14px] leading-[18px] text-tv-dim">{children}</div>
);
const Controls: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="flex min-h-[34px] min-w-0 flex-wrap items-center gap-2">{children}</div>
);

/**
 * A select with the colours of its group, as TradingView lays out a checkable-list group that has several of them
 * (`.wrap` and `.colorsWrap`: flex, 8px apart, never wrapped; on a window of 567px or less the colours go under the
 * select, together). The select keeps its 180px: the third colour reaches into the dialog's padding, as it does there.
 */
const OptionsWithColors: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [select, ...colors] = React.Children.toArray(children);
  return (
    <div className="flex min-h-[34px] flex-nowrap items-center gap-2 max-[567px]:flex-wrap">
      <div className="flex-none">{select}</div>
      <div className="flex flex-none flex-nowrap gap-2">{colors}</div>
    </div>
  );
};

export const ChartSettingsModal: React.FC<ChartSettingsModalProps> = ({ initialTab, chartType, symbol, interval, onClose }) => {
  const prePost = usePrePostContext(symbol, interval);
  const settings = useChartSettings();
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'symbol');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [saveAs, setSaveAs] = useState<string | null>(null);
  const [templates, setTemplates] = useState(() => chartSettings.templates());
  const templateRef = useRef<HTMLButtonElement | null>(null);
  const committed = useRef(false);

  // Closing by Escape, the backdrop or the X is a cancel.
  useEffect(
    () => () => {
      if (!committed.current) chartSettings.cancelPreview();
    },
    []
  );

  const update: Update = (mutate) => chartSettings.update(mutate, false);
  const ok = () => {
    committed.current = true;
    chartSettings.set(chartSettings.get(), true);
    onClose();
  };

  return (
    <Modal
      title="Settings"
      onClose={onClose}
      width={748}
      keepTop
      testId="chart-settings"
      footer={
        <>
          <button
            ref={templateRef}
            type="button"
            className="tv-quiet"
            data-testid="chart-settings-template"
            onClick={() => setTemplateOpen((o) => !o)}
          >
            Template
            <TvIcon name="chevronDown" size={18} />
          </button>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" data-testid="chart-settings-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="tv-primary" data-testid="chart-settings-ok" onClick={ok}>
            Ok
          </button>
          <Popover open={templateOpen} onClose={() => setTemplateOpen(false)} anchor={templateRef.current} side="top" minWidth={220} testId="template-menu">
            <MenuItem
              label="Apply defaults"
              testId="template-apply-defaults"
              onClick={() => {
                setTemplateOpen(false);
                chartSettings.set(chartSettings.defaults(), false);
              }}
            />
            <MenuItem
              label="Save as default"
              testId="template-save-default"
              onClick={() => {
                setTemplateOpen(false);
                chartSettings.saveAsDefault(chartSettings.get());
                toast('These settings are now the default.');
              }}
            />
            <MenuItem
              label="Reset to TradingView defaults"
              testId="template-factory"
              onClick={() => {
                setTemplateOpen(false);
                chartSettings.set(chartSettings.factoryDefaults(), false);
              }}
            />
            <MenuSeparator />
            <MenuItem
              label="Save as…"
              testId="template-save-as"
              onClick={() => {
                setTemplateOpen(false);
                setSaveAs('');
              }}
            />
            {templates.length > 0 && (
              <>
                <MenuSeparator />
                <MenuLabel>Templates</MenuLabel>
                {templates.map((t) => (
                  <MenuItem
                    key={t.name}
                    label={t.name}
                    testId="template-item"
                    onClick={() => {
                      setTemplateOpen(false);
                      chartSettings.set(t.settings, false);
                    }}
                  >
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`Delete template ${t.name}`}
                      className="flex h-6 w-6 flex-none items-center justify-center rounded text-tv-dim hover:bg-tv-active hover:text-white"
                      onClick={(e) => {
                        e.stopPropagation();
                        chartSettings.deleteTemplate(t.name);
                        setTemplates(chartSettings.templates());
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.click();
                      }}
                    >
                      <TvIcon name="legendRemove" size={18} />
                    </span>
                  </MenuItem>
                ))}
              </>
            )}
          </Popover>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <nav className="no-scrollbar flex w-[226px] flex-none flex-col pl-5 pt-[7px] max-md:w-full max-md:flex-row max-md:gap-1 max-md:overflow-x-auto max-md:px-5 max-md:pb-2 max-md:pt-0" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className="tv-nav-item"
              data-active={tab === t.id || undefined}
              data-testid={`chart-settings-tab-${t.id}`}
              onClick={() => setTab(t.id)}
            >
              <TvIcon name={tab === t.id ? t.activeIcon : t.icon} size={28} />
              {t.label}
            </button>
          ))}
        </nav>
        <div
          className="min-h-[300px] min-w-0 flex-1 overflow-y-auto pb-10 pl-5 pr-5 pt-[14px] max-md:pt-[6px]"
          data-testid="chart-settings-body"
        >
          {tab === 'symbol' && <SymbolTab s={settings} update={update} chartType={chartType} prePost={prePost} />}
          {tab === 'status' && <StatusTab s={settings} update={update} />}
          {tab === 'scales' && <ScalesTab s={settings} update={update} prePost={prePost} />}
          {tab === 'canvas' && <CanvasTab s={settings} update={update} />}
        </div>
      </div>

      {saveAs !== null && (
        <Modal
          title="Save chart template"
          onClose={() => setSaveAs(null)}
          width={400}
          testId="template-save-dialog"
          footer={
            <>
              <span className="flex-1" />
              <button type="button" className="tv-secondary" onClick={() => setSaveAs(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tv-primary"
                disabled={!saveAs.trim()}
                onClick={() => {
                  chartSettings.saveTemplate(saveAs.trim(), chartSettings.get());
                  setTemplates(chartSettings.templates());
                  setSaveAs(null);
                  toast('Template saved.');
                }}
              >
                Save
              </button>
            </>
          }
        >
          <div className="px-5 pb-2">
            <input
              autoFocus
              className="tv-input"
              placeholder="Template name"
              maxLength={40}
              value={saveAs}
              onChange={(e) => setSaveAs(e.target.value)}
              data-testid="template-name"
            />
          </div>
        </Modal>
      )}
    </Modal>
  );
};

const SymbolTab: React.FC<{ s: ChartSettings; update: Update; chartType: ChartType; prePost: PrePostContext | null }> = ({ s, update, chartType, prePost }) => {
  const sym = s.symbol;
  const now = Date.now();
  const candles = chartType === 'candles' || chartType === 'hollow' || chartType === 'heikin';
  const lines = chartType === 'line' || chartType === 'lineMarkers' || chartType === 'stepLine';
  const prevClose = (
    <Full>
      <Checkbox
        checked={sym.colorBarsOnPrevClose}
        label="Color bars based on previous close"
        testId="cs-prev-close"
        onChange={(v) => update((d) => void (d.symbol.colorBarsOnPrevClose = v))}
      />
    </Full>
  );
  const upDown = (
    <>
      <Label>Up color</Label>
      <Controls>
        <ColorButton label="Up color" value={sym.upColor} testId="cs-up-color" onChange={(c) => update((d) => void (d.symbol.upColor = c))} />
      </Controls>
      <Label>Down color</Label>
      <Controls>
        <ColorButton label="Down color" value={sym.downColor} testId="cs-down-color" onChange={(c) => update((d) => void (d.symbol.downColor = c))} />
      </Controls>
    </>
  );
  return (
    <Grid>
      {candles && (
        <>
          <Head>{chartType === 'hollow' ? 'Hollow candles' : chartType === 'heikin' ? 'Heikin Ashi' : 'Candles'}</Head>
          {prevClose}
          <Label>
            <Checkbox checked={sym.body} label="Body" testId="cs-body" onChange={(v) => update((d) => void (d.symbol.body = v))} />
          </Label>
          <Controls>
            <ColorButton label="Body up color" value={sym.upColor} disabled={!sym.body} testId="cs-up-color" onChange={(c) => update((d) => void (d.symbol.upColor = c))} />
            <ColorButton label="Body down color" value={sym.downColor} disabled={!sym.body} testId="cs-down-color" onChange={(c) => update((d) => void (d.symbol.downColor = c))} />
          </Controls>
          <Label>
            <Checkbox checked={sym.borders} label="Borders" testId="cs-borders" onChange={(v) => update((d) => void (d.symbol.borders = v))} />
          </Label>
          <Controls>
            <ColorButton label="Border up color" value={sym.borderUpColor} disabled={!sym.borders} onChange={(c) => update((d) => void (d.symbol.borderUpColor = c))} />
            <ColorButton label="Border down color" value={sym.borderDownColor} disabled={!sym.borders} onChange={(c) => update((d) => void (d.symbol.borderDownColor = c))} />
          </Controls>
          <Label>
            <Checkbox checked={sym.wick} label="Wick" testId="cs-wick" onChange={(v) => update((d) => void (d.symbol.wick = v))} />
          </Label>
          <Controls>
            <ColorButton label="Wick up color" value={sym.wickUpColor} disabled={!sym.wick} onChange={(c) => update((d) => void (d.symbol.wickUpColor = c))} />
            <ColorButton label="Wick down color" value={sym.wickDownColor} disabled={!sym.wick} onChange={(c) => update((d) => void (d.symbol.wickDownColor = c))} />
          </Controls>
        </>
      )}
      {chartType === 'bars' && (
        <>
          <Head>Bars</Head>
          {prevClose}
          {upDown}
        </>
      )}
      {(chartType === 'columns' || chartType === 'highLow') && (
        <>
          <Head>{chartType === 'columns' ? 'Columns' : 'High-low'}</Head>
          {upDown}
        </>
      )}
      {lines && (
        <>
          <Head>{chartType === 'line' ? 'Line' : chartType === 'lineMarkers' ? 'Line with markers' : 'Step line'}</Head>
          <Label>Line</Label>
          <Controls>
            <ColorButton
              label="Line"
              value={sym.lineColor}
              testId="cs-line-color"
              onChange={(c) => update((d) => void (d.symbol.lineColor = c))}
              width={sym.lineWidth}
              onWidth={(w) => update((d) => void (d.symbol.lineWidth = w))}
            />
          </Controls>
        </>
      )}
      {chartType === 'area' && (
        <>
          <Head>Area</Head>
          <Label>Line</Label>
          <Controls>
            <ColorButton
              label="Line"
              value={sym.lineColor}
              testId="cs-line-color"
              onChange={(c) => update((d) => void (d.symbol.lineColor = c))}
              width={sym.lineWidth}
              onWidth={(w) => update((d) => void (d.symbol.lineWidth = w))}
            />
          </Controls>
          <Label>Fill</Label>
          <Controls>
            <ColorButton label="Fill top" value={sym.areaTop} onChange={(c) => update((d) => void (d.symbol.areaTop = c))} />
            <ColorButton label="Fill bottom" value={sym.areaBottom} onChange={(c) => update((d) => void (d.symbol.areaBottom = c))} />
          </Controls>
        </>
      )}
      {chartType === 'baseline' && (
        <>
          <Head>Baseline</Head>
          <Label>Top line</Label>
          <Controls>
            <ColorButton label="Top line" value={sym.baselineTopLine} onChange={(c) => update((d) => void (d.symbol.baselineTopLine = c))} />
          </Controls>
          <Label>Bottom line</Label>
          <Controls>
            <ColorButton label="Bottom line" value={sym.baselineBottomLine} onChange={(c) => update((d) => void (d.symbol.baselineBottomLine = c))} />
          </Controls>
          <Label>Base level</Label>
          <Controls>
            <NumberField value={sym.baselineLevel} min={0} max={100} width={100} onChange={(v) => update((d) => void (d.symbol.baselineLevel = v))} />
            <Unit>%</Unit>
          </Controls>
        </>
      )}

      <Head>Data modification</Head>
      {/* TradingView's row of an intraday chart in extended hours (66518 `_createPrePostMarketDefinition`): the two session backgrounds. */}
      {prePost && prePostBackgroundsOn(prePost) && (
        <>
          <Label>Pre/post market hours background</Label>
          <Controls>
            <ColorButton label="Pre-market hours background" value={sym.preMarketBg} testId="cs-pre-market-bg" onChange={(c) => update((d) => void (d.symbol.preMarketBg = c))} />
            <ColorButton label="Post-market hours background" value={sym.postMarketBg} testId="cs-post-market-bg" onChange={(c) => update((d) => void (d.symbol.postMarketBg = c))} />
          </Controls>
        </>
      )}
      <Label>Precision</Label>
      <Controls>
        <Select
          value={sym.precision === null ? 'default' : String(sym.precision)}
          options={PRECISION_OPTIONS}
          width={150}
          testId="cs-precision"
          onChange={(v) => update((d) => void (d.symbol.precision = v === 'default' ? null : Number(v)))}
        />
      </Controls>
      <Label>Timezone</Label>
      <Controls>
        <Select
          value={sym.timezone}
          options={zoneMenu(now).map((z) => ({ value: z.id, label: z.label }))}
          width={150}
          menuWidth={256}
          testId="cs-timezone"
          onChange={(v) => update((d) => void (d.symbol.timezone = v))}
        />
      </Controls>
    </Grid>
  );
};

const StatusTab: React.FC<{ s: ChartSettings; update: Update }> = ({ s, update }) => {
  const st = s.statusLine;
  const check = (key: 'logo' | 'marketStatus' | 'ohlc' | 'barChange' | 'volume' | 'lastDayChange' | 'indTitles' | 'indInputs' | 'indValues', label: string, indent = false, disabled = false) => (
    <Full indent={indent}>
      <Checkbox checked={st[key]} label={label} disabled={disabled} testId={`cs-${key}`} onChange={(v) => update((d) => void (d.statusLine[key] = v))} />
    </Full>
  );
  return (
    <Grid>
      <Head>Instrument</Head>
      {check('logo', 'Logo')}
      <Label>
        <Checkbox checked={st.title} label="Title" testId="cs-title" onChange={(v) => update((d) => void (d.statusLine.title = v))} />
      </Label>
      <Controls>
        <Select
          value={st.titleMode}
          disabled={!st.title}
          options={[
            { value: 'description', label: 'Name' },
            { value: 'ticker', label: 'Ticker' },
            { value: 'both', label: 'Ticker and name' },
          ]}
          width={150}
          testId="cs-title-mode"
          onChange={(v) => update((d) => void (d.statusLine.titleMode = v))}
        />
      </Controls>
      {check('marketStatus', 'Open market status')}
      {check('ohlc', 'Chart values')}
      {check('barChange', 'Bar change values')}
      {check('volume', 'Volume')}
      {check('lastDayChange', 'Last day change values')}

      <Head>Indicators</Head>
      {check('indTitles', 'Titles')}
      {check('indInputs', 'Inputs', true, !st.indTitles)}
      {check('indValues', 'Values')}
      {/* TradingView sets the background row 16px apart from the check boxes above it. */}
      <div className="col-span-2" />
      <Label>
        <Checkbox checked={st.background} label="Background" testId="cs-background" onChange={(v) => update((d) => void (d.statusLine.background = v))} />
      </Label>
      <Controls>
        <OpacitySlider
          value={100 - st.backgroundTransparency}
          disabled={!st.background}
          label="Background opacity"
          testId="cs-background-opacity"
          onChange={(v) => update((d) => void (d.statusLine.backgroundTransparency = 100 - v))}
        />
      </Controls>
    </Grid>
  );
};

const LABEL_MODES: Array<{ value: 'valueLine' | 'value' | 'line' | 'hidden'; label: string }> = [
  { value: 'valueLine', label: 'Value, line' },
  { value: 'value', label: 'Value' },
  { value: 'line', label: 'Line' },
  { value: 'hidden', label: 'Hidden' },
];

const ScalesTab: React.FC<{ s: ChartSettings; update: Update; prePost: PrePostContext | null }> = ({ s, update, prePost }) => {
  const sc = s.scales;
  const hasLine = (mode: string) => mode === 'valueLine' || mode === 'line';
  return (
    <Grid>
      <Head>Price scale</Head>
      <Label>Currency and Unit</Label>
      <Controls>
        <Select value={sc.currencyUnit} options={BUTTON_MODES} width={180} testId="cs-currency-unit" onChange={(v) => update((d) => void (d.scales.currencyUnit = v))} />
      </Controls>
      <Label>Scale modes (A and L)</Label>
      <Controls>
        <Select value={sc.scaleModes} options={BUTTON_MODES} width={180} testId="cs-scale-modes" onChange={(v) => update((d) => void (d.scales.scaleModes = v))} />
      </Controls>
      <Label>
        {/* Lightweight Charts has no fixed price-to-bar ratio: shown as on TradingView, switched off. */}
        <Checkbox checked={false} label="Lock price to bar ratio" disabled testId="cs-lock-ratio" onChange={() => undefined} />
      </Label>
      <Controls>
        <input className="tv-input tabular-nums" style={{ width: 150 }} value="" placeholder="Not available" disabled aria-label="Price to bar ratio" readOnly />
      </Controls>
      <Label>Scales placement</Label>
      <Controls>
        <Select
          value={sc.placement}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'left', label: 'Left' },
            { value: 'right', label: 'Right' },
          ]}
          width={150}
          testId="cs-placement"
          onChange={(v) => update((d) => void (d.scales.placement = v))}
        />
      </Controls>

      <Head>Price labels &amp; lines</Head>
      <Full>
        <Checkbox checked={sc.noOverlap} label="No overlapping labels" testId="cs-no-overlap" onChange={(v) => update((d) => void (d.scales.noOverlap = v))} />
      </Full>
      <Full>
        <Checkbox checked={sc.plusButton} label="Plus button" testId="cs-plus" onChange={(v) => update((d) => void (d.scales.plusButton = v))} />
      </Full>
      <Full>
        <Checkbox checked={sc.countdown} label="Countdown to bar close" testId="cs-countdown" onChange={(v) => update((d) => void (d.scales.countdown = v))} />
      </Full>
      <Label>Symbol</Label>
      <Controls>
        <Select value={sc.symbolLabel} options={LABEL_MODES} width={180} testId="cs-symbol-label" onChange={(v) => update((d) => void (d.scales.symbolLabel = v))} />
        <ColorButton
          label="Price line color"
          value={sc.priceLineColor || s.symbol.upColor}
          split={sc.priceLineColor ? undefined : s.symbol.downColor}
          noOpacity
          disabled={!hasLine(sc.symbolLabel)}
          testId="cs-price-line-color"
          onChange={(c) => update((d) => void (d.scales.priceLineColor = c))}
          onReset={sc.priceLineColor ? () => update((d) => void (d.scales.priceLineColor = '')) : undefined}
          resetLabel="Use bar colors"
          sample
          lineStyle={1}
        />
      </Controls>
      <span className="-mt-2" />
      <div className="-mt-2 flex min-h-[34px] items-center">
        <Select
          value={sc.symbolValueMode}
          options={[
            { value: 'scale', label: 'Value according to scale' },
            { value: 'pricePercent', label: 'Price and percentage value' },
          ]}
          width={180}
          menuWidth={230}
          disabled={sc.symbolLabel !== 'valueLine' && sc.symbolLabel !== 'value'}
          testId="cs-symbol-value-mode"
          onChange={(v) => update((d) => void (d.scales.symbolValueMode = v))}
        />
      </div>
      <Label>Indicators and financials</Label>
      <Controls>
        <Select
          value={sc.indLabel}
          options={[
            { value: 'value', label: 'Value' },
            { value: 'hidden', label: 'Hidden' },
          ]}
          width={180}
          testId="cs-ind-label"
          onChange={(v) => update((d) => void (d.scales.indLabel = v))}
        />
      </Controls>
      {/* TradingView's two groups for a stock's extended sessions (general-property-page): shown where the chart has
          such a price, i.e. days and longer or regular-hours bars; the night group on extended-hours bars. Their
          colours are its three-colours control: plain colour pickers 8px apart, as the two of Bid and ask. */}
      {prePost && prePostAvailable(prePost) && (
        <>
          <Label>Pre/post/night market</Label>
          <OptionsWithColors>
            <Select value={sc.prePostLabel} options={LABEL_MODES} width={180} testId="cs-pre-post" onChange={(v) => update((d) => void (d.scales.prePostLabel = v))} />
            <ColorButton label="Pre-market line color" value={sc.preMarketColor} noOpacity disabled={sc.prePostLabel === 'hidden'} testId="cs-pre-market-color" onChange={(c) => update((d) => void (d.scales.preMarketColor = c))} />
            <ColorButton label="Post-market line color" value={sc.postMarketColor} noOpacity disabled={sc.prePostLabel === 'hidden'} testId="cs-post-market-color" onChange={(c) => update((d) => void (d.scales.postMarketColor = c))} />
            <ColorButton label="Night market line color" value={sc.overnightMarketColor} noOpacity disabled={sc.prePostLabel === 'hidden'} testId="cs-night-market-color" onChange={(c) => update((d) => void (d.scales.overnightMarketColor = c))} />
          </OptionsWithColors>
        </>
      )}
      {prePost && overnightAvailable(prePost) && (
        <>
          <Label>Night market</Label>
          <OptionsWithColors>
            <Select value={sc.prePostLabel} options={LABEL_MODES} width={180} testId="cs-night-market" onChange={(v) => update((d) => void (d.scales.prePostLabel = v))} />
            <ColorButton label="Night market line color" value={sc.overnightMarketColor} noOpacity disabled={sc.prePostLabel === 'hidden'} testId="cs-night-market-color" onChange={(c) => update((d) => void (d.scales.overnightMarketColor = c))} />
          </OptionsWithColors>
        </>
      )}
      <Label>High and low</Label>
      <Controls>
        <Select value={sc.highLowLabel} options={LABEL_MODES} width={180} testId="cs-high-low" onChange={(v) => update((d) => void (d.scales.highLowLabel = v))} />
        <ColorButton
          label="High and low color"
          value={sc.highLowColor || s.symbol.upColor}
          split={sc.highLowColor ? undefined : s.symbol.downColor}
          noOpacity
          disabled={sc.highLowLabel === 'hidden'}
          testId="cs-high-low-color"
          onChange={(c) => update((d) => void (d.scales.highLowColor = c))}
          onReset={sc.highLowColor ? () => update((d) => void (d.scales.highLowColor = '')) : undefined}
          resetLabel="Use bar colors"
          sample
          lineStyle={1}
        />
      </Controls>
      <Label>Bid and ask</Label>
      <Controls>
        {/* Neither Binance klines nor Hyperliquid candles carry the book: kept for the look, switched off. */}
        <Select value="hidden" options={[{ value: 'hidden', label: 'Hidden' }]} width={180} disabled testId="cs-bid-ask" onChange={() => undefined} />
        <ColorButton label="Bid color" value="#2962FF" disabled onChange={() => undefined} />
        <ColorButton label="Ask color" value="#F23645" disabled onChange={() => undefined} />
      </Controls>

      <Head>Time scale</Head>
      <Full>
        <Checkbox checked={sc.dayOfWeek} label="Day of week on labels" testId="cs-day-of-week" onChange={(v) => update((d) => void (d.scales.dayOfWeek = v))} />
      </Full>
      <Label>Date format</Label>
      <Controls>
        <Select
          value={sc.dateFormat}
          options={DATE_FORMATS.map((f) => ({ value: f.id, label: sc.dayOfWeek ? `Mon ${f.sample}` : f.sample }))}
          width={150}
          testId="cs-date-format"
          onChange={(v) => update((d) => void (d.scales.dateFormat = v))}
        />
      </Controls>
      <Label>Time hours format</Label>
      <Controls>
        <Select
          value={sc.hours}
          options={[
            { value: '24', label: '24-hours' },
            { value: '12', label: '12-hours' },
          ]}
          width={100}
          testId="cs-hours"
          onChange={(v) => update((d) => void (d.scales.hours = v))}
        />
      </Controls>
      <Full>
        <Checkbox
          checked={sc.saveLeftEdge}
          label="Save chart left edge position when changing interval"
          testId="cs-save-left-edge"
          onChange={(v) => update((d) => void (d.scales.saveLeftEdge = v))}
        />
      </Full>
      <Full>
        <Checkbox checked={sc.extendedZoomOut} label="Allow extended zoom out" testId="cs-extended-zoom" onChange={(v) => update((d) => void (d.scales.extendedZoomOut = v))} />
      </Full>
    </Grid>
  );
};

const CanvasTab: React.FC<{ s: ChartSettings; update: Update }> = ({ s, update }) => {
  const c = s.canvas;
  return (
    <Grid>
      <Head>Chart basic styles</Head>
      <Label>Background</Label>
      <Controls>
        <Select
          value={c.backgroundType}
          options={[
            { value: 'solid', label: 'Solid' },
            { value: 'gradient', label: 'Gradient' },
          ]}
          width={150}
          testId="cs-background-type"
          onChange={(v) => update((d) => void (d.canvas.backgroundType = v))}
        />
        {c.backgroundType === 'solid' ? (
          <ColorButton label="Background" value={c.background} noOpacity testId="cs-background-color" onChange={(v) => update((d) => void (d.canvas.background = v))} />
        ) : (
          <>
            <ColorButton label="Gradient top" value={c.gradientTop} noOpacity onChange={(v) => update((d) => void (d.canvas.gradientTop = v))} />
            <ColorButton label="Gradient bottom" value={c.gradientBottom} noOpacity onChange={(v) => update((d) => void (d.canvas.gradientBottom = v))} />
          </>
        )}
      </Controls>
      <Label>
        <Checkbox checked={c.vertGrid} label="Vertical grid lines" testId="cs-vert-grid" onChange={(v) => update((d) => void (d.canvas.vertGrid = v))} />
      </Label>
      <Controls>
        <ColorButton
          label="Vertical grid lines"
          value={c.vertGridColor}
          disabled={!c.vertGrid}
          onChange={(v) => update((d) => void (d.canvas.vertGridColor = v))}
          lineStyle={c.vertGridStyle}
          onLineStyle={(v) => update((d) => void (d.canvas.vertGridStyle = v as TvLineStyle))}
        />
      </Controls>
      <Label>
        <Checkbox checked={c.horzGrid} label="Horizontal grid lines" testId="cs-horz-grid" onChange={(v) => update((d) => void (d.canvas.horzGrid = v))} />
      </Label>
      <Controls>
        <ColorButton
          label="Horizontal grid lines"
          value={c.horzGridColor}
          disabled={!c.horzGrid}
          onChange={(v) => update((d) => void (d.canvas.horzGridColor = v))}
          lineStyle={c.horzGridStyle}
          onLineStyle={(v) => update((d) => void (d.canvas.horzGridStyle = v as TvLineStyle))}
        />
      </Controls>
      <Label>Crosshair</Label>
      <Controls>
        <ColorButton
          label="Crosshair"
          value={c.crosshairColor}
          onChange={(v) => update((d) => void (d.canvas.crosshairColor = v))}
          width={c.crosshairWidth}
          onWidth={(v) => update((d) => void (d.canvas.crosshairWidth = v))}
          lineStyle={c.crosshairStyle}
          onLineStyle={(v) => update((d) => void (d.canvas.crosshairStyle = v as TvLineStyle))}
        />
      </Controls>
      <Label>Watermark</Label>
      <Controls>
        <Select
          value={c.watermarkMode}
          options={[
            { value: 'hidden', label: 'Hidden' },
            { value: 'replay', label: 'Replay mode' },
            { value: 'always', label: 'Always visible' },
          ]}
          width={180}
          testId="cs-watermark"
          onChange={(v) => update((d) => void (d.canvas.watermarkMode = v))}
        />
        <ColorButton label="Watermark" value={c.watermarkColor} disabled={c.watermarkMode === 'hidden'} testId="cs-watermark-color" onChange={(v) => update((d) => void (d.canvas.watermarkColor = v))} />
      </Controls>

      <Head>Scales</Head>
      <Label>Text</Label>
      <Controls>
        <ColorButton label="Scale text" value={c.textColor} noOpacity testId="cs-text-color" onChange={(v) => update((d) => void (d.canvas.textColor = v))} />
        <Select value={c.fontSize} options={FONT_SIZES} width={100} testId="cs-font-size" onChange={(v) => update((d) => void (d.canvas.fontSize = v))} />
      </Controls>
      <Label>Lines</Label>
      <Controls>
        <ColorButton label="Scale lines" value={c.scaleLineColor} onChange={(v) => update((d) => void (d.canvas.scaleLineColor = v))} />
      </Controls>

      <Head>Buttons</Head>
      <Label>Navigation</Label>
      <Controls>
        <Select value={c.navigation} options={BUTTON_MODES} width={180} testId="cs-navigation" onChange={(v) => update((d) => void (d.canvas.navigation = v))} />
      </Controls>
      <Label>Pane</Label>
      <Controls>
        <Select value={c.paneButtons} options={BUTTON_MODES} width={180} testId="cs-pane-buttons" onChange={(v) => update((d) => void (d.canvas.paneButtons = v))} />
      </Controls>

      <Head>Margins</Head>
      <Label>Top</Label>
      <Controls>
        <NumberField value={c.marginTop} min={0} max={45} width={100} testId="cs-margin-top" onChange={(v) => update((d) => void (d.canvas.marginTop = v))} />
        <Unit>%</Unit>
      </Controls>
      <Label>Bottom</Label>
      <Controls>
        <NumberField value={c.marginBottom} min={0} max={45} width={100} testId="cs-margin-bottom" onChange={(v) => update((d) => void (d.canvas.marginBottom = v))} />
        <Unit>%</Unit>
      </Controls>
      <Label>Right</Label>
      <Controls>
        <NumberField value={c.marginRight} min={0} max={500} width={100} testId="cs-margin-right" onChange={(v) => update((d) => void (d.canvas.marginRight = Math.round(v)))} />
        <Unit>bars</Unit>
      </Controls>
    </Grid>
  );
};
