import { readJson, writeJson } from '../../lib/store';
import { DPoint, Drawing, DrawingStyle, LEGACY_TOOLS, MAX_DRAWINGS, MAX_STROKE_POINTS, cloneDrawing, newDrawingId, toolDef } from './types';

/**
 * Drawings are saved per symbol (one list for every interval of that symbol)
 * in localStorage. Charts of a grid that show the same symbol share the list
 * through the change listeners below.
 */

const KEY = 'openview_drawings_v2_';
const LEGACY_KEY = 'openview_drawings_';
const DEFAULTS_KEY = 'openview_drawing_defaults_v1';

interface Doc {
  v: 2;
  drawings: Drawing[];
}

interface LegacyOverlay {
  name?: string;
  points?: Array<{ timestamp?: number; value?: number }>;
  symbol?: string;
}

const NEEDED: Record<string, number> = { hLine: 1, hRay: 1, vLine: 1, parallelChannel: 3 };

function sanitize(raw: unknown): Drawing[] {
  if (!Array.isArray(raw)) return [];
  const out: Drawing[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Drawing;
    const def = toolDef(d.tool);
    if (!def || def.transient || !Array.isArray(d.points)) continue;
    const points: DPoint[] = d.points
      .filter((p) => p && Number.isFinite(p.time) && Number.isFinite(p.price))
      .slice(0, MAX_STROKE_POINTS)
      .map((p) => ({ time: p.time, price: p.price }));
    if (points.length === 0) continue;
    let id = typeof d.id === 'string' && d.id ? d.id : newDrawingId();
    if (ids.has(id)) id = newDrawingId();
    ids.add(id);
    out.push({
      id,
      tool: d.tool,
      points,
      style: { ...cloneDrawing(def.style), ...(d.style && typeof d.style === 'object' ? d.style : {}) },
      ...(typeof d.text === 'string' ? { text: d.text.slice(0, 2000) } : {}),
      ...(d.locked ? { locked: true } : {}),
      ...(d.hidden ? { hidden: true } : {}),
      ...(d.visibility && typeof d.visibility === 'object' ? { visibility: d.visibility } : {}),
      ...(typeof d.name === 'string' && d.name ? { name: d.name.slice(0, 80) } : {}),
      ...(d.data && typeof d.data === 'object' && !Array.isArray(d.data) ? { data: d.data } : {}),
    });
    if (out.length >= MAX_DRAWINGS) break;
  }
  return out;
}

/** Drawings saved by the earlier versions (`{ name, points: [{ timestamp, value }] }`). */
function migrate(symbol: string): Drawing[] {
  const raw = readJson<unknown>(`${LEGACY_KEY}${symbol}`, null);
  if (!Array.isArray(raw)) return [];
  const out: Drawing[] = [];
  for (const item of raw as LegacyOverlay[]) {
    if (!item || typeof item.name !== 'string') continue;
    const tool = LEGACY_TOOLS[item.name];
    const def = toolDef(tool);
    if (!def || (item.symbol && item.symbol !== symbol)) continue;
    const points = (item.points ?? [])
      .filter((p) => typeof p.timestamp === 'number' && typeof p.value === 'number')
      .map((p) => ({ time: p.timestamp as number, price: p.value as number }));
    const need = NEEDED[tool] ?? 2;
    if (points.length < need) continue;
    out.push({ id: newDrawingId(), tool, points: points.slice(0, need), style: cloneDrawing(def.style), ...(def.text !== undefined ? { text: def.text } : {}) });
  }
  return out;
}

export function loadDrawings(symbol: string): Drawing[] {
  const doc = readJson<Doc | null>(`${KEY}${symbol}`, null);
  if (doc && Array.isArray(doc.drawings)) return sanitize(doc.drawings);
  const migrated = migrate(symbol);
  if (migrated.length > 0) writeJson(`${KEY}${symbol}`, { v: 2, drawings: migrated } satisfies Doc);
  return migrated;
}

type Listener = (source: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

/** Save and tell the other charts that show this symbol (`source` is the one that changed it). */
export function saveDrawings(symbol: string, list: Drawing[], source?: unknown): void {
  if (!symbol) return;
  // An empty list is written too: without the v2 entry the old key would be migrated again.
  // (The old key itself is left alone; it may hold overlays of tools this version does not know.)
  writeJson(`${KEY}${symbol}`, { v: 2, drawings: list } satisfies Doc);
  listeners.get(symbol)?.forEach((fn) => fn(source));
}

/** `source` of a change that was not made on this page. */
const OUTSIDE = Symbol('outside');

/**
 * localStorage changed under the page (another browser of the account, another tab): the charts that show the
 * symbol read its drawings again, and the tools' default styles are read again when next asked for.
 */
export function drawingsChangedOutside(key: string): boolean {
  if (key === DEFAULTS_KEY) {
    defaults = null;
    return true;
  }
  if (!key.startsWith(KEY)) return false;
  listeners.get(key.slice(KEY.length))?.forEach((fn) => fn(OUTSIDE));
  return true;
}

export function onDrawingsChange(symbol: string, fn: Listener): () => void {
  let set = listeners.get(symbol);
  if (!set) {
    set = new Set();
    listeners.set(symbol, set);
  }
  set.add(fn);
  return () => {
    set?.delete(fn);
  };
}

// --- default style of each tool ("Save as default" in the settings dialog) -----

let defaults: Record<string, DrawingStyle> | null = null;

function savedDefaults(): Record<string, DrawingStyle> {
  if (!defaults) {
    const raw = readJson<Record<string, DrawingStyle> | null>(DEFAULTS_KEY, null);
    defaults = raw && typeof raw === 'object' ? raw : {};
  }
  return defaults;
}

/** Style a new drawing of this tool starts with. */
export function styleFor(tool: string): DrawingStyle {
  const def = toolDef(tool);
  return { ...cloneDrawing(def?.style ?? {}), ...cloneDrawing(savedDefaults()[tool] ?? {}) };
}

export function saveDefaultStyle(tool: string, style: DrawingStyle): void {
  const all = { ...savedDefaults(), [tool]: cloneDrawing(style) };
  defaults = all;
  writeJson(DEFAULTS_KEY, all);
}

export function clearDefaultStyle(tool: string): void {
  const all = { ...savedDefaults() };
  delete all[tool];
  defaults = all;
  writeJson(DEFAULTS_KEY, all);
}
