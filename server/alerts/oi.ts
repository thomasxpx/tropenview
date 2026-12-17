/**
 * Open interest for the liquidation heatmap (src/shared/liqmap.ts), the part a page cannot get by itself.
 *
 * Hyperliquid publishes the open interest of the moment only (`metaAndAssetCtxs`), so this service records it:
 * every 5 minutes on the clock, ONE request per dex, which carries every coin of that dex. The coins kept are the
 * ones the pages name (their watchlists and open charts, POST /api/oi/watch) and a small seed; a coin nobody has
 * named for 30 days is dropped from the list, its file stays. Samples are lines `time,open interest,mark price` in
 * `<dir>/hl/<coin>.csv`: as recorded for 60 days, one an hour after that, two years at most.
 *
 * OKX has the history (`rubik/stat/contracts/open-interest-history`) but sends no CORS headers, so a page cannot
 * read it: this service fetches it, 100 rows a request and one request at a time, keeps it in `<dir>/okx/`, and
 * afterwards asks only for the new samples, once one is due.
 *
 * Binance and Bybit answer a page directly: nothing of theirs passes through here.
 *
 *   GET  /api/oi/hl?coin=BTC&period=3600000&since=<ms>     rows [[time, contracts], …] and since when it is recorded
 *   GET  /api/oi/okx?instId=BTC-USDT-SWAP&period=3600000&since=<ms>
 *   GET  /api/oi/okx-derivs?instId=BTC-USDT-SWAP           the details panel's derivatives block (src/shared/derivs.ts):
 *                                                          the last 30 hours in coins and dollars, and the newest
 *                                                          accounts long per account short; 2 requests an hour at most
 *   GET  /api/oi/hl?...&px=1                               the rows with the mark price recorded beside them
 *   POST /api/oi/watch   { coins: ["BTC", "xyz:AAPL"] }
 *   GET  /api/oi/status
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  coarsenOi,
  DAY,
  formatOiLine,
  HL_RECORD_MS,
  hlDexOf,
  HOUR,
  isHlCoin,
  isOkxSwap,
  mergeOi,
  MINUTE,
  OI_PERIODS,
  oiDueAt,
  parseOiLines,
  thinOi,
  type OiRow,
} from '../../src/shared/oi.ts';

interface OiOptions {
  /** Where the series are kept; null keeps them in memory only (tests). */
  dir: string | null;
  log: (line: string) => void;
  /** Hyperliquid's API host; null: never asked, nothing is recorded. */
  hlUrl?: string | null;
  /** OKX's API host; null: never asked. */
  okxUrl?: string | null;
  /** Coins recorded whatever the pages show. */
  seed?: string[];
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Pause between two requests in a row (ms); the tests set 0. */
  gapMs?: number;
}

type Sample = [time: number, oi: number, markPx: number];

interface OkxKept {
  rows: OiRow[];
  /** When OKX was last asked for this series. */
  triedAt: number;
  /** OKX does not know the instrument. */
  none?: boolean;
}

/** OKX's numbers for the derivatives block of one swap: kept in memory, asked again once a new hourly sample is due. */
interface OkxDerivsKept {
  /** Hourly `[time, base coin, dollars]`, oldest first. */
  oi: Array<[number, number, number]>;
  /** The newest `[time, accounts long per account short]`. */
  ratio: OiRow | null;
  triedAt: number;
  none?: boolean;
}

interface OiAnswer {
  status: number;
  body: unknown;
}

