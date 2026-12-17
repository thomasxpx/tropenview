import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { APP_CSP, COOKIE, Gate, SECURE_COOKIE, isLanHost } from '../gate.ts';
import { Invites, TOKEN_RE, hashToken } from '../invites.ts';

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

const SECRET = 'the-gate-proof';
const APP_JS = `console.log("app");${'/* padding so that the file is worth compressing */'.repeat(60)}`;

/** A stand-in for the box service: records what reaches it. */
async function upstream(name = 'service') {
  const seen: Seen[] = [];
  const streams = { open: 0 };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (req.url?.startsWith('/api/events')) {
        streams.open++;
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
        res.write(`event: hello\ndata: {"client":"c1"}\n\n`);
        res.on('close', () => streams.open--);
        return;
      }
      if (req.url?.startsWith('/api/shared')) {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*', 'x-internal': 'do-not-pass' });
        res.end('png');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ name, got: chunks.reduce((n, c) => n + c.length, 0) }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  return { seen, streams, url: `http://127.0.0.1:${port}`, close: () => server.close() && server.closeAllConnections() };
}

async function rig(options: Partial<ConstructorParameters<typeof Gate>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'openview-gate-'));
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(dist, 'sub'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>OpenView</title><div id="root"></div><script type="module" src="./assets/app-abc123.js"></script>');
  writeFileSync(join(dist, 'assets', 'app-abc123.js'), APP_JS);
  writeFileSync(join(dist, '.secret'), 'hidden');
  writeFileSync(join(dir, 'outside.txt'), 'outside the app');
  const file = join(dir, 'invites.json');
  const cli = new Invites(file);
  const service = await upstream();
  const lines: string[] = [];
  const gate = new Gate({ invites: new Invites(file), staticDir: dist, upstream: service.url, secret: SECRET, log: (line) => lines.push(line), ...options });
  await new Promise<void>((done) => gate.server.listen(0, '127.0.0.1', done));
  const port = (gate.server.address() as { port: number }).port;
  /** One request, with every header in the test's hands (the Host a browser on the LAN or on the internet would send). */
  const ask = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Answer> =>
    new Promise((done, fail) => {
      const req = request({ host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers: { host: `192.168.1.100:${port}`, ...init.headers } }, (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          done({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString('utf8') });
        });
        res.on('error', fail);
      });
      req.on('error', fail);
      req.end(init.body);
    });
  return {
    dir,
    dist,
    file,
    cli,
    gate,
    service,
    lines,
    port,
    ask,
    lanHost: `192.168.1.100:${port}`,
    close: () => {
      gate.close();
      service.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const cookieOf = (answer: Answer): string => String(answer.headers['set-cookie']?.[0] ?? '');

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

test('invites: a 32 byte token shown once, its hash on the box, revoked by id or label, the file for its owner only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openview-invites-'));
  try {
    const file = join(dir, 'state', 'invites.json');
    let now = 1_800_000_000_000;
    const invites = new Invites(file, () => now);
    assert.deepEqual(invites.list(), []);
    const { invite, token } = invites.add('sample', { owner: true });
    assert.match(token, TOKEN_RE);
    assert.equal(Buffer.from(token, 'base64url').length, 32);
    assert.equal(invite.hash, hashToken(token).toString('hex'));
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(token), 'the token is not in the file');
    assert.ok(text.includes(invite.hash));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const friend = invites.add('friend-1');
    assert.notEqual(friend.token, token);
    assert.equal(invites.list().length, 2);

    // Another process (the gate) reads the same file.
    const gateSide = new Invites(file, () => now);
    assert.equal(gateSide.verify(token)?.id, invite.id);
    assert.equal(gateSide.verify(token)?.owner, true);
    assert.equal(gateSide.verify(friend.token)?.label, 'friend-1');
    assert.equal(gateSide.verify(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`), null);
    assert.equal(gateSide.verify(''), null);
    assert.equal(gateSide.verify(null), null);
    assert.equal(gateSide.verify('x'.repeat(5000)), null);
    assert.equal(gateSide.verify(invite.hash), null, 'the hash on the box is not a token');

    // Last seen is written back without undoing what the CLI did meanwhile.
    now += 5000;
    gateSide.seen(invite.id);
    const third = invites.add('friend-2');
    gateSide.flushSeen();
    const after = new Invites(file).list();
    assert.equal(after.length, 3);
    assert.equal(after.find((i) => i.id === invite.id)?.lastSeen, now);
    assert.equal(after.find((i) => i.id === third.invite.id)?.lastSeen, null);

    // Revoked by label: the link is dead, the row stays for the list until it is pruned.
    assert.equal(invites.revoke('friend-1')?.id, friend.invite.id);
    assert.equal(invites.revoke('friend-1'), null, 'it is not live any more');
    assert.equal(new Invites(file).verify(friend.token), null);
    assert.equal(new Invites(file).verify(token)?.id, invite.id);
    assert.equal(invites.revoke(invite.id)?.label, 'sample');
    assert.equal(new Invites(file).verify(token), null);
    assert.equal(invites.list().filter((i) => i.revoked !== null).length, 2);
    assert.equal(invites.prune(), 2);
    assert.deepEqual(new Invites(file).list().map((i) => i.label), ['friend-2']);
    assert.throws(() => invites.add('  '));
    assert.throws(() => invites.add('x', { upstream: 'http://evil.example:80' }));
    const check = invites.add('check', { upstream: 'http://127.0.0.1:3012' });
    assert.equal(check.invite.upstream, 'http://127.0.0.1:3012');
    // One link taken out for good, the others as they were (what a check does with the link it made for itself).
    assert.equal(new Invites(file).verify(check.token)?.id, check.invite.id);
    assert.equal(invites.remove(check.invite.id), true);
    assert.equal(invites.remove(check.invite.id), false);
    assert.equal(new Invites(file).verify(check.token), null);
    assert.deepEqual(new Invites(file).list().map((i) => i.label), ['friend-2']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('which names are the LAN', () => {
  for (const host of ['192.168.1.100:3020', '192.168.1.100', '10.0.0.5:80', '172.16.3.3', '127.0.0.1:3020', 'localhost:3020', '[::1]:3020']) assert.ok(isLanHost(host), host);
  for (const host of ['openview.example', 'openview.example:443', '8.8.8.8', '172.32.0.1', '192.169.1.1', 'sample.trycloudflare.com', '', undefined]) assert.ok(!isLanHost(host), String(host));
});

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

test('without a valid invite cookie every address answers the same bare 404, and nothing reaches the service', async () => {
  const r = await rig();
  try {
    const { token } = r.cli.add('sample');
    const wrong = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    const answers: Answer[] = [];
    for (const path of ['/', '/index.html', '/assets/app-abc123.js', '/api/health', '/api/alerts', '/api/events', '/api/account/enter', '/i/', `/i/${wrong}`, '/i/short', '/robots.txt', '/favicon.ico', '/anything/else?x=1']) {
      answers.push(await r.ask(path));
    }
    answers.push(await r.ask('/api/account/create', { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://${r.lanHost}` }, body: '{}' }));
    answers.push(await r.ask('/', { headers: { cookie: `${COOKIE}=${wrong}` } }));
    answers.push(await r.ask('/', { headers: { cookie: `${COOKIE}=` } }));
    answers.push(await r.ask('/', { headers: { cookie: `other=1; ${SECURE_COOKIE}=${token}` } }), await r.ask(`/i/${token}`, { method: 'POST' }));
    const first = answers[0];
    assert.equal(first.status, 404);
    for (const a of answers) {
      assert.equal(a.status, 404);
      assert.equal(a.text, first.text, 'the same body whatever was asked');
      const { date: _d1, ...h1 } = a.headers;
      const { date: _d2, ...h2 } = first.headers;
      assert.deepEqual(h1, h2, 'and the same headers');
      assert.equal(a.headers['set-cookie'], undefined);
    }
    assert.ok(!/openview/i.test(first.text) && !/openview/i.test(JSON.stringify(first.headers)), 'nothing says what this is');
    assert.equal(first.headers['cache-control'], 'no-store');
    assert.equal(first.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.service.seen.length, 0, 'the service never heard of any of it');
    // On the LAN the secure cookie's name opens nothing (it is the internet's), though the token is right.
    assert.equal((await r.ask('/', { headers: { cookie: `${SECURE_COOKIE}=${token}` } })).status, 404);
    assert.ok(!r.lines.join('\n').includes(token) && !r.lines.join('\n').includes(wrong), 'no log line holds a token');
  } finally {
    r.close();
  }
});

