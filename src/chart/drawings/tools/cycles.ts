import type { XY } from '../geom';
import { registerTool } from '../registry';
import { arcPoints, flag, num, str } from './util';

/**
 * TradingView's Cycles: Cyclic lines, Time cycles and Sine line (ref/tv/code/kit/drawings/src/linetoolcirclelines.js,
 * linetooltimecycles.js, linetoolsineline.js).
 */

const MAX_REPEATS = 2000;

// Cyclic lines: a vertical line every (second bar - first bar) bars, from the first point on, in its direction.
registerTool('cyclicLines', {
  build(c) {
    const { d, s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const first = Math.round(env.idx(d.points[0].time));
    const step = Math.round(env.idx(d.points[1].time)) - first;
    if (step === 0) return;
    prims.push({ k: 'seg', a: p0, b: p1, color: '#808080', width: 1, dash: 2 });
    const color = str(s.color, '#80CCDB');
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    const xs: number[] = [];
    for (let k = 0; k < MAX_REPEATS; k++) {
      const x = env.x(env.timeOf(first + k * step));
      if (step > 0 ? x > env.W + 1 : x < -1) break;
      xs.push(x);
      prims.push({ k: 'seg', a: { x, y: -20 }, b: { x, y: env.H + 20 }, color, width, dash });
    }
    c.out.info = { step, xs };
  },
});

// Time cycles: half circles as wide as the two points are apart, side by side over the whole pane, on the points' price.
registerTool('timeCycles', {
  build(c) {
    const { d, s, env, pts, prims, handles } = c;
    const [p0, p1] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    handles.push({ id: 1, x: p1.x, y: p0.y });
    const i0 = Math.round(env.idx(d.points[0].time));
    const i1 = Math.round(env.idx(d.points[1].time));
    const lo = Math.min(i0, i1);
    const hi = Math.max(i0, i1);
    const period = hi - lo;
    const size = Math.abs(p0.x - p1.x);
    if (period === 0 || size < 1) return;
    const xOf = (index: number): number => env.x(env.timeOf(index));
    // From the first cycle back to the left edge, from the second point on to the right edge.
    const xs: number[] = [];
    for (let i = lo, x = Math.min(p0.x, p1.x), n = 0; x > -size && n < MAX_REPEATS; i -= period, n++) {
      x = xOf(i);
      xs.push(x);
    }
    for (let i = hi, x = Math.max(p0.x, p1.x), n = 0; x < env.W && n < MAX_REPEATS; i += period, n++) {
      x = xOf(i);
      xs.push(x);
    }
    const color = str(s.color, '#159980');
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    const fill = flag(s.fillOn) ? str(s.fill, 'rgba(106, 168, 79, 0.5)') : undefined;
    for (const x of xs) {
      const arc = arcPoints({ x: x + size / 2, y: p0.y }, size / 2, size / 2, Math.PI, Math.PI * 2, 0, 40);
      if (fill) prims.push({ k: 'path', pts: arc, closed: true, fill, nohit: true });
      prims.push({ k: 'path', pts: arc, color, width, dash });
    }
    c.out.info = { period, size, xs: [...xs].sort((a, b) => a - b) };
  },
  // LineToolTimeCycles.setPoint: both points keep one price, the dragged one's.
  drag(d, id, p) {
    if (id !== 0 && id !== 1) return false;
    d.points[id] = p;
    for (const q of d.points) q.price = p.price;
    return true;
  },
  complete(points) {
    return points.length === 2 ? [points[0], { ...points[1], price: points[0].price }] : points;
  },
});

// Sine line: half a period between the two points' bars, swinging between their prices, over the whole pane.
registerTool('sineLine', {
  build(c) {
    const { d, s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    if (Math.round(env.idx(d.points[0].time)) === Math.round(env.idx(d.points[1].time))) return;
    const half = Math.abs(p0.x - p1.x);
    const height = p1.y - p0.y;
    const width = num(s.width, 2);
    if (half < 0.5 || (p0.y < -width && p1.y < -width) || (p0.y > env.H + width && p1.y > env.H + width)) return;
    // It starts on the last trough or crest left of the pane and is drawn in steps of a thirtieth of the half period.
    const period = 2 * half;
    const start = p0.x > 0 ? p0.x - Math.ceil(p0.x / period) * period : p0.x + Math.floor(-p0.x / period) * period;
    const step = Math.max(1, half / 30);
    const curve: XY[] = [{ x: start, y: p0.y }];
    for (let e = 1; e <= env.W - start + step; e += step) {
      curve.push({ x: start + e, y: p0.y + (Math.sin((e * Math.PI) / half - Math.PI / 2) * height) / 2 + height / 2 });
    }
    prims.push({ k: 'path', pts: curve, color: str(s.color, '#159980'), width, dash: num(s.lineStyle, 0) });
    c.out.info = { start, half, height };
  },
});
