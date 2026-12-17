#!/usr/bin/env node
/**
 * A spread alert, end to end, on an alerts service. It only ever names chat 0 and stops unless that chat is a
 * dry-run chat on the service: nothing reaches Telegram.
 *
 *   node scripts/scenarios/spread-alert-trial.mjs http://127.0.0.1:3010 ratio
 *       the real unit (chat 0 is its dry-run chat). An open OpenView tab shows the alert for a few seconds and
 *       gets its notice; the alert is deleted again, and the log is cleared only when every entry is the trial's.
 *   node scripts/scenarios/spread-alert-trial.mjs own mixed negative three
 *       a throw-away instance of server/alerts/main.ts on TRIAL_PORT (3013): every chat dry-run, no token file,
 *       its own alerts file. Use this one for anything that would clutter the real list.
 *
 * Per case: create the alert with a level out of reach, check that its only chat is "0", wait for the value the
 * service works out from the legs' prices on its feeds, compare it with the legs' prices asked here from the
 * exchanges, move the level behind the value so it fires, read the log entry and its delivery, delete the alert.
 *
 * Cases: ratio (=ZECUSDT/BTCUSDT, Binance), mixed (=HL:XMR/ZECUSDT, Hyperliquid and Binance), negative
 * (=ZECUSDT-BTCUSDT, a level below zero), three (=(HL:XMR-ZECUSDT)/BTCUSDT*1000, braces and a constant).
 *
 * TradingView's symbols, priced by the one quote session on the service's one TradingView connection: tv (TVC:DXY)
 * and tvspread (=TVC:US10Y-TVC:US02Y), compared with the last close of the service's own chart series. These two
 * run on the real unit only: a throw-away instance would open a second connection to TradingView from the home IP.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const target = process.argv[2] || '';
const names = process.argv.slice(3);
if (!target || names.length === 0) {
  console.error('usage: spread-alert-trial.mjs <service url | own> <case> [case...]   (cases: ratio mixed negative three)');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const binance = async (symbol) => +(await (await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`)).json()).price;
let mids = null;
const hl = async (coin) => {
  if (!mids) mids = await (await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'allMids' }) })).json();
  return +mids[coin];
};

const CASES = {
  ratio: {
    symbol: '=ZECUSDT/BTCUSDT', ticker: 'ZECUSDT/BTCUSDT', exchange: 'Binance',
    expect: async () => (await binance('ZECUSDT')) / (await binance('BTCUSDT')),
  },
  mixed: {
    symbol: '=HL:XMR/ZECUSDT', ticker: 'XMRUSDC.P/ZECUSDT', exchange: 'Hyperliquid',
    expect: async () => (await hl('XMR')) / (await binance('ZECUSDT')),
  },
  negative: {
    symbol: '=ZECUSDT-BTCUSDT', ticker: 'ZECUSDT-BTCUSDT', exchange: 'Binance',
    expect: async () => (await binance('ZECUSDT')) - (await binance('BTCUSDT')),
  },
  three: {
    symbol: '=(HL:XMR-ZECUSDT)/BTCUSDT*1000', ticker: '(XMRUSDC.P-ZECUSDT)/BTCUSDT*1000', exchange: 'Hyperliquid',
    expect: async () => (((await hl('XMR')) - (await binance('ZECUSDT'))) / (await binance('BTCUSDT'))) * 1000,
  },
};

// TradingView's symbols: the expected value is the last close of the service's chart series (bars, not the quote).
let serviceBase = '';
const tvClose = async (symbol, interval) => {
  const res = await fetch(`${serviceBase}/api/tv/bars?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=1`);
  const body = await res.json();
  if (!res.ok) throw new Error(`the service answered ${res.status} for ${symbol}: ${body.error}`);
  return body.bars.at(-1)[4];
};
CASES.tv = { symbol: 'TVC:DXY', ticker: 'DXY', exchange: 'TVC', tv: true, wait: 120000, expect: () => tvClose('TVC:DXY', '15m') };
CASES.tvspread = {
  symbol: '=TVC:US10Y-TVC:US02Y', ticker: 'US10Y-US02Y', exchange: 'TVC', tv: true, wait: 180000,
  // A difference of 0.3 points: two yields a tick apart from their bars' closes are more than 1 % of it.
  tol: 0.05,
  expect: async () => (await tvClose('TVC:US10Y', '1h')) - (await tvClose('TVC:US02Y', '1h')),
};
if (target === 'own' && names.some((n) => CASES[n]?.tv)) {
  console.error('the TradingView cases run on the real unit only: a second instance would open a second connection to TradingView');
  process.exit(2);
}
const tvFeed = async () => (await (await fetch(`${serviceBase}/api/tv/status`)).json()).feed;

/** Runs the cases on the service at `base`; returns how many failed. */
async function trial(base) {
  serviceBase = base;
  const api = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  const mine = new Set();
  let failed = 0;
  const before = (await api('GET', '/api/alerts')).json;
  console.log(`service ${base}: ${before.alerts.length} alerts, ${before.log.length} log entries before the trial; dry-run chats ${JSON.stringify(before.config.dryRunChats)}`);
  if (!before.config.dryRunChats.includes('0')) {
    console.error('chat 0 is not a dry-run chat on this service: stopping');
    return names.length;
  }
  for (const name of names) {
    const c = CASES[name];
    if (!c) throw new Error(`no case "${name}"`);
    const spec = { symbol: c.symbol, ticker: c.ticker, exchange: c.exchange, precision: null, interval: '15m', condition: 'greater', value: 1e15, value2: null, trigger: 'once', expiresAt: null, name: `Spread dry-run check: ${name}`, message: '', chats: ['0'] };
    let id = null;
    const feed0 = c.tv ? await tvFeed() : null;
    try {
      const made = await api('POST', '/api/alerts', spec);
      if (made.status !== 201) throw new Error(`create answered ${made.status}: ${JSON.stringify(made.json)}`);
      id = made.json.id;
      mine.add(id);
      if (JSON.stringify(made.json.chats) !== '["0"]') throw new Error(`the alert's chats are ${JSON.stringify(made.json.chats)}, not ["0"]`);
      // The value the service works out from the legs.
      let seen = null;
      const t0 = Date.now();
      while (Date.now() - t0 < (c.wait ?? 45000)) {
        const s = (await api('GET', '/api/alerts')).json;
        const p = s.prices?.[c.symbol];
        if (s.unavailable?.[c.symbol]) throw new Error(`the service cannot watch it: ${s.unavailable[c.symbol]}`);
        if (p && Number.isFinite(p.price)) {
          seen = p;
          break;
        }
        await sleep(500);
      }
      if (!seen) throw new Error(`no value from the legs within ${(c.wait ?? 45000) / 1000} s`);
      const waited = ((Date.now() - t0) / 1000).toFixed(1);
      mids = null;
      const want = await c.expect();
      const again = (await api('GET', '/api/alerts')).json.prices?.[c.symbol] ?? seen;
      const off = Math.abs(again.price - want) / Math.abs(want);
      if (!(off < (c.tol ?? 0.01))) throw new Error(`the service's value ${again.price} is not the legs' ${want} (off by ${(off * 100).toFixed(3)} %)`);
      // The level behind the value: it fires on the next price of any leg.
      const level = again.price - Math.abs(again.price) * 0.5;
      const put = await api('PUT', `/api/alerts/${id}`, { ...spec, value: level });
      if (put.status !== 200) throw new Error(`edit answered ${put.status}: ${JSON.stringify(put.json)}`);
      if (JSON.stringify(put.json.chats) !== '["0"]') throw new Error(`after the edit the chats are ${JSON.stringify(put.json.chats)}`);
      let entry = null;
      let alert = null;
      const t1 = Date.now();
      while (Date.now() - t1 < (c.wait ?? 45000)) {
        const s = (await api('GET', '/api/alerts')).json;
        alert = s.alerts.find((a) => a.id === id);
        entry = s.log.find((e) => e.alertId === id);
        if (alert && alert.status !== 'active' && entry && entry.deliveries.every((d) => d.ok !== null)) break;
        await sleep(400);
      }
      if (!entry) throw new Error(`not fired within ${(c.wait ?? 45000) / 1000} s (status ${alert?.status})`);
      const d = entry.deliveries;
      if (d.length !== 1 || d[0].chatId !== '0' || d[0].ok !== true || d[0].dryRun !== true || d[0].messageId !== undefined) throw new Error(`deliveries: ${JSON.stringify(d)}`);
      console.log(`PASS ${name}: ${c.symbol} — the service's value ${again.price} (${waited} s after the alert was saved), the legs' prices give ${want} (off ${(off * 100).toFixed(4)} %); level ${level}: status ${alert.status}/${alert.stopReason}, fired at ${entry.price} ${((Date.now() - t1) / 1000).toFixed(1)} s after the edit; "${entry.description}"; delivery ${JSON.stringify(d[0])}`);
      if (feed0) {
        const feed1 = await tvFeed();
        console.log(`     TradingView feed: connection #${feed1.connects} (#${feed0.connects} before), ${feed1.openSeries} series open (${feed1.seriesOpened - feed0.seriesOpened} opened by this case, its own bars for the comparison included), quotes followed: ${JSON.stringify(feed1.quotes ?? feed1.quoteSymbols ?? null)}`);
        if (feed1.connects !== feed0.connects) throw new Error(`the service opened ${feed1.connects - feed0.connects} more connection(s) to TradingView for the alert`);
      }
    } catch (err) {
      failed++;
      console.log(`FAIL ${name}: ${c.symbol} — ${err.message}`);
    } finally {
      if (id) {
        const del = await api('DELETE', `/api/alerts/${id}`);
        if (del.status !== 200) console.log(`  could not delete ${id}: ${del.status}`);
      }
    }
  }
  const after = (await api('GET', '/api/alerts')).json;
  const foreign = after.log.filter((e) => !mine.has(e.alertId));
  if (after.log.length && foreign.length === 0) await api('DELETE', '/api/log');
  const end = (await api('GET', '/api/alerts')).json;
  console.log(`after the trial: ${end.alerts.length} alerts, ${end.log.length} log entries${foreign.length ? ` (${foreign.length} not of this trial, left alone)` : ''}`);
  console.log(`passed ${names.length - failed}, failed ${failed}`);
  return failed;
}

