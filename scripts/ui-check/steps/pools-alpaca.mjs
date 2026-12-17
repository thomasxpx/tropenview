import { js, sel, sleep } from '../config.mjs';
import { netLog, netSockets } from '../net.mjs';

/** On-chain pools, Alpaca stocks (answered by the check), a spread across two sources. */
export async function poolAlpacaSteps(ctx) {
  const {
    step, findRow, shot, loadSymbol, legendTitle, legendText, grid, requestsSince, symbolInfo, infoIs, liveUpdate,
    cdp, near, grabText, backToBtc, D, searchRows, setInterval_, openSpreadSearch, typeSearch, waitChart, closedBars,
    ownFetch, klines, searchValue, leaveSpread, expectBar, sameBar, vp,
  } = ctx;
  await step('on-chain pools: DexScreener finds them as TradingView names a DEX pair (FARTCOINSOL_BZC9NZ.USD on Raydium Solana), GeckoTerminal draws the candles once, the price follows every 15 s', async () => {
    const t0 = Date.now();
    const rows = await findRow('fartcoin', '[data-source="dex"]', 'on-chain rows for "fartcoin"', 30000);
    const pools = rows.filter((x) => x.source === 'dex');
    const pool = pools[0];
    if (!/^[A-Z0-9]+_[A-Z0-9]{6}\.USD$/.test(pool.ticker) || pool.kind !== 'spot' || pool.tag.toLowerCase() !== 'spot crypto' || !pool.exchange || !/ on [A-Za-z ]+ \(.+\) in USD/.test(pool.text)) throw new Error(`pool row: ${js(pool)}`);
    // The exchanges' own rows stay above the pools unless the query is an address (a row of TradingView's own, such as a CRYPTOCAP index of the coin, may follow them).
    const firstPool = rows.findIndex((x) => x.source === 'dex');
    if (rows.slice(firstPool).some((x) => x.source !== 'dex' && x.source !== 'tv')) throw new Error(`pools and exchange rows are mixed: ${js(rows.map((x) => x.source))}`);
    await shot('search-dex');
    const c = await loadSymbol(pool.id, 100, 'the pool candles');
    if (c.error) throw new Error(c.error);
    const title = await legendTitle();
    if (title.ticker !== pool.ticker || !/ in USD$/.test(title.symbol || '') || (!vp.mobile && title.exchange !== pool.exchange)) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    const gtLoad = requestsSince('api.geckoterminal.com', t0);
    const rawInfo = await symbolInfo();
    if (rawInfo && (!rawInfo.Symbol.endsWith(`:${pool.ticker}`) || !/^[A-Z0-9]+:/.test(rawInfo.Symbol))) throw new Error(`Symbol info names the pool "${rawInfo.Symbol}"`);
    const info = infoIs(rawInfo, { Type: 'Spot crypto', Exchange: pool.exchange, Currency: 'USD' });
    const t1 = Date.now();
    const live = await liveUpdate(pool.id, 40000, 'a price from DexScreener');
    const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote(${js(pool.id)}); return q && q.price > 0 ? q : null; })()`, 20000, 'the pool quote');
    if (!near(quote.price, c.last.close, 15)) throw new Error(`DexScreener's price ${quote.price} is far from the last candle ${c.last.close}`);
    // Two more polls: the price is asked every 15 s (never faster), and GeckoTerminal is not asked again.
    await sleep(31000);
    const polls = netLog.filter((r) => r.host === 'api.dexscreener.com' && r.t >= t1 && /\/pairs\//.test(r.url)).map((r) => r.t);
    const gaps = polls.slice(1).map((t, i) => t - polls[i]);
    if (polls.length < 2 || gaps.some((x) => x < 14000)) throw new Error(`DexScreener polls ${polls.length}, gaps ${gaps.join(', ')} ms`);
    // GeckoTerminal is asked for the chart's candles and the daily bars of the details pane, and once more when a
    // bar closes (5 minutes and longer). The 15 s price never goes there.
    const gtAll = netLog.filter((r) => r.host === 'api.geckoterminal.com' && r.t >= t0 && !r.preflight);
    const gtLive = gtAll.filter((r) => r.t >= t1 + 8000).length;
    if (gtAll.length > 4 || gtLive > 1) throw new Error(`GeckoTerminal was asked ${gtAll.length} times (${gtLive} while the chart was only live): ${gtAll.map((r) => new URL(r.url).pathname.split('/').slice(-2).join('/') + new URL(r.url).search).join(' | ')}`);
    let hidden = '';
    if (vp.extras) {
      // A hidden tab asks nothing.
      await cdp.eval(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); return true; })()`);
      const t2 = Date.now();
      await sleep(20000);
      const quiet = requestsSince('api.dexscreener.com', t2 + 500);
      // Shown again: the page hears it as a browser would tell it.
      await cdp.eval(`(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
      if (quiet) throw new Error(`${quiet} DexScreener request(s) while the tab was hidden`);
      hidden = '; hidden tab: 0 requests in 20 s';
    }
    await sleep(300);
    await shot('dex-chart');
    await grabText();
    return `${pools.length} pools, first ${pool.ticker} on ${pool.exchange}; ${c.bars} bars; GeckoTerminal ${gtAll.length} request(s) in all (${gtLoad} for the chart), ${gtLive} while live; ${live}; price polls ${gaps.map((x) => (x / 1000).toFixed(1)).join(' s, ')} s apart${hidden}${info}`;
  });

  await step('Alpaca stocks: off without keys; with keys (API answered by the check, nothing reaches Alpaca) the stocks are listed under their exchange, bars are the regular session counted from the open, trades move the bar', async () => {
    await backToBtc();
    // Without keys no stock comes from Alpaca.
    let rows = await findRow('AAPL', '[data-ticker="AAPL"]', 'rows for AAPL');
    if (rows.some((x) => x.source === 'alpaca')) throw new Error('Alpaca rows are listed without keys');
    await cdp.key('Escape', 'Escape', 27);
    await sleep(200);

    // The check answers for Alpaca: REST through CDP Fetch, the stream through a stand-in WebSocket.
    const DAY = 86400000;
    const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const ny = (ts) => { const p = Object.fromEntries(nyFmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value])); return { minute: Number(p.hour) * 60 + Number(p.minute), weekday: !['Sat', 'Sun'].includes(p.weekday) }; };
    const price = (ts) => 200 + 10 * Math.sin(ts / (7 * DAY)) + 2 * Math.sin(ts / 3600000);
    const mockBars = (url) => {
      const u = new URL(url);
      const tf = u.searchParams.get('timeframe');
      const end = Date.parse(u.searchParams.get('end'));
      const start = Date.parse(u.searchParams.get('start'));
      const limit = Number(u.searchParams.get('limit'));
      const bars = [];
      if (tf === '1Day' || tf === '1Month') {
        for (let t = Math.floor(end / DAY) * DAY; t >= start && bars.length < limit; t -= DAY) {
          const d = new Date(t);
          if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || (tf === '1Month' && d.getUTCDate() !== 1)) continue;
          // Alpaca stamps a day at New York midnight.
          bars.push({ t: new Date(t + 5 * 3600000).toISOString().replace('.000Z', 'Z'), o: price(t), h: price(t) + 2, l: price(t) - 2, c: price(t) + 1, v: 100000 });
        }
      } else {
        const step = Number(tf.replace('Min', '')) * 60000;
        // IEX prints from 04:00 to 20:00 New York: the bars outside 09:30 to 16:00 are there to be dropped.
        for (let t = Math.floor(end / step) * step; t >= start && bars.length < limit; t -= step) {
          const n = ny(t);
          if (!n.weekday || n.minute < 240 || n.minute >= 1200) continue;
          bars.push({ t: new Date(t).toISOString().replace('.000Z', 'Z'), o: price(t), h: price(t) + 0.5, l: price(t) - 0.5, c: price(t + step), v: 1000 });
        }
      }
      return { bars, symbol: 'AAPL', next_page_token: null };
    };
    const lastSession = (() => { let t = Math.floor(Date.now() / 60000) * 60000; for (;;) { const n = ny(t); if (n.weekday && n.minute >= 570 && n.minute < 955) return t; t -= 60000; } })();
    const calls = [];
    const prevOnEvent = cdp.onFetch;
    cdp.onFetch = async (params) => {
      const url = params.request.url;
      const keyId = params.request.headers['APCA-API-KEY-ID'] || params.request.headers['apca-api-key-id'];
      calls.push(`${params.request.method} ${new URL(url).pathname}`);
      const cors = [{ name: 'access-control-allow-origin', value: '*' }, { name: 'access-control-allow-headers', value: 'Apca-Api-Key-Id, Apca-Api-Secret-Key' }, { name: 'content-type', value: 'application/json' }];
      const fulfil = (status, body) => cdp.send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: status, responseHeaders: cors, body: Buffer.from(JSON.stringify(body)).toString('base64') });
      if (params.request.method === 'OPTIONS') return fulfil(204, {});
      if (keyId !== 'PKTESTOPENVIEW') return fulfil(401, { message: 'unauthorized' });
      if (/\/snapshots/.test(url)) {
        const out = {};
        for (const sym of new URL(url).searchParams.get('symbols').split(',')) out[sym] = { latestTrade: { p: price(lastSession), t: new Date(lastSession).toISOString() }, dailyBar: { o: 199, h: 213, l: 198, c: price(lastSession), v: 123456 }, prevDailyBar: { c: 200 } };
        return fulfil(200, out);
      }
      if (/\/bars/.test(url)) return fulfil(200, mockBars(url));
      return fulfil(404, { message: 'not mocked' });
    };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://data.alpaca.markets/*' }] });
    await cdp.eval(`(() => {
        const Real = window.WebSocket;
        window.__realWebSocket = Real;
        window.__alpacaSockets = 0;
        function Fake(url) {
          if (!/stream\\.data\\.alpaca\\.markets/.test(url)) return new Real(url);
          window.__alpacaSockets++;
          const self = this;
          self.readyState = 0;
          self.send = (raw) => {
            const m = JSON.parse(raw);
            if (m.action === 'auth') setTimeout(() => self.onmessage && self.onmessage({ data: JSON.stringify([{ T: 'success', msg: 'authenticated' }]) }), 20);
            if (m.action === 'subscribe' && m.trades && m.trades.length) {
              self.timer = self.timer || setInterval(() => {
                if (!self.onmessage) return;
                self.n = (self.n || 0) + 1;
                // A trade inside the last regular session, so the bar moves whatever the hour of the run.
                m.trades.forEach((S) => self.onmessage({ data: JSON.stringify([{ T: 't', S, p: 201 + (self.n % 5) * 0.1, s: 10, t: new Date(${lastSession} + self.n * 1000).toISOString() }]) }));
              }, 700);
            }
          };
          self.close = () => { clearInterval(self.timer); self.readyState = 3; if (self.onclose) self.onclose({}); };
          setTimeout(() => { self.readyState = 1; if (self.onopen) self.onopen({}); if (self.onmessage) self.onmessage({ data: JSON.stringify([{ T: 'success', msg: 'connected' }]) }); }, 30);
        }
        Fake.CONNECTING = 0; Fake.OPEN = 1; Fake.CLOSING = 2; Fake.CLOSED = 3;
        window.WebSocket = Fake;
        return true;
      })()`);
    const realSockets = netSockets.filter((u) => /alpaca/.test(u)).length;
    try {
      // Keys: a wrong pair is refused before anything is saved, the right one turns the source on.
      await cdp.eval(`__t.click('${sel('symbol-button')}')`);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
      await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="stocks"]')}')`);
      await cdp.eval(`__t.click('${sel('search-sources')}')`);
      await cdp.waitFor(`__t.count('${sel('alpaca-keys', '[data-state="off"]')}') === 1`, 3000, 'the Alpaca key form');
      await cdp.eval(`(() => { document.querySelector('${sel('alpaca-keys')}').scrollIntoView({ block: 'center' }); return true; })()`);
      await D.setValue(sel('alpaca-key-id'), 'PKWRONG');
      await D.setValue(sel('alpaca-secret'), 'nope');
      await cdp.eval(`__t.click('${sel('alpaca-save')}')`);
      const refused = await cdp.waitFor(`__t.text('${sel('alpaca-error')}')`, 8000, 'the refusal');
      if (!/refused the API keys/.test(refused) || (await cdp.eval(`localStorage.getItem('openview_alpaca_keys_v1')`))) throw new Error(`wrong keys: "${refused}", stored ${await cdp.eval(`localStorage.getItem('openview_alpaca_keys_v1')`)}`);
      await D.setValue(sel('alpaca-key-id'), 'PKTESTOPENVIEW');
      await D.setValue(sel('alpaca-secret'), 'test-secret');
      await sleep(250);
      await shot('alpaca-keys');
      await cdp.eval(`__t.click('${sel('alpaca-save')}')`);
      await cdp.waitFor(`__t.count('${sel('alpaca-keys', '[data-state="on"]')}') === 1`, 8000, 'Alpaca turned on');
      const status = await cdp.eval(`__t.text('${sel('alpaca-status')}')`);
      if (!/^On\b/.test(status.trim()) || /test-secret/.test(await cdp.eval('document.body.innerText'))) throw new Error(`status "${status}"`);
      await cdp.eval(`__t.click('${sel('source-row', '[data-source="alpaca"]')}')`);
      await cdp.waitFor(`document.querySelector('${sel('symbol-search')}').getAttribute('data-view') === 'results' && __t.count('${sel('search-row', '[data-source="alpaca"]')}') > 20`, 15000, 'the stock list');
      rows = await searchRows();
      if (!rows.every((x) => x.source === 'alpaca' && x.kind === 'stock') || rows[0].ticker !== 'AAPL' && !rows.slice(0, 5).some((x) => x.ticker === 'AAPL')) throw new Error(`Stocks from Alpaca: ${js(rows.slice(0, 5))}`);
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="funds"]')}')`);
      await cdp.waitFor(`__t.count('${sel('search-row', '[data-ticker="SPY"]')}') === 1`, 5000, 'SPY on the Funds tab');
      const spy = (await searchRows()).find((x) => x.ticker === 'SPY');
      if (spy.kind !== 'fund' || spy.exchange !== 'NYSE Arca' || spy.tag.toLowerCase() !== 'fund etf') throw new Error(`SPY row: ${js(spy)}`);
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      rows = await findRow('AAPL', '[data-symbol="ALPACA:AAPL"]', 'the Alpaca AAPL row');
      const aapl = rows.find((x) => x.id === 'ALPACA:AAPL');
      if (aapl.exchange !== 'NASDAQ' || aapl.tag.toLowerCase() !== 'stock' || !/Apple Inc\./.test(aapl.text)) throw new Error(`AAPL row: ${js(aapl)}`);
      await sleep(300);
      await shot('search-alpaca');
      const c = await loadSymbol('ALPACA:AAPL', 300, 'AAPL bars');
      if (c.error) throw new Error(c.error);
      const title = await legendTitle();
      if (title.ticker !== 'AAPL' || title.symbol !== 'Apple Inc.' || (!vp.mobile && title.exchange !== 'NASDAQ')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
      const session = (minutes) => cdp.eval(`(() => { const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }); const bars = window.__openview.barsOf('chart-1'); let bad = 0; const starts = new Set(); for (const b of bars) { const p = Object.fromEntries(f.formatToParts(new Date(b.timestamp)).map((x) => [x.type, x.value])); const m = Number(p.hour) * 60 + Number(p.minute); starts.add(m); if (p.weekday === 'Sat' || p.weekday === 'Sun' || m < 570 || m >= 960 || (m - 570) % ${minutes} !== 0) bad++; } return { n: bars.length, bad, starts: [...starts].sort((a, b) => a - b) }; })()`);
      const s15 = await session(15);
      if (s15.bad || s15.starts.length !== 26) throw new Error(`15m bars outside the regular session: ${js(s15)}`);
      const live = await liveUpdate('ALPACA:AAPL', 15000, 'a trade from the stream');
      const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote('ALPACA:AAPL'); return q && q.price > 0 && q.prevClose === 200 ? q : null; })()`, 10000, 'the stock quote');
      // The Symbol info of a stock: its listing and the regular session in New York time (no bar on a weekend day).
      const rawInfo = await symbolInfo();
      // Saturday and Sunday in New York have no session, so the day's bar carries no open and close marks.
      const weekend = /Sat|Sun/.test(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(new Date()));
      const info = infoIs(rawInfo, { Symbol: 'NASDAQ:AAPL', Name: 'Apple Inc.', Type: 'Common stock', Exchange: 'NASDAQ', 'Listed exchange': 'NASDAQ', Currency: 'USD', tz: 'Exchange timezone: New York', marks: weekend ? '' : '09:30,16:00' });
      if (rawInfo) {
        const weekday = ny(Date.now()).weekday;
        if (weekday ? !rawInfo.seg || Math.abs(rawInfo.seg[0] - 570 / 1440) > 0.01 || Math.abs(rawInfo.seg[1] - 390 / 1440) > 0.01 : rawInfo.seg !== null) throw new Error(`the session bar of a ${weekday ? 'week' : 'weekend '}day: ${js(rawInfo.seg)}`);
      }
      const h1 = await setInterval_('1h', '1h', 100);
      if (h1.error) throw new Error(`1h: ${h1.error}`);
      const s60 = await session(60);
      // 09:30, 10:30 ... 15:30: seven bars a day, counted from the open.
      if (s60.bad || js(s60.starts) !== js([570, 630, 690, 750, 810, 870, 930])) throw new Error(`1h bars are not counted from 09:30: ${js(s60)}`);
      const d1 = await setInterval_('1D', '1d', 100);
      if (d1.error) throw new Error(`1d: ${d1.error}`);
      const gd = await grid(DAY);
      if (gd.off || gd.unordered) throw new Error(`daily bars are not on their date: ${js(gd)}`);
      const w1 = await setInterval_('1W', '1w', 50);
      if (w1.error) throw new Error(`1w: ${w1.error}`);
      await setInterval_('15', '15m', 100);
      await sleep(300);
      await shot('alpaca-chart');
      await grabText();
      if (!vp.mobile) {
        const ex = ((await cdp.eval(`__t.text('${sel('details-exchange')}')`)) || '').trim();
        if (!/^nasdaq$/i.test(ex)) throw new Error(`details exchange reads "${ex}"`);
      }
      await backToBtc();
      // Removing the keys turns the source off again.
      await cdp.eval(`__t.click('${sel('symbol-button')}')`);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'symbol list');
      await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="stocks"]')}')`);
      await cdp.eval(`__t.click('${sel('search-sources')}')`);
      await cdp.waitFor(`__t.count('${sel('alpaca-remove')}') === 1`, 3000, 'the Remove keys button');
      await cdp.eval(`__t.click('${sel('alpaca-remove')}')`);
      await cdp.waitFor(`__t.count('${sel('alpaca-keys', '[data-state="off"]')}') === 1 && localStorage.getItem('openview_alpaca_keys_v1') === null`, 5000, 'Alpaca off again');
      await cdp.eval(`__t.click('${sel('sources-back')}')`);
      await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
      rows = await findRow('AAPL', '[data-ticker="AAPL"]', 'rows for AAPL');
      if (rows.some((x) => x.source === 'alpaca')) throw new Error('Alpaca rows are still listed after the keys were removed');
      await cdp.key('Escape', 'Escape', 27);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
      const stream = await cdp.eval('window.__alpacaSockets');
      const real = netSockets.filter((u) => /alpaca/.test(u)).length - realSockets;
      if (real) throw new Error(`${real} real socket(s) to Alpaca`);
      return `wrong keys refused ("${refused.trim()}"), right keys on ("${status.trim()}"); AAPL "${legendText(title)}", ${c.bars} bars of 15m in ${s15.starts.length} slots a day, 1h at ${s60.starts.map((m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`).join(' ')}, ${d1.bars} daily, ${w1.bars} weekly; ${live}; quote ${quote.price} (prev close 200)${info}, session 09:30 to 16:00 New York; SPY on ${spy.exchange}; ${calls.length} REST calls answered by the check, stream stand-in opened ${stream}x; keys removed, source off`;
    } finally {
      await cdp.send('Fetch.disable').catch(() => {});
      cdp.onFetch = prevOnEvent;
      await cdp.eval(`(() => { if (window.__realWebSocket) window.WebSocket = window.__realWebSocket; try { localStorage.removeItem('openview_alpaca_keys_v1'); } catch (e) {} return true; })()`).catch(() => {});
    }
  });

  if (vp.extras) {
    await step('spreads: a mixed-source expression (HYPERLIQUID:XMRUSDC.P/BINANCE:ZECUSDT, XMR / ZEC): one leg from Hyperliquid, one from Binance, on 3 minute bars within Hyperliquid\'s request weight; live from both sockets', async () => {
      // The Hyperliquid steps before this one spent most of its weight for the minute: wait for room for one more page.
      await cdp.waitFor(`window.__openview.net().hyperliquid.used <= 200`, 70000, "room in Hyperliquid's request budget");
      const t0 = Date.now();
      const id = '=HL:XMR/ZECUSDT';
      const text = 'HYPERLIQUID:XMRUSDC.P/BINANCE:ZECUSDT';
      await openSpreadSearch();
      await typeSearch('HYPERLIQUID:XMR');
      await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="HL:XMR"]')}') === 1`, 20000, "Hyperliquid's XMR for the operand HYPERLIQUID:XMR");
      await typeSearch(text.toLowerCase());
      await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
      await cdp.key('Enter', 'Enter', 13);
      const c = await waitChart(`c.symbol === ${js(id)} && c.bars >= 100`, 'the bars of the mixed spread');
      if (c.error) throw new Error(c.error);
      const title = await legendTitle();
      if (title.ticker !== 'XMR/ZECUSDT' || title.exchange !== 'Hyperliquid') throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
      const g = await grid(15 * 60000);
      if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
      // The closed bars against the legs' 3 minute bars (five to the bar), each asked by the check itself.
      const bars = await closedBars(3);
      const from = bars[0].timestamp;
      const res = await ownFetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin: 'XMR', interval: '3m', startTime: from, endTime: from + 45 * 60000 - 1 } }) });
      if (!res.ok) throw new Error(`Hyperliquid answered ${res.status} to the check's own request`);
      const xmr = (await res.json()).map((k) => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
      const zec = await klines('ZECUSDT', '3m', from, 15);
      let checked = 0;
      for (const b of bars) {
        const want = expectBar(xmr, zec, b.timestamp, 15 * 60000);
        // A 3 minute stretch without a trade on Hyperliquid has no candle (its last close stands in): such a bar is left out here.
        if (!want || want.n !== 5) continue;
        if (!sameBar(b, want)) throw new Error(`bar ${new Date(b.timestamp).toISOString()}: chart ${js([b.open, b.high, b.low, b.close])}, the legs' 3 minute bars give ${js(want)}`);
        checked++;
      }
      if (!checked) throw new Error(`none of the last three bars has all five 3 minute candles on both legs: ${js({ xmr: xmr.length, zec: zec.length })}`);
      const live = await liveUpdate(id, 90000, 'a live update of the mixed spread');
      const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote(${js(id)}); return q && q.price > 0 ? q : null; })()`, 20000, "the quote from Hyperliquid's and Binance's quotes");
      const lastClose = (await cdp.eval(`__t.chart('chart-1')`)).last.close;
      if (!near(quote.price, lastClose, 3)) throw new Error(`quote ${quote.price} is not the chart's ${lastClose}`);
      await cdp.eval(`__t.click('${sel('symbol-button')}')`);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 5000, 'the symbol search');
      const prefilled = await searchValue();
      if (prefilled !== text) throw new Error(`the search opens with "${prefilled}", the expression is ${text}`);
      await sleep(300);
      await shot('spread-mixed');
      const hl = netLog.filter((r) => r.host === 'api.hyperliquid.xyz' && r.t >= t0 && !r.preflight);
      await leaveSpread();
      return `${id} from "${text.toLowerCase()}": ${c.bars} bars, legend "${legendText(title)}", ${checked} closed bar(s) = the legs' 3m bars by the rule, XMR/ZEC ${bars[2].close.toFixed(4)}; ${live}; quote ${quote.price.toFixed(4)}; ${hl.length} Hyperliquid request(s), weight ${hl.reduce((sum, r) => sum + (r.w || 0), 0)}; ${requestsSince('api.binance.com', t0)} Binance requests`;
    });
  }
}
