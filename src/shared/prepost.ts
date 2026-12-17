/**
 * Pre-market, post-market and overnight prices of TradingView's symbols, by the rules of TradingView's own code
 * (ref/tv/code/prepost.md): which quote fields hold the price of the session that runs now, when the chart shows
 * it, under which name and in which colour, and which bars of an extended-hours chart get the session background.
 * No DOM, no timers: the app and the unit tests share it.
 */
import { parseTvSession, type TvSessionPart, type TvSymbolInfo } from './tvfeed.ts';

/** `current_session` values with a price of their own (TradingView's MarketStatus Pre, Post, Overnight). */
export type ExtraHoursSession = 'pre_market' | 'post_market' | 'night';

/** Module 590759 `isExtraHoursSession`. */
export function isExtraHoursSession(session: unknown): session is ExtraHoursSession {
  return session === 'pre_market' || session === 'post_market' || session === 'night';
}

export interface ExtraHours {
  session: ExtraHoursSession;
  /** The last price of that session; null when nothing traded in it yet ("No trades"). */
  price: number | null;
  /** Its change from the regular close, and that in percent. */
  change: number | null;
  changePct: number | null;
  /** Time of that price, seconds. */
  time: number | null;
  /**
   * Where the price comes from: TradingView's quote (`rtc`, `ntc`), or the latest trade of Alpaca's IEX feed for a
   * US stock (the session, the regular close the change is counted from and every display rule stay TradingView's).
   */
  source: 'tradingview' | 'alpaca';
}

const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);

/**
 * The extended-hours fields of a quote for the session that runs now: `rtc`, `rch`, `rchp`, `rtc_time` before and
 * after the regular hours, `ntc`, `nch`, `nchp`, `ntc_time` overnight. Null in any other session: TradingView shows
 * these prices only while their session runs (the chart's `prePostMarket` source, the details panel, the watchlist).
 */
export function extraHoursOf(q: Record<string, unknown> | null | undefined): ExtraHours | null {
  if (!q || !isExtraHoursSession(q.current_session)) return null;
  const night = q.current_session === 'night';
  return {
    session: q.current_session,
    price: num(night ? q.ntc : q.rtc),
    change: num(night ? q.nch : q.rch),
    changePct: num(night ? q.nchp : q.rchp),
    time: num(night ? q.ntc_time : q.rtc_time),
    source: 'tradingview',
  };
}

/** A stock's latest trade from another feed (Alpaca's IEX): its price and its time, ms. */
export interface FeedTrade {
  price: number;
  time: number;
}

/**
 * Whether a trade was made in the pre-market (post-market) that runs at `now`: at or after that session's start,
 * and at an hour of that session on the exchange's clock (a half day's regular trade at 12:59 is not a post-market
 * one, though the post-market has begun by then).
 */
export function tradeInSession(trade: FeedTrade | null | undefined, session: ExtraHoursSession, info: (SessionFacts & { timezone?: string }) | null | undefined, now: number): boolean {
  if (!trade || !(trade.price > 0) || !isFinite(trade.time) || session === 'night') return false;
  const start = extraSessionStart(session, info, now);
  if (start === null || trade.time < start) return false;
  return sessionKindAt(trade.time, prePostHours(info), info?.timezone || 'Etc/UTC') === (session === 'pre_market' ? 1 : 2);
}

/**
 * How much older than TradingView's own last trade of the session Alpaca's may be and still give the price. IEX is
 * one small exchange: it stops at 17:00 New York while the post-market runs to 20:00, and between two of its trades
 * the stock moves on (20 Nov 2026, minutes before the open: its latest AAPL trade was over four minutes old at
 * 348.30 while TradingView read 352.02). TradingView's price arrives with the quote in any case, so a stale trade is
 * not shown in its place.
 */
export const EXT_TRADE_MAX_LAG_MS = 60_000;

/**
 * The price of the running pre- or post-market session from the latest trade of Alpaca's IEX feed, when that trade
 * was made in this very session (`tradeInSession`) and TradingView has no trade of it more than a minute newer
 * (`EXT_TRADE_MAX_LAG_MS`). IEX trades thinly out of hours, and only from 08:00 to 17:00 New York, so an older
 * latest trade, no trade, or an overnight session leave TradingView's own price in place. The change is counted from
 * the regular close (TradingView's `lp`), as its `rch` and `rchp` are.
 */