test('the invite link sets the cookie and redirects to /; the cookie then opens the app with its security headers', async () => {
  const r = await rig({ publicUrl: 'https://openview.example' });
  try {
    const { invite, token } = r.cli.add('sample');

    // On the LAN (plain http, the box's own address): a cookie that is not marked Secure, since a browser would not keep it.
    const lan = await r.ask(`/i/${token}`);
    assert.equal(lan.status, 303);
    assert.equal(lan.headers.location, '/');
    assert.equal(lan.headers['referrer-policy'], 'no-referrer');
    assert.equal(lan.headers['cache-control'], 'no-store');
    assert.equal(cookieOf(lan), `${COOKIE}=${token}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax`);
    assert.equal(lan.headers['strict-transport-security'], undefined);

    // From the internet (the address the tunnel gives it): Secure, HttpOnly, SameSite=Lax, bound to the host.
    const net = await r.ask(`/i/${token}`, { headers: { host: 'openview.example' } });
    assert.equal(net.status, 303);
    assert.equal(cookieOf(net), `${SECURE_COOKIE}=${token}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`);
    assert.equal(net.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
    // Through a proxy on this box under any other name: the internet as well.
    const proxied = await r.ask(`/i/${token}`, { headers: { host: 'whatever.trycloudflare.com', 'x-forwarded-proto': 'https', 'cf-connecting-ip': '203.0.113.9' } });
    assert.match(cookieOf(proxied), /^__Host-ov_invite=.*; Secure; SameSite=Lax$/);
    // The LAN's cookie opens nothing from the internet.
    assert.equal((await r.ask('/', { headers: { host: 'openview.example', cookie: `${COOKIE}=${token}` } })).status, 404);

    const page = await r.ask('/', { headers: { host: 'openview.example', cookie: `${SECURE_COOKIE}=${token}` } });
    assert.equal(page.status, 200);
    assert.match(page.text, /<title>OpenView<\/title>/);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(page.headers['content-security-policy'], APP_CSP);
    assert.match(APP_CSP, /script-src 'self'(;|$)/);
    assert.ok(!/unsafe-eval/.test(APP_CSP) && /frame-ancestors 'none'/.test(APP_CSP) && /object-src 'none'/.test(APP_CSP));
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(page.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
    assert.equal(page.headers['cache-control'], 'private, no-cache');
    assert.match(cookieOf(page), /^__Host-ov_invite=/, 'a visit renews the cookie');
    assert.equal((await r.ask('/index.html', { headers: { cookie: `${COOKIE}=${token}` } })).status, 200);

    assert.ok(r.lines.some((l) => l.includes(`invite ${invite.id} (sample) opened`)));
    assert.ok(!r.lines.join('\n').includes(token));
    r.gate.close();
    assert.equal(new Invites(r.file).list()[0].lastSeen !== null, true, 'the invite was seen');
  } finally {
    r.close();
  }
});

test('the files: only what is in dist, never a directory, a hidden file or a path out of it; never kept by a shared cache', async () => {
  const r = await rig();
  try {
    const { token } = r.cli.add('sample');
    const cookie = `${COOKIE}=${token}`;
    const get = (path: string, headers: Record<string, string> = {}) => r.ask(path, { headers: { cookie, ...headers } });

    const js = await get('/assets/app-abc123.js');
    assert.equal(js.status, 200);
    assert.equal(js.text, APP_JS);
    assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(js.headers['cache-control'], 'private, max-age=31536000, immutable');
    assert.match(String(js.headers.vary), /Cookie/);
    const br = await get('/assets/app-abc123.js', { 'accept-encoding': 'gzip, deflate, br' });
    assert.equal(br.headers['content-encoding'], 'br');
    assert.ok(br.body.length < APP_JS.length / 4);
    assert.equal(brotliDecompressSync(br.body).toString('utf8'), APP_JS);
    const gz = await get('/assets/app-abc123.js', { 'accept-encoding': 'gzip' });
    assert.equal(gunzipSync(gz.body).toString('utf8'), APP_JS);
    const again = await get('/assets/app-abc123.js', { 'if-none-match': String(js.headers.etag) });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
    const head = await r.ask('/assets/app-abc123.js', { method: 'HEAD', headers: { cookie } });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);

    for (const path of [
      '/assets/', '/assets', '/sub', '/sub/', '/.secret', '/assets/.hidden', '/../outside.txt', '/assets/../../outside.txt', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/assets/%2e%2e/%2e%2e/outside.txt',
      '/%00', '/index.html%00.js', '/nothing.js', '/invites.json', '//etc/passwd', '/assets\\..\\..\\outside.txt', '/%',
    ]) {
      const a = await get(path);
      assert.equal(a.status, 404, path);
      assert.ok(!a.text.includes('outside the app') && !a.text.includes('hidden') && !a.text.includes('app-abc123'), `${path} shows nothing`);
    }
    assert.equal((await r.ask('/index.html', { method: 'POST', headers: { cookie } })).status, 405);
    assert.equal((await r.ask('/index.html', { method: 'DELETE', headers: { cookie } })).status, 405);
  } finally {
    r.close();
  }
});

test('the API goes to the service under the same origin: with the gate\'s proof and the invite, without the cookie', async () => {
  const other = await upstream('throw-away');
  const r = await rig();
  try {
    const { invite, token } = r.cli.add('friend-1');
    const mine = r.cli.add('sample', { owner: true });
    const check = r.cli.add('check', { upstream: other.url });
    const cookie = `${COOKIE}=${token}`;

    // (A request that carries a proxy's headers is the internet's: it needs the internet's cookie.)
    const got = await r.ask('/api/alerts?code=123456&x=1', {
      headers: {
        cookie: `a=b; ${SECURE_COOKIE}=${token}`,
        'x-openview-code': '123456',
        // What a visitor might send to pass for the gate, another invite, or the box's own CLI.
        'x-openview-gate': 'forged',
        'x-openview-invite': 'forged',
        'x-openview-invite-owner': '1',
        'x-openview-admin': 'forged',
        'x-forwarded-for': '10.9.9.9',
        authorization: 'Bearer x',
      },
    });
    assert.equal(got.status, 200);
    assert.equal(r.service.seen.length, 1);
    const seen = r.service.seen[0];
    assert.equal(seen.url, '/api/alerts?code=123456&x=1');
    assert.equal(seen.headers['x-openview-gate'], SECRET);
    assert.equal(seen.headers['x-openview-invite'], invite.id);
    assert.equal(seen.headers['x-openview-invite-owner'], undefined);
    assert.equal(seen.headers['x-openview-code'], '123456');
    assert.equal(seen.headers.cookie, undefined, 'the invite token stays at the gate');
    assert.equal(seen.headers['x-openview-admin'], undefined);
    assert.equal(seen.headers['x-forwarded-for'], undefined);
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(got.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.equal(got.headers['cache-control'], 'no-store');

    // The owner's invite says so; an invite of the checks reaches its own throw-away service.
    await r.ask('/api/account', { headers: { cookie: `${COOKIE}=${mine.token}` } });
    assert.equal(r.service.seen[1].headers['x-openview-invite-owner'], '1');
    assert.equal(r.service.seen[1].headers['x-openview-invite'], mine.invite.id);
    const elsewhere = await r.ask('/api/alerts', { headers: { cookie: `${COOKIE}=${check.token}` } });
    assert.equal(JSON.parse(elsewhere.text).name, 'throw-away');
    assert.equal(other.seen.length, 1);
    assert.equal(r.service.seen.length, 2);

    // What the service marks public is private once it passed here; its other headers stay behind.
    const shared = await r.ask('/api/shared', { headers: { cookie } });
    assert.equal(shared.headers['cache-control'], 'private, max-age=60');
    assert.equal(shared.headers['access-control-allow-origin'], undefined);
    assert.equal(shared.headers['x-internal'], undefined);
    assert.equal(shared.headers['content-type'], 'image/png');

    // The box's own commands are not passed on, whoever asks.
    const before = r.service.seen.length;
    assert.equal((await r.ask('/api/admin/accounts', { headers: { cookie } })).status, 404);
    assert.equal((await r.ask('/api/admin', { headers: { cookie } })).status, 404);
    assert.equal((await r.ask('/api/admin/accounts/abcd', { method: 'DELETE', headers: { cookie, origin: `http://${r.lanHost}` } })).status, 404);
    assert.equal(r.service.seen.length, before);

    // A change must come from the app's own page.
    const post = (headers: Record<string, string>, body = '{"a":1}') => r.ask('/api/alerts', { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body });
    assert.equal((await post({})).status, 403, 'no Origin: not a page of the app');
    assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ origin: `http://${r.lanHost}`, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-site' })).status, 403);
    assert.equal(r.service.seen.length, before);
    const ok = await post({ origin: `http://${r.lanHost}` });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).got, 7);
    assert.equal(r.service.seen.at(-1)?.body, '{"a":1}');
    assert.equal((await post({ origin: 'https://openview.example', 'sec-fetch-site': 'same-origin' })).status, 200);
    assert.equal((await r.ask('/api/alerts/x', { method: 'DELETE', headers: { cookie, origin: `http://${r.lanHost}` } })).status, 200);
    assert.equal((await r.ask('/api/alerts', { method: 'PATCH', headers: { cookie, origin: `http://${r.lanHost}` } })).status, 405);

    // A body larger than the path allows is not passed on.
    const sent = r.service.seen.length;
    const big = await post({ origin: `http://${r.lanHost}` }, 'x'.repeat(70_000));
    assert.equal(big.status, 413);
    assert.equal(r.service.seen.length, sent);
    const image = await r.ask('/api/images', { method: 'POST', headers: { cookie, origin: `http://${r.lanHost}`, 'content-type': 'image/png' }, body: Buffer.alloc(200_000, 1) });
    assert.equal(image.status, 200, 'an image may be larger than a JSON body');
    assert.equal(JSON.parse(image.text).got, 200_000);
  } finally {
    r.close();
    other.close();
  }
});

