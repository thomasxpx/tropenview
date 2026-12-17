import React, { useEffect, useState } from 'react';
import { describeSymbol } from '../services/symbolMeta';
import { SymbolMeta } from '../services/symbolIds';
import { formatPrice } from '../lib/format';
import { spreadFullName } from '../services/spreads';
import { spreadLegs } from '../shared/spread';
import { parseTvSession, type TvSessionPart } from '../shared/tvfeed';
import { peekTvSymbol } from '../services/tv';
import { Modal } from './ui';

/**
 * TradingView's "Symbol info" dialog (chunk `symbol-info-dialog-impl`, CSS 82542 `*-uA5wVxzo`):
 * 480px wide, the fields in groups of rows with two fields each, a 12px/600 title over a 13px value,
 * 16px between rows and a 1px line between groups. The fields and their order are its own:
 * Symbol, Name | Type, Point value, Listed exchange, Exchange, Currency, Tick size. Fields it shows
 * only for other kinds of symbols (sector, ISIN, expiration, pip size ...) have no value here.
 * Under the fields, after a line, its "Session" block: the title, the "All sessions" text button and the schedule.
 */

interface Field {
  title: string;
  value: string;
}

/** TradingView's `We`: the type and its visible typespecs, first letter in upper case ("Spot crypto"). */
function typeLabel(kind: string): string {
  // On TradingView a Binance pair is `spot` + `crypto`; a Hyperliquid perpetual is `swap` + `perpetual`, `crypto`
  // (only `crypto` is a visible typespec); a US share is `stock` + `common`, an ETF `fund` + `etf`.
  if (kind === 'spread') return 'Spread';
  if (kind === 'stock') return 'Common stock';
  if (kind === 'fund') return 'ETF';
  if (kind === 'index') return 'Index';
  if (kind === 'bond') return 'Bond';
  if (kind === 'economy') return 'Economy';
  if (kind === 'future') return 'Futures';
  if (kind === 'forex') return 'Forex';
  if (kind === 'other') return 'Symbol';
  return kind === 'perp' ? 'Swap crypto' : 'Spot crypto';
}

/** TradingView's own name of the market (`BYBIT:BTCUSDT.P`, `NASDAQ:AAPL`, `RAYDIUM:FARTCOINSOL_BZC9NZ.USD`). */
function proNameOf(meta: SymbolMeta): string {
  switch (meta.source) {
    case 'hyperliquid':
      // A HIP-3 market has no name on TradingView: its dex stands where the exchange would.
      if (meta.dex) return `HYPERLIQUID:${meta.dex.toUpperCase()}:${meta.ticker}`;
      return meta.spot ? `HYPERLIQUID:${meta.ticker}` : `HYPERLIQUID:${meta.ticker}USDC.P`;
    case 'bybit':
      return `BYBIT:${meta.ticker}`;
    case 'okx':
      return `OKX:${meta.ticker}`;
    case 'dex':
      return `${meta.tvSource ?? meta.exchange.toUpperCase().replace(/[^A-Z0-9]/g, '')}:${meta.ticker}`;
    case 'alpaca':
      return `${meta.tvSource ?? 'ALPACA'}:${meta.ticker}`;
    case 'tv':
      // TradingView's own id is the symbol's id.
      return meta.id;
    default:
      return `BINANCE:${meta.ticker}`;
  }
}

function symbolInfoFields(symbol: string, precision: number): Field[][] {
  const meta = describeSymbol(symbol);
  const hlPerp = meta.source === 'hyperliquid' && !meta.spot;
  // A spread: its whole expression (TradingView's pro_name), and exchange and tick size of its first symbol.
  const proName = meta.source === 'spread' ? spreadFullName(symbol) : proNameOf(meta);
  const tick = formatPrice(1 / 10 ** precision, precision);
  return [
    [
      { title: 'Symbol', value: proName },
      { title: 'Name', value: meta.description },
    ],
    [
      { title: 'Type', value: typeLabel(meta.kind) },
      { title: 'Point value', value: '1' },
      { title: 'Listed exchange', value: meta.listedExchange ?? meta.exchange },
      { title: 'Exchange', value: meta.exchange },
      { title: 'Currency', value: hlPerp ? 'USDC' : meta.quote || '-' },
      { title: 'Tick size', value: tick },
    ],
  ];
}

