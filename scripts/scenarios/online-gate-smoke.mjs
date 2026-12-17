#!/usr/bin/env node
/**
 * The real gate and the real box service, end to end, without a browser and without a trace:
 *
 *   node scripts/scenarios/online-gate-smoke.mjs [address]
 *
 * `address` is where the gate is reached: http://127.0.0.1:3020 by default, the https address of the tunnel once
 * there is one (then the cookie must be Secure and bound to the host, and HSTS must be sent).
 *
 * It makes an invite of its own ("smoke", in the gate's file), asks the gate as a stranger and as that invite,
 * makes a throw-away account through it (never the owner's: it comes through an invite that is not the owner's),
 * reads that account's alerts and chats, saves one key of a setup and reads it back, opens the event stream, asks
 * for the state of TradingView's feed (a count: nothing is asked of TradingView), then removes the account and the
 * invite. No link, token or code is printed. It sends no Telegram message and makes no alert.
 *
 * Run on the box, as the user the services run as. Exit code 0 when every line says ok.
 */
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mod = (file) => import(pathToFileURL(path.join(REPO, file)).href);
const { Invites } = await mod('server/gate/invites.ts');
const { Accounts, parseSyncKey } = await mod('server/alerts/accounts.ts');
const { readEnvValue } = await mod('server/alerts/telegram.ts');

const base = (process.argv[2] || 'http://127.0.0.1:3020').replace(/\/+$/, '');
const https = base.startsWith('https://');
const service = (process.env.OPENVIEW_GATE_UPSTREAM || 'http://127.0.0.1:3010').replace(/\/+$/, '');
const invitesFile = process.env.OPENVIEW_INVITES_FILE || path.join(homedir(), '.local', 'share', 'openview', 'invites.json');
const envFile = process.env.OPENVIEW_ALERTS_ENV_FILE || path.join(homedir(), '.local', 'share', 'openview', '.env');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A request exactly as written. `until`: stop reading once the body holds this text (a stream that never ends). */
function ask(url, { method = 'GET', headers = {}, body, until } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(
      { host: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: url.slice(u.origin.length) || '/', method, headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) } },
      (res) => {
        let text = '';
        const done = () => {
          let data = null;
          try {
            data = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, data });
        };
        res.on('data', (c) => {
          text += c.toString('utf8');
          if (until && text.includes(until)) {
            done();
            req.destroy();
          }
        });
        res.on('end', done);
      }
    );
    req.on('error', (err) => (until ? resolve({ status: 0, headers: {}, text: String(err.message), data: null }) : reject(err)));
    req.setTimeout(20000, () => req.destroy(new Error('no answer in 20 s')));
    req.end(body);
  });
}

let failed = 0;
const line = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

