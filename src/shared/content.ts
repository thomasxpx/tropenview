/**
 * What the Content tools (Image, Post, Idea) agree on between the app and the box service: which files are an image
 * to paste, which links are an X post or a TradingView idea (TradingView's blobImageFilter, isTwitterUrl and
 * isIdeaUrl, chunk 81242), and what the service answers.
 */

/** TradingView's blobImageFilter: the images a paste, a drop and the Image dialog take. */
export const PASTE_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
/** imageIsOversized: an image wider or higher than this is refused ("The image being pasted is way too large"). */
export const IMAGE_MAX_SIDE = 2000;
/** getMaxImageSizeInBytes and getMaxImageSizeLabel of the Image dialog. */
export const IMAGE_DIALOG_MAX_BYTES = 2e6;
export const IMAGE_DIALOG_MAX_LABEL = '2MB';

/** An image of the box's store: the SHA-256 of its bytes and its kind. */
export const IMAGE_ID = /^[0-9a-f]{64}\.(png|jpg|webp|gif)$/;
export const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** The kind of image a file is, by its first bytes; null for anything else. */
export function imageKind(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return null;
}

/** An X post as its card shows it (TradingView's tweetData; `avatar` is an image of the box's store). */
export interface PostData {
  id: string;
  /** Unix seconds. */
  createdAt: number;
  text: string;
  /** With its @. */
  username: string;
  user: string;
  avatar: string | null;
  url: string;
}

/** A TradingView idea as its card shows it (ideaData). */
export interface IdeaData {
  uuid: string;
  /** Unix seconds. */
  createdAt: number;
  /** 0 neutral, 1 long, 2 short. */
  direction: number;
  name: string;
  username: string;
  /** The author's badge names (`pro:pro_premium`, `moderator`, `broker:gold`...). */
  badges: string[];
  avatar: string | null;
  /** A default avatar comes as an SVG data URL instead of a picture. */
  avatarData: string | null;
  url: string;
}

function parse(text: string): URL | null {
  try {
    return new URL(text.trim());
  } catch {
    return null;
  }
}

/** TradingView's isTwitterUrl: an https link to twitter.com or x.com (or a host under them). */
export function isPostUrl(text: string): boolean {
  const u = parse(text);
  if (!u || u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return h === 'twitter.com' || h.endsWith('.twitter.com') || h === 'x.com' || h.endsWith('.x.com');
}

/** The id of the post a link names, or null (a profile or a search is a link to X, but not to a post). */
export function postId(text: string): string | null {
  if (!isPostUrl(text)) return null;
  const m = /\/status(?:es)?\/(\d{1,25})(?:[/?#]|$)/.exec(parse(text)!.pathname + '/');
  return m ? m[1] : null;
}

const IDEA_PATH = /^\/chart\/.+?\/([0-9a-zA-Z]{8})(-[-\w]+)?\/?$/;

/** TradingView's isIdeaUrl: an https link under tradingview.com whose path is a published chart. */
export function isIdeaUrl(text: string): boolean {
  const u = parse(text);
  return !!u && u.protocol === 'https:' && u.hostname.toLowerCase().endsWith('.tradingview.com') && IDEA_PATH.test(u.pathname);
}

export function ideaId(text: string): string | null {
  if (!isIdeaUrl(text)) return null;
  return IDEA_PATH.exec(parse(text)!.pathname)![1];
}

export type IdeaBadgeKind = 'paid' | 'trial' | 'moderator' | 'tvWizard' | 'pineWizard' | 'featured' | 'gold' | 'platinum' | 'broker';

/**
 * The text of an author's badge on an idea card, and its shape (TradingView's getUserBadgeText / getBrokerBadgeText
 * and the choice among several badges: a broker's before a user's), or null when none of the badges is shown.
 */
export function ideaBadge(badges: string[]): { name: string; text: string; shape: 'trapezoid' | 'rectangle'; kind: IdeaBadgeKind } | null {
  const brokers = ['broker_extra:featured', 'broker:exchange', 'broker:platinum', 'broker:gold', 'broker:silver', 'broker:free'];
  const rank = (b: string): number => (b === 'broker_extra:featured' ? 2 : brokers.includes(b) ? 3 : 1);
  const best = [...badges].sort((a, b) => rank(b) - rank(a))[0];
  if (!best) return null;
  if (brokers.includes(best)) {
    const text = best === 'broker_extra:featured' ? 'Featured' : best === 'broker:exchange' ? 'Exchange' : 'Broker';
    return { name: best, text: text.toUpperCase(), shape: 'rectangle', kind: best === 'broker_extra:featured' ? 'featured' : best === 'broker:gold' ? 'gold' : best === 'broker:platinum' ? 'platinum' : 'broker' };
  }
  const plain: Record<string, [string, IdeaBadgeKind]> = {
    moderator: ['Mod', 'moderator'],
    pine_wizard: ['Wizard', 'pineWizard'],
    tradingview_wizard: ['Wizard', 'tvWizard'],
  };
  if (plain[best]) return { name: best, text: plain[best][0].toUpperCase(), shape: 'rectangle', kind: plain[best][1] };
  const m = /^(pro|prof):(pro(?:_[a-z]+)*?)(_trial)?$/.exec(best);
  if (!m) return null;
  const plan = m[2];
  const text =
    plan === 'pro_expert' ? 'Expert' : plan === 'pro_premium_expert' ? 'Ultimate' : plan === 'pro_premium' ? 'Premium' : plan === 'pro_realtime' ? 'Plus' : plan === 'pro' ? 'Essential' : '';
  if (!text) return null;
  // TradingView's isTrial: the trials of Essential, Plus and Premium; an Expert or Ultimate trial is drawn as paid.
  const trial = !!m[3] && m[1] === 'pro' && (plan === 'pro' || plan === 'pro_realtime' || plan === 'pro_premium');
  return { name: best, text: text.toUpperCase(), shape: 'trapezoid', kind: trial ? 'trial' : 'paid' };
}
