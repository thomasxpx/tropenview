import { alertsApi } from '../box.mjs';
import { BASE, js, sel, sleep } from '../config.mjs';

/** Compare / Add symbol, US recessions, and spread charts (symbol expressions) with their alerts. */
export async function compareSpreadSteps(ctx) {
  const {
    step, cdp, typeSearch, backToBtc, tvFeed, shot, grabText, reload, setInterval_, klines, tvBars, tvRan, findRow,
    loadSymbol, ownFetch, MARKETS_URL, openSpreadSearch, searchRows, SPREAD, waitChart, legendTitle, legendText, grid,
    closedBars, liveUpdate, near, infoIs, symbolInfo, expectBar, sameBar, ratioBar, searchValue, requestsSince, D, W,
    ALT, leaveSpread, sidePanel, AL, lastDryRun, navigate, closeAlertsPanel, vp,
  } = ctx;
  // 5d. Compare / Add symbol (TradingView's Overlay study) and the US recessions.
  const compareLegend = () =>
    cdp.eval(
      `Array.from(document.querySelectorAll('${sel('legend-indicator', '[data-symbol]')}')).map((r) => ({ id: r.getAttribute('data-id'), type: r.getAttribute('data-type'), symbol: r.getAttribute('data-symbol'), text: r.innerText.replace(/\\s+/g, ' ').trim() }))`
    );
  const openCompare = async () => {
    await cdp.eval(`__t.click('${sel('compare-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="compare"]')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'the Compare symbol dialog');
  };
  const compareRow = async (query, id) => {
    await typeSearch(query);
    await cdp.waitFor(`__t.count('${sel('search-row', `[data-symbol="${id}"]`)}') >= 1`, 20000, `the ${id} row`);
    await sleep(300);
  };
  /** One of the three buttons of a row, which show on the row under the pointer. */
  const compareVia = async (id, how) => {
    const row = sel('search-row', `[data-symbol="${id}"]`);
    const at = await cdp.eval(`(() => { const r = document.querySelector('${row}'); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.left + 140, y: b.top + b.height / 2 }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x - 4, y: at.y - 2 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    const labels = await cdp.waitFor(
      `(() => { const a = document.querySelector('${row} ${sel('compare-actions')}'); if (!a || getComputedStyle(a).display === 'none') return null; return Array.from(a.querySelectorAll('button')).map((b) => b.textContent.trim()); })()`,
      4000,
      "the row's three buttons"
    );
    if (js(labels) !== js(['Same % scale', 'New price scale', 'New pane'])) throw new Error(`the row's buttons read ${js(labels)}, TradingView's are Same % scale, New price scale, New pane`);
    await cdp.eval(`__t.click('${row} ${sel(`compare-${how}`)}')`);
  };
  /** A compared symbol's line against its own bars, and the legend's percent against the first bar in view. */
  const compareFacts = (inst, symbol) =>
    cdp.eval(
      `(() => { const bars = window.__openview.barsOf('chart-1'); const other = window.__openview.compareBars('chart-1', ${js(symbol)}); const v = window.__openview.plotValues('chart-1', ${js(inst)}, 'plot'); const at = new Map(other.map((b) => [b.timestamp, b.close])); let same = 0; let off = 0; let none = 0; for (let i = 0; i < bars.length; i++) { const want = at.get(bars[i].timestamp); if (want === undefined) { none++; continue; } if (v[i] === want) same++; else off++; } const c = __t.chart('chart-1'); let base = null; for (let i = c.visible.from; i <= c.visible.to; i++) if (v[i] !== null && v[i] !== undefined) { base = v[i]; break; } const row = document.querySelector('${sel('legend-indicator')}[data-id="' + ${js(inst)} + '"]'); return { n: bars.length, other: other.length, same, off, none, last: v[v.length - 1] ?? null, base, text: row ? row.innerText.replace(/\\s+/g, ' ').trim() : null, tail: other.slice(-9, -1).map((b) => [b.timestamp, b.close]), where: window.__openview.indicatorScale('chart-1', ${js(inst)}), scale: c.scale, panes: c.panes }; })()`
    );

  await step("Compare: the toolbar's button opens TradingView's Compare symbol dialog; a row adds ETHUSDT to BTCUSDT on the same scale, which turns to percent, as a 2px line in TradingView's first compare colour with a legend row of its own; the row's buttons add SOLUSDT in a new pane and TVC:DXY on a new price scale in TradingView's next colours; all of it survives a reload; removing the last symbol on the percent scale makes it a price scale again", async () => {
    // The step runs on BTCUSDT 15m (where the steps before it end; a run of this step alone gets there itself).
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) !== 'BTCUSDT') await backToBtc();
    if ((await cdp.eval(`__t.chart('chart-1').interval`)) !== '15m') {
      const m15 = await setInterval_('15', '15m', 100);
      if (m15.error) throw new Error(`15m: ${m15.error}`);
    }
    const c0 = await cdp.eval(`__t.chart('chart-1')`);
    if (c0.scale !== 'normal') throw new Error(`the price scale is "${c0.scale}" before the comparison`);
    if ((await compareLegend()).length) throw new Error('a compared symbol is on the chart before the step');
    const feed0 = await tvFeed();
    await openCompare();
    const heading = await cdp.eval(`__t.text('${sel('compare-title')}')`);
    if ((heading || '').trim() !== 'Compare symbol') throw new Error(`the dialog is titled "${heading}"`);
    await compareRow('ETHUSDT', 'ETHUSDT');
    await cdp.eval(`__t.click('${sel('search-row', '[data-symbol="ETHUSDT"]')}')`);
    await cdp.waitFor(
      `(() => { const r = document.querySelector('${sel('legend-indicator', '[data-symbol="ETHUSDT"]')}'); if (!r) return null; const c = __t.chart('chart-1'); const v = window.__openview.plotValues('chart-1', r.getAttribute('data-id'), 'plot'); return c.scale === 'percent' && v.length === c.bars && v[v.length - 2] !== null ? { id: r.getAttribute('data-id'), type: r.getAttribute('data-type') } : null; })()`,
      30000,
      "ETHUSDT's line and the percent scale"
    );
    // The dialog stays open, as TradingView's, and marks the row.
    const stays = await cdp.eval(`({ open: __t.count('${sel('symbol-search', '[data-mode="compare"]')}'), added: (document.querySelector('${sel('search-row', '[data-symbol="ETHUSDT"]')}') || { getAttribute: () => null }).getAttribute('data-added') })`);
    if (!stays.open || stays.added !== 'true') throw new Error(`after a row was added the dialog reads ${js(stays)}`);
    const wanted = vp.mobile ? ['ETHUSDT'] : ['ETHUSDT', 'SOLUSDT', 'TVC:DXY'];
    if (!vp.mobile) {
      await compareRow('SOLUSDT', 'SOLUSDT');
      await compareVia('SOLUSDT', 'pane');
      await compareRow('TVC:DXY', 'TVC:DXY');
      await compareVia('TVC:DXY', 'scale');
    }
    await typeSearch('');
    const added = await cdp.waitFor(`(() => { const a = Array.from(document.querySelectorAll('${sel('compare-added-row')}')).map((r) => r.getAttribute('data-symbol')); return a.length === ${wanted.length} ? a : null; })()`, 6000, 'the Added symbols of the dialog');
    if (js(added) !== js(wanted)) throw new Error(`Added symbols lists ${js(added)}`);
    await sleep(250);
    await shot('compare-dialog');
    await cdp.eval(`__t.click('${sel('compare-close')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');

    const verify = async (when) => {
      // The legend reads the bar under the pointer: the pointer is parked off the chart, so it reads the last bar.
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 6, y: 6 });
      await sleep(350);
      const rows = await cdp.waitFor(
        `(() => { const rows = Array.from(document.querySelectorAll('${sel('legend-indicator', '[data-symbol]')}')); if (rows.length !== ${wanted.length}) return null; const out = rows.map((r) => ({ id: r.getAttribute('data-id'), type: r.getAttribute('data-type'), symbol: r.getAttribute('data-symbol'), text: r.innerText.replace(/\\s+/g, ' ').trim() })); return out.every((r) => /\\d/.test(r.text.split(' ').slice(-1)[0])) ? out : null; })()`,
        45000,
        `the compared symbols' legend rows ${when}`
      );
      const e = rows.find((r) => r.symbol === 'ETHUSDT');
      let f = await compareFacts(e.id, 'ETHUSDT');
      // A bar that has just opened on the chart has no ETHUSDT bar for a moment: read again.
      if (f.last === null) {
        await sleep(2500);
        f = await compareFacts(e.id, 'ETHUSDT');
      }
      if (e.type !== 'CMP' || f.off || f.same < f.n - 2) throw new Error(`${when}: ETHUSDT's line differs from its bars on ${f.off} of ${f.n} chart bars (${f.same} equal, ${f.none} without a bar)`);
      if (f.scale !== 'percent' || !f.where || f.where.scale !== 'right' || f.where.mode !== 2 || f.where.pane !== 0) throw new Error(`${when}: ETHUSDT should sit on the main scale in percent: chart scale ${f.scale}, ${js(f.where)}`);
      if (f.where.color !== '#F57C00') throw new Error(`${when}: the first compared symbol is drawn in ${f.where.color}, TradingView's first is #F57C00`);
      const m = /^ETHUSDT · Binance ([\d,.]+) ([+\u2212])(\d+\.\d\d)%$/.exec(f.text);
      if (!m) throw new Error(`${when}: ETHUSDT's legend row reads "${f.text}"`);
      const pct = ((f.last - f.base) / f.base) * 100;
      const shown = (m[2] === '+' ? 1 : -1) * Number(m[3]);
      if (Math.abs(shown - pct) > 0.06) throw new Error(`${when}: the legend says ${shown}% for ETHUSDT, its last ${f.last} against the first bar in view ${f.base} is ${pct.toFixed(2)}%`);
      const rest = await klines('ETHUSDT', '15m', f.tail[0][0], 8);
      const differ = f.tail.filter(([t, c]) => { const k = rest.find((x) => x.t === t); return !k || k.c !== c; });
      if (differ.length) throw new Error(`${when}: ${differ.length} of ETHUSDT's last 8 closed bars differ from Binance's (${js(differ.slice(0, 2))})`);
      let more = '';
      if (!vp.mobile) {
        const s = rows.find((r) => r.symbol === 'SOLUSDT');
        const d = rows.find((r) => r.symbol === 'TVC:DXY');
        const sf = await compareFacts(s.id, 'SOLUSDT');
        const df = await compareFacts(d.id, 'TVC:DXY');
        if (s.type !== 'CMP_PANE' || sf.off || !sf.where || sf.where.pane !== c0.panes || sf.where.mode !== 0 || sf.panes !== c0.panes + 1) throw new Error(`${when}: SOLUSDT should have a pane of its own with a price scale: ${js(sf.where)}, ${sf.panes} panes (${c0.panes} before), ${sf.off} values off`);
        if (sf.where.color !== '#3179F5') throw new Error(`${when}: the second compared symbol is drawn in ${sf.where.color}, TradingView's second is #3179F5`);
        if (!/^SOLUSDT · Binance [\d,.]+$/.test(sf.text)) throw new Error(`${when}: SOLUSDT's legend row reads "${sf.text}"`);
        const axis2 = await cdp.eval(`window.__openview.secondAxisWidth('chart-1')`);
        if (d.type !== 'CMP_SCALE' || df.off || !df.where || df.where.pane !== 0 || df.where.scale !== 'left' || df.where.mode !== 0 || !(axis2 > 30)) throw new Error(`${when}: TVC:DXY should sit on a second axis on the left of the main pane: ${js(df.where)}, axis ${axis2}px, ${df.off} values off`);
        if (df.where.color !== '#00C853') throw new Error(`${when}: the third compared symbol is drawn in ${df.where.color}, TradingView's third is #00C853`);
        if (!/^DXY · TVC \d+\.\d{3}$/.test(df.text)) throw new Error(`${when}: DXY's legend row reads "${df.text}"`);
        // The dollar index against the box service's own bars, on the chart's bars of the same time.
        const svc = (await tvBars('TVC:DXY', '15m', 14)).bars.slice(0, -1).slice(-10);
        const got = await cdp.eval(`(() => { const bars = window.__openview.barsOf('chart-1'); const v = window.__openview.plotValues('chart-1', ${js(d.id)}, 'plot'); const at = new Map(bars.map((b, i) => [b.timestamp, v[i]])); return ${js(svc.map((b) => b[0]))}.map((t) => (at.has(t) ? at.get(t) : 'no bar')); })()`);
        const bad = svc.filter((b, i) => got[i] !== b[4]);
        if (bad.length) throw new Error(`${when}: ${bad.length} of DXY's last 10 closed bars differ from the service's (chart ${js(got.slice(0, 3))}, service ${js(svc.slice(0, 3).map((b) => b[4]))})`);
        more = `; SOLUSDT in pane ${sf.where.pane} (${sf.where.color}, "${sf.text}"); DXY on the left axis, ${axis2}px (${df.where.color}, "${df.text}", 10 closed bars equal the service's)`;
      }
      return `"${f.text}" (${f.same} of ${f.n} bars equal ETHUSDT's, 8 closed equal Binance's, ${f.where.color})${more}`;
    };
    const first = await verify('after adding');
    await sleep(400);
    await shot('compare');
    await grabText();
    // Saved with the layout: the same after a reload.
    await sleep(700);
    await reload(`document.querySelectorAll('${sel('legend-indicator', '[data-symbol]')}').length === ${wanted.length}`, 'the compared symbols after the reload');
    await verify('after the reload');
    // Removal from the legend row; with it the last symbol on the percent scale goes, and the percent with it.
    await cdp.eval(`(() => { const b = document.querySelector('${sel('legend-indicator', '[data-symbol="ETHUSDT"]')} ${sel('legend-remove')}'); b.click(); })()`);
    await cdp.waitFor(`__t.count('${sel('legend-indicator', '[data-symbol="ETHUSDT"]')}') === 0 && __t.chart('chart-1').scale === 'normal'`, 6000, 'ETHUSDT to leave and the scale to be a price scale again');
    if (!vp.mobile) {
      // The other two from the dialog's Added symbols.
      await openCompare();
      for (const id of ['SOLUSDT', 'TVC:DXY']) {
        await cdp.waitFor(`__t.count('${sel('compare-added-row', `[data-symbol="${id}"]`)}') === 1`, 5000, `${id} under Added symbols`);
        await cdp.eval(`__t.click('${sel('compare-added-row', `[data-symbol="${id}"]`)} ${sel('compare-remove')}')`);
      }
      await cdp.eval(`__t.click('${sel('compare-close')}')`);
    }
    const end = await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); return document.querySelectorAll('${sel('legend-indicator', '[data-symbol]')}').length === 0 && c.panes === ${c0.panes} && window.__openview.secondAxisWidth('chart-1') === 0 && c.scale === 'normal' ? c : null; })()`,
      8000,
      'the chart as it was before the comparison'
    );
    const feed1 = await tvFeed();
    if (feed1.connects !== feed0.connects) throw new Error(`the service's TradingView connection was opened ${feed1.connects - feed0.connects} more time(s) during the step`);
    return `${first}; the same after a reload; removed: scale ${end.scale}, ${end.panes} pane(s)`;
  });

  if (vp.name === 'desktop-1440') {
    await step('US recessions: listed in the Indicators dialog (the Compare studies are not); on TVC:SPX months (back to 1941) the grey bands are the NBER periods of the service (FRED USRECD), March and April 2020 and the eighteen months from January 2008 among them; on TVC:SPX days, scrolled back, the band runs from 2 March to 30 April 2020; hidden with its eye, removed from its row', async () => {
      if (!tvRan) throw new Error('the US10Y step did not get as far as a chart');
      // TradingView's own S&P 500 (TVC:SPX) goes back to 1941 in months for an anonymous visitor; SP:SPX stops in 2016.
      await findRow('SPX', '[data-symbol="TVC:SPX"]', 'the TVC:SPX row');
      const c0 = await loadSymbol('TVC:SPX', 200, 'TVC:SPX bars');
      if (c0.error) throw new Error(c0.error);
      const mo = await setInterval_('1M', '1M', 300);
      if (mo.error) throw new Error(`SPX 1M: ${mo.error}`);
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'compare')`);
      await sleep(400);
      const listed = await cdp.eval(`Array.from(document.querySelectorAll('${sel('indicator-row')}')).map((r) => r.getAttribute('data-type')).filter((t) => /^CMP/.test(t))`);
      if (listed.length) throw new Error(`the Indicators dialog lists the Compare studies: ${js(listed)}`);
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'recession')`);
      await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="RECESSIONS"]')}') === 1`, 5000, 'US recessions in the Indicators dialog');
      await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="RECESSIONS"]')} ${sel('indicator-add')}')`);
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      const runs = await cdp.waitFor(`(() => { const r = window.__openview.bandRuns('chart-1', 'RECESSIONS'); return r.length >= 5 ? r : null; })()`, 20000, 'the recession bands');
      const fred = await (await ownFetch(`${MARKETS_URL}/api/recessions`)).json();
      const times = await cdp.eval(`window.__openview.barsOf('chart-1').map((b) => b.timestamp)`);
      // The check's own reading: a month is shaded when it lies in one of the service's periods.
      const month = (t) => { const d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
      const inRecession = (t) => fred.periods.some(([a, b]) => month(t) >= month(a) && (b === null || month(t) <= month(b)));
      const want = [];
      let start = -1;
      for (let i = 0; i <= times.length; i++) {
        if (i < times.length && inRecession(times[i])) {
          if (start < 0) start = i;
        } else if (start >= 0) {
          want.push([start, i - 1]);
          start = -1;
        }
      }
      const got = runs.map((r) => [r.from, r.to]);
      if (js(got) !== js(want)) throw new Error(`the bands cover ${js(got.slice(-4))}, the service's periods say ${js(want.slice(-4))} (${got.length} against ${want.length} runs)`);
      const ym = (t) => new Date(t).toISOString().slice(0, 7);
      const names = runs.map((r) => `${ym(times[r.from])}..${ym(times[r.to])}`);
      for (const period of ['2020-03..2020-04', '2008-01..2009-06', '2001-04..2001-11']) if (!names.includes(period)) throw new Error(`no band for ${period}: ${js(names.slice(-5))}`);
      if (runs.some((r) => r.x0 === null || r.x1 === null || !(r.x1 > r.x0))) throw new Error(`a band has no width on the time scale: ${js(runs.slice(-2))}`);
      const legend = await cdp.eval(`__t.text('${sel('legend-indicator', '[data-type="RECESSIONS"]')}')`);
      if (!/US recessions/.test(legend || '')) throw new Error(`the legend row reads "${legend}"`);
      await sleep(400);
      await shot('recessions-spx-1m');
      // The eye hides the bands and brings them back.
      const eye = `(() => { const b = document.querySelector('${sel('legend-indicator', '[data-type="RECESSIONS"]')} ${sel('legend-eye')}'); b.click(); })()`;
      await cdp.eval(eye);
      await cdp.waitFor(`window.__openview.bandRuns('chart-1', 'RECESSIONS').length === 0`, 4000, 'the bands to hide');
      await cdp.eval(eye);
      await cdp.waitFor(`window.__openview.bandRuns('chart-1', 'RECESSIONS').length === ${runs.length}`, 4000, 'the bands to show again');
      // Days: the chart is scrolled back until 2020 is loaded (one or two older pages from the service).
      const d1 = await setInterval_('1D', '1d', 300);
      if (d1.error) throw new Error(`SPX 1D: ${d1.error}`);
      const box = await cdp.eval(`(() => { const r = document.querySelector('${sel('chart')}').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
      let firstDay = Infinity;
      for (let round = 0; round < 6 && !(firstDay < Date.UTC(2020, 1, 1)); round++) {
        for (let i = 0; i < 40; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 600 });
        await sleep(2500);
        firstDay = await cdp.eval(`(window.__openview.barsOf('chart-1')[0] || { timestamp: Infinity }).timestamp`);
      }
      if (!(firstDay < Date.UTC(2020, 1, 1))) throw new Error(`scrolled back, the daily bars start on ${new Date(firstDay).toISOString().slice(0, 10)}: 2020 is not loaded`);
      const day = await cdp.waitFor(
        `(() => { const bars = window.__openview.barsOf('chart-1'); const r = window.__openview.bandRuns('chart-1', 'RECESSIONS').map((x) => [new Date(bars[x.from].timestamp).toISOString().slice(0, 10), new Date(bars[x.to].timestamp).toISOString().slice(0, 10), x.to - x.from + 1]); return r.length ? { runs: r, bars: bars.length, first: new Date(bars[0].timestamp).toISOString().slice(0, 10) } : null; })()`,
        10000,
        'the band of 2020 on days'
      );
      const y2020 = day.runs.find((r) => r[0].startsWith('2020'));
      // March 2020 had 22 sessions and April 21 (Good Friday): 43 daily bars, from Monday 2 March to Thursday 30 April.
      if (!y2020 || y2020[0] !== '2020-03-02' || y2020[1] !== '2020-04-30' || y2020[2] !== 43) throw new Error(`on days the band of 2020 runs ${js(y2020)} (expected 2020-03-02 to 2020-04-30, 43 sessions); all: ${js(day.runs)}`);
      await sleep(300);
      await shot('recessions-spx-1d');
      await cdp.eval(`(() => { const b = document.querySelector('${sel('legend-indicator', '[data-type="RECESSIONS"]')} ${sel('legend-remove')}'); b.click(); })()`);
      await cdp.waitFor(`__t.count('${sel('legend-indicator', '[data-type="RECESSIONS"]')}') === 0`, 4000, 'the indicator to leave');
      await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', altKey: true, bubbles: true }))`);
      await backToBtc();
      const m15 = await setInterval_('15', '15m', 100);
      if (m15.error) throw new Error(`15m: ${m15.error}`);
      return `${mo.bars} monthly bars from ${ym(times[0])}: ${runs.length} bands equal the service's ${fred.periods.length} periods read by month (${names.slice(-3).join(', ')}); on days (${day.bars} bars from ${day.first}) 2020's band runs ${y2020[0]} to ${y2020[1]}, ${y2020[2]} sessions; source ${fred.source}`;
    });
  }

  await step("spreads: an expression typed in the symbol search (BINANCE:ZECUSDT/BINANCE:BTCUSDT) is searched one operand at a time with the exchange in front as the source, a row stands in for the operand, TradingView's operator buttons, Enter makes the chart; bars are the legs' ratio by TradingView's rule on 1 minute bars, the legend names it, a live update, 1h and 1D, Symbol info", async () => {
    const t0 = Date.now();
    await openSpreadSearch();
    await typeSearch('BINANCE:ZECUSDT/BINANCE:BTC');
    await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="BTCUSDT"]')}') === 1`, 20000, 'the BTCUSDT row for the operand under the caret');
    let rows = (await searchRows()).filter(Boolean);
    if (rows[0].id !== 'BTCUSDT' || rows.some((r) => r.source !== 'binance')) throw new Error(`"BINANCE:BTC" as the operand should list Binance's BTC pairs, BTCUSDT first: ${js(rows.slice(0, 5).map((r) => r.id))}`);
    if ((await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').getAttribute('data-spread')`)) !== 'true') throw new Error('the field is not in expression mode');
    let ops = '';
    if (!vp.mobile) {
      // TradingView's toggle and its six buttons; what the text can take is live.
      const toggle = () => cdp.eval(`(() => { const b = document.querySelector('${sel('spread-operators-toggle')}'); return { title: b.title, pressed: b.getAttribute('aria-pressed') }; })()`);
      const buttons = () => cdp.eval(`Array.from(document.querySelectorAll('${sel('spread-operator')}')).map((b) => ({ title: b.title, off: b.disabled }))`);
      const off = await toggle();
      if (off.title !== 'Show spread operators' || off.pressed !== 'false' || (await buttons()).length !== 0) throw new Error(`the operators toggle before a click: ${js(off)}`);
      await cdp.eval(`__t.click('${sel('spread-operators-toggle')}')`);
      const on = await toggle();
      let list = await buttons();
      if (on.title !== 'Hide spread operators' || on.pressed !== 'true') throw new Error(`the operators toggle after a click: ${js(on)}`);
      if (js(list.map((b) => b.title)) !== js(['Division', 'Subtraction', 'Addition', 'Multiplication', 'Exponentiation', 'Reciprocal'])) throw new Error(`operator buttons: ${js(list)}`);
      if (list.some((b) => b.off)) throw new Error(`after an operand every button is live: ${js(list)}`);
      await typeSearch('BINANCE:ZECUSDT/');
      await sleep(150);
      list = await buttons();
      if (!list.every((b) => b.off)) throw new Error(`after an operator no button is live: ${js(list)}`);
      // Reciprocal rewrites the text, an operator goes to its end.
      await typeSearch('BINANCE:ZECUSDT');
      await sleep(100);
      await cdp.eval(`document.querySelector('${sel('spread-operator', '[data-name="reciprocal"]')}').click()`);
      await sleep(100);
      const inverse = await searchValue();
      await cdp.eval(`document.querySelector('${sel('spread-operator', '[data-name="reciprocal"]')}').click()`);
      await sleep(100);
      const back = await searchValue();
      await cdp.eval(`document.querySelector('${sel('spread-operator', '[data-name="division"]')}').click()`);
      await sleep(100);
      const divided = await searchValue();
      if (inverse !== '1/BINANCE:ZECUSDT' || back !== 'BINANCE:ZECUSDT' || divided !== 'BINANCE:ZECUSDT/') throw new Error(`Reciprocal twice, then Division: ${js([inverse, back, divided])}`);
      ops = '; operator buttons: 6, Reciprocal gives 1/BINANCE:ZECUSDT and back';
      await typeSearch('BINANCE:ZECUSDT/BINANCE:BTC');
      await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="BTCUSDT"]')}') === 1`, 20000, 'the BTCUSDT row again');
    }
    await shot('spread-search');
    // A row is not the chart's symbol here: it is written in place of the operand.
    await cdp.eval(`__t.click(${js(sel('search-row', '[data-symbol="BTCUSDT"]'))})`);
    await cdp.waitFor(`document.querySelector('${sel('symbol-search-input')}') && document.querySelector('${sel('symbol-search-input')}').value === ${js(SPREAD.text)}`, 3000, `the field to read ${SPREAD.text}`);
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) === SPREAD.id) throw new Error('a click on a row already changed the chart');
    await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
    await cdp.key('Enter', 'Enter', 13);
    const c = await waitChart(`c.symbol === ${js(SPREAD.id)} && c.bars >= 200`, 'the spread bars');
    if (c.error) throw new Error(c.error);
    if (await cdp.eval(`__t.count('${sel('symbol-search')}')`)) throw new Error('the dialog stays open after Enter');
    const title = await legendTitle();
    if (title.ticker !== SPREAD.short || title.symbol !== SPREAD.short || (!vp.mobile && title.exchange !== 'Binance')) throw new Error(`legend reads "${legendText(title)}" (ticker ${title.ticker})`);
    const button = (await cdp.eval(`__t.text('${sel('symbol-button')}')`)).trim();
    if (button !== SPREAD.short) throw new Error(`the toolbar's symbol reads "${button}"`);
    const g = await grid(15 * 60000);
    if (g.off || g.unordered) throw new Error(`bars off the 15 minute grid: ${js(g)}`);
    // Three closed 15 minute bars against the legs' 1 minute bars, asked from Binance by the check itself.
    const bars = await closedBars(3);
    const [zec, btcLeg] = [await klines('ZECUSDT', '1m', bars[0].timestamp, 45), await klines('BTCUSDT', '1m', bars[0].timestamp, 45)];
    for (const b of bars) {
      const want = expectBar(zec, btcLeg, b.timestamp, 15 * 60000);
      if (!sameBar(b, want)) throw new Error(`bar ${new Date(b.timestamp).toISOString()}: chart ${js([b.open, b.high, b.low, b.close])}, the legs' 1 minute bars by TradingView's rule give ${js(want)}`);
      const volume = zec.concat(btcLeg).filter((k) => k.t >= b.timestamp && k.t < b.timestamp + 15 * 60000).reduce((sum, k) => sum + k.v, 0);
      if (Math.abs(b.volume - volume) > 1e-6 * Math.max(1, volume)) throw new Error(`volume of ${new Date(b.timestamp).toISOString()}: ${b.volume}, the legs' volumes add up to ${volume}`);
      if (!(b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close))) throw new Error(`high / low do not hold the bar: ${js(b)}`);
    }
    const live = await liveUpdate(SPREAD.id, 60000, 'a live update of the spread');
    const quote = await cdp.waitFor(`(() => { const q = window.__openview.quote(${js(SPREAD.id)}); return q && q.price > 0 ? q : null; })()`, 15000, "the spread's quote from its legs' quotes");
    const lastClose = (await cdp.eval(`__t.chart('chart-1')`)).last.close;
    if (!near(quote.price, lastClose, 2)) throw new Error(`quote ${quote.price} is not the chart's ${lastClose}`);
    const info = infoIs(await symbolInfo(), { Symbol: SPREAD.text, Name: SPREAD.short, Type: 'Spread', Exchange: 'Binance', 'Listed exchange': 'Binance' });
    let inds = '';
    if (vp.extras) {
      // Indicators run on a spread's bars like on any symbol's: the RSI of the legend is Wilder's RSI of the chart's own
      // closes, worked out here. What needs a buying and a selling side (taker volume) says it has none on a spread.
      const addIndicator = async (query, type) => {
        await cdp.eval(`__t.click('${sel('open-indicators')}')`);
        await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
        await cdp.eval(`__t.type('${sel('indicator-search')}', ${js(query)})`);
        await cdp.waitFor(`__t.count('${sel('indicator-row', `[data-type="${type}"]`)}') === 1`, 5000, `${type} in the indicator search`);
        const hint = await cdp.eval(`__t.text('${sel('indicator-row', `[data-type="${type}"]`)} ${sel('indicator-unavailable')}')`);
        await cdp.eval(`__t.click('${sel('indicator-row', `[data-type="${type}"]`)} ${sel('indicator-add')}')`);
        await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
        await cdp.waitFor(`__t.count('${sel('legend-indicator', `[data-type="${type}"]`)}') >= 1`, 8000, `${type} in the legend`);
        return (hint || '').trim();
      };
      const dropIndicator = async (type) => {
        await cdp.eval(`(() => { const b = document.querySelector('${sel('legend-indicator', `[data-type="${type}"]`)} ${sel('legend-remove')}'); if (b) b.click(); })()`);
        await cdp.waitFor(`__t.count('${sel('legend-indicator', `[data-type="${type}"]`)}') === 0`, 5000, `${type} to leave the legend`);
      };
      const hadRsi = await cdp.eval(`__t.count('${sel('legend-indicator', '[data-type="RSI"]')}')`);
      if (!hadRsi) await addIndicator('relative strength', 'RSI');
      // The pointer off the chart: the legend then reads the last bar.
      await D.move(700, 12);
      const wilder = (closes, n) => {
        let up = 0;
        let down = 0;
        for (let i = 1; i <= n; i++) {
          const d = closes[i] - closes[i - 1];
          up += Math.max(d, 0) / n;
          down += Math.max(-d, 0) / n;
        }
        for (let i = n + 1; i < closes.length; i++) {
          const d = closes[i] - closes[i - 1];
          up = (up * (n - 1) + Math.max(d, 0)) / n;
          down = (down * (n - 1) + Math.max(-d, 0)) / n;
        }
        return down === 0 ? 100 : 100 - 100 / (1 + up / down);
      };
      let rsi = null;
      for (let attempt = 0; attempt < 6 && !rsi; attempt++) {
        if (attempt) await sleep(700);
        const read = await cdp.eval(`(() => { const t = (__t.text('${sel('legend-indicator', '[data-type="RSI"]')}') || '').replace(/\\s+/g, ' '); const m = t.match(/RSI\\s*(\\d+)\\s*close\\s*(-?[\\d.]+)/); return m ? { length: +m[1], value: +m[2], closes: window.__openview.barsOf('chart-1').map((b) => b.close) } : null; })()`);
        if (!read || read.closes.length <= read.length * 10) continue;
        const want = wilder(read.closes, read.length);
        if (Math.abs(read.value - want) <= 0.011) rsi = { ...read, want };
        else rsi = attempt === 5 ? { ...read, want, off: true } : null;
      }
      if (!rsi || rsi.off) throw new Error(`RSI on the spread: the legend reads ${rsi ? rsi.value : 'nothing'}, Wilder's RSI(${rsi ? rsi.length : '?'}) of the chart's closes is ${rsi ? rsi.want.toFixed(2) : '?'}`);
      if (!hadRsi) await dropIndicator('RSI');
      const hint = await addIndicator('cumulative volume delta', 'CVD');
      const cvd = await cdp.eval(`(() => { const el = document.querySelector('${sel('legend-indicator', '[data-type="CVD"]')} ${sel('legend-unavailable')}'); return el ? { text: el.innerText.trim(), why: el.title } : null; })()`);
      if (!cvd || cvd.text !== 'Not available for spreads' || !/a spread does not have/.test(cvd.why) || hint !== 'Not available for spreads') throw new Error(`CVD on a spread reads ${js(cvd)} in the legend and "${hint}" in the dialog`);
      await dropIndicator('CVD');
      const vol = (await cdp.eval(`__t.text('${sel('legend-indicator', '[data-type="VOL"]')} ${sel('legend-title')}')`)) || '';
      if (vol && vol.trim() !== 'Vol') throw new Error(`the volume of a spread is titled "${vol.trim()}": it has no base coin`);
      inds = `; RSI(${rsi.length}) ${rsi.value} = Wilder's RSI of the chart's closes (${rsi.want.toFixed(2)}), CVD "Not available for spreads"${vol ? ', volume titled "Vol"' : ''}`;
    }
    // 1 hour: built from 5 minute bars (twelve to the hour); the open and the close are the legs' own.
    const h1 = await setInterval_('1h', '1h', 100);
    if (h1.error) throw new Error(`1h: ${h1.error}`);
    const gh = await grid(3600000);
    if (gh.off || gh.unordered) throw new Error(`1h bars off the grid: ${js(gh)}`);
    const [hb] = await closedBars(1);
    const [z5, b5] = [await klines('ZECUSDT', '5m', hb.timestamp, 12), await klines('BTCUSDT', '5m', hb.timestamp, 12)];
    const wantH = expectBar(z5, b5, hb.timestamp, 3600000);
    if (!sameBar(hb, wantH)) throw new Error(`1h bar ${new Date(hb.timestamp).toISOString()}: chart ${js([hb.open, hb.high, hb.low, hb.close])}, the legs' 5 minute bars give ${js(wantH)}`);
    // Daily: the legs' daily bars, field by field (TradingView computes daily spreads apart from intraday ones).
    const d1 = await setInterval_('1D', '1d', 100);
    if (d1.error) throw new Error(`1D: ${d1.error}`);
    const [db] = await closedBars(1);
    const [zd, bd] = [await klines('ZECUSDT', '1d', db.timestamp, 1), await klines('BTCUSDT', '1d', db.timestamp, 1)];
    const wantD = ratioBar(zd[0], bd[0]);
    if (db.timestamp % 86400000 !== 0 || !sameBar(db, wantD)) throw new Error(`daily bar ${new Date(db.timestamp).toISOString()}: chart ${js([db.open, db.high, db.low, db.close])}, the legs' daily bars give ${js(wantD)}`);
    const m15 = await setInterval_('15', '15m', 100);
    if (m15.error) throw new Error(`15m: ${m15.error}`);
    await sleep(300);
    await shot('spread-chart');
    await grabText();
    // The search of a spread opens on its whole expression.
    await cdp.eval(`__t.click('${sel('symbol-button')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 5000, 'the symbol search');
    const prefilled = await searchValue();
    if (prefilled !== SPREAD.text) throw new Error(`the search of a spread opens with "${prefilled}" in the field, TradingView's with the expression`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the symbol search to close');
    return `${c.symbol}: ${c.bars} bars of 15m, legend "${legendText(title)}", 3 closed bars = the legs' 1m bars by the rule (O ${bars[2].open.toPrecision(8)} H ${bars[2].high.toPrecision(8)} L ${bars[2].low.toPrecision(8)} C ${bars[2].close.toPrecision(8)}), volume = the legs' sum; ${live}; quote ${quote.price.toPrecision(6)}; 1h from 5m bars (${h1.bars} bars), 1D from daily bars (${d1.bars} bars)${info}${inds}${ops}; ${requestsSince('api.binance.com', t0)} Binance REST requests`;
  });

  if (!vp.mobile) {
    await step("spreads: the watchlist's add-symbol dialog takes an expression with Enter (rows carry no add mark while it is typed); the row shows the short expression, the first symbol's logo and a price from the legs; row, chart and a drawing on the spread survive a reload; the bin removes the row", async () => {
      const before = await W.symbols();
      await openSpreadSearch('watchlist-add');
      if ((await cdp.eval(`document.querySelector('${sel('symbol-search')}').getAttribute('data-mode')`)) !== 'watchlist') throw new Error('the add-symbol dialog did not open');
      await typeSearch(SPREAD.text);
      await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="BTCUSDT"]')}') === 1`, 20000, 'rows for the operand');
      const marks = await cdp.eval(`({ add: __t.count('${sel('search-add')}'), added: __t.count('${sel('search-row', '[data-added]')}') })`);
      if (marks.add || marks.added) throw new Error(`rows of an expression carry add marks: ${js(marks)}`);
      await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
      await cdp.key('Enter', 'Enter', 13);
      await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 4000, 'the dialog to close on Enter');
      const row = sel('wl-row', `[data-symbol="${SPREAD.id}"]`);
      const shown = await cdp.waitFor(`(() => { const r = document.querySelector(${js(row)}); if (!r) return null; const t = r.innerText.replace(/\\s+/g, ' ').trim(); return /\\d\\.\\d/.test(t) ? { text: t, source: r.getAttribute('data-source'), logo: (r.querySelector('img') || {}).src || '' } : null; })()`, 20000, 'the row of the spread with a price');
      if (!shown.text.startsWith(SPREAD.short) || shown.source !== 'spread') throw new Error(`the row reads ${js(shown)}`);
      const after = await W.symbols();
      if (after.length !== before.length + 1 || !after.includes(SPREAD.id)) throw new Error(`the list went from ${before.length} to ${after.length} symbols`);
      await shot('spread-watchlist');
      // A click on the row opens the spread; a reload brings both back.
      await cdp.eval(`__t.click(${js(row)})`);
      const c = await waitChart(`c.symbol === ${js(SPREAD.id)} && c.bars >= 200`, 'the spread from its row');
      if (c.error) throw new Error(c.error);
      // A drawing on the spread is kept under the spread's own id.
      await D.clear();
      const p = await D.at(0.42, 0.37);
      await D.move(p.x, p.y);
      await D.chord('h', 'KeyH', 72, ALT);
      const drawn = await D.wait(`d.count === 1 && d.list[0].tool === 'hLine'`, 'Alt + H to draw a line on the spread');
      const level = drawn.list[0].points[0].price;
      await cdp.key('Escape', 'Escape', 27);
      await reload(`__t.chart('chart-1').symbol === ${js(SPREAD.id)}`, 'the spread chart after a reload');
      await cdp.waitFor(`__t.count(${js(row)}) === 1`, 8000, 'the row after the reload');
      const kept = await D.wait(`d.count === 1`, 'the drawing of the spread after the reload');
      const stored = await D.saved(SPREAD.id);
      if (!stored || !stored.drawings || stored.drawings.length !== 1 || Math.abs(kept.list[0].points[0].price - level) > 1e-9) throw new Error(`the drawing after the reload: ${js({ stored: stored && stored.drawings && stored.drawings.length, level, now: kept.list[0].points[0].price })}`);
      await D.clear();
      const live = await liveUpdate(SPREAD.id, 60000, 'a live update after the reload');
      await W.hover(row);
      await W.visible(`${row} ${sel('wl-remove')}`, 'the bin on the hovered row');
      await cdp.eval(`__t.click(${js(`${row} ${sel('wl-remove')}`)})`);
      await cdp.waitFor(`__t.count(${js(row)}) === 0`, 4000, 'the row to go');
      if (js(await W.symbols()) !== js(before)) throw new Error('the list is not what it was before the spread');
      await leaveSpread();
      return `row "${shown.text.slice(0, 60)}"${shown.logo ? `, logo ${shown.logo.split('/').pop()}` : ''}; a line at ${level.toPrecision(6)} stored under openview_drawings_v2_${SPREAD.id}; reload: chart, row and drawing back, ${live}`;
    });
  }

  await step("spreads: an alert on a spread is created in the app and fired by the service from its legs' prices (dry-run chat); the message links back with the spread's id, and that link opens it; an expression in the address opens too", async () => {
    const panelBefore = await sidePanel();
    await leaveSpread();
    await openSpreadSearch();
    // Bare tickers, lower case, spaces: each goes to its first exact match of the search (Binance here), as
    // TradingView gives a bare ticker a default exchange.
    await typeSearch('zecusdt / btcusdt');
    await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
    await cdp.key('Enter', 'Enter', 13);
    const c = await waitChart(`c.symbol === ${js(SPREAD.id)} && c.bars >= 200`, 'the spread from "zecusdt / btcusdt"');
    if (c.error) throw new Error(c.error);
    const name = `Spread check ${vp.name}`;
    await AL.listen();
    await AL.open();
    const f = await AL.fields();
    if (!f.title.includes(SPREAD.short)) throw new Error(`the editor is titled "${f.title}"`);
    await AL.pick('alert-condition', 'Greater Than');
    await cdp.eval(`__t.type('${sel('alert-price')}', '0.000001')`);
    await cdp.eval(`__t.type('${sel('alert-name')}', ${js(name)})`);
    await AL.save();
    const mine = (list) => list.find((a) => a.name === name);
    const saved = mine(await AL.service((list) => !!mine(list), 'the alert on the spread'));
    const want = { symbol: SPREAD.id, ticker: SPREAD.short, exchange: 'Binance', condition: 'greater', value: 0.000001, trigger: 'once', chats: ['0'] };
    for (const [key, value] of Object.entries(want)) if (js(saved[key]) !== js(value)) throw new Error(`the service has ${key} = ${js(saved[key])}, the dialog said ${js(value)}`);
    const t0 = Date.now();
    const fired = mine(await AL.service((list) => { const a = mine(list); return !!a && a.fireCount === 1 && a.status === 'stopped' && a.deliveries.length === 1 && a.deliveries[0].ok !== null; }, 'the spread alert triggered', 60000));
    const chartClose = (await cdp.eval(`__t.chart('chart-1')`)).last.close;
    if (!fired.deliveries[0].dryRun || fired.deliveries[0].messageId !== undefined) throw new Error(`the send was not a dry run: ${js(fired.deliveries)}`);
    if (!near(fired.lastFiredPrice, chartClose, 2)) throw new Error(`the service fired at ${fired.lastFiredPrice}; the chart's ratio is ${chartClose}`);
    const text = lastDryRun('0', name);
    const link = `${BASE.replace(/\/+$/, '')}/?symbol=${encodeURIComponent(SPREAD.id)}`;
    if (!text || !text.includes(`🔔 ${SPREAD.short} (Binance) greater than 0.000001 — now `) || !text.endsWith(link)) throw new Error(`the Telegram message reads ${js(text)}`);
    await alertsApi('DELETE', `/api/alerts/${saved.id}`);
    await AL.service((list) => !mine(list), 'the spread alert gone');
    // The link of the message, then TradingView's writing of the expression in the address.
    await leaveSpread();
    await navigate(link, `__t.chart('chart-1').symbol === ${js(SPREAD.id)}`, "the spread from its alert's link");
    if ((await cdp.eval('location.search')) !== '') throw new Error('the address keeps ?symbol=');
    await leaveSpread();
    await navigate(`${BASE.replace(/\/+$/, '')}/?symbol=${SPREAD.text}`, `__t.chart('chart-1').symbol === ${js(SPREAD.id)}`, 'the spread from an expression in the address');
    // Creating an alert opened the Alerts widget: the side panel goes back to what it was for the steps after this one.
    await closeAlertsPanel(panelBefore);
    await leaveSpread();
    return `fired at ${fired.lastFiredPrice.toPrecision(6)} (chart ${chartClose.toPrecision(6)}) ${((fired.lastFiredAt - t0) / 1000).toFixed(1)} s after it was saved; message ${js(text)}; "zecusdt / btcusdt", ${link} and ?symbol=${SPREAD.text} all open ${SPREAD.id}`;
  });

  await step('spreads: what TradingView calls an invalid symbol (a doubled operator, an unknown symbol) says "Invalid symbol" on the chart with the reason in a notice; a pair Binance delisted keeps its history (BINANCE:XMRUSDT/BINANCE:ZECUSDT ends in February 2024)', async () => {
    await AL.listen();
    const tryText = async (text, reason) => {
      await openSpreadSearch();
      await typeSearch(text);
      await sleep(200);
      await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
      await cdp.key('Enter', 'Enter', 13);
      const err = await cdp.waitFor(`(() => { const e = document.querySelector('${sel('chart-error')}'); return e ? e.innerText : null; })()`, 15000, `the chart's answer to ${text}`);
      if (!/^Invalid symbol/.test(err.trim())) throw new Error(`${text}: the chart says ${js(err)}`);
      const said = (await AL.heard()).toasts.find((t) => t.startsWith('Invalid symbol: '));
      if (!said || !reason.test(said)) throw new Error(`${text}: the notice reads ${js(said)}`);
      const title = await legendTitle();
      await leaveSpread();
      return `${text} → "${said}" (legend "${title.ticker}")`;
    };
    const doubled = await tryText('BINANCE:ZECUSDT//BINANCE:BTCUSDT', /Unexpected "\/" at position 17/);
    await AL.listen();
    const unknown = await tryText('BINANCE:NOSUCHCOINX/BINANCE:BTCUSDT', /Unknown symbol "BINANCE:NOSUCHCOINX"/);
    // Binance stopped trading XMRUSDT on 20 February 2024: the spread ends there, as its chart does on TradingView.
    await openSpreadSearch();
    await typeSearch('BINANCE:XMRUSDT/BINANCE:ZECUSDT');
    await cdp.eval(`document.querySelector('${sel('symbol-search-input')}').focus()`);
    await cdp.key('Enter', 'Enter', 13);
    const c = await waitChart(`c.symbol === '=XMRUSDT/ZECUSDT' && c.bars >= 200`, 'the bars of the delisted pair');
    if (c.error) throw new Error(c.error);
    const last = new Date(c.last.timestamp).toISOString();
    if (!last.startsWith('2024-02-20')) throw new Error(`the last bar is ${last}; Binance's XMRUSDT ends on 2024-02-20`);
    const [bar] = await closedBars(1);
    const [x, z] = [await klines('XMRUSDT', '1m', bar.timestamp, 15), await klines('ZECUSDT', '1m', bar.timestamp, 15)];
    const want = expectBar(x, z, bar.timestamp, 15 * 60000);
    if (!sameBar(bar, want)) throw new Error(`bar ${new Date(bar.timestamp).toISOString()}: chart ${js([bar.open, bar.high, bar.low, bar.close])}, the legs give ${js(want)}`);
    await sleep(2500);
    const still = await cdp.eval(`__t.chart('chart-1')`);
    if (still.liveUpdates !== 0 || still.last.timestamp !== c.last.timestamp) throw new Error(`a spread that ended got ${still.liveUpdates} live updates`);
    await shot('spread-ended');
    await leaveSpread();
    return `${doubled}; ${unknown}; =XMRUSDT/ZECUSDT: ${c.bars} bars to ${last}, XMR/ZEC ${bar.close.toFixed(4)} there, no live bar`;
  });
}
