import { js, sel, sleep } from '../config.mjs';

/** The watchlist, the chart grid with its sync switches, and the saved layouts. */
export function panelHelpers(ctx) {
  const { cdp, D } = ctx;
  // --- watchlist, symbol search and layout helpers -----------------------------------
  const squash = (list) => list.map((s) => s.replace(/\s+/g, ''));
  const W = {
    /** The watchlist as shown: list name and the sections with their rows. */
    state: () =>
      cdp.eval(
        `(() => { const root = document.querySelector('${sel('watchlist')}'); if (!root) return null; return { id: root.getAttribute('data-list'), name: root.getAttribute('data-list-name'), sections: Array.from(root.querySelectorAll('${sel('wl-section')}')).map((s) => ({ id: s.getAttribute('data-section'), title: s.getAttribute('data-title'), symbols: Array.from(s.querySelectorAll('${sel('wl-row')}')).map((r) => r.getAttribute('data-symbol')) })) }; })()`
      ),
    symbols: async () => (await W.state()).sections.flatMap((s) => s.symbols),
    stored: () => cdp.eval(`JSON.parse(localStorage.getItem('openview_watchlists_v3') || 'null')`),
    /** Centre of an element, scrolled into view first. */
    async centre(selector) {
      await cdp.eval(`(() => { const el = document.querySelector(${js(selector)}); if (!el) throw new Error('not found: ' + ${js(selector)}); el.scrollIntoView({ block: 'nearest' }); return true; })()`);
      await sleep(80);
      const r = await D.rect(selector);
      return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2), r };
    },
    async hover(selector) {
      const c = await W.centre(selector);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x - 4, y: c.y - 2 });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y });
      await sleep(120);
      return c;
    },
    visible: (selector, label) =>
      cdp.waitFor(`(() => { const b = document.querySelector(${js(selector)}); return !!b && b.offsetParent !== null; })()`, 3000, label),
    /** Open the list menu and click one of its rows. */
    async menu(item) {
      await cdp.eval(`__t.click('${sel('watchlist-name')}')`);
      await cdp.waitFor(`__t.count('${sel('watchlist-menu')}') === 1`, 3000, 'the list menu');
      if (item) await cdp.eval(`__t.click('${sel(item)}')`);
    },
    /** Fill a name dialog and confirm it. */
    async name(dialog, text) {
      const input = `${sel(dialog)} ${sel('name-dialog-input')}`;
      await cdp.waitFor(`__t.count('${input}') === 1`, 3000, `the ${dialog}`);
      await D.setValue(input, text);
      await cdp.eval(`__t.click('${sel(dialog)} ${sel('name-dialog-ok')}')`);
      await cdp.waitFor(`__t.count('${sel(dialog)}') === 0`, 3000, `the ${dialog} to close`);
    },
    /** Type into a field that replaces a label in place (list name, section name) and press Enter. */
    async inline(input, text) {
      await cdp.waitFor(`__t.count('${sel(input)}') === 1 && document.activeElement === document.querySelector('${sel(input)}')`, 3000, `the focused ${input}`);
      await D.setValue(sel(input), text);
      await cdp.key('Enter', 'Enter', 13);
      await cdp.waitFor(`__t.count('${sel(input)}') === 0`, 3000, `the ${input} to close`);
    },
    listName: () => cdp.eval(`(() => { const r = document.querySelector('${sel('watchlist')}'); return r ? r.getAttribute('data-list-name') : null; })()`),
    waitList: (name, extra = 'true') =>
      cdp.waitFor(`(() => { const r = document.querySelector('${sel('watchlist')}'); return !!r && r.getAttribute('data-list-name') === ${js(name)} && (${extra}); })()`, 5000, `the list "${name}"`),
    /** Switch lists through "Open list…". */
    async open(name) {
      await W.menu('wl-menu-open');
      const row = sel('watchlists-row', `[data-name="${name}"]`);
      await cdp.waitFor(`__t.count('${row}') === 1`, 3000, `"${name}" in the list of watchlists`);
      await cdp.eval(`__t.click('${row}')`);
      await W.waitList(name);
    },
    /** Delete a list in the "Open list…" dialog: the bin shows when the row is hovered. */
    async remove(name) {
      await W.menu('wl-menu-open');
      const row = sel('watchlists-row', `[data-name="${name}"]`);
      await cdp.waitFor(`__t.count('${row}') === 1`, 3000, `"${name}" in the list of watchlists`);
      await W.hover(row);
      await W.visible(`${row} ${sel('watchlists-delete')}`, 'the delete button of the hovered list');
      await cdp.eval(`__t.click('${row} ${sel('watchlists-delete')}')`);
      await cdp.waitFor(`__t.count('${row}') === 0`, 3000, `"${name}" to be deleted`);
      await cdp.key('Escape', 'Escape', 27);
      await cdp.waitFor(`__t.count('${sel('watchlists-dialog')}') === 0`, 3000, 'the dialog to close');
    },
    /** Downloads are caught instead of written to disk: the blob and the file name. */
    catchDownloads: () =>
      cdp.eval(
        `(() => { window.__blobs = []; window.__download = null; if (!window.__makeUrl) { window.__makeUrl = URL.createObjectURL.bind(URL); window.__anchorClick = HTMLAnchorElement.prototype.click; } URL.createObjectURL = (b) => { window.__blobs.push(b); return window.__makeUrl(b); }; HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) { window.__download = this.getAttribute('download'); return; } return window.__anchorClick.call(this); }; return true; })()`
      ),
    releaseDownloads: () =>
      cdp.eval(`(() => { if (window.__makeUrl) { URL.createObjectURL = window.__makeUrl; HTMLAnchorElement.prototype.click = window.__anchorClick; } return true; })()`),
  };
  const charts = () =>
    cdp.eval(
      `window.__openview.charts().map((c) => ({ id: c.id, symbol: c.symbol, interval: c.interval, bars: c.bars, drawings: c.drawings, to: c.timeRange ? c.timeRange.to : null, from: c.timeRange ? c.timeRange.from : null, cross: c.externalCrosshair }))`
    );
  const panelRects = () =>
    cdp.eval(
      `Array.from(document.querySelectorAll('${sel('chart-panel')}')).map((p) => { const r = p.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), focused: p.getAttribute('data-focused') === 'true' }; })`
    );
  /** Pick a grid in the layout menu and wait for its charts. */
  const setGrid = async (id, count) => {
    if ((await cdp.eval(`(() => { const g = document.querySelector('${sel('chart-grid')}'); return g ? g.getAttribute('data-layout') : null; })()`)) === id) return panelRects();
    await cdp.eval(`__t.click('${sel('layout-button')}')`);
    await cdp.waitFor(`__t.count('${sel(`layout-${id}`)}') === 1`, 3000, 'the layout menu');
    await cdp.eval(`__t.click('${sel(`layout-${id}`)}')`);
    await cdp.waitFor(
      `(() => { const l = window.__openview.charts(); return l.length === ${count} && l.every((c) => c.bars > 50) && document.querySelector('${sel('chart-grid')}').getAttribute('data-layout') === '${id}'; })()`,
      45000,
      `${count} charts in the ${id} grid`
    );
    await sleep(400);
    return panelRects();
  };
  /** Set one "Sync in layout" switch. */
  const setSync = async (key, on) => {
    await cdp.eval(`__t.click('${sel('layout-button')}')`);
    const sw = sel(`sync-${key}`);
    await cdp.waitFor(`__t.count('${sw}') === 1`, 3000, 'the layout menu');
    if ((await cdp.eval(`document.querySelector('${sw}').getAttribute('aria-checked')`)) !== String(on)) await cdp.eval(`__t.click('${sw}')`);
    await cdp.waitFor(`document.querySelector('${sw}').getAttribute('aria-checked') === '${on}'`, 2000, `sync ${key} ${on ? 'on' : 'off'}`);
    await cdp.key('Escape', 'Escape', 27);
    await cdp.waitFor(`__t.count('${sel('layout-menu')}') === 0`, 2000, 'the layout menu to close');
  };
  /** Both charts of a two-chart grid loaded and `cond` (over a = chart-1, b = chart-2) true. */
  const pair = (cond, label, ms = 45000) =>
    cdp.waitFor(
      `(() => { const l = window.__openview.charts(); const a = l.find((c) => c.id === 'chart-1'); const b = l.find((c) => c.id === 'chart-2'); const loading = Array.from(document.querySelectorAll('${sel('chart')}')).some((el) => el.getAttribute('data-loading') !== 'false'); return a && b && !loading && a.bars > 50 && b.bars > 50 && (${cond}) ? [a.symbol, a.interval, b.symbol, b.interval].join(' ') : null; })()`,
      ms,
      label
    );
  const L = {
    name: async () => ((await cdp.eval(`__t.text('${sel('layout-name')}')`)) || '').trim(),
    stored: () => cdp.eval(`JSON.parse(localStorage.getItem('openview_layouts_v1') || 'null')`),
    saved: (name) =>
      cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('openview_layouts_v1') || 'null'); const l = s && s.layouts.find((x) => x.name === ${js(name)}); return l ? l.data : null; })()`),
    grid: () => cdp.eval(`document.querySelector('${sel('chart-grid')}').getAttribute('data-layout')`),
    async menu(item) {
      await cdp.eval(`__t.click('${sel('layout-manage')}')`);
      await cdp.waitFor(`__t.count('${sel('layout-manage-menu')}') === 1`, 3000, 'the layouts menu');
      if (item) await cdp.eval(`__t.click('${sel(item)}')`);
    },
    /** Run an action that reloads the page into another layout and wait for that layout's chart. */
    async switching(action, name) {
      await cdp.eval('window.__stale = true');
      await action();
      await cdp.waitFor(
        `(() => { if (window.__stale) return false; const c = window.__t && __t.chart('chart-1'); const n = document.querySelector('${sel('layout-name')}'); return !!(c && c.bars > 50 && n && n.innerText.trim() === ${js(name)}); })()`,
        45000,
        `layout "${name}" after the reload`
      );
      await sleep(600);
    },
    /** Open a saved layout through "Open layout…". */
    async open(name) {
      await L.menu('layout-menu-open');
      const row = sel('layouts-row', `[data-name="${name}"]`);
      await cdp.waitFor(`__t.count('${row}') === 1`, 3000, `"${name}" in the list of layouts`);
      await L.switching(() => cdp.eval(`__t.click('${row}')`), name);
    },
    async remove(name) {
      const row = sel('layouts-row', `[data-name="${name}"]`);
      await W.hover(row);
      await W.visible(`${row} ${sel('layouts-delete')}`, 'the delete button of the hovered layout');
      await cdp.eval(`__t.click('${row} ${sel('layouts-delete')}')`);
      await cdp.waitFor(`__t.count('${row}') === 0`, 3000, `"${name}" to be deleted`);
    },
  };
  return { setGrid, W, squash, pair, setSync, panelRects, L, charts };
}
