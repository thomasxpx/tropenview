import type { MouseEventParams, Time, UTCTimestamp } from 'lightweight-charts';
import type { KLineBar } from '../services/binance';
import type { ChartSettings } from '../lib/chartSettings';
import { DataSource } from '../lib/indicators';
import { intervalMs } from '../lib/intervals';
import { heikinAshi, updateHeikin } from '../lib/ta';
import { contrast, opaque } from '../lib/color';
import { formatCountdown } from '../lib/format';
import type { ChartType, IndicatorInstance, PriceScaleMode } from '../types';
import { AxisLabel, AxisLabelsPrimitive } from './primitives';
import type { ExtraHoursSession } from '../shared/prepost';
import type { LiqValue } from '../shared/liqmap';
import type { EngineCallbacks, Runtime } from './engine/types';
import { EnginePanes } from './engine/panes';

/**
 * The chart itself: a TradingView Lightweight Charts v5 instance styled from
 * the chart settings, the main series in the selected chart type, and one set
 * of series / primitives per indicator. React talks to it through plain
 * methods and three callbacks; it holds no React state.
 *
 * The class is built in layers, one file per topic in src/chart/engine/, each extending the one before:
 * core (options, formats, geometry) → view (scrolling, keys, wheel) → mainSeries → indicators → panes. This file
 * is the last layer: what ties them together (settings, data, the crosshair, the labels on the price scales).
 * A layer uses everything below it; what it needs from above is an abstract method it declares.
 */
export class ChartEngine extends EnginePanes {
  private countdownTimer = 0;
  private recomputeTimer = 0;
  private hoverIndex: number | null = null;
  private showCountdown = true;
  private crosshairLines = true;

