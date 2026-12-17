// The liquidation heatmap on every kind of symbol: whose open interest it reads, what the legend says, what was asked.
//
//   BASE=http://127.0.0.1:3001 VIEWPORTS=desktop-1440 SCRATCH=scripts/scenarios/liqmap-sources.mjs node scripts/ui-check.mjs
//
// Not in the full run: it loads two Hyperliquid charts (about 60 weight each) and the first load of a Bybit or OKX
// series is four and eight requests. Hyperliquid's and OKX's open interest come from the box's real service.
export default async function ({ cdp, sel, js, sleep, netLog }) {
  const ROW = sel('legend-indicator', '[data-type="LIQUIDATION_HEATMAP"]');
  const waitBars = (cond, label) =>
    cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && ${cond} && c.bars > 20 && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
      60000,
      label
    );
  const setInterval_ = async (typed, value) => {
    await cdp.key(typed[0]);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
    await cdp.eval(`__t.type('${sel('interval-input')}', ${js(typed)})`);
    await cdp.key('Enter', 'Enter', 13);
    return waitBars(`c.interval === ${js(value)}`, `${value} bars`);
  };
  const load = async (query, id) => {
    if (!(await cdp.eval(`__t.count('${sel('symbol-search')}')`))) {
      await cdp.eval(`__t.click('${sel('symbol-button')}')`);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
    }
    if (await cdp.eval(`__t.count('${sel('search-tab-reset')}')`)) {
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      await sleep(150);
    }
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', ${js(query)})`);
    await cdp.waitFor(`__t.count('${sel('search-row', `[data-symbol="${id}"]`)}') >= 1`, 25000, `the ${id} row`);
    await cdp.eval(`__t.click(${js(sel('search-row', `[data-symbol="${id}"]`))})`);
    return waitBars(`c.symbol === ${js(id)}`, `${id} bars`);
  };
  const report = async (name, t0) => {
    const state = await cdp
      .waitFor(`(() => { const s = __t.chart('chart-1').liqmap; return s && s.info && s.info.status !== 'loading' ? s : null; })()`, 40000, `the heatmap of ${name}`)
      .catch((err) => ({ error: err.message }));
    await sleep(500);
    const legend = ((await cdp.eval(`__t.text('${ROW}')`)) || '').replace(/\s+/g, ' ').trim();
    const asked = {};
    for (const r of netLog.filter((x) => x.t >= t0 && !x.preflight && /open-?interest|openInterest/i.test(x.url))) asked[r.host] = (asked[r.host] || 0) + 1;
    console.log(
      `${name}: "${legend}" | ${state.error || `${state.info.status}${state.cols ? `, ${state.cols} bars x ${state.rows} buckets of ${state.step}, largest ${Math.round(state.max)} USD, ${state.clusters.length} levels` : ''}`} | open interest requests: ${js(asked)} | counts ${js(await cdp.eval(`window.__openview.oiCounts()`))}`
    );
  };

  await setInterval_('1h', '1h');
  let t0 = Date.now();
  await cdp.eval(`__t.click('${sel('open-indicators')}')`);
  await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
  await cdp.eval(`__t.type('${sel('indicator-search')}', 'liquidation heatmap')`);
  await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')}') === 1`, 5000, 'the heatmap row');
  await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')} ${sel('indicator-add')}')`);
  await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
  await report('BTCUSDT 1h (Binance spot)', t0);

  const visits = (process.env.LIQ_VISITS || 'HYPE>HL:HYPE,HYPE>HL:spot:@107,BTCUSDT>BYBIT:BTCUSDT.P,BTCUSDT>OKX:BTC-USDT-SWAP,US10Y>TVC:US10Y,PEPEUSDT>PEPEUSDT,ETHBTC>ETHBTC')
    .split(',')
    .map((v) => v.split('>'));
  for (const [query, id] of visits) {
    t0 = Date.now();
    const c = await load(query, id).catch((err) => ({ error: err.message }));
    if (c.error) {
      console.log(`${id}: not loaded (${c.error.slice(0, 120)})`);
      if (await cdp.eval(`__t.count('${sel('symbol-search')}')`)) await cdp.key('Escape', 'Escape', 27);
      continue;
    }
    await report(`${id} 1h`, t0);
  }
  // Below 5 minutes the heatmap is not built.
  t0 = Date.now();
  await load('BTCUSDT', 'BTCUSDT');
  await setInterval_('1', '1m');
  await report('BTCUSDT 1m', t0);
  t0 = Date.now();
  await setInterval_('5', '5m');
  await report('BTCUSDT 5m', t0);
  console.log('exceptions', js(cdp.exceptions.slice(0, 3)), js(cdp.consoleErrors.slice(0, 3)));
}
