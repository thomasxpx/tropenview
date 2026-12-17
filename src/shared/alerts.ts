/**
 * Alerts: what an alert is, when it fires and what it says.
 *
 * Shared by the app (dialog, alerts panel) and by the box service that watches prices (`server/alerts`), which
 * loads this file as it is: keep it free of imports that need a bundler, and of TypeScript that is not erasable
 * (no enums, no parameter properties).
 *
 * Operators, trigger kinds and their texts are TradingView's own (invoke-alert-editor bundle and module 74479):
 * `cross`, `cross_up`, `cross_down`, `greater`, `less`, the four channel operators; "Once only", "Every time"
 * (once per minute while the condition remains met), "Once per bar", "Once per bar close".
 */
import { parseInterval } from '../lib/intervals.ts';
import { isSpreadId, parseSpreadId } from './spread.ts';
import { isTvSymbolId } from './tvfeed.ts';

export const ALERT_CONDITIONS = [
  'cross',
  'cross_up',
  'cross_down',
  'greater',
  'less',
  'enter_channel',
  'exit_channel',
  'inside_channel',
  'outside_channel',
] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

/** TradingView lists these too; they need bar history the service does not keep. */
export const ALERT_CONDITIONS_UNAVAILABLE = ['Moving Up', 'Moving Down', 'Moving Up %', 'Moving Down %'] as const;

export const ALERT_TRIGGERS = ['once', 'every_time', 'bar', 'bar_close'] as const;
export type AlertTrigger = (typeof ALERT_TRIGGERS)[number];

export const CONDITION_TITLE: Record<AlertCondition, string> = {
  cross: 'Crossing',
  cross_up: 'Crossing Up',
  cross_down: 'Crossing Down',
  greater: 'Greater Than',
  less: 'Less Than',
  enter_channel: 'Entering Channel',
  exit_channel: 'Exiting Channel',
  inside_channel: 'Inside Channel',
  outside_channel: 'Outside Channel',
};

export const TRIGGER_TITLE: Record<AlertTrigger, string> = {
  once: 'Once only',
  every_time: 'Every time',
  bar: 'Once per bar',
  bar_close: 'Once per bar close',
};

export const TRIGGER_ABOUT: Record<AlertTrigger, string> = {
  once: 'Triggers once when condition is met',
  every_time: 'Triggers once per minute while condition remains met',
  bar: 'Triggers once per bar when condition is met',
  bar_close: 'Triggers every time condition is met at bar close',
};

export const DEFAULT_CHAT_ID = '';
export const NAME_MAX_LENGTH = 64;
export const MESSAGE_MAX_LENGTH = 1000;
const MAX_CHATS = 10;

/** What the user sets in the dialog. */
export interface AlertSpec {
  /** OpenView symbol id ("BTCUSDT", "HL:BTC", "BYBIT:BTCUSDT.P"). */
  symbol: string;
  /** How the symbol is shown ("BTCUSDT") and where it trades ("Binance"): the service does not know the naming rules. */
  ticker: string;
  exchange: string;
  /** Decimals of the symbol's price. */
  precision: number | null;
  /** The chart's interval when the alert was made; the bars of "Once per bar" and "Once per bar close". */
  interval: string;
  condition: AlertCondition;
  /** The level, or the channel's upper bound. */
  value: number;
  /** The channel's lower bound. */
  value2: number | null;
  trigger: AlertTrigger;
  /** Epoch ms, or null for an open-ended alert. */
  expiresAt: number | null;
  name: string;
  message: string;
  /** Telegram chat ids ("1234567890", "-1001234567890", "@channel"). */
  chats: string[];
}

type AlertStopReason = 'triggered' | 'manual' | 'expired' | 'frequent';

/** One Telegram send of one trigger. */
export interface AlertDelivery {
  chatId: string;
  /** null while the send is queued or being retried. */
  ok: boolean | null;
  messageId?: number;
  /** The Bot API's own description when it refused ("Bad Request: chat not found"). */
  error?: string;
  dryRun?: boolean;
  at?: number;
}

interface Tracker {
  seen: boolean;
  /** Side of the level the value was last on; 0 when it started on the level. */
  side: -1 | 0 | 1;
  inside: boolean;
}

/** What the watcher remembers between prices. Plain data: it is saved with the alert. */
interface AlertState {
  price: number | null;
  time: number | null;
  /** Start of the bar of the last price. */
  bar: number | null;
  /** The condition over every price. */
  tick: Tracker;
  /** The condition over bar closes ("Once per bar close"). */
  close: Tracker;
  firedBar: number | null;
  firedAt: number | null;
}

