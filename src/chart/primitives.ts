import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { PivotPeriod } from '../lib/ta';
import { liqColor, liqLevel, type LiqField } from '../shared/liqmap';

/**
 * Series primitives that draw what Lightweight Charts has no series for:
 * backgrounds between two plots, pivot level segments, and the price-axis
 * labels in TradingView's geometry (last price with the bar countdown, value
 * labels of indicators, crosshair price label with the plus button).
 */

export const CHART_FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];
type AnySeries = ISeriesApi<SeriesType>;

let dashPatched = false;

/**
 * TradingView's dotted line is 1px on / 3px off and its dashed line 5 on / 6 off
 * (measured on the reference shots). Lightweight Charts only has 1/4 ("sparse
 * dotted") and 6/6 ("large dashed"), so those two patterns are translated here.
 */
export function installDashPatch(): void {
  if (dashPatched || typeof CanvasRenderingContext2D === 'undefined') return;
  dashPatched = true;
  const proto = CanvasRenderingContext2D.prototype;
  const original = proto.setLineDash;
  proto.setLineDash = function patched(this: CanvasRenderingContext2D, segments: number[]): void {
    if (segments.length === 2) {
      const [a, b] = segments;
      if (a > 0 && b === 4 * a) return original.call(this, [a, 3 * a]);
      if (a > 0 && a === b && a % 6 === 0) return original.call(this, [(a / 6) * 5, a]);
    }
    return original.call(this, segments);
  };
}

abstract class Primitive implements ISeriesPrimitive<Time> {
  protected chart: IChartApi | null = null;
  protected series: AnySeries | null = null;
  private request: (() => void) | null = null;

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series;
    this.request = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.request = null;
  }

  requestUpdate(): void {
    this.request?.();
  }

  /** x of bar `index` in pane pixels (works for fractional and out-of-range indices). */
  protected xOf(index: number): number | null {
    const ts = this.chart?.timeScale();
    if (!ts) return null;
    const x0 = ts.logicalToCoordinate(0 as Logical);
    if (x0 === null) return null;
    return x0 + index * ts.options().barSpacing;
  }

  protected visibleRange(count: number): [number, number] | null {
    const range = this.chart?.timeScale().getVisibleLogicalRange();
    if (!range) return null;
    return [Math.max(0, Math.floor(range.from) - 1), Math.min(count - 1, Math.ceil(range.to) + 1)];
  }
}

function view(zOrder: PrimitivePaneViewZOrder, draw: (target: Target) => void): IPrimitivePaneView {
  const renderer: IPrimitivePaneRenderer = { draw };
  return { zOrder: () => zOrder, renderer: () => renderer };
}

// ---------------------------------------------------------------------------
// Background between two plots / levels
// ---------------------------------------------------------------------------

interface FillSpec {
  a: number[] | number;
  b: number[] | number;
  color: string;
  color2?: string;
  visible: boolean;
}

export class FillPrimitive extends Primitive {
  private fills: FillSpec[] = [];
  private readonly views = [view('bottom', (t) => this.draw(t))];

