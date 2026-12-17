import type { XY } from '../geom';
import type { Env } from '../shapes';
import type { Prim } from '../render';
import { registerTool } from '../registry';
import type { Drawing } from '../types';
import { add, addScaled, flag, len, lerp, num, pointAt, sample, scale, str, sub, xyOf } from './util';

/**
 * The shapes of TradingView's flyout that are not a plain polygon: Rotated rectangle, Arc, Curve and Double curve
 * (ref/tv/code/kit/drawings/src/linetoolrotatedrectangle.js, linetoolarc.js, linetoolbezierquadro.js,
 * linetoolbeziercubic.js; the curves' handles are module 736497).
 */

/** How far `p` is from the line a→b, positive on the side of the normal (-dy, dx). */
function signedDistance(a: XY, b: XY, p: XY): number {
  const d = sub(b, a);
  const l = len(d);
  if (l < 1e-9) return 0;
  const c = lerp(a, b, 0.5);
  return ((p.x - c.x) * -d.y + (p.y - c.y) * d.x) / l;
}
/** The point `distance` from the middle of a→b along that normal. */
function offMiddle(a: XY, b: XY, distance: number): XY {
  const d = sub(b, a);
  const l = len(d) || 1;
  return addScaled(lerp(a, b, 0.5), { x: -d.y / l, y: d.x / l }, distance);
}

// --- Rotated rectangle --------------------------------------------------------------------------------------------

registerTool('rotatedRectangle', {
  build(c) {
    const { s, pts, prims, handles } = c;
    const [p0, p1, p2] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    const color = str(s.color, '#4CAF50');
    if (!p2) {
      prims.push({ k: 'seg', a: p0, b: p1, color, width: 1 });
      return;
    }
    // The first two points are its axis; the third gives the half height, on both sides.
    const half = Math.abs(signedDistance(p0, p1, p2));
    const e = sub(p1, p0);
    const l = len(e) || 1;
    const n = { x: (e.y / l) * half, y: (-e.x / l) * half };
    const corners = [add(p0, n), add(p1, n), sub(p1, n), sub(p0, n)];
    prims.push({ k: 'path', pts: corners, closed: true, color, width: num(s.width, 2), ...(flag(s.fillOn) ? { fill: str(s.fill, 'rgba(76, 175, 80, 0.2)'), hitFill: true } : {}) });
    if (!c.f.draft) for (const corner of corners) handles.push({ id: 2, x: corner.x, y: corner.y, cursor: 'nwse-resize' });
    c.out.info = { half, corners };
  },
  // LineToolRotatedRectangle.setPoint: an end of the axis keeps the height; a corner sets it.
  drag(d, id, p, _at, env, _shift, start) {
    if (d.points.length < 3) return false;
    if (id === 0 || id === 1) {
      const half = signedDistance(xyOf(env, start.points[0]), xyOf(env, start.points[1]), xyOf(env, start.points[2]));
      d.points[id] = p;
      const a = xyOf(env, d.points[0]);
      const b = xyOf(env, d.points[1]);
      const e = sub(b, a);
      const l = len(e) || 1;
      d.points[2] = pointAt(env, addScaled(a, { x: -e.y / l, y: e.x / l }, half));
      return true;
    }
    if (id === 2) {
      d.points[2] = p;
      return true;
    }
    return false;
  },
});

// --- Arc ----------------------------------------------------------------------------------------------------------

const SAG = 1 - Math.sqrt(3) / 2;
/** TradingView's arc: sixty degrees of a circle over the chord, stretched to the third point's distance from it. */
function arcOver(p0: XY, p1: XY, distance: number, steps = 40): XY[] {
  const d = sub(p1, p0);
  const u = len(d);
  if (u < 1e-6 || Math.abs(distance) < 1) return [p0, p1];
  const along = scale(d, 1 / u);
  const normal = { x: -along.y, y: along.x };
  const k = distance / (u * SAG);
  return sample((t) => {
    const angle = (-2 * Math.PI) / 3 + (Math.PI / 3) * t;
    const x = 0.5 * u + u * Math.cos(angle);
    const sag = -((u * Math.sqrt(3)) / 2 + u * Math.sin(angle));
    return add(addScaled(p0, along, x), scale(normal, sag * k));
  }, steps);
}

