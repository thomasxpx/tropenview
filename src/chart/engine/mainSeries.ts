/** The chart engine, third layer: the main series in its chart type, with the high and low of the screen, the extended-hours price and the session backgrounds. */
import {
  AreaSeries, BarSeries, BaselineSeries, CandlestickSeries, HistogramSeries, type IPriceLine, LineSeries, LineStyle,
  LineType, TickMarkType,
} from 'lightweight-charts';
import { contrast, opaque, withAlpha } from '../../lib/color';
import {
  AxisLabel, AxisLabelsPrimitive, CHART_FONT, FutureTimeAxisPrimitive, HeatmapPrimitive, PaintHook,
  SessionBandsPrimitive, type SessionKind,
} from '../primitives';
import { EXTRA_HOURS_TAG, extraHoursColor, type ExtraHoursSession } from '../../shared/prepost';
import { DrawingLayer } from '../drawings/layer';
import { TRANSPARENT } from './types';
import { EngineView } from './view';

export abstract class EngineMainSeries extends EngineView {
  protected mainLabels = new AxisLabelsPrimitive();
  protected futureAxis = new FutureTimeAxisPrimitive({
    lastIndex: () => this.times.length - 1,
    timeAt: (i) => this.futureTime(i),
    format: (t, type) => this.formatTick(t, [TickMarkType.Year, TickMarkType.Month, TickMarkType.DayOfMonth, TickMarkType.Time][type]),
    font: () => ({ size: this.settings.canvas.fontSize, family: CHART_FONT, color: this.settings.canvas.textColor }),
  });
  protected heat = new HeatmapPrimitive();
  protected paintHook = new PaintHook(() => this.queuePaint());
  /** The primitive the drawing controller paints through; it stays attached across chart-type changes. */
  readonly drawings = new DrawingLayer();

  protected highLowLines: IPriceLine[] = [];
  protected highLow: { high: number; low: number } | null = null;
  /** The pre-market, post-market or overnight price the quote holds and this symbol and interval may show. */
  protected prePost: { session: ExtraHoursSession; price: number } | null = null;
  protected prePostLine: IPriceLine | null = null;
  protected prePostLineKey = '';
  /** Which bars lie before (1) or after (2) the regular hours, by their time; null: no session backgrounds. */
  protected sessionKindAt: ((timestamp: number) => SessionKind) | null = null;
  protected sessionKinds = new Map<number, SessionKind>();
  protected sessionBands = new SessionBandsPrimitive();

  // --- main series -----------------------------------------------------------

  protected rising(i: number): boolean {
    const b = this.view[i];
    if (this.settings.symbol.colorBarsOnPrevClose && i > 0) return b.close >= this.view[i - 1].close;
    return b.close >= b.open;
  }

  protected createMain(): void {
    const s = this.settings.symbol;
    const common = {
      priceScaleId: this.side,
      lastValueVisible: false,
      // No line at 0% on a percent or indexed scale (the library's base line): TradingView draws none.
      baseLineVisible: false,
      priceFormat: this.priceFormat(),
      ...this.priceLineOptions(),
    };
    switch (this.chartType) {
      case 'bars':
        this.main = this.chart.addSeries(BarSeries, { ...common, thinBars: true, openVisible: true }, 0);
        break;
      case 'line':
      case 'lineMarkers':
      case 'stepLine':
        this.main = this.chart.addSeries(
          LineSeries,
          {
            ...common,
            lineType: this.chartType === 'stepLine' ? LineType.WithSteps : LineType.Simple,
            pointMarkersVisible: this.chartType === 'lineMarkers' && !this.mainHidden,
          },
          0
        );
        break;
      case 'area':
        this.main = this.chart.addSeries(AreaSeries, common, 0);
        break;
      case 'baseline':
        this.main = this.chart.addSeries(BaselineSeries, common, 0);
        break;
      case 'columns':
        this.main = this.chart.addSeries(
          HistogramSeries,
          {
            ...common,
            base: 0,
            // Columns rise from the bottom of the pane; the scale still fits the visible closes.
            autoscaleInfoProvider: () => {
              const r = this.visibleMinMax();
              return r ? { priceRange: { minValue: r.min, maxValue: r.max } } : null;
            },
          },
          0
        );
        break;
      default:
        this.main = this.chart.addSeries(CandlestickSeries, common, 0);
    }
    void s;
    this.styleMain();
    // Under everything else of the pane.
    this.main.attachPrimitive(this.sessionBands);
    this.main.attachPrimitive(this.heat);
    this.main.attachPrimitive(this.paintHook);
    this.main.attachPrimitive(this.mainLabels);
    this.main.attachPrimitive(this.futureAxis);
    this.main.attachPrimitive(this.drawings);
    this.applyScaleMode();
  }

