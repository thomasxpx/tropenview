import { toHex, withOpacity } from '../../lib/color';
import { MINUS } from '../../lib/format';
import { XY, dist, extend, mid, signedToLine } from './geom';
import type { Handle, Prim } from './render';
import { TOOL_IMPLS } from './tools';
import { DPoint, Drawing, FIB_LEVELS, cloneDrawing, toolDef } from './types';

/**
 * What each tool looks like: its screen-space pieces, the anchors it shows
 * when selected, the labels it puts on the scales, and how an anchor drag
 * changes it. Geometry only: painting and hit testing live in render.ts.
 */

/** Chart mapping and formatting, supplied by the controller. */
export interface Env {
  x(time: number): number;
  y(price: number): number;
  /** Time under a pane x; `snap` rounds to the bar. */
  timeAt(x: number, snap: boolean): number;
  priceAt(y: number): number;
  /** The time `bars` bars later (fractions allowed). */
  shift(time: number, bars: number): number;
  W: number;
  H: number;
  barSpacing: number;
  fmt(price: number): string;
  /** Minimum price step (10^-precision). */
  tick: number;
  barsBetween(from: number, to: number): number;
  volume(from: number, to: number): number | null;
  fmtVolume(v: number): string;
  lastPrice: number | null;
  now: number;
  /** Pane background, the fill of the anchors. */
  bg: string;
  /** The chart's bars as drawn, oldest first. */
  bars: ReadonlyArray<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number }>;
  /** Fractional bar index of a time, and back. */
  idx(time: number): number;
  timeOf(index: number): number;
  /** Bar length in ms. */
  step: number;
  /** A time as the chart's time zone shows it: ms whose UTC fields read as the local date and time. */
  userTime(time: number): number;
  /** The interval is shorter than a day. */
  intraday: boolean;
  /** The chart's symbol id and interval, for the tools computed from bars of another interval. */
  symbol: string;
  interval: string;
}

export interface Flags {
  selected: boolean;
  hovered: boolean;
  draft: boolean;
  /** Its text is being written in the inline editor. */
  editing?: boolean;
  /** The part of it that is active (a table's cell: row, column). */
  part?: number[] | null;
}

interface AxisTag {
  value: number;
  color: string;
}

export interface Built {
  prims: Prim[];
  handles: Handle[];
  prices: AxisTag[];
  times: AxisTag[];
  /** Screen position of every stored point. */
  anchors: XY[];
  /** What a tool worked out from the chart's bars (the regression lines, a profile's rows): read by the UI check. */
  info?: Record<string, unknown>;
}

const BLUE = '#2962FF';
const DOWN = '#F23645';

const signed = (v: number, text: string): string => (v < 0 ? `${MINUS}${text}` : text);

