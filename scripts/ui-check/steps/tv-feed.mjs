import { js, sel, sleep } from '../config.mjs';

/** TradingView's feed through the box's one connection (run only when its code changed, see TV_CHECK). */
export async function tvFeedSteps(ctx) {
  const {
    step, tvFeed, findRow, searchRows, shot, loadSymbol, setInterval_, legendTitle, legendText, grid, sameAsService,
    cdp, near, tvLegend, infoIs, symbolInfo, tvDirect, grabText, tvBars, backToBtc, openSpreadSearch, typeSearch,
    waitChart, closedBars, leaveSpread, ownFetch, MARKETS_URL, W, D, ALT, vp,
  } = ctx;
  let tvRan = false;

  await step("TradingView's feed: its symbols lead the symbol search for SPX, VIX, DXY and US10Y (the xyz perp and the memecoin follow); a coin's search is led by TradingView's computed price of it (CRYPTO:BTCUSD for BTC), the exchanges' pairs follow; US10Y loads through the box service on 1h bars, named, with three decimals, the market's state, its session in Symbol info, and follows the service's live bars; the page itself asks TradingView nothing", async () => {
    const before = await tvFeed();
    if (!before.enabled) throw new Error("the box service's TradingView feed is switched off");
    const lead = [];
    for (const [q, first] of [['SPX', 'SP:SPX'], ['VIX', null], ['DXY', 'TVC:DXY'], ['US10Y', 'TVC:US10Y']]) {
      const rows = await findRow(q, '[data-source="tv"]', `TradingView's rows for "${q}"`);
      if (rows[0].source !== 'tv' || rows[0].ticker !== q || (first && rows[0].id !== first)) throw new Error(`"${q}" should list TradingView's symbol first: ${js(rows.slice(0, 6).map((r) => r.id))}`);
      if (q === 'SPX') {
        const at = (id) => rows.findIndex((r) => r.id === id) + 1;
        const perp = at('HL:xyz:SP500');
        const meme = at('HL:SPX');
        if (!perp || perp > 6 || !meme || meme > 6) throw new Error(`"SPX": the xyz perp (row ${perp}) and the SPX6900 memecoin (row ${meme}) should follow TradingView's rows within the first six: ${js(rows.slice(0, 8).map((r) => r.id))}`);
        if (rows[0].tag.toLowerCase() !== 'index' || !/S&P 500/.test(rows[0].text)) throw new Error(`the SP:SPX row: ${js(rows[0])}`);
        lead.push(`SPX: ${rows.slice(0, Math.min(perp, meme) - 1).map((r) => r.id).join(', ')}, then xyz:SP500 (row ${perp}) and HL:SPX (row ${meme})`);
      } else lead.push(`${q}: ${rows[0].id}`);
    }
    // A coin: TradingView's own computed price of it (CRYPTO:BTCUSD, the chart back to 2009) leads the search and the
    // exchanges' pairs follow right after it; TradingView's other rows (funds, futures)
    // come after those. The app lets it lead when it is TradingView's first hit: for BTC it is and has to be, for ETH
    // the exchanges' pairs lead when it is not.
    const coinRows = async (coin, pair, mustLead) => {
      await findRow(coin, `[data-symbol="${pair}"]`, `the ${pair} row`);
      await sleep(1800);
      const rows = (await searchRows()).filter(Boolean);
      const computed = `CRYPTO:${coin}USD`;
      const first = rows.slice(0, 6).map((r) => r.id);
      const leads = rows[0].id === computed;
      if (mustLead && !leads) throw new Error(`"${coin}" should list TradingView's computed price ${computed} first, then the exchanges' pairs: ${js(first)}`);
      if (!leads && rows[0].source === 'tv') throw new Error(`"${coin}": the first row is TradingView's and not its computed price ${computed}: ${js(first)}`);
      const next = rows.slice(leads ? 1 : 0, leads ? 6 : 5);
      if (next.some((r) => r.source === 'tv') || !next.some((r) => r.id === pair)) throw new Error(`"${coin}": the exchanges' pairs (${pair} among them) should ${leads ? `follow ${computed}` : 'lead'}: ${js(first)}`);
      lead.push(`${coin}: ${leads ? `${computed}, then the exchanges' pairs` : "the exchanges' pairs"}`);
      return rows;
    };
    const btcRows = await coinRows('BTC', 'BTCUSDT', true);
    await coinRows('ETH', 'ETHUSDT', false);
    // TradingView's own crypto symbols are listed (CRYPTOCAP's indexes: market caps and dominance; CRYPTO's synthetic prices); a coin's pair on an exchange stays with the exchanges' own feeds.
    const tvPairs = btcRows.filter((r) => r.source === 'tv' && /crypto/i.test(r.tag) && r.exchange !== 'CRYPTOCAP' && r.exchange !== 'CRYPTO');
    if (tvPairs.length) throw new Error(`a crypto pair of TradingView's is listed: ${js(tvPairs.slice(0, 4))}`);
    const rows = await findRow('US10Y', '[data-symbol="TVC:US10Y"]', 'the TVC:US10Y row');
    const row = rows.find((r) => r.id === 'TVC:US10Y');
    if (row.kind !== 'bond' || !/^bond/i.test(row.tag) || !/United States 10 Year Government Bonds Yield/.test(row.text)) throw new Error(`the US10Y row: ${js(row)}`);
    await shot('search-tv');
    const c0 = await loadSymbol('TVC:US10Y', 300, 'US10Y bars from the box service');
    if (c0.error) throw new Error(c0.error);
    tvRan = true;
    const c = await setInterval_('1h', '1h', 300);
    if (c.error) throw new Error(`1h: ${c.error}`);
    const title = await legendTitle();
    if (title.ticker !== 'US10Y' || title.symbol !== 'United States 10 Year Government Bonds Yield' || (!vp.mobile && title.exchange !== 'TVC')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    const g = await grid(3600000);
    if (g.off || g.unordered) throw new Error(`bars off the hour grid: ${js(g)}`);
    const same = await sameAsService('TVC:US10Y', '1h');
    if (same.rest.source !== 'tradingview') throw new Error(`the bars came from ${same.rest.source}, not from TradingView's feed`);
    const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote('TVC:US10Y'); return q && isFinite(q.price) && q.session ? q : null; })()`, 20000, "the US10Y quote with the market's state");
    if (quote.precision !== 3) throw new Error(`a yield prints with three decimals (pricescale 1000), the quote says ${quote.precision}`);
    if (!near(quote.price, c.last.close, 1)) throw new Error(`quote ${quote.price} is not the chart's ${c.last.close}`);
    const lg = await tvLegend();
    if (!['market', 'out_of_session', 'pre_market', 'post_market', 'night', 'holiday'].includes(lg.status) || lg.status !== quote.session) throw new Error(`the legend's market status reads ${lg.status}, the quote ${quote.session}`);
    if (lg.mode) throw new Error(`TVC:US10Y is real-time, the legend shows a "${lg.mode}" badge`);
    const info = infoIs(await symbolInfo(), { Symbol: 'TVC:US10Y', Name: 'United States 10 Year Government Bonds Yield', Type: 'Bond', Exchange: 'TVC', 'Listed exchange': 'TVC', tz: 'Exchange timezone: New York' });
    // Live: whenever the service's forming bar moves, the chart must have moved with it.
    const chartBefore = await cdp.eval(`__t.chart('chart-1')`);
    const restBefore = same.rest.bars.at(-1);
    let live = 'no tick of the 10 year yield within 45 s';
    const until = Date.now() + 45000;
    while (Date.now() < until) {
      await sleep(3000);
      const now = (await tvBars('TVC:US10Y', '1h', 2)).bars.at(-1);
      if (now[0] === restBefore[0] && now[4] === restBefore[4] && now[2] === restBefore[2] && now[3] === restBefore[3]) continue;
      const chart = await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c.liveUpdates > ${chartBefore.liveUpdates} ? c : null; })()`, 8000, "the chart to follow the service's live bar");
      live = `${chart.liveUpdates - chartBefore.liveUpdates} live update(s), close ${chartBefore.last.close} -> ${chart.last.close} (service ${now[4]})`;
      break;
    }
    const direct = await tvDirect();
    if (direct) throw new Error(`the page sent ${direct} request(s) to TradingView's data hosts itself`);
    const after = await tvFeed();
    if (!after.connected || after.connects - before.connects > 1) throw new Error(`the service's TradingView connection: connected ${after.connected}, ${after.connects - before.connects} new connects during the step`);
    await sleep(300);
    await shot('tv-us10y');
    await grabText();
    return `${lead.join('; ')}; ${c.bars} 1h bars, legend "${legendText(title)}", last ${c.last.close}, ${same.closed} closed bars equal the service's, market ${lg.status}${info}; ${live}; service: connection #${after.connects}, ${after.openSeries} series open, ${after.seriesOpened} opened since its start`;
  });

  await step("TradingView's feed: a delayed symbol carries TradingView's D badge with its minutes (CBOE:VIX, 15), an index and a stock sit on their trading days on 1D (SP:SPX, NASDAQ:AAPL: Apple Inc. listed on NASDAQ, 09:30 to 16:00 New York), economic data comes in days only (ECONOMICS:USINTR)", async () => {
    if (!tvRan) throw new Error('the US10Y step did not get as far as a chart');
    let rows = await findRow('VIX', '[data-symbol="CBOE:VIX"]', 'the CBOE:VIX row');
    const vixC = await loadSymbol('CBOE:VIX', 200, 'CBOE:VIX bars');
    if (vixC.error) throw new Error(vixC.error);
    const vix = await cdp.waitFor(`(() => { const m = document.querySelector('${sel('legend-data-mode')}'); return m && Number(m.getAttribute('data-delay')) > 0 ? { text: m.textContent.trim(), delay: Number(m.getAttribute('data-delay')), tip: m.getAttribute('data-tip') } : null; })()`, 20000, 'the delayed badge of CBOE:VIX');
    if (vix.text !== 'D' || vix.delay !== 900 || !/CBOE:VIX data is delayed by 15 minutes/.test(vix.tip)) throw new Error(`the delayed badge: ${js(vix)}`);
    await shot('tv-vix-delayed');
    rows = await findRow('SPX', '[data-symbol="SP:SPX"]', 'the SP:SPX row');
    const spx0 = await loadSymbol('SP:SPX', 200, 'SP:SPX bars');
    if (spx0.error) throw new Error(spx0.error);
    const spx = await setInterval_('1D', '1d', 300);
    if (spx.error) throw new Error(`SPX 1D: ${spx.error}`);
    const gd = await grid(86400000);
    if (gd.off || gd.unordered) throw new Error(`SPX daily bars off midnight UTC: ${js(gd)}`);
    const weekend = await cdp.eval(`window.__openview.barsOf('chart-1').filter((b) => { const d = new Date(b.timestamp).getUTCDay(); return d === 0 || d === 6; }).length`);
    if (weekend) throw new Error(`${weekend} daily bars of the S&P 500 sit on a Saturday or Sunday`);
    await sameAsService('SP:SPX', '1d');
    const spxLg = await tvLegend();
    if (spxLg.delay !== 600) throw new Error(`SP:SPX is delayed by 10 minutes on TradingView's feed, the badge says ${spxLg.delay} s`);
    rows = await findRow('AAPL', '[data-symbol="NASDAQ:AAPL"]', 'the NASDAQ:AAPL row');
    if (rows[0].id !== 'NASDAQ:AAPL' || rows[0].tag.toLowerCase() !== 'stock') throw new Error(`"AAPL" should list NASDAQ:AAPL first: ${js(rows.slice(0, 4).map((r) => [r.id, r.tag]))}`);
    const aapl = await loadSymbol('NASDAQ:AAPL', 300, 'NASDAQ:AAPL bars');
    if (aapl.error) throw new Error(aapl.error);
    const title = await legendTitle();
    if (title.ticker !== 'AAPL' || title.symbol !== 'Apple Inc.') throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    const volume = await cdp.eval(`window.__openview.barsOf('chart-1').slice(-20).filter((b) => b.volume > 0).length`);
    if (volume < 15) throw new Error(`a stock's daily bars carry volume: ${volume} of the last 20 do`);
    const info = infoIs(await symbolInfo(), { Symbol: 'NASDAQ:AAPL', Name: 'Apple Inc.', Type: 'Common stock', 'Listed exchange': 'NASDAQ', Currency: 'USD', tz: 'Exchange timezone: New York' });
    rows = await findRow('USINTR', '[data-symbol="ECONOMICS:USINTR"]', 'the ECONOMICS:USINTR row');
    const econ = rows.find((r) => r.id === 'ECONOMICS:USINTR');
    if (econ.kind !== 'economy' || econ.tag.toLowerCase() !== 'economy' || !/United States Interest Rate/.test(econ.text)) throw new Error(`the USINTR row: ${js(econ)}`);
    const rate = await loadSymbol('ECONOMICS:USINTR', 100, 'ECONOMICS:USINTR bars');
    if (rate.error) throw new Error(rate.error);
    if (rate.interval !== '1d') throw new Error(`an economic series opens on days, the chart is on ${rate.interval}`);
    const flat = await cdp.eval(`window.__openview.barsOf('chart-1').filter((b) => b.open !== b.close || b.high !== b.close || b.low !== b.close).length`);
    if (flat) throw new Error(`${flat} bars of an economic series are no single value`);
    const offered = await cdp.eval(`['1h', '15m', '1d', '1w', '1M'].filter((iv) => window.__openview.intervalSupported('ECONOMICS:USINTR', iv))`);
    if (js(offered) !== js(['1d', '1w', '1M'])) throw new Error(`an economic series has days, weeks and months only; offered: ${js(offered)}`);
    await sleep(300);
    await shot('tv-usintr');
    await grabText();
    // Back to where the next steps start: BTCUSDT on 15 minutes.
    await backToBtc();
    const m15 = await setInterval_('15', '15m', 100);
    if (m15.error) throw new Error(`15m: ${m15.error}`);
    return `CBOE:VIX "${vix.text}" ${vix.delay / 60} min ("${vix.tip.slice(0, 60)}…"); SP:SPX ${spx.bars} daily bars on trading days, delayed ${spxLg.delay / 60} min, last ${spx.last.close}; AAPL "${legendText(title)}" last ${aapl.last.close}${info}; USINTR ${rate.bars} bars on ${rate.interval}, last ${rate.last.close} %`;
  });

  if (vp.name === 'desktop-1440') {
    await step("TradingView's feed: a spread of two of its symbols (TVC:US10Y-TVC:US02Y, the 2s10s curve) is the legs' difference bar by bar on 1h", async () => {
      if (!tvRan) throw new Error('the US10Y step did not get as far as a chart');
      const h1 = await setInterval_('1h', '1h', 100);
      if (h1.error) throw new Error(`1h: ${h1.error}`);
      await openSpreadSearch();
      await typeSearch('TVC:US10Y-TVC:US02Y');
      await sleep(400);
      await cdp.key('Enter', 'Enter', 13);
      const c = await waitChart(`c.symbol === '=TVC:US10Y-TVC:US02Y' && c.bars >= 200`, 'the 2s10s spread');
      if (c.error) throw new Error(c.error);
      const [a, b] = await Promise.all([tvBars('TVC:US10Y', '1h', 30), tvBars('TVC:US02Y', '1h', 30)]);
      const legB = new Map(b.bars.map((k) => [k[0], k]));
      const mine = await closedBars(12);
      let compared = 0;
      for (const bar of mine) {
        const x = a.bars.find((k) => k[0] === bar.timestamp);
        const y = legB.get(bar.timestamp);
        if (!x || !y) continue;
        const f = [x[1] - y[1], x[2] - y[2], x[3] - y[3], x[4] - y[4]];
        const want = { o: f[0], h: Math.max(...f), l: Math.min(...f), c: f[3] };
        if (['open', 'high', 'low', 'close'].some((k) => Math.abs(bar[k] - want[k[0]]) > 1e-9)) throw new Error(`the spread bar at ${new Date(bar.timestamp).toISOString()} is ${js(bar)}, the legs give ${js(want)}`);
        compared++;
      }
      if (compared < 6) throw new Error(`only ${compared} of the last 12 closed spread bars have both legs' bars at the service`);
      const title = await legendTitle();
      await sleep(300);
      await shot('tv-spread');
      await leaveSpread();
      const m15 = await setInterval_('15', '15m', 100);
      if (m15.error) throw new Error(`15m: ${m15.error}`);
      return `${c.bars} bars, legend "${legendText(title)}", last ${c.last.close.toFixed(3)} (10Y ${a.bars.at(-1)[4]} - 2Y ${b.bars.at(-1)[4]}); ${compared} closed bars equal the legs' difference`;
    });
  }

  if (vp.name === 'desktop-1440') {
    await step("TradingView's feed: the session button of the bottom bar (RTH / ETH, TradingView's names) is there for a stock on intraday bars and not on days; Extended loads NASDAQ:AAPL's pre- and post-market bars from 04:00 to 20:00 New York time, equal to the service's, and Regular takes them away again", async () => {
      if (!tvRan) throw new Error('the US10Y step did not get as far as a chart');
      await findRow('AAPL', '[data-symbol="NASDAQ:AAPL"]', 'the NASDAQ:AAPL row');
      const c0 = await loadSymbol('NASDAQ:AAPL', 200, 'NASDAQ:AAPL bars');
      if (c0.error) throw new Error(c0.error);
      const first15 = await setInterval_('15', '15m', 300);
      if (first15.error) throw new Error(`AAPL 15m: ${first15.error}`);
      const buttonIs = (text) => `(() => { const b = document.querySelector('${sel('session-button')}'); return b && b.textContent.trim() === '${text}' ? { text: b.textContent.trim(), id: b.getAttribute('data-session') } : null; })()`;
      const pick = async (label) => {
        await cdp.eval(`__t.click('${sel('session-button')}')`);
        const options = await cdp.waitFor(`(() => { const o = Array.from(document.querySelectorAll('${sel('session-menu')} ${sel('session-option')}')).map((x) => x.innerText.trim()); return o.length ? o : null; })()`, 3000, 'the session menu');
        if (js(options) !== js(['Regular', 'Extended'])) throw new Error(`the session menu of a stock reads ${js(options)}, TradingView's reads Regular, Extended`);
        await cdp.eval(`(() => { const o = Array.from(document.querySelectorAll('${sel('session-menu')} ${sel('session-option')}')).find((x) => x.innerText.trim() === '${label}'); o.click(); })()`);
      };
      await cdp.waitFor(`__t.count('${sel('session-button')}') === 1`, 8000, 'the session button');
      // A run that died in extended hours left them on: the step starts from regular.
      if (await cdp.eval(buttonIs('ETH'))) await pick('Regular');
      const b0 = await cdp.waitFor(buttonIs('RTH'), 8000, 'the session button on RTH');
      if (b0.id !== 'regular') throw new Error(`the session button reads ${js(b0)}`);
      // Minutes of the New York day a bar opens at.
      const ny = `(t) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)); return Number(p.find((x) => x.type === 'hour').value) * 60 + Number(p.find((x) => x.type === 'minute').value); }`;
      const hours = `(() => { const el = document.querySelector('${sel('chart')}'); if (el.getAttribute('data-loading') !== 'false') return null; const ny = ${ny}; const m = window.__openview.barsOf('chart-1').map((b) => ny(b.timestamp)); return { n: m.length, pre: m.filter((x) => x < 570).length, post: m.filter((x) => x >= 960).length, first: Math.min(...m), last: Math.max(...m) }; })()`;
      const reg = await cdp.waitFor(`(() => { const h = ${hours}; return h && h.n >= 300 && h.pre === 0 && h.post === 0 ? h : null; })()`, 30000, 'bars of the regular hours only');
      if (reg.first !== 570 || reg.last !== 945) throw new Error(`regular hours: the 15 minute bars open from ${reg.first} to ${reg.last} minutes of the New York day, expected 570 (09:30) to 945 (15:45)`);
      await pick('Extended');
      await cdp.waitFor(buttonIs('ETH'), 5000, 'the session button on ETH');
      const ext = await cdp.waitFor(`(() => { const h = ${hours}; return h && h.pre > 20 && h.post > 20 ? h : null; })()`, 45000, 'the bars of the extended hours');
      if (ext.first !== 240 || ext.last !== 1185) throw new Error(`extended hours: the bars open from ${ext.first} to ${ext.last} minutes of the New York day, expected 240 (04:00) to 1185 (19:45)`);
      const svc = await (await ownFetch(`${MARKETS_URL}/api/tv/bars?symbol=NASDAQ:AAPL&interval=15m&limit=12&session=extended`)).json();
      const mine = new Map((await cdp.eval(`window.__openview.barsOf('chart-1').slice(-16).map((b) => [b.timestamp, b.open, b.high, b.low, b.close])`)).map((b) => [b[0], b]));
      const closed = (svc.bars || []).slice(0, -1).slice(-8);
      const off = closed.filter((b) => { const m = mine.get(b[0]); return !m || [1, 2, 3, 4].some((i) => m[i] !== b[i]); });
      if (svc.session !== 'extended' || closed.length < 5 || off.length) throw new Error(`${off.length} of the last ${closed.length} closed bars of the extended session differ from the service's (session ${svc.session})`);
      await sleep(300);
      await shot('tv-aapl-extended');
      // Days have one session: no button, and the bars are the regular days.
      const d1 = await setInterval_('1D', '1d', 300);
      if (d1.error) throw new Error(`AAPL 1D: ${d1.error}`);
      if (await cdp.eval(`__t.count('${sel('session-button')}')`)) throw new Error('the session button shows on daily bars');
      const back = await setInterval_('15', '15m', 300);
      if (back.error) throw new Error(`AAPL 15m: ${back.error}`);
      await cdp.waitFor(buttonIs('ETH'), 8000, 'the session button back on intraday bars');
      await pick('Regular');
      await cdp.waitFor(buttonIs('RTH'), 5000, 'the session button on RTH');
      const again = await cdp.waitFor(`(() => { const h = ${hours}; return h && h.n >= 300 && h.pre === 0 && h.post === 0 ? h : null; })()`, 30000, 'bars of the regular hours only, again');
      await backToBtc();
      if (await cdp.eval(`__t.count('${sel('session-button')}')`)) throw new Error('the session button shows for BTCUSDT');
      return `RTH: ${reg.n} bars from 09:30 to 15:45; ETH: ${ext.n} bars from 04:00 to 19:45 New York time (${ext.pre} pre-market, ${ext.post} post-market), ${closed.length} closed bars equal the service's; no button on 1D or for BTCUSDT; back on RTH: ${again.n} bars`;
    });

    await step("TradingView's feed: the pre-market and post-market price of a stock as TradingView shows it, from quotes laid over the feed's (nothing more is asked of TradingView, nothing of Alpaca): the label with its Pre / Post tag and the dotted line on the price scale in the session's colour, the details panel's block and the legend's sun and moon, the watchlist's Ext column; a trade of Alpaca made in the session gives the price and an older one leaves TradingView's; nothing when closed with a post-market price or in the regular session; the two rows of the scale's menu and the settings' group; extended-hours bars hold the price themselves and get their session backgrounds", async () => {
      if (!tvRan) throw new Error('the US10Y step did not get as far as a chart');
      const SYM = 'NASDAQ:AAPL';
      const PRE = [251, 140, 0];
      const POST = [41, 98, 255];
      const num = (text) => parseFloat(String(text).replace(/\u2212/g, '-').replace(/[,%+]/g, ''));
      const r2 = (v) => Math.round(v * 100) / 100;
      const pin = (fields) => cdp.eval(`(() => { window.__openview.pinTvQuote(${js(SYM)}, ${js(fields)}); return true; })()`);
      const trade = (t) => cdp.eval(`(() => { window.__openview.pinExtTrade(${js(SYM)}, ${js(t)}); return true; })()`);
      const shown = () => cdp.eval(`__t.chart('chart-1').canvas.prePost`);
      const waitShown = (cond, label) => cdp.waitFor(`(() => { const p = __t.chart('chart-1').canvas.prePost; return (${cond}) ? (p || true) : null; })()`, 6000, label);
      /** How many of the pixels of a row of the chart, from x0 to x1 of the window, are of a colour (the most any one canvas has there). */
      const rowCount = (y, x0, x1, rgb) =>
        cdp.eval(
          `(() => { let best = 0; let width = 0; for (const c of document.querySelectorAll('${sel('chart')} canvas')) { const r = c.getBoundingClientRect(); if (!c.width || ${y} < r.top || ${y} >= r.bottom) continue; const a = Math.max(${x0}, r.left); const b = Math.min(${x1}, r.right); if (b - a < 2) continue; const k = c.width / r.width; const row = c.getContext('2d').getImageData(Math.floor((a - r.left) * k), Math.floor((${y} - r.top) * c.height / r.height), Math.max(1, Math.floor((b - a) * k)), 1).data; let n = 0; for (let i = 0; i < row.length; i += 4) if (row[i + 3] > 200 && Math.abs(row[i] - ${rgb[0]}) < 16 && Math.abs(row[i + 1] - ${rgb[1]}) < 16 && Math.abs(row[i + 2] - ${rgb[2]}) < 16) n++; if (n > best) best = n; width = Math.max(width, row.length / 4); } return { n: best, width }; })()`
        );
      /** The label on the scale, its tag in the pane and the dotted line, read off the canvas at the price's row. */
      const drawn = async (price, rgb) => {
        const g = await cdp.eval(`(() => { const c = __t.chart('chart-1'); const at = window.__openview.pixelOf('chart-1', c.bars - 1, ${price}); const root = document.querySelector('${sel('chart')}').getBoundingClientRect(); const p = c.canvas.prePost; const tag = (p && p.tags[0]) || null; return at ? { y: Math.round(at.y), labelY: tag && p.y !== null ? Math.round(at.y - p.y + tag.y + 3) : Math.round(at.y) - 8, right: root.right, left: root.left, axis: c.axisWidth, tag } : null; })()`);
        if (!g) throw new Error('the price has no place on the chart');
        const tagW = g.tag ? g.tag.w : 31;
        // The label sits where the labels' arrangement put it (the last price's label may have pushed it): its tag says where.
        const label = await rowCount(g.labelY, g.right - g.axis + 3, g.right - 6, rgb);
        const tag = await rowCount(g.labelY, g.right - g.axis - tagW + 2, g.right - g.axis - 2, rgb);
        let line = { n: 0, width: 1 };
        for (const dy of [-1, 0, 1]) { const l = await rowCount(g.y + dy, g.left + 80, g.left + 480, rgb); if (l.n > line.n) line = l; }
        return { label: label.n / Math.max(1, label.width), tag: tag.n / Math.max(1, tag.width), line: line.n / Math.max(1, line.width), y: g.y };
      };
      const details = () =>
        cdp.eval(
          `(() => { const root = document.querySelector('${sel('symbol-details')}'); if (!root) return null; const q = (id) => root.querySelector('[data-testid="' + id + '"]'); const t = (id) => { const el = q(id); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null; }; const ext = q('details-ext'); const status = q('details-status'); return { symbol: root.getAttribute('data-symbol'), price: t('details-price'), ext: ext ? { session: ext.getAttribute('data-session'), source: ext.getAttribute('data-source'), price: t('details-ext-price'), change: t('details-ext-change'), pct: t('details-ext-pct'), tone: getComputedStyle(q('details-ext-change')).color } : null, status: status ? status.innerText.trim() : null, statusIs: status ? status.getAttribute('data-status') : null, icon: status && status.querySelector('svg') ? status.querySelector('svg').getAttribute('data-icon') : null, statusColor: status ? getComputedStyle(status).color : null, none: t('details-ext-none'), extTime: t('details-ext-time'), lastTime: t('details-last-time') }; })()`
        );
      const legendStatus = () => cdp.eval(`(() => { const s = document.querySelector('${sel('legend-market-status')}'); return s ? { status: s.getAttribute('data-status'), tip: s.getAttribute('data-tip'), icon: s.querySelector('svg') ? s.querySelector('svg').getAttribute('data-icon') : null } : null; })()`);
      const quote = () => cdp.eval(`window.__openview.quote(${js(SYM)})`);

      await findRow('AAPL', `[data-symbol="${SYM}"]`, 'the NASDAQ:AAPL row');
      const c0 = await loadSymbol(SYM, 200, 'NASDAQ:AAPL bars');
      if (c0.error) throw new Error(c0.error);
      const d1 = await setInterval_('1D', '1d', 300);
      if (d1.error) throw new Error(`AAPL 1D: ${d1.error}`);
      await cdp.waitFor(`(() => { const q = window.__openview.quote(${js(SYM)}); return q && q.session ? true : null; })()`, 20000, "the stock's quote with the market's state");
      const feedBefore = await tvFeed();
      // While the real market is open the chart's last bar keeps writing its close into the quote: the regular
      // price then moves under the step, and is only required to stay the regular one (near the close, never the
      // extended price). Out of hours it is the close to the cent.
      const liveSession = (await quote()).session;
      const L = r2(d1.last.close);
      const regularIs = (v, ...extended) => (liveSession === 'market' ? !extended.includes(v) && Math.abs(v - L) <= L * 0.05 : v === L);
      const sec = Math.floor(Date.now() / 1000);
      const pre = r2(L * 0.99);
      const post = r2(L * 1.004);
      const alp = r2(L * 0.985);
      const preQuote = { current_session: 'pre_market', lp: L, lp_time: sec - 13 * 3600, rtc: pre, rch: r2(pre - L), rchp: r2(((pre - L) / L) * 100), rtc_time: sec - 90 };
      const postQuote = { current_session: 'post_market', lp: L, lp_time: sec - 1800, rtc: post, rch: r2(post - L), rchp: r2(((post - L) / L) * 100), rtc_time: sec - 60 };
      try {
        // 1. Pre-market: TradingView's orange label with "Pre" beside it and the dotted line, on daily bars.
        await pin(preQuote);
        const p1 = await waitShown(`p && p.session === 'pre_market' && p.price === ${pre} && p.lineDrawn && p.tags.length === 1`, 'the pre-market price on the chart');
        if (p1.tag !== 'Pre' || p1.tags[0].tag !== 'Pre' || p1.color.toLowerCase() !== '#fb8c00' || p1.lineColor.toLowerCase() !== '#fb8c00' || num(p1.text) !== pre || !p1.label || !p1.line) throw new Error(`the pre-market price on the chart: ${js(p1)}`);
        await sleep(400);
        const px1 = await drawn(pre, PRE);
        if (px1.label < 0.8 || px1.tag < 0.8 || px1.line < 0.1 || px1.line > 0.6) throw new Error(`drawn in the pre-market colour: ${Math.round(px1.label * 100)}% of the label's row, ${Math.round(px1.tag * 100)}% of the tag's, ${Math.round(px1.line * 100)}% of the line's (a dotted line is about a quarter)`);
        const dt1 = await details();
        if (!dt1 || dt1.symbol !== SYM || !dt1.ext) throw new Error(`the details panel has no pre-market block: ${js(dt1)}`);
        if (dt1.ext.session !== 'pre_market' || dt1.ext.source !== 'tradingview' || num(dt1.ext.price) !== pre || Math.abs(num(dt1.ext.change) - preQuote.rch) > 0.011 || Math.abs(num(dt1.ext.pct) - preQuote.rchp) > 0.011) throw new Error(`the details' pre-market block: ${js(dt1.ext)}, quote ${js(preQuote)}`);
        if (dt1.status !== 'Pre-market' || dt1.statusIs !== 'pre_market' || dt1.icon !== 'pre_market' || dt1.statusColor !== 'rgb(255, 167, 38)' || !/^Last update at \d\d:\d\d GMT/.test(dt1.extTime || '') || !/^Last update at /.test(dt1.lastTime || '') || !regularIs(num(dt1.price), pre)) throw new Error(`the details' status under the pre-market price: ${js(dt1)} (close ${L}, real session ${liveSession})`);
        if (dt1.ext.tone !== 'rgb(242, 54, 69)') throw new Error(`a pre-market price under the close is printed in ${dt1.ext.tone}`);
        const lg1 = await legendStatus();
        if (!lg1 || lg1.status !== 'pre_market' || lg1.tip !== 'Pre-market' || lg1.icon !== 'pre_market') throw new Error(`the legend's market status in the pre-market: ${js(lg1)}`);
        await shot('tv-pre-market');

        // 2. Alpaca's latest trade of this session gives the price (the change still counts from TradingView's close)
        // unless TradingView has a trade more than a minute newer; a trade of the evening before does not either.
        const start = await cdp.eval(`window.__openview.extraSessionStart(${js(SYM)}, 'pre_market')`);
        if (!(start > 0)) throw new Error(`no pre-market hours known for ${SYM}: ${start}`);
        const tvAt = (minutes) => ({ ...preQuote, rtc_time: Math.floor((start + minutes * 60000) / 1000) });
        await pin(tvAt(85));
        await trade({ price: alp, time: start + 90 * 60000 });
        await waitShown(`p && p.price === ${alp}`, "Alpaca's trade as the pre-market price");
        const qa = await quote();
        const dta = await details();
        if (!qa.ext || qa.ext.source !== 'alpaca' || qa.ext.price !== alp || Math.abs(qa.ext.change - (alp - L)) > 1e-6 || qa.ext.time !== Math.floor((start + 90 * 60000) / 1000) || !regularIs(qa.price, alp, pre)) throw new Error(`the quote with Alpaca's trade: ${js(qa)} (close ${L}, real session ${liveSession})`);
        if (!dta.ext || dta.ext.source !== 'alpaca' || num(dta.ext.price) !== alp || Math.abs(num(dta.ext.pct) - ((alp - L) / L) * 100) > 0.011) throw new Error(`the details with Alpaca's trade: ${js(dta.ext)}`);
        // IEX is one small exchange: once TradingView has a trade five minutes newer, Alpaca's is stale and TradingView's price shows.
        await pin(tvAt(95));
        await waitShown(`p && p.price === ${pre}`, "TradingView's newer price instead of Alpaca's stale trade");
        const qn = await quote();
        if (!qn.ext || qn.ext.source !== 'tradingview' || qn.ext.price !== pre) throw new Error(`the quote with a trade of Alpaca five minutes behind TradingView's: ${js(qn.ext)}`);
        // Half a minute behind is current.
        await pin(tvAt(90.5));
        await waitShown(`p && p.price === ${alp}`, "Alpaca's trade again, half a minute behind TradingView's");
        // Yesterday evening's trade (IEX is thin out of hours): TradingView's price stays.
        await pin(tvAt(85));
        await trade({ price: alp, time: start - 11 * 3600000 });
        await waitShown(`p && p.price === ${pre}`, "TradingView's price back for a trade of the evening before");
        const qs = await quote();
        if (!qs.ext || qs.ext.source !== 'tradingview' || qs.ext.price !== pre) throw new Error(`the quote with a stale trade of Alpaca: ${js(qs.ext)}`);
        await trade(null);
        await pin(preQuote);

        // 3. The two rows of the price scale's menu, and the settings' group.
        const openMenu = async (sub) => {
          await cdp.eval(`__t.click('${sel('scale-menu-button')}')`);
          await cdp.waitFor(`__t.count('${sel('scale-menu')}') === 1`, 3000, 'price scale menu');
          await cdp.eval(`__t.click('${sel(`scale-${sub}`)}')`);
          await cdp.waitFor(`__t.count('${sel(`scale-${sub}-menu`)}') === 1`, 3000, `the ${sub} submenu`);
        };
        const closeMenu = async () => {
          for (let i = 0; i < 3 && (await cdp.eval(`__t.count('${sel('scale-menu')}')`)); i++) {
            await cdp.key('Escape', 'Escape', 27);
            await sleep(200);
          }
          if (await cdp.eval(`__t.count('${sel('scale-menu')}')`)) {
            await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 300, button: 'left', buttons: 1, clickCount: 1 });
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300, button: 'left', buttons: 0, clickCount: 1 });
          }
          await cdp.waitFor(`__t.count('${sel('scale-menu')}') === 0`, 3000, 'the price scale menu to close');
        };
        const rowIs = (id) => cdp.eval(`(() => { const r = document.querySelector('${sel(id)}'); return r ? { text: r.innerText.trim(), checked: r.getAttribute('aria-checked'), disabled: r.disabled } : null; })()`);
        await openMenu('labels');
        const labelRows = await cdp.eval(`Array.from(document.querySelectorAll('${sel('scale-labels-menu')} [role^="menuitem"]')).map((r) => r.innerText.trim())`);
        const labelRow = await rowIs('scale-label-pre-post');
        if (!labelRow || labelRow.text !== 'Pre/post/night market price label' || labelRow.checked !== 'true' || labelRow.disabled) throw new Error(`the Labels row: ${js(labelRow)}`);
        if (labelRows.indexOf('Pre/post/night market price label') !== labelRows.indexOf('Symbol last price label') + 1 || labelRows.indexOf('High and low price labels') !== labelRows.indexOf('Pre/post/night market price label') + 1) throw new Error(`TradingView lists the pre/post row between the last price and the high and low: ${js(labelRows)}`);
        await cdp.eval(`__t.click('${sel('scale-label-pre-post')}')`);
        await waitShown(`p && p.label === false && p.line === true && p.tags.length === 0`, 'the line without its label');
        await closeMenu();
        await sleep(300);
        const pxNoLabel = await drawn(pre, PRE);
        if (pxNoLabel.label > 0.05 || pxNoLabel.tag > 0.05 || pxNoLabel.line < 0.1) throw new Error(`with the label off: ${js(pxNoLabel)}`);
        await openMenu('lines');
        const lineRow = await rowIs('scale-line-pre-post');
        if (!lineRow || lineRow.text !== 'Pre/post/night market price line' || lineRow.checked !== 'true' || lineRow.disabled) throw new Error(`the Lines row: ${js(lineRow)}`);
        await cdp.eval(`__t.click('${sel('scale-line-pre-post')}')`);
        await waitShown(`!p`, 'neither label nor line');
        await closeMenu();
        await sleep(300);
        const pxNone = await drawn(pre, PRE);
        if (pxNone.label > 0.05 || pxNone.line > 0.05) throw new Error(`with both off something of the pre-market colour is still drawn: ${js(pxNone)}`);
        // Settings → Scales and lines: the group reads Hidden now; "Value, line" brings both back; TradingView's three colours.
        await cdp.eval(`__t.click('${sel('open-settings')}')`);
        await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');
        await cdp.eval(`__t.click('${sel('chart-settings-tab-scales')}')`);
        const group = await cdp.waitFor(`(() => { const b = document.querySelector('${sel('cs-pre-post')}'); if (!b) return null; const c = (id) => { const el = document.querySelector('[data-testid="' + id + '"]'); return el ? el.getAttribute('data-color') : null; }; const box = (id) => { const el = id ? document.querySelector('[data-testid="' + id + '"]') : b; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; }; return { value: b.innerText.trim(), colors: [c('cs-pre-market-color'), c('cs-post-market-color'), c('cs-night-market-color')], boxes: [box(null), box('cs-pre-market-color'), box('cs-post-market-color'), box('cs-night-market-color')], labels: Array.from(document.querySelectorAll('${sel('chart-settings')} *')).filter((e) => e.children.length === 0 && e.textContent.trim() === 'Pre/post/night market').length }; })()`, 4000, "the settings' pre/post market group");
        if (group.value !== 'Hidden' || group.labels !== 1 || js(group.colors.map((c) => (c || '').toLowerCase())) !== js(['#fb8c00', '#2962ff', '#8e24aa'])) throw new Error(`the settings' group: ${js(group)}`);
        // TradingView's three-colours control: plain 34px pickers on the select's line, 8px apart, the select at its 180px.
        const [selBox, ...colorBoxes] = group.boxes;
        if (selBox[2] !== 180 || colorBoxes.some((c, i) => c[1] !== selBox[1] || c[2] !== 34 || c[0] !== selBox[0] + 180 + 8 + i * 42)) throw new Error(`the settings' group is laid out as ${js(group.boxes)} (select 180px, three 34px colours on its line, 8px apart)`);
        await shot('tv-pre-market-settings');
        await cdp.eval(`__t.click('${sel('cs-pre-post')}')`);
        await cdp.waitFor(`__t.count('${sel('cs-pre-post-menu')}') === 1`, 3000, 'the options of the group');
        const options = await cdp.eval(`Array.from(document.querySelectorAll('${sel('cs-pre-post-menu')} ${sel('select-option')}')).map((x) => x.innerText.trim())`);
        await cdp.eval(`(() => { Array.from(document.querySelectorAll('${sel('cs-pre-post-menu')} ${sel('select-option')}')).find((x) => x.innerText.trim() === 'Value, line').click(); return true; })()`);
        await waitShown(`p && p.label && p.line && p.lineDrawn`, 'label and line back from the settings (live preview)');
        await cdp.eval(`__t.click('${sel('chart-settings-ok')}')`);
        await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the settings dialog to close');

        // 4. Post-market: blue, "Post", a gain in the gain's colour; the watchlist's Ext column shows the change in percent.
        await pin(postQuote);
        const p4 = await waitShown(`p && p.session === 'post_market' && p.price === ${post} && p.lineDrawn && p.tags.length === 1`, 'the post-market price on the chart');
        if (p4.tag !== 'Post' || p4.color.toLowerCase() !== '#2962ff' || num(p4.text) !== post) throw new Error(`the post-market price on the chart: ${js(p4)}`);
        await sleep(400);
        const px4 = await drawn(post, POST);
        if (px4.label < 0.8 || px4.tag < 0.8 || px4.line < 0.1 || px4.line > 0.6) throw new Error(`drawn in the post-market colour: ${js(px4)}`);
        const dt4 = await details();
        if (!dt4.ext || dt4.ext.session !== 'post_market' || num(dt4.ext.price) !== post || dt4.status !== 'Post-market' || dt4.icon !== 'post_market' || dt4.statusColor !== 'rgb(41, 98, 255)' || dt4.ext.tone !== 'rgb(34, 171, 148)') throw new Error(`the details in the post-market: ${js(dt4)}`);
        const lg4 = await legendStatus();
        if (lg4.status !== 'post_market' || lg4.tip !== 'Post-market' || lg4.icon !== 'post_market') throw new Error(`the legend's market status in the post-market: ${js(lg4)}`);
        await shot('tv-post-market');
        const hadSymbol = (await W.symbols()).includes(SYM);
        if (!hadSymbol) {
          await D.chord('w', 'KeyW', 87, ALT);
          await cdp.waitFor(`__t.count('${sel('wl-row', `[data-symbol="${SYM}"]`)}') === 1`, 4000, 'the stock in the watchlist (Alt + W)');
        }
        const extCell = () => cdp.eval(`(() => { const row = document.querySelector('${sel('wl-row', `[data-symbol="${SYM}"]`)}'); const cell = row && row.querySelector('[data-col="ext"]'); const head = Array.from(document.querySelectorAll('${sel('wl-sort')}')).map((b) => b.innerText.trim()); const others = Array.from(document.querySelectorAll('${sel('wl-row')} [data-col="ext"]')).filter((c) => c !== cell && c.innerText.trim()).length; return { head, cell: cell ? { text: cell.innerText.trim(), session: cell.getAttribute('data-session'), color: cell.firstElementChild ? getComputedStyle(cell.firstElementChild).color : null } : null, others, section: row ? Array.from(document.querySelectorAll('${sel('wl-row')}')).filter((r) => r.getAttribute('data-section') === row.getAttribute('data-section')).map((r) => r.getAttribute('data-symbol')) : [] }; })()`);
        await cdp.eval(`__t.click('${sel('watchlist-settings')}')`);
        await cdp.waitFor(`__t.count('${sel('watchlist-settings-menu')}') === 1`, 3000, "the watchlist's settings menu");
        const colRow = await rowIs('wl-col-ext');
        if (!colRow || colRow.text !== 'Extended Hours' || colRow.checked !== 'false' || colRow.disabled) throw new Error(`the Extended Hours row of the watchlist's columns: ${js(colRow)}`);
        await cdp.eval(`__t.click('${sel('wl-col-ext')}')`);
        await cdp.key('Escape', 'Escape', 27);
        const ext1 = await cdp.waitFor(`(() => { const row = document.querySelector('${sel('wl-row', `[data-symbol="${SYM}"]`)}'); const cell = row && row.querySelector('[data-col="ext"]'); return cell && cell.innerText.trim() ? true : null; })()`, 4000, "the stock's Ext cell").then(() => extCell());
        if (!ext1.head.includes('Ext') || !ext1.cell || num(ext1.cell.text) !== postQuote.rchp || /^[+]/.test(ext1.cell.text) || ext1.cell.session !== 'post_market' || ext1.others !== 0) throw new Error(`the watchlist's Ext column in the post-market: ${js(ext1)}`);
        // Sorting by it: the symbol in an extended session leads in both directions.
        await cdp.eval(`__t.click('${sel('wl-sort', '[data-sort="ext"]')}')`);
        await sleep(500);
        const sortedA = await extCell();
        await cdp.eval(`__t.click('${sel('wl-sort', '[data-sort="ext"]')}')`);
        await sleep(500);
        const sortedB = await extCell();
        // The list sorts inside its sections: the stock leads the one it is in.
        if (sortedA.section[0] !== SYM || sortedB.section[0] !== SYM) throw new Error(`sorted by Ext the stock in its post-market should lead its section: ${js(sortedA.section)}, then ${js(sortedB.section)}`);
        await shot('tv-watchlist-ext');
        await cdp.eval(`(() => { const b = document.querySelector('${sel('wl-sort-reset')}'); if (b) b.click(); return true; })()`);

        // 5. Closed, with the feed still holding the post-market price: TradingView shows none of it.
        await pin({ ...postQuote, current_session: 'out_of_session' });
        await waitShown(`!p`, 'no label once the market has closed');
        await sleep(300);
        const px5 = await drawn(post, POST);
        const dt5 = await details();
        const ext5 = await extCell();
        if (px5.label > 0.05 || px5.line > 0.05) throw new Error(`closed, something of the post-market colour is still drawn: ${js(px5)}`);
        if (dt5.ext || dt5.status !== 'Market closed' || dt5.icon !== 'out_of_session' || !/^Last update at /.test(dt5.lastTime || '') || dt5.statusColor !== 'rgb(140, 140, 140)') throw new Error(`the details when closed: ${js(dt5)}`);
        if (ext5.cell.text !== '') throw new Error(`the Ext cell when closed reads "${ext5.cell.text}"`);
        // 6. The regular session.
        await pin({ current_session: 'market', lp: L, lp_time: sec, rtc: null, rch: null, rchp: null, rtc_time: null });
        await waitShown(`!p`, 'no label in the regular session');
        const dt6 = await cdp.waitFor(`(() => { const s = document.querySelector('${sel('details-status')}'); return s && s.innerText.trim() === 'Market open' ? true : null; })()`, 4000, 'Market open in the details').then(() => details());
        if (dt6.ext || dt6.lastTime || dt6.icon !== 'market') throw new Error(`the details in the regular session: ${js(dt6)}`);
        if ((await extCell()).cell.text !== '') throw new Error('the Ext cell in the regular session is not empty');
        await cdp.eval(`__t.click('${sel('watchlist-settings')}')`);
        await cdp.waitFor(`__t.count('${sel('watchlist-settings-menu')}') === 1`, 3000, "the watchlist's settings menu");
        await cdp.eval(`__t.click('${sel('wl-col-ext')}')`);
        await cdp.key('Escape', 'Escape', 27);
        await sleep(200);
        if (!hadSymbol) {
          await cdp.eval(`(() => { const row = document.querySelector('${sel('wl-row', `[data-symbol="${SYM}"]`)}'); const bin = row && row.querySelector('${sel('wl-remove')}'); if (bin) bin.click(); return true; })()`);
          await cdp.waitFor(`__t.count('${sel('wl-row', `[data-symbol="${SYM}"]`)}') === 0`, 4000, 'the stock out of the watchlist again');
        }

        // 7. Intraday: regular-hours bars show the price too; extended-hours bars hold it themselves and are shaded before and after the bell.
        await pin(preQuote);
        const m15 = await setInterval_('15', '15m', 300);
        if (m15.error) throw new Error(`AAPL 15m: ${m15.error}`);
        const buttonIs = (text) => `(() => { const b = document.querySelector('${sel('session-button')}'); return b && b.textContent.trim() === '${text}' ? true : null; })()`;
        const pick = async (label) => {
          await cdp.eval(`__t.click('${sel('session-button')}')`);
          await cdp.waitFor(`__t.count('${sel('session-menu')} ${sel('session-option')}') >= 2`, 3000, 'the session menu');
          await cdp.eval(`(() => { Array.from(document.querySelectorAll('${sel('session-menu')} ${sel('session-option')}')).find((x) => x.innerText.trim() === '${label}').click(); return true; })()`);
        };
        await cdp.waitFor(`__t.count('${sel('session-button')}') === 1`, 8000, 'the session button');
        if (await cdp.eval(buttonIs('ETH'))) await pick('Regular');
        await cdp.waitFor(buttonIs('RTH'), 8000, 'the session button on RTH');
        const p7 = await waitShown(`p && p.session === 'pre_market' && p.price === ${pre} && p.lineDrawn`, 'the pre-market price on 15 minute bars of the regular session');
        if ((await cdp.eval(`__t.chart('chart-1').canvas.sessionBands.length`)) !== 0) throw new Error('regular-hours bars are shaded');
        await pick('Extended');
        await cdp.waitFor(buttonIs('ETH'), 5000, 'the session button on ETH');
        const bands = await cdp.waitFor(`(() => { const el = document.querySelector('${sel('chart')}'); const c = __t.chart('chart-1'); if (el.getAttribute('data-loading') !== 'false' || c.canvas.prePost) return null; const b = c.canvas.sessionBands; return b.some((r) => r.kind === 'pre') && b.some((r) => r.kind === 'post') ? b : null; })()`, 45000, 'the extended-hours bars with their session backgrounds and without the label');
        await sleep(500);
        const tint = async (run) => {
          const at = await cdp.eval(`(() => { const c = __t.chart('chart-1'); const mid = Math.round((${run.from} + ${run.to}) / 2); const p = window.__openview.pixelOf('chart-1', mid, c.last.close); const root = document.querySelector('${sel('chart')}').getBoundingClientRect(); if (!p) return null; const out = []; for (const y of [root.top + 70, root.top + 110, root.top + 150]) { for (const cv of document.querySelectorAll('${sel('chart')} canvas')) { const r = cv.getBoundingClientRect(); if (!cv.width || p.x < r.left || p.x >= r.right || y < r.top || y >= r.bottom) continue; const d = cv.getContext('2d').getImageData(Math.floor((p.x - r.left) * cv.width / r.width), Math.floor((y - r.top) * cv.height / r.height), 1, 1).data; if (d[3] > 200) out.push([d[0], d[1], d[2]]); } } return out; })()`);
          return at || [];
        };
        const lastOf = (kind) => [...bands].reverse().find((r) => r.kind === kind && r.x0 !== null && r.x0 > 60);
        const preRun = lastOf('pre');
        const postRun = lastOf('post');
        if (!preRun || !postRun) throw new Error(`no pre-market and post-market run on screen: ${js(bands.slice(-4))}`);
        const prePx = await tint(preRun);
        const postPx = await tint(postRun);
        if (!prePx.some(([r, g, b]) => r >= 12 && r > b + 8 && r > g) || !postPx.some(([r, g, b]) => b >= 12 && b > r + 8 && b > g)) throw new Error(`the session backgrounds: pre-market pixels ${js(prePx)}, post-market pixels ${js(postPx)} (expected an orange and a blue tint of 8%)`);
        if (!/^rgba\(255, 152, 0, 0\.08\)$/.test(preRun.color) || !/^rgba\(41, 98, 255, 0\.08\)$/.test(postRun.color)) throw new Error(`the session backgrounds' colours: ${preRun.color}, ${postRun.color}`);
        await shot('tv-extended-backgrounds');
        // Settings → Symbol: TradingView's "Pre/post market hours background" row is there on extended-hours bars.
        await cdp.eval(`__t.click('${sel('open-settings')}')`);
        await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');
        await cdp.eval(`__t.click('${sel('chart-settings-tab-symbol')}')`);
        const bgRow = await cdp.waitFor(`(() => { const a = document.querySelector('${sel('cs-pre-market-bg')}'); const b = document.querySelector('${sel('cs-post-market-bg')}'); return a && b ? [a.getAttribute('data-color'), b.getAttribute('data-color')] : null; })()`, 4000, 'the "Pre/post market hours background" row');
        await cdp.eval(`__t.click('${sel('chart-settings-tab-scales')}')`);
        await sleep(250);
        const nightGroup = await cdp.eval(`({ night: __t.count('${sel('cs-night-market')}'), prePost: __t.count('${sel('cs-pre-post')}') })`);
        if (nightGroup.night !== 1 || nightGroup.prePost !== 0) throw new Error(`on extended-hours bars the settings show the Night market group alone: ${js(nightGroup)}`);
        await cdp.eval(`__t.click('${sel('chart-settings-cancel')}')`);
        await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the settings dialog to close');
        await pick('Regular');
        await cdp.waitFor(buttonIs('RTH'), 5000, 'the session button on RTH');
        await waitShown(`p && p.session === 'pre_market' && __t.chart('chart-1').canvas.sessionBands.length === 0`, 'the label back and the backgrounds gone on regular hours');
        const feedAfter = await tvFeed();
        if (feedAfter.connects !== feedBefore.connects) throw new Error(`the service connected to TradingView ${feedAfter.connects - feedBefore.connects} more time(s) during the step`);
        await pin(null);
        await backToBtc();
        // A coin has no such sessions: the two rows are in the menu, greyed.
        await openMenu('labels');
        const coinRow = await rowIs('scale-label-pre-post');
        await closeMenu();
        if (!coinRow || !coinRow.disabled) throw new Error(`for BTCUSDT the pre/post row should be greyed: ${js(coinRow)}`);
        if ((await shown()) !== null) throw new Error('BTCUSDT shows a pre/post-market price');
        return `daily bars, close ${L}: Pre ${pre} (${preQuote.rchp}%) in #fb8c00 with its tag and dotted line (${Math.round(px1.line * 100)}% of the row drawn), details "${dt1.ext.price} ${dt1.ext.change} ${dt1.ext.pct} · ${dt1.status} · ${dt1.extTime}"; Alpaca's trade ${alp} of the session shown instead (source alpaca), not once TradingView's is five minutes newer, nor a trade of the evening before (source tradingview); menu rows and the settings' group (${options.join(' / ')}) switch label and line; Post ${post} (+${postQuote.rchp}%) in #2962ff; watchlist Ext "${ext1.cell.text}", leads its section of ${sortedA.section.length} when sorted by it; closed with a post price and regular session: nothing on the chart, "${dt5.status}" / "${dt6.status}", Ext empty; 15m RTH shows it (${num(p7.text)}), 15m ETH does not and shades ${bands.filter((r) => r.kind === 'pre').length} pre-market and ${bands.filter((r) => r.kind === 'post').length} post-market stretches (${bgRow.join(', ')}); BTCUSDT: rows greyed`;
      } finally {
        // However the step ends: the feed's own quote again, TradingView's defaults, the watchlist's columns and the regular session as they were.
        await cdp.eval(`(() => { const o = window.__openview; o.pinTvQuote(${js(SYM)}, null); o.pinExtTrade(${js(SYM)}, null); o.setChartSetting('scales', 'prePostLabel', 'valueLine'); o.setWatchlistColumn('ext', false); o.setTvSession('regular'); return true; })()`).catch(() => {});
      }
    });
  }
  // For the steps of the modules that follow.
  Object.assign(ctx, { tvRan });
}