/** An alert as the service keeps and serves it. */
export interface AlertRecord extends AlertSpec {
  id: string;
  /** The account it belongs to (the box's own id of it); null for an alert made before accounts existed. */
  account?: string | null;
  createdAt: number;
  updatedAt: number;
  status: 'active' | 'stopped';
  stopReason: AlertStopReason | null;
  fireCount: number;
  lastFiredAt: number | null;
  lastFiredPrice: number | null;
  /** Telegram sends of the last trigger. */
  deliveries: AlertDelivery[];
  state: AlertState;
}

/** One trigger, as the Log tab lists it. */
export interface AlertLogEntry {
  id: string;
  account?: string | null;
  alertId: string;
  symbol: string;
  ticker: string;
  exchange: string;
  name: string;
  /** "BTCUSDT Crossing Up 65,000" */
  description: string;
  message: string;
  price: number;
  precision: number | null;
  time: number;
  deliveries: AlertDelivery[];
}

export interface AlertFire {
  price: number;
  time: number;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

type AlertSource = 'binance' | 'hyperliquid' | 'bybit' | 'okx' | 'dex' | 'alpaca' | 'tv';

/** Which feed a symbol id belongs to (the same prefixes as `parseSymbolId` in services/market.ts). */
export function alertSourceOf(symbol: string): AlertSource {
  if (symbol.startsWith('HL:')) return 'hyperliquid';
  if (symbol.startsWith('BYBIT:')) return 'bybit';
  if (symbol.startsWith('OKX:')) return 'okx';
  if (symbol.startsWith('DEX:')) return 'dex';
  if (symbol.startsWith('ALPACA:')) return 'alpaca';
  // TradingView's own symbols (TVC:US10Y, NASDAQ:AAPL, ECONOMICS:USINTR): the box reads them from TradingView's feed.
  if (isTvSymbolId(symbol)) return 'tv';
  return 'binance';
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: DAY } as const;

/**
 * Start of the bar `time` falls in. Bars open on the UTC clock like the exchanges' own: days at 00:00 UTC, weeks
 * on Monday, months on the 1st.
 */
export function barStartOf(interval: string, time: number): number {
  const parsed = parseInterval(interval) ?? { span: 1, unit: 'm' as const };
  const { span, unit } = parsed;
  if (unit === 'M') {
    const d = new Date(time);
    const index = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const start = index - (index % span);
    return Date.UTC(Math.floor(start / 12), start % 12, 1);
  }
  if (unit === 'w') {
    // 1970-01-05 was a Monday.
    const width = 7 * DAY * span;
    const offset = 4 * DAY;
    return Math.floor((time - offset) / width) * width + offset;
  }
  const width = span * UNIT_MS[unit];
  return Math.floor(time / width) * width;
}

// ---------------------------------------------------------------------------
// Condition
// ---------------------------------------------------------------------------

export function isChannelCondition(condition: AlertCondition): boolean {
  return condition === 'enter_channel' || condition === 'exit_channel' || condition === 'inside_channel' || condition === 'outside_channel';
}

function channelBounds(spec: Pick<AlertSpec, 'value' | 'value2'>): [number, number] {
  const other = spec.value2 ?? spec.value;
  return [Math.min(spec.value, other), Math.max(spec.value, other)];
}

function newTracker(): Tracker {
  return { seen: false, side: 0, inside: false };
}

export function newAlertState(): AlertState {
  return { price: null, time: null, bar: null, tick: newTracker(), close: newTracker(), firedBar: null, firedAt: null };
}

/**
 * Feeds one value to a tracker and tells whether the condition is met at it.
 *
 * A crossing is a change of side: the value was below the level (or started on it) and is now above, however far
 * it jumped in between. Touching the level without going through is no crossing, and neither is the first value.
 */
function track(spec: Pick<AlertSpec, 'condition' | 'value' | 'value2'>, tracker: Tracker, value: number): boolean {
  const first = !tracker.seen;
  tracker.seen = true;
  if (isChannelCondition(spec.condition)) {
    const [low, high] = channelBounds(spec);
    const inside = value >= low && value <= high;
    const was = tracker.inside;
    tracker.inside = inside;
    switch (spec.condition) {
      case 'inside_channel':
        return inside;
      case 'outside_channel':
        return !inside;
      case 'enter_channel':
        return !first && !was && inside;
      default:
        return !first && was && !inside;
    }
  }
  const side = value > spec.value ? 1 : value < spec.value ? -1 : 0;
  const was = tracker.side;
  let up = false;
  let down = false;
  if (first) {
    tracker.side = side;
  } else if (side !== 0) {
    up = side === 1 && was <= 0;
    down = side === -1 && was >= 0;
    tracker.side = side;
  }
  switch (spec.condition) {
    case 'greater':
      return side === 1;
    case 'less':
      return side === -1;
    case 'cross_up':
      return up;
    case 'cross_down':
      return down;
    default:
      return up || down;
  }
}

type Watched = Pick<AlertSpec, 'condition' | 'value' | 'value2' | 'trigger' | 'interval'> & { symbol?: string };

/** The bar before the current one closed at the last price seen: the condition over closes. */
function closeBar(spec: Watched, state: AlertState): boolean {
  if (state.price === null) return false;
  return track(spec, state.close, state.price);
}

/**
 * A new price. Returns the trigger it causes, or null.
 *
 * - once: the first time the condition is met (the caller stops the alert);
 * - every_time: while it is met, at most once per minute;
 * - bar: the first time it is met in each bar of the alert's interval;
 * - bar_close: only when a bar closes with the condition met over closes (the first price of a new bar closes the
 *   one before it; `onTime` closes a bar no price came after).
 */
export function onTick(spec: Watched, state: AlertState, price: number, time: number): AlertFire | null {
  // A price is above zero; a spread (a difference, say) can be anything.
  if (!isFinite(price) || (!(price > 0) && !isSpreadId(spec.symbol))) return null;
  const bar = barStartOf(spec.interval, time);
  let fire: AlertFire | null = null;
  if (spec.trigger === 'bar_close') {
    if (state.bar !== null && bar > state.bar && state.price !== null && closeBar(spec, state)) {
      fire = { price: state.price, time };
    }
    // The price the alert started at stands in for the close before its first bar.
    if (!state.close.seen) track(spec, state.close, price);
  } else if (track(spec, state.tick, price)) {
    const due =
      spec.trigger === 'once' ? true : spec.trigger === 'bar' ? state.firedBar !== bar : state.firedAt === null || time - state.firedAt >= 60_000;
    if (due) fire = { price, time };
  }
  if (state.bar === null || bar > state.bar) state.bar = bar;
  state.price = price;
  state.time = time;
  if (fire) {
    state.firedAt = time;
    state.firedBar = bar;
  }
  return fire;
}

/**
 * The clock, for "Once per bar close": a bar that ended `grace` ms ago without a newer price is closed at the last
 * price. Call it only while the symbol's feed is up, or a stale price closes bar after bar.
 */
export function onTime(spec: Watched, state: AlertState, now: number, grace = 2500): AlertFire | null {
  if (spec.trigger !== 'bar_close' || state.bar === null || state.price === null) return null;
  const bar = barStartOf(spec.interval, now - grace);
  if (bar <= state.bar) return null;
  const met = closeBar(spec, state);
  state.bar = bar;
  if (!met) return null;
  state.firedAt = now;
  state.firedBar = bar;
  return { price: state.price, time: now };
}

/** TradingView stops an alert that triggers more than 15 times in 3 minutes. */
export const FREQUENT_LIMIT = { count: 15, windowMs: 180_000 } as const;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const CHAT_ID = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/;

export function isChatId(raw: string): boolean {
  return CHAT_ID.test(raw.trim());
}

function normalizeChats(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'number' ? String(item) : typeof item === 'string' ? item.trim() : '';
    if (!isChatId(id)) return null;
    if (!out.includes(id)) out.push(id);
  }
  return out.length <= MAX_CHATS ? out : null;
}

