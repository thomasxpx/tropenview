import { js, sel, sleep } from '../config.mjs';

/** Shortcuts, fib settings, the log scale, the object tree, the drawing context menu, the 2x2 grid, bar replay. */
export async function shortcutObjectSteps(ctx) {
  const { step, cdp, D, CTRL, shot, ALT, W, SHIFT, reload } = ctx;
  await step('shortcuts: Ctrl + / lists them; "," Ctrl + K, Alt + G, Alt + D and Ctrl + Alt + W open their dialog or panel; Alt + W adds to the watchlist; Ctrl + Alt + H hides the drawings; Space and the arrows walk the watchlist; a focused field keeps its keys', async () => {
    await cdp.key('Escape', 'Escape', 27);
    const p = await D.at(0.5, 0.6);
    await D.click(p.x, p.y);
    // TradingView's Keyboard shortcuts reference.
    await D.chord('/', 'Slash', 191, CTRL);
    await cdp.waitFor(`__t.count('${sel('shortcuts-dialog')}') === 1 && __t.count('${sel('shortcut-row')}') > 20`, 4000, 'Ctrl + / to open the keyboard shortcuts');
    const rowTexts = () => cdp.eval(`Array.from(document.querySelectorAll('${sel('shortcut-row')}')).map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
    let rows = await rowTexts();
    for (const want of ['Move chart 1 bar to the left ←', 'Zoom in Ctrl + ↑', 'Toggle maximize chart Alt + Enter', 'Reset chart view Alt + R', 'Replay step forward Shift + →']) {
      if (!rows.includes(want)) throw new Error(`no row "${want}" in the Chart section: ${js(rows.slice(0, 14))}…`);
    }
    await shot('shortcuts-dialog');
    // The search field has the focus: a letter is typed into it, no symbol search opens.
    await cdp.key('m', 'KeyM', 77);
    await cdp.key('a', 'KeyA', 65);
    await cdp.key('g', 'KeyG', 71);
    await cdp.key('n', 'KeyN', 78);
    await cdp.waitFor(`document.querySelector('${sel('shortcuts-search')}').value === 'magn'`, 3000, 'typing in the search field of the dialog');
    if ((await cdp.eval(`__t.count('${sel('symbol-search')}')`)) !== 0) throw new Error('typing in the shortcuts search opened the symbol search');
    rows = await rowTexts();
    if (rows.length !== 1 || !/^Temporary turn on\/off magnet mode Ctrl \+ Move a point$/.test(rows[0])) throw new Error(`search "magn": ${js(rows)}`);
    await cdp.eval(`__t.type('${sel('shortcuts-search')}', 'trend line')`);
    await cdp.waitFor(`__t.count('${sel('shortcut-row')}') === 1`, 3000, 'the Trend Line row');
    rows = await rowTexts();
    if (rows[0] !== 'Trend Line Alt + T') throw new Error(`tool row: ${js(rows)}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('shortcuts-dialog')}') === 0`, 3000, 'Escape to close the shortcuts');
    // "," opens the interval box empty (a digit opens it with the digit).
    await cdp.key(',', 'Comma', 188);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 1 && document.querySelector('${sel('interval-input')}').value === ''`, 3000, '"," to open the interval box');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('interval-dialog')}') === 0`, 3000, 'the interval box to close');
    // Ctrl + K is the quick search (the symbol search, as the toolbar's button), opened empty.
    await D.chord('k', 'KeyK', 75, CTRL);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="chart"]')}') === 1 && document.querySelector('${sel('symbol-search-input')}').value === ''`, 4000, 'Ctrl + K to open the quick search');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the quick search to close');
    await D.chord('g', 'KeyG', 71, ALT);
    await cdp.waitFor(`__t.count('${sel('goto-dialog')}') === 1`, 3000, 'Alt + G to open Go to');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('goto-dialog')}') === 0`, 3000, 'Go to to close');
    // Ctrl + Alt + H hides every drawing and shows them again.
    await D.chord('h', 'KeyH', 72, CTRL | ALT);
    await D.wait(`d.hideAll === true`, 'Ctrl + Alt + H to hide the drawings');
    if ((await D.state()).count !== 0) throw new Error('Ctrl + Alt + H also fired Alt + H (a horizontal line was drawn)');
    await D.chord('h', 'KeyH', 72, CTRL | ALT);
    await D.wait(`d.hideAll === false`, 'Ctrl + Alt + H to show them again');
    // Alt + W: the chart's symbol goes to the active watchlist (or is reported as already there).
    const symbol = await cdp.eval(`__t.chart('chart-1').symbol`);
    await D.chord('w', 'KeyW', 87, ALT);
    await cdp.waitFor(`Array.from(document.querySelectorAll('${sel('toast')}')).some((t) => /(added to|is already in) /.test(t.innerText))`, 3000, 'Alt + W to add the symbol to the watchlist');
    if (!(await W.symbols()).includes(symbol)) throw new Error(`${symbol} is not in the watchlist after Alt + W`);
    await D.chord('w', 'KeyW', 87, CTRL | ALT);
    await cdp.waitFor(`__t.count('${sel('add-to-watchlist-dialog')}') === 1 && __t.count('${sel('add-to-watchlist-row')}') >= 1`, 3000, 'Ctrl + Alt + W to open "Add to watchlist"');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('add-to-watchlist-dialog')}') === 0`, 3000, 'the dialog to close');
    // Space / ArrowDown load the next symbol of the watchlist, Shift + Space / ArrowUp the previous one.
    const symbols = await W.symbols();
    const at = symbols.indexOf(symbol);
    const next = symbols[(at + 1) % symbols.length];
    const loaded = (id, label) => cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return !!c && c.symbol === '${id}' && c.bars > 50; })()`, 30000, label);
    await cdp.key(' ', 'Space', 32);
    await loaded(next, `Space to load the next symbol (${next})`);
    await D.chord(' ', 'Space', 32, SHIFT);
    await loaded(symbol, `Shift + Space to go back to ${symbol}`);
    await D.chord('ArrowDown', 'ArrowDown', 40, 0);
    await loaded(next, `ArrowDown to load ${next}`);
    await D.chord('ArrowUp', 'ArrowUp', 38, 0);
    await loaded(symbol, `ArrowUp to go back to ${symbol}`);
    // Alt + D opens the data window; the watchlist comes back with its rail button.
    await D.chord('d', 'KeyD', 68, ALT);
    await cdp.waitFor(`__t.count('${sel('object-tree')}') === 1 && document.querySelector('${sel('object-tree-tab-data')}').getAttribute('aria-selected') === 'true'`, 4000, 'Alt + D to open the data window');
    await cdp.eval(`__t.click('${sel('rail-watchlist')}')`);
    await cdp.waitFor(`__t.count('${sel('watchlist')}') === 1`, 4000, 'the watchlist panel');
    // A focused text field keeps its keys: Alt + T in the symbol search picks no tool.
    await D.click(p.x, p.y);
    await cdp.key('e', 'KeyE', 69);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 4000, 'a letter to open the symbol search');
    await D.chord('t', 'KeyT', 84, ALT);
    await D.chord('ArrowLeft', 'ArrowLeft', 37, 0);
    const s = await D.state();
    if (s.tool) throw new Error(`Alt + T picked ${s.tool} while the symbol search had the focus`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 4000, 'the symbol search to close');
    return `${rows.length ? 'dialog rows ok' : ''}; watchlist ${symbol} → ${next} → ${symbol} by Space and by the arrows`;
  });

  await step("fib retracement settings: TradingView's Style rows, Background with its transparency slider (80 by default) and Use one color", async () => {
    await D.clear();
    await D.place('fib', 'fibRetracement', [[0.45, 0.35], [0.6, 0.6]]);
    let s = await D.wait(`d.count === 1 && !d.tool`, 'a fib');
    if (s.list[0].style.transparency !== 80) throw new Error(`transparency ${s.list[0].style.transparency}, TradingView's default is 80`);
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    const has = await cdp.eval(`[__t.count('${dialog} ${sel('drawing-opacity-transparency')}'), __t.count('${dialog} ${sel('drawing-check-fillOn')}'), __t.count('${dialog} ${sel('drawing-one-color')}')].join(',')`);
    if (has !== '1,1,1') throw new Error(`opacity slider, Background check, one colour: ${has}`);
    // What is drawn, not only what is kept: the alpha of the drawings canvas inside the first band.
    const p0 = s.list[0].handles[0];
    const p1 = s.list[0].handles[1];
    const probe = { x: Math.round((p0.x + p1.x) / 2), y: Math.round(p0.y + (p1.y - p0.y) * 0.44) };
    // Pixels down the middle of the fib, from its first point to its second: the bands and their lines.
    const bandRgb = () => cdp.eval(`(() => { const out = []; for (let k = 1; k < 40; k++) { const x = ${probe.x}; const y = ${p0.y} + (${p1.y} - ${p0.y}) * k / 40; for (const c of document.elementsFromPoint(x, y)) { if (c.tagName !== 'CANVAS') continue; const r = c.getBoundingClientRect(); try { const d = c.getContext('2d').getImageData(Math.floor((x - r.left) * c.width / r.width), Math.floor((y - r.top) * c.height / r.height), 1, 1).data; if (d[3] > 0) { out.push(d[3]); break; } } catch (e) {} } } return out; })()`);
            const before = await bandRgb();
    await D.setValue(`${dialog} ${sel('drawing-opacity-transparency')}`, '40');
    s = await D.wait(`d.list[0].style.transparency === 60`, 'the background at 40% opacity');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await sleep(400);
    const afterRgb = await bandRgb();
    if (!before?.length || !afterRgb?.length) throw new Error(`no pixel in the band: ${js(before)} ${js(afterRgb)}`);
    // More opacity: the band's colour moves away from the canvas behind it.
    // The drawings' own canvas: a band's pixels carry its opacity as their alpha (lines are opaque, a few).
    const spread = (px) => { const d = [...px].sort((a, b) => a - b); return d[Math.floor(d.length / 2)] || 0; };
    const a0 = spread(before);
    const a1 = spread(afterRgb);
    if (Math.abs(a0 - 51) > 6 || Math.abs(a1 - 102) > 6) throw new Error(`band alpha ${a0} at 20% and ${a1} at 40% (51 and 102 expected)`);
    await D.clear();
    return `Background 80 by default; the bands are drawn at alpha ${a0}, then ${a1} after 40% on the slider`;
  });

  await step('log scale from the bottom toolbar (TradingView\'s %, log, auto) and the crosshair on a point being dragged', async () => {
    await D.clear();
    // The bottom toolbar's log: the chart's scale turns logarithmic and back.
    await cdp.eval(`__t.click('${sel('bottom-scale-log')}')`);
    await cdp.waitFor(`window.__openview.charts()[0].scale === 'log' && document.querySelector('${sel('bottom-scale-log')}').getAttribute('aria-pressed') === 'true'`, 4000, 'log from the bottom toolbar');
    await cdp.eval(`__t.click('${sel('bottom-scale-log')}')`);
    await cdp.waitFor(`window.__openview.charts()[0].scale === 'normal'`, 4000, 'log off again');
    const autoBefore = await cdp.eval(`document.querySelector('${sel('bottom-scale-auto')}').getAttribute('aria-pressed')`);
    if (autoBefore !== 'true') throw new Error(`auto is "${autoBefore}" on a fresh chart`);
    // A fib point dragged: the crosshair goes with it.
    await D.place('fib', 'fibRetracement', [[0.35, 0.35], [0.5, 0.6]]);
    const s = await D.wait(`d.count === 1 && !d.tool`, 'a fib');
    const h = D.handle(s.list[0], 0);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: h.x, y: h.y });
    await sleep(150);
    const crossAt = () => cdp.eval(`(() => { const c = window.__openview.charts()[0]; return c.crosshair ? c.crosshair.price : null; })()`);
    const pressPrice = await crossAt();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: h.x, y: h.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: h.x - i * 15, y: h.y + i * 25, buttons: 1 });
      await sleep(30);
    }
    await sleep(200);
    const dragPrice = await crossAt();
    if (pressPrice === null || dragPrice === null || !(dragPrice < pressPrice)) throw new Error(`the crosshair stayed behind the dragged point: ${pressPrice} at the press, ${dragPrice} after moving down`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h.x - 120, y: h.y + 200, button: 'left', buttons: 0, clickCount: 1 });
    const after = await D.wait(`Math.abs(d.list[0].handles[0].x - ${h.x - 120}) < 30`, 'the point moved');
    await D.clear();
    return `log on/off from the bottom toolbar, auto pressed; crosshair ${pressPrice.toFixed(2)} -> ${dragPrice.toFixed(2)} with the point (now at ${Math.round(after.list[0].handles[0].x)},${Math.round(after.list[0].handles[0].y)})`;
  });

  await step('auto scale switched off stays off: through a symbol change (the new bars fitted once), a reload and Reset chart view, until switched on again', async () => {
    const autoState = () => cdp.eval(`(() => { const c = window.__openview.charts()[0]; return { chart: c.autoScale, button: document.querySelector('${sel('bottom-scale-auto')}').getAttribute('aria-pressed'), pref: localStorage.getItem('openview_auto_scale'), symbol: c.symbol }; })()`);
    const offEverywhere = (s) => s.chart === false && s.button === 'false' && s.pref === '0';
    await cdp.eval(`__t.click('${sel('bottom-scale-auto')}')`);
    await cdp.waitFor(`(() => { const c = window.__openview.charts()[0]; return c.autoScale === false && localStorage.getItem('openview_auto_scale') === '0'; })()`, 4000, 'auto off from the bottom toolbar');
    try {
      await cdp.eval(`window.__stale = true; history.replaceState(null, '', '?symbol=ETHUSDT'); location.reload(); true`);
      await cdp.waitFor(`(() => { if (window.__stale) return false; const c = window.__openview && window.__openview.charts()[0]; return !!(c && c.symbol === 'ETHUSDT' && c.bars > 100); })()`, 45000, 'ETHUSDT after the navigation');
      await sleep(1200);
      const eth = await autoState();
      if (!offEverywhere(eth)) throw new Error(`auto came back on with the new symbol: ${js(eth)}`);
      const px = await cdp.eval(`__t.candlePixels('chart-1')`);
      if (px.up < 40 || px.down < 40) throw new Error(`the new symbol's bars were not fitted once: ${js(px)}`);
      await cdp.eval(`(() => { const el = document.querySelector('${sel('chart')}'); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', keyCode: 82, altKey: true, bubbles: true })); return true; })()`);
      await sleep(800);
      const reset = await autoState();
      if (!offEverywhere(reset)) throw new Error(`Reset chart view switched auto on: ${js(reset)}`);
      await reload(`window.__openview.charts()[0].symbol === 'BTCUSDT' || true`, 'the chart after a reload');
      await sleep(1200);
      const kept = await autoState();
      if (!offEverywhere(kept)) throw new Error(`auto came back on after a reload: ${js(kept)}`);
    } finally {
      await cdp.eval(`__t.click('${sel('bottom-scale-auto')}')`);
    }
    await cdp.waitFor(`(() => { const c = window.__openview.charts()[0]; return c.autoScale === true && localStorage.getItem('openview_auto_scale') === '1'; })()`, 4000, 'auto on again');
    if ((await cdp.eval(`window.__openview.charts()[0].symbol`)) !== 'BTCUSDT') {
      await cdp.eval(`window.__stale = true; history.replaceState(null, '', '?symbol=BTCUSDT'); location.reload(); true`);
      await cdp.waitFor(`(() => { if (window.__stale) return false; const c = window.__openview && window.__openview.charts()[0]; return !!(c && c.symbol === 'BTCUSDT' && c.bars > 100); })()`, 45000, 'BTCUSDT back');
    }
    return 'off from the bottom toolbar; still off on ETHUSDT (its bars fitted once), after Reset chart view and after a reload; on again';
  });

  await step('object tree: rows, selection, lock, hide, remove, settings, data window', async () => {
    await D.clear();
    await D.place('lines', 'trendLine', [[0.25, 0.4], [0.4, 0.5]]);
    await D.wait(`d.count === 1 && !d.tool`, 'a line');
    await D.place('fib', 'fibRetracement', [[0.45, 0.35], [0.6, 0.6]]);
    await D.wait(`d.count === 2 && !d.tool`, 'a fib');
    await D.place('shapes', 'rectangle', [[0.65, 0.3], [0.8, 0.45]]);
    await D.wait(`d.count === 3 && !d.tool`, 'a rectangle');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.eval(`__t.click('${sel('rail-objects')}')`);
    await cdp.waitFor(`__t.count('${sel('object-tree')}') === 1 && __t.count('${sel('object-tree-row')}') === 3`, 5000, 'the object tree with three rows');
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.drawing && c.drawing.list.length === 3 && c.drawing.list[0].px.length === 2; })()`, 5000, 'the chart to settle next to the panel');
    const rows = await cdp.eval(`Array.from(document.querySelectorAll('${sel('object-tree-row')}')).map((r) => r.innerText.trim())`);
    if (js(rows) !== js(['Rectangle', 'Fib retracement', 'Trendline'])) throw new Error(`rows: ${js(rows)} (newest first expected)`);
    const series = await cdp.eval(`__t.text('${sel('object-tree-series')}')`);
    if (!/BTCUSDT · Binance, 15/.test(series)) throw new Error(`series row: ${series}`);
    await shot('object-tree');
    // A click selects the drawing on the chart.
    const fib = sel('object-tree-row', '[data-tool="fibRetracement"]');
    await cdp.eval(`__t.click('${fib}')`);
    await D.wait(`d.selected === d.list[1].id`, 'the fib to be selected from the tree');
    if (!(await cdp.eval(`document.querySelector('${fib}').getAttribute('data-selected') === 'true'`))) throw new Error('the selected row is not marked');
    if (!(await cdp.eval(`__t.count('${sel('drawing-toolbar-floating')}') === 1`))) throw new Error('no floating toolbar for a drawing selected from the tree');
    // Row actions.
    await cdp.eval(`__t.click('${fib} ${sel('object-tree-hide')}')`);
    await D.wait(`d.list[1].hidden === true`, 'hide from the tree');
    await cdp.eval(`__t.click('${fib} ${sel('object-tree-hide')}')`);
    await D.wait(`d.list[1].hidden === false`, 'show from the tree');
    await cdp.eval(`__t.click('${fib} ${sel('object-tree-lock')}')`);
    await D.wait(`d.list[1].locked === true`, 'lock from the tree');
    await cdp.eval(`__t.click('${fib} ${sel('object-tree-lock')}')`);
    await D.wait(`d.list[1].locked === false`, 'unlock from the tree');
    // A double click opens the settings: the Fib dialog has no Text tab and lists 24 levels.
    await cdp.eval(`document.querySelector('${fib}').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await cdp.waitFor(`__t.count('${sel('drawing-settings')}') === 1`, 4000, 'the settings dialog from the tree');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-settings')} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    const levels = await cdp.eval(`[__t.count('${sel('fib-level')}'), __t.count('${sel('fib-level', '[data-on="true"]')}')]`);
    if (tabs !== 'Style / Coordinates / Visibility' || levels[0] !== 24 || levels[1] !== 11) throw new Error(`fib dialog: tabs ${tabs}, levels ${js(levels)}`);
    await shot('drawing-settings-fib');
    await cdp.eval(`__t.click('${sel('drawing-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-settings')}') === 0`, 4000, 'the dialog to close');
    await cdp.eval(`__t.click('${sel('object-tree-row', '[data-tool="rectangle"]')} ${sel('object-tree-remove')}')`);
    await D.wait(`d.count === 2`, 'remove from the tree');
    if ((await cdp.eval(`__t.count('${sel('object-tree-row')}')`)) !== 2) throw new Error('the removed drawing is still listed');
    // Data window.
    await cdp.eval(`__t.click('${sel('object-tree-tab-data')}')`);
    const data = await cdp.waitFor(`__t.text('${sel('data-window')}')`, 4000, 'the data window');
    for (const label of ['Open', 'High', 'Low', 'Close', 'Vol']) if (!data.includes(label)) throw new Error(`data window lacks ${label}`);
    await cdp.eval(`__t.click('${sel('object-tree-tab-tree')}')`);
    await cdp.eval(`__t.click('${sel('rail-watchlist')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-row')}') > 5`, 15000, 'the watchlist again');
    return `rows ${rows.join(', ')}; select, hide, lock, settings (${levels[1]} of ${levels[0]} fib levels on), remove; data window`;
  });

  await step('drawing context menu: TradingView rows, visibility on intervals, hide, remove', async () => {
    let s = await D.wait(`d.count === 2 && d.list[0].px.length === 2`, 'the two drawings of the previous step');
    await cdp.key('Escape', 'Escape', 27);
    let on = D.middle(s.list[0]);
    await D.rightClick(on.x, on.y);
    const text = await cdp.waitFor(`__t.text('${sel('drawing-menu')}')`, 4000, 'the drawing menu');
    const labels = ['Add alert on trendline…', 'Template', 'Visual order', 'Visibility on intervals', 'Object tree', 'Clone', 'Copy', 'Lock', 'Hide', 'Remove', 'Settings…'];
    let from = 0;
    for (const label of labels) {
      const i = text.indexOf(label, from);
      if (i < 0) throw new Error(`the drawing menu lacks "${label}" (in TradingView's order): ${text.replace(/\s+/g, ' ')}`);
      from = i + label.length;
    }
    if ((await D.state()).selected !== s.list[0].id) throw new Error('the right-clicked drawing is not selected');
    await shot('drawing-menu');
    // Visibility on intervals > Current interval only.
    const row = await D.rect(`${sel('drawing-visibility')}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(row.x + 40), y: Math.round(row.y + row.h / 2) });
    await cdp.waitFor(`__t.count('${sel('drawing-visibility-only')}') === 1`, 4000, 'the visibility submenu');
    await cdp.eval(`__t.click('${sel('drawing-visibility-only')}')`);
    s = await D.wait(`!!d.list[0].visibility`, 'the visibility rule');
    const rule = s.list[0].visibility;
    if (js((await D.saved('BTCUSDT')).drawings[0].visibility) !== js(rule)) throw new Error('the visibility rule is not saved');
    if (js(rule.minutes) !== '[true,15,15]' || rule.hours[0] !== false || rule.days[0] !== false) throw new Error(`"Current interval only" on 15m gave ${js(rule)}`);
    if (!s.list[0].visible) throw new Error('the drawing is not visible on its own interval');
    // Hide, then remove the other one.
    await cdp.key('Escape', 'Escape', 27);
    await sleep(200);
    on = D.middle((await D.state()).list[0]);
    await D.rightClick(on.x, on.y);
    await cdp.waitFor(`__t.count('${sel('drawing-menu-hide')}') === 1`, 4000, 'the drawing menu');
    await cdp.eval(`__t.click('${sel('drawing-menu-hide')}')`);
    s = await D.wait(`d.list[0].hidden === true && !d.selected`, 'Hide');
    const fibAt = { x: Math.round(s.list[1].px[0].x), y: Math.round(s.list[1].px[0].y) };
    await D.rightClick(fibAt.x, fibAt.y);
    await cdp.waitFor(`__t.count('${sel('drawing-menu-remove')}') === 1`, 4000, 'the menu of the fib');
    await cdp.eval(`__t.click('${sel('drawing-menu-remove')}')`);
    s = await D.wait(`d.count === 1`, 'Remove');
    if (s.list[0].tool !== 'trendLine') throw new Error(`the wrong drawing was removed: ${s.list[0].tool} is left`);
    await D.clear();
    return `rows in TradingView's order; "Current interval only" = ${js(rule.minutes)} minutes; hide and remove`;
  });

  await step('2x2 grid loads four charts', async () => {
    await cdp.eval(`__t.click('${sel('layout-button')}')`);
    await cdp.waitFor(`__t.count('${sel('layout-2x2')}') === 1`, 3000, 'layout menu');
    await cdp.eval(`__t.click('${sel('layout-2x2')}')`);
    const list = await cdp.waitFor(
      `(() => { const l = window.__openview.charts(); return l.length === 4 && l.every((c) => c.bars > 100) ? l : null; })()`,
      45000,
      'four charts with bars'
    );
    await sleep(1000);
    await shot('grid-2x2');
    // The legend by the width it has, as TradingView's `updateMode`: the pane's width less 4px; the exchange shows
    // from 442px, the interval from 192px in a layout of several charts, the values go under the title below 542px.
    const legends = await cdp.eval(
      `window.__openview.charts().map((c) => { const root = document.querySelector('${sel('chart')}[data-chart-id="' + c.id + '"]'); const has = (id) => !!root.querySelector('[data-testid="' + id + '"]'); return { id: c.id, pane: c.drawing.pane.width, interval: has('legend-title-interval'), exchange: has('legend-title-exchange'), column: root.querySelector('${sel('legend-main-line')}').getAttribute('data-column') === 'true' }; })`
    );
    for (const l of legends) {
      const avail = l.pane - 4;
      if (l.interval !== avail >= 192 || l.exchange !== avail >= 442 || l.column !== avail < 542) throw new Error(`legend of ${l.id} in a ${l.pane}px pane: ${js(l)}`);
    }
    await cdp.eval(`__t.click('${sel('layout-button')}')`);
    await cdp.waitFor(`__t.count('${sel('layout-1x1')}') === 1`, 3000, 'layout menu');
    await cdp.eval(`__t.click('${sel('layout-1x1')}')`);
    await cdp.waitFor(`window.__openview.charts().length === 1`, 8000, 'back to one chart');
    return `${list.map((c) => `${c.symbol} ${c.bars}`).join(', ')}; legends: ${legends.map((l) => `${l.pane}px ${l.interval ? 'interval' : 'no interval'}${l.exchange ? ' + exchange' : ''}${l.column ? ', values below' : ''}`).join(' | ')}`;
  });

  await step('bar replay starts, steps and exits', async () => {
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.bars > 100; })()`, 30000, 'chart-1 bars');
    await cdp.eval(`__t.click('${sel('toggle-replay')}')`);
    await cdp.waitFor(`__t.count('${sel('replay-bar')}') === 1 && /Replay: \\d+ bars/.test(__t.text('${sel('replay-banner')}') || '')`, 8000, 'replay bar');
    const before = await cdp.eval(`__t.text('${sel('replay-banner')}')`);
    await cdp.eval(`document.querySelector('${sel('replay-bar')} [aria-label="Forward one bar"]').click()`);
    await cdp.eval(`document.querySelector('${sel('replay-bar')} [aria-label="Forward one bar"]').click()`);
    await sleep(500);
    // TradingView's replay keys: Shift + → steps one bar, Shift + ↓ plays and pauses. The banner counts the bars shown
    // (`bars` of the chart state is everything loaded, replay or not).
    const shown = () => cdp.eval(`(() => { const m = /Replay: (\\d+) bars/.exec(__t.text('${sel('replay-banner')}') || ''); return m ? Number(m[1]) : null; })()`);
    // No drawing may be selected: the arrows move a selected drawing before any shortcut reads them, as on TradingView.
    if ((await D.state()).selection.length > 0) {
      await cdp.key('Escape', 'Escape', 27);
      await D.wait('d.selection.length === 0', 'Esc to cancel the selection');
      if ((await cdp.eval(`__t.count('${sel('replay-bar')}')`)) !== 1) throw new Error('the Esc that cancels a selection must not leave the replay');
    }
    const n0 = await shown();
    if (!(n0 > 0)) throw new Error(`the replay banner shows no bar count: ${n0}`);
    if ((await cdp.eval(`(() => { const m = /Replay: (\\d+) bars/.exec(${js(before)}); return m ? Number(m[1]) : null; })()`)) !== n0 - 2) throw new Error(`two clicks on "Forward one bar" must show two more bars: "${before}" → ${n0}`);
    await D.chord('ArrowRight', 'ArrowRight', 39, SHIFT);
    await cdp.waitFor(`(() => { const m = /Replay: (\\d+) bars/.exec(__t.text('${sel('replay-banner')}') || ''); return !!m && Number(m[1]) === ${n0 + 1}; })()`, 3000, 'Shift + ArrowRight to step one bar');
    // A plain arrow scrolls the chart and does not step the replay.
    await D.chord('ArrowRight', 'ArrowRight', 39, 0);
    await sleep(400);
    if ((await shown()) !== n0 + 1) throw new Error(`a plain ArrowRight stepped the replay: ${n0 + 1} → ${await shown()} bars`);
    await D.chord('ArrowDown', 'ArrowDown', 40, SHIFT);
    await cdp.waitFor(`document.querySelector('${sel('replay-play')}').getAttribute('aria-label') === 'Pause'`, 3000, 'Shift + ArrowDown to play');
    await D.chord('ArrowDown', 'ArrowDown', 40, SHIFT);
    await cdp.waitFor(`document.querySelector('${sel('replay-play')}').getAttribute('aria-label') === 'Play'`, 3000, 'Shift + ArrowDown to pause');
    await shot('replay');
    await cdp.eval(`__t.click('${sel('replay-exit')}')`);
    await cdp.waitFor(`__t.count('${sel('replay-bar')}') === 0`, 5000, 'replay bar to close');
    await cdp.waitFor(`document.querySelector('${sel('chart')}').getAttribute('data-loading') === 'false'`, 30000, 'live data after replay');
    return `banner: "${before.replace(/\s+/g, ' ').trim()}"`;
  });
}
