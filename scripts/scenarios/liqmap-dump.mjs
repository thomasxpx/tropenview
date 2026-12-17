// The liquidation heatmap against an independent calculation. This half dumps what that needs: the bars of BTCUSDT
// 1h, Binance's open interest as the page keeps it, the field's grid and eight whole columns of it.
//
//   LIQ_DUMP=$TMPDIR/liq.json BASE=http://127.0.0.1:3001 VIEWPORTS=desktop-1440 SCRATCH=scripts/scenarios/liqmap-dump.mjs node scripts/ui-check.mjs
//   python3 scripts/scenarios/liqmap-verify.py $TMPDIR/liq.json
//
// The Python half builds the model again in its own way (sparse books, a plain scan for the open interest of a bar)
// and compares every cell of those columns and the model's totals.
import { writeFileSync } from 'node:fs';
export default async function ({ cdp, sel, js, sleep }) {
  await cdp.key('1');
  await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'interval box');
  await cdp.eval(`__t.type('${sel('interval-input')}', '1h')`);
  await cdp.key('Enter', 'Enter', 13);
  await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.interval === '1h' && c.bars > 100 && document.querySelector('${sel('chart')}').getAttribute('data-loading') === 'false'; })()`, 30000, 'bars');
  await cdp.eval(`__t.click('${sel('open-indicators')}')`);
  await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1 && __t.count('${sel('indicator-row')}') > 5`, 8000, 'indicators dialog');
  await cdp.eval(`__t.type('${sel('indicator-search')}', 'liquidation heatmap')`);
  await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')}') === 1`, 5000, 'row');
  await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="LIQUIDATION_HEATMAP"]')} ${sel('indicator-add')}')`);
  await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
  await cdp.waitFor(`(() => { const s = __t.chart('chart-1').liqmap; return s && s.info && s.info.status === 'ready' ? s : null; })()`, 30000, 'heatmap');
  await sleep(3500);
  // One evaluation, so the bars and the field are of the same moment.
  const dump = await cdp.eval(`(() => {
    const bars = window.__openview.barsOf('chart-1').map((b) => [b.timestamp, b.open, b.high, b.low, b.close, b.volume, b.takerBuyVolume]);
    const s = __t.chart('chart-1').liqmap;
    const n = bars.length;
    const picks = [s.start, s.start + 1, s.start + 50, s.start + 200, s.start + 371, n - 100, n - 10, n - 2];
    const columns = {};
    for (const i of picks) columns[i] = window.__openview.liqColumn('chart-1', i).values;
    return { bars, state: s, columns, oi: JSON.parse(localStorage.getItem('openview_oi_v1_binance:BTCUSDT:3600000')) };
  })()`);
  writeFileSync(process.env.LIQ_DUMP, JSON.stringify(dump));
  console.log('dumped', dump.bars.length, 'bars,', dump.oi.rows.length, 'oi rows, columns', Object.keys(dump.columns).join(','), 'state', js({ start: dump.state.start, cols: dump.state.cols, rows: dump.state.rows, step: dump.state.step, priceMin: dump.state.priceMin, max: dump.state.max, totals: dump.state.totals }));
}
