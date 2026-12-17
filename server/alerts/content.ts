/**
 * What a chart shows from outside its bars: pasted images, X posts and TradingView ideas (the Content tools).
 *
 *   POST /api/images            the body is the image itself (png, jpeg, webp or gif, at most 10 MB)
 *                               → { id, url, bytes, type, existed }; the id is the SHA-256 of the bytes and the kind
 *   GET  /api/images/<id>       the image, immutable: a browser asks for it once
 *   GET  /api/posts?url=…       an X post as its card needs it, from X's public embed data
 *   GET  /api/ideas?url=…       a TradingView idea, from the endpoint TradingView's own chart asks
 *
 * A post and an idea are asked for once and kept on disk for good (a post does not change; an idea's card shows its
 * name, author and date): drawing them again costs X and TradingView nothing. Their avatars go into the image store
 * the same way. The box asks each of the two hosts at most once a second, one request at a time, and after a 429
 * not at all for a while (a minute, doubling up to an hour, or what the host asks for).
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { IMAGE_ID, IMAGE_TYPES as TYPES, ideaId, imageKind, postId, type IdeaData, type PostData } from '../../src/shared/content.ts';

export { imageKind };

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const STORE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
/** How long a link that could not be read is not asked for again. */
const FAILED_FOR = 10 * 60_000;

/** The token X's embed endpoint is asked with (as its own widget works it out from the post's id). */
export function embedToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

const decodeEntities = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/**
 * A post from X's embed answer (cdn.syndication.twimg.com/tweet-result), or null when it is not one (a tombstone:
 * deleted, or its author's posts are protected). Its short t.co links read as X shows them. An avatar is taken
 * from X's picture host (`images`) only.
 */
export function postFromEmbed(raw: unknown, link: string, images = 'https://pbs.twimg.com'): Omit<PostData, 'avatar'> & { avatarUrl: string | null } | null {
  const t = raw as {
    __typename?: string;
    id_str?: string;
    text?: string;
    created_at?: string;
    user?: { name?: string; screen_name?: string; profile_image_url_https?: string };
    entities?: { urls?: Array<{ url?: string; display_url?: string }>; media?: Array<{ url?: string; display_url?: string }> };
  } | null;
  if (!t || t.__typename !== 'Tweet' || typeof t.id_str !== 'string' || typeof t.text !== 'string' || !t.user || typeof t.user.screen_name !== 'string') return null;
  let text = t.text;
  for (const e of [...(t.entities?.urls ?? []), ...(t.entities?.media ?? [])]) {
    if (e && typeof e.url === 'string' && typeof e.display_url === 'string') text = text.split(e.url).join(e.display_url);
  }
  const created = Date.parse(t.created_at ?? '');
  const avatar = t.user.profile_image_url_https;
  return {
    id: t.id_str,
    createdAt: Number.isFinite(created) ? Math.floor(created / 1000) : 0,
    text: decodeEntities(text),
    username: `@${t.user.screen_name}`,
    user: typeof t.user.name === 'string' ? t.user.name : t.user.screen_name,
    // The avatar X hands out is 48px; its 400px version is the one TradingView's card is given.
    avatarUrl: typeof avatar === 'string' && avatar.startsWith(`${images}/profile_images/`) ? avatar.replace(/_normal(\.[a-z]+)$/i, '_400x400$1') : null,
    url: /^[A-Za-z0-9_]{1,20}$/.test(t.user.screen_name) ? `https://x.com/${t.user.screen_name}/status/${t.id_str}` : link,
  };
}

/** An idea from TradingView's /api/v1/ideas/<id>/ answer, or null when it is not one. */
export function ideaFromApi(raw: unknown, link: string, images = 'https://s3.tradingview.com'): Omit<IdeaData, 'avatar'> & { avatarUrl: string | null } | null {
  const i = raw as {
    uuid?: string;
    name?: string;
    created_timestamp?: number;
    direction?: number;
    chart_url?: string;
    user?: { username?: string; avatars?: { small?: string }; badges?: Array<{ name?: string }> };
  } | null;
  if (!i || typeof i.uuid !== 'string' || typeof i.name !== 'string' || !i.user || typeof i.user.username !== 'string') return null;
  const small = i.user.avatars?.small;
  const svg = typeof small === 'string' && small.startsWith('data:image/svg+xml,') && small.length < 20_000 ? small : null;
  return {
    uuid: i.uuid,
    createdAt: typeof i.created_timestamp === 'number' && Number.isFinite(i.created_timestamp) ? Math.floor(i.created_timestamp) : 0,
    direction: i.direction === 1 || i.direction === 2 ? i.direction : 0,
    name: decodeEntities(i.name),
    username: i.user.username,
    badges: (i.user.badges ?? []).map((b) => b?.name).filter((n): n is string => typeof n === 'string'),
    avatarData: svg,
    // TradingView draws an avatar only from its own picture host.
    avatarUrl: typeof small === 'string' && small.startsWith(`${images}/userpics/`) ? small : null,
    url: typeof i.chart_url === 'string' && i.chart_url.startsWith('/chart/') ? `https://www.tradingview.com${i.chart_url}` : link,
  };
}

