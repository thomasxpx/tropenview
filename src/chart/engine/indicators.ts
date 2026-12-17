/** The chart engine, fourth layer: the indicators. Their series and primitives, the scale of their panes, data from outside the chart (Compare, recessions), the liquidation heatmap, and what they compute. */
import { AreaSeries, HistogramSeries, LineSeries, LineType, PriceScaleMode as LwcScaleMode } from 'lightweight-charts';
import { incrementalStudy } from '../../lib/incremental';
import type { KLineBar } from '../../services/binance';
import {
  Computed, DataSource, IndicatorDef, indicatorDef, instanceInputs, RecessionPeriod, ResolvedPlot, resolveFill,
  resolveLevel, resolvePlot, unavailableReason, visibleOnInterval,
} from '../../lib/indicators';
import { opaque, withAlpha } from '../../lib/color';
import { formatPrice, formatTvVolume } from '../../lib/format';
import type { IndicatorInstance } from '../../types';
import { AxisLabelsPrimitive, BandsPrimitive, FillPrimitive, PivotsPrimitive, ShapesPrimitive } from '../primitives';
import {
  formatUsdCompact, liqBandField, type LiqCluster, liqClusters, liqColor, type LiqField, liqLevel, type LiqValue, liqValueAt,
} from '../../shared/liqmap';
import { type AnySeries, lwcStyle, type Runtime, TRANSPARENT } from './types';
import { EngineMainSeries } from './mainSeries';

interface LegendValue {
  key: string;
  text: string;
  color: string;
}

/** The liquidation heatmap's line in the legend. */
export interface HeatmapInfo {
  /** ready: drawn; empty: the open interest is there but too short to draw from; none: the symbol has none; error: it could not be loaded. */
  status: 'loading' | 'ready' | 'empty' | 'none' | 'error';
  /** Whose open interest: "Binance BTCUSDT.P". */
  label: string;
  /** How much history it has ("30d", "3h 20m recorded"), or what is the matter. */
  note: string;
}

/** Where the price scale mode of each indicator pane is kept (localStorage). */
const PANE_MODES_KEY = 'openview_pane_scale_v1';

export abstract class EngineIndicators extends EngineMainSeries {
  /** The labels on the price scales are drawn again (the last layer has them). */
  protected abstract refreshLabels(): void;
  /** The indicator panes are put in their order and given their heights (the panes layer). */
  protected abstract arrangePanes(): void;

  protected instances: IndicatorInstance[] = [];
  protected source: DataSource = 'binance';
  protected runtimes = new Map<string, Runtime>();

  protected hasVolume = true;

  /**
   * "Visual order" of the main series among the series of its pane, as TradingView's availableZOrderOperations:
   * what can still be done from where it is.
   */
  mainOrder(): { index: number; count: number; front: boolean; back: boolean; forward: boolean; backward: boolean } {
    const count = this.chart.panes()[0]?.getSeries().length ?? 1;
    const index = this.main.seriesOrder();
    return { index, count, front: index < count - 1, forward: index < count - 1, back: index > 0, backward: index > 0 };
  }

  /** Bring to front / Send to back / Bring forward / Send backward. The choice is kept when the series is rebuilt. */
  orderMain(where: 'front' | 'back' | 'forward' | 'backward'): void {
    const { index, count } = this.mainOrder();
    const to = where === 'front' ? count - 1 : where === 'back' ? 0 : where === 'forward' ? Math.min(count - 1, index + 1) : Math.max(0, index - 1);
    if (to === index) return;
    this.main.setSeriesOrder(to);
    this.mainOrderWanted = to;
    this.queuePaint();
  }

  protected mainOrderWanted: number | null = null;

  /** The main series' place among the series of its pane from the chart's saved state (undefined = where it is created). */
  setMainOrder(index: number | undefined): void {
    this.mainOrderWanted = typeof index === 'number' && index >= 0 ? Math.round(index) : null;
    this.applyMainOrder();
    this.queuePaint();
  }

  protected applyMainOrder(): void {
    if (this.mainOrderWanted === null) return;
    const count = this.chart.panes()[0]?.getSeries().length ?? 1;
    const to = Math.min(count - 1, this.mainOrderWanted);
    if (this.main.seriesOrder() !== to) this.main.setSeriesOrder(to);
  }