export function extraHoursWithTrade(
  ext: ExtraHours | null,
  regularPrice: number | null,
  trade: FeedTrade | null | undefined,
  info: (SessionFacts & { timezone?: string }) | null | undefined,
  now: number
): ExtraHours | null {
  if (!ext || !trade || !tradeInSession(trade, ext.session, info, now)) return ext;
  if (ext.price !== null && ext.time !== null && trade.time < ext.time * 1000 - EXT_TRADE_MAX_LAG_MS) return ext;
  const change = regularPrice !== null ? trade.price - regularPrice : null;
  return {
    session: ext.session,
    price: trade.price,
    change,
    changePct: change !== null && regularPrice ? (change / regularPrice) * 100 : null,
    time: Math.floor(trade.time / 1000),
    source: 'alpaca',
  };
}

/** The tag beside the price label on the scale (context "market_status"): Pre, Post, Overnight. */
export const EXTRA_HOURS_TAG: Record<ExtraHoursSession, string> = { pre_market: 'Pre', post_market: 'Post', night: 'Overnight' };

/** The session's name in the details panel (module 16121, context "market-status"). */
export const EXTRA_HOURS_NAME: Record<ExtraHoursSession, string> = { pre_market: 'Pre-market', post_market: 'Post-market', night: 'Overnight via BOATS' };

/** TradingView's defaults (module 754390 `defaultPrePostMarketPreferences`; both themes). */
export const PRE_POST_DEFAULTS = {
  preMarketColor: '#fb8c00',
  postMarketColor: '#2962ff',
  overnightMarketColor: '#8e24aa',
} as const;

export interface PrePostColors {
  preMarketColor: string;
  postMarketColor: string;
  overnightMarketColor: string;
}

/** Module 754390 `colorPropertyByMarketStatus`. */
export function extraHoursColor(colors: PrePostColors, session: ExtraHoursSession): string {
  return session === 'pre_market' ? colors.preMarketColor : session === 'post_market' ? colors.postMarketColor : colors.overnightMarketColor;
}

type SessionFacts = Pick<TvSymbolInfo, 'subsessions' | 'privateSessions'> | null | undefined;

const sessionIds = (info: SessionFacts): string[] => [...(info?.subsessions ?? []), ...(info?.privateSessions ?? [])].map((s) => s.id);

/** `symbolHasPreOrPostMarket`: a subsession named "premarket" or "postmarket". */
export function symbolHasPreOrPostMarket(info: SessionFacts): boolean {
  const ids = sessionIds(info);
  if (ids.includes('premarket') || ids.includes('postmarket')) return true;
  // Facts kept from before the service passed the private stretches on: extended hours are the regular ones plus those two.
  return !info?.privateSessions && ids.includes('regular') && ids.includes('extended');
}

/** `symbolHasNightMarket`: a "24h" subsession. */
export function symbolHasNightMarket(info: SessionFacts): boolean {
  return sessionIds(info).includes('24h');
}

/** Days, weeks and months (TradingView's `isDWM`). */
export function isDwm(interval: string): boolean {
  return !/[smh]$/.test(interval);
}

export interface PrePostContext {
  info: SessionFacts;
  interval: string;
  /** The session the chart's bars are asked in (`subsession_id`): "regular", "extended", "24h". */
  sessionId: string;
}

/**
 * The chart source's `canBeVisibleOnSymbolAndInterval`: a pre- or post-market price shows on days, weeks and months
 * and on intraday bars of the regular session (extended bars already hold it); an overnight price everywhere but on
 * 24-hour bars. A symbol without subsessions shows none.
 */
export function extraHoursVisibleOn(session: unknown, ctx: PrePostContext): boolean {
  if (!ctx.info?.subsessions?.length || !ctx.sessionId) return false;
  const dwm = isDwm(ctx.interval);
  if (session === 'night') return dwm || ctx.sessionId !== '24h';
  if (session === 'pre_market' || session === 'post_market') return dwm || ctx.sessionId === 'regular';
  return false;
}

/** The series' `isPrePostMarketPricesAvailable`: what the "Pre/post/night market" settings group is shown for. */
export function prePostAvailable(ctx: PrePostContext): boolean {
  return symbolHasPreOrPostMarket(ctx.info) && (isDwm(ctx.interval) || ctx.sessionId === 'regular');
}

/** The series' `isOvernightMarketPricesAvailable` (the "Night market" settings group). */
export function overnightAvailable(ctx: PrePostContext): boolean {
  return !isDwm(ctx.interval) && symbolHasNightMarket(ctx.info) && ctx.sessionId !== '24h' && ctx.sessionId !== 'regular';
}

