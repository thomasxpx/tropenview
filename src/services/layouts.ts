import { readJson, Store, useStore, writeJson } from '../lib/store';

/**
 * Chart layouts as on TradingView: a named, saved copy of everything a chart layout holds (grid,
 * symbols, intervals, chart type, indicators, chart settings, sync options and every drawing).
 *
 * The app keeps its working state in separate localStorage keys; a layout is a snapshot of the
 * keys listed below. Opening another layout writes its snapshot back and reloads the page, the
 * way TradingView navigates to another chart URL. The switch is carried out here, at module load,
 * before any store has read its key, so nothing can write stale state over the new layout.
 */

interface LayoutDoc {
  id: string;
  name: string;
  savedAt: number;
  /** localStorage key to raw value. */
  data: Record<string, string>;
}

interface LayoutsState {
  layouts: LayoutDoc[];
  activeId: string;
  autosave: boolean;
  /** The working state differs from the saved copy (only kept up to date while autosave is off). */
  dirty: boolean;
}

const KEY = 'openview_layouts_v1';
const PENDING_KEY = 'openview_layout_pending';

/** The keys a layout carries. Watchlists, alerts and favourites belong to the browser, not to a layout. */
export const LAYOUT_KEYS = [
  'openview_panels_v1',
  'openview_active_chart',
  'openview_grid_layout',
  'openview_chart_type',
  'openview_indicators_v2',
  'openview_chart_settings_v1',
  'openview_layout_sync_v1',
  'openview_drawing_prefs_v1',
];
/** One key per symbol: `openview_drawings_v2_<symbol>`. */
export const LAYOUT_KEY_PREFIXES = ['openview_drawings_v2_'];
/** Drawings of the versions before the drawing system: converted once per symbol when no v2 entry exists. */
const LEGACY_DRAWINGS_PREFIX = 'openview_drawings_';
const EMPTY_DRAWINGS = '{"v":2,"drawings":[]}';

function isLayoutKey(key: string): boolean {
  return LAYOUT_KEYS.includes(key) || LAYOUT_KEY_PREFIXES.some((p) => key.startsWith(p));
}

function layoutKeysInStorage(): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && isLayoutKey(key)) keys.push(key);
    }
  } catch {
    /* storage unavailable */
  }
  return keys.sort();
}

/** The working state as it is in localStorage right now. */
function snapshotLayout(): Record<string, string> {
  const data: Record<string, string> = {};
  for (const key of layoutKeysInStorage()) {
    try {
      const value = localStorage.getItem(key);
      // A symbol whose drawings were all removed is the same as a symbol never drawn on.
      if (value !== null && value !== EMPTY_DRAWINGS) data[key] = value;
    } catch {
      /* storage unavailable */
    }
  }
  return data;
}

function applyLayout(data: Record<string, string>): void {
  try {
    layoutKeysInStorage().forEach((key) => localStorage.removeItem(key));
    Object.entries(data).forEach(([key, value]) => {
      if (isLayoutKey(key)) localStorage.setItem(key, value);
    });
    // A symbol without a v2 entry would get the old versions' drawings converted again: they belong
    // to the layout they were first seen in, so every other layout starts that symbol empty.
    const legacy: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(LEGACY_DRAWINGS_PREFIX) && !key.startsWith(LAYOUT_KEY_PREFIXES[0])) legacy.push(key.slice(LEGACY_DRAWINGS_PREFIX.length));
    }
    legacy.forEach((symbol) => {
      const key = `${LAYOUT_KEY_PREFIXES[0]}${symbol}`;
      if (localStorage.getItem(key) === null) localStorage.setItem(key, EMPTY_DRAWINGS);
    });
  } catch {
    /* storage unavailable */
  }
}

function sameData(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k] === b[k]);
}

let seq = 0;
function newId(): string {
  seq += 1;
  return `layout-${Date.now().toString(36)}-${seq.toString(36)}`;
}

function uniqueName(name: string, layouts: LayoutDoc[]): string {
  const base = name.trim() || 'Unnamed';
  if (!layouts.some((l) => l.name === base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!layouts.some((l) => l.name === candidate)) return candidate;
  }
}