  protected priceLineOptions() {
    const mode = this.settings.scales.symbolLabel;
    return {
      priceLineVisible: !this.mainHidden && (mode === 'valueLine' || mode === 'line'),
      priceLineStyle: LineStyle.SparseDotted,
      priceLineWidth: 1 as const,
      priceLineColor: this.settings.scales.priceLineColor || '',
    };
  }

  protected styleMain(): void {
    const s = this.settings.symbol;
    const line = { color: s.lineColor, lineWidth: Math.max(1, Math.min(4, s.lineWidth)) as 1 };
    let options: Record<string, unknown> = {};
    switch (this.chartType) {
      case 'bars':
        options = { upColor: s.upColor, downColor: s.downColor };
        break;
      case 'line':
      case 'lineMarkers':
      case 'stepLine':
        options = line;
        break;
      case 'area':
        options = { lineColor: s.lineColor, lineWidth: line.lineWidth, topColor: s.areaTop, bottomColor: s.areaBottom };
        break;
      case 'baseline':
        options = {
          topLineColor: s.baselineTopLine,
          bottomLineColor: s.baselineBottomLine,
          topFillColor1: withAlpha(s.baselineTopLine, 0.28),
          topFillColor2: withAlpha(s.baselineTopLine, 0.05),
          bottomFillColor1: withAlpha(s.baselineBottomLine, 0.05),
          bottomFillColor2: withAlpha(s.baselineBottomLine, 0.28),
          lineWidth: 2,
        };
        break;
      case 'columns':
        options = { color: withAlpha(s.upColor, 0.5) };
        break;
      case 'highLow':
        options = {
          upColor: '#2962FF', downColor: '#2962FF', borderVisible: true, borderUpColor: '#2962FF', borderDownColor: '#2962FF',
          wickVisible: false,
        };
        break;
      default:
        options = {
          upColor: s.body ? s.upColor : TRANSPARENT,
          downColor: s.body ? s.downColor : TRANSPARENT,
          borderVisible: s.borders,
          borderUpColor: s.borderUpColor,
          borderDownColor: s.borderDownColor,
          wickVisible: s.wick,
          wickUpColor: s.wickUpColor,
          wickDownColor: s.wickDownColor,
        };
    }
    this.main.applyOptions({ ...options, ...this.priceLineOptions(), priceFormat: this.priceFormat() } as never);
  }

  protected mainItem(i: number): Record<string, unknown> {
    const b = this.view[i];
    const time = this.times[i];
    const s = this.settings.symbol;
    const up = this.rising(i);
    // "Hide": the series keeps its place on the scale and everything attached to it (drawings, labels of the
    // indicators) stays; only its own bars are drawn in no colour.
    if (this.mainHidden) {
      switch (this.chartType) {
        case 'line':
        case 'lineMarkers':
        case 'stepLine':
          return { time, value: b.close, color: TRANSPARENT };
        case 'area':
          return { time, value: b.close, lineColor: TRANSPARENT, topColor: TRANSPARENT, bottomColor: TRANSPARENT };
        case 'baseline':
          return {
            time, value: b.close, topLineColor: TRANSPARENT, bottomLineColor: TRANSPARENT,
            topFillColor1: TRANSPARENT, topFillColor2: TRANSPARENT, bottomFillColor1: TRANSPARENT, bottomFillColor2: TRANSPARENT,
          };
        case 'columns':
          return { time, value: b.close, color: TRANSPARENT };
        case 'highLow':
          return { time, open: b.low, high: b.high, low: b.low, close: b.high, color: TRANSPARENT, borderColor: TRANSPARENT, wickColor: TRANSPARENT };
        default:
          return { time, open: b.open, high: b.high, low: b.low, close: b.close, color: TRANSPARENT, borderColor: TRANSPARENT, wickColor: TRANSPARENT };
      }
    }
    switch (this.chartType) {
      case 'line':
      case 'lineMarkers':
      case 'stepLine':
      case 'area':
      case 'baseline':
        return { time, value: b.close };
      case 'columns':
        return { time, value: b.close, color: withAlpha(i > 0 && b.close < this.view[i - 1].close ? s.downColor : s.upColor, 0.5) };
      case 'highLow':
        return { time, open: b.low, high: b.high, low: b.low, close: b.high };
      case 'hollow': {
        // Hollow when the bar closes above its open; coloured by the change from the previous close.
        const color = i > 0 && b.close < this.view[i - 1].close ? s.downColor : s.upColor;
        return {
          time, open: b.open, high: b.high, low: b.low, close: b.close,
          color: b.close >= b.open ? this.settings.canvas.background : color,
          borderColor: color,
          wickColor: color,
        };
      }
      case 'bars':
        return s.colorBarsOnPrevClose
          ? { time, open: b.open, high: b.high, low: b.low, close: b.close, color: up ? s.upColor : s.downColor }
          : { time, open: b.open, high: b.high, low: b.low, close: b.close };
      default: {
        const item: Record<string, unknown> = { time, open: b.open, high: b.high, low: b.low, close: b.close };
        if (s.colorBarsOnPrevClose) {
          item.color = s.body ? (up ? s.upColor : s.downColor) : TRANSPARENT;
          item.borderColor = up ? s.borderUpColor : s.borderDownColor;
          item.wickColor = up ? s.wickUpColor : s.wickDownColor;
        }
        return item;
      }
    }
  }

