import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ideaBadge, ideaId, isIdeaUrl, isPostUrl, postId } from '../../../src/shared/content.ts';
import { Content, Throttle, embedToken, ideaFromApi, imageKind, postFromEmbed } from '../content.ts';

const here = import.meta.dirname;
const tweet = JSON.parse(readFileSync(join(here, 'tweet-result.json'), 'utf8'));
const idea = JSON.parse(readFileSync(join(here, 'idea-api.json'), 'utf8'));

// The smallest files of each kind: what matters here is how they start.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082', 'hex');
const JPG = Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'), Buffer.alloc(32, 7), Buffer.from('ffd9', 'hex')]);
const GIF = Buffer.from('474946383961010001000000002c00000000010001000002003b', 'hex');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([26, 0, 0, 0]), Buffer.from('WEBPVP8L'), Buffer.alloc(18, 1)]);

const dir = (): string => mkdtempSync(join(tmpdir(), 'openview-content-'));
const quiet = (): void => undefined;

/** A stand-in for the two hosts: counts what is asked, answers from a table, keeps a clock that only sleeps move. */
function world(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const sleeps: number[] = [];
  let time = 1_000_000;
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const hit = Object.keys(routes).find((k) => url.includes(k));
    return hit ? routes[hit]() : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return {
    calls,
    sleeps,
    fetcher,
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('an image is known by its first bytes, whatever it is called', () => {
  assert.equal(imageKind(PNG), 'png');
  assert.equal(imageKind(JPG), 'jpg');
  assert.equal(imageKind(GIF), 'gif');
  assert.equal(imageKind(WEBP), 'webp');
  assert.equal(imageKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageKind(Buffer.from('<html><script>alert(1)</script>')), null);
  assert.equal(imageKind(Buffer.alloc(0)), null);
});

test('the store keeps an image under the hash of its bytes, once; anything else is refused', () => {
  const folder = dir();
  const content = new Content({ dir: folder, log: quiet, maxBytes: 1000 });
  const first = content.saveImage(PNG, 'image/png');
  assert.ok(first.ok);
  const sha = createHash('sha256').update(PNG).digest('hex');
  assert.deepEqual(first.value, { id: `${sha}.png`, url: `/api/images/${sha}.png`, bytes: PNG.length, type: 'image/png', existed: false });
  const again = content.saveImage(PNG, 'image/png');
  assert.ok(again.ok && again.value.existed && again.value.id === first.value.id);
  assert.deepEqual(readdirSync(join(folder, 'images')), [`${sha}.png`]);
  // The kind is the bytes', not the header's.
  const mislabelled = content.saveImage(JPG, 'image/png');
  assert.ok(mislabelled.ok && mislabelled.value.id.endsWith('.jpg') && mislabelled.value.type === 'image/jpeg');
  const svg = content.saveImage(Buffer.from('<svg/>'), 'image/svg+xml');
  assert.ok(!svg.ok && svg.status === 415);
  const fake = content.saveImage(Buffer.from('<html>'), 'image/png');
  assert.ok(!fake.ok && fake.status === 415);
  const big = content.saveImage(Buffer.concat([PNG, Buffer.alloc(1000)]), 'image/png');
  assert.ok(!big.ok && big.status === 413);
  const empty = content.saveImage(Buffer.alloc(0), 'image/png');
  assert.ok(!empty.ok && empty.status === 400);
  // A store that is full takes no more, but still knows what it has.
  const small = new Content({ dir: folder, log: quiet, maxStoreBytes: PNG.length + JPG.length + 5 });
  const full = small.saveImage(GIF, 'image/gif');
  assert.ok(!full.ok && full.status === 507);
  assert.ok(small.saveImage(PNG).ok);
});

test("X's embed answer is read as TradingView's card needs it", () => {
  const post = postFromEmbed(tweet, 'https://twitter.com/tradingview/status/1464957065621872641?s=20');
  assert.ok(post);
  assert.equal(post.id, '1464957065621872641');
  assert.equal(post.createdAt, Date.UTC(2021, 10, 28, 13, 59, 16) / 1000);
  assert.equal(post.username, '@tradingview');
  assert.equal(post.user, 'TradingView');
  assert.equal(post.url, 'https://x.com/tradingview/status/1464957065621872641');
  assert.match(post.text, /Always do your own research\.$/);
  // The 48px avatar X names becomes its 400px version, from X's picture host only.
  assert.match(post.avatarUrl ?? '', /^https:\/\/pbs\.twimg\.com\/profile_images\/.+_400x400\.jpg$/);
  // Short links read as X shows them; entities are decoded.
  const linked = postFromEmbed(
    {
      ...tweet,
      text: 'Tom &amp; Jerry &lt;3 https://t.co/abc https://t.co/pic',
      entities: { urls: [{ url: 'https://t.co/abc', display_url: 'example.com/page' }], media: [{ url: 'https://t.co/pic', display_url: 'pic.x.com/pic' }] },
      user: { ...tweet.user, profile_image_url_https: 'https://evil.example/a_normal.jpg' },
    },
    'https://x.com/a/status/1'
  );
  assert.equal(linked?.text, 'Tom & Jerry <3 example.com/page pic.x.com/pic');
  assert.equal(linked?.avatarUrl, null);
  assert.equal(postFromEmbed({ __typename: 'TweetTombstone', tombstone: {} }, 'x'), null);
  assert.equal(postFromEmbed({}, 'x'), null);
  assert.match(embedToken('1464957065621872641'), /^[a-z1-9]+$/);
});

test('a post is asked from X once: the second time, and a new process, read it from disk', async () => {
  const folder = dir();
  const w = world({ 'tweet-result': () => json(tweet), 'pbs.twimg.com': () => new Response(JPG, { status: 200 }) });
  const content = new Content({ dir: folder, log: quiet, fetch: w.fetcher, now: w.now, sleep: w.sleep, xUrl: 'https://x.test' });
  const link = 'https://x.com/tradingview/status/1464957065621872641';
  // Two charts ask at once: one request for the post, one for its avatar.
  const [a, b] = await Promise.all([content.post(link), content.post(`${link}?s=20`)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a.value, b.value);
  assert.equal(w.calls.length, 2);
  assert.match(w.calls[0], /^https:\/\/x\.test\/tweet-result\?id=1464957065621872641&token=[a-z1-9]+$/);
  assert.match(w.calls[1], /^https:\/\/pbs\.twimg\.com\/profile_images\/.*_400x400\.jpg$/);
  // The two requests were a second apart.
  assert.deepEqual(w.sleeps, [1000]);
  assert.equal(a.value.avatar, `${createHash('sha256').update(JPG).digest('hex')}.jpg`);
  const third = await content.post('https://twitter.com/i/web/status/1464957065621872641');
  assert.ok(third.ok);
  const fresh = new Content({ dir: folder, log: quiet, fetch: w.fetcher, now: w.now, sleep: w.sleep, xUrl: 'https://x.test' });
  const fourth = await fresh.post(link);
  assert.ok(fourth.ok && fourth.value.text === a.value.text);
  assert.equal(w.calls.length, 2);
  assert.equal(fresh.status().x.requests, 0);
  assert.equal(fresh.status().postsFromDisk, 1);
  // A box that is told not to ask X still shows what it has, and says so for the rest.
  const offline = new Content({ dir: folder, log: quiet, fetch: w.fetcher, xUrl: null });
  assert.ok((await offline.post(link)).ok);
  const other = await offline.post('https://x.com/a/status/42');
  assert.ok(!other.ok && other.status === 503);
  assert.equal(w.calls.length, 2);
});

test('what is not a post is not asked for; a wrong link is not asked for twice', async () => {
  const w = world({ 'id=7': () => json({ __typename: 'TweetTombstone' }) });
  const content = new Content({ dir: dir(), log: quiet, fetch: w.fetcher, now: w.now, sleep: w.sleep, xUrl: 'https://x.test' });
  for (const link of ['https://x.com/tradingview', 'http://x.com/a/status/1', 'https://example.com/a/status/1', 'nonsense', '']) {
    const out = await content.post(link);
    assert.ok(!out.ok && out.status === 400, link);
  }
  assert.equal(w.calls.length, 0);
  const gone = await content.post('https://x.com/a/status/7');
  assert.ok(!gone.ok && gone.status === 404);
  const unknown = await content.post('https://x.com/a/status/8');
  assert.ok(!unknown.ok && unknown.status === 404);
  await content.post('https://x.com/a/status/7');
  await content.post('https://x.com/a/status/8');
  assert.equal(w.calls.length, 2);
  // After a while it is asked again.
  w.advance(11 * 60_000);
  await content.post('https://x.com/a/status/7');
  assert.equal(w.calls.length, 3);
});

test('after a 429 X is left alone: a minute, then twice as long, or what it asks for', async () => {
  let refuse = true;
  const w = world({ 'tweet-result': () => (refuse ? json({}, 429) : json(tweet)), 'pbs.twimg.com': () => new Response(JPG) });
  const content = new Content({ dir: dir(), log: quiet, fetch: w.fetcher, now: w.now, sleep: w.sleep, xUrl: 'https://x.test' });
  const link = (id: number): string => `https://x.com/a/status/${id}`;
  const first = await content.post(link(1));
  assert.ok(!first.ok && first.status === 503);
  assert.equal(w.calls.length, 1);
  // While it is left alone nothing goes out, for this post or another.
  assert.ok(!(await content.post(link(1))).ok);
  assert.ok(!(await content.post(link(2))).ok);
  assert.equal(w.calls.length, 1);
  assert.equal(content.status().x.pausedFor, 60_000);
  w.advance(60_001);
  assert.ok(!(await content.post(link(1))).ok);
  assert.equal(w.calls.length, 2);
  assert.equal(content.status().x.pausedFor, 120_000);
  w.advance(120_001);
  refuse = false;
  assert.ok((await content.post(link(1))).ok);
  assert.equal(content.status().x.pausedFor, 0);

  const t = new Throttle(1000, w.now, w.sleep);
  assert.equal(t.refused(900), 900_000);
  assert.equal(t.refused(null), 120_000);
  for (let i = 0; i < 10; i++) t.refused(null);
  assert.equal(t.refused(null), 3_600_000);
  t.answered();
  assert.equal(t.refused(null), 60_000);
});

test("an idea is read from TradingView's own endpoint, once", async () => {
  const read = ideaFromApi(idea, 'https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G/');
  assert.ok(read);
  assert.equal(read.uuid, 'tFDUEJ8G');
  assert.equal(read.name, 'BITCOIN: Pullback While Major Triangle-Fractal is Still Intact!');
  assert.equal(read.createdAt, 1794922411);
  assert.equal(read.direction, 0);
  assert.equal(read.username, 'VincePrince');
  assert.deepEqual(read.badges, ['pro:pro_premium_expert']);
  assert.equal(read.avatarUrl, 'https://s3.tradingview.com/userpics/5018240-42a5.png');
  assert.equal(read.url, 'https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G-BITCOIN-Pullback-While-Major-Triangle-Fractal-is-Still-Intact/');
  assert.equal(ideaFromApi({ detail: 'Not found.' }, 'x'), null);
  const letter = ideaFromApi({ ...idea, direction: 2, user: { ...idea.user, avatars: { small: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E' } } }, 'x');
  assert.ok(letter && letter.direction === 2 && letter.avatarUrl === null && letter.avatarData === 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E');

  const folder = dir();
  const w = world({ '/api/v1/ideas/tFDUEJ8G/': () => json(idea), 's3.tradingview.com': () => new Response(PNG) });
  const content = new Content({ dir: folder, log: quiet, fetch: w.fetcher, now: w.now, sleep: w.sleep, ideasUrl: 'https://tv.test' });
  const link = 'https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G-BITCOIN-Pullback-While-Major-Triangle-Fractal-is-Still-Intact/';
  const a = await content.idea(link);
  assert.ok(a.ok && a.value.avatar === `${createHash('sha256').update(PNG).digest('hex')}.png`);
  assert.deepEqual(w.calls, ['https://tv.test/api/v1/ideas/tFDUEJ8G/', 'https://s3.tradingview.com/userpics/5018240-42a5.png']);
  assert.ok((await content.idea('https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G/')).ok);
  assert.ok((await new Content({ dir: folder, log: quiet, fetch: w.fetcher, ideasUrl: null }).idea(link)).ok);
  assert.equal(w.calls.length, 2);
  const bad = await content.idea('https://www.tradingview.com/symbols/BTCUSD/');
  assert.ok(!bad.ok && bad.status === 400);
});

test('which links are a post or an idea, and which badge an author shows', () => {
  assert.ok(isPostUrl('https://twitter.com/tradingview/status/1464957065621872641?s=20'));
  assert.ok(isPostUrl('https://mobile.x.com/a/status/1'));
  assert.ok(isPostUrl('https://x.com/tradingview'));
  assert.ok(!isPostUrl('http://x.com/a/status/1'));
  assert.ok(!isPostUrl('https://notx.com/a/status/1'));
  assert.ok(!isPostUrl('https://x.com.evil.example/a/status/1'));
  assert.equal(postId('https://x.com/a/status/123?s=20'), '123');
  assert.equal(postId('https://x.com/a/status/123/photo/1'), '123');
  assert.equal(postId('https://x.com/a'), null);
  assert.ok(isIdeaUrl('https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G-BITCOIN-Pullback/'));
  assert.ok(isIdeaUrl('https://in.tradingview.com/chart/BTCUSD/tFDUEJ8G/'));
  assert.ok(!isIdeaUrl('https://www.tradingview.com/chart/tFDUEJ8G/'));
  assert.ok(!isIdeaUrl('https://tradingview.com.evil.example/chart/BTCUSD/tFDUEJ8G/'));
  assert.equal(ideaId('https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G-BITCOIN-Pullback/'), 'tFDUEJ8G');
  assert.deepEqual(ideaBadge(['pro:pro_premium_expert']), { name: 'pro:pro_premium_expert', text: 'ULTIMATE', shape: 'trapezoid', kind: 'paid' });
  assert.equal(ideaBadge(['pro:pro'])?.text, 'ESSENTIAL');
  assert.equal(ideaBadge(['pro:pro_realtime'])?.text, 'PLUS');
  assert.equal(ideaBadge(['pro:pro_premium'])?.text, 'PREMIUM');
  assert.equal(ideaBadge(['prof:pro_expert'])?.text, 'EXPERT');
  assert.equal(ideaBadge(['pro:pro_premium_trial'])?.kind, 'trial');
  // An Ultimate trial is drawn as the paid plan.
  assert.deepEqual([ideaBadge(['pro:pro_premium_expert_trial'])?.text, ideaBadge(['pro:pro_premium_expert_trial'])?.kind], ['ULTIMATE', 'paid']);
  assert.deepEqual([ideaBadge(['moderator'])?.text, ideaBadge(['moderator'])?.shape], ['MOD', 'rectangle']);
  assert.equal(ideaBadge(['pine_wizard'])?.text, 'WIZARD');
  // A broker's badge goes before a plan's.
  assert.equal(ideaBadge(['pro:pro_premium', 'broker:gold'])?.kind, 'gold');
  assert.equal(ideaBadge(['broker_extra:featured'])?.text, 'FEATURED');
  assert.equal(ideaBadge([]), null);
  assert.equal(ideaBadge(['something:new']), null);
});

test('over HTTP: an image goes up as it is and comes back for good', async () => {
  const content = new Content({ dir: dir(), log: quiet, maxBytes: 4096, xUrl: null, ideasUrl: null });
  const cors = { 'access-control-allow-origin': 'http://127.0.0.1:3004' };
  const server = createServer((req, res) => {
    const [path, query = ''] = (req.url ?? '/').split('?');
    void content.handle(req, res, req.method ?? 'GET', path, new URLSearchParams(query), cors).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const up = await fetch(`${base}/api/images`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG });
    assert.equal(up.status, 201);
    const made = (await up.json()) as { id: string; url: string };
    assert.match(made.id, /^[0-9a-f]{64}\.png$/);
    assert.equal((await fetch(`${base}/api/images`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG })).status, 200);
    const got = await fetch(`${base}${made.url}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.equal(got.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(got.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3004');
    assert.equal(got.headers.get('vary'), 'Origin');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
    const etag = got.headers.get('etag') ?? '';
    const cached = await fetch(`${base}${made.url}`, { headers: { 'if-none-match': etag } });
    assert.equal(cached.status, 304);
    assert.equal((await fetch(`${base}${made.url}`, { method: 'HEAD' })).headers.get('content-length'), String(PNG.length));
    assert.equal((await fetch(`${base}/api/images/${'0'.repeat(64)}.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/images/..%2F..%2Fetc%2Fpasswd`)).status, 404);
    assert.equal((await fetch(`${base}/api/images`, { method: 'POST', headers: { 'content-type': 'text/html' }, body: '<html>' })).status, 415);
    assert.equal((await fetch(`${base}/api/images`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.alloc(5000)]) })).status, 413);
    assert.equal((await fetch(`${base}/api/posts?url=${encodeURIComponent('https://example.com')}`)).status, 400);
    assert.equal((await fetch(`${base}/api/ideas?url=${encodeURIComponent('https://www.tradingview.com/chart/BTCUSD/tFDUEJ8G/')}`)).status, 503);
    assert.equal(content.status().uploads, 1);
  } finally {
    server.close();
  }
});
