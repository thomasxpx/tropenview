/**
 * The REST API the app calls, and the event stream it listens to.
 *
 *   GET    /api/health                  what runs (in full on the LAN only)
 *   POST   /api/account/create          a new account: draws a free six digit code and answers with it, once
 *   POST   /api/account/enter           { code } → whether the code is known, and what its account holds
 *   GET    /api/account                 the account of the code sent along
 *   GET    /api/sync?since=<rev>        the setup's keys changed after that revision (src/shared/sync.ts)
 *   POST   /api/sync                    { client, changes } → of two versions of a key the newer stays
 *   GET    /api/alerts                  { alerts, log, config } of the account
 *   POST   /api/alerts                  create
 *   PUT    /api/alerts/:id              edit (a stopped alert starts again)
 *   DELETE /api/alerts/:id              delete
 *   POST   /api/alerts/:id/restart      watch a triggered / stopped / expired alert again
 *   POST   /api/alerts/:id/stop         stop watching
 *   DELETE /api/log                     clear the account's log
 *   POST   /api/telegram/check          { chatId } → what Telegram says of one of the account's own chats
 *   POST   /api/telegram/verify         { chatId } → the bot sends a six digit check to that chat
 *   POST   /api/telegram/confirm        { chatId, check } → the chat is the account's from now on
 *   DELETE /api/telegram/chats/:id      forget one of the account's chats
 *   GET    /api/events                  server-sent events: `hello` with the stream's id, `state` on every change of
 *                                       the account's alerts, `fired` on every trigger, `sync` when another browser
 *                                       changed the setup, `tvbar` / `tvquote` for what the page watches
 *   /api/tv/*, /api/recessions          TradingView's feed and the recession periods (markets.ts)
 *   /api/images, /api/posts, /api/ideas pasted images, X posts and TradingView ideas of the Content tools (content.ts)
 *   /api/oi/*                           open interest for the liquidation heatmap (oi.ts)
 *   /api/admin/*                        the box's own CLI (server/gate/cli.ts): accounts list, owner, remove
 *
 * Who is asking. Every call but the first two carries the person's code (header `x-openview-code`, or `?code=` where
 * a browser cannot set a header: the event stream and images). The code names the account, and everything a call
 * reads or changes is that account's: its alerts, its log, its chats, its images, its setup. A wrong code counts
 * against the invite link it came through (or the LAN address): ten in ten minutes and it waits.
 *
 * Where it comes from. From the internet a request arrives only through the gate (server/gate), which has checked
 * the invite link and says so with a secret only the two processes can derive. Anything else that reaches this port
 * is the LAN, as before: a browser is let in only from the app's own origins, a request that names another host is
 * refused (DNS rebinding), and so is one that some other proxy forwarded here.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { alertSourceOf, isChatId, type AlertLogEntry } from '../../src/shared/alerts.ts';
import { isSpreadId, spreadLegs } from '../../src/shared/spread.ts';
import { SYNC_LIMITS } from '../../src/shared/sync.ts';
import type { Account, Accounts, Outcome } from './accounts.ts';
import type { Content, ContentHooks } from './content.ts';
import type { AlertsCore, Result } from './core.ts';
import type { Feeds } from './feeds.ts';
import { RateLimiter } from './limits.ts';
import type { Markets } from './markets.ts';
import type { OpenInterest } from './oi.ts';
import type { Telegram } from './telegram.ts';

export interface HttpOptions {
  core: AlertsCore;
  telegram: Telegram;
  feeds: Feeds | null;
  accounts: Accounts;
  /** The page origins let in on the LAN; a function when the list follows the box's addresses. */
  origins: string[] | (() => string[]);
  /** The box's default chat: the owner's account alone has it. */
  defaultChatId: string;
  dryRunChats: string[];
  startedAt: number;
  log: (line: string) => void;
  /** What the gate proves itself with (derived from the box's key); null: no gate is believed. */
  gateSecret?: string | null;
  /** What the box's CLI proves itself with, from the box itself only. */
  adminSecret?: string | null;
  /** "https://…": the address the app has on the internet, when it has one (the QR of a code points there). */
  publicUrl?: string | null;
  now?: () => number;
  /** Requests a minute per account; setup pushes a minute; chat questions an hour. */
  limits?: { requestsPerMinute?: number; pushesPerMinute?: number; chatAsksPerHour?: number; streams?: number };
}