/** The price scale menu's two rows are enabled for either. */
export function extraHoursRowsEnabled(ctx: PrePostContext): boolean {
  return prePostAvailable(ctx) || overnightAvailable(ctx);
}

export interface PrePostView {
  session: ExtraHoursSession;
  price: number;
  /** "Pre", "Post", "Overnight". */
  tag: string;
  color: string;
  /** The label on the scale (`showPrePostMarketPriceLabel`) and the line across the pane (`prePostMarket.visible`). */
  label: boolean;
  line: boolean;
}

export interface PrePostSettings extends PrePostColors {
  label: boolean;
  line: boolean;
}

/**
 * What the chart draws for a quote: nothing in the regular session, when closed or on a holiday, without a price,
 * during a bar replay (`_areViewsAvailableForPane`), or when both the label and the line are switched off.
 */
export function prePostView(q: Record<string, unknown> | null | undefined, ctx: PrePostContext, settings: PrePostSettings, replay = false): PrePostView | null {
  if (replay) return null;
  const ext = extraHoursOf(q);
  if (!ext || ext.price === null) return null;
  if (!extraHoursVisibleOn(ext.session, ctx)) return null;
  if (!settings.label && !settings.line) return null;
  return { session: ext.session, price: ext.price, tag: EXTRA_HOURS_TAG[ext.session], color: extraHoursColor(settings, ext.session), label: settings.label, line: settings.line };
}

/** The watchlist's "Ext" column (`getExtraHoursChangePercent`): the change in percent of the session that runs, else nothing. */
export function extraHoursChangePct(q: Record<string, unknown> | null | undefined): number | null {
  return extraHoursOf(q)?.changePct ?? null;
}

/**
 * Sorting by the "Ext" column (symbol-list-service): the rows in an extended session come first whatever the
 * direction, then by value in that direction, rows without a value last.
 */
export function compareExtraHours(a: { ext: boolean; value: number | null }, b: { ext: boolean; value: number | null }, direction: 1 | -1): number {
  if (a.ext !== b.ext) return a.ext ? -1 : 1;
  const av = a.ext ? a.value : null;
  const bv = b.ext ? b.value : null;
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  return direction * (av - bv);
}

// ---------------------------------------------------------------------------
// Session backgrounds of extended-hours bars
// ---------------------------------------------------------------------------

/** TradingView's defaults (module 588652 `sessionsPreferencesDefault`, both themes): colour and transparency. */
export const SESSION_BACKGROUNDS = {
  preMarket: { color: '#ff9800', transparency: 92 },
  postMarket: { color: '#2962ff', transparency: 92 },
} as const;

export interface PrePostHours {
  pre: TvSessionPart[];
  post: TvSessionPart[];
}

/**
 * The pre- and post-market hours of a symbol on the exchange's clock: the feed's "premarket" and "postmarket"
 * subsessions, or, for facts that only carry the public ones, the extended hours before and after the regular ones.
 */