/** TradingView's `weekDaysShortNames`, in the order of its schedule (Sunday first). */
const WEEK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The text button's icon: closed (module 194648) and open (543339). */
const CHEVRON_DOWN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="m4.67 7.38.66-.76L9 9.84l3.67-3.22.66.76L9 11.16 4.67 7.38Z"/></svg>';
const CHEVRON_UP =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="m4.67 10.62.66.76L9 8.16l3.67 3.22.66-.76L9 6.84l-4.33 3.78Z"/></svg>';

/**
 * TradingView's session schedule (`FullSessionScheduleRenderer` and its view model in `symbol-info-dialog-impl`, CSS
 * 98628 `*-zhVHCsLf`): one row per week day, the day's sessions as bars over 24 hours in the exchange's timezone, a
 * line at the time it is now, under the bars the two ends of the session that holds that time, then the timezone.
 * Only today's row shows until "All sessions" opens the week. A crypto market is `24x7` in `Etc/UTC` on TradingView:
 * each day is one regular session from 00:00 to 24:00, a green bar with both ends rounded, solid for today and at
 * 30% for the other days. The sessions of the other markets come from `scheduleOf` below.
 */
/** What a symbol's sessions are drawn from: the stretches of the week and the exchange's timezone. */
interface Schedule {
  parts: TvSessionPart[];
  timezone: string;
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const WEEKDAYS = [2, 3, 4, 5, 6];

/**
 * A crypto market is `24x7` in `Etc/UTC`; a US listing from Alpaca trades Monday to Friday, 09:30 to 16:00 New York
 * time; one of TradingView's own symbols has the session and the timezone its feed gives ("1900-1730" New York for
 * the 10 year yield, "0930-1600" for a stock). A spread has its first symbol's.
 */
function scheduleOf(symbol: string): Schedule {
  const first = spreadLegs(symbol)[0] ?? symbol;
  const meta = describeSymbol(first);
  if (meta.source === 'alpaca') return { parts: [{ start: 570, end: 960, days: WEEKDAYS }], timezone: 'America/New_York' };
  if (meta.source === 'tv') {
    const info = peekTvSymbol(first);
    const parts = parseTvSession(info?.session);
    if (parts.length > 0) return { parts, timezone: info?.timezone || 'Etc/UTC' };
  }
  return { parts: [{ start: 0, end: 1440, days: ALL_DAYS }], timezone: 'Etc/UTC' };
}

/**
 * The stretches of one week day (0 = Sunday) in minutes of the exchange's clock. A stretch that starts after it
 * ends began the evening before: it belongs to the day it ends on, and its evening shows on the day before.
 */
function segmentsOf(parts: TvSessionPart[], day: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const p of parts) {
    const today = p.days.includes(day + 1);
    const tomorrow = p.days.includes(((day + 1) % 7) + 1);
    if (p.start < p.end) {
      if (today) out.push({ from: p.start, to: p.end });
    } else {
      if (today && p.end > 0) out.push({ from: 0, to: p.end });
      if (tomorrow) out.push({ from: p.start, to: 1440 });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
/** "America/New_York" reads "New York", "Etc/UTC" reads "UTC" (TradingView's "Exchange timezone: New York"). */
const timezoneName = (tz: string): string => (tz === 'Etc/UTC' || tz === 'UTC' ? 'UTC' : (tz.split('/').pop() ?? tz).replace(/_/g, ' '));

const clocks = new Map<string, Intl.DateTimeFormat>();
function clockOf(tz: string): Intl.DateTimeFormat {
  let clock = clocks.get(tz);
  if (!clock) {
    try {
      clock = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    } catch {
      clock = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    clocks.set(tz, clock);
  }
  return clock;
}

const SessionSchedule: React.FC<{ schedule: Schedule }> = ({ schedule }) => {
  const [all, setAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const parts: Record<string, string> = {};
  for (const p of clockOf(schedule.timezone).formatToParts(new Date(now))) parts[p.type] = p.value;
  const today = Math.max(0, WEEK_DAYS.indexOf(parts.weekday));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  const dayPart = minute / 1440;
  const style = (s: { from: number; to: number }) => ({ left: `${(s.from / 1440) * 100}%`, width: `${((s.to - s.from) / 1440) * 100}%` });
  const todays = segmentsOf(schedule.parts, today);
  // Under the bars: the two ends of the session that holds the time it is now, else of the day's first one.
  const marked = todays.find((s) => minute >= s.from && minute < s.to) ?? todays[0] ?? null;
  return (
    <>
      <div className="tv-syminfo-session-head">
        <span className="tv-syminfo-title">Session</span>
        <button type="button" className="tv-textbtn" aria-expanded={all} data-testid="symbol-info-all-sessions" onClick={() => setAll((v) => !v)}>
          <span className="tv-textbtn-bg" />
          <span className="tv-textbtn-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: all ? CHEVRON_UP : CHEVRON_DOWN }} />
          <span className="tv-textbtn-content">All sessions</span>
        </button>
      </div>
      <div className="tv-session" data-testid="symbol-info-session">
        <div className="tv-session-days">
          {(all ? WEEK_DAYS.map((_, i) => i) : [today]).map((day) => (
            <div key={day} className="tv-session-day" data-active={day === today || undefined} data-testid="symbol-info-session-day" data-day={WEEK_DAYS[day]}>
              <div className="tv-session-weekday">{WEEK_DAYS[day]}</div>
              <div className="tv-session-segments">
                {segmentsOf(schedule.parts, day).map((s) => (
                  <div key={s.from} className="tv-session-segment" data-tip={`Market open ${hhmm(s.from)} — ${hhmm(s.to)}`} style={style(s)} />
                ))}
              </div>
            </div>
          ))}
          <div className="tv-session-nowwrap">
            <div className="tv-session-now" data-testid="symbol-info-session-now" style={{ left: `${dayPart * 100}%` }} />
          </div>
        </div>
        <div className="tv-session-day">
          <div className="tv-session-weekday" />
          <div className="tv-session-marks">
            {marked && (
              <div className="tv-session-markseg" style={style(marked)}>
                <div className="tv-session-mark">{hhmm(marked.from)}</div>
                <div className="tv-session-mark">{hhmm(marked.to)}</div>
              </div>
            )}
          </div>
        </div>
        <div className="tv-session-tz" data-large={all || undefined} data-testid="symbol-info-timezone">
          Exchange timezone: {timezoneName(schedule.timezone)}
        </div>
      </div>
    </>
  );
};

export const SymbolInfoModal: React.FC<{ symbol: string; precision: number; onClose: () => void }> = ({ symbol, precision, onClose }) => {
  const groups = symbolInfoFields(symbol, precision);
  return (
    <Modal title="Symbol info" onClose={onClose} width={480} testId="symbol-info-dialog">
      <div className="tv-syminfo" data-symbol={symbol}>
        {groups.map((fields, g) => {
          const rows: Field[][] = [];
          for (let i = 0; i < fields.length; i += 2) rows.push(fields.slice(i, i + 2));
          return (
            <React.Fragment key={g}>
              <div className={g === 0 ? 'tv-syminfo-first' : undefined}>
                {rows.map((row, r) => (
                  <div key={r} className="tv-syminfo-row">
                    {row.map((field) => (
                      <div key={field.title} className="tv-syminfo-item" data-testid="symbol-info-field" data-field={field.title}>
                        <span className="tv-syminfo-title">{field.title}</span>
                        <div className="tv-syminfo-value">
                          <span className="tv-syminfo-text">{field.value}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
              {g !== groups.length - 1 && <div className="tv-syminfo-sep" />}
            </React.Fragment>
          );
        })}
        <div className="tv-syminfo-sep tv-syminfo-sep-widget" />
        <SessionSchedule schedule={scheduleOf(symbol)} />
      </div>
    </Modal>
  );
};