/** One page's event stream; `id` is what the page names itself by when it says what it shows (markets.ts). */
interface StreamClient {
  id: string;
  res: ServerResponse;
  /** The account it belongs to; null for a LAN page that only reads the markets. */
  account: string | null;
}

/** Who a request comes from. */
interface Origin {
  /** Through the gate (the internet, behind an invite link) or straight from the LAN. */
  gate: boolean;
  /** "inv:<invite id>" or "lan:<address>": what wrong codes and new accounts are counted against. */
  via: string;
  ownerInvite: boolean;
}

const MAX_BODY = 64 * 1024;
/** Headers a proxy adds. A request that carries one did not come from a browser on the LAN. */
const FORWARDED = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'cf-ray', 'cdn-loop', 'via', 'true-client-ip'];

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

function sameSecret(given: string, wanted: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Loopback, the private ranges, link-local and the carrier-grade range (a private overlay network): the box's own side. */
export function isLocalAddress(raw: string | undefined): boolean {
  if (!raw) return false;
  const a = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (a === '::1') return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
  if (m) {
    const [x, y] = [Number(m[1]), Number(m[2])];
    return x === 127 || x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127);
  }
  const lower = a.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
}

export const isLoopback = (raw: string | undefined): boolean => raw === '::1' || !!raw && (raw.startsWith('127.') || raw.startsWith('::ffff:127.'));

/** The paths a LAN page may read without a code: the markets, which are nobody's. */
const marketPath = (path: string): boolean => path.startsWith('/api/tv/') || path === '/api/recessions' || path.startsWith('/api/oi/');

export class AlertsHttp {
  server: Server;
  private clients = new Map<string, StreamClient>();
  private clientCounter = 0;
  private markets: Markets | null = null;
  private content: Content | null = null;
  private oi: OpenInterest | null = null;
  private options: HttpOptions;
  private botName: string | null = null;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private beat: ReturnType<typeof setInterval>;
  private now: () => number;
  private requests: RateLimiter;
  private pushes: RateLimiter;
  private chatAsks: RateLimiter;
  private maxStreams: number;