  setFills(fills: FillSpec[]): void {
    this.fills = fills;
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Target): void {
    const series = this.series;
    if (!series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const fill of this.fills) {
        if (!fill.visible) continue;
        const { a, b } = fill;
        if (typeof a === 'number' && typeof b === 'number') {
          const ya = series.priceToCoordinate(a);
          const yb = series.priceToCoordinate(b);
          if (ya === null || yb === null) continue;
          ctx.fillStyle = fill.color;
          ctx.fillRect(0, Math.min(ya, yb), mediaSize.width, Math.abs(yb - ya));
          continue;
        }
        const count = Math.max(Array.isArray(a) ? a.length : 0, Array.isArray(b) ? b.length : 0);
        const range = this.visibleRange(count);
        if (!range) continue;
        const at = (s: number[] | number, i: number): number => (typeof s === 'number' ? s : s[i]);
        let run: Array<[number, number, number]> = [];
        let runSide = 0;
        const flush = () => {
          if (run.length > 1) {
            ctx.beginPath();
            run.forEach(([x, ya], k) => (k === 0 ? ctx.moveTo(x, ya) : ctx.lineTo(x, ya)));
            for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(run[k][0], run[k][2]);
            ctx.closePath();
            ctx.fillStyle = runSide < 0 && fill.color2 ? fill.color2 : fill.color;
            ctx.fill();
          }
          run = [];
        };
        for (let i = range[0]; i <= range[1]; i++) {
          const va = at(a, i);
          const vb = at(b, i);
          if (!Number.isFinite(va) || !Number.isFinite(vb)) {
            flush();
            continue;
          }
          const x = this.xOf(i);
          const ya = series.priceToCoordinate(va);
          const yb = series.priceToCoordinate(vb);
          if (x === null || ya === null || yb === null) {
            flush();
            continue;
          }
          const side = fill.color2 ? (va >= vb ? 1 : -1) : 1;
          if (run.length > 0 && side !== runSide) {
            // Close the run on this point and start the other colour from it.
            run.push([x, ya, yb]);
            flush();
          }
          runSide = side;
          run.push([x, ya, yb]);
        }
        flush();
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Background of marked bars (Pine's bgcolor): the US recessions
// ---------------------------------------------------------------------------

export class BandsPrimitive extends Primitive {
  private marks: number[] = [];
  private color = 'rgba(120, 123, 134, 0.2)';
  private visible = true;
  private readonly views = [view('bottom', (t) => this.draw(t))];

  /** `marks[i]` finite: bar i is shaded over its whole slot, from top to bottom of the pane. */
  set(marks: number[], color: string, visible: boolean): void {
    this.marks = marks;
    this.color = color;
    this.visible = visible;
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** The shaded runs as [first bar, last bar] with their x range in pane px (null x = off the time scale). */
  runs(): Array<{ from: number; to: number; x0: number | null; x1: number | null }> {
    const out: Array<{ from: number; to: number; x0: number | null; x1: number | null }> = [];
    if (!this.visible) return out;
    let start = -1;
    for (let i = 0; i <= this.marks.length; i++) {
      if (i < this.marks.length && Number.isFinite(this.marks[i])) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        out.push({ from: start, to: i - 1, x0: this.xOf(start - 0.5), x1: this.xOf(i - 0.5) });
        start = -1;
      }
    }
    return out;
  }

  private draw(target: Target): void {
    if (!this.visible) return;
    const range = this.visibleRange(this.marks.length);
    if (!range) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.fillStyle = this.color;
      let start = -1;
      const flush = (end: number) => {
        if (start < 0) return;
        const x0 = this.xOf(start - 0.5);
        const x1 = this.xOf(end + 0.5);
        if (x0 !== null && x1 !== null) ctx.fillRect(x0, 0, x1 - x0, mediaSize.height);
        start = -1;
      };
      for (let i = range[0]; i <= range[1]; i++) {
        if (Number.isFinite(this.marks[i])) {
          if (start < 0) start = i;
        } else flush(i - 1);
      }
      flush(range[1]);
    });
  }
}

// ---------------------------------------------------------------------------
// Background of the bars before and after the regular hours (extended-hours charts)
// ---------------------------------------------------------------------------

/** 0: a bar of the regular hours, 1: pre-market, 2: post-market. */
export type SessionKind = 0 | 1 | 2;

/**
 * TradingView's session backgrounds: every bar of the pre-market and of the post-market shaded over its whole
 * slot, from top to bottom of the pane. The kind of a bar is asked for the bars on screen only.
 */
export class SessionBandsPrimitive extends Primitive {
  private count: () => number = () => 0;
  private kindOf: ((index: number) => SessionKind) | null = null;
  private colors: [string, string] = ['', ''];
  private readonly views = [view('bottom', (t) => this.draw(t))];

  /** `count` is asked on every paint: bars come and go under the primitive. */
  set(count: () => number, kindOf: ((index: number) => SessionKind) | null, pre: string, post: string): void {
    this.count = count;
    this.kindOf = kindOf;
    this.colors = [pre, post];
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** The shaded runs among the bars on screen (for the checks). */
  runs(): Array<{ kind: 'pre' | 'post'; from: number; to: number; x0: number | null; x1: number | null; color: string }> {
    const out: Array<{ kind: 'pre' | 'post'; from: number; to: number; x0: number | null; x1: number | null; color: string }> = [];
    const range = this.kindOf ? this.visibleRange(this.count()) : null;
    if (!range || !this.kindOf) return out;
    let start = -1;
    let kind: SessionKind = 0;
    for (let i = range[0]; i <= range[1] + 1; i++) {
      const k = i <= range[1] ? this.kindOf(i) : 0;
      if (k === kind) continue;
      if (kind !== 0) out.push({ kind: kind === 1 ? 'pre' : 'post', from: start, to: i - 1, x0: this.xOf(start - 0.5), x1: this.xOf(i - 0.5), color: this.colors[kind - 1] });
      kind = k;
      start = i;
    }
    return out;
  }

  private draw(target: Target): void {
    const runs = this.runs();
    if (runs.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const run of runs) {
        if (run.x0 === null || run.x1 === null || !run.color) continue;
        ctx.fillStyle = run.color;
        ctx.fillRect(run.x0, 0, run.x1 - run.x0, mediaSize.height);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Liquidation heatmap: a field of time × price under the bars
// ---------------------------------------------------------------------------

interface HeatLevel {
  price: number;
  text: string;
  /** Where the cluster sits on the colour scale, 0 to 1. */
  level: number;
  side: 'long' | 'short';
}

/** The colour scale as 256 RGBA entries; entry 0 is "no heat" and draws nothing. */
let heatLut: Uint8ClampedArray | null = null;
function heatPalette(): Uint8ClampedArray {
  if (heatLut) return heatLut;
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 1; i < 256; i++) {
    const [r, g, b, a] = liqColor(i / 255);
    lut.set([r, g, b, Math.round(a * 255)], i * 4);
  }
  heatLut = lut;
  return lut;
}

/** The field as a picture of one pixel per bar and bucket, the lowest bucket in the bottom row. */
function heatImage(field: LiqField): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || field.cols <= 0 || field.rows <= 0 || !(field.max > 0)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = field.cols;
  canvas.height = field.rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(field.cols, field.rows);
  const lut = heatPalette();
  const { heat, rows, cols, max } = field;
  for (let c = 0; c < cols; c++) {
    const base = c * rows;
    for (let r = 0; r < rows; r++) {
      const v = heat[base + r];
      if (v === 0) continue;
      const k = Math.max(1, Math.round(liqLevel(v, max) * 255)) * 4;
      const p = ((rows - 1 - r) * cols + c) * 4;
      image.data[p] = lut[k];
      image.data[p + 1] = lut[k + 1];
      image.data[p + 2] = lut[k + 2];
      image.data[p + 3] = lut[k + 3];
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * The liquidation heatmap, drawn under the bars: every bucket of the field as a cell of its bar's width, in
 * Coinglass's colours, plus the largest clusters still alive as lines from the last bar to the right edge. With the
 * "bands" style the field holds only the open levels (liqBandField) and a profile sits at the right edge.
 */
export class HeatmapPrimitive extends Primitive {
  private field: LiqField | null = null;
  private image: HTMLCanvasElement | null = null;
  private opacity = 1;
  private visible = false;
  private levels: HeatLevel[] = [];
  private lastBar = 0;
  private style: 'bands' | 'heatmap' = 'bands';
  /** What the last paint drew, for the checks: columns and rows of the field, and the rectangle in pane px. */
  private drawn = { cols: 0, rows: 0, x0: 0, x1: 0, y0: 0, y1: 0, levels: 0, profile: 0 };
  private readonly views = [
    view('bottom', (t) => {
      this.drawHeat(t);
      this.drawRight(t);
    }),
    view('normal', (t) => this.drawLevels(t)),
  ];

  set(field: LiqField | null, opts: { opacity: number; visible: boolean; levels: HeatLevel[]; lastBar: number; style: 'bands' | 'heatmap' }): void {
    if (field !== this.field) {
      this.field = field;
      this.image = field ? heatImage(field) : null;
    }
    this.opacity = opts.opacity;
    this.visible = opts.visible;
    this.levels = opts.levels;
    this.lastBar = opts.lastBar;
    this.style = opts.style;
    if (!field || !opts.visible) this.drawn = { cols: 0, rows: 0, x0: 0, x1: 0, y0: 0, y1: 0, levels: 0, profile: 0 };
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  painted(): { cols: number; rows: number; x0: number; x1: number; y0: number; y1: number; levels: number; profile: number } {
    return { ...this.drawn };
  }

  private drawHeat(target: Target): void {
    const field = this.field;
    const image = this.image;
    const series = this.series;
    const range = this.chart?.timeScale().getVisibleLogicalRange();
    if (!field || !image || !series || !range || !this.visible) return;
    const c0 = Math.max(0, Math.floor(range.from) - 1 - field.start);
    const c1 = Math.min(field.cols - 1, Math.ceil(range.to) + 1 - field.start);
    const xl = this.xOf(field.start + c0 - 0.5);
    const xr = this.xOf(field.start + c1 + 0.5);
    if (c1 < c0 || xl === null || xr === null) {
      this.drawn = { ...this.drawn, cols: 0, rows: 0 };
      return;
    }
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr, mediaSize }) => {
      const top = series.coordinateToPrice(0);
      const bottom = series.coordinateToPrice(mediaSize.height);
      if (top === null || bottom === null) return;
      const rowOf = (price: number) => Math.floor((price - field.priceMin) / field.step);
      const r0 = Math.max(0, rowOf(Math.min(top, bottom)) - 1);
      const r1 = Math.min(field.rows - 1, rowOf(Math.max(top, bottom)) + 1);
      if (r1 < r0) {
        this.drawn = { ...this.drawn, cols: 0, rows: 0 };
        return;
      }
      const yOf = (row: number) => series.priceToCoordinate(field.priceMin + row * field.step);
      const ya = yOf(r0);
      const yb = yOf(r1 + 1);
      if (ya === null || yb === null) return;
      // Rows thinner than a pixel are drawn several at a time and blended, so a thin hot level does not flicker away.
      const rowPx = (Math.abs(ya - yb) * vpr) / (r1 + 1 - r0);
      const group = Math.max(1, Math.ceil(1 / Math.max(rowPx, 1e-6)));
      const dx0 = Math.round(xl * hpr);
      const dx1 = Math.round(xr * hpr);
      ctx.save();
      ctx.globalAlpha = this.opacity;
      ctx.imageSmoothingEnabled = group > 1;
      for (let r = r0; r <= r1; r += group) {
        const rTop = Math.min(r1, r + group - 1);
        const y0 = yOf(rTop + 1);
        const y1 = yOf(r);
        if (y0 === null || y1 === null) continue;
        const t = Math.round(Math.min(y0, y1) * vpr);
        const b = Math.max(t + 1, Math.round(Math.max(y0, y1) * vpr));
        ctx.drawImage(image, c0, field.rows - 1 - rTop, c1 - c0 + 1, rTop - r + 1, dx0, t, dx1 - dx0, b - t);
      }
      ctx.restore();
      this.drawn = { ...this.drawn, cols: c1 - c0 + 1, rows: r1 - r0 + 1, x0: xl, x1: xr, y0: Math.min(ya, yb), y1: Math.max(ya, yb) };
    });
  }

  /**
   * The "Bands and profile" style right of the last bar: each band runs on up to the profile, a column at the pane's
   * right edge (12 % of it, 120 px at most) where every open bucket has a bar as long as its size against the largest.
   */
  private drawRight(target: Target): void {
    const field = this.field;
    const series = this.series;
    if (this.style !== 'bands' || !field || !series || !this.visible || !(field.max > 0)) return;
    const from = this.xOf(this.lastBar + 0.5);
    if (from === null) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const top = series.coordinateToPrice(0);
      const bottom = series.coordinateToPrice(mediaSize.height);
      if (top === null || bottom === null) return;
      const rowOf = (price: number) => Math.floor((price - field.priceMin) / field.step);
      const r0 = Math.max(0, rowOf(Math.min(top, bottom)));
      const r1 = Math.min(field.rows - 1, rowOf(Math.max(top, bottom)));
      const lut = heatPalette();
      const width = Math.min(120, mediaSize.width * 0.12);
      const profileX = mediaSize.width - width;
      const x0 = Math.max(0, from);
      let bars = 0;
      ctx.save();
      for (let r = r0; r <= r1; r++) {
        const open = field.liveLong[r] + field.liveShort[r];
        if (!(open > 0)) continue;
        const ya = series.priceToCoordinate(field.priceMin + r * field.step);
        const yb = series.priceToCoordinate(field.priceMin + (r + 1) * field.step);
        if (ya === null || yb === null) continue;
        const y = Math.min(ya, yb);
        const h = Math.max(1, Math.abs(ya - yb));
        const k = Math.max(1, Math.round(liqLevel(open, field.max) * 255)) * 4;
        const rgb = `${lut[k]}, ${lut[k + 1]}, ${lut[k + 2]}`;
        // The band goes on to the profile's column (only the buckets drawn as bands: the field holds them).
        const banded = field.heat[(field.cols - 1) * field.rows + r] > 0;
        if (banded && x0 < profileX - 2) {
          ctx.globalAlpha = this.opacity;
          ctx.fillStyle = `rgba(${rgb}, ${lut[k + 3] / 255})`;
          ctx.fillRect(x0, y, profileX - 2 - x0, h);
        }
        const w = Math.max(1, (open / field.max) * width);
        ctx.globalAlpha = Math.min(1, this.opacity + 0.2);
        ctx.fillStyle = `rgb(${rgb})`;
        ctx.fillRect(mediaSize.width - w, y, w, h);
        bars += 1;
      }
      ctx.restore();
      this.drawn = { ...this.drawn, profile: bars };
    });
  }

  /** The largest live clusters: a line from the last bar to the pane's right edge with the size over it. */
  private drawLevels(target: Target): void {
    const series = this.series;
    if (!this.field || !series || !this.visible || this.levels.length === 0) {
      this.drawn = { ...this.drawn, levels: 0 };
      return;
    }
    const from = this.xOf(this.lastBar + 0.5);
    if (from === null) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      let count = 0;
      if (from < mediaSize.width - 8) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, this.opacity + 0.2);
        ctx.font = `11px ${CHART_FONT}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 1;
        // Bands label only the largest cluster of each side that is in view; the levels come largest first.
        const labelled = new Set<string>();
        for (const level of this.levels) {
          const y = series.priceToCoordinate(level.price);
          if (y === null || y < 0 || y > mediaSize.height) continue;
          if (this.style === 'bands') {
            if (labelled.has(level.side)) continue;
            labelled.add(level.side);
          }
          const [r, g, b] = liqColor(level.level);
          const color = `rgb(${r}, ${g}, ${b})`;
          const line = Math.round(y) + 0.5;
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.moveTo(Math.max(0, from), line);
          ctx.lineTo(mediaSize.width, line);
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(level.text, mediaSize.width - 4, line - 2);
          count += 1;
        }
        ctx.restore();
      }
      this.drawn = { ...this.drawn, levels: count };
    });
  }
}

// ---------------------------------------------------------------------------
// Pivot level segments
// ---------------------------------------------------------------------------

export class PivotsPrimitive extends Primitive {
  private periods: PivotPeriod[] = [];
  private color = '#FF6D00';
  private width = 1;
  private labels = true;
  private prices = true;
  private format: (v: number) => string = String;
  private visible = true;
  private readonly views = [view('normal', (t) => this.draw(t))];

  set(periods: PivotPeriod[], opts: { color: string; width: number; labels: boolean; prices: boolean; visible: boolean; format: (v: number) => string }): void {
    this.periods = periods;
    this.color = opts.color;
    this.width = opts.width;
    this.labels = opts.labels;
    this.prices = opts.prices;
    this.visible = opts.visible;
    this.format = opts.format;
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Target): void {
    const series = this.series;
    if (!series || !this.visible) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.strokeStyle = this.color;
      ctx.fillStyle = this.color;
      ctx.lineWidth = this.width;
      ctx.font = `12px ${CHART_FONT}`;
      ctx.textBaseline = 'bottom';
      for (const period of this.periods) {
        const x1 = this.xOf(period.from);
        const x2 = this.xOf(period.to);
        if (x1 === null || x2 === null || x2 < 0 || x1 > mediaSize.width) continue;
        for (const [name, value] of Object.entries(period.levels)) {
          const y = series.priceToCoordinate(value);
          if (y === null || y < -20 || y > mediaSize.height + 20) continue;
          const yy = Math.round(y) + 0.5;
          ctx.beginPath();
          ctx.moveTo(x1, yy);
          ctx.lineTo(x2, yy);
          ctx.stroke();
          if (this.labels || this.prices) {
            const text = `${this.labels ? name : ''}${this.labels && this.prices ? ' ' : ''}${this.prices ? `(${this.format(value)})` : ''}`;
            ctx.fillText(text, x1 + 2, yy - 2);
          }
        }
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Pine plotshape shapes (triangles above / below the bar), TradingView geometry
// ---------------------------------------------------------------------------

interface ShapeSpec {
  values: number[];
  color: string;
  shape: 'triangleup' | 'triangledown';
  location: 'abovebar' | 'belowbar';
  size: 'tiny' | 'small' | 'normal' | 'large' | 'huge';
}

/** TradingView's PlotSymbolSize factors applied to a 25px base (decoded: chunk 2349, functions Pt / wt). */
const SHAPE_SIZE: Record<ShapeSpec['size'], number> = { tiny: 0.3 * 25, small: 0.6 * 25, normal: 25, large: 1.5 * 25, huge: 2 * 25 };

export class ShapesPrimitive extends Primitive {
  private shapes: ShapeSpec[] = [];
  private visible = true;
  private inverted = false;
  private readonly views = [view('top', (t) => this.draw(t))];

  set(shapes: ShapeSpec[], visible: boolean, inverted = false): void {
    this.shapes = shapes;
    this.visible = visible;
    this.inverted = inverted;
    this.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Target): void {
    const series = this.series;
    if (!series || !this.visible || this.shapes.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const s of this.shapes) {
        const range = this.visibleRange(s.values.length);
        if (!range) continue;
        // Decoded from TradingView (chunk 2349 Bs._updateRenderer, chunk 11551 PaneRendererTriangleApexUp/Down):
        // height = width = size; vertical offset = 1.5 x size away from the bar's high / low; apex-up shapes are
        // lifted by 2/3 of their height, apex-down shapes by 1/3.
        const o = Math.max(1, SHAPE_SIZE[s.size] ?? SHAPE_SIZE.small);
        const away = Math.round(1.5 * o);
        let h = s.location === 'abovebar' ? -away : away;
        if (this.inverted) h = -h;
        const a = Math.round(o / 3);
        ctx.fillStyle = s.color;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1;
        for (let i = range[0]; i <= range[1]; i++) {
          const v = s.values[i];
          if (!Number.isFinite(v)) continue;
          const x = this.xOf(i);
          const y = series.priceToCoordinate(v);
          if (x === null || y === null || x < -o || x > mediaSize.width + o) continue;
          const cx = Math.round(x) + 0.5;
          ctx.beginPath();
          if (s.shape === 'triangleup') {
            const top = Math.round(y + h - 2 * a);
            ctx.moveTo(cx, top);
            ctx.lineTo(cx + o / 2, top + o);
            ctx.lineTo(cx - o / 2, top + o);
          } else {
            const top = Math.round(y + h - a);
            ctx.moveTo(cx - o / 2, top);
            ctx.lineTo(cx + o / 2, top);
            ctx.lineTo(cx, top + o);
          }
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Price-axis labels, TradingView geometry
// ---------------------------------------------------------------------------

export interface AxisLabel {
  /** Series whose scale places the label. */
  series: AnySeries;
  value: number;
  lines: string[];
  background: string;
  color: string;
  /** Sort priority when labels collide: the main series keeps its place. */
  fixed?: boolean;
  /** A word beside the label, inside the pane ("Pre", "Post" of the pre- and post-market price). */
  tag?: string;
}

interface CrosshairState {
  /** y inside the pane, or null when the pointer is elsewhere. */
  y: number | null;
  text: string;
  plus: boolean;
}

const LABEL_H = 21;
const LINE_STEP = 14;
const PAD_LEFT = 9;
const PAD_RIGHT = 6;

function roundLeft(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + w, y);
  ctx.lineTo(x + r, y);
  ctx.arcTo(x, y, x, y + r, r);
  ctx.lineTo(x, y + h - r);
  ctx.arcTo(x, y + h, x + r, y + h, r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function roundRight(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

/**
 * The tick span Lightweight Charts picks for a price scale (its PriceTickSpanCalculator, decimal bases).
 * Needed to know which of its tick labels sit on a round level.
 */
function tickSpan(high: number, low: number, maxTickSpan: number, base: number): number {
  const EPS = 1e-14;
  const atLeast = (a: number, b: number) => b - a <= EPS;
  const minMove = base === 0 ? 0 : 1 / base;
  const calc = (dividers: number[]): number => {
    let span = Math.pow(10, Math.max(0, Math.ceil(Math.log10(high - low))));
    let index = 0;
    let c = dividers[0];
    while (atLeast(span, minMove) && span > minMove + EPS && atLeast(span, maxTickSpan * c) && atLeast(span, 1)) {
      span /= c;
      c = dividers[++index % dividers.length];
    }
    if (span <= minMove + EPS) span = minMove;
    span = Math.max(1, span);
    if (Math.abs(span - 1) <= EPS) {
      const fractional = [2, 2.5, 2];
      index = 0;
      c = fractional[0];
      while (atLeast(span, maxTickSpan * c) && span > minMove + EPS) {
        span /= c;
        c = fractional[++index % fractional.length];
      }
    }
    return span;
  };
  return Math.min(calc([2, 2.5, 2]), calc([2, 2, 2.5]), calc([2.5, 2, 2]));
}

interface MajorTicks {
  series: AnySeries;
  /** 1 / minMove of the series that formats the scale. */
  base: number;
  format: (price: number) => string;
  background: string;
  color: string;
}

/** Labels of one pane's right price axis: last values, the countdown and the crosshair price. */
export class AxisLabelsPrimitive extends Primitive {
  private labels: AxisLabel[] = [];
  private major: MajorTicks | null = null;
  private fontSize = 12;
  private avoidOverlap = true;
  private side: 'left' | 'right' = 'right';
  readonly crosshair: CrosshairState = { y: null, text: '', plus: false };
  private readonly axisViews = [view('normal', (t) => this.drawLabels(t)), view('top', (t) => this.drawCrosshair(t))];
  private readonly paneTopViews = [view('top', (t) => this.drawTags(t)), view('top', (t) => this.drawPlus(t))];
  /** Where the tags were last drawn, in pane pixels (for the checks). */
  private tagRects: Array<{ tag: string; x: number; y: number; w: number; h: number }> = [];

  setLabels(labels: AxisLabel[], opts: { fontSize: number; avoidOverlap: boolean; side: 'left' | 'right' }): void {
    this.labels = labels;
    this.fontSize = opts.fontSize;
    this.avoidOverlap = opts.avoidOverlap;
    this.side = opts.side;
    this.requestUpdate();
  }

  /**
   * TradingView prints the tick labels on round levels in bold (60,000 / 70,000 / 80,000 between
   * regular 2,000 steps). Lightweight Charts has one weight, so those labels are redrawn here.
   */
  setMajorTicks(major: MajorTicks | null): void {
    this.major = major;
    this.requestUpdate();
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.axisViews;
  }

  private drawMajorTicks(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const m = this.major;
    if (!m) return;
    const top = m.series.coordinateToPrice(0);
    const bottom = m.series.coordinateToPrice(height - 1);
    if (top === null || bottom === null) return;
    const high = Math.max(top, bottom);
    const low = Math.min(top, bottom);
    if (!(high > low) || !Number.isFinite(high) || !Number.isFinite(low)) return;
    // The library's own spacing: ticks at least 2.5 font sizes apart, none cut by the pane edges.
    const markHeight = Math.ceil(this.fontSize * 2.5);
    const span = tickSpan(high, low, ((high - low) * markHeight) / height, m.base);
    if (!(span > 0)) return;
    const round = Math.pow(10, Math.floor(Math.log10(span) + 1e-9) + 1);
    const edge = this.fontSize / 2;
    const right = this.side === 'right';
    const textX = right ? PAD_LEFT + 1 : width - PAD_LEFT - 1;
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.textAlign = right ? 'left' : 'right';
    let mod = high % span;
    if (mod < 0) mod += span;
    let previous: number | null = null;
    for (let price = high - mod; price > low; price -= span) {
      const y = m.series.priceToCoordinate(price);
      if (y === null) continue;
      if (previous !== null && Math.abs(y - previous) < markHeight) continue;
      if (y < edge || y > height - 1 - edge) continue;
      previous = y;
      if (Math.abs(price / round - Math.round(price / round)) > 1e-9) continue;
      const text = m.format(price);
      ctx.font = `${this.fontSize}px ${CHART_FONT}`;
      const regular = ctx.measureText(text).width;
      ctx.font = `bold ${this.fontSize}px ${CHART_FONT}`;
      const metrics = ctx.measureText(text.replace(/[2-9]/g, '0'));
      const bold = metrics.width;
      const w = Math.ceil(Math.max(regular, bold)) + 2;
      ctx.fillStyle = m.background;
      ctx.fillRect(right ? textX - 1 : textX - w + 1, Math.round(y) - this.fontSize + 2, w, this.fontSize * 2 - 4);
      ctx.fillStyle = m.color;
      ctx.fillText(text, textX, y + ((metrics.actualBoundingBoxAscent || 0) - (metrics.actualBoundingBoxDescent || 0)) / 2);
    }
    ctx.restore();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.paneTopViews;
  }

  /** The labels as boxes down the axis, moved apart where they would cover each other. */
  private layout(paneHeight: number): Array<{ label: AxisLabel; top: number; height: number }> {
    const boxes = this.labels
      .map((label) => {
        const y = label.series.priceToCoordinate(label.value);
        if (y === null || !Number.isFinite(y)) return null;
        const extra = label.lines.length - 1;
        const height = extra > 0 ? LABEL_H - 4 + LINE_STEP * extra : LABEL_H;
        // The first line is centred on the price; further lines hang below it.
        return { label, top: Math.round(y) - Math.floor(LABEL_H / 2) + (extra > 0 ? 2 : 0), height };
      })
      .filter((b): b is NonNullable<typeof b> => b !== null && b.top > -40 && b.top < paneHeight + 40);
    if (this.avoidOverlap && boxes.length > 1) {
      boxes.sort((p, q) => p.top - q.top);
      const anchor = boxes.findIndex((b) => b.label.fixed);
      const start = anchor < 0 ? 0 : anchor;
      for (let i = start + 1; i < boxes.length; i++) {
        const min = boxes[i - 1].top + boxes[i - 1].height + 1;
        if (boxes[i].top < min) boxes[i].top = min;
      }
      for (let i = start - 1; i >= 0; i--) {
        const max = boxes[i + 1].top - boxes[i].height - 1;
        if (boxes[i].top > max) boxes[i].top = max;
      }
    }
    return boxes;
  }

  /** The tags of the labels that have one, as last drawn: pane pixels. */
  tags(): Array<{ tag: string; x: number; y: number; w: number; h: number }> {
    return this.tagRects;
  }

  /**
   * A label's tag, inside the pane against the scale: TradingView's pane-side half of a price axis view (the word
   * right-aligned 8px from the scale in a box 4px wider on the other side, in the label's colours, at 12px type).
   */
  private drawTags(target: Target): void {
    this.tagRects = [];
    if (!this.labels.some((l) => l.tag)) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = `${this.fontSize}px ${CHART_FONT}`;
      ctx.textBaseline = 'middle';
      const pad = (this.fontSize / 12) * 4;
      const right = this.side === 'right';
      for (const { label, top, height } of this.layout(mediaSize.height)) {
        if (!label.tag) continue;
        const w = Math.ceil(ctx.measureText(label.tag).width) + Math.round(3 * pad);
        const x = right ? mediaSize.width - w : 0;
        ctx.fillStyle = label.background;
        if (right) roundLeft(ctx, x, top, w, height, 2);
        else roundRight(ctx, x, top, w, height, 2);
        ctx.fill();
        ctx.fillStyle = label.color;
        ctx.textAlign = right ? 'right' : 'left';
        ctx.fillText(label.tag, right ? mediaSize.width - 2 * pad : 2 * pad, top + LABEL_H / 2 + 0.5);
        this.tagRects.push({ tag: label.tag, x, y: top, w, h: height });
      }
    });
  }

  private drawLabels(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.drawMajorTicks(ctx, mediaSize.width, mediaSize.height);
      ctx.font = `${this.fontSize}px ${CHART_FONT}`;
      ctx.textBaseline = 'middle';
      const boxes = this.layout(mediaSize.height);
      for (const { label, top, height } of boxes) {
        const width = Math.ceil(Math.max(...label.lines.map((l) => ctx.measureText(l).width))) + PAD_LEFT + PAD_RIGHT;
        const x = this.side === 'right' ? 1 : mediaSize.width - 1 - width;
        ctx.fillStyle = label.background;
        if (this.side === 'right') roundRight(ctx, x, top, width, height, 2);
        else {
          ctx.beginPath();
          ctx.rect(x, top, width, height);
        }
        ctx.fill();
        ctx.fillStyle = label.color;
        ctx.textAlign = 'left';
        const first = top + (label.lines.length > 1 ? 8 : LABEL_H / 2) + 0.5;
        ctx.fillText(label.lines[0], x + PAD_LEFT, first);
        ctx.globalAlpha = 0.85;
        for (let i = 1; i < label.lines.length; i++) ctx.fillText(label.lines[i], x + PAD_LEFT, first + LINE_STEP * i);
        ctx.globalAlpha = 1;
      }
    });
  }

  private drawCrosshair(target: Target): void {
    const { y, text } = this.crosshair;
    if (y === null || !text) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = `${this.fontSize}px ${CHART_FONT}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const width = Math.ceil(ctx.measureText(text).width) + PAD_LEFT + PAD_RIGHT;
      const top = Math.round(y) - Math.floor(LABEL_H / 2);
      const x = this.side === 'right' ? 0 : mediaSize.width - width;
      ctx.fillStyle = '#303030';
      if (this.side === 'right') roundRight(ctx, x, top, width + 1, LABEL_H, 2);
      else {
        ctx.beginPath();
        ctx.rect(x, top, width, LABEL_H);
      }
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(text, x + PAD_LEFT + (this.side === 'right' ? 1 : 0), top + LABEL_H / 2 + 0.5);
    });
  }