/** The saved layouts as localStorage holds them; `fresh`: there were none, the working state became the first. */
function read(): { state: LayoutsState; fresh: boolean } {
  const raw = readJson<Partial<LayoutsState> | null>(KEY, null);
  const layouts: LayoutDoc[] = [];
  if (raw && Array.isArray(raw.layouts)) {
    for (const l of raw.layouts) {
      if (!l || typeof l.id !== 'string' || typeof l.name !== 'string' || !l.data || typeof l.data !== 'object') continue;
      const data: Record<string, string> = {};
      Object.entries(l.data).forEach(([k, v]) => {
        if (typeof v === 'string' && isLayoutKey(k)) data[k] = v;
      });
      layouts.push({ id: l.id, name: l.name || 'Unnamed', savedAt: typeof l.savedAt === 'number' ? l.savedAt : 0, data });
    }
  }
  const fresh = layouts.length === 0;
  if (fresh) layouts.push({ id: 'default', name: 'Unnamed', savedAt: Date.now(), data: snapshotLayout() });
  const state: LayoutsState = {
    layouts,
    activeId: layouts.some((l) => l.id === raw?.activeId) ? (raw!.activeId as string) : layouts[0].id,
    autosave: raw?.autosave !== false,
    dirty: false,
  };
  return { state, fresh };
}

function load(): LayoutsState {
  const { state, fresh } = read();

  // A layout switch asked for before the reload: store the outgoing layout, then lay out the new one.
  let pending: string | null = null;
  try {
    pending = localStorage.getItem(PENDING_KEY);
    if (pending !== null) localStorage.removeItem(PENDING_KEY);
  } catch {
    /* storage unavailable */
  }
  if (pending && pending !== state.activeId) {
    const target = state.layouts.find((l) => l.id === pending);
    if (target) {
      if (state.autosave) {
        const current = snapshotLayout();
        state.layouts = state.layouts.map((l) => (l.id === state.activeId ? { ...l, data: current, savedAt: Date.now() } : l));
      }
      applyLayout(target.data);
      state.activeId = target.id;
    }
  }
  if (fresh || pending) writeJson(KEY, { layouts: state.layouts, activeId: state.activeId, autosave: state.autosave });
  return state;
}

const layoutsStore = new Store<LayoutsState>(load());
/** While the store takes what localStorage holds (a change from another browser), it does not write it back. */
let reading = false;
/** Until then the timer leaves the saved copy alone: the other browser's own copy of what it changed is on its way. */
let holdUntil = 0;
layoutsStore.subscribe(() => {
  if (reading) return;
  const s = layoutsStore.get();
  writeJson(KEY, { layouts: s.layouts, activeId: s.activeId, autosave: s.autosave });
});

export function useLayouts(): LayoutsState {
  return useStore(layoutsStore);
}

export function activeLayout(state: LayoutsState = layoutsStore.get()): LayoutDoc {
  return state.layouts.find((l) => l.id === state.activeId) ?? state.layouts[0];
}

function switchTo(id: string): void {
  try {
    localStorage.setItem(PENDING_KEY, id);
  } catch {
    return;
  }
  window.location.reload();
}