  constructor(options: HttpOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.requests = new RateLimiter(options.limits?.requestsPerMinute ?? 900, 60_000, this.now);
    this.pushes = new RateLimiter(options.limits?.pushesPerMinute ?? 120, 60_000, this.now);
    this.chatAsks = new RateLimiter(options.limits?.chatAsksPerHour ?? 30, 3_600_000, this.now);
    this.maxStreams = options.limits?.streams ?? 12;
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        // The path only: a query can carry a code.
        options.log(`http: ${req.method} ${(req.url ?? '').split('?')[0]} failed: ${options.telegram.redact(err instanceof Error ? err.message : String(err))}`);
        if (!res.headersSent) this.json(req, res, 500, { error: 'The alerts service hit an error.' });
        else res.end();
      });
    });
    // A comment line keeps idle streams open through anything that drops silent connections.
    this.beat = setInterval(() => this.clients.forEach((c) => c.res.write(': beat\n\n')), 25_000);
    this.beat.unref();
  }

  /** The markets side (TradingView's feed): its routes are served here, its events go out on the pages' streams. */
  setMarkets(markets: Markets | null): void {
    this.markets = markets;
  }

  /** Open interest for the liquidation heatmap: Hyperliquid's as recorded here, OKX's as fetched here (oi.ts). */
  setOi(oi: OpenInterest | null): void {
    this.oi = oi;
  }

  /** The store of pasted images, posts and ideas: its routes are served here. */
  setContent(content: Content | null): void {
    this.content = content;
  }

  /** One event to one page's stream; false when that stream is gone. */
  sendTo(client: string, event: string, data: unknown): boolean {
    const c = this.clients.get(client);
    if (!c) return false;
    c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  }

  /** The account a stream belongs to ("lan" for a page that only reads the markets); null when the stream is gone. */
  streamOwner(client: string): string | null {
    const c = this.clients.get(client);
    return c ? (c.account ?? 'lan') : null;
  }

  setBotName(name: string | null): void {
    this.botName = name;
  }

  close(): void {
    clearInterval(this.beat);
    if (this.stateTimer !== null) clearTimeout(this.stateTimer);
    this.clients.forEach((c) => c.res.end());
    this.clients.clear();
    this.server.close();
  }

  /** The list or the log changed: tell the open pages (several changes in a row go out as one). */
  broadcastState(): void {
    if (this.stateTimer !== null) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      // Each account's pages get that account's state, worked out once.
      const frames = new Map<string | null, string>();
      for (const c of this.clients.values()) {
        let frame = frames.get(c.account);
        if (frame === undefined) {
          const account = c.account ? this.options.accounts.get(c.account) : null;
          frame = `event: state\ndata: ${JSON.stringify(this.state(account))}\n\n`;
          frames.set(c.account, frame);
        }
        c.res.write(frame);
      }
    }, 50);
  }

  /** A trigger: to the pages of the account whose alert it was. */
  broadcastFired(entry: AlertLogEntry): void {
    const account = entry.account ?? null;
    if (account === null) return;
    this.emitTo(account, 'fired', entry);
  }

  /** One event to every stream of an account, but for one of them. */
  private emitTo(account: string, event: string, data: unknown, except?: string): void {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    this.clients.forEach((c) => {
      if (c.account === account && c.id !== except) c.res.write(frame);
    });
  }

  /** An account was removed: its pages are told with their next request; their streams end now. */
  dropAccount(account: string): void {
    for (const c of [...this.clients.values()]) {
      if (c.account !== account) continue;
      c.res.end();
      this.clients.delete(c.id);
      this.markets?.clientClosed(c.id);
    }
  }

  private config(account: Account | null) {
    const { accounts, defaultChatId, dryRunChats, telegram, publicUrl } = this.options;
    const chats = account ? accounts.chats(account).map((c) => ({ id: c.id, title: c.title })) : [];
    return {
      // The chat a new alert goes to unless the person picks others: the box's own for its owner, else the first of theirs.
      defaultChatId: account?.owner ? defaultChatId : (chats[0]?.id ?? null),
      dryRunChats,
      telegram: { configured: telegram.configured, bot: this.botName },
      chats,
      owner: !!account?.owner,
      publicUrl: publicUrl ?? null,
    };
  }

  private state(account: Account | null) {
    const { core, feeds } = this.options;
    const alerts = account ? core.alertsOf(account.id) : [];
    // The price each watched symbol was last seen at, for the rows; and why a symbol cannot be watched.
    const prices: Record<string, { price: number; time: number }> = {};
    const unavailable: Record<string, string> = {};
    for (const a of alerts) {
      if (a.state.price !== null && a.state.time !== null) prices[a.symbol] = { price: a.state.price, time: a.state.time };
      const why = feeds?.unavailable(a.symbol);
      if (why) unavailable[a.symbol] = why;
    }
    return { alerts, log: account ? core.logOf(account.id) : [], prices, unavailable, config: this.config(account), time: this.now() };
  }

  private accountView(account: Account) {
    const usage = this.options.accounts.usage(account);
    return { owner: account.owner, created: account.created, keys: usage.keys, bytes: usage.bytes, limitBytes: usage.limitBytes, epoch: account.epoch, rev: account.rev, publicUrl: this.options.publicUrl ?? null };
  }

  private origins(): string[] {
    const list = this.options.origins;
    return typeof list === 'function' ? list() : list;
  }

  /**
   * The names this service answers to: the box itself and the hosts of the app's origins. A request for any other
   * host name comes from a page that pointed a name of its own at this box (DNS rebinding) to read the alerts as
   * if they were its own.
   */
  private hostAllowed(req: IncomingMessage): boolean {
    const raw = (req.headers.host ?? '').trim().toLowerCase();
    if (!raw) return true;
    const host = raw.startsWith('[') ? raw.slice(0, raw.indexOf(']') + 1) : raw.split(':')[0];
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return true;
    return this.origins().some((origin) => {
      try {
        return new URL(origin).hostname.toLowerCase() === host;
      } catch {
        return false;
      }
    });
  }

  private cors(req: IncomingMessage): Record<string, string> | null {
    // Through the gate the page and the API are one origin: nothing to allow (the gate itself refuses a foreign Origin).
    if (header(req, 'x-openview-gate') !== undefined) return {};
    const origin = req.headers.origin;
    if (!origin) return {};
    if (!this.origins().includes(origin)) return null;
    return {
      'access-control-allow-origin': origin,
      vary: 'Origin',
      'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'access-control-allow-headers': 'content-type, x-openview-code',
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
    };
  }

  private json(req: IncomingMessage, res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
    const cors = this.cors(req) ?? {};
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors, ...extra });
    res.end(JSON.stringify(body));
  }

  private answer<T>(req: IncomingMessage, res: ServerResponse, result: Result<T>, okStatus = 200): void {
    if (result.ok) this.json(req, res, okStatus, result.value);
    else this.json(req, res, result.status, { error: result.error });
  }

  private refuse(req: IncomingMessage, res: ServerResponse, out: { status: number; error: string; code?: string; retryAfterMs?: number }): void {
    const extra: Record<string, string> = out.retryAfterMs ? { 'retry-after': String(Math.ceil(out.retryAfterMs / 1000)) } : {};
    this.json(req, res, out.status, { error: out.error, ...(out.code ? { code: out.code } : {}), ...(out.retryAfterMs ? { retryAfter: Math.ceil(out.retryAfterMs / 1000) } : {}) }, extra);
  }

  /** As a stranger sees any address of the box that is not for them. */
  private notFound(res: ServerResponse): void {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('Not Found\n');
  }

  private async body(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) throw Object.assign(new Error('The body is too large.'), { status: 413 });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) throw Object.assign(new Error('The body is too large.'), { status: 413 });
      chunks.push(chunk as Buffer);
    }
    if (size === 0) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw Object.assign(new Error('The body is not JSON.'), { status: 400 });
    }
  }

  /** Where a request comes from; null when it is neither the gate nor the LAN. */
  private originOf(req: IncomingMessage): Origin | null {
    const peer = req.socket.remoteAddress;
    const proof = header(req, 'x-openview-gate');
    if (proof !== undefined) {
      const secret = this.options.gateSecret;
      if (!secret || !isLoopback(peer) || !sameSecret(proof, secret)) return null;
      const invite = header(req, 'x-openview-invite') ?? '';
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(invite)) return null;
      return { gate: true, via: `inv:${invite}`, ownerInvite: header(req, 'x-openview-invite-owner') === '1' };
    }
    if (!isLocalAddress(peer) || FORWARDED.some((h) => req.headers[h] !== undefined)) return null;
    return { gate: false, via: `lan:${peer}`, ownerInvite: false };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { core, telegram, feeds, accounts } = this.options;
    const from = this.originOf(req);
    if (!from) return this.notFound(res);
    const cors = this.cors(req);
    if (!from.gate && (cors === null || !this.hostAllowed(req))) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: cors === null ? 'This origin is not allowed to use the alerts service.' : 'The alerts service is not known by this host name.' }));
      return;
    }
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, cors ?? {});
      res.end();
      return;
    }
    const [rawPath, rawQuery = ''] = (req.url ?? '/').split('?');
    const path = rawPath.replace(/\/+$/, '') || '/';
    const query = new URLSearchParams(rawQuery);

    // The box's own CLI, from the box itself.
    if (path.startsWith('/api/admin/')) {
      const proof = header(req, 'x-openview-admin');
      const secret = this.options.adminSecret;
      if (from.gate || !secret || !proof || !isLoopback(req.socket.remoteAddress) || !sameSecret(proof, secret)) return this.notFound(res);
      return this.admin(req, res, method, path);
    }

    if (method === 'GET' && path === '/api/health') {
      // Through the gate: that it runs, and nothing of what it watches for whom.
      if (from.gate) return this.json(req, res, 200, { ok: true, service: 'openview-alerts' });
      this.json(req, res, 200, {
        ok: true,
        service: 'openview-alerts',
        uptime: Math.round((this.now() - this.options.startedAt) / 1000),
        alerts: { total: core.alerts.length, active: core.alerts.filter((a) => a.status === 'active').length, log: core.log.length },
        accounts: accounts.list().length,
        watching: core.activeSymbols(),
        feeds: feeds?.status().filter((f) => f.symbols > 0 || f.connected) ?? [],
        markets: this.markets?.status() ?? null,
        content: this.content?.status() ?? null,
        oi: this.oi?.status() ?? null,
        telegram: { configured: telegram.configured, bot: this.botName, ...telegram.stats, pending: telegram.pending() },
        streams: this.clients.size,
        config: { defaultChatId: this.options.defaultChatId, dryRunChats: this.options.dryRunChats, telegram: { configured: telegram.configured, bot: this.botName }, publicUrl: this.options.publicUrl ?? null },
      });
      return;
    }

    // --- the two calls made before there is a code ---------------------------------------------------------------
    if (method === 'POST' && (path === '/api/account/create' || path === '/api/account/enter')) {
      const gate = this.requests.take(`pre:${from.via}`, 15);
      if (!gate.ok) return this.refuse(req, res, { status: 429, error: 'Too many requests. Wait a moment.', retryAfterMs: gate.retryAfterMs });
      let payload: unknown;
      try {
        payload = await this.body(req);
      } catch (err) {
        return this.json(req, res, (err as { status?: number }).status ?? 400, { error: err instanceof Error ? err.message : 'bad request' });
      }
      if (path === '/api/account/create') {
        const made = accounts.create(from.via, from.ownerInvite);
        if (!made.ok) return this.refuse(req, res, made);
        return this.json(req, res, 201, { code: made.value.code, account: this.accountView(made.value.account) });
      }
      const found = accounts.resolve((payload as { code?: unknown })?.code, from.via);
      if (!found.ok) return this.refuse(req, res, found);
      return this.json(req, res, 200, { ok: true, account: this.accountView(found.value) });
    }

    // --- whose call it is ----------------------------------------------------------------------------------------
    let account: Account | null = null;
    const code = header(req, 'x-openview-code') ?? query.get('code') ?? undefined;
    if (code !== undefined) {
      const found = accounts.resolve(code, from.via);
      if (!found.ok) return this.refuse(req, res, found);
      account = found.value;
    } else if (from.gate || !(marketPath(path) || (method === 'GET' && path === '/api/events'))) {
      // On the LAN the markets (and a stream that carries them) are read without a code, as before.
      return this.refuse(req, res, { status: 401, error: 'Enter your code first.', code: 'code' });
    }
    const who = account ? account.id : 'lan';
    const spent = this.requests.take(account ? account.id : from.via);
    if (!spent.ok) return this.refuse(req, res, { status: 429, error: 'Too many requests in a minute. Wait a moment.', code: 'limit', retryAfterMs: spent.retryAfterMs });

    // An image is sent as it is, not as JSON: the content routes read their own body.
    if (this.content && (path === '/api/images' || path.startsWith('/api/images/') || path === '/api/posts' || path === '/api/ideas')) {
      const mine = account as Account;
      const content = this.content;
      const hooks: ContentHooks = {
        uploadRefusal: (bytes) => accounts.uploadRefusal(mine, bytes),
        uploaded: (id, bytes, isNew) => accounts.addImage(mine, id, bytes, isNew),
        // An image is read by who sent it; the pictures of posts and ideas by everyone; what was kept before accounts by the owner.
        mayRead: (id) => content.isPublic(id) || accounts.ownsImage(mine.id, id) || (mine.owner && !accounts.imageKnown(id)),
        takeLink: () => accounts.takeLink(mine),
      };
      if (!(await content.handle(req, res, method, path, query, cors ?? {}, hooks))) this.json(req, res, 404, { error: 'No such endpoint.' });
      return;
    }
    let payload: unknown = {};
    if (method === 'POST' || method === 'PUT') {
      try {
        payload = await this.body(req, path === '/api/sync' ? SYNC_LIMITS.pushBytes : MAX_BODY);
      } catch (err) {
        this.json(req, res, (err as { status?: number }).status ?? 400, { error: err instanceof Error ? err.message : 'bad request' });
        return;
      }
    }

    if (method === 'GET' && path === '/api/events') {
      let open = 0;
      if (account) for (const c of this.clients.values()) if (c.account === account.id) open++;
      if (account && open >= this.maxStreams) return this.refuse(req, res, { status: 429, error: 'Too many open tabs for this code.', code: 'limit', retryAfterMs: 30_000 });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        ...(cors ?? {}),
      });
      // A page that lost the stream asks again after 10 s, not at once. `hello` names the stream: the page says
      // under that id which of TradingView's symbols it shows (POST /api/tv/watch), and signs its setup changes with it.
      const id = `${this.now().toString(36)}${(++this.clientCounter).toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
      res.write(`retry: 10000\n\nevent: hello\ndata: ${JSON.stringify({ client: id, rev: account?.rev ?? 0 })}\n\nevent: state\ndata: ${JSON.stringify(this.state(account))}\n\n`);
      this.clients.set(id, { id, res, account: account?.id ?? null });
      // The response's own close: the page went away, or the connection did.
      res.on('close', () => {
        this.clients.delete(id);
        this.markets?.clientClosed(id);
      });
      return;
    }
    if (this.markets && (path.startsWith('/api/tv/') || path === '/api/recessions')) {
      if (method === 'POST' && path === '/api/tv/watch') {
        // A page speaks for its own stream only.
        const client = (payload as { client?: unknown })?.client;
        if (typeof client !== 'string' || this.streamOwner(client) !== who) return this.json(req, res, 409, { error: 'No such stream: open /api/events first and use its client id.' });
      }
      const out = await this.markets.handle(method, path, query, payload, who);
      if (out) {
        this.json(req, res, out.status, out.body);
        return;
      }
    }
    if (this.oi && path.startsWith('/api/oi/')) {
      const out = await this.oi.handle(method, path, query, payload);
      if (out) {
        this.json(req, res, out.status, out.body);
        return;
      }
    }
    if (!account) return this.refuse(req, res, { status: 401, error: 'Enter your code first.', code: 'code' });

    // --- the account and its setup -------------------------------------------------------------------------------
    if (method === 'GET' && path === '/api/account') return this.json(req, res, 200, { ok: true, account: this.accountView(account) });
    if (method === 'GET' && path === '/api/sync') return this.json(req, res, 200, accounts.pull(account, Number(query.get('since')) || 0));
    if (method === 'POST' && path === '/api/sync') {
      const turn = this.pushes.take(account.id);
      if (!turn.ok) return this.refuse(req, res, { status: 429, error: 'Too many saves in a minute.', code: 'limit', retryAfterMs: turn.retryAfterMs });
      const body = payload as { client?: unknown; changes?: unknown };
      const out = accounts.push(account, body?.changes);
      if (!out.ok) return this.refuse(req, res, out);
      // The other browsers of this account hear of it and fetch what changed.
      if (out.value.accepted.length > 0) this.emitTo(account.id, 'sync', { rev: out.value.rev, from: typeof body.client === 'string' ? body.client.slice(0, 64) : null });
      const { accepted: _accepted, ...answer } = out.value;
      return this.json(req, res, 200, answer);
    }

    // --- alerts --------------------------------------------------------------------------------------------------
    if (method === 'GET' && path === '/api/alerts') return this.json(req, res, 200, this.state(account));
    if (method === 'POST' && path === '/api/alerts') return this.answer(req, res, core.create(payload, account.id), 201);
    if (method === 'DELETE' && path === '/api/log') {
      core.clearLog(account.id);
      return this.json(req, res, 200, { ok: true });
    }

    // --- Telegram chats ------------------------------------------------------------------------------------------
    if (path.startsWith('/api/telegram/')) return this.telegramRoutes(req, res, method, path, payload, account);

    const one = /^\/api\/alerts\/([A-Za-z0-9_-]{1,64})(\/restart|\/stop)?$/.exec(path);
    if (one) {
      const [, id, action] = one;
      if (!action && method === 'PUT') return this.answer(req, res, core.update(id, payload, account.id));
      if (!action && method === 'DELETE') return this.answer(req, res, core.remove(id, account.id));
      if (action === '/restart' && method === 'POST') return this.answer(req, res, core.restart(id, account.id));
      if (action === '/stop' && method === 'POST') return this.answer(req, res, core.stop(id, account.id));
    }
    this.json(req, res, 404, { error: 'No such endpoint.' });
  }

  private async telegramRoutes(req: IncomingMessage, res: ServerResponse, method: string, path: string, payload: unknown, account: Account): Promise<void> {
    const { accounts, telegram } = this.options;
    const forget = /^\/api\/telegram\/chats\/(-?\d{1,20}|(?:@|%40)[A-Za-z][A-Za-z0-9_]{3,31})$/.exec(path);
    if (forget) forget[1] = forget[1].replace(/^%40/, '@');
    if (forget && method === 'DELETE') {
      const done = accounts.forgetChat(account, forget[1]);
      if (done) this.broadcastState();
      return this.json(req, res, 200, { ok: done });
    }
    if (method !== 'POST') return this.json(req, res, 404, { error: 'No such endpoint.' });
    const chatId = String((payload as { chatId?: unknown })?.chatId ?? '').trim();
    if (!isChatId(chatId)) return this.json(req, res, 400, { ok: false, error: 'A chat id is a number (negative for groups) or @channelname.' });

    if (path === '/api/telegram/check') {
      // What Telegram says of a chat is told about the person's own chats only: a chat id is not a way to look someone up.
      if (!accounts.chatVerified(account.id, chatId)) return this.json(req, res, 200, { chatId, ok: false, verified: false, error: 'This chat is not verified for this account yet.' });
      const info = await telegram.getChat(chatId);
      if (info.ok && info.title) accounts.setChatTitle(account, chatId, info.title);
      return this.json(req, res, 200, { chatId, verified: true, ...info });
    }
    if (path === '/api/telegram/verify') {
      const turn = this.chatAsks.take(account.id);
      if (!turn.ok) return this.refuse(req, res, { status: 429, error: 'Too many chats asked for. Try again later.', code: 'limit', retryAfterMs: turn.retryAfterMs });
      if (accounts.chatVerified(account.id, chatId)) return this.json(req, res, 200, { chatId, ok: true, verified: true });
      // The bot must be able to write there at all: "chat not found", "bot is not a member" are Telegram's own words.
      const info = await telegram.getChat(chatId);
      if (!info.ok) return this.json(req, res, 200, { chatId, ok: false, verified: false, error: info.error ?? 'Telegram refused this chat.' });
      const started = accounts.startCheck(account, chatId, info.title ?? '');
      if (!started.ok) return this.refuse(req, res, started);
      const text = `OpenView check: ${started.value.check}\nType it in OpenView to get alerts in this chat. It lasts ${accounts.limits.checkMinutes} minutes. Not you? Ignore this message.`;
      // A test chat gets nothing: the check is handed back instead, for the page to show.
      if (telegram.isDryRun(chatId)) return this.json(req, res, 200, { chatId, ok: true, verified: false, sent: false, dryRun: true, check: started.value.check, expires: started.value.expires });
      const delivery = await new Promise<{ ok: boolean | null; error?: string }>((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: 'Telegram did not answer in time. Try again.' }), 25_000);
        telegram.send(
          chatId,
          text,
          (d) => {
            clearTimeout(timer);
            resolve(d);
          },
          { quiet: true }
        );
      });
      if (!delivery.ok) return this.json(req, res, 200, { chatId, ok: false, verified: false, error: delivery.error ?? 'Telegram refused the message.' });
      return this.json(req, res, 200, { chatId, ok: true, verified: false, sent: true, expires: started.value.expires });
    }
    if (path === '/api/telegram/confirm') {
      const out = accounts.confirmCheck(account, chatId, (payload as { check?: unknown })?.check);
      if (!out.ok) return this.json(req, res, 200, { chatId, ok: false, verified: false, error: out.error, code: out.code });
      this.broadcastState();
      return this.json(req, res, 200, { chatId, ok: true, verified: true, title: out.value.title });
    }
    this.json(req, res, 404, { error: 'No such endpoint.' });
  }

  /** The commands of server/gate/cli.ts. */
  private async admin(req: IncomingMessage, res: ServerResponse, method: string, path: string): Promise<void> {
    const { accounts, core } = this.options;
    const row = (a: Account) => ({ ...a, ...accounts.usage(a), alerts: core.alertsOf(a.id).length, chats: accounts.chats(a).map((c) => c.id) });
    if (method === 'GET' && path === '/api/admin/accounts') return this.json(req, res, 200, { accounts: accounts.list().map(row), unownedAlerts: core.alertsOf(null).length });
    const one = /^\/api\/admin\/accounts\/([A-Za-z0-9_-]{4,22})(\/owner|\/label)?$/.exec(path);
    if (one) {
      // An id may be given by its first characters, as the list shows it.
      const matches = accounts.list().filter((a) => a.id.startsWith(one[1]));
      if (matches.length !== 1) return this.json(req, res, 404, { error: matches.length === 0 ? 'No such account.' : 'Several accounts start like this: give more of the id.' });
      const account = matches[0];
      if (!one[2] && method === 'DELETE') {
        accounts.remove(account.id);
        return this.json(req, res, 200, { ok: true, id: account.id });
      }
      if (one[2] === '/owner' && method === 'POST') {
        accounts.setOwner(account.id);
        return this.json(req, res, 200, { ok: true, account: row(account) });
      }
      if (one[2] === '/label' && method === 'POST') {
        let payload: unknown = {};
        try {
          payload = await this.body(req);
        } catch {
          /* an empty label */
        }
        accounts.setLabel(account.id, String((payload as { label?: unknown })?.label ?? ''));
        return this.json(req, res, 200, { ok: true, account: row(account) });
      }
    }
    this.json(req, res, 404, { error: 'No such endpoint.' });
  }
}

/** Why an account may not watch a symbol: Alpaca's prices are read with the box's own keys, which are its owner's. */
export function symbolRefusalFor(accounts: Pick<Accounts, 'ownerId'>, account: string | null, symbol: string): string | null {
  if (account === null) return null;
  const legs = isSpreadId(symbol) ? spreadLegs(symbol) : [symbol];
  if (!legs.some((s) => alertSourceOf(s) === 'alpaca')) return null;
  return accounts.ownerId() === account ? null : "Alerts on Alpaca stocks are watched with the box's own Alpaca keys, which serve its owner's account only. Use the stock's TradingView symbol (NASDAQ:…) instead.";
}

export type { Outcome };
