/**
 * Spread charts beyond the steps of ui-check.mjs, through its SCRATCH hook (one viewport is enough):
 *
 *   BASE=http://192.168.1.100:3000 VIEWPORTS=desktop-1440 SCRATCH=scripts/scenarios/spreads-live.mjs node scripts/ui-check.mjs
 *
 * (ALERTS_TEST_PORT=3013 beside another run; STEPS='<regex>' picks steps.) The legs' bars and prices are asked from
 * the exchanges by the scenario itself and worked out here by TradingView's bar rule.
 *
 *   1. "xmr/zec" in lower case, bare tickers: what it resolves to, last price against the legs', live, the search field
 *   2. Settings, Symbol, Precision on a spread (a spread has the first symbol's decimals, as on TradingView)
 *   3. bare XMRUSDT/ZECUSDT: Binance's halted pair, the chart ends in February 2024
 *   4. HYPERLIQUID:XMRUSDC.P/HYPERLIQUID:ZECUSDC.P: closed 15m bars against 3 minute candles, 1h against 15 minute ones
 *   5. (BINANCE:ETHUSDT+BINANCE:BNBUSDT)/BINANCE:BTCUSDT*100: three symbols, braces, a constant; volume = the legs' sum
 *   6. BINANCE:ETHUSDT^2^0.5 is ETHUSDT^(2^0.5), and (BINANCE:ETHUSDT^2)^0.5 is the same chart (TradingView's brace rule)
 *   7. BYBIT:BTCUSDT.P/OKX:BTCUSDT.P: a Bybit and an OKX leg against their 3 minute candles
 *   8. a spread in a two-chart grid with symbol sync, kept across a reload
 *
 * It loads four Hyperliquid pages (about 54 weight each) and waits for room in that budget before the later ones.
 */
