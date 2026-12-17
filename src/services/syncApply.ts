/**
 * What another browser of the account changed, taken into the open page. services/sync.ts has written the keys
 * into localStorage; here the stores that hold them in memory read them again. (Another tab of this browser
 * arrives the same way.)
 *
 * What follows live is what a person has made: the drawings of every symbol, the tools' defaults and the drawing
 * toolbar, the watchlists with their flags and columns, the chart settings, templates and colours, the indicators
 * and the favourites (App holds those and listens itself), the saved layouts, the Alpaca keys.
 *
 * What does not follow is what this window shows: its grid, the symbol and interval of each chart, the chart
 * type, the open side panel, the pane scales. Those keys are in localStorage for this browser's next start, but a
 * window that is open keeps its own view, as two tabs always did and as TradingView does: two screens side by
 * side can show two things, and a window left open does not load every symbol that is looked at elsewhere. The one
 * exception is another layout being opened: its working state has replaced this page's, so the page loads anew
 * into it, as it does when the layout is switched here.
 *
 * And the other way: before this browser's changes are sent, the open layout's saved copy is brought up to them
 * (its autosave otherwise follows on a timer, up to 1.5 s behind, and went up one send late or not at all).
 */
import { drawingPrefs } from '../chart/drawings/prefs';
import { drawingsChangedOutside } from '../chart/drawings/store';
import { chartSettings } from '../lib/chartSettings';
import { reloadAlpacaKeys } from './alpaca';
import { LAYOUT_KEYS, LAYOUT_KEY_PREFIXES, Layouts } from './layouts';
import { Sync } from './sync';
import { reloadTvSession } from './tv';
import { reloadWatchlists } from './watchlists';

let started = false;
let reloadTimer: number | null = null;

export function startSyncApply(): void {
  if (started) return;
  started = true;
  Sync.beforeSend(() => Layouts.tick());
  Sync.onRemote((keys) => {
    let working = false;
    let saved = false;
    let settings = false;
    let prefs = false;
    for (const key of keys) {
      if (LAYOUT_KEYS.includes(key) || LAYOUT_KEY_PREFIXES.some((p) => key.startsWith(p))) working = true;
      if (drawingsChangedOutside(key)) continue;
      if (key === 'openview_layouts_v1') saved = true;
      else if (key === 'openview_drawing_prefs_v1' || key === 'openview_keep_drawing') prefs = true;
      else if (key === 'openview_chart_settings_v1' || key === 'openview_chart_default_template_v1') settings = true;
      else if (key === 'openview_watchlists_v3' || key === 'openview_watchlist_v2') reloadWatchlists();
      else if (key === 'openview_alpaca_keys_v1') reloadAlpacaKeys();
      else if (key === 'openview_tv_session_v1') reloadTvSession();
    }
    if (prefs) drawingPrefs.reload();
    if (settings) chartSettings.reload();
    const switched = Layouts.changedOutside({ working, saved });
    if (switched || reloadTimer !== null) {
      // Another layout was opened over there. Its keys may still be arriving: the page loads anew once they are quiet.
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
      reloadTimer = window.setTimeout(() => window.location.reload(), 2500);
    }
  });
}
