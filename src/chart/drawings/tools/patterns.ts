import type { XY } from '../geom';
import type { BuildCtx } from '../registry';
import { registerTool } from '../registry';
import { ELLIOTT_DEGREES, type DPoint } from '../types';
import { addScaled, flag, lerp, num, str, sub } from './util';

/**
 * TradingView's Patterns flyout: XABCD, Cypher, Head and shoulders, ABCD, Triangle and Three drives patterns, and the
 * five Elliott waves. From its line tool chunks (line-tool-5points-patterns: Pattern5pointsPaneView and the Cypher's
 * own ratios, line-tool-abcd, line-tool-head-and-shoulders, line-tool-triangle-pattern, line-tool-three-drivers,
 * line-tool-elliott).
 *
 * The patterns share their pieces: a line through the points, dotted lines between the points a ratio compares, the
 * ratio in a tag on the middle of that line (the line colour as its background), and a tag with its letter over or
 * under every point, on the side the pattern turns away from.
 */

const round = (v: number, digits: number): number => {
  const k = 10 ** digits;
  return Math.round(k * v) / k;
};
/** |a - b| / |c - d| of prices, as TradingView rounds it (NaN when the move it compares with is flat). */
const ratio = (a: DPoint, b: DPoint, c: DPoint, d: DPoint, digits = 3): number => round(Math.abs((a.price - b.price) / (c.price - d.price)), digits);
const shownRatio = (v: number): string => (Number.isFinite(v) ? String(v) : '');

/** A tag: text on the line colour, corners rounded by 4 (TextRenderer with backgroundRoundRect). */
function tag(c: BuildCtx, at: XY, text: string, side: -1 | 0 | 1 = 0): void {
  if (!text) return;
  const size = num(c.s.fontSize, 12);
  c.prims.push({
    k: 'label', x: at.x, y: at.y + side * 5, lines: [text], size, color: str(c.s.textColor, '#ffffff'), bold: !!c.s.bold, italic: !!c.s.italic,
    ax: 0, ay: side === 0 ? 0 : side < 0 ? 1 : -1, bg: str(c.s.color, '#2962FF'), radius: 4, pad: [size / 3, size / 4], center: true,
  });
}
/** The letter of a point: over it when `above`, else under it, 5px away. */
const letter = (c: BuildCtx, at: XY, text: string, above: boolean): void => tag(c, at, text, above ? -1 : 1);
const dotted = (c: BuildCtx, a: XY, b: XY, width: number, ext = 0): void => {
  c.prims.push({ k: 'seg', a, b, ext, color: str(c.s.color, '#2962FF'), width, dash: 1 });
};
const outline = (c: BuildCtx, pts: XY[]): void => {
  if (pts.length > 1) c.prims.push({ k: 'path', pts, color: str(c.s.color, '#2962FF'), width: num(c.s.width, 2) });
};
const filled = (c: BuildCtx, pts: XY[]): void => {
  if (flag(c.s.fillOn)) c.prims.push({ k: 'path', pts, closed: true, fill: str(c.s.fill, 'rgba(41, 98, 255, 0.15)'), hitFill: true });
};

// --- XABCD and Cypher ---------------------------------------------------------------------------------------------

/** The four ratios of the five points X A B C D, as [XB, AC, BD, XD]. */
function xabcdRatios(p: DPoint[], cypher: boolean): number[] {
  const [X, A, B, C, D] = p;
  const out: number[] = [];
  if (p.length >= 3) out.push(ratio(B, A, A, X));
  if (p.length >= 4) out.push(cypher ? ratio(C, X, A, X) : ratio(C, B, B, A));
  if (p.length >= 5) out.push(ratio(D, C, C, B), cypher ? ratio(D, C, X, C) : ratio(D, A, A, X));
  return out;
}

function fivePoints(c: BuildCtx, cypher: boolean): void {
  const { d, pts } = c;
  c.pointHandles();
  if (pts.length < 2) return;
  const [X, A, B, C, D] = pts;
  // The two triangles X A B and B C D, then the line through the points.
  filled(c, [X, A, B ?? A]);
  if (pts.length > 3) filled(c, [B, C, D ?? C]);
  outline(c, pts);
  const ratios = xabcdRatios(d.points.slice(0, pts.length), cypher);
  if (pts.length >= 3) {
    dotted(c, X, B, 1);
    tag(c, lerp(X, B, 0.5), shownRatio(ratios[0]));
  }
  if (pts.length >= 4) {
    dotted(c, A, C, 1);
    tag(c, lerp(A, C, 0.5), shownRatio(ratios[1]));
  }
  if (pts.length >= 5) {
    dotted(c, B, D, 1);
    tag(c, lerp(B, D, 0.5), shownRatio(ratios[2]));
    dotted(c, X, D, 1);
    tag(c, lerp(X, D, 0.5), shownRatio(ratios[3]));
  }
  letter(c, X, 'X', A.y > X.y);
  letter(c, A, 'A', A.y < X.y);
  if (B) letter(c, B, 'B', B.y < A.y);
  if (C) letter(c, C, 'C', C.y < B.y);
  if (D) letter(c, D, 'D', D.y < C.y);
  c.out.info = { ratios };
}
registerTool('xabcd', { build: (c) => fivePoints(c, false) });
registerTool('cypher', { build: (c) => fivePoints(c, true) });

