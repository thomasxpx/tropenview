import { alphaOf, withOpacity } from '../../../lib/color';
import { formatPrice, MINUS } from '../../../lib/format';
import type { XY } from '../geom';
import type { Prim } from '../render';
import { fontOf, imageOf, textWidth } from '../render';
import { registerTool } from '../registry';
import type { Env } from '../shapes';
import type { Drawing } from '../types';
import { C, H, L, O, candleWidth, forecastStatus, ghostBar, patternEnds, shownPattern, timeSpan } from './projectionMath';
import type { PBar } from './projectionMath';
import { arcPoints, flag, len, num, str, sub, tvFill } from './util';

/**
 * TradingView's forecasting tools: Position forecast, Bars pattern and Ghost feed
 * (ref/tv/code/kit/drawings/src/linetoolprediction.js, linetoolbarspattern.js, linetoolghostfeed.js).
 */

// --- Position forecast (LineToolPrediction) ------------------------------------------------------------------------

/** The three 9px pictures of the labels (static/bundles/prediction-*-white.*.png). */
const CLOCK =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAkAAAAJCAQAAABKmM6bAAAAZ0lEQVR4Xl2OsQmAMBRErwgSsHAJV3GHgEVKl3ADixSClViKYPkHfEI+Wsg1j8dxnCQCiQ1jJRFcFIybHsNYCCJXvCSsJonzp/YXbiKzs7d8pavyEBP2yQEji5YV+1KIkmjI/ouRID31wXKLSuZPUAAAAABJRU5ErkJggg==';
const FAILURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAkAAAAJCAQAAABKmM6bAAAARElEQVR4AWMgHvy/9//5f34gzQZiQYSeAyEPkOYE0iAhMJOTAc4ixXjR/13/r/7////h/zn/pSFCT/43/lcHS6X9fwgANMArS3ikrioAAAAASUVORK5CYII=';
const SUCCESS =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAsAAAAKCAQAAADI+WwIAAAAb0lEQVQIHWXAMQpBAQAG4L9eKQdQSr3JpFzC5CoOoJzBSUzK+iallNWkrG99pUymDxHw5Z+RdX4ZOpnmm57aXiuWunnScXAxTGLhqMyNth1muVNq1AYKK2wVeTBGo8JZP2/mgEk+KWxQ5ZfSUS8vV97kThm/FD/aAAAAAElFTkSuQmCC';