  protected formatter(def: IndicatorDef, inst: IndicatorInstance): (v: number) => string {
    if (typeof inst.precision === 'number') {
      const p = inst.precision;
      return (v) => formatPrice(v, p);
    }
    if (def.format === 'volume') return formatTvVolume;
    // A compared symbol prints in its own decimals.
    const other = def.compare ? this.external.get(String(inst.inputs?.symbol)) : undefined;
    const p = other ? other.precision : def.format === 'price' ? this.pricePrecision : def.format;
    return (v) => formatPrice(v, p);
  }

  protected syncIndicators(force: boolean): void {
    const wanted = new Map<string, { inst: IndicatorInstance; def: IndicatorDef }>();
    for (const inst of this.instances) {
      const def = indicatorDef(inst.type);
      if (!def || def.engine !== 'series' || unavailableReason(def, this.source)) continue;
      if (!visibleOnInterval(inst, this.interval)) continue;
      wanted.set(inst.id, { inst, def });
    }
    for (const rt of [...this.runtimes.values()]) {
      if (!wanted.has(rt.inst.id)) this.removeRuntime(rt);
    }
    for (const { inst, def } of wanted.values()) {
      const plots = def.plots.map((p) => resolvePlot(p, inst.styles?.[p.id]));
      const structure = `${def.type}|${plots.map((p) => p.kind).join(',')}|${this.side}`;
      // The pane's height is not part of what the indicator draws.
      const signature = JSON.stringify([{ ...inst, paneShare: undefined }, this.settings.scales.indLabel, this.pricePrecision, this.settings.canvas.fontSize]);
      const existing = this.runtimes.get(inst.id);
      if (existing && existing.structure !== structure) this.removeRuntime(existing);
      let rt = this.runtimes.get(inst.id);
      if (!rt) {
        rt = this.createRuntime(inst, def, plots, structure);
      } else if (force || rt.signature !== signature) {
        rt.inst = inst;
        rt.plots = plots;
        this.styleRuntime(rt);
        this.computeRuntime(rt, true);
      }
      rt.signature = signature;
    }
    // A visual order the user chose holds while the pane's series come and go.
    this.applyMainOrder();
    this.arrangePanes();
    this.applyPaneModes();
    this.refreshLabels();
    this.queuePaint();
  }

  // --- an indicator pane's own price scale (TradingView: each pane's scale has its mode) ---------------

  protected paneModes: Record<string, 'normal' | 'log' | 'percent'> = (() => {
    try {
      return JSON.parse(localStorage.getItem(PANE_MODES_KEY) || '{}');
    } catch {
      return {};
    }
  })();

  /** Index of the pane under a y in the chart's own pixels (0: the price pane). */
  paneAtY(y: number): number {
    const panes = this.chart.panes();
    let top = 0;
    for (let i = 0; i < panes.length; i++) {
      const h = panes[i].getHeight();
      if (y < top + h + 1) return i;
      top += h + 1;
    }
    return panes.length - 1;
  }

  protected runtimesInPane(index: number): Runtime[] {
    return [...this.runtimes.values()].filter((rt) => {
      try {
        return rt.host?.getPane().paneIndex() === index;
      } catch {
        return false;
      }
    });
  }

  paneScaleMode(index: number): 'normal' | 'log' | 'percent' {
    const rt = this.runtimesInPane(index)[0];
    return (rt && this.paneModes[rt.inst.id]) || 'normal';
  }

  setPaneScaleMode(index: number, mode: 'normal' | 'log' | 'percent'): void {
    for (const rt of this.runtimesInPane(index)) {
      if (mode === 'normal') delete this.paneModes[rt.inst.id];
      else this.paneModes[rt.inst.id] = mode;
    }
    try {
      localStorage.setItem(PANE_MODES_KEY, JSON.stringify(this.paneModes));
    } catch {
      /* private mode: it holds for this page */
    }
    this.applyPaneModes();
  }

  protected applyPaneModes(): void {
    for (const rt of this.runtimes.values()) {
      if (rt.def.pane !== 'sub' || !rt.host) continue;
      const m = this.paneModes[rt.inst.id];
      const mode = m === 'log' ? LwcScaleMode.Logarithmic : m === 'percent' ? LwcScaleMode.Percentage : LwcScaleMode.Normal;
      try {
        rt.host.priceScale().applyOptions({ mode });
      } catch {
        /* the pane is being rebuilt */
      }
    }
  }

