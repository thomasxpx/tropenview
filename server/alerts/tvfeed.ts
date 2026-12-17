/**
 * TradingView's own data feed, read by the box for every page: ONE websocket for the whole service.
 *
 *   wss://data.tradingview.com/socket.io/websocket?type=chart   (Origin: https://www.tradingview.com, anonymous)
 *
 * What the home IP shows TradingView is one visitor with a few charts open, and it has to stay that way:
 *
 * - one socket, opened with the first need and reused by every page, chart, watchlist row and alert;
 * - a chart series (one chart session each) per symbol, interval and session type, at most `maxSeries` open at
 *   once; the least recently used one that nobody shows is closed first;
 * - the bars of a series are asked for once and kept on disk; a later start asks only for the bars since the last
 *   one it has, and older bars only when a chart scrolls back past what is kept (`request_more_data`);
 * - last prices for watchlists and alerts come from one quote session on the same socket, not from series;
 * - after a close the socket waits 5 s, doubling to 5 minutes, plus jitter (a minute to begin with after a
 *   refusal); it is not opened again at all while nothing needs it;
 * - every connect, every series opened and closed is logged, so they can be counted in the journal.
 *
 * The protocol: frames `~m~<len>~m~<json>`, heartbeats `~h~<n>` to echo; `set_auth_token`, `chart_create_session`,
 * `resolve_symbol`, `create_series`, `request_more_data`, `remove_series`, `chart_delete_session`,
 * `quote_create_session`, `quote_set_fields`, `quote_add_symbols`, `quote_remove_symbols`; answers
 * `symbol_resolved`, `timescale_update`, `du`, `series_completed` (with `data_completed: "end" | "limit"` once
 * there is nothing older), `symbol_error`, `series_error`, `qsd`, `quote_completed`, `critical_error`,
 * `protocol_error`. Read from TradingView's chart bundle and measured from the box: ref/tv/code/tv-feed.md.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  backoffMs,
  barOfPoint,
  decodeFrames,
  delaySeconds,
  encodeFrame,
  encodeMessage,
  isHeartbeat,
  mergeBars,
  resolutionSeconds,
  type TvBar,
  type TvSymbolInfo,
} from '../../src/shared/tvfeed.ts';
import { Bucket } from './limits.ts';
import {
  nodeSocket, type SeriesState, symbolInfoOf, TvError, type TvFeedOptions, type TvSeries, type TvSessionType,
  type TvSocket, type TvSocketFactory, type Waiter,
} from './tvfeedModel.ts';

export const TV_FEED_URL = 'wss://data.tradingview.com/socket.io/websocket?type=chart';

/**
 * The quote fields TradingView's watchlist asks for (module 32560, `simple`), plus the extended-hours prices (`rtc`
 * before and after the regular hours, `ntc` overnight, each with its change and time) and the session facts of its
 * details panel.
 */
const QUOTE_FIELDS = [
  'ch', 'chp', 'current_session', 'description', 'exchange', 'format', 'fractional', 'is_tradable', 'language', 'local_description', 'listed_exchange',
  'logoid', 'lp', 'lp_time', 'minmov', 'minmove2', 'original_name', 'pricescale', 'pro_name', 'short_name', 'type', 'typespecs', 'update_mode', 'volume',
  'currency_code', 'rtc', 'rtc_time', 'rch', 'rchp', 'ntc', 'ntc_time', 'nch', 'nchp', 'prev_close_price', 'open_price', 'high_price', 'low_price', 'timezone', 'subsessions',
  'base-currency-logoid', 'currency-logoid', 'source-logoid', 'country_code', 'source2', 'value_unit_id', 'measure',
];

const DEFAULT_MAX_SERIES = 40;
/** More people must not mean more of TradingView than one busy person: new series a minute for the whole box, open series per account. */
const DEFAULT_OPEN_PER_MINUTE = 12;
const DEFAULT_MAX_PER_ACCOUNT = 15;
/** The box's own needs (tests, the alerts): no account, no cap. */
export const TV_BOX = 'box';
const LOAD_TIMEOUT_MS = 25_000;
const PAGE_TIMEOUT_MS = 25_000;
const MAX_COUNT = 5000;
/** A cache that ends more bars ago than this is not extended: the series is loaded afresh. */
const MAX_GAP_BARS = 2000;
const SAVE_EVERY_MS = 5 * 60_000;
const IDLE_CLOSE_MS = 10 * 60_000;
const MEMORY_MS = 30 * 60_000;
const QUOTE_GRACE_MS = 2 * 60_000;

const keyOf = (symbol: string, resolution: string, session: TvSessionType): string => `${symbol}|${resolution}|${session}`;
const fileOf = (key: string): string => `${key.replace(/[^A-Za-z0-9_.!-]/g, '_')}.json`;

export class TvFeed {
  private url: string | null;
  private cacheDir: string | null;
  private log: (line: string) => void;
  private factory: TvSocketFactory;
  private now: () => number;
  private random: () => number;
  private maxSeries: number;
  private lingerMs: number;

