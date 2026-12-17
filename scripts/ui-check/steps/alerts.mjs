import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  alertsApi, alertsDir, alertsList, alertsProc, alertsReset, startAlertsService, stopAlertsService,
} from '../box.mjs';
import { BASE, GATE_MODE, js, sel, sleep } from '../config.mjs';

/**
 * Alerts: TradingView's alert editor with its Telegram chats and the Alerts widget, against the throw-away service
 * (see startAlertsService): real prices from the exchanges' sockets, and no message to anyone.
 */
export async function alertSteps(ctx) {
  const {
    sidePanel, step, cdp, openAlertsPanel, AL, firesName, D, shot, grabText, alertNumber, lastDryRun, esc, quietTitle,
    healthUntil, editedName, closeAlertsPanel, feedLive, reload, navigate, vp,
  } = ctx;
  const panelBefore = await sidePanel();

  await step("alerts: TradingView's alert editor (Condition with its operators, Trigger, Expiration, Alert name, Message, Notifications); Telegram chats: the default one is ticked, a chat Telegram does not know is refused in the Bot API's words, a checked one is added; the alert is kept by the service on the box", async () => {
    const chart = await cdp.eval(`__t.chart('chart-1')`);
    if (chart.symbol !== 'BTCUSDT') throw new Error(`the chart is on ${chart.symbol}; the alert steps are written for BTCUSDT`);
    await openAlertsPanel();
    const empty = ((await cdp.eval(`__t.text('${sel('alerts-empty')}')`)) || '').trim();
    if (!/^Alerts notify you instantly when your conditions are met\. Create one to get started\./.test(empty)) throw new Error(`the empty Alerts widget reads "${empty}"`);
    await AL.listen();
    await AL.open(vp.mobile ? 'alerts-create' : 'open-alerts');
    const f = await AL.fields();
    if (f.title !== 'Create alert on BTCUSDT' || f.submit !== 'Create') throw new Error(`the editor is titled "${f.title}" with the button "${f.submit}"`);
    if (js(f.labels) !== js(['Condition', 'Trigger', 'Expiration', 'Alert name', 'Message', 'Notifications'])) throw new Error(`the editor's sections: ${js(f.labels)}`);
    const current = Number(f.current.replace(/,/g, ''));
    if (!(current > 0) || Math.abs(Number(f.price) / current - 1) > 0.01) throw new Error(`the editor opens at ${f.price} while the price is ${f.current}`);
    if (f.condition !== 'cross' || f.trigger !== 'once' || f.expiration !== 'open' || f.name !== '' || f.message !== '') throw new Error(`a new alert starts with ${js(f)}`);
    if (js(f.triggers) !== js(['Once only', 'Every time', 'Once per bar', 'Once per bar close']) || f.about !== 'Triggers once when condition is met') throw new Error(`triggers: ${js(f.triggers)}, "${f.about}"`);

    // Condition: TradingView's operators in its order; the ones that need bar history say they are not available.
    const conditions = await AL.options('alert-condition');
    const wantConditions = ['Crossing', 'Crossing Up', 'Crossing Down', 'Greater Than', 'Less Than', 'Entering Channel', 'Exiting Channel', 'Inside Channel', 'Outside Channel', 'Moving Up', 'Moving Down', 'Moving Up %', 'Moving Down %'];
    if (js(conditions) !== js(wantConditions)) throw new Error(`conditions: ${js(conditions)}`);
    await AL.pick('alert-condition', 'Moving Up %');
    await AL.said('Moving Up % alerts are not available in OpenView yet.');
    if ((await AL.fields()).condition !== 'cross') throw new Error('a condition that is not available was selected');
    // A channel has two bounds, and TradingView's words when they are crossed.
    await AL.pick('alert-condition', 'Entering Channel');
    await cdp.waitFor(`__t.count('${sel('alert-price-lower')}') === 1`, 3000, 'the lower bound of a channel');
    await cdp.eval(`__t.type('${sel('alert-price')}', '5')`);
    await cdp.eval(`__t.type('${sel('alert-price-lower')}', '10')`);
    await cdp.waitFor(`document.querySelector('${sel('alert-error')}').innerText.trim() === 'Upper bound price value must be greater than lower bound price value'`, 3000, "TradingView's words for crossed channel bounds");
    if (await AL.canSave()) throw new Error('a channel with crossed bounds can be saved');
    // Trigger and expiration.
    await cdp.eval(`__t.click('${sel('alert-trigger-bar_close')}')`);
    const aboutClose = (await AL.fields()).about;
    if (!/^Triggers every time condition is met at bar close \(\d+ \w+ bars\)$/.test(aboutClose)) throw new Error(`Once per bar close is explained as "${aboutClose}"`);
    await cdp.eval(`__t.click('${sel('alert-trigger-once')}')`);
    const expirations = await AL.options('alert-expiration');
    if (js(expirations) !== js(['Open-ended', 'End of day', '1 week', '1 month', 'Custom date'])) throw new Error(`expirations: ${js(expirations)}`);
    await AL.pick('alert-expiration', 'Open-ended');
    // The alert of this step: the price is above 0.0001 at the first price the service sees.
    await AL.pick('alert-condition', 'Greater Than');
    await cdp.waitFor(`__t.count('${sel('alert-price-lower')}') === 0`, 3000, 'one value again');
    await cdp.eval(`__t.type('${sel('alert-price')}', '0.0001')`);

    // Telegram: the default chat is there and ticked; the check's service names it and marks it as dry-run.
    const chatRows = `Array.from(document.querySelectorAll('${sel('alert-chat')}')).map((r) => ({ id: r.getAttribute('data-chat-id'), checked: r.getAttribute('data-checked') === 'true', text: r.innerText.replace(/\\s*\\n\\s*/g, ' | ') }))`;
    let chats = await cdp.waitFor(`(() => { const rows = ${chatRows}; return rows.length === 1 && /Test chat/.test(rows[0].text) ? rows : null; })()`, 6000, 'the default chat with its name from the service');
    if (chats[0].id !== '0' || !chats[0].checked || !/\bdefault\b/.test(chats[0].text) || !/dry run/.test(chats[0].text)) throw new Error(`the default chat row: ${js(chats[0])}`);
    const section = await cdp.eval(`document.querySelector('${sel('alert-telegram')}').innerText`);
    // How a chat is added: the bot must be able to write there, and the six digit check it writes there proves the chat is the person's.
    if (!/^Telegram\s/.test(section) || !/add @\w+ to it; then enter its chat id here\. @\w+ writes a six digit check into the chat, and typing it here proves the chat is yours\./.test(section.replace(/\s+/g, ' '))) throw new Error(`the Telegram section reads ${js(section.slice(0, 600))}`);
    // Not a chat id.
    await cdp.eval(`__t.type('${sel('alert-chat-input')}', 'my group')`);
    await cdp.eval(`__t.click('${sel('alert-chat-add')}')`);
    await cdp.waitFor(`/^A chat id is a number/.test((document.querySelector('${sel('alert-chat-error')}') || {}).innerText || '')`, 3000, 'the refusal of a text that is no chat id');
    // A chat Telegram does not know: the service asks the Bot API (getChat: nothing is sent) and its words are shown.
    // "Telegram could not be reached" is the box's network (a DNS failure now and then), not an answer: Add again.
    let refusal = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await sleep(4000);
      await cdp.eval(`__t.type('${sel('alert-chat-input')}', '-1')`);
      await cdp.eval(`__t.click('${sel('alert-chat-add')}')`);
      refusal = await cdp.waitFor(`(() => { const e = document.querySelector('${sel('alert-chat-error')}'); const t = e ? e.innerText.trim() : ''; return t && !/^A chat id is/.test(t) ? t : null; })()`, 40000, "Telegram's answer about chat -1");
      if (!/could not be reached/.test(refusal)) break;
    }
    if (!/chat not found/i.test(refusal)) throw new Error(`chat -1 was refused with "${refusal}"; the Bot API says "Bad Request: chat not found"`);
    if ((await AL.chats()).length !== 1) throw new Error('a refused chat was added to the list');
    // A chat that passes the check is added, ticked.
    await cdp.eval(`__t.type('${sel('alert-chat-input')}', '1234567890')`);
    await cdp.eval(`__t.click('${sel('alert-chat-add')}')`);
    chats = await cdp.waitFor(`(() => { const rows = ${chatRows}; return rows.length === 2 ? rows : null; })()`, 10000, 'the added chat');
    if (chats[1].id !== '1234567890' || !chats[1].checked || (await cdp.eval(`document.querySelector('${sel('alert-chat-input')}').value`)) !== '') throw new Error(`after adding a chat: ${js(chats)}`);
    const tick = `document.querySelector('${sel('alert-chat', '[data-chat-id="1234567890"]')} ${sel('alert-chat-check')}').click()`;
    await cdp.eval(tick);
    await sleep(100);
    if ((await AL.chats())[1].checked) throw new Error('the chat stays ticked after a click on its box');
    await cdp.eval(tick);
    await sleep(100);
    if (!(await AL.chats())[1].checked) throw new Error('the chat is not ticked again');

    // Name, message, and the line Telegram will get.
    await cdp.eval(`__t.type('${sel('alert-name')}', ${js(firesName)})`);
    await D.setValue(sel('alert-message'), 'sent by ui-check');
    const preview = (await cdp.waitFor(`(() => { const t = document.querySelector('${sel('alert-preview')}').innerText; return /sent by ui-check/.test(t) ? t : null; })()`, 3000, 'the preview of the message')).trim();
    if (!/^Check fires now\n🔔 BTCUSDT \(Binance\) greater than 0\.0001 — now [\d,]+(\.\d+)? · \d\d:\d\d UTC\nsent by ui-check$/.test(preview)) throw new Error(`the preview of the Telegram message reads ${js(preview)}`);
    const box = await cdp.eval(
      `(() => { const d = document.querySelector('${sel('alert-dialog')}'); const r = d.getBoundingClientRect(); const b = document.querySelector('${sel('alert-create')}').getBoundingClientRect(); const body = d.querySelector('form > div'); return { w: Math.round(r.width), top: Math.round(r.top), bottom: Math.round(r.bottom), create: { right: Math.round(b.right), bottom: Math.round(b.bottom) }, overflowX: body.scrollWidth - body.clientWidth, vw: innerWidth, vh: innerHeight }; })()`
    );
    if (box.create.right > box.vw || box.create.bottom > box.vh || box.bottom > box.vh || box.top < 0 || box.overflowX > 1) throw new Error(`the editor does not fit the window: ${js(box)}`);
    if (box.w !== (vp.mobile ? vp.width : 520)) throw new Error(`the editor is ${box.w}px wide`);
    await shot('alert-dialog');
    await cdp.eval(`document.querySelector('${sel('alert-telegram')}').scrollIntoView({ block: 'end' })`);
    await sleep(150);
    await shot('alert-dialog-telegram');
    await grabText();
    await AL.save();
    await AL.said('Alert created on BTCUSDT.');
    const [saved] = await AL.service((list) => list.length === 1 && list[0].name === firesName, 'the alert of the dialog');
    const want = { symbol: 'BTCUSDT', ticker: 'BTCUSDT', exchange: 'Binance', interval: chart.interval, condition: 'greater', value: 0.0001, value2: null, trigger: 'once', expiresAt: null, message: 'sent by ui-check', chats: ['0', '1234567890'] };
    for (const [key, value] of Object.entries(want)) if (js(saved[key]) !== js(value)) throw new Error(`the service has ${key} = ${js(saved[key])}, the dialog said ${js(value)}`);
    return `"${f.title}" at ${f.price}; ${conditions.length} conditions and 4 triggers in TradingView's words; chat -1: "${refusal}"; saved as ${saved.id} for chats ${saved.chats.join(', ')} (${chats[0].text})`;
  });

  await step('alerts: the service fires it from the live price within seconds; this tab gets the notice and one sound; the row reads Triggered with the price and what Telegram answered for each chat; the Log tab has the trigger; the message is the short line with the link back to the symbol', async () => {
    const t0 = Date.now();
    const [fired] = await AL.service(
      (list) => list.length === 1 && list[0].fireCount === 1 && list[0].status === 'stopped' && list[0].deliveries.length === 2 && list[0].deliveries.every((d) => d.ok !== null),
      'the alert triggered once, with its two sends answered',
      45000
    );
    if (fired.stopReason !== 'triggered' || !(fired.lastFiredPrice > 0) || !(fired.lastFiredAt > t0 - 60000)) throw new Error(`the triggered alert: ${js({ stopReason: fired.stopReason, price: fired.lastFiredPrice, at: fired.lastFiredAt })}`);
    if (!fired.deliveries.every((d) => d.ok === true && d.dryRun === true && d.messageId === undefined)) throw new Error(`the check's chats are dry-run, yet the sends read ${js(fired.deliveries)}`);
    const price = alertNumber(fired.lastFiredPrice, fired.precision);
    const notice = `Alert: ${firesName} — now ${price}`;
    await AL.said(notice, `the notice "${notice}" in the tab`);
    const heard = await AL.heard();
    if (heard.beeps !== 1) throw new Error(`the alert sound was played ${heard.beeps} times for one trigger`);
    const row = await AL.waitRow(firesName, (r) => r.status === 'triggered' && /Telegram 1234567890: dry run, nothing sent/.test(r.text), 'the row of the triggered alert');
    for (const part of ['BTCUSDT, ', 'Triggered', 'Last triggered: ', ` at ${price}`, 'Telegram 0: dry run, nothing sent', 'Telegram 1234567890: dry run, nothing sent']) {
      if (!row.text.includes(part)) throw new Error(`the row lacks "${part}": ${row.text}`);
    }
    await sleep(300);
    await shot('alerts-panel');
    await cdp.eval(`__t.click('${sel('alerts-tab-log')}')`);
    const log = await cdp.waitFor(`(() => { const rows = Array.from(document.querySelectorAll('${sel('alert-log-row')}')).map((r) => r.innerText.replace(/\\s*\\n\\s*/g, ' | ')); return rows.length ? rows : null; })()`, 3000, 'the trigger in the Log tab');
    for (const part of [firesName, `BTCUSDT Greater Than 0.0001 · BTCUSDT at ${price}`, 'sent by ui-check', 'Telegram 0: dry run, nothing sent', 'Telegram 1234567890: dry run, nothing sent']) {
      if (log.length !== 1 || !log[0].includes(part)) throw new Error(`the Log lacks "${part}": ${js(log)}`);
    }
    await shot('alerts-log');
    await grabText();
    await cdp.eval(`__t.click('${sel('alerts-tab-alerts')}')`);
    // What Telegram would have got: the check's service notes the text of a dry-run send.
    const text = lastDryRun('1234567890', firesName);
    const wanted = new RegExp(`^${esc(firesName)}\\n🔔 BTCUSDT \\(Binance\\) greater than 0\\.0001 — now ${esc(price)} · \\d\\d:\\d\\d UTC\\nsent by ui-check\\n${esc(BASE.replace(/\/+$/, ''))}/\\?symbol=BTCUSDT$`);
    if (!text || !wanted.test(text)) throw new Error(`the Telegram message reads ${js(text)}`);
    return `fired at ${price} ${((fired.lastFiredAt - t0) / 1000).toFixed(1)} s after the step began; notice "${notice}", 1 sound; row "${row.text.slice(0, 160)}"; message ${js(text)}`;
  });

  await step("alerts list as TradingView's Alerts widget: active before triggered, its status words, pause, restart, edit (the editor with the alert's fields) and delete with its confirmations; a restarted alert is watched and fires again; Delete all inactive and Clear log from the menu", async () => {
    await openAlertsPanel();
    await cdp.eval(`__t.click('${sel('alerts-tab-alerts')}')`);
    await AL.listen();
    // A second alert that will not fire: BTCUSDT crossing 999,999, once per bar close, for a week.
    await AL.open('alerts-create');
    const offered = await AL.chats();
    if (js(offered.map((c) => [c.id, c.checked])) !== js([['0', true], ['1234567890', false]])) throw new Error(`a new alert offers the chats ${js(offered)}: the default one ticked, the one added before not`);
    await cdp.eval(`__t.type('${sel('alert-price')}', '999999')`);
    await cdp.eval(`__t.click('${sel('alert-trigger-bar_close')}')`);
    await AL.pick('alert-expiration', '1 week');
    await AL.save();
    let list = await AL.service((l) => l.length === 2 && l.some((a) => a.value === 999999), 'the second alert');
    const quiet = list.find((a) => a.value === 999999);
    if (quiet.condition !== 'cross' || quiet.trigger !== 'bar_close' || quiet.name !== '' || js(quiet.chats) !== js(['0']) || Math.abs(quiet.expiresAt - Date.now() - 7 * 86400e3) > 2 * 3600e3) throw new Error(`the second alert: ${js(quiet)}`);
    await cdp.waitFor(`__t.count('${sel('alert-row')}') === 2`, 5000, 'two rows');
    let rows = await AL.rows();
    if (js(rows.map((r) => [r.title, r.status])) !== js([[quietTitle, 'active'], [firesName, 'triggered']])) throw new Error(`rows: ${js(rows.map((r) => [r.title, r.status]))}`);
    if (!/\| Active · Created: /.test(rows[0].text) || !/ · Expires /.test(rows[0].text)) throw new Error(`the active row reads "${rows[0].text}"`);
    if (!vp.mobile) {
      const count = await cdp.eval(`(() => { const b = document.querySelector('${sel('rail-alerts-count')}'); return b ? b.innerText.trim() : null; })()`);
      if (count !== '1') throw new Error(`the Alerts button counts ${count} active alerts; there is 1`);
    }
    // The service watches it: the symbol is on the Binance socket, and prices arrive.
    const watchedFrom = Date.now() - 5000;
    await healthUntil((h) => js(h.watching) === js(['BTCUSDT']) && feedLive(h, 'Binance', watchedFrom), 'the service watching BTCUSDT on the Binance socket');
    // Pause, restart.
    await AL.act(quietTitle, 'alert-row-stop');
    await AL.waitRow(quietTitle, (r) => r.status === 'manual' && /Stopped manually/.test(r.text), 'after Pause');
    list = await AL.service((l) => l.some((a) => a.id === quiet.id && a.status === 'stopped' && a.stopReason === 'manual'), 'the alert stopped manually');
    if ((await alertsApi('GET', '/api/health')).watching.length !== 0) throw new Error('a paused alert is still watched');
    await AL.act(quietTitle, 'alert-row-restart');
    await AL.waitRow(quietTitle, (r) => r.status === 'active' && /Active/.test(r.text), 'after Restart');
    // Edit: the editor opens with the alert's own fields; saving keeps the alert (same id).
    await AL.act(quietTitle, 'alert-row-edit');
    await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 1`, 3000, 'the editor');
    const edit = await AL.fields();
    if (edit.title !== 'Edit alert on BTCUSDT' || edit.submit !== 'Save' || edit.price !== '999999' || edit.condition !== 'cross' || edit.trigger !== 'bar_close' || edit.expiration !== 'custom' || !edit.date) throw new Error(`the editor of the alert: ${js(edit)}`);
    await cdp.eval(`__t.type('${sel('alert-price')}', '999998')`);
    await cdp.eval(`__t.type('${sel('alert-name')}', ${js(editedName)})`);
    await AL.save();
    await AL.said('Alert on BTCUSDT saved.');
    await AL.waitRow(editedName, (r) => r.status === 'active' && r.id === quiet.id, 'the edited row');
    list = await AL.service((l) => l.length === 2 && l.some((a) => a.id === quiet.id && a.value === 999998 && a.name === editedName && a.status === 'active'), 'the edited alert');
    // Restart on the triggered alert: it is watched again, and the price is still above its level.
    await AL.act(firesName, 'alert-row-restart');
    list = await AL.service((l) => l.some((a) => a.name === firesName && a.fireCount === 2 && a.status === 'stopped' && a.deliveries.every((d) => d.ok === true)), 'the restarted alert triggered a second time', 45000);
    await AL.waitRow(firesName, (r) => r.status === 'triggered', 'the row after its second trigger');
    await cdp.eval(`__t.click('${sel('alerts-tab-log')}')`);
    await cdp.waitFor(`__t.count('${sel('alert-log-row')}') === 2`, 5000, 'two triggers in the Log');
    await cdp.eval(`__t.click('${sel('alerts-tab-alerts')}')`);
    // Delete, with TradingView's confirmation; Escape keeps the alert.
    await AL.act(editedName, 'alert-row-delete');
    let asked = await AL.confirm('Delete this alert?', false);
    if (asked !== `Doing this will permanently delete your "${editedName}" alert.`) throw new Error(`the confirmation reads "${asked}"`);
    await sleep(200);
    if (!(await AL.row(editedName)) || (await alertsList()).length !== 2) throw new Error('Escape in the confirmation deleted the alert');
    await AL.act(editedName, 'alert-row-delete');
    await AL.confirm('Delete this alert?');
    await AL.service((l) => l.length === 1 && l[0].name === firesName, 'one alert left after the delete');
    await cdp.waitFor(`__t.count('${sel('alert-row')}') === 1`, 3000, 'one row left');
    // The menu: its rows, Delete all inactive, Clear log.
    await cdp.eval(`__t.click('${sel('alerts-menu-button')}')`);
    await cdp.waitFor(`__t.count('${sel('alerts-menu')}') === 1`, 3000, 'the alerts menu');
    const menu = await cdp.eval(`Array.from(document.querySelectorAll('${sel('alerts-menu')} [data-testid^="alerts-menu-"]')).map((b) => b.innerText.trim() + (b.disabled ? ' (off)' : ''))`);
    if (js(menu) !== js(['Create alert', 'Pause all (off)', 'Restart all inactive', 'Delete all inactive', 'Delete all alerts', 'Clear log'])) throw new Error(`the menu: ${js(menu)}`);
    await shot('alerts-menu');
    await cdp.eval(`__t.click('${sel('alerts-menu-delete-inactive')}')`);
    asked = await AL.confirm('Delete inactive alerts?');
    if (asked !== 'Doing this will permanently delete your inactive alerts.') throw new Error(`the confirmation reads "${asked}"`);
    await AL.service((l) => l.length === 0, 'no alert left');
    await cdp.waitFor(`__t.count('${sel('alert-row')}') === 0 && __t.count('${sel('alerts-empty')}') === 1`, 3000, 'the empty list');
    await AL.menu('alerts-menu-clear-log');
    asked = await AL.confirm('Clear alerts log?');
    if (asked !== 'Doing this will permanently delete all alert records from your log.') throw new Error(`the confirmation reads "${asked}"`);
    await cdp.eval(`__t.click('${sel('alerts-tab-log')}')`);
    const none = (await cdp.waitFor(`__t.text('${sel('alerts-log-empty')}')`, 3000, 'the empty log')).trim();
    if (none !== 'No alerts triggered yet! You will see a list here when they do.') throw new Error(`the empty log reads "${none}"`);
    if ((await alertsApi('GET', '/api/alerts')).log.length !== 0) throw new Error('the service still has the log');
    await cdp.eval(`__t.click('${sel('alerts-tab-alerts')}')`);
    await closeAlertsPanel(panelBefore);
    return `rows ${js(rows.map((r) => `${r.title}: ${r.status}`))}; paused, restarted, edited to 999,998 as "${editedName}" (same id), "${firesName}" restarted and fired again (2 log rows), deleted after "Delete this alert?", the rest through the menu (${menu.length} rows), log cleared`;
  });

  try {
    await closeAlertsPanel(panelBefore);
  } catch {
    /* the next step says so */
  }

  if (vp.extras) {
    /**
     * The two steps below are about a widget that finds the service again by itself. That holds only on the page
     * that was open when the service went away: a page that loaded anew meanwhile fails them, and by this name.
     */
    const pageBorn = () => cdp.eval(`performance.timeOrigin`);
    const samePage = async (born) => {
      if ((await pageBorn()) !== born) throw new Error('the page loaded anew in the middle of the step: what its widget shows says nothing about the page that lost the service');
    };

    await step("alerts: a send Telegram refuses shows the Bot API's own words on the row and in the Log (chat -1: no message reaches anyone); the chat is one the account never proved: the service refuses such an alert, and only an alert kept from before accounts brings its chat along, to the owner's account", async () => {
     let done = '';
     try {
      await alertsReset();
      const before = await openAlertsPanel();
      const born = await pageBorn();
      const spec = { symbol: 'BTCUSDT', ticker: 'BTCUSDT', exchange: 'Binance', precision: 2, interval: '15m', condition: 'greater', value: 0.0001, trigger: 'once', name: 'Refused by Telegram', chats: ['-1', '0'] };
      // No account can have the bot write to a chat it has not proved to be its own.
      const unproved = await alertsApi('POST', '/api/alerts', spec);
      if (unproved.id || !/^Chat -1 is not verified for this account/.test(unproved.error || '')) throw new Error(`an alert for a chat the account never proved: ${js(unproved)}`);
      // An alert from before accounts (the file of the service as it was then: no account on it) keeps its chats:
      // at its next start the service gives it, and them, to the owner's account.
      const made = await alertsApi('POST', '/api/alerts', { ...spec, value: 999999999, chats: ['0'] });
      if (!made.id) throw new Error(`the service refused the alert: ${js(made)}`);
      await stopAlertsService(true);
      const file = path.join(alertsDir, 'alerts.json');
      const kept = JSON.parse(readFileSync(file, 'utf8'));
      if (kept.alerts.length !== 1 || kept.alerts[0].id !== made.id || typeof kept.alerts[0].account !== 'string') throw new Error(`the file of the stopped service: ${js(kept.alerts.map((a) => [a.id, a.account]))}`);
      delete kept.alerts[0].account;
      kept.alerts[0].value = 0.0001;
      kept.alerts[0].chats = ['-1', '0'];
      writeFileSync(file, JSON.stringify(kept));
      await startAlertsService();
      // The widget finds the service again by itself (3 s after its stream broke, then 10 s later); "Refresh now" asks at once.
      const back = Date.now();
      await cdp.waitFor(`(() => { const b = document.querySelector('${sel('alerts-refresh')}'); if (b) b.click(); const l = document.querySelector('${sel('alerts-list')}'); return __t.count('${sel('alerts-offline')}') === 0 && !!l && l.getAttribute('data-status') === 'online'; })()`, 40000, 'the widget connected to the restarted service');
      const backIn = Date.now() - back;
      const [fired] = await AL.service((l) => l.length === 1 && l[0].fireCount === 1 && l[0].deliveries.every((d) => d.ok !== null), 'the alert from before accounts in the owner\'s list, triggered, both sends answered', 60000);
      const refused = fired.deliveries.find((d) => d.chatId === '-1');
      const sent = fired.deliveries.find((d) => d.chatId === '0');
      if (!refused || refused.ok !== false || !/chat not found/i.test(refused.error || '') || !sent || sent.ok !== true || !sent.dryRun) throw new Error(`the sends: ${js(fired.deliveries)}`);
      const chats = (await alertsApi('GET', '/api/alerts')).config.chats.map((c) => c.id).sort();
      if (js(chats) !== js(['-1', '0'])) throw new Error(`the owner's chats after the old alert came in: ${js(chats)}`);
      const row = await AL.waitRow('Refused by Telegram', (r) => r.status === 'triggered' && r.text.includes(`Telegram -1: ${refused.error}`), 'the row with the refusal', 20000);
      const shown = await cdp.eval(`(() => { const d = document.querySelector('${sel('alert-row')} ${sel('alert-delivery', '[data-chat-id="-1"]')}'); return { ok: d.getAttribute('data-ok'), color: getComputedStyle(d).color, text: d.innerText.trim() }; })()`);
      const up = await cdp.eval(`(() => { const d = document.querySelector('${sel('alert-row')} ${sel('alert-delivery', '[data-chat-id="0"]')}'); return getComputedStyle(d).color; })()`);
      if (shown.ok !== 'false' || shown.color === up) throw new Error(`the refusal is not set apart from a send that went through: ${js(shown)} vs ${up}`);
      await cdp.eval(`__t.click('${sel('alerts-tab-log')}')`);
      await cdp.waitFor(`(() => { const r = document.querySelector('${sel('alert-log-row')}'); return !!r && r.innerText.includes(${js(`Telegram -1: ${refused.error}`)}); })()`, 4000, 'the refusal in the Log');
      await shot('alerts-refused');
      await samePage(born);
      await cdp.eval(`__t.click('${sel('alerts-tab-alerts')}')`);
      await alertsReset();
      await cdp.waitFor(`__t.count('${sel('alert-row')}') === 0`, 4000, 'the list emptied by the service');
      await samePage(born);
      await closeAlertsPanel(before);
      done = `unproved: "${unproved.error}"; from before accounts: row "${row.text.slice(0, 200)}" (${shown.color}); the widget was back ${(backIn / 1000).toFixed(1)} s after the service`;
     } finally {
      // Whatever went wrong, the steps after this one get a running service with no alerts.
      if (!alertsProc || alertsProc.exitCode !== null) await startAlertsService();
      await alertsReset();
     }
     return done;
    });

    await step('alerts: the service restarts: the widget and the editor say it does not answer; once it is back the same alerts are there and watched again (Binance and Hyperliquid sockets), the log and what was sent too', async () => {
     let done = '';
     try {
      await alertsReset();
      const before = await openAlertsPanel();
      const born = await pageBorn();
      const post = (body) => alertsApi('POST', '/api/alerts', { precision: null, interval: '15m', trigger: 'once', chats: ['0'], ...body });
      await post({ symbol: 'BTCUSDT', ticker: 'BTCUSDT', exchange: 'Binance', condition: 'cross', value: 999999, name: 'Survives a restart' });
      await post({ symbol: 'HL:HYPE', ticker: 'HYPE', exchange: 'Hyperliquid', condition: 'cross_down', value: 0.0001, trigger: 'bar' });
      await post({ symbol: 'HL:HYPE', ticker: 'HYPE', exchange: 'Hyperliquid', condition: 'greater', value: 0.0001, name: 'Fired before the restart' });
      const live = (h, since) => feedLive(h, 'Binance', since) && feedLive(h, 'Hyperliquid', since);
      const settled = async (since, label) => {
        const until = Date.now() + 45000;
        for (;;) {
          const h = await alertsApi('GET', '/api/health');
          const list = await alertsList();
          const fired = list.find((a) => a.name === 'Fired before the restart');
          if (live(h, since) && fired && fired.fireCount === 1 && fired.deliveries.every((d) => d.ok === true)) return { h, list };
          if (Date.now() > until) throw new Error(`${label}: ${js({ watching: h.watching, feeds: h.feeds, alerts: list.map((a) => [a.name, a.status, a.fireCount]) })}`);
          await sleep(300);
        }
      };
      const one = await settled(0, 'before the restart, both feeds live and the HYPE alert fired');
      if (js(one.h.watching) !== js(['BTCUSDT', 'HL:HYPE'])) throw new Error(`watching ${js(one.h.watching)}`);
      const key = (list) => js(list.map((a) => [a.id, a.name, a.symbol, a.condition, a.value, a.trigger, a.status, a.stopReason, a.fireCount, a.lastFiredPrice, a.chats, a.deliveries.map((d) => [d.chatId, d.ok, d.dryRun])]));
      const logBefore = (await alertsApi('GET', '/api/alerts')).log;
      // The widget follows the service over its stream: wait for the trigger to show before reading the rows.
      await AL.waitRow('Fired before the restart', (r) => r.status === 'triggered' && /Telegram 0: dry run, nothing sent/.test(r.text), 'the row of the HYPE alert that fired');
      const rowsBefore = (await AL.rows()).map((r) => [r.id, r.title, r.status]);
      if (rowsBefore.length !== 3) throw new Error(`rows before the restart: ${js(rowsBefore)}`);
      // Down.
      await stopAlertsService(true);
      const down = Date.now();
      await cdp.waitFor(`__t.count('${sel('alerts-offline')}') === 1`, 15000, 'the widget to say that the service does not answer');
      const offline = (await cdp.eval(`__t.text('${sel('alerts-offline')}')`)).replace(/\s+/g, ' ').trim();
      if (!/^Connection issue Can't show your alert info: the alerts service on the box does not answer\. Try refreshing to reconnect\. Refresh now$/.test(offline)) throw new Error(`the widget reads "${offline}"`);
      await AL.open('alerts-create');
      if ((await cdp.eval(`__t.count('${sel('alert-offline')}')`)) !== 1) throw new Error('the editor does not say that the service is down');
      await cdp.eval(`__t.click('${sel('alert-create')}')`);
      const refusedSave = await cdp.waitFor(`(() => { const t = document.querySelector('${sel('alert-error')}').innerText.trim(); return t || null; })()`, 5000, 'why the alert cannot be saved');
      // (Through the gate the page is answered, by the gate: it says in its own words that the service is away.)
      if (!(GATE_MODE ? refusedSave === 'The OpenView service does not answer.' : /^The alerts service on the box does not answer \(http:\/\/[^)]+:\d+\)\.$/.test(refusedSave)) || (await cdp.eval(`__t.count('${sel('alert-dialog')}')`)) !== 1) throw new Error(`saving while the service is down: "${refusedSave}"`);
      await shot('alerts-offline');
      await grabText();
      await cdp.eval(`__t.click('${sel('alert-dialog')} ${sel('modal-close')}')`);
      await cdp.waitFor(`__t.count('${sel('alert-dialog')}') === 0`, 3000, 'the editor to close');
      // Up again, on the same file.
      await startAlertsService();
      // "Refresh now" asks again at once (the browser would by itself, 10 s after the stream broke).
      const asked = await cdp.eval(`(() => { const b = document.querySelector('${sel('alerts-refresh')}'); if (b) b.click(); return !!b; })()`);
      await cdp.waitFor(`__t.count('${sel('alerts-offline')}') === 0 && document.querySelector('${sel('alerts-list')}').getAttribute('data-status') === 'online'`, 15000, 'the widget connected again');
      const two = await settled(down, 'after the restart, both feeds live again');
      if (key(two.list) !== key(one.list)) throw new Error(`the alerts changed over the restart:\n${key(one.list)}\n${key(two.list)}`);
      const logAfter = (await alertsApi('GET', '/api/alerts')).log;
      if (js(logAfter.map((e) => [e.id, e.alertId, e.price, e.time, e.deliveries])) !== js(logBefore.map((e) => [e.id, e.alertId, e.price, e.time, e.deliveries])) || logAfter.length !== 1) throw new Error(`the log changed over the restart: ${js(logAfter)}`);
      if (js(two.h.watching) !== js(['BTCUSDT', 'HL:HYPE'])) throw new Error(`watching ${js(two.h.watching)} after the restart`);
      const rowsAfter = (await AL.rows()).map((r) => [r.id, r.title, r.status]);
      if (js(rowsAfter) !== js(rowsBefore)) throw new Error(`rows after the restart ${js(rowsAfter)}, before ${js(rowsBefore)}`);
      // The restarted service still fires: the stopped HYPE alert, started again, triggers on a price of the new socket.
      await AL.act('Fired before the restart', 'alert-row-restart');
      await AL.service((l) => l.some((a) => a.name === 'Fired before the restart' && a.fireCount === 2), 'a trigger after the restart', 45000);
      await alertsReset();
      await cdp.waitFor(`__t.count('${sel('alert-row')}') === 0`, 4000, 'the list emptied by the service');
      await samePage(born);
      await closeAlertsPanel(before);
      done = `3 alerts and 1 log row kept over the restart (${rowsBefore.map((r) => `${r[1]}: ${r[2]}`).join('; ')}); down: "${offline.slice(0, 60)}…", saving says "${refusedSave}"; ${asked ? '"Refresh now"' : 'the stream itself'} connected again; watching ${two.h.watching.join(', ')} again, a trigger after the restart`;
     } finally {
      // Whatever went wrong, the steps after this one get a running service with no alerts.
      if (!alertsProc || alertsProc.exitCode !== null) await startAlertsService();
      await alertsReset();
     }
     return done;
    });

    await step('alerts saved in this browser before the service existed move to it once: the pending ones, as Greater Than / Less Than for the default chat, with a notice; a second load adds nothing', async () => {
      const legacy = [
        { id: '1731000000000-11', symbol: 'BTCUSDT', targetPrice: 999999, condition: 'ABOVE', createdAt: 1731000000000, triggered: false },
        { id: '1731000000001-22', symbol: 'HL:HYPE', targetPrice: 0.0001, condition: 'BELOW', createdAt: 1731000000001, triggered: false },
        { id: '1731000000002-33', symbol: 'ETHUSDT', targetPrice: 1, condition: 'ABOVE', createdAt: 1731000000002, triggered: true, triggeredAt: 1731000000500 },
      ];
      await alertsReset();
      await cdp.eval(`(() => { localStorage.setItem('openview_alerts_v1', ${js(JSON.stringify(legacy))}); localStorage.removeItem('openview_alerts_migrated_v1'); return true; })()`);
      // The notice comes soon after the load: record the notices of the new document from its start.
      const recorder = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__toastLog = []; new MutationObserver(() => document.querySelectorAll('[data-testid="toast"]').forEach((t) => { const x = t.innerText.trim(); if (!window.__toastLog.includes(x)) window.__toastLog.push(x); })).observe(document, { childList: true, subtree: true });`,
      });
      try {
        await reload();
        const list = await AL.service((l) => l.length === 2, 'the two pending alerts of the browser');
        const moved = list.map((a) => [a.id, a.symbol, a.ticker, a.exchange, a.condition, a.value, a.trigger, a.chats, a.status]).sort((a, b) => a[0].localeCompare(b[0]));
        const wantMoved = [
          ['legacy-1731000000000-11', 'BTCUSDT', 'BTCUSDT', 'Binance', 'greater', 999999, 'once', ['0'], 'active'],
          ['legacy-1731000000001-22', 'HL:HYPE', 'HYPE', 'Hyperliquid', 'less', 0.0001, 'once', ['0'], 'active'],
        ];
        if (js(moved) !== js(wantMoved)) throw new Error(`moved: ${js(moved)}`);
        await AL.said('2 alerts saved in this browser moved to the alerts service on the box.');
        const flag = await cdp.eval(`JSON.parse(localStorage.getItem('openview_alerts_migrated_v1') || 'null')`);
        if (!flag || flag.moved !== 2) throw new Error(`the browser's note of the move: ${js(flag)}`);
        const before = await openAlertsPanel();
        await cdp.waitFor(`__t.count('${sel('alert-row')}') === 2`, 5000, 'the moved alerts in the widget');
        const titles = (await AL.rows()).map((r) => r.title).sort();
        if (js(titles) !== js(['BTCUSDT Greater Than 999,999', 'HYPE Less Than 0.0001'])) throw new Error(`rows: ${js(titles)}`);
        await closeAlertsPanel(before);
        // A second load moves nothing (the service also answers a create that carries an id it has with the alert it has: unit-tested).
        await reload();
        await sleep(1500);
        if ((await alertsList()).length !== 2 || (await cdp.eval(`(window.__toastLog || []).some((t) => /moved to the alerts service/.test(t))`))) throw new Error('a second load moved the alerts again');
        return `${js(moved.map((m) => `${m[2]} ${m[4]} ${m[5]} → chat ${m[7][0]}`))}; the triggered one stayed behind; a second load added nothing`;
      } finally {
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: recorder.identifier });
        await cdp.eval(`localStorage.removeItem('openview_alerts_v1')`);
        await alertsReset();
      }
    });

    await step("the link of an alert's message opens its symbol: ?symbol= in the address, which then goes back to the plain one", async () => {
      // A Bybit symbol: its id has the colon a link encodes, and its history costs none of Hyperliquid's request
      // weight, which the Hyperliquid steps after this one need.
      const symbol = 'BYBIT:BTCUSDT.P';
      const root = BASE.replace(/\/+$/, '');
      const link = `${root}/?symbol=${encodeURIComponent(symbol)}`;
      await navigate(link, `__t.chart('chart-1').symbol === ${js(symbol)}`, 'the Bybit chart from the link');
      const there = await cdp.eval(`({ search: location.search, symbol: __t.chart('chart-1').symbol, ticker: document.querySelector('${sel('legend-symbol')}').getAttribute('data-ticker') })`);
      if (there.search !== '' || there.ticker !== 'BTCUSDT.P') throw new Error(`after the link: ${js(there)}`);
      // A reload opens what the browser saved (the symbol of the link), and a name that is no symbol id is ignored.
      await reload(`__t.chart('chart-1').symbol === ${js(symbol)}`, 'the Bybit chart after a reload');
      await navigate(`${root}/?symbol=${encodeURIComponent('<script>')}`, `__t.chart('chart-1').symbol === ${js(symbol)}`, 'the chart with a text that is no symbol id in the address');
      await navigate(`${root}/?symbol=BTCUSDT`, `__t.chart('chart-1').symbol === 'BTCUSDT'`, 'the BTCUSDT chart from its link');
      if ((await cdp.eval('location.search')) !== '') throw new Error('the address keeps ?symbol=');
      return `${link} → ${there.symbol} (${there.ticker}), the address back to ${root}/; BTCUSDT through its link`;
    });
  }
}