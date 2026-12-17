// ui-check: one viewport's run. Its Chrome and page, the `step` wrapper that records a PASS or a FAIL, the other
// devices of the online steps, and the context every step module takes its helpers from.
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { addCheckInvite, ALERTS_URL, alertsReset, pageSeed, removeCheckInvite, setupReset } from './box.mjs';
import { Cdp, connect, launchChrome } from './cdp.mjs';
import {
  BASE, BOX_STEP_RE, GATE_MODE, js, OUT, PHONE_UA, RUN_TV, sel, sleep, STEP_FILTER, TV_STEP_RE, TV_SYMBOL_RE, TV_VIEWPORT, tvSteps,
} from './config.mjs';
import { alertHelpers } from './helpers/alerts.mjs';
import { panelHelpers } from './helpers/panels.mjs';
import { pointerHelpers } from './helpers/pointer.mjs';
import { symbolHelpers } from './helpers/symbols.mjs';
import { NET_BUDGETS, netLastMinute, netLog } from './net.mjs';
import { PAGE_HELPERS } from './page-helpers.mjs';

/**
 * Starts the viewport's Chrome and returns the context of its run: the page (`cdp`), `step`, the screenshots and
 * every helper the step modules use. The page is not opened yet (see `openApp`).
 */
export async function openViewport(vp) {
  const results = [];
  const shots = [];
  const record = (name, ok, detail = '') => {
    results.push({ viewport: vp.name, name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [${vp.name}] ${name}${detail ? ` — ${detail}` : ''}`);
  };
  /** Requests to a data host that failed (not the ones a reload cancels) or were answered with an error, not yet printed. */
  const reportedFailures = new Set();
  const failedRequests = () => {
    const rows = netLog.filter((r) => r.t >= vpStart && !r.staged && !reportedFailures.has(r) && ((r.failed && !/canceled|ERR_ABORTED/.test(r.failed)) || (r.status && r.status >= 400)));
    rows.forEach((r) => reportedFailures.add(r));
    const kinds = new Map();
    for (const r of rows) {
      const key = `${r.host} ${r.status ? `${r.status} ` : ''}${r.failed || ''}`.trim();
      kinds.set(key, (kinds.get(key) || 0) + 1);
    }
    return [...kinds].map(([key, n]) => `${key}${n > 1 ? ` x${n}` : ''}`).join('; ');
  };
  const step = async (name, fn) => {
    // STEPS=<regex> runs only the matching steps (after the load step): for working on one flow.
    if (STEP_FILTER && !STEP_FILTER.test(name) && !/^(app loads|network budget: every)/.test(name)) return true;
    if (GATE_MODE && BOX_STEP_RE.test(name)) {
      console.log(`SKIP [${vp.name}] ${name} — not through the gate: it reads what the box's real service has recorded, and the check's invite has the throw-away service alone (this step runs on the LAN's address)`);
      return true;
    }
    const tv = TV_STEP_RE.test(name) || (!/^Alpaca/.test(name) && TV_SYMBOL_RE.test(String(fn)));
    if (tv && (!RUN_TV || vp.name !== TV_VIEWPORT)) {
      console.log(`SKIP [${vp.name}] ${name} — ${GATE_MODE ? "not through the gate: the check's invite has the throw-away service, which never connects to TradingView (these steps run on the LAN's address)" : !RUN_TV ? "TradingView's code unchanged since its last pass (TV_CHECK=always to run)" : `TradingView steps run on ${TV_VIEWPORT} only`}`);
      return true;
    }
    if (tv) tvSteps.ran++;
    try {
      const detail = await fn();
      record(name, true, detail || '');
      return true;
    } catch (err) {
      record(name, false, err.message);
      if (tv) tvSteps.failed++;
      // The box's network or a host's refusal shows here, apart from a fault of the app.
      const failed = failedRequests();
      if (failed) console.log(`  data requests that failed before it: ${failed}`);
      // A failed step must not leave its dialog or menu open for the steps after it.
      try {
        await shot(`failed-${results.length}`);
        for (let i = 0; i < 3; i++) {
          if (!(await cdp.eval(`document.querySelectorAll('[role="dialog"], .tv-menu').length`))) break;
          await cdp.key('Escape', 'Escape', 27);
          await sleep(200);
        }
        // Nor its grid: the steps after it work on one chart.
        const layout = await cdp.eval(`(() => { const g = document.querySelector('${sel('chart-grid')}'); return g ? g.getAttribute('data-layout') : null; })()`);
        if (layout && layout !== '1x1') await ctx.setGrid('1x1', 1);
      } catch {
        /* the page is gone, or the grid stays: the next step says so */
      }
      return false;
    }
  };

  // A new profile starts with an empty request ledger: let the last viewport's minute run out first, so the two
  // together stay inside every host's budget.
  for (let i = 0; i < 70; i++) {
    const busy = Object.entries(NET_BUDGETS).filter(([host, spec]) => netLastMinute(host) > spec.budget * 0.2);
    if (!busy.length) break;
    if (i === 0) console.log(`waiting for the request budget of ${busy.map(([h]) => h).join(', ')} to recover`);
    await sleep(1000);
  }
  const vpStart = Date.now();
  const profile = mkdtempSync(path.join(OUT, 'openview-chrome-'));
  const { proc, wsUrl, port: devtoolsPort, browserWs } = await launchChrome(profile, vp.mobile);
  const mainCdp = new Cdp(await connect(wsUrl));
  // `cdp` is the page the helpers and the steps drive: the check's own, or for a while another device's (see `on`).
  const driven = { page: mainCdp };
  const cdp = {
    send: (...args) => driven.page.send(...args),
    eval: (...args) => driven.page.eval(...args),
    waitFor: (...args) => driven.page.waitFor(...args),
    key: (...args) => driven.page.key(...args),
    screenshot: (...args) => driven.page.screenshot(...args),
    get exceptions() {
      return driven.page.exceptions;
    },
    get consoleErrors() {
      return driven.page.consoleErrors;
    },
    get onFetch() {
      return driven.page.onFetch;
    },
    set onFetch(handler) {
      driven.page.onFetch = handler;
    },
  };
  const browser = new Cdp(await connect(browserWs));
  // Through the gate: this viewport's own invite.
  const gate = GATE_MODE ? await addCheckInvite() : null;
  const startUrl = () => (gate ? `${BASE.replace(/\/+$/, '')}/i/${gate.token}` : BASE);
  /** The other devices of the online steps that are open now, and what the gate's policy refused on those that closed. */
  const devices = new Set();
  const refusedOnDevices = [];
  const shot = async (label) => {
    const file = path.join(OUT, `openview-${vp.name}-${label}.png`);
    await cdp.screenshot(file);
    shots.push(file);
    return file;
  };
  const pageTexts = [];
  const grabText = async () => pageTexts.push(await cdp.eval('document.body.innerText'));

  /**
   * Reload and wait for the chart of the NEW document. Page.reload returns before the old page is gone,
   * so a bare waitFor can be answered by the page that is about to disappear.
   */
  const reload = async (extra = 'true', label = 'chart after the reload') => {
    await cdp.eval('window.__stale = true');
    await cdp.send('Page.reload');
    await cdp.waitFor(
      `(() => { if (window.__stale) return false; const c = window.__t && __t.chart('chart-1'); return !!(c && c.bars > 100 && (${extra})); })()`,
      45000,
      label
    );
  };

  /** Open an address of the app and wait for the chart of the new document. */
  const navigate = async (url, extra = 'true', label = 'chart after the navigation') => {
    await cdp.eval('window.__stale = true');
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor(
      `(() => { if (window.__stale) return false; const c = window.__t && __t.chart('chart-1'); return !!(c && c.bars > 100 && (${extra})); })()`,
      45000,
      label
    );
  };

  /** Runs `fn` with the helpers driving another device's page. */
  const on = async (device, fn) => {
    const prev = driven.page;
    driven.page = device.cdp;
    try {
      return await fn();
    } finally {
      driven.page = prev;
    }
  };
  /**
   * Opens another device. `storage` is the setup its localStorage starts with (a browser from before the codes);
   * a new device has none. What can be fetched again (the lists of markets, the request ledgers) comes from the
   * check's own page, so that a device asks the exchanges for no more than a browser that was used before.
   */
  const openDevice = async (name, storage = {}) => {
    const caches = await mainCdp.eval(
      `(() => { const o = {}; let size = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!/^openview_(cache_v1_|net_v1_|hl_universe_v1$|tv_symbols_v1$|dex_pairs_v1$)/.test(k)) continue; const v = localStorage.getItem(k); if (v.length > 400000 || size + v.length > 3000000) continue; size += v.length; o[k] = v; } return o; })()`
    );
    const { browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const page = new Cdp(await connect(`ws://127.0.0.1:${devtoolsPort}/devtools/page/${targetId}`));
    const device = {
      name,
      cdp: page,
      async close() {
        devices.delete(device);
        refusedOnDevices.push(...page.refusedByPolicy);
        try {
          page.ws.close();
        } catch {
          /* already closed */
        }
        await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
      },
    };
    devices.add(device);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    if (GATE_MODE) await page.send('Log.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.mobile ? 2 : 1, mobile: vp.mobile });
    if (vp.mobile) {
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await page.send('Emulation.setUserAgentOverride', { userAgent: PHONE_UA });
    }
    // Every device is looked at: none is a tab in the background.
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
    await browser.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], browserContextId }).catch(() => undefined);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HELPERS });
    const start = { ...caches, ...storage, ...(GATE_MODE ? {} : { openview_alerts_service_v1: ALERTS_URL }) };
    const seed = await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { if (location.origin === ${js(new URL(BASE).origin)} && !localStorage.getItem('uicheck_device')) { var s = ${js(start)}; for (var k in s) localStorage.setItem(k, s[k]); localStorage.setItem('uicheck_device', ${js(name)}); } } catch (e) {}`,
    });
    /** Opens the app's address (through the gate: the invite's link first) and waits for its document. */
    device.start = async (url = startUrl()) => {
      await page.send('Page.navigate', { url });
      await page.waitFor(`(() => { try { return localStorage.getItem('uicheck_device') === ${js(name)} && document.readyState !== 'loading' && location.pathname === '/'; } catch (e) { return false; } })()`, 30000, `the app's address on device ${name}`);
      await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed.identifier }).catch(() => undefined);
    };
    return device;
  };
  const closeDevices = async () => {
    for (const d of [...devices]) await d.close();
  };

  const ctx = {
    vp, results, shots, record, step, vpStart, profile, proc, browser, cdp, mainCdp, gate, startUrl, devices, refusedOnDevices,
    shot, pageTexts, grabText, reload, navigate, on, openDevice, closeDevices,
  };
  // Each set of helpers builds on the ones before it.
  for (const helpers of [pointerHelpers, alertHelpers, panelHelpers, symbolHelpers]) Object.assign(ctx, helpers(ctx));
  return ctx;
}

/** Sets the page up as the viewport's device and opens the app in it, signed in with the check's account. */
export async function openApp({ cdp, vp, startUrl }) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  // The gate sends a Content-Security-Policy: what it refuses is in the browser's log.
  if (GATE_MODE) await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.mobile ? 2 : 1,
    mobile: vp.mobile,
  });
  if (vp.mobile) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: PHONE_UA });
  }
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HELPERS });
  // The app talks to the throw-away alerts service, not to the box's own (see startAlertsService), signed in
  // with the check's account.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: pageSeed() });
  // Each viewport starts from nothing: no alerts, and none of the setup the viewport before left under the account.
  await alertsReset();
  await setupReset();
  // (Through the gate the first address is the invite's link: it sets the cookie and lands on the app.)
  await cdp.send('Page.navigate', { url: startUrl() });
}

/** Ends the viewport's run: its sockets, its invite at the gate, its Chrome and the profile. */
export async function closeViewport({ devices, mainCdp, browser, gate, proc, profile }) {
  for (const ws of [...[...devices].map((d) => d.cdp.ws), mainCdp.ws, browser.ws]) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }
  if (gate) removeCheckInvite(gate.id);
  proc.kill('SIGKILL');
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    /* Chrome may still hold a file for a moment */
  }
}