export function prePostHours(info: SessionFacts): PrePostHours {
  const all = [...(info?.privateSessions ?? []), ...(info?.subsessions ?? [])];
  const of = (id: string) => parseTvSession(all.find((s) => s.id === id)?.session);
  const pre = of('premarket');
  const post = of('postmarket');
  if (pre.length || post.length) return { pre, post };
  const regular = of('regular');
  const extended = of('extended');
  if (!regular.length || !extended.length) return { pre: [], post: [] };
  const open = Math.min(...regular.map((p) => p.start));
  const close = Math.max(...regular.map((p) => p.end));
  const out: PrePostHours = { pre: [], post: [] };
  for (const part of extended) {
    if (part.start < open) out.pre.push({ start: part.start, end: Math.min(part.end, open), days: part.days });
    if (part.end > close) out.post.push({ start: Math.max(part.start, close), end: part.end, days: part.days });
  }
  return out;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY: Record<string, number> = { Sun: 1, Mon: 2, Tue: 3, Wed: 4, Thu: 5, Fri: 6, Sat: 7 };

/** Minutes since midnight and the week day (1 = Sunday) of a moment on a time zone's clock. */
export function clockOf(ms: number, timezone: string): { minutes: number; day: number } {
  let fmt = clocks.get(timezone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    } catch {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    clocks.set(timezone, fmt);
  }
  let hour = 0;
  let minute = 0;
  let day = 2;
  for (const part of fmt.formatToParts(ms)) {
    if (part.type === 'hour') hour = parseInt(part.value, 10) % 24;
    else if (part.type === 'minute') minute = parseInt(part.value, 10);
    else if (part.type === 'weekday') day = WEEKDAY[part.value] ?? 2;
  }
  return { minutes: hour * 60 + minute, day };
}

const within = (parts: TvSessionPart[], minutes: number, day: number): boolean => parts.some((p) => p.days.includes(day) && minutes >= p.start && minutes < p.end);

/** 1 for a moment of the pre-market, 2 of the post-market, 0 for any other (the exchange's clock decides). */
export function sessionKindAt(ms: number, hours: PrePostHours, timezone: string): 0 | 1 | 2 {
  const { minutes, day } = clockOf(ms, timezone);
  return within(hours.pre, minutes, day) ? 1 : within(hours.post, minutes, day) ? 2 : 0;
}

/**
 * When the pre-market (post-market) that runs at `now` began: the latest start of such a stretch at or before
 * `now` on one of its week days, ms. Null for an overnight session or a symbol without those hours.
 */
export function extraSessionStart(session: ExtraHoursSession, info: (SessionFacts & { timezone?: string }) | null | undefined, now: number): number | null {
  if (session === 'night') return null;
  const hours = prePostHours(info);
  const parts = session === 'pre_market' ? hours.pre : hours.post;
  if (parts.length === 0) return null;
  const timezone = info?.timezone || 'Etc/UTC';
  const minute = Math.floor(now / 60_000) * 60_000;
  for (let back = 0; back <= 8; back++) {
    const t = minute - back * 86_400_000;
    const { minutes, day } = clockOf(t, timezone);
    let best: number | null = null;
    for (const part of parts) {
      if (!part.days.includes(day)) continue;
      const start = t - (minutes - part.start) * 60_000;
      if (start <= now && (best === null || start > best)) best = start;
    }
    if (best !== null) return best;
  }
  return null;
}

/**
 * Which bars of an intraday chart in extended hours lie before or after the regular ones: `pre[i]` / `post[i]` are
 * 1 for such a bar and NaN for the others (the shape the background bands take). A bar belongs to the session its
 * opening time falls in.
 */
export function prePostMarks(times: number[], info: (SessionFacts & { timezone?: string }) | null | undefined): { pre: number[]; post: number[] } {
  const hours = prePostHours(info);
  const pre = new Array<number>(times.length).fill(NaN);
  const post = new Array<number>(times.length).fill(NaN);
  if (!hours.pre.length && !hours.post.length) return { pre, post };
  const timezone = info?.timezone || 'Etc/UTC';
  for (let i = 0; i < times.length; i++) {
    const kind = sessionKindAt(times[i], hours, timezone);
    if (kind === 1) pre[i] = 1;
    else if (kind === 2) post[i] = 1;
  }
  return { pre, post };
}

/** The session backgrounds are drawn on intraday bars of the extended session of a symbol with pre- or post-market hours. */
export function prePostBackgroundsOn(ctx: PrePostContext): boolean {
  return !isDwm(ctx.interval) && symbolHasPreOrPostMarket(ctx.info) && ctx.sessionId !== 'regular' && ctx.sessionId !== '24h';
}

// ---------------------------------------------------------------------------
// "Last update at ..." of the details panel
// ---------------------------------------------------------------------------

/**
 * TradingView's `formatDateTimeWithAdaptiveAccuracy` (module 16121 with `formatTime` of 77678), which the details
 * panel prints after "Last update at": the time alone for a moment of today, with the day and month for another
 * day of this year, with the year before that; always with the clock's offset, on the browser's own clock
 * (`timeZone` is for the tests).
 */
export function formatAdaptiveTime(ms: number, now: number = Date.now(), timeZone?: string): string {
  const ymd = (t: number): [number, number] => {
    if (!timeZone) {
      const d = new Date(t);
      return [d.getFullYear(), d.getDate()];
    }
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', day: 'numeric' }).formatToParts(t);
    return [Number(parts.find((x) => x.type === 'year')?.value), Number(parts.find((x) => x.type === 'day')?.value)];
  };
  const [year, day] = ymd(ms);
  const [yearNow, dayNow] = ymd(now);
  const accuracy = year !== yearNow ? 'year' : day !== dayNow || now - ms > 864e5 ? 'month' : 'hour';
  return new Intl.DateTimeFormat('en-US', {
    calendar: 'gregory',
    numberingSystem: 'latn',
    hour12: false,
    timeZone,
    timeZoneName: 'shortOffset',
    ...(accuracy === 'year' ? { year: 'numeric' } : {}),
    ...(accuracy !== 'hour' ? { month: 'short', day: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  } as Intl.DateTimeFormatOptions).format(new Date(ms));
}