/** One request at a time, a second apart; none while the host has said 429. */
export class Throttle {
  pausedUntil = 0;
  requests = 0;
  private gap: number;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private last = -Infinity;
  private strikes = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(gap: number, now: () => number, sleep: (ms: number) => Promise<void>) {
    this.gap = gap;
    this.now = now;
    this.sleep = sleep;
  }

  /** Runs `fn` in its turn; throws `paused` without calling it while the host is left alone. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const turn = this.chain.then(async () => {
      if (this.now() < this.pausedUntil) throw Object.assign(new Error('paused'), { paused: this.pausedUntil - this.now() });
      const wait = this.last + this.gap - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last = this.now();
      this.requests++;
      return fn();
    });
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  /** The host answered 429: leave it alone for what it asks, at least a minute, doubling up to an hour. */
  refused(retryAfterSeconds: number | null): number {
    this.strikes++;
    const wait = Math.max((retryAfterSeconds ?? 0) * 1000, Math.min(3_600_000, 60_000 * 2 ** (this.strikes - 1)));
    this.pausedUntil = this.now() + wait;
    return wait;
  }

  answered(): void {
    this.strikes = 0;
  }
}

interface ContentOptions {
  /** Images go under `images/`, posts under `posts/`, ideas under `ideas/` of this directory. */
  dir: string;
  log: (line: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** X's embed host; null: X is never asked. */
  xUrl?: string | null;
  /** TradingView's site; null: it is never asked. */
  ideasUrl?: string | null;
  /** The hosts avatars are taken from: X's pictures (https://pbs.twimg.com) and TradingView's (https://s3.tradingview.com). */
  xImagesUrl?: string;
  ideaImagesUrl?: string;
  maxBytes?: number;
  maxStoreBytes?: number;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

/** What the account of a request may do here (server/alerts/accounts.ts answers). */
export interface ContentHooks {
  /** Why this account may not send an image of this size now, or null. */
  uploadRefusal: (bytes: number) => string | null;
  /** An image of this account's was kept (`isNew`: the store did not have it). */
  uploaded: (id: string, bytes: number, isNew: boolean) => void;
  /** Whether this account may read an image: its own, or the picture of a post or an idea. */
  mayRead: (id: string) => boolean;
  /** One more post or idea asked from its host for this account today; false when it has had its share. */
  takeLink: () => boolean;
}

export class Content {
  private dir: string;
  private log: (line: string) => void;
  private fetcher: typeof fetch;
  private now: () => number;
  private xUrl: string | null;
  private ideasUrl: string | null;
  private xImagesUrl: string;
  private ideaImagesUrl: string;
  private maxBytes: number;
  private maxStoreBytes: number;
  private x: Throttle;
  private tv: Throttle;
  private storeBytes: number | null = null;
  private inflight = new Map<string, Promise<Outcome<unknown>>>();
  private failed = new Map<string, { at: number; status: number; error: string }>();
  private counts = { uploads: 0, served: 0, posts: 0, postsFromDisk: 0, ideas: 0, ideasFromDisk: 0 };
  /** The pictures of posts and ideas: public on their hosts, read by every account. */
  private publicIds: Set<string> | null = null;

  constructor(options: ContentOptions) {
    this.dir = options.dir;
    this.log = options.log;
    this.fetcher = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.xUrl = options.xUrl === undefined ? 'https://cdn.syndication.twimg.com' : options.xUrl;
    this.ideasUrl = options.ideasUrl === undefined ? 'https://www.tradingview.com' : options.ideasUrl;
    this.xImagesUrl = options.xImagesUrl ?? 'https://pbs.twimg.com';
    this.ideaImagesUrl = options.ideaImagesUrl ?? 'https://s3.tradingview.com';
    this.maxBytes = options.maxBytes ?? IMAGE_MAX_BYTES;
    this.maxStoreBytes = options.maxStoreBytes ?? STORE_MAX_BYTES;
    this.x = new Throttle(1000, this.now, sleep);
    this.tv = new Throttle(1000, this.now, sleep);
  }

  status() {
    return {
      ...this.counts,
      x: { requests: this.x.requests, pausedFor: Math.max(0, this.x.pausedUntil - this.now()), on: this.xUrl !== null },
      tradingview: { requests: this.tv.requests, pausedFor: Math.max(0, this.tv.pausedUntil - this.now()), on: this.ideasUrl !== null },
    };
  }

  // --- images ---------------------------------------------------------------------------------------------------

  private folder(name: string): string {
    const path = join(this.dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  }

  private stored(): number {
    if (this.storeBytes === null) {
      let sum = 0;
      const folder = this.folder('images');
      for (const name of readdirSync(folder)) {
        try {
          sum += statSync(join(folder, name)).size;
        } catch {
          /* gone meanwhile */
        }
      }
      this.storeBytes = sum;
    }
    return this.storeBytes;
  }

  private publicFile(): string {
    return join(this.dir, 'images-public.json');
  }

  /** Whether an image is the picture of a post or an idea (anyone who has the post may see it). */
  isPublic(id: string): boolean {
    if (!this.publicIds) {
      try {
        const raw = JSON.parse(readFileSync(this.publicFile(), 'utf8'));
        this.publicIds = new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
      } catch {
        this.publicIds = new Set();
      }
    }
    return this.publicIds.has(id);
  }

  private markPublic(id: string | null | undefined): void {
    if (!id || this.isPublic(id)) return;
    (this.publicIds as Set<string>).add(id);
    try {
      mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.publicFile()}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify([...(this.publicIds as Set<string>)]));
      renameSync(tmp, this.publicFile());
    } catch {
      /* kept in memory until the next one */
    }
  }

  /** Keeps an image under the hash of its bytes; the same bytes are kept once. */
  saveImage(bytes: Buffer, declaredType?: string): Outcome<{ id: string; url: string; bytes: number; type: string; existed: boolean }> {
    if (declaredType && !Object.values(TYPES).includes(declaredType.split(';')[0].trim().toLowerCase())) {
      return { ok: false, status: 415, error: 'Only PNG, JPEG, WEBP and GIF images are kept.' };
    }
    if (bytes.length === 0) return { ok: false, status: 400, error: 'The image is empty.' };
    if (bytes.length > this.maxBytes) return { ok: false, status: 413, error: `The image is larger than ${Math.round(this.maxBytes / 1024 / 1024)} MB.` };
    const kind = imageKind(bytes);
    if (!kind) return { ok: false, status: 415, error: 'This is not a PNG, JPEG, WEBP or GIF image.' };
    const id = `${createHash('sha256').update(bytes).digest('hex')}.${kind}`;
    const path = join(this.folder('images'), id);
    const existed = existsSync(path);
    if (!existed) {
      if (this.stored() + bytes.length > this.maxStoreBytes) return { ok: false, status: 507, error: 'The image store on the box is full.' };
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, path);
      this.storeBytes = this.stored() + bytes.length;
    }
    return { ok: true, value: { id, url: `/api/images/${id}`, bytes: bytes.length, type: TYPES[kind], existed } };
  }

