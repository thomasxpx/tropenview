// The details panel's derivatives block with the venues' real answers: what it shows for BTC beside what the venues'
// own APIs say at that moment, what it asked, and what it does on other kinds of symbol.
//
//   BASE=http://127.0.0.1:3001 VIEWPORTS=desktop-1440 SCRATCH=scripts/scenarios/derivs-look.mjs node scripts/ui-check.mjs
//   SYMBOLS=0 leaves out the other symbols (the BTC look alone).
//
// Not in the full run: it reads the real venues (the step in the full run answers them itself), and each further
// symbol loads a chart. OKX's statistics and Hyperliquid's history come from the box's real service.
export default async function ({ cdp, sel, js, sleep, shot, netLog }) {
  const block = sel('details-derivs');
  const read = () =>
    cdp.eval(
      `(() => { const root = document.querySelector('${block}'); if (!root) return null; const t = (id) => { const el = root.querySelector('[data-testid="' + id + '"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null; }; return { coin: root.getAttribute('data-coin'), state: root.getAttribute('data-state'), oi: t('derivs-oi'), h1: t('derivs-oi-1h'), h24: t('derivs-oi-24h'), venues: Array.from(root.querySelectorAll('[data-testid="derivs-venue"]')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim()), funding: t('derivs-funding'), annual: t('derivs-funding-annual'), accounts: t('derivs-accounts'), top: t('derivs-top'), titles: Array.from(root.querySelectorAll('[title]')).map((el) => el.getAttribute('title')).filter((v, i, a) => a.indexOf(v) === i) }; })()`
    );
  /** Requests of the page to the venues since `t0`, as "host path xN". */
  const asked = (t0) => {
    const byPath = new Map();
    for (const row of netLog) {
      if (row.t < t0 || row.preflight) continue;
      const u = new URL(row.url);
      if (!/fapi\.binance\.com|api\.bybit\.com|www\.okx\.com|api\.hyperliquid\.xyz/.test(u.host)) continue;
      const what = u.host === 'api.hyperliquid.xyz' ? `${u.host} (weight ${row.w})` : `${u.host}${u.pathname}${u.searchParams.get('symbol') || u.searchParams.get('instId') ? '' : ' (list)'}`;
      byPath.set(what, (byPath.get(what) || 0) + 1);
    }
    return [...byPath].map(([k, n]) => `${k} x${n}`).join('\n    ');
  };
  const waitBars = (cond, label) =>
    cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && ${cond} && c.bars > 20 && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
      60000,
      label
    );
  const load = async (query, id) => {
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', ${js(query)})`);
    await cdp.waitFor(`__t.count('${sel('search-row', `[data-symbol="${id}"]`)}') >= 1`, 25000, `the ${id} row`);
    await cdp.eval(`__t.click(${js(sel('search-row', `[data-symbol="${id}"]`))})`);
    return waitBars(`c.symbol === ${js(id)}`, `${id} bars`);
  };
  const ready = (coin) => cdp.waitFor(`(() => { const r = document.querySelector('${block}'); return r && r.getAttribute('data-coin') === ${js(coin)} && r.getAttribute('data-state') !== 'loading' ? r.getAttribute('data-state') : null; })()`, 60000, `the derivatives of ${coin}`);

  /** A screenshot with the block scrolled to the top of the details. */
  const view = async (label) => {
    await cdp.eval(`(() => { document.querySelector('${block}').scrollIntoView({ block: 'start' }); return true; })()`);
    await sleep(200);
    return shot(label);
  };

  /** On a phone the details are a tab of the side sheet, which a reload closes (VIEWPORTS=phone-390; take SYMBOLS=0 with it). */
  const showDetails = async () => {
    await cdp.waitFor(`!!document.querySelector('${block}') || __t.count('${sel('watchlist-toggle')}') === 1`, 60000, 'the details, or the button that opens the side sheet');
    if (await cdp.eval(`!!document.querySelector('${block}')`)) return;
    if ((await cdp.eval(`__t.count('${sel('panel-tab-details')}')`)) === 0) await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
    await cdp.waitFor(`__t.count('${sel('panel-tab-details')}') === 1`, 5000, 'the side sheet with its Details tab');
    await cdp.eval(`__t.click('${sel('panel-tab-details')}')`);
  };

  // --- BTC, beside the venues' own numbers ------------------------------------------------------------------
  const t0 = Date.now() - 60000;
  await showDetails();
  await ready('BTC');
  await sleep(300);
  const shown = await read();
  const status = await cdp.eval(`window.__openview.derivs()`);
  const snapshot = status.snapshots.BTC;
  console.log(`\nBTC as the block shows it:\n  ${js({ ...shown, titles: undefined })}`);
  console.log(`  hover texts:\n    ${shown.titles.join('\n    ---\n    ').replace(/\n/g, '\n    ')}`);
  console.log(`  asked of the venues since the page loaded:\n    ${asked(t0)}`);
  console.log(`  requests counted by the block: ${js(status.counts)}; next reading in ${Math.round((status.nextAt - Date.now()) / 1000)} s`);
  await view('derivs-btc');

  // The same from the venues, asked here (8 requests, a second apart from the page's).
  const get = async (url, init) => (await fetch(url, init)).json();
  const [mark, open, hist, global, top, bybit, bybitRatio, okxOpen, okxRate, hl] = await Promise.all([
    get('https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT'),
    get('https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT'),
    get('https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=26'),
    get('https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=1'),
    get('https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=BTCUSDT&period=1h&limit=1'),
    get('https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT'),
    get('https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=BTCUSDT&period=1h&limit=1'),
    get('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP'),
    get('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP'),
    get('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }) }),
  ]);
  const okxRatio = await get('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio-contract?instId=BTC-USDT-SWAP&period=1H&limit=1');
  const ctx = hl[1][hl[0].universe.findIndex((u) => u.name === 'BTC')];
  const b = bybit.result.list[0];
  const own = {
    binance: { usd: Number(open.openInterest) * Number(mark.markPrice), funding: Number(mark.lastFundingRate), hours: 8, long: Number(global[0].longAccount), top: Number(top[0].longAccount), usd1h: null, usd24h: null },
    bybit: { usd: Number(b.openInterestValue), funding: Number(b.fundingRate), hours: Number(b.fundingIntervalHour), long: Number(bybitRatio.result.list[0].buyRatio) },
    okx: { usd: Number(okxOpen.data[0].oiUsd), funding: Number(okxRate.data[0].fundingRate), hours: (Number(okxRate.data[0].nextFundingTime) - Number(okxRate.data[0].fundingTime)) / 3600e3, long: Number(okxRatio.data[0][1]) / (1 + Number(okxRatio.data[0][1])) },
    hyperliquid: { usd: Number(ctx.openInterest) * Number(ctx.markPx), funding: Number(ctx.funding), hours: 1 },
  };
  // Binance's own dollar history: the hour and the day before now, on the line between its hourly rows.
  const points = hist.map((r) => [r.timestamp, Number(r.sumOpenInterestValue)]).concat([[Date.now(), own.binance.usd]]);
  const at = (time) => {
    for (let i = points.length - 2; i >= 0; i--) if (points[i][0] <= time) return points[i][1] + ((points[i + 1][1] - points[i][1]) * (time - points[i][0])) / (points[i + 1][0] - points[i][0]);
    return null;
  };
  own.binance.usd1h = at(Date.now() - 3600e3);
  own.binance.usd24h = at(Date.now() - 86400e3);
  const total = Object.values(own).reduce((s, v) => s + v.usd, 0);
  const annual = Object.values(own).reduce((s, v) => s + (v.usd / total) * v.funding * (24 / v.hours) * 365, 0);
  const counted = Object.values(own).filter((v) => v.long !== undefined);
  const long = counted.reduce((s, v) => s + v.long * v.usd, 0) / counted.reduce((s, v) => s + v.usd, 0);
  const pct = (v, d = 2) => `${(v * 100).toFixed(d)}%`;
  console.log(`\nBTC from the venues' own APIs, ${Math.round((Date.now() - snapshot.at) / 1000)} s after the block's reading:`);
  console.log(`  total $${(total / 1e9).toFixed(3)}B: ${Object.entries(own).map(([k, v]) => `${k} $${(v.usd / 1e9).toFixed(3)}B (${pct(v.usd / total, 1)})`).join(', ')}`);
  console.log(`  funding: ${Object.entries(own).map(([k, v]) => `${k} ${pct(v.funding, 4)} / ${v.hours}h`).join(', ')}; OI-weighted ${pct(annual / 365 / 3, 4)} / 8h, ${pct(annual)} a year`);
  console.log(`  accounts long: ${Object.entries(own).filter(([, v]) => v.long !== undefined).map(([k, v]) => `${k} ${pct(v.long, 1)}`).join(', ')}; OI-weighted ${pct(long, 1)}; Binance top traders ${pct(own.binance.top, 1)}`);
  console.log(`  Binance alone, dollars: 1h ${pct(own.binance.usd / own.binance.usd1h - 1)}, 24h ${pct(own.binance.usd / own.binance.usd24h - 1)}`);
  console.log(`  the block's readings: ${snapshot.readings.map((r) => `${r.venue} $${(r.oiUsd / 1e9).toFixed(3)}B, 1h ${r.oiUsd1hAgo ? pct(r.oiUsd / r.oiUsd1hAgo - 1) : 'none'}, 24h ${r.oiUsd24hAgo ? pct(r.oiUsd / r.oiUsd24hAgo - 1) : 'none'}, funding ${r.funding === null ? 'none' : pct(r.funding, 4)} / ${r.fundingIntervalHours}h, long ${r.accountsLong === null ? 'none' : pct(r.accountsLong, 1)}`).join('; ')}`);
  const errors = Object.entries(snapshot.errors);
  if (errors.length) console.log(`  could not be read: ${js(errors)}`);

  // A second look within the 5 minutes asks nothing.
  const t1 = Date.now();
  await cdp.eval(`(() => { location.reload(); return true; })()`);
  await sleep(1500);
  await showDetails();
  await cdp.waitFor(`!!document.querySelector('${block}')`, 60000, 'the block after a reload');
  await ready('BTC');
  await sleep(2500);
  console.log(`\nafter a reload, 4 s: asked of the venues\n    ${asked(t1) || 'nothing'}`);

  if (process.env.SYMBOLS === '0') return;
  // --- other kinds of symbol ----------------------------------------------------------------------------------
  for (const [query, id, coin] of [
    ['kPEPE', 'HL:kPEPE', 'PEPE'],
    ['GTCUSDT', 'GTCUSDT', 'GTC'],
    ['ETHBTC', 'ETHBTC', null],
    ['AAPL', 'HL:xyz:AAPL', null],
  ]) {
    const since = Date.now();
    await load(query, id);
    if (coin) await ready(coin);
    else await sleep(3000);
    await sleep(300);
    const now = await read();
    const kept = coin ? (await cdp.eval(`window.__openview.derivs()`)).snapshots[coin] : null;
    console.log(`\n${id}: ${now ? js({ ...now, titles: undefined }) : 'no derivatives block'}`);
    if (kept) console.log(`  readings: ${kept.readings.map((r) => `${r.venue} ${r.symbol} $${(r.oiUsd / 1e6).toFixed(1)}M, funding ${r.funding === null ? 'none' : pct(r.funding, 4)} / ${r.fundingIntervalHours}h`).join('; ')}${Object.keys(kept.errors).length ? `; errors ${js(kept.errors)}` : ''}`);
    if (now) console.log(`  funding hover:\n    ${(now.titles.find((t) => /funding rates/.test(t)) || '').replace(/\n/g, '\n    ')}`);
    console.log(`  asked of the venues:\n    ${asked(since) || 'nothing'}`);
    if (coin) await view(`derivs-${coin.toLowerCase()}`);
  }
  console.log(`\nat the end: ${js((await cdp.eval(`window.__openview.derivs()`)).counts)} requests counted by the block`);
}