  /** The "+" button that hangs off the crosshair label inside the pane. */
  private drawPlus(target: Target): void {
    const { y, plus } = this.crosshair;
    if (y === null || !plus || this.side !== 'right') return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const top = Math.round(y) - Math.floor(LABEL_H / 2);
      const w = 22;
      const x = mediaSize.width - w;
      ctx.fillStyle = '#303030';
      ctx.beginPath();
      ctx.moveTo(x + 2, top);
      ctx.lineTo(x + w, top);
      ctx.lineTo(x + w, top + LABEL_H);
      ctx.lineTo(x + 2, top + LABEL_H);
      ctx.arcTo(x, top + LABEL_H, x, top + LABEL_H - 2, 2);
      ctx.lineTo(x, top + 2);
      ctx.arcTo(x, top, x + 2, top, 2);
      ctx.closePath();
      ctx.fill();
      const cx = x + w / 2;
      const cy = top + LABEL_H / 2;
      ctx.strokeStyle = '#DBDBDB';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
      ctx.moveTo(cx - 3.5, cy);
      ctx.lineTo(cx + 3.5, cy);
      ctx.moveTo(cx, cy - 3.5);
      ctx.lineTo(cx, cy + 3.5);
      ctx.stroke();
    });
  }
}

// ---------------------------------------------------------------------------
// Repaint hook
// ---------------------------------------------------------------------------

