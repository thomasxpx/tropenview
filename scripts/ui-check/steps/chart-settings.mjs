import { js, sel, sleep } from '../config.mjs';

/** Indicator and chart settings, price scale and chart menus, chart types, intervals, the canvas overlays. */
export async function chartSettingsSteps(ctx) {
  const { step, cdp, shot, reload, D } = ctx;
  await step('indicator settings: change RSI length to 21', async () => {
    await cdp.eval(`__t.click('${sel('legend-indicator', '[data-type="RSI"]')} ${sel('legend-settings')}')`);
    await cdp.waitFor(`__t.count('${sel('indicator-settings')}') === 1`, 5000, 'settings dialog');
    await cdp.eval(`__t.type('${sel('indicator-settings')} ${sel('settings-input')}', '21')`);
    await cdp.eval(`__t.click('${sel('settings-tab-style')}')`);
    await cdp.waitFor(`__t.count('${sel('settings-line')}') >= 1`, 3000, 'style tab rows');
    await shot('indicator-settings');
    await cdp.eval(`__t.click('${sel('settings-ok')}')`);
    const text = await cdp.waitFor(
      `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="RSI"]')}'); return t && /RSI\\s*21\\s*close\\s*[\\d.]+/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
      8000,
      'RSI 21 in the legend'
    );
    return `legend now reads "${text}"`;
  });

  await step('saved state survives a reload', async () => {
    await sleep(600);
    await reload();
    const text = await cdp.waitFor(
      `(() => { const t = __t.text('${sel('legend-indicator', '[data-type="RSI"]')}'); return t && /RSI\\s*21\\s*close\\s*[\\d.]+/.test(t.replace(/\\s+/g, ' ')) ? t.replace(/\\s+/g, ' ') : null; })()`,
      10000,
      'RSI 21 after the reload'
    );
    if (!(await cdp.eval(`__t.count('${sel('legend-indicator', '[data-type="MACD"]')}')`))) throw new Error('MACD is gone after the reload');
    return `legend still reads "${text}" and MACD is on the chart`;
  });

  await step('log and percent price scales keep the candles on screen', async () => {
    const seen = [];
    const canvasesBefore = (await cdp.eval(`__t.candlePixels('chart-1')`)).canvases;
    const candles = async (label) => {
      await sleep(700);
      const px = await cdp.eval(`__t.candlePixels('chart-1')`);
      if (px.up < 40 || px.down < 40) throw new Error(`${label}: too few candle pixels ${js(px)}`);
      seen.push(`${label}: up ${px.up} / down ${px.down}`);
    };
    // As on TradingView: "L" under the price scale toggles the log scale, percent lives in the scale menu.
    await cdp.eval(`__t.click('${sel('scale-log')}')`);
    await cdp.waitFor(`document.querySelector('${sel('scale-log')}').getAttribute('aria-pressed') === 'true' && __t.chart('chart-1').scale === 'log'`, 3000, 'log scale');
    await candles('log');
    const pick = async (item, mode) => {
      await cdp.eval(`__t.click('${sel('scale-menu-button')}')`);
      await cdp.waitFor(`__t.count('${sel('scale-menu')} ${sel(item)}') === 1`, 3000, 'price scale menu');
      await cdp.eval(`__t.click('${sel('scale-menu')} ${sel(item)}')`);
      await cdp.waitFor(`__t.chart('chart-1').scale === '${mode}' && __t.count('${sel('scale-menu')}') === 0`, 3000, `${mode} scale`);
    };
    await pick('scale-percent', 'percent');
    if ((await cdp.eval(`document.querySelector('${sel('scale-log')}').getAttribute('aria-pressed')`)) !== 'false') throw new Error('the log button is still pressed in percent mode');
    await candles('percent');
    await shot('scale-percent');
    await pick('scale-regular', 'normal');
    await sleep(500);
    // The volume overlay has a hidden scale of its own; a mode switch must not turn it into a visible one.
    const canvasesAfter = (await cdp.eval(`__t.candlePixels('chart-1')`)).canvases;
    if (canvasesAfter !== canvasesBefore) throw new Error(`canvas count changed from ${canvasesBefore} to ${canvasesAfter}: an extra axis appeared`);
    return `${seen.join('; ')}; ${canvasesAfter} canvases before and after`;
  });

  await step('chart settings: live preview, Cancel reverts, Ok persists across a reload, Template restores defaults', async () => {
    const KEY = 'openview_chart_settings_v1';
    const open = async (tab) => {
      await cdp.eval(`__t.click('${sel('open-settings')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');
      if (tab) await cdp.eval(`__t.click('${sel(`chart-settings-tab-${tab}`)}')`);
      await sleep(250);
    };
    const choose = async (selectId, label) => {
      await cdp.eval(`__t.click('${sel(selectId)}')`);
      await cdp.waitFor(`__t.count('${sel(`${selectId}-menu`)}') === 1`, 3000, `${selectId} options`);
      const ok = await cdp.eval(
        `(() => { const o = Array.from(document.querySelectorAll('${sel(`${selectId}-menu`)} ${sel('select-option')}')).find((x) => x.innerText.trim() === ${js(label)}); if (!o) return false; o.click(); return true; })()`
      );
      if (!ok) throw new Error(`${selectId} has no option "${label}"`);
      await sleep(250);
    };
    const state = () => cdp.eval(`(() => { const c = __t.chart('chart-1'); return { side: c.axisSide, canvas: c.canvas, saved: localStorage.getItem('${KEY}') }; })()`);

    await open();
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${sel('chart-settings')} [role="tab"]')).map((t) => t.innerText.trim())`);
    if (tabs.join('|') !== 'Symbol|Status line|Scales and lines|Canvas') throw new Error(`tabs are ${tabs.join(', ')}`);
    await shot('settings-symbol');

    // Status line → "Open, high, low, close values" off: the legend loses its OHLC values while the dialog is still open.
    await cdp.eval(`__t.click('${sel('chart-settings-tab-status')}')`);
    await sleep(200);
    await shot('settings-status');
    // As on TradingView the bar change values stay; only O, H, L and C go.
    const hasOhlc = `/O[\\d,.]+\\s*H[\\d,.]+\\s*L[\\d,.]+\\s*C[\\d,.]+/.test((__t.text('${sel('legend-ohlc')}') || '').replace(/\\s+/g, ' '))`;
    if (!(await cdp.eval(hasOhlc))) throw new Error('no OHLC values in the legend to begin with');
    await cdp.eval(`__t.click('${sel('cs-ohlc')}')`);
    await cdp.waitFor(`!(${hasOhlc})`, 3000, 'the OHLC values to leave the legend (live preview)');
    const withoutOhlc = await cdp.eval(`(__t.text('${sel('legend-ohlc')}') || '').replace(/\\s+/g, ' ').trim()`);
    await cdp.eval(`__t.click('${sel('chart-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0 && ${hasOhlc}`, 3000, 'Cancel to bring the OHLC values back');

    // Scales and lines + Canvas, confirmed with Ok.
    await open('scales');
    await shot('settings-scales');
    await choose('cs-placement', 'Left');
    await choose('cs-high-low', 'Value, line');
    await cdp.eval(`__t.click('${sel('chart-settings-tab-canvas')}')`);
    await sleep(200);
    await shot('settings-canvas');
    await choose('cs-watermark', 'Always visible');
    const preview = await state();
    if (preview.side !== 'left') throw new Error(`price scale is on the ${preview.side} after choosing Left`);
    if (!preview.canvas.highLow || preview.canvas.highLowLines !== 2) throw new Error(`high and low lines missing: ${js(preview.canvas)}`);
    if (!/^BTCUSDT, 15 \| Bitcoin \/ TetherUS$/.test(preview.canvas.watermark || '')) throw new Error(`watermark reads ${js(preview.canvas.watermark)}`);
    if (preview.saved && JSON.parse(preview.saved).scales?.placement === 'left') throw new Error('settings were saved before Ok');
    await cdp.eval(`__t.click('${sel('chart-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the dialog to close');
    await sleep(500);
    await shot('settings-applied');
    const axisLeft = await cdp.eval(`document.querySelector('${sel('scale-log')}').getBoundingClientRect().left`);
    if (axisLeft > 300) throw new Error(`the scale buttons are still on the right (x ${axisLeft})`);

    await reload('c.canvas && c.canvas.highLow', 'chart with high and low lines after the reload');
    await sleep(600);
    const reloaded = await state();
    if (reloaded.side !== 'left' || reloaded.canvas.highLowLines !== 2 || !reloaded.canvas.watermark) throw new Error(`after the reload: ${js({ side: reloaded.side, canvas: reloaded.canvas })}`);
    const px = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (px.up < 40 || px.down < 40) throw new Error(`too few candle pixels with the scale on the left: ${js(px)}`);

    // Template → Apply defaults → Ok puts everything back.
    await open();
    await cdp.eval(`__t.click('${sel('chart-settings-template')}')`);
    await cdp.waitFor(`__t.count('${sel('template-menu')}') === 1`, 3000, 'template menu');
    await shot('settings-template');
    await cdp.eval(`__t.click('${sel('template-apply-defaults')}')`);
    await sleep(300);
    await cdp.eval(`__t.click('${sel('chart-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the dialog to close');
    await sleep(400);
    const back = await state();
    if (back.side !== 'right' || back.canvas.highLow || back.canvas.watermark) throw new Error(`defaults not restored: ${js({ side: back.side, canvas: back.canvas })}`);
    return `tabs ${tabs.join(' / ')}; OHLC off previewed as "${withoutOhlc}", Cancel restored it; scale left + high/low ${js(reloaded.canvas.highLow)} + watermark "${reloaded.canvas.watermark}" survived a reload; defaults restored`;
  });

  await step('chart settings: bars, title, currency tag, grid, font and the other controls preview without errors; Cancel undoes all of it', async () => {
    const errorsBefore = cdp.exceptions.length;
    const KEY = 'openview_chart_settings_v1';
    const total = (px) => px.up + px.down;
    const click = (id) => cdp.eval(`__t.click('${sel(id)}')`);
    const tab = async (id) => {
      await click(`chart-settings-tab-${id}`);
      await sleep(250);
    };
    const choose = async (selectId, label) => {
      await click(selectId);
      await cdp.waitFor(`__t.count('${sel(`${selectId}-menu`)}') === 1`, 3000, `${selectId} options`);
      const ok = await cdp.eval(
        `(() => { const o = Array.from(document.querySelectorAll('${sel(`${selectId}-menu`)} ${sel('select-option')}')).find((x) => x.innerText.trim() === ${js(label)}); if (!o) return false; o.click(); return true; })()`
      );
      if (!ok) throw new Error(`${selectId} has no option "${label}"`);
      await sleep(250);
    };
    const savedBefore = await cdp.eval(`localStorage.getItem('${KEY}')`);
    const before = await cdp.eval(`({ px: __t.candlePixels('chart-1'), axis: __t.chart('chart-1').axisWidth })`);
    await click('open-settings');
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');

    // Symbol: body, borders and wick off leaves no candles.
    for (const id of ['cs-body', 'cs-borders', 'cs-wick']) await click(id);
    await sleep(700);
    const bare = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (total(bare) > total(before.px) / 3) throw new Error(`candles are still drawn with body, borders and wick off: ${js(bare)} vs ${js(before.px)}`);
    for (const id of ['cs-body', 'cs-borders', 'cs-wick']) await click(id);

    // Status line: the title leaves and returns; the other boxes just have to apply.
    await tab('status');
    await click('cs-title');
    await cdp.waitFor(`!/Bitcoin/.test(__t.text('${sel('legend-symbol')}') || '')`, 3000, 'the title to leave the legend');
    await click('cs-title');
    await cdp.waitFor(`/Bitcoin \\/ TetherUS/.test(__t.text('${sel('legend-symbol')}') || '')`, 3000, 'the title to come back');
    for (const id of ['cs-logo', 'cs-marketStatus', 'cs-barChange', 'cs-volume', 'cs-lastDayChange', 'cs-indTitles', 'cs-indValues', 'cs-background']) await click(id);
    await sleep(300);

    // Scales and lines.
    await tab('scales');
    await choose('cs-currency-unit', 'Always visible');
    const tag = await cdp.waitFor(
      `(() => { const el = document.querySelector('${sel('scale-currency')}'); return el && getComputedStyle(el).opacity === '1' ? { text: el.innerText.trim() } : null; })()`,
      3000,
      'the currency tag on the price scale'
    );
    if (!/^[A-Z]{3,5}$/.test(tag.text)) throw new Error(`currency tag reads "${tag.text}"`);
    await choose('cs-scale-modes', 'Always invisible');
    if (await cdp.eval(`document.querySelector('${sel('scale-log')}').getClientRects().length > 0`)) throw new Error('the A and L buttons are still shown');
    await choose('cs-symbol-label', 'Value');
    await choose('cs-symbol-value-mode', 'Price and percentage value');
    await choose('cs-ind-label', 'Hidden');
    await choose('cs-hours', '12-hours');
    for (const id of ['cs-no-overlap', 'cs-plus', 'cs-countdown', 'cs-day-of-week']) await click(id);
    await sleep(300);

    // Canvas: a 14px scale font makes the price scale wider.
    await tab('canvas');
    await choose('cs-background-type', 'Gradient');
    await choose('cs-font-size', '14');
    await choose('cs-navigation', 'Always visible');
    await choose('cs-pane-buttons', 'Always visible');
    for (const id of ['cs-vert-grid', 'cs-horz-grid']) await click(id);
    await sleep(700);
    await shot('settings-everything');
    const changed = await cdp.eval(`({ px: __t.candlePixels('chart-1'), axis: __t.chart('chart-1').axisWidth })`);
    if (changed.px.up < 40 || changed.px.down < 40) throw new Error(`too few candle pixels with every setting changed: ${js(changed.px)}`);
    if (!(changed.axis > before.axis)) throw new Error(`the price scale is ${changed.axis}px wide with a 14px font, was ${before.axis}px at 12px`);
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 400)}`);

    await click('chart-settings-cancel');
    await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the dialog to close');
    // The tag shows on hover again: keep the pointer off the chart before reading it.
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await sleep(700);
    const after = await cdp.eval(`({ px: __t.candlePixels('chart-1'), axis: __t.chart('chart-1').axisWidth, saved: localStorage.getItem('${KEY}'), tag: getComputedStyle(document.querySelector('${sel('scale-currency')}')).opacity, log: document.querySelector('${sel('scale-log')}').getClientRects().length })`);
    if (after.saved !== savedBefore) throw new Error('Cancel saved the previewed settings');
    if (after.axis !== before.axis || after.tag !== '0' || after.log === 0) throw new Error(`Cancel did not undo the preview: ${js({ axis: after.axis, tag: after.tag, log: after.log })}`);
    if (after.px.up < 40 || after.px.down < 40) throw new Error(`too few candle pixels after Cancel: ${js(after.px)}`);
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 400)}`);
    return `no candles with body/borders/wick off (${total(before.px)} -> ${total(bare)} px); currency tag "${tag.text}"; price scale ${before.axis} -> ${changed.axis}px at 14px; Cancel restored the chart`;
  });

  await step('price scale menu: invert, Labels and Lines submenus', async () => {
    const openMenu = async () => {
      await cdp.eval(`__t.click('${sel('scale-menu-button')}')`);
      await cdp.waitFor(`__t.count('${sel('scale-menu')}') === 1`, 3000, 'price scale menu');
    };
    const closeMenu = async () => {
      await cdp.key('Escape', 'Escape', 27);
      await sleep(200);
      if (await cdp.eval(`__t.count('${sel('scale-menu')}')`)) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 300, button: 'left', buttons: 1, clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300, button: 'left', buttons: 0, clickCount: 1 });
      }
      await cdp.waitFor(`__t.count('${sel('scale-menu')}') === 0`, 3000, 'the price scale menu to close');
    };
    await openMenu();
    const rows = await cdp.eval(`Array.from(document.querySelectorAll('${sel('scale-menu')} [role^="menuitem"]')).map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
    for (const want of ['Auto (fits data to screen)', 'Scale price chart only', 'Invert scale Alt + I', 'Regular', 'Percent Alt + P', 'Indexed to 100', 'Logarithmic Alt + L', 'Move scale to left', 'Labels', 'Lines', 'Plus button', 'More settings…']) {
      if (!rows.includes(want)) throw new Error(`no "${want}" row; rows: ${rows.join(' | ')}`);
    }
    await cdp.eval(`__t.click('${sel('scale-invert')}')`);
    await cdp.waitFor(`__t.chart('chart-1').inverted === true && __t.count('${sel('scale-menu')}') === 0`, 3000, 'the inverted scale');
    await sleep(500);
    const px = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (px.up < 40 || px.down < 40) throw new Error(`too few candle pixels on the inverted scale: ${js(px)}`);
    await shot('scale-inverted');
    await openMenu();
    if ((await cdp.eval(`document.querySelector('${sel('scale-invert')}').getAttribute('aria-checked')`)) !== 'true') throw new Error('Invert scale is not checked while inverted');
    await cdp.eval(`__t.click('${sel('scale-invert')}')`);
    await cdp.waitFor(`__t.chart('chart-1').inverted === false`, 3000, 'the scale to turn back');

    // Labels ›: high and low price labels; Lines ›: high and low price lines.
    await openMenu();
    await cdp.eval(`__t.click('${sel('scale-labels')}')`);
    await cdp.waitFor(`__t.count('${sel('scale-labels-menu')}') === 1`, 3000, 'the Labels submenu');
    const labels = await cdp.eval(`Array.from(document.querySelectorAll('${sel('scale-labels-menu')} [role^="menuitem"]')).map((r) => r.innerText.trim())`);
    await shot('scale-labels-menu');
    await cdp.eval(`__t.click('${sel('scale-label-high-low')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1').canvas; return c.highLow && c.highLowLines === 0; })()`, 3000, 'high and low labels without lines');
    await closeMenu();
    await openMenu();
    await cdp.eval(`__t.click('${sel('scale-lines')}')`);
    await cdp.waitFor(`__t.count('${sel('scale-lines-menu')}') === 1`, 3000, 'the Lines submenu');
    const lines = await cdp.eval(`Array.from(document.querySelectorAll('${sel('scale-lines-menu')} [role^="menuitem"]')).map((r) => r.innerText.trim())`);
    await cdp.eval(`__t.click('${sel('scale-line-high-low')}')`);
    await cdp.waitFor(`__t.chart('chart-1').canvas.highLowLines === 2`, 3000, 'high and low lines');
    await closeMenu();
    await sleep(300);
    await shot('scale-high-low');
    // Back to the default: both off.
    await cdp.eval(`(() => { const raw = JSON.parse(localStorage.getItem('openview_chart_settings_v1')); if (raw.scales.highLowLabel !== 'valueLine') throw new Error('high/low mode saved as ' + raw.scales.highLowLabel); })()`);
    await openMenu();
    await cdp.eval(`__t.click('${sel('scale-labels')}')`);
    await cdp.waitFor(`__t.count('${sel('scale-labels-menu')}') === 1`, 3000, 'the Labels submenu');
    await cdp.eval(`__t.click('${sel('scale-label-high-low')}')`);
    await closeMenu();
    await openMenu();
    await cdp.eval(`__t.click('${sel('scale-lines')}')`);
    await cdp.waitFor(`__t.count('${sel('scale-lines-menu')}') === 1`, 3000, 'the Lines submenu');
    await cdp.eval(`__t.click('${sel('scale-line-high-low')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1').canvas; return !c.highLow && c.highLowLines === 0; })()`, 3000, 'high and low switched off again');
    await closeMenu();
    return `${rows.length} rows; Labels: ${labels.join(', ')}; Lines: ${lines.join(', ')}`;
  });

  await step('chart menu: Reset chart view appears only after the view was moved', async () => {
    const rect = await cdp.eval(
      `(() => { const r = document.querySelector('${sel('chart', '[data-chart-id="chart-1"]')}').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`
    );
    const x = Math.round(rect.x + rect.w * 0.45);
    const y = Math.round(rect.y + rect.h * 0.3);
    const rightClick = async () => {
      // On the canvas beside the bars: a right click on a bar opens the series' own menu.
      const p = await D.emptyAt(0.45, 0.3);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', buttons: 2, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right', buttons: 0, clickCount: 1 });
      await cdp.waitFor(`__t.count('${sel('chart-menu')}') === 1`, 3000, 'chart menu');
      return cdp.eval(`Array.from(document.querySelectorAll('${sel('chart-menu')} [role^="menuitem"]')).map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
    };
    await cdp.eval(`__t.chart('chart-1').defaultView || document.querySelector('${sel('chart', '[data-chart-id="chart-1"]')}').dispatchEvent(new KeyboardEvent('keydown', { key: 'r', altKey: true, bubbles: true }))`);
    await cdp.waitFor(`__t.chart('chart-1').defaultView === true`, 3000, 'the default view');
    const fresh = await rightClick();
    if (fresh.some((r) => /Reset chart view/.test(r))) throw new Error(`Reset chart view is offered on an untouched view: ${fresh.join(' | ')}`);
    if (!fresh.some((r) => /^Copy price [\d,.]+$/.test(r))) throw new Error(`no Copy price row: ${fresh.join(' | ')}`);
    if (!fresh.some((r) => /^Settings…$/.test(r))) throw new Error(`no Settings row: ${fresh.join(' | ')}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('chart-menu')}') === 0`, 3000, 'the chart menu to close');
    // Zoom with the wheel: the view is no longer the default one.
    for (let i = 0; i < 3; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -240 });
      await sleep(120);
    }
    await cdp.waitFor(`__t.chart('chart-1').defaultView === false`, 3000, 'the zoomed view');
    const moved = await rightClick();
    await shot('chart-menu');
    if (!/^Reset chart view Alt \+ R$/.test(moved[0] || '')) throw new Error(`first row after zooming is "${moved[0]}"`);
    await cdp.eval(`__t.click('${sel('menu-reset-view')}')`);
    await cdp.waitFor(`__t.chart('chart-1').defaultView === true && __t.count('${sel('chart-menu')}') === 0`, 3000, 'Reset chart view to restore the view');
    return `untouched: ${fresh.join(' | ')}; after zooming: ${moved.join(' | ')}`;
  });

  await step('scales settings: left edge kept across an interval change, extended zoom out', async () => {
    const rect = await cdp.eval(
      `(() => { const r = document.querySelector('${sel('chart', '[data-chart-id="chart-1"]')}').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`
    );
    const x = Math.round(rect.x + rect.w * 0.4);
    const y = Math.round(rect.y + rect.h * 0.3);
    const view = () => cdp.eval(`__t.chart('chart-1').view`);
    const setBoxes = async (on) => {
      await cdp.eval(`__t.click('${sel('open-settings')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 1`, 5000, 'settings dialog');
      await cdp.eval(`__t.click('${sel('chart-settings-tab-scales')}')`);
      await cdp.waitFor(`__t.count('${sel('cs-save-left-edge')}') === 1 && __t.count('${sel('cs-extended-zoom')}') === 1`, 3000, 'the two time scale check boxes');
      for (const id of ['cs-save-left-edge', 'cs-extended-zoom']) {
        if ((await cdp.eval(`document.querySelector('${sel(id)}').getAttribute('aria-checked')`)) !== String(on)) await cdp.eval(`__t.click('${sel(id)}')`);
      }
      await cdp.eval(`__t.click('${sel('chart-settings-ok')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-settings')}') === 0`, 3000, 'the dialog to close');
    };
    const switchTo = async (interval) => {
      await cdp.eval(`__t.click('${sel('interval-button', `[data-interval="${interval}"]`)}')`);
      await cdp.waitFor(
        `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); return c && c.interval === '${interval}' && c.bars > 100 && el.getAttribute('data-loading') === 'false'; })()`,
        45000,
        `${interval} bars`
      );
      await sleep(500);
    };
    const zoomOut = async () => {
      for (let i = 0; i < 40; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 600 });
      await sleep(500);
      return (await view()).barSpacing;
    };

    // Without the setting an interval change goes back to the last bar.
    const normalMin = await zoomOut();
    if (Math.abs(normalMin - 0.5) > 0.01) throw new Error(`fully zoomed out the bars are ${normalMin}px apart, expected 0.5`);
    await setBoxes(true);
    const extendedMin = await zoomOut();
    if (!(extendedMin < 0.25)) throw new Error(`extended zoom out stops at ${extendedMin}px per bar`);
    // Back to the default zoom, then drag the chart 320px into the past.
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', altKey: true, bubbles: true }))`);
    await cdp.waitFor(`__t.chart('chart-1').defaultView === true`, 3000, 'the default view');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + i * 40, y, button: 'left', buttons: 1 });
      await sleep(30);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 320, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(600);
    const before = await view();
    await switchTo('1h');
    const after = await view();
    const hour = 3600000;
    if (before.leftTime === null || after.leftTime === null || Math.abs(after.leftTime - before.leftTime) > hour) {
      throw new Error(`left edge moved from ${new Date(before.leftTime).toISOString()} to ${new Date(after.leftTime).toISOString()}`);
    }
    if (await cdp.eval(`__t.chart('chart-1').defaultView`)) throw new Error('the view was reset on the interval change');
    await switchTo('15m');
    const back = await view();
    if (Math.abs(back.leftTime - before.leftTime) > hour) throw new Error(`back on 15m the left edge is ${new Date(back.leftTime).toISOString()}, was ${new Date(before.leftTime).toISOString()}`);

    await setBoxes(false);
    await switchTo('1h');
    if (!(await cdp.eval(`__t.chart('chart-1').defaultView`))) throw new Error('with the setting off an interval change should show the last bar in the default view');
    await switchTo('15m');
    return `min bar spacing ${normalMin} -> ${extendedMin} with extended zoom out; left edge ${new Date(before.leftTime).toISOString()} kept on 1h (${new Date(after.leftTime).toISOString()}) and back on 15m`;
  });

  await step('chart type menu: TradingView list; Line, Heikin Ashi and Candles draw', async () => {
    const openMenu = async () => {
      await cdp.eval(`__t.click('${sel('chart-type-button')}')`);
      await cdp.waitFor(`__t.count('${sel('chart-type-menu')} ${sel('chart-type-item')}') > 6`, 3000, 'chart type menu');
    };
    const pick = async (name, type) => {
      await openMenu();
      const ok = await cdp.eval(
        `(() => { const b = Array.from(document.querySelectorAll('${sel('chart-type-item')}')).find((x) => x.innerText.trim() === ${js(name)}); if (!b || b.disabled) return false; b.click(); return true; })()`
      );
      if (!ok) throw new Error(`"${name}" is missing or disabled`);
      await cdp.waitFor(`__t.chart('chart-1').chartType === '${type}' && __t.count('${sel('chart-type-menu')}') === 0`, 3000, `the ${name} chart`);
      await sleep(700);
    };
    await openMenu();
    const items = await cdp.eval(`Array.from(document.querySelectorAll('${sel('chart-type-item')}')).map((b) => ({ name: b.innerText.trim(), disabled: b.disabled }))`);
    await shot('chart-type-menu');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('chart-type-menu')}') === 0`, 3000, 'the chart type menu to close');
    const enabled = items.filter((i) => !i.disabled).map((i) => i.name);
    for (const want of ['Bars', 'Candles', 'Hollow candles', 'Line', 'Area', 'Baseline', 'Heikin Ashi']) {
      if (!enabled.includes(want)) throw new Error(`"${want}" is not offered; enabled: ${enabled.join(', ')}`);
    }
    const total = (px) => px.up + px.down;
    const candles = await cdp.eval(`__t.candlePixels('chart-1')`);
    await pick('Line', 'line');
    const line = await cdp.eval(`({ candle: __t.candlePixels('chart-1'), blue: __t.colorPixels('chart-1', 41, 98, 255) })`);
    await shot('chart-type-line');
    if (line.blue < 40) throw new Error(`no #2962FF line on the Line chart (${line.blue} pixels)`);
    if (total(line.candle) > total(candles) / 3) throw new Error(`candles are still drawn on the Line chart: ${js(line.candle)} vs ${js(candles)}`);
    await pick('Heikin Ashi', 'heikin');
    const heikin = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (heikin.up < 40 || heikin.down < 40) throw new Error(`too few Heikin Ashi candle pixels: ${js(heikin)}`);
    await pick('Candles', 'candles');
    const again = await cdp.eval(`__t.candlePixels('chart-1')`);
    if (again.up < 40 || again.down < 40) throw new Error(`too few candle pixels back on Candles: ${js(again)}`);
    return `${enabled.length} of ${items.length} types offered (${items.filter((i) => i.disabled).map((i) => i.name).join(', ')} disabled); line ${line.blue} blue px, candle px ${total(candles)} -> ${total(line.candle)} -> HA ${total(heikin)} -> ${total(again)}`;
  });

  await step('interval favourites: the star adds a toolbar button, survives a reload, and removes it again', async () => {
    const openMenu = async () => {
      await cdp.eval(`__t.click('${sel('interval-menu-button')}')`);
      await cdp.waitFor(`__t.count('${sel('interval-menu')} ${sel('interval-item')}') > 10`, 3000, 'interval menu');
    };
    const star = sel('interval-star', '[data-interval="30m"]');
    const button = sel('interval-button', '[data-interval="30m"]');
    if (await cdp.eval(`__t.count('${button}')`)) throw new Error('30m is already a favourite before the test');
    await openMenu();
    if ((await cdp.eval(`document.querySelector('${star}').getAttribute('aria-pressed')`)) !== 'false') throw new Error('the 30m star is already on');
    await cdp.eval(`__t.click('${star}')`);
    await cdp.waitFor(`__t.count('${button}') === 1 && document.querySelector('${star}').getAttribute('aria-pressed') === 'true'`, 3000, 'the 30m button in the toolbar');
    const order = await cdp.eval(`Array.from(document.querySelectorAll('${sel('interval-button')}')).map((b) => b.getAttribute('data-interval'))`);
    await shot('interval-favourite');
    await cdp.key('Escape', 'Escape', 27);
    await reload();
    if (!(await cdp.eval(`__t.count('${button}')`))) throw new Error('the 30m favourite is gone after the reload');
    await openMenu();
    await cdp.eval(`__t.click('${star}')`);
    await cdp.waitFor(`__t.count('${button}') === 0`, 3000, 'the 30m button to leave the toolbar');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('interval-menu')}') === 0`, 3000, 'the interval menu to close');
    return `toolbar with the favourite: ${order.join(' ')}`;
  });

  await step('range preset loads its own interval, then back to 15m', async () => {
    const clicked = await cdp.eval(
      `(() => { const b = Array.from(document.querySelectorAll('${sel('range-button')}')).find((x) => x.innerText.trim() === '1Y'); if (!b) return false; b.click(); return true; })()`
    );
    if (!clicked) throw new Error('no 1Y range button');
    const c = await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); const el = document.querySelector('${sel('chart')}'); return c && c.interval !== '15m' && c.bars > 50 && el.getAttribute('data-loading') === 'false' ? c : null; })()`,
      45000,
      '1Y range data'
    );
    await sleep(500);
    await cdp.eval(`__t.click('${sel('interval-button', '[data-interval="15m"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.interval === '15m' && c.bars > 100; })()`, 45000, '15m bars');
    return `1Y showed ${c.bars} bars at ${c.interval}`;
  });

  await step('canvas overlays (profiles and every OpenView custom indicator) draw without errors', async () => {
    const errorsBefore = cdp.exceptions.length;
    await cdp.eval(`__t.click('${sel('open-indicators')}')`);
    await cdp.waitFor(`__t.count('${sel('indicators-dialog')}') === 1`, 5000, 'indicators dialog');
    const added = [];
    // TradingView's dialog: Technicals → Profiles pill, and OpenView's own left-nav section.
    for (const category of ['profiles', 'custom']) {
      await cdp.eval(`__t.click('${sel('indicator-category', `[data-category="${category}"]`)}')`);
      await sleep(250);
      const types = await cdp.eval(
        `Array.from(document.querySelectorAll('${sel('indicator-row', '[data-active="false"]')}')).map((r) => r.getAttribute('data-type'))`
      );
      for (const type of types) {
        await cdp.eval(`__t.click('${sel('indicator-row', `[data-type="${type}"]`)} ${sel('indicator-add')}')`);
        added.push(type);
      }
    }
    await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
    if (added.length < 10) throw new Error(`only ${added.length} indicators were offered: ${added.join(', ')}`);
    await sleep(3000);
    const missing = [];
    for (const type of added) {
      if (!(await cdp.eval(`__t.count('${sel('legend-indicator', `[data-type="${type}"]`)}')`))) missing.push(type);
    }
    await shot('overlays');
    for (const type of added) {
      await cdp.eval(
        `(() => { const b = document.querySelector('${sel('legend-indicator', `[data-type="${type}"]`)} ${sel('legend-remove')}'); if (b) b.click(); })()`
      );
      await sleep(150);
    }
    if (missing.length) throw new Error(`no legend line for: ${missing.join(', ')}`);
    if (cdp.exceptions.length > errorsBefore) throw new Error(`exceptions: ${cdp.exceptions.slice(errorsBefore).join(' | ').slice(0, 400)}`);
    return `added and removed ${added.join(', ')}`;
  });
}