  protected plotOptions(rt: Runtime, plot: ResolvedPlot): Record<string, unknown> {
    const format = this.formatter(rt.def, rt.inst);
    const visible = rt.inst.visible && plot.visible;
    const common = {
      priceScaleId: rt.scaleId,
      baseLineVisible: false,
      // A symbol on the second axis ("New price scale") carries the chart library's own last-value label there.
      lastValueVisible: !!rt.def.compare && rt.scaleId === this.otherSide && visible && rt.inst.labels !== false && this.settings.scales.indLabel === 'value',
      priceLineVisible: false,
      priceFormat: { type: 'custom' as const, minMove: 0.00000001, formatter: format },
      // "Scale price chart only": indicators on the price scale no longer stretch it.
      autoscaleInfoProvider: rt.def.pane === 'main' && rt.scaleId === this.side && this.settings.scales.priceChartOnly ? () => null : undefined,
    };
    const width = Math.max(1, Math.min(4, Math.round(plot.width ?? 1)));
    const color = visible ? plot.color : TRANSPARENT;
    switch (plot.kind) {
      case 'histogram':
      case 'columns':
        return { ...common, color, base: 0 };
      case 'area':
        return { ...common, lineColor: color, lineWidth: width, topColor: visible ? withAlpha(plot.color, 0.3) : TRANSPARENT, bottomColor: visible ? withAlpha(plot.color, 0.02) : TRANSPARENT, crosshairMarkerVisible: false };
      case 'circles':
      case 'cross':
        return {
          ...common, color, lineVisible: false, pointMarkersVisible: visible,
          pointMarkersRadius: plot.kind === 'cross' ? 1.5 : Math.max(2, width + 1), crosshairMarkerVisible: false,
        };
      default:
        return {
          ...common, color, lineWidth: width, lineStyle: lwcStyle(plot.lineStyle),
          lineType: plot.kind === 'stepline' ? LineType.WithSteps : LineType.Simple,
          lineVisible: true, pointMarkersVisible: false, crosshairMarkerVisible: false,
        };
    }
  }

  protected createRuntime(inst: IndicatorInstance, def: IndicatorDef, plots: ResolvedPlot[], structure: string): Runtime {
    const sub = def.pane === 'sub';
    const paneIndex = sub ? this.chart.panes().length : 0;
    let scaleId = sub ? this.side : def.scale === 'volume' ? `ov_${inst.id}` : this.side;
    if (def.compare === 'scale') {
      // "New price scale": the first such symbol gets the axis on the other side of the pane; Lightweight Charts
      // draws one axis per side, so a further one is scaled on its own without an axis.
      const taken = [...this.runtimes.values()].some((r) => r.scaleId === this.otherSide);
      scaleId = taken ? `cmp_${inst.id}` : this.otherSide;
    }
    const rt: Runtime = {
      inst, def, signature: '', structure, scaleId, plots,
      series: new Map(), host: null, priceLines: [], fill: null, pivots: null, shapes: null, bands: null, labels: null, computed: null,
    };
    for (const plot of plots) {
      if (plot.kind === 'shape') continue;
      const options = this.plotOptions(rt, plot);
      const definition =
        plot.kind === 'histogram' || plot.kind === 'columns' ? HistogramSeries : plot.kind === 'area' ? AreaSeries : LineSeries;
      const series = this.chart.addSeries(definition as typeof LineSeries, options as never, paneIndex) as AnySeries;
      rt.series.set(plot.id, series);
      if (!rt.host) rt.host = series;
    }
    if (def.scale === 'volume' && rt.host) {
      // TradingView's "large" volume: the bottom quarter of the pane.
      rt.host.priceScale().applyOptions({ scaleMargins: { top: 0.75, bottom: 0 } });
    }
    if (sub && rt.host) {
      // A new pane takes the chart-wide scale options, and the main pane's percent, log or inverted mode is among
      // them (the library keeps what was last applied to a default scale): an indicator's own scale is a plain one.
      try {
        rt.host.priceScale().applyOptions({ mode: LwcScaleMode.Normal, invertScale: false });
        this.applyScaleMode();
      } catch {
        /* the pane is not there yet */
      }
      rt.labels = new AxisLabelsPrimitive();
      rt.host.attachPrimitive(rt.labels);
    }
    const anchor = rt.host ?? this.main;
    if (def.type === 'RECESSIONS') {
      rt.bands = new BandsPrimitive();
      this.main.attachPrimitive(rt.bands);
    } else if (def.fills && def.fills.length > 0) {
      rt.fill = new FillPrimitive();
      anchor.attachPrimitive(rt.fill);
    }
    if (def.type === 'PIVOTS') {
      rt.pivots = new PivotsPrimitive();
      this.main.attachPrimitive(rt.pivots);
    }
    if (plots.some((pl) => pl.kind === 'shape')) {
      rt.shapes = new ShapesPrimitive();
      this.main.attachPrimitive(rt.shapes);
    }
    this.runtimes.set(inst.id, rt);
    this.syncSecondAxis();
    this.styleRuntime(rt);
    this.computeRuntime(rt, true);
    return rt;
  }