registerTool('arc', {
  build(c) {
    const { s, pts, prims, handles } = c;
    const [p0, p1, p2] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    const color = str(s.color, '#E91E63');
    const width = num(s.width, 2);
    const distance = p2 ? signedDistance(p0, p1, p2) : 0;
    const curve = arcOver(p0, p1, distance);
    if (curve.length > 2 && flag(s.fillOn)) prims.push({ k: 'path', pts: curve, closed: true, fill: str(s.fill, 'rgba(233, 30, 99, 0.2)'), hitFill: true });
    prims.push({ k: 'path', pts: curve, color, width });
    if (!p2) return;
    // Its third anchor sits on the top of the arc, over the middle of the chord.
    const apex = offMiddle(p0, p1, distance);
    handles.push({ id: 2, x: apex.x, y: apex.y });
    c.out.info = { apex, distance };
  },
  // LineToolArc.setPoint: an end keeps the arc's height; the third anchor stays over the middle of the chord.
  drag(d, id, p, _at, env, _shift, start) {
    if (d.points.length < 3) return false;
    if (id === 0 || id === 1) {
      const distance = signedDistance(xyOf(env, start.points[0]), xyOf(env, start.points[1]), xyOf(env, start.points[2]));
      d.points[id] = p;
      d.points[2] = pointAt(env, offMiddle(xyOf(env, d.points[0]), xyOf(env, d.points[1]), distance));
      return true;
    }
    if (id === 2) {
      const a = xyOf(env, d.points[0]);
      const b = xyOf(env, d.points[1]);
      d.points[2] = pointAt(env, offMiddle(a, b, signedDistance(a, b, xyOf(env, p))));
      return true;
    }
    return false;
  },
  complete(points, env) {
    if (points.length !== 3) return points;
    const a = xyOf(env, points[0]);
    const b = xyOf(env, points[1]);
    return [points[0], points[1], pointAt(env, offMiddle(a, b, signedDistance(a, b, xyOf(env, points[2]))))];
  },
});

// --- Curve, Double curve ------------------------------------------------------------------------------------------

const quadAt = (a: XY, ctrl: XY, b: XY, t: number): XY => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x, y: u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y };
};
const cubicAt = (a: XY, c1: XY, c2: XY, b: XY, t: number): XY => {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
    y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
  };
};
/** TradingView's `(b - a) / 2, transposed, times 0.3`: the offset it gives a new curve's handle. */
const bend = (a: XY, b: XY): XY => ({ x: (b.y - a.y) * 0.15, y: (b.x - a.x) * 0.15 });
/** The point a new Curve runs through (LineToolBezierQuadro._calculateControlPoint). */
const curveThrough = (a: XY, b: XY): XY => add(lerp(a, b, 0.5), bend(a, b));
/**
 * The two points a new Double curve runs through (LineToolBezierCubic._calculateControlPoints): 0.33 and 0.67 of the
 * SUM of the two ends, in pane pixels, so they depend on where in the pane it is drawn. As TradingView does.
 */
const doubleCurveThrough = (a: XY, b: XY): [XY, XY] => {
  const sum = add(a, b);
  return [add(scale(sum, 0.33), bend(a, b)), sub(scale(sum, 0.67), bend(a, b))];
};

/** A quadratic segment continued before its start (t < 0) until it leaves the pane. */
function runOut(a: XY, ctrl: XY, b: XY, env: Env): XY[] {
  const out: XY[] = [];
  for (let i = 1; i <= 400; i++) {
    const p = quadAt(a, ctrl, b, -i * 0.05);
    out.push(p);
    if (p.x < -50 || p.x > env.W + 50 || p.y < -50 || p.y > env.H + 50) break;
  }
  return out;
}

