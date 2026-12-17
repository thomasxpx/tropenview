import { js, sel, sleep } from '../config.mjs';

/** Editing drawings: the floating toolbar, the settings dialog, persistence, lock and hide, magnet, keys and modifiers. */
export async function drawingEditingSteps(ctx) {
  const { step, cdp, D, ALT, SHIFT, shot, CTRL, reload } = ctx;
  await step('a tool OpenView cannot draw yet says so: its flyout row is dimmed and picking it shows an error toast', async () => {
    // Every flyout is opened; the first row marked off is picked. With every tool built there is nothing to check.
    const groups = await cdp.eval(`Array.from(document.querySelectorAll('${sel('drawing-group-arrow')}')).map((a) => a.getAttribute('data-group'))`);
    let found = null;
    for (const group of groups) {
      if (['cursors', 'magnet', 'lock', 'hide'].includes(group)) continue;
      await cdp.eval(`__t.click('${sel('drawing-group-arrow', `[data-group="${group}"]`)}')`);
      await cdp.waitFor(`__t.count('${sel('drawing-flyout')} ${sel('drawing-flyout-item')}') > 0`, 4000, `the ${group} flyout`);
      found = await cdp.eval(`(() => { const row = document.querySelector('${sel('drawing-flyout')} ${sel('drawing-flyout-item')}[data-off="true"]'); if (!row) return null; const label = row.querySelector('span:nth-child(2)') || row; return { tool: row.getAttribute('data-tool'), text: row.innerText.trim().split('\\n')[0], opacity: Number(getComputedStyle(label).opacity), title: row.getAttribute('title') }; })()`);
      if (found) break;
      await cdp.key('Escape', 'Escape', 27);
      await sleep(150);
    }
    if (!found) return 'no tool of the flyouts is off';
    if (!(found.opacity < 0.6)) throw new Error(`the row of ${found.tool} is not dimmed (opacity ${found.opacity})`);
    if (!/not available in OpenView yet/.test(found.title || '')) throw new Error(`the row of ${found.tool} has no title saying so: ${found.title}`);
    await cdp.eval(`(() => { document.querySelectorAll('${sel('toast')}').forEach((t) => t.remove()); return true; })()`).catch(() => {});
    await cdp.eval(`__t.click('${sel('drawing-flyout-item', `[data-tool="${found.tool}"]`)}')`);
    const toast = await cdp.waitFor(`(() => { const t = Array.from(document.querySelectorAll('${sel('toast')}')).find((x) => /is not available in OpenView yet\\./.test(x.innerText)); return t ? { text: t.innerText.trim(), warn: !!t.querySelector('svg') } : null; })()`, 4000, 'the toast');
    if (!toast.warn) throw new Error(`the toast carries no warning sign: ${js(toast)}`);
    if ((await D.state()).tool) throw new Error('an off tool became the active tool');
    return `${found.text}: row at ${found.opacity} opacity, toast "${toast.text}"`;
  });

  await step('icons, tool shortcuts and measure', async () => {
    await D.clear();
    await cdp.eval(`__t.click('${sel('drawing-icons')}')`);
    await cdp.waitFor(`__t.count('${sel('emoji-item')}') > 40`, 4000, 'the emoji grid');
    const emoji = await cdp.eval(`(() => { const b = document.querySelectorAll('${sel('emoji-item')}')[3]; const c = b.getAttribute('data-emoji'); b.click(); return c; })()`);
    await D.wait(`d.tool === 'emoji'`, 'the icon tool');
    const p = await D.at(0.4, 0.4);
    await D.click(p.x, p.y);
    const s = await D.wait(`d.count === 1 && !d.tool`, 'the icon');
    if (s.list[0].tool !== 'emoji' || s.list[0].text !== emoji) throw new Error(`icon drawn: ${js(s.list[0])}`);
    // TradingView's "setTool" shortcuts pick a tool: Alt+T the trend line, Alt+Shift+R the rectangle. (Alt+H, J, V
    // and C draw at the crosshair instead: the "drawing keys" step.)
    await D.chord('t', 'KeyT', 84, ALT);
    await D.wait(`d.tool === 'trendLine'`, 'Alt+T to pick the trend line');
    await D.chord('R', 'KeyR', 82, ALT | SHIFT);
    await D.wait(`d.tool === 'rectangle'`, 'Alt+Shift+R to pick the rectangle');
    await cdp.key('Escape', 'Escape', 27);
    await D.wait(`!d.tool`, 'Escape to drop the tool');
    // Measure is not saved: it shows until the next click.
    await cdp.eval(`__t.click('${sel('drawing-tool', '[data-tool="measure"]')}')`);
    await D.wait(`d.tool === 'measure'`, 'the measure tool');
    const a = await D.at(0.5, 0.3);
    const b = await D.at(0.7, 0.55);
    await D.click(a.x, a.y);
    await D.click(b.x, b.y);
    const m = await D.wait(`d.measuring && !d.tool`, 'the measurement');
    if (m.count !== 1) throw new Error(`the measurement was saved as a drawing (${m.count})`);
    await shot('drawings-measure');
    await cdp.key('Escape', 'Escape', 27);
    await D.wait(`!d.measuring`, 'Escape to clear the measurement');
    await D.clear();
    return `icon ${emoji}, measure shown and cleared`;
  });

  await step('fixed range volume profile from the forecasting flyout: two clicks set the range, the chart menu removes it', async () => {
    await D.clear();
    await cdp.eval(`__t.click('${sel('drawing-group-arrow', '[data-group="prediction"]')}')`);
    const row = sel('drawing-flyout-item', '[data-tool="frvp"]');
    await cdp.waitFor(`__t.count('${row}') === 1`, 4000, 'the profile in the forecasting flyout');
    await cdp.eval(`__t.click('${row}')`);
    await sleep(300);
    const a = await D.at(0.35, 0.4);
    const b = await D.at(0.6, 0.5);
    await D.click(a.x, a.y, 400);
    if (!(await cdp.eval(`document.body.innerText.includes('Start bar set')`))) throw new Error('the first click did not set the start bar');
    await D.click(b.x, b.y, 400);
    const profile = await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.frvp && c.frvp.rows > 0 ? c.frvp : null; })()`, 5000, 'the volume profile');
    if (!(profile.end > profile.start)) throw new Error(`profile range: ${js(profile)}`);
    if ((await D.state()).count !== 0) throw new Error('the profile was stored as a drawing');
    await shot('drawings-frvp');
    const empty = await D.emptyAt(0.85, 0.8);
    await D.rightClick(empty.x, empty.y);
    await cdp.waitFor(`__t.count('${sel('menu-remove-drawings')}') === 1`, 4000, 'the chart menu with "Remove drawings"');
    await cdp.eval(`__t.click('${sel('menu-remove-drawings')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.frvp === null; })()`, 4000, 'the profile to be removed');
    return `${profile.rows} rows over ${Math.round((profile.end - profile.start) / 60000)} minutes, removed from the chart menu`;
  });

  await step('floating drawing toolbar: selection, colour, width, style, lock, move, anchors, clone, undo, delete', async () => {
    await D.clear();
    await D.place('lines', 'trendLine', [[0.3, 0.45], [0.5, 0.6]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool`, 'the new line to be selected');
    const bar = sel('drawing-toolbar-floating');
    await cdp.waitFor(`__t.count('${bar}') === 1`, 4000, 'the floating toolbar');
    const buttons = await cdp.eval(`Array.from(document.querySelectorAll('${bar} button')).map((b) => (b.getAttribute('data-testid') || '').replace('drawing-bar-', '')).join(' ')`);
    const expected = 'templates color text width style settings alert lock remove more';
    if (buttons !== expected) throw new Error(`toolbar buttons are "${buttons}", expected "${expected}"`);
    const box = await D.rect(bar);
    if (box.h !== 38) throw new Error(`the toolbar is ${box.h}px high, TradingView's is 38`);
    await shot('drawing-selected');

    // Click away, then on the line.
    const away = await D.at(0.8, 0.3);
    await D.click(away.x, away.y, 500);
    await D.wait(`!d.selected`, 'a click on empty space to deselect');
    if (await cdp.eval(`__t.count('${bar}')`)) throw new Error('the floating toolbar stays without a selection');
    let on = D.middle((await D.state()).list[0]);
    await D.click(on.x, on.y, 500);
    await D.wait(`d.selected`, 'a click on the line to select it');

    // Colour, width, style.
    await cdp.eval(`__t.click('${sel('drawing-bar-color')}')`);
    await cdp.waitFor(`__t.count('${sel('color-popup')}') === 1`, 4000, 'the colour popup');
    await cdp.eval(`__t.click('${sel('color-popup')} ${sel('color-cell', '[data-color="#FF9800"]')}')`);
    await D.wait(`/ff9800|255, ?152, ?0/i.test(d.list[0].style.color)`, 'the line colour to change');
    // The opacity box is a field as on TradingView: type 40 + Enter.
    await cdp.eval(`(() => { const el = document.querySelector('${sel('color-opacity-input')}'); el.focus(); })()`);
    await sleep(100);
    await cdp.eval(`(() => { const el = document.querySelector('${sel('color-opacity-input')}'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '40'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.key('Enter', 'Enter', 13);
    await D.wait(`(() => { const c = d.list[0].style.color; const m = /rgba\\(\\s*255,\\s*152,\\s*0,\\s*([\\d.]+)\\)/i.exec(c) || /^#ff9800([0-9a-f]{2})$/i.exec(c); if (!m) return false; const a = m[1].length === 2 && !m[1].includes('.') && /^[0-9a-f]{2}$/i.test(m[1]) ? parseInt(m[1], 16) / 255 : Number(m[1]); return Math.abs(a - 0.4) < 0.01; })()`, 'opacity 40% typed in the box');
    const opacityBox = await cdp.eval(`document.querySelector('${sel('color-opacity-input')}').value`);
    if (opacityBox !== '40%') throw new Error(`the opacity box shows "${opacityBox}" after typing 40 + Enter`);
    await cdp.eval(`(() => { const el = document.querySelector('${sel('color-opacity-input')}'); el.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '100'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.key('Enter', 'Enter', 13);
    await D.wait(`/ff9800|255, ?152, ?0(, ?1\\))?/i.test(d.list[0].style.color) && !/0\\.4/.test(d.list[0].style.color)`, 'opacity back to 100%');
    await cdp.key('Escape', 'Escape', 27);
    await sleep(200);
    await cdp.eval(`__t.click('${sel('drawing-bar-width')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-width')}') === 4`, 4000, 'the width menu');
    await cdp.eval(`__t.click('${sel('drawing-width', '[data-width="4"]')}')`);
    await D.wait(`d.list[0].style.width === 4`, 'the line width to change');
    await cdp.eval(`__t.click('${sel('drawing-bar-style')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-style-2')}') === 1`, 4000, 'the style menu');
    await cdp.eval(`__t.click('${sel('drawing-style-2')}')`);
    s = await D.wait(`d.list[0].style.lineStyle === 2`, 'the line style to change');
    const orange = await cdp.eval(`__t.colorPixels('chart-1', 255, 152, 0)`);
    if (orange < 20) throw new Error(`the restyled line is not painted (${orange} orange pixels)`);
    if (!s.selected) throw new Error('the selection was lost while restyling');

    // Lock: a drag does not move it.
    await cdp.eval(`__t.click('${sel('drawing-bar-lock')}')`);
    s = await D.wait(`d.list[0].locked`, 'the lock');
    const lockedPoints = js(s.list[0].points);
    on = D.middle(s.list[0]);
    await D.drag(on.x, on.y, on.x + 20, on.y + 60);
    s = await D.state();
    if (js(s.list[0].points) !== lockedPoints) throw new Error('a locked drawing moved');
    on = D.middle(s.list[0]);
    await D.click(on.x, on.y, 500);
    await D.wait(`d.selected`, 'the locked line to be selected again');
    await cdp.eval(`__t.click('${sel('drawing-bar-lock')}')`);
    s = await D.wait(`!d.list[0].locked`, 'the unlock');

    // Move the body, then one anchor.
    const before = s.list[0].points;
    on = D.middle(s.list[0]);
    await D.drag(on.x, on.y, on.x + 48, on.y + 60);
    s = await D.state();
    let now = s.list[0].points;
    if (!(now[0].price < before[0].price && now[1].price < before[1].price && now[0].time > before[0].time)) throw new Error(`the drag did not move the line: ${js(before)} -> ${js(now)}`);
    const end = s.list[0].px[1];
    await D.drag(Math.round(end.x), Math.round(end.y), Math.round(end.x) + 40, Math.round(end.y) - 70);
    s = await D.state();
    const moved = s.list[0].points;
    if (!(moved[1].price > now[1].price && moved[0].price === now[0].price && moved[0].time === now[0].time)) throw new Error(`the anchor drag changed the wrong point: ${js(now)} -> ${js(moved)}`);

    // Clone from the "more" menu, undo, delete, undo, redo.
    await cdp.eval(`__t.click('${sel('drawing-bar-more')}')`);
    const more = await cdp.waitFor(`__t.text('${sel('drawing-more-menu')}')`, 4000, 'the more menu');
    for (const label of ['Visual order', 'Visibility on intervals', 'Clone', 'Copy', 'Hide']) if (!more.includes(label)) throw new Error(`the more menu lacks "${label}": ${more.replace(/\s+/g, ' ')}`);
    await cdp.eval(`__t.click('${sel('drawing-clone')}')`);
    s = await D.wait(`d.count === 2`, 'the clone');
    if (s.selected !== s.list[1].id) throw new Error('the clone is not selected');
    await D.chord('z', 'KeyZ', 90, CTRL);
    await D.wait(`d.count === 1`, 'Ctrl+Z to undo the clone');
    on = D.middle((await D.state()).list[0]);
    await D.click(on.x, on.y, 500);
    await D.wait(`d.selected`, 'the line to be selected');
    await cdp.key('Delete', 'Delete', 46);
    await D.wait(`d.count === 0`, 'Delete to remove the line');
    await D.chord('z', 'KeyZ', 90, CTRL);
    await D.wait(`d.count === 1`, 'Ctrl+Z to bring the line back');
    await D.chord('z', 'KeyZ', 90, CTRL | SHIFT);
    await D.wait(`d.count === 0`, 'Ctrl+Shift+Z to remove it again');
    await D.chord('z', 'KeyZ', 90, CTRL);
    s = await D.wait(`d.count === 1`, 'the line back for the next steps');
    on = D.middle(s.list[0]);
    await D.click(on.x, on.y, 500);
    await D.wait(`d.selected`, 'the line to be selected');
    await cdp.eval(`__t.click('${sel('drawing-bar-remove')}')`);
    await D.wait(`d.count === 0`, 'the toolbar bin to remove the line');
    return `buttons: ${buttons}; restyled, locked, moved, reshaped, cloned, undone, deleted`;
  });

  await step('drawing settings dialog: Style, Text, Coordinates, Visibility; Cancel reverts, Ok persists across a reload', async () => {
    await D.clear();
    await D.place('lines', 'trendLine', [[0.3, 0.4], [0.52, 0.58]]);
    let s = await D.wait(`d.count === 1 && d.selected && !d.tool`, 'the line');
    const original = s.list[0];
    const dialog = sel('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the settings dialog');
    const tabs = await cdp.eval(`Array.from(document.querySelectorAll('${dialog} [role="tab"]')).map((b) => b.innerText.trim()).join(' / ')`);
    if (tabs !== 'Style / Text / Coordinates / Visibility') throw new Error(`tabs: ${tabs}`);
    const title = await cdp.eval(`__t.text('${sel('drawing-settings-title')}')`);
    if (title.trim() !== 'Trendline') throw new Error(`title: ${title}`);
    const size = await D.rect(dialog);
    if (Math.abs(size.w - 378) > 1) throw new Error(`the dialog is ${size.w}px wide, TradingView's is 378`);
    await shot('drawing-settings');

    // Style: middle point and "Extend right line".
    await cdp.eval(`__t.click('${sel('drawing-check-midPoint')}')`);
    await cdp.eval(`__t.click('${sel('drawing-extend')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-extend-menu')} ${sel('select-option')}') === 4`, 4000, 'the extend options');
    await cdp.eval(`document.querySelectorAll('${sel('drawing-extend-menu')} ${sel('select-option')}')[2].click()`);
    await D.wait(`d.list[0].style.midPoint === true && d.list[0].style.extendRight === true && d.list[0].style.extendLeft === false`, 'the style changes to show on the chart');
    // Text.
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-text')}')`);
    await D.setValue(sel('drawing-text-input'), 'Support');
    await cdp.eval(`__t.click('${sel('drawing-text-bold')}')`);
    await D.wait(`d.list[0].text === 'Support' && d.list[0].style.bold === true`, 'the text');
    // Coordinates: the price of the first point.
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-coords')}')`);
    const rows = await cdp.eval(`__t.count('${sel('drawing-settings-point')}')`);
    if (rows !== 2) throw new Error(`${rows} coordinate rows for a two-point line`);
    const target = Math.round(original.points[0].price) + 250;
    await D.setValue(`${sel('drawing-settings-point')} ${sel('drawing-point-price')}`, String(target));
    await D.wait(`Math.abs(d.list[0].points[0].price - ${target}) < 0.01`, 'the edited price');
    // Visibility: off on minute charts, so gone from this 15 minute chart.
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-visibility')}')`);
    await sleep(150);
    await shot('drawing-settings-visibility');
    const blueShown = await cdp.eval(`__t.colorPixels('chart-1', 41, 98, 255)`);
    await cdp.eval(`__t.click('${sel('drawing-visibility-minutes')}')`);
    await D.wait(`d.list[0].visible === false`, 'the line to be hidden on this interval');
    await sleep(200);
    // (Indicator lines may be blue too, so the count is compared, not expected to be zero.)
    const blueHidden = await cdp.eval(`__t.colorPixels('chart-1', 41, 98, 255)`);
    if (blueShown - blueHidden < 40) throw new Error(`a line that is not visible on this interval is still painted (${blueShown} -> ${blueHidden} blue pixels)`);
    // Cancel puts everything back.
    await cdp.eval(`__t.click('${sel('drawing-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    s = await D.state();
    const back = s.list[0];
    if (back.style.midPoint || back.style.extendRight || back.text || back.style.bold || !back.visible || Math.abs(back.points[0].price - original.points[0].price) > 1e-9) {
      throw new Error(`Cancel did not revert: ${js(back)}`);
    }

    // A double click opens the dialog too. Escape cancels like the button, also from the text
    // field, which takes the focus on the Text tab.
    const on = D.middle(back);
    await D.click(on.x, on.y, 120);
    await D.click(on.x, on.y, 300);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the dialog after a double click on the line');
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-text')}')`);
    await cdp.waitFor(`!!document.activeElement && document.activeElement.getAttribute('data-testid') === 'drawing-text-input'`, 3000, 'the text field to take the focus');
    await cdp.send('Input.insertText', { text: 'Draft' });
    await D.wait(`d.list[0].text === 'Draft'`, 'the typed text on the chart');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'Escape in the text field to close the dialog');
    if ((await D.state()).list[0].text) throw new Error('Escape did not revert the typed text');
    await sleep(700);
    // Ok keeps the changes.
    await D.click(on.x, on.y, 120);
    await D.click(on.x, on.y, 300);
    await cdp.waitFor(`__t.count('${dialog}') === 1`, 4000, 'the dialog after a second double click');
    await cdp.eval(`__t.click('${sel('drawing-check-midPoint')}')`);
    await cdp.eval(`__t.click('${sel('drawing-settings-tab-text')}')`);
    await D.setValue(sel('drawing-text-input'), 'Support');
    await cdp.eval(`__t.click('${sel('drawing-settings-ok')}')`);
    await cdp.waitFor(`__t.count('${dialog}') === 0`, 4000, 'the dialog to close');
    await D.wait(`d.list[0].style.midPoint === true && d.list[0].text === 'Support'`, 'the kept changes');
    await reload(`c.drawing && c.drawing.count === 1`, 'the drawing after the reload');
    s = await D.state();
    if (s.list[0].style.midPoint !== true || s.list[0].text !== 'Support' || s.list[0].tool !== 'trendLine') throw new Error(`after the reload: ${js(s.list[0])}`);
    return `tabs ${tabs}; Cancel reverted 5 changes, Escape in the text field reverted 1, Ok kept 2 across a reload`;
  });

  await step('drawings persist per symbol: across an interval change, a symbol change and a reload', async () => {
    let s = await D.state();
    if (s.count !== 1) throw new Error(`expected the line of the previous step, found ${s.count} drawings`);
    const line = s.list[0];
    await cdp.eval(`__t.click('${sel('interval-button', '[data-interval="1h"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.interval === '1h' && c.bars > 100 && c.drawing && c.drawing.count === 1 && c.drawing.list[0].px.length === 2; })()`, 30000, 'the 1h chart with the drawing');
    await sleep(500);
    s = await D.state();
    const onHour = s.list[0];
    if (js(onHour.points) !== js(line.points)) throw new Error(`the anchors changed with the interval: ${js(line.points)} -> ${js(onHour.points)}`);
    if (Math.abs(onHour.px[1].x - onHour.px[0].x) >= Math.abs(line.px[1].x - line.px[0].x)) throw new Error('the line is not narrower on the 1h chart');
    await shot('drawing-1h');
    // Another symbol has its own drawings.
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="ETHUSDT"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'ETHUSDT' && c.bars > 100 && c.drawing && c.drawing.symbol === 'ETHUSDT'; })()`, 30000, 'ETHUSDT');
    s = await D.state();
    if (s.count !== 0) throw new Error(`ETHUSDT shows ${s.count} drawings of BTCUSDT`);
    await D.place('lines', 'hLine', [[0.5, 0.4]]);
    await D.wait(`d.count === 1 && d.list[0].tool === 'hLine'`, 'a horizontal line on ETHUSDT');
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="BTCUSDT"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'BTCUSDT' && c.bars > 100 && c.drawing && c.drawing.symbol === 'BTCUSDT' && c.drawing.count === 1; })()`, 30000, 'BTCUSDT with its drawing');
    s = await D.state();
    if (s.list[0].tool !== 'trendLine' || js(s.list[0].points) !== js(line.points)) throw new Error(`BTCUSDT came back with ${js(s.list[0])}`);
    await reload(`c.interval === '1h' && c.drawing && c.drawing.count === 1`, 'the 1h chart after the reload');
    s = await D.state();
    if (js(s.list[0].points) !== js(line.points)) throw new Error('the anchors changed with the reload');
    const eth = await D.saved('ETHUSDT');
    if (!eth || eth.drawings.length !== 1 || eth.drawings[0].tool !== 'hLine') throw new Error(`ETHUSDT saved: ${js(eth)}`);
    await cdp.eval(`localStorage.removeItem('openview_drawings_v2_ETHUSDT')`);
    await cdp.eval(`__t.click('${sel('interval-button', '[data-interval="15m"]')}')`);
    await cdp.waitFor(`(() => { const c = __t.chart('chart-1'); return c && c.interval === '15m' && c.bars > 100 && c.drawing && c.drawing.count === 1 && c.drawing.list[0].px.length === 2; })()`, 30000, 'the 15m chart with the drawing');
    return 'same anchors on 15m and 1h, own list per symbol, kept across a reload';
  });

  await step('lock all, hide all, their dropdowns, and the remove menu', async () => {
    await D.place('shapes', 'rectangle', [[0.62, 0.3], [0.78, 0.5]]);
    let s = await D.wait(`d.count === 2 && !d.tool`, 'a rectangle next to the line');
    await cdp.key('Escape', 'Escape', 27);
    const purple = await cdp.eval(`__t.colorPixels('chart-1', 156, 39, 176)`);
    if (purple < 20) throw new Error(`the rectangle is not painted (${purple} purple pixels)`);
    // Lock all.
    await cdp.eval(`__t.click('${sel('toggle-lock')}')`);
    s = await D.wait(`d.lockAll === true`, 'lock all');
    const points = js(s.list.map((d) => d.points));
    const on = D.middle(s.list[0]);
    await D.drag(on.x, on.y, on.x + 30, on.y + 50);
    s = await D.state();
    if (js(s.list.map((d) => d.points)) !== points) throw new Error('a drawing moved while all drawings are locked');
    await cdp.eval(`__t.click('${sel('toggle-lock')}')`);
    await D.wait(`d.lockAll === false`, 'unlock all');
    // Hide all.
    await cdp.eval(`__t.click('${sel('toggle-hide')}')`);
    await D.wait(`d.hideAll === true`, 'hide all');
    await sleep(200);
    const hidden = await cdp.eval(`__t.colorPixels('chart-1', 156, 39, 176)`);
    if (hidden > 4) throw new Error(`hidden drawings are still painted (${hidden} purple pixels)`);
    s = await D.state();
    const at = D.middle(s.list[0]);
    await D.click(at.x, at.y, 500);
    if ((await D.state()).selected) throw new Error('a hidden drawing can be selected');
    await shot('drawings-hidden');
    await cdp.eval(`__t.click('${sel('toggle-hide')}')`);
    await D.wait(`d.hideAll === false`, 'show all');
    await sleep(200);
    if ((await cdp.eval(`__t.colorPixels('chart-1', 156, 39, 176)`)) < 20) throw new Error('the drawings did not come back');
    // The dropdowns hold TradingView's rows.
    const menus = [
      ['magnet', 'magnet-menu', ['Weak magnet', 'Strong magnet', 'Snap to indicators']],
      ['lock', 'lock-menu', ['Lock drawings', 'Lock indicators', 'Lock all']],
      ['hide', 'hide-menu', ['Hide drawings', 'Hide indicators', 'Hide positions and orders', 'Hide all']],
    ];
    for (const [group, menu, labels] of menus) {
      await cdp.eval(`__t.click('${sel('drawing-group-arrow', `[data-group="${group}"]`)}')`);
      const text = await cdp.waitFor(`__t.text('${sel(menu)}')`, 4000, `the ${group} dropdown`);
      for (const label of labels) if (!text.includes(label)) throw new Error(`the ${group} dropdown lacks "${label}": ${text.replace(/\s+/g, ' ')}`);
      await cdp.key('Escape', 'Escape', 27);
      await sleep(150);
    }
    // "Hide drawings" of the dropdown is the same switch.
    await cdp.eval(`__t.click('${sel('drawing-group-arrow', '[data-group="hide"]')}')`);
    await cdp.waitFor(`__t.count('${sel('hide-menu-drawings')}') === 1`, 4000, 'the hide dropdown');
    await cdp.eval(`__t.click('${sel('hide-menu-drawings')}')`);
    await D.wait(`d.hideAll === true`, 'hide drawings from the dropdown');
    await cdp.eval(`__t.click('${sel('toggle-hide')}')`);
    await D.wait(`d.hideAll === false`, 'show all');
    // Remove menu.
    await cdp.eval(`__t.click('${sel('remove-drawings')}')`);
    const text = await cdp.waitFor(`__t.text('${sel('remove-menu')}')`, 4000, 'the remove menu');
    if (!text.includes('Remove 2 drawings') || !/Remove \d+ indicators?/.test(text) || !/Remove 2 drawings & \d+ indicators?/.test(text)) throw new Error(`remove menu: ${text.replace(/\s+/g, ' ')}`);
    await cdp.eval(`__t.click('${sel('remove-menu-drawings')}')`);
    await D.wait(`d.count === 0`, 'the remove menu to clear the drawings');
    // The chart menu offers the same once there are drawings.
    await D.place('lines', 'hLine', [[0.5, 0.45]]);
    await D.wait(`d.count === 1 && !d.tool`, 'a horizontal line');
    await cdp.key('Escape', 'Escape', 27);
    const empty = await D.emptyAt(0.5, 0.75);
    await D.rightClick(empty.x, empty.y);
    const menuText = await cdp.waitFor(`__t.text('${sel('chart-menu')}')`, 4000, 'the chart menu');
    if (!menuText.includes('Remove 1 drawing') || !menuText.includes('Object tree')) throw new Error(`chart menu: ${menuText.replace(/\s+/g, ' ')}`);
    await cdp.eval(`__t.click('${sel('menu-remove-drawings')}')`);
    await D.wait(`d.count === 0`, 'the chart menu to clear the drawings');
    return 'locked drawings stay put, hidden ones are not painted or hit, dropdown rows as TradingView, remove menu counts and clears';
  });

  await step('magnet modes and stay in drawing mode', async () => {
    const ohlc = `(d) => { const bar = __openview.barsOf('chart-1').find((b) => b.timestamp === d.points[0].time); return !!bar && [bar.open, bar.high, bar.low, bar.close].some((v) => Math.abs(v - d.points[0].price) < 1e-9); }`;
    // Off: the price is the one under the pointer.
    await D.place('lines', 'hRay', [[0.45, 0.5]]);
    let s = await D.wait(`d.count === 1 && !d.tool`, 'a ray without the magnet');
    if (s.magnet !== 'off') throw new Error(`magnet is ${s.magnet} at the start`);
    if (await cdp.eval(`(${ohlc})(__t.chart('chart-1').drawing.list[0])`)) throw new Error('without the magnet the point sits exactly on an OHLC value');
    // Strong: always the nearest OHLC value of the bar.
    await cdp.eval(`__t.click('${sel('drawing-group-arrow', '[data-group="magnet"]')}')`);
    await cdp.waitFor(`__t.count('${sel('magnet-strong')}') === 1`, 4000, 'the magnet dropdown');
    await cdp.eval(`__t.click('${sel('magnet-strong')}')`);
    await D.wait(`d.magnet === 'strong'`, 'the strong magnet');
    await D.place('lines', 'hRay', [[0.5, 0.2]]);
    await D.wait(`d.count === 2 && !d.tool`, 'a ray with the strong magnet');
    if (!(await cdp.eval(`(${ohlc})(__t.chart('chart-1').drawing.list[1])`))) throw new Error('the strong magnet did not snap to an OHLC value');
    // Weak: only near the bar. Far from it the price stays; next to a snapped point it snaps.
    await cdp.eval(`__t.click('${sel('drawing-group-arrow', '[data-group="magnet"]')}')`);
    await cdp.waitFor(`__t.count('${sel('magnet-weak')}') === 1`, 4000, 'the magnet dropdown');
    await cdp.eval(`__t.click('${sel('magnet-weak')}')`);
    s = await D.wait(`d.magnet === 'weak'`, 'the weak magnet');
    const snapped = s.list[1].px[0];
    await D.pick('lines', 'hRay');
    await D.click(Math.round(snapped.x), Math.round(snapped.y) + 7);
    await D.wait(`d.count === 3 && !d.tool`, 'a ray with the weak magnet');
    if (!(await cdp.eval(`(${ohlc})(__t.chart('chart-1').drawing.list[2])`))) throw new Error('the weak magnet did not snap 7px from an OHLC value');
    await cdp.eval(`__t.click('${sel('toggle-magnet')}')`);
    await D.wait(`d.magnet === 'off'`, 'the magnet button to switch it off');
    // Stay in drawing mode.
    await cdp.eval(`__t.click('${sel('toggle-keep-drawing')}')`);
    await D.wait(`d.keep === true`, 'stay in drawing mode');
    await D.pick('lines', 'trendLine');
    for (const [fx, fy] of [[0.2, 0.6], [0.3, 0.7], [0.35, 0.6], [0.45, 0.72]]) {
      const p = await D.at(fx, fy);
      await D.click(p.x, p.y);
    }
    s = await D.wait(`d.count === 5`, 'two lines drawn one after the other');
    if (s.tool !== 'trendLine') throw new Error(`the tool is ${s.tool} after drawing with "stay in drawing mode" on`);
    await cdp.key('Escape', 'Escape', 27);
    await D.wait(`!d.tool`, 'Escape to leave the tool');
    await cdp.eval(`__t.click('${sel('toggle-keep-drawing')}')`);
    await D.wait(`d.keep === false`, 'stay in drawing mode off');
    await D.clear();
    return 'off: free price; strong and weak snap to OHLC; two lines in a row with the tool kept';
  });

  await step('Ctrl while editing: an anchor dragged with Ctrl snaps to OHLC (no clone); Ctrl+drag on the body clones', async () => {
    await D.clear();
    const ohlcAt = `(p) => { const bar = __openview.barsOf('chart-1').find((b) => b.timestamp === p.time); return !!bar && [bar.open, bar.high, bar.low, bar.close].some((v) => Math.abs(v - p.price) < 1e-9); }`;
    let s = await D.state();
    if (s.magnet !== 'off') throw new Error(`magnet is ${s.magnet}, expected off`);
    await D.place('lines', 'trendLine', [[0.3, 0.45], [0.55, 0.4]]);
    s = await D.wait(`d.count === 1 && !d.tool`, 'a trend line');
    const end = s.list[0].px[1];
    // Plain drag of the end point: no snap expected (magnet off), then the same with Ctrl held.
    await D.drag(Math.round(end.x), Math.round(end.y), Math.round(end.x) + 30, Math.round(end.y) - 23, 8, CTRL);
    s = await D.state();
    if (s.count !== 1) throw new Error(`Ctrl + drag on an anchor made ${s.count} drawings (it must not clone)`);
    if (!(await cdp.eval(`(${ohlcAt})(${JSON.stringify(s.list[0].points[1])})`))) throw new Error(`Ctrl + anchor drag did not snap to an OHLC value: ${js(s.list[0].points[1])}`);
    // Ctrl + drag on the body clones.
    const on = D.middle(s.list[0]);
    await D.drag(on.x, on.y, on.x + 40, on.y + 50, 8, CTRL);
    s = await D.wait(`d.count === 2`, 'Ctrl + body drag to clone');
    await D.clear();
    return 'anchor snapped with Ctrl, body cloned with Ctrl';
  });

  await step('magnet crosshair: with a drawing tool, holding Ctrl moves the crosshair to the OHLC value the point will take; releasing it lets go', async () => {
    await D.clear();
    const onOhlc = `(() => { const c = __t.chart('chart-1').crosshair; if (!c || c.price === null || c.index === null) return null; const bar = __openview.barsOf('chart-1')[c.index]; const hit = !!bar && [bar.open, bar.high, bar.low, bar.close].some((v) => Math.abs(v - c.price) < 1e-9); return { price: c.price, index: c.index, hit }; })()`;
    await D.pick('lines', 'trendLine');
    const p = await D.at(0.42, 0.3);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x - 4, y: p.y - 4 });
    await sleep(60);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await sleep(200);
    const free = await cdp.eval(onOhlc);
    if (!free || free.hit) throw new Error(`without the magnet the crosshair should sit at the pointer, got ${js(free)}`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: CTRL });
    await sleep(250);
    const held = await cdp.eval(onOhlc);
    if (!held || !held.hit) throw new Error(`Ctrl held: the crosshair is not on an OHLC value of its bar: ${js(held)}`);
    await shot('magnet-crosshair-ctrl');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 });
    await sleep(250);
    const released = await cdp.eval(onOhlc);
    if (!released || released.hit) throw new Error(`Ctrl released: the crosshair stayed on the OHLC value: ${js(released)}`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await D.wait('!d.tool', 'the tool to be dropped');
    return `pointer ${free.price.toFixed(2)}, Ctrl ${held.price} (bar ${held.index}'s OHLC), released ${released.price.toFixed(2)}`;
  });

  await step('drawing keys: Alt+H draws at the crosshair, the arrows move the selection by a tick or a bar, Ctrl+X and Ctrl+V, a wheel click removes', async () => {
    await D.clear();
    await cdp.key('Escape', 'Escape', 27);
    const bar = await cdp.eval(`(() => { const b = __openview.barsOf('chart-1'); return b[b.length - 1].timestamp - b[b.length - 2].timestamp; })()`);
    const p = await D.at(0.42, 0.37);
    await D.move(p.x, p.y);
    const scroll0 = (await D.view()).scroll;
    // Alt + H is TradingView's "drawRightThere": the line appears under the crosshair, no click.
    await D.chord('h', 'KeyH', 72, ALT);
    let s = await D.wait(`d.count === 1 && !d.tool && d.list[0].tool === 'hLine' && d.selected === d.list[0].id`, 'Alt + H to draw a horizontal line at the crosshair');
    const yOf = (d) => (d.px[0] || d.handles[0]).y;
    if (Math.abs(yOf(s.list[0]) - p.y) > 1.5) throw new Error(`the line is at y ${yOf(s.list[0])}, the crosshair at ${p.y}`);
    const tick = s.tick;
    const price0 = s.list[0].points[0].price;
    if (!(tick > 0)) throw new Error(`no price step in the state: ${tick}`);
    // Arrow keys move the selected drawing: one price step up or down, one bar left or right.
    await D.chord('ArrowUp', 'ArrowUp', 38, 0);
    await D.wait(`Math.abs(d.list[0].points[0].price - ${price0 + tick}) < ${tick * 0.05}`, 'ArrowUp to lift the line by one tick');
    await D.chord('ArrowDown', 'ArrowDown', 40, 0);
    await D.chord('ArrowDown', 'ArrowDown', 40, 0);
    await D.wait(`Math.abs(d.list[0].points[0].price - ${price0 - tick}) < ${tick * 0.05}`, 'two ArrowDown to put it one tick under where it was');
    await D.place('lines', 'trendLine', [[0.3, 0.55], [0.45, 0.47]]);
    s = await D.wait(`d.count === 2 && !d.tool && d.selected === d.list[1].id`, 'a trend line, selected');
    const t0 = s.list[1].points.map((q) => q.time);
    await D.chord('ArrowRight', 'ArrowRight', 39, 0);
    await D.wait(`d.list[1].points[0].time === ${t0[0] + bar} && d.list[1].points[1].time === ${t0[1] + bar}`, 'ArrowRight to move the line one bar');
    await D.chord('ArrowLeft', 'ArrowLeft', 37, 0);
    await D.wait(`d.list[1].points[0].time === ${t0[0]} && d.list[1].points[1].time === ${t0[1]}`, 'ArrowLeft to move it back');
    const scroll1 = (await D.view()).scroll;
    if (Math.abs(scroll1 - scroll0) > 0.01) throw new Error(`the arrows scrolled the chart (${scroll0} → ${scroll1}) while a drawing was selected`);
    // Cut, paste (the pasted drawing is the selection), undo.
    await D.chord('x', 'KeyX', 88, CTRL);
    await D.wait(`d.count === 1 && d.list[0].tool === 'hLine' && d.selection.length === 0`, 'Ctrl + X to cut the trend line');
    await D.chord('v', 'KeyV', 86, CTRL);
    await D.wait(`d.count === 2 && d.list[1].tool === 'trendLine' && d.selection.length === 1 && d.selection[0] === d.list[1].id`, 'Ctrl + V to paste it, selected');
    await D.chord('z', 'KeyZ', 90, CTRL);
    s = await D.wait(`d.count === 1 && d.list[0].tool === 'hLine'`, 'Ctrl + Z to undo the paste');
    // A click with the wheel removes the drawing under it.
    const at = { x: p.x + 70, y: Math.round(yOf(s.list[0])) };
    await D.move(at.x, at.y);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'middle', buttons: 4, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'middle', buttons: 0, clickCount: 1 });
    await D.wait(`d.count === 0`, 'a click with the wheel to remove the line');
    return `Alt+H at the crosshair; tick ${tick}, bar ${bar / 60000} min; cut, paste, undo; wheel click removed`;
  });

  await step('drawing modifiers: Shift (45° line, square, circle, straight move; a Fib is left free), Ctrl + click and Ctrl + drag box select several, the group moves, clones and deletes together', async () => {
    await D.clear();
    await cdp.key('Escape', 'Escape', 27);
    // Shift on a trend line: the nearest of horizontal, vertical and the 45° diagonals.
    await D.pick('lines', 'trendLine');
    const a = await D.at(0.2, 0.6);
    await D.click(a.x, a.y);
    await D.clickMod(a.x + 150, a.y - 110, SHIFT);
    let s = await D.wait(`d.count === 1 && !d.tool`, 'a trend line drawn with Shift');
    let l = s.list[0];
    if (Math.abs(Math.abs(l.px[1].x - l.px[0].x) - Math.abs(l.px[1].y - l.px[0].y)) > 1) throw new Error(`Shift: the trend line is not on a 45° diagonal: ${js(l.px)}`);
    // TradingView constrains lines, channels and shapes only: a Fib retracement stays where the pointer is.
    await D.pick('fib', 'fibRetracement');
    const f = await D.at(0.45, 0.3);
    await D.click(f.x, f.y);
    await D.clickMod(f.x + 150, f.y + 21, SHIFT);
    s = await D.wait(`d.count === 2 && !d.tool`, 'a Fib drawn with Shift');
    l = s.list[1];
    if (Math.abs(l.px[1].y - (f.y + 21)) > 1.5) throw new Error(`Shift constrained the Fib retracement: ${js(l.px)}, the click was at y ${f.y + 21}`);
    // Rectangle + Shift = square.
    await D.pick('shapes', 'rectangle');
    const r = await D.at(0.62, 0.25);
    await D.click(r.x, r.y);
    await D.clickMod(r.x + 150, r.y + 50, SHIFT);
    s = await D.wait(`d.count === 3 && !d.tool`, 'a rectangle drawn with Shift');
    let c0 = D.handle(s.list[2], 0);
    let c2 = D.handle(s.list[2], 2);
    if (Math.abs(Math.abs(c2.x - c0.x) - Math.abs(c2.y - c0.y)) > 1 || Math.abs(c2.x - c0.x) < 140) throw new Error(`Shift: the rectangle is not a square of the longer side: ${js([c0, c2])}`);
    // Ellipse + Shift = circle.
    await D.pick('shapes', 'ellipse');
    const e = await D.at(0.22, 0.8);
    await D.click(e.x, e.y);
    await D.clickMod(e.x + 90, e.y, SHIFT);
    s = await D.wait(`d.count === 4 && !d.tool`, 'an ellipse drawn with Shift');
    const [e0, e1, e2] = [0, 1, 2].map((i) => D.handle(s.list[3], i));
    const major = Math.hypot(e1.x - e0.x, e1.y - e0.y) / 2;
    const minor = Math.hypot(e2.x - (e0.x + e1.x) / 2, e2.y - (e0.y + e1.y) / 2);
    if (Math.abs(major - minor) > 1.5) throw new Error(`Shift: the ellipse is not a circle (radii ${major} and ${minor})`);
    // Drag + Shift on a selected drawing moves it along one axis (it used to start the measure tool).
    const edge = (d) => ({ x: Math.round(D.handle(d, 0).x + (D.handle(d, 2).x - D.handle(d, 0).x) / 4), y: Math.round(D.handle(d, 0).y) });
    let grab = edge(s.list[2]);
    await D.click(grab.x, grab.y);
    s = await D.wait(`d.selected === d.list[2].id && d.selection.length === 1`, 'the rectangle selected by a click on its edge');
    const before = s.list[2].points;
    await sleep(450);
    await D.drag(grab.x, grab.y, grab.x + 60, grab.y + 25, 8, SHIFT);
    s = await D.state();
    if (s.measuring || s.tool) throw new Error('Shift + drag on a selected drawing started the measure tool');
    const moved = s.list[2].points;
    if (moved[0].price !== before[0].price || moved[1].price !== before[1].price || moved[0].time === before[0].time) throw new Error(`Shift + drag must move along one axis: ${js(before)} → ${js(moved)}`);
    // Ctrl + click adds a drawing to the selection and takes it out again.
    const line = s.list[0];
    const lm = D.middle(line);
    await D.click(lm.x, lm.y);
    await D.wait(`d.selection.length === 1 && d.selection[0] === '${line.id}'`, 'the trend line selected');
    grab = edge(s.list[2]);
    await D.clickMod(grab.x, grab.y, CTRL);
    await D.wait(`d.selection.length === 2 && d.selection.includes('${line.id}') && d.selection.includes('${s.list[2].id}')`, 'Ctrl + click to add the rectangle to the selection');
    await D.clickMod(lm.x, lm.y, CTRL);
    await D.wait(`d.selection.length === 1 && d.selection[0] === '${s.list[2].id}'`, 'Ctrl + click on a selected drawing to take it out');
    // Ctrl + drag on the empty chart boxes the drawings; the chart does not scroll.
    const scroll0 = (await D.view()).scroll;
    const b0 = await D.at(0.03, 0.97);
    const b1 = await D.at(0.97, 0.1);
    await D.drag(b0.x, b0.y, b1.x, b1.y, 8, CTRL);
    s = await D.wait(`d.selection.length === 4 && d.count === 4 && !d.band`, 'Ctrl + drag on the chart to select the four drawings');
    if (Math.abs((await D.view()).scroll - scroll0) > 0.01) throw new Error('the Ctrl + drag selection scrolled the chart');
    // A drag on one of them moves the group.
    const spacing = (await D.view()).spacing;
    const bars = Math.round(48 / spacing);
    const bar = await cdp.eval(`(() => { const b = __openview.barsOf('chart-1'); return b[b.length - 1].timestamp - b[b.length - 2].timestamp; })()`);
    const times = s.list.map((d) => d.points[0].time);
    const prices = s.list.map((d) => d.points[0].price);
    await sleep(450);
    await D.drag(lm.x, lm.y, lm.x + 48, lm.y + 30, 8);
    s = await D.state();
    s.list.forEach((d, i) => {
      if (d.points[0].time !== times[i] + bars * bar || !(d.points[0].price < prices[i])) throw new Error(`${d.tool} did not move with the group: ${times[i]} → ${d.points[0].time} (want +${bars} bars), ${prices[i]} → ${d.points[0].price}`);
    });
    if (s.selection.length !== 4) throw new Error(`the selection after the group move: ${js(s.selection)}`);
    // Ctrl + drag on the body clones the whole selection; the copies are selected.
    const ids = s.list.map((d) => d.id);
    const lm2 = D.middle(s.list[0]);
    await D.drag(lm2.x, lm2.y, lm2.x + 30, lm2.y + 45, 8, CTRL);
    s = await D.wait(`d.count === 8 && d.selection.length === 4`, 'Ctrl + drag to clone the four drawings');
    if (s.selection.some((id) => ids.includes(id))) throw new Error('the originals stayed selected after the clone');
    // Del removes the selection in one undo step.
    await cdp.key('Delete', 'Delete', 46);
    await D.wait(`d.count === 4 && d.selection.length === 0`, 'Del to remove the four copies');
    await D.chord('z', 'KeyZ', 90, CTRL);
    s = await D.wait(`d.count === 8`, 'one Ctrl + Z to bring the four back');
    // A plain click on one of several selected drawings leaves it selected alone; Esc clears the selection.
    const m0 = D.middle(s.list[0]);
    grab = edge(s.list[2]);
    await D.click(m0.x, m0.y);
    await D.clickMod(grab.x, grab.y, CTRL);
    await D.wait(`d.selection.length === 2`, 'two drawings selected');
    await sleep(450);
    await D.click(m0.x, m0.y);
    await D.wait(`d.selection.length === 1 && d.selection[0] === '${s.list[0].id}'`, 'a plain click to keep one of the two');
    await cdp.key('Escape', 'Escape', 27);
    await D.wait(`d.selection.length === 0 && !d.selected`, 'Escape to clear the selection');
    await shot('drawing-modifiers');
    await D.clear();
    return '45° line, free Fib, square, circle, straight move; Ctrl+click, box select, group move, clone of 4, Del, undo';
  });
}