  /** Colours, widths, levels and visibility of an existing runtime. */
  protected styleRuntime(rt: Runtime): void {
    for (const plot of rt.plots) rt.series.get(plot.id)?.applyOptions(this.plotOptions(rt, plot) as never);
    const host = rt.host;
    if (host) {
      rt.priceLines.forEach((l) => host.removePriceLine(l));
      rt.priceLines = [];
      if (rt.inst.visible) {
        for (const levelDef of rt.def.levels ?? []) {
          const level = resolveLevel(levelDef, rt.inst.styles?.[levelDef.id]);
          if (!level.visible) continue;
          rt.priceLines.push(
            host.createPriceLine({
              price: level.value, color: level.color, lineWidth: Math.max(1, Math.min(4, level.width)) as 1,
              lineStyle: lwcStyle(level.lineStyle), axisLabelVisible: false, title: '',
            })
          );
        }
      }
    }
  }

  protected removeRuntime(rt: Runtime): void {
    const anchor = rt.host ?? this.main;
    try {
      if (rt.fill) anchor.detachPrimitive(rt.fill);
      if (rt.pivots) this.main.detachPrimitive(rt.pivots);
      if (rt.shapes) this.main.detachPrimitive(rt.shapes);
      if (rt.bands) this.main.detachPrimitive(rt.bands);
      if (rt.labels && rt.host) rt.host.detachPrimitive(rt.labels);
      rt.series.forEach((s) => this.chart.removeSeries(s));
    } catch {
      /* the chart is being torn down */
    }
    this.runtimes.delete(rt.inst.id);
    this.syncSecondAxis();
  }

  // --- Compare / Add symbol, US recessions: data from outside the chart's own bars ---

  /** Bars of the compared symbols on the chart's interval, by symbol id, with the decimals their prices print in. */
  protected external = new Map<string, { bars: KLineBar[]; precision: number }>();
  protected recessions: RecessionPeriod[] | undefined;

  /** The axis on the other side of the pane is shown while a compared symbol sits on it ("New price scale"). */
  protected syncSecondAxis(): void {
    const other = this.otherSide;
    let used = false;
    for (const rt of this.runtimes.values()) if (rt.scaleId === other) used = true;
    if (used === this.secondAxis) return;
    this.secondAxis = used;
    try {
      this.chart.applyOptions(other === 'left' ? { leftPriceScale: { visible: used } } : { rightPriceScale: { visible: used } });
    } catch {
      /* the chart is being torn down */
    }
    this.queuePaint();
  }

  /** A compared symbol's bars (oldest first), or null when it is gone. */
  setExternalBars(symbol: string, bars: KLineBar[] | null, precision = 2): void {
    if (bars) this.external.set(symbol, { bars: bars.slice(), precision });
    else if (!this.external.delete(symbol)) return;
    this.recomputeExternal(symbol, true);
  }

  /** The live bar of a compared symbol. */
  updateExternalLast(symbol: string, bar: KLineBar): void {
    const entry = this.external.get(symbol);
    if (!entry) return;
    const last = entry.bars[entry.bars.length - 1];
    if (!last || bar.timestamp > last.timestamp) entry.bars.push(bar);
    else if (bar.timestamp === last.timestamp) entry.bars[entry.bars.length - 1] = bar;
    else return;
    this.recomputeExternal(symbol, false);
  }

  /** A compared symbol's bars as the chart holds them (for the checks). */
  externalBars(symbol: string): KLineBar[] {
    return this.external.get(symbol)?.bars ?? [];
  }

