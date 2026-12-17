import { toHex } from '../../../lib/color';
import type { XY } from '../geom';
import type { BuildCtx } from '../registry';
import { registerTool } from '../registry';
import { alongLine, flag, lerp, num, reachOf, str, stretch } from './util';

/**
 * Flat top/bottom and Disjoint channel (TradingView's LineToolFlatBottom and LineToolDisjointChannel,
 * ref/tv/code/kit/drawings/src/linetoolflatbottom.js and linetooldisjointangle.js).
 *
 * Both are a trend line through the first two points and a second line over the same bars. The flat one's second
 * line is level at the third point's price; the disjoint one's ends at the third point's price and mirrors the first
 * line's slope. The fourth corner is derived (`getPoint(3)`), and both have an anchor on it.
 */

function channel(c: BuildCtx, second: (a: XY, b: XY, y3: number) => [XY, XY]): void {
  const { d, s, env, pts, prims, handles, lines } = c;
  const [a, b] = pts;
  const color = str(s.color, '#2962FF');
  const width = num(s.width, 2);
  const dash = num(s.lineStyle, 0);
  if (!b) {
    c.pointHandles();
    return;
  }
  const ext = (s.extendLeft ? 1 : 0) | (s.extendRight ? 2 : 0);
  const arrows = { arrowA: s.leftEnd === 1, arrowB: s.rightEnd === 1 };
  const priceTags = (p: XY, other: XY, price: number): void => {
    if (!flag(s.priceLabels, false)) return;
    // Outside the line's end, 6px away from it (the view's TextRenderer data).
    const right = p.x > other.x;
    prims.push({
      k: 'label', x: p.x + (right ? 6 : -6), y: p.y, lines: [env.fmt(price)], size: num(s.priceSize, 12), color: str(s.priceColor, color),
      bold: !!s.priceBold, italic: !!s.priceItalic, ax: right ? -1 : 1, ay: 0, nohit: true,
    });
  };
  if (pts.length < 3) {
    prims.push({ k: 'seg', a, b, ext, color, width, dash, ...arrows });
    priceTags(a, b, d.points[0].price);
    priceTags(b, a, d.points[1].price);
    c.pointHandles();
    return;
  }
  // p3 is the corner over the second point, p4 the one over the first.
  const [p4, p3] = second(a, b, pts[2].y);
  if (flag(s.fillOn) && s.fill) {
    const reach = reachOf(env);
    const [a1, b1] = stretch(a, b, !!s.extendLeft, !!s.extendRight, reach);
    const [a2, b2] = stretch(p4, p3, !!s.extendLeft, !!s.extendRight, reach);
    // The lines may cross: the canvas then fills the two triangles between them, as TradingView's renderer does.
    prims.push({ k: 'path', pts: [a1, b1, b2, a2], closed: true, fill: s.fill as string, nohit: true });
  }
  if (lines.length) {
    const v = num(s.textV, 0);
    const upperFirst = a.y < p4.y;
    const base: [XY, XY] = v === 1 ? [lerp(a, p4, 0.5), lerp(b, p3, 0.5)] : (v === 0) === upperFirst ? [a, b] : [p4, p3];
    alongLine(prims, base[0], base[1], lines, s, { v, h: num(s.textH, 0) });
  }
  prims.push({ k: 'seg', a, b, ext, color, width, dash, ...arrows });
  prims.push({ k: 'seg', a: p4, b: p3, ext, color, width, dash, ...arrows });
  priceTags(a, b, d.points[0].price);
  priceTags(b, a, d.points[1].price);
  priceTags(p3, p4, env.priceAt(p3.y));
  priceTags(p4, p3, env.priceAt(p4.y));
  handles.push({ id: 0, x: a.x, y: a.y }, { id: 1, x: b.x, y: b.y }, { id: 2, x: p3.x, y: p3.y });
  // The fourth anchor comes once the tool is placed (`lineBeingCreated`).
  if (!c.f.draft) handles.push({ id: 3, x: p4.x, y: p4.y });
  c.out.info = { second: [p4, p3].map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, price: env.priceAt(p.y) })), color: toHex(color) };
}

registerTool('flatTopBottom', {
  build: (c) => channel(c, (a, b, y3) => [{ x: a.x, y: y3 }, { x: b.x, y: y3 }]),
  // LineToolFlatBottom.setPoint: the corner over the second point moves that point's bar and the level, the one
  // over the first point the first point's bar and the level.
  drag(d, id, p) {
    const pts = d.points;
    if (pts.length < 3) return false;
    if (id === 2) {
      pts[1].time = p.time;
      pts[2] = { time: p.time, price: p.price };
      return true;
    }
    if (id === 3) {
      pts[0].time = p.time;
      pts[2].price = p.price;
      return true;
    }
    if (id === 1) {
      pts[1] = p;
      pts[2].time = p.time;
      return true;
    }
    return false;
  },
  complete: (points) => (points.length === 3 ? [points[0], points[1], { time: points[1].time, price: points[2].price }] : points),
});

registerTool('disjointChannel', {
  // The second line ends at the third point's price and starts as far from it as the first line rises, mirrored.
  build: (c) => channel(c, (a, b, y3) => [{ x: a.x, y: y3 + (b.y - a.y) }, { x: b.x, y: y3 }]),
  // LineToolDisjointChannel.setPoint.
  drag(d, id, p) {
    const pts = d.points;
    if (pts.length < 3) return false;
    if (id === 0) {
      pts[0] = p;
      return true;
    }
    if (id === 1) {
      // The two ends over the second bar stay centred on the price they were centred on.
      const centre = (pts[1].price + pts[2].price) / 2;
      pts[1] = p;
      pts[2] = { time: p.time, price: p.price - 2 * (p.price - centre) };
      return true;
    }
    if (id === 2) {
      pts[2] = { time: pts[1].time, price: p.price };
      return true;
    }
    if (id === 3) {
      const rise = p.price - pts[2].price;
      pts[0] = { time: p.time, price: pts[1].price - rise };
      return true;
    }
    return false;
  },
  complete: (points) => (points.length === 3 ? [points[0], points[1], { time: points[1].time, price: points[2].price }] : points),
});