  private socket: TvSocket | null = null;
  private state: 'idle' | 'connecting' | 'open' | 'waiting' = 'idle';
  private ready = false;
  private attempt = 0;
  private refused = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private janitor: ReturnType<typeof setInterval> | null = null;
  private lastConnectAt = 0;
  private openedAt = 0;
  private idleSince = 0;
  private stopped = false;

  private series = new Map<string, SeriesState>();
  /** The account each page's stream belongs to (`retain`'s owner to its account). */
  private refAccount = new Map<string, string>();
  private bucket: Bucket;
  private maxPerAccount: number;
  private byCs = new Map<string, SeriesState>();
  private csCounter = 0;

  private qs: string | null = null;
  private quoteOwners = new Map<string, Set<string>>();
  private quoteSubscribed = new Set<string>();
  private quoteDropAt = new Map<string, number>();
  private quotes = new Map<string, Record<string, any>>();
  private resolved = new Map<string, Record<string, any>>();

  private barListeners = new Set<(series: TvSeries, bars: TvBar[]) => void>();
  private quoteListeners = new Set<(symbol: string, quote: Record<string, any>, changed: Record<string, any>) => void>();

  /** Counters for the health page and the report: how often the service knocked on TradingView's door. */
  stats = { connects: 0, greeted: 0, seriesOpened: 0, seriesClosed: 0, pages: 0, lastError: null as string | null, lastMessageAt: null as number | null, nextAttemptAt: null as number | null };

  constructor(options: TvFeedOptions) {
    const url = options.url === undefined ? TV_FEED_URL : options.url;
    this.url = url && url !== 'off' ? url : null;
    this.cacheDir = options.cacheDir;
    this.log = options.log;
    this.factory = options.socketFactory ?? nodeSocket;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.maxSeries = options.maxSeries ?? DEFAULT_MAX_SERIES;
    this.lingerMs = options.lingerMs ?? 10 * 60_000;
    const perMinute = options.openPerMinute ?? DEFAULT_OPEN_PER_MINUTE;
    this.bucket = new Bucket(perMinute, options.openBurst ?? perMinute, this.now);
    this.maxPerAccount = options.maxPerAccount ?? DEFAULT_MAX_PER_ACCOUNT;
    if (this.cacheDir) {
      try {
        mkdirSync(this.cacheDir, { recursive: true });
      } catch (err) {
        this.log(`tv: no cache directory (${err instanceof Error ? err.message : String(err)}): bars are kept in memory only`);
        this.cacheDir = null;
      }
    }
    if (this.url) {
      this.janitor = setInterval(() => this.tidy(), 30_000);
      this.janitor.unref?.();
    }
  }

  enabled(): boolean {
    return this.url !== null;
  }

  connected(): boolean {
    return this.ready;
  }

  onBars(listener: (series: TvSeries, bars: TvBar[]) => void): () => void {
    this.barListeners.add(listener);
    return () => this.barListeners.delete(listener);
  }

  onQuote(listener: (symbol: string, quote: Record<string, any>, changed: Record<string, any>) => void): () => void {
    this.quoteListeners.add(listener);
    return () => this.quoteListeners.delete(listener);
  }

  status() {
    const open = [...this.series.values()].filter((s) => s.open);
    return {
      enabled: this.enabled(),
      state: this.state,
      connected: this.ready,
      ...this.stats,
      openSeries: open.length,
      maxSeries: this.maxSeries,
      maxPerAccount: this.maxPerAccount,
      // New series go through a limit a minute: how many are waiting their turn, and how many ever had to.
      opening: { waiting: this.bucket.waiting(), ...this.bucket.stats },
      series: open.map((s) => ({ symbol: s.symbol, resolution: s.resolution, session: s.session, bars: s.bars.length, watchers: s.refs.size, complete: s.complete, lastUsed: s.lastUsed })),
      cached: this.series.size,
      quotes: [...this.quoteSubscribed],
    };
  }

  // -------------------------------------------------------------------------
  // Series
  // -------------------------------------------------------------------------

  /** A series' symbol facts as known (from this run or from the disk). */
  info(symbol: string): TvSymbolInfo | null {
    const resolved = this.resolved.get(symbol) ?? null;
    const quote = this.quotes.get(symbol) ?? null;
    if (!resolved && !quote) return null;
    return symbolInfoOf(symbol, resolved, quote);
  }

  peek(symbol: string, resolution: string, session: TvSessionType): TvSeries | null {
    return this.series.get(keyOf(symbol, resolution, session)) ?? this.fromDisk(symbol, resolution, session);
  }

