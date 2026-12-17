import { withOpacity } from '../../../lib/color';
import type { XY } from '../geom';
import type { Prim } from '../render';
import type { Env } from '../shapes';
import type { DPoint, DrawingStyle } from '../types';

/** Small helpers shared by the tool modules. */

export const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
export const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v ? v : fallback);
/** A checkbox of the style: on unless it was switched off (`fallback` for one that starts off). */
export const flag = (v: unknown, fallback = true): boolean => (v === undefined || v === null ? fallback : v !== false);

export const add = (a: XY, b: XY): XY => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: XY, b: XY): XY => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: XY, k: number): XY => ({ x: a.x * k, y: a.y * k });
/** a + b * k (TradingView's `addScaled`). */
export const addScaled = (a: XY, b: XY, k: number): XY => ({ x: a.x + b.x * k, y: a.y + b.y * k });
export const lerp = (a: XY, b: XY, t: number): XY => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const len = (a: XY): number => Math.hypot(a.x, a.y);

export const xyOf = (env: Env, p: DPoint): XY => ({ x: env.x(p.time), y: env.y(p.price) });
export const pointAt = (env: Env, at: XY, snap = false): DPoint => ({ time: env.timeAt(at.x, snap), price: env.priceAt(at.y) });

/**
 * TradingView's `generateColor(color, transparency)` (module 486770): a hex colour takes the tool's transparency
 * (0-100), any other colour keeps its own alpha.
 */
export function tvFill(color: string, transparency: number): string {
  if (!color.startsWith('#')) return color;
  return withOpacity(color, 1 - Math.max(0, Math.min(100, transparency)) / 100);
}

/** The end points of a→b made longer behind a (`back`) and beyond b (`forth`). */
export function stretch(a: XY, b: XY, back: boolean, forth: boolean, reach: number): [XY, XY] {
  const d = sub(b, a);
  const l = len(d);
  if (l === 0 || (!back && !forth)) return [a, b];
  const u = scale(d, 1 / l);
  return [back ? addScaled(a, u, -reach) : a, forth ? addScaled(b, u, reach) : b];
}

export const reachOf = (env: Env): number => (env.W + env.H) * 2;

/** The pieces of a text set along a line, as TradingView's label of the channels: above, on or under it, at an end or in the middle. */
export function alongLine(
  prims: Prim[],
  a: XY,
  b: XY,
  text: string[],
  s: DrawingStyle,
  o: { v: number; h: number; gap?: number }
): void {
  if (text.length === 0) return;
  const [left, right] = a.x <= b.x ? [a, b] : [b, a];
  const at = o.h === 0 ? left : o.h === 2 ? right : lerp(left, right, 0.5);
  const rot = Math.abs(right.x - left.x) < 1e-6 ? 0 : Math.atan((left.y - right.y) / (left.x - right.x));
  const size = num(s.fontSize, 14);
  prims.push({
    k: 'label', x: at.x, y: at.y, lines: text, size, color: str(s.textColor, '#2962FF'), bold: !!s.bold, italic: !!s.italic,
    ax: o.h === 0 ? -1 : o.h === 2 ? 1 : 0, ay: o.v === 0 ? 1 : o.v === 2 ? -1 : 0, pad: [0, o.gap ?? size / 3], rot: rot || undefined, nohit: true,
  });
}

/** A sampled curve as points (`f` over 0..1). */
export function sample(f: (t: number) => XY, steps: number): XY[] {
  const out: XY[] = [];
  for (let i = 0; i <= steps; i++) out.push(f(i / steps));
  return out;
}

/** An arc of an ellipse (radians, clockwise on screen from `from` to `to`), as points. */
export function arcPoints(c: XY, rx: number, ry: number, from: number, to: number, rot = 0, steps = 48): XY[] {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  return sample((t) => {
    const a = from + (to - from) * t;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    return { x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos };
  }, steps);
}