  constructor(el: HTMLElement, opts: { settings: ChartSettings; chartType: ChartType; scale: PriceScaleMode; interval: string }, cb: EngineCallbacks) {
    super(el, opts, cb);
    this.createMain();

    this.chart.subscribeCrosshairMove((param) => this.handleCrosshair(param));
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => this.handleRange());
    this.countdownTimer = window.setInterval(() => this.refreshLabels(), 1000);
    el.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    // The library moves stretch between the two panes of a dragged separator; the result is read when the drag ends.
    window.addEventListener('pointerup', this.onPointerRelease, true);
    window.addEventListener('touchend', this.onPointerRelease, true);
  }

  private externalTime: number | null = null;
  /** Magnet for the crosshair's price (set by the drawing controller): the price to show instead, or null. */
  crosshairAligner: ((index: number, price: number, y: number) => number | null) | null = null;
  private aligning = false;
  private lastPointer: { index: number; x: number; y: number } | null = null;

  /** Apply the magnet again at the last pointer position (a modifier key changed without a move). */
  realignCrosshair(): void {
    const last = this.lastPointer;
    if (!last || this.bars.length === 0) return;
    const raw = this.main.coordinateToPrice(last.y);
    if (raw === null || !this.lastParam) return;
    try {
      // Back to the pointer first: with the magnet released the line returns there.
      this.aligning = true;
      this.chart.setCrosshairPosition(raw, this.times[last.index], this.main);
    } catch {
      /* no data yet */
    } finally {
      this.aligning = false;
    }
    this.handleCrosshair({ ...this.lastParam, point: { x: last.x, y: last.y } } as MouseEventParams<Time>);
  }
  /**
   * The crosshair under a pointer the drawing controller holds (a point or a drawing being dragged): the chart gets no
   * moves of its own then, and TradingView keeps the crosshair, magnet included, on the point being moved.
   */
  followPointer(x: number, y: number): void {
    const n = this.bars.length;
    if (n === 0) return;
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const raw = this.main.coordinateToPrice(y);
    if (logical === null || raw === null) return;
    const index = Math.max(0, Math.min(n - 1, Math.round(logical)));
    const snapped = this.crosshairAligner ? this.crosshairAligner(index, raw, y) : null;
    const price = snapped ?? raw;
    try {
      this.aligning = true;
      this.chart.setCrosshairPosition(price, this.times[index], this.main);
    } catch {
      /* no data yet */
    } finally {
      this.aligning = false;
    }
    this.lastPointer = { index, x, y };
    this.crosshairPrice = price;
  }

  private lastParam: MouseEventParams<Time> | null = null;
  /** Price the crosshair's horizontal line shows on the price pane (null when it is elsewhere); read by the UI check. */
  private crosshairPrice: number | null = null;
  crosshairState(): { price: number | null; index: number | null } {
    return { price: this.crosshairPrice, index: this.lastPointer?.index ?? null };
  }

  /** Bar time (ms) of the crosshair shown for another chart of the grid; null when there is none (read by the UI check). */
  externalCrosshairTime(): number | null {
    return this.externalTime;
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.moveRaf);
    this.el.removeEventListener('wheel', this.onWheel, true);
    window.removeEventListener('pointerup', this.onPointerRelease, true);
    window.removeEventListener('touchend', this.onPointerRelease, true);
    this.paneObserver?.disconnect();
    window.clearInterval(this.countdownTimer);
    window.clearTimeout(this.recomputeTimer);
    window.clearTimeout(this.heatTimer);
    this.heatBuilder = null;
    this.runtimes.clear();
    this.chart.remove();
  }

  // --- settings ----------------------------------------------------------------

  setSettings(next: ChartSettings): void {
    const prev = this.settings;
    this.settings = next;
    this.axisMinWidth = 0;
    this.chart.applyOptions(this.chartOptions());
    this.syncWatermark();
    const structural =
      prev.scales.placement !== next.scales.placement ||
      prev.symbol.timezone !== next.symbol.timezone ||
      prev.symbol.precision !== next.symbol.precision;
    if (structural) {
      this.rebuild();
      return;
    }
    this.styleMain();
    this.setMainData();
    this.syncIndicators(true);
    this.applyScaleMode();
    this.syncWatermark();
    this.syncHighLow();
    this.syncPrePost();
    this.syncSessionBands();
    this.refreshLabels();
  }

  setChartType(type: ChartType): void {
    if (type === this.chartType) return;
    this.chartType = type;
    this.recreateMain();
  }

  setScaleMode(mode: PriceScaleMode): void {
    this.scaleMode = mode;
    this.applyScaleMode();
    this.refreshLabels();
  }

  setInterval(interval: string): void {
    this.interval = interval;
    this.chart.applyOptions({ timeScale: { secondsVisible: intervalMs(interval) < 60_000 } });
    this.syncWatermark();
  }

  /** Bar replay: no countdown on the last bar, and the watermark of the "Replay mode" setting. */
  setReplayMode(active: boolean): void {
    this.replayMode = active;
    this.showCountdown = !active;
    this.syncWatermark();
    this.syncPrePost();
    this.refreshLabels();
  }

  /** What the canvas-only parts show right now (read by the UI check). */
  canvasState() {
    return { watermark: this.watermarkText, highLow: this.highLow, highLowLines: this.highLowLines.length, prePost: this.prePostState(), sessionBands: this.sessionBands.runs() };
  }

  /** Decimals of the instrument (the Symbol tab's Precision overrides it). */
  setPrecision(precision: number): void {
    if (precision === this.precision) return;
    this.precision = precision;
    this.main.applyOptions({ priceFormat: this.priceFormat() });
    this.syncIndicators(true);
    this.refreshLabels();
  }

  private recreateMain(): void {
    this.replaceMain();
    this.view = this.chartType === 'heikin' ? heikinAshi(this.bars) : this.bars;
    this.setMainData();
    // Keep the price series above the volume bars and behind nothing else.
    this.syncIndicators(true);
    // A visual order the user chose comes back on the new series.
    this.applyMainOrder();
    this.syncHighLow();
    this.syncPrePost();
    this.refreshLabels();
  }

  /** Everything again from the current state (time zone, scale side or precision changed). */
  private rebuild(): void {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    for (const rt of [...this.runtimes.values()]) this.removeRuntime(rt);
    this.replaceMain();
    this.buildTimes();
    this.setMainData();
    this.syncIndicators(true);
    if (range) this.chart.timeScale().setVisibleLogicalRange(range);
    this.syncHighLow();
    this.syncPrePost();
    this.refreshLabels();
  }

  // --- data --------------------------------------------------------------------

  /**
   * The price of the extended session that runs now, when this symbol and interval may show it (TradingView's
   * `prePostMarket` source: days, weeks and months, and intraday bars of the regular session); null takes the
   * label and the line away.
   */
  setPrePost(next: { session: ExtraHoursSession; price: number } | null): void {
    if ((next?.session ?? null) === (this.prePost?.session ?? null) && (next?.price ?? null) === (this.prePost?.price ?? null)) return;
    this.prePost = next;
    this.syncPrePost();
    this.refreshLabels();
  }

  /** Replace all bars. `keepView` keeps the visible range (older history was added on the left). */
  setBars(bars: KLineBar[], keepView = false): void {
    const ts = this.chart.timeScale();
    const before = keepView ? ts.getVisibleLogicalRange() : null;
    const added = keepView ? bars.length - this.bars.length : 0;
    this.bars = bars.slice();
    // An index or a yield has no volume at all: the Volume indicator then shows neither a value nor a label.
    this.hasVolume = bars.length === 0 || bars.some((b) => b.volume > 0);
    this.view = this.chartType === 'heikin' ? heikinAshi(this.bars) : this.bars;
    this.buildTimes();
    this.setMainData();
    this.computeAll(true);
    this.rebuildHeat(true);
    if (before && added > 0) {
      ts.setVisibleLogicalRange({ from: before.from + added, to: before.to + added });
      // Older bars arrived while the chart was on its animated way to the last bar: it ends there.
      if (performance.now() < this.realtimeUntil) ts.scrollToPosition(this.settings.canvas.marginRight, false);
    }
    this.syncHighLow();
    this.refreshLabels();
  }

  /** Live update: replaces the last bar or appends a new one. */
  updateLast(bar: KLineBar): void {
    const n = this.bars.length;
    if (n === 0) {
      this.setBars([bar]);
      return;
    }
    const last = this.bars[n - 1];
    if (bar.timestamp < last.timestamp) return;
    if (bar.volume > 0) this.hasVolume = true;
    const appended = bar.timestamp > last.timestamp;
    if (appended) this.bars.push(bar);
    else this.bars[n - 1] = bar;
    if (this.chartType === 'heikin') updateHeikin(this.view, bar, this.bars.length - 1);
    else this.view = this.bars;
    if (appended) {
      const t = Math.max(this.toTime(bar.timestamp), (this.times[this.times.length - 1] ?? 0) + 1);
      this.times.push(t as UTCTimestamp);
    }
    const i = this.bars.length - 1;
    try {
      this.main.update(this.mainItem(i) as never);
    } catch {
      this.setMainData();
    }
    this.refreshLabels();
    // Indicators follow at most four times a second.
    if (appended) {
      window.clearTimeout(this.recomputeTimer);
      this.recomputeTimer = 0;
      this.computeAll(true, true);
    } else if (!this.recomputeTimer) {
      this.recomputeTimer = window.setTimeout(() => {
        this.recomputeTimer = 0;
        if (!this.disposed) this.computeAll(false, true);
      }, 250);
    }
    this.rebuildHeat(appended);
  }

  // --- indicators ------------------------------------------------------------

  setIndicators(instances: IndicatorInstance[], source: DataSource): void {
    // A maximized or collapsed pane is put back when indicators come or go: the saved heights belong to the old panes.
    if (instances.length !== this.instances.length || instances.some((inst, i) => inst.id !== this.instances[i].id)) this.restorePanes();
    this.instances = instances;
    this.source = source;
    // A pane's pin comes with its instance.
    this.pinnedShares.clear();
    for (const inst of instances) if (inst.paneShare !== undefined) this.pinnedShares.set(inst.id, inst.paneShare);
    this.syncIndicators(false);
  }

  /** "Hide" / "Show" of the main series (its legend menu and the eye beside its title). */
  setMainVisible(visible: boolean): void {
    if (this.mainHidden === !visible) return;
    this.mainHidden = !visible;
    this.styleMain();
    this.main.applyOptions({ pointMarkersVisible: visible && this.chartType === 'lineMarkers' } as never);
    this.setMainData();
    this.syncPrePost();
    this.refreshLabels();
    this.queuePaint();
  }

  /** The heat under the crosshair (null: none there, or the pointer is not on the price pane). */
  heatHover(): LiqValue | null {
    if (this.hoverIndex === null || this.crosshairPrice === null) return null;
    return this.heatAt(this.hoverIndex, this.crosshairPrice);
  }

  /** The heatmap as it stands, for the checks. */
  heatmapState(): Record<string, unknown> | null {
    const field = this.heatField;
    if (!field) return this.heatNote ? { info: this.heatNote, shown: false } : null;
    let cells = 0;
    for (let i = 0; i < field.heat.length; i++) if (field.heat[i] > 0) cells++;
    return {
      info: this.heatNote,
      shown: this.heatShown,
      start: field.start,
      cols: field.cols,
      rows: field.rows,
      step: field.step,
      priceMin: field.priceMin,
      max: field.max,
      cells,
      totals: field.totals,
      clusters: this.heatClusters,
      painted: this.heat.painted(),
      hover: this.heatHover(),
      background: this.paneBackground(),
    };
  }

  // --- axis labels -----------------------------------------------------------

  private lastPriceLabel(): AxisLabel[] {
    if (this.mainHidden) return [];
    const mode = this.settings.scales.symbolLabel;
    const n = this.view.length;
    if (n === 0 || (mode !== 'valueLine' && mode !== 'value')) return [];
    const bar = this.view[n - 1];
    const s = this.settings.symbol;
    const candleLike = ['candles', 'hollow', 'bars', 'heikin', 'columns'].includes(this.chartType);
    let background = s.lineColor;
    if (candleLike) background = this.rising(n - 1) ? s.upColor : s.downColor;
    else if (this.chartType === 'highLow') background = '#2962FF';
    else if (this.chartType === 'baseline') background = s.baselineTopLine;
    let text = this.fmtValue(bar.close);
    if (this.scaleMode === 'percent' || this.scaleMode === 'indexed') {
      const range = this.visibleIndexRange();
      const base = range ? this.view[range.from]?.close : undefined;
      if (base) {
        text = this.scaleMode === 'percent'
          ? `${bar.close >= base ? '+' : '\u2212'}${Math.abs(((bar.close - base) / base) * 100).toFixed(2)}%`
          : ((bar.close / base) * 100).toFixed(2);
      }
    }
    const lines = [text];
    if (this.settings.scales.symbolValueMode === 'pricePercent' && (this.scaleMode === 'normal' || this.scaleMode === 'log')) {
      const range = this.visibleIndexRange();
      const base = range ? this.view[range.from]?.close : undefined;
      if (base) lines.push(`${bar.close >= base ? '+' : '\u2212'}${Math.abs(((bar.close - base) / base) * 100).toFixed(2)}%`);
    }
    if (this.showCountdown && this.settings.scales.countdown) {
      const raw = this.bars[n - 1];
      const closeAt = typeof raw.closeTime === 'number' && raw.closeTime > raw.timestamp ? raw.closeTime + 1 : raw.timestamp + intervalMs(this.interval);
      const remaining = closeAt - Date.now();
      // A feed that is behind should not show a stale timer.
      if (remaining > -3000) lines.push(formatCountdown(remaining));
    }
    return [{ series: this.main, value: bar.close, lines, background: opaque(background), color: contrast(background), fixed: true }];
  }

  private runtimeLabels(rt: Runtime): AxisLabel[] {
    if (!rt.inst.visible || rt.inst.labels === false || this.settings.scales.indLabel !== 'value' || !rt.computed) return [];
    // A symbol on a scale of its own in the main pane: the second axis has the library's label, a third scale has no axis.
    if (rt.def.compare === 'scale') return [];
    if (rt.def.scale === 'volume' && !this.hasVolume) return [];
    const relative = !!rt.def.compare && rt.scaleId === this.side && rt.def.pane === 'main';
    const format = this.formatter(rt.def, rt.inst);
    const n = this.bars.length;
    const out: AxisLabel[] = [];
    for (const plot of rt.plots) {
      if (!plot.visible) continue;
      const series = rt.series.get(plot.id);
      const v = rt.computed.plots[plot.id]?.[n - 1];
      if (!series || !Number.isFinite(v)) continue;
      const palette = rt.computed.palette?.[plot.id];
      const color = opaque(palette ? plot.colors[palette[n - 1]] ?? plot.color : plot.color);
      // On the percent scale a compared symbol's label reads in percent, as the main symbol's does.
      const text = (relative ? this.relativeText(rt.computed.plots[plot.id] ?? [], v as number) : null) ?? format(v as number);
      out.push({ series, value: v as number, lines: [text], background: color, color: contrast(color) });
    }
    return out;
  }

  /** Rebuilds the price-axis labels (last price, countdown, indicator values). */
  refreshLabels(): void {
    if (this.disposed) return;
    const opts = { fontSize: this.settings.canvas.fontSize, avoidOverlap: this.settings.scales.noOverlap, side: this.side };
    const mainList = [...this.lastPriceLabel(), ...this.prePostLabels(), ...this.highLowLabels()];
    for (const rt of this.runtimes.values()) {
      const labels = this.runtimeLabels(rt);
      if (rt.labels) rt.labels.setLabels(labels, opts);
      else mainList.push(...labels);
    }
    this.mainLabels.setLabels(mainList, opts);
    // Bold round levels on the price scale: regular and log prices on a plain background only.
    const c = this.settings.canvas;
    const plain = c.backgroundType === 'solid' && (this.scaleMode === 'normal');
    this.mainLabels.setMajorTicks(
      plain
        ? {
            series: this.main,
            base: 10 ** this.pricePrecision,
            format: (v: number) => this.fmtValue(v),
            background: c.background,
            color: c.textColor,
          }
        : null
    );
  }

  // --- events ------------------------------------------------------------------

  private labelsOfPane(index: number): AxisLabelsPrimitive | null {
    if (index === 0) return this.mainLabels;
    for (const rt of this.runtimes.values()) {
      try {
        if (rt.labels && rt.host && rt.host.getPane().paneIndex() === index) return rt.labels;
      } catch {
        /* pane is gone */
      }
    }
    return null;
  }

  private handleCrosshair(param: MouseEventParams<Time>): void {
    if (this.aligning) return;
    const n = this.bars.length;
    let index: number | null = null;
    if (param.point && typeof param.logical === 'number' && n > 0) {
      index = Math.max(0, Math.min(n - 1, Math.round(param.logical)));
    }
    // Magnet: the horizontal line and the price label go to the OHLC value a drawing point would take
    // (TradingView aligns the crosshair itself, chunk 81242 `zh.align`).
    if (param.sourceEvent && param.point && index !== null && param.paneIndex === 0) {
      this.lastPointer = { index, x: param.point.x, y: param.point.y };
      this.lastParam = param;
      const raw = this.main.coordinateToPrice(param.point.y);
      const snapped = raw !== null && this.crosshairAligner ? this.crosshairAligner(index, raw, param.point.y) : null;
      if (snapped !== null) {
        const y = this.main.priceToCoordinate(snapped);
        try {
          this.aligning = true;
          this.chart.setCrosshairPosition(snapped, this.times[index], this.main);
        } catch {
          /* no data yet */
        } finally {
          this.aligning = false;
        }
        if (y !== null) param = { ...param, point: { x: param.point.x, y } };
      }
      this.crosshairPrice = snapped ?? raw;
    } else if (param.sourceEvent && !param.point) {
      this.lastPointer = null;
      this.crosshairPrice = null;
    } else if (param.sourceEvent && param.paneIndex !== 0) {
      this.crosshairPrice = null;
    }
    // Price label of the pane under the pointer.
    const active = param.point && typeof param.paneIndex === 'number' ? this.labelsOfPane(param.paneIndex) : null;
    const all = [this.mainLabels, ...[...this.runtimes.values()].map((rt) => rt.labels)];
    for (const labels of all) {
      if (!labels) continue;
      if (labels === active && param.point && this.crosshairLines) {
        let text = '';
        if (labels === this.mainLabels) {
          const price = this.main.coordinateToPrice(param.point.y);
          if (price !== null) text = this.formatScaleValue(price);
        } else {
          const rt = [...this.runtimes.values()].find((r) => r.labels === labels);
          const price = rt?.host?.coordinateToPrice(param.point.y);
          if (rt && price !== null && price !== undefined) text = this.formatter(rt.def, rt.inst)(price);
        }
        labels.crosshair.y = param.point.y;
        labels.crosshair.text = text;
        labels.crosshair.plus = labels === this.mainLabels && this.settings.scales.plusButton;
      } else {
        labels.crosshair.y = null;
      }
    }
    if (index !== this.hoverIndex) {
      this.hoverIndex = index;
      this.cb.onHover?.(index);
    }
    if (this.cb.onCrosshair) {
      if (param.point && index !== null && param.sourceEvent) {
        const price = param.paneIndex === 0 ? this.main.coordinateToPrice(param.point.y) : null;
        this.cb.onCrosshair(this.bars[index].timestamp, price);
      } else if (!param.point) {
        this.cb.onCrosshair(null, null);
      }
    }
  }

  /** A price as the scale prints it: percent / indexed in those modes. */
  private formatScaleValue(price: number): string {
    if (this.scaleMode === 'percent' || this.scaleMode === 'indexed') {
      const range = this.visibleIndexRange();
      const base = range ? this.view[range.from]?.close : undefined;
      if (base) {
        return this.scaleMode === 'percent'
          ? `${price >= base ? '' : '\u2212'}${Math.abs(((price - base) / base) * 100).toFixed(2)}%`
          : ((price / base) * 100).toFixed(2);
      }
    }
    return this.fmtValue(price);
  }

  /** Show the crosshair of another chart of the grid at the same time (and price, when given). */
  setExternalCrosshair(time: number | null, price: number | null): void {
    if (time === null || this.bars.length === 0) {
      this.externalTime = null;
      this.chart.clearCrosshairPosition();
      return;
    }
    const index = Math.max(0, Math.min(this.bars.length - 1, Math.round(this.timeToIndex(time))));
    this.externalTime = this.bars[index].timestamp;
    const p = price ?? this.view[index].close;
    try {
      this.chart.setCrosshairPosition(p, this.times[index], this.main);
    } catch {
      /* no data yet */
    }
  }

  private handleRange(): void {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.bars.length;
    if (range && n > 0) {
      this.cb.onRange?.({ atRealtime: range.to >= n - 1.5, nearStart: range.from < 40 });
      if (performance.now() >= this.muteViewUntil) this.cb.onViewTime?.(this.indexToTimeExact(range.to));
    }
    this.updateBaseline();
    const before = this.highLow;
    this.syncHighLow();
    const moved = before?.high !== this.highLow?.high || before?.low !== this.highLow?.low;
    if (moved || this.scaleMode === 'percent' || this.scaleMode === 'indexed' || this.settings.scales.symbolValueMode === 'pricePercent') this.refreshLabels();
    this.queuePaint();
  }

  /** Crosshair lines (hidden by the dot and arrow cursors). */
  setCrosshairLines(on: boolean): void {
    this.crosshairLines = on;
    this.chart.applyOptions({ crosshair: { vertLine: { visible: on, labelVisible: on }, horzLine: { visible: on } } });
  }
}
