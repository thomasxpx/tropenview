import { Store, readJson, useStore, writeJson } from '../../lib/store';
import type { CursorMode, MagnetMode } from './types';

/**
 * State of the left toolbar that outlives a reload: the toggles (magnet, stay
 * in drawing mode, lock all, hide all), the cursor, the favourite tools, the
 * tool each group button shows, and where the floating toolbar was dragged to.
 */

interface DrawingPrefs {
  magnetOn: boolean;
  /** Strength the magnet has while it is on. */
  magnetMode: Exclude<MagnetMode, 'off'>;
  keep: boolean;
  lockAll: boolean;
  hideAll: boolean;
  cursor: CursorMode;
  favorites: string[];
  /** Last tool used of each toolbar group. */
  lastUsed: Record<string, string>;
  /** Top left of the floating drawing toolbar inside the chart, once it was dragged. */
  toolbarPos: { x: number; y: number } | null;
  /** "Always remove locked drawings" of the remove menu. */
  removeLocked: boolean;
}

const KEY = 'openview_drawing_prefs_v1';

function legacyKeep(): boolean {
  try {
    return localStorage.getItem('openview_keep_drawing') === '1';
  } catch {
    return false;
  }
}

function load(): DrawingPrefs {
  const raw = readJson<Partial<DrawingPrefs> | null>(KEY, null) ?? {};
  const cursors: CursorMode[] = ['cross', 'dot', 'arrow', 'eraser'];
  return {
    magnetOn: raw.magnetOn === true,
    magnetMode: raw.magnetMode === 'strong' ? 'strong' : 'weak',
    keep: typeof raw.keep === 'boolean' ? raw.keep : legacyKeep(),
    lockAll: raw.lockAll === true,
    hideAll: raw.hideAll === true,
    cursor: cursors.includes(raw.cursor as CursorMode) ? (raw.cursor as CursorMode) : 'cross',
    favorites: Array.isArray(raw.favorites) ? raw.favorites.filter((f) => typeof f === 'string').slice(0, 60) : [],
    lastUsed: raw.lastUsed && typeof raw.lastUsed === 'object' ? raw.lastUsed : {},
    toolbarPos:
      raw.toolbarPos && Number.isFinite(raw.toolbarPos.x) && Number.isFinite(raw.toolbarPos.y) ? { x: raw.toolbarPos.x, y: raw.toolbarPos.y } : null,
    removeLocked: raw.removeLocked !== false,
  };
}

const store = new Store<DrawingPrefs>(load());
/** While the store takes what localStorage holds (a change from another browser), it does not write it back. */
let reading = false;
store.subscribe(() => {
  if (!reading) writeJson(KEY, store.get());
});

export const drawingPrefs = {
  get: store.get,
  subscribe: store.subscribe,
  /** localStorage changed under the page: read it again. */
  reload(): void {
    const next = load();
    if (JSON.stringify(next) === JSON.stringify(store.get())) return;
    reading = true;
    try {
      store.set(next);
    } finally {
      reading = false;
    }
  },
  set(patch: Partial<DrawingPrefs>): void {
    store.set((prev) => ({ ...prev, ...patch }));
  },
  toggleFavorite(tool: string): void {
    store.set((prev) => ({
      ...prev,
      favorites: prev.favorites.includes(tool) ? prev.favorites.filter((t) => t !== tool) : [...prev.favorites, tool],
    }));
  },
  used(group: string, tool: string): void {
    if (store.get().lastUsed[group] === tool) return;
    store.set((prev) => ({ ...prev, lastUsed: { ...prev.lastUsed, [group]: tool } }));
  },
};

export function useDrawingPrefs(): DrawingPrefs {
  return useStore(store);
}

/** The magnet as the drawing controller takes it. */
export function magnetOf(prefs: DrawingPrefs): MagnetMode {
  return prefs.magnetOn ? prefs.magnetMode : 'off';
}