  protected setMainData(): void {
    const data = new Array(this.view.length);
    for (let i = 0; i < data.length; i++) data[i] = this.mainItem(i);
    this.main.setData(data as never);
    this.updateBaseline();
  }

  /** Takes the main series off the chart with everything attached to it, and makes it anew. */
  protected replaceMain(): void {
    this.highLowLines = [];
    this.prePostLine = null;
    this.prePostLineKey = '';
    this.main.detachPrimitive(this.sessionBands);
    this.main.detachPrimitive(this.heat);
    this.main.detachPrimitive(this.paintHook);
    this.main.detachPrimitive(this.mainLabels);
    this.main.detachPrimitive(this.drawings);
    this.chart.removeSeries(this.main);
    this.createMain();
  }

  // --- high and low of the bars on screen -------------------------------------

  protected highLowColors(): [string, string] {
    const custom = this.settings.scales.highLowColor;
    return custom ? [custom, custom] : [this.settings.symbol.upColor, this.settings.symbol.downColor];
  }

  protected syncHighLow(): void {
    const mode = this.settings.scales.highLowLabel;
    const range = mode === 'hidden' ? null : this.visibleIndexRange();
    let next: { high: number; low: number } | null = null;
    if (range) {
      let high = -Infinity;
      let low = Infinity;
      for (let i = range.from; i <= range.to; i++) {
        const b = this.view[i];
        if (b.high > high) high = b.high;
        if (b.low < low) low = b.low;
      }
      if (high >= low) next = { high, low };
    }
    const lines = mode === 'valueLine' || mode === 'line';
    const colors = this.highLowColors();
    const signature = next && lines ? `${next.high}|${next.low}|${colors.join()}` : '';
    const previous = this.highLow && this.highLowLines.length ? `${this.highLow.high}|${this.highLow.low}|${this.highLowLines.map((l) => l.options().color).join()}` : '';
    this.highLow = next;
    if (signature === previous) return;
    this.highLowLines.forEach((l) => {
      try {
        this.main.removePriceLine(l);
      } catch {
        /* the series was recreated */
      }
    });
    this.highLowLines = [];
    if (!next || !lines) return;
    [next.high, next.low].forEach((price, i) => {
      this.highLowLines.push(
        this.main.createPriceLine({ price, color: colors[i], lineWidth: 1, lineStyle: LineStyle.SparseDotted, axisLabelVisible: false, title: '' })
      );
    });
  }

  protected highLowLabels(): AxisLabel[] {
    const mode = this.settings.scales.highLowLabel;
    if (!this.highLow || (mode !== 'valueLine' && mode !== 'value')) return [];
    const colors = this.highLowColors();
    return [this.highLow.high, this.highLow.low].map((value, i) => ({
      series: this.main,
      value,
      lines: [this.fmtValue(value)],
      background: opaque(colors[i]),
      color: contrast(colors[i]),
    }));
  }

  // --- pre-market, post-market and overnight price -----------------------------

  /** What is drawn of the extended session's price: nothing during a bar replay; the line goes with a hidden series, the label stays. */
  protected prePostShown(): { session: ExtraHoursSession; price: number; color: string; tag: string; label: boolean; line: boolean } | null {
    const p = this.prePost;
    if (!p || this.replayMode || this.view.length === 0) return null;
    const sc = this.settings.scales;
    const label = sc.prePostLabel === 'valueLine' || sc.prePostLabel === 'value';
    const line = (sc.prePostLabel === 'valueLine' || sc.prePostLabel === 'line') && !this.mainHidden;
    if (!label && !line) return null;
    return { session: p.session, price: p.price, color: extraHoursColor(sc, p.session), tag: EXTRA_HOURS_TAG[p.session], label, line };
  }