  /**
   * The series with its bars loaded and following the market. `count` is how many bars a series that is not kept
   * yet starts with. Resolves with what the disk holds (not `live`) when TradingView does not answer in time, and
   * rejects when there is nothing at all.
   */
  ensure(symbol: string, resolution: string, session: TvSessionType, count: number, who: string = TV_BOX): Promise<TvSeries> {
    const now = this.now();
    const s = this.series.get(keyOf(symbol, resolution, session)) ?? this.fromDisk(symbol, resolution, session) ?? this.create(symbol, resolution, session);
    s.lastUsed = now;
    if (s.error && now - s.errorAt < 60_000) return Promise.reject(s.error);
    if (!this.enabled() || this.stopped) {
      if (s.bars.length > 0) return Promise.resolve(s);
      return Promise.reject(new TvError(503, 'unavailable', "TradingView's feed is switched off on this service."));
    }
    if (!this.admit(s, who)) return Promise.reject(this.capError());
    s.users.set(who, now);
    if (s.open && s.loaded) return Promise.resolve(s);
    s.wantCount = Math.max(s.wantCount, Math.min(MAX_COUNT, Math.max(10, Math.round(count))));
    // The feed is known to be away (waiting for its next attempt): answer at once with what there is. The series
    // stays wanted for a while, so the reconnect opens it.
    if (!this.ready && this.state === 'waiting' && this.attempt > 0) {
      if (s.bars.length > 0) return Promise.resolve(s);
      return Promise.reject(new TvError(503, 'unavailable', "TradingView's feed is not reachable."));
    }
    // A series that has to wait its turn to be opened is given that much longer to answer.
    const turn = s.open ? 0 : Math.min(90_000, this.bucket.waitEstimate());
    const promise = new Promise<SeriesState>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          s.waiters = s.waiters.filter((w) => w !== waiter);
          // What the disk holds is better than nothing: the page shows it and follows on when the feed is back.
          if (s.bars.length > 0) resolve(s);
          else reject(new TvError(504, 'timeout', "TradingView's feed did not answer."));
        }, LOAD_TIMEOUT_MS + turn),
      };
      s.waiters.push(waiter);
    });
    if (this.ready) {
      if (!s.open) this.requestOpen(s, who);
    } else this.kick();
    return promise;
  }

  /** The series an account has open on the socket, or waiting to be opened. */
  accountOpen(who: string): number {
    let n = 0;
    for (const s of this.series.values()) if ((s.open || s.cancelQueue !== null) && s.users.has(who)) n++;
    return n;
  }

  private capError(): TvError {
    return new TvError(429, 'limit', `This code has ${this.maxPerAccount} of TradingView's series open, the most one account may have at once. Close a chart that shows one, or wait a few minutes.`);
  }

  /** Whether one of `who`'s pages shows the series, or something is waiting for its bars. */
  private heldBy(s: SeriesState, who: string): boolean {
    if (s.waiters.length > 0 || s.paging !== null) return true;
    for (const owner of s.refs) if ((this.refAccount.get(owner) ?? TV_BOX) === who) return true;
    return false;
  }

  /**
   * Room for one more series of `who`: under its cap, or after letting go of the one it used longest ago that none
   * of its pages shows any more (which closes, unless another account uses it too).
   */
  private admit(s: SeriesState, who: string): boolean {
    if (who === TV_BOX) return true;
    if (s.users.has(who) && (s.open || s.cancelQueue !== null)) return true;
    while (this.accountOpen(who) >= this.maxPerAccount) {
      const idle = [...this.series.values()]
        .filter((x) => x !== s && (x.open || x.cancelQueue !== null) && x.users.has(who) && !this.heldBy(x, who))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!idle) return false;
      idle.users.delete(who);
      if (idle.users.size === 0 && idle.refs.size === 0) {
        if (idle.cancelQueue) {
          idle.cancelQueue();
          idle.cancelQueue = null;
        }
        this.closeSeries(idle, 'its account is at its cap');
      }
    }
    return true;
  }

  /** Opens a series in its turn: at most so many new ones a minute for the whole box, the accounts served one after the other. */
  private requestOpen(s: SeriesState, who: string): void {
    if (s.open || s.cancelQueue !== null) return;
    let ran = false;
    const cancel = this.bucket.schedule(who, () => {
      ran = true;
      s.cancelQueue = null;
      if (!this.ready || s.open || !this.wanted(s) || (s.error && this.now() - s.errorAt < 60_000)) return;
      this.openSeries(s);
    });
    if (!ran) {
      s.cancelQueue = cancel;
      this.log(`tv: series ${s.symbol} ${s.resolution} waits its turn (${this.bucket.waiting()} waiting)`);
    }
  }

  /** Asks for `count` bars older than the series holds. Resolves when they are in (or there are none). */
  more(series: TvSeries, count: number): Promise<void> {
    const s = series as SeriesState;
    const run = async (): Promise<void> => {
      if (s.complete) return;
      if (!s.open || !s.loaded) await this.ensure(s.symbol, s.resolution, s.session, s.wantCount || 300);
      if (s.complete || !s.open || !s.loaded || !s.cs) {
        if (!s.open || !s.loaded) throw new TvError(503, 'unavailable', "TradingView's feed is not connected.");
        return;
      }
      // The socket's series may hold fewer bars than the disk: what lies between is asked for again with the page.
      const overlap = s.sessionOldest === null ? 0 : s.bars.findIndex((b) => b[0] >= (s.sessionOldest as number));
      const n = Math.min(MAX_COUNT * 2, Math.max(0, overlap) + Math.max(10, Math.round(count)));
      await new Promise<void>((resolve, reject) => {
        s.paging = {
          resolve,
          reject,
          timer: setTimeout(() => {
            s.paging = null;
            reject(new TvError(504, 'timeout', "TradingView's feed did not answer."));
          }, PAGE_TIMEOUT_MS),
        };
        this.stats.pages++;
        this.log(`tv: more ${s.symbol} ${s.resolution} +${n} bars (page ${this.stats.pages} since start)`);
        this.send('request_more_data', [s.cs, 'sds_1', n]);
      });
    };
    const next = s.pageChain.then(run, run);
    s.pageChain = next.catch(() => {});
    return next;
  }

  /**
   * The series `owner` (a page's stream) shows from now on: they stay open while it does. `who` is the account the
   * page belongs to; what would take it over its cap is left out. Returns how many were left out.
   */
  retain(owner: string, list: Array<{ symbol: string; resolution: string; session: TvSessionType }>, who: string = TV_BOX): number {
    const keys = new Set(list.map((x) => keyOf(x.symbol, x.resolution, x.session)));
    const now = this.now();
    if (list.length > 0) this.refAccount.set(owner, who);
    else this.refAccount.delete(owner);
    for (const s of this.series.values()) {
      if (s.refs.has(owner) && !keys.has(s.key)) {
        s.refs.delete(owner);
        s.lastUsed = now;
      }
    }
    let dropped = 0;
    for (const x of list) {
      const s = this.series.get(keyOf(x.symbol, x.resolution, x.session)) ?? this.fromDisk(x.symbol, x.resolution, x.session) ?? this.create(x.symbol, x.resolution, x.session);
      if (this.enabled() && !this.admit(s, who)) {
        s.refs.delete(owner);
        dropped++;
        continue;
      }
      s.refs.add(owner);
      s.lastUsed = now;
      if (this.enabled()) s.users.set(who, now);
      if (!s.open && this.enabled() && !(s.error && now - s.errorAt < 60_000)) {
        if (this.ready) this.requestOpen(s, who);
        else this.kick();
      }
    }
    return dropped;
  }

  private create(symbol: string, resolution: string, session: TvSessionType): SeriesState {
    const key = keyOf(symbol, resolution, session);
    const s: SeriesState = {
      key, symbol, resolution, session,
      bars: [], info: null, complete: null, closeTime: null, live: false, lastUsed: this.now(),
      cs: null, open: false, loaded: false, sessionOldest: null, wantCount: 300, waiters: [], paging: null, pageChain: Promise.resolve(),
      refs: new Set(), users: new Map(), cancelQueue: null, error: null, errorAt: 0, dirty: false, savedAt: 0, checkCache: false, loadTimer: null,
    };
    this.series.set(key, s);
    return s;
  }

  private fromDisk(symbol: string, resolution: string, session: TvSessionType): SeriesState | null {
    if (!this.cacheDir) return null;
    const key = keyOf(symbol, resolution, session);
    let data: any;
    try {
      data = JSON.parse(readFileSync(join(this.cacheDir, fileOf(key)), 'utf8'));
    } catch {
      return null;
    }
    if (!data || data.v !== 1 || data.symbol !== symbol || !Array.isArray(data.bars)) return null;
    const s = this.create(symbol, resolution, session);
    s.bars = (data.bars as unknown[]).map(barOfPoint).filter((b): b is TvBar => b !== null);
    s.complete = data.complete === 'end' || data.complete === 'limit' ? data.complete : null;
    s.info = data.info ?? null;
    if (data.resolved && !this.resolved.has(symbol)) this.resolved.set(symbol, data.resolved);
    s.savedAt = this.now();
    return s;
  }

  private save(s: SeriesState): void {
    s.dirty = false;
    s.savedAt = this.now();
    if (!this.cacheDir || s.bars.length === 0) return;
    const file = join(this.cacheDir, fileOf(s.key));
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, symbol: s.symbol, resolution: s.resolution, session: s.session, complete: s.complete, info: s.info, resolved: this.resolved.get(s.symbol) ?? null, bars: s.bars }));
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      this.log(`tv: could not write ${fileOf(s.key)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Writes what changed to the disk (at shutdown). */
  flush(): void {
    for (const s of this.series.values()) if (s.dirty) this.save(s);
  }

  private openCount(): number {
    let n = 0;
    for (const s of this.series.values()) if (s.open) n++;
    return n;
  }

  private wanted(s: SeriesState): boolean {
    return s.refs.size > 0 || s.waiters.length > 0 || s.paging !== null || this.now() - s.lastUsed < this.lingerMs;
  }

  private openSeries(s: SeriesState): void {
    if (!this.ready || s.open) return;
    // The cap: the series nobody shows that was used longest ago goes first, then the oldest of all.
    while (this.openCount() >= this.maxSeries) {
      const open = [...this.series.values()].filter((x) => x.open && x !== s);
      const idle = open.filter((x) => x.refs.size === 0 && x.waiters.length === 0);
      const victim = (idle.length > 0 ? idle : open).sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!victim) break;
      this.closeSeries(victim, 'least recently used');
    }
    const now = this.now();
    let count = s.wantCount;
    s.checkCache = false;
    if (s.bars.length > 0) {
      const last = s.bars[s.bars.length - 1][0];
      const gap = Math.ceil((now / 1000 - last) / resolutionSeconds(s.resolution)) + 6;
      if (gap <= MAX_GAP_BARS) {
        count = Math.max(10, gap);
        s.checkCache = true;
      } else {
        // Too far behind to bridge: start over.
        s.bars = [];
        s.complete = null;
      }
    }
    s.cs = `cs_${(++this.csCounter).toString(36)}${Math.floor(this.random() * 1e6).toString(36)}`;
    s.open = true;
    s.loaded = false;
    s.live = false;
    s.sessionOldest = null;
    this.byCs.set(s.cs, s);
    this.stats.seriesOpened++;
    this.log(`tv: series open ${s.symbol} ${s.resolution}${s.session === 'extended' ? ' ext' : ''} (${count} bars${s.checkCache ? `, ${s.bars.length} on disk` : ''}) · ${this.openCount()} open · ${this.stats.seriesOpened} opened since start`);
    this.send('chart_create_session', [s.cs, '']);
    this.send('resolve_symbol', [s.cs, 'sds_sym_1', `=${JSON.stringify({ symbol: s.symbol, adjustment: 'splits', session: s.session })}`]);
    this.send('create_series', [s.cs, 'sds_1', 's1', 'sds_sym_1', s.resolution, count, '']);
    if (s.loadTimer) clearTimeout(s.loadTimer);
    s.loadTimer = setTimeout(() => {
      s.loadTimer = null;
      if (s.open && !s.loaded) {
        this.log(`tv: series ${s.symbol} ${s.resolution} did not load in ${LOAD_TIMEOUT_MS / 1000} s`);
        this.closeSeries(s, 'no answer');
      }
    }, LOAD_TIMEOUT_MS);
  }

  private closeSeries(s: SeriesState, why: string): void {
    if (!s.open) return;
    if (s.cs) {
      this.byCs.delete(s.cs);
      if (this.ready) {
        this.send('remove_series', [s.cs, 'sds_1']);
        this.send('chart_delete_session', [s.cs]);
      }
    }
    this.markClosed(s);
    this.stats.seriesClosed++;
    this.log(`tv: series close ${s.symbol} ${s.resolution}${s.session === 'extended' ? ' ext' : ''} (${why}) · ${this.openCount()} open`);
    if (s.dirty) this.save(s);
  }

  private markClosed(s: SeriesState): void {
    s.open = false;
    s.users.clear();
    s.loaded = false;
    s.live = false;
    s.cs = null;
    s.sessionOldest = null;
    if (s.loadTimer) {
      clearTimeout(s.loadTimer);
      s.loadTimer = null;
    }
    if (s.paging) {
      clearTimeout(s.paging.timer);
      const { reject } = s.paging;
      s.paging = null;
      reject(new TvError(503, 'unavailable', "TradingView's feed closed the series."));
    }
  }

  private fail(s: SeriesState, err: TvError): void {
    s.error = err;
    s.errorAt = this.now();
    const waiters = s.waiters;
    s.waiters = [];
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.closeSeries(s, err.code);
  }

  // -------------------------------------------------------------------------
  // Quotes
  // -------------------------------------------------------------------------

  /** The symbols `owner` (a page's stream, the alerts) needs last prices of; [] releases them. */
  setQuotes(owner: string, symbols: string[]): void {
    const next = new Set(symbols.filter(Boolean));
    if (next.size === 0) this.quoteOwners.delete(owner);
    else this.quoteOwners.set(owner, next);
    this.syncQuotes();
  }

  quote(symbol: string): Record<string, any> | null {
    return this.quotes.get(symbol) ?? null;
  }

  /** Whether `symbol`'s price is being followed right now. */
  quoteLive(symbol: string): boolean {
    return this.ready && this.quoteSubscribed.has(symbol) && this.quotes.get(symbol)?.__status === 'ok';
  }

  private quoteWanted(): Set<string> {
    const all = new Set<string>();
    for (const set of this.quoteOwners.values()) for (const s of set) all.add(s);
    return all;
  }

  private syncQuotes(): void {
    const wanted = this.quoteWanted();
    const now = this.now();
    for (const symbol of wanted) this.quoteDropAt.delete(symbol);
    // A symbol nobody needs any more is dropped two minutes later: a page that reloads asks for it again at once.
    for (const symbol of this.quoteSubscribed) if (!wanted.has(symbol) && !this.quoteDropAt.has(symbol)) this.quoteDropAt.set(symbol, now + QUOTE_GRACE_MS);
    if (!this.ready) {
      if (wanted.size > 0) this.kick();
      return;
    }
    const add = [...wanted].filter((s) => !this.quoteSubscribed.has(s));
    if (add.length === 0) return;
    this.ensureQuoteSession();
    for (const s of add) this.quoteSubscribed.add(s);
    this.send('quote_add_symbols', [this.qs, ...add]);
    this.log(`tv: quotes +${add.length} (${add.join(' ')}) · ${this.quoteSubscribed.size} followed`);
  }

  private ensureQuoteSession(): void {
    if (this.qs) return;
    this.qs = `qs_${Math.floor(this.random() * 1e9).toString(36)}`;
    this.send('quote_create_session', [this.qs]);
    this.send('quote_set_fields', [this.qs, ...QUOTE_FIELDS]);
  }

  // -------------------------------------------------------------------------
  // The socket
  // -------------------------------------------------------------------------

  private anythingWanted(): boolean {
    if (this.quoteWanted().size > 0) return true;
    for (const s of this.series.values()) if (this.wanted(s)) return true;
    return false;
  }

  /** Something needs the feed: connect unless a connection is up, on its way, or waiting its turn. */
  private kick(): void {
    if (!this.url || this.stopped || this.state !== 'idle') return;
    // Never twice within five seconds, whatever asks.
    const since = this.now() - this.lastConnectAt;
    if (since < 5000) {
      this.state = 'waiting';
      this.stats.nextAttemptAt = this.now() + (5000 - since);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.state = 'idle';
        this.stats.nextAttemptAt = null;
        if (this.anythingWanted()) this.connect();
      }, 5000 - since);
      return;
    }
    this.connect();
  }

  private connect(): void {
    if (!this.url || this.stopped) return;
    this.state = 'connecting';
    this.ready = false;
    this.lastConnectAt = this.now();
    this.stats.connects++;
    const n = this.stats.connects;
    this.log(`tv: connecting (#${n})`);
    let socket: TvSocket;
    try {
      socket = this.factory(this.url);
    } catch (err) {
      this.stats.lastError = err instanceof Error ? err.message : String(err);
      this.log(`tv: connect #${n} failed: ${this.stats.lastError}`);
      this.afterClose(false);
      return;
    }
    this.socket = socket;
    socket.onopen = () => {};
    socket.onmessage = (ev) => {
      if (this.socket === socket) this.onData(String(ev.data));
    };
    socket.onerror = (ev) => {
      const message = (ev as { message?: string })?.message;
      if (message) this.stats.lastError = message;
    };
    socket.onclose = (ev) => {
      if (this.socket !== socket) return;
      this.socket = null;
      const lived = this.openedAt ? Math.round((this.now() - this.openedAt) / 1000) : 0;
      const wasReady = this.ready;
      this.log(`tv: disconnected (#${n}, code ${ev?.code ?? '?'}${ev?.reason ? ` ${ev.reason}` : ''}${wasReady ? `, up ${lived} s` : ', before the greeting'})`);
      this.afterClose(wasReady && lived >= 120);
    };
    if (this.helloTimer) clearTimeout(this.helloTimer);
    this.helloTimer = setTimeout(() => {
      this.helloTimer = null;
      if (this.socket === socket && !this.ready) {
        this.log(`tv: no greeting within 15 s (#${n})`);
        try {
          socket.close();
        } catch {
          /* closed already */
        }
        // A socket that never opened may not report its close.
        if (this.socket === socket) {
          this.socket = null;
          this.afterClose(false);
        }
      }
    }, 15_000);
  }

  private afterClose(wasStable: boolean): void {
    if (this.helloTimer) {
      clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    this.ready = false;
    this.openedAt = 0;
    this.qs = null;
    this.quoteSubscribed.clear();
    for (const q of this.quotes.values()) q.__status = 'stale';
    this.byCs.clear();
    for (const s of this.series.values()) {
      if (s.cancelQueue) {
        s.cancelQueue();
        s.cancelQueue = null;
      }
      if (s.open) this.markClosed(s);
    }
    if (wasStable) {
      this.attempt = 0;
      this.refused = false;
    }
    if (this.stopped || !this.anythingWanted()) {
      this.state = 'idle';
      this.stats.nextAttemptAt = null;
      return;
    }
    const wait = backoffMs(this.attempt, this.random(), this.refused);
    this.attempt++;
    this.state = 'waiting';
    this.stats.nextAttemptAt = this.now() + wait;
    this.log(`tv: next attempt in ${Math.round(wait / 1000)} s`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.state = 'idle';
      this.stats.nextAttemptAt = null;
      if (this.anythingWanted()) this.connect();
    }, wait);
  }

  private send(method: string, params: unknown[]): void {
    if (!this.socket) return;
    try {
      this.socket.send(encodeMessage(method, params));
    } catch (err) {
      this.stats.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private onData(data: string): void {
    this.stats.lastMessageAt = this.now();
    for (const payload of decodeFrames(data)) {
      if (isHeartbeat(payload)) {
        try {
          this.socket?.send(encodeFrame(payload));
        } catch {
          /* the close follows */
        }
        continue;
      }
      let msg: any;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== 'object') continue;
      if (typeof msg.m !== 'string') {
        if (msg.session_id && !this.ready) this.onHello(msg);
        continue;
      }
      try {
        this.onMessage(msg.m, Array.isArray(msg.p) ? msg.p : []);
      } catch (err) {
        this.log(`tv: ${msg.m} could not be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private onHello(msg: any): void {
    if (this.helloTimer) {
      clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    this.ready = true;
    this.state = 'open';
    this.openedAt = this.now();
    this.idleSince = 0;
    this.stats.greeted++;
    this.stats.nextAttemptAt = null;
    this.log(`tv: connected (#${this.stats.connects}, ${String(msg.session_id).replace(/^[\d.]+_/, '')}, ${msg.release ?? ''})`);
    this.send('set_auth_token', ['unauthorized_user_token']);
    this.send('set_locale', ['en', 'US']);
    this.syncQuotes();
    // What was open comes back through the same limit as anything new: a reconnect is no reason to ask for more at once.
    for (const s of this.series.values()) {
      if (s.open || !this.wanted(s) || (s.error && this.now() - s.errorAt < 60_000)) continue;
      // Whose it is: who asked for it before the socket was up, else the accounts of the pages that show it.
      if (s.users.size === 0) {
        for (const owner of s.refs) s.users.set(this.refAccount.get(owner) ?? TV_BOX, this.now());
        if (s.users.size === 0) s.users.set(TV_BOX, this.now());
      }
      this.requestOpen(s, [...s.users.keys()][0]);
    }
  }

  private onMessage(m: string, p: any[]): void {
    switch (m) {
      case 'symbol_resolved': {
        const s = this.byCs.get(p[0]);
        if (!s || !p[2]) return;
        const r = { ...p[2] };
        // The holiday list is long and of no use here.
        delete r.session_holidays;
        delete r.figi;
        this.resolved.set(s.symbol, r);
        s.info = symbolInfoOf(s.symbol, r, this.quotes.get(s.symbol) ?? null);
        return;
      }
      case 'timescale_update':
      case 'du': {
        const s = this.byCs.get(p[0]);
        const body = p[1]?.sds_1;
        if (!s || !body) return;
        const bars = (Array.isArray(body.s) ? body.s : []).map((pt: any) => barOfPoint(pt?.v)).filter((b: TvBar | null): b is TvBar => b !== null);
        const close = body.lbs?.bar_close_time;
        if (typeof close === 'number') s.closeTime = close;
        if (bars.length === 0) return;
        if (m === 'timescale_update' && s.checkCache) {
          s.checkCache = false;
          this.checkAgainstCache(s, bars);
        }
        s.bars = mergeBars(s.bars, bars);
        if (s.sessionOldest === null || bars[0][0] < s.sessionOldest) s.sessionOldest = bars[0][0];
        s.dirty = true;
        if (m === 'du' && s.loaded) for (const l of this.barListeners) l(s, bars);
        return;
      }
      case 'series_completed': {
        const s = this.byCs.get(p[0]);
        if (!s) return;
        const mode = typeof p[2] === 'string' ? p[2] : undefined;
        const done = p[4]?.data_completed;
        if (done === 'end' || done === 'limit') s.complete = done;
        if (s.info && mode) {
          s.info.updateMode = mode;
          s.info.delay = delaySeconds(mode, this.resolved.get(s.symbol)?.delay);
        }
        if (s.paging) {
          clearTimeout(s.paging.timer);
          const { resolve } = s.paging;
          s.paging = null;
          this.save(s);
          resolve();
          return;
        }
        if (!s.loaded) {
          // A cache that was dropped as wrong left fewer bars than a fresh series starts with: ask for the rest.
          if (s.bars.length < Math.min(s.wantCount, 300) && !s.complete && s.cs) {
            const missing = s.wantCount - s.bars.length;
            s.wantCount = s.bars.length;
            this.send('request_more_data', [s.cs, 'sds_1', missing]);
            return;
          }
          s.loaded = true;
          s.live = true;
          s.error = null;
          if (s.loadTimer) {
            clearTimeout(s.loadTimer);
            s.loadTimer = null;
          }
          this.save(s);
          const waiters = s.waiters;
          s.waiters = [];
          for (const w of waiters) {
            clearTimeout(w.timer);
            w.resolve(s);
          }
          // The pages that follow this series get the bars a reconnect brought.
          for (const l of this.barListeners) l(s, s.bars.slice(-2));
        }
        return;
      }
      case 'symbol_error': {
        const s = this.byCs.get(p[0]);
        if (s) this.fail(s, new TvError(404, 'invalid_symbol', `TradingView does not know ${s.symbol}${p[2] ? ` (${String(p[2])})` : ''}.`));
        return;
      }
      case 'series_error': {
        const s = this.byCs.get(p[0]);
        if (s) this.fail(s, new TvError(400, 'no_data', `TradingView has no ${s.resolution} bars of ${s.symbol}${p[3] ? ` (${String(p[3])})` : ''}.`));
        return;
      }
      case 'qsd': {
        const d = p[1];
        if (!d || typeof d.n !== 'string') return;
        const symbol = d.n;
        const prev = this.quotes.get(symbol) ?? {};
        const changed: Record<string, any> = { ...(d.v ?? {}) };
        delete changed.session_holidays;
        const next: Record<string, any> = { ...prev, ...changed, __status: d.s === 'ok' ? 'ok' : 'error', __at: this.now() };
        if (d.s !== 'ok') next.__error = d.errmsg ?? 'error';
        this.quotes.set(symbol, next);
        for (const l of this.quoteListeners) l(symbol, next, changed);
        return;
      }
      case 'critical_error':
      case 'protocol_error': {
        this.refused = true;
        this.stats.lastError = `${m}: ${JSON.stringify(p).slice(0, 200)}`;
        this.log(`tv: ${this.stats.lastError}`);
        return;
      }
      default:
        return;
    }
  }

  /**
   * The first bars of a series opened over a cache overlap it. A bar that had closed and reads differently now
   * means the history was rewritten (a split, a correction): the cache goes and the series starts over.
   */
  private checkAgainstCache(s: SeriesState, bars: TvBar[]): void {
    if (s.bars.length === 0) return;
    const cachedLast = s.bars[s.bars.length - 1][0];
    if (bars[0][0] > cachedLast) {
      // The new bars do not reach back to the cache: a hole. Keep the new ones only.
      this.log(`tv: ${s.symbol} ${s.resolution}: the bars on disk end before the new ones begin, starting over`);
      s.bars = [];
      s.complete = null;
      return;
    }
    const byTime = new Map<number, TvBar>();
    for (const b of s.bars.slice(-bars.length - 2)) byTime.set(b[0], b);
    for (const b of bars) {
      if (b[0] >= cachedLast) break;
      const old = byTime.get(b[0]);
      if (!old) continue;
      const differs = [1, 2, 3, 4].some((i) => Math.abs(old[i] - b[i]) > 1e-9 * Math.max(1, Math.abs(old[i])));
      if (differs) {
        this.log(`tv: ${s.symbol} ${s.resolution}: a closed bar changed (${old[4]} → ${b[4]}), dropping the bars on disk`);
        s.bars = [];
        s.complete = null;
        return;
      }
    }
  }

  /** Every 30 s: close what nobody shows, write what changed, drop what nobody used, and hang up when idle. */
  private tidy(): void {
    const now = this.now();
    for (const s of [...this.series.values()]) {
      if (s.open && !this.wanted(s)) this.closeSeries(s, 'unused');
      else if (s.dirty && now - s.savedAt > SAVE_EVERY_MS) this.save(s);
      if (!s.open && s.refs.size === 0 && s.waiters.length === 0 && now - s.lastUsed > MEMORY_MS) {
        if (s.cancelQueue) s.cancelQueue();
        this.series.delete(s.key);
      }
    }
    if (this.ready && this.qs) {
      const drop = [...this.quoteDropAt].filter(([symbol, at]) => at <= now && this.quoteSubscribed.has(symbol)).map(([symbol]) => symbol);
      for (const [symbol, at] of [...this.quoteDropAt]) if (at <= now) this.quoteDropAt.delete(symbol);
      if (drop.length > 0) {
        for (const symbol of drop) this.quoteSubscribed.delete(symbol);
        this.send('quote_remove_symbols', [this.qs, ...drop]);
        this.log(`tv: quotes -${drop.length} · ${this.quoteSubscribed.size} followed`);
      }
    }
    if (this.ready) {
      const busy = this.openCount() > 0 || this.quoteSubscribed.size > 0 || this.anythingWanted();
      if (busy) this.idleSince = 0;
      else if (!this.idleSince) this.idleSince = now;
      else if (now - this.idleSince > IDLE_CLOSE_MS) {
        this.log('tv: nothing to follow for 10 minutes, hanging up');
        this.hangUp();
      }
    }
  }

  private hangUp(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        /* closed already */
      }
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const wanted = this.stopped ? false : this.anythingWanted();
    this.afterCloseQuiet();
    if (wanted) this.kick();
  }

  private afterCloseQuiet(): void {
    if (this.helloTimer) {
      clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    this.ready = false;
    this.openedAt = 0;
    this.qs = null;
    this.quoteSubscribed.clear();
    this.byCs.clear();
    for (const s of this.series.values()) if (s.open) this.markClosed(s);
    this.state = 'idle';
    this.stats.nextAttemptAt = null;
  }

  /** Shutdown: write the bars, close the socket, connect no more. */
  close(): void {
    this.stopped = true;
    this.bucket.close();
    if (this.janitor) clearInterval(this.janitor);
    this.flush();
    for (const s of this.series.values()) {
      for (const w of s.waiters) clearTimeout(w.timer);
      s.waiters = [];
      if (s.loadTimer) clearTimeout(s.loadTimer);
    }
    this.hangUp();
  }
}
