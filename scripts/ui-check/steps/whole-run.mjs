import { readFileSync, writeFileSync } from 'node:fs';
import { SYNC } from '../box.mjs';
import { GATE_MODE, js, POLISH_WORDS, sleep } from '../config.mjs';
import { NET_BUDGETS, netLog, netPeaks } from '../net.mjs';

/** What holds for a viewport's whole run: request budgets, no Polish text, no horizontal scroll, no exception. */
export async function wholeRunSteps(ctx) {
  const { step, vpStart, pageTexts, cdp, mainCdp, refusedOnDevices, vp } = ctx;
  // 6. Network budget of this viewport's run (the log spans reloads; the app's own ledger must have kept it under).
  await step('network budget: every REST host stays under its budget per minute', async () => {
    await sleep(400);
    const peaks = netPeaks(vpStart);
    const over = [];
    const parts = [];
    const refused = netLog.filter((r) => r.t >= vpStart && (r.status === 429 || r.status === 418));
    for (const [host, spec] of Object.entries(NET_BUDGETS)) {
      const p = peaks[host];
      if (!p.requests && !p.preflights) continue;
      parts.push(`${host} peak ${p.peak}/${spec.budget} ${spec.unit} per min (${p.requests} requests${p.preflights ? ` + ${p.preflights} preflights` : ''}, ${p.total} ${spec.unit} in all)`);
      if (p.peak > spec.budget) over.push(`${host} ${p.peak} > ${spec.budget} at ${new Date(p.peakAt).toISOString().slice(11, 19)}`);
    }
    if (refused.length) over.push(`${refused.length} request(s) answered 429/418: ${refused[0].url.slice(0, 120)}`);
    if (over.length) throw new Error(`over budget: ${over.join('; ')} | ${parts.join('; ')}`);
    // Requests that got no answer (not the ones a step fails on purpose, nor the ones a reload cancels): for the
    // record, not a failure. It tells the box's network or a host's refusal from a fault of the app.
    const lost = netLog.filter((r) => r.t >= vpStart && !r.staged && r.failed && !/canceled|ERR_ABORTED/.test(r.failed));
    const lostBy = new Map();
    for (const r of lost) lostBy.set(`${r.host} ${r.failed}`, (lostBy.get(`${r.host} ${r.failed}`) || 0) + 1);
    return `${parts.join('; ')}${lost.length ? `; without an answer: ${[...lostBy].map(([k, n]) => `${k} x${n}`).join(', ')}` : ''}`;
  });

  // 7. Whole-page assertions
  await step('no Polish text on the page', async () => {
    const text = pageTexts.join('\n');
    const diacritics = text.match(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g);
    if (diacritics) throw new Error(`Polish letters found: ${[...new Set(diacritics)].join(' ')}`);
    const words = POLISH_WORDS.filter((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, 'u').test(text));
    if (words.length) throw new Error(`Polish words found: ${words.join(', ')}`);
    return `${text.length} characters of UI text checked in ${pageTexts.length} states`;
  });
  await step(vp.mobile ? 'no horizontal scroll on the phone' : 'no horizontal scroll', async () => {
    const m = await cdp.eval(
      `({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth, app: document.querySelector('[data-testid="app"]').scrollWidth })`
    );
    if (m.doc > m.inner || m.body > m.inner || m.app > m.inner) throw new Error(js(m));
    return js(m);
  });
  // KEYS_OUT=<file>: the names of the localStorage keys the check's page holds after its run, by whether they follow the code.
  if (process.env.KEYS_OUT) {
    const names = (await mainCdp.eval('Object.keys(localStorage)')).filter((k) => k.startsWith('openview_')).sort();
    let all = {};
    try {
      all = JSON.parse(readFileSync(process.env.KEYS_OUT, 'utf8'));
    } catch {
      /* the first viewport */
    }
    all[vp.name] = { synced: names.filter((k) => SYNC.syncable(k)), local: names.filter((k) => !SYNC.syncable(k)) };
    writeFileSync(process.env.KEYS_OUT, JSON.stringify(all, null, 1));
  }
  if (GATE_MODE) {
    await step("online, the gate's Content-Security-Policy refused nothing the app asked for in this viewport's run (scripts, styles, pictures, fonts, connections, workers)", async () => {
      const refused = [...new Set([...mainCdp.refusedByPolicy, ...refusedOnDevices])];
      if (refused.length) throw new Error(`${refused.length} refusal(s): ${refused.slice(0, 4).join(' | ')}`);
      return 'nothing refused';
    });
  }
  await step('no uncaught exceptions', async () => {
    if (cdp.exceptions.length) throw new Error(cdp.exceptions.slice(0, 3).join(' | ').slice(0, 600));
    return cdp.consoleErrors.length ? `${cdp.consoleErrors.length} console.error line(s): ${cdp.consoleErrors.slice(0, 2).join(' | ')}` : 'console clean';
  });
}