export const Layouts = {
  /** Store the working state in the active layout. */
  save(): void {
    const data = snapshotLayout();
    layoutsStore.set((prev) => ({
      ...prev,
      dirty: false,
      layouts: prev.layouts.map((l) => (l.id === prev.activeId ? { ...l, data, savedAt: Date.now() } : l)),
    }));
  },

  /** Whether the working state differs from the saved copy of the active layout. */
  hasUnsavedChanges(): boolean {
    return !sameData(snapshotLayout(), activeLayout().data);
  },

  /** Called on a timer: with autosave the layout follows the working state, without it the "Save" hint does. */
  tick(): void {
    const state = layoutsStore.get();
    const changed = !sameData(snapshotLayout(), activeLayout(state).data);
    if (changed && state.autosave) {
      if (Date.now() >= holdUntil) Layouts.save();
    } else if (changed !== state.dirty) {
      // (The hint is this window's own business: it is not a change of the saved layouts.)
      reading = true;
      try {
        layoutsStore.set((prev) => ({ ...prev, dirty: changed }));
      } finally {
        reading = false;
      }
    }
  },

  /**
   * localStorage changed under the page (another browser of the account, another tab). `working`: keys of the
   * working state changed, so the saved copy is left alone for a moment: the browser that made the change saves
   * its own copy and sends it along, and two copies that differ only in their time would go to and fro. `saved`:
   * the saved layouts themselves changed and are read again. True when another layout was opened over there: this
   * page then holds the working state of a layout that is no longer the open one, and has to load anew.
   */
  changedOutside(what: { working: boolean; saved: boolean }): boolean {
    if (what.working) holdUntil = Date.now() + 8000;
    if (!what.saved) return false;
    const before = layoutsStore.get();
    const next = read().state;
    reading = true;
    try {
      layoutsStore.set({ ...next, dirty: before.dirty });
    } finally {
      reading = false;
    }
    return next.activeId !== before.activeId;
  },

  setAutosave(on: boolean): void {
    layoutsStore.set((prev) => ({ ...prev, autosave: on }));
    Layouts.tick();
  },

  rename(id: string, name: string): void {
    const next = name.trim();
    if (!next) return;
    layoutsStore.set((prev) => ({ ...prev, layouts: prev.layouts.map((l) => (l.id === id ? { ...l, name: next } : l)) }));
  },

  /** A copy of the working state under a new name; it becomes the active layout (nothing on screen changes). */
  copy(name: string): string {
    const id = newId();
    const data = snapshotLayout();
    layoutsStore.set((prev) => ({
      ...prev,
      dirty: false,
      layouts: [...prev.layouts, { id, name: uniqueName(name, prev.layouts), savedAt: Date.now(), data }],
      activeId: id,
    }));
    return id;
  },

  /** A new, empty layout (default chart); the page reloads into it. */
  create(name: string): void {
    const id = newId();
    layoutsStore.set((prev) => ({
      ...prev,
      layouts: [...prev.layouts, { id, name: uniqueName(name, prev.layouts), savedAt: Date.now(), data: {} }],
    }));
    switchTo(id);
  },

  /** Open a saved layout; the page reloads into it. */
  open(id: string): void {
    const state = layoutsStore.get();
    if (id === state.activeId || !state.layouts.some((l) => l.id === id)) return;
    switchTo(id);
  },

  /** Delete a saved layout (not the one on screen). */
  remove(id: string): void {
    layoutsStore.set((prev) => (id === prev.activeId ? prev : { ...prev, layouts: prev.layouts.filter((l) => l.id !== id) }));
  },
};

/** "BTCUSDT, 15m" plus the chart count of a saved layout, for the list of layouts. */
export function describeLayout(doc: LayoutDoc): string {
  try {
    const panels = JSON.parse(doc.data.openview_panels_v1 ?? 'null') as Array<{ id: string; symbol: string; interval: string }> | null;
    const grid = doc.data.openview_grid_layout ?? '1x1';
    const count = LAYOUT_CHART_COUNT[grid] ?? 1;
    const activeId = doc.data.openview_active_chart ?? 'chart-1';
    const first = Array.isArray(panels) ? panels.find((p) => p.id === activeId) ?? panels[0] : null;
    // A spread's id is "=" and its expression.
    const symbol = first ? first.symbol.replace(/^=\??/, '').replace(/^(HL|BYBIT|OKX|ALPACA|DEX):/, '').replace(/^[a-z0-9]+:/, '') : 'BTCUSDT';
    const interval = first ? first.interval : '15m';
    return `${symbol}, ${interval}${count > 1 ? ` · ${count} charts` : ''}`;
  } catch {
    return '';
  }
}

/** Charts per grid id (also read by App). */
export const LAYOUT_CHART_COUNT: Record<string, number> = {
  '1x1': 1,
  '1x2': 2,
  '2x1': 2,
  '1x3': 3,
  '3x1': 3,
  '1+2': 3,
  '2+1': 3,
  '2/1': 3,
  '1/2': 3,
  '2x2': 4,
  '1x4': 4,
  '4x1': 4,
  '1+3': 4,
};

/** What the charts of a grid share (TradingView's "Sync in layout"). */
export interface SyncOptions {
  symbol: boolean;
  interval: boolean;
  crosshair: boolean;
  time: boolean;
  dateRange: boolean;
}

const SYNC_KEY = 'openview_layout_sync_v1';
const SYNC_DEFAULT: SyncOptions = { symbol: false, interval: false, crosshair: true, time: false, dateRange: false };

export function loadSync(): SyncOptions {
  const raw = readJson<Partial<SyncOptions> | null>(SYNC_KEY, null);
  const out = { ...SYNC_DEFAULT };
  if (raw && typeof raw === 'object') {
    (Object.keys(out) as Array<keyof SyncOptions>).forEach((k) => {
      if (typeof raw[k] === 'boolean') out[k] = raw[k] as boolean;
    });
  } else {
    // The crosshair switch of the earlier versions.
    try {
      if (localStorage.getItem('openview_sync_crosshair') === '0') out.crosshair = false;
    } catch {
      /* storage unavailable */
    }
  }
  return out;
}

export function saveSync(sync: SyncOptions): void {
  writeJson(SYNC_KEY, sync);
}
