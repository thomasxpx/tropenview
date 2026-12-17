/** The chart engine, first layer: the Lightweight Charts instance with its options, the formats of prices and times, and the geometry of bars and prices. */
import {
  ColorType, createChart, createTextWatermark, CrosshairMode, type IChartApi, type ITextWatermarkPluginApi,
  type Logical, PriceScaleMode as LwcScaleMode, TickMarkType, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import type { KLineBar } from '../../services/binance';
import type { ChartSettings } from '../../lib/chartSettings';
import { intervalDef, intervalMs, isIntraday } from '../../lib/intervals';
import { zoneOffsetMs } from '../../lib/timezones';
import { parseColor } from '../../lib/color';
import { formatPrice, formatTvScaleVolume } from '../../lib/format';
import type { ChartType, PriceScaleMode } from '../../types';
import { CHART_FONT, installDashPatch } from '../primitives';
import { type AnySeries, type EngineCallbacks, lwcStyle } from './types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export abstract class EngineCore {
  readonly chart: IChartApi;
  main!: AnySeries;
  protected settings: ChartSettings;
  protected chartType: ChartType;
  protected scaleMode: PriceScaleMode;
  protected interval: string;
  protected precision = 2;
  protected bars: KLineBar[] = [];
  /** What the main series draws: the bars, or their Heikin Ashi transform. */
  protected view: KLineBar[] = [];
  protected times: UTCTimestamp[] = [];
  protected paintQueued = false;
  protected replayMode = false;
  protected symbolInfo = { ticker: '', description: '' };
  protected watermark: ITextWatermarkPluginApi<Time> | null = null;
  protected watermarkText: string | null = null;
  protected axisMinWidth = 0;
  protected disposed = false;
  protected readonly measure: CanvasRenderingContext2D | null;

  constructor(
    protected readonly el: HTMLElement,
    opts: { settings: ChartSettings; chartType: ChartType; scale: PriceScaleMode; interval: string },
    protected readonly cb: EngineCallbacks
  ) {
    installDashPatch();
    this.settings = opts.settings;
    this.chartType = opts.chartType;
    this.scaleMode = opts.scale;
    this.interval = opts.interval;
    this.measure = document.createElement('canvas').getContext('2d');
    this.chart = createChart(el, { autoSize: true, ...this.chartOptions() });
  }

  // --- options ---------------------------------------------------------------

  protected get side(): 'left' | 'right' {
    return this.settings.scales.placement === 'left' ? 'left' : 'right';
  }

  protected chartOptions() {
    const c = this.settings.canvas;
    const s = this.settings.scales;
    const scale = {
      borderVisible: parseColor(c.scaleLineColor)?.[3] !== 0,
      borderColor: c.scaleLineColor,
      scaleMargins: { top: c.marginTop / 100, bottom: c.marginBottom / 100 },
      alignLabels: s.noOverlap,
      // No half-cut tick labels at the top and bottom of a pane (the MACD pane's "400.00" under the separator).
      entireTextOnly: true,
      ticksVisible: false,
    };
    return {
      layout: {
        background:
          c.backgroundType === 'gradient'
            ? { type: ColorType.VerticalGradient as const, topColor: c.gradientTop, bottomColor: c.gradientBottom }
            : { type: ColorType.Solid as const, color: c.background },
        textColor: c.textColor,
        fontSize: c.fontSize,
        fontFamily: CHART_FONT,
        attributionLogo: true,
        panes: { separatorColor: '#222222', separatorHoverColor: 'rgba(41, 98, 255, 0.25)', enableResize: true },
      },
      grid: {
        vertLines: { visible: c.vertGrid, color: c.vertGridColor, style: lwcStyle(c.vertGridStyle) },
        horzLines: { visible: c.horzGrid, color: c.horzGridColor, style: lwcStyle(c.horzGridStyle) },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: c.crosshairColor,
          width: Math.max(1, Math.min(4, c.crosshairWidth)) as 1,
          style: lwcStyle(c.crosshairStyle),
          labelBackgroundColor: '#303030',
        },
        horzLine: {
          color: c.crosshairColor,
          width: Math.max(1, Math.min(4, c.crosshairWidth)) as 1,
          style: lwcStyle(c.crosshairStyle),
          labelVisible: false,
          labelBackgroundColor: '#303030',
        },
      },
      rightPriceScale: { ...scale, visible: this.side === 'right' || this.secondAxis },
      leftPriceScale: { ...scale, visible: this.side === 'left' || this.secondAxis },
      timeScale: {
        borderVisible: parseColor(c.scaleLineColor)?.[3] !== 0,
        borderColor: c.scaleLineColor,
        timeVisible: true,
        secondsVisible: intervalMs(this.interval) < 60_000,
        rightOffset: c.marginRight,
        // TradingView's default (`rightBarStaysOnScroll: true`): the wheel zooms with the right edge fixed; Ctrl / ⌘ +
        // wheel is its "focused zoom" around the pointer (see onWheel).
        rightBarStaysOnScroll: true,
        minBarSpacing: s.extendedZoomOut ? 0.1 : 0.5,
        minimumHeight: 28,
        ticksVisible: false,
        // TradingView's time labels sit about 100px apart (months only on a default daily chart) and the
        // highest rank on screen is bold: the months there, the years on a weekly chart, the days on an intraday one.
        allowBoldLabels: true,
        tickMarkMaxCharacterLength: 10,
        tickMarkFormatter: (time: Time, type: TickMarkType) => this.formatTick(time as number, type),
      },
      localization: {
        timeFormatter: (time: Time) => this.formatCrosshairTime(time as number),
      },
      handleScale: { axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    };
  }

  /** Ticker and description for the watermark. */
  setSymbolInfo(ticker: string, description: string): void {
    this.symbolInfo = { ticker, description };
    this.syncWatermark();
  }

  protected syncWatermark(): void {
    const mode = this.settings.canvas.watermarkMode;
    const visible = !!this.symbolInfo.ticker && (mode === 'always' || (mode === 'replay' && this.replayMode));
    const color = this.settings.canvas.watermarkColor;
    const options = {
      visible,
      horzAlign: 'center' as const,
      vertAlign: 'center' as const,
      lines: [
        { text: `${this.symbolInfo.ticker}, ${intervalDef(this.interval).legend}`, color, fontSize: 52, fontFamily: CHART_FONT, fontStyle: '' },
        { text: this.symbolInfo.description, color, fontSize: 26, fontFamily: CHART_FONT, fontStyle: '' },
      ],
    };
    try {
      if (this.watermark) this.watermark.applyOptions(options);
      else if (visible) this.watermark = createTextWatermark(this.chart.panes()[0], options);
      this.watermarkText = visible ? options.lines.map((l) => l.text).join(' | ') : null;
    } catch {
      /* no pane yet */
    }
  }

  get pricePrecision(): number {
    return this.settings.symbol.precision ?? this.precision;
  }

  /** TradingView's `format` of the symbol: 'volume' (CRYPTOCAP:TOTAL2 in K / M / B / T), 'percent' (USDT.D), or prices. */
  protected valueFormat: 'price' | 'volume' | 'percent' = 'price';

  setValueFormat(format: string | undefined): void {
    const next = format === 'volume' || format === 'percent' ? format : 'price';
    if (next === this.valueFormat) return;
    this.valueFormat = next;
    this.main.applyOptions({ priceFormat: this.priceFormat() });
  }

  /** A value of the main series as the scale, its labels and the price line print it. */
  fmtValue(v: number): string {
    const p = this.pricePrecision;
    if (this.valueFormat === 'volume') return formatTvScaleVolume(v);
    if (this.valueFormat === 'percent') return `${formatPrice(v, p)}%`;
    return formatPrice(v, p);
  }

  protected priceFormat() {
    const p = this.pricePrecision;
    return { type: 'custom' as const, minMove: 1 / 10 ** p, formatter: (v: number) => this.fmtValue(v) };
  }

  protected applyScaleMode(): void {
    const mode =
      this.scaleMode === 'log' ? LwcScaleMode.Logarithmic
      : this.scaleMode === 'percent' ? LwcScaleMode.Percentage
      : this.scaleMode === 'indexed' ? LwcScaleMode.IndexedTo100
      : LwcScaleMode.Normal;
    try {
      this.chart.priceScale(this.side, 0).applyOptions({ mode, invertScale: this.settings.scales.invert });
    } catch {
      /* no series on the scale yet */
    }
  }

  // --- time ------------------------------------------------------------------

  protected get zone(): string {
    return this.settings.symbol.timezone;
  }

  /** Chart time (seconds, shifted to the wall clock of the chart's time zone) of a bar open time. */
  protected toTime(ts: number): number {
    // Daily and longer bars are dated by the exchange day, whatever the time zone.
    const offset = isIntraday(this.interval) ? zoneOffsetMs(this.zone, ts) : 0;
    return Math.round((ts + offset) / 1000);
  }

  protected buildTimes(): void {
    const out: UTCTimestamp[] = new Array(this.bars.length);
    let prev = -Infinity;
    for (let i = 0; i < this.bars.length; i++) {
      let t = this.toTime(this.bars[i].timestamp);
      // Clocks going back repeat an hour; chart times must keep rising.
      if (t <= prev) t = prev + 1;
      out[i] = t as UTCTimestamp;
      prev = t;
    }
    this.times = out;
  }

  /** Chart time of bar `index` for the axis past the last bar: months and years by the calendar. */
  protected futureTime(index: number): number {
    const n = this.times.length;
    if (index < n) return this.times[Math.max(0, index)];
    const m = /^(\d*)([MY])$/.exec(this.interval);
    if (!m) return this.timeAt(index);
    const d = new Date((this.times[n - 1] ?? 0) * 1000);
    const months = (Number(m[1]) || 1) * (m[2] === 'Y' ? 12 : 1) * (index - n + 1);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()) / 1000;
  }

  /** Chart time of bar `index`, also past the last bar (Ichimoku's leading spans). */
  protected timeAt(index: number): UTCTimestamp {
    const n = this.times.length;
    if (index < n) return this.times[Math.max(0, index)];
    const step = Math.max(1, Math.round(intervalMs(this.interval) / 1000));
    return ((this.times[n - 1] ?? 0) + (index - n + 1) * step) as UTCTimestamp;
  }

  protected formatTick(time: number, type: TickMarkType): string {
    const d = new Date(time * 1000);
    switch (type) {
      case TickMarkType.Year:
        return String(d.getUTCFullYear());
      case TickMarkType.Month:
        return MONTHS[d.getUTCMonth()];
      case TickMarkType.DayOfMonth:
        return String(d.getUTCDate());
      case TickMarkType.TimeWithSeconds:
        return `${this.formatHours(d)}:${pad2(d.getUTCSeconds())}`;
      default:
        return this.formatHours(d);
    }
  }

  protected formatHours(d: Date): string {
    const h = d.getUTCHours();
    const m = pad2(d.getUTCMinutes());
    if (this.settings.scales.hours === '12') return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
    return `${pad2(h)}:${m}`;
  }

  /** Crosshair label on the time axis: "Mon 20 Apr '26" plus the time on intraday charts. */
  protected formatCrosshairTime(time: number): string {
    const d = new Date(time * 1000);
    const dd = pad2(d.getUTCDate());
    const mm = pad2(d.getUTCMonth() + 1);
    const mon = MONTHS[d.getUTCMonth()];
    const yyyy = String(d.getUTCFullYear());
    const yy = yyyy.slice(2);
    const tokens: Record<string, string> = { dd, MM: mm, MMM: mon, yyyy, yy, "'yy": `'${yy}` };
    let date = this.settings.scales.dateFormat.replace(/'yy|yyyy|MMM|MM|dd|yy/g, (t) => tokens[t] ?? t);
    if (this.settings.scales.dayOfWeek) date = `${WEEKDAYS[d.getUTCDay()]} ${date}`;
    if (!isIntraday(this.interval)) return date;
    const time12 = this.formatHours(d);
    return intervalMs(this.interval) < 60_000 ? `${date}   ${time12}:${pad2(d.getUTCSeconds())}` : `${date}   ${time12}`;
  }

  // --- data ------------------------------------------------------------------

  getBars(): KLineBar[] {
    return this.bars;
  }

  /** Bars as drawn (Heikin Ashi values on a Heikin Ashi chart). */
  getViewBars(): KLineBar[] {
    return this.view;
  }

  // --- the price axes ----------------------------------------------------------

  protected secondAxis = false;

  protected get otherSide(): 'left' | 'right' {
    return this.side === 'right' ? 'left' : 'right';
  }

  /** Width of that second axis in px; 0 without one. */
  secondAxisWidth(): number {
    if (!this.secondAxis) return 0;
    try {
      return this.chart.priceScale(this.otherSide, 0).width();
    } catch {
      return 0;
    }
  }

  /**
   * TradingView's price axis is its widest label plus 19px (74px for "90,000.00" at 12px).
   * Lightweight Charts sizes the axis from its own tick labels only, so the labels drawn
   * here (last price, crosshair) are measured too.
   */
  protected syncAxisWidth(): void {
    const ctx = this.measure;
    const n = this.view.length;
    if (!ctx || n === 0) return;
    let minimumWidth = 46;
    if (this.scaleMode === 'normal' || this.scaleMode === 'log') {
      ctx.font = `${this.settings.canvas.fontSize}px ${CHART_FONT}`;
      const prices = [this.main.coordinateToPrice(0), this.main.coordinateToPrice(this.mainPaneSize().height), this.view[n - 1].close];
      let widest = 0;
      for (const price of prices) {
        if (price === null || !Number.isFinite(price)) continue;
        // Digits measured as zeros: the width must not twitch with every tick.
        const w = ctx.measureText(this.fmtValue(price).replace(/\d/g, '0')).width;
        if (w > widest) widest = w;
      }
      minimumWidth = Math.max(46, Math.min(160, Math.ceil(widest) + 19));
    }
    if (minimumWidth === this.axisMinWidth) return;
    this.axisMinWidth = minimumWidth;
    this.chart.applyOptions({ rightPriceScale: { minimumWidth }, leftPriceScale: { minimumWidth } });
  }

  /** Width of the visible price axis in px. */
  axisWidth(): number {
    try {
      return this.chart.priceScale(this.side, 0).width();
    } catch {
      return 0;
    }
  }

  // --- painting ----------------------------------------------------------------

  protected queuePaint(): void {
    if (this.paintQueued || this.disposed) return;
    this.paintQueued = true;
    requestAnimationFrame(() => {
      this.paintQueued = false;
      if (this.disposed) return;
      this.syncAxisWidth();
      this.cb.onPaint?.();
    });
  }

  // --- geometry helpers ------------------------------------------------------

  /** First and last bar index on screen. */
  visibleIndexRange(): { from: number; to: number } | null {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.bars.length;
    if (!range || n === 0) return null;
    const from = Math.max(0, Math.ceil(range.from));
    const to = Math.min(n - 1, Math.floor(range.to));
    return to >= from ? { from, to } : null;
  }

  protected visibleMinMax(): { min: number; max: number } | null {
    const range = this.visibleIndexRange();
    if (!range) return null;
    let min = Infinity;
    let max = -Infinity;
    for (let i = range.from; i <= range.to; i++) {
      const c = this.view[i].close;
      if (c < min) min = c;
      if (c > max) max = c;
    }
    return max >= min ? { min, max } : null;
  }

  /** Fractional bar index of a time in ms (interpolated inside the data, extrapolated outside). */
  timeToIndex(time: number): number {
    const bars = this.bars;
    const n = bars.length;
    if (n === 0) return 0;
    const step = intervalMs(this.interval);
    if (time <= bars[0].timestamp) return (time - bars[0].timestamp) / step;
    if (time >= bars[n - 1].timestamp) return n - 1 + (time - bars[n - 1].timestamp) / step;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].timestamp <= time) lo = mid;
      else hi = mid;
    }
    const span = bars[hi].timestamp - bars[lo].timestamp;
    return lo + (span > 0 ? (time - bars[lo].timestamp) / span : 0);
  }

  /** The time (ms) of a bar index at or past an end of the data, counted on in intervals; null inside the data. */
  protected timeOutsideBars(index: number): number | null {
    const bars = this.bars;
    const n = bars.length;
    if (n === 0) return 0;
    const step = intervalMs(this.interval);
    if (index <= 0) return bars[0].timestamp + index * step;
    if (index >= n - 1) return bars[n - 1].timestamp + (index - (n - 1)) * step;
    return null;
  }

  indexToTime(index: number): number {
    return this.timeOutsideBars(index) ?? this.bars[Math.round(index)].timestamp;
  }

  xOfIndex(index: number): number | null {
    const ts = this.chart.timeScale();
    const x0 = ts.logicalToCoordinate(0 as Logical);
    return x0 === null ? null : x0 + index * ts.options().barSpacing;
  }

  yOfPrice(price: number): number | null {
    return this.main.priceToCoordinate(price);
  }

  /** Bar index (may lie past the data) and price under a point of the main pane, in px from the chart's corner. */
  pointAt(x: number, y: number): { index: number; time: number; price: number } | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.main.coordinateToPrice(y);
    if (logical === null || price === null) return null;
    return { index: logical, time: this.indexToTime(logical), price };
  }

  mainPaneSize(): { width: number; height: number } {
    try {
      const size = this.chart.paneSize(0);
      return { width: size.width, height: size.height };
    } catch {
      return { width: this.el.clientWidth, height: this.el.clientHeight };
    }
  }

  // --- the chart as a whole ----------------------------------------------------

  setInteractive(on: boolean): void {
    this.chart.applyOptions({ handleScroll: on, handleScale: on });
  }

  screenshot(): string | null {
    try {
      return this.chart.takeScreenshot().toDataURL('image/jpeg', 0.9);
    } catch {
      return null;
    }
  }

  // --- hooks for the drawing controller ------------------------------------------

  /** Fractional bar index under a pane x (bar centres are whole numbers), or null without data. */
  indexAtX(x: number): number | null {
    const ts = this.chart.timeScale();
    const x0 = ts.logicalToCoordinate(0 as Logical);
    return x0 === null ? null : (x - x0) / ts.options().barSpacing;
  }

  /** Time (ms) of a fractional bar index: interpolated inside the data, extrapolated with the interval outside. */
  indexToTimeExact(index: number): number {
    const outside = this.timeOutsideBars(index);
    if (outside !== null) return outside;
    const bars = this.bars;
    const i = Math.floor(index);
    return bars[i].timestamp + (index - i) * (bars[i + 1].timestamp - bars[i].timestamp);
  }

  /** x of the panes inside the chart element: the width of the price scale when it is on the left. */
  paneLeft(): number {
    return this.side === 'left' ? this.axisWidth() : this.secondAxisWidth();
  }

  axisSide(): 'left' | 'right' {
    return this.side;
  }

  scaleFontSize(): number {
    return this.settings.canvas.fontSize;
  }

  /** Background under the drawings (the fill of their anchors). */
  paneBackground(): string {
    const c = this.settings.canvas;
    return c.backgroundType === 'gradient' ? c.gradientTop : c.background;
  }

  /** A time (ms) as the chart's time zone shows it: ms whose UTC fields read as the local date and time. */
  userTime(ts: number): number {
    return this.toTime(ts) * 1000;
  }

  /** A bar time (ms) as the time scale prints it under the crosshair. */
  formatTimeLabel(ts: number): string {
    return this.formatCrosshairTime(this.toTime(ts));
  }

  /** Interval label for bars of this chart ("1D"), used by exports. */
  intervalLabel(): string {
    return intervalDef(this.interval).legend;
  }
}
