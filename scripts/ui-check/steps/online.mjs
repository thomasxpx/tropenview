import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ACCOUNT, addCheckInvite, ALERTS_URL, alertsApi, alertsDir, alertsList, invitesStore, rawRequest, removeCheckInvite,
  startAlertsService, stopAlertsService, SYNC, tinyPng,
} from '../box.mjs';
import { BASE, GATE_MODE, js, sel, sleep, STEP_FILTER } from '../config.mjs';
import { NET_BUDGETS, netLastMinute } from '../net.mjs';

/** Online: the code, the setup that follows it to every device, two accounts apart, the gate in front of it all. */
export async function onlineSteps(ctx) {
  const {
    step, closeDevices, cdp, D, gate, mainCdp, openDevice, on, shot, grabText, reload, openAlertsPanel, AL,
    closeAlertsPanel, vp,
  } = ctx;
  // 7. Online: the person's code, the setup that follows it to every device, and the gate in front of it all.
  // The other devices are other browser contexts of this Chrome, each with a storage and cookies of its own; the
  // helpers above drive whichever device `on` names. Their accounts are the throw-away service's.
  const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;
  const online = { B: null, C: null, code: null, lines: 0, lineId: null, symbol: null, secret: null };

  /** The screen that asks for the code, before the app. */
  const codeScreen = (label = 'the screen that asks for the code') => cdp.waitFor(`__t.count('${sel('account-code')}') === 1`, 30000, label);
  const appLoaded = (extra = 'true', label = 'the app on this device', ms = 45000) =>
    cdp.waitFor(`(() => { const c = window.__openview && window.__t && __t.chart('chart-1'); return !!(c && c.bars > 100 && c.drawing && (${extra})); })()`, ms, label);
  /** Everything this browser changed is on the box, and nothing of the box's is missing here. */
  const synced = (label, ms = 25000) =>
    cdp.waitFor(`(() => { const s = window.__openview && __openview.sync(); return !!s && s.running && s.status === 'synced' && s.dirty.length === 0 ? s : null; })()`, ms, label);
  /** The setup of the device the helpers drive: the keys of its localStorage that follow the code. */
  const storageHere = async () => {
    const all = await cdp.eval(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; })()`);
    return new Map(Object.entries(all).filter(([k]) => SYNC.syncable(k)));
  };
  const codeCall = async (code, method, route, body) => {
    const res = await fetch(ALERTS_URL + route, { method, headers: { 'x-openview-code': code, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  /** The setup the box keeps under a code: key to value. */
  const boxSetup = async (code) => {
    const out = await codeCall(code, 'GET', '/api/sync?since=0');
    if (out.status !== 200) throw new Error(`the box answered ${out.status} for the setup of a code: ${js(out.body)}`);
    return new Map(out.body.changes.filter((c) => !c.d).map((c) => [c.k, c.s]));
  };
  /** A setup with its keys in order, to compare two of them. */
  const canon = (setup) => js([...(setup instanceof Map ? setup : new Map(Object.entries(setup)))].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  /** Waits until the box keeps, under the code, key for key what this browser holds; returns both. */
  const sameAsBox = async (code, label) => {
    let differ = [];
    let kept = new Map();
    let mine = new Map();
    for (let i = 0; i < 6; i++) {
      if (i) await sleep(1500);
      await synced(label);
      kept = await boxSetup(code);
      mine = await storageHere();
      differ = [...new Set([...kept.keys(), ...mine.keys()])].filter((k) => kept.get(k) !== mine.get(k));
      if (!differ.length) return { kept, mine };
    }
    throw new Error(`${label}: the box and the browser differ in ${js(differ.slice(0, 6))} (${kept.size} keys on the box, ${mine.size} here)`);
  };
  /**
   * On the screen that asks which setup stays: the items of this browser that the box, by this browser's own
   * books (what it sent and what it has not), does not hold as they are. Names of keys only.
   */
  const notOnBox = async () => {
    const all = await cdp.eval(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; })()`);
    let held = null;
    try {
      held = JSON.parse(all.openview_sync_meta_v1 || 'null');
    } catch {
      /* no books */
    }
    if (!held || !held.keys) return 'this browser has no record of what the box holds';
    const dirty = held.dirty || {};
    const out = Object.keys(dirty).map((k) => `${k} (changed ${Date.now() - dirty[k]} ms ago and not sent)`);
    for (const [k, v] of Object.entries(all)) {
      if (!SYNC.syncable(k) || k in dirty) continue;
      const known = held.keys[k];
      if (!known) out.push(`${k} (never sent, ${v.length} characters)`);
      else if (known[1] !== SYNC.fingerprint(v)) out.push(`${k} (changed after it was last sent)`);
    }
    return out.length ? out.join(', ') : 'by its books every item is on the box';
  };
  /**
   * From now on this device keeps which keys of the setup it writes, when and from where (in sessionStorage, so
   * that the list outlives a reload): a step that finds something unsent can say what wrote it.
   */
  const noteWrites = () =>
    cdp.eval(
      `(() => { if (window.__notingWrites || !window.__openviewSyncNote) return false; window.__notingWrites = true; const ear = window.__openviewSyncNote; window.__openviewSyncNote = (key) => { try { const list = JSON.parse(sessionStorage.getItem('__writes') || '[]'); list.push({ at: Date.now(), key: String(key), from: (new Error().stack || '').split('\\n').slice(3, 15).map((l) => l.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+\\//, '').replace(/\\?[tv]=[0-9a-f]+/g, '')).join(' < ') }); sessionStorage.setItem('__writes', JSON.stringify(list.slice(-30))); } catch (e) {} return ear(key); }; return true; })()`
    );
  /** The writes noted since `since`, of keys that follow the code. */
  const writesNoted = async (since = 0) => {
    const list = (await cdp.eval(`JSON.parse(sessionStorage.getItem('__writes') || '[]')`)).filter((w) => w.at >= since && SYNC.syncable(w.key));
    return list.length ? list.map((w) => `${w.key} ${Date.now() - w.at} ms ago from ${w.from}`).join('; ') : 'no key of the setup was written meanwhile';
  };
  /** A trend line as a person draws it here: two clicks with a mouse, one drag with a finger. Returns it. */
  const drawLine = async (from, to) => {
    const before = (await D.state()).count;
    await cdp.eval(`__t.click('${sel('drawing-tool', '[data-tool="trendLine"]')}')`);
    if (vp.mobile) {
      const row = sel('drawing-flyout-item', '[data-tool="trendLine"]');
      await cdp.waitFor(`__t.count('${row}') === 1`, 4000, 'the lines flyout');
      await cdp.eval(`__t.click('${row}')`);
    }
    await D.wait(`d.tool === 'trendLine'`, 'the trend line tool');
    const a = await D.at(from[0], from[1]);
    const b = await D.at(to[0], to[1]);
    if (vp.mobile) await D.touchDrag(a.x, a.y, b.x, b.y);
    else {
      await D.click(a.x, a.y);
      await D.click(b.x, b.y);
    }
    const s = await D.wait(`d.count === ${before + 1} && !d.tool`, 'the finished trend line');
    return s.list[s.list.length - 1];
  };
  /** The rows of the watchlist as shown (on the phone its sheet is opened for the look). */
  const watchlistShown = async () => {
    if (vp.mobile) {
      await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
      await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 5`, 20000, 'the watchlist sheet');
    } else if (!(await cdp.eval(`__t.count('${sel('right-panel', '[data-panel="watchlist"]')}')`))) {
      await cdp.eval(`__t.click('${sel('rail-watchlist')}')`);
      await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 5`, 20000, 'the watchlist panel');
    }
    const rows = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-row')}')).map((r) => r.getAttribute('data-symbol'))`);
    if (vp.mobile) {
      await cdp.eval(`__t.click('${sel('sidebar-close')}')`);
      await cdp.waitFor(`__t.count('${sel('right-panel')}') === 0`, 3000, 'the sheet to close');
    }
    return rows;
  };
  /** Adds a Binance symbol the list does not have through the add-symbol dialog; returns it. */
  const addToWatchlist = async () => {
    const have = await watchlistShown();
    const symbol = ['LTCUSDT', 'TRXUSDT', 'ATOMUSDT', 'XLMUSDT', 'ETCUSDT', 'FILUSDT'].find((x) => !have.includes(x));
    if (!symbol) throw new Error(`the watchlist already holds every symbol the check adds: ${js(have)}`);
    if (vp.mobile) {
      await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
      await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 5`, 20000, 'the watchlist sheet');
    }
    await cdp.eval(`__t.click('${sel('watchlist-add')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="watchlist"]')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'the add-symbol dialog');
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', '${symbol}')`);
    const row = sel('search-row', `[data-symbol="${symbol}"]`);
    await cdp.waitFor(`__t.count('${row}') === 1`, 10000, `${symbol} in the results`);
    await cdp.eval(`__t.click('${row}')`);
    await cdp.waitFor(`document.querySelector('${row}').getAttribute('data-added') === 'true'`, 3000, `${symbol} added`);
    await cdp.eval(`__t.click('${sel('symbol-search')} ${sel('modal-close')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
    if (vp.mobile) {
      await cdp.eval(`__t.click('${sel('sidebar-close')}')`);
      await cdp.waitFor(`__t.count('${sel('right-panel')}') === 0`, 3000, 'the sheet to close');
    }
    return symbol;
  };
  /** The colour of rising candles, set as the settings dialog's Ok sets it; and how many pixels of a colour are drawn. */
  const setUpColor = (hex) => cdp.eval(`(() => { __openview.setChartSetting('symbol', 'upColor', ${js(hex)}); return true; })()`);
  const drawnIn = (r, g, b) => `__t.colorPixels('chart-1', ${r}, ${g}, ${b})`;
  /** What the QR code on the screen reads, from its pixels. */
  const readQr = async () => {
    const got = await cdp.eval(
      `(async () => { const svg = document.querySelector('${sel('code-qr')}'); const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)); await img.decode(); const n = 392; const c = document.createElement('canvas'); c.width = n; c.height = n; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, n, n); g.drawImage(img, 0, 0, n, n); const d = g.getImageData(0, 0, n, n).data; let bits = ''; for (let i = 0; i < d.length; i += 4) bits += d[i] < 128 ? '1' : '0'; return { n, bits }; })()`
    );
    const data = new Uint8ClampedArray(got.n * got.n * 4);
    for (let i = 0; i < got.bits.length; i++) {
      const v = got.bits[i] === '1' ? 0 : 255;
      data[i * 4] = v;
      data[i * 4 + 1] = v;
      data[i * 4 + 2] = v;
      data[i * 4 + 3] = 255;
    }
    const mod = await import('jsqr');
    const jsQR = typeof mod.default === 'function' ? mod.default : mod.default.default;
    const read = jsQR(data, got.n, got.n);
    return read ? read.data : null;
  };
  /** Enters a code on the screen that asks for one. */
  const enterCode = async (code) => {
    await cdp.eval(`__t.type('${sel('account-code-input')}', ${js(spaced(code))})`);
    await cdp.eval(`__t.click('${sel('account-enter')}')`);
  };
  /** "Create a new code" on that screen; returns what the next screen shows. */
  const createCode = async () => {
    await cdp.eval(`__t.click('${sel('account-create')}')`);
    return cdp.waitFor(
      `(() => { const d = document.querySelector('${sel('account-created')} ${sel('code-digits')}'); const q = document.querySelector('${sel('code-qr')}'); return d && q ? { code: d.getAttribute('data-code'), shown: d.innerText.trim(), size: parseFloat(getComputedStyle(d).fontSize), link: q.getAttribute('data-link'), note: __t.text('${sel('code-qr-note')}').trim(), title: document.querySelector('${sel('account-created')} h1').innerText.trim(), copy: __t.text('${sel('code-copy')}').trim(), next: __t.text('${sel('account-continue')}').trim() } : null; })()`,
      15000,
      'the new code on the screen'
    );
  };
  // The devices load the app several times: not on top of a minute in which the steps before spent much of a host's budget.
  if (!STEP_FILTER || STEP_FILTER.test('online')) {
    for (let i = 0; i < 70; i++) {
      const busy = Object.entries(NET_BUDGETS).filter(([host, spec]) => netLastMinute(host) > spec.budget * 0.3);
      if (!busy.length) break;
      if (i === 0) console.log(`waiting for the request budget of ${busy.map(([h]) => h).join(', ')} to recover before the other devices load the app`);
      await sleep(1000);
    }
  }

  if (GATE_MODE) {
    await step("online, the gate: without the cookie of an invite every address answers the same bare 404 (the page, a file of the app, the API, a link that is no invite) and names nothing; the link sets the cookie and lands on the app; with it the app and its API are one origin with the security headers; a change that does not come from the app's own page, the box's own commands and a directory are refused; a revoked invite is out at once", async () => {
      const root = BASE.replace(/\/+$/, '');
      const ask = (route, init) => rawRequest(root + route, init);
      const cookie = { cookie: `ov_invite=${gate.token}` };
      const asset = await mainCdp.eval(`(() => { const x = document.querySelector('script[type="module"][src]'); return x ? new URL(x.src).pathname : null; })()`);
      if (!asset || !asset.startsWith('/assets/')) throw new Error(`the page's script is ${asset}`);
      // A stranger.
      const stranger = await ask('/');
      if (stranger.status !== 404 || !/^<!doctype html>\s*<html><head><meta charset="utf-8"><title>404 Not Found<\/title><\/head><body><h1>Not Found<\/h1><\/body><\/html>\s*$/.test(stranger.text)) throw new Error(`the address without a cookie answers ${stranger.status}: ${js(stranger.text.slice(0, 200))}`);
      const closed = [
        ['GET', '/index.html'], ['GET', asset], ['GET', '/api/health'], ['GET', '/api/alerts'], ['GET', '/api/events'], ['GET', '/api/tv/status'], ['POST', '/api/account/create'], ['POST', '/api/account/enter'],
        ['GET', `/i/${'A'.repeat(43)}`], ['GET', '/i/nothing'], ['GET', '/.env'], ['GET', '/assets/'], ['GET', '/../../etc/passwd'], ['GET', '/%2e%2e/%2e%2e/etc/passwd'], ['OPTIONS', '/api/alerts'], ['GET', '/?code=123456'],
      ];
      for (const [method, route] of closed) {
        const out = await ask(route, method === 'POST' ? { method, headers: { 'content-type': 'application/json', origin: root }, body: '{}' } : { method });
        if (out.status !== 404 || out.text !== stranger.text || out.headers['set-cookie']) throw new Error(`${method} ${route} without a cookie: ${out.status}, ${out.text === stranger.text ? 'the same page' : js(out.text.slice(0, 120))}${out.headers['set-cookie'] ? ', with a cookie' : ''}`);
        const h = out.headers;
        if (h['content-security-policy'] !== "default-src 'none'; frame-ancestors 'none'" || h['referrer-policy'] !== 'no-referrer' || h['x-content-type-options'] !== 'nosniff' || h['cache-control'] !== 'no-store' || !/noindex/.test(h['x-robots-tag'] || '')) throw new Error(`${method} ${route} without a cookie: headers ${js(h)}`);
        if (/openview/i.test(out.text + js(h))) throw new Error(`the answer to a stranger names the app: ${js(h)}`);
      }
      // The link: the cookie for this browser alone, then the plain address. As the tunnel will pass it on (https): the cookie is Secure and bound to the host.
      const link = await ask(`/i/${gate.token}`);
      const set = String(link.headers['set-cookie'] || '');
      if (link.status !== 303 || link.headers.location !== '/' || !set.startsWith(`ov_invite=${gate.token}; `) || !/; HttpOnly/.test(set) || !/; SameSite=Lax/.test(set) || !/; Path=\//.test(set) || /Secure/.test(set) || link.headers['referrer-policy'] !== 'no-referrer' || link.headers['cache-control'] !== 'no-store') {
        throw new Error(`the invite link answers ${link.status} to ${link.headers.location} with the cookie flags "${set.replace(gate.token, '<token>')}"`);
      }
      const tunnel = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' };
      const far = await ask(`/i/${gate.token}`, { headers: tunnel });
      const farSet = String(far.headers['set-cookie'] || '');
      if (far.status !== 303 || !farSet.startsWith(`__Host-ov_invite=${gate.token}; `) || !/; Secure/.test(farSet) || !/; HttpOnly/.test(farSet) || !/; SameSite=Lax/.test(farSet) || !/max-age=31536000/.test(far.headers['strict-transport-security'] || '')) {
        throw new Error(`the invite link behind a proxy: ${far.status}, "${farSet.replace(gate.token, '<token>')}", HSTS ${far.headers['strict-transport-security']}`);
      }
      if ((await ask('/', { headers: { ...tunnel, ...cookie } })).status !== 404) throw new Error("the LAN's cookie opened the app for a request that came through a proxy");
      const farPage = await ask('/', { headers: { ...tunnel, cookie: `__Host-ov_invite=${gate.token}` } });
      if (farPage.status !== 200 || !/max-age=31536000/.test(farPage.headers['strict-transport-security'] || '')) throw new Error(`the app behind a proxy with its cookie: ${farPage.status}, HSTS ${farPage.headers['strict-transport-security']}`);
      // With the cookie: the app, its files and its API under this one origin.
      const page = await ask('/', { headers: cookie });
      const csp = page.headers['content-security-policy'] || '';
      if (page.status !== 200 || !/<div id="root">/.test(page.text) || !/^text\/html/.test(page.headers['content-type'] || '')) throw new Error(`the app's page with the cookie: ${page.status} ${page.headers['content-type']}`);
      for (const part of ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "connect-src 'self' https: wss:"]) if (!csp.includes(part)) throw new Error(`the page's Content-Security-Policy lacks "${part}": ${csp}`);
      if (/unsafe-eval|script-src[^;]*unsafe-inline/.test(csp)) throw new Error(`the page's Content-Security-Policy lets scripts in that are not the app's files: ${csp}`);
      if (page.headers['referrer-policy'] !== 'no-referrer' || page.headers['x-frame-options'] !== 'DENY' || page.headers['x-content-type-options'] !== 'nosniff' || page.headers['cache-control'] !== 'private, no-cache' || page.headers['strict-transport-security']) throw new Error(`the page's headers: ${js({ ...page.headers, 'set-cookie': undefined })}`);
      if (!String(page.headers['set-cookie'] || '').startsWith(`ov_invite=${gate.token}; `)) throw new Error('a visit does not renew the cookie');
      const file = await ask(asset, { headers: cookie });
      if (file.status !== 200 || !/^text\/javascript/.test(file.headers['content-type'] || '') || file.headers['cache-control'] !== 'private, max-age=31536000, immutable' || file.text.length < 100000) throw new Error(`the app's script with the cookie: ${file.status} ${file.headers['content-type']} ${file.headers['cache-control']} ${file.text.length} bytes`);
      const packed = await ask(asset, { headers: { ...cookie, 'accept-encoding': 'br, gzip' } });
      if (packed.status !== 200 || packed.headers['content-encoding'] !== 'br' || !(Number(packed.headers['content-length']) < file.text.length / 2)) throw new Error(`the script is not sent compressed: ${packed.headers['content-encoding']} ${packed.headers['content-length']} of ${file.text.length}`);
      for (const route of ['/assets/', '/assets', '/.env', '/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/assets/../../package.json', '/package.json', '/server/gate/main.ts']) {
        const out = await ask(route, { headers: cookie });
        if (out.status !== 404 || out.text !== stranger.text) throw new Error(`${route} with the cookie answers ${out.status}: ${js(out.text.slice(0, 80))}`);
      }
      const health = await ask('/api/health', { headers: cookie });
      if (health.status !== 200 || js(health.data) !== js({ ok: true, service: 'openview-alerts' })) throw new Error(`/api/health through the gate says more than that it runs: ${health.status} ${js(health.data).slice(0, 200)}`);
      const noCode = await ask('/api/alerts', { headers: cookie });
      if (noCode.status !== 401 || noCode.data.code !== 'code') throw new Error(`the API without a code: ${noCode.status} ${js(noCode.data)}`);
      for (const route of ['/api/tv/status', '/api/events']) {
        const out = await ask(route, { headers: cookie });
        if (out.status !== 401) throw new Error(`${route} through the gate without a code: ${out.status}`);
      }
      const mine = await ask('/api/alerts', { headers: { ...cookie, 'x-openview-code': ACCOUNT.code } });
      if (mine.status !== 200 || !Array.isArray(mine.data.alerts) || mine.headers['cache-control'] !== 'no-store' || mine.headers['access-control-allow-origin']) throw new Error(`the API with the cookie and a code: ${mine.status} ${js(mine.headers)}`);
      // A change must come from the app's own page.
      const change = (extra) => ask('/api/log', { method: 'DELETE', headers: { ...cookie, 'x-openview-code': ACCOUNT.code, ...extra } });
      for (const [label, extra] of [['no Origin', {}], ['the Origin of another site', { origin: 'https://example.org' }], ['a cross-site fetch', { origin: root, 'sec-fetch-site': 'cross-site' }]]) {
        const out = await change(extra);
        if (out.status !== 403 || out.data.error !== 'This request did not come from the app.') throw new Error(`a change with ${label}: ${out.status} ${js(out.data)}`);
      }
      const own = await change({ origin: root });
      if (own.status !== 200 || !own.data.ok) throw new Error(`a change from the app's own page: ${own.status} ${js(own.data)}`);
      const admin = await ask('/api/admin/accounts', { headers: { ...cookie, 'x-openview-code': ACCOUNT.code } });
      if (admin.status !== 404) throw new Error(`the box's own commands through the gate: ${admin.status}`);
      const big = await ask('/api/alerts', { method: 'POST', headers: { ...cookie, 'x-openview-code': ACCOUNT.code, origin: root, 'content-type': 'application/json' }, body: JSON.stringify({ pad: 'x'.repeat(70000) }) });
      if (big.status !== 413) throw new Error(`a body of 70 KB for an alert: ${big.status}`);
      // A browser: nothing without the link, the app's first screen with it; the cookie is not the page's to read.
      const X = await openDevice('X');
      let seen = '';
      try {
        await X.cdp.send('Page.navigate', { url: BASE });
        const nothing = await X.cdp.waitFor(`document.readyState === 'complete' && document.title === '404 Not Found' ? document.body.innerText.trim() : null`, 15000, 'the 404 page of a browser without the invite');
        if (nothing !== 'Not Found' || (await X.cdp.eval(`document.scripts.length + document.querySelectorAll('link').length`)) !== 0) throw new Error(`a browser without the invite sees "${nothing}"`);
        await X.start();
        await on(X, async () => {
          await codeScreen('the first screen of the app after the invite link');
          const there = await cdp.eval(`({ path: location.pathname + location.search, cookie: document.cookie, referrer: document.referrer })`);
          if (there.path !== '/' || there.cookie !== '' || there.referrer !== '') throw new Error(`after the invite link: ${js({ path: there.path, cookieVisible: there.cookie !== '', referrer: there.referrer !== '' })}`);
          seen = (await cdp.eval(`__t.text('${sel('account-code')} h1')`)).trim();
        });
      } finally {
        await X.close();
      }
      // A revoked invite: its cookie opens nothing from the next second on.
      const other = await addCheckInvite('ui-check-revoked');
      try {
        if ((await ask('/', { headers: { cookie: `ov_invite=${other.token}` } })).status !== 200) throw new Error('a second invite of the check does not open the app');
        invitesStore.revoke(other.id);
        await sleep(1300);
        const after = await ask('/', { headers: { cookie: `ov_invite=${other.token}` } });
        const afterApi = await ask('/api/health', { headers: { cookie: `ov_invite=${other.token}` } });
        const afterLink = await ask(`/i/${other.token}`);
        if (after.status !== 404 || afterApi.status !== 404 || afterLink.status !== 404 || after.text !== stranger.text) throw new Error(`a revoked invite: the page ${after.status}, the API ${afterApi.status}, its link ${afterLink.status}`);
      } finally {
        removeCheckInvite(other.id);
      }
      return `${closed.length + 1} addresses answer the same 404 to a stranger; the link: 303 to / with an HttpOnly, SameSite=Lax cookie (Secure and __Host- behind a proxy, with HSTS); the app, ${asset} (${file.text.length} bytes, ${packed.headers['content-length']} as br) and the API under ${root}; changes without the app's Origin, /api/admin and a 70 KB body refused; a browser sees "Not Found", then "${seen}"; a revoked invite answers 404`;
    });
  }

  await step("online, a new device: the code is asked for before anything of the app is loaded; a code the box does not know is refused; Create a new code shows the code large with Copy and the QR of this site's address with the code; the app then opens with no setup; a trend line, a watchlist symbol and a candle colour are kept by the box under the code, key for key what the browser holds; the main menu shows the code again", async () => {
    const B = await openDevice('B');
    online.B = B;
    await B.start();
    return on(B, async () => {
      await codeScreen();
      const first = await cdp.eval(`({ app: typeof window.__openview, charts: __t.count('${sel('chart')}'), title: __t.text('${sel('account-code')} h1').trim(), focus: document.activeElement === document.querySelector('${sel('account-code-input')}'), buttons: [__t.text('${sel('account-enter')}').trim(), __t.text('${sel('account-create')}').trim()], setup: Object.keys(localStorage).filter((k) => k.startsWith('openview_') && !/^openview_(cache_v1_|net_v1_|hl_universe_v1$|tv_symbols_v1$|dex_pairs_v1$|alerts_service_v1$)/.test(k)) })`);
      if (first.app !== 'undefined' || first.charts !== 0) throw new Error(`the app is loaded before the code is known: ${js(first)}`);
      if (first.title !== 'Enter your code' || js(first.buttons) !== js(['Enter', 'Create a new code']) || first.setup.length !== 0) throw new Error(`the first screen: ${js(first)}`);
      if (!vp.mobile && !first.focus) throw new Error('the code field is not focused');
      const fits = await cdp.eval(`(() => { const r = document.querySelector('${sel('account-code')}').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; })()`);
      if (!fits) throw new Error('the screen that asks for the code does not fit the window');
      await shot('online-code');
      await grabText();
      // Not a code, and a code the box does not know.
      await cdp.eval(`__t.type('${sel('account-code-input')}', '1234')`);
      await cdp.eval(`__t.click('${sel('account-enter')}')`);
      await cdp.waitFor(`(__t.text('${sel('account-error')}') || '').trim() === 'A code is six digits.'`, 3000, 'the refusal of four digits');
      await enterCode(ACCOUNT.code === '135790' ? '246801' : '135790');
      await cdp.waitFor(`(__t.text('${sel('account-error')}') || '').trim() === 'This code is not known here.'`, 8000, 'the refusal of a code the box does not know');
      if ((await cdp.eval(`typeof window.__openview`)) !== 'undefined') throw new Error('the app was loaded after a wrong code');
      // A new code.
      const made = await createCode();
      const origin = await cdp.eval('location.origin');
      if (!/^\d{6}$/.test(made.code) || made.shown !== spaced(made.code) || made.size < 36 || made.title !== 'This is your code' || made.copy !== 'Copy' || made.next !== 'I have noted it: open OpenView') throw new Error(`the new code's screen: ${js({ ...made, code: made.code.length, shown: made.shown.length, link: undefined })}`);
      if (made.link !== `${origin}/?code=${made.code}`) throw new Error("the QR code's address is not this site's with the code");
      if ((await readQr()) !== made.link) throw new Error('the QR code as drawn does not read as its address');
      if (!/^For the phone/.test(made.note)) throw new Error(`under the QR code: "${made.note}"`);
      // Copy, with a real click: on plain http (the LAN's addresses) there is no clipboard API and the app copies with
      // the old command on a selected field, which a browser obeys only inside a click of the person. What that
      // command copied is read from its `copy` event; with the clipboard API, from the clipboard.
      const copyAt = await cdp.eval(`(() => { window.__copyEvent = null; document.addEventListener('copy', (e) => { const t = e.target; window.__copyEvent = t && 'value' in t ? t.value : String(getSelection()); }, { once: true, capture: true }); const r = document.querySelector('${sel('code-copy')}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, api: !!(window.isSecureContext && navigator.clipboard) }; })()`);
      await D.click(copyAt.x, copyAt.y, 120);
      await cdp.waitFor(`__t.text('${sel('code-copy')}').trim() === 'Copied'`, 3000, 'the Copy button to say Copied');
      const clip = copyAt.api ? await cdp.eval(`navigator.clipboard.readText().catch(() => null)`) : await cdp.eval('window.__copyEvent');
      if (copyAt.api ? clip !== null && clip !== made.code : clip !== made.code) throw new Error(`what Copy put on the clipboard (${copyAt.api ? 'the clipboard API' : 'the copy command'}) is not the code`);
      if ((await cdp.eval(`document.querySelectorAll('body > textarea').length`)) !== 0) throw new Error('a copy field was left in the page');
      await shot('online-new-code');
      await grabText();
      const account = await codeCall(made.code, 'GET', '/api/account');
      if (account.status !== 200 || account.body.account.owner !== false || account.body.account.keys !== 0) throw new Error(`the new account on the box: ${account.status} ${js(account.body)}`);
      online.code = made.code;
      await cdp.eval(`__t.click('${sel('account-continue')}')`);
      await appLoaded(`c.symbol === 'BTCUSDT' && c.drawing.count === 0`, 'the app with no setup after the new code');
      if ((await cdp.eval(`__t.count('${sel('account-gate')}')`)) !== 0) throw new Error('the code screen stays over the app');
      const sync = await synced('the sync at rest after the first load');
      if (sync.code !== made.code) throw new Error('the browser is signed in with another code than the one it made');
      // What a person makes: a line, a symbol in the list, a colour.
      const errorsBefore = cdp.exceptions.length;
      const line = vp.mobile ? await drawLine([0.25, 0.4], [0.7, 0.55]) : await drawLine([0.3, 0.35], [0.55, 0.5]);
      const symbol = await addToWatchlist();
      await setUpColor('#ff00ff');
      await cdp.waitFor(`${drawnIn(255, 0, 255)} > 20`, 8000, 'the rising candles in the new colour');
      // One of the person's own API keys (a made-up one): it follows the code too, and the box keeps it encrypted.
      const secret = `sk-or-uicheck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      // (The accounts of the viewports before this one have sealed keys of their own in the box's files.)
      let onDisk = { files: 0, sealed: 0, plain: 0 };
      const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(file);
          else {
            const text = readFileSync(file, 'utf8');
            onDisk.files++;
            if (text.includes(secret)) onDisk.plain++;
            if (text.includes('"k":"openview_openrouter_api_key"') && /"e":\{"iv":"[^"]+","tag":"[^"]+","data":"[^"]+"\}/.test(text) && !/"s":/.test(text)) onDisk.sealed++;
            // (As a number of its own: six digits inside a time stamp or a hash are not the code.)
            if (new RegExp(`(?<![0-9A-Za-z])${made.code}(?![0-9A-Za-z])`).test(text)) throw new Error(`a file of the box holds the code itself: ${path.basename(file)}`);
          }
        }
      };
      walk(path.join(alertsDir, 'accounts'));
      const sealedBefore = onDisk.sealed;
      await cdp.eval(`(() => { localStorage.setItem('openview_openrouter_api_key', ${js(secret)}); return true; })()`);
      const { kept } = await sameAsBox(made.code, 'the line, the symbol, the colour and the key sent to the box');
      if (kept.get('openview_openrouter_api_key') !== secret) throw new Error('the box does not give the API key back to its own code');
      onDisk = { files: 0, sealed: 0, plain: 0 };
      walk(path.join(alertsDir, 'accounts'));
      if (onDisk.plain !== 0 || onDisk.sealed !== sealedBefore + 1) throw new Error(`the API key in the box's files: readable in ${onDisk.plain}, sealed in ${onDisk.sealed - sealedBefore} more of ${onDisk.files}`);
      online.secret = secret;
      const drawn = JSON.parse(kept.get('openview_drawings_v2_BTCUSDT') || 'null');
      if (!drawn || drawn.drawings.length !== 1 || drawn.drawings[0].id !== line.id) throw new Error(`the box has the drawings ${js(drawn && drawn.drawings.map((d) => d.tool))}`);
      if (!(kept.get('openview_watchlists_v3') || '').includes(`"${symbol}"`)) throw new Error(`the watchlists on the box lack ${symbol}`);
      if (!/"upColor":"#ff00ff"/.test(kept.get('openview_chart_settings_v1') || '')) throw new Error('the chart settings on the box lack the new colour');
      const stray = [...kept.keys()].filter((k) => !SYNC.syncable(k));
      if (stray.length) throw new Error(`the box keeps what stays in a browser: ${js(stray)}`);
      // The menu: the code again, and what the box keeps under it.
      await noteWrites();
      const menuAt = Date.now();
      await cdp.eval(`__t.click('${sel('main-menu')}')`);
      await cdp.waitFor(`__t.count('${sel('menu-show-code')}') === 1 && __t.count('${sel('menu-switch-code')}') === 1`, 4000, 'the main menu with its two rows for the code');
      const rows = await cdp.eval(`[__t.text('${sel('menu-show-code')}'), __t.text('${sel('menu-switch-code')}')].map((t) => t.replace(/\\s+/g, ' ').trim())`);
      if (!/^Show my code/.test(rows[0]) || rows[1] !== `Switch code… ${spaced(made.code)}`) throw new Error(`the menu's rows for the code: ${js(rows.map((r) => r.replace(/\d/g, '·')))}`);
      await cdp.eval(`__t.click('${sel('menu-show-code')}')`);
      // (What the box keeps is asked when the dialog opens: the count follows a moment after it.)
      const dialog = await cdp.waitFor(`(() => { const d = document.querySelector('${sel('code-dialog')} ${sel('code-digits')}'); const u = document.querySelector('${sel('code-usage')}'); const q = document.querySelector('${sel('code-dialog')} ${sel('code-qr')}'); return d && u && q && u.innerText.includes('${kept.size} saved items, ') ? { code: d.getAttribute('data-code'), usage: u.innerText.replace(/\\s+/g, ' ').trim(), status: u.getAttribute('data-status'), link: q.getAttribute('data-link') } : null; })()`, 10000, `the dialog with the code and the ${kept.size} items the box keeps under it`);
      if (dialog.code !== made.code || dialog.link !== made.link || dialog.status !== 'synced' || !new RegExp(`^Everything in this browser is saved under this code\\. ${kept.size} saved items, [\\d.]+ MB of 20\\.0 MB\\.$`).test(dialog.usage)) throw new Error(`"Your code" reads ${js({ ...dialog, code: dialog.code === made.code, link: dialog.link === made.link })} with ${kept.size} keys on the box; written since the menu was opened: ${await writesNoted(menuAt)}`);
      if (process.env.SYNC_WRITES) console.log(`    "Your code", written since the menu was opened: ${await writesNoted(menuAt)}`);
      const box = await D.rect(sel('code-dialog'));
      if (box.x < 0 || box.right > vp.width + 1 || box.y < 0 || box.bottom > vp.height + 1) throw new Error(`the dialog with the code does not fit the window: ${js(box)}`);
      await shot('online-my-code');
      await grabText();
      await cdp.eval(`__t.click('${sel('code-dialog')} ${sel('modal-close')}')`);
      await cdp.waitFor(`__t.count('${sel('code-dialog')}') === 0`, 3000, 'the dialog to close');
      if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
      online.lines = 1;
      online.lineId = line.id;
      online.symbol = symbol;
      return `"${first.title}" before the app; a six digit code at ${made.size}px with its QR (read back from its pixels)${clip === null ? '' : `, copied to the clipboard (${copyAt.api ? 'clipboard API' : 'copy command'})`}; ${kept.size} keys on the box, the same as in the browser (a line on BTCUSDT, ${symbol} in the list, #ff00ff candles, an API key that is sealed in the box's ${onDisk.files} files, which hold neither it nor the code); "${dialog.usage}"`;
    });
  });

  await step('online, a second device with the same code: it loads the line, the list and the colour; what one device draws, adds or recolours shows on the other within seconds and without a reload, both ways, a dragged pane height too; while the box is away a device works on, also across a reload, and sends its changes when the box is back', async () => {
    const B = online.B;
    if (!B || !online.code || !online.lineId) throw new Error('the step before left no device signed in with a code');
    const C = await openDevice('C');
    online.C = C;
    await C.start();
    const t0 = Date.now();
    await on(C, async () => {
      await codeScreen();
      await enterCode(online.code);
      await appLoaded(`c.drawing.count === 1`, 'the app with the line of the first device');
      if ((await D.state()).list[0].id !== online.lineId) throw new Error('the line on the second device is not the one drawn on the first');
      if (!(await watchlistShown()).includes(online.symbol)) throw new Error(`the watchlist of the second device lacks ${online.symbol}`);
      await cdp.waitFor(`${drawnIn(255, 0, 255)} > 20`, 8000, 'the candles in the colour set on the first device');
      if ((await cdp.eval(`localStorage.getItem('openview_openrouter_api_key')`)) !== online.secret) throw new Error("the second device did not get the person's API key");
      await synced('the second device at rest');
      await cdp.eval('window.__sameDocument = true');
    });
    const loadedIn = Date.now() - t0;
    // First to second.
    const t1 = Date.now();
    const second = await on(B, async () => {
      const line = vp.mobile ? await drawLine([0.2, 0.75], [0.65, 0.85]) : await drawLine([0.25, 0.72], [0.6, 0.82]);
      await setUpColor('#00ffff');
      return line;
    });
    const symbol2 = await on(B, addToWatchlist);
    const followed = await on(C, async () => {
      const s = await D.wait(`d.count === 2`, 'the second line of the other device', 25000);
      const at = Date.now() - t1;
      if (!s.list.some((d) => d.id === second.id)) throw new Error('the second line here is not the one drawn there');
      await cdp.waitFor(`${drawnIn(0, 255, 255)} > 20 && ${drawnIn(255, 0, 255)} === 0`, 25000, 'the candles recoloured on the other device');
      await cdp.waitFor(`(localStorage.getItem('openview_watchlists_v3') || '').includes('"${symbol2}"')`, 25000, `${symbol2}, added on the other device, in this browser's lists`);
      if (!(await watchlistShown()).includes(symbol2)) throw new Error(`${symbol2}, added on the other device, is kept here but not shown in the list`);
      if (!(await cdp.eval('window.__sameDocument === true'))) throw new Error('the second device loaded anew to follow the first');
      return at;
    });
    // Second to first.
    const third = await on(C, async () => {
      const line = vp.mobile ? await drawLine([0.3, 0.2], [0.75, 0.3]) : await drawLine([0.2, 0.2], [0.45, 0.28]);
      await setUpColor('#089981');
      return line;
    });
    await on(B, async () => {
      const s = await D.wait(`d.count === 3`, 'the line drawn on the second device, on the first', 25000);
      if (!s.list.some((d) => d.id === third.id)) throw new Error('the third line on the first device is not the one drawn on the second');
      await cdp.waitFor(`${drawnIn(0, 255, 255)} === 0 && __t.candlePixels('chart-1').up > 40`, 25000, "the candles back in TradingView's green on the first device");
    });
    online.lines = 3;
    let paneKept = '';
    if (vp.extras) {
      // A pane's height follows the code like the rest: RSI's pane, dragged on the first device, has the same share
      // of the chart on the second (the pin is kept with the indicator, src/chart/paneModel.ts).
      const paneShares = () => cdp.eval(`(() => { const l = __t.chart('chart-1').paneLayout; const sum = l.heights.reduce((a, b) => a + b, 0); return l.heights.map((h) => h / sum); })()`);
      const twoPanes = (label, ms = 10000) => cdp.waitFor(`(() => { const l = __t.chart('chart-1').paneLayout; return l && l.heights.length === 2 ? l : null; })()`, ms, label);
      const dragged = await on(B, async () => {
        await cdp.eval(`__t.click('${sel('open-indicators')}')`);
        await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 8000, 'indicators dialog');
        await cdp.eval(`__t.type('${sel('indicator-search')}', 'relative strength')`);
        await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="RSI"]')}') === 1`, 5000, 'RSI search result');
        await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="RSI"]')} ${sel('indicator-add')}')`);
        await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
        const before = await twoPanes('the RSI pane');
        await sleep(400);
        const pane = (await D.state()).pane;
        const x = Math.round(pane.left + pane.width / 2);
        const y = Math.round(pane.top + before.tops[1] - 1);
        await D.drag(x, y, x, y + 70, 8);
        const after = await cdp.eval(`__t.chart('chart-1').paneLayout.heights`);
        if (Math.abs(after[1] - (before.heights[1] - 70)) > 2) throw new Error(`RSI's pane after the drag on the first device: ${js(after)} from ${js(before.heights)}`);
        return paneShares();
      });
      await on(C, async () => {
        await twoPanes('the RSI pane added on the other device', 25000);
        await cdp.waitFor(`(() => { const l = __t.chart('chart-1').paneLayout; const sum = l.heights.reduce((a, b) => a + b, 0); return l.heights.length === 2 && Math.abs(l.heights[1] / sum - ${dragged[1]}) < 0.005; })()`, 25000, `RSI's pane at the ${(dragged[1] * 100).toFixed(1)}% of the chart it was dragged to on the other device`);
        if (!(await cdp.eval('window.__sameDocument === true'))) throw new Error('the second device loaded anew to follow the pane');
      });
      // Removed again, for the steps that count what the devices keep.
      await on(B, async () => {
        await cdp.eval(`document.querySelector('${sel('legend-indicator', '[data-type="RSI"]')} ${sel('legend-remove')}').click()`);
        await cdp.waitFor(`__t.chart('chart-1').paneLayout.heights.length === 1`, 8000, 'the RSI pane to go');
      });
      await on(C, () => cdp.waitFor(`__t.chart('chart-1').paneLayout.heights.length === 1`, 25000, 'the RSI pane to go on the second device too'));
      paneKept = `; RSI's pane dragged to ${(dragged[1] * 100).toFixed(1)}% of the chart on the first has it on the second`;
    }
    let away = '';
    if (vp.extras) {
      // The box is away: the first device works on.
      await stopAlertsService(true);
      let fourth;
      try {
        fourth = await on(B, async () => {
          const line = await drawLine([0.62, 0.3], [0.85, 0.42]);
          await cdp.waitFor(`(() => { const s = __openview.sync(); return s.status === 'offline' && s.dirty.includes('openview_drawings_v2_BTCUSDT'); })()`, 30000, 'the device to note that the box is away and keep the change for later');
          await reload(`__t.chart('chart-1').drawing && __t.chart('chart-1').drawing.count === 4`, 'the app with its four lines while the box is away');
          const s = await cdp.eval(`__openview.sync()`);
          if (!s.running || s.status !== 'offline' || !s.dirty.includes('openview_drawings_v2_BTCUSDT')) throw new Error(`after a reload without the box: ${js({ ...s, code: undefined })}`);
          await cdp.eval(`__t.click('${sel('main-menu')}')`);
          await cdp.waitFor(`__t.count('${sel('menu-show-code')}') === 1`, 4000, 'the main menu');
          await cdp.eval(`__t.click('${sel('menu-show-code')}')`);
          away = (await cdp.waitFor(`(() => { const u = document.querySelector('${sel('code-usage')}'); return u && u.getAttribute('data-status') === 'offline' ? u.innerText.replace(/\\s+/g, ' ').trim() : null; })()`, 8000, 'the dialog to say that the box does not answer'));
          if (!/^The box does not answer: \d+ changes? (is|are) kept in this browser and sent when it does\./.test(away)) throw new Error(`"Your code" while the box is away: "${away}"`);
          await grabText();
          await cdp.eval(`__t.click('${sel('code-dialog')} ${sel('modal-close')}')`);
          return line;
        });
      } finally {
        await startAlertsService();
      }
      await on(B, () => synced('the change made while the box was away, sent once it is back', 90000));
      await on(C, async () => {
        const s = await D.wait(`d.count === 4`, 'the line drawn while the box was away, on the other device', 90000);
        if (!s.list.some((d) => d.id === fourth.id)) throw new Error('the fourth line on the second device is not the one drawn while the box was away');
      });
      online.lines = 4;
    }
    for (const device of [B, C]) if (device.cdp.exceptions.length) throw new Error(`exceptions on device ${device.name}: ${device.cdp.exceptions.slice(0, 3).join(' | ').slice(0, 300)}`);
    return `the second device loaded the setup in ${(loadedIn / 1000).toFixed(1)} s; a line drawn on the first showed on the second after ${(followed / 1000).toFixed(1)} s, with ${symbol2} and the colour, no reload; a line and the colour back the other way${paneKept}${away ? `; without the box: "${away}", the line kept across a reload and sent when the box was back` : ''}`;
  });

  await step("online, a browser that already has a setup (one from before the codes): after its code it is asked which setup stays; Upload this browser's setup puts every saved item under the new code and loses none; a browser that has a setup too and enters that code may load the code's instead, after a second question, and its own is put aside; Switch code from the menu loads another code's setup without a question when all of this browser's is on the box, a change made in the moment of leaving included", async () => {
    const B = online.B;
    const C = online.C;
    if (!B || !C || !online.code) throw new Error('the steps before left no devices signed in with a code');
    // What a browser from before the codes holds: the first device's setup as its localStorage has it, without a sign-in.
    const old = Object.fromEntries(await on(B, storageHere));
    const items = Object.keys(old).length;
    if (!old.openview_drawings_v2_BTCUSDT || !old.openview_watchlists_v3 || !old.openview_chart_settings_v1) throw new Error(`the setup to start from lacks a part: ${js(Object.keys(old))}`);
    const Dv = await openDevice('D', old);
    await Dv.start();
    const up = await on(Dv, async () => {
      await codeScreen();
      const made = await createCode();
      await cdp.eval(`__t.click('${sel('account-continue')}')`);
      const ask = await cdp.waitFor(`(() => { const m = document.querySelector('${sel('account-merge')}'); return m ? { title: m.querySelector('h1').innerText.trim(), text: __t.text('${sel('account-merge-text')}').replace(/\\s+/g, ' ').trim(), upload: __t.text('${sel('account-upload')}').trim(), load: __t.text('${sel('account-load')}').trim(), app: typeof window.__openview } : null; })()`, 15000, 'the question which setup stays');
      const want = { title: 'This browser already has a setup', text: `Charts, drawings, watchlists and settings are saved in this browser (${items} saved items). Code ${spaced(made.code)} has nothing on the box yet.`, upload: `Upload this browser's setup to code ${spaced(made.code)}`, load: 'Start with an empty setup instead', app: 'undefined' };
      if (js(ask) !== js(want)) throw new Error(`the question reads ${js(ask).replace(/\d{3} \d{3}/g, '··· ···')}`);
      if ((await boxSetup(made.code)).size !== 0 || canon(await storageHere()) !== canon(old)) throw new Error('something changed before the question was answered');
      const fits = await cdp.eval(`(() => { const r = document.querySelector('${sel('account-merge')}').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && document.documentElement.scrollWidth <= innerWidth; })()`);
      if (!fits) throw new Error('the question does not fit the window');
      await shot('online-upload');
      await grabText();
      await cdp.eval(`__t.click('${sel('account-upload')}')`);
      await appLoaded(`c.drawing.count === ${online.lines}`, 'the app with the lines this browser had');
      const { kept, mine } = await sameAsBox(made.code, "this browser's setup sent to the box");
      // Nothing lost: every item the browser had is still in it, and the box has every item the browser holds.
      const lost = Object.keys(old).filter((k) => !mine.has(k));
      if (lost.length) throw new Error(`the upload lost ${js(lost)} in this browser`);
      for (const k of ['openview_drawings_v2_BTCUSDT', 'openview_watchlists_v3']) if (mine.get(k) !== old[k]) throw new Error(`${k} changed with the upload`);
      if (!(await watchlistShown()).includes(online.symbol)) throw new Error(`the watchlist lost ${online.symbol}`);
      // One more line here: this code's setup is not the first code's any more.
      await (vp.mobile ? drawLine([0.2, 0.6], [0.6, 0.66]) : drawLine([0.62, 0.62], [0.88, 0.7]));
      await synced('the new line sent to the box');
      return { code: made.code, keys: kept.size, text: ask.text.replace(/\d{3} \d{3}/, '··· ···') };
    });
    const lines3 = online.lines + 1;
    // A browser with a setup of its own that enters the code which has one too.
    const ownColour = '#ab12cd';
    const settings = old.openview_chart_settings_v1.replace(/"upColor":"#[0-9a-fA-F]{6}"/, `"upColor":"${ownColour}"`);
    if (!settings.includes(ownColour)) throw new Error('the chart settings to start from have no candle colour');
    const E = await openDevice('E', { ...old, openview_chart_settings_v1: settings });
    await E.start();
    let linked = '';
    const replaced = await on(E, async () => {
      await codeScreen();
      // The address a QR code holds: the code leaves the address at once and waits in the field; nothing is done before Enter.
      await cdp.eval('window.__stale = true');
      await cdp.send('Page.navigate', { url: `${BASE.replace(/\/+$/, '')}/?code=${up.code}` });
      const typed = await cdp.waitFor(`(() => { if (window.__stale) return null; const i = document.querySelector('${sel('account-code-input')}'); return i && i.value ? { value: i.value, address: location.pathname + location.search, app: typeof window.__openview, signedIn: localStorage.getItem('openview_account_v1') !== null } : null; })()`, 30000, "the code of the address in the code's field");
      if (typed.value !== spaced(up.code) || typed.address !== '/' || typed.app !== 'undefined' || typed.signedIn) throw new Error(`after the address with a code: ${js({ ...typed, value: typed.value === spaced(up.code) })}`);
      linked = 'the code of an address waits in the field, the address is the plain one again';
      await cdp.eval(`__t.click('${sel('account-enter')}')`);
      const ask = await cdp.waitFor(`(() => { const m = document.querySelector('${sel('account-merge')}'); return m ? { text: __t.text('${sel('account-merge-text')}').replace(/\\s+/g, ' ').trim(), upload: __t.text('${sel('account-upload')}').trim(), load: __t.text('${sel('account-load')}').trim() } : null; })()`, 15000, 'the question which setup stays');
      const boxItems = (await boxSetup(up.code)).size;
      const want = { text: `Charts, drawings, watchlists and settings are saved in this browser (${items} saved items). Code ${spaced(up.code)} has a setup of its own on the box (${boxItems} items).`, upload: `Upload this browser's setup to code ${spaced(up.code)}`, load: `Load the setup of code ${spaced(up.code)} instead` };
      if (js(ask) !== js(want)) throw new Error(`the question reads ${js(ask).replace(/\d{3} \d{3}/g, '··· ···')}`);
      await cdp.eval(`__t.click('${sel('account-load')}')`);
      const sure = (await cdp.waitFor(`__t.text('${sel('account-load-confirm')}')`, 3000, 'the second question')).replace(/\s+/g, ' ').trim();
      if (!/^This browser's own setup is replaced on this device\. Sure\? Back Replace it$/.test(sure)) throw new Error(`the second question reads "${sure}"`);
      await shot('online-replace');
      await grabText();
      if (canon(await storageHere()) !== canon({ ...old, openview_chart_settings_v1: settings })) throw new Error('something changed before the second question was answered');
      await cdp.eval(`__t.click('${sel('account-load-yes')}')`);
      await appLoaded(`c.drawing.count === ${lines3}`, "the app with the code's lines");
      const { kept, mine } = await sameAsBox(up.code, "this browser at rest with the code's setup");
      if ((mine.get('openview_chart_settings_v1') || '').includes(ownColour) || (kept.get('openview_chart_settings_v1') || '').includes(ownColour)) throw new Error("this browser's own colour stayed, here or on the box");
      const aside = await cdp.eval(`(() => { try { const b = JSON.parse(localStorage.getItem('openview_sync_backup_v1')); return { keys: Object.keys(b.data).length, colour: b.data.openview_chart_settings_v1.includes(${js(ownColour)}), at: b.at }; } catch (e) { return null; } })()`);
      if (!aside || aside.keys !== items || !aside.colour || Math.abs(aside.at - Date.now()) > 120000) throw new Error(`what this browser held was not put aside: ${js(aside)}`);
      return sure;
    });
    await E.close();
    // Switch code on the second device (all of its setup is on the box under the first code): no question, the other code's setup.
    const leaving = '#2962fe';
    await on(C, async () => {
      // The precondition, waited for: a change of this device still on its way to the box would rightly bring the question.
      await noteWrites();
      await synced('the second device with all of its setup on the box before Switch code');
      const syncedAt = Date.now();
      await cdp.eval(`__t.click('${sel('main-menu')}')`);
      await cdp.waitFor(`__t.count('${sel('menu-switch-code')}') === 1`, 4000, 'the main menu');
      await cdp.eval(`__t.click('${sel('menu-switch-code')}')`);
      const text = (await cdp.waitFor(`__t.text('${sel('switch-code-dialog')}')`, 4000, 'the Switch code dialog')).replace(/\s+/g, ' ').trim();
      if (!text.includes(`This browser is signed in with code ${spaced(online.code)}. Its setup stays on the box under that code.`)) throw new Error(`Switch code reads "${text.replace(/\d{3} \d{3}/g, '··· ···')}"`);
      await grabText();
      await cdp.eval('window.__stale = true');
      // One more change in the very moment of leaving (the colour of a line chart, and OK in the same breath). The app
      // sends it before it lets go of the code, and with it the open layout's saved copy, which trails a change by up
      // to 1.5 s (by 8 s and more after a change from another device). Until Nov 23 that copy was written while the
      // page left, after the sync had stopped: the browser then held one item the box never got and was asked which
      // setup stays (the phone-390 failures of this step: there Switch code came some 2 s after that copy was due).
      await cdp.eval(`(() => { __openview.setChartSetting('symbol', 'lineColor', ${js(leaving)}); __t.click('${sel('switch-code-ok')}'); return true; })()`);
      await cdp.waitFor(`!window.__stale && __t.count('${sel('account-code')}') === 1`, 30000, 'the screen that asks for the code after Switch code');
      if ((await storageHere()).size === 0) throw new Error('Switch code emptied the browser before another code was entered');
      if (process.env.SYNC_WRITES) console.log(`    Switch code, on the screen that asks for the code: ${await notOnBox()}; written since it was all on the box: ${await writesNoted(syncedAt)}`);
      await enterCode(up.code);
      // Either the other code's setup loads, or the question which setup stays comes up: then the items that brought it are named.
      const outcome = await cdp.waitFor(
        `(() => { if (document.querySelector('${sel('account-merge')}')) return 'asked'; const c = window.__openview && window.__t && __t.chart('chart-1'); return c && c.bars > 100 && c.drawing && c.drawing.count === ${lines3} ? 'loaded' : null; })()`,
        45000,
        "the other code's lines after the switch"
      );
      if (outcome === 'asked') throw new Error(`a question was asked although all of this browser was on the box: ${await notOnBox()}; written since it was all on the box: ${await writesNoted(syncedAt)}`);
      const s = await synced('the second device at rest under the other code');
      if (s.code !== up.code) throw new Error('the second device is not signed in with the other code');
    });
    // The first code's setup is as it was: on the box, and on the device that stayed with it.
    const first = await boxSetup(online.code);
    const firstCode = JSON.parse(first.get('openview_drawings_v2_BTCUSDT'));
    if (firstCode.drawings.length !== online.lines) throw new Error(`the first code has ${firstCode.drawings.length} lines on the box after the others' changes; it had ${online.lines}`);
    // With the change of the last moment: sent before the second device let go of the code.
    if (!(first.get('openview_chart_settings_v1') || '').includes(leaving)) throw new Error('the change made in the moment of Switch code did not reach the box under the first code');
    await sleep(1500);
    if ((await on(B, () => D.state())).count !== online.lines) throw new Error("the first device follows another code's changes");
    // An address with another code on a browser that is signed in: the person is told, and nothing changes before Enter.
    const told = await on(Dv, async () => {
      await cdp.eval('window.__stale = true');
      await cdp.send('Page.navigate', { url: `${BASE.replace(/\/+$/, '')}/?code=${online.code}` });
      const seen = await cdp.waitFor(`(() => { if (window.__stale) return null; const r = document.querySelector('${sel('account-replaces')}'); const i = document.querySelector('${sel('account-code-input')}'); return r && i ? { text: r.innerText.replace(/\\s+/g, ' ').trim(), value: i.value, still: JSON.parse(localStorage.getItem('openview_account_v1') || '{}').code } : null; })()`, 30000, 'the note that this browser is signed in with another code');
      if (seen.text !== `This browser is signed in with code ${spaced(up.code)}. Entering another code signs it out of that one.` || seen.value !== spaced(online.code) || seen.still !== up.code) throw new Error(`an address with another code on a signed-in browser: "${seen.text.replace(/\d{3} \d{3}/g, '··· ···')}"`);
      await grabText();
      return seen.text.replace(/\d{3} \d{3}/g, '··· ···');
    });
    for (const device of [Dv, C]) if (device.cdp.exceptions.length) throw new Error(`exceptions on device ${device.name}: ${device.cdp.exceptions.slice(0, 3).join(' | ').slice(0, 300)}`);
    await Dv.close();
    return `"${up.text}" → uploaded: ${up.keys} keys on the box, none lost here; ${linked}; a browser with its own setup: "${replaced}", its ${items} items put aside; Switch code loaded the other code's ${lines3} lines without a question, and a colour changed in the same moment was on the box under the first code; "${told}"; the first code kept its ${online.lines}`;
  });

  await step("online, two accounts: neither sees the other's alerts, log, chats, setup or images, by the API and on the page; an alert of one for a chat of the other is refused, and so is the check for it: the editor of the second account offers none of the first's chats and says that the chat belongs to another account", async () => {
    const B = online.B;
    if (!B || !online.code) throw new Error('the steps before left no second account');
    const code2 = online.code;
    const spec = { symbol: 'BTCUSDT', ticker: 'BTCUSDT', exchange: 'Binance', precision: 2, interval: '15m', condition: 'greater', value: 999999999, trigger: 'once', name: 'Of the first account', chats: ['0'] };
    const a1 = await alertsApi('POST', '/api/alerts', spec);
    if (!a1.id) throw new Error(`the first account's alert was refused: ${js(a1)}`);
    let done = '';
    let a2 = null;
    try {
      const theirs = await codeCall(code2, 'GET', '/api/alerts');
      const cfg = theirs.body.config;
      if (theirs.status !== 200 || theirs.body.alerts.length !== 0 || theirs.body.log.length !== 0 || cfg.chats.length !== 0 || cfg.owner !== false || cfg.defaultChatId !== null) throw new Error(`what the second account is told: ${js({ alerts: theirs.body.alerts.length, log: theirs.body.log.length, config: cfg })}`);
      for (const [method, route, body] of [['PUT', `/api/alerts/${a1.id}`, { ...spec, chats: [] }], ['POST', `/api/alerts/${a1.id}/stop`], ['POST', `/api/alerts/${a1.id}/restart`], ['DELETE', `/api/alerts/${a1.id}`]]) {
        const out = await codeCall(code2, method, route, body);
        if (out.status !== 404) throw new Error(`${method} ${route.replace(a1.id, '<id>')} with the other account's code: ${out.status} ${js(out.body)}`);
      }
      const still = await alertsList();
      if (still.length !== 1 || still[0].id !== a1.id || still[0].status !== 'active' || still[0].name !== spec.name) throw new Error(`the first account's alert after the other's attempts: ${js(still.map((a) => [a.name, a.status]))}`);
      // The first account's chat.
      const foreign = await codeCall(code2, 'POST', '/api/alerts', { ...spec, name: 'For a chat of the other account' });
      if (foreign.status !== 403 || !/^Chat 0 is not verified for this account/.test(foreign.body.error || '')) throw new Error(`an alert of the second account for the first's chat: ${foreign.status} ${js(foreign.body)}`);
      const check = await codeCall(code2, 'POST', '/api/telegram/verify', { chatId: '0' });
      if (check.status !== 403 || check.body.code !== 'chat_taken' || check.body.error !== 'This chat belongs to another account.') throw new Error(`the check for the first account's chat: ${check.status} ${js(check.body)}`);
      const guess = await codeCall(code2, 'POST', '/api/telegram/confirm', { chatId: '0', check: '123456' });
      const look = await codeCall(code2, 'POST', '/api/telegram/check', { chatId: '0' });
      if (guess.body.ok !== false || guess.body.verified !== false || look.body.verified !== false || look.body.title !== undefined) throw new Error(`a guessed check and a look at the chat: ${js(guess.body)} ${js(look.body)}`);
      if ((await codeCall(code2, 'GET', '/api/alerts')).body.config.chats.length !== 0) throw new Error('the second account has a chat after all');
      // An alert of the second account (no chat: a notice in its own tabs) is its own.
      const own = await codeCall(code2, 'POST', '/api/alerts', { ...spec, name: 'Of the second account', chats: [] });
      if (own.status !== 201 || !own.body.id) throw new Error(`an alert of the second account without a chat: ${own.status} ${js(own.body)}`);
      a2 = own.body.id;
      if ((await alertsList()).some((a) => a.id === a2) || (await codeCall(code2, 'GET', '/api/alerts')).body.alerts.length !== 1) throw new Error("the second account's alert is in the first's list, or not in its own");
      // The setups.
      const s1 = await boxSetup(ACCOUNT.code);
      const s2 = await boxSetup(code2);
      if (!(s2.get('openview_drawings_v2_BTCUSDT') || '').includes(online.lineId) || (s1.get('openview_drawings_v2_BTCUSDT') || '').includes(online.lineId)) throw new Error("the second account's line is not under its code alone");
      if (s2.get('openview_openrouter_api_key') !== online.secret || s1.has('openview_openrouter_api_key') || js([...s1.values()]).includes(online.secret)) throw new Error("the second account's API key is not under its code alone");
      if (((await cdp.eval(`localStorage.getItem('openview_drawings_v2_BTCUSDT')`)) || '').includes(online.lineId) || ((await cdp.eval(`localStorage.getItem('openview_watchlists_v3')`)) || '').includes(`"${online.symbol}"`)) throw new Error("the check's own page holds the second account's line or symbol");
      // Images: each account reads its own.
      const send = async (code, bytes) => {
        const res = await fetch(`${ALERTS_URL}/api/images`, { method: 'POST', headers: { 'x-openview-code': code, 'content-type': 'image/png' }, body: bytes });
        const body = await res.json();
        if (!res.ok || !body.id) throw new Error(`an image was refused: ${res.status} ${js(body)}`);
        return body.id;
      };
      const get = async (code, id) => (await fetch(`${ALERTS_URL}/api/images/${id}`, { headers: { 'x-openview-code': code } })).status;
      const stamp = Date.now() % 250;
      const i1 = await send(ACCOUNT.code, tinyPng(stamp, 10, 200));
      const i2 = await send(code2, tinyPng(stamp, 200, 10));
      const reads = [await get(ACCOUNT.code, i1), await get(code2, i2), await get(code2, i1), await get(ACCOUNT.code, i2), (await fetch(`${ALERTS_URL}/api/images/${i2}`)).status];
      if (js(reads) !== js([200, 200, 404, 404, 401])) throw new Error(`reading the images (own, own, the other's, the other's, without a code): ${js(reads)}`);
      // On the page of the second account.
      await on(B, async () => {
        const before = await openAlertsPanel();
        await cdp.waitFor(`__t.count('${sel('alert-row')}') === 1`, 8000, "the second account's one alert in its widget");
        const row = (await AL.rows())[0];
        if (row.title !== 'Of the second account') throw new Error(`the second account's widget shows "${row.title}"`);
        await AL.open('alerts-create');
        const offered = await AL.chats();
        if (offered.length !== 0) throw new Error(`the editor of the second account offers the chats ${js(offered.map((c) => c.id))}`);
        await cdp.eval(`__t.type('${sel('alert-chat-input')}', '0')`);
        await cdp.eval(`__t.click('${sel('alert-chat-add')}')`);
        await cdp.waitFor(`(__t.text('${sel('alert-chat-error')}') || '').trim() === 'This chat belongs to another account.'`, 10000, 'the editor to say that the chat belongs to another account');
        if ((await AL.chats()).length !== 0) throw new Error('the chat of the other account was added to the list');
        await cdp.eval(`document.querySelector('${sel('alert-telegram')}').scrollIntoView({ block: 'end' })`);
        await sleep(150);
        await shot('online-foreign-chat');
        await grabText();
        await cdp.eval(`__t.click('${sel('alert-dialog')} ${sel('modal-close')}')`);
        await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 0`, 3000, 'the editor to close');
        await closeAlertsPanel(before);
      });
      done = `the second account sees 0 of the first's alerts, log rows and chats, and gets 404 for its alert; an alert for chat 0: "${foreign.body.error.slice(0, 50)}…", the check: "${check.body.error}"; images: own 200, the other's 404, without a code 401; its editor offers no chat and says "This chat belongs to another account."`;
    } finally {
      await alertsApi('DELETE', `/api/alerts/${a1.id}`);
      if (a2) await codeCall(code2, 'DELETE', `/api/alerts/${a2}`);
    }
    return done;
  });

  if (GATE_MODE) {
    await step('online, what one invite may do: the fourth new code of a day through it is refused; ten wrong codes pause the invite they came through for ten minutes, the right code included, and no other invite', async () => {
      const root = BASE.replace(/\/+$/, '');
      const post = (token, route, body) => rawRequest(root + route, { method: 'POST', headers: { cookie: `ov_invite=${token}`, origin: root, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      // New codes: the devices of this viewport made theirs through the check's invite.
      const made = [];
      for (let i = 0; i < 4; i++) {
        made.push(await post(gate.token, '/api/account/create', {}));
        if (made[i].status !== 201) break;
      }
      const last = made[made.length - 1];
      if (made.length > 4 || last.status !== 429 || last.data.code !== 'limit' || !/^Too many new codes today from here\./.test(last.data.error)) throw new Error(`new codes through one invite: ${js(made.map((m) => m.status))}, the last says ${js(last.data && last.data.error)}`);
      // Wrong codes, through an invite of their own.
      const guard = await addCheckInvite('ui-check-guard');
      let tries = [];
      try {
        for (let i = 0; i < 11; i++) tries.push(await post(guard.token, '/api/account/enter', { code: String(203040 + i * 10101).slice(0, 6) }));
        const right = await post(guard.token, '/api/account/enter', { code: ACCOUNT.code });
        const elsewhere = await post(gate.token, '/api/account/enter', { code: ACCOUNT.code });
        const shape = tries.map((t) => `${t.status}${t.data && t.data.code ? ` ${t.data.code}` : ''}`);
        if (js(shape) !== js([...Array(9).fill('401 code'), '429 locked', '429 locked'])) throw new Error(`eleven wrong codes through one invite: ${js(shape)}`);
        if (!/^Too many wrong codes\. Try again in 10 min\.$/.test(tries[9].data.error) || !(Number(tries[9].headers['retry-after']) > 500)) throw new Error(`the pause says "${tries[9].data.error}", Retry-After ${tries[9].headers['retry-after']}`);
        if (right.status !== 429 || right.data.code !== 'locked') throw new Error(`the right code through the paused invite: ${right.status} ${js(right.data)}`);
        if (elsewhere.status !== 200 || !elsewhere.data.ok) throw new Error(`the right code through another invite meanwhile: ${elsewhere.status} ${js(elsewhere.data)}`);
      } finally {
        removeCheckInvite(guard.id);
      }
      return `new codes through the check's invite: ${made.map((m) => m.status).join(', ')} ("${last.data.error}"); wrong codes: nine times "This code is not known here.", then "${tries[9].data.error}" for the right code too; another invite is not held up`;
    });
  }
  await closeDevices();
}