  /** The values of one plot of an indicator, a number or null per bar (for the checks). */
  plotValues(id: string, plot: string): Array<number | null> {
    return (this.runtimes.get(id)?.computed?.plots[plot] ?? []).map((v) => (Number.isFinite(v) ? v : null));
  }

  /** Where an indicator's series sit: its price scale, the scale's mode and the pane (for the checks). */
  runtimeScale(id: string): { scale: string; mode: number; pane: number; color: string | null } | null {
    const rt = this.runtimes.get(id);
    if (!rt || !rt.host) return null;
    try {
      return { scale: rt.scaleId, mode: rt.host.priceScale().options().mode, pane: rt.host.getPane().paneIndex(), color: rt.plots[0]?.color ?? null };
    } catch {
      return null;
    }
  }

  protected recomputeExternal(symbol: string, full: boolean): void {
    if (this.disposed) return;
    let any = false;
    for (const rt of this.runtimes.values()) {
      if (!rt.def.compare || rt.inst.inputs?.symbol !== symbol) continue;
      // The decimals come with the bars.
      if (full) this.styleRuntime(rt);
      this.computeRuntime(rt, full);
      any = true;
    }
    if (!any) return;
    this.refreshLabels();
    this.queuePaint();
  }

  // --- liquidation heatmap ---------------------------------------------------------

  protected heatField: LiqField | null = null;
  protected heatShown = false;
  protected heatClusters: LiqCluster[] = [];
  protected heatBuilder: (() => void) | null = null;
  protected heatBuiltAt = 0;
  protected heatTimer = 0;
  protected heatNote: HeatmapInfo | null = null;

  /**
   * The liquidation heatmap's field over the bars as they are now (null: none). "bands": the open levels as bands from
   * where they formed, a profile on the right edge and the largest cluster of each side labelled; "heatmap":
   * Coinglass's whole field under the bars with the `levels` largest clusters as lines right of the last bar.
   */
  setHeatmap(field: LiqField | null, opts: { visible: boolean; opacity: number; levels: number; style?: 'bands' | 'heatmap' }): void {
    const style = opts.style ?? 'bands';
    const shown = field && style === 'bands' ? liqBandField(field) : field;
    this.heatField = shown;
    this.heatShown = !!shown && opts.visible;
    // The levels worth a line: the largest clusters within 15 % of the last price, half of them under it (longs) and
    // half over it (shorts); with bands, the largest of each side in view (the drawing picks it from a few per side).
    const count = style === 'bands' ? 16 : opts.levels;
    this.heatClusters = [];
    if (shown && count > 0) {
      const near = liqClusters(shown, 80, 2, { price: shown.closes[shown.cols - 1], share: 0.15 });
      const longs = Math.ceil(count / 2);
      this.heatClusters = [...near.filter((c) => c.side === 'long').slice(0, longs), ...near.filter((c) => c.side === 'short').slice(0, count - longs)].sort((a, b) => b.usd - a.usd);
    }
    this.heatBuiltAt = performance.now();
    if (this.disposed) return;
    const label = (c: LiqCluster) => (style === 'bands' ? `${c.side === 'long' ? 'Longs' : 'Shorts'} ${formatUsdCompact(c.usd)}` : formatUsdCompact(c.usd));
    this.heat.set(shown, {
      visible: opts.visible,
      opacity: opts.opacity,
      lastBar: this.bars.length - 1,
      style,
      levels: shown ? this.heatClusters.map((c) => ({ price: c.price, text: label(c), level: liqLevel(c.usd, shown.max), side: c.side })) : [],
    });
    this.queuePaint();
  }

  /**
   * Who builds the field: called at once when bars were added or replaced (a column belongs to a bar by its index),
   * and a few seconds apart while the last bar ticks.
   */
  setHeatBuilder(build: (() => void) | null): void {
    this.heatBuilder = build;
    window.clearTimeout(this.heatTimer);
    this.heatTimer = 0;
  }

  protected rebuildHeat(now: boolean): void {
    if (!this.heatBuilder) return;
    if (now) {
      window.clearTimeout(this.heatTimer);
      this.heatTimer = 0;
      this.heatBuilder();
      return;
    }
    if (this.heatTimer) return;
    this.heatTimer = window.setTimeout(() => {
      this.heatTimer = 0;
      if (!this.disposed) this.heatBuilder?.();
    }, Math.max(0, 3000 - (performance.now() - this.heatBuiltAt)));
  }

