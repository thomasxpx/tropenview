// ui-check: what a run is told by its environment (BASE, VIEWPORTS, STEPS, TV_CHECK...), the viewports, and the
// gate that keeps the TradingView steps to one run per change of the code they test.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const BASE = process.env.BASE || 'http://127.0.0.1:3001';
/**
 * BASE is the gate (server/gate, port 3020): the page and the API are one origin there, and nothing is reached
 * without an invite link. The check then adds an invite of its own whose API is the throw-away service (see
 * startGateAccess), opens its link first, and removes it when it ends.
 */
export const GATE_MODE = process.env.GATE === '1' || new URL(BASE).port === '3020';
export const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
export const OUT = process.env.TMPDIR || tmpdir();
export const ONLY = process.env.VIEWPORTS ? process.env.VIEWPORTS.split(',').map((s) => s.trim()) : null;
export const STEP_FILTER = process.env.STEPS ? new RegExp(process.env.STEPS, 'i') : null;

/*
 * Steps that open TradingView's symbols (through the box's one shared socket) are the only ones that reach
 * TradingView. To limit requests, these checks run only when the code they test changed since
 * their last full pass (a hash of those files kept in ~/.local/share/openview), and on one viewport.
 * TV_CHECK=always runs them anyway, TV_CHECK=never skips them. TV_CHECK=stamp runs nothing and marks the code as it
 * is as passed: only after a change that a single one of these steps can reach, once that step has passed with
 * TV_CHECK=always on dev and on live (say so in the report); it spares TradingView the series of all the others.
 */
export const TV_CHECK = process.env.TV_CHECK || 'auto';
export const TV_STEP_RE = /TradingView's feed|US recessions/;
export const TV_SYMBOL_RE = /\b(TVC|CRYPTOCAP|CRYPTO|CBOE|SP|NASDAQ|NYSE|AMEX|ECONOMICS|ICEUS|CME_MINI|BNC|BITSTAMP):[A-Z0-9.!]+/;
const TV_FILES = [
  'server/alerts/tvfeed.ts', 'server/alerts/tvfeedModel.ts', 'server/alerts/markets.ts', 'server/alerts/tvsearch.ts', 'server/alerts/http.ts',
  'src/services/tv.ts', 'src/services/market.ts', 'src/services/spreads.ts', 'src/shared/tvfeed.ts', 'src/components/SymbolSearchModal.tsx',
  // What market.ts held before it was split: a symbol id's source, its intervals, its names, and the search over every symbol.
  'src/services/symbolIds.ts', 'src/services/marketIntervals.ts', 'src/services/symbolMeta.ts', 'src/services/symbolUniverse.ts',
  // The pre-market / post-market price: its rules, the hub that picks its source, and what draws it.
  'src/shared/prepost.ts', 'src/services/quotes.ts', 'src/tv/marketStatus.tsx',
  // How every page reaches the box service (its address, the code it sends along) and what the service counts per caller.
  'src/services/boxStream.ts', 'server/alerts/limits.ts',
];
export const TV_STAMP = path.join(process.env.HOME || '.', '.local/share/openview/ui-check-tv.stamp');
export const tvHash = (() => {
  const h = createHash('sha256');
  for (const f of TV_FILES) {
    try { h.update(f).update(readFileSync(path.join(REPO, f))); } catch { h.update(`${f}:missing`); }
  }
  return h.digest('hex');
})();
export const tvLastPass = (() => { try { return readFileSync(TV_STAMP, 'utf8').trim(); } catch { return ''; } })();

// Through the gate the check's pages have the throw-away service for everything, and that one never connects to
// TradingView: the steps that need the box's real service (TradingView's feed, the open interest it records) are
// run on the LAN's address, not there.
export const RUN_TV = !GATE_MODE && (TV_CHECK === 'always' || (TV_CHECK !== 'never' && tvLastPass !== tvHash));
export const TV_VIEWPORT = 'desktop-1440';
/** Steps whose page reads what the box's real service has recorded over days (Hyperliquid's open interest): not through the gate, see RUN_TV. */
export const BOX_STEP_RE = /^liquidation heatmap on a Hyperliquid perp/;
/** The TradingView steps of this run: how many ran and how many of them failed (a full pass rewrites the stamp). */
export const tvSteps = { ran: 0, failed: 0 };

export const VIEWPORTS = [
  { name: 'desktop-1920', width: 1920, height: 1080, mobile: false, extras: false },
  { name: 'desktop-1440', width: 1440, height: 900, mobile: false, extras: true },
  { name: 'phone-390', width: 390, height: 844, mobile: true, extras: false },
].filter((v) => !ONLY || ONLY.includes(v.name));

export const PHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export const POLISH_WORDS = [
  'skali', 'wykres', 'wykresu', 'Zresetuj', 'Mózg', 'świec', 'Brak', 'Oczekiwanie', 'Kapitał', 'Cena', 'Pobieranie',
  'Skanowanie', 'Otwórz', 'Wyczyść', 'Kliknij', 'Dodaj', 'Usuń', 'Zamknij', 'Ustawienia', 'Wskaźniki', 'Szukaj',
  'Anuluj', 'Zapisz', 'Ładowanie', 'Sygnał', 'Kupno', 'Sprzedaż', 'Zysk', 'Strata', 'Świeca', 'Interwał',
];

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const sel = (testId, extra = '') => `[data-testid="${testId}"]${extra}`;
export const js = (value) => JSON.stringify(value);