const WATCH_KEEP_MS = 30 * DAY;
const WATCH_MAX = 150;
const OKX_PERIOD_NAMES = new Map<number, string>([[5 * MINUTE, '5m'], [15 * MINUTE, '15m'], [30 * MINUTE, '30m'], [HOUR, '1H']]);
const OKX_PAGE = 100;
const OKX_KEEP_ROWS = 1500;
const OKX_DERIVS_HOURS = 30;
const OKX_DERIVS_MAX = 300;
export const OI_SEED = ['BTC', 'ETH', 'SOL', 'HYPE'];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class OpenInterest {
  private options: OiOptions;
  private watch = new Map<string, number>();
  private watchSavedAt = 0;
  private series = new Map<string, Sample[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private hlPausedUntil = 0;
  private hlStrikes = 0;
  private recording = false;
  private okx = new Map<string, OkxKept>();
  private okxFlights = new Map<string, Promise<OkxKept>>();
  private okxQueue: Promise<unknown> = Promise.resolve();
  private okxPausedUntil = 0;
  private okxStrikes = 0;
  private okxDerivsKept = new Map<string, OkxDerivsKept>();
  private okxDerivsFlights = new Map<string, Promise<OkxDerivsKept>>();
  stats = { hlRequests: 0, hlErrors: 0, hlSamples: 0, hlLastAt: 0, okxRequests: 0, okxErrors: 0, lastError: '' };

  constructor(options: OiOptions) {
    this.options = options;
    this.loadWatch();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private fetch(url: string, init?: RequestInit): Promise<Response> {
    return (this.options.fetchImpl ?? fetch)(url, { ...init, signal: AbortSignal.timeout(20_000) });
  }

  private gap(): number {
    return this.options.gapMs ?? 400;
  }

  // --- Hyperliquid: the recorder ----------------------------------------------------------------------------

  /** Starts the clock: a first sample a few seconds from now, then one at every 5 minute mark. */
  start(): void {
    if (!this.options.hlUrl || this.stopped) return;
    this.timer = setTimeout(() => void this.beat(), 4000);
    this.timer.unref?.();
  }

  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.saveWatch(true);
  }

  private async beat(): Promise<void> {
    try {
      await this.record();
    } catch (err) {
      this.options.log(`oi: recording failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (this.stopped) return;
    const now = this.now();
    const next = (Math.floor(now / HL_RECORD_MS) + 1) * HL_RECORD_MS + 5000;
    this.timer = setTimeout(() => void this.beat(), Math.max(1000, next - now));
    this.timer.unref?.();
  }

  /** The coins recorded now: the seed and what a page named within the last 30 days. */
  watched(): string[] {
    const now = this.now();
    const out = new Set<string>((this.options.seed ?? OI_SEED).filter(isHlCoin));
    for (const [coin, at] of this.watch) if (now - at <= WATCH_KEEP_MS) out.add(coin);
    return [...out].sort();
  }

  /** One round: a request per dex that has a watched coin, one sample per watched coin. Returns the samples taken. */
  async record(): Promise<number> {
    const url = this.options.hlUrl;
    if (!url || this.recording) return 0;
    const now = this.now();
    if (now < this.hlPausedUntil) return 0;
    this.recording = true;
    let taken = 0;
    try {
      const byDex = new Map<string, string[]>();
      for (const coin of this.watched()) {
        const dex = hlDexOf(coin);
        const list = byDex.get(dex);
        if (list) list.push(coin);
        else byDex.set(dex, [coin]);
      }
      // A sample taken at a 5 minute mark carries the mark; one taken at any other moment (the first after a start) its own second.
      const mark = Math.round(now / HL_RECORD_MS) * HL_RECORD_MS;
      const stamp = Math.abs(now - mark) <= 30_000 ? mark : Math.floor(now / 1000) * 1000;
      let first = true;
      for (const [dex, coins] of byDex) {
        if (!first && this.gap() > 0) await sleep(this.gap());
        first = false;
        this.stats.hlRequests += 1;
        let data: unknown;
        try {
          const res = await this.fetch(`${url}/info`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }),
          });
          if (res.status === 429) {
            // Asked to slow down: no request at all for 10 minutes, twice as long each further time (2 hours at most).
            const ms = Math.min(2 * HOUR, 10 * MINUTE * 2 ** this.hlStrikes);
            this.hlStrikes += 1;
            this.hlPausedUntil = this.now() + ms;
            this.stats.hlErrors += 1;
            this.stats.lastError = 'Hyperliquid answered 429';
            this.options.log(`oi: Hyperliquid answered 429: no open interest is recorded for ${Math.round(ms / MINUTE)} min`);
            break;
          }
          if (!res.ok) throw new Error(`Hyperliquid returned ${res.status}`);
          data = await res.json();
        } catch (err) {
          this.stats.hlErrors += 1;
          const message = err instanceof Error ? err.message : String(err);
          if (message !== this.stats.lastError) this.options.log(`oi: Hyperliquid${dex ? ` (${dex})` : ''} could not be read: ${message}`);
          this.stats.lastError = message;
          continue;
        }
        this.hlStrikes = 0;
        const [meta, ctxs] = Array.isArray(data) ? (data as [{ universe?: Array<{ name?: string }> }, Array<{ openInterest?: string; markPx?: string }>]) : [null, null];
        const universe = meta?.universe;
        if (!Array.isArray(universe) || !Array.isArray(ctxs)) continue;
        const index = new Map<string, number>();
        universe.forEach((u, i) => {
          if (typeof u?.name === 'string') index.set(u.name, i);
        });
        for (const coin of coins) {
          const i = index.get(coin);
          const ctx = i === undefined ? undefined : ctxs[i];
          const oi = Number(ctx?.openInterest);
          const px = Number(ctx?.markPx);
          if (!ctx || !Number.isFinite(oi) || oi < 0) continue;
          if (this.append(coin, [stamp, oi, Number.isFinite(px) ? px : 0])) taken += 1;
        }
      }
      if (taken > 0) {
        this.stats.hlSamples += taken;
        this.stats.hlLastAt = stamp;
        this.stats.lastError = '';
      }
    } finally {
      this.recording = false;
    }
    return taken;
  }

  private hlFile(coin: string): string | null {
    return this.options.dir ? join(this.options.dir, 'hl', `${coin.replace(/[^A-Za-z0-9]/g, '_')}.csv`) : null;
  }

  /** A coin's samples: read from its file the first time, thinned to what is kept (and the file rewritten when that dropped lines). */
  private load(coin: string): Sample[] {
    const kept = this.series.get(coin);
    if (kept) return kept;
    let rows: Sample[] = [];
    const file = this.hlFile(coin);
    if (file) {
      try {
        const read = parseOiLines(readFileSync(file, 'utf8'));
        rows = thinOi(read, this.now());
        if (rows.length < read.length) {
          writeFileSync(`${file}.tmp`, rows.map(formatOiLine).join(''));
          renameSync(`${file}.tmp`, file);
        }
      } catch {
        /* no file yet */
      }
    }
    this.series.set(coin, rows);
    return rows;
  }

  private append(coin: string, sample: Sample): boolean {
    const rows = this.load(coin);
    if (rows.length && sample[0] <= rows[rows.length - 1][0]) return false;
    rows.push(sample);
    const file = this.hlFile(coin);
    if (file) {
      try {
        mkdirSync(join(this.options.dir as string, 'hl'), { recursive: true });
        appendFileSync(file, formatOiLine(sample));
      } catch (err) {
        this.options.log(`oi: ${file} could not be written: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return true;
  }

  /** A coin's recording at a period; `withMark` adds the mark price recorded beside each sample (the dollars of then). */
  private hlSeries(coin: string, period: number, since: number, limit: number, withMark: boolean): OiAnswer {
    const all = this.load(coin);
    let rows: Array<OiRow | Sample> = withMark ? all : all.map((s): OiRow => [s[0], s[1]]);
    if (period > HL_RECORD_MS) rows = coarsenOi(rows, period);
    if (since > 0) rows = rows.filter((r) => r[0] > since);
    if (rows.length > limit) rows = rows.slice(rows.length - limit);
    return {
      status: 200,
      body: {
        coin,
        period,
        rows,
        // Since when there is anything: the heatmap can only be as old as the recording.
        first: all.length ? all[0][0] : null,
        last: all.length ? all[all.length - 1][0] : null,
        samples: all.length,
        watched: this.watched().includes(coin),
        recording: !!this.options.hlUrl,
        every: HL_RECORD_MS,
      },
    };
  }

  // --- the coins the pages show ---------------------------------------------------------------------------------

  private watchFile(): string | null {
    return this.options.dir ? join(this.options.dir, 'hl-watch.json') : null;
  }

  private loadWatch(): void {
    const file = this.watchFile();
    if (!file) return;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const [coin, at] of Object.entries(parsed ?? {})) if (isHlCoin(coin) && typeof at === 'number' && Number.isFinite(at)) this.watch.set(coin, at);
    } catch {
      /* none yet */
    }
  }

  private saveWatch(force = false): void {
    const file = this.watchFile();
    if (!file || (!force && this.now() - this.watchSavedAt < MINUTE)) return;
    this.watchSavedAt = this.now();
    try {
      mkdirSync(this.options.dir as string, { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(this.watch)));
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      this.options.log(`oi: ${file} could not be written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A page names the Hyperliquid perps of its watchlists and charts: they are recorded for the next 30 days. */
  setWatch(coins: unknown): OiAnswer {
    if (!Array.isArray(coins) || coins.length > 80 || !coins.every(isHlCoin)) return { status: 400, body: { error: 'coins: up to 80 Hyperliquid perp names ("BTC", "xyz:AAPL").' } };
    const now = this.now();
    let added = 0;
    let changed = false;
    for (const coin of coins as string[]) {
      const had = this.watch.get(coin);
      if (had === undefined) added += 1;
      if (had === undefined || now - had > 6 * HOUR) changed = true;
      this.watch.set(coin, now);
    }
    for (const [coin, at] of this.watch) if (now - at > WATCH_KEEP_MS) this.watch.delete(coin);
    if (this.watch.size > WATCH_MAX) {
      const oldest = [...this.watch].sort((a, b) => a[1] - b[1]).slice(0, this.watch.size - WATCH_MAX);
      for (const [coin] of oldest) this.watch.delete(coin);
    }
    if (added) this.options.log(`oi: ${added} more Hyperliquid coin(s) to record, ${this.watched().length} in all`);
    if (changed) this.saveWatch(added > 0);
    return { status: 200, body: { ok: true, watching: this.watched().length, every: HL_RECORD_MS } };
  }

  // --- OKX: the history a page cannot read ---------------------------------------------------------------------

  private okxFile(key: string): string | null {
    return this.options.dir ? join(this.options.dir, 'okx', `${key.replace(/[^A-Za-z0-9-]/g, '_')}.json`) : null;
  }

  private okxKept(key: string): OkxKept | null {
    const mem = this.okx.get(key);
    if (mem) return mem;
    const file = this.okxFile(key);
    if (!file) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as OkxKept;
      if (!parsed || !Array.isArray(parsed.rows) || typeof parsed.triedAt !== 'number') return null;
      this.okx.set(key, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  private okxKeep(key: string, kept: OkxKept): void {
    if (kept.rows.length > OKX_KEEP_ROWS) kept.rows = kept.rows.slice(kept.rows.length - OKX_KEEP_ROWS);
    this.okx.set(key, kept);
    const file = this.okxFile(key);
    if (!file) return;
    try {
      mkdirSync(join(this.options.dir as string, 'okx'), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(kept));
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      this.options.log(`oi: ${file} could not be written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * One request to OKX's contract statistics (`rubik/stat/contracts/<endpoint>`), its rows as OKX sends them (newest
   * first). One request at a time, spaced; 429 closes OKX for 5 minutes and more.
   */
  private okxRubik(endpoint: string, query: string): Promise<unknown[][]> {
    const run = async (): Promise<unknown[][]> => {
      if (this.now() < this.okxPausedUntil) throw new Error('OKX asked for fewer requests');
      if (this.gap() > 0) await sleep(this.gap());
      this.stats.okxRequests += 1;
      const res = await this.fetch(`${this.options.okxUrl}/api/v5/rubik/stat/contracts/${endpoint}?${query}`);
      if (res.status === 429) {
        const ms = Math.min(HOUR, 5 * MINUTE * 2 ** this.okxStrikes);
        this.okxStrikes += 1;
        this.okxPausedUntil = this.now() + ms;
        this.options.log(`oi: OKX answered 429: its open interest is not asked for ${Math.round(ms / MINUTE)} min`);
        throw new Error('OKX asked for fewer requests');
      }
      if (!res.ok) throw new Error(`OKX returned ${res.status}`);
      const body = (await res.json()) as { code?: string; msg?: string; data?: unknown };
      // 51000 / 51001: OKX has no such instrument.
      if (body.code !== '0' || !Array.isArray(body.data)) throw Object.assign(new Error(`OKX: ${body.msg || `code ${body.code}`}`), { unknown: body.code === '51000' || body.code === '51001' });
      this.okxStrikes = 0;
      return body.data as unknown[][];
    };
    const result = this.okxQueue.then(run, run);
    this.okxQueue = result.catch(() => undefined);
    return result;
  }

  /** One page of OKX's history as rows oldest first. */
  private async okxPage(instId: string, period: number, end: number | null): Promise<OiRow[]> {
    const data = await this.okxRubik('open-interest-history', `instId=${encodeURIComponent(instId)}&period=${OKX_PERIOD_NAMES.get(period)}&limit=${OKX_PAGE}${end ? `&end=${end}` : ''}`);
    const rows: OiRow[] = [];
    // [time, contracts, base coin, USD]: the base coin amount is what the model counts in.
    for (const item of data) {
      const t = Number(item?.[0]);
      const oi = Number(item?.[2]);
      if (Number.isFinite(t) && Number.isFinite(oi) && oi >= 0) rows.push([t, oi]);
    }
    return rows.sort((a, b) => a[0] - b[0]);
  }

  private okxLoad(instId: string, period: number, kept: OkxKept | null): Promise<OkxKept> {
    const key = `${instId}-${OKX_PERIOD_NAMES.get(period)}`;
    const flying = this.okxFlights.get(key);
    if (flying) return flying;
    const flight = (async (): Promise<OkxKept> => {
      const now = this.now();
      try {
        let rows = kept?.rows ?? [];
        const last = rows.length ? rows[rows.length - 1][0] : 0;
        const newest = await this.okxPage(instId, period, null);
        if (rows.length && newest.length && newest[0][0] <= last + period) {
          // The page reaches back to what is kept: the new samples are all there is to add.
          rows = mergeOi(rows, newest);
        } else {
          // Nothing kept, or a hole since: the history from the newest sample back, 30 days of hours at most.
          rows = newest;
          const pages = period >= HOUR ? 8 : 6;
          for (let page = 1; page < pages && rows.length > 0 && rows.length % OKX_PAGE === 0; page++) {
            const older = await this.okxPage(instId, period, rows[0][0]);
            if (older.length === 0) break;
            rows = mergeOi(older, rows);
            if (older.length < OKX_PAGE) break;
          }
        }
        const next: OkxKept = { rows, triedAt: now };
        this.okxKeep(key, next);
        return next;
      } catch (err) {
        this.stats.okxErrors += 1;
        this.stats.lastError = err instanceof Error ? err.message : String(err);
        // An instrument OKX does not know is not asked for again today; any other failure leaves what is kept and waits for the next due time.
        const next: OkxKept = { rows: kept?.rows ?? [], triedAt: now, none: (err as { unknown?: boolean }).unknown === true && !kept?.rows.length ? true : undefined };
        this.okxKeep(key, next);
        if (!next.rows.length && !next.none) throw err;
        return next;
      } finally {
        this.okxFlights.delete(key);
      }
    })();
    this.okxFlights.set(key, flight);
    return flight;
  }

  private async okxSeries(instId: string, period: number, since: number): Promise<OiAnswer> {
    if (!this.options.okxUrl) return { status: 503, body: { error: "OKX's open interest is switched off on this service." } };
    const key = `${instId}-${OKX_PERIOD_NAMES.get(period)}`;
    let kept = this.okxKept(key);
    const now = this.now();
    const last = kept?.rows.length ? kept.rows[kept.rows.length - 1][0] : 0;
    const due = !kept ? true : kept.rows.length === 0 ? now - kept.triedAt > (kept.none ? DAY : 2 * MINUTE) : now >= oiDueAt(last, period, kept.triedAt);
    if (due) {
      try {
        kept = await this.okxLoad(instId, period, kept);
      } catch (err) {
        return { status: 502, body: { error: err instanceof Error ? err.message : 'OKX could not be read.' } };
      }
    }
    const rows = kept ? (since > 0 ? kept.rows.filter((r) => r[0] > since) : kept.rows) : [];
    return { status: 200, body: { instId, period, rows, none: kept?.none === true } };
  }

  // --- OKX for the derivatives block: the last hours in dollars, and accounts long per account short ------------

  private okxDerivsLoad(instId: string, kept: OkxDerivsKept | null): Promise<OkxDerivsKept> {
    const flying = this.okxDerivsFlights.get(instId);
    if (flying) return flying;
    const flight = (async (): Promise<OkxDerivsKept> => {
      const triedAt = this.now();
      let next: OkxDerivsKept;
      try {
        const history = await this.okxRubik('open-interest-history', `instId=${encodeURIComponent(instId)}&period=1H&limit=${OKX_DERIVS_HOURS}`);
        const oi: Array<[number, number, number]> = [];
        for (const item of history) {
          const [time, coins, usd] = [Number(item?.[0]), Number(item?.[2]), Number(item?.[3])];
          if (Number.isFinite(time) && Number.isFinite(coins) && Number.isFinite(usd) && usd >= 0) oi.push([time, coins, usd]);
        }
        // The ratio is the lesser half: without it the open interest still serves.
        let ratio: OiRow | null = kept?.ratio ?? null;
        try {
          const newest = (await this.okxRubik('long-short-account-ratio-contract', `instId=${encodeURIComponent(instId)}&period=1H&limit=1`))[0];
          const [time, longPerShort] = [Number(newest?.[0]), Number(newest?.[1])];
          if (Number.isFinite(time) && Number.isFinite(longPerShort) && longPerShort >= 0) ratio = [time, longPerShort];
        } catch (err) {
          this.stats.okxErrors += 1;
          this.stats.lastError = err instanceof Error ? err.message : String(err);
        }
        next = { oi: oi.sort((a, b) => a[0] - b[0]), ratio, triedAt };
      } catch (err) {
        this.stats.okxErrors += 1;
        this.stats.lastError = err instanceof Error ? err.message : String(err);
        const unknown = (err as { unknown?: boolean }).unknown === true;
        // What is kept still serves; an instrument OKX does not know is not asked for again today.
        if (!kept && !unknown) throw err;
        next = unknown ? { oi: [], ratio: null, triedAt, none: true } : { ...(kept as OkxDerivsKept), triedAt };
      } finally {
        this.okxDerivsFlights.delete(instId);
      }
      this.okxDerivsKept.delete(instId);
      this.okxDerivsKept.set(instId, next);
      // A box that runs for months: the swaps asked for longest ago go first.
      for (const oldest of this.okxDerivsKept.keys()) {
        if (this.okxDerivsKept.size <= OKX_DERIVS_MAX) break;
        this.okxDerivsKept.delete(oldest);
      }
      return next;
    })();
    this.okxDerivsFlights.set(instId, flight);
    return flight;
  }

  private async okxDerivs(instId: string): Promise<OiAnswer> {
    if (!this.options.okxUrl) return { status: 503, body: { error: "OKX's open interest is switched off on this service." } };
    let kept = this.okxDerivsKept.get(instId) ?? null;
    const now = this.now();
    const last = kept?.oi.length ? kept.oi[kept.oi.length - 1][0] : 0;
    const due = !kept ? true : kept.oi.length === 0 ? now - kept.triedAt > (kept.none ? DAY : 2 * MINUTE) : now >= oiDueAt(last, HOUR, kept.triedAt);
    if (due) {
      try {
        kept = await this.okxDerivsLoad(instId, kept);
      } catch (err) {
        return { status: 502, body: { error: err instanceof Error ? err.message : 'OKX could not be read.' } };
      }
    }
    return { status: 200, body: { instId, oi: kept?.oi ?? [], ratio: kept?.ratio ?? null, none: kept?.none === true } };
  }

  // --- routes ------------------------------------------------------------------------------------------------

  status() {
    return {
      recording: !!this.options.hlUrl,
      every: HL_RECORD_MS,
      watched: this.watched(),
      loaded: this.series.size,
      pausedUntil: this.hlPausedUntil > this.now() ? this.hlPausedUntil : 0,
      okxSeries: this.okx.size,
      ...this.stats,
    };
  }

  async handle(method: string, path: string, query: URLSearchParams, payload: unknown): Promise<OiAnswer | null> {
    if (method === 'GET' && path === '/api/oi/status') return { status: 200, body: this.status() };
    if (method === 'POST' && path === '/api/oi/watch') return this.setWatch((payload as { coins?: unknown })?.coins);
    if (method === 'GET' && path === '/api/oi/okx-derivs') {
      const instId = query.get('instId');
      if (!isOkxSwap(instId)) return { status: 400, body: { error: 'instId: an OKX perpetual ("BTC-USDT-SWAP").' } };
      return this.okxDerivs(instId);
    }
    if (method === 'GET' && (path === '/api/oi/hl' || path === '/api/oi/okx')) {
      const period = Number(query.get('period'));
      if (!(OI_PERIODS as readonly number[]).includes(period)) return { status: 400, body: { error: `period: one of ${OI_PERIODS.join(', ')} (ms).` } };
      const since = Math.max(0, Number(query.get('since')) || 0);
      if (path === '/api/oi/hl') {
        const coin = query.get('coin');
        if (!isHlCoin(coin)) return { status: 400, body: { error: 'coin: a Hyperliquid perp ("BTC", "xyz:AAPL").' } };
        const limit = Math.min(5000, Math.max(1, Number(query.get('limit')) || 2000));
        return this.hlSeries(coin, period, since, limit, query.get('px') === '1');
      }
      const instId = query.get('instId');
      if (!isOkxSwap(instId)) return { status: 400, body: { error: 'instId: an OKX perpetual ("BTC-USDT-SWAP").' } };
      return this.okxSeries(instId, period, since);
    }
    return null;
  }
}
