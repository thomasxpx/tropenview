/** Time zones of TradingView's time zone menu, and wall-clock conversion for them. */

interface ZoneDef {
  /** 'Etc/UTC', 'exchange' or an IANA zone name. */
  id: string;
  city: string;
}

const CITIES: Array<[string, string]> = [
  ['Honolulu', 'Pacific/Honolulu'], ['Anchorage', 'America/Anchorage'], ['Juneau', 'America/Juneau'],
  ['Los Angeles', 'America/Los_Angeles'], ['Vancouver', 'America/Vancouver'], ['Denver', 'America/Denver'],
  ['Phoenix', 'America/Phoenix'], ['Chicago', 'America/Chicago'], ['Mexico City', 'America/Mexico_City'],
  ['San Salvador', 'America/El_Salvador'], ['Bogota', 'America/Bogota'], ['Lima', 'America/Lima'],
  ['New York', 'America/New_York'], ['Toronto', 'America/Toronto'], ['Caracas', 'America/Caracas'],
  ['Halifax', 'America/Halifax'], ['Buenos Aires', 'America/Argentina/Buenos_Aires'], ['Santiago', 'America/Santiago'],
  ['Sao Paulo', 'America/Sao_Paulo'], ['Azores', 'Atlantic/Azores'], ['Dublin', 'Europe/Dublin'],
  ['Lisbon', 'Europe/Lisbon'], ['London', 'Europe/London'], ['Reykjavik', 'Atlantic/Reykjavik'],
  ['Amsterdam', 'Europe/Amsterdam'], ['Belgrade', 'Europe/Belgrade'], ['Berlin', 'Europe/Berlin'],
  ['Bratislava', 'Europe/Bratislava'], ['Brussels', 'Europe/Brussels'], ['Budapest', 'Europe/Budapest'],
  ['Casablanca', 'Africa/Casablanca'], ['Copenhagen', 'Europe/Copenhagen'], ['Lagos', 'Africa/Lagos'],
  ['Ljubljana', 'Europe/Ljubljana'], ['Luxembourg', 'Europe/Luxembourg'], ['Madrid', 'Europe/Madrid'],
  ['Malta', 'Europe/Malta'], ['Oslo', 'Europe/Oslo'], ['Paris', 'Europe/Paris'], ['Prague', 'Europe/Prague'],
  ['Rome', 'Europe/Rome'], ['Stockholm', 'Europe/Stockholm'], ['Tunis', 'Africa/Tunis'], ['Vienna', 'Europe/Vienna'],
  ['Warsaw', 'Europe/Warsaw'], ['Zagreb', 'Europe/Zagreb'], ['Zurich', 'Europe/Zurich'], ['Athens', 'Europe/Athens'],
  ['Bucharest', 'Europe/Bucharest'], ['Cairo', 'Africa/Cairo'], ['Helsinki', 'Europe/Helsinki'],
  ['Jerusalem', 'Asia/Jerusalem'], ['Johannesburg', 'Africa/Johannesburg'], ['Nicosia', 'Asia/Nicosia'],
  ['Riga', 'Europe/Riga'], ['Sofia', 'Europe/Sofia'], ['Tallinn', 'Europe/Tallinn'], ['Vilnius', 'Europe/Vilnius'],
  ['Bahrain', 'Asia/Bahrain'], ['Istanbul', 'Europe/Istanbul'], ['Kuwait', 'Asia/Kuwait'], ['Moscow', 'Europe/Moscow'],
  ['Nairobi', 'Africa/Nairobi'], ['Qatar', 'Asia/Qatar'], ['Riyadh', 'Asia/Riyadh'], ['Tehran', 'Asia/Tehran'],
  ['Dubai', 'Asia/Dubai'], ['Muscat', 'Asia/Muscat'], ['Kabul', 'Asia/Kabul'], ['Ashgabat', 'Asia/Ashgabat'],
  ['Astana', 'Asia/Almaty'], ['Karachi', 'Asia/Karachi'], ['Colombo', 'Asia/Colombo'], ['Kolkata', 'Asia/Kolkata'],
  ['Kathmandu', 'Asia/Kathmandu'], ['Dhaka', 'Asia/Dhaka'], ['Yangon', 'Asia/Yangon'], ['Bangkok', 'Asia/Bangkok'],
  ['Ho Chi Minh', 'Asia/Ho_Chi_Minh'], ['Jakarta', 'Asia/Jakarta'], ['Chongqing', 'Asia/Chongqing'],
  ['Hong Kong', 'Asia/Hong_Kong'], ['Kuala Lumpur', 'Asia/Kuala_Lumpur'], ['Manila', 'Asia/Manila'],
  ['Perth', 'Australia/Perth'], ['Shanghai', 'Asia/Shanghai'], ['Singapore', 'Asia/Singapore'],
  ['Taipei', 'Asia/Taipei'], ['Seoul', 'Asia/Seoul'], ['Tokyo', 'Asia/Tokyo'], ['Brisbane', 'Australia/Brisbane'],
  ['Adelaide', 'Australia/Adelaide'], ['Sydney', 'Australia/Sydney'], ['Norfolk Island', 'Pacific/Norfolk'],
  ['New Zealand', 'Pacific/Auckland'], ['Tokelau', 'Pacific/Fakaofo'], ['Chatham Islands', 'Pacific/Chatham'],
];

