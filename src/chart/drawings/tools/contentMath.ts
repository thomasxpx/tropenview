/**
 * The arithmetic of TradingView's Image, Post and Idea tools (pretty/line-tool-image, line-tool-tweet,
 * line-tool-idea and the CustomUrlEventRenderer of chunk 26976). Unit tested in tests/drawings/content.test.ts.
 */

export interface Size {
  width: number;
  height: number;
}
interface XY {
  x: number;
  y: number;
}

/**
 * LineToolImage._createImage: an image is first shown as large as fits a quarter of the pane's width and of its
 * height, and never larger than it is.
 */
export function imageFit(natural: Size, paneWidth: number, paneHeight: number): Size {
  const k = Math.min(1, paneWidth / 4 / natural.width, paneHeight / 4 / natural.height);
  return { width: Math.round(k * natural.width), height: Math.round(k * natural.height) };
}

/** Which way each corner anchor points from the centre: left top, right top, left bottom, right bottom. */
export const IMAGE_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

/**
 * LineToolImage.setPoint: a corner is dragged to `at`. The opposite corner stays, the image keeps its shape and
 * becomes as large as the further of the two distances asks for.
 */
export function imageResize(corner: number, centre: XY, size: Size, natural: Size, at: XY): { centre: XY; width: number; height: number } {
  const [sx, sy] = IMAGE_CORNERS[corner] ?? IMAGE_CORNERS[3];
  const fixed = { x: centre.x - (sx * size.width) / 2, y: centre.y - (sy * size.height) / 2 };
  const k = Math.max(Math.abs(fixed.x - at.x) / natural.width, Math.abs(fixed.y - at.y) / natural.height);
  const width = Math.max(1, Math.round(natural.width * k));
  const height = Math.max(1, Math.round(natural.height * k));
  return { centre: { x: fixed.x + (sx * width) / 2, y: fixed.y + (sy * height) / 2 }, width, height };
}

/** The measures of a post's card: 14px text in lines of 16.8, wrapped at 320. */
export const CARD = { wrap: 320, pad: 16, line: 14 * 1.2, radius: 8 };

/**
 * A post's card (TweetRenderer._precalculate): 58px of head with the avatar and the names, the text, an empty
 * line, the link, and 41px of foot with the date.
 */
export function postCardSize(lines: number, widths: { text: number; link: number; username: number; user: number; date: number }): Size {
  return {
    width: Math.max(widths.text + 32, widths.link + 32, Math.max(widths.username, widths.user) + 60 + 16, widths.date + 32),
    height: 14 * (lines + 2) * 1.2 + 58 + 41,
  };
}

/** An idea's card (IdeaRenderer._precalculate): 46px of head, its name, a line for Long or Short, 33px of foot. */
export function ideaCardSize(lines: number, directed: boolean, widths: { text: number; username: number; badge: number; date: number }): Size {
  return {
    width: Math.max(widths.text + 32, widths.username + 42 + 16 + (widths.badge > 0 ? 8 + widths.badge : 0), widths.date + 32),
    height: 14 * lines * 1.2 + 46 + 10 + 33 + (directed ? 26.4 : 0),
  };
}

/**
 * CustomUrlEventRenderer._drawConnector: the line from a card to the nearer end of its bar (the high or the low),
 * as the points it runs through; it stops 2px short of the bar. Straight down or up when the card is over its bar,
 * with two corners when it was moved aside, level when the bar's end is beside the card. Null without a bar.
 */
export function cardConnector(card: { left: number; top: number; width: number; height: number }, candle: XY[]): XY[] | null {
  if (candle.length === 0) return null;
  const halfW = Math.round(card.width * 0.5);
  const halfH = Math.round(card.height * 0.5);
  const centre = { x: Math.round(card.left + halfW), y: Math.round(card.top + halfH) };
  let near = candle[0];
  let best = Infinity;
  for (const p of candle) {
    const d = Math.hypot(p.x - centre.x, p.y - centre.y);
    if (d < best) {
      best = d;
      near = p;
    }
  }
  if (!Number.isFinite(best)) return null;
  const below = near.y > centre.y;
  const edge = centre.y + (below ? halfH : -halfH);
  const end = Math.round(near.y) + (below ? -2 : 2);
  const x = Math.round(near.x);
  if (Math.abs(centre.x - near.x) < 1) return [{ x, y: edge }, { x, y: end }];
  const mid = Math.round(0.5 * (near.y + (below ? -2 : 2) + edge));
  if (mid > centre.y - halfH && mid < centre.y + halfH) return [{ x: centre.x, y: end }, { x: near.x, y: end }];
  return [{ x: centre.x, y: edge }, { x: centre.x, y: mid }, { x, y: mid }, { x, y: end }];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * The date in a card's foot (TradingView's DateTimeFormatter with " · " between date and time, in its default
 * formats): "28 Nov '21 · 13:59". `time`: ms whose UTC fields read as the chart's time zone shows them.
 */
export function cardDate(time: number): string {
  const d = new Date(time);
  return `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)} · ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
