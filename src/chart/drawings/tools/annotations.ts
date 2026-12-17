import type { XY } from '../geom';
import { fontOf, labelBox, textWidth, wrapText } from '../render';
import type { Prim } from '../render';
import { registerTool } from '../registry';
import type { Env } from '../shapes';
import type { Drawing } from '../types';
import { flag, num, str } from './util';
import { CELL_ACTIVE_LINE, CELL_BORDER, CELL_PADDING, cellTextWidth, layoutTable, minColumnWidth, minRowHeight, cellTextHeight, scaleSizes, tableOf } from './tableMath';
import type { TableData } from './tableMath';

/**
 * TradingView's annotation tools that carry more than a text box: Pin (LineToolNote), Comment, Signpost, Flag mark
 * and Table, from pretty/line-tool-note, line-tool-comment, line-tool-signpost, line-tool-table and
 * ref/tv/code/kit/drawings/src/linetoolflagmark.js. Sizes, offsets and colours are theirs (dark theme).
 */

const BLUE = '#2962FF';
/** color-cold-gray-500: the pole of a flag and of a signpost. */
const POLE = '#808080';

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radii: [number, number, number, number]): void {
  const [tl, tr, br, bl] = radii.map((r) => Math.max(0, Math.min(r, w / 2, h / 2)));
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

// --- Flag mark -----------------------------------------------------------------------------------------------------------

/** The pennant: 17 by 10, beside a pole of 20. */
const FLAG = 'M0 .5C0 .22.22 0 .5 0h16c.4 0 .64.46.4.8l-2.8 3.9a.5.5 0 0 0 0 .6l2.8 3.9a.5.5 0 0 1-.4.8H.5a.5.5 0 0 1-.5-.5z';
let flagPath: Path2D | null = null;

registerTool('flagMark', {
  build(c) {
    const { s, pts, prims } = c;
    const p = pts[0];
    if (!p) return;
    const color = str(s.flagColor, BLUE);
    prims.push({
      k: 'custom',
      box: { left: p.x, top: p.y - 20, right: p.x + 19, bottom: p.y },
      paint(ctx) {
        if (!flagPath) flagPath = new Path2D(FLAG);
        ctx.translate(Math.round(p.x), Math.round(p.y - 20));
        ctx.fillStyle = POLE;
        roundRectPath(ctx, 0, 0, 1, 20, [1, 1, 1, 1]);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.translate(2, 0);
        ctx.fill(flagPath);
      },
    });
    c.pointHandles();
  },
});

// --- Comment -------------------------------------------------------------------------------------------------------------

registerTool('comment', {
  build(c) {
    const { s, pts, prims, lines } = c;
    const p = pts[0];
    if (!p) return;
    const size = num(s.fontSize, 16);
    const padV = Math.round(size / 1.3);
    // The text box stands on the point with its lower left corner; the balloon is that box.
    const label: Extract<Prim, { k: 'label' }> = { k: 'label', x: p.x, y: p.y, lines: lines.length > 0 ? lines : [''], size, color: str(s.textColor, '#FFFFFF'), ax: -1, ay: 1, pad: [12, padV], lh: size };
    const box = labelBox(label);
    const width = box.width % 2 ? box.width + 1 : box.width;
    const radius = Math.min(width, size + 2 * padV) / 2;
    const bg = str(s.bg, BLUE);
    const border = str(s.border, BLUE);
    prims.push({
      k: 'custom',
      box: { left: box.left, top: box.top, right: box.left + width, bottom: box.top + box.height },
      paint(ctx) {
        // Round on three corners, 2px on the one that stands on the point.
        roundRectPath(ctx, box.left, box.top, width, box.height, [radius, radius, radius, 2]);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.strokeStyle = border;
        ctx.lineWidth = 2;
        ctx.stroke();
      },
    });
    prims.push({ ...label, nohit: true });
    c.pointHandles();
    c.out.info = { box: [box.left, box.top, width, box.height], radius };
  },
});

// --- Pin (LineToolNote) --------------------------------------------------------------------------------------------------

/** The pin: 24 by 30, its tip on the point. */
const PIN = 'm12 30 .88-.77C20.25 22.73 24 17.07 24 12.09 24 5.04 18.54 0 12 0S0 5.04 0 12.1c0 4.97 3.75 10.64 11.12 17.13L12 30Zm0-13a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z';
let pinPath: Path2D | null = null;
const TIP = { width: 236, vertMargin: 13, pad: 12, lineSpacing: 5, radius: 4, apex: 1.2, edgeY: 10, edgeX: 10, caretWidth: 12, caretHeight: 10, noCaretX: 24 };

/** Where a pin's balloon goes: over the pin, or under its point when there is no room; kept inside the pane. */
function pinBalloon(p: XY, lines: number, size: number, paneWidth: number): { left: number; top: number; width: number; height: number; caret: 'top' | 'bottom' | null } {
  const width = Math.min(TIP.width, paneWidth);
  const height = lines * size + 2 * TIP.pad + (lines > 1 ? (lines - 1) * TIP.lineSpacing : 0);
  let left = Math.round(p.x - width / 2);
  let top = Math.round(p.y - 30 - height - TIP.vertMargin);
  const noCaret = p.x < TIP.noCaretX || p.x + TIP.noCaretX > paneWidth;
  let caret: 'top' | 'bottom' | null = noCaret ? null : 'top';
  if (top < TIP.edgeY) top = p.y + TIP.vertMargin;
  else if (!noCaret) caret = 'bottom';
  if (left < TIP.edgeX) left = TIP.edgeX;
  else if (left + width + TIP.edgeX > paneWidth) left = paneWidth - width - TIP.edgeX;
  return { left, top, width, height, caret };
}

/** The balloon's outline: corners of 4px and a caret of 12 by 10 on its top or bottom edge, under or over the point. */
function balloonPath(ctx: CanvasRenderingContext2D, b: { left: number; top: number; width: number; height: number; caret: 'top' | 'bottom' | null }, x: number): void {
  const r = TIP.radius;
  const { left: g, top: t, width: w, height: h } = b;
  const from = x - TIP.caretWidth / 2;
  const to = x + TIP.caretWidth / 2;
  const angle = Math.atan(TIP.caretHeight / (TIP.caretWidth / 2));
  const cx = Math.cos(angle) * r;
  const cy = Math.sin(angle) * r;
  ctx.beginPath();
  ctx.moveTo(g, t + r);
  ctx.arcTo(g, t, g + r, t, r);
  if (b.caret === 'top') {
    const tip = t - TIP.caretHeight;
    ctx.lineTo(from - r, t);
    ctx.arcTo(from, t, from + cx, t - cy, r);
    ctx.lineTo(x - cx * TIP.apex, tip + cy * TIP.apex);
    ctx.arcTo(x, tip, x + cx * TIP.apex, tip + cy * TIP.apex, cx * TIP.apex);
    ctx.lineTo(to - cx, t - cy);
    ctx.arcTo(to, t, to + r, t, r);
  }
  ctx.lineTo(g + w - r, t);
  ctx.arcTo(g + w, t, g + w, t + r, r);
  ctx.lineTo(g + w, t + h - r);
  ctx.arcTo(g + w, t + h, g + w - r, t + h, r);
  if (b.caret === 'bottom') {
    const e = t + h;
    const tip = e + TIP.caretHeight;
    ctx.lineTo(to + r, e);
    ctx.arcTo(to, e, to - cx, e + cy, r);
    ctx.lineTo(x + cx * TIP.apex, tip - cy * TIP.apex);
    ctx.arcTo(x, tip, x - cx * TIP.apex, tip - cy * TIP.apex, cx * TIP.apex);
    ctx.lineTo(from + cx, e + cy);
    ctx.arcTo(from, e, from - r, e, r);
  }
  ctx.lineTo(g + r, t + h);
  ctx.arcTo(g, t + h, g, t + h - r, r);
  ctx.closePath();
}

registerTool('pin', {
  build(c) {
    const { d, s, env, pts, prims, f } = c;
    const p = pts[0];
    if (!p) return;
    const color = str(s.markerColor, BLUE);
    prims.push({
      k: 'custom',
      box: { left: p.x - 12, top: p.y - 30, right: p.x + 12, bottom: p.y },
      paint(ctx) {
        if (!pinPath) pinPath = new Path2D(PIN);
        ctx.translate(Math.round(p.x) - 12, Math.round(p.y) - 30);
        ctx.fillStyle = color;
        ctx.fill(pinPath, 'evenodd');
      },
    });
    c.pointHandles();
    // Its text shows while the pin is hovered or selected.
    if (!(f.selected || f.hovered) || f.draft) return;
    const size = num(s.fontSize, 14);
    const font = fontOf(size, !!s.bold, !!s.italic);
    const width = Math.min(TIP.width, env.W);
    const lines = wrapText(d.text ?? '', font, width - 2 * TIP.pad);
    const b = pinBalloon(p, lines.length, size, env.W);
    const bg = flag(s.bgOn, true) ? str(s.bg, '#222222') : null;
    const border = flag(s.borderOn, false) ? str(s.border, '#464646') : null;
    prims.push({
      k: 'custom',
      // The balloon and the gap between it and the pin belong to the pin.
      box: { left: b.left, top: Math.min(b.top, p.y - 30), right: b.left + b.width, bottom: Math.max(b.top + b.height, p.y - 30) },
      paint(ctx) {
        if (bg) {
          ctx.save();
          ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
          ctx.shadowBlur = 4;
          ctx.shadowOffsetY = 2;
          ctx.fillStyle = bg;
          balloonPath(ctx, b, Math.round(p.x) + 0.5);
          ctx.fill();
          ctx.restore();
        }
        if (border) {
          ctx.strokeStyle = border;
          ctx.lineWidth = 1;
          balloonPath(ctx, { ...b, left: b.left + 0.5, top: b.top + 0.5, width: b.width - 1, height: b.height - 1 }, Math.round(p.x) + 0.5);
          ctx.stroke();
        }
      },
    });
    // The text: lines of the font's size, 5px apart, 12px inside the balloon.
    prims.push({
      k: 'label', x: b.left, y: b.top, lines, size, color: str(s.textColor, '#DBDBDB'), bold: !!s.bold, italic: !!s.italic, ax: -1, ay: -1,
      pad: [TIP.pad, TIP.pad - TIP.lineSpacing / 2], lh: size + TIP.lineSpacing, nohit: true,
    });
    c.out.info = { balloon: [b.left, b.top, b.width, b.height], caret: b.caret, lines: lines.length };
  },
});

// --- Signpost ------------------------------------------------------------------------------------------------------------

const POST = { circle: 35, circleBorder: 1, labelOffset: 10, padV: 6, padH: 8, wrap: 134, lineSpacing: 3, radius: 4, emoji: 16 };

/** The bar a signpost stands on: the last one at or before its time, and whether that bar holds the time. */
export function postBar(env: Env, time: number): { high: number; low: number; x: number; time: number } | null {
  const bars = env.bars;
  if (bars.length === 0 || time < bars[0].timestamp || time >= bars[bars.length - 1].timestamp + env.step) return null;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].timestamp <= time) lo = mid;
    else hi = mid - 1;
  }
  return { high: bars[lo].high, low: bars[lo].low, x: env.x(bars[lo].timestamp), time: bars[lo].timestamp };
}