  private async body(req: IncomingMessage): Promise<Buffer | null> {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > this.maxBytes) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > this.maxBytes) return null;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  // --- posts and ideas ------------------------------------------------------------------------------------------

  private read<T>(folder: string, id: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.folder(folder), `${id}.json`), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private write(folder: string, id: string, value: unknown): void {
    const path = join(this.folder(folder), `${id}.json`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, path);
  }

  /** One request to a host in its turn: the JSON it answers, or why there is none. */
  private async ask(throttle: Throttle, host: string, url: string): Promise<Outcome<unknown>> {
    try {
      return await throttle.run(async (): Promise<Outcome<unknown>> => {
        let res: Response;
        try {
          res = await this.fetcher(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        } catch (err) {
          return { ok: false, status: 502, error: `${host} could not be reached (${err instanceof Error ? err.message : String(err)}).` };
        }
        if (res.status === 429) {
          const after = Number(res.headers.get('retry-after'));
          const wait = throttle.refused(Number.isFinite(after) && after > 0 ? after : null);
          this.log(`content: ${host} answered 429; not asking it for ${Math.round(wait / 1000)} s`);
          return { ok: false, status: 503, error: `${host} is limiting requests; try again in ${Math.ceil(wait / 60_000)} min.` };
        }
        throttle.answered();
        if (res.status === 404) return { ok: false, status: 404, error: `${host} does not know this link.` };
        if (!res.ok) return { ok: false, status: 502, error: `${host} answered ${res.status}.` };
        try {
          return { ok: true, value: await res.json() };
        } catch {
          return { ok: false, status: 502, error: `${host} answered something that is not JSON.` };
        }
      });
    } catch (err) {
      const paused = (err as { paused?: number }).paused;
      if (paused !== undefined) return { ok: false, status: 503, error: `${host} is limiting requests; try again in ${Math.ceil(paused / 60_000)} min.` };
      return { ok: false, status: 502, error: `${host} could not be asked.` };
    }
  }

  /** An avatar into the image store, asked for in the host's turn; null when it cannot be had. */
  private async avatar(throttle: Throttle, url: string | null): Promise<string | null> {
    if (!url) return null;
    try {
      return await throttle.run(async () => {
        const res = await this.fetcher(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        const bytes = Buffer.from(await res.arrayBuffer());
        const saved = this.saveImage(bytes);
        if (saved.ok) this.markPublic(saved.value.id);
        return saved.ok ? saved.value.id : null;
      });
    } catch {
      return null;
    }
  }

  /** What a link was read as: from disk, or from its host once (several askers at once share that one request). */
  private once<T>(key: string, load: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const bad = this.failed.get(key);
    if (bad && this.now() - bad.at < FAILED_FOR) return Promise.resolve({ ok: false, status: bad.status, error: bad.error });
    const running = this.inflight.get(key);
    if (running) return running as Promise<Outcome<T>>;
    const p = load()
      .then((out) => {
        // A link that is wrong stays wrong for a while; a refusal by the host is asked again when it lets us.
        if (!out.ok && out.status !== 503) this.failed.set(key, { at: this.now(), status: out.status, error: out.error });
        if (this.failed.size > 500) this.failed.clear();
        return out;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p as Promise<Outcome<unknown>>);
    return p;
  }

  /** `allow` is asked before X is: an account that has read its share of new posts today gets a refusal instead. */
  async post(link: string, allow?: () => boolean): Promise<Outcome<PostData>> {
    const id = postId(link);
    if (!id) return { ok: false, status: 400, error: 'This is not a link to an X post.' };
    const kept = this.read<PostData>('posts', id);
    if (kept) {
      this.counts.postsFromDisk++;
      this.markPublic(kept.avatar);
      return { ok: true, value: kept };
    }
    if (this.xUrl === null) return { ok: false, status: 503, error: 'The box is set not to ask X.' };
    if (allow && !this.inflight.has(`post:${id}`) && !this.failed.has(`post:${id}`) && !allow()) return { ok: false, status: 429, error: 'Too many new posts today. Try again tomorrow.' };
    const base = this.xUrl;
    return this.once(`post:${id}`, async (): Promise<Outcome<PostData>> => {
      const out = await this.ask(this.x, 'X', `${base}/tweet-result?id=${id}&token=${embedToken(id)}`);
      if (!out.ok) return out;
      const post = postFromEmbed(out.value, link, this.xImagesUrl);
      if (!post) return { ok: false, status: 404, error: 'X does not show this post (deleted, or its author is private).' };
      const { avatarUrl, ...rest } = post;
      const value: PostData = { ...rest, avatar: await this.avatar(this.x, avatarUrl) };
      this.write('posts', id, value);
      this.counts.posts++;
      this.log(`content: post ${id} by ${value.username} read from X and kept`);
      return { ok: true, value };
    });
  }

  async idea(link: string, allow?: () => boolean): Promise<Outcome<IdeaData>> {
    const id = ideaId(link);
    if (!id) return { ok: false, status: 400, error: 'This is not a link to a TradingView idea.' };
    const kept = this.read<IdeaData>('ideas', id);
    if (kept) {
      this.counts.ideasFromDisk++;
      this.markPublic(kept.avatar);
      return { ok: true, value: kept };
    }
    if (this.ideasUrl === null) return { ok: false, status: 503, error: 'The box is set not to ask TradingView for ideas.' };
    if (allow && !this.inflight.has(`idea:${id}`) && !this.failed.has(`idea:${id}`) && !allow()) return { ok: false, status: 429, error: 'Too many new ideas today. Try again tomorrow.' };
    const base = this.ideasUrl;
    return this.once(`idea:${id}`, async (): Promise<Outcome<IdeaData>> => {
      const out = await this.ask(this.tv, 'TradingView', `${base}/api/v1/ideas/${id}/`);
      if (!out.ok) return out;
      const idea = ideaFromApi(out.value, link, this.ideaImagesUrl);
      if (!idea) return { ok: false, status: 404, error: 'TradingView does not show this idea.' };
      const { avatarUrl, ...rest } = idea;
      const value: IdeaData = { ...rest, avatar: await this.avatar(this.tv, avatarUrl) };
      this.write('ideas', id, value);
      this.counts.ideas++;
      this.log(`content: idea ${id} by ${value.username} read from TradingView and kept`);
      return { ok: true, value };
    });
  }

  // --- HTTP -----------------------------------------------------------------------------------------------------

  /** True when the request was one of the content routes (and has been answered). */
  async handle(req: IncomingMessage, res: ServerResponse, method: string, path: string, query: URLSearchParams, cors: Record<string, string>, hooks?: ContentHooks): Promise<boolean> {
    const json = (status: number, body: unknown, extra: Record<string, string> = {}): true => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors, ...extra });
      res.end(JSON.stringify(body));
      return true;
    };
    const answer = <T>(out: Outcome<T>, okStatus = 200): true => (out.ok ? json(okStatus, out.value) : json(out.status, { error: out.error }));

    if (path === '/api/images' && method === 'POST') {
      const bytes = await this.body(req);
      // The rest of an image that is too large is not read: the connection ends with the answer.
      if (!bytes) return json(413, { error: `The image is larger than ${Math.round(this.maxBytes / 1024 / 1024)} MB.` }, { connection: 'close' });
      const refusal = hooks?.uploadRefusal(bytes.length);
      if (refusal) return json(429, { error: refusal });
      const type = req.headers['content-type'];
      const saved = this.saveImage(bytes, typeof type === 'string' ? type : undefined);
      if (saved.ok) hooks?.uploaded(saved.value.id, saved.value.bytes, !saved.value.existed);
      if (saved.ok && !saved.value.existed) {
        this.counts.uploads++;
        this.log(`content: image ${saved.value.id.slice(0, 12)}… kept (${saved.value.bytes} bytes, ${saved.value.type})`);
      }
      return answer(saved, saved.ok && !saved.value.existed ? 201 : 200);
    }
    if (path.startsWith('/api/images/') && (method === 'GET' || method === 'HEAD')) {
      const id = path.slice('/api/images/'.length);
      if (!IMAGE_ID.test(id)) return json(404, { error: 'No such image.' });
      // Another account's image does not exist for this one.
      if (hooks && !hooks.mayRead(id)) return json(404, { error: 'No such image.' });
      const file = join(this.folder('images'), id);
      let size: number;
      try {
        size = statSync(file).size;
      } catch {
        return json(404, { error: 'No such image.' });
      }
      const etag = `"${id.slice(0, 64)}"`;
      // The name is the hash of the bytes: what a browser has of it never goes stale. What it keeps is kept per
      // Origin: a copy asked for without one (an address typed into a tab) carries no leave to be drawn on the
      // chart's canvas and must not be handed to the chart later.
      const headers = {
        'content-type': TYPES[id.slice(65)],
        // Kept by the person's browser, never by anything between it and the box.
        'cache-control': 'private, max-age=31536000, immutable',
        etag,
        'x-content-type-options': 'nosniff',
        vary: 'Origin',
        ...cors,
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
      res.writeHead(200, { ...headers, 'content-length': String(size) });
      if (method === 'HEAD') {
        res.end();
        return true;
      }
      this.counts.served++;
      await new Promise<void>((resolve) => {
        const stream = createReadStream(file);
        stream.on('error', () => {
          res.destroy();
          resolve();
        });
        stream.on('end', resolve);
        stream.pipe(res);
      });
      return true;
    }
    if (path === '/api/posts' && method === 'GET') return answer(await this.post(query.get('url') ?? '', hooks?.takeLink));
    if (path === '/api/ideas' && method === 'GET') return answer(await this.idea(query.get('url') ?? '', hooks?.takeLink));
    return false;
  }
}
