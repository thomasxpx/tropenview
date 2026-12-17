import type { XY } from '../geom';
import type { Prim } from '../render';
import type { BuildCtx } from '../registry';
import { registerTool } from '../registry';
import type { DrawingStyle, FibLevel } from '../types';
import { flag, len, num, reachOf, str, stretch, sub, tvFill } from './util';

/**
 * Gann box, Gann square fixed, Gann square and Gann fan: TradingView's LineToolGannSquare, LineToolGannFixed,
 * LineToolGannComplex and LineToolGannFan (ref/tv/code/kit/drawings/src/linetoolgann*.js; the squares' levels, fan
 * lines and arcs are module 880916, their arcs the GannArcRenderer, module 36709).
 */

const shown = (levels: unknown): FibLevel[] => (Array.isArray(levels) ? (levels as FibLevel[]).filter((l) => l.on) : []);
const all = (levels: unknown): FibLevel[] => (Array.isArray(levels) ? (levels as FibLevel[]) : []);
/** The colour of a band: forced to the tool's transparency whatever the colour (`generateColor(.., .., true)`). */
function band(color: string, transparency: number): string {
  const m = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  const hex = m ? `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : color;
  return tvFill(hex, transparency);
}
const text = (prims: Prim[], x: number, y: number, value: string, color: string, ax: -1 | 0 | 1, ay: -1 | 0 | 1, pad: [number, number], size = 12, s?: DrawingStyle): void => {
  prims.push({ k: 'label', x, y, lines: [value], size, color, ax, ay, pad, bold: !!s?.bold, italic: !!s?.italic, nohit: true });
};

// --- Gann fan -----------------------------------------------------------------------------------------------------

/** `coeff1 / coeff2` of the nine levels (LineToolGannFan's defaults). */
const GANN_FAN_RATIOS: Array<[number, number]> = [[1, 8], [1, 4], [1, 3], [1, 2], [1, 1], [2, 1], [3, 1], [4, 1], [8, 1]];

registerTool('gannFan', {
  build(c) {
    const { s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    // A level a/b runs through the second point's bar at 1/(a/b) of the height when it is steeper than 1/1, and
    // through the second point's price at a/b of the width otherwise.
    const rays = all(s.levels)
      .map((level, i) => ({ level, index: i + 1, ratio: GANN_FAN_RATIOS[i] ?? [1, 1] }))
      .filter((r) => r.level.on)
      .map((r) => {
        const d = r.ratio[0] / r.ratio[1];
        const at: XY = r.ratio[0] > r.ratio[1] ? { x: p1.x, y: p0.y + dy / d } : { x: p0.x + dx * d, y: p1.y };
        return { ...r, at };
      });
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    const reach = reachOf(env);
    const far = (p: XY): XY => stretch(p0, p, false, true, reach)[1];
    rays.forEach((r, i) => {
      if (!fillOn) return;
      // The levels under 1/2 fill towards the next level, the ones over it towards the one before.
      const other = r.index < 4 && i < rays.length - 1 ? rays[i + 1] : r.index > 4 && i > 0 ? rays[i - 1] : null;
      if (other) prims.push({ k: 'path', pts: [p0, far(r.at), far(other.at)], closed: true, fill: band(r.level.color, transparency), hitFill: true });
    });
    for (const r of rays) {
      prims.push({ k: 'seg', a: p0, b: r.at, ext: 2, color: r.level.color, width: num(r.level.width, 2), dash: num(r.level.style, 0) });
      if (flag(s.levelLabels)) text(prims, r.at.x, r.at.y + 5, `${r.ratio[0]}/${r.ratio[1]}`, r.level.color, -1, 0, [0, 0]);
    }
    c.out.info = { rays: rays.map((r) => ({ label: `${r.ratio[0]}/${r.ratio[1]}`, x: r.at.x, y: r.at.y })) };
  },
});

// --- Gann box -----------------------------------------------------------------------------------------------------

registerTool('gannBox', {
  build(c) {
    const { d, s, env, pts, prims, handles } = c;
    const [p0, p1] = pts;
    if (!p1) {
      c.pointHandles();
      return;
    }
    const [A, B] = d.points;
    const reverse = !!s.reverse;
    const priceSpan = reverse ? A.price - B.price : B.price - A.price;
    const priceBase = reverse ? B.price : A.price;
    const i0 = env.idx(A.time);
    const i1 = env.idx(B.time);
    const barSpan = reverse ? i0 - i1 : i1 - i0;
    const barBase = reverse ? i1 : i0;
    const yOf = (v: number): number => env.y(priceBase + v * priceSpan);
    const xOf = (v: number): number => env.x(env.timeOf(Math.round(barBase + v * barSpan)));
    const hs = shown(s.levels).map((level) => ({ level, y: yOf(level.value) }));
    const vs = shown(s.levels2).map((level) => ({ level, x: xOf(level.value) }));
    const left = Math.min(p0.x, p1.x);
    const right = Math.max(p0.x, p1.x);
    const top = Math.min(p0.y, p1.y);
    const bottom = Math.max(p0.y, p1.y);
    const width = num(s.width, 2);
    const dash = num(s.lineStyle, 0);
    const box = (x0: number, y0: number, x1: number, y1: number, fill: string): void => {
      prims.push({ k: 'path', closed: true, fill, hitFill: true, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });
    };
    hs.forEach((h, i) => {
      if (i > 0 && flag(s.fillOn)) box(left, h.y, right, hs[i - 1].y, band(h.level.color, num(s.transparency, 80)));
    });
    vs.forEach((v, i) => {
      if (i > 0 && flag(s.fillOn2)) box(vs[i - 1].x, top, v.x, bottom, band(v.level.color, num(s.transparency2, 80)));
    });
    for (const h of hs) {
      prims.push({ k: 'seg', a: { x: left, y: h.y }, b: { x: right, y: h.y }, color: h.level.color, width, dash });
      if (flag(s.showLeft)) text(prims, left, h.y, String(h.level.value), h.level.color, 1, 0, [5, 0]);
      if (flag(s.showRight)) text(prims, right, h.y, String(h.level.value), h.level.color, -1, 0, [5, 0]);
    }
    for (const v of vs) {
      prims.push({ k: 'seg', a: { x: v.x, y: top }, b: { x: v.x, y: bottom }, color: v.level.color, width, dash });
      if (flag(s.showTop)) text(prims, v.x, top, String(v.level.value), v.level.color, 0, 1, [0, 5]);
      if (flag(s.showBottom)) text(prims, v.x, bottom, String(v.level.value), v.level.color, 0, -1, [0, 5]);
    }
    if (flag(s.fansOn, false)) {
      // "Angles": from the four corners to every level's place on the opposite edges (level n of the price levels
      // gives the bar, level n of the time levels the price).
      const color = str(s.fansColor, '#9C9C9C');
      const line = (a: XY, b: XY): void => {
        prims.push({ k: 'seg', a, b, color, width, dash, nohit: true });
      };
      const hl = all(s.levels);
      const vl = all(s.levels2);
      for (let i = 0; i < hl.length; i++) {
        const x = xOf(hl[i].value);
        const y = yOf(vl[i]?.value ?? hl[i].value);
        line({ x: left, y: bottom }, { x, y: top });
        line({ x: right, y: bottom }, { x, y: top });
        line({ x: left, y: top }, { x, y: bottom });
        line({ x: right, y: top }, { x, y: bottom });
        line({ x: left, y: bottom }, { x: right, y });
        line({ x: right, y: bottom }, { x: left, y });
        line({ x: left, y: top }, { x: right, y });
        line({ x: right, y: top }, { x: left, y });
      }
    }
    handles.push({ id: 0, x: p0.x, y: p0.y }, { id: 1, x: p1.x, y: p1.y }, { id: 2, x: p0.x, y: p1.y }, { id: 3, x: p1.x, y: p0.y });
    c.out.info = { prices: hs.map((h) => ({ value: h.level.value, y: h.y })), bars: vs.map((v) => ({ value: v.level.value, x: v.x })) };
  },
  drag(d, id, p) {
    const pts = d.points;
    if (pts.length < 2) return false;
    if (id === 2) {
      pts[0].time = p.time;
      pts[1].price = p.price;
      return true;
    }
    if (id === 3) {
      pts[1].time = p.time;
      pts[0].price = p.price;
      return true;
    }
    return false;
  },
});

// --- Gann square fixed, Gann square -------------------------------------------------------------------------------

/** `x` and `y` of the eleven fan lines and of the eleven arcs (gannFanlinesDefaults, gannArcsDefaults). */
const GANN_FANLINES: Array<[number, number]> = [[8, 1], [5, 1], [4, 1], [3, 1], [2, 1], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 8]];
const GANN_ARCS: Array<[number, number]> = [[1, 0], [1, 1], [1.5, 0], [2, 0], [2, 1], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1]];

/** The square from `start` to `end`: six levels each way, the fan lines from `start`, the arcs around it. */
function square(c: BuildCtx, start: XY, end: XY): void {
  const { s, prims } = c;
  const w = end.x - start.x;
  const h = end.y - start.y;
  if (Math.abs(w) < 1 || Math.abs(h) < 1) return;
  // The arcs first (their bands lie under the lines): quarter ellipses around the start corner, `sqrt(x² + y²)`
  // cells out, cut at the square.
  const arcs = all(s.levels3)
    .map((level, i) => ({ level, r: Math.hypot(...(GANN_ARCS[i] ?? [1, 0])) / 5 }))
    .filter((a) => a.level.on);
  const quarter = (r: number): XY[] => {
    const out: XY[] = [];
    for (let i = 0; i <= 32; i++) {
      const t = (i / 32) * (Math.PI / 2);
      const fx = Math.cos(t) * r;
      const fy = Math.sin(t) * r;
      if (fx > 1 + 1e-9 || fy > 1 + 1e-9) continue;
      out.push({ x: start.x + fx * w, y: start.y + fy * h });
    }
    return out;
  };
  const fillOn = flag(s.fillOn);
  const transparency = num(s.transparency, 80);
  let previous: XY[] = [start];
  const outlines: Prim[] = [];
  for (const arc of arcs) {
    const curve = quarter(arc.r);
    if (curve.length < 2) continue;
    if (fillOn) prims.push({ k: 'path', pts: [...curve, ...[...previous].reverse()], closed: true, fill: band(arc.level.color, transparency), hitFill: true });
    outlines.push({ k: 'path', pts: curve, color: arc.level.color, width: num(arc.level.width, 2) });
    previous = curve;
  }
  all(s.levels).forEach((level, i) => {
    if (!level.on) return;
    const k = i / 5;
    const width = num(level.width, 2);
    prims.push({ k: 'seg', a: { x: start.x + k * w, y: start.y }, b: { x: start.x + k * w, y: end.y }, color: level.color, width });
    prims.push({ k: 'seg', a: { x: start.x, y: start.y + k * h }, b: { x: end.x, y: start.y + k * h }, color: level.color, width });
  });
  all(s.levels2).forEach((level, i) => {
    if (!level.on) return;
    const [x, y] = GANN_FANLINES[i] ?? [1, 1];
    const at: XY = x > y ? { x: end.x, y: start.y + (y / x) * h } : { x: start.x + (x / y) * w, y: end.y };
    prims.push({ k: 'seg', a: start, b: at, color: level.color, width: num(level.width, 2) });
  });
  prims.push(...outlines);
}

registerTool('gannSquareFixed', {
  build(c) {
    const { s, pts, handles } = c;
    const [p0, p1] = pts;
    handles.push({ id: 0, x: p0.x, y: p0.y });
    if (!p1) return;
    if (!c.f.draft) handles.push({ id: 1, x: p1.x, y: p1.y });
    // The second point gives the size of one cell (its distance) and the quarter the square opens into; the square
    // is five cells wide and high on screen, whatever the scales (`getScreenPoints`).
    const cell = len(sub(p1, p0));
    if (cell < 1) return;
    const sx = p1.x < p0.x ? -1 : 1;
    const sy = p1.y < p0.y ? -1 : 1;
    const end = { x: p0.x + 5 * cell * sx, y: p0.y + 5 * cell * sy };
    if (s.reverse) square(c, end, p0);
    else square(c, p0, end);
    c.out.info = { start: p0, end, cell };
  },
});

registerTool('gannSquare', {
  build(c) {
    const { d, s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const [start, end] = s.reverse ? [p1, p0] : [p0, p1];
    square(c, start, end);
    if (flag(s.levelLabels)) {
      // The price range beside the first corner's bar, the bars beside its price, the price per bar at the far corner.
      const [A, B] = s.reverse ? [d.points[1], d.points[0]] : d.points;
      const price = B.price - A.price;
      const bars = Math.round(env.idx(B.time) - env.idx(A.time));
      const color = str(s.textColor, '#2962FF');
      const size = num(s.fontSize, 12);
      const right = end.x >= start.x;
      const down = end.y >= start.y;
      text(prims, start.x, end.y, env.fmt(Math.abs(price)), color, right ? 1 : -1, 0, [5, 0], size, s);
      text(prims, end.x, start.y, String(Math.abs(bars)), color, 0, down ? 1 : -1, [0, 5], size, s);
      if (bars !== 0) text(prims, end.x, end.y, String(Number(Math.abs(price / bars).toPrecision(6))), color, right ? -1 : 1, down ? -1 : 1, [5, 5], size, s);
      c.out.info = { price, bars, ratio: bars !== 0 ? Math.abs(price / bars) : null };
    }
  },
});