type SpecResult = { ok: true; spec: AlertSpec } | { ok: false; error: string };

/** Checks what a client sent and returns a clean spec, or the reason it is refused (TradingView's wording where it has one). */
export function parseAlertSpec(raw: unknown, now: number): SpecResult {
  const fail = (error: string): SpecResult => ({ ok: false, error });
  if (!raw || typeof raw !== 'object') return fail('An alert is a JSON object.');
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number): string | null => (v === undefined || v === null ? '' : typeof v === 'string' && v.length <= max ? v : null);
  const symbol = typeof r.symbol === 'string' ? r.symbol.trim() : '';
  const spread = isSpreadId(symbol);
  // A spread is its whole expression (up to ten symbols); one that does not parse is no symbol.
  if (!symbol || symbol.length > (spread ? 600 : 160) || (spread && !parseSpreadId(symbol))) return fail("Can't create alert on invalid symbol");
  const condition = r.condition as AlertCondition;
  if (!ALERT_CONDITIONS.includes(condition)) return fail('Unknown condition.');
  const trigger = (r.trigger ?? 'once') as AlertTrigger;
  if (!ALERT_TRIGGERS.includes(trigger)) return fail('Unknown trigger.');
  const value = Number(r.value);
  if (typeof r.value !== 'number' || !isFinite(value) || (!spread && !(value > 0))) return fail(spread ? 'The value must be a number.' : 'The value must be a number above zero.');
  let value2: number | null = null;
  if (isChannelCondition(condition)) {
    if (typeof r.value2 !== 'number' || !isFinite(r.value2) || (!spread && !(r.value2 > 0))) return fail('The channel needs an upper and a lower bound.');
    value2 = r.value2;
    if (!(value > value2)) return fail('Upper bound price value must be greater than lower bound price value');
  }
  const interval = typeof r.interval === 'string' && parseInterval(r.interval) ? r.interval : '1m';
  let expiresAt: number | null = null;
  if (r.expiresAt !== undefined && r.expiresAt !== null) {
    if (typeof r.expiresAt !== 'number' || !isFinite(r.expiresAt)) return fail('The expiration is a time in milliseconds, or null.');
    if (r.expiresAt <= now) return fail('This date has already passed. Please select a date in the future.');
    expiresAt = r.expiresAt;
  }
  const name = text(r.name, NAME_MAX_LENGTH);
  if (name === null) return fail(`Alert name can't be longer than ${NAME_MAX_LENGTH} characters.`);
  const message = text(r.message, MESSAGE_MAX_LENGTH);
  if (message === null) return fail(`Your message can't be longer than ${MESSAGE_MAX_LENGTH} characters.`);
  const chats = normalizeChats(r.chats ?? []);
  if (!chats) return fail(`Telegram chats are up to ${MAX_CHATS} chat ids (digits, or @channelname).`);
  const ticker = text(r.ticker, spread ? 400 : 80) || symbol;
  const exchange = text(r.exchange, 80) ?? '';
  const precision = typeof r.precision === 'number' && r.precision >= 0 && r.precision <= 12 ? Math.round(r.precision) : null;
  return {
    ok: true,
    spec: { symbol, ticker, exchange, precision, interval, condition, value, value2, trigger, expiresAt, name: name.trim(), message: message.trim(), chats },
  };
}

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

