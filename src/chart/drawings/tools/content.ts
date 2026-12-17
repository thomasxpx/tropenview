import { IMAGE_ID, ideaBadge, isIdeaUrl, isPostUrl, type IdeaBadgeKind, type IdeaData, type PostData } from '../../../shared/content';
import { imageSrc, onLocalImage, recoverImage } from '../../../services/content';
import { CHART_FONT } from '../../primitives';
import type { XY } from '../geom';
import { fontOf, imageOf, imageState, imagesChanged, textWidth, wrapText } from '../render';
import { registerTool } from '../registry';
import type { Env } from '../shapes';
import type { Drawing } from '../types';
import { postBar, postPosition, postY } from './annotations';
import { CARD, IMAGE_CORNERS, cardConnector, cardDate, ideaCardSize, imageFit, imageResize, postCardSize, type Size } from './contentMath';
import { num } from './util';

/**
 * TradingView's Content tools: Image (LineToolImage, pretty/line-tool-image), Post (LineToolTweet,
 * pretty/line-tool-tweet) and Idea (LineToolIdea, pretty/line-tool-idea); the two cards share the
 * CustomUrlEventRenderer of chunk 26976. Sizes, offsets and colours are theirs (dark theme). The pictures come from
 * the box's store (services/content.ts); what a card shows is kept in the drawing, so drawing it asks nobody.
 */

// An image this browser kept for itself was found: the charts paint again.
onLocalImage(imagesChanged);

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const inBox = (at: XY, b: Box): boolean => at.x >= b.left && at.x <= b.left + b.width && at.y >= b.top && at.y <= b.top + b.height;

