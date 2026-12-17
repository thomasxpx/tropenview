// ui-check: the box side of a run. The throw-away alerts service with its account, the stand-in for X and
// TradingView's idea API, and the check's own invites at the gate.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { chromes } from './cdp.mjs';
import { BASE, GATE_MODE, js, OUT, REPO, sleep } from './config.mjs';

// --- alerts service -----------------------------------------------------------------------
// The alert steps run against a throw-away instance of the box service (server/alerts) with its own port and file:
// nothing a step does reaches the live alert list or a real chat. Its default chat is 0, and chats 0 and
// 1234567890 are dry-run (recorded as sent, never sent). Chat -1 does go to the Bot API, which answers
// "chat not found": the refusal the app has to show, with no message to anyone.
const ALERTS_PORT = Number(process.env.ALERTS_TEST_PORT) || 3012;
export const ALERTS_URL = `http://${new URL(BASE).hostname}:${ALERTS_PORT}`;
export let alertsProc = null;
export let alertsDir = null;
export const alertsLog = [];

/**
 * The account the check's pages are signed in with: the first one made on the throw-away service, from this box, so
 * it is that service's owner and its default chat (0) is the account's. `code` goes with every call.
 */
export let ACCOUNT = null;
export const codeHeaders = (extra = {}) => (ACCOUNT ? { 'x-openview-code': ACCOUNT.code, ...extra } : extra);

