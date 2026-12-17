/**
 * The gate: the one door from the internet to OpenView.
 *
 *   internet → tunnel → gate (:3020) → the app's files (dist/) and, under the same origin, the API (:3010)
 *
 * - `/i/<token>`: a person's invite link. A valid one sets the invite cookie (HttpOnly, Secure, SameSite=Lax) and
 *   redirects to `/`.
 * - Every other request needs that cookie. Without it the answer is the same bare 404 whatever was asked for: the
 *   app's files, the API, a wrong invite link. A stranger learns nothing, not even that this is OpenView.
 * - With it: `/api/*` (and the event stream) is passed on to the box service with a secret only the two processes
 *   can derive and the id of the invite, so the service knows the request passed here and whom to count wrong
 *   account codes against. Everything else is a file of `dist/`: never a directory listing, never a path outside.
 * - Per invite: requests a minute, event streams at once, the size of a body. From an address without a cookie:
 *   invite links tried a minute.
 * - Every answer carries the security headers (a Content-Security-Policy that fits the app, no referrer, HSTS, no
 *   framing) and is marked private, so that nothing between the box and the browser keeps a copy to hand to someone
 *   without a cookie.
 *
 * On the LAN the gate can be opened directly (http://<box>:3020) for a trial: the same rules, with a cookie that
 * is not marked Secure, since there is no https there. Reached by any other name, or through a proxy, it is the
 * internet: the cookie is `__Host-` prefixed and Secure.
 */
import { createReadStream, statSync, type Stats } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { RateLimiter } from '../alerts/limits.ts';
import type { Invite, Invites } from './invites.ts';

interface GateOptions {
  invites: Invites;
  /** The built app (dist/). */
  staticDir: string;
  /** The box service: "http://127.0.0.1:3010". */
  upstream: string;
  /** What the gate proves itself to the service with. */
  secret: string;
  /** "https://openview.example": the address the tunnel gives the gate, when known. */
  publicUrl?: string | null;
  log: (line: string) => void;
  now?: () => number;
  /** false: no direct access from the LAN at all (every request without a proxy in front gets the 404). */
  lan?: boolean;
  limits?: { requestsPerMinute?: number; streams?: number; linksPerMinute?: number; strangersPerMinute?: number };
}

export const COOKIE = 'ov_invite';
export const SECURE_COOKIE = '__Host-ov_invite';
/** Chrome keeps a cookie at most 400 days; every visit renews it. */
const COOKIE_SECONDS = 400 * 24 * 3600;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt', '.webmanifest']);

/**
 * What the app's pages may load. Scripts and styles come from the gate's own origin only (styles also inline: the
 * app sets them on elements); pictures from anywhere over https (symbol logos, avatars); connections to any https
 * or wss host, because every exchange is read by the browser itself, straight from its own address.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const DATA_CSP = "default-src 'none'; frame-ancestors 'none'";

/** Headers a proxy in front of the gate adds (a tunnel's daemon on this box). */
const FORWARDED = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'cf-ray', 'cdn-loop', 'true-client-ip'];
/** What of a request goes on to the service. Not the cookie (the invite stays here), not what a proxy added. */
const PASS_REQUEST = ['accept', 'accept-language', 'content-type', 'content-length', 'if-none-match', 'if-modified-since', 'last-event-id', 'x-openview-code'];
/** What of the service's answer goes back. */
const PASS_RESPONSE = ['content-type', 'content-length', 'etag', 'last-modified', 'retry-after', 'x-accel-buffering'];

/** The largest body of a request, by path. */
function bodyLimit(path: string): number {
  if (path === '/api/images') return 10 * 1024 * 1024 + 1024;
  if (path === '/api/sync') return 12 * 1024 * 1024 + 1024;
  return 64 * 1024;
}

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

const isLoopback = (raw: string | undefined): boolean => raw === '::1' || (!!raw && (raw.startsWith('127.') || raw.startsWith('::ffff:127.')));