const invites = new Invites(invitesFile);
const { invite, token } = invites.add('smoke');
let accountMade = false;
try {
  // The gate reads its file again at most once a second.
  await sleep(1300);
  const name = https ? '__Host-ov_invite' : 'ov_invite';
  const cookie = { cookie: `${name}=${token}` };
  const own = { ...cookie, origin: base, 'content-type': 'application/json' };

  // A stranger.
  const stranger = await ask(`${base}/`);
  line(stranger.status === 404 && /<h1>Not Found<\/h1>/.test(stranger.text) && !/openview/i.test(stranger.text + JSON.stringify(stranger.headers)), `without an invite the address answers a bare 404 that names nothing (${stranger.status})`);
  for (const route of ['/index.html', '/api/health', '/api/alerts', `/i/${'A'.repeat(43)}`]) {
    const out = await ask(`${base}${route}`);
    line(out.status === 404 && out.text === stranger.text, `${route.startsWith('/i/') ? '/i/<a link that is no invite>' : route} without an invite: the same 404 (${out.status})`);
  }

  // The link.
  const link = await ask(`${base}/i/${token}`);
  const set = String(link.headers['set-cookie'] || '');
  const flags = set.replace(token, '<token>');
  line(link.status === 303 && link.headers.location === '/' && set.startsWith(`${name}=${token}; `) && /; HttpOnly/.test(set) && /; SameSite=Lax/.test(set) && /; Secure/.test(set) === https, `the invite link: ${link.status} to ${link.headers.location}, cookie "${flags}"`);
  if (https) line(/max-age=\d{7,}/.test(link.headers['strict-transport-security'] || ''), `over https: Strict-Transport-Security ${link.headers['strict-transport-security']}`);

  // The app and its API under the one origin.
  const page = await ask(`${base}/`, { headers: cookie });
  const csp = page.headers['content-security-policy'] || '';
  line(page.status === 200 && /<div id="root">/.test(page.text) && csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") && page.headers['referrer-policy'] === 'no-referrer', `with the invite: the app's page (${page.status}) with its Content-Security-Policy and no referrer`);
  const asset = /src="\.?(\/assets\/[^"]+\.js)"/.exec(page.text)?.[1];
  const file = asset ? await ask(`${base}${asset}`, { headers: { ...cookie, 'accept-encoding': 'br' } }) : null;
  line(!!file && file.status === 200 && file.headers['content-encoding'] === 'br' && /immutable/.test(file.headers['cache-control'] || ''), `the app's script ${asset}: ${file?.status}, ${file?.headers['content-length']} bytes as br, ${file?.headers['cache-control']}`);
  const health = await ask(`${base}/api/health`, { headers: cookie });
  line(health.status === 200 && JSON.stringify(health.data) === JSON.stringify({ ok: true, service: 'openview-alerts' }), `the box service through the gate: /api/health ${health.status} ${JSON.stringify(health.data)}`);
  const noCode = await ask(`${base}/api/alerts`, { headers: cookie });
  line(noCode.status === 401 && noCode.data?.code === 'code', `the API without a code: ${noCode.status} "${noCode.data?.error}"`);
  const foreign = await ask(`${base}/api/account/create`, { method: 'POST', headers: { ...cookie, origin: 'https://example.org', 'content-type': 'application/json' }, body: '{}' });
  line(foreign.status === 403, `a change from another site's page: ${foreign.status} "${foreign.data?.error}"`);
  const admin = await ask(`${base}/api/admin/accounts`, { headers: cookie });
  line(admin.status === 404, `the box's own commands through the gate: ${admin.status}`);

  // A throw-away account through the invite.
  const made = await ask(`${base}/api/account/create`, { method: 'POST', headers: own, body: '{}' });
  const code = made.data?.code;
  accountMade = made.status === 201 && /^\d{6}$/.test(code || '');
  line(accountMade && made.data.account.owner === false, `a new code through the invite: ${made.status}, six digits, not the owner's account`);
  if (accountMade) {
    const mine = { ...own, 'x-openview-code': code };
    const alerts = await ask(`${base}/api/alerts`, { headers: mine });
    const cfg = alerts.data?.config;
    line(alerts.status === 200 && alerts.data.alerts.length === 0 && alerts.data.log.length === 0 && cfg.chats.length === 0 && cfg.defaultChatId === null && cfg.owner === false, `its alerts: none, no log, no chat and no default chat (the box's default chat is the owner's alone); bot ${cfg?.telegram?.bot ? `@${cfg.telegram.bot}` : 'unknown'}; public address ${cfg?.publicUrl ?? 'not set'}`);
    const key = 'openview_smoke_probe_v1';
    const value = `smoke ${Date.now()}`;
    const push = await ask(`${base}/api/sync`, { method: 'POST', headers: mine, body: JSON.stringify({ client: 'smoke', changes: [{ k: key, v: Date.now(), s: value }] }) });
    const pull = await ask(`${base}/api/sync?since=0`, { headers: mine });
    line(push.status === 200 && push.data.results?.[0]?.ok === true && pull.status === 200 && pull.data.changes.some((c) => c.k === key && c.s === value), `a key of a setup saved and read back: ${push.status}, ${pull.status} (${pull.data?.changes?.length} key)`);
    const stream = await ask(`${base}/api/events?code=${code}`, { headers: cookie, until: 'event: state' });
    line(stream.status === 200 && /^text\/event-stream/.test(stream.headers['content-type'] || '') && /event: hello\ndata: \{"client":"[a-z0-9]+","rev":\d+\}/.test(stream.text), `the event stream through the gate: ${stream.status} ${stream.headers['content-type']}, hello and state arrive`);
    const tv = await ask(`${base}/api/tv/status`, { headers: mine });
    const feed = tv.data?.feed;
    line(tv.status === 200 && !!feed, `TradingView's feed for an account through the gate: ${tv.status}; connected ${feed?.connected}, ${feed?.openSeries} of ${feed?.maxSeries} series open (at most ${feed?.maxPerAccount} per account), ${feed?.opening?.waiting} waiting their turn`);
    const other = await ask(`${base}/api/alerts`, { headers: { ...own, 'x-openview-code': code === '135790' ? '246801' : '135790' } });
    line(other.status === 401 && other.data?.code === 'code', `a code the box does not know: ${other.status} "${other.data?.error}"`);
  }
} finally {
  // The account goes (its setup with it), then the invite.
  if (accountMade) {
    try {
      const key = parseSyncKey(process.env.OPENVIEW_SYNC_KEY ?? readEnvValue(readFileSync(envFile, 'utf8'), 'OPENVIEW_SYNC_KEY'));
      const adminHeaders = { 'x-openview-admin': Accounts.adminSecret(key) };
      const list = await ask(`${service}/api/admin/accounts`, { headers: adminHeaders });
      const mine = (list.data?.accounts ?? []).filter((a) => a.via === `inv:${invite.id}`);
      let removed = 0;
      for (const a of mine) if ((await ask(`${service}/api/admin/accounts/${a.id}`, { method: 'DELETE', headers: adminHeaders })).status === 200) removed++;
      line(mine.length === 1 && removed === 1, `the throw-away account removed from the box (${removed} of ${mine.length})`);
    } catch (err) {
      line(false, `the throw-away account could not be removed: ${err.message} (node server/gate/cli.ts accounts list)`);
    }
  }
  const gone = invites.remove(invite.id);
  await sleep(1300);
  const after = await ask(`${base}/`, { headers: { cookie: `${https ? '__Host-ov_invite' : 'ov_invite'}=${token}` } }).catch(() => null);
  line(gone && after?.status === 404, `the smoke invite removed: its cookie opens nothing any more (${after?.status})`);
}
console.log(failed ? `\n${failed} line(s) failed` : '\nall ok');
process.exit(failed ? 1 : 0);