import type { XY } from '../geom';
import { registerTool } from '../registry';
import type { FibLevel } from '../types';
import { add, addScaled, flag, lerp, num, reachOf, scale, str, stretch, sub, tvFill } from './util';

/**
 * Pitchfork, Schiff pitchfork, Modified Schiff pitchfork and Inside pitchfork: TradingView's LineToolPitchfork with
 * its four styles (module 863372, chunk line-tool-pitchfork; defaults in module 444042).
 *
 * Three points: the handle and the two ends of the side. The median runs from the handle (or from the style's
 * moved handle) through the middle of the side; every level is a pair of lines parallel to it, `coeff` half sides
 * away from the middle on both sides. The bands between neighbouring levels are filled with the outer level's colour.
 */

/** TradingView's `LineToolPitchforkStyle`. */
const FORK = { original: 0, modifiedSchiff: 1, inside: 2, schiff: 3 } as const;

registerTool(['pitchfork', 'schiffPitchfork', 'modifiedSchiff', 'insidePitchfork'], {
  build(c) {
    const { s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1, p2] = pts;
    if (!p1) return;
    const style = num(s.forkStyle, FORK.original);
    const color = str(s.medianColor, '#F23645');
    const width = num(s.medianWidth, 2);
    const dash = num(s.medianStyle, 0);
    const extend = flag(s.extendLines, false);
    const seg = (a: XY, b: XY, ext = 0): void => {
      prims.push({ k: 'seg', a, b, ext, color, width, dash });
    };
    const rays = (extend ? 1 : 0) | 2;
    // The middle of the side; while the third point is not placed, the second one stands in for it.
    const middle = p2 ? lerp(p1, p2, 0.5) : p1;
    // Where the median starts: the handle, or the style's moved handle.
    let from = p0;
    if (style === FORK.modifiedSchiff || style === FORK.inside) from = lerp(p0, p1, 0.5);
    else if (style === FORK.schiff) from = p2 ? { x: p0.x, y: (p0.y + p1.y) / 2 } : p0;
    if (style === FORK.original) {
      seg(p0, middle, rays);
      if (!p2) return;
      seg(p1, p2);
    } else if (style === FORK.inside) {
      if (!p2) {
        seg(p0, p1);
        return;
      }
      seg(from, p2);
      seg(p0, p1);
      seg(p1, p2);
    } else {
      seg(p0, p1);
      if (style === FORK.schiff && !p2) return;
      seg(from, middle, rays);
      if (!p2) return;
      seg(p1, p2);
    }
    const half = scale(sub(p2, p1), 0.5);
    // The direction every line runs in: along the median; the inside fork's lines run along handle-middle to the third point.
    const along = style === FORK.inside ? sub(p2, from) : sub(middle, from);
    if (style === FORK.inside) seg(middle, add(middle, along), rays);
    const reach = reachOf(env);
    const levels: FibLevel[] = s.levels ?? [];
    const fillOn = flag(s.fillOn);
    const transparency = num(s.transparency, 80);
    let previous = 0;
    const outlines: Array<() => void> = [];
    for (const level of levels) {
      if (!level.on) continue;
      for (const side of [1, -1]) {
        const start = addScaled(middle, half, side * level.value);
        const end = add(start, along);
        if (fillOn) {
          const inner = addScaled(middle, half, side * previous);
          const [a1, b1] = stretch(start, end, extend, true, reach);
          const [a2, b2] = stretch(inner, add(inner, along), extend, true, reach);
          prims.push({ k: 'path', pts: [a1, b1, b2, a2], closed: true, fill: tvFill(level.color, transparency), hitFill: true });
        }
        outlines.push(() => prims.push({ k: 'seg', a: start, b: end, ext: rays, color: level.color, width: num(level.width, 2), dash: num(level.style, 0) }));
      }
      previous = level.value;
    }
    outlines.forEach((draw) => draw());
    const r = (p: XY): XY => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
    c.out.info = { style, from: r(from), middle: r(middle), along: r(along), levels: levels.filter((l) => l.on).map((l) => l.value) };
  },
});