function bezier(c: Parameters<Parameters<typeof registerTool>[1]['build']>[0], through: XY[]): void {
  const { s, env, pts, prims } = c;
  const [p0, p1] = pts;
  const color = str(s.color, '#2962FF');
  const width = num(s.width, 2);
  const dash = num(s.lineStyle, 0);
  let body: XY[];
  let first: [XY, XY, XY];
  let last: [XY, XY, XY];
  if (through.length === 1) {
    // Two quadratic pieces meeting in the point: its handles a quarter of the chord before and after it.
    const [m] = through;
    const quarter = scale(sub(p1, p0), 0.25);
    const before = sub(m, quarter);
    const after = add(m, quarter);
    body = [...sample((t) => quadAt(p0, before, m, t), 24), ...sample((t) => quadAt(m, after, p1, t), 24).slice(1)];
    first = [p0, before, m];
    last = [p1, after, m];
  } else {
    // A quadratic piece to the first point, a cubic one between the two, a quadratic one to the end.
    const [m0, m1] = through;
    const r = scale(sub(m1, p0), 0.25);
    const o = scale(sub(p1, m0), 0.25);
    const c0 = sub(m0, r);
    const c1 = add(m0, r);
    const c2 = sub(m1, o);
    const c3 = add(m1, o);
    body = [...sample((t) => quadAt(p0, c0, m0, t), 24), ...sample((t) => cubicAt(m0, c1, c2, m1, t), 32).slice(1), ...sample((t) => quadAt(m1, c3, p1, t), 24).slice(1)];
    first = [p0, c0, m0];
    last = [p1, c3, m1];
  }
  if (flag(s.fillOn, false)) prims.push({ k: 'path', pts: body, closed: true, fill: str(s.fill, 'rgba(41, 98, 255, 0.2)'), hitFill: true });
  const line: Prim = { k: 'path', pts: body, color, width, dash, arrowA: num(s.leftEnd, 0) === 1, arrowB: num(s.rightEnd, 0) === 1 };
  prims.push(line);
  if (s.extendLeft) prims.push({ k: 'path', pts: [p0, ...runOut(...first, env)], color, width, dash });
  if (s.extendRight) prims.push({ k: 'path', pts: [p1, ...runOut(...last, env)], color, width, dash });
  c.out.info = { through, length: body.length };
}

const throughOf = (d: Drawing, env: Env, count: number): XY[] => d.points.slice(2, 2 + count).map((p) => xyOf(env, p));

registerTool('curve', {
  build(c) {
    const { d, env, pts, handles } = c;
    const [p0, p1] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    // While it is drawn the point is where it will be put.
    const stored = c.f.draft ? [] : throughOf(d, env, 1);
    const through = stored.length === 1 ? stored : [curveThrough(p0, p1)];
    bezier(c, through);
    if (stored.length === 1) handles.push({ id: 2, x: through[0].x, y: through[0].y });
  },
  complete(points, env) {
    if (points.length !== 2) return points;
    return [...points, pointAt(env, curveThrough(xyOf(env, points[0]), xyOf(env, points[1])))];
  },
});

registerTool('doubleCurve', {
  build(c) {
    const { d, env, pts, handles } = c;
    const [p0, p1] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p1.y });
    const stored = c.f.draft ? [] : throughOf(d, env, 2);
    const through = stored.length === 2 ? stored : doubleCurveThrough(p0, p1);
    bezier(c, through);
    if (stored.length === 2) handles.push({ id: 2, x: through[0].x, y: through[0].y }, { id: 3, x: through[1].x, y: through[1].y });
  },
  complete(points, env) {
    if (points.length !== 2) return points;
    return [...points, ...doubleCurveThrough(xyOf(env, points[0]), xyOf(env, points[1])).map((p) => pointAt(env, p))];
  },
});
