import { js, sel, sleep } from '../config.mjs';

/** Chart keys, pane double click and pane heights, the legend's title, flag and series menu, the right click. */
export async function paneLegendSteps(ctx) {
  const { step, D, cdp, ALT, CTRL, SHIFT, shot, reload, W } = ctx;
  await step('chart keys: the arrows move the chart a bar, Ctrl + arrows glide, Alt + Shift + arrows reach the first and the last bar, Ctrl + up and down zoom; the wheel keeps the right edge, Ctrl + wheel zooms at the pointer, Shift + wheel scrolls', async () => {
    await D.clear();
    await cdp.key('Escape', 'Escape', 27);
    const p = await D.at(0.5, 0.6);
    await D.move(p.x, p.y);
    await D.chord('r', 'KeyR', 82, ALT);
    await cdp.waitFor(`__t.chart('chart-1').defaultView === true`, 4000, 'Alt + R to reset the view');
    const v0 = await D.view();
    const bar = await cdp.eval(`(() => { const b = __openview.barsOf('chart-1'); return b[b.length - 1].timestamp - b[b.length - 2].timestamp; })()`);
    const scrollIs = (want, tol, label) => cdp.waitFor(`Math.abs(__t.chart('chart-1').scroll - (${want})) < ${tol}`, 6000, label);
    await D.chord('ArrowLeft', 'ArrowLeft', 37, 0);
    await scrollIs(Math.round(v0.scroll) - 1, 0.01, 'ArrowLeft to move the chart one bar back');
    await D.chord('ArrowRight', 'ArrowRight', 39, 0);
    await scrollIs(Math.round(v0.scroll), 0.01, 'ArrowRight to move it one bar forward');
    // Ctrl + arrow glides while the key is down.
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: CTRL });
    await sleep(600);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: CTRL });
    await sleep(800);
    const glided = await D.view();
    if (!(glided.scroll < v0.scroll - 20)) throw new Error(`Ctrl + ArrowLeft held for 0.6 s moved the chart ${v0.scroll - glided.scroll} bars`);
    const settled = (await D.view()).scroll;
    await sleep(300);
    if (Math.abs((await D.view()).scroll - settled) > 0.01) throw new Error('the chart still glides 1.1 s after the key was released');
    // Alt + Shift + arrows: the last bar, the first bar.
    await D.chord('ArrowRight', 'ArrowRight', 39, ALT | SHIFT);
    await scrollIs(v0.scroll, 0.6, 'Alt + Shift + ArrowRight to go to the last bar');
    await D.chord('ArrowLeft', 'ArrowLeft', 37, ALT | SHIFT);
    await cdp.waitFor(`__t.chart('chart-1').scroll < ${v0.scroll} - 100`, 6000, 'Alt + Shift + ArrowLeft to go to the first bar');
    await D.chord('ArrowRight', 'ArrowRight', 39, ALT | SHIFT);
    await scrollIs(v0.scroll, 0.6, 'back at the last bar');
    // Ctrl + up / down: TradingView's zoomIn / zoomOut.
    await D.chord('ArrowUp', 'ArrowUp', 38, CTRL);
    await cdp.waitFor(`Math.abs(__t.chart('chart-1').view.barSpacing - ${v0.spacing * 1.25}) < 0.01`, 3000, 'Ctrl + ArrowUp to zoom in');
    await D.chord('ArrowDown', 'ArrowDown', 40, CTRL);
    await cdp.waitFor(`Math.abs(__t.chart('chart-1').view.barSpacing - ${v0.spacing}) < 0.01`, 3000, 'Ctrl + ArrowDown to zoom out');
    // The wheel alone zooms with the right edge fixed; with Ctrl the bar under the pointer stays; with Shift it scrolls.
    const w = await D.at(0.3, 0.6);
    const under = (v) => v.range.from + 0.3 * (v.range.to - v.range.from);
    let a = await D.view();
    await D.wheel(w.x, w.y, -100);
    let b = await D.view();
    if (!(b.spacing > a.spacing) || Math.abs(b.range.to - a.range.to) > bar) throw new Error(`the wheel must zoom with the right edge fixed: spacing ${a.spacing} → ${b.spacing}, right edge moved ${(b.range.to - a.range.to) / bar} bars`);
    a = b;
    await D.wheel(w.x, w.y, -100, CTRL);
    b = await D.view();
    if (!(b.spacing > a.spacing) || Math.abs(under(b) - under(a)) > 1.5 * bar || Math.abs(b.range.to - a.range.to) < 2 * bar)
      throw new Error(`Ctrl + wheel must zoom around the pointer: spacing ${a.spacing} → ${b.spacing}, the bar under the pointer moved ${(under(b) - under(a)) / bar} bars, the right edge ${(b.range.to - a.range.to) / bar}`);
    a = b;
    await D.wheel(w.x, w.y, 100, SHIFT);
    b = await D.view();
    if (Math.abs(b.spacing - a.spacing) > 0.001 || Math.abs(b.scroll - (a.scroll - 80 / a.spacing)) > 0.5) throw new Error(`Shift + wheel must move the chart 80 px: scroll ${a.scroll} → ${b.scroll}, spacing ${a.spacing} → ${b.spacing}`);
    await D.chord('r', 'KeyR', 82, ALT);
    await cdp.waitFor(`__t.chart('chart-1').defaultView === true`, 4000, 'Alt + R to reset the view');
    return `bar steps, glide of ${Math.round(v0.scroll - glided.scroll)} bars in 0.6 s, first and last bar, zoom 1.25, wheel modifiers`;
  });

  await step('pane double click: maximizes the pane and puts it back; Ctrl + double click collapses it to a strip that opens again; the last open pane stays', async () => {
    const v0 = await D.view();
    if (v0.panes < 3) throw new Error('this step needs two indicator panes (RSI and MACD are added earlier)');
    const heights = v0.layout.heights;
    const layout = (cond, label) => cdp.waitFor(`(() => { const l = __t.chart('chart-1').paneLayout; return (${cond}) ? l : null; })()`, 4000, label);
    // A point of pane `i`, `dy` px under its top edge and right of its legend: the double click must land on the pane.
    const point = async (i, dy) => {
      const s = await D.state();
      const tops = (await cdp.eval(`__t.chart('chart-1').paneLayout`)).tops;
      const p = { x: Math.round(s.pane.left + s.pane.width * (i === 0 ? 0.9 : 0.8)), y: Math.round(s.pane.top + tops[i] - tops[0] + dy) };
      const hit = await cdp.eval(`(() => { const el = document.elementFromPoint(${p.x}, ${p.y}); return el && el.closest('${sel('legend')}, ${sel('pane-buttons')}, ${sel('legend-indicator')}, button') ? el.tagName + ' ' + (el.textContent || '').slice(0, 30) : null; })()`);
      if (hit) throw new Error(`the point ${p.x},${p.y} of pane ${i} is on the legend, not on the pane: ${hit}`);
      return p;
    };
    const dbl = async (i, dy, modifiers = 0) => {
      const p = await point(i, dy);
      await D.dblclick(p.x, p.y, modifiers);
    };
    await dbl(0, 18);
    let l = await layout(`l.maximized === 0`, 'a double click on the main pane to maximize it');
    if (!(l.heights[1] <= 31 && l.heights[2] <= 31 && l.heights[0] > heights[0] + 50)) throw new Error(`maximized pane heights: ${js(l.heights)} (were ${js(heights)})`);
    // The panes folded away show no legend.
    await cdp.waitFor(`__t.count('${sel('legend-indicator', '[data-type="RSI"]')}') + __t.count('${sel('legend-indicator', '[data-type="MACD"]')}') === 0`, 3000, 'the legends of the panes under the maximized one to go');
    await shot('pane-maximized');
    await sleep(600);
    await dbl(0, 18);
    l = await layout(`l.maximized === null && Math.abs(l.heights[0] - ${heights[0]}) <= 2`, 'a second double click to put the panes back');
    await sleep(600);
    await dbl(0, 18, CTRL);
    l = await layout(`l.collapsed === 0 && l.heights[0] === 33`, 'Ctrl + double click to collapse the main pane to 33px');
    await sleep(400);
    // TradingView draws nothing in a collapsed pane and keeps the first line of its legend.
    const strip = await cdp.waitFor(`(() => { const c = document.querySelector('${sel('pane-collapsed', '[data-pane="0"]')}'); const g = document.querySelector('${sel('legend')}'); if (!c || !g) return null; const r = c.getBoundingClientRect(); const lr = g.getBoundingClientRect(); return { h: Math.round(r.height), legend: Math.round(lr.bottom - r.top), collapsed: g.getAttribute('data-collapsed'), symbol: !!g.querySelector('${sel('legend-symbol')}'), currency: document.querySelector('${sel('scale-currency')}').offsetParent !== null }; })()`, 3000, 'the cover of the collapsed pane');
    if (strip.h !== 33 || strip.legend > 33 || strip.collapsed !== 'true' || !strip.symbol || strip.currency) throw new Error(`collapsed main pane: ${js(strip)}`);
    await shot('pane-collapsed');
    // A double click on the strip maximizes the pane (its content shows again), a second one folds it back.
    await dbl(0, 16);
    l = await layout(`l.maximized === 0 && l.collapsed === 0 && l.heights[0] > ${heights[0] + 50}`, 'a double click on the collapsed pane to maximize it');
    if (await cdp.eval(`__t.count('${sel('pane-collapsed')}')`)) throw new Error('the maximized pane is still covered');
    await sleep(600);
    await dbl(0, 18);
    l = await layout(`l.maximized === null && l.collapsed === 0 && l.heights[0] === 33`, 'a second double click to fold it back to the strip');
    await sleep(600);
    // Every pane has its own collapsed flag, and the last open pane cannot be collapsed. A double click on a line of
    // an indicator opens its settings instead (the canvas does not tell where the lines are): another point is tried then.
    const dblFree = async (i, modifiers, cond, label) => {
      for (const dy of [60, 100, 140, 24]) {
        await dbl(i, dy, modifiers);
        await sleep(700);
        if (await cdp.eval(`__t.count('${sel('indicator-settings')}')`)) {
          await cdp.key('Escape', 'Escape', 27);
          await cdp.waitFor(`__t.count('${sel('indicator-settings')}') === 0`, 3000, 'the indicator settings to close');
          continue;
        }
        const now = await cdp.eval(`(() => { const l = __t.chart('chart-1').paneLayout; return (${cond}) ? l : null; })()`);
        if (!now) throw new Error(`timed out waiting for ${label}: ${js(await cdp.eval(`__t.chart('chart-1').paneLayout`))}`);
        return { layout: now, dy };
      }
      throw new Error(`every point tried in pane ${i} was on a line of its indicator`);
    };
    await dblFree(1, CTRL, `l.collapsedPanes.join() === '0,1' && l.heights[1] === 33`, 'Ctrl + double click to collapse the RSI pane too');
    // The MACD pane is the last one open: a plain double click maximizes it and puts it back, with Ctrl nothing happens.
    const free = await dblFree(2, 0, `l.maximized === 2`, 'a double click on the MACD pane to maximize it');
    await sleep(300);
    l = (await dblFree(2, 0, `l.maximized === null && l.collapsedPanes.join() === '0,1'`, 'a second double click to put the MACD pane back')).layout;
    await dbl(2, free.dy, CTRL);
    await sleep(700);
    l = await cdp.eval(`__t.chart('chart-1').paneLayout`);
    if (l.collapsedPanes.join() !== '0,1' || l.maximized !== null || l.heights[2] < 100) throw new Error(`the last open pane must stay open: ${js(l)}`);
    await dbl(1, 10, CTRL);
    l = await layout(`l.collapsedPanes.join() === '0'`, 'Ctrl + double click on the RSI strip to open it');
    await sleep(600);
    await dbl(0, 16, CTRL);
    await layout(`l.collapsed === null && l.maximized === null && Math.abs(l.heights[0] - ${heights[0]}) <= 2 && Math.abs(l.heights[1] - ${heights[1]}) <= 2`, 'Ctrl + double click on the collapsed pane to open it');
    if ((await D.state()).band) throw new Error('the Ctrl + double click left a selection box behind');
    if (await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`)) throw new Error('a double click on a pane opened a dialog');
    return `main pane ${heights[0]}px → maximized → back → collapsed (33px, legend only) → maximized → collapsed → RSI collapsed too, MACD refused → back`;
  });

  await step("pane heights: an indicator pane dragged to a height keeps it in px when a pane is added, when it is removed and across a reload, the price pane gives the room; a pane never resized keeps TradingView's share; heights saved as TradingView's stretch factors are kept the same way", async () => {
    // TradingView shares the chart by stretch factors (1000 per pane, the main pane's doubled), so a pane that is
    // added shrinks every other pane. A manually resized pane is pinned at its share of the
    // chart, the panes never resized keep TradingView's share and the price pane takes the rest (src/chart/paneModel.ts).
    const layout = () => cdp.eval(`(() => { const l = __t.chart('chart-1').paneLayout; return { h: l.heights, tops: l.tops }; })()`);
    const panes = (n, label) => cdp.waitFor(`(() => { const l = __t.chart('chart-1').paneLayout; return l && l.heights.length === ${n} && l.collapsed === null && l.maximized === null; })()`, 10000, label);
    // What the browser keeps: the pins of RSI and MACD, and how many of the old model's factors are left in it.
    const saved = () =>
      cdp.eval(
        `(() => { const ind = JSON.parse(localStorage.getItem('openview_indicators_v2') || '[]'); const of = (t) => ind.find((i) => i.type === t) || {}; const panel = JSON.parse(localStorage.getItem('openview_panels_v1') || '[]').find((p) => p.id === 'chart-1') || {}; return { rsi: of('RSI').paneShare ?? null, macd: of('MACD').paneShare ?? null, factors: ind.filter((i) => i.stretch !== undefined).length + (panel.mainStretch !== undefined ? 1 : 0) }; })()`
      );
    const total = (l) => l.h.reduce((a, b) => a + b, 0);
    const off = (a, b, px = 2) => a.length !== b.length || a.some((h, i) => Math.abs(h - b[i]) > px);
    const addCci = async () => {
      await cdp.eval(`__t.click('${sel('open-indicators')}')`);
      await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 8000, 'indicators dialog');
      await cdp.eval(`__t.type('${sel('indicator-search')}', 'cci')`);
      await cdp.waitFor(`__t.count('${sel('indicator-row', '[data-type="CCI"]')}') === 1`, 5000, 'CCI search result');
      await cdp.eval(`__t.click('${sel('indicator-row', '[data-type="CCI"]')} ${sel('indicator-add')}')`);
      await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
      await panes(4, 'the CCI pane');
      await sleep(400);
      return layout();
    };
    const removeCci = async () => {
      await cdp.eval(`document.querySelector('${sel('legend-indicator', '[data-type="CCI"]')} ${sel('legend-remove')}').click()`);
      await panes(3, 'the CCI pane to go');
      await sleep(400);
      return layout();
    };
    /** Rewrites the saved indicators and the saved chart, then loads the page anew with them. */
    const reloadWith = async (edit, label) => {
      await cdp.eval(
        `(() => { const ind = JSON.parse(localStorage.getItem('openview_indicators_v2')); const panels = JSON.parse(localStorage.getItem('openview_panels_v1')); (${edit})(ind, panels.find((p) => p.id === 'chart-1')); localStorage.setItem('openview_indicators_v2', JSON.stringify(ind)); localStorage.setItem('openview_panels_v1', JSON.stringify(panels)); return true; })()`
      );
      await reload();
      await panes(3, label);
      await sleep(600);
      return layout();
    };

    const l0 = await layout();
    if (l0.h.length !== 3) throw new Error(`this step needs the RSI and MACD panes: ${js(l0)}`);
    const first = await saved();
    if (first.rsi !== null || first.macd !== null) throw new Error(`a pane is pinned before any was resized: ${js(first)}`);
    // Never resized: TradingView's 2000 / 1000 / 1000.
    if (off(l0.h, [total(l0) / 2, total(l0) / 4, total(l0) / 4])) throw new Error(`panes never resized are not TradingView's half and two quarters: ${js(l0.h)}`);
    const pane = (await D.state()).pane;
    const x = Math.round(pane.left + pane.width / 2);
    // The line between the price pane and RSI, 60px down: RSI gives 60px to the price pane, MACD is not part of it.
    const sepY = Math.round(pane.top + l0.tops[1] - 1);
    await D.drag(x, sepY, x, sepY + 60, 8);
    const l1 = await layout();
    if (off(l1.h, [l0.h[0] + 60, l0.h[1] - 60, l0.h[2]])) throw new Error(`after the drag: ${js(l1.h)} from ${js(l0.h)}`);

    // A third indicator pane: RSI keeps its height; CCI and MACD, never resized, have TradingView's fifth each.
    const l2 = await addCci();
    if (Math.abs(l2.h[1] - l1.h[1]) > 2) throw new Error(`RSI's pane is ${l2.h[1]}px with a third pane, ${l1.h[1]}px before it (${js(l2.h)} from ${js(l1.h)})`);
    if (Math.abs(l2.h[2] - total(l2) / 5) > 2 || Math.abs(l2.h[3] - total(l2) / 5) > 2) throw new Error(`MACD and CCI are not TradingView's fifth of ${total(l2)}px: ${js(l2.h)}`);
    if (!(l2.h[0] < l1.h[0] - 60)) throw new Error(`the price pane did not give the room: ${js(l2.h)} from ${js(l1.h)}`);
    await shot('panes-pinned');
    const l3 = await removeCci();
    if (off(l3.h, l1.h)) throw new Error(`after removing the third pane: ${js(l3.h)}, before it ${js(l1.h)}`);
    // What is kept with the indicator: RSI's share of the chart; nothing for MACD, which was never resized.
    const pinned = await cdp.waitFor(`(() => { const i = JSON.parse(localStorage.getItem('openview_indicators_v2') || '[]').find((i) => i.type === 'RSI'); return i && i.paneShare ? i.paneShare : null; })()`, 4000, "RSI's pane to be pinned with its indicator");
    const s1 = await saved();
    if (Math.abs(pinned - l1.h[1] / total(l1)) > 0.004 || s1.macd !== null || s1.factors !== 0) throw new Error(`saved after the drag: ${js(s1)} for the heights ${js(l1.h)} (RSI's share of the chart, nothing for MACD, no stretch factor)`);

    await reload();
    await panes(3, 'the three panes after the reload');
    await sleep(600);
    const l4 = await layout();
    if (off(l4.h, l1.h)) throw new Error(`after the reload: ${js(l4.h)}, before it ${js(l1.h)}`);

    // A chart saved before the pins: stretch factors 2500 / 600 / 900. It looks as it did, both panes are pinned
    // (a drag saved the factor of every pane) and the factors are gone from what is saved.
    const l5 = await reloadWith(`(ind, chart) => { for (const i of ind) { delete i.paneShare; if (i.type === 'RSI') i.stretch = 600; if (i.type === 'MACD') i.stretch = 900; } chart.mainStretch = 2500; }`, 'the panes of a chart saved with stretch factors');
    if (off(l5.h, [2500, 600, 900].map((f) => (f / 4000) * total(l5)))) throw new Error(`a chart saved with the factors 2500 / 600 / 900 has the heights ${js(l5.h)}`);
    const s5 = await cdp.waitFor(`(() => { const ind = JSON.parse(localStorage.getItem('openview_indicators_v2') || '[]'); return ind.some((i) => i.paneShare) && !ind.some((i) => i.stretch !== undefined); })()`, 4000, 'the stretch factors to be saved as pins').then(saved);
    if (Math.abs(s5.rsi - 0.15) > 0.001 || Math.abs(s5.macd - 0.225) > 0.001 || s5.factors !== 0) throw new Error(`saved from the factors 2500 / 600 / 900: ${js(s5)}`);
    const l6 = await addCci();
    if (Math.abs(l6.h[1] - l5.h[1]) > 2 || Math.abs(l6.h[2] - l5.h[2]) > 2) throw new Error(`panes sized before the pins: ${js(l6.h)} with a third pane, ${js(l5.h)} before it`);
    const l7 = await removeCci();
    if (off(l7.h, l5.h)) throw new Error(`after removing the third pane again: ${js(l7.h)}, before it ${js(l5.h)}`);

    // No pin left, for the steps that follow: TradingView has no gesture that gives a pane its first height back.
    const l8 = await reloadWith(`(ind) => { for (const i of ind) delete i.paneShare; }`, 'the panes without a pin');
    if (off(l8.h, l0.h)) throw new Error(`without a pin: ${js(l8.h)}, at first ${js(l0.h)}`);
    return `heights ${l0.h.join(' / ')} → RSI dragged ${l1.h.join(' / ')} (share ${pinned.toFixed(4)}) → with CCI ${l2.h.join(' / ')} → without ${l3.h.join(' / ')} → reload ${l4.h.join(' / ')}; saved as factors 2500 / 600 / 900: ${l5.h.join(' / ')} → with CCI ${l6.h.join(' / ')} → without ${l7.h.join(' / ')}; no pin: ${l8.h.join(' / ')}`;
  });

  await step('legend title: the block is framed under the pointer with the part under it lit; a click selects the series (blue frame) until Escape; the symbol opens the symbol search, the interval the interval dialog, a double click the chart settings on Symbol', async () => {
    const q = { item: sel('legend-item'), titles: sel('legend-symbol'), sym: sel('legend-title-symbol'), iv: sel('legend-title-interval'), ex: sel('legend-title-exchange'), buttons: sel('legend-main-buttons'), flag: sel('legend-flag'), more: sel('legend-main-more') };
    const read = () =>
      cdp.eval(
        `(() => { const $ = (s) => document.querySelector(s); const cs = (s) => getComputedStyle($(s)); const lit = (s) => { const h = $(s + ' > .tv-lg-hl'); return !!h && getComputedStyle(h).visibility === 'visible'; }; const r = (s) => { const b = $(s).getBoundingClientRect(); return { x: b.left, right: b.right, y: b.top, w: b.width, h: b.height }; }; return { selected: $('${q.item}').getAttribute('data-selected') === 'true', border: cs('${q.titles}').borderTopColor, buttons: cs('${q.buttons}').opacity === '1' && cs('${q.more}').display !== 'none', buttonsBorder: cs('${q.buttons}').borderTopColor, litSymbol: lit('${q.sym}'), litInterval: lit('${q.iv}'), titles: r('${q.titles}'), box: r('${q.buttons}'), flag: r('${q.flag}'), more: r('${q.more}') }; })()`
      );
    const centre = async (selector) => { const r = await D.rect(selector); return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) }; };
    const away = await D.emptyAt(0.7, 0.6);
    await cdp.key('Escape', 'Escape', 27);
    await D.move(away.x, away.y);
    await sleep(150);
    const idle = await read();
    if (idle.selected || idle.buttons || idle.border !== 'rgba(0, 0, 0, 0)') throw new Error(`idle title: ${js(idle)}`);

    // Under the pointer: TradingView's `withAction`, a 1px #303030 box around the titles and the 28px buttons beside it.
    let c = await centre(q.sym);
    await D.move(c.x, c.y);
    await sleep(150);
    const over = await read();
    if (over.border !== 'rgb(48, 48, 48)' || !over.buttons || !over.litSymbol || over.litInterval) throw new Error(`title under the pointer: ${js(over)}`);
    if (over.titles.h !== 24 || over.box.h !== 24 || Math.abs(over.box.x - over.titles.right) > 0.5 || over.flag.w !== 28 || over.more.w !== 28 || Math.abs(over.more.x - over.flag.right) > 0.5) throw new Error(`title block geometry: ${js(over)}`);
    await shot('legend-title-hover');
    c = await centre(q.iv);
    await D.move(c.x, c.y);
    await sleep(150);
    const overIv = await read();
    if (!overIv.litInterval || overIv.litSymbol) throw new Error(`interval under the pointer: ${js(overIv)}`);

    // A click on the exchange (it has no action of its own) selects the series: the frame turns blue and stays.
    c = await centre(q.ex);
    await D.click(c.x, c.y);
    await D.move(away.x, away.y);
    await sleep(150);
    const picked = await read();
    if (!picked.selected || picked.border !== 'rgb(24, 72, 204)' || picked.buttonsBorder !== 'rgb(24, 72, 204)' || !picked.buttons) throw new Error(`selected title: ${js(picked)}`);
    if (await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`)) throw new Error('a click on the exchange opened a dialog');
    await cdp.key('Escape', 'Escape', 27);
    await sleep(150);
    if ((await read()).selected) throw new Error('Escape left the series selected');

    // The symbol and the interval are TradingView's "Change symbol" and "Change interval".
    c = await centre(q.sym);
    await D.click(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 3000, 'the symbol search after a click on the symbol');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the symbol search to close');
    c = await centre(q.iv);
    await D.click(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1`, 3000, 'the interval dialog after a click on the interval');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 0`, 3000, 'the interval dialog to close');
    c = await centre(q.ex);
    await D.dblclick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 3000, 'the chart settings after a double click on the title');
    const tab = await cdp.eval(`document.querySelector('${sel('chart-settings-tab-symbol')}').getAttribute('aria-selected')`);
    if (tab !== 'true') throw new Error('the chart settings did not open on Symbol');
    await cdp.eval(`__t.click('${sel('chart-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the chart settings to close');
    await cdp.key('Escape', 'Escape', 27);
    await D.move(away.x, away.y);
    return `titles ${Math.round(over.titles.w)}x${over.titles.h} + buttons ${over.box.w}x${over.box.h} (flag ${over.flag.w}, More ${over.more.w}); frame ${over.border} under the pointer, ${picked.border} selected`;
  });

  await step('legend flag: a click flags the symbol in the current colour and opens the colour popup; the pick shows in the legend and in the watchlist; the flag stays beside the title; a click unflags', async () => {
    const state = () =>
      cdp.eval(
        `(() => { const item = document.querySelector('${sel('legend-item')}'); const flag = document.querySelector('${sel('legend-flag')}'); const row = document.querySelector('${sel('wl-row', '[data-symbol="BTCUSDT"]')} ${sel('wl-flag')}'); const stored = JSON.parse(localStorage.getItem('openview_watchlists_v3') || '{}'); const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, right: b.right, w: b.width }; }; return { legend: item.getAttribute('data-flag'), color: getComputedStyle(flag.querySelector('svg')).color, shown: getComputedStyle(flag).display !== 'none' && getComputedStyle(document.querySelector('${sel('legend-main-buttons')}')).opacity === '1', more: getComputedStyle(document.querySelector('${sel('legend-main-more')}')).display !== 'none', row: row ? row.getAttribute('data-color') : null, rowColor: row ? getComputedStyle(row.querySelector('svg') || row).color : null, stored: (stored.flags || {}).BTCUSDT || null, current: stored.flagColor, flagBox: r(flag), ohlc: r(document.querySelector('${sel('legend-ohlc')}')), titles: r(document.querySelector('${sel('legend-symbol')}')) }; })()`
      );
    const hoverTitle = async () => { const r = await D.rect(sel('legend-title-symbol')); await D.move(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2)); await sleep(120); };
    const clickFlag = async () => { await hoverTitle(); const r = await D.rect(sel('legend-flag')); await D.click(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2)); };
    const away = await D.emptyAt(0.7, 0.6);
    const s0 = await state();
    if (s0.legend || s0.stored) throw new Error(`BTCUSDT carries a flag before the step: ${js(s0)}`);
    const first = s0.current;
    const other = first === 'green' ? 'purple' : 'green';

    await clickFlag();
    await cdp.waitFor(`__t.count('${sel('legend-flag-popup')}') === 1`, 3000, 'the colour popup beside the flag');
    const s1 = await state();
    if (s1.legend !== first || s1.stored !== first || s1.row !== first) throw new Error(`after the click: ${js(s1)} (current colour ${first})`);
    await shot('legend-flag-popup');
    // Another colour from the popup: the legend, the watchlist row and the store follow, and it becomes the current colour.
    const sw = await D.rect(`${sel('legend-flag-popup-color')}[data-color="${other}"]`);
    if (!sw) throw new Error(`no ${other} in the colour popup`);
    await D.click(Math.round(sw.x + sw.w / 2), Math.round(sw.y + sw.h / 2));
    await cdp.waitFor(`__t.count('${sel('legend-flag-popup')}') === 0`, 3000, 'the popup to close after the pick');
    const s2 = await state();
    if (s2.legend !== other || s2.stored !== other || s2.row !== other || s2.current !== other) throw new Error(`after picking ${other}: ${js(s2)}`);

    // Away from the legend the flag stays (TradingView's `flagged`): 28px beside the title, the values after it, More gone.
    await D.move(away.x, away.y);
    await sleep(200);
    const s3 = await state();
    if (!s3.shown || s3.more || Math.abs(s3.flagBox.x - s3.titles.right) > 0.5 || s3.flagBox.w !== 28 || (s3.ohlc && s3.ohlc.x < s3.flagBox.right)) throw new Error(`the flag of a flagged symbol away from the pointer: ${js(s3)}`);
    if (s3.color !== s3.rowColor) throw new Error(`the legend's flag is ${s3.color}, the watchlist's ${s3.rowColor}`);
    await shot('legend-flagged');

    // A click on a set flag takes it off; then the first colour is made the current one again.
    await clickFlag();
    const s4 = await state();
    if (s4.legend || s4.stored || s4.row) throw new Error(`after unflagging: ${js(s4)}`);
    await clickFlag();
    await cdp.waitFor(`__t.count('${sel('legend-flag-popup')}') === 1`, 3000, 'the colour popup again');
    const back = await D.rect(`${sel('legend-flag-popup-color')}[data-color="${first}"]`);
    await D.click(Math.round(back.x + back.w / 2), Math.round(back.y + back.h / 2));
    await cdp.waitFor(`__t.count('${sel('legend-flag-popup')}') === 0`, 3000, 'the popup to close');
    await clickFlag();
    const s5 = await state();
    if (s5.legend || s5.stored || s5.current !== first) throw new Error(`at the end: ${js(s5)}`);
    await D.move(away.x, away.y);
    return `flagged ${first} by the click, ${other} from the popup (legend ${s3.color}, the same in the watchlist row), kept beside the title, unflagged by a click`;
  });

  await step("series menu (the legend's More button): TradingView's rows in its order with its icons and shortcuts; alert at the price, indicators, symbol info, copy price, visual order, pin to scale, hide and show, watchlist rows, text note and settings work; the rows without a backend answer with a toast", async () => {
    const menu = sel('series-menu');
    const away = await D.emptyAt(0.7, 0.6);
    const hoverTitle = async () => { const r = await D.rect(sel('legend-title-symbol')); await D.move(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2)); await sleep(120); };
    const open = async () => {
      if (await cdp.eval(`__t.count('${menu}')`)) return;
      await hoverTitle();
      const r = await D.rect(sel('legend-main-more'));
      await D.click(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2));
      await cdp.waitFor(`__t.count('${menu}') === 1`, 3000, 'the series menu under the More button');
    };
    const closed = () => cdp.waitFor(`__t.count('${menu}') === 0`, 3000, 'the series menu to close');
    const pick = async (id) => { await open(); await cdp.eval(`__t.click('${sel(id)}')`); };
    const sub = async (id) => { await pick(id); await cdp.waitFor(`__t.count('${sel(`${id}-menu`)}') === 1`, 3000, `the submenu of ${id}`); };
    const subRows = (id) => cdp.eval(`Array.from(document.querySelector('${sel(`${id}-menu`)}').children).map((el) => el.classList.contains('tv-menu-sep') ? '---' : el.innerText.replace(/\\s*\\n\\s*/g, ' | ').trim() + (el.disabled ? ' (off)' : '') + (el.getAttribute('data-checked') === 'true' ? ' ✓' : ''))`);
    const toasted = (pattern, label) => cdp.waitFor(`(() => { const t = Array.from(document.querySelectorAll('${sel('toast')}')).map((e) => e.innerText.trim()); return t.some((x) => ${pattern}.test(x)) ? t.join(' / ') : null; })()`, 4000, label);
    const main = () => cdp.eval(`__t.chart('chart-1').main`);
    // The price a row names. The menu takes the last close when it opens, and the market moves between two openings.
    const priceOf = async (id) => { await open(); return (((await cdp.eval(`document.querySelector('${sel(id)}').innerText`)) || '').match(/(?:at|price) ([\d,.]+)/) || [])[1]; };

    // --- the rows --------------------------------------------------------------------------------------------
    await open();
    const more = await D.rect(sel('legend-main-more'));
    const box = await D.rect(menu);
    // The menu hangs 3px under the button from its left edge; the button stays lit and the series is selected meanwhile.
    if (Math.abs(box.x - more.x) > 1 || Math.abs(box.y - (more.bottom + 3)) > 1) throw new Error(`the menu opens at ${box.x},${box.y}; the More button is ${js(more)}`);
    const lit = await cdp.eval(`(() => { const b = document.querySelector('${sel('legend-main-more')}'); const h = b.querySelector('.tv-lg-hl'); return { active: b.getAttribute('data-active'), bg: getComputedStyle(h).backgroundColor, vis: getComputedStyle(h).visibility, selected: document.querySelector('${sel('legend-item')}').getAttribute('data-selected') }; })()`);
    if (lit.active !== 'true' || lit.vis !== 'visible' || lit.bg !== 'rgb(48, 48, 48)' || lit.selected !== 'true') throw new Error(`the More button with its menu open: ${js(lit)}`);
    const rows = await cdp.eval(
      `Array.from(document.querySelector('${menu}').children).map((el) => el.classList.contains('tv-menu-sep') ? '---' : { id: el.getAttribute('data-testid'), text: el.innerText.replace(/\\s*\\n\\s*/g, ' | ').trim(), icon: !!(el.firstElementChild && el.firstElementChild.querySelector('svg')), h: el.getBoundingClientRect().height, arrow: el.getAttribute('aria-haspopup') === 'menu' })`
    );
    const price = ((rows[0].text || '').match(/ at ([\d,.]+)…/) || [])[1];
    if (!price) throw new Error(`the first row names no price: ${js(rows[0])}`);
    const last = await cdp.eval(`__t.chart('chart-1').last.close`);
    if (Math.abs(Number(price.replace(/,/g, '')) - last) > last * 0.01) throw new Error(`the menu names ${price}, the last close is ${last}`);
    // [test id, text, has an icon, opens a submenu]. "Add financial metric" is missing on purpose: TradingView offers it
    // only for a symbol that is neither forex nor crypto (_createActionAddFundamentals), and BTCUSDT is crypto.
    const want = [
      ['series-menu-alert', `Add alert on BTCUSDT at ${price}… | Alt + A`, true, false],
      ['series-menu-order', `Add order on BTCUSDT at ${price}… | Shift + T`, true, false],
      ['series-menu-indicator', 'Add indicator/strategy on BTCUSDT…', true, false],
      '---',
      ['series-menu-symbol-info', 'Symbol info…', true, false],
      ['series-menu-news', 'News', true, false],
      '---',
      ['series-menu-copy-price', `Copy price ${price}`, false, false],
      ['series-menu-paste', 'Paste | Ctrl + V', false, false],
      '---',
      ['series-menu-table-view', 'Table view', false, false],
      '---',
      ['series-menu-visual-order', 'Visual order', true, true],
      ['series-menu-move-to', 'Move to', true, true],
      ['series-menu-pin-to-scale', 'Pin to scale (now right)', true, true],
      ['series-menu-hide', 'Hide', true, false],
      '---',
      ['series-menu-watchlist', 'Add BTCUSDT to watchlist', true, true],
      ['series-menu-text-note', 'Add text note for BTCUSDT | Alt + N', true, false],
      '---',
      ['series-menu-settings', 'Settings…', true, false],
    ];
    const got = rows.map((r) => (r === '---' ? r : [r.id, r.text, r.icon, r.arrow]));
    if (js(got) !== js(want)) throw new Error(`rows: ${js(got)}`);
    const off = rows.filter((r) => r !== '---' && r.h !== 32);
    if (off.length) throw new Error(`rows that are not 32px high: ${js(off)}`);
    await shot('series-menu');
    await cdp.key('Escape', 'Escape', 27);
    await closed();

    // --- rows with something behind them ---------------------------------------------------------------------
    const alertAt = await priceOf('series-menu-alert');
    await pick('series-menu-alert');
    await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 1`, 4000, 'the alert dialog');
    const alertPrice = await cdp.eval(`document.querySelector('${sel('alert-price')}').value`);
    if (Number(String(alertPrice).replace(/,/g, '')) !== Number(alertAt.replace(/,/g, ''))) throw new Error(`the alert dialog opens at ${alertPrice}, the menu said ${alertAt}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 0`, 3000, 'the alert dialog to close');

    await pick('series-menu-indicator');
    await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 5000, 'the Indicators dialog');
    await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
    await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 0`, 3000, 'the Indicators dialog to close');

    await pick('series-menu-symbol-info');
    await cdp.waitFor(`__t.count('${sel('symbol-info-dialog')}') === 1`, 3000, 'the Symbol info dialog');
    const info = await cdp.eval(`(() => { const out = { width: Math.round(document.querySelector('${sel('symbol-info-dialog')}').getBoundingClientRect().width) }; document.querySelectorAll('${sel('symbol-info-field')}').forEach((f) => { out[f.getAttribute('data-field')] = f.querySelector('.tv-syminfo-value').innerText.trim(); }); return out; })()`);
    if (info.width !== 480 || info.Symbol !== 'BINANCE:BTCUSDT' || info.Name !== 'Bitcoin / TetherUS' || info.Type !== 'Spot crypto' || info.Exchange !== 'Binance' || info['Listed exchange'] !== 'Binance' || info.Currency !== 'USDT' || info['Point value'] !== '1' || !/^0\.0*1$/.test(info['Tick size'])) throw new Error(`Symbol info: ${js(info)}`);
    // The session block under the fields (TradingView's FullSessionScheduleRenderer): today's row, in UTC, is one bar over
    // the 24 hours with a line at the time it is, the session's two ends under it, then the timezone. "All sessions"
    // opens the week, Sunday first, with today's row solid and the others at 30%.
    const session = () =>
      cdp.eval(
        `(() => { const root = document.querySelector('${sel('symbol-info-session')}'); if (!root) return null; const days = Array.from(root.querySelectorAll('${sel('symbol-info-session-day')}')); const segs = root.querySelector('.tv-session-segments').getBoundingClientRect(); const bar = root.querySelector('.tv-session-segment'); const b = bar.getBoundingClientRect(); const now = root.querySelector('${sel('symbol-info-session-now')}').getBoundingClientRect(); const marks = Array.from(root.querySelectorAll('.tv-session-mark')).map((m) => { const r = m.getBoundingClientRect(); return { text: m.innerText, mid: Math.round(r.left + r.width / 2) }; }); const d = new Date(); const button = document.querySelector('${sel('symbol-info-all-sessions')}'); return { days: days.map((x) => x.getAttribute('data-day')), active: days.filter((x) => x.hasAttribute('data-active')).map((x) => x.getAttribute('data-day')), opacity: days.map((x) => getComputedStyle(x.querySelector('.tv-session-segment')).opacity), bar: { x: Math.round(b.left), right: Math.round(b.right), h: b.height, pos: getComputedStyle(bar).position, color: getComputedStyle(bar, '::before').backgroundColor, radius: getComputedStyle(bar, '::before').borderTopLeftRadius }, segs: { x: Math.round(segs.left), right: Math.round(segs.right) }, now: (now.left - segs.left) / segs.width, expected: (d.getUTCHours() * 60 + d.getUTCMinutes()) / 1440, today: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()], marks, tz: root.querySelector('${sel('symbol-info-timezone')}').innerText.trim(), head: document.querySelector('.tv-syminfo-session-head').innerText.replace(/\\s+/g, ' ').trim(), button: { h: Math.round(button.getBoundingClientRect().height), open: button.getAttribute('aria-expanded') }, text: getComputedStyle(document.querySelector('.tv-syminfo-title')).color }; })()`
      );
    let ses = await session();
    if (!ses) throw new Error('the Symbol info dialog has no session block');
    if (ses.days.join() !== ses.today || ses.active.join() !== ses.today || ses.opacity.join() !== '1') throw new Error(`today's session row: ${js(ses)}`);
    if (ses.bar.pos !== 'absolute' || ses.bar.h !== 7 || ses.bar.x !== ses.segs.x || ses.bar.right !== ses.segs.right || ses.bar.color !== 'rgb(66, 189, 168)' || ses.bar.radius !== '4px') throw new Error(`the session bar: ${js(ses.bar)} in ${js(ses.segs)}`);
    if (Math.abs(ses.now - ses.expected) > 0.003) throw new Error(`the line of the time now is at ${ses.now}, UTC is at ${ses.expected} of the day`);
    if (ses.marks.map((m) => m.text).join() !== '00:00,24:00' || Math.abs(ses.marks[0].mid - ses.segs.x) > 1 || Math.abs(ses.marks[1].mid - ses.segs.right) > 1) throw new Error(`the session's ends: ${js(ses.marks)} for the bar ${js(ses.segs)}`);
    if (ses.tz !== 'Exchange timezone: UTC' || ses.head !== 'Session All sessions' || ses.button.h !== 18 || ses.button.open !== 'false' || ses.text !== 'rgb(184, 184, 184)') throw new Error(`session header and timezone: ${js(ses)}`);
    await shot('symbol-info');
    await cdp.eval(`__t.click('${sel('symbol-info-all-sessions')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-info-session-day')}') === 7`, 3000, 'the week after a click on "All sessions"');
    ses = await session();
    if (ses.days.join() !== 'Sun,Mon,Tue,Wed,Thu,Fri,Sat' || ses.active.join() !== ses.today || ses.opacity.filter((o) => o === '1').length !== 1 || ses.opacity.filter((o) => o === '0.3').length !== 6 || ses.button.open !== 'true') throw new Error(`the week: ${js(ses)}`);
    await shot('symbol-info-sessions');
    await cdp.eval(`__t.click('${sel('symbol-info-all-sessions')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-info-session-day')}') === 1`, 3000, 'the week to fold again');
    await cdp.eval(`__t.click('${sel('symbol-info-dialog')} ${sel('modal-close')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-info-dialog')}') === 0`, 3000, 'the Symbol info dialog to close');

    // Copy price: the number without the grouping. The clipboard API exists only in a secure context (localhost); on
    // plain http (the live site) the app copies with the old command on a selected field, which is recorded here.
    const hasClipboard = await cdp.eval(
      `(() => { window.__copied = null; const c = navigator.clipboard; if (c && c.writeText) { c.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; return true; } document.execCommand = (command) => { const el = document.activeElement; window.__copied = command === 'copy' && el && 'value' in el ? el.value : null; return window.__copied !== null; }; return false; })()`
    );
    const copyAt = await priceOf('series-menu-copy-price');
    await pick('series-menu-copy-price');
    await closed();
    const plain = String(Number(copyAt.replace(/,/g, '')));
    await cdp.waitFor(`window.__copied === ${js(plain)}`, 3000, `"${plain}" on the clipboard (${hasClipboard ? 'clipboard API' : 'copy command'})`);
    await toasted('/^Price copied\\./', 'the "Price copied." toast');
    const leftover = await cdp.eval(`document.querySelectorAll('body > textarea').length`);
    if (leftover !== 0) throw new Error(`${leftover} copy field left in the page`);

    // Visual order: what is offered follows where the series is among the pane's series; the choice is kept with the chart.
    const m0 = await main();
    await sub('series-menu-visual-order');
    const orderRows = await subRows('series-menu-visual-order');
    const wantOrder = [['Bring to front', m0.order.front], ['Send to back', m0.order.back], ['Bring forward', m0.order.forward], ['Send backward', m0.order.backward]].map(([label, on]) => label + (on ? '' : ' (off)'));
    if (js(orderRows) !== js(wantOrder)) throw new Error(`Visual order rows: ${js(orderRows)}, expected ${js(wantOrder)} for ${js(m0.order)}`);
    if (m0.order.count < 2) throw new Error(`the main pane has ${m0.order.count} series: nothing to reorder`);
    const to = m0.order.front ? 'front' : 'back';
    await cdp.eval(`__t.click('${sel(`series-menu-order-${to}`)}')`);
    await closed();
    const m1 = await main();
    if (m1.order.index !== (to === 'front' ? m0.order.count - 1 : 0)) throw new Error(`after "${to}": ${js(m1.order)} from ${js(m0.order)}`);
    await cdp.waitFor(`(() => { const p = JSON.parse(localStorage.getItem('openview_panels_v1') || '[]').find((x) => x.id === 'chart-1'); return p && p.mainOrder === ${m1.order.index}; })()`, 3000, 'the order to be saved with the chart');
    await sub('series-menu-visual-order');
    await cdp.eval(`__t.click('${sel(`series-menu-order-${to === 'front' ? 'back' : 'front'}`)}')`);
    await closed();
    const m2 = await main();
    if (m2.order.index !== m0.order.index && m0.order.index !== 0 && m0.order.index !== m0.order.count - 1) {
      // The series started between two others: walk it back.
      for (let i = 0; i < m0.order.count && (await main()).order.index !== m0.order.index; i++) {
        await sub('series-menu-visual-order');
        await cdp.eval(`__t.click('${sel(`series-menu-order-${(await main()).order.index < m0.order.index ? 'forward' : 'backward'}`)}')`);
        await closed();
      }
    }
    if ((await main()).order.index !== m0.order.index) throw new Error(`the order did not come back: ${js((await main()).order)} from ${js(m0.order)}`);

    // Pin to scale: the row says where the scale is; the other side moves it, the row follows.
    await sub('series-menu-pin-to-scale');
    const pinRows = await subRows('series-menu-pin-to-scale');
    await cdp.eval(`__t.click('${sel('series-menu-pin-left')}')`);
    await closed();
    await cdp.waitFor(`__t.chart('chart-1').axisSide === 'left'`, 3000, 'the price scale on the left');
    await open();
    const pinLabel = await cdp.eval(`document.querySelector('${sel('series-menu-pin-to-scale')}').innerText.trim()`);
    if (pinLabel !== 'Pin to scale (now left)') throw new Error(`with the scale on the left the row reads "${pinLabel}"`);
    await sub('series-menu-pin-to-scale');
    await cdp.eval(`__t.click('${sel('series-menu-pin-right')}')`);
    await closed();
    await cdp.waitFor(`__t.chart('chart-1').axisSide === 'right'`, 3000, 'the price scale back on the right');

    // Hide: the bars go, the title greys and keeps its eye; the row reads Show; the eye brings the series back.
    const px0 = await cdp.eval(`__t.candlePixels('chart-1')`);
    await pick('series-menu-hide');
    await closed();
    await cdp.waitFor(`__t.chart('chart-1').main.visible === false`, 3000, 'the series to hide');
    await D.move(away.x, away.y);
    await sleep(500);
    const hidden = await cdp.eval(`(() => { const item = document.querySelector('${sel('legend-item')}'); const eye = document.querySelector('${sel('legend-main-eye')}'); const p = JSON.parse(localStorage.getItem('openview_panels_v1') || '[]').find((x) => x.id === 'chart-1'); return { attr: item.getAttribute('data-hidden'), title: getComputedStyle(document.querySelector('${sel('legend-title-symbol')}')).color, eye: !!eye && getComputedStyle(eye).display !== 'none' && getComputedStyle(document.querySelector('${sel('legend-main-buttons')}')).opacity === '1', saved: !!(p && p.hidden), px: __t.candlePixels('chart-1') }; })()`);
    if (hidden.attr !== 'true' || hidden.title !== 'rgb(85, 85, 85)' || !hidden.eye || !hidden.saved) throw new Error(`hidden series: ${js(hidden)}`);
    if (hidden.px.up + hidden.px.down > (px0.up + px0.down) / 10) throw new Error(`the bars are still drawn: ${js(hidden.px)} of ${js(px0)}`);
    await shot('series-hidden');
    await open();
    const showLabel = await cdp.eval(`document.querySelector('${sel('series-menu-hide')}').innerText.trim()`);
    if (showLabel !== 'Show') throw new Error(`the row of a hidden series reads "${showLabel}"`);
    await cdp.key('Escape', 'Escape', 27);
    await closed();
    const eye = await D.rect(sel('legend-main-eye'));
    await D.click(Math.round(eye.x + eye.w / 2), Math.round(eye.y + eye.h / 2));
    await cdp.waitFor(`__t.chart('chart-1').main.visible === true && __t.count('${sel('legend-main-eye')}') === 0`, 3000, 'the eye to show the series again');
    await D.move(away.x, away.y);
    await sleep(500);
    const px1 = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (px1.up + px1.down < (px0.up + px0.down) / 2) throw new Error(`the bars did not come back: ${js(px1)} of ${js(px0)}`);

    // Add to watchlist: the lists, the open one first with Alt + W; "Create new list…" is the watchlist's dialog and the
    // new list holds the symbol; a list's row adds and removes the symbol and leaves the menu open.
    const listName = await W.listName();
    await sub('series-menu-watchlist');
    const wlRows = await subRows('series-menu-watchlist');
    if (wlRows[0] !== `${listName} | Alt + W ✓` || wlRows[wlRows.length - 2] !== '---' || wlRows[wlRows.length - 1] !== 'Create new list…') throw new Error(`watchlist rows: ${js(wlRows)}`);
    await cdp.eval(`__t.click('${sel('series-menu-watchlist-new')}')`);
    await W.name('wl-create-dialog', 'Legend check');
    await W.waitList('Legend check');
    if (js(await W.symbols()) !== js(['BTCUSDT'])) throw new Error(`the new list holds ${js(await W.symbols())}`);
    await sub('series-menu-watchlist');
    const row = `${sel('series-menu-watchlist-menu')} ${sel('series-menu-watchlist-list')}`;
    if ((await subRows('series-menu-watchlist'))[0] !== 'Legend check | Alt + W ✓') throw new Error(`watchlist rows with the new list open: ${js(await subRows('series-menu-watchlist'))}`);
    await cdp.eval(`__t.click('${row}')`);
    await cdp.waitFor(`document.querySelector('${row}').getAttribute('data-checked') === 'false'`, 3000, 'the row to lose its check');
    if ((await W.symbols()).length !== 0 || !(await cdp.eval(`__t.count('${menu}')`))) throw new Error('a click on a list did not remove the symbol with the menu left open');
    await cdp.eval(`__t.click('${row}')`);
    await cdp.waitFor(`document.querySelector('${row}').getAttribute('data-checked') === 'true'`, 3000, 'the row to get its check back');
    if (js(await W.symbols()) !== js(['BTCUSDT'])) throw new Error(`after adding it again the list holds ${js(await W.symbols())}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.key('Escape', 'Escape', 27);
    await closed();
    await W.open(listName);
    await W.remove('Legend check');

    // Add text note: OpenView has no notes panel; the note is its Note drawing on the last bar, the text editor open.
    await D.clear();
    await pick('series-menu-text-note');
    await closed();
    await D.wait(`d.count === 1 && d.list[0].tool === 'note'`, 'the note drawing');
    await cdp.waitFor(`__t.count('${sel('drawing-text-editor')}') === 1`, 3000, 'the text editor of the note');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.key('Escape', 'Escape', 27);
    await D.clear();

    // Settings…: the chart settings on Symbol.
    await pick('series-menu-settings');
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 3000, 'the chart settings');
    if ((await cdp.eval(`document.querySelector('${sel('chart-settings-tab-symbol')}').getAttribute('aria-selected')`)) !== 'true') throw new Error('Settings… did not open the Symbol tab');
    await cdp.eval(`__t.click('${sel('chart-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the chart settings to close');

    // --- rows with nothing behind them in OpenView: they stay, as on TradingView, and say so ---------------------
    const toasts = [];
    for (const [id, pattern] of [['series-menu-order', '/^Trading is not available in OpenView yet\\./'], ['series-menu-news', '/^News is not available in OpenView yet\\./'], ['series-menu-table-view', '/^Table view is not available in OpenView yet\\./']]) {
      await pick(id);
      await closed();
      toasts.push(await toasted(pattern, `the toast of ${id}`));
    }
    await sub('series-menu-move-to');
    const moveRows = await subRows('series-menu-move-to');
    await cdp.eval(`document.querySelector('${sel('series-menu-move-to-menu')} button').click()`);
    await closed();
    await toasted('/^Moving the main series to another pane is not available in OpenView yet\\./', 'the toast of Move to');
    await sub('series-menu-pin-to-scale');
    await cdp.eval(`__t.click('${sel('series-menu-no-scale')}')`);
    await closed();
    await toasted('/^A series without a scale is not available in OpenView yet\\./', 'the toast of No scale');
    await cdp.key('Escape', 'Escape', 27);
    await D.move(away.x, away.y);
    return `${want.filter((r) => r !== '---').length} rows in TradingView's order at ${price}; alert dialog at ${alertPrice}; Symbol info ${info.Symbol} / ${info.Type} / tick ${info['Tick size']}, session ${ses.today} 00:00 — 24:00 UTC with the line at ${(ses.now * 100).toFixed(1)}% and the week under "All sessions"; price copied as ${plain} (${hasClipboard ? 'clipboard API' : 'copy command: plain http has no clipboard API'}); order ${m0.order.index} → ${m1.order.index} → back (${orderRows.join(', ')}); scale left and back (${pinRows.join(', ')}); hidden ${hidden.px.up + hidden.px.down} of ${px0.up + px0.down} candle px, shown again; list created and toggled; note placed; Move to: ${moveRows.join(', ')}; toasts for Add order, News, Table view, Move to, No scale`;
  });

  await step("right click: on a bar the series menu with the price under the pointer, on the empty canvas the chart menu, on the legend its own menu (TradingView's status line switches); Alt + N adds the text note", async () => {
    const away = await D.emptyAt(0.7, 0.6);
    const on = await D.seriesAt(0.6);
    await D.rightClick(on.x, on.y);
    await cdp.waitFor(`__t.count('${sel('series-menu')}') === 1 && __t.count('${sel('chart-menu')}') === 0`, 3000, 'the series menu on a bar');
    const first = await cdp.eval(`document.querySelector('${sel('series-menu-alert')}').innerText.replace(/\\s*\\n\\s*/g, ' | ')`);
    const at = Number(((first.match(/ at ([\d,.]+)…/) || [])[1] || '').replace(/,/g, ''));
    // The price is the one under the pointer: inside the range of the bars on screen, and not simply the last close.
    const range = await cdp.eval(`(() => { const bars = window.__openview.barsOf('chart-1').slice(-400); return { lo: Math.min(...bars.map((b) => b.low)), hi: Math.max(...bars.map((b) => b.high)) }; })()`);
    if (!(at >= range.lo * 0.98 && at <= range.hi * 1.02)) throw new Error(`the series menu names ${at}; the bars span ${js(range)}`);
    const framed = await cdp.eval(`document.querySelector('${sel('legend-item')}').getAttribute('data-selected')`);
    if (framed !== 'true') throw new Error('a right click on the series did not select it');
    const menuBox = await D.rect(sel('series-menu'));
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('series-menu')}') === 0`, 3000, 'the series menu to close');

    const empty = await D.emptyAt(0.6, 0.5);
    await D.rightClick(empty.x, empty.y);
    await cdp.waitFor(`__t.count('${sel('chart-menu')}') === 1 && __t.count('${sel('series-menu')}') === 0`, 3000, 'the chart menu beside the bars');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('chart-menu')}') === 0`, 3000, 'the chart menu to close');

    // The legend: TradingView opens the legend's menu there, not the series' one.
    const lm = sel('legend-menu');
    const openLegendMenu = async () => {
      const r = await D.rect(sel('legend-title-exchange'));
      await D.rightClick(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2));
      await cdp.waitFor(`__t.count('${lm}') === 1 && __t.count('${sel('series-menu')}') === 0 && __t.count('${sel('chart-menu')}') === 0`, 3000, "the legend's menu");
    };
    await openLegendMenu();
    const rows = await cdp.eval(`Array.from(document.querySelector('${lm}').children).map((el) => el.classList.contains('tv-menu-sep') ? '---' : el.innerText.trim() + (el.getAttribute('role') === 'menuitemcheckbox' ? (el.getAttribute('data-checked') === 'true' ? ' ✓' : ' ○') : ''))`);
    const labels = rows.map((r) => r.replace(/ [✓○]$/, ''));
    const wantLabels = ['Symbol title', 'Open market status', 'Chart values', 'Bar change values', 'Volume', 'Last day change values', '---', 'Indicator titles', 'Indicator inputs', 'Indicator values', '---', 'Settings…'];
    if (js(labels) !== js(wantLabels)) throw new Error(`legend menu rows: ${js(rows)}`);
    if (rows.slice(0, 6).concat(rows.slice(7, 10)).some((r) => !/ [✓○]$/.test(r))) throw new Error(`a status line row is not checkable: ${js(rows)}`);
    await shot('legend-menu');
    // "Chart values" takes the OHLC values off the legend and puts them back.
    const hadOhlc = (await cdp.eval(`__t.count('${sel('legend-ohlc')}')`)) > 0 && / ✓$/.test(rows[2]);
    if (!hadOhlc) throw new Error(`"Chart values" is ${rows[2]} with ${await cdp.eval(`__t.count('${sel('legend-ohlc')}')`)} value lines in the legend`);
    await cdp.eval(`__t.click('${sel('legend-menu-ohlc')}')`);
    await cdp.waitFor(`__t.count('${lm}') === 0 && !/O\\s*[\\d,]/.test(__t.text('${sel('legend-ohlc')}') || '')`, 3000, 'the OHLC values to leave the legend');
    await openLegendMenu();
    if ((await cdp.eval(`document.querySelector('${sel('legend-menu-ohlc')}').getAttribute('data-checked')`)) !== 'false') throw new Error('"Chart values" is still checked');
    await cdp.eval(`__t.click('${sel('legend-menu-ohlc')}')`);
    await cdp.waitFor(`/O\\s*[\\d,]/.test(__t.text('${sel('legend-ohlc')}') || '')`, 3000, 'the OHLC values to come back');
    await openLegendMenu();
    await cdp.eval(`__t.click('${sel('legend-menu-settings')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 3000, 'the chart settings from the legend menu');
    if ((await cdp.eval(`document.querySelector('${sel('chart-settings-tab-status')}').getAttribute('aria-selected')`)) !== 'true') throw new Error("the legend menu's Settings… did not open Status line");
    await cdp.eval(`__t.click('${sel('chart-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the chart settings to close');

    // Alt + N: TradingView's "Add text note for symbol".
    await D.clear();
    await D.move(away.x, away.y);
    await D.chord('n', 'KeyN', 78, ALT);
    await D.wait(`d.count === 1 && d.list[0].tool === 'note'`, 'the note drawing after Alt + N');
    await cdp.waitFor(`__t.count('${sel('drawing-text-editor')}') === 1`, 3000, 'the text editor of the note');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.key('Escape', 'Escape', 27);
    await D.clear();
    return `series menu at ${menuBox.x},${menuBox.y} for the bar at ${on.x},${on.y}: "${first}"; chart menu at ${empty.x},${empty.y}; legend menu: ${rows.join(', ')}; Alt + N places a note`;
  });
}