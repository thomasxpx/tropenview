import { forgetChart, historyFor } from '../history';
import type { Logical } from 'lightweight-charts';
import type { ChartEngine } from '../engine';
import { formatPrice, formatTvVolume } from '../../lib/format';
import { CHART_FONT } from '../primitives';
import { intervalDef, intervalMs, isIntraday } from '../../lib/intervals';
import { parseColor } from '../../lib/color';
import { copyText } from '../../lib/clipboard';
import type { IndicatorVisibility } from '../../types';
import { A, ALT, KEY, MOD, SHIFT, hashOf, keyCodeOf } from '../../lib/hotkeys';
import { XY, simplify, snap45, snapSquare } from './geom';
import type { LayerPainter } from './layer';
import { hitHandle, hitPrims, onImageReady, paintHandles, paintPrims, primsInBox } from './render';
import { Built, Env, ShiftSnap, build, completePoints, dragHandle, shiftSnapDraft, shiftSnapHandle, translate } from './shapes';
import { onLowerBars } from './lowerBars';
import { loadDrawings, onDrawingsChange, saveDrawings, styleFor } from './store';
import { TOOL_IMPLS } from './tools';
import {
  CursorMode,
  DPoint,
  Drawing,
  DrawingStyle,
  MAX_DRAWINGS,
  MAX_STROKE_POINTS,
  MagnetMode,
  TOOL_HOTKEYS,
  ToolDef,
  cloneDrawing,
  newDrawingId,
  toolDef,
} from './types';

/** TradingView's double click (mouse-event-handler: `ResetClick`, the Manhattan distances of a double click and a double tap). */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_DISTANCE = 5;
const DOUBLE_TAP_DISTANCE = 30;

/**
 * Drawing interaction of one chart: placing tools with clicks, drags or touch,
 * selecting, moving and reshaping drawings, undo and redo, and painting it all
 * through the chart's DrawingLayer. React reads its state with `subscribe` and
 * calls the public methods; nothing here depends on React.
 */

interface DrawingHost {
  chartId: string;
  symbol(): string;
  engine: ChartEngine;
  /** The chart element: pointer events are taken from it in the capture phase. */
  el: HTMLElement;
  interval(): string;
  focused(): boolean;
  /** A drawing was finished with "keep drawing" off, or the tool was abandoned. */
  onToolDone(): void;
  onPickTool(tool: string): void;
  onOpenSettings(id: string): void;
  onEditText(id: string): void;
  /** Long press on a drawing (touch). */
  onContextMenu(id: string, clientX: number, clientY: number): void;
}

interface DrawingOptions {
  magnet: MagnetMode;
  keep: boolean;
  lockAll: boolean;
  hideAll: boolean;
  cursor: CursorMode;
}

interface Draft {
  tool: ToolDef;
  points: DPoint[];
  /** Pointer position while the next point is not placed yet. */
  cursor: DPoint | null;
  text?: string;
}

interface Press {
  x: number;
  y: number;
  pointer: number;
  touch: boolean;
  moved: boolean;
  /** The press itself put the first point down (so a drag can place the second). */
  placed: boolean;
  /** `timeStamp` of the pointer event that pressed. */
  t: number;
  /** The drawing pressed on was selected already. */
  was?: boolean;
}

interface Drag {
  /** The drawing under the pointer. */
  id: string;
  /** Anchor being dragged, or null / -1 for the body: then every drawing of `starts` moves. */
  handle: number | null;
  /** The drawings that move (the selection for a body drag), as they were when the press began. */
  starts: Drawing[];
  x: number;
  y: number;
  started: boolean;
  clone: boolean;
}

interface Band {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const INLINE_TEXT = new Set(['text', 'note', 'callout', 'pin', 'comment', 'signpost']);
const SELECT_BAND = 'rgba(41, 98, 255, 0.25)';
const bad = (p: DPoint): boolean => !Number.isFinite(p.time) || !Number.isFinite(p.price);

/** Copied drawings, shared by the charts of the page. */
let clipboard: Drawing[] = [];
/**
 * What the system clipboard holds while the copied drawings are its newest content: their title, written there on
 * copy (TradingView writes the title beside its own data). A paste that brings anything else was copied later, on
 * the chart or elsewhere; null when the title could not be written.
 */
let clipboardMark: string | null = null;
let clipboardAt = 0;
const CLIPBOARD_KEY = 'openview_drawing_clipboard_v1';

/** The copied drawings as another tab of the app left them (TradingView pastes from one chart tab into another). */
function sharedClipboard(): { mark: string; at: number; items: Drawing[] } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null') as { mark?: unknown; at?: unknown; items?: unknown } | null;
    if (!raw || typeof raw.mark !== 'string' || typeof raw.at !== 'number' || !Array.isArray(raw.items)) return null;
    const items = (raw.items as Drawing[]).filter((d) => d && typeof d.id === 'string' && typeof d.tool === 'string' && Array.isArray(d.points) && !!d.style && typeof d.style === 'object');
    return items.length > 0 ? { mark: raw.mark, at: raw.at, items } : null;
  } catch {
    return null;
  }
}

function visibleOn(visibility: IndicatorVisibility | undefined, interval: string): boolean {
  if (!visibility) return true;
  const iv = intervalDef(interval);
  const rule =
    iv.unit === 's' ? visibility.seconds : iv.unit === 'm' ? visibility.minutes : iv.unit === 'h' ? visibility.hours
    : iv.unit === 'd' ? visibility.days : iv.unit === 'w' ? visibility.weeks : visibility.months;
  if (!rule) return true;
  return rule[0] && iv.span >= rule[1] && iv.span <= rule[2];
}

