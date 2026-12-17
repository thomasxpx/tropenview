import type { XY } from '../geom';
import type { Prim } from '../render';
import type { BuildCtx } from '../registry';
import { registerTool } from '../registry';
import type { Env } from '../shapes';
import type { DPoint, Drawing, FibLevel } from '../types';
import { add, addScaled, arcPoints, flag, len, lerp, num, pointAt, reachOf, scale, str, stretch, sub, tvFill, xyOf } from './util';

/**
 * The Fibonacci tools of TradingView's "Gann and Fibonacci" flyout that are not a retracement: Fib channel, Fib time
 * zone, Fib speed resistance fan, Trend-based fib time, Fib circles, Fib spiral, Fib speed resistance arcs, Fib wedge
 * and Pitchfan. Geometry and defaults are from its line tool chunks (line-tool-fib-channel, -fib-timezone,
 * -fib-speed-resistance-fan, -trend-based-fib-time, -fib-circles, -fib-spiral, -fib-speed-resistance-arcs, -fib-wedge,
 * and LineToolPitchfan in line-tool-pitchfork).
 *
 * They all walk their levels in the order they are stored (`level1`, `level2`, ...) and fill between a shown level
 * and the shown one before it, in the later level's colour at the tool's transparency (`generateColor(.., .., true)`).
 */