// --- ABCD ---------------------------------------------------------------------------------------------------------

registerTool('abcd', {
  build(c) {
    const { d, pts } = c;
    c.pointHandles();
    if (pts.length < 2) return;
    const [A, B, C, D] = pts;
    const [a, b, cc, dd] = d.points;
    const width = num(c.s.width, 2);
    outline(c, pts);
    letter(c, A, 'A', B.y > A.y);
    letter(c, B, 'B', B.y < A.y);
    if (C) letter(c, C, 'C', C.y < B.y);
    if (D) letter(c, D, 'D', D.y < C.y);
    const ratios: number[] = [];
    if (C) {
      ratios.push(ratio(cc, b, b, a));
      dotted(c, A, C, width);
      tag(c, lerp(A, C, 0.5), shownRatio(ratios[0]));
    }
    if (D) {
      ratios.push(ratio(dd, cc, cc, b));
      dotted(c, B, D, width);
      tag(c, lerp(B, D, 0.5), shownRatio(ratios[1]));
    }
    c.out.info = { ratios };
  },
});

// --- Head and shoulders -------------------------------------------------------------------------------------------

/**
 * TradingView's intersectLineSegments: where the line through `a` and `b` meets the segment `c` `d`, as the
 * position along a→b (any value), or null when it misses the segment.
 */
function lineMeetsSegment(a: XY, b: XY, c: XY, d: XY): number | null {
  const l = sub(b, a);
  const n = sub(d, c);
  const z = l.x * n.y - l.y * n.x;
  if (Math.abs(z) < 1e-6) return null;
  const o = sub(a, c);
  const t = (o.y * n.x - o.x * n.y) / z;
  const at = addScaled(a, l, t);
  // On the segment: between its ends.
  const along = n.x * n.x + n.y * n.y > 0 ? ((at.x - c.x) * n.x + (at.y - c.y) * n.y) / (n.x * n.x + n.y * n.y) : -1;
  return along >= -1e-9 && along <= 1 + 1e-9 ? t : null;
}

registerTool('headShoulders', {
  build(c) {
    const { pts } = c;
    c.pointHandles();
    if (pts.length < 2) return;
    const [p0, p1, p2, p3, p4, p5, p6] = pts;
    // The neckline through the two troughs beside the head; where it meets the first and the last move.
    let left: XY | null = null;
    let right: XY | null = null;
    if (pts.length >= 5) {
      const t = lineMeetsSegment(p2, p4, p0, p1);
      if (t !== null) left = addScaled(p2, sub(p4, p2), t);
      if (pts.length === 7) {
        const u = lineMeetsSegment(p2, p4, p5, p6);
        if (u !== null) right = addScaled(p2, sub(p4, p2), u);
      }
      filled(c, [p2, p3, p4]);
    }
    if (left) filled(c, [left, p1, p2]);
    if (right) filled(c, [p4, p5, right]);
    outline(c, pts);
    if (pts.length >= 5) {
      // Dotted; it runs on past a trough whose side it does not meet.
      dotted(c, left ?? p2, right ?? p4, num(c.s.width, 2), (left ? 0 : 1) | (right ? 0 : 2));
    }
    letter(c, p1, 'Left Shoulder', p1.y < p0.y);
    if (pts.length >= 4) letter(c, p3, 'Head', p3.y < p2.y);
    if (pts.length >= 6) letter(c, p5, 'Right Shoulder', p5.y < p4.y);
    c.out.info = { left, right };
  },
});

// --- Triangle pattern ---------------------------------------------------------------------------------------------

registerTool('trianglePattern', {
  build(c) {
    const { pts, prims, s } = c;
    c.pointHandles();
    if (pts.length < 2) return;
    const [A, B, C, D] = pts;
    const color = str(s.color, '#673AB7');
    const width = num(s.width, 2);
    let info: Record<string, unknown> = {};
    if (D && Math.abs(C.x - A.x) >= 1 && Math.abs(D.x - B.x) >= 1) {
      // The lines through A C and through B D, from the pattern's first bar to where they cross (from its last
      // bar when they cross before it).
      const ac = (C.y - A.y) / (C.x - A.x);
      const bd = (D.y - B.y) / (D.x - B.x);
      if (Math.abs(ac - bd) >= 1e-6) {
        let x = Math.min(A.x, B.x, C.x, D.x);
        const apexX = (B.y - A.y + (A.x * ac - B.x * bd)) / (ac - bd);
        if (apexX < x) x = Math.max(A.x, B.x, C.x, D.x);
        const upper = { x, y: A.y + (x - A.x) * ac };
        const lower = { x, y: B.y + (x - B.x) * bd };
        const apex = { x: apexX, y: A.y + (apexX - A.x) * ac };
        prims.push({ k: 'path', pts: [upper, lower, apex], closed: true, color, width, dash: 1, ...(flag(s.fillOn) ? { fill: str(s.fill, 'rgba(103, 58, 183, 0.15)'), hitFill: true } : {}) });
        info = { apex, upper, lower };
      }
    }
    prims.push({ k: 'seg', a: A, b: B, color, width });
    if (C) prims.push({ k: 'seg', a: B, b: C, color, width });
    if (D) prims.push({ k: 'seg', a: C, b: D, color, width });
    letter(c, A, 'A', B.y > A.y);
    letter(c, B, 'B', B.y < A.y);
    if (C) letter(c, C, 'C', C.y < B.y);
    if (D) letter(c, D, 'D', D.y < C.y);
    c.out.info = info;
  },
});

