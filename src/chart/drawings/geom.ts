/** Screen-space geometry for drawing, hit testing and anchor dragging. Pure, CSS pixels. */

export interface XY {
  x: number;
  y: number;
}

export const dist = (a: XY, b: XY): number => Math.hypot(a.x - b.x, a.y - b.y);

export const mid = (a: XY, b: XY): XY => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Distance from p to the segment ab. */
export function pointToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Signed distance from p to the infinite line through ab (positive on the right-hand side in screen space). */
export function signedToLine(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  if (l === 0) return dist(p, a);
  return ((p.x - a.x) * dy - (p.y - a.y) * dx) / l;
}

/**
 * The segment a→b made longer: bit 1 extends it behind a, bit 2 beyond b.
 * `reach` is how far in px (a pane diagonal is enough).
 */
export function extend(a: XY, b: XY, ext: number, reach: number): [XY, XY] {
  if (!ext) return [a, b];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  if (l === 0) return [a, b];
  const ux = dx / l;
  const uy = dy / l;
  return [
    ext & 1 ? { x: a.x - ux * reach, y: a.y - uy * reach } : a,
    ext & 2 ? { x: b.x + ux * reach, y: b.y + uy * reach } : b,
  ];
}

/** Liang–Barsky: the part of ab inside the box, or null. Keeps far-away coordinates out of the canvas. */
export function clipSegment(a: XY, b: XY, left: number, top: number, right: number, bottom: number): [XY, XY] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, a.x - left],
    [dx, right - a.x],
    [-dy, a.y - top],
    [dy, bottom - a.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  if (t0 > t1) return null;
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy },
  ];
}

export function pointToPolyline(p: XY, pts: XY[], closed = false): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return dist(p, pts[0]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, pointToSegment(p, pts[i - 1], pts[i]));
  if (closed) best = Math.min(best, pointToSegment(p, pts[pts.length - 1], pts[0]));
  return best;
}

/** Ray casting. */
export function inPolygon(p: XY, poly: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Ramer–Douglas–Peucker, for freehand strokes. */
export function simplify<T extends XY>(pts: T[], eps: number): T[] {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop() as [number, number];
    let max = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = pointToSegment(pts[i], pts[from], pts[to]);
      if (d > max) {
        max = d;
        at = i;
      }
    }
    if (at >= 0 && max > eps) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/**
 * Shift held on a line: TradingView's snapPoint45Degree. The point goes on the horizontal, the vertical or a 45°
 * diagonal through `from`, whichever is nearest. `bar` puts an x on a bar; the diagonal keeps |dy| equal to that |dx|.
 */
export function snap45(from: XY, to: XY, bar: (x: number) => number): XY {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const sector = Math.abs(Math.round((Math.atan2(dx, dy) / Math.PI) * 4));
  if (sector === 2) return { x: to.x, y: from.y };
  if (sector === 0 || sector === 4) return { x: from.x, y: to.y };
  const reach = Math.hypot(dx, dy) / Math.SQRT2;
  const x = bar(from.x + reach * (dx < 0 ? -1 : 1));
  return { x, y: from.y + Math.abs(x - from.x) * (dy < 0 ? -1 : 1) };
}

/** Shift held on a rectangle corner: a square on the longer side of the drag (TradingView's rectangle snapPoint45Degree). */
export function snapSquare(from: XY, to: XY, bar: (x: number) => number): XY {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const x = bar(from.x + side * (dx < 0 ? -1 : 1));
  return { x, y: from.y + Math.abs(x - from.x) * (dy < 0 ? -1 : 1) };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