test('the event stream passes as it is written; a closed page closes the service\'s side; so many tabs per invite', async () => {
  const r = await rig({ limits: { streams: 2 } });
  try {
    const { token } = r.cli.add('sample');
    const open = () =>
      new Promise<{ first: string; close: () => void; status: number }>((done, fail) => {
        const req = request({ host: '127.0.0.1', port: r.port, path: '/api/events?code=123456', headers: { host: r.lanHost, cookie: `${COOKIE}=${token}` } }, (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            done({ first: '', close: () => req.destroy(), status: res.statusCode ?? 0 });
            return;
          }
          assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
          assert.equal(res.headers['x-accel-buffering'], 'no');
          res.once('data', (chunk: Buffer) => done({ first: chunk.toString('utf8'), close: () => req.destroy(), status: 200 }));
        });
        req.on('error', fail);
        req.end();
      });
    const one = await open();
    assert.match(one.first, /event: hello/, 'the first event arrived while the stream is still open');
    const two = await open();
    assert.equal(r.service.streams.open, 2);
    const three = await open();
    assert.equal(three.status, 429, 'a third tab of this invite waits');
    one.close();
    for (let i = 0; i < 100 && r.service.streams.open > 1; i++) await new Promise((x) => setTimeout(x, 10));
    assert.equal(r.service.streams.open, 1, 'the service\'s side of a closed stream ended');
    const four = await open();
    assert.equal(four.status, 200, 'and its place is free again');
    two.close();
    four.close();
  } finally {
    r.close();
  }
});

