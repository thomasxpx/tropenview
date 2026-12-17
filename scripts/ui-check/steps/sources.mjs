import { js, sel, sleep } from '../config.mjs';

/** Data sources: Hyperliquid perps, HIP-3 and spot, Bybit, OKX. */
export async function sourceSteps(ctx) {
  const {
    step, grabText, backToBtc, cdp, shot, legendTitle, legendText, findRow, loadSymbol, grid, liveUpdate, near,
    infoIs, symbolInfo, setInterval_, requestsSince, vp,
  } = ctx;
  // 4. Symbol search
  await step('symbol search finds a Hyperliquid perp (HYPE)', async () => {
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', 'HYPE')`);
    const id = await cdp.waitFor(
      `(() => { const r = document.querySelector('${sel('search-row', '[data-source="hyperliquid"][data-ticker="HYPE"][data-dex=""]')}'); return r ? r.getAttribute('data-symbol') : null; })()`,
      8000,
      'HYPE perp row'
    );
    await sleep(300);
    await shot('symbol-search');
    await grabText();
    return `row ${id}`;
  });
  await step('symbol search finds a HIP-3 market (AAPL)', async () => {
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', 'AAPL')`);
    const hit = await cdp.waitFor(
      `(() => { const rows = Array.from(document.querySelectorAll('${sel('search-row', '[data-source="hyperliquid"][data-ticker="AAPL"]')}')).filter((r) => r.getAttribute('data-dex')); return rows.length ? rows.map((r) => r.getAttribute('data-symbol')).join(', ') : null; })()`,
      8000,
      'AAPL builder-dex row'
    );
    // Index perps answer to TradingView's index tickers: SPX finds xyz's SP500, NDX its XYZ100.
    const idx = [];
    for (const [q, want] of [['SPX', 'HL:xyz:SP500'], ['NDX', 'HL:xyz:XYZ100']]) {
      await cdp.eval(`__t.type('${sel('symbol-search-input')}', '${q}')`);
      const row = await cdp.waitFor(
        `(() => { const r = document.querySelector('${sel('search-row', `[data-symbol="${want}"]`)}'); return r ? Array.from(document.querySelectorAll('${sel('search-row')}')).indexOf(r) + 1 : null; })()`,
        8000,
        `${want} for "${q}"`
      );
      // TradingView's own symbols lead now (SP:SPX, TVC:SPX...; up to three of them), the perp follows.
      if (row > 6) throw new Error(`"${q}" lists ${want} only at row ${row}`);
      idx.push(`${q} -> ${want} (row ${row})`);
    }
    return `rows ${hit}; ${idx.join(', ')}`;
  });

  // 5. Hyperliquid chart and live bar
  const onHl = await step('HYPE chart loads Hyperliquid bars', async () => {
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', 'HYPE')`);
    await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="HL:HYPE"]')}') === 1`, 8000, 'HYPE row');
    await cdp.eval(`__t.click('${sel('search-row', '[data-symbol="HL:HYPE"]')}')`);
    const c = await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'HL:HYPE' && c.bars > 100 ? c : null; })()`,
      45000,
      'HYPE bars'
    );
    await sleep(1200);
    const px = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (px.up < 40 || px.down < 40) throw new Error(`too few candle pixels: ${js(px)}`);
    const title = await legendTitle();
    const legend = legendText(title);
    const ticker = title.ticker;
    if (ticker !== 'HYPE' || !/USD perpetual/.test(title.symbol || '') || (!vp.mobile && title.exchange !== 'Hyperliquid')) throw new Error(`legend reads "${legend}" (ticker ${ticker})`);
    return `${c.bars} bars, last close ${c.last.close}; candle pixels up ${px.up} / down ${px.down}; legend "${legend}"`;
  });
  if (onHl) {
    await step('Hyperliquid live bar updates within 60 s', async () => {
      const before = await cdp.eval(`__t.chart('chart-1')`);
      const started = Date.now();
      const after = await cdp.waitFor(
        `(() => { const c = __t.chart('chart-1'); if (!c || c.symbol !== 'HL:HYPE' || !c.last) return null; const b = ${js(before.last)}; const changed = c.last.timestamp !== b.timestamp || c.last.close !== b.close || c.last.volume !== b.volume; return c.liveUpdates > ${before.liveUpdates} && changed ? c : null; })()`,
        60000,
        'a live candle update'
      );
      return `after ${((Date.now() - started) / 1000).toFixed(1)} s: ${after.liveUpdates} live updates, close ${before.last.close} -> ${after.last.close}, volume ${before.last.volume} -> ${after.last.volume}`;
    });
    await step('interval menu on Hyperliquid: seconds disabled, the rest offered', async () => {
      await cdp.eval(`__t.click('${sel('interval-menu-button')}')`);
      await cdp.waitFor(`__t.count('${sel('interval-item')}') > 10`, 3000, 'interval menu');
      const state = await cdp.eval(
        `Object.fromEntries(Array.from(document.querySelectorAll('${sel('interval-item')}')).map((b) => [b.getAttribute('data-interval'), b.disabled]))`
      );
      await shot('interval-menu');
      await cdp.eval(`__t.click('${sel('interval-menu-button')}')`);
      // Hyperliquid has no second candles and nothing shorter to build them from.
      const seconds = ['1s', '5s', '10s', '15s', '30s', '45s'];
      const open = seconds.filter((k) => state[k] !== true);
      if (open.length) throw new Error(`second intervals should be disabled: ${js(state)}`);
      // Native intervals, and the ones built by resampling a shorter native one (2m, 10m, 45m, 3h).
      const offered = ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M'];
      const closed = offered.filter((k) => state[k] !== false);
      if (closed.length) throw new Error(`should be offered but are disabled or missing: ${closed.join(', ')}`);
      const disabled = Object.keys(state).filter((k) => state[k]);
      return `disabled: ${disabled.join(', ')}`;
    });
    await step('typing "6h" + Enter loads 6 hour bars resampled from Hyperliquid 2h candles', async () => {
      // TradingView: a digit typed on the chart opens the interval box.
      await cdp.key('6');
      await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
      const first = await cdp.eval(`document.querySelector('${sel('interval-input')}').value`);
      if (first !== '6') throw new Error(`the interval box starts with "${first}", expected the typed "6"`);
      await cdp.eval(`__t.type('${sel('interval-input')}', '6h')`);
      const hint = await cdp.waitFor(`(() => { const t = __t.text('${sel('interval-input-hint')}'); return t && /6 hours/.test(t) ? t : null; })()`, 3000, 'the "6 hours" hint');
      await cdp.key('Enter', 'Enter', 13);
      const c = await cdp.waitFor(
        `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); return c && c.interval === '6h' && c.bars > 100 && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
        45000,
        '6h bars'
      );
      const aligned = await cdp.eval(
        `(() => { const bars = window.__openview.barsOf('chart-1'); const step = 6 * 3600 * 1000; return { n: bars.length, off: bars.filter((b) => b.timestamp % step !== 0).length, gaps: bars.filter((b, i) => i > 0 && b.timestamp - bars[i - 1].timestamp !== step).length }; })()`
      );
      if (aligned.off || aligned.gaps) throw new Error(`6h bars are not on a 6 hour grid: ${js(aligned)}`);
      const title6h = await legendTitle();
      const legend = legendText(title6h);
      // The phone legend has no interval (as TradingView's at 390px); the toolbar button carries it there.
      if (!vp.mobile && title6h.interval !== '6h') throw new Error(`legend reads "${legend}"`);
      if (vp.mobile) {
        const button = ((await cdp.eval(`__t.text('${sel('interval-menu-button')}')`)) || '').trim();
        if (!/^6h$/i.test(button)) throw new Error(`the interval button reads "${button}"`);
      }
      await sleep(400);
      await shot('hl-6h');
      // Monthly: 1000 months reach back before 1970; the request must not carry a negative start (Hyperliquid: 422).
      await cdp.key('1');
      await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
      await cdp.eval(`__t.type('${sel('interval-input')}', '1M')`);
      await cdp.key('Enter', 'Enter', 13);
      const monthly = await cdp.waitFor(
        `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.body.innerText.match(/Hyperliquid returned \\d+/); if (err) return { error: err[0] }; return c && c.interval === '1M' && c.bars > 12 && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
        45000,
        '1M bars'
      );
      if (monthly.error) throw new Error(`monthly on Hyperliquid: ${monthly.error}`);
      await cdp.key('1');
      await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
      await cdp.eval(`__t.type('${sel('interval-input')}', '15')`);
      await cdp.key('Enter', 'Enter', 13);
      await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.interval === '15m' && c.bars > 100; })()`, 45000, '15m bars');
      return `hint "${hint.trim()}", ${c.bars} bars at 6h, all on the 6 hour grid; typed "15" + Enter went back to 15m`;
    });
    await step('taker-volume indicator shows "not available" on Hyperliquid', async () => {
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 5000, 'indicators dialog');
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'cumulative volume delta')`);
      await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="CVD"]')}') === 1`, 5000, 'CVD row');
      await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="CVD"]')} ${sel('indicator-add')}')`);
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      const text = await cdp.waitFor(
        `(() => { const el = document.querySelector('${sel('legend-indicator', '[data-type="CVD"]')} ${sel('legend-unavailable')}'); return el ? el.innerText : null; })()`,
        5000,
        'CVD not-available note'
      );
      await cdp.eval(`__t.click('${sel('legend-indicator', '[data-type="CVD"]')} ${sel('legend-remove')}')`);
      return `legend note: "${text.trim()}"`;
    });
    await step("liquidation heatmap on a Hyperliquid perp: its open interest is what the box has recorded, and the legend says how much that is", async () => {
      const row = sel('legend-indicator', '[data-type="LIQUIDATION_HEATMAP"]');
      // The chart is the Hyperliquid steps' HYPE: this step loads none itself (a Hyperliquid chart is 45 to 75 weight).
      const on = await cdp.eval(`__t.chart('chart-1').symbol`);
      if (on !== 'HL:HYPE') throw new Error(`the chart shows ${on}: this step follows the Hyperliquid steps (STEPS='Hyperliquid|HYPE')`);
      const before = await cdp.eval(`window.__openview.oiCounts()`);
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 5000, 'indicators dialog');
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'liquidation heatmap')`);
      await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')}') === 1`, 5000, 'the heatmap row');
      await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')} ${sel('indicator-add')}')`);
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      try {
        const line = await cdp.waitFor(
          `(() => { const el = document.querySelector('${row} ${sel('legend-liq-source')}'); const s = el && el.getAttribute('data-status'); return el && (s === 'ready' || s === 'empty') ? { text: el.innerText.trim(), status: s } : null; })()`,
          20000,
          "the heatmap's line with the box's recording"
        );
        const c = await cdp.eval(`__t.chart('chart-1')`);
        if (!/^Hyperliquid HYPE OI · (\d+[dhm]( \d+[hm])? recorded|recording has just started)$/.test(line.text)) throw new Error(`legend line on ${c.symbol} ${c.interval}: "${line.text}"`);
        const after = await cdp.eval(`window.__openview.oiCounts()`);
        // The page asks the box for it, once; the box's own request to Hyperliquid, one per dex every 5 minutes, carries every coin.
        if (after.hyperliquid - before.hyperliquid !== 1) throw new Error(`requests to the box for it: ${after.hyperliquid - before.hyperliquid}`);
        return `${c.symbol} ${c.interval}: "${line.text}" (${line.status}), one request to the box`;
      } finally {
        await cdp.eval(`(() => { const b = document.querySelector('${row} ${sel('legend-remove')}'); if (b) b.click(); })()`);
      }
    });
    if (!vp.mobile) {
      await step('Hyperliquid details: funding and open interest', async () => {
        const info = await cdp.waitFor(
          `(() => { const f = __t.text('${sel('details-funding')}'); const oi = __t.text('${sel('details-oi')}'); const line = __t.text('${sel('legend-perp-info')}'); return f && /%/.test(f) && oi && /^\\$[\\d.]/.test(oi.trim()) && line && /Funding/.test(line) ? { f: f.trim(), oi: oi.trim(), line: line.replace(/\\s+/g, ' ').trim() } : null; })()`,
          20000,
          'funding and open interest'
        );
        return `funding ${info.f} / 1h, OI ${info.oi}; legend: "${info.line}"`;
      });
    }
    await sleep(500);
    await shot('hyperliquid-chart');
  }
  await grabText();

  // 5b. The sources added with the network budget: Hyperliquid spot, Bybit, OKX, on-chain pools, Alpaca.
  const btc = await backToBtc().catch(() => null);
  const btcClose = btc && btc.last ? btc.last.close : null;

  await step('Hyperliquid spot: pairs as TradingView names them (HYPEUSDC, UBTC as BTCUSDC, USDT0 as USDT) beside the perp; the chart loads spot candles and follows the socket', async () => {
    let rows = await findRow('HYPE', '[data-symbol="HL:spot:@107"]', 'the HYPE/USDC spot row');
    const spot = rows.find((x) => x.id === 'HL:spot:@107');
    const perp = rows.find((x) => x.id === 'HL:HYPE');
    const usdt = rows.find((x) => x.id === 'HL:spot:@207');
    if (spot.ticker !== 'HYPEUSDC' || spot.kind !== 'spot' || spot.tag.toLowerCase() !== 'spot crypto' || spot.exchange !== 'Hyperliquid' || !/Hyperliquid \/ USDC/.test(spot.text)) throw new Error(`spot row: ${js(spot)}`);
    if (!perp || perp.kind !== 'perp') throw new Error(`the perp is not listed beside the spot pair: ${js(rows.slice(0, 6))}`);
    if (!usdt || usdt.ticker !== 'HYPEUSDT') throw new Error(`HYPE/USDT0 should be listed as HYPEUSDT: ${js(usdt)}`);
    rows = await findRow('UBTC', '[data-symbol="HL:spot:@142"]', 'the UBTC/USDC row');
    const ubtc = rows.find((x) => x.id === 'HL:spot:@142');
    if (ubtc.ticker !== 'BTCUSDC' || !/Bitcoin \/ USDC/.test(ubtc.text)) throw new Error(`UBTC/USDC should read BTCUSDC "Bitcoin / USDC": ${js(ubtc)}`);
    await findRow('HYPE', '[data-symbol="HL:spot:@107"]', 'the HYPE/USDC spot row');
    await shot('search-hl-spot');
    const c = await loadSymbol('HL:spot:@107', 100, 'HYPE/USDC spot bars');
    if (c.error) throw new Error(c.error);
    const title = await legendTitle();
    if (title.ticker !== 'HYPEUSDC' || title.symbol !== 'Hyperliquid / USDC' || (!vp.mobile && title.exchange !== 'Hyperliquid')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    const live = await liveUpdate('HL:spot:@107', 60000, 'a live spot candle');
    const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote('HL:spot:@107'); return q && q.price > 0 ? q : null; })()`, 15000, 'the spot quote');
    if (quote.funding !== undefined) throw new Error(`a spot pair has no funding: ${js(quote)}`);
    if (!near(quote.price, c.last.close, 3)) throw new Error(`quote ${quote.price} is not the chart's ${c.last.close}`);
    const info = infoIs(await symbolInfo(), { Symbol: 'HYPERLIQUID:HYPEUSDC', Name: 'Hyperliquid / USDC', Type: 'Spot crypto', Exchange: 'Hyperliquid', Currency: 'USDC', tz: 'Exchange timezone: UTC' });
    await sleep(300);
    await shot('hl-spot-chart');
    await grabText();
    return `rows ${spot.ticker} (spot), ${usdt.ticker}, ${ubtc.ticker} = UBTC/USDC, perp ${perp.ticker}; ${c.bars} bars, legend "${legendText(title)}"; ${live}; quote ${quote.price}, 24h volume $${Math.round(quote.volumeUsd || 0)}${info}`;
  });

  await step('Bybit: spot and perpetual as TradingView names them (BTCUSDT, BTCUSDT.P); history, the live socket, an interval resampled from 4h, funding in the details', async () => {
    const rows = await findRow('BTCUSDT', '[data-symbol="BYBIT:BTCUSDT.P"]', 'the Bybit rows');
    const spot = rows.find((x) => x.id === 'BYBIT:BTCUSDT');
    const perp = rows.find((x) => x.id === 'BYBIT:BTCUSDT.P');
    if (!spot || spot.ticker !== 'BTCUSDT' || spot.kind !== 'spot' || spot.exchange !== 'Bybit' || !/BTCUSDT SPOT/.test(spot.text)) throw new Error(`spot row: ${js(spot)}`);
    if (perp.ticker !== 'BTCUSDT.P' || perp.kind !== 'perp' || perp.tag.toLowerCase() !== 'swap crypto' || !/BTCUSDT Perpetual Contract/.test(perp.text)) throw new Error(`perp row: ${js(perp)}`);
    await shot('search-bybit');
    const t0 = Date.now();
    const c = await loadSymbol('BYBIT:BTCUSDT.P', 900, 'Bybit bars');
    if (c.error) throw new Error(c.error);
    const title = await legendTitle();
    if (title.ticker !== 'BTCUSDT.P' || title.symbol !== 'BTCUSDT Perpetual Contract' || (!vp.mobile && title.exchange !== 'Bybit')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    if (btcClose && !near(c.last.close, btcClose, 2)) throw new Error(`Bybit's BTC at ${c.last.close}, Binance's at ${btcClose}`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    const live = await liveUpdate('BYBIT:BTCUSDT.P', 60000, 'a live Bybit candle');
    await cdp.waitFor(`(() => { const q = window.__openview.quote('BYBIT:BTCUSDT.P'); return q && q.price > 0 && q.funding !== undefined ? q : null; })()`, 15000, 'the Bybit quote with funding');
    let details = '';
    if (!vp.mobile) {
      const info = await cdp.waitFor(`(() => { const f = __t.text('${sel('details-funding')}'); const oi = __t.text('${sel('details-oi')}'); const ex = __t.text('${sel('details-exchange')}'); return f && /%/.test(f) && oi && /^\\$[\\d.]/.test(oi.trim()) ? { f: f.trim(), oi: oi.trim(), ex: (ex || '').trim() } : null; })()`, 20000, 'funding and open interest in the details');
      if (!/^bybit$/i.test(info.ex)) throw new Error(`details exchange reads "${info.ex}"`);
      details = `; details: funding ${info.f} / 1h, OI ${info.oi}`;
    }
    const info = infoIs(await symbolInfo(), { Symbol: 'BYBIT:BTCUSDT.P', Name: 'BTCUSDT Perpetual Contract', Type: 'Swap crypto', Exchange: 'Bybit', 'Listed exchange': 'Bybit', Currency: 'USDT' });
    // 8h is not a Bybit interval: it is built from 4h candles.
    const h8 = await setInterval_('8h', '8h', 100);
    if (h8.error) throw new Error(`8h: ${h8.error}`);
    const g8 = await grid(8 * 3600000);
    if (g8.off || g8.unordered) throw new Error(`8h bars off the grid: ${js(g8)}`);
    const m15 = await setInterval_('15', '15m', 100);
    if (m15.error) throw new Error(`15m: ${m15.error}`);
    await sleep(300);
    await shot('bybit-chart');
    await grabText();
    return `${c.bars} bars, legend "${legendText(title)}", last ${c.last.close} (Binance ${btcClose}); ${live}; 8h resampled: ${h8.bars} bars${details}${info}; ${requestsSince('api.bybit.com', t0)} REST requests`;
  });

  await step('OKX: spot and perpetual swap as TradingView names them (BTCUSDT, BTCUSDT.P); history in pages of 300, the live candle socket, daily bars opening at 00:00 UTC', async () => {
    const rows = await findRow('BTCUSDT', '[data-symbol="OKX:BTC-USDT-SWAP"]', 'the OKX rows');
    const spot = rows.find((x) => x.id === 'OKX:BTC-USDT');
    const perp = rows.find((x) => x.id === 'OKX:BTC-USDT-SWAP');
    if (!spot || spot.ticker !== 'BTCUSDT' || spot.kind !== 'spot' || spot.exchange !== 'OKX' || !/Bitcoin\/USDT/.test(spot.text)) throw new Error(`spot row: ${js(spot)}`);
    if (perp.ticker !== 'BTCUSDT.P' || perp.kind !== 'perp' || !/BTCUSDT Perpetual Swap Contract/.test(perp.text)) throw new Error(`swap row: ${js(perp)}`);
    const t0 = Date.now();
    const c = await loadSymbol('OKX:BTC-USDT', 900, 'OKX bars');
    if (c.error) throw new Error(c.error);
    const title = await legendTitle();
    if (title.ticker !== 'BTCUSDT' || title.symbol !== 'Bitcoin/USDT' || (!vp.mobile && title.exchange !== 'OKX')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    if (btcClose && !near(c.last.close, btcClose, 2)) throw new Error(`OKX's BTC at ${c.last.close}, Binance's at ${btcClose}`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    const live = await liveUpdate('OKX:BTC-USDT', 60000, 'a live OKX candle');
    const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote('OKX:BTC-USDT'); return q && q.price > 0 && q.volumeUsd > 0 ? q : null; })()`, 15000, 'the OKX quote');
    const info = infoIs(await symbolInfo(), { Symbol: 'OKX:BTCUSDT', Name: 'Bitcoin/USDT', Type: 'Spot crypto', Exchange: 'OKX', Currency: 'USDT' });
    // OKX's own daily candle opens at Hong Kong midnight; the app asks for the UTC one.
    const d1 = await setInterval_('1D', '1d', 100);
    if (d1.error) throw new Error(`1d: ${d1.error}`);
    const gd = await grid(86400000);
    if (gd.off || gd.unordered) throw new Error(`daily bars do not open at 00:00 UTC: ${js(gd)}`);
    const m15 = await setInterval_('15', '15m', 100);
    if (m15.error) throw new Error(`15m: ${m15.error}`);
    await sleep(300);
    await shot('okx-chart');
    await grabText();
    return `${c.bars} bars, legend "${legendText(title)}", last ${c.last.close} (Binance ${btcClose}); ${live}; quote ${quote.price}; daily: ${d1.bars} bars at 00:00 UTC${info}; ${requestsSince('www.okx.com', t0)} REST requests`;
  });
}
