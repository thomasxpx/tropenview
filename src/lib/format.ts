/**
 * Number formatting shared by the chart legend, watchlist, overlays and dialogs.
 * Prices are always printed with the instrument's own precision, so tiny
 * prices (PEPE at 0.00000432) never collapse to "0".
 */

export const MINUS = '\u2212';
export const DASH = '\u2014';

const fixedFormatters = new Map<number, Intl.NumberFormat>();

function fixed(precision: number): Intl.NumberFormat {
  const p = Math.max(0, Math.min(12, Math.round(precision)));
  let f = fixedFormatters.get(p);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
    fixedFormatters.set(p, f);
  }
  return f;
}

/** Decimals used by a numeric string once trailing zeros are dropped ("0.00000432" -> 8). */
export function decimalsOf(value: string | number | undefined | null): number {
  if (value === undefined || value === null) return 0;
  const s = typeof value === 'number' ? String(value) : value;
  if (s.includes('e') || s.includes('E')) {
    const n = Number(s);
    if (!isFinite(n) || n === 0) return 0;
    return Math.min(12, Math.max(0, decimalsOf(n.toFixed(12))));
  }
  const dot = s.indexOf('.');
  if (dot < 0) return 0;
  let end = s.length;
  while (end > dot + 1 && s.charCodeAt(end - 1) === 48) end--;
  return end - dot - 1;
}

/** A sensible precision when the instrument's tick size is not known yet. */
function autoPrecision(price: number): number {
  const a = Math.abs(price);
  if (!isFinite(a) || a === 0) return 2;
  if (a >= 1000) return 2;
  if (a >= 100) return 2;
  if (a >= 1) return 3;
  // Keep four significant digits below 1.
  const lead = Math.ceil(-Math.log10(a));
  return Math.min(10, lead + 3);
}

export function formatPrice(value: number | null | undefined, precision?: number): string {
  if (value === null || value === undefined || !isFinite(value)) return DASH;
  const p = precision === undefined ? autoPrecision(value) : precision;
  const s = fixed(p).format(Math.abs(value));
  return value < 0 ? `${MINUS}${s}` : s;
}

/** Signed value for change columns: "+27.32" / "−1,093.40". */
export function formatSigned(value: number | null | undefined, precision?: number): string {
  if (value === null || value === undefined || !isFinite(value)) return DASH;
  const p = precision === undefined ? autoPrecision(value) : precision;
  const s = fixed(p).format(Math.abs(value));
  if (value > 0) return `+${s}`;
  if (value < 0) return `${MINUS}${s}`;
  return s;
}

export function formatPercent(value: number | null | undefined, digits = 2, withPlus = true): string {
  if (value === null || value === undefined || !isFinite(value)) return DASH;
  const s = fixed(digits).format(Math.abs(value));
  if (value > 0) return `${withPlus ? '+' : ''}${s}%`;
  if (value < 0) return `${MINUS}${s}%`;
  return `${s}%`;
}

/** 11400 -> "11.4K", 1393147004 -> "1.39B". */
export function formatCompact(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !isFinite(value)) return DASH;
  const a = Math.abs(value);
  const sign = value < 0 ? MINUS : '';
  const units: Array<[number, string]> = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (a >= size) {
      const v = a / size;
      const d = v >= 100 ? Math.min(digits, 1) : digits;
      return `${sign}${trimZeros(v.toFixed(d))}${suffix}`;
    }
  }
  if (a >= 100) return `${sign}${trimZeros(a.toFixed(Math.min(digits, 1)))}`;
  if (a >= 1) return `${sign}${trimZeros(a.toFixed(digits))}`;
  if (a === 0) return '0';
  return `${sign}${trimZeros(a.toFixed(Math.min(8, autoPrecision(a))))}`;
}

/** TradingView's compact volume of a legend or a volume profile: "16.99 K", "1.24 M" (trailing zeros dropped). */
export function formatTvVolume(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  const sign = value < 0 ? MINUS : '';
  const trim = (n: number) => {
    const s = n.toFixed(2);
    return s.replace(/\.?0+$/, '');
  };
  if (abs >= 1e12) return `${sign}${trim(abs / 1e12)} T`;
  if (abs >= 1e9) return `${sign}${trim(abs / 1e9)} B`;
  if (abs >= 1e6) return `${sign}${trim(abs / 1e6)} M`;
  if (abs >= 1e3) return `${sign}${trim(abs / 1e3)} K`;
  return `${sign}${trim(abs)}`;
}

/** TradingView's volume formatter as its price scale shows a market cap: 874.78B, 2.15T, 12.40M. */
export function formatTvScaleVolume(v: number): string {
  const a = Math.abs(v);
  const sign = v < 0 ? MINUS : '';
  for (const [n, s] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (a >= n) return `${sign}${(a / n).toFixed(2)}${s}`;
  }
  return `${sign}${a.toFixed(2)}`;
}

export function formatUsd(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !isFinite(value)) return DASH;
  return `$${formatCompact(value, digits)}`;
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** Hyperliquid funding is an hourly rate (0.0000125 = 0.00125% per hour). */
export function formatFunding(hourlyRate: number | null | undefined): { hourly: string; annual: string } {
  if (hourlyRate === null || hourlyRate === undefined || !isFinite(hourlyRate)) {
    return { hourly: DASH, annual: DASH };
  }
  const hourlyPct = hourlyRate * 100;
  const annualPct = hourlyRate * 24 * 365 * 100;
  return {
    hourly: `${hourlyPct < 0 ? MINUS : ''}${Math.abs(hourlyPct).toFixed(4)}%`,
    annual: formatPercent(annualPct, Math.abs(annualPct) >= 100 ? 0 : 2, false),
  };
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Bar-close countdown: "04:12", "11:20:07", "3d 11h". */
export function formatCountdown(msRemaining: number): string {
  const total = Math.max(0, Math.floor(msRemaining / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface DateParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
  second: number;
}

function dateParts(ts: number, utc: boolean): DateParts {
  const d = new Date(ts);
  return utc
    ? {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth(),
        day: d.getUTCDate(),
        weekday: d.getUTCDay(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
        second: d.getUTCSeconds(),
      }
    : {
        year: d.getFullYear(),
        month: d.getMonth(),
        day: d.getDate(),
        weekday: d.getDay(),
        hour: d.getHours(),
        minute: d.getMinutes(),
        second: d.getSeconds(),
      };
}

export function formatDateTime(ts: number, utc = false): string {
  const p = dateParts(ts, utc);
  return `${pad(p.day)} ${MONTHS[p.month]} ${p.year}, ${pad(p.hour)}:${pad(p.minute)}`;
}
