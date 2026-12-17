import { pageSeed, startAlertsService, stopAlertsService } from '../box.mjs';
import { sel, js } from '../config.mjs';

export async function workspaceSteps({ step, cdp, D, CTRL, SHIFT, shot, reload, openDevice, on, setGrid }) {
  const undo = () => D.chord('z', 'KeyZ', 90, CTRL);
  // The left rail remembers a flyout pick across reloads. Leave the initial tool for the drawing suite.
  const restoreLineTool = async () => {
    await D.pick('lines', 'trendLine');
    await cdp.key('Escape', 'Escape', 27);
    await D.wait('!d.tool', 'trend line ready on the rail');
  };
  await step('workspace history: toolbar and keyboard share drawing, study and settings edits', async () => {
    const click = id => cdp.eval(`__t.click('${sel(id)}')`);
    const button = name => `button[aria-label="${name}"]`;
    const press = async name => {
      await cdp.waitFor(`document.querySelector('${button(name)}')?.disabled === false`, 3000, `${name} enabled`);
      await cdp.eval(`__t.click('${button(name)}')`);
    };
    const study = `__t.count('${sel('legend-indicator', '[data-type="CCI"]')}')`;
    const prices = `/O\\s*[\\d,.]+.*H\\s*[\\d,.]+/s.test(__t.text('${sel('legend-ohlc')}') || '')`;
    await D.clear();
    await D.place('lines', 'hLine', [[0.45, 0.45]]);
    await D.wait('d.count === 1', 'one line');
    await press('Undo');
    await D.wait('d.count === 0', 'toolbar undo');
    await D.chord('z', 'KeyZ', 90, CTRL + SHIFT);
    await D.wait('d.count === 1', 'redo by key');
    await click('open-indicators');
    await cdp.waitFor(`__t.count('${sel('indicator-search')}')`, 4000, 'indicator dialog');
    await cdp.eval(`__t.type('${sel('indicator-search')}', 'cci')`);
    await undo();
    await D.wait('d.count === 1', 'typing leaves history alone');
    await cdp.eval(`__t.type('${sel('indicator-search')}', 'cci')`);
    const row = sel('indicator-row', '[data-type="CCI"]');
    await cdp.waitFor(`__t.count('${row}')`, 4000, 'CCI');
    await cdp.eval(`__t.click('${row} ${sel('indicator-add')}')`);
    await cdp.eval(`__t.click('${sel('indicators-dialog')} ${sel('modal-close')}')`);
    await cdp.waitFor(`${study} === 1 && ${prices}`, 4000, 'study and OHLC');
    await click('open-settings');
    await cdp.waitFor(`__t.count('${sel('chart-settings')}')`, 4000, 'settings');
    await click('chart-settings-tab-status');
    await click('cs-ohlc');
    await click('chart-settings-ok');
    await cdp.waitFor(`!(${prices})`, 4000, 'OHLC off');
    await undo();
    await cdp.waitFor(`${prices} && ${study} === 1`, 4000, 'only settings undone');
    await press('Undo');
    await cdp.waitFor(`${study} === 0`, 4000, 'study undone');
    await D.wait('d.count === 1', 'line remains');
    await press('Redo');
    await cdp.waitFor(`${study} === 1`, 4000, 'study restored');
    await shot('workspace-redo');
    await undo();
    await undo();
    await D.wait('d.count === 0', 'line undone last');
    await D.place('lines', 'hLine', [[0.4, 0.55]]);
    await cdp.waitFor(`document.querySelector('${button('Redo')}').disabled`, 3000, 'new edit clears redo');
    await undo();
    await D.wait('d.count === 0', 'new line undone');
    await reload(`${prices} && ${study} === 0 && __t.chart('chart-1').drawing.count === 0`, 'edits stay undone');
    await restoreLineTool();
    return 'shared order, typing, redo invalidation, persisted undo';
  });

  await step('workspace isolation: switching symbols and grids isolates edits, accepted indicator previews group', async () => {
    const click = selector => cdp.eval(`__t.click('${selector}')`);
    const enabled = state => cdp.waitFor(`document.querySelector('button[aria-label="Undo"]').disabled === ${!state}`, 4000, `undo enabled ${state}`);
    const market = async (id, count) => {
      await click(sel('wl-row', `[data-symbol="${id}"]`));
      await cdp.waitFor(`__t.chart('chart-1').symbol === '${id}' && __t.chart('chart-1').bars > 100 && __t.chart('chart-1').drawing.count === ${count}`, 40000, `switch to ${id}`);
    };
    await D.place('lines', 'hLine', [[0.45,0.35]]);
    await enabled(true);
    await market('ETHUSDT', 0);
    await enabled(false);
    await undo();
    await market('BTCUSDT', 1);
    await enabled(true);
    const rects = await setGrid('1x2', 2);
    const focus = async i => {
      const p = rects[i];
      await D.click(Math.round(p.x + p.w * 0.6), Math.round(p.y + p.h * 0.6));
      await cdp.waitFor(`document.querySelectorAll('${sel('chart-panel')}')[${i}].getAttribute('data-focused') === 'true'`, 6000, `chart ${i+1} active`);
    };
    await focus(1);
    await enabled(false);
    await undo();
    await D.wait('d.count === 1', 'line on first chart retained');
    await focus(0);
    await enabled(true);
    await undo();
    await D.wait('d.count === 0', 'BTC line undone');
    await setGrid('1x1', 1);
    await click(sel('open-indicators'));
    const row = sel('indicator-row', '[data-type="RSI"]');
    await cdp.waitFor(`__t.count('${sel('indicator-search')}')`, 4000, 'study search');
    await cdp.eval(`__t.type('${sel('indicator-search')}', 'relative strength')`);
    await cdp.waitFor(`__t.count('${row}')`, 4000, 'RSI');
    await click(`${row} ${sel('indicator-add')}`);
    await click(`${sel('indicators-dialog')} ${sel('modal-close')}`);
    const legend = sel('legend-indicator', '[data-type="RSI"]');
    const length = n => cdp.waitFor(`(__t.text('${legend}') || '').replace(/\\s+/g,' ').includes('RSI ${n} close')`, 5000, `RSI ${n}`);
    await length(14);
    await click(`${legend} ${sel('legend-settings')}`);
    const field = `${sel('indicator-settings')} ${sel('settings-input')}`;
    await cdp.waitFor(`__t.count('${field}')`, 4000, 'settings input');
    for (const n of [18, 22]) {
      await cdp.eval(`__t.type('${field}', '${n}')`);
      await click(sel('settings-tab-style'));
      await length(n);
      await click(sel('settings-tab-inputs'));
    }
    await click(sel('settings-ok'));
    await length(22);
    await undo();
    await length(14);
    await D.chord('y','KeyY',89,CTRL);
    await length(22);
    await shot('workspace-scope');
    await undo();
    await undo();
    await cdp.waitFor(`__t.count('${legend}') === 0`, 5000, 'study removed');
    await restoreLineTool();
    return 'symbol, grid, RSI 14 → 18 → 22 in one step and Ctrl+Y';
  });

  await step('workspace sync: two offline charts merge same-symbol edits, delete, undo and reload', async () => {
    const synced = () => cdp.waitFor(`__openview.sync().status === 'synced' && !__openview.sync().dirty.length`, 60000, 'sync to settle');
    const line = async y => {
      await D.place('lines', 'hLine', [[0.45, y]]);
      const state = await D.wait('d.selected && !d.tool', 'new line selected');
      return state.list.find(item => item.id === state.selected);
    };
    await D.clear();
    const removed = await line(0.35);
    const moved = await line(0.65);
    await synced();
    const other = await openDevice('workspace-peer');
    try {
      await other.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: pageSeed() });
      await other.start();
      await on(other, async () => {
        await cdp.waitFor(`window.__t && __t.chart('chart-1')?.bars > 100`, 45000, 'second chart');
        await D.wait('d.count === 2', 'shared starting point');
        await synced();
      });
      let local, peer, price;
      await stopAlertsService(true);
      try {
        await D.chord('ArrowUp', 'ArrowUp', 38, 0);
        const changed = await D.wait(`d.list[1].points[0].price > ${moved.points[0].price}`, 'first device moves second line');
        price = changed.list[1].points[0].price;
        local = await line(0.78);
        peer = await on(other, async () => {
          const first = (await D.state()).list.find(item => item.id === removed.id);
          const at = await D.at(0.7, 0.35);
          await D.click(at.x, Math.round(first.px[0].y));
          await D.wait(`d.selected === ${js(removed.id)}`, 'second device selects first line');
          await cdp.key('Delete', 'Delete', 46);
          await D.wait('d.count === 1', 'first line deleted');
          return line(0.22);
        });
        await cdp.waitFor(`__openview.sync().status === 'offline'`, 30000, 'offline edits buffered');
      } finally {
        await startAlertsService();
      }
      const merged = `d.count === 3 && d.list.some(x => x.id === ${js(moved.id)} && x.points[0].price === ${price}) && d.list.some(x => x.id === ${js(local.id)}) && d.list.some(x => x.id === ${js(peer.id)})`;
      const both = async fn => { await fn(); await on(other, fn); };
      await both(async () => { await D.wait(merged, 'both adds and move, no resurrection', 60000); await synced(); });
      await shot('workspace-merged');
      await D.chord('z', 'KeyZ', 90, CTRL);
      const undone = `d.count === 2 && d.list.some(x => x.id === ${js(peer.id)}) && d.list.some(x => x.id === ${js(moved.id)} && x.points[0].price === ${price})`;
      await both(async () => { await D.wait(undone, 'undo preserves peer edit', 30000); await synced(); });
      await both(async () => {
        await reload('true', 'reload synced document');
        await D.wait(undone, 'only surviving lines after reload');
      });
    } finally {
      await other.close();
      await D.clear();
      await restoreLineTool();
    }
    return 'distinct additions, move, deletion, local inverse and both reloads';
  });
}
