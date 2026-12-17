#!/usr/bin/env node
/**
 * Headless UI check for OpenView.
 *
 *   BASE=http://127.0.0.1:3001 node scripts/ui-check.mjs
 *
 * Drives Chrome over the DevTools protocol (no dependencies; needs Node 22+
 * for the global WebSocket). Loads the app at 1920x1080, 1440x900 and 390x844,
 * exercises the main flows against the real Binance and Hyperliquid APIs, and
 * saves screenshots to $TMPDIR/openview-*.png. Exits 1 if any check fails.
 *
 * Env: BASE, CHROME (default /usr/bin/google-chrome), VIEWPORTS (comma list of
 * viewport names to run), STEPS (regex: only the steps whose name matches, for
 * working on one flow), TMPDIR (screenshot directory).
 *
 * This file is the runner: it opens each viewport and calls the step modules in the order the steps build on each
 * other. scripts/ui-check/ holds the rest: config.mjs (the environment, the TradingView gate), net.mjs (request
 * budgets), cdp.mjs (Chrome), box.mjs (the throw-away alerts service, the gate's invites), viewport.mjs (one
 * viewport's page, `step` and context), helpers/ (what the steps click and read with) and steps/ (the steps by area).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ALERTS_URL, alertsApi, startAlertsService, stopAlertsService } from './ui-check/box.mjs';
import {
  BASE, GATE_MODE, js, ONLY, RUN_TV, sel, sleep, STEP_FILTER, TV_CHECK, TV_STAMP, TV_VIEWPORT, tvHash, tvLastPass, tvSteps, VIEWPORTS,
} from './ui-check/config.mjs';
import { netLog, netPeaks } from './ui-check/net.mjs';
import { alertSteps } from './ui-check/steps/alerts.mjs';
import { basicsSteps } from './ui-check/steps/basics.mjs';
import { budgetLiqmapDerivSteps } from './ui-check/steps/budget-liqmap-derivs.mjs';
import { paneLegendSteps } from './ui-check/steps/chart-panes-legend.mjs';
import { chartSettingsSteps } from './ui-check/steps/chart-settings.mjs';
import { workspaceSteps } from './ui-check/steps/workspace.mjs';
import { shortcutObjectSteps } from './ui-check/steps/chart-shortcuts-objects.mjs';
import { compareSpreadSteps } from './ui-check/steps/compare-spreads.mjs';
import { annotationContentSteps } from './ui-check/steps/drawings-annotations-content.mjs';
import { drawingEditingSteps } from './ui-check/steps/drawings-editing.mjs';
import { fibGannPatternSteps } from './ui-check/steps/drawings-fib-gann-patterns.mjs';
import { forecastVolumeSteps } from './ui-check/steps/drawings-forecast-volume.mjs';
import { drawingToolSteps } from './ui-check/steps/drawings-tools.mjs';
import { onlineSteps } from './ui-check/steps/online.mjs';
import { phoneSteps } from './ui-check/steps/phone.mjs';
import { poolAlpacaSteps } from './ui-check/steps/pools-alpaca.mjs';
import { searchLayoutSteps } from './ui-check/steps/search-layouts.mjs';
import { sourceSteps } from './ui-check/steps/sources.mjs';
import { tvFeedSteps } from './ui-check/steps/tv-feed.mjs';
import { watchlistSteps } from './ui-check/steps/watchlist.mjs';
import { wholeRunSteps } from './ui-check/steps/whole-run.mjs';
import { closeViewport, openApp, openViewport } from './ui-check/viewport.mjs';

// TV_CHECK=stamp: nothing is run, the TradingView code as it is counts as passed (see config.mjs).
if (TV_CHECK === 'stamp') {
  if (tvLastPass !== tvHash) {
    mkdirSync(path.dirname(TV_STAMP), { recursive: true });
    writeFileSync(TV_STAMP, `${tvHash}\n`);
  }
  console.log(`TradingView steps: stamp ${tvLastPass === tvHash ? 'already current' : `set to the code as it is (${tvHash.slice(0, 16)}, was ${tvLastPass.slice(0, 16) || 'none'})`}; nothing was run`);
  process.exit(0);
}

/** One viewport: its page, then the step modules in the order their steps build on each other. */
async function runViewport(vp) {
  const view = await openViewport(vp);
  const { results, shots, record, step, cdp, shot, vpStart, D, W, L, setGrid, setSync, pair, reload, charts, panelRects, ALT, CTRL, SHIFT } = view;
  try {
    await openApp(view);

    // 1. Binance chart
    const loaded = await step('app loads and chart-1 has Binance bars', async () => {
      const c = await cdp.waitFor(
        `(() => { const c = window.__t && __t.chart('chart-1'); return c && c.bars > 100 ? c : null; })()`,
        45000,
        'chart-1 bars'
      );
      if (c.symbol !== 'BTCUSDT') throw new Error(`default symbol is ${c.symbol}, expected BTCUSDT`);
      return `${c.symbol} ${c.interval}, ${c.bars} bars, last close ${c.last.close}`;
    });
    if (!loaded) {
      // Why: the requests that failed (a DNS or connection error is the box's network, not the app) and the console.
      const failed = netLog.filter((r) => r.t >= vpStart && (r.failed || (r.status && r.status >= 400))).slice(0, 4);
      console.log(`  failed requests: ${failed.map((r) => `${r.host} ${r.failed || r.status}`).join('; ') || 'none'}; console: ${cdp.consoleErrors.slice(0, 3).join(' | ').slice(0, 400) || 'clean'}`);
      await shot('failed-load');
      throw new Error('app did not load; skipping the rest of this viewport');
    }
    await sleep(1200);
    // SCRATCH=<module.mjs>: run a throw-away scenario with this file's helpers instead of the steps (to debug one flow).
    if (process.env.SCRATCH) {
      const scratch = (await import(path.resolve(process.env.SCRATCH))).default;
      await scratch({ cdp, D, W, L, sel, js, sleep, step, shot, setGrid, setSync, pair, reload, charts, panelRects, vp, ALT, CTRL, SHIFT, netLog, netPeaks, alertsApi, stopAlertsService, startAlertsService });
      return { results, shots };
    }
    if (vp.extras) await workspaceSteps(view);
    await basicsSteps(view);
    // The long flows run on one viewport (`extras`): the others prove that the app loads and reads right at their size.
    if (vp.extras) {
      await chartSettingsSteps(view);
      await drawingToolSteps(view);
      await fibGannPatternSteps(view);
      await forecastVolumeSteps(view);
      await annotationContentSteps(view);
      await drawingEditingSteps(view);
      await paneLegendSteps(view);
      await shortcutObjectSteps(view);
      await watchlistSteps(view);
      await searchLayoutSteps(view);
    }
    if (vp.mobile) await phoneSteps(view);
    await alertSteps(view);
    await sourceSteps(view);
    await tvFeedSteps(view);
    await compareSpreadSteps(view);
    await poolAlpacaSteps(view);
    await budgetLiqmapDerivSteps(view);
    await onlineSteps(view);
    await wholeRunSteps(view);
  } catch (err) {
    record('viewport run', false, err.message);
  } finally {
    await closeViewport(view);
  }
  return { results, shots };
}

