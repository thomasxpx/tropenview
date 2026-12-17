import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AlertDelivery } from '../../../src/shared/alerts.ts';
import { Accounts } from '../accounts.ts';
import { Content } from '../content.ts';
import { AlertsCore } from '../core.ts';
import { AlertsHttp, isLocalAddress, symbolRefusalFor } from '../http.ts';
import type { Saved } from '../store.ts';
import { Telegram } from '../telegram.ts';

const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
const KEY = Buffer.alloc(32, 5);
const OWNER_CHAT = '1234567890';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(64, 3)]);

const alert = (patch: object = {}) => ({
  symbol: 'BTCUSDT',
  ticker: 'BTCUSDT',
  exchange: 'Binance',
  precision: 2,
  interval: '1m',
  condition: 'cross_up',
  value: 65000,
  trigger: 'once',
  chats: [],
  ...patch,
});

/** The service as main.ts wires it, on a free port, with a Telegram that answers from the test. */
async function stack(options: { saved?: Saved | null; limits?: ConstructorParameters<typeof AlertsHttp>[0]['limits']; accountLimits?: ConstructorParameters<typeof Accounts>[0]['limits'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'openview-online-'));
  const clock = { now: T0 };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  /** What the bot was asked to send, in order. */
  const sent: Array<{ chatId: string; text: string }> = [];
  const telegram = new Telegram({
    token: '999:the-bot-token',
    dryRunChats: ['0'],
    log,
    minGapMs: 0,
    fetchImpl: (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (String(url).endsWith('/getChat')) {
        if (body.chat_id === '-404') return new Response(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }), { status: 400 });
        return new Response(JSON.stringify({ ok: true, result: { id: body.chat_id, title: `Chat ${body.chat_id}`, type: 'group' } }));
      }
      sent.push({ chatId: String(body.chat_id), text: String(body.text) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    }) as unknown as typeof fetch,
  });
  const accounts = new Accounts({ dir: join(dir, 'accounts'), key: KEY, log, now: () => clock.now, ownerChatId: OWNER_CHAT, limits: options.accountLimits });
  let disk: Saved | null = options.saved ?? null;
  let http: AlertsHttp | null = null;
  const core = new AlertsCore({
    load: () => disk,
    save: (data) => {
      disk = JSON.parse(JSON.stringify(data));
    },
    send: (chatId, text, done) => telegram.send(chatId, text, done),
    now: () => clock.now,
    appUrl: 'https://openview.example',
    log,
    onChange: () => http?.broadcastState(),
    onFired: (entry) => http?.broadcastFired(entry),
    chatAllowed: (account, chatId) => account === null || accounts.chatVerified(account, chatId),
    symbolRefusal: (account, symbol) => symbolRefusalFor(accounts, account, symbol),
    maxPerAccount: accounts.limits.alerts,
  });
  const adopt = (id: string) => {
    accounts.grandfather(id, core.unownedChats());
    core.adopt(id);
  };
  accounts.onOwner((owner) => adopt(owner.id));
  accounts.onRemoved((id) => {
    core.removeAccount(id);
    http?.dropAccount(id);
  });
  http = new AlertsHttp({
    core,
    telegram,
    feeds: null,
    accounts,
    origins: ['http://192.168.1.100:3000'],
    defaultChatId: OWNER_CHAT,
    dryRunChats: ['0'],
    startedAt: T0,
    log,
    gateSecret: Accounts.gateSecret(KEY),
    adminSecret: Accounts.adminSecret(KEY),
    publicUrl: 'https://openview.example',
    now: () => clock.now,
    limits: options.limits,
  });
  http.setContent(new Content({ dir: join(dir, 'content'), log, xUrl: null, ideasUrl: null }));
  const web = http;
  await new Promise<void>((done) => web.server.listen(0, '127.0.0.1', done));
  const port = (web.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  interface Init {
    code?: string | null;
    /** Through the gate, under this invite id. */
    invite?: string;
    ownerInvite?: boolean;
    headers?: Record<string, string>;
    raw?: Buffer;
  }
  const call = async (method: string, path: string, body?: unknown, init: Init = {}) => {
    const headers: Record<string, string> = { ...(init.code ? { 'x-openview-code': init.code } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers };
    if (init.invite) Object.assign(headers, { 'x-openview-gate': Accounts.gateSecret(KEY), 'x-openview-invite': init.invite, ...(init.ownerInvite ? { 'x-openview-invite-owner': '1' } : {}) });
    const res = await fetch(base + path, { method, headers, body: init.raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  /** An account made from the LAN (the first one is the owner's) or through an invite. */
  const account = async (invite?: string, ownerInvite = false): Promise<string> => {
    const made = await call('POST', '/api/account/create', {}, { invite, ownerInvite });
    assert.equal(made.status, 201, made.text);
    return made.json.code as string;
  };
  /** An open event stream: what arrived so far, and a wait for a text to arrive. */
  const stream = async (code: string, invite?: string) => {
    const res = await fetch(`${base}/api/events?code=${code}`, { headers: invite ? { 'x-openview-gate': Accounts.gateSecret(KEY), 'x-openview-invite': invite } : {} });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const s = { buffer: '', closed: false };
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) break;
        s.buffer += decoder.decode(value, { stream: true });
      }
      s.closed = true;
    })();
    const until = async (needle: string, ms = 2000) => {
      const deadline = Date.now() + ms;
      while (!s.buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`no "${needle}" in the stream: ${s.buffer.slice(-300)}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until('event: hello');
    const client = JSON.parse(/event: hello\ndata: (.*)\n/.exec(s.buffer)![1]).client as string;
    return { s, until, client, close: () => reader.cancel().catch(() => undefined) };
  };
  return {
    dir,
    clock,
    lines,
    sent,
    telegram,
    accounts,
    core,
    http: web,
    base,
    port,
    call,
    account,
    stream,
    disk: () => disk,
    close: () => {
      web.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('every call is somebody\'s: without a code only a new code or entering one; a wrong code opens nothing', async () => {
  const s = await stack();
  try {
    for (const [method, path] of [['GET', '/api/alerts'], ['POST', '/api/alerts'], ['DELETE', '/api/log'], ['GET', '/api/sync'], ['POST', '/api/sync'], ['GET', '/api/account'], ['POST', '/api/telegram/verify'], ['GET', '/api/images/x'], ['POST', '/api/images'], ['GET', '/api/posts?url=x']] as const) {
      const out = await s.call(method, path, method === 'POST' ? {} : undefined);
      assert.equal(out.status, 401, `${method} ${path}`);
      assert.equal(out.json.code, 'code');
    }
    const code = await s.account();
    assert.match(code, /^\d{6}$/);
    const entered = await s.call('POST', '/api/account/enter', { code });
    assert.equal(entered.status, 200);
    assert.equal(entered.json.account.owner, true, 'the first account made from the LAN is the owner\'s');
    assert.equal(entered.json.account.keys, 0);
    assert.equal(entered.json.account.publicUrl, 'https://openview.example');
    assert.equal((await s.call('POST', '/api/account/enter', { code: `${code.slice(0, 3)} ${code.slice(3)}` })).status, 200, 'typed with a space');
    const wrong = code === '000001' ? '000002' : '000001';
    assert.equal((await s.call('POST', '/api/account/enter', { code: wrong })).status, 401);
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: wrong })).status, 401);
    assert.equal((await s.call('GET', `/api/alerts?code=${wrong}`)).status, 401);
    const mine = await s.call('GET', '/api/alerts', undefined, { code });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.json.alerts, []);
    assert.equal(mine.json.config.defaultChatId, OWNER_CHAT);
    assert.equal(mine.json.config.owner, true);
    assert.equal((await s.call('GET', `/api/alerts?code=${code}`)).status, 200, 'the code may ride in the address (the event stream, an image)');
    // The box's health stays readable on the LAN, and says nothing of codes.
    const health = await s.call('GET', '/api/health');
    assert.equal(health.json.accounts, 1);
    assert.ok(!health.text.includes(code));
    assert.ok(!s.lines.join('\n').includes(code), 'no log line holds a code');
    assert.ok(!JSON.stringify(s.accounts.list()).includes(code));
  } finally {
    s.close();
  }
});

test('two accounts do not see or touch each other\'s alerts, log, setup or images', async () => {
  const s = await stack();
  try {
    const a = await s.account();
    const b = await s.account('friend1');
    const idA = s.accounts.idOf(a);

    const made = await s.call('POST', '/api/alerts', alert({ name: 'A watches' }), { code: a });
    assert.equal(made.status, 201);
    assert.equal(made.json.account, idA);
    const id = made.json.id as string;
    assert.deepEqual((await s.call('GET', '/api/alerts', undefined, { code: b, invite: 'friend1' })).json.alerts, []);
    // B names A's alert by its id: for B it does not exist.
    for (const [method, path, body] of [['PUT', `/api/alerts/${id}`, alert({ value: 1 })], ['DELETE', `/api/alerts/${id}`, undefined], ['POST', `/api/alerts/${id}/stop`, {}], ['POST', `/api/alerts/${id}/restart`, {}]] as const) {
      const out = await s.call(method, path, body, { code: b, invite: 'friend1' });
      assert.equal(out.status, 404, `${method} ${path}`);
    }
    assert.equal(s.core.get(id)?.value, 65000);
    assert.equal(s.core.get(id)?.status, 'active');
    // B sends an alert under A's id: it gets one of its own, A's is as it was.
    const copy = await s.call('POST', '/api/alerts', alert({ id, value: 5 }), { code: b, invite: 'friend1' });
    assert.equal(copy.status, 201);
    assert.notEqual(copy.json.id, id);
    assert.equal(s.core.get(id)?.value, 65000);

    // A's alert fires: A's log has it, B's does not; B clearing its log leaves A's.
    s.core.tick('BTCUSDT', 64990, T0);
    s.core.tick('BTCUSDT', 65010, T0 + 1000);
    const logA = (await s.call('GET', '/api/alerts', undefined, { code: a })).json.log;
    assert.equal(logA.length, 1);
    assert.equal(logA[0].name, 'A watches');
    assert.deepEqual((await s.call('GET', '/api/alerts', undefined, { code: b, invite: 'friend1' })).json.log, []);
    assert.equal((await s.call('DELETE', '/api/log', undefined, { code: b, invite: 'friend1' })).status, 200);
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: a })).json.log.length, 1);

    // The setup: each account has its own keys, also under the same name.
    assert.equal((await s.call('POST', '/api/sync', { changes: [{ k: 'openview_watchlists_v3', v: T0, s: '{"A":1}' }, { k: 'openview_alpaca_keys_v1', v: T0, s: '{"keyId":"AKEY","secret":"ASECRET"}' }] }, { code: a })).json.rev, 2);
    assert.deepEqual((await s.call('GET', '/api/sync?since=0', undefined, { code: b, invite: 'friend1' })).json.changes, []);
    assert.equal((await s.call('POST', '/api/sync', { changes: [{ k: 'openview_watchlists_v3', v: T0 - 50_000, s: '{"B":1}' }] }, { code: b, invite: 'friend1' })).json.results[0].ok, true, 'an older version of B\'s is not measured against A\'s');
    const pulledA = (await s.call('GET', '/api/sync?since=0', undefined, { code: a })).json.changes;
    assert.deepEqual(pulledA.map((c: { k: string; s: string }) => [c.k, c.s]), [['openview_alpaca_keys_v1', '{"keyId":"AKEY","secret":"ASECRET"}'], ['openview_watchlists_v3', '{"A":1}']]);
    assert.deepEqual((await s.call('GET', '/api/sync?since=0', undefined, { code: b, invite: 'friend1' })).json.changes.map((c: { s: string }) => c.s), ['{"B":1}']);
    assert.notEqual((await s.call('GET', '/api/account', undefined, { code: a })).json.account.epoch, (await s.call('GET', '/api/account', undefined, { code: b, invite: 'friend1' })).json.account.epoch);

    // An image is read by who sent it. For anyone else its address does not exist.
    const up = await s.call('POST', '/api/images', undefined, { code: a, raw: PNG, headers: { 'content-type': 'image/png' } });
    assert.equal(up.status, 201, up.text);
    const image = up.json.id as string;
    const own = await fetch(`${s.base}/api/images/${image}?code=${a}`);
    assert.equal(own.status, 200);
    assert.match(own.headers.get('cache-control') ?? '', /^private/);
    assert.equal(Buffer.from(await own.arrayBuffer()).equals(PNG), true);
    assert.equal((await s.call('GET', `/api/images/${image}`, undefined, { code: b, invite: 'friend1' })).status, 404);
    assert.equal((await s.call('GET', `/api/images/${image}`)).status, 401, 'and without a code not even that');
    // B sends the very same bytes: now it is B's too.
    assert.equal((await s.call('POST', '/api/images', undefined, { code: b, invite: 'friend1', raw: PNG, headers: { 'content-type': 'image/png' } })).status, 200);
    assert.equal((await s.call('GET', `/api/images/${image}`, undefined, { code: b, invite: 'friend1' })).status, 200);
  } finally {
    s.close();
  }
});

test('an alert of one account cannot be sent to another account\'s chat; a chat is proved with the check the bot sends there', async () => {
  const s = await stack();
  try {
    const a = await s.account();
    const b = await s.account('friend1');
    const B = { code: b, invite: 'friend1' };

    // The box's default chat is the owner's: B can neither use it nor ask for a check there (no message goes out).
    const stolen = await s.call('POST', '/api/alerts', alert({ chats: [OWNER_CHAT] }), B);
    assert.equal(stolen.status, 403);
    assert.match(stolen.json.error, /not verified for this account/);
    assert.equal((await s.call('POST', '/api/telegram/verify', { chatId: OWNER_CHAT }, B)).status, 403);
    assert.equal(s.sent.length, 0);
    assert.equal((await s.call('GET', '/api/alerts', undefined, B)).json.config.defaultChatId, null, 'B has no chat yet');
    assert.deepEqual((await s.call('GET', '/api/alerts', undefined, B)).json.alerts, []);
    // What Telegram knows of a chat is not told about a chat that is not B's.
    const peek = await s.call('POST', '/api/telegram/check', { chatId: OWNER_CHAT }, B);
    assert.equal(peek.json.ok, false);
    assert.equal(peek.json.title, undefined);

    // A proves a group: the bot sends the check there, A types it.
    const asked = await s.call('POST', '/api/telegram/verify', { chatId: '-100200' }, { code: a });
    assert.equal(asked.json.sent, true);
    assert.equal(asked.json.check, undefined, 'the check is in the chat, not in the answer');
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].chatId, '-100200');
    const check = /OpenView check: (\d{6})/.exec(s.sent[0].text)![1];
    assert.ok(!s.lines.join('\n').includes(check), 'no log line holds a check');
    const wrong = check === '000000' ? '000001' : '000000';
    assert.equal((await s.call('POST', '/api/telegram/confirm', { chatId: '-100200', check: wrong }, { code: a })).json.verified, false);
    // B knows the chat id and even the right check: it was not B who was sent it.
    assert.equal((await s.call('POST', '/api/telegram/confirm', { chatId: '-100200', check }, B)).json.verified, false);
    const done = await s.call('POST', '/api/telegram/confirm', { chatId: '-100200', check }, { code: a });
    assert.equal(done.json.verified, true);
    assert.equal(done.json.title, 'Chat -100200');
    assert.deepEqual((await s.call('GET', '/api/alerts', undefined, { code: a })).json.config.chats.map((c: { id: string }) => c.id), [OWNER_CHAT, '-100200']);

    // B targets A's group: refused when made, and when an alert of B's is edited to it.
    assert.equal((await s.call('POST', '/api/alerts', alert({ chats: ['-100200'] }), B)).status, 403);
    const plain = await s.call('POST', '/api/alerts', alert({ chats: [] }), B);
    assert.equal(plain.status, 201);
    assert.equal((await s.call('PUT', `/api/alerts/${plain.json.id}`, alert({ chats: ['-100200'] }), B)).status, 403);
    assert.deepEqual(s.core.get(plain.json.id)?.chats, []);

    // A's alert to the group goes out; after A lets go of the chat, the next trigger sends nothing.
    const mine = await s.call('POST', '/api/alerts', alert({ chats: ['-100200'], trigger: 'every_time', condition: 'greater', value: 100 }), { code: a });
    assert.equal(mine.status, 201);
    s.core.tick('BTCUSDT', 150, T0);
    for (let i = 0; i < 50 && s.sent.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(s.sent.length, 2);
    assert.equal(s.sent[1].chatId, '-100200');
    assert.match(s.sent[1].text, /https:\/\/openview\.example\/\?symbol=BTCUSDT/, 'the link names the public address');
    assert.equal((await s.call('DELETE', '/api/telegram/chats/-100200', undefined, { code: a })).json.ok, true);
    s.clock.now += 61_000;
    s.core.tick('BTCUSDT', 151, s.clock.now);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.sent.length, 2, 'nothing was sent to a chat that is no longer the account\'s');
    const last = s.core.get(mine.json.id)!.deliveries[0] as AlertDelivery;
    assert.equal(last.ok, false);
    assert.match(last.error ?? '', /not verified/);

    // A test chat is never written to: its check comes back in the answer, and B may have it too.
    const dry = await s.call('POST', '/api/telegram/verify', { chatId: '0' }, B);
    assert.equal(dry.json.dryRun, true);
    assert.equal((await s.call('POST', '/api/telegram/confirm', { chatId: '0', check: dry.json.check }, B)).json.verified, true);
    assert.equal((await s.call('POST', '/api/alerts', alert({ chats: ['0'] }), B)).status, 201);
    assert.equal((await s.call('GET', '/api/alerts', undefined, B)).json.config.defaultChatId, '0');
    assert.equal(s.sent.length, 2);
    // A chat Telegram does not know is refused in Telegram's words, and no check is drawn.
    const missing = await s.call('POST', '/api/telegram/verify', { chatId: '-404' }, B);
    assert.equal(missing.json.ok, false);
    assert.match(missing.json.error, /chat not found/);
    assert.equal((await s.call('POST', '/api/telegram/verify', { chatId: 'drop table' }, B)).status, 400);
    // Nothing that was served or logged carries the bot's token.
    assert.ok(!s.lines.join('\n').includes('the-bot-token'));
  } finally {
    s.close();
  }
});

test('the box\'s own Alpaca keys watch for the owner only, a spread with an Alpaca leg included', async () => {
  const s = await stack();
  try {
    const a = await s.account();
    const b = await s.account('friend1');
    const stock = { symbol: 'ALPACA:AAPL', ticker: 'AAPL', exchange: 'Alpaca' };
    assert.equal((await s.call('POST', '/api/alerts', alert(stock), { code: a })).status, 201);
    const refused = await s.call('POST', '/api/alerts', alert(stock), { code: b, invite: 'friend1' });
    assert.equal(refused.status, 403);
    assert.match(refused.json.error, /owner's account only/);
    assert.equal((await s.call('POST', '/api/alerts', alert({ symbol: '=ALPACA:AAPL/BINANCE:BTCUSDT', ticker: 'AAPL/BTCUSDT', exchange: '' }), { code: b, invite: 'friend1' })).status, 403);
    assert.equal((await s.call('POST', '/api/alerts', alert({ symbol: 'NASDAQ:AAPL', ticker: 'AAPL', exchange: 'NASDAQ' }), { code: b, invite: 'friend1' })).status, 201, "TradingView's symbol of the same stock is for everyone");
  } finally {
    s.close();
  }
});

test('through the gate: its proof is believed from this box only, wrong codes count per invite, the owner\'s invite makes the owner', async () => {
  const s = await stack();
  try {
    // A friend's invite makes an ordinary account, the owner's invite the owner's.
    const friend = await s.account('friend1');
    assert.equal((await s.call('GET', '/api/account', undefined, { code: friend, invite: 'friend1' })).json.account.owner, false);
    const mine = await s.account('sample', true);
    assert.equal((await s.call('GET', '/api/account', undefined, { code: mine, invite: 'sample' })).json.account.owner, true);
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: mine, invite: 'sample' })).json.config.defaultChatId, OWNER_CHAT);
    // The owner's code opens the owner's account from home too.
    assert.equal((await s.call('GET', '/api/account', undefined, { code: mine })).json.account.owner, true);

    // A wrong proof, or a proxy that is not the gate: as if nothing were here.
    for (const headers of [{ 'x-openview-gate': 'wrong', 'x-openview-invite': 'friend1' }, { 'x-openview-gate': '', 'x-openview-invite': 'friend1' }, { 'x-forwarded-for': '203.0.113.5' }, { 'cf-connecting-ip': '203.0.113.5' }, { 'x-forwarded-proto': 'https' }] as Array<Record<string, string>>) {
      const out = await s.call('GET', '/api/alerts', undefined, { code: mine, headers });
      assert.equal(out.status, 404, JSON.stringify(headers));
      assert.equal(out.text, 'Not Found\n');
    }
    // The proof without a proper invite id is nothing either.
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: mine, headers: { 'x-openview-gate': Accounts.gateSecret(KEY), 'x-openview-invite': '../x' } })).status, 404);

    // Through the gate there is no reading without a code, the markets included, and the health says only that it runs.
    assert.equal((await s.call('GET', '/api/events', undefined, { invite: 'friend1' })).status, 401);
    assert.equal((await s.call('GET', '/api/oi/status', undefined, { invite: 'friend1' })).status, 401);
    assert.deepEqual((await s.call('GET', '/api/health', undefined, { invite: 'friend1' })).json, { ok: true, service: 'openview-alerts' });
    // The box's commands: not through the gate, not without the proof, not with the gate's proof.
    assert.equal((await s.call('GET', '/api/admin/accounts', undefined, { invite: 'friend1', headers: { 'x-openview-admin': Accounts.adminSecret(KEY) } })).status, 404);
    assert.equal((await s.call('GET', '/api/admin/accounts')).status, 404);
    assert.equal((await s.call('GET', '/api/admin/accounts', undefined, { headers: { 'x-openview-admin': Accounts.gateSecret(KEY) } })).status, 404);

    // Ten wrong codes through one invite: it waits, even with the right code. The other invite goes on.
    for (let i = 0; i < 9; i++) assert.equal((await s.call('POST', '/api/account/enter', { code: String(200000 + i) }, { invite: 'friend1' })).status, 401);
    const tenth = await s.call('POST', '/api/account/enter', { code: '200009' }, { invite: 'friend1' });
    assert.equal(tenth.status, 429);
    assert.equal(tenth.json.code, 'locked');
    assert.equal(tenth.headers.get('retry-after'), '600');
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: friend, invite: 'friend1' })).status, 429);
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: mine, invite: 'sample' })).status, 200);
    s.clock.now += 600_001;
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: friend, invite: 'friend1' })).status, 200);
  } finally {
    s.close();
  }
});

test('a change of the setup reaches the account\'s other browsers at once, and no one else\'s', async () => {
  const s = await stack();
  try {
    const a = await s.account();
    const b = await s.account('friend1');
    const pc = await s.stream(a);
    const phone = await s.stream(a, 'sample');
    const other = await s.stream(b, 'friend1');
    assert.notEqual(pc.client, phone.client);
    await pc.until('event: state');

    const pushed = await s.call('POST', '/api/sync', { client: pc.client, changes: [{ k: 'openview_drawings_v2_BTCUSDT', v: T0, s: '{"v":2,"drawings":[{"id":"line"}]}' }] }, { code: a });
    assert.equal(pushed.json.rev, 1);
    assert.equal(pushed.json.prev, 0);
    await phone.until('event: sync');
    const event = JSON.parse(/event: sync\ndata: (.*)\n/.exec(phone.s.buffer)![1]);
    assert.deepEqual(event, { rev: 1, from: pc.client });
    // The phone fetches what came after the revision it has.
    const pulled = await s.call('GET', '/api/sync?since=0', undefined, { code: a, invite: 'sample' });
    assert.deepEqual(pulled.json.changes, [{ k: 'openview_drawings_v2_BTCUSDT', v: T0, s: '{"v":2,"drawings":[{"id":"line"}]}' }]);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!other.s.buffer.includes('event: sync'), 'the other account heard nothing');
    // A push that changed nothing (an older version) tells nobody.
    const mark = phone.s.buffer.length;
    await s.call('POST', '/api/sync', { client: pc.client, changes: [{ k: 'openview_drawings_v2_BTCUSDT', v: T0 - 1, s: 'old' }] }, { code: a });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!phone.s.buffer.slice(mark).includes('event: sync'));

    // An alert's trigger and the state go to the account's own streams.
    await s.call('POST', '/api/alerts', alert({ name: 'mine' }), { code: a });
    s.core.tick('BTCUSDT', 64990, T0);
    s.core.tick('BTCUSDT', 65010, T0 + 1000);
    await phone.until('event: fired');
    await pc.until('event: fired');
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(!other.s.buffer.includes('event: fired') && !other.s.buffer.includes('"name":"mine"'));

    // An account that is removed loses its streams; its code opens nothing after.
    const admin = { headers: { 'x-openview-admin': Accounts.adminSecret(KEY) } };
    const list = await s.call('GET', '/api/admin/accounts', undefined, admin);
    assert.equal(list.json.accounts.length, 2);
    assert.ok(!list.text.includes(a) && !list.text.includes(b), 'the list has no codes');
    const idB = s.accounts.idOf(b);
    assert.equal((await s.call('DELETE', `/api/admin/accounts/${idB.slice(0, 8)}`, undefined, admin)).json.id, idB);
    for (let i = 0; i < 100 && !other.s.closed; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(other.s.closed);
    assert.equal((await s.call('GET', '/api/alerts', undefined, { code: b, invite: 'friend1' })).status, 401);
    await pc.close();
    await phone.close();
  } finally {
    s.close();
  }
});

test('limits: requests a minute, alerts and streams per account, the size of a body', async () => {
  const s = await stack({ limits: { requestsPerMinute: 30, pushesPerMinute: 2, streams: 2 }, accountLimits: { alerts: 2 } });
  try {
    const a = await s.account();
    const b = await s.account('friend1');
    assert.equal((await s.call('POST', '/api/alerts', alert(), { code: a })).status, 201);
    assert.equal((await s.call('POST', '/api/alerts', alert(), { code: a })).status, 201);
    const third = await s.call('POST', '/api/alerts', alert(), { code: a });
    assert.equal(third.status, 400);
    assert.match(third.json.error, /up to 2 alerts/);
    assert.equal((await s.call('POST', '/api/alerts', alert(), { code: b, invite: 'friend1' })).status, 201, 'another account has its own count');

    // A body larger than a call may have.
    const big = await s.call('POST', '/api/alerts', alert({ message: 'x'.repeat(70_000) }), { code: a });
    assert.equal(big.status, 413);
    // Saves a minute.
    const change = (v: number) => ({ changes: [{ k: 'openview_grid_layout', v, s: '1x1' }] });
    assert.equal((await s.call('POST', '/api/sync', change(T0), { code: a })).status, 200);
    assert.equal((await s.call('POST', '/api/sync', change(T0 + 1), { code: a })).status, 200);
    const over = await s.call('POST', '/api/sync', change(T0 + 2), { code: a });
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
    // Open tabs.
    const one = await s.stream(a);
    const two = await s.stream(a);
    const three = await fetch(`${s.base}/api/events?code=${a}`);
    assert.equal(three.status, 429);
    await three.body?.cancel();
    await one.close();
    await two.close();
    // Requests a minute: A runs out, B does not.
    let status = 200;
    for (let i = 0; i < 40 && status === 200; i++) status = (await s.call('GET', '/api/account', undefined, { code: a })).status;
    assert.equal(status, 429);
    assert.equal((await s.call('GET', '/api/account', undefined, { code: b, invite: 'friend1' })).status, 200);
    s.clock.now += 60_001;
    assert.equal((await s.call('GET', '/api/account', undefined, { code: a })).status, 200);
  } finally {
    s.close();
  }
});

test('what the box had before accounts becomes its owner\'s: the alerts, their chats, the log', async () => {
  const legacy = {
    version: 1 as const,
    savedAt: T0 - 1000,
    alerts: [{ ...alert({ chats: [OWNER_CHAT, '-100777'] }), id: 'old1', name: 'from before', message: '', value2: null, expiresAt: null, createdAt: T0 - 5000, updatedAt: T0 - 5000, status: 'active', stopReason: null, fireCount: 0, lastFiredAt: null, lastFiredPrice: null, deliveries: [] }],
    log: [{ id: 'l1', alertId: 'old1', symbol: 'BTCUSDT', ticker: 'BTCUSDT', exchange: 'Binance', name: 'from before', description: 'd', message: '', price: 1, precision: 2, time: T0 - 4000, deliveries: [] }],
  } as unknown as Saved;
  const s = await stack({ saved: legacy });
  try {
    assert.equal(s.core.alertsOf(null).length, 1, 'nobody\'s yet, and still watched');
    // It keeps going to its chats while there is no owner.
    s.core.tick('BTCUSDT', 64990, T0);
    s.core.tick('BTCUSDT', 65010, T0 + 1000);
    for (let i = 0; i < 50 && s.sent.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(s.sent.map((m) => m.chatId).sort(), ['-100777', OWNER_CHAT].sort());
    // A friend's account, made first, gets none of it.
    const friend = await s.account('friend1');
    assert.deepEqual((await s.call('GET', '/api/alerts', undefined, { code: friend, invite: 'friend1' })).json.alerts, []);
    assert.equal(s.core.alertsOf(null).length, 1);
    // The owner's account: the alerts, the log and the chats they went to are its own.
    const mine = await s.account();
    const state = (await s.call('GET', '/api/alerts', undefined, { code: mine })).json;
    assert.deepEqual(state.alerts.map((x: { id: string }) => x.id), ['old1']);
    assert.equal(state.log.length, 2);
    assert.deepEqual(state.config.chats.map((c: { id: string }) => c.id).sort(), ['-100777', OWNER_CHAT].sort());
    assert.equal(s.core.alertsOf(null).length, 0);
    assert.equal((s.disk()?.alerts[0] as { account?: string }).account, s.accounts.idOf(mine));
    assert.equal((await s.call('PUT', '/api/alerts/old1', alert({ chats: ['-100777'] }), { code: mine })).status, 200, 'and it can be edited with the chat it had');
  } finally {
    s.close();
  }
});

test('which addresses are the box\'s own side', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.20', '::ffff:192.168.1.20', '10.1.2.3', '172.16.0.1', '172.31.255.1', '169.254.1.1', '100.64.0.1', 'fd00::1', 'fe80::1']) assert.ok(isLocalAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', '2001:db8::1', '', undefined]) assert.ok(!isLocalAddress(a), String(a));
  void request;
});