function textOn(background: string): string {
  const c = parseColor(background);
  if (!c) return '#FFFFFF';
  return (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 > 170 ? '#000000' : '#FFFFFF';
}

export class DrawingController implements LayerPainter {
  private list: Drawing[] = [];
  private symbol = '';
  private unsubscribeStore: (() => void) | null = null;
  /** Selected drawings; the last one is the primary, the one the floating toolbar and the dialogs work on. */
  private picked: string[] = [];
  private hoverId: string | null = null;
  private hoverHandle: number | null = null;
  private toolId: string | null = null;
  private toolText: string | undefined;
  /** A tool the chart handles itself (fixed range volume profile) is active. */
  private external = false;
  private draft: Draft | null = null;
  private strokePx: XY[] = [];
  private measure: Drawing | null = null;
  private press: Press | null = null;
  private drag: Drag | null = null;
  /** Ctrl / ⌘ + drag on the empty chart: the selection box, in pane pixels. */
  private band: Band | null = null;
  private deselect: XY | null = null;
  private blockTouch = false;
  private longPress = 0;
  /** The press of the first click of a possible double click: its event time and its place. */
  private lastTap: { t: number; x: number; y: number; id: string } | null = null;
  /** `timeStamp` of the last pointer press. */
  private downT = 0;
  private lastSelect = 0;
  private opts: DrawingOptions = { magnet: 'off', keep: false, lockAll: false, hideAll: false, cursor: 'cross' };
  private editBase: string | null = null;
  private cache = new Map<string, Built>();
  private cacheKey = '';
  private version = 0;
  private listeners = new Set<() => void>();
  private cleanup: Array<() => void> = [];
  private mods = { shift: false, ctrl: false };
  /** Last pointer position in pane pixels: a modifier pressed or released without moving re-applies the gesture there. */
  private lastXY: { x: number; y: number } | null = null;
  private pointerInPane = false;
  /** Drawing whose text is being typed in the inline editor (its own text is not painted meanwhile). */
  private editingId: string | null = null;
  /** The part of a drawing that is active: the cell of a table that is written in. */
  private part: { id: string; at: number[] } | null = null;

  constructor(private readonly host: DrawingHost) {
    const el = host.el;
    el.style.touchAction = 'none';
    host.engine.drawings.painter = this;
    // The crosshair follows the magnet, so the bar and the OHLC value a point will take are visible before the click.
    host.engine.crosshairAligner = (index, price, y) => (this.opts.cursor === 'cross' || this.toolId || this.drag ? this.snapPrice(index, price, y) : null);
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
      el.addEventListener(type, fn, { capture: true });
      this.cleanup.push(() => el.removeEventListener(type, fn, { capture: true }));
    };
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.onUp(e, false));
    on('pointercancel', (e) => this.onUp(e, true));
    // Lightweight Charts reads touch events: while a drawing gesture runs they must not reach it.
    const touch = (e: TouchEvent): void => {
      if (!this.blockTouch) return;
      e.stopPropagation();
      if ((e.type === 'touchend' || e.type === 'touchcancel') && e.touches.length === 0) this.blockTouch = false;
    };
    on('touchstart', touch);
    on('touchmove', touch);
    on('touchend', touch);
    on('touchcancel', touch);
    on('pointerleave', () => {
      this.pointerInPane = false;
    });
    // The shortcuts themselves come in through `handleKey`; here only the modifiers of a running gesture are followed.
    const key = (e: KeyboardEvent): void => this.modsChanged(e);
    const keyUp = (e: KeyboardEvent): void => this.modsChanged(e);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', keyUp);
    this.cleanup.push(() => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', keyUp);
    });
    // A picture of a drawing that has just loaded.
    this.cleanup.push(onImageReady(() => this.repaint()));
    // Bars of another interval that a drawing is computed from came in: what was built from the old ones is stale.
    this.cleanup.push(
      onLowerBars(() => {
        this.cacheKey = '';
        this.repaint();
      })
    );
  }

  destroy(): void {
    forgetChart(this.host.chartId);
    window.clearTimeout(this.longPress);
    window.clearTimeout(this.pasteTimer);
    this.cleanup.forEach((fn) => fn());
    this.cleanup = [];
    this.unsubscribeStore?.();
    if (this.host.engine.drawings.painter === this) this.host.engine.drawings.painter = null;
    if (this.host.engine.crosshairAligner) this.host.engine.crosshairAligner = null;
    this.listeners.clear();
  }

  // --- state for React ---------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getVersion = (): number => this.version;

  private bump(): void {
    this.version++;
    this.cacheKey = '';
    this.listeners.forEach((fn) => fn());
  }

  private repaint(): void {
    this.cacheKey = '';
    this.host.engine.drawings.requestUpdate();
  }

  drawings(): readonly Drawing[] {
    return this.list;
  }

  get(id: string | null): Drawing | null {
    return id ? this.list.find((d) => d.id === id) ?? null : null;
  }

  private get selectedId(): string | null {
    return this.picked.length > 0 ? this.picked[this.picked.length - 1] : null;
  }

  private set selectedId(id: string | null) {
    this.picked = id ? [id] : [];
  }

  /** The primary selected drawing. */
  selected(): Drawing | null {
    return this.get(this.selectedId);
  }

  /** Every selected drawing (Ctrl / ⌘ + click adds one, Ctrl / ⌘ + drag on the chart boxes them). */
  selectedIds(): readonly string[] {
    return this.picked;
  }

  isSelected(id: string): boolean {
    return this.picked.includes(id);
  }

  private pruneSelection(): void {
    if (this.picked.some((id) => !this.get(id))) this.picked = this.picked.filter((id) => !!this.get(id));
  }

  count(): number {
    return this.list.length;
  }

  activeTool(): string | null {
    return this.toolId;
  }

  options(): DrawingOptions {
    return this.opts;
  }

  private get history() {
    return historyFor(this.host.chartId, this.host.symbol());
  }

  canUndo(): boolean {
    return this.history.canUndo();
  }

  canRedo(): boolean {
    return this.history.canRedo();
  }

  /** Whether the drawing shows on the chart's interval (Visibility tab). */
  visible(d: Drawing): boolean {
    return visibleOn(d.visibility, this.host.interval());
  }

  /** A pointer press was just used for a drawing: the chart must not treat it as a click of its own. */
  recentlyHandled(): boolean {
    return performance.now() - this.lastSelect < 450 || !!this.toolId || !!this.drag;
  }

  // --- symbol, tool, options ---------------------------------------------------

  setSymbol(symbol: string): void {
    if (symbol === this.symbol) return;
    this.unsubscribeStore?.();
    this.symbol = symbol;
    this.list = loadDrawings(symbol);
    this.selectedId = null;
    this.hoverId = null;
    this.draft = null;
    this.measure = null;
    this.drag = null;
    this.band = null;
    this.editBase = null;
    this.unsubscribeStore = onDrawingsChange(symbol, (source) => {
      if (source === this) return;
      // A stale gesture must not save its pre-sync snapshot over a remote edit.
      this.editBase = null;
      this.drag = null;
      this.syncScroll();
      this.list = loadDrawings(symbol);
      this.pruneSelection();
      this.repaint();
      this.bump();
    });
    this.repaint();
    this.bump();
  }

  /** `tool` is a drawing tool id, "emoji:<char>", another tool of the chart, or null for the cursor. */
  setTool(tool: string | null): void {
    let id = tool;
    let text: string | undefined;
    if (tool && tool.startsWith('emoji:')) {
      id = 'emoji';
      text = tool.slice(6);
    }
    const def = toolDef(id);
    // A tool that opens a dialog (Image, Post, Idea) is not placed by clicks: the chart stays with the cursor.
    const next = def && !def.dialog ? def.id : null;
    this.external = !!tool && !def;
    if (next === this.toolId && text === this.toolText) return;
    this.toolId = next;
    this.toolText = text;
    this.draft = null;
    this.strokePx = [];
    this.press = null;
    if (next) {
      this.selectedId = null;
      this.measure = null;
    }
    this.syncScroll();
    this.repaint();
    this.bump();
  }

  setOptions(next: Partial<DrawingOptions>): void {
    const before = this.opts;
    this.opts = { ...before, ...next };
    if (this.opts.hideAll && !before.hideAll) {
      this.selectedId = null;
      this.hoverId = null;
    }
    if (this.opts.cursor !== before.cursor) this.host.engine.setCrosshairLines(this.opts.cursor === 'cross' || this.opts.cursor === 'eraser');
    this.repaint();
    this.bump();
  }

  private syncScroll(): void {
    this.host.engine.setDragScroll(!this.toolId && !this.drag);
  }

  // --- mutations ---------------------------------------------------------------

  private snapshot(): string {
    return JSON.stringify(this.list);
  }

  private persist(): void {
    saveDrawings(this.symbol, this.list, this);
  }

  private record(before: Drawing[], after: Drawing[]) {
    const symbol = this.symbol;
    this.history.entities(before, after, () => this.symbol === symbol ? this.list : loadDrawings(symbol), next => {
      if (this.symbol !== symbol) return saveDrawings(symbol, next);
      this.editBase = null;
      this.drag = null;
      this.list = next;
      this.pruneSelection();
      this.commit(next, false);
    });
  }

  private commit(next: Drawing[], record = true): void {
    if (record) this.record(this.list, next);
    this.list = next;
    if (this.editBase === null) this.persist();
    this.repaint();
    this.bump();
  }

  /** Start of a change that is previewed step by step (a drag, the settings dialog). */
  beginEdit(): void {
    if (this.editBase === null) this.editBase = this.snapshot();
  }

  /** Keep the previewed change as one undo step. */
  endEdit(): void {
    if (this.editBase === null) return;
    this.record(JSON.parse(this.editBase) as Drawing[], this.list);
    this.editBase = null;
    this.persist();
    this.bump();
  }

  /** Put the drawings back as they were at `beginEdit`. */
  cancelEdit(): void {
    if (this.editBase === null) return;
    this.list = JSON.parse(this.editBase) as Drawing[];
    this.editBase = null;
    this.pruneSelection();
    this.persist();
    this.repaint();
    this.bump();
  }

  undo(): void {
    if (!this.drag && this.editBase === null) this.history.undo();
  }

  redo(): void {
    if (!this.drag && this.editBase === null) this.history.redo();
  }

  /** Select one drawing (or none). With `toggle` it joins the selection or leaves it, as a Ctrl / ⌘ + click does. */
  select(id: string | null, toggle = false): void {
    const valid = id && this.get(id) ? id : null;
    let next: string[];
    if (toggle && valid) next = this.picked.includes(valid) ? this.picked.filter((x) => x !== valid) : [...this.picked, valid];
    else next = valid ? [valid] : [];
    if (next.length === this.picked.length && next.every((x, i) => x === this.picked[i])) return;
    this.picked = next;
    if (this.part && !next.includes(this.part.id)) this.part = null;
    this.repaint();
    this.bump();
  }

  selectMany(ids: string[]): void {
    this.picked = [...new Set(ids)].filter((id) => !!this.get(id));
    this.repaint();
    this.bump();
  }

  /** Change a drawing. With `record` false the change belongs to a running beginEdit … endEdit. */
  update(id: string, patch: Partial<Omit<Drawing, 'id' | 'style'>> & { style?: DrawingStyle }, record = true): void {
    const current = this.get(id);
    if (!current) return;
    const next: Drawing = { ...current, ...patch, style: patch.style ? { ...current.style, ...patch.style } : current.style };
    TOOL_IMPLS.get(next.tool)?.changed?.(next, current, this.env());
    this.commit(this.list.map((d) => (d.id === id ? next : d)), record && this.editBase === null);
  }

  remove(id: string): void {
    if (!this.get(id)) return;
    this.picked = this.picked.filter((x) => x !== id);
    if (this.hoverId === id) this.hoverId = null;
    this.commit(this.list.filter((d) => d.id !== id));
  }

  /** Remove every selected drawing as one undo step (Del, Backspace, a click with the wheel). */
  removeSelected(): void {
    const ids = new Set(this.picked);
    if (ids.size === 0) return;
    this.picked = [];
    if (this.hoverId && ids.has(this.hoverId)) this.hoverId = null;
    this.commit(this.list.filter((d) => !ids.has(d.id)));
  }

  /** Remove every drawing; with `keepLocked` the locked ones stay ("Always remove locked drawings" off). */
  removeAll(keepLocked = false): void {
    this.measure = null;
    this.draft = null;
    this.selectedId = null;
    this.hoverId = null;
    const rest = keepLocked ? this.list.filter((d) => d.locked) : [];
    if (rest.length === this.list.length) {
      this.repaint();
      this.bump();
      return;
    }
    this.commit(rest);
  }

  /** Open the settings dialog of a drawing (object tree, menus). */
  openSettings(id: string): void {
    if (this.get(id)) this.host.onOpenSettings(id);
  }

  /** Bar number of a time and back: the Coordinates tab works in bars, as TradingView's does. */
  barOf(time: number): number {
    return Math.round(this.host.engine.timeToIndex(time));
  }

  timeOfBar(index: number): number {
    return this.host.engine.indexToTimeExact(index);
  }

  pricePrecision(): number {
    return this.host.engine.pricePrecision;
  }

  formatPrice(value: number): string {
    return formatPrice(value, this.host.engine.pricePrecision);
  }

  /** Viewport position of a drawing's stored points. */
  anchorsOf(id: string): XY[] {
    const d = this.get(id);
    const env = this.env();
    if (!d || !env) return [];
    const o = this.origin();
    return d.points.map((p) => ({ x: env.x(p.time) + o.x, y: env.y(p.price) + o.y }));
  }

  clone(id: string): string | null {
    const source = this.get(id);
    const env = this.env();
    if (!source || toolDef(source.tool)?.noClone || this.list.length >= MAX_DRAWINGS) return null;
    const copy = env ? translate(source, source.points.length > 0 ? 2 : 0, 16, env) : cloneDrawing(source);
    copy.id = newDrawingId();
    delete copy.locked;
    this.selectedId = copy.id;
    this.commit([...this.list, copy]);
    return copy.id;
  }

  /** Visual order: `front` / `back` to the ends, `forward` / `backward` one step. */
  reorder(id: string, where: 'front' | 'back' | 'forward' | 'backward'): void {
    const at = this.list.findIndex((d) => d.id === id);
    if (at < 0) return;
    const next = [...this.list];
    const [item] = next.splice(at, 1);
    const to = where === 'front' ? next.length : where === 'back' ? 0 : where === 'forward' ? Math.min(next.length, at + 1) : Math.max(0, at - 1);
    if (to === at) return;
    next.splice(to, 0, item);
    this.commit(next);
  }

  /** Copy one drawing, or the selection. */
  copy(id: string | null = null): void {
    const items = (id ? [id] : this.picked).map((x) => this.get(x)).filter((d): d is Drawing => !!d && !toolDef(d.tool)?.noClone);
    if (items.length === 0) return;
    clipboard = items.map((d) => cloneDrawing(d));
    // Their title goes to the system clipboard, so that a paste can tell whether something else was copied since.
    const title = items.length === 1 ? items[0].name ?? toolDef(items[0].tool)?.label ?? 'Drawing' : `${items.length} drawings`;
    const at = Date.now();
    clipboardMark = null;
    clipboardAt = at;
    void copyText(title).then((ok) => {
      if (clipboardAt !== at) return;
      clipboardMark = ok ? title : null;
      if (!ok) return;
      try {
        localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ mark: title, at, items: clipboard }));
      } catch {
        /* too large for the storage: the copy stays with this tab */
      }
    });
  }

  /** Ctrl / ⌘ + X: the selection goes to the clipboard and off the chart (TradingView's clipboardCut). */
  cut(): void {
    if (this.picked.length === 0) return;
    this.copy();
    this.removeSelected();
  }

  paste(): void {
    const items = clipboard.filter((d) => toolDef(d.tool)).slice(0, Math.max(0, MAX_DRAWINGS - this.list.length));
    if (items.length === 0) return;
    const env = this.env();
    const copies = items.map((item) => {
      const copy = env ? translate(item, 2, 16, env) : cloneDrawing(item);
      copy.id = newDrawingId();
      delete copy.locked;
      return copy;
    });
    // The pasted drawings are the selection, as on TradingView.
    this.picked = copies.map((c) => c.id);
    this.commit([...this.list, ...copies]);
  }

  /**
   * Whether what a paste brings is what was copied on the chart (TradingView reads its own clipboard data before
   * anything else): the clipboard still holds the title written on copy, and no image. Drawings copied in another
   * tab of the app are taken over. When the title could not be written there is no telling, and the copied drawings
   * go first.
   */
  copied(text: string, hasImage: boolean): boolean {
    if (!hasImage && text) {
      const shared = sharedClipboard();
      if (shared && shared.mark === text && shared.at > clipboardAt) {
        clipboard = shared.items;
        clipboardMark = shared.mark;
        clipboardAt = shared.at;
      }
    }
    if (clipboard.length === 0) return false;
    if (clipboardMark === null) return true;
    return !hasImage && text === clipboardMark;
  }

  private pasteTimer = 0;

  /**
   * The paste key: the browser's paste event follows it and says what the clipboard holds (ChartContent decides
   * there); where no such event comes, the copied drawings are pasted.
   */
  private armPaste(): void {
    window.clearTimeout(this.pasteTimer);
    this.pasteTimer = window.setTimeout(() => this.paste(), 80);
  }

  /** A paste event came: it decides what is pasted. */
  pasteSeen(): void {
    window.clearTimeout(this.pasteTimer);
  }

  /** The active part of a drawing (a table's cell), and where it is in the viewport. */
  activePart(id: string): number[] | null {
    return this.part && this.part.id === id ? this.part.at : null;
  }

  setPart(id: string, at: number[] | null): void {
    this.part = at ? { id, at } : null;
    this.cacheKey = '';
    this.repaint();
    this.bump();
  }

  /** The part under a viewport point becomes the active one (the cell a table's menu was opened on). */
  pickPart(id: string, clientX: number, clientY: number): void {
    const d = this.get(id);
    const env = this.env();
    const partOf = d ? TOOL_IMPLS.get(d.tool)?.part : undefined;
    if (!d || !env || !partOf) return;
    const p = this.local(clientX, clientY);
    const part = partOf(d, { x: p.x, y: p.y }, env);
    if (part) this.setPart(id, part);
  }

  partRect(id: string): { left: number; top: number; width: number; height: number } | null {
    const d = this.get(id);
    const env = this.env();
    const at = this.activePart(id);
    const box = d && env && at ? TOOL_IMPLS.get(d.tool)?.partBox?.(d, at, env) : null;
    if (!box) return null;
    const origin = this.origin();
    return { left: box.left + origin.x, top: box.top + origin.y, width: box.width, height: box.height };
  }

  setEditing(id: string | null): void {
    this.cacheKey = '';
    this.editingId = id;
    this.repaint();
  }

  // --- chart mapping -----------------------------------------------------------

  private env(): Env | null {
    const e = this.host.engine;
    const ts = e.chart.timeScale();
    const bars = e.getBars();
    const x0 = bars.length > 0 ? ts.logicalToCoordinate(0 as Logical) : null;
    if (x0 === null) return null;
    const spacing = ts.options().barSpacing;
    const size = e.mainPaneSize();
    const precision = e.pricePrecision;
    return {
      x: (time) => x0 + e.timeToIndex(time) * spacing,
      y: (price) => {
        const y = e.main.priceToCoordinate(price);
        return y === null ? NaN : y;
      },
      timeAt: (x, snap) => e.indexToTimeExact(snap ? Math.round((x - x0) / spacing) : (x - x0) / spacing),
      priceAt: (y) => {
        const p = e.main.coordinateToPrice(y);
        return p === null ? NaN : p;
      },
      shift: (time, n) => e.indexToTimeExact(e.timeToIndex(time) + n),
      W: size.width,
      H: size.height,
      barSpacing: spacing,
      fmt: (price) => formatPrice(price, precision),
      tick: Math.pow(10, -precision),
      barsBetween: (from, to) => Math.round(e.timeToIndex(to) - e.timeToIndex(from)),
      volume: (from, to) => {
        const first = Math.max(0, Math.ceil(e.timeToIndex(from) - 1e-6));
        const last = Math.min(bars.length - 1, Math.floor(e.timeToIndex(to) + 1e-6));
        if (last < first) return null;
        let sum = 0;
        for (let i = first; i <= last; i++) sum += bars[i].volume || 0;
        return sum;
      },
      fmtVolume: formatTvVolume,
      lastPrice: bars[bars.length - 1].close,
      now: Date.now(),
      bg: e.paneBackground(),
      bars: e.getViewBars(),
      idx: (time) => e.timeToIndex(time),
      timeOf: (index) => e.indexToTimeExact(index),
      step: intervalMs(this.host.interval()),
      userTime: (time) => e.userTime(time),
      intraday: isIntraday(this.host.interval()),
      symbol: this.symbol,
      interval: this.host.interval(),
    };
  }

  /** The point a tool takes at a pane position: the magnet and Shift first, then the tool's own rule for its points. */
  private toolPoint(def: ToolDef, x: number, y: number, placed: DPoint[], o: { free?: boolean; snap?: ShiftSnap | null } = {}): DPoint | null {
    const p = this.pointFor(x, y, o);
    const place = TOOL_IMPLS.get(def.id)?.place;
    const env = place ? this.env() : null;
    return p && place && env ? place(p, placed, env, styleFor(def.id)) : p;
  }

  /** A new drawing of a tool from its placed points: the points it derives, its starting style, what it works out once. */
  private make(def: ToolDef, points: DPoint[], env: Env, text: string | undefined, shift = false): Drawing {
    const drawing: Drawing = {
      id: newDrawingId(),
      tool: def.id,
      points: completePoints(def.id, points, env, shift),
      style: styleFor(def.id),
      ...(text !== undefined ? { text } : {}),
    };
    TOOL_IMPLS.get(def.id)?.create?.(drawing, env);
    return drawing;
  }

  /** The chart point under a pane position, with the magnet and (Shift) straight lines applied. */
  private pointFor(x: number, y: number, o: { free?: boolean; snap?: ShiftSnap | null } = {}): DPoint | null {
    const env = this.env();
    if (!env) return null;
    let px = x;
    let py = y;
    if (this.mods.shift && o.snap) {
      const bar = (vx: number): number => env.x(env.timeAt(vx, true));
      const s = o.snap.snap === 'square' ? snapSquare(o.snap.from, { x, y }, bar) : snap45(o.snap.from, { x, y }, bar);
      px = s.x;
      py = s.y;
    }
    let price = env.priceAt(py);
    const time = env.timeAt(px, !o.free);
    if (!Number.isFinite(price) || !Number.isFinite(time)) return null;
    if (!o.free) price = this.snapPrice(Math.round(this.host.engine.timeToIndex(time)), price, py) ?? price;
    return { time, price };
  }

  /**
   * The magnet in force now. TradingView (decoded, module 94011 in chunk 81242): Ctrl / ⌘ held while drawing or
   * editing a drawing inverts the magnet (a strong magnet when it was off); Shift held while drawing or editing
   * switches it off; otherwise the toolbar's setting.
   */
  private magnetNow(): MagnetMode {
    const editing = !!this.toolId || !!this.drag;
    if (this.mods.shift && editing) return 'off';
    if (this.mods.ctrl && editing) return this.opts.magnet === 'off' ? 'strong' : 'off';
    return this.opts.magnet;
  }

  /**
   * TradingView's crosshair aligner (chunk 81242, class `zh.align`): the bar's OHLC value nearest to the pointer;
   * a strong magnet always takes it, a weak one only within 50px. Null when the magnet leaves the price alone.
   */
  private snapPrice(index: number, price: number, py: number): number | null {
    const mode = this.magnetNow();
    if (mode === 'off') return null;
    const env = this.env();
    const bar = this.host.engine.getViewBars()[index];
    if (!env || !bar) return null;
    let best: number | null = null;
    let bestDistance = Infinity;
    for (const value of [bar.open, bar.high, bar.low, bar.close]) {
      const distance = Math.abs(env.y(value) - py);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = value;
      }
    }
    if (best === null || (mode === 'weak' && bestDistance >= 50)) return null;
    return best === price ? null : best;
  }

  private shown(d: Drawing): boolean {
    return !d.hidden && this.visible(d);
  }

  private built(d: Drawing, env: Env): Built {
    const hit = this.cache.get(d.id);
    if (hit) return hit;
    const b = build(d, env, {
      selected: this.picked.includes(d.id),
      hovered: d.id === this.hoverId,
      draft: false,
      editing: d.id === this.editingId,
      part: this.part && this.part.id === d.id ? this.part.at : null,
    });
    this.cache.set(d.id, b);
    return b;
  }

  /** The cache holds what the last paint built; a changed view or drawing list empties it. */
  private syncCache(env: Env): void {
    const range = this.host.engine.chart.timeScale().getVisibleLogicalRange();
    const key = `${this.version}|${this.picked.join(',')}|${this.hoverId}|${env.W}|${env.H}|${env.barSpacing}|${range?.from}|${env.y(env.lastPrice ?? 1)}|${env.y((env.lastPrice ?? 1) * 1.01)}|${this.host.interval()}`;
    if (key !== this.cacheKey) {
      this.cache.clear();
      this.cacheKey = key;
    }
  }

  private draftDrawing(env: Env): Drawing | null {
    const draft = this.draft;
    if (!draft) return null;
    let points = draft.cursor && draft.tool.points !== 0 && (draft.tool.points < 0 || draft.points.length < draft.tool.points) ? [...draft.points, draft.cursor] : draft.points;
    if (points.length === 0) return null;
    if (draft.tool.id === 'ellipse' && this.mods.shift) points = completePoints('ellipse', points, env, true);
    return { id: 'draft', tool: draft.tool.id, points, style: styleFor(draft.tool.id), ...(draft.text !== undefined ? { text: draft.text } : {}) };
  }

  // --- painting (LayerPainter) -------------------------------------------------

  paintPane(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const env = this.env();
    if (!env) return;
    this.syncCache(env);
    const flagged: Built[] = [];
    if (!this.opts.hideAll) {
      for (const d of this.list) {
        if (!this.shown(d)) continue;
        const b = this.built(d, env);
        // The text being written is the editor's; a tool with parts leaves out the part's text itself.
        const source = d.id === this.editingId && !TOOL_IMPLS.get(d.tool)?.part ? b.prims.filter((p) => p.k !== 'label') : b.prims;
        paintPrims(ctx, source, width, height);
        if (this.picked.includes(d.id) || d.id === this.hoverId) flagged.push(b);
      }
      for (const b of flagged) paintHandles(ctx, b.handles, env.bg, this.hoverHandle);
    }
    const band = this.band;
    if (band) {
      const left = Math.min(band.x0, band.x1);
      const top = Math.min(band.y0, band.y1);
      ctx.fillStyle = 'rgba(41, 98, 255, 0.15)';
      ctx.fillRect(left, top, Math.abs(band.x1 - band.x0), Math.abs(band.y1 - band.y0));
      ctx.strokeStyle = 'rgba(41, 98, 255, 0.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(Math.abs(band.x1 - band.x0)), Math.round(Math.abs(band.y1 - band.y0)));
    }
    for (const extra of [this.measure, this.draftDrawing(env)]) {
      if (!extra) continue;
      const b = build(extra, env, { selected: false, hovered: false, draft: true });
      paintPrims(ctx, b.prims, width, height);
      if (extra.id === 'draft') paintHandles(ctx, b.handles.filter((h) => h.id >= 0), env.bg, null);
    }
  }

  paintPriceAxis(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const env = this.env();
    if (!env || this.opts.hideAll) return;
    this.syncCache(env);
    const engine = this.host.engine;
    const right = engine.axisSide() === 'right';
    ctx.font = `${engine.scaleFontSize()}px ${CHART_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const d of this.list) {
      if (!this.shown(d)) continue;
      const b = this.built(d, env);
      if (b.prices.length === 0) continue;
      const ys = b.prices.map((t) => env.y(t.value)).filter((y) => Number.isFinite(y));
      if (this.picked.includes(d.id) && ys.length > 1) {
        ctx.fillStyle = SELECT_BAND;
        ctx.fillRect(0, Math.min(...ys), width, Math.max(...ys) - Math.min(...ys));
      }
      for (const t of b.prices) {
        const y = env.y(t.value);
        if (!Number.isFinite(y) || y < -12 || y > height + 12) continue;
        const text = env.fmt(t.value);
        const w = Math.ceil(ctx.measureText(text).width) + 15;
        const x = right ? 1 : width - 1 - w;
        const top = Math.round(y) - 10;
        ctx.fillStyle = t.color;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x + w - 2, top);
        ctx.arcTo(x + w, top, x + w, top + 2, 2);
        ctx.lineTo(x + w, top + 19);
        ctx.arcTo(x + w, top + 21, x + w - 2, top + 21, 2);
        ctx.lineTo(x, top + 21);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = textOn(t.color);
        ctx.fillText(text, x + 9, top + 11);
      }
    }
  }

  paintTimeAxis(ctx: CanvasRenderingContext2D, _width: number, height: number): void {
    const env = this.env();
    if (!env || this.opts.hideAll) return;
    this.syncCache(env);
    const engine = this.host.engine;
    ctx.font = `${engine.scaleFontSize()}px ${CHART_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const boxHeight = Math.min(height, 24);
    for (const d of this.list) {
      if (!this.shown(d)) continue;
      const b = this.built(d, env);
      if (b.times.length === 0) continue;
      const xs = b.times.map((t) => env.x(t.value)).filter((x) => Number.isFinite(x));
      if (this.picked.includes(d.id) && xs.length > 1) {
        ctx.fillStyle = SELECT_BAND;
        ctx.fillRect(Math.min(...xs), 0, Math.max(...xs) - Math.min(...xs), boxHeight);
      }
      for (const t of b.times) {
        const x = env.x(t.value);
        if (!Number.isFinite(x) || x < -80 || x > env.W + 80) continue;
        const text = engine.formatTimeLabel(env.timeAt(x, true));
        const w = Math.ceil(ctx.measureText(text).width) + 16;
        ctx.fillStyle = t.color;
        ctx.fillRect(Math.round(x - w / 2), 0, w, boxHeight);
        ctx.fillStyle = textOn(t.color);
        ctx.fillText(text, Math.round(x), boxHeight / 2 + 0.5);
      }
    }
  }

  cursorAt(x: number, y: number): string | null {
    if (this.toolId) return 'crosshair';
    if (this.external) return null;
    const plain = this.opts.cursor === 'arrow' || this.opts.cursor === 'dot' ? 'default' : null;
    if (this.opts.hideAll) return plain;
    const hit = this.hitAt(x, y, 6);
    if (hit && this.opts.cursor !== 'eraser' && hit.handle !== null) {
      // An anchor that sizes or slides shows how (a table's corners and lines, a signpost's height).
      const env = this.env();
      const d = this.get(hit.id);
      const own = env && d ? this.built(d, env).handles.find((h) => h.id === hit.handle)?.cursor : undefined;
      if (own) return own;
    }
    if (hit) return this.opts.cursor === 'eraser' ? 'crosshair' : 'pointer';
    return plain;
  }

  // --- hit testing -------------------------------------------------------------

  private hitAt(x: number, y: number, tol: number): { id: string; handle: number | null } | null {
    if (this.opts.hideAll) return null;
    const env = this.env();
    if (!env) return null;
    this.syncCache(env);
    for (let i = this.picked.length - 1; i >= 0; i--) {
      const selected = this.get(this.picked[i]);
      if (!selected || !this.shown(selected)) continue;
      const h = hitHandle(this.built(selected, env).handles, x, y, tol + 5);
      if (h) return { id: selected.id, handle: h.id };
    }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      if (!this.shown(d)) continue;
      const b = this.built(d, env);
      const h = hitHandle(b.handles, x, y, tol + 2);
      if (h) return { id: d.id, handle: h.id };
      if (hitPrims(b.prims, x, y, tol, env.W, env.H)) return { id: d.id, handle: null };
    }
    return null;
  }

  /** The drawing under a viewport point (context menu). */
  hitClient(clientX: number, clientY: number): string | null {
    const p = this.local(clientX, clientY);
    return p.inPane ? this.hitAt(p.x, p.y, 6)?.id ?? null : null;
  }

  /** Viewport box around a drawing's anchors (where the inline text editor goes). */
  clientBox(id: string): { left: number; top: number; right: number; bottom: number } | null {
    const d = this.get(id);
    const env = this.env();
    if (!d || !env) return null;
    const b = build(d, env, { selected: true, hovered: false, draft: false });
    const label = b.prims.find((p) => p.k === 'label' && !p.nohit) ?? b.prims.find((p) => p.k === 'label');
    const origin = this.origin();
    const pts = label && label.k === 'label' ? [{ x: label.x, y: label.y }] : b.anchors;
    if (pts.length === 0) return null;
    const xs = pts.map((p) => p.x + origin.x);
    const ys = pts.map((p) => p.y + origin.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  }

  private origin(): XY {
    const r = this.host.el.getBoundingClientRect();
    return { x: r.left + this.host.engine.paneLeft(), y: r.top };
  }

  private local(clientX: number, clientY: number): { x: number; y: number; inPane: boolean } {
    const o = this.origin();
    const size = this.host.engine.mainPaneSize();
    const x = clientX - o.x;
    const y = clientY - o.y;
    return { x, y, inPane: x >= 0 && x <= size.width && y >= 0 && y <= size.height };
  }

  // --- pointer -----------------------------------------------------------------

  private setMods(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): void {
    this.mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
  }

  /** A modifier went down or up without the pointer moving: snap the running gesture again, as TradingView does. */
  private modsChanged(e: KeyboardEvent): void {
    const before = `${this.mods.shift}|${this.mods.ctrl}`;
    this.setMods(e);
    if (`${this.mods.shift}|${this.mods.ctrl}` === before || !this.lastXY) return;
    this.host.engine.realignCrosshair();
    const { x, y } = this.lastXY;
    if (this.drag && this.press?.moved) {
      this.applyDrag(x, y);
      return;
    }
    const draft = this.draft;
    if (this.toolId && draft && draft.tool.points > 0) {
      const pt = this.toolPoint(draft.tool, x, y, draft.points, { snap: this.draftSnap(draft) });
      if (pt) {
        draft.cursor = pt;
        this.repaint();
      }
    }
  }

  /** What Shift measures the next point of the tool being placed from. */
  private draftSnap(draft: Draft): ShiftSnap | null {
    const env = this.env();
    return env ? shiftSnapDraft(draft.tool.id, draft.points, env) : null;
  }

  /** Take the pointer for a drawing gesture: the chart sees nothing of it. */
  private own(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType === 'touch') this.blockTouch = true;
    try {
      this.host.el.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
  }

  private onDown(e: PointerEvent): void {
    if (!e.isPrimary) return;
    const { x, y, inPane } = this.local(e.clientX, e.clientY);
    if (!inPane) return;
    if (e.pointerType === 'mouse' && e.button === 1) {
      this.wheelClick(e, x, y);
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.setMods(e);
    this.downT = e.timeStamp;
    const touch = e.pointerType !== 'mouse';
    const mod = e.ctrlKey || e.metaKey;
    window.clearTimeout(this.longPress);

    if (this.toolId) {
      this.own(e);
      this.toolDown(x, y, e.pointerId, touch);
      return;
    }
    if (this.external) return;
    if (this.measure) {
      this.measure = null;
      this.repaint();
      this.bump();
    }
    const hit = this.hitAt(x, y, touch ? 14 : 6);
    // Shift + click measures, as on TradingView: on the empty chart, or on a drawing while nothing is selected. With
    // a selection, Shift on a drawing is the straight (horizontal or vertical) move.
    if (e.shiftKey && !touch && (!hit || this.picked.length === 0)) {
      this.toolId = 'measure';
      this.toolText = undefined;
      this.selectedId = null;
      this.own(e);
      this.toolDown(x, y, e.pointerId, touch);
      this.syncScroll();
      this.bump();
      return;
    }
    if (!hit) {
      if (mod && !touch && !this.opts.hideAll) {
        // TradingView: Ctrl / ⌘ + drag on the empty chart draws a selection box instead of scrolling the chart. The
        // press itself stays with the chart, so a Ctrl + double click still reaches it (collapse pane).
        this.deselect = null;
        this.press = { x, y, pointer: e.pointerId, touch, moved: false, placed: false, t: e.timeStamp };
        this.band = { x0: x, y0: y, x1: x, y1: y };
        this.host.engine.setDragScroll(false);
        try {
          this.host.el.setPointerCapture(e.pointerId);
        } catch {
          /* the pointer is already gone */
        }
        return;
      }
      this.deselect = this.selectedId ? { x, y } : null;
      return;
    }
    this.deselect = null;
    this.lastSelect = performance.now();
    if (this.opts.cursor === 'eraser') {
      this.own(e);
      this.remove(hit.id);
      return;
    }
    // TradingView's selection on a press (_handleSelectionMouseDownAndGetJustDeselectedSource): Ctrl / ⌘ adds the
    // drawing to the selection or takes it out; a plain press on a drawing outside the selection selects it alone and
    // one on a selected drawing keeps the group, so a drag moves all of it. An anchor always selects its drawing alone.
    const onPoint = hit.handle !== null && hit.handle >= 0;
    const before = this.picked;
    let dropped: string | null = null;
    if (onPoint) this.picked = [hit.id];
    else if (mod) {
      if (before.includes(hit.id)) {
        dropped = hit.id;
        this.picked = before.filter((id) => id !== hit.id);
      } else this.picked = [...before, hit.id];
    } else if (!before.includes(hit.id)) this.picked = [hit.id];
    else if (before[before.length - 1] !== hit.id) this.picked = [...before.filter((id) => id !== hit.id), hit.id];
    if (this.picked !== before) {
      this.repaint();
      this.bump();
    }
    const d = this.get(hit.id);
    if (!d) return;
    this.press = { x, y, pointer: e.pointerId, touch, moved: false, placed: false, t: e.timeStamp, was: before.includes(hit.id) };
    if (d.locked || this.opts.lockAll) {
      // A locked drawing is selected but the gesture stays with the chart.
      if (touch) this.armLongPress(hit.id, e.clientX, e.clientY);
      return;
    }
    this.own(e);
    // Ctrl / ⌘ + drag clones only from the body; on a point it is the magnet (TradingView: _tryStartChangingLineTool
    // runs before _tryStartCloning). The clone takes the whole selection plus the drawing the press just took out of it.
    const group = onPoint ? [hit.id] : mod ? [...this.picked, ...(dropped ? [dropped] : [])] : this.picked;
    const starts = group
      .map((id) => this.get(id))
      .filter((g): g is Drawing => !!g && (!g.locked || g.id === hit.id))
      .map((g) => cloneDrawing(g));
    this.drag = { id: d.id, handle: hit.handle, starts, x, y, started: false, clone: !onPoint && mod };
    this.hoverId = d.id;
    this.hoverHandle = hit.handle;
    this.syncScroll();
    if (touch) this.armLongPress(hit.id, e.clientX, e.clientY);
  }

  /** A click with the wheel removes the drawing under it, and the rest of the selection when it is part of one. */
  private wheelClick(e: PointerEvent, x: number, y: number): void {
    if (this.toolId || this.external) return;
    const hit = this.hitAt(x, y, 6);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    this.lastSelect = performance.now();
    if (!this.picked.includes(hit.id)) this.picked = [hit.id];
    this.removeSelected();
  }

  private armLongPress(id: string, clientX: number, clientY: number): void {
    this.longPress = window.setTimeout(() => {
      if (!this.press || this.press.moved) return;
      this.press = null;
      if (this.drag) {
        this.drag = null;
        this.syncScroll();
      }
      this.host.onContextMenu(id, clientX, clientY);
    }, 600);
  }

  private onMove(e: PointerEvent): void {
    const { x, y, inPane } = this.local(e.clientX, e.clientY);
    this.setMods(e);
    this.lastXY = { x, y };
    this.pointerInPane = inPane;
    const press = this.press;
    if (press && e.pointerId === press.pointer && !press.moved && Math.hypot(x - press.x, y - press.y) > (press.touch ? 10 : 4)) {
      press.moved = true;
      window.clearTimeout(this.longPress);
    }
    if (this.band && press) {
      this.band.x1 = x;
      this.band.y1 = y;
      this.repaint();
      return;
    }
    if (this.toolId) {
      const draft = this.draft;
      if (!draft) return;
      if (draft.tool.points === 0) {
        if (press) this.strokeTo(x, y);
      } else {
        const p = this.toolPoint(draft.tool, x, y, draft.points, { snap: this.draftSnap(draft) });
        if (p) {
          // A press that is dragged places a one-point tool where it is released.
          if (press && press.placed && press.moved && draft.tool.points === 1) draft.points[0] = p;
          draft.cursor = p;
          this.repaint();
        }
      }
      return;
    }
    if (this.drag && press) {
      if (press.moved) {
        this.applyDrag(x, y);
        if (inPane) this.host.engine.followPointer(x, y);
      }
      return;
    }
    if (e.pointerType === 'mouse' && e.buttons === 0) this.hover(inPane ? x : NaN, y);
  }

  private hover(x: number, y: number): void {
    if (this.external) return;
    const hit = Number.isFinite(x) ? this.hitAt(x, y, 6) : null;
    const id = hit?.id ?? null;
    const handle = hit?.handle ?? null;
    if (id === this.hoverId && handle === this.hoverHandle) return;
    this.hoverId = id;
    this.hoverHandle = handle;
    this.repaint();
  }

  private onUp(e: PointerEvent, cancelled: boolean): void {
    const press = this.press;
    if (press && e.pointerId !== press.pointer) return;
    window.clearTimeout(this.longPress);
    this.press = null;
    const { x, y } = this.local(e.clientX, e.clientY);
    this.setMods(e);
    try {
      this.host.el.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    const band = this.band;
    if (band) {
      // Every drawing the box touches joins the selection (TradingView's lineToolsForArea).
      this.band = null;
      this.syncScroll();
      const env = this.env();
      if (env && !cancelled && press?.moved) {
        this.syncCache(env);
        const left = Math.min(band.x0, band.x1);
        const top = Math.min(band.y0, band.y1);
        const right = Math.max(band.x0, band.x1);
        const bottom = Math.max(band.y0, band.y1);
        const inside = this.list.filter((d) => this.shown(d) && primsInBox(this.built(d, env).prims, left, top, right, bottom, env.W, env.H)).map((d) => d.id);
        this.picked = [...this.picked, ...inside.filter((id) => !this.picked.includes(id))];
        this.lastSelect = performance.now();
      }
      this.repaint();
      this.bump();
      return;
    }
    if (this.toolId) {
      if (!press) return;
      e.preventDefault();
      e.stopPropagation();
      if (cancelled) {
        if (this.draft && this.draft.tool.points === 0) this.draft = null;
        this.repaint();
        return;
      }
      this.toolUp(x, y, press);
      return;
    }
    const drag = this.drag;
    if (drag) {
      this.drag = null;
      this.syncScroll();
      e.stopPropagation();
      if (drag.started) {
        this.endEdit();
        this.repaint();
      } else if (!cancelled && press && !(e.ctrlKey || e.metaKey)) {
        // A plain click on one of several selected drawings leaves that one selected.
        if (this.picked.length > 1) {
          this.picked = [drag.id];
          this.repaint();
          this.bump();
        }
        this.tap(drag.id, x, y, press, e.timeStamp);
      }
      return;
    }
    if (this.deselect && !cancelled) {
      if (Math.hypot(x - this.deselect.x, y - this.deselect.y) < 5) this.select(null);
      this.deselect = null;
    } else if (press && !press.moved && this.selectedId && !cancelled) {
      // A tap on a locked drawing.
      this.tap(this.selectedId, x, y, press, e.timeStamp);
    }
  }

  /**
   * A click on a drawing without a drag; a double click opens its text or its settings. TradingView's rule
   * (mouse-event-handler, chunk 53705): the first press opens a window of 500 ms (`MouseEventHandlerDelay.ResetClick`),
   * and the second release inside it is a double click when it is less than 5px from that press (Manhattan distance;
   * 30px for a double tap). The times are the events' own, so a busy page does not stretch a double click.
   */
  private tap(id: string, x: number, y: number, press: Press, at: number): void {
    // A click on a part of a drawing that was selected already writes in that part (a table's cell).
    const tapped = this.get(id);
    const partOf = tapped ? TOOL_IMPLS.get(tapped.tool)?.part : undefined;
    if (tapped && partOf && press.was && !tapped.locked && !this.opts.lockAll) {
      const env = this.env();
      const part = env ? partOf(tapped, { x, y }, env) : null;
      if (part) {
        this.lastTap = null;
        this.setPart(id, part);
        this.host.onEditText(id);
        return;
      }
    }
    // A link of a card (a post's "Link to X post", an idea's name) is opened by a click on it.
    const click = tapped ? TOOL_IMPLS.get(tapped.tool)?.click : undefined;
    if (tapped && click) {
      const env = this.env();
      if (env && click(tapped, { x, y }, env)) {
        this.lastTap = null;
        return;
      }
    }
    const first = this.lastTap;
    if (first && at - first.t < DOUBLE_CLICK_MS) {
      // The second release closes the window, whether it was a double click or not.
      this.lastTap = null;
      if (first.id === id && Math.abs(x - first.x) + Math.abs(y - first.y) < (press.touch ? DOUBLE_TAP_DISTANCE : DOUBLE_CLICK_DISTANCE)) {
        const d = this.get(id);
        if (!d) return;
        if (INLINE_TEXT.has(d.tool) && !d.locked && !this.opts.lockAll) this.host.onEditText(id);
        else this.host.onOpenSettings(id);
        return;
      }
      if (first.id === id) return;
    }
    this.lastTap = { t: press.t, x: press.x, y: press.y, id };
  }

  private applyDrag(x: number, y: number): void {
    const drag = this.drag;
    const env = this.env();
    if (!drag || !env || drag.starts.length === 0) return;
    if (!drag.started) {
      // TradingView clones once the pointer is 8 px away (_tryFinishClonning).
      if (drag.clone && Math.hypot(x - drag.x, y - drag.y) <= 8) return;
      drag.started = true;
      this.beginEdit();
      if (drag.clone) {
        const copies = drag.starts.filter((start) => !toolDef(start.tool)?.noClone).slice(0, Math.max(0, MAX_DRAWINGS - this.list.length)).map((start) => {
          const copy = cloneDrawing(start);
          copy.id = newDrawingId();
          delete copy.locked;
          return copy;
        });
        if (copies.length > 0) {
          const primary = copies[drag.starts.findIndex((start) => start.id === drag.id)] ?? copies[copies.length - 1];
          this.list = [...this.list, ...copies];
          drag.starts = copies;
          drag.id = primary.id;
          // The copies are the selection now, the one under the pointer last.
          this.picked = [...copies.filter((c) => c !== primary).map((c) => c.id), primary.id];
        }
      }
    }
    const moved = new Map<string, Drawing>();
    if (drag.handle !== null && drag.handle >= 0) {
      const start = drag.starts[0];
      const def = toolDef(start.tool);
      const p = this.pointFor(x, y, { free: !!def?.free, snap: shiftSnapHandle(start, drag.handle, env) });
      if (!p) return;
      moved.set(start.id, dragHandle(start, drag.handle, p, { x, y }, env, this.mods.shift));
    } else {
      let dx = x - drag.x;
      let dy = y - drag.y;
      // Shift: the move stays horizontal or vertical once it is 10 px long (TradingView's _alignPointHorizontallyOrVertically).
      if (this.mods.shift && (Math.abs(dx) >= 10 || Math.abs(dy) >= 10)) {
        if (Math.abs(dx) < Math.abs(dy)) dx = 0;
        else dy = 0;
      }
      const bars = dx / env.barSpacing;
      for (const start of drag.starts) moved.set(start.id, translate(start, toolDef(start.tool)?.free ? bars : Math.round(bars), dy, env));
    }
    for (const next of moved.values()) if (next.points.some(bad)) return;
    this.list = this.list.map((d) => moved.get(d.id) ?? d);
    this.repaint();
    this.bump();
  }

  // --- placing a tool ----------------------------------------------------------

  private toolDown(x: number, y: number, pointer: number, touch: boolean): void {
    const def = toolDef(this.toolId);
    if (!def) return;
    this.press = { x, y, pointer, touch, moved: false, placed: false, t: this.downT };
    if (def.points === 0) {
      const p = this.pointFor(x, y, { free: true });
      this.draft = { tool: def, points: p ? [p] : [], cursor: null };
      this.strokePx = [{ x, y }];
    } else if (!this.draft) {
      const p = this.toolPoint(def, x, y, []);
      if (!p) return;
      this.draft = { tool: def, points: [p], cursor: p, text: this.toolText ?? def.text };
      this.press.placed = true;
    }
    this.repaint();
  }

  private strokeTo(x: number, y: number): void {
    const draft = this.draft;
    const last = this.strokePx[this.strokePx.length - 1];
    if (!draft || (last && Math.hypot(x - last.x, y - last.y) < 2) || this.strokePx.length >= MAX_STROKE_POINTS * 4) return;
    const p = this.pointFor(x, y, { free: true });
    if (!p) return;
    this.strokePx.push({ x, y });
    draft.points.push(p);
    this.repaint();
  }

  private toolUp(x: number, y: number, press: Press): void {
    const draft = this.draft;
    const env = this.env();
    if (!draft || !env) return;
    const def = draft.tool;
    if (def.points === 0) {
      // Thin the stroke out: the points left are the ones that carry its shape.
      const kept = simplify(this.strokePx.map((p, i) => ({ ...p, i })), 1.1).slice(0, MAX_STROKE_POINTS);
      draft.points = kept.map((k) => draft.points[k.i]).filter(Boolean);
      this.strokePx = [];
      if (draft.points.length < 2) {
        this.draft = null;
        this.repaint();
        return;
      }
      this.finish();
      return;
    }
    const last = draft.points[draft.points.length - 1];
    const lastXY = last ? { x: env.x(last.time), y: env.y(last.price) } : null;
    const p = this.toolPoint(def, x, y, draft.points, { snap: this.draftSnap(draft) });
    if (!p) return;
    if (press.placed) {
      if (press.moved) {
        if (def.points === 1) draft.points[0] = p;
        else draft.points.push(p);
      }
    } else if (def.points < 0 && TOOL_IMPLS.get(def.id)?.endsAt?.(draft.points, p, env)) {
      // The tool's own end (a Ghost feed: a click on the bar of its last point).
      this.finish();
      return;
    } else if (def.points < 0 && lastXY && Math.hypot(x - lastXY.x, y - lastXY.y) < (press.touch ? 14 : 6)) {
      // A second click on the last point ends a path or polyline.
      this.finish();
      return;
    } else if (def.id === 'polyline' && draft.points.length > 2 && Math.hypot(x - env.x(draft.points[0].time), y - env.y(draft.points[0].price)) < (press.touch ? 14 : 8)) {
      this.finish();
      return;
    } else {
      draft.points.push(p);
    }
    draft.cursor = p;
    if (def.points > 0 && draft.points.length >= def.points) this.finish();
    else {
      this.repaint();
      this.bump();
    }
  }

  private finish(): void {
    const draft = this.draft;
    const env = this.env();
    this.draft = null;
    if (!draft || !env) return;
    const def = draft.tool;
    const done = (): void => {
      if (!this.opts.keep || def.transient) {
        this.toolId = null;
        this.toolText = undefined;
        this.syncScroll();
        this.host.onToolDone();
      }
      this.repaint();
      this.bump();
    };
    if ((def.points < 0 && draft.points.length < 2) || this.list.length >= MAX_DRAWINGS) {
      done();
      return;
    }
    const drawing = this.make(def, draft.points, env, draft.text, this.mods.shift);
    if (def.transient) {
      this.measure = { ...drawing, id: 'measure' };
      done();
      return;
    }
    this.selectedId = this.opts.keep ? null : drawing.id;
    this.commit([...this.list, drawing]);
    done();
    if (INLINE_TEXT.has(def.id) && !this.opts.keep) this.host.onEditText(drawing.id);
  }

  /** Enter: close a path or polyline that has at least two points. */
  private finishOpen(): boolean {
    if (this.draft && this.draft.tool.points < 0 && this.draft.points.length >= 2) {
      this.draft.cursor = null;
      this.finish();
      return true;
    }
    return false;
  }

  // --- keyboard ----------------------------------------------------------------

  /**
   * A key press for the drawings of this chart; true when it was used (the caller prevents the default and stops there).
   * The caller has already ruled out typing in a field and open dialogs or menus.
   */
  handleKey(e: KeyboardEvent): boolean {
    const hash = hashOf(e);
    const key = keyCodeOf(e);
    if (hash === KEY.enter && this.finishOpen()) return true;
    if (hash === KEY.esc) {
      // TradingView's "Cancel selection": the line being drawn is dropped and nothing stays selected.
      let used = false;
      if (this.band) {
        this.band = null;
        this.press = null;
        this.syncScroll();
        used = true;
      }
      if (this.draft || this.toolId) {
        if (!this.finishOpen()) {
          this.draft = null;
          const had = this.toolId;
          this.toolId = null;
          this.syncScroll();
          if (had) this.host.onToolDone();
        }
        used = true;
      } else if (this.measure) {
        this.measure = null;
        used = true;
      } else if (this.picked.length > 0) {
        this.picked = [];
        used = true;
      }
      if (used) {
        this.repaint();
        this.bump();
      }
      return used;
    }
    if ((hash === KEY.del || hash === KEY.backspace) && this.picked.length > 0 && !this.toolId) {
      this.removeSelected();
      return true;
    }
    if (hash === MOD + A('z')) {
      this.undo();
      return true;
    }
    // TradingView binds redo to Ctrl / ⌘ + Y only; Ctrl / ⌘ + Shift + Z is kept as the usual second way.
    if (hash === MOD + A('y') || hash === MOD + SHIFT + A('z')) {
      this.redo();
      return true;
    }
    if (hash === MOD + A('c') && this.picked.length > 0) {
      this.copy();
      return true;
    }
    if (hash === MOD + A('x') && this.picked.length > 0) {
      this.cut();
      return true;
    }
    if (hash === MOD + A('v') && clipboard.length > 0) {
      // The key is left to the browser: its paste event tells an image or a link copied since from the drawings.
      this.armPaste();
      return false;
    }
    const hot = TOOL_HOTKEYS.find((h) => hash === ALT + (h.shift ? SHIFT : 0) + A(h.key));
    if (hot) {
      // "drawRightThere" puts the line under the crosshair; with the pointer off the chart the tool is picked instead.
      if (!hot.here || !this.drawHere(hot.tool)) this.host.onPickTool(hot.tool);
      return true;
    }
    // The arrows move the selection whatever else is held, before the chart reads them (TradingView's
    // _handleMoveDrawingsKeyDown runs first and ignores the modifiers).
    if (key >= KEY.left && key <= KEY.down) return this.nudge(key);
    return false;
  }

  /** One bar left or right, one price step up or down for every selected drawing (TradingView's _moveSelectedTools). */
  private nudge(key: number): boolean {
    if (this.opts.hideAll || this.toolId) return false;
    const ids = new Set(this.picked.filter((id) => {
      const d = this.get(id);
      return !!d && this.shown(d);
    }));
    if (ids.size === 0) return false;
    // With "Lock all drawings" on the key is taken and nothing moves.
    if (this.opts.lockAll) return true;
    const env = this.env();
    if (!env) return false;
    const bars = key === KEY.right ? 1 : key === KEY.left ? -1 : 0;
    const steps = key === KEY.up ? 1 : key === KEY.down ? -1 : 0;
    let changed = false;
    const next = this.list.map((d) => {
      if (!ids.has(d.id) || d.locked || d.points.length === 0) return d;
      // The step is taken at the first point and applied on screen, so the drawing keeps its shape on a log scale.
      const first = d.points[0].price;
      const dy = steps === 0 ? 0 : env.y(first + steps * env.tick) - env.y(first);
      const moved = translate(d, bars, dy, env);
      if (moved.points.some(bad)) return d;
      changed = true;
      return moved;
    });
    if (changed) this.commit(next);
    return true;
  }

  /** TradingView's drawRightThere (Alt + H, J, V, C): a one-click tool is drawn under the crosshair at once and selected. */
  private drawHere(toolId: string): boolean {
    const def = toolDef(toolId);
    const env = this.env();
    const at = this.lastXY;
    if (!def || !env || !at || !this.pointerInPane || this.opts.hideAll) return false;
    if (this.list.length >= MAX_DRAWINGS) return true;
    const p = this.pointFor(at.x, at.y);
    if (!p) return false;
    const drawing = this.make(def, [p], env, def.text);
    this.draft = null;
    if (this.toolId) {
      this.toolId = null;
      this.toolText = undefined;
      this.syncScroll();
      this.host.onToolDone();
    }
    this.picked = [drawing.id];
    this.commit([...this.list, drawing]);
    return true;
  }

  /**
   * A one-point drawing placed from a menu instead of the canvas ("Add text note" of the series menu): at this bar
   * time and price, selected. Returns its id, or null when it cannot be placed.
   */
  addAt(toolId: string, time: number, price: number): string | null {
    const def = toolDef(toolId);
    const env = this.env();
    if (!def || !env || this.list.length >= MAX_DRAWINGS) return null;
    const drawing = this.make(def, [{ time, price }], env, def.text);
    this.picked = [drawing.id];
    this.commit([...this.list, drawing]);
    return drawing.id;
  }

  /**
   * A drawing made of what was pasted, dropped or picked in a dialog (an image, a post, an idea, a pasted text): in
   * the middle of the pane, as TradingView's pasteImageAsLineTool and its centred paste put it, unless the tool
   * places itself (a card goes to the bar of its time); selected. Returns its id, or null when it cannot be made.
   */
  addContent(toolId: string, o: { data?: Record<string, unknown>; style?: DrawingStyle; text?: string } = {}): string | null {
    const def = toolDef(toolId);
    const env = this.env();
    if (!def || !env || this.list.length >= MAX_DRAWINGS) return null;
    const drawing: Drawing = {
      id: newDrawingId(),
      tool: def.id,
      points: [{ time: env.timeAt(env.W / 2, true), price: env.priceAt(env.H / 2) }],
      style: { ...styleFor(def.id), ...o.style },
      ...(o.text !== undefined ? { text: o.text } : def.text !== undefined ? { text: def.text } : {}),
      ...(o.data ? { data: o.data } : {}),
    };
    TOOL_IMPLS.get(def.id)?.create?.(drawing, env);
    if (drawing.points.length === 0 || drawing.points.some(bad)) return null;
    this.picked = [drawing.id];
    this.commit([...this.list, drawing]);
    return drawing.id;
  }

  /**
   * The chart goes to a drawing that is outside the view (TradingView's scrollToLineTool for a pasted post). False
   * when the drawing's time is before the bars this chart has loaded: there is nothing to go to yet.
   */
  reveal(id: string): boolean {
    const d = this.get(id);
    const env = this.env();
    if (!d || !env || !d.points[0]) return true;
    const time = d.points[0].time;
    if (env.bars.length > 0 && time < env.bars[0].timestamp) return false;
    const x = env.x(time);
    if (!(x >= 0 && x <= env.W)) this.host.engine.goTo(time);
    return true;
  }

  // --- for the UI check --------------------------------------------------------

  /** Drawings with the viewport position of their points and anchors. */
  state(): Record<string, unknown> {
    const env = this.env();
    const o = this.origin();
    const client = (p: XY): XY => ({ x: Math.round((p.x + o.x) * 10) / 10, y: Math.round((p.y + o.y) * 10) / 10 });
    return {
      symbol: this.symbol,
      tool: this.toolId,
      selected: this.selectedId,
      selection: [...this.picked],
      band: !!this.band,
      count: this.list.length,
      draft: this.draft ? this.draft.points.length : 0,
      measuring: !!this.measure,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      tick: env ? env.tick : null,
      ...this.opts,
      pane: env ? { left: o.x, top: o.y, width: env.W, height: env.H } : null,
      list: this.list.map((d) => {
        const b = env ? build(d, env, { selected: true, hovered: false, draft: false }) : null;
        if (env) this.syncCache(env);
        return {
          id: d.id,
          tool: d.tool,
          points: d.points.length > 8 ? d.points.length : d.points,
          style: d.style,
          text: d.text ?? null,
          locked: !!d.locked,
          hidden: !!d.hidden,
          visible: this.visible(d),
          visibility: d.visibility ?? null,
          name: d.name ?? null,
          data: d.data ?? null,
          part: this.activePart(d.id),
          px: b ? b.anchors.slice(0, 8).map(client) : [],
          handles: b ? b.handles.filter((h) => h.id >= 0).map((h) => ({ id: h.id, ...client(h) })) : [],
          marks: b ? b.handles.filter((h) => h.mark).map((h) => client(h)) : [],
          info: b?.info ?? null,
          // What it reports as it is painted now (a pin's balloon is there while the pin is selected or hovered).
          live: env ? this.built(d, env).info ?? null : null,
          // What the tool reports when it is neither selected nor hovered (an Elliott wave hides its first label then).
          idle: env ? build(d, env, { selected: false, hovered: false, draft: false }).info ?? null : null,
        };
      }),
    };
  }
}
