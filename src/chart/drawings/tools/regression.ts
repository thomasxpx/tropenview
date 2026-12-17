import { toHex, withOpacity } from '../../../lib/color';
import type { XY } from '../geom';
import { registerTool } from '../registry';
import { regressionTrend } from './regressionMath';

/**
 * Regression trend (TradingView's LineToolRegressionTrend, ref/tv/code/kit/drawings/src/regressiontrend.js).
 *
 * On TradingView the tool is a study line: its two points only give the first and the last bar time, the server
 * study `RegressionTrend@tv-basicstudies` answers with the three lines and Pearson's R, and the client draws them
 * (`prepareLinearRegressionRenderersData`, module 921768). The study's maths is in ./regressionMath.ts.
 */

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

registerTool('regressionTrend', {
  build({ d, s, env, f, pts, out, prims, handles }) {
    if (d.points.length < 2) {
      // The first click only fixes the first bar: an anchor there until the second one is placed.
      handles.push({ id: 0, x: pts[0].x, y: pts[0].y });
      return;
    }
    // The bars from the earlier to the later point, both included (TradingView's `Bt(source, from, to)`).
    const t0 = Math.min(d.points[0].time, d.points[1].time);
    const t1 = Math.max(d.points[0].time, d.points[1].time);
    const bars = env.bars;
    let first = -1;
    let last = -1;
    for (let i = Math.max(0, Math.ceil(env.idx(t0) - 1e-6)); i < bars.length && bars[i].timestamp <= t1; i++) {
      if (bars[i].timestamp < t0) continue;
      if (first < 0) first = i;
      last = i;
    }
    if (first < 0) return;
    const lines = regressionTrend(bars.slice(first, last + 1), {
      upper: num(s.upperDev, 2),
      lower: num(s.lowerDev, -2),
      useUpper: s.useUpper !== false,
      useLower: s.useLower !== false,
      source: num(s.source, 3),
    });
    if (!lines) return;
    const x0 = Math.round(env.x(bars[first].timestamp));
    const x1 = Math.round(env.x(bars[last].timestamp));
    const at = (prices: [number, number]): [XY, XY] => [
      { x: x0, y: env.y(prices[0]) },
      { x: x1, y: env.y(prices[1]) },
    ];
    interface Line {
      points: [XY, XY];
      color: string;
      width: number;
      dash: number;
    }
    // In prepareLinearRegressionRenderersData's order: base, down, up; a line whose checkbox is off is left out.
    const shown: Line[] = [];
    if (s.baseOn !== false) shown.push({ points: at(lines.base), color: str(s.baseColor, '#F23645'), width: num(s.baseWidth, 1), dash: num(s.baseStyle, 2) });
    if (s.downOn !== false) shown.push({ points: at(lines.down), color: str(s.downColor, '#2962FF'), width: num(s.downWidth, 2), dash: num(s.downStyle, 0) });
    if (s.upOn !== false) shown.push({ points: at(lines.up), color: str(s.upColor, '#2962FF'), width: num(s.upWidth, 2), dash: num(s.upStyle, 0) });
    const ext = s.extendLines ? 2 : 0;
    const reach = (env.W + env.H) * 2;
    const far = (p: [XY, XY]): XY => {
      if (!ext) return p[1];
      const dx = p[1].x - p[0].x;
      const dy = p[1].y - p[0].y;
      const l = Math.hypot(dx, dy) || 1;
      return { x: p[1].x + (dx / l) * reach, y: p[1].y + (dy / l) * reach };
    };
    // The pane view orders them down, base, up and fills between neighbours with the upper one's colour at the
    // tool's transparency; the lines themselves are drawn opaque (`resetTransparency`).
    const ordered = [shown[1], shown[0], shown[2]].filter((l): l is Line => !!l);
    const alpha = 1 - Math.max(0, Math.min(100, num(s.transparency, 70))) / 100;
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i].points;
      const b = ordered[i - 1].points;
      prims.push({ k: 'path', pts: [a[0], far(a), far(b), b[0]], closed: true, fill: withOpacity(ordered[i].color, alpha), nohit: true });
    }
    for (const l of ordered) prims.push({ k: 'seg', a: l.points[0], b: l.points[1], ext, color: toHex(l.color), width: l.width, dash: l.dash });
    if (s.showPearsons !== false && s.downOn !== false) {
      // Under the start of the lower line: centred, 4px below it, 12px (the view's TextRenderer data).
      const p = at(lines.down)[0];
      prims.push({ k: 'label', x: p.x, y: p.y + 4, lines: [String(lines.pearsons)], size: 12, color: toHex(str(s.downColor, '#2962FF')), ax: 0, ay: -1, nohit: true });
    }
    // The selection marks sit on the ends of every line but the lowest of the three; they move the tool, they do
    // not reshape it (a SelectionRenderer with a `Regular` hit, not line anchors).
    for (let i = 1; i < ordered.length; i++) for (const p of ordered[i].points) handles.push({ id: -1, x: p.x, y: p.y, mark: true });
    // Its points sit on the base line (`_updateAnchorsPrice`).
    const [b0, b1] = at(lines.base);
    const flipped = d.points[0].time > d.points[1].time;
    out.anchors = flipped ? [b1, b0] : [b0, b1];
    if (f.selected) out.prices.push({ value: lines.base[0], color: '#2962FF' }, { value: lines.base[1], color: '#2962FF' });
    out.info = {
      bars: last - first + 1,
      firstTime: bars[first].timestamp,
      lastTime: bars[last].timestamp,
      base: lines.base,
      up: lines.up,
      down: lines.down,
      pearsons: lines.pearsons,
      deviation: lines.deviation,
    };
  },
});