function formatDuration(ms: number): string {
  const s = Math.abs(Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  if (m < 1440) {
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? `${h}h ${rest}m` : `${h}h`;
  }
  const d = Math.floor(m / 1440);
  const h = Math.round((m % 1440) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}

const group = (n: number): string => Math.round(n).toLocaleString('en-US');

function priceDelta(env: Env, from: number, to: number): string {
  const delta = to - from;
  const pct = from !== 0 ? (delta / Math.abs(from)) * 100 : 0;
  const ticks = env.tick > 0 ? Math.round(Math.abs(delta) / env.tick) : 0;
  return `${signed(delta, env.fmt(Math.abs(delta)))} (${signed(delta, Math.abs(pct).toFixed(2))}%) ${signed(delta, group(ticks))}`;
}

function barsText(env: Env, from: number, to: number): string {
  const bars = env.barsBetween(from, to);
  return `${signed(bars, String(Math.abs(bars)))} bars, ${formatDuration(to - from)}`;
}

/** Angle of a→b on screen, counter-clockwise from the horizontal, in degrees. */
function angleOf(a: XY, b: XY): number {
  return (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
}

function rectPath(x0: number, y0: number, x1: number, y1: number): XY[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

export function build(d: Drawing, env: Env, f: Flags): Built {
  const def = toolDef(d.tool);
  const s = d.style;
  const pts: XY[] = d.points.map((p) => ({ x: env.x(p.time), y: env.y(p.price) }));
  const out: Built = { prims: [], handles: [], prices: [], times: [], anchors: pts };
  if (!def || pts.length === 0 || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return out;
  const { prims, handles } = out;
  const { W, H } = env;
  const color = s.color ?? BLUE;
  const width = s.width ?? 2;
  const dash = s.lineStyle ?? 0;
  const active = f.selected || f.hovered || f.draft;
  const [a, b, c] = pts;
  const [A, B, C] = d.points;
  const pointHandles = (): void => pts.forEach((p, i) => handles.push({ id: i, x: p.x, y: p.y }));
  const lines = (d.text ?? '').trim() ? (d.text as string).split('\n') : [];
  const fontSize = s.fontSize ?? 14;
  const textColor = s.textColor ?? color;
  /** The drawing's own text, used by the line and shape tools. */
  const caption = (x: number, y: number, ax: -1 | 0 | 1, ay: -1 | 0 | 1, rot = 0, gap = 4): void => {
    if (lines.length === 0) return;
    prims.push({ k: 'label', x, y, lines, size: fontSize, color: textColor, bold: s.bold, italic: s.italic, ax, ay, pad: [0, gap], rot: rot || undefined, nohit: true });
  };
  const textH = s.textH ?? 1;
  const alignX: -1 | 0 | 1 = textH === 0 ? -1 : textH === 2 ? 1 : 0;
  const alignY: -1 | 0 | 1 = s.textV === 1 ? 0 : s.textV === 2 ? -1 : 1;
  const tag = (x: number, y: number, text: string, ax: -1 | 0 | 1, bg: string): void => {
    prims.push({ k: 'label', x, y, lines: [text], size: 12, color: '#FFFFFF', ax, ay: 0, bg, pad: [5, 2], radius: 3, nohit: true });
  };

  switch (d.tool) {
    case 'trendLine':
    case 'ray':
    case 'infoLine':
    case 'extendedLine':
    case 'arrow': {
      pointHandles();
      if (!b) break;
      const ext = (s.extendLeft ? 1 : 0) | (s.extendRight ? 2 : 0);
      prims.push({ k: 'seg', a, b, ext, color, width, dash, arrowA: s.leftEnd === 1, arrowB: s.rightEnd === 1 });
      if (s.midPoint) prims.push({ k: 'ellipse', c: mid(a, b), rx: 4, ry: 4, color, width: 1.5, fill: env.bg, nohit: true });
      if (s.priceLabels) {
        const leftFirst = a.x <= b.x;
        tag(a.x + (leftFirst ? -8 : 8), a.y, env.fmt(A.price), leftFirst ? 1 : -1, toHex(color));
        tag(b.x + (leftFirst ? 8 : -8), b.y, env.fmt(B.price), leftFirst ? -1 : 1, toHex(color));
      }
      if (s.stats && (active || s.alwaysStats)) {
        const pos = s.statsPos ?? 2;
        const at = pos === 1 ? mid(a, b) : (a.x <= b.x) === (pos === 0) ? a : b;
        prims.push({
          k: 'label',
          x: at.x + (pos === 0 ? -12 : pos === 1 ? 0 : 12),
          y: at.y + (pos === 1 ? 14 : 0),
          lines: [
            priceDelta(env, A.price, B.price),
            `${barsText(env, A.time, B.time)}, distance: ${Math.round(dist(a, b))} px`,
            `${signed(angleOf(a, b), Math.abs(angleOf(a, b)).toFixed(2))}°`,
          ],
          size: 12,
          color: textColor,
          ax: pos === 0 ? 1 : pos === 1 ? 0 : -1,
          ay: pos === 1 ? -1 : 0,
          bg: '#131313',
          border: '#303030',
          pad: [8, 5],
          radius: 4,
          nohit: true,
        });
      }
      if (lines.length) {
        let rot = Math.atan2(b.y - a.y, b.x - a.x);
        const flipped = rot > Math.PI / 2 || rot < -Math.PI / 2;
        if (rot > Math.PI / 2) rot -= Math.PI;
        if (rot < -Math.PI / 2) rot += Math.PI;
        // "Text alignment": left and right are the ends as they are on screen.
        const [first, last] = flipped ? [b, a] : [a, b];
        const at = textH === 0 ? first : textH === 2 ? last : mid(a, b);
        caption(at.x, at.y, alignX, alignY, rot, width / 2 + 3);
      }
      break;
    }
    case 'trendAngle': {
      pointHandles();
      if (!b) break;
      prims.push({ k: 'seg', a, b, color, width, dash });
      const radius = 32;
      prims.push({ k: 'seg', a, b: { x: a.x + radius + 28, y: a.y }, color, width: 1, dash: 1, nohit: true });
      const angle = angleOf(a, b);
      const arc: XY[] = [];
      const steps = Math.max(2, Math.ceil(Math.abs(angle) / 6));
      for (let i = 0; i <= steps; i++) {
        const t = ((angle * i) / steps / 180) * Math.PI;
        arc.push({ x: a.x + Math.cos(t) * radius, y: a.y - Math.sin(t) * radius });
      }
      prims.push({ k: 'path', pts: arc, color, width: 1, nohit: true });
      prims.push({ k: 'label', x: a.x + radius + 34, y: a.y, lines: [`${signed(angle, Math.abs(angle).toFixed(2))}°`], size: fontSize, color: textColor, ax: -1, ay: 0, nohit: true });
      break;
    }
    case 'hLine': {
      prims.push({ k: 'seg', a: { x: -20, y: a.y }, b: { x: W + 20, y: a.y }, color, width, dash });
      if (s.showPrice !== false) out.prices.push({ value: A.price, color: toHex(color) });
      caption(textH === 0 ? 8 : textH === 2 ? W - 8 : W / 2, a.y, alignX, alignY, 0, width / 2 + 3);
      handles.push({ id: 0, x: a.x > 16 && a.x < W - 16 ? a.x : W / 2, y: a.y, square: true });
      break;
    }
    case 'hRay': {
      prims.push({ k: 'seg', a, b: { x: Math.max(a.x, W + 20), y: a.y }, color, width, dash });
      if (s.showPrice !== false) out.prices.push({ value: A.price, color: toHex(color) });
      caption(textH === 0 ? Math.max(0, a.x) + 8 : textH === 2 ? W - 8 : (Math.max(0, a.x) + W) / 2, a.y, alignX, alignY, 0, width / 2 + 3);
      pointHandles();
      break;
    }
    case 'vLine': {
      prims.push({ k: 'seg', a: { x: a.x, y: -20 }, b: { x: a.x, y: H + 20 }, color, width, dash });
      if (s.showTime !== false) out.times.push({ value: A.time, color: toHex(color) });
      handles.push({ id: 0, x: a.x, y: a.y > 16 && a.y < H - 16 ? a.y : H / 2, square: true });
      break;
    }
    case 'crossLine': {
      prims.push({ k: 'seg', a: { x: -20, y: a.y }, b: { x: W + 20, y: a.y }, color, width, dash });
      prims.push({ k: 'seg', a: { x: a.x, y: -20 }, b: { x: a.x, y: H + 20 }, color, width, dash });
      if (s.showPrice !== false) out.prices.push({ value: A.price, color: toHex(color) });
      if (s.showTime !== false) out.times.push({ value: A.time, color: toHex(color) });
      pointHandles();
      break;
    }
    case 'parallelChannel': {
      if (!b || !c) {
        pointHandles();
        if (b) prims.push({ k: 'seg', a, b, color, width, dash });
        break;
      }
      const dy = channelOffset(a, b, c);
      const a2 = { x: a.x, y: a.y + dy };
      const b2 = { x: b.x, y: b.y + dy };
      const ext = (s.extendLeft ? 1 : 0) | (s.extendRight ? 2 : 0);
      const reach = (W + H) * 2;
      const [ea, eb] = extend(a, b, ext, reach);
      const [ea2, eb2] = extend(a2, b2, ext, reach);
      if (s.fillOn !== false && s.fill) prims.push({ k: 'path', pts: [ea, eb, eb2, ea2], closed: true, fill: s.fill, hitFill: true });
      prims.push({ k: 'seg', a, b, ext, color, width, dash });
      prims.push({ k: 'seg', a: a2, b: b2, ext, color, width, dash });
      if (s.midline !== false) {
        prims.push({
          k: 'seg', a: { x: a.x, y: a.y + dy / 2 }, b: { x: b.x, y: b.y + dy / 2 }, ext,
          color: s.midColor ?? color, width: s.midWidth ?? 1, dash: s.midStyle ?? 2,
        });
      }
      handles.push({ id: 0, x: a.x, y: a.y }, { id: 1, x: b.x, y: b.y }, { id: 2, x: a2.x, y: a2.y }, { id: 3, x: b2.x, y: b2.y });
      handles.push({ id: 4, ...mid(a2, b2), square: true }, { id: 5, ...mid(a, b), square: true });
      break;
    }
    case 'fibRetracement':
    case 'fibExtension': {
      pointHandles();
      if (!b) break;
      const extension = d.tool === 'fibExtension';
      const trendColor = s.trendColor ?? '#787B86';
      if (s.trendOn !== false) {
        // Dashed at the width of the levels, whatever its style control says (ref/tv/auth shot 46).
        prims.push({ k: 'seg', a, b, color: trendColor, width, dash: 2 });
        if (extension && c) prims.push({ k: 'seg', a: b, b: c, color: trendColor, width, dash: 2 });
      }
      if (extension && !c) break;
      const levels = (s.levels ?? FIB_LEVELS).filter((l) => l.on).sort((p, q) => p.value - q.value);
      let priceOf: (v: number) => number;
      let x0: number;
      let x1: number;
      if (extension) {
        const delta = (B.price - A.price) * (s.reverse ? -1 : 1);
        priceOf = (v) => C.price + delta * v;
        x0 = Math.min(b.x, c.x);
        x1 = Math.max(b.x, c.x);
        if (x1 - x0 < 8) {
          x0 = Math.min(a.x, x0);
          x1 = Math.max(a.x, x1);
        }
      } else {
        const from = s.reverse ? A.price : B.price;
        const to = s.reverse ? B.price : A.price;
        priceOf = (v) => from + (to - from) * v;
        x0 = Math.min(a.x, b.x);
        x1 = Math.max(a.x, b.x);
      }
      if (s.extendLeft) x0 = -20;
      if (s.extendRight) x1 = W + 20;
      const ys = levels.map((l) => env.y(priceOf(l.value)));
      if (s.fillOn !== false) {
        for (let i = 1; i < levels.length; i++) {
          if (!Number.isFinite(ys[i]) || !Number.isFinite(ys[i - 1])) continue;
          prims.push({ k: 'path', pts: rectPath(x0, ys[i - 1], x1, ys[i]), closed: true, fill: withOpacity(levels[i].color, 1 - Math.max(0, Math.min(100, typeof s.transparency === 'number' ? s.transparency : 80)) / 100), nohit: true });
        }
      }
      levels.forEach((l, i) => {
        const y = ys[i];
        if (!Number.isFinite(y)) return;
        prims.push({ k: 'seg', a: { x: x0, y }, b: { x: x1, y }, color: l.color, width, dash });
        const parts: string[] = [];
        if (s.levelLabels !== false) parts.push(String(l.value));
        if (s.levelPrices !== false) parts.push(`(${env.fmt(priceOf(l.value))})`);
        if (parts.length === 0) return;
        const inside = !!s.extendLeft;
        prims.push({
          k: 'label', x: inside ? 4 : x0 - 4, y: inside ? y - 2 : y, lines: [parts.join(' ')], size: s.fontSize ?? 12, color: l.color,
          ax: inside ? -1 : 1, ay: inside ? 1 : 0, nohit: true,
        });
      });
      break;
    }
    case 'longPosition':
    case 'shortPosition': {
      if (!b || !c) {
        pointHandles();
        break;
      }
      const long = d.tool === 'longPosition';
      const x0 = a.x;
      const x1 = b.x;
      const xm = (x0 + x1) / 2;
      const profit = s.profitColor ?? 'rgba(8, 153, 129, 0.2)';
      const stopFill = s.stopColor ?? 'rgba(242, 54, 69, 0.2)';
      prims.push({ k: 'path', pts: rectPath(x0, a.y, x1, b.y), closed: true, fill: profit, hitFill: true });
      prims.push({ k: 'path', pts: rectPath(x0, a.y, x1, c.y), closed: true, fill: stopFill, hitFill: true });
      prims.push({ k: 'seg', a: { x: x0, y: a.y }, b: { x: x1, y: a.y }, color, width: s.width ?? 1 });
      const entry = A.price;
      const reward = Math.abs(B.price - entry);
      const risk = Math.abs(C.price - entry);
      const account = s.accountSize ?? 1000;
      const riskAmount = (account * (s.risk ?? 25)) / 100;
      const qty = risk > 0 ? riskAmount / risk : 0;
      const ticks = (v: number): string => group(env.tick > 0 ? v / env.tick : 0);
      const money = (v: number): string => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      let pnl = 0;
      if (env.lastPrice !== null && env.now >= A.time) pnl = qty * (env.lastPrice - entry) * (long ? 1 : -1);
      if (active || s.alwaysStats) {
        const size = s.fontSize ?? 12;
        const fg = s.textColor ?? '#FFFFFF';
        const box = (y: number, ay: -1 | 0 | 1, text: string[], bg: string): void => {
          prims.push({ k: 'label', x: xm, y, lines: text, size, color: fg, ax: 0, ay, bg, pad: [6, 3], radius: 4, nohit: true });
        };
        const targetAbove = b.y < a.y;
        box(
          b.y + (targetAbove ? -4 : 4), targetAbove ? 1 : -1,
          [`Target: ${env.fmt(B.price)} (${entry ? ((reward / entry) * 100).toFixed(2) : '0.00'}%) ${ticks(reward)}, Amount: ${money(account + qty * reward)}`],
          toHex(profit)
        );
        box(
          c.y + (targetAbove ? 4 : -4), targetAbove ? -1 : 1,
          [`Stop: ${env.fmt(C.price)} (${entry ? ((risk / entry) * 100).toFixed(2) : '0.00'}%) ${ticks(risk)}, Amount: ${money(account - riskAmount)}`],
          toHex(stopFill)
        );
        box(
          a.y, 0,
          [
            `Open P&L: ${signed(pnl, money(Math.abs(pnl)))}, Qty: ${qty >= 100 ? group(qty) : Number(qty.toPrecision(4))}`,
            `Risk/Reward Ratio: ${risk > 0 ? Number((reward / risk).toFixed(2)) : 0}`,
          ],
          pnl > 0 ? toHex(profit) : pnl < 0 ? toHex(stopFill) : '#585858'
        );
      }
      if (s.priceLabels !== false) {
        out.prices.push({ value: B.price, color: toHex(profit) }, { value: C.price, color: toHex(stopFill) }, { value: entry, color: '#787B86' });
      }
      handles.push({ id: 0, x: x0, y: a.y }, { id: 1, x: x0, y: b.y, square: true }, { id: 2, x: x0, y: c.y, square: true }, { id: 3, x: x1, y: a.y, square: true });
      break;
    }
    case 'priceRange':
    case 'dateRange':
    case 'datePriceRange':
    case 'measure': {
      pointHandles();
      if (!b) break;
      const up = B.price >= A.price;
      let line = color;
      let fill = s.fillOn !== false ? s.fill : undefined;
      let labelBg = s.labelBg ?? '#585858';
      if (d.tool === 'measure') {
        line = up ? BLUE : DOWN;
        fill = up ? 'rgba(41, 98, 255, 0.2)' : 'rgba(242, 54, 69, 0.2)';
        labelBg = line;
      }
      const x0 = Math.min(a.x, b.x);
      const x1 = Math.max(a.x, b.x);
      const y0 = Math.min(a.y, b.y);
      const y1 = Math.max(a.y, b.y);
      const xm = (a.x + b.x) / 2;
      const ym = (a.y + b.y) / 2;
      if (fill) prims.push({ k: 'path', pts: rectPath(x0, y0, x1, y1), closed: true, fill, hitFill: true });
      const price = d.tool !== 'dateRange';
      const date = d.tool !== 'priceRange';
      if (d.tool === 'priceRange') {
        prims.push({ k: 'seg', a: { x: x0, y: a.y }, b: { x: x1, y: a.y }, color: line, width });
        prims.push({ k: 'seg', a: { x: x0, y: b.y }, b: { x: x1, y: b.y }, color: line, width });
      } else if (d.tool === 'dateRange') {
        prims.push({ k: 'seg', a: { x: a.x, y: y0 }, b: { x: a.x, y: y1 }, color: line, width });
        prims.push({ k: 'seg', a: { x: b.x, y: y0 }, b: { x: b.x, y: y1 }, color: line, width });
      }
      // The arrows are as wide as the borders, with a right-angled head of 10px wings (ref/tv/auth shot 46).
      const head = Math.min(10, Math.max(4, Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) / 3));
      if (price && Math.abs(b.y - a.y) > 2) prims.push({ k: 'seg', a: { x: xm, y: a.y }, b: { x: xm, y: b.y }, color: line, width, arrowB: true, head });
      if (date && Math.abs(b.x - a.x) > 2) prims.push({ k: 'seg', a: { x: a.x, y: ym }, b: { x: b.x, y: ym }, color: line, width, arrowB: true, head });
      const text: string[] = [];
      if (price) text.push(priceDelta(env, A.price, B.price));
      if (date) {
        text.push(barsText(env, A.time, B.time));
        const volume = env.volume(Math.min(A.time, B.time), Math.max(A.time, B.time));
        if (volume !== null) text.push(`Vol ${env.fmtVolume(volume)}`);
      }
      const above = d.tool === 'dateRange' ? false : up;
      prims.push({
        k: 'label', x: xm, y: above ? y0 - 6 : y1 + 6, lines: text, size: s.fontSize ?? 12, color: s.textColor ?? '#FFFFFF',
        // 20px a line in a box 5px higher and 19px wider than its text (ref/tv/auth shot 46).
        ax: 0, ay: above ? 1 : -1, bg: labelBg, pad: [9, 2.5], lh: 20, radius: 4, nohit: true, center: true,
      });
      break;
    }
    case 'brush':
    case 'highlighter': {
      const closed = d.tool === 'brush' && !!s.fillOn && pts.length > 2;
      prims.push({ k: 'path', pts, smooth: true, color, width, dash, closed, fill: closed ? s.fill : undefined, hitFill: closed });
      if (f.selected && pts.length > 1) handles.push({ id: -1, x: a.x, y: a.y }, { id: -1, x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
      break;
    }
    case 'arrowMarker': {
      pointHandles();
      if (!b) break;
      const length = dist(a, b);
      if (length < 1) break;
      const ux = (b.x - a.x) / length;
      const uy = (b.y - a.y) / length;
      const head = Math.min(length * 0.5, Math.max(12, length * 0.3));
      const half = head * 0.48;
      const stem = Math.max(1.5, half * 0.36);
      const base = { x: b.x - ux * head, y: b.y - uy * head };
      const off = (p: XY, k: number): XY => ({ x: p.x - uy * k, y: p.y + ux * k });
      prims.push({ k: 'path', pts: [a, off(base, stem), off(base, half), b, off(base, -half), off(base, -stem)], closed: true, fill: color, hitFill: true });
      if (lines.length) caption(a.x, a.y + (uy <= 0 ? 6 : -6), 0, uy <= 0 ? -1 : 1, 0, 0);
      break;
    }
    case 'arrowUp':
    case 'arrowDown': {
      // The tip sits on the point; the body points away from it.
      const k = d.tool === 'arrowUp' ? 1 : -1;
      const shapeAt = (px: number, py: number): XY => ({ x: a.x + px, y: a.y + py * k });
      prims.push({
        k: 'path', closed: true, fill: color, hitFill: true,
        pts: [shapeAt(0, 0), shapeAt(8, 9), shapeAt(3.5, 9), shapeAt(3.5, 19), shapeAt(-3.5, 19), shapeAt(-3.5, 9), shapeAt(-8, 9)],
      });
      if (lines.length) caption(a.x, a.y + 22 * k, 0, k === 1 ? -1 : 1, 0, 0);
      handles.push({ id: 0, x: a.x, y: a.y + 9.5 * k });
      break;
    }
    case 'rectangle': {
      if (!b) {
        pointHandles();
        break;
      }
      const x0 = s.extendLeft ? -20 : Math.min(a.x, b.x);
      const x1 = s.extendRight ? W + 20 : Math.max(a.x, b.x);
      prims.push({ k: 'path', pts: rectPath(x0, a.y, x1, b.y), closed: true, color, width, dash, fill: s.fillOn !== false ? s.fill : undefined, hitFill: true });
      caption((a.x + b.x) / 2, (a.y + b.y) / 2, 0, 0, 0, 0);
      handles.push({ id: 0, x: a.x, y: a.y }, { id: 1, x: b.x, y: a.y }, { id: 2, x: b.x, y: b.y }, { id: 3, x: a.x, y: b.y });
      const xm = (a.x + b.x) / 2;
      const ym = (a.y + b.y) / 2;
      handles.push({ id: 4, x: xm, y: a.y, square: true }, { id: 5, x: b.x, y: ym, square: true }, { id: 6, x: xm, y: b.y, square: true }, { id: 7, x: a.x, y: ym, square: true });
      break;
    }
    case 'circle': {
      pointHandles();
      if (!b) break;
      const r = dist(a, b);
      prims.push({ k: 'ellipse', c: a, rx: r, ry: r, color, width, dash, fill: s.fillOn !== false ? s.fill : undefined, hitFill: true });
      caption(a.x, a.y, 0, 0, 0, 0);
      break;
    }
    case 'ellipse': {
      if (!b) {
        pointHandles();
        break;
      }
      const m = mid(a, b);
      const rx = dist(a, b) / 2;
      const ry = c ? Math.abs(signedToLine(c, a, b)) : rx / 2;
      const rot = Math.atan2(b.y - a.y, b.x - a.x);
      prims.push({ k: 'ellipse', c: m, rx, ry, rot, color, width, dash, fill: s.fillOn !== false ? s.fill : undefined, hitFill: true });
      caption(m.x, m.y, 0, 0, 0, 0);
      const nx = -Math.sin(rot) * ry;
      const ny = Math.cos(rot) * ry;
      handles.push({ id: 0, x: a.x, y: a.y }, { id: 1, x: b.x, y: b.y }, { id: 2, x: m.x + nx, y: m.y + ny }, { id: 3, x: m.x - nx, y: m.y - ny });
      break;
    }
    case 'triangle': {
      pointHandles();
      if (!b) break;
      if (!c) prims.push({ k: 'seg', a, b, color, width, dash });
      else prims.push({ k: 'path', pts, closed: true, color, width, dash, fill: s.fillOn !== false ? s.fill : undefined, hitFill: true });
      break;
    }
    case 'path': {
      pointHandles();
      if (pts.length > 1) prims.push({ k: 'path', pts, color, width, dash, arrowA: s.leftEnd === 1, arrowB: s.rightEnd === 1 });
      break;
    }
    case 'polyline': {
      pointHandles();
      if (pts.length < 2) break;
      const closed = !f.draft && pts.length > 2;
      prims.push({ k: 'path', pts, closed, color, width, dash, fill: closed && s.fillOn !== false ? s.fill : undefined, hitFill: closed });
      break;
    }
    case 'text': {
      prims.push({
        k: 'label', x: a.x, y: a.y, lines: lines.length ? lines : [' '], size: fontSize, color: textColor, bold: s.bold, italic: s.italic, ax: -1, ay: -1,
        bg: s.bgOn ? s.bg : undefined, border: s.borderOn ? s.border : undefined, pad: [6, 4], radius: 2,
      });
      pointHandles();
      break;
    }
    case 'note': {
      const r = 8;
      prims.push({ k: 'ellipse', c: a, rx: r, ry: r, fill: color, color: '#FFFFFF', width: 1, hitFill: true });
      for (const dy of [-2.5, 0.5, 3.5]) prims.push({ k: 'seg', a: { x: a.x - 3.5, y: a.y + dy }, b: { x: a.x + 3.5, y: a.y + dy }, color: '#FFFFFF', width: 1, nohit: true });
      if (active && lines.length) {
        prims.push({
          k: 'label', x: a.x + 14, y: a.y - 12, lines, size: fontSize, color: textColor, bold: s.bold, italic: s.italic, ax: -1, ay: 1,
          bg: s.bgOn !== false ? s.bg : undefined, border: s.borderOn !== false ? s.border : undefined, pad: [8, 5], radius: 4, nohit: true,
        });
      }
      break;
    }
    case 'priceNote': {
      pointHandles();
      if (!b) break;
      prims.push({ k: 'seg', a, b, color, width, dash });
      prims.push({ k: 'ellipse', c: a, rx: 3, ry: 3, fill: color, nohit: true });
      prims.push({
        k: 'label', x: b.x, y: b.y, lines: [env.fmt(A.price)], size: s.fontSize ?? 12, color: s.textColor ?? '#FFFFFF', ax: b.x >= a.x ? -1 : 1, ay: 0,
        bg: s.bg ?? color, pad: [6, 3], radius: 3,
      });
      break;
    }
    case 'callout': {
      const at = b ?? { x: a.x + 60, y: a.y - 40 };
      prims.push({
        k: 'label', x: at.x, y: at.y, lines: lines.length ? lines : [' '], size: fontSize, color: textColor, bold: s.bold, italic: s.italic, ax: 0, ay: 0,
        bg: s.bgOn !== false ? s.bg : undefined, border: s.borderOn !== false ? s.border : undefined, pad: [10, 6], radius: 8, tail: a,
      });
      pointHandles();
      break;
    }
    case 'priceLabel': {
      prims.push({
        k: 'label', x: a.x + 14, y: a.y - 14, lines: [env.fmt(A.price)], size: fontSize, color: textColor, bold: true, ax: -1, ay: 1,
        bg: s.bgOn !== false ? s.bg : undefined, border: s.borderOn !== false ? s.border : undefined, pad: [8, 4], radius: 4, tail: a,
      });
      pointHandles();
      break;
    }
    case 'emoji': {
      prims.push({ k: 'label', x: a.x, y: a.y, lines: [d.text || '🙂'], size: s.fontSize ?? 32, color: '#FFFFFF', ax: 0, ay: 0 });
      if (f.selected) handles.push({ id: -1, x: a.x, y: a.y + (s.fontSize ?? 32) * 0.75 });
      break;
    }
    default: {
      const impl = TOOL_IMPLS.get(d.tool);
      if (impl) impl.build({ d, def, s, env, f, pts, out, prims, handles, active, pointHandles, lines });
      else pointHandles();
    }
  }

  // A selected drawing shows its anchors on the scales as well.
  if (f.selected && out.prices.length === 0 && !['vLine', 'emoji', 'brush', 'highlighter'].includes(d.tool)) {
    const seen = new Set<number>();
    for (const p of d.points.slice(0, 4)) {
      if (seen.has(p.price)) continue;
      seen.add(p.price);
      out.prices.push({ value: p.price, color: BLUE });
    }
  }
  if (f.selected && out.times.length === 0 && !['hLine', 'emoji', 'brush', 'highlighter'].includes(d.tool)) {
    const seen = new Set<number>();
    for (const p of d.points.slice(0, 4)) {
      if (seen.has(p.time)) continue;
      seen.add(p.time);
      out.times.push({ value: p.time, color: BLUE });
    }
  }
  return out;
}

/** Vertical px between the channel's base line a→b and its parallel through c. */
function channelOffset(a: XY, b: XY, c: XY): number {
  if (Math.abs(b.x - a.x) < 1e-6) return c.y - a.y;
  const t = (c.x - a.x) / (b.x - a.x);
  return c.y - (a.y + (b.y - a.y) * t);
}

/** Points a tool derives once its clicks are placed (third ellipse anchor, position box, channel width). */
export function completePoints(tool: string, points: DPoint[], env: Env, circle = false): DPoint[] {
  const xy = (p: DPoint): XY => ({ x: env.x(p.time), y: env.y(p.price) });
  if (tool === 'ellipse' && points.length === 2) {
    const a = xy(points[0]);
    const b = xy(points[1]);
    const m = mid(a, b);
    const rot = Math.atan2(b.y - a.y, b.x - a.x);
    // Shift held (TradingView: "Circle = Ellipse + Shift"): the second radius equals the first.
    const ry = dist(a, b) / (circle ? 2 : 4);
    return [...points, { time: env.timeAt(m.x - Math.sin(rot) * ry, false), price: env.priceAt(m.y + Math.cos(rot) * ry) }];
  }
  if ((tool === 'longPosition' || tool === 'shortPosition') && points.length === 1) {
    const entry = points[0];
    const y = env.y(entry.price);
    const span = Math.max(24, env.H * 0.12);
    const k = tool === 'longPosition' ? -1 : 1;
    const bars = Math.max(5, Math.round((env.W * 0.18) / Math.max(0.5, env.barSpacing)));
    const end = env.shift(entry.time, bars);
    return [entry, { time: end, price: env.priceAt(y + span * k) }, { time: end, price: env.priceAt(y - span * k) }];
  }
  if (tool === 'parallelChannel' && points.length === 3) {
    const [a, b, c] = points.map(xy);
    return [points[0], points[1], { time: points[0].time, price: env.priceAt(a.y + channelOffset(a, b, c)) }];
  }
  const impl = TOOL_IMPLS.get(tool);
  if (impl?.complete) return impl.complete(points, env, circle);
  return points;
}

/**
 * The drawing after anchor `id` was dragged to `p` (the pointer as a chart
 * point, `at` in px). `start` is the drawing as it was when the drag began.
 */
export function dragHandle(start: Drawing, id: number, p: DPoint, at: XY, env: Env, circle = false): Drawing {
  const d = cloneDrawing(start);
  const pts = d.points;
  const xy = (q: DPoint): XY => ({ x: env.x(q.time), y: env.y(q.price) });
  switch (d.tool) {
    case 'rectangle': {
      if (pts.length < 2) break;
      if (id === 0) pts[0] = p;
      else if (id === 1) {
        pts[1].time = p.time;
        pts[0].price = p.price;
      } else if (id === 2) pts[1] = p;
      else if (id === 3) {
        pts[0].time = p.time;
        pts[1].price = p.price;
      } else if (id === 4) pts[0].price = p.price;
      else if (id === 5) pts[1].time = p.time;
      else if (id === 6) pts[1].price = p.price;
      else if (id === 7) pts[0].time = p.time;
      break;
    }
    case 'parallelChannel': {
      if (pts.length < 3) {
        if (pts[id]) pts[id] = p;
        break;
      }
      const a = xy(pts[0]);
      const b = xy(pts[1]);
      const dy = xy(pts[2]).y - a.y;
      const py = env.y(p.price);
      const onBase = (x: number): number => (Math.abs(b.x - a.x) < 1e-6 ? a.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x));
      if (id === 0) {
        pts[0] = p;
        pts[2] = { time: p.time, price: env.priceAt(py + dy) };
      } else if (id === 1) {
        pts[1] = p;
      } else if (id === 2) {
        pts[0] = { time: p.time, price: env.priceAt(py - dy) };
        pts[2] = { time: p.time, price: p.price };
      } else if (id === 3) {
        pts[1] = { time: p.time, price: env.priceAt(py - dy) };
      } else if (id === 4) {
        pts[2] = { time: pts[0].time, price: env.priceAt(a.y + (at.y - onBase(at.x))) };
      } else if (id === 5) {
        const shift = at.y - onBase(at.x);
        pts[0].price = env.priceAt(a.y + shift);
        pts[1].price = env.priceAt(b.y + shift);
        pts[2] = { time: pts[0].time, price: env.priceAt(a.y + dy) };
      }
      break;
    }
    case 'ellipse': {
      if (pts.length < 3) {
        if (pts[id]) pts[id] = p;
        break;
      }
      if (id === 0 || id === 1) {
        const kept = Math.abs(signedToLine(xy(pts[2]), xy(pts[0]), xy(pts[1])));
        pts[id] = p;
        const a = xy(pts[0]);
        const b = xy(pts[1]);
        const m = mid(a, b);
        const rot = Math.atan2(b.y - a.y, b.x - a.x);
        const ry = circle ? dist(a, b) / 2 : kept;
        pts[2] = { time: env.timeAt(m.x - Math.sin(rot) * ry, false), price: env.priceAt(m.y + Math.cos(rot) * ry) };
      } else {
        pts[2] = { time: env.timeAt(at.x, false), price: env.priceAt(at.y) };
      }
      break;
    }
    case 'longPosition':
    case 'shortPosition': {
      if (pts.length < 3) break;
      const long = d.tool === 'longPosition';
      const entry = pts[0].price;
      const step = env.tick > 0 ? env.tick : Math.abs(entry) * 1e-6;
      if (id === 0) {
        const delta = p.price - entry;
        pts[0].price = p.price;
        if (p.time < pts[1].time) pts[0].time = p.time;
        pts[1].price += delta;
        pts[2].price += delta;
      } else if (id === 1) {
        pts[1].price = long ? Math.max(p.price, entry + step) : Math.min(p.price, entry - step);
      } else if (id === 2) {
        pts[2].price = long ? Math.min(p.price, entry - step) : Math.max(p.price, entry + step);
      } else if (id === 3 && p.time > pts[0].time) {
        pts[1].time = p.time;
        pts[2].time = p.time;
      }
      break;
    }
    default: {
      const impl = TOOL_IMPLS.get(d.tool);
      if (impl?.drag && impl.drag(d, id, p, at, env, circle, start)) break;
      if (pts[id]) pts[id] = p;
    }
  }
  return d;
}

/**
 * Tools whose points TradingView keeps on the horizontal, the vertical or a 45° diagonal from their neighbour while
 * Shift is held (the tools with `snapTo45DegreesAvailable`); the rectangle becomes a square instead.
 */
const SNAP_LINE = new Set(['trendLine', 'ray', 'infoLine', 'extendedLine', 'arrow', 'trendAngle', 'parallelChannel', 'arrowMarker', 'priceNote', 'circle', 'ellipse']);

export interface ShiftSnap {
  from: XY;
  snap: 'line' | 'square';
}

/** Shift while a tool is being placed: what the next point is measured from, or null when Shift does not constrain it. */
export function shiftSnapDraft(tool: string, placed: DPoint[], env: Env): ShiftSnap | null {
  if (placed.length !== 1 || (tool !== 'rectangle' && !SNAP_LINE.has(tool))) return null;
  return { from: { x: env.x(placed[0].time), y: env.y(placed[0].price) }, snap: tool === 'rectangle' ? 'square' : 'line' };
}

/** Shift while anchor `id` of a drawing is dragged. */
export function shiftSnapHandle(start: Drawing, id: number, env: Env): ShiftSnap | null {
  const pts = start.points;
  if (pts.length < 2) return null;
  const a = { x: env.x(pts[0].time), y: env.y(pts[0].price) };
  const b = { x: env.x(pts[1].time), y: env.y(pts[1].price) };
  if (start.tool === 'rectangle') {
    // Corners 0 and 2 are the stored points, 1 and 3 the other diagonal: each is measured from the opposite corner.
    const opposite = [b, { x: a.x, y: b.y }, a, { x: b.x, y: a.y }][id];
    return opposite ? { from: opposite, snap: 'square' } : null;
  }
  if (!SNAP_LINE.has(start.tool) || id > 1) return null;
  return { from: id === 0 ? b : a, snap: 'line' };
}

/** The drawing moved by whole bars and px (a drag of its body). */
export function translate(start: Drawing, bars: number, dy: number, env: Env): Drawing {
  const d = cloneDrawing(start);
  const impl = TOOL_IMPLS.get(start.tool);
  if (impl?.move && impl.move(d, start, bars, dy, env)) return d;
  d.points = start.points.map((p) => ({ time: bars === 0 ? p.time : env.shift(p.time, bars), price: dy === 0 ? p.price : env.priceAt(env.y(p.price) + dy) }));
  return d;
}
