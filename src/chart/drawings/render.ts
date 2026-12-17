import { CHART_FONT } from '../primitives';
import { XY, clamp, clipSegment, extend, inPolygon, pointToPolyline, pointToSegment } from './geom';

/**
 * Drawings are turned into a few kinds of screen-space pieces ("prims").
 * Painting and hit testing both work on those, so a tool only describes its
 * geometry once (shapes.ts).
 */

export type Prim =
  | {
      k: 'seg';
      a: XY;
      b: XY;
      /** Bit 1 extends behind a, bit 2 beyond b. */
      ext?: number;
      color: string;
      width: number;
      dash?: number;
      arrowA?: boolean;
      arrowB?: boolean;
      /** Length of the arrow head's wings, which then open at a right angle (the range tools). */
      head?: number;
      nohit?: boolean;
    }
  | {
      k: 'path';
      pts: XY[];
      closed?: boolean;
      color?: string;
      width?: number;
      dash?: number;
      fill?: string;
      /** The fill runs from `fill` at `r0` around `c` to `to` at `r1` (the Sector's radial gradient). */
      radial?: { c: XY; r0: number; r1: number; to: string };
      /** Freehand stroke: curve through the points, round joins. */
      smooth?: boolean;
      arrowA?: boolean;
      arrowB?: boolean;
      /** The inside selects it too. */
      hitFill?: boolean;
      nohit?: boolean;
    }
  | {
      k: 'ellipse';
      c: XY;
      rx: number;
      ry: number;
      rot?: number;
      color?: string;
      width?: number;
      dash?: number;
      fill?: string;
      hitFill?: boolean;
      nohit?: boolean;
    }
  | {
      k: 'label';
      x: number;
      y: number;
      lines: string[];
      size: number;
      color: string;
      bold?: boolean;
      italic?: boolean;
      /** Which edge of the box sits on (x, y): -1 left / top, 0 centre, 1 right / bottom. */
      ax: -1 | 0 | 1;
      ay: -1 | 0 | 1;
      bg?: string;
      border?: string;
      pad?: [number, number];
      /** Line pitch; 1.3 times the size when left out. */
      lh?: number;
      radius?: number;
      /** Rotation around (x, y), radians. */
      rot?: number;
      /** A pointer from the box to this point (callout, price label). */
      tail?: XY;
      /** Lines centred in the box instead of left aligned. */
      center?: boolean;
      nohit?: boolean;
    }
  | {
      /** A piece its tool paints itself (a balloon in two fonts, a card with pictures); a click inside `box` hits it. */
      k: 'custom';
      paint(ctx: CanvasRenderingContext2D): void;
      box?: { left: number; top: number; right: number; bottom: number };
      nohit?: boolean;
    };

export interface Handle {
  /** Index understood by the tool's drag logic; -1 = marks an end only. */
  id: number;
  x: number;
  y: number;
  square?: boolean;
  cursor?: string;
  /** A selection mark of a study line tool (TradingView's SelectionRenderer): shown when selected, it moves the tool. */
  mark?: boolean;
  /** The anchor is a line from (x, y) to here, taken anywhere along it and not drawn (the lines between a table's cells). */
  edge?: XY;
}

const SELECT = '#2962FF';

/**
 * TradingView's patterns, growing with the width: 1 on / 3 off and 5 on / 6 off at 1px, and
 * 10 on / 12 off for the 2px dashed trend line of a Fib (ref/tv/auth shot 46).
 */
function dashOf(style: number | undefined, width: number): number[] {
  const w = Math.max(1, width);
  if (style === 1) return [w, 3 * w];
  if (style === 2) return [5 * w, 6 * w];
  return [];
}

