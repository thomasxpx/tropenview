import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { js, OUT, sel, sleep } from '../config.mjs';

/** The watchlist: lists, sections, drag, columns, rows, flags, widths, import and export. */
export async function watchlistSteps(ctx) {
  const { step, cdp, W, squash, D, SHIFT, shot, reload, vp } = ctx;
  await step('watchlist row switches the chart symbol', async () => {
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="ETHUSDT"]')}')`);
    const c = await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'ETHUSDT' && c.bars > 100 ? c : null; })()`,
      30000,
      'ETHUSDT bars'
    );
    await cdp.eval(`__t.click('${sel('wl-row', '[data-symbol="BTCUSDT"]')}')`);
    await cdp.waitFor(
      `(() => { const c = __t.chart('chart-1'); return c && c.symbol === 'BTCUSDT' && c.bars > 100; })()`,
      30000,
      'BTCUSDT bars'
    );
    return `ETHUSDT ${c.bars} bars, then back to BTCUSDT`;
  });
  // --- Phase D: watchlist ---------------------------------------------------------
  await step('watchlist panel: TradingView header, columns, 30px rows, section headers, the active row marked', async () => {
    const m = await cdp.eval(`(() => {
          const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
          const name = document.querySelector('${sel('watchlist-name')}');
          const head = document.querySelector('${sel('wl-section-head')}');
          const first = document.querySelector('${sel('wl-row')}');
          return {
            name: { ...rect(name), text: name.innerText.trim() },
            cols: Array.from(document.querySelectorAll('${sel('wl-sort')}')).map((b) => b.innerText.trim()),
            row: rect(first),
            rowBox: getComputedStyle(first).boxSizing + ' ' + getComputedStyle(first).height + ' ' + getComputedStyle(first).borderTopWidth + ' ' + getComputedStyle(first).borderBottomWidth,
            pitch: (() => { const rows = document.querySelector('${sel('wl-section')}').querySelectorAll('${sel('wl-row')}'); return rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : null; })(),
            cols2: rect(document.querySelector('${sel('wl-columns')}')),
            sec: rect(head.parentElement),
            head: rect(head),
            title: getComputedStyle(head.querySelector('${sel('wl-section-title')}')).textTransform,
            titles: Array.from(document.querySelectorAll('${sel('wl-section-title')}')).map((t) => t.textContent),
            active: Array.from(document.querySelectorAll('${sel('wl-row', '[data-active="true"]')}')).map((r) => r.getAttribute('data-symbol')),
            add: rect(document.querySelector('${sel('watchlist-add')}')),
            panel: rect(document.querySelector('${sel('right-panel')}')),
            list: rect(document.querySelector('${sel('watchlist')}')),
            details: rect(document.querySelector('${sel('symbol-details')}')),
          };
        })()`);
    if (!(await cdp.eval(`matchMedia('(hover: hover)').matches`))) throw new Error('the desktop viewport reports no hovering pointer: hover styles are off');
    if (m.name.text !== 'Watchlist' || m.name.h !== 34) throw new Error(`list button: ${js(m.name)}`);
    if (m.cols.join() !== 'Symbol,Last,Chg,Chg%') throw new Error(`column header: ${m.cols.join()}`);
    // ref/tv/styles/30b: a row is 31px (29px between two 1px lines) in a 30px slot, a section header 37px in a 36px slot.
    if (m.row.h !== 31 || m.pitch !== 30 || m.rowBox !== 'content-box 29px 1px 1px') throw new Error(`rows are ${m.row.h}px high, ${m.pitch}px apart, ${m.rowBox} (TradingView: 31, 30, content-box 29px 1px 1px)`);
    if (m.head.h !== 30 || m.sec.h !== 37 || m.title !== 'uppercase') throw new Error(`section header ${m.head.h}px in a ${m.sec.h}px box, ${m.title}`);
    if (m.cols2.h !== 28) throw new Error(`the column header is ${m.cols2.h}px high (TradingView: 27 + a 1px line)`);
    if (m.titles.slice(0, 2).join() !== 'Crypto,Perps') throw new Error(`sections: ${m.titles.join()}`);
    if (m.active.join() !== 'BTCUSDT') throw new Error(`active rows: ${m.active.join() || 'none'}`);
    if (m.add.w !== 38 || m.add.h !== 38) throw new Error(`add button ${m.add.w}x${m.add.h} (TradingView's headerButton: 38x38)`);
    if (m.list.y - m.panel.y !== 76) throw new Error(`the list starts ${m.list.y - m.panel.y}px under the panel top (TradingView: 76)`);
    if (m.details.y <= m.list.y + 100) throw new Error('the details pane is not under the list');
    return `"${m.name.text}" ${m.name.w}x${m.name.h}; ${m.cols.join(' / ')}; rows ${m.row.h}px, headers ${m.head.h}px; sections ${m.titles.join(', ')}; list ${m.list.h}px over details ${m.details.h}px`;
  });

  await step('watchlist lists: create, add symbols in the dialog, rename, copy, open with Shift+W, delete, clear; kept across a reload', async () => {
    await W.menu();
    const items = await cdp.eval(`Array.from(document.querySelectorAll('${sel('watchlist-menu')} .tv-menu-item')).map((b) => b.innerText)`);
    // TradingView's order (watchlist-widget bundle): alert, copy, rename, section, clear | create, upload | recently used | open.
    const want = ['Add alert on the list…', 'Make a copy…', 'Rename', 'Add section', 'Clear list', 'Create new list…', 'Upload list…', 'Download list as TXT', 'Watchlist', 'Open list…Shift + W'];
    if (js(squash(items)) !== js(squash(want))) throw new Error(`list menu rows: ${js(items)}`);
    await cdp.eval(`__t.click('${sel('wl-menu-create')}')`);
    await W.name('wl-create-dialog', 'Check list');
    await W.waitList('Check list', `__t.count('${sel('wl-empty')}') === 1`);

    // "+" opens the search in add mode: a row adds, the same row again removes, the dialog stays open.
    await cdp.eval(`__t.click('${sel('watchlist-add')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="watchlist"]')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'the add-symbol dialog');
    const toggle = async (query, id, added) => {
      await cdp.eval(`__t.type('${sel('symbol-search-input')}', '${query}')`);
      const row = sel('search-row', `[data-symbol="${id}"]`);
      await cdp.waitFor(`__t.count('${row}') === 1`, 8000, `${id} in the results`);
      await cdp.eval(`__t.click('${row}')`);
      await cdp.waitFor(`document.querySelector('${row}').getAttribute('data-added') === '${added}'`, 3000, `${id} ${added ? 'added' : 'removed'}`);
    };
    await toggle('ETHUSDT', 'ETHUSDT', true);
    await toggle('HYPE', 'HL:HYPE', true);
    await toggle('SOLUSDT', 'SOLUSDT', true);
    await toggle('SOLUSDT', 'SOLUSDT', false);
    await toggle('SOLUSDT', 'SOLUSDT', true);
    if (!(await cdp.eval(`__t.count('${sel('symbol-search')}') === 1`))) throw new Error('the add-symbol dialog closed after a symbol was added');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
    const order = ['ETHUSDT', 'HL:HYPE', 'SOLUSDT'];
    let now = await W.symbols();
    if (js(now) !== js(order)) throw new Error(`the new list holds ${js(now)}`);
    await cdp.waitFor(`(() => { const rows = __t.watchlist(); return rows.length === 3 && rows.every((r) => /\\d/.test(r.last)); })()`, 30000, 'prices in the new list');
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) !== 'BTCUSDT') throw new Error('adding symbols changed the chart');

    // Rename: the name is typed in place of the header, as on TradingView; Escape leaves it as it was.
    await W.menu('wl-menu-rename');
    await cdp.waitFor(`__t.count('${sel('watchlist-rename-input')}') === 1`, 3000, 'the name field in the header');
    const typed = await cdp.eval(`document.querySelector('${sel('watchlist-rename-input')}').value`);
    if (typed !== 'Check list') throw new Error(`the name field starts with "${typed}"`);
    await D.setValue(sel('watchlist-rename-input'), 'Nope');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('watchlist-rename-input')}') === 0`, 3000, 'the name field to close');
    if ((await W.listName()) !== 'Check list') throw new Error(`Escape renamed the list to "${await W.listName()}"`);
    await W.menu('wl-menu-rename');
    await W.inline('watchlist-rename-input', 'Check list 2');
    await W.waitList('Check list 2');
    await W.menu('wl-menu-copy');
    const copyDialog = await cdp.waitFor(`(() => { const d = document.querySelector('${sel('wl-copy-dialog')}'); const i = d && d.querySelector('${sel('name-dialog-input')}'); return i ? { value: i.value, text: d.innerText.replace(/\\s+/g, ' ') } : null; })()`, 3000, 'the copy dialog');
    if (copyDialog.value !== '' || !/Make copy of watchlist/.test(copyDialog.text) || !/New watchlist name/.test(copyDialog.text)) throw new Error(`the copy dialog: ${js(copyDialog)}`);
    await W.name('wl-copy-dialog', 'Check list 2 copy');
    await W.waitList('Check list 2 copy', `__t.count('${sel('wl-row')}') === 3`);

    // Shift + W: the list of watchlists (and not the symbol search, which any letter opens).
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    const names = await cdp.waitFor(
      `(() => { const rows = Array.from(document.querySelectorAll('${sel('watchlists-row')}')); return rows.length ? rows.map((r) => r.getAttribute('data-name') + (r.getAttribute('data-current') ? '*' : '')) : null; })()`,
      3000,
      'the list of watchlists'
    );
    // TradingView's dialog: the created lists by name, the open one on a light plate.
    if (js(names) !== js(['Check list 2', 'Check list 2 copy*', 'Watchlist'])) throw new Error(`watchlists: ${js(names)}`);
    if (await cdp.eval(`__t.count('${sel('symbol-search')}')`)) throw new Error('Shift + W also opened the symbol search');
    const dlg = await cdp.eval(
      `(() => { const d = document.querySelector('${sel('watchlists-dialog')}'); const r = d.getBoundingClientRect(); const rows = Array.from(d.querySelectorAll('${sel('watchlists-row')}')); const cur = rows.find((x) => x.getAttribute('data-current')); const cs = getComputedStyle(cur); const t = Array.from(d.querySelectorAll('.tv-wld-title')); const first = rows[0].getBoundingClientRect(); const count = rows[0].querySelector('${sel('watchlists-count')}').getBoundingClientRect(); const second = d.querySelector('.tv-wld-title-second'); const sr = second.getBoundingClientRect(); return { w: r.width, h: r.height, head: d.innerText.split('\\n')[0].trim(), placeholder: d.querySelector('input').placeholder, titles: t.map((x) => x.innerText.replace(/\\s+/g, ' ').trim()), titleH: t[0].getBoundingClientRect().height, rowH: first.height, pitch: rows[1].getBoundingClientRect().top - first.top, bg: cs.backgroundColor, color: cs.color, font: getComputedStyle(rows[0]).fontSize + '/' + getComputedStyle(rows[0]).lineHeight, countRight: Math.round(first.right - count.right), secondRight: Math.round(first.right - (sr.right - parseFloat(getComputedStyle(second).paddingRight))), counts: rows.map((x) => x.querySelector('${sel('watchlists-count')}').innerText).join() }; })()`
    );
    // Bundle show-watchlists-dialog: 41px titles ("Symbols" over the counts), 32px rows in 14px/18px, the count ends 100px from the row's edge.
    if (dlg.head !== 'Watchlists' || dlg.placeholder !== 'Search lists' || js(dlg.titles) !== js(['CREATED LISTS SYMBOLS']) || dlg.titleH !== 41 || dlg.rowH !== 32 || dlg.pitch !== 32 || dlg.font !== '14px/18px') throw new Error(`the watchlists dialog: ${js(dlg)}`);
    // The counts are the lists' own sizes (the first list is seeded from Hyperliquid's busiest markets, so its size is read, not assumed).
    const sizes = await cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('openview_watchlists_v3')); const out = {}; s.lists.forEach((l) => { out[l.name] = l.sections.reduce((n, x) => n + x.symbols.length, 0); }); return out; })()`);
    const wantCounts = ['Check list 2', 'Check list 2 copy', 'Watchlist'].map((n) => sizes[n]).join();
    if (dlg.bg !== 'rgb(242, 242, 242)' || dlg.color !== 'rgb(0, 0, 0)' || dlg.countRight !== 100 || dlg.secondRight !== 100 || dlg.counts !== wantCounts || sizes['Check list 2'] !== 3) throw new Error(`the watchlists dialog rows: ${js(dlg)}, the lists hold ${js(sizes)}`);
    if (!vp.mobile && (dlg.w !== 480 || dlg.h !== 638)) throw new Error(`the watchlists dialog is ${dlg.w}x${dlg.h}`);
    // The hovered row offers "Make a copy" (22px, as TradingView's row buttons); it opens the copy dialog for that list.
    const wlRow = sel('watchlists-row', '[data-name="Watchlist"]');
    const copyHidden = await cdp.eval(`getComputedStyle(document.querySelector('${wlRow} ${sel('watchlists-copy')}')).visibility`);
    await W.hover(wlRow);
    const copyBtn = await cdp.eval(`(() => { const b = document.querySelector('${wlRow} ${sel('watchlists-copy')}'); const r = b.getBoundingClientRect(); return { visibility: getComputedStyle(b).visibility, size: r.width + 'x' + r.height, hover: getComputedStyle(b.closest('${sel('watchlists-row')}')).backgroundColor }; })()`);
    if (copyHidden !== 'hidden' || copyBtn.visibility !== 'visible' || copyBtn.size !== '22x22' || copyBtn.hover !== 'rgb(34, 34, 34)') throw new Error(`the copy button of a row: hidden "${copyHidden}", hovered ${js(copyBtn)}`);
    await shot('watchlists-dialog');
    await cdp.eval(`__t.click('${wlRow} ${sel('watchlists-copy')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-copy-dialog')}') === 1 && __t.count('${sel('watchlists-dialog')}') === 0`, 3000, 'the copy dialog from the row');
    await W.name('wl-copy-dialog', 'Watchlist copy');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    const copied = await cdp.waitFor(`(() => { const r = document.querySelector('${sel('watchlists-row', '[data-name="Watchlist copy"]')}'); return r ? r.querySelector('${sel('watchlists-count')}').innerText : null; })()`, 3000, 'the copy in the list of watchlists');
    if (copied !== String(sizes.Watchlist)) throw new Error(`the copy of "Watchlist" shows ${copied} symbols, the list holds ${sizes.Watchlist}`);
    // The copy is the open list, as after "Make a copy…" in the menu.
    if ((await W.listName()) !== 'Watchlist copy') throw new Error(`after copying a list from the dialog the open list is "${await W.listName()}"`);
    const copyRow = sel('watchlists-row', '[data-name="Watchlist copy"]');
    await W.hover(copyRow);
    await cdp.eval(`__t.click('${copyRow} ${sel('watchlists-delete')}')`);
    await cdp.waitFor(`__t.count('${copyRow}') === 0`, 3000, 'the copy to be deleted');
    await cdp.eval(`__t.click('${sel('watchlists-row', '[data-name="Check list 2"]')}')`);
    await W.waitList('Check list 2');
    await W.remove('Check list 2 copy');

    await reload(`(() => { const r = document.querySelector('${sel('watchlist')}'); return !!r && r.getAttribute('data-list-name') === 'Check list 2' && __t.count('${sel('wl-row')}') === 3; })()`, 'the list after the reload');
    now = await W.symbols();
    if (js(now) !== js(order)) throw new Error(`after the reload the list holds ${js(now)}`);

    // "Recently used" holds the lists opened last, the open one marked.
    await W.menu();
    const recent = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-menu-list')}')).map((b) => b.innerText.trim() + (b.getAttribute('data-active') ? '*' : ''))`);
    await cdp.key('Escape', 'Escape', 27);
    if (js(recent) !== js(['Check list 2*', 'Watchlist'])) throw new Error(`recently used: ${js(recent)}`);

    await W.menu('wl-menu-clear');
    const clearText = await cdp.waitFor(`(() => { const d = document.querySelector('${sel('wl-clear-dialog')}'); return d ? d.innerText.replace(/\\s+/g, ' ') : null; })()`, 3000, 'the clear dialog');
    if (!/Clear all symbols\?/.test(clearText) || !/Doing this will remove all symbols from your watchlist\./.test(clearText)) throw new Error(`the clear dialog reads "${clearText}"`);
    await cdp.eval(`__t.click('${sel('wl-clear-dialog')} ${sel('confirm-ok')}')`);
    await W.waitList('Check list 2', `__t.count('${sel('wl-row')}') === 0 && __t.count('${sel('wl-empty')}') === 1`);
    await W.open('Watchlist');
    await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 16`, 5000, 'the first list again');
    await W.remove('Check list 2');
    const stored = await W.stored();
    if (stored.lists.length !== 1 || stored.lists[0].name !== 'Watchlist') throw new Error(`lists left: ${js(stored.lists.map((l) => l.name))}`);
    return `menu ${items.length} rows; created, filled (${order.join(', ')}), renamed, copied, switched with Shift+W, reloaded, cleared, deleted`;
  });

  await step('watchlist sections and order: add from the row menu, rename, collapse, remove; drag a row up and into another section', async () => {
    const row = (id) => sel('wl-row', `[data-symbol="${id}"]`);
    const section = (s, id) => s.sections.find((x) => x.id === id);
    const before = await W.state();
    const crypto = section(before, 'binance');
    const perps = section(before, 'hyperliquid');
    if (!crypto || !perps || crypto.symbols.slice(0, 4).join() !== 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT' || crypto.symbols[crypto.symbols.length - 1] !== 'LINKUSDT') {
      throw new Error(`unexpected first list: ${js(before.sections.map((x) => [x.title, x.symbols]))}`);
    }

    // Row menu (ref/tv 51) -> Add section: the rows from there on move under the new header.
    let c = await W.centre(row('SOLUSDT'));
    await D.rightClick(c.x, c.y);
    const rows = await cdp.waitFor(`(() => { const m = document.querySelector('${sel('wl-row-menu')}'); return m ? Array.from(m.querySelectorAll('.tv-menu-item')).map((b) => b.innerText) : null; })()`, 3000, 'the row menu');
    const wantRows = ['Flag/Unflag SOLUSDTAlt + ↵', 'Unflag all symbols', 'Add SOLUSDT to watchlist', 'Add SOLUSDT to compare', 'Add note for SOLUSDT', 'Add section', 'Add symbol'];
    if (js(squash(rows)) !== js(squash(wantRows))) throw new Error(`row menu: ${js(rows)}`);
    const menuBox = await D.rect(sel('wl-row-menu'));
    // "Add section" puts "SECTION 1" above the row and lets its name be typed in place, as on TradingView.
    await cdp.eval(`__t.click('${sel('wl-ctx-section')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-section-input')}') === 1`, 3000, 'the name field of the new section');
    const fresh = await cdp.eval(`document.querySelector('${sel('wl-section-input')}').value`);
    if (fresh !== 'SECTION 1') throw new Error(`the new section is named "${fresh}"`);
    await W.inline('wl-section-input', 'Majors test');
    let s = await W.state();
    const made = s.sections.find((x) => x.title === 'Majors test');
    if (!made || made.symbols[0] !== 'SOLUSDT' || section(s, 'binance').symbols.join() !== 'BTCUSDT,ETHUSDT') {
      throw new Error(`after "Add section": ${js(s.sections.map((x) => [x.title, x.symbols.length]))}`);
    }
    const sec = sel('wl-section', `[data-section="${made.id}"]`);

    // Rename through the header's own menu.
    c = await W.centre(`${sec} ${sel('wl-section-head')}`);
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-section-rename')}') === 1`, 3000, 'the section menu');
    await cdp.eval(`__t.click('${sel('wl-section-rename')}')`);
    await W.inline('wl-section-input', 'Alts test');
    await cdp.waitFor(`document.querySelector('${sec}').getAttribute('data-title') === 'Alts test'`, 3000, 'the new section title');

    // Collapse hides the rows, and is saved.
    await cdp.eval(`__t.click('${sec} ${sel('wl-section-toggle')}')`);
    await cdp.waitFor(`__t.count('${row('SOLUSDT')}') === 0`, 3000, 'the collapsed section to hide its rows');
    const collapsed = (await W.stored()).lists[0].sections.find((x) => x.id === made.id).collapsed;
    if (collapsed !== true) throw new Error('the collapsed state is not saved');
    await cdp.eval(`__t.click('${sec} ${sel('wl-section-toggle')}')`);
    await cdp.waitFor(`__t.count('${row('SOLUSDT')}') === 1`, 3000, 'the rows again');

    // The bin on the hovered header removes the header only: its symbols join the section above.
    await W.hover(`${sec} ${sel('wl-section-head')}`);
    await W.visible(`${sec} ${sel('wl-section-remove')}`, 'the bin on the hovered section header');
    await cdp.eval(`__t.click('${sec} ${sel('wl-section-remove')}')`);
    await cdp.waitFor(`__t.count('${sec}') === 0`, 3000, 'the section header to go');
    s = await W.state();
    if (section(s, 'binance').symbols.join() !== crypto.symbols.join()) throw new Error(`after removing the section: ${section(s, 'binance').symbols.join()}`);

    // Drag SOLUSDT above BTCUSDT.
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    let from = await W.centre(row('SOLUSDT'));
    let to = await D.rect(row('BTCUSDT'));
    await D.drag(from.x, from.y, from.x, Math.round(to.y + 2), 10);
    s = await W.state();
    if (section(s, 'binance').symbols.slice(0, 3).join() !== 'SOLUSDT,BTCUSDT,ETHUSDT') throw new Error(`after the drag: ${section(s, 'binance').symbols.slice(0, 4).join()}`);
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) !== 'BTCUSDT') throw new Error('the drag selected the row');
    // And back under ETHUSDT.
    from = await W.centre(row('SOLUSDT'));
    to = await D.rect(row('BNBUSDT'));
    await D.drag(from.x, from.y, from.x, Math.round(to.y + 2), 10);
    s = await W.state();
    if (section(s, 'binance').symbols.join() !== crypto.symbols.join()) throw new Error(`after dragging back: ${section(s, 'binance').symbols.slice(0, 4).join()}`);

    // Into the next section: LINKUSDT (last of Crypto) above HL:ETH, then back to the end of Crypto.
    await cdp.eval(`document.querySelector('${row('HL:BTC')}').scrollIntoView({ block: 'center' })`);
    await sleep(150);
    from = await W.centre(row('LINKUSDT'));
    to = await D.rect(row('HL:ETH'));
    await D.drag(from.x, from.y, from.x, Math.round(to.y + 2), 12);
    s = await W.state();
    if (section(s, 'hyperliquid').symbols.slice(0, 3).join() !== 'HL:BTC,LINKUSDT,HL:ETH' || section(s, 'binance').symbols.includes('LINKUSDT')) {
      throw new Error(`after the drag into Perps: ${section(s, 'hyperliquid').symbols.slice(0, 4).join()}`);
    }
    const storedPerps = (await W.stored()).lists[0].sections.find((x) => x.id === 'hyperliquid').symbols.slice(0, 3).join();
    if (storedPerps !== 'HL:BTC,LINKUSDT,HL:ETH') throw new Error(`saved order: ${storedPerps}`);
    from = await W.centre(row('LINKUSDT'));
    to = await D.rect(row('PEPEUSDT'));
    await D.drag(from.x, from.y, from.x, Math.round(to.bottom - 1), 12);
    s = await W.state();
    if (section(s, 'binance').symbols.join() !== crypto.symbols.join() || section(s, 'hyperliquid').symbols.join() !== perps.symbols.join()) {
      throw new Error(`after dragging back: Crypto ends ${section(s, 'binance').symbols.slice(-2).join()}, Perps starts ${section(s, 'hyperliquid').symbols.slice(0, 2).join()}`);
    }
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    return `row menu ${Math.round(menuBox.w)}px wide, ${rows.length} rows; section added, renamed, collapsed, removed; SOLUSDT dragged to the top and back; LINKUSDT dragged into Perps and back`;
  });

  await step('watchlist section drag: an open header moves alone, a collapsed one takes its symbols along and lands only between sections; kept across a reload', async () => {
    const head = (id) => `${sel('wl-section', `[data-section="${id}"]`)} .tv-wl-sec`;
    const row = (id) => sel('wl-row', `[data-symbol="${id}"]`);
    const stored = async () => (await W.stored()).lists.find((l) => l.id === 'default').sections.map((x) => ({ id: x.id, title: x.title, symbols: x.symbols, collapsed: !!x.collapsed }));
    const of = (list, id) => list.find((x) => x.id === id);
    const order = (list) => list.map((x) => x.id).join();
    const before = await stored();
    if (order(before) !== 'binance,hyperliquid,stocks' || before.some((x) => x.collapsed || x.symbols.length < 3)) throw new Error(`unexpected default list: ${js(before.map((x) => [x.id, x.symbols.length, x.collapsed]))}`);
    const crypto = of(before, 'binance');
    const perps = of(before, 'hyperliquid');
    const stocks = of(before, 'stocks');
    const same = (now, label) => {
      for (const sec of before) {
        if (of(now, sec.id).symbols.join() !== sec.symbols.join()) throw new Error(`${label}: ${sec.title} holds ${of(now, sec.id).symbols.join()} (was ${sec.symbols.join()})`);
      }
    };
    const mid = (r) => ({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) });
    const upper = (r) => ({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h * 0.25) });
    const lower = (r) => ({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h * 0.75) });
    /** Press at `from`, move through the stops, release on the last one; the drop line and the preview read at every stop. */
    const dragVia = async (from, stops) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await sleep(60);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
      const seen = [];
      let at = from;
      for (const stop of stops) {
        for (let i = 1; i <= 6; i++) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(at.x + ((stop.x - at.x) * i) / 6), y: Math.round(at.y + ((stop.y - at.y) * i) / 6), button: 'left', buttons: 1 });
          await sleep(25);
        }
        at = stop;
        await sleep(80);
        seen.push(await cdp.eval(`(() => { const l = document.querySelector('${sel('wl-drop-line')}'); const p = document.querySelector('${sel('wl-drag-preview')}'); return { target: l ? l.getAttribute('data-target') : null, type: l ? l.getAttribute('data-type') : null, preview: p ? p.textContent : null }; })()`));
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(300);
      if (await cdp.eval(`__t.count('${sel('wl-drop-line')}') + __t.count('${sel('wl-drag-preview')}')`)) throw new Error('the drop line or the preview stayed after the drop');
      return seen;
    };
    const toggle = async (id, collapsed) => {
      await cdp.eval(`__t.click('${sel('wl-section', `[data-section="${id}"]`)} ${sel('wl-section-toggle')}')`);
      await cdp.waitFor(`document.querySelector('${head(id)}').getAttribute('data-collapsed') === '${collapsed}'`, 3000, `section ${id} ${collapsed ? 'collapsed' : 'open'}`);
    };

    // 1. An open header is one row of the list (TradingView's "###NAME" item): it moves alone, and the two symbols
    //    it is dropped above change sections.
    const tail = crypto.symbols.slice(-2);
    await cdp.eval(`document.querySelector('${head('hyperliquid')}').scrollIntoView({ block: 'center' })`);
    await sleep(200);
    let seen = await dragVia(mid(await D.rect(head('hyperliquid'))), [upper(await D.rect(row(tail[0])))]);
    if (seen[0].target !== tail[0] || seen[0].type !== 'before' || seen[0].preview !== perps.title) throw new Error(`dragging the open Perps header above ${tail[0]}: ${js(seen[0])}`);
    let now = await stored();
    if (order(now) !== order(before) || of(now, 'binance').symbols.join() !== crypto.symbols.slice(0, -2).join() || of(now, 'hyperliquid').symbols.join() !== [...tail, ...perps.symbols].join()) {
      throw new Error(`the open header must move alone: Crypto ${of(now, 'binance').symbols.slice(-3).join()}, Perps ${of(now, 'hyperliquid').symbols.slice(0, 4).join()}`);
    }
    const shownPerps = (await W.state()).sections.find((x) => x.id === 'hyperliquid').symbols.slice(0, 3).join();
    if (shownPerps !== [...tail, perps.symbols[0]].join()) throw new Error(`the list shows ${shownPerps} under Perps`);
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) !== 'BTCUSDT') throw new Error('the drag selected a row');
    // And back: above its own first symbol.
    await cdp.eval(`document.querySelector('${head('hyperliquid')}').scrollIntoView({ block: 'center' })`);
    await sleep(200);
    await dragVia(mid(await D.rect(head('hyperliquid'))), [upper(await D.rect(row(perps.symbols[0])))]);
    now = await stored();
    if (js(now) !== js(before)) throw new Error(`after dragging the header back: ${js(now.map((x) => [x.id, x.symbols.length]))}`);

    // 2. A collapsed header carries its symbols. It cannot be dropped inside a section: over the second row of Stocks
    //    no line shows there; under the last row of the list it lands, and Perps is the last section, complete.
    await toggle('binance', true);
    await toggle('hyperliquid', true);
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    await sleep(200);
    const lastStock = stocks.symbols[stocks.symbols.length - 1];
    seen = await dragVia(mid(await D.rect(head('hyperliquid'))), [upper(await D.rect(row(stocks.symbols[1]))), lower(await D.rect(row(lastStock)))]);
    if (seen[0].target !== null && !seen[0].target.startsWith('###')) throw new Error(`a collapsed section was offered a place inside Stocks: ${js(seen[0])}`);
    if (seen[1].target !== lastStock || seen[1].type !== 'after') throw new Error(`under the last row of the list: ${js(seen[1])}`);
    now = await stored();
    if (order(now) !== 'binance,stocks,hyperliquid' || !of(now, 'hyperliquid').collapsed) throw new Error(`after dragging collapsed Perps to the end: ${order(now)}`);
    same(now, 'after dragging collapsed Perps to the end');
    let shown = await W.state();
    if (shown.sections.map((x) => x.id).join() !== 'binance,stocks,hyperliquid') throw new Error(`the list shows ${shown.sections.map((x) => x.title).join()}`);
    await shot('watchlist-section-moved');

    // 3. The order and every section's symbols survive a reload.
    await reload();
    await cdp.waitFor(`__t.count('${head('stocks')}') === 1 && __t.count('${row(lastStock)}') === 1`, 20000, 'the watchlist after the reload');
    now = await stored();
    shown = await W.state();
    if (order(now) !== 'binance,stocks,hyperliquid' || shown.sections.map((x) => x.id).join() !== 'binance,stocks,hyperliquid') throw new Error(`after the reload: saved ${order(now)}, shown ${shown.sections.map((x) => x.id).join()}`);
    same(now, 'after the reload');
    if (shown.sections.find((x) => x.id === 'stocks').symbols.join() !== stocks.symbols.join() || shown.sections.find((x) => x.id === 'hyperliquid').symbols.length !== 0) throw new Error(`after the reload the list shows ${js(shown.sections.map((x) => [x.title, x.symbols.length]))}`);

    // 4. Next to another collapsed header: above it, and under it (that is under its hidden symbols).
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    await sleep(200);
    seen = await dragVia(mid(await D.rect(head('hyperliquid'))), [upper(await D.rect(head('binance')))]);
    if (seen[0].target !== '###binance' || seen[0].type !== 'before') throw new Error(`above the collapsed Crypto header: ${js(seen[0])}`);
    now = await stored();
    if (order(now) !== 'hyperliquid,binance,stocks') throw new Error(`after dragging Perps above Crypto: ${order(now)}`);
    same(now, 'after dragging Perps above Crypto');
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    await sleep(200);
    seen = await dragVia(mid(await D.rect(head('hyperliquid'))), [lower(await D.rect(head('binance')))]);
    if (seen[0].target !== '###binance' || seen[0].type !== 'after') throw new Error(`under the collapsed Crypto header: ${js(seen[0])}`);
    now = await stored();
    if (order(now) !== 'binance,hyperliquid,stocks') throw new Error(`after dragging Perps back under Crypto: ${order(now)}`);
    same(now, 'after dragging Perps back under Crypto');
    await toggle('binance', false);
    await toggle('hyperliquid', false);
    now = await stored();
    if (js(now) !== js(before)) throw new Error(`the list is not back as it was: ${js(now.map((x) => [x.id, x.symbols.length, x.collapsed]))}`);
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    return `open Perps header above ${tail[0]} and back (it took ${tail.join(' and ')} with it only as its new rows); collapsed Perps to the end with its ${perps.symbols.length} symbols, refused inside Stocks, kept across a reload; above and under collapsed Crypto`;
  });

  await step('watchlist columns and sorting: Volume on, Chg off, descriptions, sort by Chg% up, down and off; kept across a reload', async () => {
    const order0 = await W.symbols();
    const openSettings = async () => {
      await cdp.eval(`__t.click('${sel('watchlist-settings')}')`);
      await cdp.waitFor(`__t.count('${sel('watchlist-settings-menu')}') === 1`, 3000, 'the settings menu');
    };
    const heads = () => cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-sort')}')).map((b) => b.innerText.trim())`);
    const look = () =>
      cdp.eval(
        `(() => { const row = document.querySelector('${sel('wl-row', '[data-symbol="BTCUSDT"]')}'); const t = (c) => { const el = row.querySelector('[data-col="' + c + '"]'); return el && el.offsetParent !== null ? el.innerText.trim() : null; }; return { symbol: t('symbol'), last: t('last'), chg: t('chg'), chgp: t('chgp'), vol: t('vol') }; })()`
      );
    await openSettings();
    await cdp.eval(`__t.click('${sel('wl-col-vol')}')`);
    await cdp.eval(`__t.click('${sel('wl-col-chg')}')`);
    await cdp.eval(`__t.click('${sel('wl-display-description')}')`);
    await cdp.key('Escape', 'Escape', 27);
    let h = await heads();
    if (h.join() !== 'Symbol,Last,Chg%,Vol') throw new Error(`column header: ${h.join()}`);
    let v = await look();
    if (v.chg !== null || !/^[\d.]+\s?[KMBT]$/.test(v.vol || '') || v.symbol !== 'Bitcoin / TetherUS') throw new Error(`BTCUSDT row: ${js(v)}`);

    // Sort by Chg%, as TradingView's header: a click sorts ascending, the next descending, the next ascending again;
    // the sorted column is marked for five seconds; the button at the header's end gives the list's own order back.
    const pct = () =>
      cdp.eval(
        `Array.from(document.querySelectorAll('${sel('wl-section', '[data-section="binance"]')} ${sel('wl-row')}')).map((r) => parseFloat(r.querySelector('[data-col="chgp"]').innerText.replace('−', '-').replace('+', '')))`
      );
    const head = sel('wl-sort', '[data-sort="chgp"]');
    await cdp.eval(`__t.click('${head}')`);
    await cdp.waitFor(`document.querySelector('${head}').getAttribute('data-dir') === 'asc'`, 2000, 'ascending order');
    const up = await pct();
    if (up.length < 10 || !up.every((x, i) => i === 0 || up[i - 1] <= x)) throw new Error(`ascending by Chg%: ${up.join(' ')}`);
    await cdp.eval(`__t.click('${head}')`);
    await cdp.waitFor(`document.querySelector('${head}').getAttribute('data-dir') === 'desc'`, 2000, 'descending order');
    const down = await pct();
    if (!down.every((x, i) => i === 0 || down[i - 1] >= x)) throw new Error(`descending by Chg%: ${down.join(' ')}`);
    if ((await W.stored()).sort.by !== 'chgp') throw new Error('the sort order is not saved');
    const lit = () => cdp.eval(`(() => { const cell = document.querySelector('[data-col-head="chgp"]'); return { lit: cell.hasAttribute('data-lit'), label: getComputedStyle(cell.querySelector('button')).color, arrow: getComputedStyle(cell.querySelector('.tv-wl-sort-arrow')).visibility }; })()`);
    const marked = await lit();
    if (!marked.lit || marked.label !== 'rgb(41, 98, 255)' || marked.arrow !== 'visible') throw new Error(`right after the sort the column is ${js(marked)}`);
    await cdp.eval(`__t.click('${head}')`);
    await cdp.waitFor(`document.querySelector('${head}').getAttribute('data-dir') === 'asc'`, 2000, 'ascending order on the third click');
    await sleep(5300);
    const faded = await lit();
    if (faded.lit || faded.label !== 'rgb(140, 140, 140)' || faded.arrow !== 'hidden') throw new Error(`five seconds after the sort the column is ${js(faded)}`);
    if ((await cdp.eval(`document.querySelector('${head}').getAttribute('data-dir')`)) !== 'asc') throw new Error('the sort went with the mark');
    const reset = await D.rect(sel('wl-sort-reset'));
    const colsBox = await D.rect(sel('wl-columns'));
    if (!reset || Math.round(colsBox.right - reset.right) !== 0 || Math.round(reset.y - colsBox.y) !== 2 || Math.round(reset.h) !== 24 || Math.round(reset.w) !== 18) throw new Error(`the reset button: ${js(reset)} in ${js(colsBox)}`);
    await cdp.eval(`__t.click('${sel('wl-sort-reset')}')`);
    await cdp.waitFor(`!document.querySelector('${head}').getAttribute('data-dir') && __t.count('${sel('wl-sort-reset')}') === 0`, 2000, 'the sort to be off');
    if (js(await W.symbols()) !== js(order0)) throw new Error('the list did not return to its own order');

    await reload(`__t.count('${sel('wl-row')}') >= 16`, 'the watchlist after the reload');
    h = await heads();
    v = await look();
    if (h.join() !== 'Symbol,Last,Chg%,Vol' || v.symbol !== 'Bitcoin / TetherUS') throw new Error(`after the reload: ${h.join()}; ${js(v)}`);

    await openSettings();
    await cdp.eval(`__t.click('${sel('wl-col-vol')}')`);
    await cdp.eval(`__t.click('${sel('wl-col-chg')}')`);
    await cdp.eval(`__t.click('${sel('wl-display-ticker')}')`);
    await cdp.key('Escape', 'Escape', 27);
    h = await heads();
    v = await look();
    if (h.join() !== 'Symbol,Last,Chg,Chg%' || v.symbol !== 'BTCUSDT' || v.vol !== null) throw new Error(`restored: ${h.join()}; ${js(v)}`);
    // Table view off: TradingView's tiles (41px between the lines, a 24px logo, the description under the ticker); the header keeps the symbol only.
    await openSettings();
    await cdp.eval(`__t.click('${sel('wl-table-view')}')`);
    const tileMenu = await cdp.eval(`document.querySelector('${sel('watchlist-settings-menu')}').innerText.replace(/\\s+/g, ' ').trim()`);
    await cdp.key('Escape', 'Escape', 27);
    const tile = await cdp.eval(`(() => { const row = document.querySelector('${sel('wl-row', '[data-symbol="BTCUSDT"]')}'); const r = row.getBoundingClientRect(); const logo = row.querySelector('${sel('symbol-logo')}').getBoundingClientRect(); const desc = row.querySelector('.tv-wl-desc'); const next = row.nextElementSibling.getBoundingClientRect(); const t = (c) => row.querySelector('[data-col="' + c + '"]'); return { view: row.getAttribute('data-view'), h: r.height, pitch: next.top - r.top, logo: logo.width, name: t('symbol').innerText, desc: desc.innerText, descFont: getComputedStyle(desc).fontSize, last: t('last').innerText, lastY: Math.round(t('last').getBoundingClientRect().top - r.top), chgY: Math.round(t('chg').getBoundingClientRect().top - r.top), chgFont: getComputedStyle(t('chg')).fontSize, heads: Array.from(document.querySelectorAll('${sel('wl-sort')}')).map((b) => b.innerText.trim()) }; })()`);
    if (tile.view !== 'tile' || tile.h !== 43 || tile.pitch !== 42 || tile.logo !== 24 || tile.name !== 'BTCUSDT' || tile.desc !== 'Bitcoin / TetherUS' || tile.descFont !== '12px' || tile.chgFont !== '12px' || tile.chgY <= tile.lastY || tile.heads.join() !== 'Symbol' || tileMenu !== 'Table view') {
      throw new Error(`tile view: ${js(tile)}; settings menu "${tileMenu}"`);
    }
    await shot('watchlist-tiles');
    await openSettings();
    await cdp.eval(`__t.click('${sel('wl-table-view')}')`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`document.querySelector('${sel('wl-row', '[data-symbol="BTCUSDT"]')}').getAttribute('data-view') === 'table'`, 2000, 'the table view again');
    return `Vol and descriptions shown, Chg hidden, then restored; Chg% ascending ${up[0]}..${up[up.length - 1]}, descending ${down[0]}..${down[down.length - 1]}, marked for 5 s, reset by the header button; settings kept across a reload; tile view ${tile.h}px rows`;
  });

  await step('watchlist rows: colour flag from the row menu, remove with the hover button, add back below a row, a tick colours the changed digits', async () => {
    const row = (id) => sel('wl-row', `[data-symbol="${id}"]`);
    let c = await W.centre(row('DOGEUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-flag-color')}') === 7`, 3000, 'the seven flag colours');
    await cdp.eval(`__t.click('${sel('wl-ctx-flag-color', '[data-color="blue"]')}')`);
    await cdp.waitFor(`document.querySelector('${row('DOGEUSDT')}').getAttribute('data-flag') === 'blue'`, 2000, 'the blue flag');
    if ((await W.stored()).flags.DOGEUSDT !== 'blue') throw new Error('the flag is not saved');
    c = await W.centre(row('DOGEUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-flag')}') === 1`, 3000, 'the row menu');
    await cdp.eval(`__t.click('${sel('wl-ctx-flag')}')`);
    await cdp.waitFor(`!document.querySelector('${row('DOGEUSDT')}').getAttribute('data-flag')`, 2000, 'the flag to go');

    // The bin of the hovered row (ref/tv 50: 22x22 at the right edge).
    await W.hover(row('LINKUSDT'));
    await W.visible(`${row('LINKUSDT')} ${sel('wl-remove')}`, 'the bin on the hovered row');
    const bin = await D.rect(`${row('LINKUSDT')} ${sel('wl-remove')}`);
    if (Math.round(bin.w) !== 22 || Math.round(bin.h) !== 22) throw new Error(`the bin is ${bin.w}x${bin.h}`);
    await cdp.eval(`__t.click('${row('LINKUSDT')} ${sel('wl-remove')}')`);
    await cdp.waitFor(`__t.count('${row('LINKUSDT')}') === 0`, 3000, 'LINKUSDT to be removed');
    if ((await W.stored()).lists[0].sections.some((x) => x.symbols.includes('LINKUSDT'))) throw new Error('the removal is not saved');

    // Row menu -> Add symbol: the new row goes under the row the menu was opened on.
    c = await W.centre(row('PEPEUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-add-symbol')}') === 1`, 3000, 'the row menu');
    await cdp.eval(`__t.click('${sel('wl-ctx-add-symbol')}')`);
    await cdp.waitFor(`__t.count('${sel('symbol-search', '[data-mode="watchlist"]')}') === 1 && __t.count('${sel('search-row')}') > 5`, 45000, 'the add-symbol dialog');
    await cdp.eval(`__t.type('${sel('symbol-search-input')}', 'LINKUSDT')`);
    await cdp.waitFor(`__t.count('${sel('search-row', '[data-symbol="LINKUSDT"]')}') === 1`, 8000, 'LINKUSDT in the results');
    await cdp.eval(`__t.click('${sel('search-row', '[data-symbol="LINKUSDT"]')}')`);
    await cdp.waitFor(`__t.count('${row('LINKUSDT')}') === 1`, 3000, 'LINKUSDT in the list again');
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('symbol-search')}') === 0`, 3000, 'the dialog to close');
    const list = await W.symbols();
    if (list.indexOf('LINKUSDT') !== list.indexOf('PEPEUSDT') + 1) throw new Error(`LINKUSDT is at ${list.indexOf('LINKUSDT')}, PEPEUSDT at ${list.indexOf('PEPEUSDT')}`);

    // A tick, as TradingView's last cell: the whole price in the tick's colour for 500 ms, then only the changed digits.
    await cdp.eval(`(() => { window.__ticks = []; const root = document.querySelector('${sel('watchlist')}'); const seen = new WeakSet(); const look = () => { root.querySelectorAll('[data-col="last"][data-flash]').forEach((el) => { if (seen.has(el)) return; seen.add(el); setTimeout(() => seen.delete(el), 900); const inner = el.firstElementChild; const rec = { symbol: el.closest('${sel('wl-row')}').getAttribute('data-symbol'), dir: el.getAttribute('data-flash'), whole: getComputedStyle(inner).color, text: inner.innerText, nested: inner.children.length }; window.__ticks.push(rec); setTimeout(() => { const part = inner.querySelector('span'); rec.after = { flash: el.getAttribute('data-flash'), tick: el.getAttribute('data-tick'), text: inner.innerText, part: part ? part.innerText : null, partColor: part ? getComputedStyle(part).color : null, rest: getComputedStyle(inner).color }; }, 800); }); }; window.__tickObserver = new MutationObserver(look); window.__tickObserver.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-flash'] }); look(); return true; })()`);
    const flash = await cdp.waitFor(`(() => { const t = (window.__ticks || []).find((x) => x.after && x.after.tick === x.dir && x.after.text === x.text); return t || null; })()`, 90000, 'a price tick in the watchlist');
    await cdp.eval(`(() => { window.__tickObserver.disconnect(); return true; })()`);
    const wantColor = flash.dir === 'up' ? 'rgb(34, 171, 148)' : 'rgb(242, 54, 69)';
    if (flash.whole !== wantColor || flash.nested !== 0) throw new Error(`a tick ${flash.dir} first shows the price as ${js(flash)}`);
    if (flash.after.flash !== null || flash.after.rest !== 'rgb(184, 184, 184)') throw new Error(`800 ms after the tick: ${js(flash.after)}`);
    if (flash.after.part !== null && (flash.after.partColor !== wantColor || !flash.after.text.endsWith(flash.after.part))) throw new Error(`the changed digits: ${js(flash.after)}`);
    return `flag set and cleared on DOGEUSDT; LINKUSDT removed with the ${Math.round(bin.w)}px bin and added back under PEPEUSDT; ${flash.symbol} ticked ${flash.dir}: "${flash.text}" in ${flash.whole} for 500 ms, then "${flash.after.part}" stays coloured`;
  });

  await step('watchlist flags: a click on a flag sets the current colour and opens the colour popup; Alt+Enter; each colour is a list; unflag all', async () => {
    const row = (id) => sel('wl-row', `[data-symbol="${id}"]`);
    const flag = (id) => `${row(id)} ${sel('wl-flag')}`;
    const flagOf = (id) => cdp.eval(`document.querySelector('${row(id)}').getAttribute('data-flag')`);
    const COLORS = { red: 'rgb(255, 82, 82)', blue: 'rgb(41, 121, 255)', green: 'rgb(129, 199, 132)', orange: 'rgb(251, 192, 45)', purple: 'rgb(186, 104, 200)', cyan: 'rgb(0, 229, 255)', pink: 'rgb(244, 143, 177)' };
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    await sleep(150);
    const current = (await W.stored()).flagColor;

    // The empty flag belongs to the hovered row (TradingView's uiMarker: 15px wide, a 12x13 mark in #555).
    const hidden = await cdp.eval(`getComputedStyle(document.querySelector('${flag('XRPUSDT')}')).display`);
    await W.hover(row('XRPUSDT'));
    const mark = await cdp.eval(`(() => { const f = document.querySelector('${flag('XRPUSDT')}'); const cs = getComputedStyle(f); const r = f.getBoundingClientRect(); const g = f.querySelector('svg').getBoundingClientRect(); return { display: cs.display, color: cs.color, w: r.width, svg: g.width + 'x' + g.height, left: r.left - f.closest('${sel('wl-row')}').getBoundingClientRect().left }; })()`);
    if (hidden !== 'none' || mark.display !== 'flex' || mark.color !== 'rgb(85, 85, 85)' || mark.w !== 15 || mark.svg !== '12x13' || mark.left !== 0) throw new Error(`the flag of a hovered row: hidden ${hidden}, ${js(mark)}`);

    // A click flags the symbol with the current colour and opens the colour popup beside the flag.
    let f = await D.rect(flag('XRPUSDT'));
    await D.click(Math.round(f.x + f.w / 2), Math.round(f.y + f.h / 2));
    const pop = await cdp.waitFor(
      `(() => { const p = document.querySelector('${sel('wl-flag-popup')}'); if (!p) return null; const dots = Array.from(p.querySelectorAll('${sel('wl-flag-popup-color')}')); const plate = p.querySelector('.tv-flagpop-sel'); const r = plate.getBoundingClientRect(); const d0 = dots[0].querySelector('svg').getBoundingClientRect(); const d1 = dots[1].querySelector('svg').getBoundingClientRect(); return { colors: dots.map((d) => d.getAttribute('data-color')), checked: dots.filter((d) => d.getAttribute('aria-checked') === 'true').map((d) => d.getAttribute('data-color')), dot: d0.width + 'x' + d0.height, pitch: d1.left - d0.left, x: r.left, mid: r.top + r.height / 2, w: r.width, h: r.height, bg: getComputedStyle(plate).backgroundColor, fill: dots.map((d) => getComputedStyle(d).color) }; })()`,
      3000,
      'the colour popup'
    );
    if ((await flagOf('XRPUSDT')) !== current) throw new Error(`the click flagged XRPUSDT ${await flagOf('XRPUSDT')}, the current colour is ${current}`);
    if (pop.colors.join() !== 'red,blue,green,orange,purple,cyan,pink' || pop.checked.join() !== current) throw new Error(`popup colours ${pop.colors.join()}, chosen ${pop.checked.join()}`);
    if (js(pop.fill) !== js(Object.values(COLORS))) throw new Error(`popup dot colours: ${pop.fill.join(' ')}`);
    // TradingView: 16px dots, 4px around each (24px apart), 4px inside a #555 plate; the plate starts 6px right of the flag, centred on it.
    if (pop.dot !== '16x16' || pop.pitch !== 24 || pop.w !== 176 || pop.h !== 32 || pop.bg !== 'rgb(85, 85, 85)') throw new Error(`popup metrics: ${js(pop)}`);
    if (Math.abs(pop.x - (f.right + 6)) > 0.5 || Math.abs(pop.mid - (f.y + f.h / 2)) > 0.5) throw new Error(`the popup is at ${pop.x}, ${pop.mid}; the flag ends at ${f.right}, centre ${f.y + f.h / 2}`);
    await shot('watchlist-flag-popup');
    const other = current === 'green' ? 'purple' : 'green';
    const dot = await D.rect(`${sel('wl-flag-popup-color', `[data-color="${other}"]`)}`);
    await D.click(Math.round(dot.x + dot.w / 2), Math.round(dot.y + dot.h / 2));
    await cdp.waitFor(`__t.count('${sel('wl-flag-popup')}') === 0 && document.querySelector('${row('XRPUSDT')}').getAttribute('data-flag') === '${other}'`, 3000, `the ${other} flag and the popup to close`);
    if ((await W.stored()).flagColor !== other) throw new Error('the picked colour did not become the current one');
    const shownColor = await cdp.eval(`(() => { const el = document.querySelector('${flag('XRPUSDT')}'); return getComputedStyle(el).display + ' ' + getComputedStyle(el).color; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    await sleep(150);
    const restColor = await cdp.eval(`(() => { const el = document.querySelector('${flag('XRPUSDT')}'); return getComputedStyle(el).display + ' ' + getComputedStyle(el).color; })()`);
    if (restColor !== `flex ${COLORS[other]}`) throw new Error(`a set flag away from the pointer: ${restColor} (under it: ${shownColor})`);

    // The popup goes when the pointer leaves the flag; a click on a set flag takes it off.
    await W.hover(row('ADAUSDT'));
    f = await D.rect(flag('ADAUSDT'));
    await D.click(Math.round(f.x + f.w / 2), Math.round(f.y + f.h / 2));
    await cdp.waitFor(`__t.count('${sel('wl-flag-popup')}') === 1`, 3000, 'the popup on ADAUSDT');
    if ((await flagOf('ADAUSDT')) !== other) throw new Error(`ADAUSDT was flagged ${await flagOf('ADAUSDT')}, expected the current colour ${other}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    await cdp.waitFor(`__t.count('${sel('wl-flag-popup')}') === 0`, 3000, 'the popup to close when the pointer leaves');
    await W.hover(row('ADAUSDT'));
    f = await D.rect(flag('ADAUSDT'));
    await D.click(Math.round(f.x + f.w / 2), Math.round(f.y + f.h / 2));
    await cdp.waitFor(`!document.querySelector('${row('ADAUSDT')}').getAttribute('data-flag')`, 3000, 'the flag of ADAUSDT to go');
    if (await cdp.eval(`__t.count('${sel('wl-flag-popup')}')`)) throw new Error('taking a flag off opened the popup');
    if ((await cdp.eval(`__t.chart('chart-1').symbol`)) !== 'BTCUSDT') throw new Error('a click on a flag selected the row');

    // Alt + Enter flags and unflags the chart's symbol (no row has the focus).
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    await cdp.eval(`(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); return true; })()`);
    await D.chord('Enter', 'Enter', 13, 1);
    await cdp.waitFor(`document.querySelector('${row('BTCUSDT')}').getAttribute('data-flag') === '${other}'`, 3000, 'Alt + Enter to flag BTCUSDT');
    await D.chord('Enter', 'Enter', 13, 1);
    await cdp.waitFor(`!document.querySelector('${row('BTCUSDT')}').getAttribute('data-flag')`, 3000, 'Alt + Enter to unflag BTCUSDT');

    // A second colour from the row menu, where the chosen colour is a ring.
    let c = await W.centre(row('SOLUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-flag-color')}') === 7`, 3000, 'the row menu');
    const menuDots = await cdp.eval(`(() => { const m = document.querySelector('${sel('wl-row-menu')}').getBoundingClientRect(); const dots = Array.from(document.querySelectorAll('${sel('wl-ctx-flag-color')}')).map((d) => d.querySelector('svg').getBoundingClientRect()); return { first: dots[0].left - m.left, pitch: dots[1].left - dots[0].left, size: dots[0].width }; })()`);
    // TradingView (ref/tv/dom 51 and its CSS): the first dot under the labels, 42px from the menu's edge, 28px apart.
    if (menuDots.first !== 42 || menuDots.pitch !== 28 || menuDots.size !== 16) throw new Error(`row menu dots: ${js(menuDots)}`);
    await cdp.eval(`__t.click('${sel('wl-ctx-flag-color', '[data-color="red"]')}')`);
    await cdp.waitFor(`document.querySelector('${row('SOLUSDT')}').getAttribute('data-flag') === 'red'`, 3000, 'the red flag on SOLUSDT');
    c = await W.centre(row('SOLUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-flag-color')}') === 7`, 3000, 'the row menu');
    const ring = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-ctx-flag-color')}')).filter((d) => d.getAttribute('aria-checked') === 'true').map((d) => d.getAttribute('data-color')).join()`);
    if (ring !== 'red') throw new Error(`the row menu marks "${ring}" as SOLUSDT's colour`);
    // The same colour again keeps the flag (TradingView's setSymbolsColor).
    await cdp.eval(`__t.click('${sel('wl-ctx-flag-color', '[data-color="red"]')}')`);
    await sleep(200);
    if ((await flagOf('SOLUSDT')) !== 'red') throw new Error('picking the same colour again took the flag off');

    // Sort by flag: the flagged symbols first, in TradingView's colour order.
    await cdp.eval(`__t.click('${sel('wl-sort-flag')}')`);
    const sorted = (await W.state()).sections.find((x) => x.id === 'binance').symbols.slice(0, 2).join();
    await cdp.eval(`__t.click('${sel('wl-sort-reset')}')`);
    if (sorted !== 'SOLUSDT,XRPUSDT') throw new Error(`sorted by flag the list starts ${sorted}`);
    if ((await W.stored()).sort !== null) throw new Error('"Return to custom watchlist order" left the flag sort on');

    // Each colour is a list: "Open list…" shows them under "Flagged lists", the menu under "Recently used".
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'W', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: SHIFT });
    const flagged = await cdp.waitFor(`(() => { const rows = Array.from(document.querySelectorAll('${sel('watchlists-flag-row')}')); return rows.length ? rows.map((r) => r.getAttribute('data-name')) : null; })()`, 3000, 'the flagged lists');
    const names = other === 'green' ? ['Red list', 'Green list'] : ['Red list', 'Purple list'];
    if (js(flagged) !== js(names)) throw new Error(`flagged lists: ${js(flagged)}`);
    await shot('watchlist-open-list');
    await cdp.eval(`__t.click('${sel('watchlists-flag-row', `[data-name="${names[1]}"]`)}')`);
    await W.waitList(names[1], `__t.count('${sel('wl-row')}') === 1`);
    const head = await cdp.eval(`(() => { const b = document.querySelector('${sel('watchlist-name')}'); const svg = b.querySelector('svg'); return { text: b.innerText.trim(), flag: b.getAttribute('data-flag'), color: svg ? getComputedStyle(svg).color : null }; })()`);
    if (head.text !== names[1] || head.flag !== other || head.color !== COLORS[other]) throw new Error(`the header of a flagged list: ${js(head)}`);
    if (js(await W.symbols()) !== js(['XRPUSDT'])) throw new Error(`${names[1]} holds ${js(await W.symbols())}`);
    await W.menu();
    const recent = await cdp.eval(`Array.from(document.querySelectorAll('${sel('wl-menu-list')}')).map((b) => b.innerText.trim() + (b.getAttribute('data-active') ? '*' : '') + (b.querySelector('svg') ? ' (flag)' : ''))`);
    if (js(recent) !== js([`${names[1]}* (flag)`, 'Watchlist', 'Red list (flag)'])) throw new Error(`recently used: ${js(recent)}`);
    await shot('watchlist-list-menu');
    // The other flagged list straight from the menu; out of a flagged list = the flag comes off.
    await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('${sel('wl-menu-list')}')).find((x) => x.innerText.trim() === 'Red list'); b.click(); return true; })()`);
    await W.waitList('Red list', `__t.count('${sel('wl-row')}') === 1`);
    await W.hover(row('SOLUSDT'));
    await W.visible(`${row('SOLUSDT')} ${sel('wl-remove')}`, 'the bin on the hovered row');
    await cdp.eval(`__t.click('${row('SOLUSDT')} ${sel('wl-remove')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-row')}') === 0 && __t.count('${sel('wl-empty')}') === 1`, 3000, 'the red list to be empty');
    if ((await W.stored()).flags.SOLUSDT !== undefined) throw new Error('removing SOLUSDT from the red list left its flag');
    await W.open('Watchlist');
    await cdp.waitFor(`__t.count('${sel('wl-row')}') >= 16`, 5000, 'the first list again');
    if ((await flagOf('SOLUSDT')) !== null || (await flagOf('XRPUSDT')) !== other) throw new Error(`back in the list: SOLUSDT ${await flagOf('SOLUSDT')}, XRPUSDT ${await flagOf('XRPUSDT')}`);

    // "Unflag all symbols" asks first.
    c = await W.centre(row('XRPUSDT'));
    await D.rightClick(c.x, c.y);
    await cdp.waitFor(`__t.count('${sel('wl-ctx-unflag-all')}') === 1`, 3000, 'the row menu');
    await cdp.eval(`__t.click('${sel('wl-ctx-unflag-all')}')`);
    const ask = await cdp.waitFor(`(() => { const d = document.querySelector('${sel('wl-unflag-dialog')}'); return d ? d.innerText.replace(/\\s+/g, ' ') : null; })()`, 3000, 'the unflag dialog');
    if (!/Unflag all symbols\?/.test(ask) || !/Doing this will unflag all symbols from all your watchlists\./.test(ask)) throw new Error(`the dialog reads "${ask}"`);
    await cdp.eval(`__t.click('${sel('wl-unflag-dialog')} ${sel('confirm-ok')}')`);
    await cdp.waitFor(`__t.count('${sel('wl-row', '[data-flag]')}') === 0`, 3000, 'every flag to go');
    if (Object.keys((await W.stored()).flags).length !== 0) throw new Error('flags are still stored');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
    return `empty flag on hover (${mark.color}); click flagged XRPUSDT ${current} and opened the popup (${pop.w}x${pop.h} at +6px), ${other} picked; popup closed on leave; a click unflagged; Alt + Enter on BTCUSDT; red from the row menu (dots at ${menuDots.first}px, ${menuDots.pitch}px apart); sorted by flag; lists ${names.join(' + ')}; recently used ${recent.join(', ')}; unflag all`;
  });

  await step("watchlist widths: TradingView's 300px panel and its flex columns (a long ticker is clipped, no ellipsis); a column line and the panel edge are dragged, kept across a reload, a double click resets nothing (drags only, as on TradingView); logos load", async () => {
    const row = sel('wl-row', '[data-symbol="BTCUSDT"]');
    // Edges are measured from the list's left edge.
    const measure = () =>
      cdp.eval(
        `(() => { const r1 = (n) => Math.round(n * 10) / 10; const list = document.querySelector('${sel('watchlist')}').getBoundingClientRect(); const w = (s) => r1(document.querySelector(s).getBoundingClientRect().width); const right = (s) => r1(document.querySelector(s).getBoundingClientRect().right - list.left); const out = { panel: w('${sel('right-panel')}'), list: r1(list.width), chart: w('${sel('chart-panel')}'), head: {}, headRight: {}, cellRight: {}, symRight: right('${row} .tv-wl-sym') }; ['last', 'chg', 'chgp'].forEach((c) => { out.head[c] = w('[data-col-head="' + c + '"]'); out.headRight[c] = right('[data-col-head="' + c + '"]'); out.cellRight[c] = right('${row} [data-col="' + c + '"]'); }); return out; })()`
      );
    const near = (a, b, tol = 0.3) => Math.abs(a - b) <= tol;
    await cdp.eval(`document.querySelector('${sel('watchlist')}').scrollTop = 0`);
    const w0 = await measure();
    // TradingView's widget bar opens 300px wide (plus the panel's 1px line). Its columns are flex items, `1 1 80px`
    // (symbol, after a 16px margin) / `1 1 75px` / `1 1 70px` / `1 0 60px`: in 300px they are 1px short, so the rows'
    // cells end at 95.6 / 170.3 / 240 / 300. The header is not the rows' grid: 12px of flag sorter before the symbol
    // and 8px after its last column put its cells at 90.2 / 163.6 / 232 / 292 (ref/tv/shots/50-watchlist-row-hover.png:
    // the header's Last / Chg / Chg% end at 155 / 223 / 283, the rows' values at 162 / 231 / 291).
    if (w0.panel !== 301 || w0.list !== 300) throw new Error(`default panel width: ${js(w0)}`);
    if (!near(w0.symRight, 95.6) || !near(w0.cellRight.last, 170.3) || !near(w0.cellRight.chg, 240) || !near(w0.cellRight.chgp, 300)) throw new Error(`row cells at the default width: ${js(w0)}`);
    if (!near(w0.headRight.last, 163.6) || !near(w0.headRight.chg, 232) || !near(w0.headRight.chgp, 292) || !near(w0.head.last, 73.3) || !near(w0.head.chg, 68.4) || w0.head.chgp !== 60) throw new Error(`header cells at the default width: ${js(w0)}`);
    // A ticker longer than its cell is cut at the cell's edge, without an ellipsis ("BTCUSI" on TradingView's 300px panel).
    const clip = await cdp.eval(
      `(() => { const list = document.querySelector('${sel('watchlist')}').getBoundingClientRect(); const rows = Array.from(document.querySelectorAll('${sel('wl-row')}')); const cut = rows.filter((r) => { const t = r.querySelector('.tv-wl-symtext'); return t && t.scrollWidth > t.clientWidth; }).map((r) => r.getAttribute('data-symbol')); const t = document.querySelector('${row} .tv-wl-symtext'); const cs = getComputedStyle(t); return { cut, rows: rows.length, overflow: cs.overflowX, textOverflow: cs.textOverflow, right: Math.round((t.getBoundingClientRect().right - list.left) * 10) / 10, full: t.scrollWidth, shown: t.clientWidth }; })()`
    );
    if (!clip.cut.includes('BTCUSDT') || clip.overflow !== 'hidden' || clip.textOverflow !== 'clip' || !near(clip.right, 87.6, 0.5)) throw new Error(`BTCUSDT at the default width: ${js(clip)}`);

    // The line left of Chg, 12px to the left: Chg takes them from Last, and each column's share of the list is saved.
    const grip = (col) => sel('wl-col-resize', `[data-column="${col}"]`);
    await W.hover(sel('wl-columns'));
    await W.visible(grip('chg'), 'the column lines on the hovered header');
    let g = await D.rect(grip('chg'));
    await D.drag(Math.round(g.x + g.w / 2), Math.round(g.y + g.h / 2), Math.round(g.x + g.w / 2) - 12, Math.round(g.y + g.h / 2), 6);
    let w1 = await measure();
    if (!near(w1.head.chg, w0.head.chg + 12) || !near(w1.head.last, w0.head.last - 12) || !near(w1.head.chgp, w0.head.chgp)) throw new Error(`after the drag: ${js(w1.head)} from ${js(w0.head)}`);
    const stored = (await W.stored()).colPct;
    if (!stored || !near(stored.chg * 300, w1.head.chg) || !near(stored.last * 300, w1.head.last)) throw new Error(`saved column shares: ${js(stored)}`);
    // The rows follow the header's line.
    if (!near(w1.cellRight.last - w1.cellRight.chg, -w1.head.chg)) throw new Error(`the rows' Chg cell after the drag: ${js(w1)}`);

    // The panel's left edge, 60px to the left: the panel widens, the chart gives the room, the dragged columns keep their share.
    g = await D.rect(sel('right-panel-grip'));
    await D.drag(Math.round(g.x + g.w / 2), 400, Math.round(g.x + g.w / 2) - 60, 400, 6);
    w1 = await measure();
    if (w1.panel !== w0.panel + 60 || Math.abs(w1.chart - (w0.chart - 60)) > 1) throw new Error(`after dragging the panel edge: panel ${w1.panel}, chart ${w1.chart} (from ${w0.panel}, ${w0.chart})`);
    if (!near(w1.head.chg, stored.chg * 360, 0.5) || !near(w1.head.last, stored.last * 360, 0.5)) throw new Error(`columns in the 360px panel: ${js(w1.head)} for the shares ${js(stored)}`);
    await shot('watchlist-wide');

    await reload(`__t.count('${sel('wl-row')}') >= 16`, 'the watchlist after the reload');
    const w2 = await measure();
    if (w2.panel !== w0.panel + 60 || !near(w2.head.chg, w1.head.chg) || !near(w2.head.last, w1.head.last)) throw new Error(`after the reload: ${js(w2)}`);

    // TradingView's column lines and its panel edge are drags and nothing else (a PointerBackend with onDragStart /
    // onDragMove / onDragStop, chunks 79972 and 62045): a double click on them resets nothing.
    await W.hover(sel('wl-columns'));
    g = await D.rect(grip('chg'));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(g.x + g.w / 2), y: Math.round(g.y + g.h / 2) });
    await sleep(80);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(g.x + g.w / 2), y: Math.round(g.y + g.h / 2), button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(g.x + g.w / 2), y: Math.round(g.y + g.h / 2), button: 'left', buttons: 0, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(g.x + g.w / 2), y: Math.round(g.y + g.h / 2), button: 'left', buttons: 1, clickCount: 2 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(g.x + g.w / 2), y: Math.round(g.y + g.h / 2), button: 'left', buttons: 0, clickCount: 2 });
    await sleep(250);
    g = await D.rect(sel('right-panel-grip'));
    let gx = Math.round(g.x + g.w / 2);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gx, y: 400 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: gx, y: 400, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gx, y: 400, button: 'left', buttons: 0, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: gx, y: 400, button: 'left', buttons: 1, clickCount: 2 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gx, y: 400, button: 'left', buttons: 0, clickCount: 2 });
    await sleep(300);
    const w3 = await measure();
    if (js(w3.head) !== js(w2.head) || w3.panel !== w2.panel || js(w3.cellRight) !== js(w2.cellRight)) throw new Error(`a double click moved the widths: ${js(w3)} from ${js(w2)}`);
    const kept = await W.stored();
    if (kept.panelWidth !== 360 || !near(kept.colPct.chg, stored.chg, 1e-6) || !near(kept.colPct.last, stored.last, 1e-6)) throw new Error(`saved after the double clicks: ${js(kept.colPct)}, panel ${kept.panelWidth}`);

    // Dragged back: the panel edge 60px to the right, then the line 12px to the right.
    g = await D.rect(sel('right-panel-grip'));
    gx = Math.round(g.x + g.w / 2);
    await D.drag(gx, 400, gx + 60, 400, 6);
    await W.hover(sel('wl-columns'));
    g = await D.rect(grip('chg'));
    await D.drag(Math.round(g.x + g.w / 2), Math.round(g.y + g.h / 2), Math.round(g.x + g.w / 2) + 12, Math.round(g.y + g.h / 2), 6);
    const w4 = await measure();
    // The header is back on its default widths. The rows keep the header's widths (a saved share is a fixed width in
    // both, the flex defaults are gone), so their cells do not go back to where the defaults put them.
    if (w4.panel !== w0.panel || w4.chart !== w0.chart || !near(w4.head.chg, w0.head.chg, 0.5) || !near(w4.head.last, w0.head.last, 0.5) || !near(w4.head.chgp, w0.head.chgp, 0.5) || !near(w4.cellRight.chg - w4.cellRight.last, w4.head.chg, 0.5) || w4.cellRight.chgp !== 300) {
      throw new Error(`after dragging both back: ${js(w4)} (at first ${js(w0)})`);
    }
    // TradingView has no reset gesture, so the saved shares go through the test hook: the next steps get the defaults.
    await cdp.eval(`__openview.resetWatchlistWidths()`);
    await sleep(200);
    const w5 = await measure();
    if (js(w5) !== js(w0)) throw new Error(`defaults after the reset: ${js(w5)} (at first ${js(w0)})`);
    const left = await W.stored();
    if (Object.keys(left.colPct).length !== 0 || left.panelWidth !== 300) throw new Error(`saved after the reset: ${js(left.colPct)}, panel ${left.panelWidth}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });

    // Logos: TradingView's own files, the letter circle only where the CDN has none.
    const logos = await cdp.waitFor(
      `(() => { const all = Array.from(document.querySelectorAll('${sel('watchlist')} ${sel('symbol-logo')}')); if (all.some((l) => l.getAttribute('data-logo') === 'loading')) return null; const ok = all.filter((l) => l.getAttribute('data-logo') === 'ok'); const img = ok[0] && ok[0].querySelector('img'); return { total: all.length, ok: ok.length, letters: all.filter((l) => l.getAttribute('data-logo') === 'missing').map((l) => l.closest('${sel('wl-row')}').getAttribute('data-symbol')), src: img ? img.src : null, drawn: img ? img.naturalWidth > 0 : false, size: ok[0] ? Math.round(ok[0].getBoundingClientRect().width) : 0 }; })()`,
      30000,
      'the logos to load'
    );
    if (logos.ok < 20 || !logos.drawn || !/^https:\/\/s3-symbol-logo\.tradingview\.com\//.test(logos.src) || logos.size !== 18) throw new Error(`logos: ${js(logos)}`);
    // TradingView's logo ids are not always XTVC<ticker>: Hyperliquid's HYPE is XTVCHYPEH (XTVCHYPE is another coin).
    const hype = await cdp.eval(`(() => { const img = document.querySelector('${sel('wl-row', '[data-symbol="HL:HYPE"]')} ${sel('symbol-logo')} img'); return img ? img.src : null; })()`);
    if (hype !== null && !hype.endsWith('/crypto/XTVCHYPEH.svg')) throw new Error(`HYPE shows the logo ${hype}, not Hyperliquid's XTVCHYPEH`);
    return `panel ${w0.panel}px; rows end at ${w0.symRight} / ${w0.cellRight.last} / ${w0.cellRight.chg} / ${w0.cellRight.chgp}, header at ${w0.headRight.last} / ${w0.headRight.chg} / ${w0.headRight.chgp}; ${clip.cut.length} of ${clip.rows} tickers clipped without an ellipsis (BTCUSDT shows ${clip.shown} of ${clip.full}px); Chg dragged 12px wider and the panel to ${w0.panel + 60}px (shares kept), kept across a reload, untouched by double clicks, dragged back; ${logos.ok} of ${logos.total} logos from TradingView's CDN${logos.letters.length ? ` (letter circles: ${logos.letters.join(', ')})` : ''}`;
  });

  await step('watchlist import and export: a TradingView list file becomes a new list with its sections; the download holds the list', async () => {
    const file = path.join(OUT, 'openview-import-check.txt');
    writeFileSync(file, '###Majors,BINANCE:BTCUSDT,BINANCE:ETHUSDT.P\n###Perps,HL:SOL,HYPERLIQUID:HYPEUSDC.P,NASDAQ:AAPL,NYSE:NOSUCHTICKERX');
    const { root } = await cdp.send('DOM.getDocument', {});
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel('watchlist-file') });
    if (!nodeId) throw new Error('no file input for "Upload list…"');
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await W.waitList('openview-import-check');
    const s = await W.state();
    const titles = s.sections.map((x) => x.title).join();
    const majors = s.sections[0] ? s.sections[0].symbols : [];
    const perps = s.sections[1] ? s.sections[1].symbols : [];
    const aapl = perps.find((id) => /^HL:[a-z0-9]+:AAPL$/.test(id));
    if (titles !== 'Majors,Perps' || majors.join() !== 'BTCUSDT,ETHUSDT' || perps.slice(0, 2).join() !== 'HL:SOL,HL:HYPE' || perps.length !== 3 || !aapl) {
      throw new Error(`imported: ${js(s.sections.map((x) => [x.title, x.symbols]))}`);
    }
    const note = await cdp.waitFor(`(() => { const t = Array.from(document.querySelectorAll('${sel('toast')}')).map((x) => x.innerText).find((x) => /Imported/.test(x)); return t || null; })()`, 3000, 'the import notice');
    if (!/skipped/.test(note)) throw new Error(`the notice does not mention the skipped symbol: "${note}"`);
    await cdp.waitFor(`(() => { const rows = __t.watchlist(); return rows.length === ${majors.length + perps.length} && rows.every((r) => /\\d/.test(r.last)); })()`, 30000, 'prices of the imported symbols');

    await W.catchDownloads();
    await W.menu('wl-menu-download');
    const text = await cdp.waitFor(`window.__blobs.length ? window.__blobs[0].text() : null`, 3000, 'the exported list');
    const name = await cdp.eval(`window.__download`);
    await W.releaseDownloads();
    const wantText = `###Majors,BINANCE:BTCUSDT,BINANCE:ETHUSDT,###Perps,${perps.join(',')}`;
    if (text !== wantText || name !== 'openview-import-check.txt') throw new Error(`exported "${text}" as ${name}`);

    await W.open('Watchlist');
    await W.remove('openview-import-check');
    return `${majors.length + perps.length} symbols in 2 sections${aapl ? ` (NASDAQ:AAPL became ${aapl})` : ''}; notice: "${note.replace(/\s+/g, ' ').trim()}"; export: ${text}`;
  });
}