const all = [];
const allShots = [];
console.log(`OpenView UI check against ${BASE}`);
await startAlertsService();
console.log(`alerts: throw-away service on ${ALERTS_URL} (default chat 0, chats 0 and 1234567890 dry-run: no message is sent)`);
for (const vp of VIEWPORTS) {
  console.log(`\n== ${vp.name} (${vp.width}x${vp.height}) ==`);
  const { results, shots } = await runViewport(vp);
  all.push(...results);
  allShots.push(...shots);
}
await stopAlertsService();
const failed = all.filter((r) => !r.ok);
console.log(`\n${all.length - failed.length}/${all.length} checks passed`);
if (RUN_TV && tvSteps.ran > 0 && tvSteps.failed === 0 && !STEP_FILTER && (!ONLY || ONLY.includes(TV_VIEWPORT))) {
  try {
    mkdirSync(path.dirname(TV_STAMP), { recursive: true });
    writeFileSync(TV_STAMP, `${tvHash}\n`);
    console.log(`TradingView steps: ${tvSteps.ran} passed; skipped next time until their code changes`);
  } catch { /* no stamp: they run again next time */ }
} else if (GATE_MODE) {
  console.log("TradingView steps skipped: through the gate the check's pages have the throw-away service alone");
} else if (!RUN_TV) {
  console.log(TV_CHECK === 'never' ? 'TradingView steps skipped (TV_CHECK=never)' : "TradingView steps skipped: their code is unchanged since their last pass");
}
console.log(`Screenshots:\n${allShots.map((s) => `  ${s}`).join('\n')}`);
if (failed.length) {
  console.log(`\nFailed:\n${failed.map((r) => `  [${r.viewport}] ${r.name}: ${r.detail}`).join('\n')}`);
  process.exit(1);
}