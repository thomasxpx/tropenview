import { alertsApi, alertsList, alertsLog } from '../box.mjs';
import { js, sel, sleep } from '../config.mjs';

/** The alert editor, the Alerts widget and the throw-away service's record of what it sent. */
export function alertHelpers(ctx) {
  const { cdp, vp } = ctx;
  // --- alerts helpers ---------------------------------------------------------------
  const AL = {
    /** Rows of the Alerts tab as shown. */
    rows: () =>
      cdp.eval(
        `Array.from(document.querySelectorAll('${sel('alert-row')}')).map((r) => ({ id: r.getAttribute('data-id'), status: r.getAttribute('data-status'), title: r.querySelector('${sel('alert-row-title')}').innerText.trim(), text: r.innerText.replace(/\\s*\\n\\s*/g, ' | ') }))`
      ),
    row: async (title) => (await AL.rows()).find((r) => r.title === title) || null,
    /** Clicks a button of the row with this title. */
    act: (title, button) =>
      cdp.eval(
        `(() => { const row = Array.from(document.querySelectorAll('${sel('alert-row')}')).find((r) => r.querySelector('${sel('alert-row-title')}').innerText.trim() === ${js(title)}); if (!row) throw new Error('no alert row titled ' + ${js(title)}); const b = row.querySelector('[data-testid="' + ${js(button)} + '"]'); if (!b) throw new Error('the row has no ' + ${js(button)}); b.click(); return true; })()`
      ),
    /** Opens one of the dialog's dropdowns and returns its rows. */
    async options(testId) {
      await cdp.eval(`__t.click('${sel(testId)}')`);
      await cdp.waitFor(`__t.count('${sel(`${testId}-menu`)}') === 1`, 3000, `the ${testId} menu`);
      return cdp.eval(`Array.from(document.querySelectorAll('${sel(`${testId}-menu`)} ${sel('select-option')}')).map((b) => b.innerText.trim())`);
    },
    async pick(testId, label) {
      if (!(await cdp.eval(`__t.count('${sel(`${testId}-menu`)}') === 1`))) await AL.options(testId);
      await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('${sel(`${testId}-menu`)} ${sel('select-option')}')).find((x) => x.innerText.trim() === ${js(label)}); if (!b) throw new Error('no option ' + ${js(label)}); b.click(); return true; })()`);
      await cdp.waitFor(`__t.count('${sel(`${testId}-menu`)}') === 0`, 3000, `the ${testId} menu to close`);
    },
    chats: () =>
      cdp.eval(
        `Array.from(document.querySelectorAll('${sel('alert-chat')}')).map((r) => ({ id: r.getAttribute('data-chat-id'), checked: r.getAttribute('data-checked') === 'true', text: r.innerText.replace(/\\s*\\n\\s*/g, ' | ') }))`
      ),
    error: () => cdp.eval(`(document.querySelector('${sel('alert-error')}') || {}).innerText || ''`),
    canSave: () => cdp.eval(`!document.querySelector('${sel('alert-create')}').disabled`),
    /** Opens the editor for a new alert: through the toolbar's Alert button, or the widget's + (`alerts-create`). */
    async open(button = 'open-alerts') {
      await cdp.eval(`__t.click('${sel(button)}')`);
      await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 1 && document.querySelector('${sel('alert-price')}').value !== ''`, 8000, 'the alert dialog with the current price in it');
    },
    /** Waits until the row with this title satisfies `test`; returns it. */
    async waitRow(title, test, label, timeout = 6000) {
      const until = Date.now() + timeout;
      for (;;) {
        const row = await AL.row(title);
        if (row && test(row)) return row;
        if (Date.now() > until) throw new Error(`${label}: the row "${title}" reads ${js(row)}`);
        await sleep(150);
      }
    },
    /** The fields of the open editor. */
    fields: () =>
      cdp.eval(
        `(() => { const d = document.querySelector('${sel('alert-dialog')}'); const q = (id) => d.querySelector('[data-testid="' + id + '"]'); return { title: d.querySelector('h2').innerText.trim(), labels: Array.from(d.querySelectorAll('${sel('alert-field-label')}')).map((e) => e.innerText.trim()), current: q('alert-current').innerText.trim(), price: q('alert-price').value, condition: q('alert-condition').getAttribute('data-value'), trigger: q('alert-trigger').getAttribute('data-value'), triggers: Array.from(q('alert-trigger').querySelectorAll('button')).map((b) => b.innerText.trim()), about: q('alert-trigger-about').innerText.trim(), expiration: q('alert-expiration').getAttribute('data-value'), date: q('alert-expiration-date') ? q('alert-expiration-date').value : null, name: q('alert-name').value, message: q('alert-message').value, submit: q('alert-create').innerText.trim() }; })()`
      ),
    /** Starts recording the notices (toasts) and the alert sounds of the page; `heard` reads them. */
    listen: () =>
      cdp.eval(
        `(() => { if (window.__toastLog) { window.__toastLog.length = 0; window.__beeps = 0; return true; } window.__toastLog = []; window.__beeps = 0; const seen = new WeakSet(); const scan = () => document.querySelectorAll('${sel('toast')}').forEach((t) => { if (!seen.has(t)) { seen.add(t); window.__toastLog.push(t.innerText.trim()); } }); new MutationObserver(scan).observe(document.body, { childList: true, subtree: true }); scan(); window.__toastLog.length = 0; const AC = window.AudioContext || window.webkitAudioContext; if (AC) { const make = AC.prototype.createOscillator; AC.prototype.createOscillator = function () { window.__beeps++; return make.apply(this, arguments); }; } return true; })()`
      ),
    heard: () => cdp.eval(`({ toasts: window.__toastLog || [], beeps: window.__beeps || 0 })`),
    said: (text, label) => cdp.waitFor(`(window.__toastLog || []).includes(${js(text)})`, 6000, label || `the notice "${text}"`),
    async save() {
      await sleep(150);
      await cdp.eval(`__t.click('${sel('alert-create')}')`);
      await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 0`, 8000, `the alert dialog to close after saving (it says: ${await AL.error()})`);
    },
    /** A confirmation dialog of the panel: its title and text, then the button. */
    async confirm(title, ok = true) {
      await cdp.waitFor(`__t.count('${sel('alerts-confirm')}') === 1`, 3000, `the "${title}" confirmation`);
      const shown = await cdp.eval(`(() => { const d = document.querySelector('${sel('alerts-confirm')}'); return { title: d.querySelector('h2').innerText.trim(), text: d.querySelector('p').innerText.trim() }; })()`);
      if (shown.title !== title) throw new Error(`the confirmation is titled "${shown.title}", TradingView's is "${title}"`);
      if (ok) await cdp.eval(`__t.click('${sel('alerts-confirm-ok')}')`);
      else await cdp.key('Escape', 'Escape', 27);
      await cdp.waitFor(`__t.count('${sel('alerts-confirm')}') === 0`, 3000, 'the confirmation to close');
      return shown.text;
    },
    async menu(item) {
      await cdp.eval(`__t.click('${sel('alerts-menu-button')}')`);
      await cdp.waitFor(`__t.count('${sel('alerts-menu')}') === 1`, 3000, 'the alerts menu');
      await cdp.eval(`__t.click('${sel(item)}')`);
    },
    /** Waits until the service's list satisfies `test`; returns the list. */
    async service(test, label, timeout = 15000) {
      const until = Date.now() + timeout;
      let list = [];
      for (;;) {
        list = await alertsList();
        if (test(list)) return list;
        if (Date.now() > until) throw new Error(`the service never had ${label}: ${js(list.map((a) => ({ name: a.name, symbol: a.symbol, condition: a.condition, value: a.value, trigger: a.trigger, status: a.status, stopReason: a.stopReason, fireCount: a.fireCount, chats: a.chats })))}`);
        await sleep(250);
      }
    },
  };

  const sidePanel = () => cdp.eval(`(() => { const p = document.querySelector('${sel('right-panel')}'); return p ? p.getAttribute('data-panel') : null; })()`);
  /** Opens the Alerts widget and waits until it is connected to the service; returns the panel that was open. */
  const openAlertsPanel = async () => {
    const before = await sidePanel();
    if (before !== 'alerts') {
      if (vp.mobile) {
        if (before === null) await cdp.eval(`__t.click('${sel('watchlist-toggle')}')`);
        await cdp.waitFor(`__t.count('${sel('panel-tab-alerts')}') === 1`, 5000, 'the side sheet');
        await cdp.eval(`__t.click('${sel('panel-tab-alerts')}')`);
      } else {
        await cdp.eval(`__t.click('${sel('rail-alerts')}')`);
      }
    }
    await cdp.waitFor(`(() => { const l = document.querySelector('${sel('alerts-list')}'); return !!l && l.getAttribute('data-status') === 'online'; })()`, 10000, 'the Alerts widget, connected to the service');
    return before;
  };
  /** Puts the side panel back to what it was. */
  const closeAlertsPanel = async (before) => {
    if ((await sidePanel()) !== 'alerts' || before === 'alerts') return;
    if (vp.mobile) await cdp.eval(`__t.click('${sel('alerts-close')}')`);
    else await cdp.eval(`__t.click('${sel(before ? `rail-${before}` : 'rail-alerts')}')`);
    await cdp.waitFor(`(() => { const p = document.querySelector('${sel('right-panel')}'); return (p ? p.getAttribute('data-panel') : null) === ${js(vp.mobile ? null : before)}; })()`, 3000, 'the side panel back as it was');
  };
  const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** A price as the alerts print it (formatAlertNumber). */
  const alertNumber = (v, decimals) => v.toLocaleString('en-US', { maximumFractionDigits: decimals ?? (Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 4 : Math.abs(v) >= 0.01 ? 6 : 10), useGrouping: true });
  /** The last message the check's service noted for a dry-run chat (it logs the text it would have sent). */
  const lastDryRun = (chat, containing) => {
    const line = alertsLog.findLast((l) => l.includes(`telegram dry-run chat=${chat} text=`) && l.includes(containing));
    return line ? JSON.parse(line.slice(line.indexOf(' text=') + 6)) : null;
  };
  const firesName = 'Check fires now';
  const editedName = 'Edited by the check';
  const quietTitle = 'BTCUSDT Crossing 999,999';
  /** Waits until the service's own account of what it watches satisfies `test`. */
  const healthUntil = async (test, label, timeout = 30000) => {
    const until = Date.now() + timeout;
    for (;;) {
      const h = await alertsApi('GET', '/api/health');
      if (test(h)) return h;
      if (Date.now() > until) throw new Error(`${label}: ${js({ watching: h.watching, feeds: h.feeds })}`);
      await sleep(300);
    }
  };
  const feedLive = (h, name, since = 0) => {
    const feed = h.feeds.find((x) => x.name === name);
    return !!feed && feed.connected && feed.symbols === 1 && feed.lastMessageAt > since;
  };
  return {
    sidePanel, openAlertsPanel, AL, firesName, alertNumber, lastDryRun, esc, quietTitle, healthUntil, editedName,
    closeAlertsPanel, feedLive,
  };
}
