// ui-check: the check's Chrome and the DevTools protocol connection to one of its pages.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHROME, sleep } from './config.mjs';
import { NET_BUDGETS, netLog, netSockets, requestWeight } from './net.mjs';

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    /** What the page's Content-Security-Policy refused (the browser's own log; through the gate only, see `Log.enable`). */
    this.refusedByPolicy = [];
    this.netRows = new Map();
    /** Requests paused for a step that stands in for a host (Fetch id to Network id): the ones it answers or fails itself are marked `staged`. */
    this.fetchRows = new Map();
    this.stagedIds = new Set();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
        return;
      }
      if (msg.method && msg.method.startsWith('Network.')) {
        this.onNetwork(msg.method, msg.params);
        return;
      }
      // A step that stands in for an API answers its requests here (Fetch.enable with a URL pattern).
      if (msg.method === 'Fetch.requestPaused') {
        // The request's row in the log may not exist yet (the two domains report in either order): keep its id.
        this.fetchRows.set(msg.params.requestId, msg.params.networkId);
        if (this.onFetch) Promise.resolve(this.onFetch(msg.params)).catch(() => this.send('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {}));
        else this.send('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {});
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        this.exceptions.push(d.exception?.description || d.text || 'unknown exception');
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params.entry;
        if (/Content Security Policy/i.test(entry.text || '')) this.refusedByPolicy.push(`${entry.text.slice(0, 260)}${entry.url ? ` (${entry.url.slice(0, 80)})` : ''}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.consoleErrors.push(
          msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)
        );
      }
    });
  }

  /** Feeds the run-wide request log (netLog): one row per REST request to a budgeted host. */
  onNetwork(method, params) {
    if (method === 'Network.webSocketCreated') {
      netSockets.push(params.url);
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      let host;
      try {
        host = new URL(params.request.url).host;
      } catch {
        return;
      }
      const spec = NET_BUDGETS[host];
      if (!spec) return;
      const preflight = params.type === 'Preflight' || params.request.method === 'OPTIONS';
      const row = {
        host,
        t: Date.now(),
        url: params.request.url,
        preflight,
        w: preflight ? (spec.unit === 'weight' ? 0 : 1) : requestWeight(host, params.request.url, params.request.postData),
        candles: host === 'api.hyperliquid.xyz' && /candleSnapshot/.test(params.request.postData || ''),
      };
      if (this.stagedIds.has(params.requestId)) row.staged = true;
      netLog.push(row);
      this.netRows.set(params.requestId, row);
    } else if (method === 'Network.responseReceived') {
      const row = this.netRows.get(params.requestId);
      if (row) row.status = params.response.status;
    } else if (method === 'Network.loadingFailed') {
      const row = this.netRows.get(params.requestId);
      if (row) row.failed = [params.errorText || 'failed', params.canceled ? 'canceled' : '', params.blockedReason || '', params.corsErrorStatus ? params.corsErrorStatus.corsError : ''].filter(Boolean).join(' ');
    } else if (method === 'Network.loadingFinished') {
      const row = this.netRows.get(params.requestId);
      if (row && row.candles) {
        // Hyperliquid charges a candle snapshot by the candles it returns: count them.
        this.send('Network.getResponseBody', { requestId: params.requestId })
          .then((res) => {
            const n = (res.body.match(/"t":/g) || []).length;
            row.w = 20 + Math.ceil(n / 60);
          })
          .catch(() => {});
      }
    }
  }

  send(method, params = {}) {
    if (method === 'Fetch.fulfillRequest' || method === 'Fetch.failRequest') {
      const networkId = this.fetchRows.get(params.requestId);
      if (networkId) {
        this.stagedIds.add(networkId);
        const row = this.netRows.get(networkId);
        if (row) row.staged = true;
      }
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluation failed');
    }
    return res.result.value;
  }

  /** Poll an expression until it is truthy; returns its value. */
  async waitFor(expression, timeoutMs, label) {
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started < timeoutMs) {
      try {
        const value = await this.eval(expression);
        if (value) return value;
      } catch (err) {
        lastError = err;
      }
      await sleep(250);
    }
    throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
  }

  /** A real key press on the focused element (the page's keydown handlers see it). */
  async key(key, code = key, keyCode = 0) {
    const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }
}

/** The check's own Chrome processes that run now, with their profiles: they end with this script, however it ends. */
export const chromes = new Map();
export async function launchChrome(profile, mobile = false) {
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--mute-audio',
      '--window-size=1920,1080',
      // Headless Chrome has no input devices and reports (hover: none) and (pointer: none), which switches
      // off every hover style (Tailwind and TradingView's own CSS wrap them in hover / any-hover queries).
      // A desktop has a mouse: hover type "hover" (2), pointer type "fine" (4). The phone keeps none.
      ...(mobile ? [] : ['--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4']),
      'about:blank',
    ],
    { stdio: 'ignore' }
  );
  chromes.set(proc, profile);
  proc.once('exit', () => chromes.delete(proc));
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    let port;
    try {
      port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
    } catch {
      continue;
    }
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      // The browser's own socket opens other browser contexts: the other devices of the online steps.
      const browserWs = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
      if (page) return { proc, wsUrl: page.webSocketDebuggerUrl, port, browserWs };
    } catch {
      /* not ready yet */
    }
  }
  proc.kill('SIGKILL');
  throw new Error('Chrome did not start');
}

export function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', () => reject(new Error('DevTools socket failed')));
  });
}