/** Calls `onPaint` whenever the chart recalculates its views (scroll, zoom, price-scale drag, resize, data). */
export class PaintHook extends Primitive {
  constructor(private readonly onPaint: () => void) {
    super();
  }

  updateAllViews(): void {
    this.onPaint();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Dates of the future on the time axis
// ---------------------------------------------------------------------------

interface FutureAxisSource {
  /** Index of the last bar (-1: none). */
  lastIndex: () => number;
  /** Chart time (seconds, wall clock of the chart's zone) of bar `index`, also past the last bar. */
  timeAt: (index: number) => number;
  /** The axis' own label of a time of that weight (Year 0, Month 1, DayOfMonth 2, Time 3). */
  format: (time: number, type: number) => string;
  font: () => { size: number; family: string; color: string };
}

/** Lightweight Charts' tick weights, so the labels past the last bar thin out the way its own do. */
function tickWeight(t: number, prev: number): number {
  const a = new Date(t * 1000);
  const b = new Date(prev * 1000);
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return 70;
  if (a.getUTCMonth() !== b.getUTCMonth()) return 60;
  if (a.getUTCDate() !== b.getUTCDate()) return 50;
  const h = a.getUTCHours();
  const m = a.getUTCMinutes();
  if (m === 0 && h !== b.getUTCHours()) return h % 12 === 0 ? 33 : h % 6 === 0 ? 32 : h % 3 === 0 ? 31 : 30;
  if (m % 30 === 0) return 22;
  if (m % 5 === 0) return 21;
  return 20;
}

/**
 * TradingView writes the dates of the empty space right of the last bar on the time axis; Lightweight Charts only
 * labels bars that exist. This draws the missing labels there, in the axis' font, with its tick weights, chosen
 * together with the last real bars so they do not crowd the axis' own labels at the edge.
 */
export class FutureTimeAxisPrimitive extends Primitive {
  constructor(private readonly src: FutureAxisSource) {
    super();
  }

  private readonly axis = [
    view('normal', (target) => {
      const chart = this.chart;
      const last = this.src.lastIndex();
      if (!chart || last < 1) return;
      const ts = chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      if (!range || range.to <= last + 0.5) return;
      const spacing = ts.options().barSpacing;
      const font = this.src.font();
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        ctx.font = `${font.size}px ${font.family}`;
        // Lightweight Charts' own room per label: 8 characters of (fontSize + 4) * 5 / 8 pixels.
        const minGap = (font.size + 4) * 5;
        const step = Math.max(1, Math.ceil(minGap / Math.max(0.5, spacing)));
        // The real bars before the edge take part, so the first future label keeps its distance from theirs.
        const from = Math.max(1, last - step * 24);
        const to = Math.ceil(range.to);
        const marks: Array<{ i: number; w: number; t: number }> = [];
        let prev = this.src.timeAt(from - 1);
        for (let i = from; i <= to; i++) {
          const t = this.src.timeAt(i);
          marks.push({ i, w: tickWeight(t, prev), t });
          prev = t;
        }
        const chosen: number[] = [];
        const byWeight = [...marks].sort((a, b) => b.w - a.w || a.i - b.i);
        const picked: typeof marks = [];
        for (const m of byWeight) {
          if (chosen.some((i) => Math.abs(i - m.i) < step)) continue;
          chosen.push(m.i);
          picked.push(m);
        }
        // The axis writes its heaviest visible labels in bold (15:00 not bold beside 14:00: hours count as one).
        let heaviest = 0;
        let before = this.src.timeAt(Math.max(0, Math.floor(range.from)) - 1);
        for (let i = Math.max(0, Math.floor(range.from)); i <= last; i++) {
          const t = this.src.timeAt(i);
          heaviest = Math.max(heaviest, tickWeight(t, before));
          before = t;
        }
        if (heaviest > 30 && heaviest < 50) heaviest = 30;
        ctx.fillStyle = font.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const y = Math.round(mediaSize.height / 2);
        for (const m of picked) {
          if (m.i <= last) continue;
          ctx.font = `${m.w >= heaviest ? 'bold ' : ''}${font.size}px ${font.family}`;
          const x = ts.logicalToCoordinate(m.i as Logical);
          if (x === null || x < 0 || x > mediaSize.width) continue;
          const type = m.w >= 70 ? 0 : m.w >= 60 ? 1 : m.w >= 50 ? 2 : 3;
          ctx.fillText(this.src.format(m.t, type), x, y);
        }
      });
    }),
  ];

  timeAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.axis;
  }
}