  /** What the legend says of the heatmap: where its open interest comes from, how much of it there is, or why there is none. */
  setHeatmapInfo(info: HeatmapInfo | null): void {
    this.heatNote = info;
  }

  heatmapInfo(): HeatmapInfo | null {
    return this.heatNote;
  }

  /** The heat at a bar and a price, with a reach of two pixels. */
  heatAt(index: number, price: number): LiqValue | null {
    const field = this.heatField;
    if (!field || !this.heatShown) return null;
    const y = this.main.priceToCoordinate(price);
    const beside = y === null ? null : this.main.coordinateToPrice(y + 2);
    return liqValueAt(field, index, price, beside === null ? 0 : Math.abs(beside - price));
  }

  /** A bar's whole column of the field, bucket by bucket from the lowest (for checking the model against another calculation). */
  heatColumn(index: number): { priceMin: number; step: number; values: number[] } | null {
    const field = this.heatField;
    const c = index - (field?.start ?? 0);
    if (!field || c < 0 || c >= field.cols) return null;
    return { priceMin: field.priceMin, step: field.step, values: Array.from(field.heat.subarray(c * field.rows, (c + 1) * field.rows)) };
  }

  /** The top of the colour scale in USD, while the heatmap is drawn. */
  heatmapMax(): number | null {
    return this.heatField && this.heatShown && this.heatField.max > 0 ? this.heatField.max : null;
  }

  /** The colour of a size on the heatmap's scale. */
  heatColor(usd: number): string {
    const [r, g, b] = liqColor(Math.max(0.35, liqLevel(usd, this.heatField?.max ?? 0)));
    return `rgb(${r}, ${g}, ${b})`;
  }

  /** The US recession periods (FRED USRECD) for the "US recessions" indicator. */
  setRecessions(periods: RecessionPeriod[]): void {
    this.recessions = periods;
    if (this.disposed) return;
    for (const rt of this.runtimes.values()) if (rt.bands) this.computeRuntime(rt, true);
    this.queuePaint();
  }

  /** The shaded bar runs of the "US recessions" indicator (for the checks). */
  bandRuns(id: string): Array<{ from: number; to: number; x0: number | null; x1: number | null }> {
    return this.runtimes.get(id)?.bands?.runs() ?? [];
  }

  /**
   * A value of a series on the main price scale as that scale prints it in percent or indexed mode: against the
   * series' own first value in view (Lightweight Charts' base, and TradingView's "from the first visible bar").
   */
  protected relativeText(values: number[], v: number): string | null {
    if (this.scaleMode !== 'percent' && this.scaleMode !== 'indexed') return null;
    const range = this.visibleIndexRange();
    if (!range) return null;
    let base: number | undefined;
    for (let i = range.from; i <= range.to && i < values.length; i++) {
      if (Number.isFinite(values[i])) {
        base = values[i];
        break;
      }
    }
    if (!base) return null;
    return this.scaleMode === 'percent'
      ? `${v >= base ? '+' : '\u2212'}${Math.abs(((v - base) / base) * 100).toFixed(2)}%`
      : ((v / base) * 100).toFixed(2);
  }

  // --- what the indicators compute ---------------------------------------------

  /** The sub-pane indicators in pane order (the order of the instance list). */
  protected subRuntimes(): Runtime[] {
    return this.instances.map((i) => this.runtimes.get(i.id)).filter((rt): rt is Runtime => !!rt && rt.def.pane === 'sub' && !!rt.host);
  }

  protected computeAll(full: boolean, live = false): void {
    for (const rt of this.runtimes.values()) this.computeRuntime(rt, full, live);
    this.refreshLabels();
  }