/** TradingView's positionToCoordinate: `position` per cent of the room between a level and the pane's edge away from it. */
export function postY(position: number, height: number, y0: number, direction: number): number {
  const room = Math.min(height, Math.max(0, direction === 1 ? y0 : height - y0));
  return y0 - direction * Math.abs((room * position) / 100);
}

/**
 * The position a signpost takes for a point: over its bar's high (per cent of the room above it) for a price at or
 * over the bar's low, under the low otherwise. Without a bar the middle of the pane is the level.
 */
export function postPosition(price: number, bar: { high: number; low: number } | null, env: Env): number {
  const height = env.H;
  let level = height / 2;
  let direction = price >= env.priceAt(level) ? 1 : -1;
  let at = price;
  if (bar) {
    direction = price >= bar.low ? 1 : -1;
    level = env.y(direction === 1 ? bar.high : bar.low);
    if (direction === 1) at = Math.max(bar.high, price);
  }
  const room = direction === 1 ? level : height - level;
  const distance = Math.min(height, Math.abs(env.y(at) - level));
  return room > 0 ? Math.max(0, Math.min(100, (100 * distance) / room)) * direction : 0;
}

registerTool('signpost', {
  build(c) {
    const { d, s, env, pts, prims, handles, lines } = c;
    const A = d.points[0];
    if (!A || !pts[0]) return;
    const position = num(s.position, 50);
    const direction = position >= 0 ? 1 : -1;
    const bar = postBar(env, A.time);
    const x = bar ? bar.x : pts[0].x;
    // On a bar the pole starts 3px off its high or low; without one it rises from the bottom of the pane.
    const level = bar ? env.y(direction === 1 ? bar.high : bar.low) : env.H / 2;
    const poleStart = bar ? level - direction * 3 : env.H;
    let y = postY(position, env.H, level, direction);
    if (y >= -1e-10 && y <= env.H + 1e-10) y = Math.min(env.H - 2, Math.max(2, y));
    const size = num(s.fontSize, 12);
    const font = fontOf(size, !!s.bold, !!s.italic);
    const text = wrapText(lines.join('\n'), font, POST.wrap);
    const label: Extract<Prim, { k: 'label' }> = {
      k: 'label', x, y, lines: text.length > 0 ? text : [''], size, color: '#DBDBDB', bold: !!s.bold, italic: !!s.italic, ax: 0, ay: direction === 1 ? -1 : 1,
      bg: '#000000', border: '#222222', pad: [POST.padH, POST.padV - POST.lineSpacing / 2], lh: size + POST.lineSpacing, radius: POST.radius, center: true,
    };
    const height = labelBox(label).height;
    // The label keeps clear of the bar: its near edge is never past the pole's start.
    if (bar) y = direction === 1 ? Math.min(poleStart - height, y) : Math.max(poleStart + height, y);
    label.y = y;
    const plate = flag(s.showImage, false);
    const beyond = plate ? POST.labelOffset + 2 * POST.circle : 0;
    const poleEnd = y + (height + beyond) * direction;
    prims.push({ k: 'seg', a: { x: Math.round(x) + 0.5, y: poleStart }, b: { x: Math.round(x) + 0.5, y: poleEnd }, color: POLE, width: 1 });
    if (plate) {
      const centre = { x: Math.round(x) + 0.5, y: Math.round(y + (height + POST.labelOffset + POST.circle) * direction) + 0.5 };
      const fill = str(s.plateColor, BLUE);
      const emoji = str(s.emoji, '🙂');
      prims.push({
        k: 'custom',
        box: { left: centre.x - POST.circle, top: centre.y - POST.circle, right: centre.x + POST.circle, bottom: centre.y + POST.circle },
        paint(ctx) {
          ctx.save();
          ctx.shadowOffsetY = 1;
          ctx.shadowColor = 'rgba(0,0,0,0.4)';
          ctx.shadowBlur = 4;
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.arc(centre.x, centre.y, POST.circle, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.font = `${POST.emoji * 2}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(emoji, centre.x, centre.y + 2);
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = POST.circleBorder;
          ctx.beginPath();
          ctx.arc(centre.x, centre.y, POST.circle - POST.circleBorder / 2, 0, Math.PI * 2);
          ctx.stroke();
        },
      });
    }
    prims.push(label);
    handles.push({ id: 0, x, y, cursor: 'ns-resize' });
    c.out.info = { position, direction, onBar: !!bar, level, poleStart, poleEnd, labelY: y, labelHeight: height, plate };
  },
  // Its point is a bar and a position in per cent of the room over or under that bar.
  create(d, env) {
    const A = d.points[0];
    if (A) d.style = { ...d.style, position: postPosition(A.price, postBar(env, A.time), env) };
  },
  drag(d, _id, p, _at, env, _shift, start) {
    // The anchor moves it up and down on its bar.
    const A = start.points[0];
    d.points = [{ time: A.time, price: p.price }];
    d.style = { ...d.style, position: postPosition(p.price, postBar(env, A.time), env) };
    return true;
  },
  move(d, start, bars, dy, env) {
    const A = start.points[0];
    const time = env.shift(A.time, bars);
    const from = postBar(env, A.time);
    const position = num(start.style.position, 50);
    const direction = position >= 0 ? 1 : -1;
    const level = from ? env.y(direction === 1 ? from.high : from.low) : env.H / 2;
    // The label goes with the pointer: its new height is read against the new bar.
    const y = postY(position, env.H, level, direction) + dy;
    const price = env.priceAt(y);
    d.points = [{ time, price }];
    d.style = { ...d.style, position: postPosition(price, postBar(env, time), env) };
    return true;
  },
});

// --- Table ---------------------------------------------------------------------------------------------------------------

/** Anchor ids: the four corners, then the lines between columns and rows. */
const CORNER = { topLeft: 0, bottomLeft: 1, topRight: 2, bottomRight: 3 };
const COLUMN_EDGE = 100;
const ROW_EDGE = 1000;

interface TableGeometry {
  table: TableData;
  size: number;
  font: string;
  symbol: number;
  lines: string[][][];
  xs: number[];
  ys: number[];
  heights: number[];
}

function tableGeometry(d: Drawing): TableGeometry {
  const table = tableOf(d.data?.table);
  const size = num(d.style.fontSize, 14);
  const font = fontOf(size);
  const symbol = textWidth('0', font);
  const wrap = (text: string, c: number): string[] => wrapText(text, font, cellTextWidth(table.widths[c], symbol));
  const lines = table.cells.map((row) => row.map(wrap));
  // The rows as high as their tallest wrapped text.
  const layout = layoutTable(table, size, (text, c) => wrap(text, c).length);
  return { table, size, font, symbol, lines, xs: layout.xs, ys: layout.ys, heights: layout.heights };
}

/** The cell of a table under a pane point, or null. */
function cellAt(d: Drawing, at: XY, env: Env): [number, number] | null {
  const A = d.points[0];
  if (!A) return null;
  const g = tableGeometry(d);
  const x = at.x - env.x(A.time);
  const y = at.y - env.y(A.price);
  if (x < 0 || y < 0 || x >= g.xs[g.xs.length - 1] || y >= g.ys[g.ys.length - 1]) return null;
  const column = g.xs.findIndex((edge, i) => i > 0 && x < edge) - 1;
  const row = g.ys.findIndex((edge, i) => i > 0 && y < edge) - 1;
  return row >= 0 && column >= 0 ? [row, column] : null;
}

registerTool('table', {
  build(c) {
    const { d, s, pts, prims, handles, f } = c;
    const p = pts[0];
    if (!p) return;
    const g = tableGeometry(d);
    const left = Math.round(p.x);
    const top = Math.round(p.y);
    const xs = g.xs.map((x) => Math.round(p.x + x));
    const ys = g.ys.map((y) => Math.round(p.y + y));
    const right = xs[xs.length - 1];
    const bottom = ys[ys.length - 1];
    const bg = str(s.bg, '#000000');
    const border = str(s.border, '#555555');
    const active = f.selected && Array.isArray(f.part) && f.part.length === 2 ? f.part : null;
    prims.push({
      k: 'custom',
      box: { left, top, right: right + CELL_BORDER, bottom: bottom + CELL_BORDER },
      paint(ctx) {
        ctx.fillStyle = bg;
        ctx.fillRect(left, top, right - left, bottom - top);
        // A cell's bottom and right lines; the first row and column have a top and a left one too.
        ctx.fillStyle = border;
        for (let r = 0; r + 1 < ys.length; r++) {
          for (let col = 0; col + 1 < xs.length; col++) {
            const [x0, x1, y0, y1] = [xs[col], xs[col + 1], ys[r], ys[r + 1]];
            if (r === 0) ctx.fillRect(x0, y0, x1 - x0, CELL_BORDER);
            if (col === 0) ctx.fillRect(x0, y0, CELL_BORDER, y1 - y0);
            ctx.fillRect(x0, y1, x1 - x0, CELL_BORDER);
            ctx.fillRect(x1, y0, CELL_BORDER, y1 - y0);
          }
        }
        if (active && ys[active[0] + 1] !== undefined && xs[active[1] + 1] !== undefined) {
          // The cell being written in: 2px of blue inside its lines.
          const [x0, x1, y0, y1] = [xs[active[1]], xs[active[1] + 1], ys[active[0]], ys[active[0] + 1]];
          ctx.fillStyle = BLUE;
          ctx.fillRect(x0 + CELL_BORDER, y0 + CELL_BORDER, x1 - x0 - CELL_BORDER, CELL_ACTIVE_LINE);
          ctx.fillRect(x0 + CELL_BORDER, y1 - CELL_ACTIVE_LINE, x1 - x0 - CELL_BORDER, CELL_ACTIVE_LINE);
          ctx.fillRect(x0 + CELL_BORDER, y0 + CELL_BORDER, CELL_ACTIVE_LINE, y1 - y0 - CELL_BORDER);
          ctx.fillRect(x1 - CELL_ACTIVE_LINE, y0 + CELL_BORDER, CELL_ACTIVE_LINE, y1 - y0 - CELL_BORDER);
        }
      },
    });
    const align = num(s.horzAlign, 0);
    const color = str(s.textColor, '#DBDBDB');
    g.lines.forEach((row, r) => {
      row.forEach((lines, col) => {
        // The cell being edited is the editor's.
        if (f.editing && active && active[0] === r && active[1] === col) return;
        if (lines.length === 0 || (lines.length === 1 && lines[0] === '')) return;
        const x = align === 2 ? xs[col + 1] : align === 1 ? (xs[col] + xs[col + 1]) / 2 : xs[col] + CELL_BORDER;
        prims.push({
          k: 'label', x, y: ys[r] + CELL_BORDER, lines, size: g.size, color, ax: align === 2 ? 1 : align === 1 ? 0 : -1, ay: -1,
          pad: [CELL_PADDING, CELL_PADDING - (g.size * 0.3) / 2], lh: g.size * 1.3, center: align === 1, nohit: true,
        });
      });
    });
    handles.push(
      { id: CORNER.topLeft, x: left, y: top, cursor: 'nwse-resize' },
      { id: CORNER.bottomLeft, x: left, y: bottom, cursor: 'nesw-resize' },
      { id: CORNER.topRight, x: right, y: top, cursor: 'nesw-resize' },
      { id: CORNER.bottomRight, x: right, y: bottom, cursor: 'nwse-resize' }
    );
    if (f.selected) {
      // The lines between the cells size a column or a row.
      for (let col = 0; col + 1 < xs.length; col++) handles.push({ id: COLUMN_EDGE + col, x: xs[col + 1], y: top + 9, edge: { x: xs[col + 1], y: bottom - 9 }, cursor: 'ew-resize' });
      for (let r = 0; r + 1 < ys.length; r++) handles.push({ id: ROW_EDGE + r, x: left + 9, y: ys[r + 1], edge: { x: right - 9, y: ys[r + 1] }, cursor: 'ns-resize' });
    }
    c.out.info = { rows: g.table.cells.length, columns: g.table.widths.length, xs, ys, widths: g.table.widths, heights: g.heights, active };
  },
  create(d) {
    d.data = { ...d.data, table: tableOf(null) };
  },
  drag(d, id, _p, at, env, _shift, start) {
    const A = start.points[0];
    const g = tableGeometry(start);
    const origin = { x: env.x(A.time), y: env.y(A.price) };
    const minW = minColumnWidth(g.symbol);
    const widths = [...g.table.widths];
    const total = (list: number[]): number => list.reduce((a, b) => a + b, 0);
    const tableWith = (w: number[], h: number[]): void => {
      d.data = { ...start.data, table: { cells: g.table.cells, widths: w, heights: h } };
    };
    if (id >= ROW_EDGE) {
      const row = id - ROW_EDGE;
      const need = Math.max(minRowHeight(g.size), ...g.lines[row].map((l) => cellTextHeight(l.length, g.size)));
      const heights = [...g.heights];
      heights[row] = Math.max(need, at.y - (origin.y + g.ys[row]));
      tableWith(widths, heights);
      return true;
    }
    if (id >= COLUMN_EDGE) {
      const column = id - COLUMN_EDGE;
      widths[column] = Math.max(minW, at.x - (origin.x + g.xs[column]));
      tableWith(widths, [...g.table.heights]);
      return true;
    }
    // A corner: the opposite corner stays, the columns and rows share the new size.
    const fromLeft = id === CORNER.topLeft || id === CORNER.bottomLeft;
    const fromTop = id === CORNER.topLeft || id === CORNER.topRight;
    const width = total(widths);
    const height = total(g.heights);
    const minHeights = g.lines.map((row) => Math.max(minRowHeight(g.size), ...row.map((l) => cellTextHeight(l.length, g.size))));
    const fixedX = fromLeft ? origin.x + width : origin.x;
    const fixedY = fromTop ? origin.y + height : origin.y;
    const x = fromLeft ? Math.min(at.x, fixedX - minW * widths.length) : Math.max(at.x, fixedX + minW * widths.length);
    const y = fromTop ? Math.min(at.y, fixedY - total(minHeights)) : Math.max(at.y, fixedY + total(minHeights));
    const newWidths = scaleSizes(widths, widths.map(() => minW), Math.abs(fixedX - x));
    const newHeights = scaleSizes(g.heights, minHeights, Math.abs(fixedY - y));
    tableWith(newWidths, newHeights);
    // Its point is the upper left corner: it follows when that side is dragged.
    const leftX = fromLeft ? fixedX - total(newWidths) : origin.x;
    const topY = fromTop ? fixedY - total(newHeights) : origin.y;
    d.points = [{ time: fromLeft ? env.timeAt(leftX, false) : A.time, price: fromTop ? env.priceAt(topY) : A.price }];
    return true;
  },
  part(d, at, env) {
    return cellAt(d, at, env);
  },
  partBox(d, part, env) {
    const A = d.points[0];
    if (!A || part.length !== 2) return null;
    const g = tableGeometry(d);
    const [r, col] = part;
    if (g.ys[r + 1] === undefined || g.xs[col + 1] === undefined) return null;
    const x = Math.round(env.x(A.time));
    const y = Math.round(env.y(A.price));
    return { left: x + Math.round(g.xs[col]), top: y + Math.round(g.ys[r]), width: Math.round(g.xs[col + 1] - g.xs[col]), height: Math.round(g.ys[r + 1] - g.ys[r]) };
  },
});

/** A cell's text, for the editor. */
export function tableCellText(d: Drawing, part: number[]): string {
  return tableOf(d.data?.table).cells[part[0]]?.[part[1]] ?? '';
}

/** The drawing's data with one cell's text set. */
export function withTableCell(d: Drawing, part: number[], text: string): Record<string, unknown> {
  const t = tableOf(d.data?.table);
  const cells = t.cells.map((row, r) => row.map((cell, c) => (r === part[0] && c === part[1] ? text : cell)));
  return { ...d.data, table: { ...t, cells } };
}