function autoDecimals(value: number): number {
  const v = Math.abs(value);
  if (v >= 1000) return 2;
  if (v >= 1) return 4;
  if (v >= 0.01) return 6;
  return 10;
}

/** "65,000", "65,012.4", "0.00001234": grouped thousands, no trailing zeros. */
export function formatAlertNumber(value: number, decimals?: number | null): string {
  const digits = decimals === undefined || decimals === null ? autoDecimals(value) : decimals;
  return value.toLocaleString('en-US', { maximumFractionDigits: Math.max(0, Math.min(20, digits)), useGrouping: true });
}

type Described = Pick<AlertSpec, 'condition' | 'value' | 'value2'>;

/** "65,000", or "64,000 – 65,000" for a channel. The level is printed as it was entered. */
function alertLevelText(spec: Described): string {
  if (!isChannelCondition(spec.condition)) return formatAlertNumber(spec.value, 10);
  const [low, high] = channelBounds(spec);
  return `${formatAlertNumber(low, 10)} – ${formatAlertNumber(high, 10)}`;
}

/** "BTCUSDT Crossing Up 65,000": the alert's title where it has no name. */
export function alertDescription(spec: Described & Pick<AlertSpec, 'ticker'>): string {
  return `${spec.ticker} ${CONDITION_TITLE[spec.condition]} ${alertLevelText(spec)}`;
}

/** "http://192.168.1.100:3000/?symbol=BTCUSDT" */
export function alertLink(appUrl: string, symbol: string): string {
  return `${appUrl.replace(/\/+$/, '')}/?symbol=${encodeURIComponent(symbol)}`;
}

/**
 * The Telegram message of one trigger:
 *
 *   🔔 BTCUSDT (Binance) crossing up 65,000 — now 65,012.4 · 15:42 UTC
 *
 * with the alert's name on a line before it and its message on a line after it when they are set, then the link
 * that opens the symbol in OpenView.
 */
export function alertTelegramText(
  spec: Pick<AlertSpec, 'symbol' | 'ticker' | 'exchange' | 'precision' | 'condition' | 'value' | 'value2' | 'name' | 'message'>,
  fire: AlertFire,
  appUrl: string | null
): string {
  const where = spec.exchange ? ` (${spec.exchange})` : '';
  const clock = new Date(fire.time).toISOString().slice(11, 16);
  const lines: string[] = [];
  if (spec.name) lines.push(spec.name);
  lines.push(
    `🔔 ${spec.ticker}${where} ${CONDITION_TITLE[spec.condition].toLowerCase()} ${alertLevelText(spec)} — now ${formatAlertNumber(fire.price, spec.precision)} · ${clock} UTC`
  );
  if (spec.message) lines.push(spec.message);
  if (appUrl) lines.push(alertLink(appUrl, spec.symbol));
  return lines.join('\n');
}