  /** The line across the pane: dotted, one pixel, in the session's colour (`prePostMarket` defaults). */
  protected syncPrePost(): void {
    const shown = this.prePostShown();
    const key = shown && shown.line ? `${shown.price}|${shown.color}` : '';
    if (key === this.prePostLineKey && (key === '' || this.prePostLine)) return;
    if (this.prePostLine) {
      try {
        this.main.removePriceLine(this.prePostLine);
      } catch {
        /* the series was recreated */
      }
      this.prePostLine = null;
    }
    this.prePostLineKey = key;
    if (!shown || !shown.line) return;
    this.prePostLine = this.main.createPriceLine({ price: shown.price, color: shown.color, lineWidth: 1, lineStyle: LineStyle.SparseDotted, axisLabelVisible: false, title: '' });
  }

  /** The label on the scale, always the price itself (`formatPriceAbsolute`), with the session's tag in the pane. */
  protected prePostLabels(): AxisLabel[] {
    const shown = this.prePostShown();
    if (!shown || !shown.label) return [];
    const background = opaque(shown.color);
    return [{ series: this.main, value: shown.price, lines: [this.fmtValue(shown.price)], background, color: contrast(background), tag: shown.tag }];
  }

  /** For the checks: what the chart shows of the extended session's price. */
  protected prePostState() {
    const shown = this.prePostShown();
    if (!shown) return null;
    const y = this.main.priceToCoordinate(shown.price);
    return { ...shown, text: this.fmtValue(shown.price), lineDrawn: !!this.prePostLine, lineColor: this.prePostLine?.options().color ?? null, y, tags: this.mainLabels.tags() };
  }

  // --- session backgrounds of extended-hours bars -----------------------------

  /**
   * Tells which bars lie before or after the regular hours (by their opening time, ms); null when the chart has
   * no such bars to shade (regular session, days and longer, a symbol without those hours).
   */
  setSessionKinds(kindAt: ((timestamp: number) => SessionKind) | null): void {
    this.sessionKindAt = kindAt;
    this.sessionKinds.clear();
    this.syncSessionBands();
  }

  protected syncSessionBands(): void {
    const kindAt = this.sessionKindAt;
    const s = this.settings.symbol;
    this.sessionBands.set(
      () => this.bars.length,
      kindAt
        ? (index) => {
            const t = this.bars[index]?.timestamp;
            if (t === undefined) return 0;
            let kind = this.sessionKinds.get(t);
            if (kind === undefined) {
              kind = kindAt(t);
              this.sessionKinds.set(t, kind);
            }
            return kind;
          }
        : null,
      s.preMarketBg,
      s.postMarketBg
    );
  }

  // --- shown or hidden, and what a click hits ----------------------------------

  protected mainHidden = false;

  mainVisible(): boolean {
    return !this.mainHidden;
  }

  /**
   * Whether the point (px in the main pane) lies on the main series, as TradingView hit-tests its bars: on a
   * candle's body over the bar's width or on its wick within 3px of the bar's centre; for line styles within 5px of
   * the close, half a bar to each side.
   */
  hitMain(x: number, y: number): boolean {
    if (this.mainHidden || this.view.length === 0) return false;
    const logical = this.chart.timeScale().coordinateToLogical(x);
    if (logical === null) return false;
    const i = Math.round(logical);
    const b = this.view[i];
    if (!b) return false;
    const center = this.chart.timeScale().logicalToCoordinate(i as never);
    const half = Math.max(3, this.chart.timeScale().options().barSpacing / 2);
    if (center === null || Math.abs(x - center) > half) return false;
    const within = (p0: number, p1: number, slack: number): boolean => {
      const y0 = this.main.priceToCoordinate(p0);
      const y1 = this.main.priceToCoordinate(p1);
      return y0 !== null && y1 !== null && y >= Math.min(y0, y1) - slack && y <= Math.max(y0, y1) + slack;
    };
    const type = this.chartType;
    if (type === 'line' || type === 'lineMarkers' || type === 'stepLine' || type === 'area' || type === 'baseline') return within(b.close, b.close, 5);
    if (type === 'candles' || type === 'hollow' || type === 'heikin' || type === 'bars') {
      // What is drawn is in `this.view` already (Heikin Ashi values included).
      if (within(b.open, b.close, 3)) return true;
      return Math.abs(x - center) <= 3 && within(b.high, b.low, 3);
    }
    return within(b.high, type === 'columns' ? Math.min(b.close, b.low) : b.low, 3);
  }

  protected updateBaseline(): void {
    if (this.chartType !== 'baseline') return;
    const r = this.visibleMinMax();
    if (!r) return;
    const price = r.min + ((r.max - r.min) * this.settings.symbol.baselineLevel) / 100;
    this.main.applyOptions({ baseValue: { type: 'price', price } } as never);
  }
}