export default async function scenario({ cdp, sel, js, sleep, shot, step, setGrid, setSync, pair, reload }) {
  const typeSearch = (text) => cdp.eval(`__t.type('${sel('symbol-search-input')}', ${js(text)})`);
  const searchValue = () => cdp.eval(`document.querySelector('${sel('symbol-search-input')}').value`);
  const openSearch = async () => {
    if (!(await cdp.eval(`__t.count('${sel('symbol-search')}')`))) await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && (__t.count('${sel('search-row')}') > 0 || __t.count('${sel('search-empty')}') > 0)`, 45000, 'the symbol search with its lists');
  };
  const waitChart = async (test, label, timeout = 90000) => {
    const expr = `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); const err = document.querySelector('${sel('chart-error')}'); if (err) return { error: err.innerText }; return c && el.getAttribute('data-loading') === 'false' && (${test}) ? c : null; })()`;
    const until = Date.now() + timeout;
    for (;;) {
      const c = await cdp.waitFor(expr, Math.max(1000, until - Date.now()), label);
      if (!c.error) return c;
      await sleep(700);
      const again = await cdp.eval(expr);
      if (again) return again;
    }
  };
  /** Types a text in the symbol search and sends it with Enter; returns the chart once it shows another symbol. */
  const send = async (text, test = 'c.bars >= 100', expect = null) => {
    const before = (await cdp.eval(`__t.chart('chart-1')`)).symbol;
    await openSearch();
    await typeSearch(text);
    await sleep(500);
    await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
    await cdp.key('Enter', 'Enter', 13);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 5000, 'the dialog to close after Enter');
    const c = await waitChart(`${expect ? `c.symbol === ${js(expect)}` : `c.symbol !== ${js(before)}`} && (${test})`, `the chart of "${text}"`);
    if (c.error) throw new Error(`"${text}": ${c.error}`);
    return c;
  };
  const legend = async () => {
    const t = await cdp.eval(`(() => { const el = document.querySelector('${sel('legend-symbol')}'); const part = (id) => { const p = el.querySelector('[data-testid="' + id + '"]'); return p ? p.innerText.trim() : null; }; return { ticker: el.getAttribute('data-ticker'), symbol: part('legend-title-symbol'), interval: part('legend-title-interval'), exchange: part('legend-title-exchange') }; })()`);
    const ohlc = ((await cdp.eval(`__t.text('${sel('legend-ohlc')}')`)) || '').replace(/\s+/g, ' ').trim();
    return { ...t, ohlc, text: [t.symbol, t.interval, t.exchange].filter(Boolean).join(' · ') };
  };
  const prefilled = async () => {
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 5000, 'the symbol search');
    const v = await searchValue();
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the symbol search to close');
    return v;
  };
  const liveUpdate = async (id, timeout) => {
    const before = await cdp.eval(`__t.chart('chart-1')`);
    const started = Date.now();
    const after = await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === ${js(id)} && c.liveUpdates > ${before.liveUpdates} ? c : null; })()`, timeout, `a live update of ${id}`);
    return `${after.liveUpdates} live update(s) after ${((Date.now() - started) / 1000).toFixed(1)} s, close ${before.last.close} -> ${after.last.close}`;
  };
  /** The interval typed on the keyboard, as in TradingView ("15" + Enter, "1h" + Enter). */
  const setInterval_ = async (typed, value) => {
    if ((await cdp.eval(`__t.chart('chart-1')`)).interval !== value) {
      await cdp.key(typed[0]);
      await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
      await cdp.eval(`__t.type('${sel('interval-input')}', ${js(typed)})`);
      await cdp.key('Enter', 'Enter', 13);
    }
    const c = await waitChart(`c.interval === ${js(value)} && c.bars >= 100`, `${value} bars`);
    if (c.error) throw new Error(`${value}: ${c.error}`);
    return c;
  };
  const closedBars = (n) => cdp.eval(`window.__openview.barsOf('chart-1').slice(-${n + 1}, -1).map((b) => ({ timestamp: b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }))`);
  const grid = (ms) => cdp.eval(`(() => { const bars = window.__openview.barsOf('chart-1'); return { n: bars.length, off: bars.filter((b) => b.timestamp % ${ms} !== 0).length, unordered: bars.filter((b, i) => i > 0 && b.timestamp <= bars[i - 1].timestamp).length }; })()`);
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
    if (!res.ok) throw new Error(`Binance answered ${res.status} to the check's own request`);
    return (await res.json()).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  };
  const hlCandles = async (coin, interval, startTime, endTime) => {
    const res = await ownFetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime } }) });
    if (!res.ok) throw new Error(`Hyperliquid answered ${res.status} to the check's own request`);
    return (await res.json()).map((k) => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
  };
  const hlMids = async () => (await ownFetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'allMids' }) })).json();
  const binancePrice = async (symbol) => +(await (await ownFetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`)).json()).price;
  /**
   * TradingView's rule for one bar of any formula: the formula on the opens, the highs, the lows and the closes;
   * the largest of the four is the high, the smallest the low. `legs` maps a name to that leg's base bar.
   */
  const ruleBar = (f, legs) => {
    const v = ['o', 'h', 'l', 'c'].map((k) => f(Object.fromEntries(Object.entries(legs).map(([name, bar]) => [name, bar[k]]))));
    return { o: v[0], h: Math.max(...v), l: Math.min(...v), c: v[3] };
  };
  /** The spread bar of `span` ms at `t` from the legs' base bars (every leg must have every base bar: else null). */
  const expectBar = (f, lists, t, span, perBar) => {
    const names = Object.keys(lists);
    const maps = names.map((n) => new Map(lists[n].filter((k) => k.t >= t && k.t < t + span).map((k) => [k.t, k])));
    const times = [...maps[0].keys()].filter((time) => maps.every((m) => m.has(time))).sort((a, b) => a - b);
    if (times.length !== perBar || maps.some((m) => m.size !== perBar)) return null;
    const made = times.map((time) => ruleBar(f, Object.fromEntries(names.map((n, i) => [n, maps[i].get(time)]))));
    const volume = maps.reduce((sum, m) => sum + [...m.values()].reduce((s, k) => s + k.v, 0), 0);
    return { o: made[0].o, h: Math.max(...made.map((m) => m.h)), l: Math.min(...made.map((m) => m.l)), c: made[made.length - 1].c, volume };
  };
  const sameBar = (bar, want) => ['open', 'high', 'low', 'close'].every((k) => Math.abs(bar[k] - want[k[0]]) <= 1e-9 * Math.abs(want[k[0]]));
  const iso = (t) => new Date(t).toISOString().slice(0, 16);
  const hlRoom = (below) => cdp.waitFor(`window.__openview.net().hyperliquid.used <= ${below}`, 75000, "room in Hyperliquid's request budget");

  let xmrZec = null;
  await step('live: "xmr/zec" in lower case with bare tickers opens a spread; its last price is the legs\' ratio; live; the search opens on the whole expression', async () => {
    const c = await send('xmr/zec');
    if (!String(c.symbol).startsWith('=')) throw new Error(`"xmr/zec" opened ${c.symbol}`);
    xmrZec = c.symbol;
    const lg = await legend();
    const full = await prefilled();
    const live = await liveUpdate(c.symbol, 90000);
    // The legs' own prices, asked by the check: Hyperliquid's mids and Binance's last prices.
    const legs = c.symbol.slice(1).split('/');
    const mids = legs.some((l) => l.startsWith('HL:')) ? await hlMids() : {};
    const price = async (leg) => (leg.startsWith('HL:') ? +mids[leg.slice(3)] : /^[A-Z0-9]+$/.test(leg) ? binancePrice(leg) : NaN);
    const [a, b] = [await price(legs[0]), await price(legs[1])];
    const last = (await cdp.eval(`__t.chart('chart-1')`)).last.close;
    const off = Math.abs(last - a / b) / (a / b);
    if (!(off < 0.01)) throw new Error(`the chart's last close ${last} is not ${legs[0]} ${a} / ${legs[1]} ${b} = ${a / b}`);
    await shot('live-xmr-zec');
    return `${c.symbol} (search field "${full}"), ${c.bars} bars of ${c.interval}, legend "${lg.text}" | "${lg.ohlc}"; last close ${last}, the legs' prices ${a} / ${b} = ${(a / b).toFixed(6)} (off ${(off * 100).toFixed(3)} %); ${live}`;
  });

  await step('live: Settings, Symbol, Precision raises the decimals of a spread in the legend; Default gives the first symbol\'s back', async () => {
    if (!xmrZec) throw new Error('no spread on the chart');
    const choose = async (label) => {
      await cdp.eval(`__t.click('${sel('open-settings')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');
      await cdp.eval(`__t.click('${sel('chart-settings-tab-symbol')}')`);
      await sleep(250);
      await cdp.eval(`document.querySelector('${sel('cs-precision')}').scrollIntoView({ block: 'center' })`);
      await cdp.eval(`__t.click('${sel('cs-precision')}')`);
      await cdp.waitFor(`__t.count('${sel('cs-precision-menu')}') === 1`, 3000, 'the precision options');
      const ok = await cdp.eval(`(() => { const o = Array.from(document.querySelectorAll('${sel('cs-precision-menu')} ${sel('select-option')}')).find((x) => x.innerText.trim() === ${js(label)}); if (!o) return false; o.click(); return true; })()`);
      if (!ok) throw new Error(`Precision has no option "${label}"`);
      await sleep(250);
      await cdp.eval(`__t.click('${sel('chart-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the dialog to close');
      await sleep(400);
      return (await legend()).ohlc;
    };
    const decimals = (ohlc) => {
      const m = /C-?[\d,]+(?:\.(\d+))?/.exec(ohlc);
      return m ? (m[1] || '').length : -1;
    };
    const before = (await legend()).ohlc;
    const fine = await choose('1/100000');
    if (decimals(fine) !== 5) throw new Error(`with Precision 1/100000 the legend reads "${fine}"`);
    await shot('live-xmr-zec-precision');
    const back = await choose('Default');
    if (decimals(back) !== decimals(before)) throw new Error(`back on Default the legend reads "${back}" (before: "${before}")`);
    return `default "${before}"; 1/100000 "${fine}"; Default again "${back}"`;
  });

  await step('live: bare XMRUSDT/ZECUSDT goes to the one listing of that name among OpenView\'s sources, Binance\'s pair halted in February 2024 (TradingView\'s default exchange for it is KuCoin, which OpenView does not have): the chart ends there', async () => {
    const c = await send('XMRUSDT/ZECUSDT');
    const full = await prefilled();
    const last = (await cdp.eval(`window.__openview.barsOf('chart-1').slice(-1)[0]`)).timestamp;
    if (c.symbol !== '=XMRUSDT/ZECUSDT' || full !== 'BINANCE:XMRUSDT/BINANCE:ZECUSDT') throw new Error(`opened ${c.symbol} ("${full}")`);
    if (iso(last).slice(0, 10) !== '2024-02-20') throw new Error(`${c.symbol} ends at ${iso(last)}`);
    return `${c.symbol} (search field "${full}"), ${c.bars} bars of ${c.interval}, last bar ${iso(last)}`;
  });

  await step('live: HYPERLIQUID:XMRUSDC.P/HYPERLIQUID:ZECUSDC.P, both legs on Hyperliquid: closed 15m bars are the legs\' 3 minute candles by the rule; live; 1h from 15 minute candles', async () => {
    await hlRoom(150);
    const c = await send('HYPERLIQUID:XMRUSDC.P/HYPERLIQUID:ZECUSDC.P', 'c.bars >= 100', '=HL:XMR/HL:ZEC');
    const lg = await legend();
    if (lg.exchange !== 'Hyperliquid') throw new Error(`legend reads "${lg.text}"`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    const f = (v) => v.x / v.z;
    const bars = await closedBars(3);
    const from = bars[0].timestamp;
    const [x, z] = [await hlCandles('XMR', '3m', from, from + 45 * 60000 - 1), await hlCandles('ZEC', '3m', from, from + 45 * 60000 - 1)];
    let checked = 0;
    const volumes = [];
    for (const b of bars) {
      const want = expectBar(f, { x, z }, b.timestamp, 15 * 60000, 5);
      // A 3 minute stretch without a trade has no candle on Hyperliquid (the last close stands in): left out here.
      if (!want) continue;
      if (!sameBar(b, want)) throw new Error(`bar ${iso(b.timestamp)}: chart ${js([b.open, b.high, b.low, b.close])}, the legs' 3 minute candles give ${js(want)}`);
      volumes.push(Math.abs(b.volume - want.volume) <= 1e-6 * Math.max(1, want.volume) ? 'equal' : `${b.volume} against ${want.volume}`);
      checked++;
    }
    if (!checked) throw new Error(`none of the last three bars has all five 3 minute candles on both legs (${x.length} and ${z.length} candles)`);
    const live = await liveUpdate(c.symbol, 90000);
    await shot('live-hl-xmr-zec');
    // 1 hour: from 15 minute candles (four to the hour).
    await hlRoom(150);
    const h1 = await setInterval_('1h', '1h');
    const gh = await grid(3600000);
    if (gh.off || gh.unordered) throw new Error(`1h bars off the grid: ${js(gh)}`);
    const hb = await closedBars(2);
    const hfrom = hb[0].timestamp;
    const [x15, z15] = [await hlCandles('XMR', '15m', hfrom, hfrom + 2 * 3600000 - 1), await hlCandles('ZEC', '15m', hfrom, hfrom + 2 * 3600000 - 1)];
    let hours = 0;
    for (const b of hb) {
      const want = expectBar(f, { x: x15, z: z15 }, b.timestamp, 3600000, 4);
      if (!want) continue;
      if (!sameBar(b, want)) throw new Error(`1h bar ${iso(b.timestamp)}: chart ${js([b.open, b.high, b.low, b.close])}, the legs' 15 minute candles give ${js(want)}`);
      hours++;
    }
    if (!hours) throw new Error('none of the last two 1h bars has all four 15 minute candles on both legs');
    return `${c.symbol}: ${c.bars} bars of 15m, legend "${lg.text}", ${checked} closed 15m bar(s) = the legs' 3m candles by the rule (XMR/ZEC ${bars[2].close.toFixed(5)}; volume against the legs' sum: ${volumes.join(', ')}); ${live}; 1h: ${h1.bars} bars, ${hours} closed bar(s) = the legs' 15m candles`;
  });

  await step('live: (BINANCE:ETHUSDT+BINANCE:BNBUSDT)/BINANCE:BTCUSDT*100, three symbols with braces and a constant: closed bars are the formula on the legs\' base bars by the rule (1 minute bars on 15m, 5 minute bars on 1h)', async () => {
    const c = await send('(binance:ethusdt + binance:bnbusdt) / binance:btcusdt * 100');
    if (c.symbol !== '=(ETHUSDT+BNBUSDT)/BTCUSDT*100') throw new Error(`opened ${c.symbol}`);
    const waited = await waitChart(`c.interval === '15m' || c.interval === '1h'`, 'the chart');
    const span = waited.interval === '1h' ? 3600000 : 15 * 60000;
    const base = waited.interval === '1h' ? '5m' : '1m';
    const per = waited.interval === '1h' ? 12 : 15;
    const baseMs = span / per;
    const lg = await legend();
    const full = await prefilled();
    if (full !== '(BINANCE:ETHUSDT+BINANCE:BNBUSDT)/BINANCE:BTCUSDT*100') throw new Error(`the search field reads "${full}"`);
    const f = (v) => ((v.e + v.n) / v.b) * 100;
    const bars = await closedBars(3);
    const from = bars[0].timestamp;
    const n = (3 * span) / baseMs;
    const [e, nb, b] = [await klines('ETHUSDT', base, from, n), await klines('BNBUSDT', base, from, n), await klines('BTCUSDT', base, from, n)];
    for (const bar of bars) {
      const want = expectBar(f, { e, n: nb, b }, bar.timestamp, span, per);
      if (!want) throw new Error(`a leg misses a ${base} bar inside ${iso(bar.timestamp)}`);
      if (!sameBar(bar, want)) throw new Error(`bar ${iso(bar.timestamp)}: chart ${js([bar.open, bar.high, bar.low, bar.close])}, the legs' ${base} bars give ${js(want)}`);
      if (Math.abs(bar.volume - want.volume) > 1e-6 * Math.max(1, want.volume)) throw new Error(`volume of ${iso(bar.timestamp)}: ${bar.volume}, the legs' add up to ${want.volume}`);
    }
    const live = await liveUpdate(c.symbol, 60000);
    return `${c.symbol} (search field "${full}"), ${waited.bars} bars of ${waited.interval}, legend "${lg.text}" | "${lg.ohlc}"; 3 closed bars = the formula on the legs' ${base} bars by the rule (close ${bars[2].close.toFixed(6)}), volume = the three legs' sum; ${live}`;
  });

  await step('live: BINANCE:ETHUSDT^2^0.5 is ETHUSDT^(2^0.5), as on TradingView\'s server; (BINANCE:ETHUSDT^2)^0.5 is the same chart', async () => {
    const c = await send('BINANCE:ETHUSDT^2^0.5');
    if (c.symbol !== '=ETHUSDT^2^0.5') throw new Error(`opened ${c.symbol}`);
    const waited = await waitChart(`c.bars >= 100`, 'the chart');
    const [bar] = await closedBars(1);
    const [k] = await klines('ETHUSDT', waited.interval === '1h' ? '1h' : '15m', bar.timestamp, 1);
    const want = Math.pow(k.c, Math.pow(2, 0.5));
    if (k.t !== bar.timestamp || Math.abs(bar.close - want) > 1e-9 * want) throw new Error(`close ${bar.close} of ${iso(bar.timestamp)}: ETHUSDT closed at ${k.c}, ^(2^0.5) is ${want}, (^2)^0.5 would be ${k.c}`);
    // The same text with TradingView's needless braces is the same chart (its server names it ETHUSDT^2^0.5).
    await openSearch();
    await typeSearch('(BINANCE:ETHUSDT^2)^0.5');
    await sleep(400);
    await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
    await cdp.key('Enter', 'Enter', 13);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 5000, 'the dialog to close');
    await sleep(800);
    const same = await cdp.eval(`__t.chart('chart-1').symbol`);
    if (same !== '=ETHUSDT^2^0.5') throw new Error(`"(BINANCE:ETHUSDT^2)^0.5" opened ${same}`);
    return `${c.symbol}: close ${bar.close.toFixed(4)} at ${iso(bar.timestamp)} = ${k.c}^(2^0.5) (ETHUSDT's own close; (E^2)^0.5 would be ${k.c}); "(BINANCE:ETHUSDT^2)^0.5" is the same id`;
  });

  await step('live: BYBIT:BTCUSDT.P/OKX:BTCUSDT.P, the same perpetual on two more sources: closed 15m bars are the legs\' 3 minute candles by the rule; live', async () => {
    const c = await send('bybit:btcusdt.p/okx:btcusdt.p');
    const waited = await setInterval_('15', '15m');
    const full = await prefilled();
    if (!/^=BYBIT:.+\/'?OKX:/.test(c.symbol) || full !== 'BYBIT:BTCUSDT.P/OKX:BTCUSDT.P') throw new Error(`opened ${c.symbol} ("${full}")`);
    const lg = await legend();
    const bars = await closedBars(3);
    const from = bars[0].timestamp;
    const to = from + 45 * 60000;
    const by = await (await ownFetch(`https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=3&start=${from}&end=${to - 1}&limit=30`)).json();
    const ok = await (await ownFetch(`https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=3m&after=${to}&before=${from - 1}&limit=30`)).json();
    if (!by.result || !Array.isArray(by.result.list) || !Array.isArray(ok.data)) throw new Error(`the check's own requests: Bybit ${js(by).slice(0, 120)}, OKX ${js(ok).slice(0, 120)}`);
    const x = by.result.list.map((k) => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    const z = ok.data.map((k) => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    const f = (v) => v.x / v.z;
    let checked = 0;
    for (const b of bars) {
      const want = expectBar(f, { x, z }, b.timestamp, 15 * 60000, 5);
      if (!want) continue;
      if (!sameBar(b, want)) throw new Error(`bar ${iso(b.timestamp)}: chart ${js([b.open, b.high, b.low, b.close])}, the legs' 3 minute candles give ${js(want)}`);
      checked++;
    }
    if (!checked) throw new Error(`none of the last three bars has all five 3 minute candles on both legs (${x.length} from Bybit, ${z.length} from OKX)`);
    const last = (await cdp.eval(`__t.chart('chart-1')`)).last.close;
    if (!(Math.abs(last - 1) < 0.01)) throw new Error(`the same perpetual on two exchanges should be near 1, the chart reads ${last}`);
    const live = await liveUpdate(c.symbol, 60000);
    return `${c.symbol} (search field "${full}"), ${waited.bars} bars of 15m, legend "${lg.text}", ${checked} closed bar(s) = the legs' 3m candles by the rule (close ${bars[2].close.toFixed(6)}); ${live}`;
  });

  await step('live: a spread in a two-chart grid with symbol sync on: the other chart follows to the spread, and both keep it across a reload', async () => {
    const id = '=ZECUSDT/BTCUSDT';
    await setGrid('1x2', 2);
    await setSync('symbol', true);
    await send('BINANCE:ZECUSDT/BINANCE:BTCUSDT', 'c.bars >= 100', id);
    const both = await pair(`a.symbol === ${js(id)} && b.symbol === ${js(id)}`, 'both charts on the spread');
    await reload();
    const kept = await pair(`a.symbol === ${js(id)} && b.symbol === ${js(id)}`, 'both charts on the spread after the reload');
    await setSync('symbol', false);
    await setGrid('1x1', 1);
    return `chart-1 and chart-2: ${both}; after a reload: ${kept}`;
  });
}