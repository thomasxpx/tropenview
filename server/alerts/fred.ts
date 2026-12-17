/**
 * FRED (the St. Louis Fed's data), read by the box: `https://fred.stlouisfed.org/graph/fredgraph.csv?id=<SERIES>`,
 * no key. A series is fetched at most once a day and kept on disk; a failed fetch is tried again an hour later
 * at the earliest, and the copy on disk answers meanwhile.
 *
 * Used for the "US recessions" indicator (USRECD: 1 on every day of an NBER recession, from the day after the
 * peak to the trough) and as the fallback for daily and economic series when TradingView's feed is away.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type FredRow = [number, number];

/** `observation_date,VALUE` lines as [day in ms UTC, value]; a missing value (".") is left out. */
export function parseFredCsv(text: string): FredRow[] {
  const out: FredRow[] = [];
  for (const line of text.split('\n')) {
    const m = /^(\d{4})-(\d{2})-(\d{2}),\s*(-?[\d.]+(?:[eE][-+]?\d+)?)\s*$/.exec(line.trim());
    if (!m) continue;
    const value = Number(m[4]);
    if (!isFinite(value)) continue;
    out.push([Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])), value]);
  }
  return out;
}

/**
 * The stretches where an indicator series is 1: [first day, last day] in ms UTC; the last stretch ends with null
 * when the series' last value is still 1 (a recession that has not been called over).
 */
export function recessionPeriods(rows: FredRow[]): Array<[number, number | null]> {
  const out: Array<[number, number | null]> = [];
  let start: number | null = null;
  let last = 0;
  for (const [day, value] of rows) {
    if (value >= 0.5) {
      if (start === null) start = day;
      last = day;
    } else if (start !== null) {
      out.push([start, last]);
      start = null;
    }
  }
  if (start !== null) out.push([start, null]);
  return out;
}

interface FredOptions {
  cacheDir: string | null;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface Kept {
  rows: FredRow[];
  fetchedAt: number;
}

const DAY_MS = 86_400_000;
const RETRY_MS = 3_600_000;

export class Fred {
  private options: FredOptions;
  private memory = new Map<string, Kept>();
  private inflight = new Map<string, Promise<Kept>>();
  private failedAt = new Map<string, number>();
  requests = 0;

  constructor(options: FredOptions) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private file(id: string): string | null {
    return this.options.cacheDir ? join(this.options.cacheDir, `fred-${id}.json`) : null;
  }

  private kept(id: string): Kept | null {
    const hit = this.memory.get(id);
    if (hit) return hit;
    const file = this.file(id);
    if (!file) return null;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(data?.rows) && typeof data.fetchedAt === 'number') {
        this.memory.set(id, data);
        return data;
      }
    } catch {
      /* not there yet */
    }
    return null;
  }

  /** A series' rows: from the disk when fetched within the last day, else from FRED. */
  series(id: string): Promise<Kept> {
    if (!/^[A-Z0-9]{2,24}$/.test(id)) return Promise.reject(new Error('Not a FRED series id.'));
    const now = this.now();
    const have = this.kept(id);
    if (have && now - have.fetchedAt < DAY_MS) return Promise.resolve(have);
    const failed = this.failedAt.get(id) ?? 0;
    if (have && now - failed < RETRY_MS) return Promise.resolve(have);
    if (!have && now - failed < 60_000) return Promise.reject(new Error('FRED could not be reached.'));
    const flying = this.inflight.get(id);
    if (flying) return flying;
    const run = (async (): Promise<Kept> => {
      this.requests++;
      this.options.log(`fred: fetching ${id} (request ${this.requests} since start)`);
      try {
        const res = await (this.options.fetchImpl ?? fetch)(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) OpenView (private chart, one request a day per series)' },
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`FRED answered ${res.status}`);
        const rows = parseFredCsv(await res.text());
        if (rows.length === 0) throw new Error('FRED sent no rows');
        const data: Kept = { rows, fetchedAt: this.now() };
        this.memory.set(id, data);
        const file = this.file(id);
        if (file) {
          try {
            writeFileSync(`${file}.tmp`, JSON.stringify(data));
            renameSync(`${file}.tmp`, file);
          } catch (err) {
            this.options.log(`fred: could not write ${file}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        return data;
      } catch (err) {
        this.failedAt.set(id, this.now());
        this.options.log(`fred: ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
        if (have) return have;
        throw err instanceof Error ? err : new Error(String(err));
      }
    })();
    this.inflight.set(id, run);
    void run.finally(() => this.inflight.delete(id)).catch(() => {});
    return run;
  }

  /** NBER recessions from USRECD. */
  async recessions(): Promise<{ periods: Array<[number, number | null]>; fetchedAt: number; from: number; to: number; source: string }> {
    const data = await this.series('USRECD');
    return {
      periods: recessionPeriods(data.rows),
      fetchedAt: data.fetchedAt,
      from: data.rows[0][0],
      to: data.rows[data.rows.length - 1][0],
      source: 'FRED USRECD (NBER based Recession Indicators for the United States from the Period following the Peak through the Trough)',
    };
  }
}
