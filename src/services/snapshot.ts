/**
 * The chart image behind the toolbar's camera menu, TradingView's client snapshot (81242 class Qt, constants in
 * 6499 module 392822): every chart of the layout with its panes, scales, indicators, drawings and legends, a 10px
 * padding around, and the chart border; no logo footer (TradingView's `isLogoHidden` layout).
 *
 * The image is taken from what the screen shows: every visible canvas inside each chart (Lightweight Charts, the
 * drawing layer it paints, the indicator overlays), then the visible text and filled boxes of the chart's own DOM
 * (legends, pane titles, price tags in HTML), each with its computed font, colour, opacity and clipping.
 */

const PADDING = 10;

/**
 * Marks chart controls that stay out of the image (the selected drawing's floating toolbar, navigation buttons),
 * as TradingView's snapshot holds only the panes, scales and legends.
 */
const SKIP = 'data-snapshot-skip';

export type SnapshotAction = 'download' | 'copy' | 'link' | 'tab' | 'post';

interface ChartImage {
  canvas: HTMLCanvasElement;
  name: string;
}

interface Origin {
  x: number;
  y: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** `BTCUSDT_2026-11-21_10-35-12`: TradingView's name, the short ticker and the local time. */
export function snapshotName(ticker: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const time = `${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}`;
  return `${ticker}_${date}_${time}`;
}

/** The charts on screen, in layout order. A maximized chart hides the others, so only visible ones count. */
function visibleCharts(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="chart"]')).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.offsetParent !== null;
  });
}

function themeColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** One image of every chart in the layout, or null when no chart is on screen. */
export function takeChartImage(): HTMLCanvasElement | null {
  const charts = visibleCharts();
  if (charts.length === 0) return null;
  const rects = charts.map((el) => el.getBoundingClientRect());
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const width = Math.max(...rects.map((r) => r.right)) - left + 2 * PADDING;
  const height = Math.max(...rects.map((r) => r.bottom)) - top + 2 * PADDING;
  const ratio = window.devicePixelRatio || 1;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = themeColor('--color-tv-bg', '#000000');
  ctx.fillRect(0, 0, width, height);

  const origin = { x: left - PADDING, y: top - PADDING };
  const border = themeColor('--color-tv-border', '#303030');
  charts.forEach((chart, i) => {
    const r = rects[i];
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.left - origin.x, r.top - origin.y, r.width, r.height);
    ctx.clip();
    drawCanvases(ctx, chart, origin);
    drawDom(ctx, chart, origin);
    ctx.restore();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(r.left - origin.x + 0.5, r.top - origin.y + 0.5, r.width - 1, r.height - 1);
  });
  return canvas;
}

// --- what is visible -----------------------------------------------------------------------------------------------

/** Opacity an element is painted with (its own times its ancestors' up to the chart), 0 when it isn't shown. */
function shownOpacity(el: Element, root: Element, cache: Map<Element, number>): number {
  const known = cache.get(el);
  if (known !== undefined) return known;
  const style = getComputedStyle(el);
  let value = style.display === 'none' || style.visibility === 'hidden' ? 0 : Number(style.opacity);
  if (value > 0 && el !== root && el.parentElement) value *= shownOpacity(el.parentElement, root, cache);
  cache.set(el, value);
  return value;
}

/** The part of the screen an element can paint in: its ancestors that clip their overflow, up to the chart. */
function clipBox(el: Element, root: Element): Box {
  const r = root.getBoundingClientRect();
  const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  for (let at = el.parentElement; at && at !== root; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const a = at.getBoundingClientRect();
    box.left = Math.max(box.left, a.left);
    box.top = Math.max(box.top, a.top);
    box.right = Math.min(box.right, a.right);
    box.bottom = Math.min(box.bottom, a.bottom);
  }
  return box;
}

function withClip(ctx: CanvasRenderingContext2D, box: Box, origin: Origin, paint: () => void): void {
  if (box.right <= box.left || box.bottom <= box.top) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.left - origin.x, box.top - origin.y, box.right - box.left, box.bottom - box.top);
  ctx.clip();
  try {
    paint();
  } finally {
    ctx.restore();
  }
}

// --- canvases ------------------------------------------------------------------------------------------------------

function drawCanvases(ctx: CanvasRenderingContext2D, chart: HTMLElement, origin: Origin): void {
  const opacity = new Map<Element, number>();
  for (const source of Array.from(chart.querySelectorAll('canvas'))) {
    const r = source.getBoundingClientRect();
    if (source.width === 0 || source.height === 0 || r.width === 0 || r.height === 0) continue;
    if (source.closest(`[${SKIP}]`)) continue;
    const alpha = shownOpacity(source, chart, opacity);
    if (alpha <= 0) continue;
    withClip(ctx, clipBox(source, chart), origin, () => {
      ctx.globalAlpha = alpha;
      ctx.drawImage(source, r.left - origin.x, r.top - origin.y, r.width, r.height);
    });
  }
}