/** A link of a card is opened in a new tab, as TradingView's click handler does. */
function open(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

// --- Image ---------------------------------------------------------------------------------------------------------------

interface DrawingImage {
  id: string;
  width: number;
  height: number;
}

/** The image a drawing shows: its id in the box's store and its own size in px. */
function imageOfDrawing(d: Drawing): DrawingImage | null {
  const im = d.data?.image as Partial<DrawingImage> | undefined;
  if (!im || typeof im.id !== 'string' || !IMAGE_ID.test(im.id)) return null;
  if (typeof im.width !== 'number' || typeof im.height !== 'number' || !(im.width > 0) || !(im.height > 0)) return null;
  return { id: im.id, width: im.width, height: im.height };
}

function imageSize(d: Drawing, im: DrawingImage, env: Env): Size {
  const width = num(d.style.cssWidth, 0);
  const height = num(d.style.cssHeight, 0);
  return width > 0 && height > 0 ? { width, height } : imageFit(im, env.W, env.H);
}

registerTool('image', {
  build(c) {
    const { d, s, env, pts, prims, handles } = c;
    const p = pts[0];
    const im = imageOfDrawing(d);
    if (!p || !im) return;
    const { width, height } = imageSize(d, im, env);
    // Its point is its centre.
    const left = p.x - width / 2;
    const top = p.y - height / 2;
    const src = imageSrc(im.id);
    const transparency = Math.max(0, Math.min(100, num(s.transparency, 0)));
    prims.push({
      k: 'custom',
      box: { left, top, right: left + width, bottom: top + height },
      paint(ctx) {
        const img = imageOf(src);
        if (img) {
          ctx.globalAlpha = (100 - transparency) / 100;
          ctx.drawImage(img, left, top, width, height);
          return;
        }
        if (imageState(src) === 'error') recoverImage(im.id);
        // Until the image is there, and when neither the box nor this browser has it: its frame.
        ctx.strokeStyle = 'rgba(128, 128, 128, 0.6)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.max(1, Math.round(width) - 1), Math.max(1, Math.round(height) - 1));
      },
    });
    // The four corners, 1px inside the image.
    handles.push(
      { id: 0, x: left + 1, y: top + 1, cursor: 'nwse-resize' },
      { id: 1, x: left + width - 1, y: top + 1, cursor: 'nesw-resize' },
      { id: 2, x: left + 1, y: top + height - 1, cursor: 'nesw-resize' },
      { id: 3, x: left + width - 1, y: top + height - 1, cursor: 'nwse-resize' }
    );
    c.out.info = { image: im.id, box: [left, top, width, height], natural: [im.width, im.height], transparency, state: imageState(src), fromBox: !src.startsWith('blob:') };
  },
  create(d, env) {
    const im = imageOfDrawing(d);
    if (!im || (num(d.style.cssWidth, 0) > 0 && num(d.style.cssHeight, 0) > 0)) return;
    const fit = imageFit(im, env.W, env.H);
    d.style = { ...d.style, cssWidth: fit.width, cssHeight: fit.height };
  },
  drag(d, id, _p, at, env, _shift, start) {
    const im = imageOfDrawing(start);
    const A = start.points[0];
    if (!im || !A || !IMAGE_CORNERS[id]) return true;
    const out = imageResize(id, { x: env.x(A.time), y: env.y(A.price) }, imageSize(start, im, env), im, at);
    d.points = [{ time: env.timeAt(out.centre.x, false), price: env.priceAt(out.centre.y) }];
    d.style = { ...d.style, cssWidth: out.width, cssHeight: out.height };
    return true;
  },
});

// --- the two cards ---------------------------------------------------------------------------------------------------------

const C = {
  border: '#222222',
  back: '#000000',
  /** color-cold-gray-200: the names and the text. */
  text: '#DBDBDB',
  /** color-cold-gray-500: the handle, the foot, the line to the bar. */
  dim: '#808080',
  /** color-tv-blue-700: the link of a post. */
  url: '#1848CC',
  long: '#22AB94',
  short: '#F7525F',
};

const BADGE: Record<IdeaBadgeKind, { bg: string | [number, string][]; fg: string }> = {
  paid: { bg: '#DBDBDB', fg: '#000000' },
  trial: { bg: '#8C8C8C', fg: '#000000' },
  moderator: { bg: '#F7525F', fg: '#FFFFFF' },
  tvWizard: { bg: '#651FFF', fg: '#FFFFFF' },
  pineWizard: { bg: '#068043', fg: '#FFFFFF' },
  featured: { bg: '#FFFFFF', fg: '#000000' },
  gold: { bg: [[0, '#fedf84'], [1, '#c68238']], fg: '#FFFFFF' },
  platinum: { bg: [[0.05, '#003488'], [0.4, '#057cda'], [0.79, '#0067af'], [1, '#083976']], fg: '#FFFFFF' },
  broker: { bg: [[0, '#c1d5e6'], [1, '#465566']], fg: '#FFFFFF' },
};

/** A badge's text: 8px bold capitals. */
const BADGE_FONT = `700 8px ${CHART_FONT}`;

interface Placed {
  card: Box;
  /** The card's point: the middle of its upper edge. */
  x: number;
  y: number;
  /** The high and the low of the bar the post or idea was made in. */
  candle: XY[];
  position: number;
}

/**
 * Where a card is (CustomUrlEventPaneView._updateImpl): `position` per cent of the room over (or under) the bar of
 * its time, hanging from that point by the middle of its upper edge; in the middle of the pane's height when the
 * chart has no bar of that time. Its point can be moved aside; the bar stays the one of its time.
 */
function placeCard(d: Drawing, env: Env, createdAt: number, size: Size): Placed | null {
  const A = d.points[0];
  if (!A) return null;
  const position = num(d.style.position, 50);
  const direction = position >= 0 ? 1 : -1;
  const bar = postBar(env, createdAt * 1000);
  const level = bar ? env.y(direction === 1 ? bar.high : bar.low) : env.H / 2;
  let y = postY(position, env.H, level, direction);
  if (y >= -1e-10 && y <= env.H + 1e-10) y = Math.min(env.H - 2, Math.max(2, y));
  const x = env.x(A.time);
  return {
    card: { left: x - size.width / 2, top: y, width: size.width, height: size.height },
    x,
    y,
    candle: bar ? [{ x: bar.x, y: env.y(bar.high) }, { x: bar.x, y: env.y(bar.low) }] : [],
    position,
  };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The line to the bar, on a wider one in the pane's colour; then the card's frame. */
function paintFrame(ctx: CanvasRenderingContext2D, placed: Placed, bg: string): { x: number; y: number; width: number; height: number } {
  const line = cardConnector(placed.card, placed.candle);
  if (line) {
    ctx.lineCap = 'square';
    for (const [stroke, width] of [[bg, 3], [C.dim, 1]] as const) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.beginPath();
      line.forEach((p, i) => (i === 0 ? ctx.moveTo(Math.round(p.x) + 0.5, p.y) : ctx.lineTo(Math.round(p.x) + 0.5, p.y)));
      ctx.stroke();
    }
  }
  const x = Math.round(placed.card.left);
  const y = Math.round(placed.card.top);
  const width = Math.round(placed.card.width);
  const height = Math.round(placed.card.height);
  ctx.fillStyle = C.back;
  ctx.strokeStyle = C.border;
  ctx.lineWidth = 1;
  roundRect(ctx, x + 0.5, y + 0.5, width - 1, height - 1, CARD.radius);
  ctx.fill();
  ctx.stroke();
  return { x, y, width, height };
}

/** An avatar as a disc. `src`: a picture of the box's store or a data URL. */
function paintAvatar(ctx: CanvasRenderingContext2D, src: string | null, storeId: string | null, x: number, y: number, size: number): void {
  if (!src) return;
  const img = imageOf(src);
  if (!img) {
    if (storeId && imageState(src) === 'error') recoverImage(storeId);
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, x, y, size, size);
  ctx.restore();
}

/** The foot: a line across the card and the date under it. */
function paintFoot(ctx: CanvasRenderingContext2D, x: number, lineY: number, width: number, date: string): void {
  ctx.fillStyle = C.border;
  ctx.fillRect(x + CARD.pad, Math.round(lineY), width - 2 * CARD.pad, 1);
  ctx.font = fontOf(12);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = C.dim;
  ctx.fillText(date, x + CARD.pad, Math.round(lineY) + 16.5);
}

const avatarSrc = (id: string | null): string | null => (id && IMAGE_ID.test(id) ? imageSrc(id) : null);
const avatarState = (src: string | null): string => (src ? imageState(src) : 'none');

/** The anchor moves a card: along the bars, and up and down against the bar of its time. */
function dragCard(d: Drawing, p: { time: number; price: number }, env: Env, createdAt: number): boolean {
  d.points = [{ time: p.time, price: p.price }];
  d.style = { ...d.style, position: postPosition(p.price, postBar(env, createdAt * 1000), env) };
  return true;
}

function moveCard(d: Drawing, start: Drawing, bars: number, dy: number, env: Env, createdAt: number): boolean {
  const A = start.points[0];
  if (!A) return true;
  const bar = postBar(env, createdAt * 1000);
  const position = num(start.style.position, 50);
  const direction = position >= 0 ? 1 : -1;
  const level = bar ? env.y(direction === 1 ? bar.high : bar.low) : env.H / 2;
  const price = env.priceAt(postY(position, env.H, level, direction) + dy);
  d.points = [{ time: env.shift(A.time, bars), price }];
  d.style = { ...d.style, position: postPosition(price, bar, env) };
  return true;
}

/** A new card stands over the bar of its time, half way up the room there (TradingView's `position: 50`). */
function createCard(d: Drawing, env: Env, createdAt: number): void {
  const bar = postBar(env, createdAt * 1000);
  const position = num(d.style.position, 50);
  const level = bar ? env.y(bar.high) : env.H / 2;
  d.points = [{ time: bar ? bar.time : createdAt * 1000, price: env.priceAt(postY(position, env.H, level, 1)) }];
}

// --- Post ----------------------------------------------------------------------------------------------------------------

const POST_LINK = 'Link to X post';

/** The post a drawing shows; a link that is not X's is not opened (TradingView's restoreData). */
function postOfDrawing(d: Drawing): PostData | null {
  const p = d.data?.post as Partial<PostData> | undefined;
  if (!p || typeof p.id !== 'string' || typeof p.text !== 'string' || typeof p.createdAt !== 'number' || typeof p.username !== 'string' || typeof p.user !== 'string') return null;
  if (typeof p.url !== 'string' || !isPostUrl(p.url)) return null;
  return { id: p.id, text: p.text, createdAt: p.createdAt, username: p.username, user: p.user, url: p.url, avatar: typeof p.avatar === 'string' ? p.avatar : null };
}

function postLayout(post: PostData, env: Env): { lines: string[]; size: Size; date: string; linkWidth: number } {
  const font = fontOf(14);
  const lines = wrapText(post.text, font, CARD.wrap);
  const date = cardDate(env.userTime(post.createdAt * 1000));
  const linkWidth = textWidth(POST_LINK, font);
  const size = postCardSize(lines.length, {
    text: Math.max(0, ...lines.map((l) => textWidth(l, font))),
    link: linkWidth,
    username: textWidth(post.username, fontOf(12)),
    user: textWidth(post.user, fontOf(14, true)),
    date: textWidth(date, fontOf(12)),
  });
  return { lines, size, date, linkWidth };
}

/** Where the link of a post's card is: one line under the text, after an empty one. */
const postLink = (card: Box, lines: number, linkWidth: number): Box => ({ left: card.left + CARD.pad, top: card.top + 58 + 14 * (lines + 1) * 1.2, width: linkWidth + 32, height: CARD.line });

registerTool('post', {
  build(c) {
    const { d, env, prims, handles } = c;
    const post = postOfDrawing(d);
    if (!post) return;
    const { lines, size, date, linkWidth } = postLayout(post, env);
    const placed = placeCard(d, env, post.createdAt, size);
    if (!placed) return;
    const { card } = placed;
    const avatar = avatarSrc(post.avatar);
    const link = postLink(card, lines.length, linkWidth);
    prims.push({
      k: 'custom',
      box: { left: card.left, top: card.top, right: card.left + card.width, bottom: card.top + card.height },
      paint(ctx) {
        const { x, y, width, height } = paintFrame(ctx, placed, env.bg);
        paintAvatar(ctx, avatar, post.avatar, x + 16, y + 13, 36);
        // The name, bold, and the handle under it, beside the avatar.
        ctx.textBaseline = 'top';
        ctx.font = fontOf(14, true);
        ctx.fillStyle = C.text;
        ctx.fillText(post.user, x + 60, y + 16);
        ctx.font = fontOf(12);
        ctx.fillStyle = C.dim;
        ctx.fillText(post.username, x + 60, y + 35);
        ctx.font = fontOf(14);
        ctx.fillStyle = C.text;
        lines.forEach((line, i) => ctx.fillText(line, x + CARD.pad, y + 58 + 14 * i * 1.2));
        ctx.save();
        const linkY = y + 58 + 14 * (lines.length + 1) * 1.2;
        ctx.beginPath();
        ctx.rect(x + CARD.pad, linkY, width - 2 * CARD.pad, 14);
        ctx.clip();
        ctx.fillStyle = C.url;
        ctx.fillText(POST_LINK, x + CARD.pad, linkY);
        ctx.restore();
        paintFoot(ctx, x, y + height - 33, width, date);
      },
    });
    handles.push({ id: 0, x: placed.x, y: placed.y });
    c.out.info = {
      card: [card.left, card.top, card.width, card.height],
      link: [link.left, link.top, link.width, link.height],
      lines: lines.length,
      date,
      avatar: avatarState(avatar),
      onBar: placed.candle.length > 0,
      position: placed.position,
      connector: cardConnector(card, placed.candle),
    };
  },
  create(d, env) {
    const post = postOfDrawing(d);
    if (post) createCard(d, env, post.createdAt);
  },
  drag(d, _id, p, _at, env, _shift, start) {
    const post = postOfDrawing(start);
    return post ? dragCard(d, p, env, post.createdAt) : true;
  },
  move(d, start, bars, dy, env) {
    const post = postOfDrawing(start);
    return post ? moveCard(d, start, bars, dy, env, post.createdAt) : false;
  },
  click(d, at, env) {
    const post = postOfDrawing(d);
    if (!post) return false;
    const { lines, size, linkWidth } = postLayout(post, env);
    const placed = placeCard(d, env, post.createdAt, size);
    if (!placed || !inBox(at, postLink(placed.card, lines.length, linkWidth))) return false;
    open(post.url);
    return true;
  },
});

// --- Idea ----------------------------------------------------------------------------------------------------------------

function ideaOfDrawing(d: Drawing): IdeaData | null {
  const i = d.data?.idea as Partial<IdeaData> | undefined;
  if (!i || typeof i.uuid !== 'string' || typeof i.name !== 'string' || typeof i.createdAt !== 'number' || typeof i.username !== 'string') return null;
  if (typeof i.url !== 'string' || !isIdeaUrl(i.url)) return null;
  return {
    uuid: i.uuid,
    name: i.name,
    createdAt: i.createdAt,
    username: i.username,
    url: i.url,
    direction: i.direction === 1 || i.direction === 2 ? i.direction : 0,
    badges: Array.isArray(i.badges) ? i.badges.filter((b): b is string => typeof b === 'string') : [],
    avatar: typeof i.avatar === 'string' ? i.avatar : null,
    avatarData: typeof i.avatarData === 'string' && i.avatarData.startsWith('data:image/svg+xml,') ? i.avatarData : null,
  };
}

function ideaLayout(idea: IdeaData, env: Env) {
  const font = fontOf(14, true);
  const lines = wrapText(idea.name, font, CARD.wrap);
  const date = cardDate(env.userTime(idea.createdAt * 1000));
  const badge = ideaBadge(idea.badges);
  const textW = Math.max(0, ...lines.map((l) => textWidth(l, font)));
  const usernameW = textWidth(idea.username, fontOf(12));
  // The badge: 8px bold capitals, 4px before them and 4 after (6 in the slanted one of a paid plan).
  const badgeW = badge ? textWidth(badge.text, BADGE_FONT) + 4 + (badge.shape === 'trapezoid' ? 6 : 4) : 0;
  const size = ideaCardSize(lines.length, idea.direction !== 0, { text: textW, username: usernameW, badge: badgeW, date: textWidth(date, fontOf(12)) });
  return { lines, size, date, badge, textW, usernameW, badgeW };
}

/** The name of an idea is its link. */
const ideaLink = (card: Box, lines: number, textW: number): Box => ({ left: card.left + CARD.pad, top: card.top + 46, width: textW, height: 14 * lines * 1.2 });

/** TradingView's badge of a paid plan: 12px high, round on the left, slanted on the right. */
function trapezoid(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const big = (23 / 96) * height;
  const small = (14 / 96) * height;
  const turn = (25 / 96) * height;
  const slant = 0.18 * Math.PI;
  const yTopIn = big;
  const ySmall = small;
  const ySlantFrom = ySmall + small * Math.sin(slant);
  const yTurn = height - turn;
  const yBottomIn = height - big;
  const xLeft = big;
  const xSmall = width - small;
  const xTurn = xSmall - (yTurn - ySmall) * Math.tan(slant);
  const xSlantFrom = xSmall + small * Math.cos(slant);
  ctx.beginPath();
  ctx.moveTo(xLeft, 0);
  ctx.arc(xLeft, yTopIn, big, Math.PI / 2, Math.PI, true);
  ctx.lineTo(0, yBottomIn);
  ctx.arc(xLeft, yBottomIn, big, Math.PI, Math.PI / 2, true);
  ctx.lineTo(xTurn, height);
  ctx.arc(xTurn, yTurn, turn, 1.5 * Math.PI, slant, true);
  ctx.lineTo(xSlantFrom, ySlantFrom);
  ctx.arc(xSmall, ySmall, small, -slant, -Math.PI / 2, true);
  ctx.lineTo(xLeft, 0);
}

registerTool('idea', {
  build(c) {
    const { d, env, prims, handles } = c;
    const idea = ideaOfDrawing(d);
    if (!idea) return;
    const { lines, size, date, badge, textW, usernameW, badgeW } = ideaLayout(idea, env);
    const placed = placeCard(d, env, idea.createdAt, size);
    if (!placed) return;
    const { card } = placed;
    const avatar = idea.avatarData ?? avatarSrc(idea.avatar);
    const link = ideaLink(card, lines.length, textW);
    prims.push({
      k: 'custom',
      box: { left: card.left, top: card.top, right: card.left + card.width, bottom: card.top + card.height },
      paint(ctx) {
        const { x, y, width } = paintFrame(ctx, placed, env.bg);
        paintAvatar(ctx, avatar, idea.avatarData ? null : idea.avatar, x + 16, y + 16, 18);
        ctx.textBaseline = 'top';
        ctx.font = fontOf(12);
        ctx.fillStyle = C.text;
        ctx.fillText(idea.username, x + 42, y + 19);
        if (badge) {
          const colours = BADGE[badge.kind];
          ctx.save();
          ctx.translate(Math.round(x + 42 + usernameW + 8), y + 18);
          if (typeof colours.bg === 'string') ctx.fillStyle = colours.bg;
          else {
            const gradient = ctx.createLinearGradient(0, 0, badgeW, 0);
            colours.bg.forEach(([at, colour]) => gradient.addColorStop(at, colour));
            ctx.fillStyle = gradient;
          }
          if (badge.shape === 'rectangle') roundRect(ctx, 0, 0, badgeW, 12, 3);
          else trapezoid(ctx, badgeW, 12);
          ctx.fill();
          ctx.font = BADGE_FONT;
          ctx.textBaseline = 'middle';
          ctx.fillStyle = colours.fg;
          ctx.fillText(badge.text, 4, 6.5);
          ctx.restore();
        }
        // Its name, bold; under it Long or Short with an arrow.
        ctx.font = fontOf(14, true);
        ctx.fillStyle = C.text;
        lines.forEach((line, i) => ctx.fillText(line, x + CARD.pad, y + 46 + 14 * i * 1.2));
        if (idea.direction !== 0) {
          const long = idea.direction === 1;
          const colour = long ? C.long : C.short;
          const top = y + 46 + 14 * lines.length * 1.2 + 12;
          // The arrow: from 5.5 to 13 across, 7.5 high, up for Long and down for Short.
          const from = { x: x + CARD.pad + 5.5, y: top + (long ? 9 : 1.5) };
          const to = { x: x + CARD.pad + 13, y: top + (long ? 1.5 : 9) };
          ctx.strokeStyle = colour;
          ctx.lineWidth = 1.5;
          ctx.lineCap = 'butt';
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.moveTo(to.x - 5, to.y);
          ctx.lineTo(to.x, to.y);
          ctx.lineTo(to.x, to.y + (long ? 5 : -5));
          ctx.stroke();
          ctx.save();
          ctx.beginPath();
          ctx.rect(x + CARD.pad, top, width - 2 * CARD.pad, 12);
          ctx.clip();
          ctx.font = fontOf(12);
          ctx.fillStyle = colour;
          ctx.fillText(long ? 'LONG' : 'SHORT', x + CARD.pad + 18, top);
          ctx.restore();
        }
        paintFoot(ctx, x, y + 14 * lines.length * 1.2 + 46 + 10 + (idea.direction !== 0 ? 26.4 : 0), width, date);
      },
    });
    handles.push({ id: 0, x: placed.x, y: placed.y });
    c.out.info = {
      card: [card.left, card.top, card.width, card.height],
      link: [link.left, link.top, link.width, link.height],
      lines: lines.length,
      date,
      badge: badge?.text ?? null,
      direction: idea.direction,
      avatar: avatarState(avatar),
      onBar: placed.candle.length > 0,
      position: placed.position,
      connector: cardConnector(card, placed.candle),
    };
  },
  create(d, env) {
    const idea = ideaOfDrawing(d);
    if (idea) createCard(d, env, idea.createdAt);
  },
  drag(d, _id, p, _at, env, _shift, start) {
    const idea = ideaOfDrawing(start);
    return idea ? dragCard(d, p, env, idea.createdAt) : true;
  },
  move(d, start, bars, dy, env) {
    const idea = ideaOfDrawing(start);
    return idea ? moveCard(d, start, bars, dy, env, idea.createdAt) : false;
  },
  click(d, at, env) {
    const idea = ideaOfDrawing(d);
    if (!idea) return false;
    const { lines, size, textW } = ideaLayout(idea, env);
    const placed = placeCard(d, env, idea.createdAt, size);
    if (!placed || !inBox(at, ideaLink(placed.card, lines.length, textW))) return false;
    open(idea.url);
    return true;
  },
});