const pad2 = (n: number): string => String(n).padStart(2, '0');
/** TradingView's `new DateFormatter()`: yyyy-MM-dd, read in the chart's time zone. */
const isoDate = (user: number): string => {
  const d = new Date(user);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
const clock = (user: number, seconds: boolean): string => {
  const d = new Date(user);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}${seconds ? `:${pad2(d.getUTCSeconds())}` : ''}`;
};
const signedText = (v: number, text: string): string => (v < 0 ? `${MINUS}${text}` : text);

/**
 * `_drawBalloon`: a box of w x h with 3px corners and a 5px pointer whose tip is 6px from `at`; the box is over the
 * point when `over`, under it otherwise, and starts `left` px left of it. Returns the box's top left corner.
 */
function balloon(ctx: CanvasRenderingContext2D, at: XY, w: number, h: number, over: boolean, left: number): XY {
  ctx.beginPath();
  if (over) {
    const o = { x: at.x - left, y: at.y - 6 - 5 - h };
    ctx.moveTo(o.x + 3, o.y);
    ctx.lineTo(o.x + w - 3, o.y);
    ctx.arcTo(o.x + w, o.y, o.x + w, o.y + 3, 3);
    ctx.lineTo(o.x + w, o.y + h - 3);
    ctx.arcTo(o.x + w, o.y + h, o.x + w - 3, o.y + h, 3);
    ctx.lineTo(o.x + left + 5, o.y + h);
    ctx.lineTo(o.x + left, o.y + h + 5);
    ctx.lineTo(o.x + left - 5, o.y + h);
    ctx.lineTo(o.x + 3, o.y + h);
    ctx.arcTo(o.x, o.y + h, o.x, o.y + h - 3, 3);
    ctx.lineTo(o.x, o.y + 3);
    ctx.arcTo(o.x, o.y, o.x + 3, o.y, 3);
    return o;
  }
  const o = { x: at.x - left, y: at.y + 6 + 5 + h };
  ctx.moveTo(o.x + 3, o.y);
  ctx.lineTo(o.x + w - 3, o.y);
  ctx.arcTo(o.x + w, o.y, o.x + w, o.y - 3, 3);
  ctx.lineTo(o.x + w, o.y - h + 3);
  ctx.arcTo(o.x + w, o.y - h, o.x + w - 3, o.y - h, 3);
  ctx.lineTo(o.x + left + 5, o.y - h);
  ctx.lineTo(o.x + left, o.y - h - 5);
  ctx.lineTo(o.x + left - 5, o.y - h);
  ctx.lineTo(o.x + 3, o.y - h);
  ctx.arcTo(o.x, o.y - h, o.x, o.y - h + 3, 3);
  ctx.lineTo(o.x, o.y - 3);
  ctx.arcTo(o.x, o.y, o.x + 3, o.y, 3);
  return { x: o.x, y: o.y - h };
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

registerTool('forecast', {
  build(c) {
    const { d, s, env, pts, prims } = c;
    c.pointHandles();
    const [p0, p1] = pts;
    if (!p1) return;
    const [A, B] = d.points;
    const color = str(s.color, '#2962FF');
    const width = num(s.width, 2);
    const o = sub(p1, p0);
    const rx = Math.abs(o.x);
    const ry = Math.abs(o.y);
    // A quarter of an ellipse around (first x, second y): it leaves the first point level and arrives upright.
    const rising = o.y < 0;
    const from = rising ? Math.PI / 2 : -Math.PI / 2;
    const to = rising ? (o.x > 0 ? 0 : Math.PI) : o.x > 0 ? 0 : -Math.PI;
    prims.push({ k: 'path', pts: arcPoints({ x: p0.x, y: p1.y }, rx, ry, from, to, 0, 48), color, width });
    // The arrow head: its length back along the curve, found by halving the angle ten times.
    const head = Math.max(8, 4 * width);
    let angle: number;
    if (rx < 1 || ry < 1) angle = Math.atan(o.x / o.y);
    else {
      let lo = 0;
      let hi = Math.PI / 2;
      let mid = (lo + hi) / 2;
      let ax = 0;
      let ay = 0;
      if (len(o) > head) {
        for (let k = 0; k < 10; k++) {
          ax = rx * Math.sin(mid);
          ay = ry * (1 - Math.cos(mid));
          const l = Math.hypot(ax - rx, ay - ry);
          if (Math.abs(l - head) < 1) break;
          if (l > head) lo = mid;
          else hi = mid;
          mid = (lo + hi) / 2;
        }
      }
      angle = Math.atan((rx - ax) / (ry - ay));
      if (o.x * o.y < 0) angle = -angle;
    }
    if (!Number.isFinite(angle)) angle = 0;
    const k = rising ? 1 : -1;
    const turned = (x: number, y: number): XY => ({ x: p1.x + x * Math.cos(angle) + y * Math.sin(angle), y: p1.y - x * Math.sin(angle) + y * Math.cos(angle) });
    prims.push({ k: 'path', pts: [turned(0, 0), turned(-head / 2, k * head), turned(head / 2, k * head)], closed: true, fill: color, hitFill: true });

    // The labels.
    const up = B.price > A.price;
    const inverted = env.y(A.price + env.tick) > env.y(A.price);
    const upOnScreen = up !== inverted;
    const delta = B.price - A.price;
    const percent = (delta / Math.abs(A.price)) * 100;
    const userA = env.userTime(A.time);
    const userB = env.userTime(B.time);
    const withTime = env.intraday;
    const seconds = env.step < 60_000;
    const target1 = `${signedText(delta, env.fmt(Math.abs(delta)))} (${signedText(percent, formatPrice(Math.abs(percent), 2))}%)`;
    const target2 = `in ${timeSpan((userB - userA) / 1000)}`;
    const target3 = env.fmt(B.price);
    const target4 = `${isoDate(userB)}${withTime ? `  ${clock(userB, seconds)}` : ''}`;
    const source1 = env.fmt(A.price);
    const source2 = `${isoDate(userA)}${withTime ? ` ${clock(userA, seconds)}` : ''}`;
    const status = forecastStatus(env.bars, Math.round(env.idx(B.time)), B.price, up);
    const transparency = num(s.transparency, 10);
    const f14 = fontOf(14);
    const f11 = fontOf(11);
    const f12 = fontOf(12);
    const f10 = fontOf(10);
    const w1 = textWidth(target1, f14);
    const w2 = textWidth(target2, f14);
    const sp14 = textWidth(' ', f14);
    const w3 = textWidth(target3, f11);
    const w4 = textWidth(target4, f11);
    const sp11 = textWidth(' ', f11);
    const clockWidth = 9;
    const targetWidth = Math.max(w1 + w2 + sp14, w3 + w4 + clockWidth + 2 * sp11) + 8 + 4;
    const targetHeight = 38;
    const targetLeft = Math.max(20, Math.min(targetWidth - 15, p1.x + targetWidth - env.W + 5));
    const sourceWidth = Math.max(textWidth(source1, f12), textWidth(source2, f10)) + 6 + 4;
    const sourceHeight = 32;
    const sourceLeft = Math.max(20, Math.min(sourceWidth - 15, p0.x + sourceWidth - env.W + 5));
    const statusHeight = status ? 24 : 0;
    const dirT = upOnScreen ? -1 : 1;
    const targetBox = {
      left: p1.x - targetLeft, right: p1.x - targetLeft + targetWidth,
      top: Math.min(p1.y + 3 * dirT, p1.y + dirT * (targetHeight + 5 + statusHeight + 3)), bottom: Math.max(p1.y + 3 * dirT, p1.y + dirT * (targetHeight + 5 + statusHeight + 3)),
    };
    const dirS = upOnScreen ? 1 : -1;
    const sourceBox = {
      left: p0.x - sourceLeft, right: p0.x - sourceLeft + sourceWidth,
      top: Math.min(p0.y + 3 * dirS, p0.y + (3 + sourceHeight + 5) * dirS), bottom: Math.max(p0.y + 3 * dirS, p0.y + (3 + sourceHeight + 5) * dirS),
    };
    const colours = {
      targetBack: tvFill(str(s.targetBackColor, '#2962FF'), transparency), targetStroke: tvFill(str(s.targetStrokeColor, '#2962FF'), transparency),
      sourceBack: tvFill(str(s.sourceBackColor, '#2962FF'), transparency), sourceStroke: tvFill(str(s.sourceStrokeColor, '#2962FF'), transparency),
      success: tvFill(str(s.successBackground, '#4CAF50'), transparency), failure: tvFill(str(s.failureBackground, '#F23645'), transparency),
    };
    const centres = '#202020';
    const target: Prim = {
      k: 'custom', box: targetBox,
      paint(ctx) {
        const at = balloon(ctx, p1, targetWidth, targetHeight, upOnScreen, targetLeft);
        ctx.fillStyle = colours.targetBack;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = colours.targetStroke;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = centres;
        ctx.fill();
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.fillStyle = str(s.targetTextColor, '#FFFFFF');
        const x = 2 + at.x + 4;
        const y = 2 + at.y + 3;
        ctx.font = f14;
        ctx.fillText(target1, x, y);
        ctx.fillText(target2, x + w1 + sp14, y);
        ctx.font = f11;
        const y2 = y + 14 + 3;
        ctx.fillText(target3, x, y2);
        const icon = imageOf(CLOCK);
        if (icon) ctx.drawImage(icon, x + w3 + sp11, y2 + 1);
        ctx.fillText(target4, x + w3 + clockWidth + 2 * sp11, y2);
        if (!status) return;
        const bold = fontOf(14, true);
        ctx.font = bold;
        const word = status === 1 ? 'SUCCESS' : 'FAILURE';
        const mark = imageOf(status === 1 ? SUCCESS : FAILURE);
        const wordWidth = textWidth(word, bold);
        const inset = Math.round((targetWidth - wordWidth) / 2);
        ctx.fillStyle = status === 1 ? colours.success : colours.failure;
        const fg = str(status === 1 ? s.successTextColor : s.failureTextColor, '#FFFFFF');
        if (upOnScreen) {
          roundRectPath(ctx, at.x - 1, at.y - 18 - 2, targetWidth + 2, 18, 5);
          ctx.fill();
          ctx.fillStyle = fg;
          ctx.fillText(word, at.x + inset, at.y - 18 + 1);
          if (mark) ctx.drawImage(mark, at.x + inset - mark.width - 4, at.y - 18 - 2 + Math.abs(18 - mark.height) / 2);
        } else {
          roundRectPath(ctx, at.x - 1, at.y + targetHeight + 2, targetWidth + 2, 18, 5);
          ctx.fill();
          ctx.fillStyle = fg;
          ctx.fillText(word, at.x + inset, at.y + targetHeight + 5);
          if (mark) ctx.drawImage(mark, at.x + inset - mark.width - 4, at.y + targetHeight + 10 - Math.abs(18 - mark.height) / 2);
        }
      },
    };
    const source: Prim = {
      k: 'custom', box: sourceBox,
      paint(ctx) {
        const at = balloon(ctx, p0, sourceWidth, sourceHeight, !upOnScreen, sourceLeft);
        ctx.fillStyle = colours.sourceBack;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = colours.sourceStroke;
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = str(s.sourceTextColor, '#FFFFFF');
        const x = 2 + at.x + 3;
        const y = 2 + at.y + 2;
        ctx.font = f12;
        ctx.fillText(source1, x, y);
        ctx.font = f10;
        ctx.fillText(source2, x, y + 12 + 2);
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = centres;
        ctx.fill();
      },
    };
    prims.push(target, source);
    c.out.info = { status, up, target: [target1, target2, target3, target4], source: [source1, source2], targetBox, sourceBox, head };
  },
});

// --- Bars pattern (LineToolBarsPattern) ----------------------------------------------------------------------------

const patternOf = (d: Drawing): PBar[] => {
  const raw = d.data?.pattern;
  return Array.isArray(raw) ? (raw as PBar[]).filter((b) => Array.isArray(b) && b.length === 4 && b.every((v) => Number.isFinite(v))) : [];
};

const barIndex = (env: Env, time: number): number => Math.max(0, Math.min(env.bars.length - 1, Math.round(env.idx(time))));

registerTool('barsPattern', {
  build(c) {
    const { d, s, env, pts, prims, handles } = c;
    const [p0, p1] = pts;
    const mode = num(s.mode, 0);
    const pattern = shownPattern(patternOf(d), !!s.mirrored, !!s.flipped);
    if (pattern.length === 0 || !p1) {
      // While it is placed: a line through the pane at each point and the line between them.
      const grey = '#808080';
      for (const p of pts) prims.push({ k: 'seg', a: { x: p.x, y: -20 }, b: { x: p.x, y: env.H + 20 }, color: grey, width: 1, nohit: true });
      if (p1) prims.push({ k: 'seg', a: p0, b: p1, color: grey, width: 1 });
      return;
    }
    const color = str(s.barColor, '#2962FF');
    const n = pattern.length;
    const spacing = n > 1 ? Math.abs(p0.x - p1.x) / (n - 1) : 0;
    const [firstPrice, lastPrice] = patternEnds(pattern, mode, !!s.flipped);
    // The pattern is as high as its two points are apart: their distance on screen over the pattern's own.
    const own = env.y(lastPrice) - env.y(firstPrice);
    const scale = own ? Number(((p1.y - p0.y) / own).toFixed(8)) : 1;
    const y = (price: number): number => env.y(price) * scale;
    const left = env.idx(d.points[0].time) < env.idx(d.points[1].time) ? p0 : p1;
    const shift = left.y - y(firstPrice);
    const xs: number[] = [];
    if (mode === 0 || mode === 2) {
      const fill = tvFill(color, 10);
      for (let i = 0; i < n; i++) {
        const x = Math.round(left.x + i * spacing + 0.5);
        xs.push(x);
        const [a, b] = mode === 0 ? [pattern[i][H], pattern[i][L]] : [pattern[i][O], pattern[i][C]];
        const ya = Math.round(y(a)) + shift;
        const yb = Math.round(y(b)) + shift;
        prims.push({ k: 'path', pts: [{ x: x - 1, y: ya }, { x: x + 1, y: ya }, { x: x + 1, y: yb }, { x: x - 1, y: yb }], closed: true, color, width: 1, fill, hitFill: true });
      }
    } else {
      const value = (b: PBar): number => (mode === 1 ? b[C] : mode === 3 ? b[O] : mode === 4 ? b[H] : mode === 5 ? b[L] : (b[H] + b[L]) / 2);
      const line: XY[] = pattern.map((b, i) => {
        const x = Math.round(left.x + i * spacing + 0.5);
        xs.push(x);
        return { x, y: y(value(b)) + shift };
      });
      prims.push({ k: 'path', pts: line, color: tvFill(color, 10), width: 2 });
    }
    handles.push({ id: 0, x: p0.x, y: p0.y }, { id: 1, x: p1.x, y: p1.y });
    c.out.info = { bars: n, spacing, scale, shift, xs: [xs[0], xs[xs.length - 1]], firstPrice, lastPrice };
  },
  // `_preparePoint`: a point sits on a bar that exists, 5% of the pane over its high (its close in the line modes).
  place(p, _placed, env, style) {
    if (env.bars.length === 0) return p;
    const index = barIndex(env, p.time);
    const bar = env.bars[index];
    const price = num(style.mode, 0) === 0 ? bar.high : bar.close;
    return { time: env.timeOf(index), price: env.priceAt(env.y(price) - 0.05 * env.H) };
  },
  // `addPoint`: the bars between the two clicks are copied; the second point lands where the pattern ends.
  create(d, env) {
    if (d.points.length < 2 || env.bars.length === 0) return;
    const i0 = barIndex(env, d.points[0].time);
    const i1 = barIndex(env, d.points[1].time);
    const from = Math.min(i0, i1);
    const to = Math.max(i0, i1);
    const pattern: PBar[] = [];
    for (let i = from; i <= to; i++) pattern.push([env.bars[i].open, env.bars[i].high, env.bars[i].low, env.bars[i].close]);
    d.data = { ...(d.data ?? {}), pattern };
    if (pattern.length === 0) return;
    const first = i0 > i1 ? d.points[1] : d.points[0];
    const [firstPrice, lastPrice] = patternEnds(pattern, num(d.style.mode, 0), false);
    d.points = [
      { time: env.timeOf(from), price: first.price },
      { time: env.timeOf(to), price: first.price + (lastPrice - firstPrice) },
    ];
  },
  // `setPoint`: the first point stays left of the second.
  drag(d, id, p, _at, env) {
    if (d.points.length < 2 || (id !== 0 && id !== 1)) return false;
    const other = Math.round(env.idx(d.points[1 - id].time));
    let index = Math.round(env.idx(p.time));
    if (id === 1 && index <= other) index = other + 1;
    if (id === 0 && index >= other) index = other - 1;
    d.points[id] = { time: env.timeOf(index), price: p.price };
    return true;
  },
  // `_mirror`, `_flip`: either swaps the prices of the two points; `_updateLastPoint` for a new mode.
  changed(next, prev, env) {
    if (next.points.length < 2) return;
    const toggles = (prev.style.mirrored ? 1 : 0) + (next.style.mirrored ? 1 : 0) + (prev.style.flipped ? 1 : 0) + (next.style.flipped ? 1 : 0);
    if (toggles % 2 === 1) {
      const [a, b] = next.points;
      next.points = [{ time: a.time, price: b.price }, { time: b.time, price: a.price }];
    }
    const mode = num(next.style.mode, 0);
    if (env && mode !== num(prev.style.mode, 0)) {
      // The pattern keeps its scale: the second point moves to where the new mode's last price falls.
      const before = shownPattern(patternOf(prev), !!prev.style.mirrored, !!prev.style.flipped);
      const after = shownPattern(patternOf(next), !!next.style.mirrored, !!next.style.flipped);
      if (before.length === 0 || after.length === 0) return;
      const [f0, l0] = patternEnds(before, num(prev.style.mode, 0), !!prev.style.flipped);
      const own0 = env.y(l0) - env.y(f0);
      const scale = own0 ? Number(((env.y(prev.points[1].price) - env.y(prev.points[0].price)) / own0).toFixed(8)) : 1;
      const [f1, l1] = patternEnds(after, mode, !!next.style.flipped);
      const y = Number((scale * (env.y(l1) - env.y(f1))).toFixed(8)) + env.y(next.points[0].price);
      const price = env.priceAt(y);
      if (Number.isFinite(price)) next.points = [next.points[0], { time: next.points[1].time, price }];
    }
  },
});

// --- Ghost feed (LineToolGhostFeed) --------------------------------------------------------------------------------

registerTool('ghostFeed', {
  build(c) {
    const { d, s, env, pts, prims, f } = c;
    c.pointHandles();
    if (pts.length < 2) return;
    const grey = '#808080';
    for (let i = 1; i < pts.length; i++) prims.push({ k: 'seg', a: pts[i - 1], b: pts[i], color: grey, width: 1 });
    // New bars on another interval, as TradingView regenerates them there.
    const seed = num(d.data?.seed, 1) ^ Math.round(env.step / 1000);
    const averageHL = num(s.averageHL, 20);
    const variance = num(s.variance, 50);
    const base = Math.round(1 / env.tick);
    const alpha = 1 - num(s.transparency, 50) / 100;
    const shade = (colour: string): string => withOpacity(colour, alphaOf(colour) * alpha);
    const upColor = shade(str(s.upColor, '#ACE5DC'));
    const downColor = shade(str(s.downColor, '#FAA1A4'));
    const borderUp = shade(str(s.borderUpColor, '#089981'));
    const borderDown = shade(str(s.borderDownColor, '#F23645'));
    const wick = shade(str(s.wickColor, '#808080'));
    const drawWick = flag(s.drawWick);
    const drawBorder = flag(s.drawBorder);
    const body = candleWidth(env.barSpacing);
    const firstVisible = Math.floor(env.idx(env.timeAt(0, false))) - 1;
    const lastVisible = Math.ceil(env.idx(env.timeAt(env.W, false))) + 1;
    const counts: number[] = [];
    // The last point of a feed that is still being placed is the pointer: its segment has no bars yet.
    const segments = f.draft ? pts.length - 2 : pts.length - 1;
    for (let k = 0; k < segments; k++) {
      const i0 = Math.round(env.idx(d.points[k].time));
      const i1 = Math.round(env.idx(d.points[k + 1].time));
      if (i0 === i1) {
        counts.push(0);
        continue;
      }
      const span = Math.abs(i1 - i0);
      // The first segment has a bar on every bar of its span, the later ones one fewer (`_range`).
      const size = k ? span - 1 : span;
      counts.push(size);
      const origin = Math.min(i0, i1);
      const [leftY, rightY] = pts[k].x > pts[k + 1].x ? [pts[k + 1].y, pts[k].y] : [pts[k].y, pts[k + 1].y];
      const step = (rightY - leftY) / (size - 1);
      const from = Math.max(0, firstVisible - origin);
      const to = Math.min(size - 1, lastVisible - origin);
      for (let e = from; e <= to; e++) {
        const bar = ghostBar(seed, k, e, averageHL, variance, base);
        // A segment of one bar has no slope to stand on and stays empty, as on TradingView.
        const lineY = leftY + e * step;
        if (!Number.isFinite(lineY)) continue;
        const price = env.priceAt(lineY);
        const x = Math.round(env.x(env.timeOf(origin + e)));
        const yo = env.y(price + bar.o);
        const yh = env.y(price + bar.h);
        const yl = env.y(price + bar.l);
        const yc = env.y(price + bar.c);
        if (![yo, yh, yl, yc].every(Number.isFinite)) continue;
        const rising = bar.c >= bar.o;
        if (drawWick) prims.push({ k: 'seg', a: { x, y: yh }, b: { x, y: yl }, color: wick, width: 1 });
        const half = body / 2;
        const top = Math.min(yo, yc);
        const bottom = Math.max(Math.max(yo, yc), top + 1);
        prims.push({
          k: 'path', closed: true, hitFill: true, fill: rising ? upColor : downColor, ...(drawBorder && body > 2 ? { color: rising ? borderUp : borderDown, width: 1 } : {}),
          pts: [{ x: x - half, y: top }, { x: x + half, y: top }, { x: x + half, y: bottom }, { x: x - half, y: bottom }],
        });
      }
    }
    c.out.info = { segments: counts, averageHL, variance, seed, base };
  },
  // The ATR in minticks of the bars on the chart is where the bar height starts (`_calculateATR`).
  create(d, env) {
    let sum = 0;
    for (const b of env.bars) sum += b.high - b.low;
    const atr = env.bars.length ? (sum / env.bars.length) * Math.round(1 / env.tick) : 0;
    d.style = { ...d.style, averageHL: Math.max(1, Math.round(atr)) };
    d.data = { ...(d.data ?? {}), seed: Math.floor(Math.random() * 0x7fffffff) + 1 };
  },
  // A click on the bar of the last point ends the feed.
  endsAt(points, p, env) {
    const last = points[points.length - 1];
    return !!last && Math.round(env.idx(last.time)) === Math.round(env.idx(p.time));
  },
  // `_regenerate`: new bars when their height or variance changes.
  changed(next, prev) {
    if (next.style.averageHL !== prev.style.averageHL || next.style.variance !== prev.style.variance) {
      next.data = { ...(next.data ?? {}), seed: Math.floor(Math.random() * 0x7fffffff) + 1 };
    }
  },
});