const shownLevels = (levels: FibLevel[] | undefined): FibLevel[] => (levels ?? []).filter((l) => l.on);
const levelText = (c: BuildCtx, value: number): string => (c.s.coeffsAsPercents ? `${(value * 100).toFixed(2)}%` : String(value));
/** A level's fill: TradingView forces the transparency on any colour here (third argument of generateColor). */
const band = (color: string, transparency: number): string => tvFill(color.startsWith('#') ? color : toHexish(color), transparency);
function toHexish(color: string): string {
  const m = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!m) return color;
  return `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}
const label = (prims: Prim[], x: number, y: number, text: string, color: string, size: number, ax: -1 | 0 | 1, ay: -1 | 0 | 1, pad: [number, number] = [4, 0]): void => {
  prims.push({ k: 'label', x, y, lines: [text], size, color, ax, ay, pad, nohit: true });
};
const trendLine = (c: BuildCtx, a: XY, b: XY, ext = 0): void => {
  if (!flag(c.s.trendOn)) return;
  c.prims.push({ k: 'seg', a, b, ext, color: str(c.s.trendColor, '#808080'), width: num(c.s.trendWidth, 2), dash: num(c.s.trendStyle, 2) });
};

// --- Fib channel --------------------------------------------------------------------------------------------------

registerTool('fibChannel', {
  build(c) {
    const { s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1, p2] = pts;
    const levels = s.levels ?? [];
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    const ext = (s.extendLeft ? 1 : 0) | (s.extendRight ? 2 : 0);
    if (!p1) return;
    if (!p2) {
      // Until the third point is placed: the base line in the first level's colour.
      prims.push({ k: 'seg', a: p0, b: p1, ext, color: levels[0]?.color ?? '#808080', width, dash });
      return;
    }
    // Every level is the base line moved along the vector to the third point, `coeff` times.
    const norm = sub(p2, p0);
    const shown = shownLevels(levels);
    const reach = reachOf(env);
    const transparency = num(s.transparency, 80);
    const lines: Array<{ a: XY; b: XY; level: FibLevel }> = shown.map((level) => ({ a: addScaled(p0, norm, level.value), b: addScaled(p1, norm, level.value), level }));
    if (flag(s.fillOn)) {
      for (let i = 0; i + 1 < lines.length; i++) {
        const [a1, b1] = stretch(lines[i].a, lines[i].b, !!s.extendLeft, !!s.extendRight, reach);
        const [a2, b2] = stretch(lines[i + 1].a, lines[i + 1].b, !!s.extendLeft, !!s.extendRight, reach);
        prims.push({ k: 'path', pts: [a1, b1, b2, a2], closed: true, fill: band(lines[i].level.color, transparency), hitFill: true });
      }
    }
    for (const l of lines) {
      prims.push({ k: 'seg', a: l.a, b: l.b, ext, color: l.level.color, width, dash });
      const parts: string[] = [];
      if (flag(s.levelLabels)) parts.push(levelText(c, l.level.value));
      const [left, right] = l.a.x <= l.b.x ? [l.a, l.b] : [l.b, l.a];
      if (flag(s.levelPrices)) parts.push(`(${env.fmt(env.priceAt(left.y))})`);
      if (parts.length === 0) continue;
      // Beside the left end, or the right one (TradingView's horzLabelsAlign), 4px away.
      const atRight = num(s.labelH, 0) === 2;
      const at = atRight ? right : left;
      label(prims, at.x, at.y, parts.join(' '), l.level.color, num(s.fontSize, 12), atRight ? -1 : 1, 0);
    }
    c.out.info = { lines: lines.map((l) => ({ value: l.level.value, a: l.a, b: l.b })) };
  },
});

// --- Fib time zone, Trend-based fib time --------------------------------------------------------------------------

/** Vertical lines on the bars `base + coeff * span`, with their bands and the coefficient at the foot of each. */
function timeLevels(c: BuildCtx, base: number, span: number): void {
  const { s, env, prims } = c;
  const shown = shownLevels(s.levels).map((level) => ({ level, x: env.x(env.timeOf(Math.round(base + level.value * span))) }));
  const transparency = num(s.transparency, 80);
  if (flag(s.fillOn, false)) {
    for (let i = 1; i < shown.length; i++) {
      prims.push({
        k: 'path', closed: true, fill: band(shown[i].level.color, transparency), nohit: true,
        pts: [{ x: shown[i - 1].x, y: 0 }, { x: shown[i].x, y: 0 }, { x: shown[i].x, y: env.H }, { x: shown[i - 1].x, y: env.H }],
      });
    }
  }
  const v = num(s.labelV, 2);
  const h = num(s.labelH, 2);
  for (const { level, x } of shown) {
    prims.push({ k: 'seg', a: { x, y: -20 }, b: { x, y: env.H + 20 }, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) });
    if (!flag(s.levelLabels)) continue;
    // "Right" puts the text right of its line, "Bottom" at the foot of the pane.
    label(c.prims, x, v === 0 ? 0 : v === 1 ? env.H / 2 : env.H, String(level.value), level.color, 12, h === 0 ? 1 : h === 1 ? 0 : -1, v === 0 ? -1 : v === 1 ? 0 : 1, [2 + num(level.width, 2) / 2, 2]);
  }
  c.out.info = { xs: shown.map((l) => l.x), values: shown.map((l) => l.level.value) };
}

registerTool('fibTimeZone', {
  build(c) {
    const { d, env, pts } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    // With one point the zones are one bar wide (`l ? l.index - i.index : 1`).
    const base = env.idx(d.points[0].time);
    timeLevels(c, base, d.points[1] ? env.idx(d.points[1].time) - base : 1);
    if (p1) c.prims.push({ k: 'seg', a: p0, b: p1, color: str(c.s.trendColor, '#808080'), width: num(c.s.trendWidth, 1), dash: num(c.s.trendStyle, 2) });
  },
});

registerTool('fibTime', {
  build(c) {
    const { d, env, pts } = c;
    c.pointHandles();
    const [p0, p1, p2] = pts;
    if (!p1) return;
    trendLine(c, p0, p1);
    if (!p2) return;
    trendLine(c, p1, p2);
    const span = env.idx(d.points[1].time) - env.idx(d.points[0].time);
    if (Math.round(span) === 0) return;
    // The first move's length in bars, counted from the third point.
    timeLevels(c, env.idx(d.points[2].time), span);
  },
});

// --- Fib speed resistance fan -------------------------------------------------------------------------------------

registerTool('fibFan', {
  build(c) {
    const { d, s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const [A, B] = d.points;
    const reverse = !!s.reverse;
    // Price levels run from the second point's price (0) to the first one's (1); "Reverse" swaps the ends.
    const priceSpan = reverse ? B.price - A.price : A.price - B.price;
    const priceBase = reverse ? A.price : B.price;
    const hs = shownLevels(s.levels).map((level) => ({ level, y: env.y(priceBase + level.value * priceSpan) }));
    const i0 = env.idx(A.time);
    const i1 = env.idx(B.time);
    const barSpan = reverse ? i1 - i0 : i0 - i1;
    const barBase = reverse ? i0 : i1;
    const vs = shownLevels(s.levels2 as FibLevel[] | undefined).map((level) => ({ level, x: env.x(env.timeOf(Math.round(barBase + level.value * barSpan))) }));
    const left = Math.min(p0.x, p1.x);
    const right = Math.max(p0.x, p1.x);
    const top = Math.min(p0.y, p1.y);
    const bottom = Math.max(p0.y, p1.y);
    const grid = flag(s.gridOn);
    const gridLine = (a: XY, b: XY): void => {
      if (grid) prims.push({ k: 'seg', a, b, color: str(s.gridColor, 'rgba(21, 56, 153, 0.8)'), width: num(s.gridWidth, 1), dash: num(s.gridStyle, 0), nohit: true });
    };
    for (const { level, y } of hs) {
      gridLine({ x: left, y }, { x: right, y });
      if (flag(s.showLeft)) label(prims, left, y, String(level.value), level.color, 12, 1, 0, [5, 0]);
      if (flag(s.showRight)) label(prims, right, y, String(level.value), level.color, 12, -1, 0, [5, 0]);
    }
    for (const { level, x } of vs) {
      gridLine({ x, y: top }, { x, y: bottom });
      if (flag(s.showTop)) label(prims, x, top, String(level.value), level.color, 12, 0, 1, [0, 5]);
      if (flag(s.showBottom)) label(prims, x, bottom, String(level.value), level.color, 12, 0, -1, [0, 5]);
    }
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    const reach = reachOf(env);
    // The rays from the first point: through every price level on the second point's bar, and through every time
    // level at the second point's price. The wedge between two neighbours is filled in the later one's colour.
    const fan = (targets: Array<{ level: FibLevel; at: XY }>): void => {
      targets.forEach((t, i) => {
        if (i > 0 && fillOn) {
          const [, far1] = stretch(p0, t.at, false, true, reach);
          const [, far2] = stretch(p0, targets[i - 1].at, false, true, reach);
          prims.push({ k: 'path', pts: [p0, far1, far2], closed: true, fill: band(t.level.color, transparency), hitFill: true });
        }
      });
      for (const t of targets) prims.push({ k: 'seg', a: p0, b: t.at, ext: 2, color: t.level.color, width, dash });
    };
    fan(hs.map(({ level, y }) => ({ level, at: { x: p1.x, y } })));
    fan(vs.map(({ level, x }) => ({ level, at: { x, y: p1.y } })));
    c.out.info = { prices: hs.map((h) => ({ value: h.level.value, y: h.y })), bars: vs.map((v) => ({ value: v.level.value, x: v.x })) };
  },
});

// --- Fib circles, Fib speed resistance arcs, Fib wedge ------------------------------------------------------------

/** A ring between two closed outlines, as one polygon (the inner outline runs back). */
const ring = (outer: XY[], inner: XY[] | null): XY[] => (inner ? [...outer, ...[...inner].reverse()] : outer);

registerTool('fibCircles', {
  build(c) {
    const { s, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    // Ellipses around the middle of the two points; level 1 touches the box they span.
    const centre = lerp(p0, p1, 0.5);
    const rx = Math.abs(p1.x - p0.x) / 2;
    const ry = Math.abs(p1.y - p0.y) / 2;
    const shown = shownLevels(s.levels);
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    let inner: XY[] | null = null;
    const outlines: Prim[] = [];
    for (const level of shown) {
      const a = rx * level.value;
      const b = ry * level.value;
      if (a < 0.5 || b < 0.5) continue;
      const outline = arcPoints(centre, a, b, 0, Math.PI * 2, 0, 72);
      if (fillOn) prims.push({ k: 'path', pts: ring(outline, inner), closed: true, fill: band(level.color, transparency), hitFill: true });
      outlines.push({ k: 'path', pts: outline, closed: true, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) });
      if (flag(s.levelLabels)) label(outlines, centre.x, centre.y + b, levelText(c, level.value), level.color, 12, -1, 0);
      inner = outline;
    }
    prims.push(...outlines);
    trendLine(c, p0, p1);
    c.out.info = { centre, rx, ry, values: shown.map((l) => l.value) };
  },
});

registerTool('fibArcs', {
  build(c) {
    const { s, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    // Arcs around the first point; a level's radius is its coefficient times the distance to the second point. Half
    // circles on the second point's side, unless "Full circles" is on.
    const length = len(sub(p1, p0));
    const dir = p1.y >= p0.y ? 1 : -1;
    const full = flag(s.fullCircles, false);
    const from = full ? 0 : dir > 0 ? 0 : Math.PI;
    const to = full ? Math.PI * 2 : dir > 0 ? Math.PI : Math.PI * 2;
    const shown = shownLevels(s.levels);
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    let inner: XY[] | null = null;
    const outlines: Prim[] = [];
    for (const level of shown) {
      const r = Math.abs(length * level.value);
      if (r < 0.5) continue;
      const outline = arcPoints(p0, r, r, from, to, 0, full ? 72 : 48);
      if (fillOn) prims.push({ k: 'path', pts: ring(outline, inner), closed: true, fill: band(level.color, transparency), hitFill: true });
      outlines.push({ k: 'path', pts: outline, closed: full, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) });
      if (flag(s.levelLabels)) label(outlines, p0.x, p0.y + dir * r, levelText(c, level.value), level.color, 12, -1, 0);
      inner = outline;
    }
    prims.push(...outlines);
    trendLine(c, p0, p1);
    c.out.info = { radius: length, dir, values: shown.map((l) => l.value) };
  },
});

/** LineToolFibWedgeBase.setPoint / addPoint: the two edge points stay at the same distance from the centre. */
const wedgeDrag = (d: Drawing, id: number, p: DPoint, env: Env): boolean => {
  const pts = d.points;
  if (pts.length < 3 || id < 0 || id > 2) return false;
  pts[id] = p;
  const centre = xyOf(env, pts[0]);
  const follow = id === 2 ? 1 : 2;
  const lead = id === 2 ? 2 : 1;
  const radius = len(sub(xyOf(env, pts[lead]), centre));
  const dir = sub(xyOf(env, pts[follow]), centre);
  const l = len(dir);
  const unit = l > 0 ? scale(dir, 1 / l) : { x: 1, y: 0 };
  pts[follow] = pointAt(env, addScaled(centre, unit, radius));
  return true;
};
const wedgeComplete = (points: DPoint[], env: Env): DPoint[] => {
  if (points.length !== 3) return points;
  const centre = xyOf(env, points[0]);
  const radius = len(sub(xyOf(env, points[1]), centre));
  const dir = sub(xyOf(env, points[2]), centre);
  const l = len(dir);
  if (l === 0) return points;
  return [points[0], points[1], pointAt(env, addScaled(centre, dir, radius / l))];
};
/** The smaller angle between the two edges of a wedge, as canvas angles from..to. */
function wedgeAngles(p0: XY, p1: XY, p2: XY): [number, number] {
  const angleOf = (p: XY): number => {
    const a = Math.atan2(p.y - p0.y, p.x - p0.x);
    return a < 0 ? a + Math.PI * 2 : a;
  };
  let a1 = angleOf(p1);
  let a2 = angleOf(p2);
  if (a2 < a1) [a1, a2] = [a2, a1];
  if (a2 - a1 > Math.PI) [a1, a2] = [a2, a1 + Math.PI * 2];
  return [a1, a2];
}

// Sector (LineToolProjection): a wedge of one level, its two edges and arc in one colour, filled from the centre
// out with a gradient between two colours.
registerTool('projection', {
  build(c) {
    const { s, pts, prims, handles } = c;
    const [p0, p1, p2raw] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    const color = str(s.color, '#9C9C9C');
    const width = num(s.width, 2);
    if (!p2raw) {
      prims.push({ k: 'seg', a: p0, b: p1, color, width });
      return;
    }
    const radius = len(sub(p1, p0));
    const dir2 = sub(p2raw, p0);
    const p2 = addScaled(p0, dir2, radius / (len(dir2) || 1));
    if (!c.f.draft) handles.push({ id: 2, x: p2.x, y: p2.y });
    if (radius < 1) return;
    const [a1, a2] = wedgeAngles(p0, p1, p2);
    const arc = arcPoints(p0, radius, radius, a1, a2, 0, 48);
    if (flag(s.fillOn)) {
      prims.push({ k: 'path', pts: [p0, ...arc], closed: true, fill: str(s.fill, 'rgba(41, 98, 255, 0.2)'), radial: { c: p0, r0: 0, r1: radius, to: str(s.fill2, 'rgba(156, 39, 176, 0.2)') }, hitFill: true });
    }
    prims.push({ k: 'seg', a: p0, b: p1, color, width }, { k: 'seg', a: p0, b: p2, color, width }, { k: 'path', pts: arc, color, width });
    c.out.info = { radius, a1, a2 };
  },
  drag: (d, id, p, _at, env) => wedgeDrag(d, id, p, env),
  complete: (points, env) => wedgeComplete(points, env),
});

registerTool('fibWedge', {
  build(c) {
    const { s, pts, prims, handles } = c;
    const [p0, p1, p2raw] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    const color = str(s.trendColor, '#808080');
    const width = flag(s.trendOn) ? num(s.trendWidth, 2) : 0;
    const dash = num(s.trendStyle, 0);
    if (width > 0) prims.push({ k: 'seg', a: p0, b: p1, color, width, dash });
    if (!p2raw) return;
    // The second edge is as long as the first: the third point only gives its direction.
    const radius = len(sub(p1, p0));
    const dir2 = sub(p2raw, p0);
    const l2 = len(dir2) || 1;
    const p2 = addScaled(p0, dir2, radius / l2);
    if (width > 0) prims.push({ k: 'seg', a: p0, b: p2, color, width, dash });
    if (!c.f.draft) handles.push({ id: 2, x: p2.x, y: p2.y });
    if (radius < 1) return;
    // The arcs sweep the smaller angle between the two edges.
    const [a1, a2] = wedgeAngles(p0, p1, p2);
    const mid = (a1 + a2) / 2;
    const shown = shownLevels(s.levels);
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    let previous = 0;
    const outlines: Prim[] = [];
    for (const level of shown) {
      const r = Math.abs(radius * level.value);
      const outer = arcPoints(p0, r, r, a1, a2, 0, 40);
      if (fillOn) {
        const innerArc = previous > 0 ? arcPoints(p0, previous, previous, a1, a2, 0, 40).reverse() : [p0];
        prims.push({ k: 'path', pts: [...outer, ...innerArc], closed: true, fill: band(level.color, transparency), hitFill: true });
      }
      outlines.push({ k: 'path', pts: outer, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) });
      if (flag(s.levelLabels)) label(outlines, p0.x + Math.cos(mid) * r, p0.y + Math.sin(mid) * r, levelText(c, level.value), level.color, 12, -1, 0);
      previous = r;
    }
    prims.push(...outlines);
    c.out.info = { radius, a1, a2, values: shown.map((l) => l.value) };
  },
  drag: (d, id, p, _at, env) => wedgeDrag(d, id, p, env),
  complete: (points, env) => wedgeComplete(points, env),
});

// --- Fib spiral ---------------------------------------------------------------------------------------------------

const SPIRAL = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
/** TradingView's `_continiusFib`: the Fibonacci numbers joined by a curve (the fraction to the power 1.15). */
function continuousFib(v: number): number | null {
  const lo = Math.floor(v);
  const hi = Math.ceil(v);
  if (hi >= SPIRAL.length) return null;
  return SPIRAL[lo] + (SPIRAL[hi] - SPIRAL[lo]) * Math.pow(v - lo, 1.15);
}

registerTool('fibSpiral', {
  build(c) {
    const { s, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const color = str(s.color, '#00BCD4');
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    // The ray through the two points, then the spiral: a quarter turn per Fibonacci step, in units of a fifth of
    // the distance between the points.
    prims.push({ k: 'seg', a: p0, b: p1, ext: 2, color, width, dash });
    const d = sub(p1, p0);
    const length = len(d);
    if (length < 1) return;
    const rot = Math.atan2(d.y, d.x);
    const unit = length / 5;
    const turn = flag(s.counterclockwise, false) ? -1 : 1;
    const curve: XY[] = [p0];
    for (let i = 0; i < 50 * (SPIRAL.length - 1); i++) {
      const r = continuousFib(i / 50);
      if (r === null) break;
      const angle = rot + turn * i * (Math.PI / 100);
      curve.push({ x: p0.x + Math.cos(angle) * r * unit, y: p0.y + Math.sin(angle) * r * unit });
    }
    prims.push({ k: 'path', pts: curve, color, width, dash });
    c.out.info = { unit, turns: (curve.length - 1) / 200 };
  },
});

// --- Pitchfan -----------------------------------------------------------------------------------------------------

registerTool('pitchfan', {
  build(c) {
    const { s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1, p2] = pts;
    if (!p1) return;
    const color = str(s.medianColor, '#F23645');
    const width = num(s.medianWidth, 2);
    const dash = num(s.medianStyle, 0);
    // The median from the first point through the middle of the side; while the third point is missing, through the second.
    const middle = p2 ? lerp(p1, p2, 0.5) : p1;
    prims.push({ k: 'seg', a: p0, b: middle, ext: 2, color, width, dash });
    if (!p2) return;
    prims.push({ k: 'seg', a: p1, b: p2, color, width, dash });
    const half = scale(sub(p2, p1), 0.5);
    const reach = reachOf(env);
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    let previous = 0;
    const outlines: Prim[] = [];
    for (const level of shownLevels(s.levels)) {
      for (const side of [1, -1]) {
        // A ray from the first point through the side, `coeff` half sides from its middle.
        const target = addScaled(middle, half, side * level.value);
        if (fillOn) {
          const inner = addScaled(middle, half, side * previous);
          const [, far1] = stretch(p0, target, false, true, reach);
          const [, far2] = stretch(p0, inner, false, true, reach);
          prims.push({ k: 'path', pts: [p0, far1, far2], closed: true, fill: band(level.color, transparency), hitFill: true });
        }
        outlines.push({ k: 'seg', a: p0, b: target, ext: 2, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) });
      }
      previous = level.value;
    }
    prims.push(...outlines);
    c.out.info = { middle, half: add(half, { x: 0, y: 0 }) };
  },
});
