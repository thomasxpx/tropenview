import { js, sel, sleep } from '../config.mjs';

/** The chart as it loads: candles, legend, watchlist, the Indicators dialog, the snapshot menu. */
export async function basicsSteps(ctx) {
  const { step, grabText, shot, cdp, legendTitle, legendText, vp } = ctx;
  await step('Binance candles are drawn on the canvas', async () => {
    const px = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (px.up < 40 || px.down < 40) throw new Error(`too few candle pixels: ${js(px)}`);
    return `up ${px.up}, down ${px.down} sampled pixels on ${px.canvases} canvases`;
  });

  await step('legend shows symbol, interval and exchange', async () => {
    // TradingView's status line reads "Bitcoin / TetherUS · 15 · Binance": the description, not the ticker.
    const info = await legendTitle();
    if (!info || info.ticker !== 'BTCUSDT') throw new Error(`legend ticker is ${info && info.ticker}`);
    const flat = legendText(info);
    if (info.symbol !== 'Bitcoin / TetherUS') throw new Error(`legend reads "${flat}"`);
    // At 390px TradingView keeps the description only and shows the close with its change (ref/tv/shots/45-phone-390x844.png).
    if (vp.mobile ? info.interval !== null || info.exchange !== null : info.interval !== '15' || info.exchange !== 'Binance') throw new Error(`legend reads "${flat}"`);
    if (!vp.mobile && info.dots.some((d) => d !== '"·"')) throw new Error(`the title parts are not separated by a dot: ${js(info.dots)}`);
    const ohlc = ((await cdp.eval(`__t.text('${sel('legend-ohlc')}')`)) || '').replace(/\s+/g, ' ');
    const wanted = vp.mobile ? /^C\s*[\d,]+(\.\d+)?\s*[+\u2212-][\d,.]+\s*\([+\u2212-][\d.]+%\)/ : /O\s*[\d,]+.*H\s*[\d,]+.*L\s*[\d,]+.*C\s*[\d,]+/;
    if (!wanted.test(ohlc)) throw new Error(`OHLC reads "${ohlc}"`);
    return `"${flat}" | "${ohlc}"`;
  });
  await grabText();

  // 2. Watchlist
  await step('watchlist loads with no $0 prices (PEPE and AVAX included)', async () => {
    if (vp.mobile) {
      await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
    } else if (!(await cdp.eval(`__t.count('${sel('right-panel', '[data-panel="watchlist"]')}')`))) {
      await cdp.eval(`__t.click('${sel('rail-watchlist')}')`);
    }
    // The first start adds the busiest Hyperliquid perps and the HIP-3 stocks to the default list
    // (seedDefaultList): the list is complete once that is done, and only then must every row have a price.
    await cdp.waitFor(
      `(() => { const rows = __t.watchlist(); return localStorage.getItem('openview_watchlist_hl_seeded') === '1' && rows.length >= 16 && rows.every((r) => /\\d/.test(r.last)); })()`,
      45000,
      'the seeded watchlist with a price in every row'
    );
    await sleep(800);
    const rows = await cdp.eval(`__t.watchlist()`);
    const bad = rows.filter((r) => !(parseFloat(r.last.replace(/,/g, '')) > 0));
    if (bad.length) throw new Error(`zero or missing prices: ${js(bad)}`);
    const need = ['PEPEUSDT', 'AVAXUSDT', 'HL:BTC', 'HL:ETH', 'HL:SOL', 'HL:HYPE'];
    const missing = need.filter((s) => !rows.some((r) => r.symbol === s));
    if (missing.length) throw new Error(`missing rows: ${missing.join(', ')}`);
    const hl = rows.filter((r) => r.source === 'hyperliquid');
    if (hl.length < 6) throw new Error(`only ${hl.length} Hyperliquid rows (expected the 4 defaults plus top perps by volume)`);
    const pepe = rows.find((r) => r.symbol === 'PEPEUSDT');
    const avax = rows.find((r) => r.symbol === 'AVAXUSDT');
    return `${rows.length} rows, ${hl.length} on Hyperliquid (${hl.map((r) => r.symbol.slice(3)).join(' ')}); PEPE ${pepe.last}, AVAX ${avax.last}`;
  });
  await grabText();
  await shot('watchlist');
  if (vp.mobile) {
    await cdp.eval(`__t.click('${sel('sidebar-close')}')`).catch(() => undefined);
    await sleep(300);
  }

  // 3. Indicators dialog
  await step('indicators dialog: search and add RSI', async () => {
    await cdp.eval(`__t.click('${sel('open-indicators')}')`);
    await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
    await sleep(300);
    await shot('indicators-dialog');
    await grabText();
    // The favourite star sits in the gutter left of the name: it must not be clipped by the scrolling list.
    const star = await cdp.eval(`(() => { const row = document.querySelector('${sel('indicator-row')}'); const s = row.querySelector('${sel('indicator-favourite')}').getBoundingClientRect(); const cx = s.left + s.width / 2, cy = s.top + s.height / 2; const hit = document.elementFromPoint(cx, cy); return { w: Math.round(s.width), hit: !!hit && !!hit.closest('${sel('indicator-favourite')}') }; })()`);
    if (!star.hit) throw new Error(`the favourite star is hidden behind the list's edge (${js(star)})`);
    await cdp.eval(`__t.type('${sel('indicator-search')}', 'relative strength')`);
    await cdp.waitFor(`__t.count('${sel('indicator-row')}') === 1 && __t.count('${sel('indicator-row', '[data-type="RSI"]')}') === 1`, 5000, 'RSI as the only search result');
    await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="RSI"]')} ${sel('indicator-add')}')`);
    await cdp.eval(`__t.type('${sel('indicator-search')}', 'MACD')`);
    await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="MACD"]')}') === 1`, 5000, 'MACD search result');
    await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="MACD"]')} ${sel('indicator-add')}')`);
    await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
    const text = await cdp.waitFor(
      `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="RSI"]')}'); return t && /RSI\\s*14\\s*close\\s*[\\d.]+/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
      10000,
      'RSI legend line with a value'
    );
    const macd = await cdp.waitFor(
      `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="MACD"]')}'); return t && /MACD\\s*12 26 close 9\\s*\\S*\\d/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
      10000,
      'MACD legend line with values'
    );
    return `legend lines: "${text}" and "${macd}"`;
  });
  await sleep(600);
  if (!vp.mobile) {
    await step('snapshot menu: Copy image holds the whole chart with its legends and indicator panes', async () => {
      await cdp.eval(`__t.click('${sel('snapshot-button')}')`);
      await cdp.waitFor(`__t.count('${sel('snapshot-menu')}') === 1`, 3000, 'the Chart snapshot menu');
      const rows = await cdp.eval(`[...document.querySelectorAll('${sel('snapshot-menu')} [role="menuitem"]')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
      const want = ['Download image', 'Copy image', 'Copy link', 'Open in new tab', 'Post image'];
      if (rows.length !== want.length || want.some((w, i) => !rows[i].startsWith(w))) throw new Error(`menu rows: ${js(rows)}`);
      // What Copy image hands over: the clipboard API's item on a secure page, else the tab TradingView opens instead
        // (its data: picture decoded here, not fetched: the gate's CSP allows data: pictures, not data: connections).
      await cdp.eval(`(() => {
          window.__shot = null;
          window.__stubbed = { open: window.open, write: navigator.clipboard && navigator.clipboard.write };
          const keep = (blob) => { window.__shot = blob; };
          if (window.isSecureContext && navigator.clipboard) navigator.clipboard.write = async (items) => { keep(await items[0].getType('image/png')); };
          window.open = () => { const d = document.implementation.createHTMLDocument(''); new MutationObserver(() => { const img = d.querySelector('img'); if (img) { const [head, body] = img.src.split(','); const bytes = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0)); keep(new Blob([bytes], { type: head.slice(5, head.indexOf(';')) })); } }).observe(d.body, { childList: true }); return { document: d }; };
          return true;
        })()`);
      await cdp.eval(`__t.click('${sel('snapshot-copy')}')`);
      await cdp.waitFor('window.__shot !== null', 8000, 'the chart image');
      const got = await cdp.eval(`(async () => {
          const bmp = await createImageBitmap(window.__shot);
          const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
          const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0);
          const ratio = devicePixelRatio || 1;
          const chart = document.querySelector('[data-testid="chart"]').getBoundingClientRect();
          // Light grey pixels (the legend's text colour) inside a legend line's box, moved into the image.
          const grey = (selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            const x = Math.round((r.left - chart.left + 10) * ratio), y = Math.round((r.top - chart.top + 10) * ratio);
            const d = ctx.getImageData(x, y, Math.max(1, Math.round(r.width * ratio)), Math.max(1, Math.round(r.height * ratio))).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i] > 120 && Math.abs(d[i] - d[i + 1]) < 24 && Math.abs(d[i] - d[i + 2]) < 24) n++;
            return n;
          };
          return { w: bmp.width, h: bmp.height, want: [Math.round((chart.width + 20) * ratio), Math.round((chart.height + 20) * ratio)], title: grey('${sel('legend-title-symbol')}'), rsi: grey('${sel('legend-indicator', '[data-type="RSI"]')}'), macd: grey('${sel('legend-indicator', '[data-type="MACD"]')}') };
        })()`);
      if (Math.abs(got.w - got.want[0]) > 2 || Math.abs(got.h - got.want[1]) > 2) throw new Error(`image ${got.w}x${got.h}, expected the chart with its 10px border: ${got.want.join('x')}`);
      if (got.title < 40 || got.rsi < 20 || got.macd < 20) throw new Error(`legend text missing from the image (grey pixels: title ${got.title}, RSI ${got.rsi}, MACD ${got.macd})`);
      return `${rows.length} rows; ${got.w}x${got.h} PNG with legend text (title ${got.title}, RSI ${got.rsi}, MACD ${got.macd} px)`;
    });
    await cdp.eval(`(() => { const o = window.__stubbed; if (o) { window.open = o.open; if (o.write) navigator.clipboard.write = o.write; } return true; })()`);
  }
  await shot('chart-indicators');

  if (!vp.mobile) {
    await step('Williams fractal and squeeze momentum: added, legend lines, fractal shapes on the price pane', async () => {
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 8000, 'indicators dialog');
      for (const [query, type] of [['fractal', 'FRACTALS'], ['squeeze', 'SQZMOM'], ['leledc', 'LELEDC'], ['days without', 'DAYS_NO_DROP']]) {
        await cdp.eval(`__t.type('${sel('indicator-search')}', '${query}')`);
        await cdp.waitFor(`__t.count('${sel('indicator-row', `[data-type="${type}"]`)}') === 1`, 5000, `${type} search result`);
        await cdp.eval(`__t.click('${sel('indicator-row', `[data-type="${type}"]`)} ${sel('indicator-add')}')`);
      }
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      const fractal = await cdp.waitFor(
        `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="FRACTALS"]')}'); return t && /Fractal\\s*2/.test(t) ? t.replace(/\\s+/g, ' ') : null; })()`,
        10000,
        'Fractal legend line'
      );
      const sqz = await cdp.waitFor(
        `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="SQZMOM"]')}'); return t && /SQZMOM_LB[^\\d]*20 2 20 1.5[^\\n]*\\d/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
        10000,
        'SQZMOM legend line with a value'
      );
      const leledc = await cdp.waitFor(
        `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="LELEDC"]')}'); return t && /Leledc\\s*6 30 5 5/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
        10000,
        'Leledc legend line'
      );
      const ddn = await cdp.waitFor(
        `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="DAYS_NO_DROP"]')}'); return t && /Days w\\/o drop\\s*10 0 30 High to low\\s*\\d+\\s*\\d+/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
        10000,
        'Days without a drop legend line with its values'
      );
      await sleep(500);
      await shot('chart-fractals-squeeze');
      for (const type of ['FRACTALS', 'SQZMOM', 'LELEDC', 'DAYS_NO_DROP']) {
        await cdp.eval(`(() => { const b = document.querySelector('${sel('legend-indicator', `[data-type="${type}"]`)} ${sel('legend-remove')}'); if (b) b.click(); })()`);
      }
      await cdp.waitFor(`__t.count('${sel('legend-indicator', '[data-type="FRACTALS"]')}') === 0 && __t.count('${sel('legend-indicator', '[data-type="SQZMOM"]')}') === 0 && __t.count('${sel('legend-indicator', '[data-type="LELEDC"]')}') === 0 && __t.count('${sel('legend-indicator', '[data-type="DAYS_NO_DROP"]')}') === 0`, 5000, 'all four removed');
      return `"${fractal}", "${sqz}", "${leledc}" and "${ddn}"`;
    });
  }

  if (vp.mobile) {
    await step('phone legend: the MACD row shows all its values; the row buttons come up when it is tapped', async () => {
      const row = sel('legend-indicator', '[data-type="MACD"]');
      const read = `(() => { const r = document.querySelector('${row}'); const values = r.firstElementChild; return { cut: values.scrollWidth - values.clientWidth, buttons: getComputedStyle(r.querySelector('${sel('legend-buttons')}')).display, text: values.innerText.replace(/\\s+/g, ' '), width: Math.round(r.getBoundingClientRect().width) }; })()`;
      const idle = await cdp.eval(read);
      if (idle.buttons !== 'none') throw new Error(`the row buttons are shown without a tap (display ${idle.buttons}) and take the room of the values`);
      if (idle.cut > 1) throw new Error(`the MACD values are cut off by ${idle.cut}px: "${idle.text}"`);
      if (!/MACD 12 26 close 9 \S*\d\S* \S*\d\S* \S*\d/.test(idle.text)) throw new Error(`MACD row: "${idle.text}"`);
      await cdp.eval(`document.querySelector('${row}').focus()`);
      const active = await cdp.eval(read);
      if (active.buttons === 'none') throw new Error('the row buttons do not come up when the row is focused');
      await cdp.eval(`document.activeElement && document.activeElement.blur()`);
      return `"${idle.text}" in ${idle.width}px, buttons on tap`;
    });
  }
}