/** A host name that is this box on its own network: an address of a private range, localhost, the box's own name. */
export function isLanHost(rawHost: string | undefined): boolean {
  const raw = (rawHost ?? '').trim().toLowerCase();
  if (!raw) return false;
  const host = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.split(':')[0];
  if (host === 'localhost' || host === '::1') return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const [x, y] = [Number(m[1]), Number(m[2])];
    return x === 127 || x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254);
  }
  const own = hostname().toLowerCase();
  return host === own || host === `${own}.local`;
}

function readCookie(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

const NOT_FOUND_BODY = '<!doctype html>\n<html><head><meta charset="utf-8"><title>404 Not Found</title></head><body><h1>Not Found</h1></body></html>\n';

export class Gate {
  server: Server;
  private options: GateOptions;
  private now: () => number;
  private staticRoot: string;
  private publicHost: string | null;
  private requests: RateLimiter;
  private links: RateLimiter;
  private strangers: RateLimiter;
  private maxStreams: number;
  private streams = new Map<string, number>();
  private packed = new Map<string, Promise<Buffer>>();
  private flusher: ReturnType<typeof setInterval>;
  /** For /health on the box itself and the report. */
  stats = { served: 0, proxied: 0, refused: 0, invitesAccepted: 0, limited: 0, startedAt: 0 };

  constructor(options: GateOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.staticRoot = resolve(options.staticDir);
    this.stats.startedAt = this.now();
    let publicHost: string | null = null;
    try {
      publicHost = options.publicUrl ? new URL(options.publicUrl).host.toLowerCase() : null;
    } catch {
      publicHost = null;
    }
    this.publicHost = publicHost;
    this.requests = new RateLimiter(options.limits?.requestsPerMinute ?? 1500, 60_000, this.now);
    this.links = new RateLimiter(options.limits?.linksPerMinute ?? 20, 60_000, this.now);
    this.strangers = new RateLimiter(options.limits?.strangersPerMinute ?? 600, 60_000, this.now);
    this.maxStreams = options.limits?.streams ?? 12;
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        // Never the address asked for: an invite link is an address.
        options.log(`gate: a request failed: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) this.notFound(res, false);
        else res.destroy();
      });
    });
    // A request line or headers that take longer than this are not a browser's.
    this.server.headersTimeout = 20_000;
    this.server.maxHeadersCount = 100;
    this.server.maxConnections = 512;
    // Longer than a tunnel keeps an idle connection, so that it never writes into one this side has closed.
    this.server.keepAliveTimeout = 65_000;
    this.flusher = setInterval(() => options.invites.flushSeen(), 60_000);
    this.flusher.unref();
  }

  close(): void {
    clearInterval(this.flusher);
    this.options.invites.flushSeen();
    this.server.close();
    this.server.closeAllConnections?.();
  }

  /** Whether a request came from the internet (through a proxy on this box, or under a name that is not the LAN's). */
  private fromInternet(req: IncomingMessage): boolean {
    const host = (header(req, 'host') ?? '').toLowerCase();
    if (this.publicHost && host === this.publicHost) return true;
    if (FORWARDED.some((h) => req.headers[h] !== undefined)) return true;
    return !isLanHost(host);
  }

  /** The address of whoever asks: what the proxy in front says when there is one (it runs on this box), else the peer. */
  private clientAddress(req: IncomingMessage): string {
    const peer = req.socket.remoteAddress ?? '';
    if (!isLoopback(peer)) return peer;
    const said = header(req, 'cf-connecting-ip') ?? header(req, 'x-real-ip') ?? (header(req, 'x-forwarded-for') ?? '').split(',')[0].trim();
    return said && /^[0-9a-fA-F:.]{3,45}$/.test(said) ? said : peer;
  }

  private securityHeaders(internet: boolean, csp: string): Record<string, string> {
    return {
      'content-security-policy': csp,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      'x-robots-tag': 'noindex, nofollow, noarchive',
      // Browsers heed this over https only; the tunnel is https.
      ...(internet ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
    };
  }

  /** The one answer a stranger ever gets. */
  private notFound(res: ServerResponse, internet: boolean): void {
    this.stats.refused++;
    res.writeHead(404, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(Buffer.byteLength(NOT_FOUND_BODY)),
      'cache-control': 'no-store',
      ...this.securityHeaders(internet, DATA_CSP),
    });
    res.end(NOT_FOUND_BODY);
  }

  private text(res: ServerResponse, status: number, body: unknown, internet: boolean, extra: Record<string, string> = {}): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(text)),
      'cache-control': 'no-store',
      ...this.securityHeaders(internet, DATA_CSP),
      ...extra,
    });
    res.end(text);
  }

  private cookieHeader(token: string, internet: boolean): string {
    return internet
      ? `${SECURE_COOKIE}=${token}; Path=/; Max-Age=${COOKIE_SECONDS}; HttpOnly; Secure; SameSite=Lax`
      : `${COOKIE}=${token}; Path=/; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Lax`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const internet = this.fromInternet(req);
    if (!internet && this.options.lan === false) return this.notFound(res, internet);
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const q = rawUrl.indexOf('?');
    const rawPath = q < 0 ? rawUrl : rawUrl.slice(0, q);
    const search = q < 0 ? '' : rawUrl.slice(q);
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      return this.notFound(res, internet);
    }
    if (!path.startsWith('/') || path.includes('\0') || path.includes('\\') || rawUrl.length > 4096) return this.notFound(res, internet);

    // --- the invite link ------------------------------------------------------------------------------------------
    const link = /^\/i\/([^/]{1,200})\/?$/.exec(path);
    if (link) {
      if (method !== 'GET' && method !== 'HEAD') return this.notFound(res, internet);
      const address = this.clientAddress(req);
      // An address that keeps trying links is answered without a look at the file. The answer is the same either way.
      const invite = this.links.take(address).ok ? this.options.invites.verify(link[1]) : null;
      if (!invite) return this.notFound(res, internet);
      this.options.invites.seen(invite.id);
      this.stats.invitesAccepted++;
      this.options.log(`gate: invite ${invite.id} (${invite.label}) opened`);
      res.writeHead(303, {
        location: '/',
        'set-cookie': this.cookieHeader(link[1], internet),
        'cache-control': 'no-store',
        'content-length': '0',
        ...this.securityHeaders(internet, DATA_CSP),
      });
      res.end();
      return;
    }

    // --- the cookie -----------------------------------------------------------------------------------------------
    const token = readCookie(req, internet ? SECURE_COOKIE : COOKIE);
    const invite = token ? this.options.invites.verify(token) : null;
    if (!invite) {
      // A flood without a cookie costs a hash each: past a few hundred a minute from one address not even that.
      if (!this.strangers.take(this.clientAddress(req)).ok) {
        res.destroy();
        return;
      }
      return this.notFound(res, internet);
    }
    const turn = this.requests.take(invite.id);
    if (!turn.ok) {
      this.stats.limited++;
      return this.text(res, 429, { error: 'Too many requests in a minute. Wait a moment.', code: 'limit' }, internet, { 'retry-after': String(Math.ceil(turn.retryAfterMs / 1000)) });
    }
    this.options.invites.seen(invite.id);

    if (path === '/api' || path.startsWith('/api/')) return this.proxy(req, res, invite, path, search, internet);
    if (method !== 'GET' && method !== 'HEAD') return this.text(res, 405, { error: 'Not allowed.' }, internet, { allow: 'GET, HEAD' });
    return this.serve(req, res, path, internet, token as string);
  }

  // --- the app's files ----------------------------------------------------------------------------------------------

  private async serve(req: IncomingMessage, res: ServerResponse, path: string, internet: boolean, token: string): Promise<void> {
    const wanted = path === '/' ? '/index.html' : path;
    // No hidden files, no way out of the directory, no directories.
    if (wanted.split('/').some((part) => part.startsWith('.'))) return this.notFound(res, internet);
    const file = resolve(this.staticRoot, `.${wanted}`);
    if (!file.startsWith(this.staticRoot + sep)) return this.notFound(res, internet);
    let st: Stats;
    try {
      st = statSync(file);
    } catch {
      return this.notFound(res, internet);
    }
    if (!st.isFile()) return this.notFound(res, internet);
    const ext = extname(file).toLowerCase();
    const html = ext === '.html';
    const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    const headers: Record<string, string> = {
      'content-type': TYPES[ext] ?? 'application/octet-stream',
      etag,
      // The page itself is asked for again each time (a new build shows at once); a file whose name carries its hash never changes.
      'cache-control': html ? 'private, no-cache' : wanted.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'private, max-age=3600',
      vary: 'Accept-Encoding, Cookie',
      ...this.securityHeaders(internet, html ? APP_CSP : DATA_CSP),
      // The visit renews the cookie: a person who keeps using the app is never sent back to their link.
      ...(html ? { 'set-cookie': this.cookieHeader(token, internet) } : {}),
    };
    this.stats.served++;
    if (header(req, 'if-none-match') === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const accepts = header(req, 'accept-encoding') ?? '';
    const encoding = COMPRESSIBLE.has(ext) && st.size > 1024 ? (/\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null) : null;
    if (encoding) {
      let body: Buffer;
      try {
        body = await this.pack(file, st, encoding);
      } catch {
        return this.notFound(res, internet);
      }
      res.writeHead(200, { ...headers, 'content-encoding': encoding, 'content-length': String(body.length) });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(200, { ...headers, 'content-length': String(st.size) });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await new Promise<void>((done) => {
      const stream = createReadStream(file);
      stream.on('error', () => {
        res.destroy();
        done();
      });
      stream.on('end', done);
      stream.pipe(res);
    });
  }

  /** A file compressed once per build and kept: the app's script is a megabyte and a half as it is. */
  private pack(file: string, st: Stats, encoding: 'br' | 'gzip'): Promise<Buffer> {
    const key = `${file}|${st.mtimeMs}|${st.size}|${encoding}`;
    let job = this.packed.get(key);
    if (!job) {
      job = readFile(file).then(
        (raw) =>
          new Promise<Buffer>((done, fail) => {
            const cb = (err: Error | null, out: Buffer) => (err ? fail(err) : done(out));
            if (encoding === 'br') brotliCompress(raw, { params: { [zlib.BROTLI_PARAM_QUALITY]: 6, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length } }, cb);
            else gzip(raw, { level: 6 }, cb);
          })
      );
      job.catch(() => this.packed.delete(key));
      // Older builds' copies go when there are many.
      if (this.packed.size > 64) this.packed.clear();
      this.packed.set(key, job);
    }
    return job;
  }

  // --- the API ------------------------------------------------------------------------------------------------------

  /**
   * Whether a changing request was made by the app's own page. A browser says so itself over https
   * (`Sec-Fetch-Site`); where it does not (plain http on the LAN), the Origin it names must be the address the
   * request was sent to.
   */
  private sameSite(req: IncomingMessage): boolean {
    const site = header(req, 'sec-fetch-site');
    if (site !== undefined) return site === 'same-origin';
    const origin = header(req, 'origin');
    if (!origin) return false;
    let host: string;
    try {
      host = new URL(origin).host.toLowerCase();
    } catch {
      return false;
    }
    const own = [(header(req, 'host') ?? '').toLowerCase(), this.publicHost];
    // A proxy on this box may have put its own name in Host and the visitor's in X-Forwarded-Host.
    if (isLoopback(req.socket.remoteAddress)) own.push((header(req, 'x-forwarded-host') ?? '').toLowerCase());
    return own.some((h) => !!h && h === host);
  }

  private proxy(req: IncomingMessage, res: ServerResponse, invite: Invite, path: string, search: string, internet: boolean): void {
    const method = req.method ?? 'GET';
    // The box's own commands are not for the internet, whoever asks.
    if (path === '/api/admin' || path.startsWith('/api/admin/')) return this.text(res, 404, { error: 'No such endpoint.' }, internet);
    if (!['GET', 'HEAD', 'POST', 'PUT', 'DELETE'].includes(method)) return this.text(res, 405, { error: 'Not allowed.' }, internet);
    // A change must come from the app's own pages: another site's page cannot ride on the visitor's cookie.
    if (method !== 'GET' && method !== 'HEAD' && !this.sameSite(req)) return this.text(res, 403, { error: 'This request did not come from the app.' }, internet);
    const limit = bodyLimit(path);
    const declared = Number(header(req, 'content-length'));
    if (Number.isFinite(declared) && declared > limit) {
      this.text(res, 413, { error: 'The body is too large.' }, internet, { connection: 'close' });
      return;
    }
    const stream = method === 'GET' && path === '/api/events';
    if (stream) {
      const open = this.streams.get(invite.id) ?? 0;
      if (open >= this.maxStreams) return this.text(res, 429, { error: 'Too many open tabs for this invite.', code: 'limit' }, internet, { 'retry-after': '30' });
      this.streams.set(invite.id, open + 1);
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        const n = (this.streams.get(invite.id) ?? 1) - 1;
        if (n <= 0) this.streams.delete(invite.id);
        else this.streams.set(invite.id, n);
      };
      res.on('close', release);
    }

    const target = new URL(invite.upstream ?? this.options.upstream);
    const headers: Record<string, string> = {
      host: target.host,
      'x-openview-gate': this.options.secret,
      'x-openview-invite': invite.id,
      ...(invite.owner ? { 'x-openview-invite-owner': '1' } : {}),
    };
    for (const name of PASS_REQUEST) {
      const value = header(req, name);
      if (value !== undefined) headers[name] = value;
    }
    this.stats.proxied++;
    const up = httpRequest({ host: target.hostname, port: target.port || 80, method, path: `${path}${search}`, headers }, (answer) => {
      const out: Record<string, string> = { ...this.securityHeaders(internet, DATA_CSP) };
      for (const name of PASS_RESPONSE) {
        const value = answer.headers[name];
        if (typeof value === 'string') out[name] = value;
      }
      // Whatever the service allows a browser to keep, nothing in between may: no shared cache has a cookie to check.
      const cache = answer.headers['cache-control'];
      out['cache-control'] = typeof cache === 'string' ? cache.replace(/\bpublic\b/g, 'private') : 'no-store';
      if (!/no-store|private/.test(out['cache-control'])) out['cache-control'] = `private, ${out['cache-control']}`;
      if (stream) out['x-accel-buffering'] = 'no';
      res.writeHead(answer.statusCode ?? 502, out);
      if (stream) res.flushHeaders();
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    up.on('error', () => {
      if (!res.headersSent) this.text(res, 502, { error: 'The OpenView service does not answer.' }, internet);
      else res.destroy();
    });
    // The page went away (a stream that closed): the service's side ends too.
    res.on('close', () => up.destroy());
    if (method === 'GET' || method === 'HEAD') {
      up.end();
      return;
    }
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        up.destroy();
        req.destroy();
        if (!res.headersSent) this.text(res, 413, { error: 'The body is too large.' }, internet, { connection: 'close' });
        return;
      }
      if (!up.write(chunk)) {
        req.pause();
        up.once('drain', () => req.resume());
      }
    });
    req.on('end', () => up.end());
    req.on('error', () => up.destroy());
  }
}
