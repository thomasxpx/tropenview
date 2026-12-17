import { BASE, js, sel, sleep } from '../config.mjs';
import { netLog } from '../net.mjs';

/** The legend's title, the symbol search, loading a symbol and an interval, spread charts, and TradingView's feed on the box. */
export function symbolHelpers(ctx) {
  const { cdp, D, vp } = ctx;
  /** The parts of the main legend title. TradingView draws the dots between them in CSS (`withDot`), so the text has none. */
  const legendTitle = () =>
    cdp.eval(
      `(() => { const el = document.querySelector('${sel('legend-symbol')}'); if (!el) return null; const part = (id) => { const p = el.querySelector('[data-testid="' + id + '"]'); return p ? p.innerText.trim() : null; }; const dot = (id) => { const p = el.querySelector('[data-testid="' + id + '"]'); return p ? getComputedStyle(p, '::before').content : null; }; return { ticker: el.getAttribute('data-ticker'), symbol: part('legend-title-symbol'), interval: part('legend-title-interval'), exchange: part('legend-title-exchange'), venue: part('legend-title-venue'), dots: [dot('legend-title-interval'), dot('legend-title-exchange')] }; })()`
    );
  const legendText = (t) => [t.symbol, t.interval, t.exchange, t.venue].filter(Boolean).join(' · ');

  const searchRows = () =>
    cdp.eval(
      `Array.from(document.querySelectorAll('${sel('search-row')}')).map((r) => ({ id: r.getAttribute('data-symbol'), source: r.getAttribute('data-source'), ticker: r.getAttribute('data-ticker'), kind: r.getAttribute('data-kind'), exchange: r.getAttribute('data-exchange'), tag: (r.querySelector('${sel('search-tag')}') || {}).innerText, text: r.innerText.replace(/\\s+/g, ' ') }))`
    );
  /** Opens the symbol search if it is closed, types the query and waits for a row. */
  const findRow = async (query, rowSelector, label, timeout = 20000) => {
    if (!(await cdp.eval(`__t.count('${sel('symbol-search')}')`))) {
      await cdp.eval(`__t.click('${sel('symbol-button')}')`);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
    }
    // The dialog remembers its tab: these searches run on "All".
    if (await cdp.eval(`__t.count('${sel('search-tab-reset')}')`)) {
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      await sleep(150);
    }
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', ${js(query)})`);
    await cdp.waitFor(`__t.count('${sel('search-row', rowSelector)}') >= 1`, timeout, label);
    return (await searchRows()).filter(Boolean);
  };
  const loadSymbol = async (id, minBars, label) => {
    await cdp.eval(`__t.click(${js(sel('search-row', `[data-symbol="${id}"]`))})`);
    return cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && c.symbol === ${js(id)} && c.bars >= ${minBars} && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
      60000,
      label
    );
  };
  const liveUpdate = async (id, timeout, label) => {
    const before = await cdp.eval(`__t.chart('chart-1')`);
    const started = Date.now();
    const after = await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === ${js(id)} && c.liveUpdates > ${before.liveUpdates} ? c : null; })()`, timeout, label);
    return `${after.liveUpdates} live update(s) after ${((Date.now() - started) / 1000).toFixed(1)} s, close ${before.last.close} -> ${after.last.close}`;
  };
  const setInterval_ = async (typed, value, minBars) => {
    await cdp.key(typed[0]);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
    await cdp.eval(`__t.type('${sel('interval-input')}', ${js(typed)})`);
    await cdp.key('Enter', 'Enter', 13);
    return cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && c.interval === ${js(value)} && c.bars >= ${minBars} && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
      60000,
      `${value} bars`
    );
  };
  const grid = (ms) => cdp.eval(`(() => { const bars = window.__openview.barsOf('chart-1'); return { n: bars.length, off: bars.filter((b) => b.timestamp % ${ms} !== 0).length, unordered: bars.filter((b, i) => i > 0 && b.timestamp <= bars[i - 1].timestamp).length }; })()`);
  const backToBtc = async () => {
    if (await cdp.eval(`__t.count('${sel('symbol-search')}')`)) {
      await cdp.key('Escape', 'Escape', 27);
      await sleep(200);
    }
    const rows = await findRow('BTCUSDT', '[data-symbol="BTCUSDT"]', 'the BTCUSDT row');
    if (!rows.length) throw new Error('no BTCUSDT row');
    const c = await loadSymbol('BTCUSDT', 100, 'BTCUSDT bars');
    if (c.error) throw new Error(`back on BTCUSDT: ${c.error}`);
    return c;
  };
  const near = (a, b, pct) => Math.abs(a - b) / b <= pct / 100;
  /** The Symbol info dialog of the chart's symbol, opened from the legend's More menu (desktop): its fields and session. */
  const symbolInfo = async () => {
    if (vp.mobile) return null;
    const t = await D.rect(sel('legend-title-symbol'));
    await D.move(Math.round(t.x + t.w / 2), Math.round(t.y + t.h / 2));
    await sleep(150);
    const r = await D.rect(sel('legend-main-more'));
    await D.click(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2));
    await cdp.waitFor(`__t.count('${sel('series-menu')}') === 1`, 3000, 'the series menu under the More button');
    await cdp.eval(`__t.click('${sel('series-menu-symbol-info')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-info-dialog')}') === 1`, 3000, 'the Symbol info dialog');
    const info = await cdp.eval(
      `(() => { const out = {}; document.querySelectorAll('${sel('symbol-info-field')}').forEach((f) => { out[f.getAttribute('data-field')] = f.querySelector('.tv-syminfo-value').innerText.trim(); }); const root = document.querySelector('${sel('symbol-info-session')}'); out.tz = root.querySelector('${sel('symbol-info-timezone')}').innerText.trim(); out.marks = Array.from(root.querySelectorAll('.tv-session-mark')).map((m) => m.innerText.trim()).join(); const seg = root.querySelector('.tv-session-segment'); const box = root.querySelector('.tv-session-segments').getBoundingClientRect(); out.seg = seg ? [(seg.getBoundingClientRect().left - box.left) / box.width, seg.getBoundingClientRect().width / box.width] : null; return out; })()`
    );
    await cdp.eval(`__t.click('${sel('symbol-info-dialog')} ${sel('modal-close')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-info-dialog')}') === 0`, 3000, 'the Symbol info dialog to close');
    return info;
  };
  const infoIs = (info, want) => {
    if (!info) return '';
    const off = Object.keys(want).filter((k) => info[k] !== want[k]);
    if (off.length) throw new Error(`Symbol info: ${off.map((k) => `${k} "${info[k]}" (expected "${want[k]}")`).join(', ')}`);
    return `; Symbol info ${info.Symbol} / ${info.Type} / ${info.Exchange}`;
  };
  const requestsSince = (host, t) => netLog.filter((r) => r.host === host && r.t >= t && !r.preflight).length;

  // --- Spread charts (symbol expressions) ----------------------------------------------
  const SPREAD = { text: 'BINANCE:ZECUSDT/BINANCE:BTCUSDT', id: '=ZECUSDT/BTCUSDT', short: 'ZECUSDT/BTCUSDT' };
  /** The symbol search with the symbol lists in it (a spread's own search opens on one operand: a few rows). */
  const openSpreadSearch = async (button = 'symbol-button') => {
    if (!(await cdp.eval(`__t.count('${sel('symbol-search')}')`))) await cdp.eval(`__t.click('${sel(button)}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && (__t.count('${sel('search-row')}') > 0 || __t.count('${sel('search-empty')}') > 0)`, 45000, 'the symbol search with its lists');
    if (await cdp.eval(`__t.count('${sel('search-tab-reset')}')`)) {
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      await sleep(150);
    }
  };
  const typeSearch = (text) => cdp.eval(`__t.type('${sel('symbol-search-input')}', ${js(text)})`);
  const searchValue = () => cdp.eval(`document.querySelector('${sel('symbol-search-input')}').value`);
  /** The chart once it has loaded what `test` asks for, or its error. An error still on screen from the symbol before does not count. */
  const waitChart = async (test, label, timeout = 60000) => {
    const expr = `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && el.getAttribute('data-loading') === 'false' && (${test}) ? c : null; })()`;
    const until = Date.now() + timeout;
    for (;;) {
      const c = await cdp.waitFor(expr, Math.max(1000, until - Date.now()), label);
      if (!c.error) return c;
      await sleep(700);
      const again = await cdp.eval(expr);
      if (again && again.error) return again;
      if (again) return again;
    }
  };
  /** Back on BTCUSDT from any chart, through the search. */
  const leaveSpread = async () => {
    if (await cdp.eval(`__t.count('${sel('symbol-search')}')`)) {
      await cdp.key('Escape', 'Escape', 27);
      await sleep(200);
    }
    await openSpreadSearch();
    await typeSearch('BTCUSDT');
    await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="BTCUSDT"]')}') === 1`, 20000, 'the BTCUSDT row');
    await cdp.eval(`__t.click(${js(sel('search-row', '[data-symbol="BTCUSDT"]'))})`);
    const c = await waitChart(`c.symbol === 'BTCUSDT' && c.bars >= 100`, 'BTCUSDT bars');
    if (c.error) throw new Error(`back on BTCUSDT: ${c.error}`);
  };
  /** The check's own request: a network error of the box (its DNS fails now and then) gets one more try, an HTTP error none. */
  const ownFetch = async (url, init) => {
    try {
      return await fetch(url, init);
    } catch {
      await sleep(3000);
      return fetch(url, init);
    }
  };
  const klines = async (symbol, interval, startTime, limit) => {
    const res = await ownFetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&limit=${limit}`);
    if (!res.ok) throw new Error(`Binance answered ${res.status} to the check's own request for ${symbol} ${interval}`);
    return (await res.json()).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  };
  /** TradingView's bar rule on one pair of bars: the formula field by field, the largest result is the high, the smallest the low. */
  const ratioBar = (a, b) => {
    const f = [a.o / b.o, a.h / b.h, a.l / b.l, a.c / b.c];
    return { o: f[0], h: Math.max(...f), l: Math.min(...f), c: f[3] };
  };
  /** The spread bar of `spanMs` at `t` from the legs' base bars: each base bar by the rule, then open / max / min / close. */
  const expectBar = (legA, legB, t, spanMs) => {
    const a = legA.filter((k) => k.t >= t && k.t < t + spanMs);
    const b = new Map(legB.filter((k) => k.t >= t && k.t < t + spanMs).map((k) => [k.t, k]));
    const made = a.filter((k) => b.has(k.t)).map((k) => ratioBar(k, b.get(k.t)));
    if (made.length === 0) return null;
    return { o: made[0].o, h: Math.max(...made.map((m) => m.h)), l: Math.min(...made.map((m) => m.l)), c: made[made.length - 1].c, n: made.length };
  };
  const sameBar = (bar, want) => want && ['open', 'high', 'low', 'close'].every((k) => Math.abs(bar[k] - want[k[0]]) <= 1e-9 * Math.abs(want[k[0]]));
  const closedBars = (n) => cdp.eval(`window.__openview.barsOf('chart-1').slice(-${n + 1}, -1).map((b) => ({ timestamp: b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }))`);

  // 5c. TradingView's own feed through the box service: the real unit on port 3010. Every page, this check's too,
  // shares its one TradingView connection (the check's own throw-away service has the feed switched off), so a
  // run adds no connection and, with the bars on the box's disk, a handful of small requests.
  const MARKETS_URL = `http://${new URL(BASE).hostname}:3010`;
  const tvBars = async (symbol, interval, limit = 5) => {
    const res = await ownFetch(`${MARKETS_URL}/api/tv/bars?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
    const body = await res.json();
    if (!res.ok) throw new Error(`the box service answered ${res.status} for ${symbol} ${interval}: ${body.error}`);
    return body;
  };
  const tvFeed = async () => (await (await ownFetch(`${MARKETS_URL}/api/tv/status`)).json()).feed;
  /** Requests the page itself sent to TradingView's data hosts: there must be none (logos come from its CDN, nothing else). */
  const tvDirect = () => cdp.eval(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => ['data', 'prodata', 'symbol-search', 'pine-facade', 'scanner', 'widgetdata'].some((h) => n.includes('//' + h + '.tradingview.com'))).length`);
  const tvLegend = () =>
    cdp.eval(
      `(() => { const s = document.querySelector('${sel('legend-market-status')}'); const m = document.querySelector('${sel('legend-data-mode')}'); return { status: s ? s.getAttribute('data-status') : null, statusTip: s ? s.getAttribute('data-tip') : null, mode: m ? m.textContent.trim() : null, delay: m ? Number(m.getAttribute('data-delay')) : 0, tip: m ? m.getAttribute('data-tip') : null, source: m ? m.getAttribute('data-source') : null }; })()`
    );
  /** The chart's closed bars against the service's own answer for the same series. */
  const sameAsService = async (symbol, interval, n = 8) => {
    const rest = await tvBars(symbol, interval, n + 4);
    const mine = new Map((await cdp.eval(`window.__openview.barsOf('chart-1').slice(-${n + 6}).map((b) => [b.timestamp, b.open, b.high, b.low, b.close])`)).map((b) => [b[0], b]));
    const closed = rest.bars.slice(0, -1).slice(-n);
    const off = closed.filter((b) => { const m = mine.get(b[0]); return !m || [1, 2, 3, 4].some((i) => m[i] !== b[i]); });
    if (closed.length < Math.min(n, 3) || off.length) throw new Error(`${symbol} ${interval}: ${off.length} of the last ${closed.length} closed bars differ from the service's (${js(off.slice(0, 2))})`);
    return { rest, closed: closed.length };
  };
  return {
    legendTitle, legendText, backToBtc, findRow, loadSymbol, grid, liveUpdate, near, infoIs, symbolInfo, setInterval_,
    requestsSince, tvFeed, searchRows, sameAsService, tvLegend, tvDirect, tvBars, openSpreadSearch, typeSearch,
    waitChart, closedBars, leaveSpread, ownFetch, MARKETS_URL, klines, SPREAD, expectBar, sameBar, ratioBar,
    searchValue,
  };
}
