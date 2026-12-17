import { js, sel, sleep } from '../config.mjs';

/** The pointer, the keys and the drawing controller of chart-1: what the steps click, drag and draw with. */
export function pointerHelpers(ctx) {
  const { cdp } = ctx;
  // --- drawing helpers ------------------------------------------------------------
  const ALT = 1;
  const CTRL = 2;
  const SHIFT = 8;
  const D = {
    /** The drawing controller's state of chart-1 (tool, selection, options, drawings with their viewport anchors). */
    state: () => cdp.eval(`(() => { const c = __t.chart('chart-1'); return c ? c.drawing : null; })()`),
    /** Wait until `cond` (an expression over `d`, the state) holds; returns the state. */
    wait: (cond, label, ms = 6000) =>
      cdp.waitFor(`(() => { const c = __t.chart('chart-1'); const d = c && c.drawing; return d && (${cond}) ? d : null; })()`, ms, label),
    async click(x, y, gap = 260) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 3, y: y - 3 });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await sleep(60);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(gap);
    },
    async rightClick(x, y) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await sleep(80);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 });
      await sleep(300);
    },
    async drag(x0, y0, x1, y1, steps = 8, modifiers = 0) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 - 2, y: y0 - 2, modifiers });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, modifiers });
      await sleep(80);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1, modifiers });
      for (let i = 1; i <= steps; i++) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: Math.round(x0 + ((x1 - x0) * i) / steps), y: Math.round(y0 + ((y1 - y0) * i) / steps), button: 'left', buttons: 1, modifiers,
        });
        await sleep(25);
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1, modifiers });
      await sleep(300);
    },
    async touchDrag(x0, y0, x1, y1, steps = 8) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
      await sleep(60);
      for (let i = 1; i <= steps; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: Math.round(x0 + ((x1 - x0) * i) / steps), y: Math.round(y0 + ((y1 - y0) * i) / steps), id: 1 }],
        });
        await sleep(30);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(350);
    },
    async tap(x, y) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await sleep(60);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(450);
    },
    async move(x, y, modifiers = 0) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 3, y: y - 3, modifiers });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      await sleep(80);
    },
    /** A click with modifier keys held (CDP bits: Alt 1, Ctrl 2, Shift 8). */
    async clickMod(x, y, modifiers, gap = 260) {
      await D.move(x, y, modifiers);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers });
      await sleep(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers });
      await sleep(gap);
    },
    async dblclick(x, y, modifiers = 0) {
      await D.move(x, y, modifiers);
      for (const clickCount of [1, 2]) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount, modifiers });
        await sleep(30);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount, modifiers });
        await sleep(70);
      }
      await sleep(250);
    },
    async wheel(x, y, deltaY, modifiers = 0) {
      await D.move(x, y, modifiers);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers });
      await sleep(300);
    },
    /** Anchor `id` of a drawing of the state (viewport px). */
    handle(d, id) {
      const h = d.handles.find((x) => x.id === id);
      if (!h) throw new Error(`${d.tool} has no anchor ${id}: ${JSON.stringify(d.handles)}`);
      return h;
    },
    /** View of chart-1: scroll position in bars, bar spacing, the times on the pane's edges. */
    view: () => cdp.eval(`(() => { const c = __t.chart('chart-1'); return { scroll: c.scroll, spacing: c.view.barSpacing, range: c.timeRange, panes: c.panes, layout: c.paneLayout, def: c.defaultView }; })()`),
    async chord(key, code, keyCode, modifiers) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
      await sleep(200);
    },
    /** A point of the main pane from fractions of its size. */
    async at(fx, fy) {
      const s = await D.state();
      return { x: Math.round(s.pane.left + s.pane.width * fx), y: Math.round(s.pane.top + s.pane.height * fy) };
    },
    /** Whether the main series is under a viewport point: a right click there opens the series' menu, not the chart's. */
    onSeries: (x, y) => cdp.eval(`window.__openview.onSeries('chart-1', ${x}, ${y})`),
    /** A point of the pane near these fractions with no bar of the main series under it. */
    async emptyAt(fx, fy) {
      for (const dy of [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.3, -0.3]) {
        const y = fy + dy;
        if (y < 0.12 || y > 0.94) continue;
        const p = await D.at(fx, y);
        if (!(await D.onSeries(p.x, p.y))) return p;
      }
      throw new Error(`every point around ${fx}, ${fy} of the pane is on the series`);
    },
    /** A point on a bar of the main series, in the column of the pane at this fraction of its width. */
    async seriesAt(fx) {
      const s = await D.state();
      const x = Math.round(s.pane.left + s.pane.width * fx);
      let first = null;
      for (let y = Math.round(s.pane.top + 70); y < s.pane.top + s.pane.height - 30; y += 2) {
        const on = await D.onSeries(x, y);
        if (on && first === null) first = y;
        if (!on && first !== null) return { x, y: Math.round((first + y - 2) / 2) };
      }
      if (first !== null) return { x, y: first };
      throw new Error(`no bar of the series in the column at ${fx} of the pane`);
    },
    /** Pick a tool through its group's flyout, as a user does. */
    async pick(group, tool) {
      await cdp.eval(`__t.click('${sel('drawing-group-arrow', `[data-group="${group}"]`)}')`);
      const row = sel('drawing-flyout-item', `[data-tool="${tool}"]`);
      await cdp.waitFor(`__t.count('${row}') === 1`, 4000, `${tool} in the ${group} flyout`);
      await cdp.eval(`__t.click('${row}')`);
      await D.wait(`d.tool === '${tool}'`, `${tool} to be the active tool`, 4000);
      await sleep(120);
    },
    /** Draw a tool that takes `n` clicks; returns the clicked points. */
    async place(group, tool, fractions) {
      await D.pick(group, tool);
      const points = [];
      for (const [fx, fy] of fractions) {
        const p = await D.at(fx, fy);
        points.push(p);
        await D.click(p.x, p.y);
      }
      return points;
    },
    /** Remove every drawing through the toolbar's remove menu. */
    async clear() {
      const s = await D.state();
      if (!s || s.count === 0) return;
      await cdp.eval(`__t.click('${sel('remove-drawings')}')`);
      await cdp.waitFor(`__t.count('${sel('remove-menu-drawings')}') === 1`, 4000, 'the remove menu');
      await cdp.eval(`__t.click('${sel('remove-menu-drawings')}')`);
      await D.wait('d.count === 0', 'the drawings to be removed');
    },
    rect: (selector) =>
      cdp.eval(`(() => { const el = document.querySelector(${js(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; })()`),
    setValue: (selector, text) =>
      cdp.eval(
        `(() => { const el = document.querySelector(${js(selector)}); if (!el) throw new Error('not found: ' + ${js(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`
      ),
    /** Middle of a drawing's first two anchors: a point on a line, inside a shape. */
    middle(d) {
      const a = d.px[0];
      const b = d.px[1] || a;
      return { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
    },
    saved: (symbol) => cdp.eval(`(() => { try { return JSON.parse(localStorage.getItem('openview_drawings_v2_${symbol}') || 'null'); } catch (e) { return null; } })()`),
  };
  return { D, CTRL, ALT, SHIFT };
}