// --- legends and other HTML ----------------------------------------------------------------------------------------

function cssFont(style: CSSStyleDeclaration): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function transformed(text: string, transform: string): string {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  return text;
}

function hasPaint(colour: string): boolean {
  return colour !== '' && colour !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(colour);
}

/** Splits a CSS list at its top-level commas (colours keep their own). */
function topLevelParts(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++;
    else if (list[i] === ')') depth--;
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}

const SIDE_ANGLE: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

/**
 * A computed `linear-gradient(...)` as a canvas gradient over a box (the heatmap's colour scale, split swatches),
 * or null for any other background image. CSS angles run clockwise from "to top".
 */
function linearGradient(ctx: CanvasRenderingContext2D, image: string, x: number, y: number, w: number, h: number): CanvasGradient | null {
  const m = /^linear-gradient\((.*)\)$/.exec(image.trim());
  if (!m) return null;
  const parts = topLevelParts(m[1]);
  let angle = 180;
  const head = parts[0];
  if (/^-?[\d.]+deg$/.test(head)) angle = parseFloat(head);
  else if (head.startsWith('to ')) {
    const sides = head.slice(3).split(/\s+/).map((side) => SIDE_ANGLE[side]);
    if (sides.some((a) => a === undefined)) return null;
    angle = sides.length === 1 ? sides[0] : (sides[0] + sides[1] + (Math.abs(sides[0] - sides[1]) > 180 ? 360 : 0)) / 2;
  }
  const stops = /^(-?[\d.]+deg|to )/.test(head) ? parts.slice(1) : parts;
  if (stops.length < 2) return null;
  const rad = (angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const gradient = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
  stops.forEach((stop, i) => {
    const at = /\s(-?[\d.]+)%$/.exec(stop);
    const colour = at ? stop.slice(0, at.index).trim() : stop;
    const offset = at ? Number(at[1]) / 100 : i / (stops.length - 1);
    gradient.addColorStop(Math.min(1, Math.max(0, offset)), colour);
  });
  return gradient;
}

/** A filled box (a legend value pill, a price tag, the heatmap's colour scale): its colour or gradient, its corner radius. */
function drawBackground(ctx: CanvasRenderingContext2D, el: Element, style: CSSStyleDeclaration, chart: HTMLElement, origin: Origin, alpha: number): void {
  const r = el.getBoundingClientRect();
  const c = chart.getBoundingClientRect();
  // Full-size layers (the loading veil, overlay hosts) are not part of the picture.
  if (r.width === 0 || r.height === 0 || r.width * r.height > 0.5 * c.width * c.height) return;
  const x = r.left - origin.x;
  const y = r.top - origin.y;
  const fills: Array<string | CanvasGradient> = [];
  if (hasPaint(style.backgroundColor)) fills.push(style.backgroundColor);
  if (style.backgroundImage !== 'none') {
    for (const image of topLevelParts(style.backgroundImage)) {
      const gradient = linearGradient(ctx, image, x, y, r.width, r.height);
      if (gradient) fills.push(gradient);
    }
  }
  if (fills.length === 0) return;
  withClip(ctx, clipBox(el, chart), origin, () => {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.roundRect(x, y, r.width, r.height, parseFloat(style.borderTopLeftRadius) || 0);
    for (const fill of fills) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
  });
}

/** One text node where the screen shows it: line by line when it wraps. */
function drawText(ctx: CanvasRenderingContext2D, node: Text, style: CSSStyleDeclaration, chart: HTMLElement, origin: Origin, alpha: number): void {
  const data = node.data;
  const first = data.search(/\S/);
  if (first < 0) return;
  const last = data.length - (data.length - data.trimEnd().length);
  const range = document.createRange();
  range.setStart(node, first);
  range.setEnd(node, last);
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
  if (rects.length === 0) return;

  // Pieces of the text, each with the rectangle it fills: one per line.
  const pieces: Array<{ text: string; rect: DOMRect }> = [];
  if (rects.length === 1) pieces.push({ text: data.slice(first, last), rect: rects[0] });
  else {
    let start = first;
    let top = NaN;
    for (let i = first; i <= last; i++) {
      let rect: DOMRect | undefined;
      if (i < last) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        rect = range.getClientRects()[0];
      }
      if (i === last || (rect && rect.width > 0 && !Number.isNaN(top) && Math.abs(rect.top - top) > 1)) {
        range.setStart(node, start);
        range.setEnd(node, i);
        const line = range.getClientRects()[0];
        if (line) pieces.push({ text: data.slice(start, i), rect: line });
        start = i;
      }
      if (rect && rect.width > 0) top = rect.top;
    }
  }

  const white = style.whiteSpace.startsWith('pre');
  withClip(ctx, clipBox(node.parentElement ?? chart, chart), origin, () => {
    ctx.globalAlpha = alpha;
    ctx.font = cssFont(style);
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'alphabetic';
    for (const piece of pieces) {
      const text = transformed(white ? piece.text : piece.text.replace(/\s+/g, ' ').trim(), style.textTransform);
      if (!text) continue;
      const m = ctx.measureText(text);
      const ascent = m.fontBoundingBoxAscent;
      const y = piece.rect.top + (piece.rect.height - (ascent + m.fontBoundingBoxDescent)) / 2 + ascent;
      ctx.fillText(text, piece.rect.left - origin.x, y - origin.y);
    }
  });
}