export async function alertsApi(method, route, body) {
  const res = await fetch(ALERTS_URL + route, {
    method,
    headers: codeHeaders(body === undefined ? {} : { 'content-type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}
export const alertsList = async () => (await alertsApi('GET', '/api/alerts')).alerts;
/** Makes the check's account once (the service keeps it across its restarts). */
async function ensureAccount() {
  if (ACCOUNT) return ACCOUNT;
  const made = await (await fetch(`${ALERTS_URL}/api/account/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  if (!made || !/^\d{6}$/.test(made.code || '')) throw new Error(`the test service made no account: ${JSON.stringify(made).slice(0, 200)}`);
  if (!made.account.owner) throw new Error('the first account of the test service is not its owner');
  ACCOUNT = { code: made.code, epoch: made.account.epoch };
  return ACCOUNT;
}
/**
 * What a page of the check starts with: the address of the throw-away service (unless the page is served by the gate,
 * where the service is the page's own origin), the account's code, and the note that this browser already follows
 * that account, so that it sends what it holds instead of asking which setup to keep.
 */
export function pageSeed(account = ACCOUNT, service = GATE_MODE ? null : ALERTS_URL) {
  const meta = account ? JSON.stringify({ code: account.code, epoch: account.epoch, rev: 0, keys: {}, dirty: {} }) : null;
  return `try {
    ${service ? `localStorage.setItem('openview_alerts_service_v1', ${js(service)});` : ''}
    ${
      account
        ? `localStorage.setItem('openview_account_v1', JSON.stringify({ code: ${js(account.code)}, at: Date.now() }));
    var m = null; try { m = JSON.parse(localStorage.getItem('openview_sync_meta_v1')); } catch (e) {}
    if (!m || m.code !== ${js(account.code)}) localStorage.setItem('openview_sync_meta_v1', ${js(meta)});`
        : ''
    }
  } catch (e) {}`;
}
/** No alerts, an empty log and no chats but the default one. The account's setup is left alone: the open page holds it. */
export async function alertsReset() {
  for (const a of await alertsList()) await alertsApi('DELETE', `/api/alerts/${a.id}`);
  await alertsApi('DELETE', '/api/log');
  const state = await alertsApi('GET', '/api/alerts');
  for (const chat of state.config.chats) if (chat.id !== state.config.defaultChatId) await alertsApi('DELETE', `/api/telegram/chats/${encodeURIComponent(chat.id)}`);
}
/**
 * The setup the last viewport's browser left under the account: every key is removed, as that browser would. Only
 * before a viewport's page is opened. Under an open page it is another browser emptying that page's setup: its
 * drawings, lists and layouts go, and a page whose open layout was removed loads anew two seconds later, in the
 * middle of whatever step runs then (the alert steps did this to themselves until Nov 23).
 */
export async function setupReset() {
  const kept = await alertsApi('GET', '/api/sync?since=0');
  const live = (kept.changes || []).filter((c) => !c.d);
  for (let i = 0; i < live.length; i += 400) {
    const out = await alertsApi('POST', '/api/sync', { changes: live.slice(i, i + 400).map((c) =>
      c.k.startsWith(SYNC.DRAWING_PREFIX) ? { k: c.k, v: 0, base: c.v, d: 1 } : { k: c.k, v: Math.max(Date.now(), c.v + 1), d: 1 }) });
    if (!out || !Array.isArray(out.results) || out.results.some((r) => !r.ok)) throw new Error(`the account's setup could not be emptied: ${JSON.stringify(out).slice(0, 200)}`);
  }
}

// X and TradingView, stood in for: the throw-away service reads posts, ideas and their avatars from this stub, so
// the check sends nothing to the two hosts and every request the service makes is counted here.
const STUB_AVATAR = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAmElEQVR42u3X0QmAMAwE0Da4jI6lc7mW6+gCBZs7AoleP6U5HqkY29f9bpmWtWRLIIEEEkig7KCFrL/OwcPtwAM7PFyHFJ6FgF4pDMtCNcB+C00Hqixa460t+x1i2uNKqNkhvj3zOZplAgmUAsT833hzyh4Z36TJhMovNdOk+VoLyoWrLDQd2P+JW0fSe5lGh0ACCSTQT0EPu5QnmSkzXtUAAAAASUVORK5CYII=',
  'base64'
);
export const stub = { url: '', calls: [], postTime: Date.now(), ideaTime: 0, server: null };
async function startStub() {
  const idea = JSON.parse(readFileSync(path.join(REPO, 'server/alerts/test/idea-api.json'), 'utf8'));
  stub.server = createServer((req, res) => {
    const url = req.url ?? '/';
    stub.calls.push(url);
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const png = () => {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(STUB_AVATAR.length) });
      res.end(STUB_AVATAR);
    };
    const post = /^\/tweet-result\?id=(20|21)&token=/.exec(url);
    if (post) {
      return json(200, {
        __typename: 'Tweet',
        id_str: post[1],
        lang: 'en',
        // Post 21 is older than any bar a chart of the check loads.
        created_at: post[1] === '21' ? '2010-06-01T12:00:00.000Z' : new Date(stub.postTime).toISOString(),
        text: 'Look first, then leap.\nMarkets reward patience.\nAlways do your own research.',
        user: { name: 'TradingView', screen_name: 'tradingview', profile_image_url_https: `${stub.url}/profile_images/20/avatar_normal.png`, is_blue_verified: true },
        entities: { hashtags: [], urls: [], user_mentions: [], symbols: [] },
        favorite_count: 1,
        conversation_count: 0,
      });
    }
    if (/^\/profile_images\/20\/avatar_400x400\.png$/.test(url) || /^\/userpics\/[\w-]+\.png$/.test(url)) return png();
    if (url === '/api/v1/ideas/tFDUEJ8G/') {
      return json(200, {
        ...idea,
        direction: 1,
        ...(stub.ideaTime ? { created_timestamp: stub.ideaTime / 1000 } : {}),
        user: { ...idea.user, avatars: { small: `${stub.url}/userpics/5018240-42a5.png` } },
      });
    }
    return json(404, {});
  });
  await new Promise((resolve) => stub.server.listen(0, '127.0.0.1', resolve));
  // The stub does not keep the script alive.
  stub.server.unref();
  stub.url = `http://127.0.0.1:${stub.server.address().port}`;
}

/** Starts the throw-away service; a second call (after `stopAlertsService(true)`) starts it again on the same file. */
export async function startAlertsService() {
  if (!stub.server) await startStub();
  let taken = false;
  try {
    taken = !!(await alertsApi('GET', '/api/health')).ok;
  } catch {
    /* free, as it should be */
  }
  if (taken) throw new Error(`something already answers on ${ALERTS_URL} (the service of an older run?): stop it, or set ALERTS_TEST_PORT`);
  if (!alertsDir) alertsDir = mkdtempSync(path.join(OUT, 'openview-alerts-check-'));
  const proc = spawn(process.execPath, ['server/alerts/main.ts'], {
    cwd: REPO,
    env: {
      ...process.env,
      OPENVIEW_ALERTS_PORT: String(ALERTS_PORT),
      OPENVIEW_ALERTS_FILE: path.join(alertsDir, 'alerts.json'),
      // Its accounts are its own; the box's key is the real one (read from the env file, as the unit does), so the
      // gate, which derives its proof from that key, is believed by this instance too.
      OPENVIEW_ACCOUNTS_DIR: path.join(alertsDir, 'accounts'),
      OPENVIEW_ALERTS_DEFAULT_CHAT: '0',
      OPENVIEW_ALERTS_DRYRUN_CHATS: '0,1234567890',
      OPENVIEW_ALERTS_APP_URL: BASE,
      OPENVIEW_ALERTS_ORIGINS: new URL(BASE).origin,
      // The check's pages read TradingView's symbols from the box's real service (its one connection): this
      // throw-away instance never connects to TradingView.
      OPENVIEW_TV_URL: 'off',
      OPENVIEW_TV_CACHE_DIR: path.join(alertsDir, 'tv'),
      // Nor does it record Hyperliquid's open interest or fetch OKX's: the pages read those from the real service too,
      // and the coins they name for recording land here, in the throw-away directory.
      OPENVIEW_OI_DIR: path.join(alertsDir, 'oi'),
      OPENVIEW_OI_HL_URL: 'off',
      OPENVIEW_OI_OKX_URL: 'off',
      // Pasted images, posts and ideas are kept under the throw-away directory; X and TradingView are the stub.
      OPENVIEW_CONTENT_DIR: path.join(alertsDir, 'content'),
      OPENVIEW_X_URL: stub.url,
      OPENVIEW_X_IMAGES_URL: stub.url,
      OPENVIEW_TV_IDEAS_URL: stub.url,
      OPENVIEW_TV_IDEA_IMAGES_URL: stub.url,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  alertsProc = proc;
  let gone = false;
  proc.on('exit', () => {
    gone = true;
  });
  // Whole lines only: a chunk may end in the middle of one.
  const keeper = () => {
    let rest = '';
    return (chunk) => {
      const parts = (rest + String(chunk)).split('\n');
      rest = parts.pop();
      alertsLog.push(...parts.filter(Boolean));
    };
  };
  proc.stdout.on('data', keeper());
  proc.stderr.on('data', keeper());
  for (let i = 0; i < 50 && !gone; i++) {
    try {
      if ((await alertsApi('GET', '/api/health')).ok) {
        await ensureAccount();
        return;
      }
    } catch (err) {
      if (/account/.test(String(err && err.message))) throw err;
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error(`the test alerts service did not start on ${ALERTS_URL}: ${alertsLog.slice(-5).join(' | ')}`);
}

/** Stops it (SIGTERM: it saves and leaves). `keepFile` leaves its file for the next start. */
export async function stopAlertsService(keepFile = false) {
  const proc = alertsProc;
  alertsProc = null;
  if (proc && proc.exitCode === null) {
    const left = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill('SIGTERM');
    await Promise.race([left, sleep(3000)]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }
  if (!keepFile) dropAlertsDir();
}

function dropAlertsDir() {
  if (alertsDir) {
    try {
      rmSync(alertsDir, { recursive: true, force: true });
    } catch {
      /* leave it */
    }
  }
  alertsDir = null;
}

// --- the gate ---------------------------------------------------------------------------------
// With BASE at the gate, a page gets nothing without an invite. The check makes invites of its own in the gate's file
// (one per viewport: an invite may make three new codes a day), each with the throw-away service as its API, opens
// the link first in every browser it starts, and takes them out of the file again. A link is never printed.
export const SYNC = await import(pathToFileURL(path.join(REPO, 'src/shared/sync.ts')).href);
export const DERIVS = await import(pathToFileURL(path.join(REPO, 'src/shared/derivs.ts')).href);
const INVITES_FILE = process.env.OPENVIEW_INVITES_FILE || path.join(process.env.HOME || '.', '.local/share/openview/invites.json');
export let invitesStore = null;
const checkInvites = new Set();
export async function addCheckInvite(label = 'ui-check') {
  if (!invitesStore) {
    const { Invites } = await import(pathToFileURL(path.join(REPO, 'server/gate/invites.ts')).href);
    invitesStore = new Invites(INVITES_FILE);
  }
  const { invite, token } = invitesStore.add(label, { upstream: `http://127.0.0.1:${ALERTS_PORT}` });
  checkInvites.add(invite.id);
  // The gate reads its file again at most once a second.
  await sleep(1300);
  return { id: invite.id, token };
}
export function removeCheckInvite(id) {
  if (!invitesStore || !checkInvites.delete(id)) return;
  try {
    invitesStore.remove(id);
  } catch {
    /* the file is locked: the invite stays, named ui-check, for `invites list` to show */
  }
}

/** A request exactly as written (no header added, no path tidied): what the gate is asked by a stranger. */
export function rawRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = httpRequest(
      { host: u.hostname, port: u.port || 80, path: url.slice(u.origin.length) || '/', method, headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try {
            data = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, data });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('the gate did not answer in 15 s')));
    req.end(body);
  });
}

/** A PNG of one colour, 8 by 8: an image of its own for each account of the online steps. */
export function tinyPng(r, g, b) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(8, 0);
  head.writeUInt32BE(8, 4);
  head[8] = 8;
  head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([r, g, b])))]);
  const raw = Buffer.concat(Array.from({ length: 8 }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// However this script ends (a signal too), the throw-away service and the check's Chrome end with it, and the
// check's invites leave the gate's file.
process.on('exit', () => {
  if (alertsProc && alertsProc.exitCode === null) alertsProc.kill('SIGKILL');
  dropAlertsDir();
  for (const id of [...checkInvites]) removeCheckInvite(id);
  for (const [proc, profile] of chromes) {
    if (proc.exitCode === null) proc.kill('SIGKILL');
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Chrome may still hold a file of it */
    }
  }
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));