export const UTC_ZONE = 'Etc/UTC';
const EXCHANGE_ZONE = 'exchange';

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  if (formatters.has(zone)) return formatters.get(zone) ?? null;
  let f: Intl.DateTimeFormat | null = null;
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    f = null;
  }
  formatters.set(zone, f);
  return f;
}

const offsetCache = new Map<string, Map<number, number>>();

/** Crypto exchanges run on UTC, so "Exchange" is UTC for every OpenView source. */
export function resolveZone(zone: string): string {
  if (!zone || zone === EXCHANGE_ZONE || zone === 'utc') return UTC_ZONE;
  if (zone === 'local') return browserZone();
  return zone;
}

export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || UTC_ZONE;
  } catch {
    return UTC_ZONE;
  }
}

/** Milliseconds to add to a UTC timestamp to get the wall clock of `zone` at that moment. */
export function zoneOffsetMs(zone: string, ts: number): number {
  const z = resolveZone(zone);
  if (z === UTC_ZONE || z === 'UTC') return 0;
  let cache = offsetCache.get(z);
  if (!cache) {
    cache = new Map();
    offsetCache.set(z, cache);
  }
  const key = Math.floor(ts / 3_600_000);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const f = formatterFor(z);
  let offset = 0;
  if (f) {
    const parts: Record<string, number> = {};
    for (const p of f.formatToParts(new Date(key * 3_600_000))) {
      if (p.type !== 'literal') parts[p.type] = parseInt(p.value, 10);
    }
    const wall = Date.UTC(parts.year, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
    offset = wall - key * 3_600_000;
  }
  if (cache.size > 20000) cache.clear();
  cache.set(key, offset);
  return offset;
}

/** "UTC", "UTC+1", "UTC-3:30" for a zone at a moment. */
function offsetLabel(zone: string, ts: number): string {
  const minutes = Math.round(zoneOffsetMs(zone, ts) / 60000);
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${m < 10 ? `0${m}` : m}` : ''}`;
}

/** The menu rows: UTC, Exchange, then the cities ordered by their current offset like TradingView. */
export function zoneMenu(now: number): Array<ZoneDef & { label: string }> {
  const rows = CITIES.map(([city, id]) => ({ id, city, offset: zoneOffsetMs(id, now) }));
  const order = new Map(CITIES.map(([city], i) => [city, i]));
  rows.sort((a, b) => a.offset - b.offset || a.city.localeCompare(b.city) || (order.get(a.city) ?? 0) - (order.get(b.city) ?? 0));
  return [
    { id: UTC_ZONE, city: 'UTC', label: 'UTC' },
    { id: EXCHANGE_ZONE, city: 'Exchange', label: 'Exchange' },
    ...rows.map((r) => ({ id: r.id, city: r.city, label: `(${offsetLabel(r.id, now)}) ${r.city}` })),
  ];
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** "15:44:12 UTC" / "17:44:12 UTC+2" for the bottom bar. */
export function zoneClock(zone: string, now: number): string {
  const d = new Date(now + zoneOffsetMs(zone, now));
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${offsetLabel(zone, now)}`;
}
