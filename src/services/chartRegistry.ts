import type { KLineBar } from './binance';

/**
 * The charts on screen, by panel id: what scripts/ui-check.mjs reads through
 * `window.__openview.charts()`, and what snapshots are taken from.
 */
interface ChartController {
  id: string;
  symbol: string;
  interval: string;
  getContainer: () => HTMLDivElement | null;
  getBars: () => KLineBar[];
  getSnapshotBase64: () => string | null;
  autoFrameForAI?: () => void;
  createPositionOverlay: (params: {
    direction: 'LONG' | 'SHORT';
    entryPrice: number;
    takeProfit: number;
    stopLoss: number;
    overlayId?: string;
  }) => string | null;
  removePositionOverlay?: (overlayId: string) => void;
  /** Live bar updates received since the last data load. */
  getLiveUpdateCount?: () => number;
  /** Compare / Add symbol: the other symbol's bars as loaded, an indicator's plot values and where its series sit. */
  compareBars?: (symbol: string) => KLineBar[];
  plotValues?: (inst: string, plot: string) => Array<number | null>;
  indicatorScale?: (inst: string) => { scale: string; mode: number; pane: number; color: string | null } | null;
  /** The shaded bar runs of the "US recessions" indicator. */
  bandRuns?: (inst: string) => Array<{ from: number; to: number; x0: number | null; x1: number | null }>;
  /** Where a bar and a price of the main pane are in the window, in px (null: off the scales). */
  pixelOf?: (index: number, price: number) => { x: number; y: number } | null;
  /** The liquidation heatmap's column of a bar, bucket by bucket from the lowest. */
  liqColumn?: (index: number) => { priceMin: number; step: number; values: number[] } | null;
  /** The liquidation heatmap's value at a bar and a price (null: none there). */
  liqAt?: (index: number, price: number) => { usd: number; price: number; side: 'long' | 'short' } | null;
  secondAxisWidth?: () => number;
  /** State the UI check asserts on (chart type, scale mode, visible range, indicator ids, …). */
  getState?: () => Record<string, unknown>;
  /** Whether the main series is under this viewport point (a right click there opens the series' menu). */
  hitSeries?: (clientX: number, clientY: number) => boolean;
  /** Zoom the time scale around the right edge (factor > 1 = zoom in). */
  zoom?: (factor: number) => void;
  /**
   * A key press for this chart, sent by the app's key dispatcher: the drawings first, then the chart's own keys
   * (arrows, zoom, Alt + R / L / P / I). True when the chart used it.
   */
  handleKey?: (e: KeyboardEvent) => boolean;
}

class ChartRegistryService {
  private controllers = new Map<string, ChartController>();

  register(id: string, controller: ChartController): void {
    this.controllers.set(id, controller);
  }

  unregister(id: string): void {
    this.controllers.delete(id);
  }

  get(id: string): ChartController | undefined {
    return this.controllers.get(id);
  }

  getActive(activeId?: string): ChartController | undefined {
    if (activeId && this.controllers.has(activeId)) return this.controllers.get(activeId);
    return this.controllers.values().next().value;
  }

  getAll(): ChartController[] {
    return Array.from(this.controllers.values());
  }

  /** One image of a chart pane: every canvas inside `container` drawn onto a single canvas. */
  takeCompositeSnapshot(container: HTMLElement | null, background = '#000000'): string | null {
    if (!container) return null;
    const canvases = Array.from(container.querySelectorAll('canvas'));
    if (canvases.length === 0) return null;
    try {
      const width = container.clientWidth || canvases[0].width;
      const height = container.clientHeight || canvases[0].height;
      const composite = document.createElement('canvas');
      composite.width = width;
      composite.height = height;
      const ctx = composite.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);
      const origin = container.getBoundingClientRect();
      for (const canvas of canvases) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) ctx.drawImage(canvas, rect.left - origin.left, rect.top - origin.top, rect.width, rect.height);
      }
      return composite.toDataURL('image/jpeg', 0.85);
    } catch (err) {
      console.warn('Snapshot failed', err);
      return null;
    }
  }
}

export const chartRegistry = new ChartRegistryService();
