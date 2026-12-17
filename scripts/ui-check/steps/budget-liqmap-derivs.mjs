import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DERIVS } from '../box.mjs';
import { js, REPO, sel, sleep } from '../config.mjs';
import { netLog } from '../net.mjs';

/** The network budget (a paused host, a host out of reach, the idle tab), the liquidation heatmap, the derivatives block. */
export async function budgetLiqmapDerivSteps(ctx) {
  const {
    step, backToBtc, cdp, setInterval_, requestsSince, shot, grabText, D, reload, ownFetch, MARKETS_URL, vp,
  } = ctx;
  await step('network budget: a host that answers 429 is paused app-wide, says so once and gets no request until the pause ends', async () => {
    await backToBtc();
    const toasts = () => cdp.eval(`Array.from(document.querySelectorAll('${sel('toast')}')).map((t) => t.innerText.trim())`);
    const until = await cdp.eval(`window.__openview.netPause('binance')`);
    const t0 = Date.now();
    await sleep(300);
    const first = await setInterval_('30', '30m', 0).catch((err) => ({ error: err.message }));
    const errText = await cdp.waitFor(`(() => { const e = document.querySelector('${sel('chart-error')}'); return e ? e.innerText : null; })()`, 8000, 'the chart to say that Binance is paused');
    if (!/Binance asked for fewer requests/.test(errText)) throw new Error(`the chart reads "${errText}" (${js(first).slice(0, 120)})`);
    // A second try during the pause: still no request, and no second toast.
    await cdp.key('4');
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
    await cdp.eval(`__t.type('${sel('interval-input')}', '45')`);
    await cdp.key('Enter', 'Enter', 13);
    await sleep(1500);
    const sent = requestsSince('api.binance.com', t0);
    if (sent) throw new Error(`${sent} request(s) went to Binance during its pause`);
    const said = (await toasts()).filter((t) => /Binance answered 429/.test(t));
    if (said.length !== 1) throw new Error(`the pause was announced ${said.length} times: ${js(await toasts())}`);
    const status = await cdp.eval(`window.__openview.net().binance`);
    if (!(status.pausedUntil >= until - 5)) throw new Error(`net status: ${js(status)}`);
    await shot('net-paused');
    await grabText();
    await cdp.eval(`window.__openview.netResume('binance')`);
    // The refusal of the paused load is still on the chart when the next one starts: wait for bars without it.
    await cdp.key('1');
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
    await cdp.eval(`__t.type('${sel('interval-input')}', '15')`);
    await cdp.key('Enter', 'Enter', 13);
    const c = await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); return c && c.interval === '15m' && c.bars >= 100 && el.getAttribute('data-loading') === 'false' && !document.querySelector('${sel('chart-error')}') ? c : null; })()`,
      60000,
      '15m bars once Binance is open again'
    );
    return `paused ${Math.round((until - t0) / 1000)} s: chart "${errText.trim().slice(0, 90)}", toast "${said[0].slice(0, 70)}…" once, 0 requests to Binance; resumed: ${c.bars} bars`;
  });

  // 5d. The liquidation heatmap (Coinglass style), estimated from open interest (src/shared/liqmap.ts).
  {
    const liq = await import(pathToFileURL(path.join(REPO, 'src/shared/liqmap.ts')).href);
    const LIQ_ROW = sel('legend-indicator', '[data-type="LIQUIDATION_HEATMAP"]');
    const liqReady = (label, ms = 30000) =>
      cdp.waitFor(`(() => { const c = __t.chart('chart-1'); const s = c && c.liqmap; return s && s.info && s.info.status === 'ready' && s.shown && s.cells > 0 && s.painted.cols > 0 && s.painted.rows > 0 ? s : null; })()`, ms, label);
    // The legend without the crosshair's reading: the pointer is taken off the chart first.
    const liqLegend = async () => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await sleep(150);
      return ((await cdp.eval(`__t.text('${LIQ_ROW}')`)) || '').replace(/\s+/g, ' ').trim();
    };
    // Binance futures is read by the details panel's derivatives block too, which is on screen beside the chart on a
    // desktop: mark price and open interest every five minutes, a day of hourly rows and the ratios once an hour.
    // Those are not the map's requests (the map asks for the history of open interest alone, 500 rows a request).
    const blockAsks = (url) =>
      /\/fapi\/v1\/(premiumIndex|openInterest|fundingInfo)\b/.test(url) ||
      /\/futures\/data\/(globalLongShortAccountRatio|topLongShortPositionRatio)\?/.test(url) ||
      new RegExp(`/futures/data/openInterestHist\\?symbol=[^&]+&period=1h&limit=${DERIVS.DERIVS_HISTORY_ROWS}$`).test(url);
    const fapiAll = (t) => netLog.filter((r) => r.host === 'fapi.binance.com' && r.t >= t && !r.preflight);
    const fapi = (t) => fapiAll(t).filter((r) => !blockAsks(r.url));
    const liqBars = () => cdp.eval(`window.__openview.barsOf('chart-1').map((b) => [b.timestamp, b.high, b.low, b.close])`);
    const liqAt = (index, price) => cdp.eval(`window.__openview.liqAt('chart-1', ${index}, ${price})`);
    const liqSettings = async (change) => {
      await cdp.eval(`__t.click('${LIQ_ROW} ${sel('legend-settings')}')`);
      await cdp.waitFor(`__t.count('${sel('indicator-settings')}') === 1 && __t.count('${sel('indicator-settings')} ${sel('settings-bool')}') >= 1`, 5000, "the heatmap's settings dialog");
      const out = await change();
      await cdp.eval(`__t.click('${sel('settings-ok')}')`);
      await cdp.waitFor(`__t.count('${sel('indicator-settings')}') === 0`, 3000, 'the settings dialog to close');
      return out;
    };
    /** The heatmap's Style input (the first select of its settings): "Bands and profile" or "Heatmap (Coinglass)". */
    const liqStyle = (label) =>
      liqSettings(async () => {
        const box = `${sel('indicator-settings')} ${sel('settings-select')}[data-value^="Bands"], ${sel('indicator-settings')} ${sel('settings-select')}[data-value^="Heatmap"]`;
        await cdp.eval(`__t.click(${js(box)})`);
        await cdp.waitFor(`[...document.querySelectorAll('${sel('select-option')}')].some((o) => o.innerText.trim() === ${js(label)})`, 3000, `the ${label} option`);
        await cdp.eval(`[...document.querySelectorAll('${sel('select-option')}')].find((o) => o.innerText.trim() === ${js(label)}).click()`);
        await cdp.waitFor(`document.querySelector(${js(box)}).getAttribute('data-value') === ${js(label)}`, 3000, `Style ${label}`);
      });
    let liqOn = false;

    await step("liquidation heatmap: added from the Indicators dialog on BTCUSDT 1h, drawn under the bars from Binance futures' open interest (two requests); the legend names the source and its history, the scale its largest cluster; a cell has its colour on the canvas and the crosshair reads its size", async () => {
      await backToBtc();
      const h1 = await setInterval_('1h', '1h', 300);
      if (h1.error) throw new Error(`BTCUSDT 1h: ${h1.error}`);
      const t0 = Date.now();
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'liquidation heatmap')`);
      await cdp.waitFor(`__t.count('${sel('indicator-row')}') === 1 && __t.count('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')}') === 1`, 5000, 'the heatmap as the only search result');
      await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')} ${sel('indicator-add')}')`);
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      liqOn = true;
      const s = await liqReady('the heatmap on BTCUSDT 1h');
      await sleep(400);
      await shot('liqmap');
      await grabText();
      const legend = await liqLegend();
      const days = /^Liq heatmap Binance BTCUSDT\.P OI · (\d+)d$/.exec(legend);
      if (!days || Number(days[1]) < 20) throw new Error(`legend line: "${legend}"`);
      // The history is two requests (500 rows each at most; Binance keeps 30 days), both for the hourly series.
      const first = fapi(t0);
      if (first.length !== 2 || !first.every((r) => /openInterestHist\?symbol=BTCUSDT&period=1h&limit=500/.test(r.url))) throw new Error(`requests to Binance futures: ${js(first.map((r) => r.url))}`);
      if (!(s.cols >= 400 && s.rows >= 100 && s.max > 0 && s.totals.opened > 0 && s.totals.liquidated > 0)) throw new Error(`the field: ${js({ cols: s.cols, rows: s.rows, max: s.max, totals: s.totals })}`);
      const layout = await cdp.eval(`(() => { const c = __t.chart('chart-1'); const r = document.querySelector('${sel('chart')}').getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, main: c.paneLayout.heights[0] }; })()`);
      let scaleText = 'pane too low for the scale';
      if (layout.main >= 280) {
        const scale = await cdp.eval(`(() => { const el = document.querySelector('${sel('liqmap-scale')}'); return el ? { text: el.innerText.replace(/\\s+/g, ' ').trim(), max: Number(el.getAttribute('data-max')) } : null; })()`);
        if (!scale || !/^\$[\d.]+[KMB]? 0$/.test(scale.text) || Math.abs(scale.max - s.max) > 1) throw new Error(`colour scale: ${js(scale)} for a largest cell of ${s.max}`);
        scaleText = `scale "${scale.text}"`;
      }
      // A cell of the map on a closed bar that did not trade there: its pixel is the scale's colour over the pane's background.
      const bg = (() => {
        const m = /^#([0-9a-f]{6})$/i.exec(s.background) || null;
        if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
        const rgb = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(s.background);
        return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : [0, 0, 0];
      })();
      const colourOf = (usd) => {
        const [r, g, b, a] = liq.liqColor(Math.max(1, Math.round(liq.liqLevel(usd, s.max) * 255)) / 255);
        return [r, g, b].map((c, i) => Math.round(c * a + bg[i] * (1 - a)));
      };
      // The hottest buckets of a few closed bars in view, above the volume bars, clear of their own bar's range, each
      // hotter than the three buckets on either side (the crosshair reads the largest within two pixels of it).
      const bars = await liqBars();
      const cells = await cdp.eval(
        `(() => {
            const o = window.__openview;
            const all = o.barsOf('chart-1');
            const n = all.length;
            const out = [];
            const why = { columns: 0, filled: 0, clearOfBar: 0, peaks: 0, ys: [] };
            for (const index of [n - 2, n - 4, n - 7, n - 12, n - 20]) {
              const col = o.liqColumn('chart-1', index);
              if (!col) continue;
              why.columns++;
              const b = all[index];
              const v = col.values;
              const found = [];
              for (let row = 3; row < v.length - 3; row++) {
                const usd = v[row];
                if (!(usd > 0)) continue;
                why.filled++;
                const price = col.priceMin + (row + 0.5) * col.step;
                if (price <= b.high * 1.002 && price >= b.low * 0.998) continue;
                why.clearOfBar++;
                let peak = true;
                for (let k = -3; k <= 3; k++) if (k !== 0 && v[row + k] >= usd) peak = false;
                if (peak) found.push({ index, price, usd });
              }
              found.sort((x, y) => y.usd - x.usd);
              why.peaks += found.length;
              // The hottest that are in view. (The hottest of all can lie far outside the pane: in a quiet market a phone
              // shows a narrow range of prices, and the big clusters sit thousands of dollars above it.)
              let inView = 0;
              for (const c of found) {
                const p = o.pixelOf('chart-1', index, c.price);
                if (why.ys.length < 12) why.ys.push(p ? Math.round(p.y) : null);
                if (!p || !(p.y > ${layout.top + 44} && p.y < ${layout.top + layout.main * 0.7})) continue;
                out.push({ ...c, x: Math.round(p.x), y: Math.round(p.y) });
                if (++inView >= 40) break;
              }
            }
            window.__liqWhy = { ...why, band: [${Math.round(layout.top + 44)}, ${Math.round(layout.top + layout.main * 0.7)}] };
            return out.sort((x, y) => y.usd - x.usd).slice(0, 12);
          })()`
      );
      // A bucket may be one or two pixels high: the pixel at its middle, or the one over or under it.
      const pixelsAt = (x, y) =>
        cdp.eval(
          `(() => { const out = []; for (const c of document.elementsFromPoint(${x}, ${y})) { if (c.tagName !== 'CANVAS') continue; const r = c.getBoundingClientRect(); for (const dy of [0, -1, 1]) { try { const d = c.getContext('2d').getImageData(Math.floor((${x} - r.left) * c.width / r.width), Math.floor((${y} + dy - r.top) * c.height / r.height), 1, 1).data; out.push([d[0], d[1], d[2], d[3], dy]); } catch (e) {} } } return out; })()`
        );
      let seen = null;
      const tried = [];
      for (const cell of cells) {
        const want = colourOf(cell.usd);
        const got = await pixelsAt(cell.x, cell.y);
        const hit = got.find((px) => px[3] > 250 && want.every((c, i) => Math.abs(c - px[i]) <= 16));
        tried.push({ index: cell.index, price: cell.price, usd: Math.round(cell.usd), want, got: got.filter((px) => px[3] > 0) });
        if (hit) {
          seen = { index: cell.index, v: { usd: cell.usd, price: cell.price, side: cell.price < bars[cell.index][3] ? 'long' : 'short' }, p: { x: cell.x, y: cell.y + hit[4] }, want };
          break;
        }
      }
      if (!seen) throw new Error(`no cell of the map has its colour on the canvas: ${js(tried.slice(0, 4))} (${cells.length} cells in view, background ${s.background}, largest cell ${s.max}, painted ${js(s.painted)}; the five bars looked at: ${js(await cdp.eval('window.__liqWhy'))})`);
      let hoverText = 'no pointer on a phone';
      if (!vp.mobile) {
        await D.move(Math.round(seen.p.x), Math.round(seen.p.y));
        const hover = await cdp.waitFor(
          `(() => { const el = document.querySelector('${LIQ_ROW} ${sel('legend-liq-value')}'); return el ? { text: el.innerText.trim(), usd: Number(el.getAttribute('data-usd')), side: el.getAttribute('data-side') } : null; })()`,
          5000,
          'the size under the crosshair in the legend'
        );
        await D.move(6, 6);
        if (!/^(Longs|Shorts) \$[\d.]+[KMB]? at [\d,.]+$/.test(hover.text) || Math.abs(hover.usd - seen.v.usd) > 1 || hover.side !== seen.v.side) throw new Error(`under the crosshair: ${js(hover)}, the cell holds ${js(seen.v)}`);
        hoverText = `crosshair on it: "${hover.text}"`;
      }
      // On the logarithmic scale the buckets are no longer of one height: the same cell is still drawn at its price.
      let logText = 'no log switch here';
      if (await cdp.eval(`(() => { const b = document.querySelector('${sel('scale-log')}'); return !!b && b.getClientRects().length > 0; })()`)) {
        // A price halfway between the cell and the bar's close: a cell at the top or bottom of the fitted range sits at the
        // same height on both scales (both map the range's ends alike), the halfway price never does.
        const midPrice = (seen.v.price + bars[seen.index][3]) / 2;
        const midBefore = await cdp.eval(`window.__openview.pixelOf('chart-1', ${seen.index}, ${midPrice})`);
        await cdp.eval(`__t.click('${sel('scale-log')}')`);
        try {
          await cdp.waitFor(`__t.chart('chart-1').scale === 'log'`, 3000, 'the logarithmic scale');
          await sleep(500);
          const at = await cdp.eval(`window.__openview.pixelOf('chart-1', ${seen.index}, ${seen.v.price})`);
          const got = at ? await pixelsAt(Math.round(at.x), Math.round(at.y)) : [];
          const midAfter = await cdp.eval(`window.__openview.pixelOf('chart-1', ${seen.index}, ${midPrice})`);
          const moved = !!at && (Math.abs(at.y - seen.p.y) >= 0.5 || (!!midBefore && !!midAfter && Math.abs(midAfter.y - midBefore.y) >= 0.5));
          if (!at || !moved || !got.some((px) => px[3] > 250 && seen.want.every((c, i) => Math.abs(c - px[i]) <= 16))) throw new Error(`on the logarithmic scale the cell of ${seen.v.price} is at ${js(at)} (it was at y ${seen.p.y}) and the canvas has ${js(got)} there, expected rgb(${seen.want.join(', ')})`);
          logText = `on the log scale it moves from y ${Math.round(seen.p.y)} to ${Math.round(at.y)} and keeps its colour`;
        } finally {
          await cdp.eval(`__t.click('${sel('scale-log')}')`);
          await cdp.waitFor(`__t.chart('chart-1').scale !== 'log'`, 3000, 'the scale back to regular').catch(() => {});
        }
      }
      return `legend "${legend}"; ${s.cols} bars x ${s.rows} buckets of ${s.step}, largest cell ${liq.formatUsdCompact(s.max)}, ${s.clusters.length} level lines (${s.painted.levels} in view); ${scaleText}; 2 requests to fapi.binance.com; cell at bar ${seen.index}, ${seen.v.price}: ${liq.formatUsdCompact(seen.v.usd)} drawn rgb(${seen.want.join(', ')}); ${hoverText}; ${logText}`;
    });

    await step("liquidation heatmap: 4h, back to 1h and a reload ask Binance for no history again (the hourly series is kept); with the perpetual option off a spot symbol reads \"No open interest for this symbol\"", async () => {
      if (!liqOn) throw new Error('the heatmap was not added');
      const t1 = Date.now();
      // Where the derivatives block is on screen, its numbers fall due now, on purpose: it reads Binance futures in
      // the middle of this step, and none of that is the map asking for its history again. (Left to chance, its
      // five-minute reading fell into this step in one run of two and was counted as the map's.)
      const blockShown = await cdp.eval(`(() => { const b = document.querySelector('${sel('details-derivs')}'); if (!b || b.getAttribute('data-state') !== 'ready') return false; window.__openview.derivsAge(301000); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
      const h4 = await setInterval_('4h', '4h', 300);
      if (h4.error) throw new Error(`4h: ${h4.error}`);
      const s4 = await liqReady('the heatmap on 4h');
      const legend4 = await liqLegend();
      const h1 = await setInterval_('1h', '1h', 300);
      if (h1.error) throw new Error(`back on 1h: ${h1.error}`);
      await liqReady('the heatmap back on 1h');
      await reload();
      await liqReady('the heatmap after a reload');
      // A sample that fell due meanwhile (the top of an hour) is one request for the rows since; never the history.
      const again = fapi(t1);
      if (again.length > 1 || again.some((r) => !/startTime=/.test(r.url))) throw new Error(`requests after the first load: ${js(again.map((r) => r.url))}`);
      const blockAsked = fapiAll(t1).filter((r) => blockAsks(r.url));
      if (blockShown && blockAsked.length === 0) throw new Error('the derivatives block, made due, read nothing from Binance futures during the step: the step proves nothing about telling its requests from the map\'s');
      if (!/^Liq heatmap Binance BTCUSDT\.P OI · \d+d$/.test(legend4)) throw new Error(`4h legend: "${legend4}"`);
      // Settings, TradingView's dialog: the inputs of the model.
      const t2 = Date.now();
      const inputs = await liqSettings(async () => {
        const counts = await cdp.eval(`({ numbers: __t.count('${sel('indicator-settings')} ${sel('settings-input')}'), selects: __t.count('${sel('indicator-settings')} ${sel('settings-select')}'), checks: __t.count('${sel('indicator-settings')} ${sel('settings-bool')}'), text: document.querySelector('${sel('indicator-settings')}').innerText })`);
        await shot('liqmap-settings');
        await cdp.eval(`__t.click('${sel('indicator-settings')} ${sel('settings-bool')}')`);
        return counts;
      });
      if (inputs.numbers !== 14 || inputs.selects !== 3 || inputs.checks !== 1 || !/Style\s*Bands and profile/.test(inputs.text) || !/Tier 4: leverage/.test(inputs.text) || !/Tier 4: maint\. margin \(%\)/.test(inputs.text) || !/Liquidation levels/.test(inputs.text)) throw new Error(`the settings dialog: ${js({ ...inputs, text: inputs.text.slice(0, 200) })}`);
      const note = await cdp.waitFor(`(() => { const el = document.querySelector('${LIQ_ROW} ${sel('legend-unavailable')}'); return el ? el.innerText.trim() : null; })()`, 5000, 'the note on a spot symbol without the option');
      const off = await cdp.eval(`__t.chart('chart-1').liqmap`);
      if (note !== 'No open interest for this symbol' || (off && off.shown)) throw new Error(`without the option: "${note}", state ${js(off)}`);
      if (await cdp.eval(`__t.count('${sel('liqmap-scale')}')`)) throw new Error('the colour scale stays without a map');
      await liqSettings(() => cdp.eval(`__t.click('${sel('indicator-settings')} ${sel('settings-bool')}')`));
      await liqReady('the heatmap with the option on again');
      const more = fapi(t2);
      if (more.length > 1 || more.some((r) => !/startTime=/.test(r.url))) throw new Error(`requests for the option: ${js(more.map((r) => r.url))}`);
      return `4h: "${legend4}", ${s4.cols} bars; 1h again and a reload: ${again.length + more.length} request(s) of the map to fapi.binance.com in all${blockShown ? ` (and ${blockAsked.length} of the derivatives block, made due meanwhile)` : ''}; settings: ${inputs.numbers} numbers, ${inputs.selects} selects, 1 switch; switch off: "${note}", on again: drawn from what is kept`;
    });

    await step('liquidation heatmap, staged open interest that rises once: each tier puts its share at its liquidation price, and a bucket is empty from the first bar that trades through it', async () => {
      if (!liqOn) throw new Error('the heatmap was not added');
      // The model's history is what the Coinglass style draws (the bands keep only the levels still open).
      await liqStyle('Heatmap (Coinglass)');
      const H = 3600e3;
      const TIERS = [[10, 0.3], [25, 0.3], [50, 0.25], [100, 0.15]];
      const MMR = 0.005;
      const before = await liqBars();
      // 1000 contracts open over the bar 150 bars before the last one; open interest is flat before and after.
      const k = before.length - 151;
      const tk = before[k][0];
      const asked = [];
      const prevOnFetch = cdp.onFetch;
      cdp.onFetch = (params) => {
        const u = new URL(params.request.url);
        asked.push(u.search);
        const rows = [];
        if (!u.searchParams.get('endTime')) {
          const newest = Math.floor(Date.now() / H) * H;
          const since = Number(u.searchParams.get('startTime')) || 0;
          for (let t = newest - 499 * H; t <= newest; t += H) if (t >= since) rows.push({ symbol: 'BTCUSDT', sumOpenInterest: t > tk ? '101000' : '100000', sumOpenInterestValue: '0', timestamp: t });
        }
        return cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'access-control-allow-origin', value: '*' }, { name: 'content-type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(rows)).toString('base64'),
        });
      };
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://fapi.binance.com/*' }] });
      try {
        // The kept series is forgotten and the indicator switched off and on: its open interest is now the staged one.
        await cdp.eval(`window.__openview.oiForget()`);
        await cdp.eval(`__t.click('${LIQ_ROW} ${sel('legend-eye')}')`);
        await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && !c.liqmap; })()`, 5000, 'the heatmap hidden');
        await cdp.eval(`__t.click('${LIQ_ROW} ${sel('legend-eye')}')`);
        const s = await liqReady('the heatmap over the staged open interest');
        if (!asked.length) throw new Error('the staged open interest was not asked for');
        const bars = await liqBars();
        // The last closed bar: the one still open moves under the check.
        const end = bars.length - 2;
        const [, hk, lk, ck] = bars[k];
        const entry = (hk + lk + ck) / 3;
        const rowOf = (p) => Math.min(s.rows - 1, Math.max(0, Math.floor((p - s.priceMin) / s.step)));
        const same = (v, usd, side) => v && Math.abs(v.usd - usd) <= usd * 1e-4 && v.side === side;
        const lines = [];
        let placed = 0;
        let cleared = 0;
        let sum = 0;
        const open_ = [];
        const gone_ = [];
        for (const [lev, weight] of TIERS) {
          for (const side of ['long', 'short']) {
            const level = side === 'long' ? entry * (1 - 1 / lev + MMR) : entry * (1 + 1 / lev - MMR);
            const usd = 1000 * entry * 0.5 * weight;
            const row = rowOf(level);
            const mid = s.priceMin + (row + 0.5) * s.step;
            // A level the bar itself closed beyond holds nothing.
            if (side === 'long' ? !(level < ck) : !(level > ck)) {
              if (await liqAt(k, mid)) throw new Error(`${lev}x ${side}s at ${level.toFixed(1)}: the bar closed beyond it at ${ck}, yet the bucket holds ${js(await liqAt(k, mid))}`);
              lines.push(`${lev}x ${side}s: dead within their bar`);
              continue;
            }
            placed += 1;
            sum += usd;
            // The check's own reading of the bars: the first later bar whose range, or step from the close before it, reaches the bucket.
            let through = -1;
            for (let i = k + 1; i <= end; i++) {
              const lo = Math.min(bars[i][2], bars[i - 1][3]);
              const hi = Math.max(bars[i][1], bars[i - 1][3]);
              if (rowOf(lo) <= row && row <= rowOf(hi)) {
                through = i;
                break;
              }
            }
            const at = await liqAt(k, mid);
            if (!same(at, usd, side)) throw new Error(`${lev}x ${side}s: ${js(at)} in the bucket of ${level.toFixed(1)} at their bar, expected ${usd.toFixed(0)} USD`);
            (through > 0 ? gone_ : open_).push({ mid, usd, side });
            if (through > 0) {
              cleared += 1;
              const [alive, gone, last] = [await liqAt(through - 1, mid), await liqAt(through, mid), await liqAt(end, mid)];
              if (!same(alive, usd, side) || gone || last) throw new Error(`${lev}x ${side}s at ${level.toFixed(1)}, traded through by bar ${through} (low ${bars[through][2]}, high ${bars[through][1]}): before ${js(alive)}, at it ${js(gone)}, at the end ${js(last)}`);
              lines.push(`${lev}x ${side}s ${level.toFixed(0)}: cleared ${through - k} bars on`);
            } else {
              const last = await liqAt(end, mid);
              if (!same(last, usd, side)) throw new Error(`${lev}x ${side}s at ${level.toFixed(1)}, never traded through: ${js(last)} at the end, expected ${usd.toFixed(0)} USD`);
              lines.push(`${lev}x ${side}s ${level.toFixed(0)}: alive`);
            }
          }
        }
        if (Math.abs(s.totals.opened - sum) > sum * 1e-6) throw new Error(`the model opened ${s.totals.opened} USD, the levels add up to ${sum}`);
        if (!cleared) throw new Error(`no level was traded through in 150 bars: ${lines.join('; ')}`);
        // Bands and profile, over the same staged open interest: a level traded through is on no bar at all; an open one
        // runs from its bar to the last at its size, and nothing before its bar.
        await liqStyle('Bands and profile');
        await liqReady('the bands over the staged open interest');
        await cdp.waitFor(`!window.__openview.liqAt('chart-1', ${k}, ${gone_[0].mid})`, 8000, 'the bands drawn in place of the field');
        for (const g of gone_) for (const i of [k, end]) if (await liqAt(i, g.mid)) throw new Error(`bands: the level of ${g.mid.toFixed(1)} was traded through, yet bar ${i} shows ${js(await liqAt(i, g.mid))}`);
        for (const o of open_) {
          const [first, last, earlier] = [await liqAt(k, o.mid), await liqAt(end, o.mid), await liqAt(k - 1, o.mid)];
          if (!same(first, o.usd, o.side) || !same(last, o.usd, o.side) || earlier) throw new Error(`bands: the open level of ${o.mid.toFixed(1)} reads ${js(first)} at its bar, ${js(last)} at the end, ${js(earlier)} the bar before`);
        }
        const drawn = await cdp.eval(`__t.chart('chart-1').liqmap.painted`);
        // The profile has a bar for every open level in the pane's price range (a phone's range can hold none of them).
        const inPane = await cdp.eval(`(() => { const r = document.querySelector('${sel('chart')}').getBoundingClientRect(); const h = __t.chart('chart-1').paneLayout.heights[0]; return ${js(open_.map((o) => o.mid))}.filter((m) => { const p = window.__openview.pixelOf('chart-1', ${end}, m); return p && p.y > r.top && p.y < r.top + h; }).length; })()`);
        if (inPane > 0 && !(drawn.profile >= inPane)) throw new Error(`bands: ${inPane} open level(s) in the pane, ${drawn.profile} profile bar(s) (${js(drawn)})`);
        return `1000 contracts at ${entry.toFixed(1)} (bar ${k} of ${bars.length}): ${placed} levels, ${cleared} cleared by the bar that traded through them; ${lines.join('; ')}; as bands: ${open_.length} open from their bar on, ${gone_.length} gone everywhere, profile ${drawn.profile} bar(s) for ${inPane} in the pane`;
      } finally {
        await cdp.send('Fetch.disable').catch(() => {});
        cdp.onFetch = prevOnFetch;
        await cdp.eval(`window.__openview.oiForget()`).catch(() => {});
      }
    });

    await step("liquidation heatmap: removed again; the box records Hyperliquid's open interest every 5 minutes", async () => {
      if (liqOn) {
        await cdp.eval(`(() => { const b = document.querySelector('${LIQ_ROW} ${sel('legend-remove')}'); if (b) b.click(); })()`);
        await cdp.waitFor(`__t.count('${LIQ_ROW}') === 0 && !__t.chart('chart-1').liqmap`, 5000, 'the heatmap gone');
      }
      const back = await setInterval_('15', '15m', 300);
      if (back.error) throw new Error(`back on 15m: ${back.error}`);
      const hl = await (await ownFetch(`${MARKETS_URL}/api/oi/hl?coin=BTC&period=3600000`)).json();
      const status = await (await ownFetch(`${MARKETS_URL}/api/oi/status`)).json();
      if (!hl.recording || hl.every !== 300000 || !hl.watched || !(hl.samples >= 1) || !(hl.rows.length >= 1) || !(hl.rows[hl.rows.length - 1][1] > 0)) throw new Error(`the box's recording of BTC: ${js({ ...hl, rows: hl.rows.slice(-2) })}`);
      if (Date.now() - hl.last > 12 * 60000) throw new Error(`the last sample is ${Math.round((Date.now() - hl.last) / 60000)} min old (one is due every 5)`);
      return `BTC: ${hl.samples} samples since ${new Date(hl.first).toISOString().slice(0, 16)}Z, the last ${Math.round((Date.now() - hl.last) / 1000)} s ago, ${hl.rows[hl.rows.length - 1][1]} contracts; the box watches ${status.watched.length} coins with ${status.hlRequests} requests to Hyperliquid since its start`;
    });
  }

  if (!vp.mobile) {
    await step("details pane, derivatives: open interest over four venues with its change and shares, funding averaged by open interest and annualised by each venue's interval, accounts long against short; one request per venue and number, none within 5 minutes, the hourly ones not again on a refresh", async () => {
      await backToBtc();
      const H = 3600e3;
      const BLOCK = sel('details-derivs');
      // What the venues answer (the check stands in for them). Open interest: Binance 50 000 contracts at 60 000 =
      // $3.0B, Bybit $1.2B, OKX $0.6B, Hyperliquid 20 000 at 60 000 = $1.2B: $6.0B. An hour ago $5.88B, a day ago $5.0B.
      const stage = { binanceContracts: 50000 };
      /** Hourly rows that end a minute ago: `recent` over the last 20 hours, `old` before. */
      const hourly = (make) => Array.from({ length: 26 }, (_, i) => make(Date.now() - 60000 - (25 - i) * H, 25 - i < 20));
      const asked = [];
      const answers = {
        'fapi.binance.com/fapi/v1/premiumIndex': () => ({ symbol: 'BTCUSDT', markPrice: '60000', lastFundingRate: '0.0001', nextFundingTime: Date.now() + H, time: Date.now() }),
        'fapi.binance.com/fapi/v1/openInterest': () => ({ symbol: 'BTCUSDT', openInterest: String(stage.binanceContracts), time: Date.now() }),
        'fapi.binance.com/futures/data/openInterestHist': () => hourly((t, recent) => ({ symbol: 'BTCUSDT', sumOpenInterest: '48000', sumOpenInterestValue: recent ? '2880000000' : '2400000000', timestamp: t })),
        'fapi.binance.com/futures/data/globalLongShortAccountRatio': () => [{ symbol: 'BTCUSDT', longAccount: '0.7000', shortAccount: '0.3000', longShortRatio: '2.3333', timestamp: Date.now() - 60000 }],
        'fapi.binance.com/futures/data/topLongShortPositionRatio': () => [{ symbol: 'BTCUSDT', longAccount: '0.6000', shortAccount: '0.4000', longShortRatio: '1.5', timestamp: Date.now() - 60000 }],
        // Every perpetual on its usual 8 hours.
        'fapi.binance.com/fapi/v1/fundingInfo': () => [],
        // Bybit pays every 4 hours here: 0.02 % then is 43.8 % a year.
        'api.bybit.com/v5/market/tickers': () => ({ retCode: 0, retMsg: 'OK', result: { category: 'linear', list: [{ symbol: 'BTCUSDT', lastPrice: '60000', markPrice: '60000', prevPrice1h: '60000', prevPrice24h: '50000', openInterest: '20000', openInterestValue: '1200000000', fundingRate: '0.0002', fundingIntervalHour: '4', nextFundingTime: String(Date.now() + H) }] } }),
        // 24 000 contracts a day ago at 50 000 are the same $1.2B.
        'api.bybit.com/v5/market/open-interest': () => ({ retCode: 0, retMsg: 'OK', result: { symbol: 'BTCUSDT', category: 'linear', list: hourly((t, recent) => ({ openInterest: recent ? '20000' : '24000', timestamp: String(t) })).reverse() } }),
        'api.bybit.com/v5/market/account-ratio': () => ({ retCode: 0, retMsg: 'OK', result: { list: [{ symbol: 'BTCUSDT', buyRatio: '0.6000', sellRatio: '0.4000', timestamp: String(Date.now() - 60000) }] } }),
        'www.okx.com/api/v5/public/open-interest': () => ({ code: '0', msg: '', data: [{ instId: 'BTC-USDT-SWAP', instType: 'SWAP', oi: '1000000', oiCcy: '10000', oiUsd: '600000000', ts: String(Date.now()) }] }),
        // One reading of the clock for both times: two readings a millisecond apart made the interval "8.000000277777778 h".
        'www.okx.com/api/v5/public/funding-rate': () => {
          const now = Date.now();
          return { code: '0', msg: '', data: [{ instId: 'BTC-USDT-SWAP', fundingRate: '-0.0001', fundingTime: String(now + H), nextFundingTime: String(now + 9 * H) }] };
        },
        // The box's part: OKX's hours in coins and dollars with one account long per account short, Hyperliquid's recording with its mark.
        '/api/oi/okx-derivs': () => ({ instId: 'BTC-USDT-SWAP', oi: hourly((t, recent) => [t, 10000, recent ? 600e6 : 500e6]), ratio: [Date.now() - 60000, 1], none: false }),
        '/api/oi/hl': () => ({ coin: 'BTC', period: H, rows: hourly((t, recent) => [t, recent ? 20000 : 15000, 60000]), watched: true, recording: true, every: 300000 }),
      };
      const prevOnFetch = cdp.onFetch;
      cdp.onFetch = async (params) => {
        const u = new URL(params.request.url);
        const pass = () => cdp.send('Fetch.continueRequest', { requestId: params.requestId });
        const fulfil = (body) =>
          cdp.send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'access-control-allow-origin', value: '*' }, { name: 'content-type', value: 'application/json' }],
            body: Buffer.from(JSON.stringify(body)).toString('base64'),
          });
        if (params.request.method !== 'GET' && params.request.method !== 'POST') return pass();
        if (u.host === 'api.hyperliquid.xyz') {
          // Hyperliquid's real answer for every coin (the rest of the page reads it too), with BTC's numbers set.
          let post = null;
          try {
            post = JSON.parse(params.request.postData || 'null');
          } catch {
            /* not a query of ours */
          }
          if (!post || post.type !== 'metaAndAssetCtxs' || post.dex || params.responseStatusCode !== 200) return pass();
          const got = await cdp.send('Fetch.getResponseBody', { requestId: params.requestId });
          const data = JSON.parse(got.base64Encoded ? Buffer.from(got.body, 'base64').toString('utf8') : got.body);
          const i = data[0].universe.findIndex((x) => x.name === 'BTC');
          if (i < 0) return pass();
          Object.assign(data[1][i], { openInterest: '20000', markPx: '60000', funding: '0.00001' });
          asked.push('api.hyperliquid.xyz metaAndAssetCtxs');
          return fulfil(data);
        }
        const box = u.pathname.startsWith('/api/oi/');
        const name = box ? u.pathname : `${u.host}${u.pathname}`;
        const mine = box ? (u.pathname === '/api/oi/okx-derivs' && u.searchParams.get('instId') === 'BTC-USDT-SWAP') || (u.pathname === '/api/oi/hl' && u.searchParams.get('coin') === 'BTC' && u.searchParams.get('px') === '1') : /fundingInfo$/.test(u.pathname) || u.searchParams.get('symbol') === 'BTCUSDT' || u.searchParams.get('instId') === 'BTC-USDT-SWAP';
        if (!answers[name] || !mine) return pass();
        asked.push(name);
        return fulfil(answers[name]());
      };
      await cdp.send('Fetch.enable', {
        patterns: [
          { urlPattern: 'https://fapi.binance.com/*' },
          { urlPattern: 'https://api.bybit.com/v5/market/*' },
          { urlPattern: 'https://www.okx.com/api/v5/public/*' },
          { urlPattern: '*/api/oi/*' },
          { urlPattern: 'https://api.hyperliquid.xyz/info', requestStage: 'Response' },
        ],
      });
      const read = (label, cond = 'true') =>
        cdp.waitFor(
          `(() => { const root = document.querySelector('${BLOCK}'); if (!root || root.getAttribute('data-coin') !== 'BTC' || root.getAttribute('data-state') !== 'ready') return null; const t = (id) => { const el = root.querySelector('[data-testid="' + id + '"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null; }; const tone = (id) => { const el = root.querySelector('[data-testid="' + id + '"]'); return el ? (el.classList.contains('tv-dt-up') ? 'up' : el.classList.contains('tv-dt-down') ? 'down' : '') : null; }; const bar = (id) => { const b = root.querySelector('[data-testid="' + id + '"] .tv-dt-ls'); const f = b && b.firstElementChild; return f ? { share: f.getBoundingClientRect().width / b.getBoundingClientRect().width, long: getComputedStyle(f).backgroundColor, short: getComputedStyle(b).backgroundColor } : null; }; const segs = Array.from(root.querySelectorAll('.tv-dt-venues > span')).map((el) => el.getBoundingClientRect().width); const d = { at: Number(root.getAttribute('data-read-at')), note: t('derivs-note'), oi: t('derivs-oi'), h1: t('derivs-oi-1h'), h1Tone: tone('derivs-oi-1h'), h24: t('derivs-oi-24h'), venues: Array.from(root.querySelectorAll('[data-testid="derivs-venue"]')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim()), segs, funding: t('derivs-funding'), fundingTone: tone('derivs-funding'), annual: t('derivs-funding-annual'), accounts: t('derivs-accounts'), accountsBar: bar('derivs-accounts'), top: t('derivs-top'), topBar: bar('derivs-top'), titles: Array.from(root.querySelectorAll('[title]')).map((el) => el.getAttribute('title')) }; return (${cond}) ? d : null; })()`,
          30000,
          label
        );
      try {
        // A page that kept nothing: the block reads the venues once the symbol has settled.
        await cdp.eval(`window.__openview.derivsForget()`);
        await reload();
        const d = await read('the derivatives of BTC from the staged venues');
        await cdp.eval(`(() => { document.querySelector('${BLOCK}').scrollIntoView({ block: 'start' }); return true; })()`);
        await shot('details-derivs');
        if (d.note !== 'BTC perpetuals' || d.oi !== '$6B' || d.h1 !== '+2.04%' || d.h1Tone !== 'up' || d.h24 !== '+20.00%') throw new Error(`open interest: ${js({ note: d.note, oi: d.oi, h1: d.h1, h1Tone: d.h1Tone, h24: d.h24 })} (expected $6B, +2.04 % against $5.88B an hour ago, +20.00 % against $5.0B a day ago)`);
        if (d.venues.join() !== 'Binance 50.0%,Bybit 20.0%,OKX 10.0%,Hyperliquid 20.0%') throw new Error(`the venues' shares: ${d.venues.join()}`);
        const whole = d.segs.reduce((a, b) => a + b, 0);
        if (d.segs.length !== 4 || [0.5, 0.2, 0.1, 0.2].some((want, i) => Math.abs(d.segs[i] / whole - want) > 0.02)) throw new Error(`the bar of the venues: ${js(d.segs)}`);
        // Binance 10.95 % a year on half the open interest, Bybit 43.8 % (every 4 hours) on a fifth, OKX -10.95 % on a tenth, Hyperliquid 8.76 % (every hour) on a fifth: 14.892 %.
        if (d.funding !== '0.0136%/ 8h' || d.annual !== '14.89%' || d.fundingTone !== 'up') throw new Error(`funding: ${js({ funding: d.funding, annual: d.annual, tone: d.fundingTone })} (expected 0.0136 % per 8 hours, 14.89 % a year)`);
        // 70 % of $3.0B, 60 % of $1.2B and 50 % of $0.6B: 65 %. Hyperliquid's $1.2B has no accounts to count.
        if (d.accounts !== 'Long/short (accounts) 65.0% long 35.0% short' || d.top !== 'Top traders (Binance) 60.0% long 40.0% short') throw new Error(`long/short: ${js({ accounts: d.accounts, top: d.top })}`);
        for (const [name, bar, want] of [['accounts', d.accountsBar, 0.65], ['top traders', d.topBar, 0.6]]) {
          if (!bar || Math.abs(bar.share - want) > 0.015 || bar.long !== 'rgb(34, 171, 148)' || bar.short !== 'rgb(242, 54, 69)') throw new Error(`the ${name} bar: ${js(bar)} (expected ${want} of it green, the rest red)`);
        }
        const title = (re) => d.titles.find((t) => re.test(t)) || '';
        if (!/Binance BTCUSDT: \$3B \(50\.0%\), read \d\d:\d\d:\d\d\n.*Bybit BTCUSDT: \$1\.2B.*\n.*OKX BTC-USDT-SWAP: \$600M.*\n.*Hyperliquid BTC: \$1\.2B/.test(title(/^Open interest of BTC/))) throw new Error(`the hover of the open interest: ${js(title(/^Open interest of BTC/))}`);
        if (!/Measured over Binance, Bybit, OKX, Hyperliquid\.$/.test(title(/against 1 hour ago/)) || !/Bybit: 0\.0200% every 4 h = 43\.80% a year\n.*OKX: −0\.0100% every 8 h = −10\.95% a year\n.*Hyperliquid: 0\.0010% every 1 h = 8\.76% a year/.test(title(/funding rates/))) throw new Error(`the hovers of the change and of funding: ${js([title(/against 1 hour ago/), title(/funding rates/)])}`);
        if (!/longs always equal shorts/.test(title(/net long or net short/)) || !/Binance 70\.0% long, Bybit 60\.0% long, OKX 50\.0% long/.test(title(/net long or net short/)) || !/Hyperliquid publishes no such split/.test(title(/net long or net short/))) throw new Error(`the hover of long/short: ${js(title(/net long or net short/))}`);
        // One request per venue and number: nothing asked twice.
        const count = (list) => list.reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {});
        const first = count(asked);
        const twice = Object.entries(first).filter(([, n]) => n > 1);
        // Binance's list of funding intervals is asked once in 6 hours: this page may have it already.
        const never = Object.keys(answers).filter((k) => !first[k] && !/fundingInfo$/.test(k));
        if (twice.length || never.length) throw new Error(`the first reading asked ${js(first)}${never.length ? `; never asked: ${never.join(', ')}` : ''}`);
        if (!(first['api.hyperliquid.xyz metaAndAssetCtxs'] >= 1)) throw new Error(`Hyperliquid's contexts were not read: ${js(first)}`);

        // Which symbols have the block at all: a coin quoted in dollars, on any exchange and under any of its names.
        const coins = await cdp.eval(`['BTCUSDT', 'ETHFDUSD', 'HL:BTC', 'HL:kPEPE', 'BYBIT:BTCUSDT.P', 'BYBIT:1000PEPEUSDT.P', 'BYBIT:SOLUSDT', 'OKX:BTC-USDT-SWAP', 'OKX:ETH-USDT', 'ETHBTC', 'HL:xyz:AAPL', 'ALPACA:AAPL', 'DEX:solana:Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw', '=XMRUSDT/ZECUSDT'].map((id) => window.__openview.derivsCoin(id))`);
        if (coins.join() !== 'BTC,ETH,BTC,PEPE,BTC,PEPE,SOL,BTC,ETH,,,,,') throw new Error(`the coin of each symbol: ${js(coins)}`);

        // Within 5 minutes nothing is asked again, a reload included: what was read is kept.
        const status = await cdp.eval(`(() => { const s = window.__openview.derivs(); return { shown: s.shown, refreshMs: s.refreshMs, wait: s.nextAt - Date.now() }; })()`);
        if (status.shown !== 'BTC' || status.refreshMs !== 300000 || status.wait < 280000 || status.wait > 300000) throw new Error(`the next reading: ${js(status)} (expected 5 minutes after the last)`);
        const before = asked.filter((k) => !/hyperliquid/.test(k)).length;
        await reload();
        const again = await read('the block after a reload');
        await sleep(2500);
        const extra = asked.filter((k) => !/hyperliquid/.test(k)).slice(before);
        if (extra.length || again.oi !== '$6B' || again.at !== d.at) throw new Error(`a reload within the 5 minutes: asked ${js(extra)}, shows ${again.oi} read at ${again.at} (before: ${d.at})`);

        // First reading of this page, 5 minutes on: everything is asked once more (a new page has no hourly numbers kept).
        // Then another 5 minutes on, on the same page: only what changes by the minute; Binance has 55 000 contracts now.
        await cdp.eval(`(() => { window.__openview.derivsAge(301000); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
        const second = await read('the reading 5 minutes on', `d.at > ${d.at}`);
        stage.binanceContracts = 55000;
        const mark = asked.length;
        await cdp.eval(`(() => { window.__openview.derivsAge(301000); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
        const third = await read('the reading 10 minutes on', `d.at > ${second.at} && d.oi === '$6.3B'`);
        const refresh = count(asked.slice(mark).filter((k) => !/hyperliquid/.test(k)));
        const wanted = ['fapi.binance.com/fapi/v1/premiumIndex', 'fapi.binance.com/fapi/v1/openInterest', 'api.bybit.com/v5/market/tickers', 'www.okx.com/api/v5/public/open-interest', 'www.okx.com/api/v5/public/funding-rate'];
        if (Object.keys(refresh).sort().join() !== wanted.slice().sort().join() || Object.values(refresh).some((n) => n !== 1)) throw new Error(`a refresh asked ${js(refresh)} (expected one each of ${wanted.join(', ')}; the hourly numbers are not due)`);
        if (third.venues[0] !== 'Binance 52.4%' || third.h1 !== '+7.14%') throw new Error(`after the refresh: ${js({ oi: third.oi, venues: third.venues, h1: third.h1 })} (expected Binance $3.3B of $6.3B, +7.14 % on the hour)`);
        return `${d.oi} (${d.venues.join(', ')}), 1h ${d.h1}, 24h ${d.h24}; funding ${d.funding}, ${d.annual} a year; accounts ${d.accounts.replace('Long/short (accounts) ', '')}, top traders ${d.top.replace('Top traders (Binance) ', '')}; first reading ${Object.keys(first).length} requests, none on a reload, a refresh 5 minutes on ${Object.keys(refresh).length} (then ${third.oi})`;
      } finally {
        await cdp.send('Fetch.disable').catch(() => {});
        cdp.onFetch = prevOnFetch;
        // The staged numbers are not left for the steps after this one, nor for the next page.
        await cdp.eval(`window.__openview.derivsForget()`).catch(() => {});
      }
    });
  }

  if (vp.extras) {
    await step('network budget: a host that cannot be reached is closed after three failures in a row and gets no request meanwhile; the chart loads by itself when it answers again', async () => {
      await backToBtc();
      const prevOnFetch = cdp.onFetch;
      let down = true;
      cdp.onFetch = (params) =>
        down ? cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionRefused' }) : cdp.send('Fetch.continueRequest', { requestId: params.requestId });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.binance.com/*' }] });
      try {
        const bars = (value, ms, what) =>
          cdp.waitFor(
            `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); return c && c.interval === ${js(value)} && c.bars >= 100 && el.getAttribute('data-loading') === 'false' && !document.querySelector('${sel('chart-error')}') ? c : null; })()`,
            ms,
            what
          );
        // 1. A short outage: one load fails, the host answers again, the chart asks once more by itself (no click).
        const t0 = Date.now();
        const first = await setInterval_('30', '30m', 100);
        if (!first.error || !/Binance could not be reached/.test(first.error)) throw new Error(`with Binance unreachable the chart reads ${js(first).slice(0, 160)}`);
        down = false;
        await bars('30m', 15000, 'the chart to load by itself once Binance answers again');
        const glitch = Date.now() - t0;
        const tries = requestsSince('api.binance.com', t0);
        if (tries > 3) throw new Error(`${tries} requests for one failed load and its second try`);
        // 2. A longer one: the third failure in a row closes the host, nothing leaves until it opens, then the chart loads.
        down = true;
        const t1 = Date.now();
        const second = await setInterval_('5', '5m', 100);
        if (!second.error) throw new Error('the 5m load worked with Binance unreachable');
        const until = await cdp.waitFor(`window.__openview.net().binance.pausedUntil || null`, 40000, 'Binance to be closed after three failures in a row');
        const closedAt = Date.now();
        const failures = requestsSince('api.binance.com', t1);
        if (failures < 3 || failures > 4) throw new Error(`${failures} requests failed before Binance was closed (three close it)`);
        if (until - closedAt < 20000 || until - closedAt > 31000) throw new Error(`closed for ${until - closedAt} ms`);
        const said = await cdp.waitFor(
          `(() => { const e = document.querySelector('${sel('chart-error')}'); return e && /Binance could not be reached\\. Trying again in \\d+ s/.test(e.innerText) ? e.innerText.split('\\n')[0] : null; })()`,
          30000,
          'the chart to say when it tries again'
        );
        await shot('net-unreachable');
        await grabText();
        down = false;
        const c = await bars('5m', until - Date.now() + 20000, 'the chart to load by itself when Binance opens again');
        const meanwhile = netLog.filter((r) => r.host === 'api.binance.com' && r.t > closedAt + 300 && r.t < until - 300).length;
        if (meanwhile) throw new Error(`${meanwhile} request(s) went to Binance while it was closed`);
        const lateBy = Date.now() - until;
        const back = await setInterval_('15', '15m', 100);
        if (back.error) throw new Error(`back on 15m: ${back.error}`);
        return `one failed load: asked again by itself, bars after ${(glitch / 1000).toFixed(1)} s (${tries} requests); three failures in a row (${failures} requests): closed for ${Math.round((until - closedAt) / 1000)} s, chart "${said}", 0 requests meanwhile, ${c.bars} bars ${(lateBy / 1000).toFixed(1)} s after it opened`;
      } finally {
        down = false;
        await cdp.send('Fetch.disable').catch(() => {});
        cdp.onFetch = prevOnFetch;
        await cdp.eval(`window.__openview.netResume('binance')`).catch(() => {});
      }
    });

    await step('idle tab: no REST request to any data host in 20 s (live data rides on the sockets)', async () => {
      await sleep(4000);
      // The one reading on a timer is the details panel's derivatives block, every 5 minutes (its own step counts
      // those requests): the 20 seconds are taken clear of it.
      const next = await cdp.eval(`(() => { const d = window.__openview.derivs(); return d.nextAt ? d.nextAt - Date.now() : null; })()`);
      if (next !== null && next < 26000) await sleep(Math.max(0, next) + 8000);
      const t0 = Date.now();
      const before = await cdp.eval(`__t.chart('chart-1')`);
      await sleep(20000);
      const rows = netLog.filter((r) => r.t >= t0);
      const after = await cdp.eval(`__t.chart('chart-1')`);
      if (rows.length) throw new Error(`${rows.length} request(s): ${rows.slice(0, 4).map((r) => `${r.host}${new URL(r.url).pathname}`).join(', ')}`);
      if (!(after.liveUpdates > before.liveUpdates)) throw new Error('the chart got no live update meanwhile');
      return `0 requests, ${after.liveUpdates - before.liveUpdates} live updates over the socket`;
    });
  }
}