let measureCtx: CanvasRenderingContext2D | null = null;
function measurer(): CanvasRenderingContext2D | null {
  if (!measureCtx && typeof document !== 'undefined') measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

export function fontOf(size: number, bold?: boolean, italic?: boolean): string {
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${CHART_FONT}`;
}

/** Width of a text in a font (`fontOf`), for the pieces a tool lays out itself. */
export function textWidth(text: string, font: string): number {
  const c = measurer();
  if (!c) return text.length * 7;
  if (c.font !== font) c.font = font;
  return c.measureText(text).width;
}

const wrapped = new Map<string, string[]>();

/**
 * A text in lines no wider than `width` in a font: at its line breaks, then between words, and inside a word that is
 * too long on its own (TradingView's wordWrap with broken words).
 */
export function wrapText(text: string, font: string, width: number): string[] {
  const key = `${font}|${width}|${text}`;
  const hit = wrapped.get(key);
  if (hit) return hit;
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (textWidth((line + word).trimEnd(), font) <= width) {
        line += word;
        continue;
      }
      if (line.trim()) out.push(line.trimEnd());
      line = '';
      let rest = word;
      // A word wider than the line is cut where it stops fitting.
      while (rest && textWidth(rest.trimEnd(), font) > width) {
        let n = 1;
        while (n < rest.length && textWidth(rest.slice(0, n + 1), font) <= width) n++;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    out.push(line.trimEnd());
  }
  if (wrapped.size > 500) wrapped.clear();
  wrapped.set(key, out);
  return out;
}

const pictures = new Map<string, HTMLImageElement>();
const pictureListeners = new Set<() => void>();

/** A picture for a custom piece: null until it has loaded; the charts are told when it has, and paint again. */
export function imageOf(src: string): HTMLImageElement | null {
  let img = pictures.get(src);
  if (!img) {
    if (typeof Image === 'undefined') return null;
    img = new Image();
    pictures.set(src, img);
    const tell = (): void => pictureListeners.forEach((fn) => fn());
    img.onload = tell;
    img.onerror = tell;
    // Pictures from the box service are drawn on the chart's canvas, which must stay readable.
    if (!src.startsWith('data:') && !src.startsWith('blob:')) img.crossOrigin = 'anonymous';
    img.src = src;
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** 'loading', 'ready' or 'error' for a picture asked for with `imageOf`. */
export function imageState(src: string): 'loading' | 'ready' | 'error' {
  const img = pictures.get(src);
  if (!img || !img.complete) return 'loading';
  return img.naturalWidth > 0 ? 'ready' : 'error';
}

export function onImageReady(fn: () => void): () => void {
  pictureListeners.add(fn);
  return () => {
    pictureListeners.delete(fn);
  };
}

/** A picture can be had from somewhere else now (the browser's own store): the charts paint again. */
export function imagesChanged(): void {
  pictureListeners.forEach((fn) => fn());
}

interface LabelBox {
  left: number;
  top: number;
  width: number;
  height: number;
  lineHeight: number;
  padX: number;
  padY: number;
}

export function labelBox(p: Extract<Prim, { k: 'label' }>, ctx?: CanvasRenderingContext2D): LabelBox {
  const c = ctx ?? measurer();
  const lineHeight = p.lh ?? Math.round(p.size * 1.3);
  const [padX, padY] = p.pad ?? [0, 0];
  let textWidth = 0;
  if (c) {
    const before = c.font;
    c.font = fontOf(p.size, p.bold, p.italic);
    for (const line of p.lines) textWidth = Math.max(textWidth, c.measureText(line).width);
    c.font = before;
  } else {
    textWidth = Math.max(...p.lines.map((l) => l.length)) * p.size * 0.6;
  }
  const width = Math.ceil(textWidth) + padX * 2;
  const height = lineHeight * Math.max(1, p.lines.length) + padY * 2;
  return { left: p.x - ((p.ax + 1) / 2) * width, top: p.y - ((p.ay + 1) / 2) * height, width, height, lineHeight, padX, padY };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function arrowHead(ctx: CanvasRenderingContext2D, from: XY, tip: XY, width: number, head?: number): void {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const l = Math.hypot(dx, dy);
  if (l < 1) return;
  const ux = dx / l;
  const uy = dy / l;
  const size = head ?? 7 + width * 2;
  const spread = head ?? size * 0.55;
  ctx.beginPath();
  ctx.moveTo(tip.x - ux * size - uy * spread, tip.y - uy * size + ux * spread);
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(tip.x - ux * size + uy * spread, tip.y - uy * size - ux * spread);
  ctx.stroke();
}

const FAR = 20000;
const cl = (v: number): number => clamp(v, -FAR, FAR);

export function paintPrims(ctx: CanvasRenderingContext2D, prims: Prim[], W: number, H: number): void {
  const reach = (W + H) * 2 + 200;
  for (const p of prims) {
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    if (p.k === 'seg') {
      const [ea, eb] = extend(p.a, p.b, p.ext ?? 0, reach);
      const pad = 40 + p.width;
      const clipped = clipSegment(ea, eb, -pad, -pad, W + pad, H + pad);
      if (clipped) {
        let [a, b] = clipped;
        // Whole-pixel horizontal and vertical lines stay sharp.
        const odd = Math.round(p.width) % 2 === 1 ? 0.5 : 0;
        if (Math.abs(a.y - b.y) < 0.01) {
          const y = Math.round(a.y - odd) + odd;
          a = { x: a.x, y };
          b = { x: b.x, y };
        } else if (Math.abs(a.x - b.x) < 0.01) {
          const x = Math.round(a.x - odd) + odd;
          a = { x, y: a.y };
          b = { x, y: b.y };
        }
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.lineCap = 'butt';
        ctx.setLineDash(dashOf(p.dash, p.width));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      if (p.arrowA || p.arrowB) {
        ctx.setLineDash([]);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.lineJoin = 'miter';
        if (p.arrowB) arrowHead(ctx, p.a, p.b, p.width, p.head);
        if (p.arrowA) arrowHead(ctx, p.b, p.a, p.width, p.head);
      }
    } else if (p.k === 'path') {
      const pts = p.pts;
      if (pts.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(cl(pts[0].x), cl(pts[0].y));
      if (p.smooth && pts.length > 2) {
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i].x + pts[i + 1].x) / 2;
          const my = (pts[i].y + pts[i + 1].y) / 2;
          ctx.quadraticCurveTo(cl(pts[i].x), cl(pts[i].y), cl(mx), cl(my));
        }
        ctx.lineTo(cl(pts[pts.length - 1].x), cl(pts[pts.length - 1].y));
      } else {
        for (let i = 1; i < pts.length; i++) ctx.lineTo(cl(pts[i].x), cl(pts[i].y));
      }
      if (p.closed) ctx.closePath();
      if (p.fill) {
        if (p.radial) {
          const g = ctx.createRadialGradient(p.radial.c.x, p.radial.c.y, p.radial.r0, p.radial.c.x, p.radial.c.y, Math.max(p.radial.r0 + 0.01, p.radial.r1));
          g.addColorStop(0, p.fill);
          g.addColorStop(1, p.radial.to);
          ctx.fillStyle = g;
        } else {
          ctx.fillStyle = p.fill;
        }
        ctx.fill();
      }
      if (p.color && (p.width ?? 0) > 0) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width ?? 1;
        ctx.lineJoin = p.smooth ? 'round' : 'miter';
        ctx.lineCap = p.smooth ? 'round' : 'butt';
        ctx.setLineDash(dashOf(p.dash, p.width ?? 1));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineCap = 'butt';
        if (pts.length > 1) {
          if (p.arrowB) arrowHead(ctx, pts[pts.length - 2], pts[pts.length - 1], p.width ?? 1);
          if (p.arrowA) arrowHead(ctx, pts[1], pts[0], p.width ?? 1);
        }
      }
    } else if (p.k === 'ellipse') {
      if (!(p.rx > 0) || !(p.ry > 0) || p.rx > FAR || p.ry > FAR) continue;
      ctx.beginPath();
      ctx.ellipse(cl(p.c.x), cl(p.c.y), p.rx, p.ry, p.rot ?? 0, 0, Math.PI * 2);
      if (p.fill) {
        ctx.fillStyle = p.fill;
        ctx.fill();
      }
      if (p.color && (p.width ?? 0) > 0) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width ?? 1;
        ctx.setLineDash(dashOf(p.dash, p.width ?? 1));
        ctx.stroke();
      }
    } else if (p.k === 'custom') {
      ctx.save();
      p.paint(ctx);
      ctx.restore();
    } else {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > FAR || Math.abs(p.y) > FAR) continue;
      ctx.font = fontOf(p.size, p.bold, p.italic);
      const box = labelBox(p, ctx);
      ctx.save();
      if (p.rot) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.translate(-p.x, -p.y);
      }
      if (p.tail && (p.bg || p.border)) {
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        const dx = p.tail.x - cx;
        const dy = p.tail.y - cy;
        const l = Math.hypot(dx, dy);
        const inside = p.tail.x >= box.left && p.tail.x <= box.left + box.width && p.tail.y >= box.top && p.tail.y <= box.top + box.height;
        if (l > 1 && !inside) {
          const half = Math.min(7, box.height / 2 - 1, box.width / 2 - 1);
          const nx = (-dy / l) * half;
          const ny = (dx / l) * half;
          ctx.beginPath();
          ctx.moveTo(p.tail.x, p.tail.y);
          ctx.lineTo(cx + nx, cy + ny);
          ctx.lineTo(cx - nx, cy - ny);
          ctx.closePath();
          ctx.fillStyle = p.bg ?? p.border ?? '#000';
          ctx.fill();
          if (p.border) {
            ctx.strokeStyle = p.border;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }
      if (p.bg || p.border) {
        roundRect(ctx, Math.round(box.left) + 0.5, Math.round(box.top) + 0.5, box.width, box.height, p.radius ?? 0);
        if (p.bg) {
          ctx.fillStyle = p.bg;
          ctx.fill();
        }
        if (p.border) {
          ctx.strokeStyle = p.border;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      ctx.fillStyle = p.color;
      ctx.textBaseline = 'middle';
      ctx.textAlign = p.center ? 'center' : 'left';
      for (let i = 0; i < p.lines.length; i++) {
        ctx.fillText(p.lines[i], p.center ? box.left + box.width / 2 : box.left + box.padX, box.top + box.padY + box.lineHeight * (i + 0.5) + 0.5);
      }
      ctx.restore();
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

/** Whether (x, y) is on one of the pieces, `tol` px of slack. */
export function hitPrims(prims: Prim[], x: number, y: number, tol: number, W: number, H: number): boolean {
  const pt = { x, y };
  const reach = (W + H) * 2 + 200;
  // Topmost piece first.
  for (let i = prims.length - 1; i >= 0; i--) {
    const p = prims[i];
    if (p.nohit) continue;
    if (p.k === 'seg') {
      const [a, b] = extend(p.a, p.b, p.ext ?? 0, reach);
      if (pointToSegment(pt, a, b) <= tol + p.width / 2) return true;
    } else if (p.k === 'path') {
      if (p.pts.length === 0) continue;
      if (p.hitFill && p.fill && p.pts.length > 2 && inPolygon(pt, p.pts)) return true;
      if (pointToPolyline(pt, p.pts, p.closed) <= tol + (p.width ?? 1) / 2) return true;
    } else if (p.k === 'ellipse') {
      if (!(p.rx > 0) || !(p.ry > 0)) continue;
      const cos = Math.cos(-(p.rot ?? 0));
      const sin = Math.sin(-(p.rot ?? 0));
      const dx = x - p.c.x;
      const dy = y - p.c.y;
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      const v = Math.sqrt((lx / p.rx) ** 2 + (ly / p.ry) ** 2);
      if (p.hitFill && p.fill && v <= 1) return true;
      if (Math.abs(v - 1) * Math.min(p.rx, p.ry) <= tol + (p.width ?? 1) / 2) return true;
    } else if (p.k === 'custom') {
      if (p.box && x >= p.box.left - tol && x <= p.box.right + tol && y >= p.box.top - tol && y <= p.box.bottom + tol) return true;
    } else if (!p.rot) {
      const box = labelBox(p);
      if (x >= box.left - tol && x <= box.left + box.width + tol && y >= box.top - tol && y <= box.top + box.height + tol) return true;
    }
  }
  return false;
}

/** Whether one of the pieces crosses the box or lies in it (the Ctrl / ⌘ + drag selection). */
export function primsInBox(prims: Prim[], left: number, top: number, right: number, bottom: number, W: number, H: number): boolean {
  const reach = (W + H) * 2 + 200;
  const centre = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const crosses = (a: XY, b: XY): boolean => clipSegment(a, b, left, top, right, bottom) !== null;
  for (const p of prims) {
    if (p.nohit) continue;
    if (p.k === 'seg') {
      const [a, b] = extend(p.a, p.b, p.ext ?? 0, reach);
      if (crosses(a, b)) return true;
    } else if (p.k === 'path') {
      const n = p.pts.length;
      if (n === 0) continue;
      if (n === 1) {
        if (crosses(p.pts[0], p.pts[0])) return true;
        continue;
      }
      for (let i = 1; i < n; i++) if (crosses(p.pts[i - 1], p.pts[i])) return true;
      if (p.closed && crosses(p.pts[n - 1], p.pts[0])) return true;
      if (p.hitFill && p.fill && n > 2 && inPolygon(centre, p.pts)) return true;
    } else if (p.k === 'ellipse') {
      if (!(p.rx > 0) || !(p.ry > 0)) continue;
      const cos = Math.cos(p.rot ?? 0);
      const sin = Math.sin(p.rot ?? 0);
      let prev: XY | null = null;
      for (let i = 0; i <= 48; i++) {
        const t = (i / 48) * Math.PI * 2;
        const ex = Math.cos(t) * p.rx;
        const ey = Math.sin(t) * p.ry;
        const q = { x: p.c.x + ex * cos - ey * sin, y: p.c.y + ex * sin + ey * cos };
        if (prev && crosses(prev, q)) return true;
        prev = q;
      }
      if (p.hitFill && p.fill) {
        const dx = centre.x - p.c.x;
        const dy = centre.y - p.c.y;
        if (((dx * cos + dy * sin) / p.rx) ** 2 + ((dy * cos - dx * sin) / p.ry) ** 2 <= 1) return true;
      }
    } else if (p.k === 'custom') {
      if (p.box && p.box.left <= right && p.box.right >= left && p.box.top <= bottom && p.box.bottom >= top) return true;
    } else if (!p.rot) {
      const box = labelBox(p);
      if (box.left <= right && box.left + box.width >= left && box.top <= bottom && box.top + box.height >= top) return true;
    }
  }
  return false;
}

export function paintHandles(ctx: CanvasRenderingContext2D, handles: Handle[], background: string, active: number | null): void {
  ctx.setLineDash([]);
  for (const h of handles) {
    if (!Number.isFinite(h.x) || !Number.isFinite(h.y) || h.edge) continue;
    if (h.mark) {
      // SelectionRenderer._drawMarker: a 4px disc in tv-blue-600 with a 3px hole, on a 5px disc of the background.
      const x = Math.round(h.x) + 0.5;
      const y = Math.round(h.y) + 0.5;
      ctx.fillStyle = background;
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1E53E5';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.arc(x, y, 3, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      continue;
    }
    const hot = active !== null && active === h.id && h.id >= 0;
    ctx.fillStyle = background;
    ctx.strokeStyle = SELECT;
    // TradingView's anchors: 13px across with a 2px ring (ref/tv/auth 37).
    ctx.lineWidth = hot ? 3 : 2;
    ctx.beginPath();
    if (h.square) {
      const s = 4.5;
      roundRect(ctx, h.x - s, h.y - s, s * 2, s * 2, 2);
    } else {
      ctx.arc(h.x, h.y, 5.5, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }
}

export function hitHandle(handles: Handle[], x: number, y: number, tol: number): Handle | null {
  let best: Handle | null = null;
  let bestDistance = tol;
  for (const h of handles) {
    if (h.id < 0) continue;
    // A line anchor is taken within 3px of the line, and only when no round anchor is nearer.
    const d = h.edge ? (pointToPolyline({ x, y }, [{ x: h.x, y: h.y }, h.edge], false) <= 3 ? tol - 1e-3 : Infinity) : Math.hypot(h.x - x, h.y - y);
    if (d <= bestDistance) {
      bestDistance = d;
      best = h;
    }
  }
  return best;
}