// --- Three drives -------------------------------------------------------------------------------------------------

registerTool('threeDrives', {
  build(c) {
    const { d, pts } = c;
    c.pointHandles();
    if (pts.length < 2) return;
    const p = d.points;
    const width = num(c.s.width, 2);
    outline(c, pts);
    const ratios: number[] = [];
    // The second and the third drive against the correction before them, to two decimals.
    if (pts.length >= 4) {
      ratios.push(ratio(p[3], p[2], p[2], p[1], 2));
      dotted(c, pts[1], pts[3], width);
      tag(c, lerp(pts[1], pts[3], 0.5), shownRatio(ratios[0]));
    }
    if (pts.length >= 6) {
      ratios.push(ratio(p[5], p[4], p[4], p[3], 2));
      dotted(c, pts[3], pts[5], width);
      tag(c, lerp(pts[3], pts[5], 0.5), shownRatio(ratios[1]));
    }
    c.out.info = { ratios };
  },
});

// --- Elliott waves ------------------------------------------------------------------------------------------------

/** Letter size, circle and weight of the five groups of three degrees (smallest first). */
const GROUPS = [
  { font: 11, circle: 14, bold: true },
  { font: 16, circle: 22, bold: false },
  { font: 18, circle: 22, bold: false },
  { font: 20, circle: 28, bold: false },
  { font: 24, circle: 36, bold: true },
];
const upperLower = (upper: string[]): string[][] => [upper, upper.map((l) => l.toLowerCase()), upper, upper.map((l) => l.toLowerCase()), upper];
/** The labels of a wave by group. */
const WAVES: Record<string, string[][]> = {
  elliottImpulse: [['0', '1', '2', '3', '4', '5'], ['0', 'i', 'ii', 'iii', 'iv', 'v'], ['0', '1', '2', '3', '4', '5'], ['0', 'I', 'II', 'III', 'IV', 'V'], ['0', '1', '2', '3', '4', '5']],
  elliottCorrection: upperLower(['0', 'A', 'B', 'C']),
  elliottTriangle: upperLower(['0', 'A', 'B', 'C', 'D', 'E']),
  elliottDouble: upperLower(['0', 'W', 'X', 'Y']),
  elliottTriple: upperLower(['0', 'W', 'X', 'Y', 'X', 'Z']),
};

/** A point's label at a degree: its text and how it is dressed (LineToolElliott.label). */
function elliottLabel(tool: string, degree: number, index: number): { text: string; circle: boolean; group: number } {
  const t = ELLIOTT_DEGREES.length - degree - 1;
  const group = Math.max(0, Math.min(4, Math.floor(t / 3)));
  const dress = t % 3;
  const label = WAVES[tool]?.[group]?.[index] ?? '';
  return { text: dress === 1 ? `(${label})` : label, circle: dress === 2, group };
}

registerTool(Object.keys(WAVES), {
  build(c) {
    const { d, s, pts, prims } = c;
    c.pointHandles();
    if (pts.length < 1) return;
    const color = str(s.color, '#3D85C6');
    if (flag(s.showWave) && pts.length > 1) prims.push({ k: 'path', pts, color, width: num(s.width, 2) });
    // Labels alternate under and over their points, starting from the side of the second move; the first point's
    // label only shows with the anchors, the point still being placed has none.
    let side = pts.length > 2 ? Math.sign(pts[2].y - pts[1].y) || 1 : 1;
    const count = pts.length - (c.f.draft ? 1 : 0);
    const degree = Math.max(0, Math.min(ELLIOTT_DEGREES.length - 1, Math.round(num(s.degree, 7))));
    const labels: string[] = [];
    for (let i = 0; i < count; i++, side = -side) {
      if (i === 0 && !c.active) continue;
      const l = elliottLabel(d.tool, degree, i);
      const group = GROUPS[l.group];
      const centre = { x: pts[i].x, y: pts[i].y + side * (10 + group.circle / 2) };
      if (l.circle) prims.push({ k: 'ellipse', c: centre, rx: group.circle / 2 - 0.5, ry: group.circle / 2 - 0.5, color, width: 1 });
      prims.push({ k: 'label', x: centre.x, y: centre.y, lines: [l.text], size: group.font, color, bold: group.bold, ax: 0, ay: 0, pad: [2, 0], center: true });
      labels.push(l.text);
    }
    c.out.info = { labels, degree };
  },
});