/**
 * The text an absolutely placed `::before` / `::after` paints (the dots between the legend's title parts): it has no
 * node of its own, so its box comes from its offsets inside the element.
 */
function drawPseudo(ctx: CanvasRenderingContext2D, el: Element, which: '::before' | '::after', chart: HTMLElement, origin: Origin, alpha: number): void {
  const style = getComputedStyle(el, which);
  const quoted = /^"(.*)"$/.exec(style.content);
  if (!quoted || !quoted[1].trim() || style.display === 'none' || style.position !== 'absolute') return;
  const host = el.getBoundingClientRect();
  const left = host.left + (parseFloat(style.left) || 0);
  const top = host.top + (parseFloat(style.top) || 0);
  const width = parseFloat(style.width) || 0;
  const height = parseFloat(style.height) || host.height;
  withClip(ctx, clipBox(el, chart), origin, () => {
    ctx.globalAlpha = alpha;
    ctx.font = cssFont(style);
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(quoted[1]);
    const x = style.textAlign === 'center' ? left + (width - m.width) / 2 : left;
    const y = top + (height - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
    ctx.fillText(quoted[1], x - origin.x, y - origin.y);
  });
}

/** The chart's HTML in paint order: filled boxes, then the text inside them. Icons and logos stay out, as on TradingView. */
function drawDom(ctx: CanvasRenderingContext2D, chart: HTMLElement, origin: Origin): void {
  const opacity = new Map<Element, number>();
  const walker = document.createTreeWalker(chart, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (node instanceof Element) {
        const tag = node.tagName.toLowerCase();
        if (tag === 'canvas' || tag === 'svg' || tag === 'img' || tag === 'input' || tag === 'textarea') return NodeFilter.FILTER_REJECT;
        if (node.classList.contains('tv-lightweight-charts') || node.hasAttribute(SKIP)) return NodeFilter.FILTER_REJECT;
        return shownOpacity(node, chart, opacity) > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node === chart) continue;
      const alpha = shownOpacity(node, chart, opacity);
      drawBackground(ctx, node, getComputedStyle(node), chart, origin, alpha);
      drawPseudo(ctx, node, '::before', chart, origin, alpha);
      drawPseudo(ctx, node, '::after', chart, origin, alpha);
    } else if (node instanceof Text && node.parentElement) {
      const parent = node.parentElement;
      const alpha = shownOpacity(parent, chart, opacity);
      if (alpha > 0) drawText(ctx, node, getComputedStyle(parent), chart, origin, alpha);
    }
  }
}

// --- what the menu does with it ------------------------------------------------------------------------------------

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no image'))), 'image/png'));
}

export function downloadChartImage(image: ChartImage): void {
  const link = document.createElement('a');
  link.style.display = 'none';
  link.download = `${image.name}.png`;
  link.href = image.canvas.toDataURL('image/png');
  link.click();
}

/** The image alone in a new tab (TradingView's fallback when the clipboard refuses it). */
export function openChartImage(image: ChartImage): void {
  const tab = window.open();
  if (!tab) return;
  tab.document.title = image.name;
  tab.document.body.style.cssText = 'margin:0;background:#0e0e0e';
  const img = tab.document.createElement('img');
  img.src = image.canvas.toDataURL('image/png');
  img.width = image.canvas.width / (window.devicePixelRatio || 1);
  img.style.maxWidth = '100%';
  tab.document.body.appendChild(img);
}

/**
 * The image on the clipboard as a PNG. The clipboard takes images on a secure page only (https, localhost): on the
 * LAN's plain http it opens the image in a new tab instead, as TradingView does when the write fails.
 */
export async function copyChartImage(image: ChartImage): Promise<'copied' | 'opened'> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(image.canvas) })]);
    return 'copied';
  } catch {
    openChartImage(image);
    return 'opened';
  }
}
