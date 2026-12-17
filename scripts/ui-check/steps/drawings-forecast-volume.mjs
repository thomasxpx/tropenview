import { js, sel, sleep } from '../config.mjs';

/** Forecasting tools and volume tools (anchored VWAP, volume profiles) against the bars. */
export async function forecastVolumeSteps(ctx) {
  const { step, D, cdp, shot, reload } = ctx;
  await step('forecasting tools: the Sector\'s wedge; Position forecast\'s curve, labels and SUCCESS / FAILURE against the bars, no clone; Bars pattern copies the bars between its clicks, its modes, Mirrored and Flipped; Ghost feed\'s random candles, their height from the chart, ended on the last bar, kept across a reload', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const near = (a, b, what, tol = 1) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const dialog = sel('drawing-settings');
    const local = (s, q) => ({ x: q.x - s.pane.left, y: q.y - s.pane.top });
    const bars = () => cdp.eval(`__openview.barsOf('chart-1').map((b) => [b.timestamp, b.open, b.high, b.low, b.close])`);
    const openSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    };
    const closeSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    };

    // Sector: the third point is kept at the second one's distance; one Background row with two colours.
    await D.place('prediction', 'projection', [[0.3, 0.5], [0.42, 0.4], [0.4, 0.62]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the sector');
    let d = s.list[0];
    let p = d.px.map((q) => local(s, q));
    const radius = Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y);
    near(d.info.radius, radius, 'the sector\'s radius');
    near(Math.hypot(p[2].x - p[0].x, p[2].y - p[0].y), radius, 'the third point\'s distance from the centre', 1.5);
    await openSettings();
    const sectorRows = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-fill')}, ${dialog} ${sel('drawing-settings-line')}')).map((r) => r.innerText.trim() + ':' + r.querySelectorAll('${sel('drawing-settings-color')}, ${sel('drawing-settings-color2')}').length).join(' | ')`);
    if (sectorRows !== 'Background:2 | Border:1') throw new Error(`the sector's Style rows: ${sectorRows}`);
    await closeSettings();
    await shot('drawing-sector');

    // Position forecast: from a bar in the past up to a later one.
    await D.clear();
    const all = await bars();
    const indexOf = (time) => all.findIndex((b) => b[0] === time);
    await D.place('prediction', 'forecast', [[0.3, 0.6], [0.45, 0.3]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the forecast');
    d = s.list[0];
    if (d.tool !== 'forecast' || d.points.length !== 2) throw new Error(`drawn: ${js(d)}`);
    const [A, B] = d.points;
    const iA = indexOf(A.time);
    const iB = indexOf(B.time);
    if (iA < 0 || iB <= iA) throw new Error(`the forecast's points are on bars ${iA} and ${iB}`);
    const minus = '\u2212';
    const fmt = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const delta = B.price - A.price;
    const pct = (delta / Math.abs(A.price)) * 100;
    const wantLine1 = `${delta < 0 ? minus : ''}${fmt(Math.abs(delta))} (${pct < 0 ? minus : ''}${Math.abs(pct).toFixed(2)}%)`;
    if (d.info.target[0] !== wantLine1) throw new Error(`target label line 1 "${d.info.target[0]}", expected "${wantLine1}"`);
    const minutes = (iB - iA) * 15;
    const span = `${Math.floor(minutes / 1440) ? `${Math.floor(minutes / 1440)}d ` : ''}${Math.floor((minutes % 1440) / 60) ? `${Math.floor((minutes % 1440) / 60)}h ` : ''}${minutes % 60 ? `${minutes % 60}m` : ''}`.trim();
    if (d.info.target[1] !== `in ${span}`) throw new Error(`target label line 2 "${d.info.target[1]}", expected "in ${span}" (${iB - iA} bars of 15 minutes)`);
    if (d.info.target[2] !== fmt(B.price) || d.info.source[0] !== fmt(A.price)) throw new Error(`prices on the labels: ${js(d.info.target)} ${js(d.info.source)}`);
    if (!/^\d{4}-\d\d-\d\d  \d\d:\d\d$/.test(d.info.target[3]) || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(d.info.source[1])) throw new Error(`dates on the labels: "${d.info.target[3]}", "${d.info.source[1]}"`);
    // The status is read on the target's own bar: reached there = success, otherwise failure (it is not the last bar).
    const wantStatus = all[iB][2] >= B.price ? 1 : 2;
    if (d.info.status !== wantStatus || d.info.up !== true) throw new Error(`status ${d.info.status} (up ${d.info.up}), the bar's high is ${all[iB][2]} against the target ${B.price}`);
    // The target dragged down under that bar's high succeeds; dragged beyond the last bar it waits.
    const target = D.handle(d, 1);
    const source = D.handle(d, 0);
    if (wantStatus === 2) {
      // Half way down to the source is under the bar's high unless the bar never came there: then it stays a failure, which is also right.
      await D.drag(target.x, target.y, target.x, Math.round((target.y + source.y) / 2), 6);
      s = await D.wait(`d.list[0].points[1].price < ${B.price}`, 'the target to come down');
      const now = s.list[0];
      const want = all[iB][2] >= now.points[1].price ? 1 : 2;
      if (now.info.status !== want) throw new Error(`after the drag: status ${now.info.status}, the bar's high ${all[iB][2]} against ${now.points[1].price}`);
    }
    s = await D.state();
    const t2 = D.handle(s.list[0], 1);
    await D.drag(t2.x, t2.y, s.pane.left + s.pane.width - 20, t2.y, 8);
    s = await D.wait(`d.list[0].points[1].time > ${all[all.length - 1][0]}`, 'the target to be in the future');
    if (s.list[0].info.status !== 0) throw new Error(`a target beyond the last bar has status ${s.list[0].info.status}`);
    // TradingView's cloneable() false: no Clone and no Copy in the toolbar's menu.
    await cdp.eval(`__t.click('${sel('drawing-bar-more')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-more-menu')}') === 1`, 4000, 'the toolbar\'s menu');
    const cloneRows = await cdp.eval(`__t.count('${sel('drawing-clone')}') + __t.count('${sel('drawing-copy')}')`);
    await cdp.key('Escape', 'Escape', 27);
    await sleep(150);
    if (cloneRows !== 0) throw new Error('a position forecast offers Clone or Copy');
    await openSettings();
    const forecastRows = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-fill')}, ${dialog} ${sel('drawing-settings-line')}')).map((r) => r.innerText.trim()).join(' | ')`);
    if (forecastRows !== 'Line | Source text | Source background | Source border | Target text | Target background | Target border | Success text | Success background | Failure text | Failure background') throw new Error(`the forecast's Style rows: ${forecastRows}`);
    await closeSettings();
    await shot('drawing-forecast');

    // Bars pattern: the bars between the two clicks, copied; the points over the first bar's high and the last bar's low.
    await D.clear();
    await D.place('prediction', 'barsPattern', [[0.3, 0.5], [0.42, 0.5]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info`, 'the bars pattern');
    d = s.list[0];
    const i0 = indexOf(d.points[0].time);
    const i1 = indexOf(d.points[1].time);
    if (i0 < 0 || i1 <= i0) throw new Error(`the pattern's points are on bars ${i0} and ${i1}`);
    const copied = d.data.pattern;
    if (copied.length !== i1 - i0 + 1 || d.info.bars !== copied.length) throw new Error(`${copied.length} bars copied (${d.info.bars} drawn) for bars ${i0} to ${i1}`);
    copied.forEach((b, k) => {
      const real = all[i0 + k];
      if (b[0] !== real[1] || b[1] !== real[2] || b[2] !== real[3] || b[3] !== real[4]) throw new Error(`copied bar ${k} is ${js(b)}, the chart's is ${js(real.slice(1))}`);
    });
    near(d.points[1].price - d.points[0].price, all[i1][3] - all[i0][2], 'the second point against the first: the last low less the first high', 1e-6);
    p = d.px.map((q) => local(s, q));
    // The first point sits 5% of the pane over the first bar's high.
    near(d.info.scale, 1, 'the pattern\'s scale as drawn', 1e-6);
    near(d.info.spacing, (p[1].x - p[0].x) / (copied.length - 1), 'the distance between its bars', 0.01);
    near(d.info.xs[0], p[0].x, 'its first bar', 1.5);
    near(d.info.xs[1], p[1].x, 'its last bar', 1.5);
    near(d.info.shift, -0.05 * s.pane.height, 'the pattern over the bars it copies (5% of the pane)', 1.5);
    // The second point dragged right spreads the bars; it cannot pass the first.
    const end = D.handle(d, 1);
    await D.drag(end.x, end.y, end.x + 120, end.y, 6);
    s = await D.wait(`d.list[0].points[1].time > ${d.points[1].time}`, 'the second point to move right');
    d = s.list[0];
    p = d.px.map((q) => local(s, q));
    near(d.info.spacing, (p[1].x - p[0].x) / (copied.length - 1), 'the distance between its bars after the drag', 0.01);
    if (d.data.pattern.length !== copied.length) throw new Error('the drag changed the copied bars');
    const end2 = D.handle(d, 1);
    const first = D.handle(d, 0);
    await D.drag(end2.x, end2.y, first.x - 80, end2.y, 8);
    s = await D.state();
    if (!(s.list[0].points[1].time > s.list[0].points[0].time)) throw new Error('the second point passed the first');
    const end3 = D.handle(s.list[0], 1);
    await D.drag(end3.x, end3.y, first.x + 260, end3.y + 60, 8);
    s = await D.wait(`d.list[0].points[1].time > ${d.points[0].time} + 10 * 900000`, 'the second point to move back to the right');
    await shot('drawing-bars-pattern');
    // Mode: TradingView's seven, in its order; a line through the closes ends on the last close.
    await openSettings();
    await cdp.eval(`__t.click('${sel('drawing-select-mode')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-select-mode-menu')} ${sel('select-option')}') === 7`, 4000, 'the seven modes');
    const modes = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-select-mode-menu')} ${sel('select-option')}')).map((o) => o.innerText.trim()).join(' / ')`);
    if (modes !== 'HL bars / OC bars / Line - close / Line - open / Line - high / Line - low / Line - HL/2') throw new Error(`modes: ${modes}`);
    await cdp.eval(`document.querySelectorAll('${sel('drawing-select-mode-menu')} ${sel('select-option')}')[2].click()`);
    s = await D.wait(`d.list[0].style.mode === 1`, 'the line through the closes');
    if (s.list[0].info.firstPrice !== all[i0][4] || s.list[0].info.lastPrice !== all[i1][4]) throw new Error(`Line - close runs from ${s.list[0].info.firstPrice} to ${s.list[0].info.lastPrice}, the closes are ${all[i0][4]} and ${all[i1][4]}`);
    const patternRows = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0]).join(' | ')`);
    if (patternRows !== 'Color | Mode | Mirrored | Flipped') throw new Error(`the pattern's Style rows: ${patternRows}`);
    if (await cdp.eval(`__t.count('${sel('drawing-settings-tab-coords')}')`)) throw new Error('a bars pattern has a Coordinates tab');
    await closeSettings();
    // Mirrored and Flipped from the context menu (TradingView's additional actions): each swaps the points' prices.
    s = await D.state();
    const before = s.list[0].points.map((q) => q.price);
    const menuAt = async () => {
      const st = await D.state();
      const l = st.list[0];
      // A point of the line itself: its middle bar.
      await D.rightClick(Math.round(st.pane.left + (l.info.xs[0] + l.info.xs[1]) / 2), Math.round((l.px[0].y + l.px[1].y) / 2));
      return cdp.eval(`__t.count('${sel('drawing-menu')}')`);
    };
    let opened = await menuAt();
    if (!opened) {
      // The middle of a line through the closes is not on the straight line between its ends: use its first point.
      const st = await D.state();
      await D.rightClick(Math.round(st.list[0].px[0].x + 1), Math.round(st.list[0].px[0].y));
      opened = await cdp.eval(`__t.count('${sel('drawing-menu')}')`);
    }
    if (!opened) throw new Error('no context menu on the bars pattern');
    const checks = await cdp.eval(`['mirrored', 'flipped'].map((k) => { const b = document.querySelector('[data-testid="drawing-menu-' + k + '"]'); return b ? b.innerText.trim() + ':' + b.getAttribute('data-checked') : 'none'; }).join(' | ')`);
    if (checks !== 'Mirrored:false | Flipped:false') throw new Error(`the pattern's menu rows: ${checks}`);
    await cdp.eval(`__t.click('${sel('drawing-menu-mirrored')}')`);
    s = await D.wait(`d.list[0].style.mirrored === true`, 'the mirrored pattern');
    near(s.list[0].points[0].price, before[1], 'the first point after Mirrored (the second one\'s price)', 1e-6);
    near(s.list[0].points[1].price, before[0], 'the second point after Mirrored', 1e-6);
    await shot('drawing-bars-pattern-mirrored');
    await D.clear();

    // Ghost feed: three clicks and one more on the last point's bar, which ends it.
    const clicks = await D.place('prediction', 'ghostFeed', [[0.55, 0.5], [0.66, 0.4], [0.76, 0.55]]);
    if ((await D.state()).draft !== 3) throw new Error(`${(await D.state()).draft} points placed after three clicks`);
    await D.click(clicks[2].x, clicks[2].y + 30);
    s = await D.wait(`d.count === 1 && !d.tool && d.list[0].info`, 'the ghost feed to end on a click on its last bar');
    d = s.list[0];
    if (d.tool !== 'ghostFeed' || d.points.length !== 3) throw new Error(`drawn: a ${d.tool} of ${d.points.length} points`);
    const gi = d.points.map((q) => Math.round((q.time - all[0][0]) / 900000));
    // A bar on every bar of the first segment, one fewer on the later ones (TradingView's _range).
    if (d.info.segments[0] !== gi[1] - gi[0] || d.info.segments[1] !== gi[2] - gi[1] - 1) throw new Error(`segments of ${js(d.info.segments)} bars between bars ${js(gi)}`);
    // The bar height starts at the chart's average high - low, in minticks.
    const atr = Math.round((all.reduce((sum, b) => sum + (b[2] - b[3]), 0) / all.length) * 100);
    if (Math.abs(d.style.averageHL - atr) > Math.max(2, atr * 0.01)) throw new Error(`Avg HL starts at ${d.style.averageHL}, the chart's average bar is ${atr} minticks`);
    if (d.info.base !== 100 || !(d.data.seed > 0)) throw new Error(`ghost feed: ${js(d.info)} ${js(d.data)}`);
    const seed = d.data.seed;
    // Inputs and Style as TradingView's dialog; a new variance draws new bars.
    const onBody = { x: Math.round((d.px[0].x + d.px[1].x) / 2), y: Math.round((d.px[0].y + d.px[1].y) / 2) };
    await D.click(onBody.x, onBody.y);
    await D.wait(`d.selected`, 'the ghost feed to be selected');
    await openSettings();
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((t) => t.innerText.trim()).join(' | ')`);
    if (tabs !== 'Inputs | Style | Coordinates | Visibility') throw new Error(`the ghost feed's tabs: ${tabs}`);
    const inputs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0]).join(' | ')`);
    if (inputs !== 'Avg HL in minticks | Variance') throw new Error(`Inputs: ${inputs}`);
    await D.setValue(sel('drawing-number-variance'), '80');
    s = await D.wait(`d.list[0].style.variance === 80 && d.list[0].data.seed !== ${seed}`, 'new bars after a change of the variance');
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-style')}')`);
    const styleRows = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0] + ':' + r.querySelectorAll('${sel('drawing-settings-color')}, ${sel('drawing-settings-color2')}').length).join(' | ')`);
    if (styleRows !== 'Candles:2 | Borders:2 | Wick:1 | Transparency:0') throw new Error(`Style: ${styleRows}`);
    await closeSettings();
    const kept = (await D.state()).list[0].data.seed;
    await shot('drawing-ghost-feed');
    // Kept across a reload: the same points and the same bars.
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    s = await D.state();
    if (s.list[0].tool !== 'ghostFeed' || s.list[0].data.seed !== kept || s.list[0].style.averageHL !== d.style.averageHL) throw new Error(`after the reload: ${js({ tool: s.list[0].tool, data: s.list[0].data, hl: s.list[0].style.averageHL })}`);
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `sector; forecast "${wantLine1}" in ${span} with status ${wantStatus}, waiting in the future, no clone; bars pattern of ${copied.length} bars copied, spread, seven modes, mirrored; ghost feed of ${d.info.segments.join(' + ')} candles at ${d.style.averageHL} minticks, new bars with the variance, kept across a reload`;
  });

  await step('volume tools: Anchored VWAP against the bars (its bands by deviation and by per cent, the anchor on the VWAP, TradingView\'s dialog, no clone, moved to another bar); Anchored volume profile from one minute bars against a profile worked out again here (rows, POC, value area), its width and placement, values, delta, rows by ticks, VAH and VAL, kept across a reload with no new history', async () => {
    await D.clear();
    const errorsBefore = cdp.exceptions.length;
    const dialog = sel('drawing-settings');
    const near = (a, b, what, tol) => {
      if (!(Math.abs(a - b) <= tol)) throw new Error(`${what}: ${a} against ${b}`);
    };
    const openSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    };
    const closeSettings = async () => {
      await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    };
    const tabs = () => cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((t) => t.innerText.trim()).join(' | ')`);
    const rows = () => cdp.eval(`Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).map((r) => r.innerText.trim().split('\\n')[0]).join(' | ')`);
    const pickOption = async (key, index) => {
      await cdp.eval(`__t.click('${sel(`drawing-select-${key}`)}')`);
      await cdp.waitFor(`__t.count('${sel(`drawing-select-${key}-menu`)} ${sel('select-option')}') > ${index}`, 4000, `the options of ${key}`);
      const text = await cdp.eval(`Array.from(document.querySelectorAll('${sel(`drawing-select-${key}-menu`)} ${sel('select-option')}')).map((o) => o.innerText.trim()).join(' / ')`);
      await cdp.eval(`document.querySelectorAll('${sel(`drawing-select-${key}-menu`)} ${sel('select-option')}')[${index}].click()`);
      return text;
    };
    /** The checkbox of a Style row, found by the row's name. */
    const toggleRow = (label) =>
      cdp.eval(`(() => { const row = Array.from(document.querySelectorAll('${dialog} ${sel('drawing-settings-body')} > *')).find((r) => r.innerText.trim().split('\\n')[0] === ${js(label)}); if (!row) throw new Error('no row ' + ${js(label)}); row.querySelector('[role="checkbox"]').click(); return true; })()`);
    /** The drawing and the chart's bars as they are at one moment (a tick between two reads would move the last bar). */
    const snapshot = (lower) =>
      cdp.eval(`(() => { const c = __t.chart('chart-1'); return { s: c.drawing, bars: __openview.barsOf('chart-1').map((b) => [b.timestamp, b.open, b.high, b.low, b.close, b.volume]), sub: ${lower ? `(__openview.lowerBars(c.symbol, ${js(lower)}) || []).map((b) => [b.timestamp, b.open, b.high, b.low, b.close, b.volume])` : 'null'} }; })()`);
    /** A comparison that a tick may have crossed is made again. */
    const settled = async (check, lower) => {
      let error = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        const snap = await snapshot(lower);
        try {
          return check(snap);
        } catch (e) {
          error = e;
          await sleep(350);
        }
      }
      throw error;
    };
    const hlc3 = (b) => (b[2] + b[3] + b[4]) / 3;
    const vwapOf = (bars, start, source) => {
      let pv = 0;
      let v = 0;
      let pv2 = 0;
      let first = null;
      let n = 0;
      for (const b of bars) {
        if (b[0] < start) continue;
        const src = source(b);
        if (first === null) first = src;
        pv += src * b[5];
        v += b[5];
        pv2 += src * src * b[5];
        n++;
      }
      const vwap = pv / v;
      return { first, vwap, dev: Math.sqrt(Math.max(0, pv2 / v - vwap * vwap)), n };
    };

    // --- Anchored VWAP: one click on a bar.
    await D.place('prediction', 'anchoredVwap', [[0.45, 0.5]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info && d.list[0].info.bars > 1`, 'the anchored VWAP');
    let d = s.list[0];
    if (d.tool !== 'anchoredVwap' || d.points.length !== 1) throw new Error(`drawn: ${js({ tool: d.tool, points: d.points })}`);
    const start = d.points[0].time;
    const tol = (price) => Math.abs(price) * 2e-9 + 1e-9;
    let numbers = await settled(({ s: now, bars }) => {
      const info = now.list[0].info;
      const want = vwapOf(bars, start, hlc3);
      if (info.bars !== want.n) throw new Error(`${info.bars} bars against ${want.n}`);
      near(info.first, want.first, 'the VWAP of its first bar (that bar\'s HLC3)', tol(want.first));
      near(info.vwap, want.vwap, 'the VWAP', tol(want.vwap));
      near(info.upper[0], want.vwap + want.dev, 'upper band #1', tol(want.vwap));
      near(info.lower[0], want.vwap - want.dev, 'lower band #1', tol(want.vwap));
      if (info.upper[1] !== null || info.upper[2] !== null) throw new Error(`bands #2 and #3 are calculated by default: ${js(info.upper)}`);
      // The VWAP, the two lines of band #1 and the background between them.
      if (info.lines !== 3 || !info.filled) throw new Error(`drawn: ${info.lines} lines, background ${info.filled}`);
      return want;
    });
    // Its one anchor sits on the VWAP over the bar that was clicked.
    if (d.handles.length !== 1) throw new Error(`anchors: ${js(d.handles)}`);
    near(D.handle(d, 0).x, d.px[0].x, 'the anchor over its bar', 1);
    await openSettings();
    if ((await tabs()) !== 'Inputs | Style | Visibility') throw new Error(`the VWAP's tabs: ${await tabs()}`);
    if ((await rows()) !== 'BANDS SETTINGS | Bands Calculation Mode | Bands Multiplier #1 | Bands Multiplier #2 | Bands Multiplier #3 | Source') throw new Error(`Inputs: ${await rows()}`);
    await cdp.eval(`__t.click('${sel('drawing-check-band2')}')`);
    await D.wait(`d.list[0].style.band2 === true && d.list[0].info.upper[1] !== null`, 'band #2');
    await settled(({ s: now, bars }) => {
      const want = vwapOf(bars, start, hlc3);
      near(now.list[0].info.upper[1], want.vwap + 2 * want.dev, 'upper band #2', tol(want.vwap));
      if (now.list[0].info.lines !== 5) throw new Error(`${now.list[0].info.lines} lines with two bands`);
    });
    const modes = await pickOption('bandsMode', 1);
    if (modes !== 'Standard Deviation / Percentage') throw new Error(`Bands Calculation Mode: ${modes}`);
    await D.wait(`d.list[0].style.bandsMode === 1`, 'the bands by per cent');
    await settled(({ s: now, bars }) => {
      const want = vwapOf(bars, start, hlc3);
      near(now.list[0].info.upper[0], want.vwap * 1.01, 'upper band #1 at 1%', tol(want.vwap));
      near(now.list[0].info.lower[1], want.vwap * 0.98, 'lower band #2 at 2%', tol(want.vwap));
    });
    const sources = await pickOption('source', 3);
    if (sources !== 'open / high / low / close / hl2 / hlc3 / ohlc4') throw new Error(`Source: ${sources}`);
    await D.wait(`d.list[0].style.source === 3`, 'the VWAP of the closes');
    await settled(({ s: now, bars }) => {
      const want = vwapOf(bars, start, (b) => b[4]);
      near(now.list[0].info.vwap, want.vwap, 'the VWAP of the closes', tol(want.vwap));
    });
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-style')}')`);
    await sleep(150);
    if ((await rows()) !== 'VWAP | Lower band #1 | Upper band #1 | Background #1 | Lower band #2 | Upper band #2 | Lower band #3 | Upper band #3 | Price label') throw new Error(`Style: ${await rows()}`);
    await closeSettings();
    // TradingView's cloneable() false.
    await cdp.eval(`__t.click('${sel('drawing-bar-more')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-more-menu')}') === 1`, 4000, 'the toolbar\'s menu');
    const cloneRows = await cdp.eval(`__t.count('${sel('drawing-clone')}') + __t.count('${sel('drawing-copy')}')`);
    await cdp.key('Escape', 'Escape', 27);
    await sleep(150);
    if (cloneRows !== 0) throw new Error('an anchored VWAP offers Clone or Copy');
    // Dragged to another bar it starts there: on that bar's close now.
    s = await D.state();
    const anchor = D.handle(s.list[0], 0);
    await D.drag(anchor.x, anchor.y, anchor.x - 140, anchor.y - 30, 8);
    s = await D.wait(`d.list[0].points[0].time < ${start}`, 'the anchor on an older bar');
    const moved = s.list[0].points[0].time;
    await settled(({ s: now, bars }) => {
      const want = vwapOf(bars, moved, (b) => b[4]);
      const info = now.list[0].info;
      if (info.start !== moved || info.bars !== want.n) throw new Error(`from ${info.start} over ${info.bars} bars, expected ${moved} over ${want.n}`);
      near(info.first, want.first, 'the VWAP of the new first bar (its close)', tol(want.first));
      near(info.vwap, want.vwap, 'the VWAP from the new anchor', tol(want.vwap));
    });
    await shot('drawing-anchored-vwap');
    await D.clear();

    // --- Anchored volume profile: one click; its rows come from one minute bars.
    await D.place('prediction', 'anchoredVolumeProfile', [[0.5, 0.5]]);
    s = await D.wait(`d.count === 1 && d.selected && !d.tool && d.list[0].info && d.list[0].info.state === 'ready'`, 'the profile to have its bars', 20000);
    d = s.list[0];
    if (d.tool !== 'anchoredVolumeProfile' || d.points.length !== 1) throw new Error(`drawn: ${js({ tool: d.tool, points: d.points })}`);
    if (d.info.interval !== '1m') throw new Error(`a profile of ${d.info.bars} bars on a 15 minute chart is built from ${d.info.interval} bars`);
    const from = d.points[0].time;
    /** The profile worked out again from the same one minute bars. */
    const profileOf = (sub, o) => {
      const used = sub.filter((b) => b[0] >= from);
      const low = Math.min(...used.map((b) => b[3]));
      const high = Math.max(...used.map((b) => b[2]));
      const tick = 0.01;
      let base;
      let step;
      let count;
      if (o.ticks) {
        step = o.rows * tick;
        base = Math.floor(low / step + 1e-9) * step;
        count = Math.floor(high / step + 1e-9) - Math.floor(low / step + 1e-9) + 1;
      } else {
        step = Math.ceil((high - low) / o.rows / tick - 1e-7) * tick;
        base = low;
        count = o.rows;
      }
      const volumes = Array.from({ length: count }, () => [0, 0]);
      const row = (price) => Math.min(count - 1, Math.max(0, Math.floor((price - base) / step)));
      let up = true;
      used.forEach((b, i) => {
        if (b[4] > b[1]) up = true;
        else if (b[4] < b[1]) up = false;
        else if (i > 0 && b[4] > used[i - 1][4]) up = true;
        else if (i > 0 && b[4] < used[i - 1][4]) up = false;
        const k = up ? 0 : 1;
        if (!(b[2] > b[3])) {
          volumes[row(b[4])][k] += b[5];
          return;
        }
        for (let r = row(b[3]); r <= row(b[2]); r++) {
          const lo = Math.max(b[3], base + r * step);
          const hi = Math.min(b[2], base + (r + 1) * step);
          if (hi > lo) volumes[r][k] += (b[5] * (hi - lo)) / (b[2] - b[3]);
        }
      });
      const totals = volumes.map((v) => v[0] + v[1]);
      const total = totals.reduce((a, b) => a + b, 0);
      let poc = 0;
      totals.forEach((t, i) => {
        if (t >= totals[poc]) poc = i;
      });
      let lo = poc;
      let hi = poc;
      let sum = totals[poc];
      const target = (total * 70) / 100;
      while (sum < target && (lo > 0 || hi < count - 1)) {
        const above = hi < count - 1 ? totals[hi + 1] : -1;
        const below = lo > 0 ? totals[lo - 1] : -1;
        const pick = above >= below ? above : below;
        if (sum + pick > target) break;
        sum += pick;
        if (above >= below) hi++;
        else lo--;
      }
      return { used: used.length, low, high, base, step, count, volumes, total, poc: base + (poc + 0.5) * step, vah: base + (hi + 1) * step, val: base + lo * step };
    };
    const compare = (o) => ({ s: now, sub }) => {
      const info = now.list[0].info;
      if (info.state !== 'ready') throw new Error(`state ${info.state}`);
      const want = profileOf(sub, o);
      if (info.bars !== want.used || info.rows !== want.count) throw new Error(`${info.bars} bars in ${info.rows} rows against ${want.used} in ${want.count}`);
      near(info.base, want.base, 'the first row', 1e-6);
      near(info.step, want.step, 'the row size', 1e-6);
      near(info.low, want.low, 'the low of the range', 1e-9);
      near(info.high, want.high, 'the high of the range', 1e-9);
      info.volumes.forEach((v, i) => {
        near(v[0], want.volumes[i][0], `up volume of row ${i}`, 1e-6 * Math.max(1, want.total));
        near(v[1], want.volumes[i][1], `down volume of row ${i}`, 1e-6 * Math.max(1, want.total));
      });
      near(info.poc, want.poc, 'POC', 1e-6);
      near(info.vah, want.vah, 'VAH', 1e-6);
      near(info.val, want.val, 'VAL', 1e-6);
      return { info, want };
    };
    let got = await settled(compare({ rows: 24 }), '1m');
    if (got.info.rows !== 24 || got.info.lines !== 1) throw new Error(`by default: ${got.info.rows} rows, ${got.info.lines} lines (the POC alone)`);
    // On the pane's right edge; the busiest row is 30% of the pane long (less a pixel for each of its two parts).
    near(got.info.edge, s.pane.width, 'the rows start on the pane\'s right edge', 1);
    near(got.info.pocWidth, 0.3 * s.pane.width - 2, 'the length of the busiest row', 1);
    // The box runs from its first bar to the last one, each to its edge.
    const spacing = (await D.view()).spacing;
    near(got.info.box[0], d.px[0].x - s.pane.left - spacing / 2, 'the box from the first bar\'s left edge', 1.5);
    // Its anchor is on the POC over its first bar.
    near(D.handle(d, 0).x, d.px[0].x, 'the anchor over its bar', 1);
    await shot('drawing-anchored-volume-profile');
    await openSettings();
    if ((await tabs()) !== 'Inputs | Style | Coordinates | Visibility') throw new Error(`the profile's tabs: ${await tabs()}`);
    if ((await rows()) !== 'Rows Layout | Row Size | Volume | Value Area Volume') throw new Error(`Inputs: ${await rows()}`);
    // Ten rows; then rows of 10000 ticks (100.00), on the hundreds.
    await D.setValue(sel('drawing-number-rows'), '10');
    await D.wait(`d.list[0].info.rows === 10`, 'ten rows');
    await settled(compare({ rows: 10 }), '1m');
    const layouts = await pickOption('rowsLayout', 1);
    if (layouts !== 'Number Of Rows / Ticks Per Row') throw new Error(`Rows Layout: ${layouts}`);
    // Ten ticks a row are more rows than can be drawn: nothing is, until the rows are larger.
    await D.wait(`d.list[0].info.state === 'rows'`, 'no rows of ten ticks');
    await D.setValue(sel('drawing-number-rows'), '10000');
    await D.wait(`d.list[0].info.state === 'ready' && Math.abs(d.list[0].info.step - 100) < 1e-6`, 'rows of 10000 ticks');
    got = await settled(compare({ rows: 10000, ticks: true }), '1m');
    if (Math.abs(got.info.base / 100 - Math.round(got.info.base / 100)) > 1e-9) throw new Error(`rows of 100.00 start at ${got.info.base}`);
    const volumes = await pickOption('volume', 2);
    if (volumes !== 'Up/Down / Total / Delta') throw new Error(`Volume: ${volumes}`);
    await D.wait(`d.list[0].info.mode === 2`, 'the delta profile');
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-style')}')`);
    await sleep(150);
    const styleRows = await rows();
    if (styleRows !== 'Volume profile | Values | Width (% of the box) | Placement | Up Volume | Down Volume | Value Area Up | Value Area Down | VAH | VAL | POC | Developing POC | Developing VA | Histogram Box | Labels on price scale') throw new Error(`Style: ${styleRows}`);
    const placements = await pickOption('direction', 1);
    if (placements !== 'Right / Left') throw new Error(`Placement: ${placements}`);
    await D.wait(`d.list[0].info.edge === 0`, 'the rows on the left edge');
    await D.setValue(sel('drawing-number-percentWidth'), '50');
    s = await D.wait(`Math.abs(d.list[0].info.pocWidth - (0.5 * d.pane.width - 3)) <= 1`, 'the busiest row half the pane long (three parts in a delta row)');
    for (const label of ['VAH', 'VAL', 'Developing POC', 'Developing VA', 'Values']) await toggleRow(label);
    s = await D.wait(`d.list[0].info.lines === 3 && d.list[0].info.developing > 0 && d.list[0].style.showValues === true`, 'VAH, VAL and the developing lines');
    if (!(s.list[0].info.val < s.list[0].info.poc && s.list[0].info.poc < s.list[0].info.vah)) throw new Error(`levels: ${js({ val: s.list[0].info.val, poc: s.list[0].info.poc, vah: s.list[0].info.vah })}`);
    await closeSettings();
    await shot('drawing-anchored-volume-profile-delta');
    // No clone either; kept across a reload, where its bars are asked for again once and not after that.
    await cdp.eval(`__t.click('${sel('drawing-bar-more')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-more-menu')}') === 1`, 4000, 'the toolbar\'s menu');
    const cloneRows2 = await cdp.eval(`__t.count('${sel('drawing-clone')}') + __t.count('${sel('drawing-copy')}')`);
    await cdp.key('Escape', 'Escape', 27);
    await sleep(150);
    if (cloneRows2 !== 0) throw new Error('an anchored volume profile offers Clone or Copy');
    await reload(`__t.chart('chart-1').drawing.count === 1`);
    s = await D.wait(`d.list[0].info && d.list[0].info.state === 'ready'`, 'the profile after the reload', 20000);
    if (s.list[0].tool !== 'anchoredVolumeProfile' || s.list[0].points[0].time !== from || s.list[0].style.rows !== 10000 || s.list[0].style.volume !== 2) throw new Error(`after the reload: ${js({ tool: s.list[0].tool, points: s.list[0].points, rows: s.list[0].style.rows })}`);
    await settled(compare({ rows: 10000, ticks: true }), '1m');
    // It follows the one minute stream from here on: no request for bars while it is watched.
    const klinesAt = async () => cdp.eval(`performance.getEntriesByType('resource').filter((e) => /klines|candle|kline/.test(e.name)).length`);
    const before = await klinesAt();
    await sleep(6000);
    const after = await klinesAt();
    if (after !== before) throw new Error(`${after - before} request(s) for bars while the profile was only watched`);
    await D.clear();
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 300)}`);
    return `VWAP over ${numbers.n} bars at ${numbers.vwap.toFixed(2)} ± ${numbers.dev.toFixed(2)}, bands by deviation and per cent, the closes as source, moved; profile of ${got.info.bars} one minute bars: ${got.info.rows} rows of ${got.info.step}, POC ${got.info.poc}, value area ${got.info.val} to ${got.info.vah}, the same worked out again; placement, width, delta, lines; kept across a reload, ${after - before} requests for bars while watched`;
  });
}
