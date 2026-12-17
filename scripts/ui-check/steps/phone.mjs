import { js, sel, sleep } from '../config.mjs';

/** The phone: legend taps, touch drawing, the watchlist sheet and its drags. */
export async function phoneSteps(ctx) {
  const { step, cdp, D, shot, W, reload, vp } = ctx;
  await step("phone legend title: the first tap selects the series and shows its buttons (44px, TradingView's touch mode), a second tap opens the symbol search, the More button opens the series menu", async () => {
    const centre = async (selector) => { const r = await D.rect(selector); return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) }; };
    const selected = () => cdp.eval(`document.querySelector('${sel('legend-item')}').getAttribute('data-selected') === 'true'`);
    await cdp.key('Escape', 'Escape', 27);
    if (await selected()) throw new Error('the series is selected before the first tap');
    let c = await centre(sel('legend-title-symbol'));
    await D.tap(c.x, c.y);
    await cdp.waitFor(`document.querySelector('${sel('legend-item')}').getAttribute('data-selected') === 'true'`, 3000, 'the first tap to select the series');
    if (await cdp.eval(`document.querySelectorAll('[role="dialog"]').length`)) throw new Error('the first tap opened a dialog');
    const boxes = { titles: await D.rect(sel('legend-symbol')), flag: await D.rect(sel('legend-flag')), more: await D.rect(sel('legend-main-more')) };
    if (boxes.titles.h !== 26 || boxes.flag.w !== 44 || boxes.more.w !== 44 || boxes.more.right > vp.width) throw new Error(`the selected title on the phone: ${js(boxes)}`);
    await shot('phone-legend-selected');
    await D.tap(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 1`, 3000, 'the symbol search after the second tap');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the symbol search to close');
    // Escape took the selection too: select again, then the More button.
    if (!(await selected())) {
      c = await centre(sel('legend-title-symbol'));
      await D.tap(c.x, c.y);
      await cdp.waitFor(`document.querySelector('${sel('legend-item')}').getAttribute('data-selected') === 'true'`, 3000, 'the tap to select the series again');
    }
    c = await centre(sel('legend-main-more'));
    await D.tap(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('series-menu')}') === 1`, 3000, 'the series menu after a tap on More');
    const rows = await cdp.eval(`Array.from(document.querySelectorAll('${sel('series-menu')} > button')).map((b) => b.innerText.replace(/\\s*\\n\\s*/g, ' | ').trim())`);
    const menuBox = await D.rect(sel('series-menu'));
    // TradingView's rows less "Table view", which it leaves out on a touch device.
    if (rows.length !== 14 || !/^Add alert on BTCUSDT at [\d,.]+…/.test(rows[0]) || rows.includes('Table view') || rows[rows.length - 1] !== 'Settings…') throw new Error(`series menu rows on the phone: ${js(rows)}`);
    if (menuBox.x < 0 || menuBox.right > vp.width) throw new Error(`the series menu spans ${menuBox.x}..${menuBox.right} on a ${vp.width}px screen`);
    await shot('phone-series-menu');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('series-menu')}') === 0`, 3000, 'the series menu to close');
    await cdp.key('Escape', 'Escape', 27);
    return `selected by a tap: titles ${Math.round(boxes.titles.w)}x${boxes.titles.h}, flag ${boxes.flag.w}px, More ${boxes.more.w}px; second tap: symbol search; More: ${rows.length} rows`;
  });

  await step('touch: a tool from the flyout, one drag draws a trend line, a tap selects it, a drag moves it, the toolbar removes it', async () => {
    const s0 = await D.state();
    if (!s0 || !s0.pane) throw new Error('no drawing state on the phone');
    if (s0.count !== 0) throw new Error(`${s0.count} drawings before the first one`);
    // On a touch screen a tap on a group button opens its flyout.
    await cdp.eval(`__t.click('${sel('drawing-tool', '[data-tool="trendLine"]')}')`);
    const row = sel('drawing-flyout-item', '[data-tool="trendLine"]');
    await cdp.waitFor(`__t.count('${row}') === 1`, 4000, 'the lines flyout after a tap on the group button');
    const fly = await D.rect(sel('drawing-flyout'));
    if (fly.right > vp.width + 1) throw new Error(`the flyout reaches x=${fly.right} on a ${vp.width}px screen`);
    await shot('drawing-flyout');
    await cdp.eval(`__t.click('${row}')`);
    await D.wait(`d.tool === 'trendLine'`, 'the trend line tool');
    const a = await D.at(0.25, 0.4);
    const b = await D.at(0.7, 0.55);
    await D.touchDrag(a.x, a.y, b.x, b.y);
    let s = await D.wait(`d.count === 1 && !d.tool`, 'the line drawn with one drag');
    const line = s.list[0];
    if (line.points.length !== 2 || Math.abs(line.px[0].y - a.y) > 2 || Math.abs(line.px[1].y - b.y) > 2) {
      throw new Error(`the line is not where the finger went: ${js(line.px)} for ${js([a, b])}`);
    }
    // The new line is selected: the floating toolbar fits the screen.
    const bar = sel('drawing-toolbar-floating');
    await cdp.waitFor(`__t.count('${bar}') === 1`, 4000, 'the floating toolbar');
    const box = await D.rect(bar);
    if (box.x < 0 || box.right > vp.width) throw new Error(`the floating toolbar spans ${box.x}..${box.right} on a ${vp.width}px screen`);
    // It opens under the legend's lines, not on the symbol line.
    const legendLine = await D.rect(sel('legend-symbol'));
    if (legendLine && legendLine.h > 0 && box.y < legendLine.bottom) throw new Error(`the floating toolbar (top ${Math.round(box.y)}) covers the legend's symbol line (bottom ${Math.round(legendLine.bottom)})`);
    await shot('drawing-touch');
    // Tap away, tap the line, drag it. (The toolbar now opens under the legend: the empty spot is taken below it.)
    const away = await D.at(0.85, 0.22);
    if (away.y > box.y - 12 && away.y < box.bottom + 12) away.y = Math.round(box.bottom + 24);
    await D.tap(away.x, away.y);
    await D.wait(`!d.selected`, 'a tap on empty space to deselect');
    const on = D.middle(line);
    await D.tap(on.x, on.y);
    await D.wait(`d.selected`, 'a tap on the line to select it');
    await sleep(300);
    await D.touchDrag(on.x, on.y, on.x + 10, on.y + 60);
    s = await D.state();
    if (!(s.list[0].points[0].price < line.points[0].price && s.list[0].points[1].price < line.points[1].price)) {
      throw new Error(`a touch drag did not move the line: ${js(line.points)} -> ${js(s.list[0].points)}`);
    }
    // Settings from the toolbar: the dialog is a full-screen sheet on the phone.
    await cdp.eval(`__t.click('${sel('drawing-bar-settings')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-settings')}') === 1`, 4000, 'the settings dialog');
    const sheet = await D.rect(sel('drawing-settings'));
    if (sheet.w > vp.width) throw new Error(`the settings dialog is ${sheet.w}px wide on a ${vp.width}px screen`);
    await shot('drawing-settings');
    await cdp.eval(`__t.click('${sel('drawing-settings-cancel')}')`);
    await cdp.waitFor(`__t.count('${sel('drawing-settings')}') === 0`, 4000, 'the dialog to close');
    await cdp.eval(`__t.click('${sel('drawing-bar-remove')}')`);
    await D.wait(`d.count === 0`, 'the toolbar bin to remove the line');
    return `drawn by touch at ${js(line.px)}, toolbar ${Math.round(box.w)}px wide at x=${Math.round(box.x)}, moved, removed`;
  });

  await step('phone: the watchlist sheet, its list menu and the add-symbol dialog fit the screen; the search tabs scroll', async () => {
    await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 16`, 20000, 'the watchlist sheet');
    const row = await D.rect(sel('wl-row'));
    // Touch rows: a 44px slot between TradingView's shared 1px lines (the box is 45px, the next row starts 44px lower).
    const pitch = await cdp.eval(`(() => { const rows = document.querySelector('${sel('wl-section')}').querySelectorAll('${sel('wl-row')}'); return rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : null; })()`);
    if (pitch !== 44 || Math.round(row.h) !== 45 || row.x < 0 || row.right > vp.width) throw new Error(`watchlist row: ${js(row)}, ${pitch}px apart`);
    const cols = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-sort')}')).map((b) => ({ t: b.innerText.trim(), right: Math.round(b.getBoundingClientRect().right) }))`);
    if (cols.map((c) => c.t).join() !== 'Symbol,Last,Chg,Chg%' || cols.some((c) => c.right > vp.width)) throw new Error(`columns: ${js(cols)}`);
    const cells = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-row')} [data-col]')).filter((c) => c.offsetParent !== null).map((c) => Math.round(c.getBoundingClientRect().right))`);
    if (cells.some((r) => r > vp.width)) throw new Error('a watchlist value runs off the screen');
    await W.menu();
    const menu = await D.rect(sel('watchlist-menu'));
    if (menu.x < 0 || menu.right > vp.width || menu.bottom > vp.height) throw new Error(`the list menu spans ${js(menu)}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('watchlist-menu')}') === 0`, 2000, 'the list menu to close');
    await cdp.eval(`__t.click('${sel('watchlist-add')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="watchlist"]')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'the add-symbol dialog');
    const box = await D.rect(sel('symbol-search'));
    if (Math.round(box.w) !== vp.width || Math.round(box.h) !== vp.height) throw new Error(`the dialog is ${box.w}x${box.h} on a ${vp.width}x${vp.height} screen`);
    const tabs = await cdp.eval(`(() => { const t = document.querySelector('${sel('search-tabs')}'); return { scroll: t.scrollWidth, client: t.clientWidth, page: document.documentElement.scrollWidth }; })()`);
    if (tabs.page > vp.width || tabs.scroll <= tabs.client) throw new Error(`search tabs: ${js(tabs)}`);
    await cdp.eval(`__t.click('${sel('search-tab', '[data-tab="stocks"]')}')`);
    await sleep(250);
    const stocks = await cdp.eval(`Array.from(document.querySelectorAll('${sel('search-row')}')).map((r) => ({ c: r.getAttribute('data-category'), right: Math.round(r.getBoundingClientRect().right) }))`);
    if (stocks.length < 4 || stocks.some((s) => s.c !== 'stocks' || s.right > vp.width)) throw new Error(`Stocks rows: ${js(stocks.slice(0, 4))}`);
    await shot('symbol-search-stocks');
    // The dialog keeps its tab for the next time (as TradingView's, which stores the selected symbol type): back to All.
    await cdp.eval(`__t.click('${sel('search-tab-reset')}')`);
    await cdp.waitFor(`__t.count('${sel('search-tab', '[data-tab="all"]')}') === 1`, 2000, 'the tabs after the filter is reset');
    await cdp.eval(`__t.click('${sel('symbol-search')} ${sel('modal-close')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
    await cdp.eval(`__t.click('${sel('sidebar-close')}')`);
    await cdp.waitFor(`__t.count('${sel('right-panel')}') === 0`, 3000, 'the sheet to close');
    return `rows ${Math.round(row.h)}px; list menu ${Math.round(menu.w)}px wide inside the screen; search ${Math.round(box.w)}x${Math.round(box.h)}, tabs scroll ${tabs.scroll}px in ${tabs.client}px; ${stocks.length} stocks`;
  });

  await step('phone watchlist: a finger resting on a collapsed section drags it with its symbols, a swipe does not; kept across a reload', async () => {
    await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 16`, 20000, 'the watchlist sheet');
    const head = (id) => `${sel('wl-section', `[data-section="${id}"]`)} .tv-wl-sec`;
    const stored = async () => (await W.stored()).lists.find((l) => l.id === 'default').sections.map((x) => ({ id: x.id, title: x.title, symbols: x.symbols, collapsed: !!x.collapsed }));
    const order = (list) => list.map((x) => x.id).join();
    const before = await stored();
    if (order(before) !== 'binance,hyperliquid,stocks') throw new Error(`unexpected default list: ${order(before)}`);
    const toggle = async (id, collapsed) => {
      await cdp.eval(`__t.click('${sel('wl-section', `[data-section="${id}"]`)} ${sel('wl-section-toggle')}')`);
      await cdp.waitFor(`document.querySelector('${head(id)}').getAttribute('data-collapsed') === '${collapsed}'`, 3000, `section ${id} ${collapsed ? 'collapsed' : 'open'}`);
    };
    const points = async (fraction) => {
      await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
      await sleep(200);
      const a = await D.rect(head('hyperliquid'));
      const b = await D.rect(head('binance'));
      return { from: { x: Math.round(a.x + a.w / 2), y: Math.round(a.y + a.h / 2) }, to: { x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h * fraction) } };
    };
    /** A touch from one point to the other; `rest` ms pass before the finger moves. Returns what shows before it lifts. */
    const touch = async (from, to, rest) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
      if (rest) await sleep(rest);
      for (let i = 1; i <= 6; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(from.x + ((to.x - from.x) * i) / 6), y: Math.round(from.y + ((to.y - from.y) * i) / 6), id: 1 }] });
        if (rest) await sleep(30);
      }
      await sleep(100);
      const seen = await cdp.eval(`(() => { const l = document.querySelector('${sel('wl-drop-line')}'); const p = document.querySelector('${sel('wl-drag-preview')}'); return { target: l ? l.getAttribute('data-target') : null, type: l ? l.getAttribute('data-type') : null, preview: p ? p.textContent : null }; })()`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(350);
      return seen;
    };
    await toggle('binance', true);
    await toggle('hyperliquid', true);
    // A swipe (the finger moves at once) is not a drag: TradingView's touch backend waits 100 ms.
    let p = await points(0.25);
    let seen = await touch(p.from, p.to, 0);
    if (seen.preview !== null || seen.target !== null) throw new Error(`a swipe started a drag: ${js(seen)}`);
    if (order(await stored()) !== order(before)) throw new Error('a swipe moved a section');
    // The finger rests, then moves: Perps goes above Crypto, complete.
    p = await points(0.25);
    seen = await touch(p.from, p.to, 180);
    if (seen.target !== '###binance' || seen.type !== 'before' || seen.preview !== before[1].title) throw new Error(`the held drag above Crypto: ${js(seen)}`);
    let now = await stored();
    if (order(now) !== 'hyperliquid,binance,stocks' || now.some((x) => x.symbols.join() !== before.find((b) => b.id === x.id).symbols.join())) throw new Error(`after the touch drag: ${js(now.map((x) => [x.id, x.symbols.length]))}`);
    await reload();
    await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
    await cdp.waitFor(`__t.count('${head('stocks')}') === 1`, 20000, 'the watchlist sheet after the reload');
    now = await stored();
    const shown = (await W.state()).sections.map((x) => x.id).join();
    if (order(now) !== 'hyperliquid,binance,stocks' || shown !== 'hyperliquid,binance,stocks') throw new Error(`after the reload: saved ${order(now)}, shown ${shown}`);
    // Back under Crypto, and both open again.
    p = await points(0.75);
    seen = await touch(p.from, p.to, 180);
    if (seen.target !== '###binance' || seen.type !== 'after') throw new Error(`the held drag under Crypto: ${js(seen)}`);
    await toggle('binance', false);
    await toggle('hyperliquid', false);
    now = await stored();
    if (js(now) !== js(before)) throw new Error(`the list is not back as it was: ${js(now.map((x) => [x.id, x.symbols.length, x.collapsed]))}`);
    await cdp.eval(`__t.click('${sel('sidebar-close')}')`);
    await cdp.waitFor(`__t.count('${sel('right-panel')}') === 0`, 3000, 'the sheet to close');
    return `swipe ignored; Perps (${before[1].symbols.length} symbols, collapsed) dragged above Crypto by a resting finger, kept across a reload, dragged back`;
  });
}
