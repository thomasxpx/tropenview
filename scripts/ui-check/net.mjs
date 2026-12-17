// ui-check: the ledger of the REST requests the pages make, against the budget of each data host.

/**
 * Request budget per REST host and rolling minute (the numbers of src/services/net.ts, each well under the host's
 * published limit). The home IP is shared with other readers of the same APIs, so a run that goes over fails.
 * Binance and Hyperliquid count request weight, the others requests.
 */
export const NET_BUDGETS = {
  'api.binance.com': { budget: 600, unit: 'weight' },
  // Open interest for the liquidation heatmap: two requests for a chart's history, then one an hour.
  'fapi.binance.com': { budget: 40, unit: 'requests' },
  'api.hyperliquid.xyz': { budget: 300, unit: 'weight' },
  'api.geckoterminal.com': { budget: 20, unit: 'requests' },
  'api.dexscreener.com': { budget: 120, unit: 'requests' },
  'api.bybit.com': { budget: 120, unit: 'requests' },
  'www.okx.com': { budget: 120, unit: 'requests' },
  'data.alpaca.markets': { budget: 100, unit: 'requests' },
};
const HL_LIGHT = new Set(['allMids', 'l2Book', 'clearinghouseState', 'orderStatus', 'spotClearinghouseState', 'exchangeStatus']);
const IV_MS = { m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3, M: 30 * 86400e3 };

/** Weight of one request as the host counts it (preflights cost nothing on the weight hosts). */
export function requestWeight(host, url, postData) {
  if (host === 'api.binance.com') {
    const u = new URL(url);
    if (u.pathname.endsWith('/klines')) return 2;
    if (u.pathname.endsWith('/exchangeInfo')) return 20;
    if (u.pathname.endsWith('/ticker/24hr')) {
      if (u.searchParams.get('symbol')) return 2;
      const list = u.searchParams.get('symbols');
      if (!list) return 80;
      let n = 101;
      try {
        n = JSON.parse(list).length;
      } catch {
        /* count it as the heaviest */
      }
      return n <= 20 ? 2 : n <= 100 ? 40 : 80;
    }
    return 2;
  }
  if (host === 'api.hyperliquid.xyz') {
    let body = null;
    try {
      body = JSON.parse(postData || 'null');
    } catch {
      body = null;
    }
    if (!body) return 20;
    if (HL_LIGHT.has(body.type)) return 2;
    if (body.type === 'candleSnapshot' && body.req) {
      // Upper bound until the response is in: one more per 60 candles asked for (5000 at most come back).
      const m = /^(\d+)([mhdwM])$/.exec(body.req.interval || '');
      const ms = m ? Number(m[1]) * IV_MS[m[2]] : 60e3;
      const asked = Math.ceil((body.req.endTime - body.req.startTime) / ms);
      return 20 + Math.ceil(Math.max(0, Math.min(asked, 5000)) / 60);
    }
    return 20;
  }
  return 1;
}

/** Every REST request of the run to a budgeted host, across reloads and viewports. */
export const netLog = [];
/** Every WebSocket the pages opened (a mocked source must open none of its own). */
export const netSockets = [];

export function netPeaks(since = 0) {
  const out = {};
  for (const host of Object.keys(NET_BUDGETS)) {
    const rows = netLog.filter((r) => r.host === host && r.t >= since).sort((a, b) => a.t - b.t);
    let peak = 0;
    let sum = 0;
    let from = 0;
    let peakAt = 0;
    for (let i = 0; i < rows.length; i++) {
      sum += rows[i].w;
      while (rows[i].t - rows[from].t >= 60000) sum -= rows[from++].w;
      if (sum > peak) {
        peak = sum;
        peakAt = rows[i].t;
      }
    }
    out[host] = { peak, peakAt, requests: rows.filter((r) => !r.preflight).length, preflights: rows.filter((r) => r.preflight).length, total: rows.reduce((a, r) => a + r.w, 0) };
  }
  return out;
}

/** What a host has cost in the last minute. */
export function netLastMinute(host) {
  const now = Date.now();
  return netLog.filter((r) => r.host === host && now - r.t < 60000).reduce((a, r) => a + r.w, 0);
}
