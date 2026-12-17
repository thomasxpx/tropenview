import { js, sel, sleep } from '../config.mjs';

/** The details pane, symbol search, chart grids with their keys and sync, saved layouts, the Price Action Gym. */
export async function searchLayoutSteps(ctx) {
  const {
    step, cdp, shot, D, setGrid, SHIFT, ALT, pair, setSync, panelRects, L, squash, W, reload, CTRL, grabText,
  } = ctx;
  await step('details pane: TradingView blocks for a Binance symbol; volume, its 30-day average and the six performance tiles fill in', async () => {
    const d = await cdp.waitFor(
      `(() => { const root = document.querySelector('${sel('symbol-details')}'); if (!root) return null; const t = (id) => { const el = root.querySelector('[data-testid="' + id + '"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null; }; const perf = Array.from(root.querySelectorAll('${sel('details-perf')}')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim()); const out = { symbol: root.getAttribute('data-symbol'), ticker: t('details-ticker'), description: t('details-description'), exchange: t('details-exchange'), type: t('details-type'), price: t('details-price'), change: t('details-change'), status: t('details-status'), volume: t('details-volume'), avg: t('details-avg-volume'), range: !!root.querySelector('${sel('details-range')}'), dots: root.querySelectorAll('.tv-dt-dot').length, perf }; return /\\d/.test(out.volume || '') && /\\d/.test(out.avg || '') && perf.length === 6 && perf.every((p) => /\\d.*%/.test(p)) ? out : null; })()`,
      45000,
      'volume, average volume and the performance tiles'
    );
    if (d.symbol !== 'BTCUSDT' || d.ticker !== 'BTCUSDT' || d.description !== 'Bitcoin / TetherUS' || d.exchange.toUpperCase() !== 'BINANCE' || d.type !== 'Spot Crypto' || d.dots < 2) throw new Error(`header: ${js(d)}`);
    if (!(parseFloat(d.price.replace(/,/g, '')) > 0) || !/%/.test(d.change) || d.status !== 'Market open' || !d.range) throw new Error(`price block: ${js(d)}`);
    const labels = d.perf.map((p) => p.split(' ').pop()).join();
    if (labels !== '1W,1M,3M,6M,YTD,1Y') throw new Error(`performance tiles: ${d.perf.join(' | ')}`);
    await shot('watchlist-details');
    return `${d.ticker} ${d.price} ${d.change}; volume ${d.volume}, 30D average ${d.avg}; performance ${d.perf.join(', ')}`;
  });

  // --- Phase D: symbol search -----------------------------------------------------
  await step('symbol search: TradingView dialog and tabs; Stocks = HIP-3 equities, Crypto = every exchange (spot and perps), Futures = perps; type and venue filters', async () => {
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="chart"]')}') === 1 && __t.count('${sel('search-row')}') > 20`, 45000, 'the symbol list');
    const box = await D.rect(sel('symbol-search'));
    if (Math.round(box.w) !== 840 || Math.round(box.h) !== 680) throw new Error(`the dialog is ${box.w}x${box.h} (TradingView: 840x680)`);
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${sel('search-tab')}')).map((b) => b.innerText.trim())`);
    if (tabs.join() !== 'All,Stocks,Funds,Futures,Forex,Crypto,Indices,Bonds,Economy,Options') throw new Error(`tabs: ${tabs.join()}`);
    const rowBox = await D.rect(sel('search-row'));
    if (Math.round(rowBox.h) !== 58) throw new Error(`result rows are ${rowBox.h}px high (TradingView: 58)`);
    const rows = () =>
      cdp.eval(
        `Array.from(document.querySelectorAll('${sel('search-row')}')).map((r) => ({ id: r.getAttribute('data-symbol'), source: r.getAttribute('data-source'), dex: r.getAttribute('data-dex'), category: r.getAttribute('data-category'), kind: r.getAttribute('data-kind'), tag: r.querySelector('${sel('search-tag')}').textContent.trim() }))`
      );
    const tab = async (id) => {
      await cdp.eval(`__t.click('${sel('search-tab', `[data-tab="${id}"]`)}')`);
      await cdp.waitFor(`__t.count('${sel('search-tab-reset')}') === 1`, 2000, `the ${id} tab`);
      await sleep(150);
      return rows();
    };
    const back = async () => {
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      await cdp.waitFor(`__t.count('${sel('search-tab')}') === 10`, 2000, 'all tabs again');
    };
    const option = async (pill, label) => {
      await cdp.eval(`__t.click('${sel(pill)}')`);
      await cdp.waitFor(`__t.count('${sel(`${pill}-option`)}') >= 3`, 2000, `the ${pill} menu`);
      await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('${sel(`${pill}-option`)}')).find((x) => x.innerText.trim() === '${label}'); if (!b) throw new Error('no option ${label}'); b.click(); return true; })()`);
      await sleep(150);
      return rows();
    };
    const all = (list, test) => list.length > 0 && list.every(test);

    const stocks = await tab('stocks');
    if (stocks.length < 4 || !all(stocks, (x) => x.category === 'stocks' && x.source === 'hyperliquid' && !!x.dex && x.tag === 'swap stock')) throw new Error(`Stocks: ${js(stocks.slice(0, 5))}`);
    if (((await cdp.eval(`__t.text('${sel('search-sources')}')`)) || '').trim() !== 'All sources' || (await cdp.eval(`__t.count('${sel('search-type')}')`)) !== 0) throw new Error('Stocks tab: expected the sources pill only');
    await shot('symbol-search-stocks');
    await back();

    const crypto = await tab('crypto');
    if (!all(crypto, (x) => x.category === 'crypto') || !crypto.some((x) => x.source === 'binance') || !crypto.some((x) => x.source === 'hyperliquid')) throw new Error(`Crypto: ${js(crypto.slice(0, 5))}`);
    const spot = await option('search-type', 'Spot');
    if (!all(spot, (x) => x.kind === 'spot' && x.tag === 'spot crypto') || !spot.some((x) => x.source === 'binance')) throw new Error(`Crypto / Spot: ${js(spot.slice(0, 5))}`);
    const swap = await option('search-type', 'Swap');
    if (!all(swap, (x) => x.kind === 'perp' && x.tag === 'swap crypto') || !swap.some((x) => x.source === 'hyperliquid')) throw new Error(`Crypto / Swap: ${js(swap.slice(0, 5))}`);
    await option('search-type', 'All types');
    const dex = await option('search-venue', 'DEX');
    if (!all(dex, (x) => x.source === 'hyperliquid' || x.source === 'dex')) throw new Error(`Crypto / DEX: ${js(dex.slice(0, 5))}`);
    const cex = await option('search-venue', 'CEX');
    if (!all(cex, (x) => ['binance', 'bybit', 'okx'].includes(x.source))) throw new Error(`Crypto / CEX: ${js(cex.slice(0, 5))}`);
    await back();

    const futures = await tab('futures');
    if (!all(futures, (x) => x.kind === 'perp') || !futures.some((x) => x.source === 'hyperliquid')) throw new Error(`Futures: ${js(futures.slice(0, 5))}`);
    await back();
    const funds = await tab('funds');
    const empty = await cdp.eval(`__t.text('${sel('search-empty')}')`);
    if (funds.length !== 0 || !/No symbols match/.test(empty || '')) throw new Error(`Funds: ${funds.length} rows, "${empty}"`);
    await back();
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
    return `${Math.round(box.w)}x${Math.round(box.h)}, rows ${Math.round(rowBox.h)}px; Stocks ${stocks.length} (${stocks.slice(0, 3).map((x) => x.id).join(', ')}…), Crypto ${crypto.length} of which spot ${spot.length} and swap ${swap.length}, Futures ${futures.length}, Funds 0`;
  });

  await step('symbol search sources: Binance, Bybit, OKX, Hyperliquid, the HIP-3 dexes, the on-chain DEXes and Alpaca (off); a source filters the results; Escape leaves the Sources view first; arrow keys and Enter pick a row', async () => {
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 20`, 45000, 'the symbol list');
    const view = () => cdp.eval(`(() => { const d = document.querySelector('${sel('symbol-search')}'); return d ? d.getAttribute('data-view') : null; })()`);
    const rows = () => cdp.eval(`Array.from(document.querySelectorAll('${sel('search-row')}')).map((r) => ({ id: r.getAttribute('data-symbol'), source: r.getAttribute('data-source'), dex: r.getAttribute('data-dex') }))`);
    const openSources = async () => {
      await cdp.eval(`__t.click('${sel('search-sources')}')`);
      return cdp.waitFor(
        `(() => { const d = document.querySelector('${sel('symbol-search')}'); if (!d || d.getAttribute('data-view') !== 'sources') return null; const l = Array.from(d.querySelectorAll('${sel('source-row')}')).map((b) => b.getAttribute('data-source')); return l.length ? l : null; })()`,
        3000,
        'the Sources view'
      );
    };
    const pickSource = async (id) => {
      await cdp.eval(`__t.click('${sel('source-row', `[data-source="${id}"]`)}')`);
      await cdp.waitFor(`document.querySelector('${sel('symbol-search')}').getAttribute('data-view') === 'results'`, 2000, 'the results again');
      await sleep(150);
      return rows();
    };
    await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="crypto"]')}')`);
    const sources = await openSources();
    const dexes = sources.filter((x) => x.startsWith('dex:'));
    if (sources[0] !== 'all' || !sources.includes('binance') || !sources.includes('hl-main') || dexes.length === 0) throw new Error(`sources: ${sources.join()}`);
    // The sources added with the network budget: Bybit, OKX, the on-chain pools and Alpaca (off until it has keys).
    for (const id of ['bybit', 'okx', 'onchain', 'onchain:raydium|solana|', 'alpaca']) if (!sources.includes(id)) throw new Error(`no source "${id}" in ${sources.join()}`);
    const alpaca = await cdp.eval(`(() => { const f = document.querySelector('${sel('alpaca-keys')}'); return f ? { state: f.getAttribute('data-state'), text: f.innerText } : null; })()`);
    if (!alpaca || alpaca.state !== 'off' || !/^Off\b/.test(alpaca.text.trim())) throw new Error(`Alpaca without keys should read Off: ${js(alpaca)}`);
    const title = await cdp.eval(`document.querySelector('${sel('symbol-search')} h2').innerText.trim()`);
    if (title !== 'Sources') throw new Error(`the Sources view is titled "${title}"`);
    await shot('symbol-search-sources');
    let r = await pickSource('binance');
    const pill = ((await cdp.eval(`__t.text('${sel('search-sources')}')`)) || '').trim();
    if (pill !== 'Binance' || r.length === 0 || !r.every((x) => x.source === 'binance')) throw new Error(`Binance source: pill "${pill}", ${js(r.slice(0, 4))}`);
    await openSources();
    r = await pickSource('hl-main');
    if (r.length === 0 || !r.every((x) => x.source === 'hyperliquid' && x.dex === '')) throw new Error(`Hyperliquid source: ${js(r.slice(0, 4))}`);
    for (const id of ['bybit', 'okx']) {
      await openSources();
      r = await pickSource(id);
      if (r.length < 20 || !r.every((x) => x.source === id)) throw new Error(`${id} source: ${r.length} rows, ${js(r.slice(0, 4))}`);
    }

    // One HIP-3 dex on the Stocks tab.
    await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
    await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="stocks"]')}')`);
    await sleep(150);
    const stockDex = (await rows())[0].dex;
    await openSources();
    r = await pickSource(`dex:${stockDex}`);
    if (r.length === 0 || !r.every((x) => x.dex === stockDex)) throw new Error(`dex ${stockDex}: ${js(r.slice(0, 4))}`);

    // Escape and the back arrow leave the Sources view, not the dialog.
    await openSources();
    await cdp.key('Escape', 'Escape', 27);
    await sleep(250);
    if ((await view()) !== 'results') throw new Error(`Escape in the Sources view left the dialog in view "${await view()}"`);
    await openSources();
    await cdp.eval(`__t.click('${sel('sources-back')}')`);
    await cdp.waitFor(`document.querySelector('${sel('symbol-search')}').getAttribute('data-view') === 'results'`, 2000, 'the results after Back');
    await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);

    // Keyboard: the second row with Arrow Down + Enter.
    await cdp.eval(`(() => { const i = document.querySelector('${sel('symbol-search-input')}'); i.focus(); return true; })()`);
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', 'ETHUSD')`);
    await cdp.waitFor(`__t.count('${sel('search-row')}') >= 2`, 8000, 'results for ETHUSD');
    const second = (await rows())[1].id;
    await cdp.key('ArrowDown', 'ArrowDown', 40);
    await cdp.key('Enter', 'Enter', 13);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return __t.count('${sel('symbol-search')}') === 0 && c && c.symbol === ${js(second)} && c.bars > 10; })()`, 45000, `${second} on the chart`);
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="BTCUSDT"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'BTCUSDT' && c.bars > 100; })()`, 45000, 'BTCUSDT bars');
    return `sources: ${sources.join(', ')}; Binance, Hyperliquid and ${stockDex} each filter the list; Arrow Down + Enter loaded ${second}`;
  });

  // --- Phase D: layouts -----------------------------------------------------------
  await step('layout menu: grids of 2, 3 and 4 charts place every chart in its cell', async () => {
    const near = (a, b) => Math.abs(a - b) <= 3;
    const fail = (id, p) => new Error(`${id}: ${js(p)}`);
    let p = await setGrid('1x2', 2);
    if (!(near(p[0].y, p[1].y) && p[1].x > p[0].x + p[0].w - 1 && near(p[0].w, p[1].w) && near(p[0].h, p[1].h))) throw fail('1x2', p);
    p = await setGrid('2x1', 2);
    if (!(near(p[0].x, p[1].x) && p[1].y > p[0].y + p[0].h - 1 && near(p[0].h, p[1].h))) throw fail('2x1', p);
    p = await setGrid('1x3', 3);
    if (!(near(p[0].y, p[2].y) && p[1].x > p[0].x && p[2].x > p[1].x && near(p[0].w, p[2].w))) throw fail('1x3', p);
    p = await setGrid('3x1', 3);
    if (!(near(p[0].x, p[2].x) && p[1].y > p[0].y && p[2].y > p[1].y && near(p[0].h, p[2].h))) throw fail('3x1', p);
    p = await setGrid('1+2', 3);
    if (!(near(p[1].x, p[2].x) && p[1].x > p[0].x && p[2].y > p[1].y && near(p[0].h, p[1].h + p[2].h + 4))) throw fail('1+2', p);
    await shot('grid-1+2');
    p = await setGrid('2/1', 3);
    if (!(near(p[0].y, p[1].y) && p[2].y > p[0].y && near(p[2].w, p[0].w + p[1].w + 4))) throw fail('2/1', p);
    p = await setGrid('2x2', 4);
    if (!(near(p[0].y, p[1].y) && near(p[2].y, p[3].y) && near(p[0].x, p[2].x) && p[2].y > p[0].y)) throw fail('2x2', p);
    p = await setGrid('1x4', 4);
    if (!(near(p[0].y, p[3].y) && p[3].x > p[2].x && p[2].x > p[1].x && p[1].x > p[0].x)) throw fail('1x4', p);
    const offered = await cdp.eval(`(() => { document.querySelector('${sel('layout-button')}').click(); return true; })()`).then(() =>
      cdp.waitFor(`(() => { const m = document.querySelector('${sel('layout-menu')}'); return m ? Array.from(m.querySelectorAll('[data-testid^="layout-"]')).map((b) => b.getAttribute('data-testid').slice(7)) : null; })()`, 3000, 'the layout menu')
    );
    await cdp.key('Escape', 'Escape', 27);
    await setGrid('1x1', 1);
    return `grids offered: ${offered.join(' ')}; 1x2, 2x1, 1x3, 3x1, 1+2, 2/1, 2x2 and 1x4 checked by the cell rectangles`;
  });

  await step('grid keys: Tab and Shift + Tab walk the charts, Alt + Enter and Alt + click maximize the focused chart and put it back', async () => {
    const p = await setGrid('1x2', 2);
    const want = (cond, label) => cdp.waitFor(`(() => { const p = Array.from(document.querySelectorAll('${sel('chart-panel')}')).map((el) => ({ focused: el.getAttribute('data-focused') === 'true', max: el.getAttribute('data-maximized') === 'true', w: el.getBoundingClientRect().width })); return (${cond}) ? p : null; })()`, 4000, label);
    await D.click(Math.round(p[0].x + p[0].w / 2), Math.round(p[0].y + p[0].h * 0.6));
    await want(`p[0].focused && !p[1].focused`, 'the first chart focused');
    await cdp.key('Tab', 'Tab', 9);
    await want(`p[1].focused && !p[0].focused`, 'Tab to focus the second chart');
    await D.chord('Tab', 'Tab', 9, SHIFT);
    await want(`p[0].focused && !p[1].focused`, 'Shift + Tab to go back to the first');
    await D.chord('Enter', 'Enter', 13, ALT);
    let now = await want(`p[0].max && p[0].w > ${p[0].w + p[1].w - 2}`, 'Alt + Enter to maximize the focused chart');
    await shot('grid-maximized');
    await D.chord('Enter', 'Enter', 13, ALT);
    await want(`!p[0].max && !p[1].max && Math.abs(p[0].w - ${p[0].w}) < 2`, 'Alt + Enter to put the grid back');
    const c = { x: Math.round(p[1].x + p[1].w / 2), y: Math.round(p[1].y + p[1].h * 0.6) };
    await D.clickMod(c.x, c.y, ALT);
    now = await want(`p[1].max && p[1].focused && p[1].w > ${p[0].w + p[1].w - 2}`, 'Alt + click to maximize the second chart');
    // Two clicks at one point within half a second are a double click to the chart: where an indicator's line
    // happens to pass under the point (the RSI, on some days) it opens that indicator's settings.
    await sleep(600);
    await D.clickMod(c.x, c.y, ALT);
    await want(`!p[0].max && !p[1].max`, 'Alt + click to put the grid back');
    // The app remembers the focused chart: the steps after this one expect the first chart to have the focus.
    await D.chord('Tab', 'Tab', 9, SHIFT);
    await want(`p[0].focused && !p[1].focused`, 'Shift + Tab to leave the focus on the first chart');
    await setGrid('1x1', 1);
    return `two charts of ${p[0].w}px; maximized ${Math.round(now[1].w)}px`;
  });

  await step('sync in layout: interval, symbol, crosshair, time and date range follow their switches', async () => {
    let p = await setGrid('1x2', 2);
    await pair(`a.symbol === 'BTCUSDT' && a.interval === '15m'`, 'two charts');
    await cdp.eval(`__t.click('${sel('layout-button')}')`);
    const defaults = await cdp.waitFor(
      `(() => { const keys = ['symbol', 'interval', 'crosshair', 'time', 'dateRange']; const v = keys.map((k) => { const s = document.querySelector('[data-testid="sync-' + k + '"]'); return s ? k + '=' + s.getAttribute('aria-checked') : null; }); return v.every(Boolean) ? v.join(' ') : null; })()`,
      3000,
      'the five sync switches'
    );
    await cdp.key('Escape', 'Escape', 27);
    if (defaults !== 'symbol=false interval=false crosshair=true time=false dateRange=false') throw new Error(`sync defaults: ${defaults}`);
    const start = await pair('true', 'two charts');
    const [, , symbolB, intervalB] = start.split(' ');
    const iv = (id) => cdp.eval(`__t.click('${sel('interval-button', `[data-interval="${id}"]`)}')`);

    // Interval
    await setSync('interval', true);
    await iv('1h');
    await pair(`a.interval === '1h' && b.interval === '1h'`, 'both charts on 1h');
    await setSync('interval', false);
    await iv('15m');
    await pair(`a.interval === '15m' && b.interval === '1h'`, 'only the focused chart back on 15m');
    // Turning the switch on brings the other chart in line at once.
    await setSync('interval', true);
    await pair(`a.interval === '15m' && b.interval === '15m'`, 'chart-2 on 15m as soon as the switch is on');
    await setSync('interval', false);

    // Symbol
    await setSync('symbol', true);
    await pair(`a.symbol === 'BTCUSDT' && b.symbol === 'BTCUSDT'`, 'chart-2 on the focused chart\'s symbol as soon as the switch is on');
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="SOLUSDT"]')}')`);
    await pair(`a.symbol === 'SOLUSDT' && b.symbol === 'SOLUSDT'`, 'both charts on SOLUSDT');
    await setSync('symbol', false);
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="BTCUSDT"]')}')`);
    await pair(`a.symbol === 'BTCUSDT' && b.symbol === 'SOLUSDT'`, 'only the focused chart back on BTCUSDT');

    // Crosshair: the bar under the mouse on chart-1 is marked on chart-2.
    p = await panelRects();
    const cy = Math.round(p[0].y + p[0].h * 0.45);
    const hover = async (x) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 6, y: cy - 4 });
      await sleep(60);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: cy });
      await sleep(350);
    };
    await hover(Math.round(p[0].x + p[0].w * 0.4));
    const cross = await cdp.waitFor(`(() => { const a = __t.chart('chart-1'); const b = __t.chart('chart-2'); return b && b.externalCrosshair && a.timeRange ? { t: b.externalCrosshair, from: a.timeRange.from, to: a.timeRange.to } : null; })()`, 4000, 'the crosshair on chart-2');
    if (!(cross.t >= cross.from && cross.t <= cross.to)) throw new Error(`the shared crosshair is at ${cross.t}, outside chart-1's view ${cross.from}..${cross.to}`);
    await setSync('crosshair', false);
    await hover(Math.round(p[0].x + p[0].w * 0.55));
    if ((await cdp.eval(`__t.chart('chart-2').externalCrosshair`)) !== null) throw new Error('chart-2 still shows the crosshair with the switch off');
    await setSync('crosshair', true);

    // Time: scrolling chart-1 puts the same time on the right edge of chart-2.
    await setSync('time', true);
    const x0 = Math.round(p[0].x + p[0].w * 0.3);
    await D.drag(x0, cy, x0 + 260, cy, 12);
    const t = await cdp.waitFor(
      `(() => { const a = __t.chart('chart-1'); const b = __t.chart('chart-2'); return a.timeRange && b.timeRange && a.defaultView === false && Math.abs(a.timeRange.to - b.timeRange.to) <= 2 * 900000 ? { a: a.timeRange.to, b: b.timeRange.to } : null; })()`,
      6000,
      'chart-2 scrolled to the time of chart-1'
    );
    await setSync('time', false);
    await D.drag(x0, cy, x0 + 200, cy, 12);
    await sleep(600);
    const after = await cdp.eval(`({ a: __t.chart('chart-1').timeRange.to, b: __t.chart('chart-2').timeRange.to })`);
    if (Math.abs(after.b - t.b) > 60000 || Math.abs(after.a - after.b) < 20 * 900000) throw new Error(`with the switch off chart-2 moved: ${js(t)} then ${js(after)}`);

    // Date range: a range button sets every chart.
    await setSync('dateRange', true);
    const clicked = await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('${sel('range-button')}')).find((x) => x.innerText.trim() === '1Y'); if (!b) return false; b.click(); return true; })()`);
    if (!clicked) throw new Error('no 1Y range button');
    const ranged = await pair(`a.interval !== '15m' && a.interval === b.interval`, 'both charts on the 1Y range');
    await setSync('dateRange', false);

    // Back to the start: 15m on both, chart-2 on its own symbol.
    await setSync('interval', true);
    await iv('15m');
    await pair(`a.interval === '15m' && b.interval === '15m'`, 'both charts back on 15m');
    await setSync('interval', false);
    p = await panelRects();
    await D.click(Math.round(p[1].x + p[1].w * 0.5), Math.round(p[1].y + p[1].h * 0.6));
    await cdp.waitFor(`document.querySelectorAll('${sel('chart-panel')}')[1].getAttribute('data-focused') === 'true'`, 3000, 'chart-2 focused');
    await cdp.eval(`__t.click('${sel('wl-row', `[data-symbol="${symbolB}"]`)}')`);
    await pair(`a.symbol === 'BTCUSDT' && b.symbol === '${symbolB}'`, `chart-2 back on ${symbolB}`);
    if (intervalB !== '15m') {
      await iv(intervalB);
      await pair(`b.interval === '${intervalB}'`, `chart-2 back on ${intervalB}`);
    }
    await D.click(Math.round(p[0].x + p[0].w * 0.5), Math.round(p[0].y + p[0].h * 0.6));
    await cdp.waitFor(`document.querySelectorAll('${sel('chart-panel')}')[0].getAttribute('data-focused') === 'true'`, 3000, 'chart-1 focused');
    const saved = await cdp.eval(`localStorage.getItem('openview_layout_sync_v1')`);
    if (saved !== js({ symbol: false, interval: false, crosshair: true, time: false, dateRange: false })) throw new Error(`saved sync options: ${saved}`);
    await setGrid('1x1', 1);
    return `defaults ${defaults}; interval and symbol follow and stop following; crosshair shared at ${new Date(cross.t).toISOString()}; time synced within ${Math.round(Math.abs(t.a - t.b) / 60000)} min; 1Y range put both on ${ranged.split(' ')[1]}`;
  });

  await step('layouts: rename, autosave, a new layout starts from the default chart, opening the first brings back its grid, symbol and drawing; kept across a reload', async () => {
    const first = await L.name();
    if (first !== 'Unnamed') throw new Error(`the first layout is called "${first}"`);
    await L.menu();
    const items = await cdp.eval(`Array.from(document.querySelectorAll('${sel('layout-manage-menu')} .tv-menu-item')).map((b) => b.innerText)`);
    const want = ['Save layoutCtrl + S', 'Make a copy…', 'Rename…', 'Download chart data…', 'Create new layout…', 'Open layout…Dot'];
    if (js(squash(items)) !== js(squash(want))) throw new Error(`layouts menu: ${js(items)}`);
    if ((await cdp.eval(`document.querySelector('${sel('layout-autosave')}').getAttribute('aria-checked')`)) !== 'true') throw new Error('autosave is not on by default');
    await cdp.eval(`__t.click('${sel('layout-menu-rename')}')`);
    await W.name('layout-rename-dialog', 'Check A');
    await cdp.waitFor(`(__t.text('${sel('layout-name')}') || '').trim() === 'Check A'`, 3000, 'the new layout name');

    // Layout A: two charts side by side and a trend line on BTCUSDT.
    await D.clear();
    await D.place('lines', 'trendLine', [[0.3, 0.4], [0.5, 0.55]]);
    await D.wait('d.count === 1', 'the trend line');
    await cdp.key('Escape', 'Escape', 27);
    await setGrid('1x2', 2);
    const keys = await cdp.waitFor(
      `(() => { const s = JSON.parse(localStorage.getItem('openview_layouts_v1') || 'null'); const a = s && s.layouts.find((l) => l.name === 'Check A'); return a && a.data.openview_grid_layout === '1x2' && a.data['openview_drawings_v2_BTCUSDT'] ? Object.keys(a.data).sort() : null; })()`,
      8000,
      'the autosaved copy of Check A'
    );
    for (const k of ['openview_panels_v1', 'openview_indicators_v2', 'openview_chart_type', 'openview_layout_sync_v1', 'openview_drawings_v2_BTCUSDT']) {
      if (!keys.includes(k)) throw new Error(`the saved layout lacks ${k}: ${keys.join(' ')}`);
    }

    // A new layout: the default chart, none of A's drawings.
    await L.menu('layout-menu-create');
    const input = `${sel('layout-create-dialog')} ${sel('name-dialog-input')}`;
    await cdp.waitFor(`__t.count('${input}') === 1`, 3000, 'the create dialog');
    await D.setValue(input, 'Check B');
    await L.switching(() => cdp.eval(`__t.click('${sel('layout-create-dialog')} ${sel('name-dialog-ok')}')`), 'Check B');
    let c = await cdp.eval(`__t.chart('chart-1')`);
    let grid = await L.grid();
    if (grid !== '1x1' || c.symbol !== 'BTCUSDT' || c.interval !== '15m' || c.drawings !== 0) throw new Error(`the new layout starts with ${grid}, ${c.symbol} ${c.interval}, ${c.drawings} drawings`);
    await cdp.waitFor(`__t.count('${sel('wl-row', '[data-symbol="ETHUSDT"]')}') === 1`, 15000, 'the watchlist in the new layout');
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="ETHUSDT"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'ETHUSDT' && c.bars > 100; })()`, 45000, 'ETHUSDT bars');
    await setGrid('2x1', 2);
    await cdp.waitFor(`(() => { const s = JSON.parse(localStorage.getItem('openview_layouts_v1') || 'null'); const b = s && s.layouts.find((l) => l.name === 'Check B'); return !!b && b.data.openview_grid_layout === '2x1' && /ETHUSDT/.test(b.data.openview_panels_v1 || ''); })()`, 8000, 'the autosaved copy of Check B');

    // "." opens the list of layouts; A comes back as it was left.
    await cdp.key('.', 'Period', 190);
    const rows = await cdp.waitFor(
      `(() => { const r = Array.from(document.querySelectorAll('${sel('layouts-row')}')); return r.length ? r.map((x) => x.getAttribute('data-name') + (x.getAttribute('data-current') ? '*' : '')) : null; })()`,
      3000,
      'the list of layouts'
    );
    if (rows.slice().sort().join() !== 'Check A,Check B*') throw new Error(`layouts: ${rows.join()}`);
    await L.switching(() => cdp.eval(`__t.click('${sel('layouts-row', '[data-name="Check A"]')}')`), 'Check A');
    const seen = async (label) => {
      const v = await cdp.waitFor(
        `(() => { const l = window.__openview.charts(); const a = l.find((x) => x.id === 'chart-1'); return a && a.bars > 100 && a.drawings === 1 ? { grid: document.querySelector('${sel('chart-grid')}').getAttribute('data-layout'), n: l.length, symbol: a.symbol, drawings: a.drawings } : null; })()`,
        20000,
        `the drawing of Check A ${label}`
      );
      if (v.grid !== '1x2' || v.n !== 2 || v.symbol !== 'BTCUSDT') throw new Error(`Check A ${label}: ${js(v)}`);
    };
    await seen('after opening it');
    await reload(`(document.querySelector('${sel('layout-name')}') || {}).innerText === 'Check A'`, 'Check A after a reload');
    await seen('after a reload');

    // B kept its own state too.
    await L.open('Check B');
    c = await cdp.eval(`__t.chart('chart-1')`);
    grid = await L.grid();
    if (grid !== '2x1' || c.symbol !== 'ETHUSDT' || c.drawings !== 0) throw new Error(`Check B came back as ${grid}, ${c.symbol}, ${c.drawings} drawings`);
    await L.open('Check A');
    await seen('after coming back from Check B');
    return `menu: ${squash(items).length} rows; Check A (1x2, BTCUSDT, 1 drawing, ${keys.length} saved keys) and Check B (2x1, ETHUSDT, no drawing) each came back as saved, also after a reload`;
  });

  await step('layouts without autosave: the toolbar offers Save, Ctrl+S saves, leaving with unsaved changes asks first; copy, delete, download chart data', async () => {
    if ((await L.name()) !== 'Check A') throw new Error(`expected layout Check A, on "${await L.name()}"`);
    await L.menu();
    await cdp.eval(`__t.click('${sel('layout-autosave')}')`);
    await cdp.waitFor(`document.querySelector('${sel('layout-autosave')}').getAttribute('aria-checked') === 'false'`, 2000, 'autosave off');
    await cdp.key('Escape', 'Escape', 27);
    await sleep(2000);
    if (await cdp.eval(`__t.count('${sel('layout-dirty')}')`)) throw new Error('a layout without changes shows "Save"');
    await setGrid('1x1', 1);
    await cdp.waitFor(`__t.count('${sel('layout-dirty')}') === 1`, 6000, '"Save" under the layout name');
    if ((await L.saved('Check A')).openview_grid_layout !== '1x2') throw new Error('the layout was saved although autosave is off');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: CTRL });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: CTRL });
    await cdp.waitFor(`__t.count('${sel('layout-dirty')}') === 0`, 4000, 'the "Save" hint to go after Ctrl+S');
    if ((await L.saved('Check A')).openview_grid_layout !== '1x1') throw new Error('Ctrl+S did not save the grid');

    // An unsaved change, then another layout: the dialog asks, "Don't save" drops the change.
    await setGrid('1x2', 2);
    await cdp.waitFor(`__t.count('${sel('layout-dirty')}') === 1`, 6000, '"Save" after the next change');
    await L.menu('layout-menu-open');
    await cdp.waitFor(`__t.count('${sel('layouts-row', '[data-name="Check B"]')}') === 1`, 3000, 'the list of layouts');
    await cdp.eval(`__t.click('${sel('layouts-row', '[data-name="Check B"]')}')`);
    await cdp.waitFor(`__t.count('${sel('layout-unsaved-dialog')}') === 1`, 3000, 'the unsaved-changes dialog');
    await L.switching(() => cdp.eval(`__t.click('${sel('layout-unsaved-discard')}')`), 'Check B');
    // Back to A; if B counts as changed the dialog asks again.
    await L.menu('layout-menu-open');
    await cdp.waitFor(`__t.count('${sel('layouts-row', '[data-name="Check A"]')}') === 1`, 3000, 'the list of layouts');
    await cdp.eval('window.__stale = true');
    await cdp.eval(`__t.click('${sel('layouts-row', '[data-name="Check A"]')}')`);
    await sleep(500);
    const asked = await cdp.eval(`!window.__stale ? false : document.querySelectorAll('${sel('layout-unsaved-dialog')}').length === 1`).catch(() => false);
    if (asked) throw new Error('Check B asked to save although nothing was changed in it');
    await cdp.waitFor(
      `(() => { if (window.__stale) return false; const c = window.__t && __t.chart('chart-1'); const n = document.querySelector('${sel('layout-name')}'); return !!(c && c.bars > 50 && n && n.innerText.trim() === 'Check A'); })()`,
      45000,
      'Check A after the reload'
    );
    const grid = await L.grid();
    if (grid !== '1x1') throw new Error(`Check A came back with the unsaved ${grid} grid`);
    await L.menu();
    await cdp.eval(`__t.click('${sel('layout-autosave')}')`);
    await cdp.waitFor(`document.querySelector('${sel('layout-autosave')}').getAttribute('aria-checked') === 'true'`, 2000, 'autosave on');
    await cdp.key('Escape', 'Escape', 27);

    // Make a copy: it becomes the layout on screen, nothing reloads.
    await L.menu('layout-menu-copy');
    await W.name('layout-copy-dialog', 'Check A copy');
    await cdp.waitFor(`(__t.text('${sel('layout-name')}') || '').trim() === 'Check A copy'`, 3000, 'the copy on screen');
    let stored = await L.stored();
    if (stored.layouts.length !== 3 || stored.layouts.find((l) => l.id === stored.activeId).name !== 'Check A copy') throw new Error(`layouts after the copy: ${js(stored.layouts.map((l) => l.name))}`);

    // Delete the two others in the list; the one on screen has no bin.
    await L.menu('layout-menu-open');
    await cdp.waitFor(`__t.count('${sel('layouts-row')}') === 3`, 3000, 'three layouts');
    await L.remove('Check B');
    await L.remove('Check A');
    if (await cdp.eval(`__t.count('${sel('layouts-row', '[data-current="true"]')} ${sel('layouts-delete')}')`)) throw new Error('the layout on screen can be deleted');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('layouts-dialog')}') === 0`, 3000, 'the dialog to close');

    // Download chart data: a CSV of the bars.
    await W.catchDownloads();
    await L.menu('layout-menu-download');
    const csv = await cdp.waitFor(`window.__blobs.length ? window.__blobs[0].text() : null`, 3000, 'the chart data');
    const file = await cdp.eval(`window.__download`);
    await W.releaseDownloads();
    const lines = csv.split('\n');
    if (lines[0] !== 'time,open,high,low,close,volume' || lines.length < 100 || !/^\d{4}-\d\d-\d\dT[\d:.]+Z,[\d.]+,[\d.]+,[\d.]+,[\d.]+,[\d.]+$/.test(lines[1]) || file !== 'BTCUSDT_15m.csv') {
      throw new Error(`chart data: ${file}, ${lines.length} lines, "${lines[0]}", "${lines[1]}"`);
    }

    // Leave things as they were: one layout called Unnamed, no drawing.
    await L.menu('layout-menu-rename');
    await W.name('layout-rename-dialog', 'Unnamed');
    await D.clear();
    await sleep(1800);
    stored = await L.stored();
    if (stored.layouts.length !== 1 || stored.layouts[0].name !== 'Unnamed' || !stored.autosave) throw new Error(`layouts left: ${js(stored.layouts.map((l) => l.name))}, autosave ${stored.autosave}`);
    return `"Save" shown only with unsaved changes; Ctrl+S saved; "Don't save" dropped the change; copy made and two layouts deleted; ${file} with ${lines.length - 1} bars`;
  });

  await step('Price Action Gym opens from the menu and returns to the chart', async () => {
    await cdp.eval(`__t.click('${sel('main-menu')}')`);
    await cdp.waitFor(`__t.count('${sel('open-gym')}') === 1`, 3000, 'main menu');
    await cdp.eval(`__t.click('${sel('open-gym')}')`);
    await cdp.waitFor(`__t.count('${sel('app')}') === 0 && document.body.innerText.length > 100`, 10000, 'gym screen');
    await sleep(3000);
    await shot('gym');
    await grabText();
    const left = await cdp.eval(
      `(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === 'Chart'); if (!b) return false; b.click(); return true; })()`
    );
    if (!left) throw new Error('no "Chart" button to leave the gym');
    await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); return __t.count('${sel('app')}') === 1 && c && c.bars > 100; })()`,
      30000,
      'chart after leaving the gym'
    );
    return 'opened, then back on the chart';
  });
}