let failed;
if (target !== 'own') failed = await trial(target.replace(/\/+$/, ''));
else {
  const port = process.env.TRIAL_PORT || '3013';
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'openview-alert-trial-'));
  const lines = [];
  const svc = spawn(process.execPath, ['server/alerts/main.ts'], {
    cwd: REPO,
    env: {
      ...process.env,
      OPENVIEW_ALERTS_PORT: port,
      OPENVIEW_ALERTS_HOST: '127.0.0.1',
      OPENVIEW_ALERTS_FILE: path.join(dir, 'alerts.json'),
      OPENVIEW_ALERTS_DRYRUN_CHATS: '*,0',
      OPENVIEW_ALERTS_DEFAULT_CHAT: '0',
      // No token: this instance could not send if it tried.
      OPENVIEW_ALERTS_ENV_FILE: '/dev/null',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (chunk) => lines.push(String(chunk));
  svc.stdout.on('data', keep);
  svc.stderr.on('data', keep);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(250);
    try {
      up = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok;
    } catch {
      /* not yet */
    }
  }
  try {
    if (!up) {
      console.log(`the throw-away service did not start on port ${port} (is the port taken?)`);
      failed = names.length;
    } else failed = await trial(`http://127.0.0.1:${port}`);
  } finally {
    svc.kill('SIGTERM');
    await new Promise((r) => svc.on('exit', r));
    rmSync(dir, { recursive: true, force: true });
  }
  console.log('--- the throw-away service said');
  console.log(lines.join('').split('\n').filter((l) => /alert (created|edited|fired|removed)|dry-run|feed /i.test(l)).map((l) => l.slice(0, 360)).join('\n'));
}
process.exit(failed ? 1 : 0);