  protected computeRuntime(rt: Runtime, full: boolean, live = false): void {
    const { def, inst } = rt;
    const inputs = instanceInputs(def, inst);
    let computed: Computed;
    let from: number | undefined;
    try {
      if (!live) rt.stream = incrementalStudy(def.type, inputs, this.bars);
      else if (rt.stream) from = rt.stream.update(this.bars);
      computed = rt.stream?.result ?? (def.compute
        ? def.compute(this.bars, inputs, { interval: this.interval, external: (symbol) => this.external.get(symbol)?.bars, recessions: this.recessions })
        : { plots: {} });
    } catch (err) {
      rt.stream = undefined;
      console.warn(`${def.name} could not be calculated`, err);
      computed = { plots: {} };
    }
    rt.computed = computed;
    const n = this.bars.length;
    const shifted = !!def.extend || (typeof inputs.offset === 'number' && inputs.offset !== 0);
    for (const plot of rt.plots) {
      const series = rt.series.get(plot.id);
      if (!series) continue;
      const values = computed.plots[plot.id] ?? [];
      const palette = computed.palette?.[plot.id];
      const item = (i: number): Record<string, unknown> => {
        const v = values[i];
        if (!Number.isFinite(v)) return { time: this.timeAt(i) };
        const point: Record<string, unknown> = { time: this.timeAt(i), value: v };
        if (palette && plot.visible && inst.visible) point.color = plot.colors[palette[i]] ?? plot.color;
        return point;
      };
      // Reading series.data() materializes the full history. A stream already knows its dirty suffix.
      if (!shifted && n > 0 && (from !== undefined || (!full && series.data().length === n))) {
        try {
          for (let i = from ?? n - 1; i < n; i++) series.update(item(i) as never);
          continue;
        } catch {
          /* fall through to a full reload */
        }
      }
      const count = Math.max(n, values.length);
      const data = new Array(count);
      for (let i = 0; i < count; i++) data[i] = item(i);
      series.setData(data as never);
    }
    if (rt.fill) {
      const levelValue = (id: string): number | undefined => {
        const levelDef = def.levels?.find((l) => l.id === id);
        return levelDef ? resolveLevel(levelDef, inst.styles?.[id]).value : undefined;
      };
      rt.fill.setFills(
        (def.fills ?? []).map((f) => {
          const fill = resolveFill(f, inst.styles?.[f.id]);
          return {
            a: computed.plots[f.a] ?? levelValue(f.a) ?? [],
            b: computed.plots[f.b] ?? levelValue(f.b) ?? [],
            color: fill.color,
            color2: fill.color2,
            visible: fill.visible && inst.visible,
          };
        })
      );
    }
    if (rt.shapes) {
      rt.shapes.set(
        rt.plots
          .filter((pl) => pl.kind === 'shape' && pl.visible)
          .map((pl) => ({
            values: computed.plots[pl.id] ?? [],
            color: pl.color,
            shape: pl.shape ?? 'triangleup',
            location: pl.location ?? 'abovebar',
            size: pl.size ?? 'small',
          })),
        inst.visible,
        this.settings.scales.invert === true
      );
    }
    if (rt.bands && def.fills?.[0]) {
      const band = resolveFill(def.fills[0], inst.styles?.[def.fills[0].id]);
      rt.bands.set(computed.plots.band ?? [], band.color, band.visible && inst.visible);
    }
    if (rt.pivots) {
      const plot = rt.plots[0];
      rt.pivots.set(computed.segments ?? [], {
        color: plot?.color ?? '#FF6D00',
        width: plot?.width ?? 1,
        labels: inputs.labels !== false,
        prices: inputs.prices !== false,
        visible: inst.visible && (plot?.visible ?? true),
        format: (v) => this.fmtValue(v),
      });
    }
  }

  /** Values of an indicator at a bar, in its plot colours (legend). */
  values(id: string, index: number): LegendValue[] {
    const rt = this.runtimes.get(id);
    if (!rt || !rt.computed || !rt.inst.visible) return [];
    if (rt.def.scale === 'volume' && !this.hasVolume) return [];
    const format = this.formatter(rt.def, rt.inst);
    const out: LegendValue[] = [];
    for (const plot of rt.plots) {
      if (!plot.visible || plot.kind === 'shape') continue;
      const v = rt.computed.plots[plot.id]?.[index];
      if (!Number.isFinite(v)) continue;
      const palette = rt.computed.palette?.[plot.id];
      const color = opaque(palette ? plot.colors[palette[index]] ?? plot.color : plot.color);
      out.push({ key: plot.id, text: format(v as number), color });
      // A compared symbol on the percent scale: its change from the first bar in view after its price.
      if (rt.def.compare && rt.def.pane === 'main' && rt.scaleId === this.side) {
        const rel = this.relativeText(rt.computed.plots[plot.id] ?? [], v as number);
        if (rel) out.push({ key: `${plot.id}:rel`, text: rel, color });
      }
    }
    return out;
  }

  hasRuntime(id: string): boolean {
    return this.runtimes.has(id);
  }
}