test('limits: requests a minute per invite, invite links tried a minute per address; a revoked invite is out at once', async () => {
  const r = await rig({ limits: { requestsPerMinute: 5, linksPerMinute: 3 } });
  try {
    const { token } = r.cli.add('sample');
    const friend = r.cli.add('friend-1');
    const cookie = `${COOKIE}=${token}`;
    for (let i = 0; i < 5; i++) assert.equal((await r.ask('/api/alerts', { headers: { cookie } })).status, 200);
    const over = await r.ask('/api/alerts', { headers: { cookie } });
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers['retry-after']) > 0);
    assert.equal((await r.ask('/', { headers: { cookie } })).status, 429, 'the app\'s files count too');
    assert.equal((await r.ask('/api/alerts', { headers: { cookie: `${COOKIE}=${friend.token}` } })).status, 200, 'another invite has its own count');

    // An address that tries links: after three in a minute not even the right one opens.
    const wrong = (n: number) => `${'A'.repeat(42)}${String.fromCharCode(66 + n)}`;
    for (let i = 0; i < 3; i++) assert.equal((await r.ask(`/i/${wrong(i)}`)).status, 404);
    assert.equal((await r.ask(`/i/${friend.token}`)).status, 404);

    // Revoked: the cookie the friend holds opens nothing from the next second on.
    assert.equal(r.cli.revoke('friend-1')?.label, 'friend-1');
    await new Promise((x) => setTimeout(x, 1100));
    assert.equal((await r.ask('/api/alerts', { headers: { cookie: `${COOKIE}=${friend.token}` } })).status, 404);
    assert.equal((await r.ask('/', { headers: { cookie: `${COOKIE}=${friend.token}` } })).status, 404);
  } finally {
    r.close();
  }
});

test('with LAN access switched off only the tunnel opens anything', async () => {
  const r = await rig({ lan: false, publicUrl: 'https://openview.example' });
  try {
    const { token } = r.cli.add('sample');
    assert.equal((await r.ask(`/i/${token}`)).status, 404);
    assert.equal((await r.ask('/', { headers: { cookie: `${COOKIE}=${token}` } })).status, 404);
    assert.equal((await r.ask(`/i/${token}`, { headers: { host: 'openview.example' } })).status, 303);
    assert.equal((await r.ask('/', { headers: { host: 'openview.example', cookie: `${SECURE_COOKIE}=${token}` } })).status, 200);
  } finally {
    r.close();
  }
});
