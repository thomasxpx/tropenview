/** What the canvas overlays of the custom indicators (the *Overlay.tsx components) share: sizing, coordinates, redrawing. */
import type { OverlayChart } from '../chart/compat';

/** Sizes an overlay's canvas to the chart around it and clears it; false when the canvas is not on the page. */
export function fitOverlayCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): boolean {
  const parent = canvas.parentElement;
  if (!parent) return false;

  if (canvas.width !== parent.clientWidth || canvas.height !== parent.clientHeight) {
    canvas.width = parent.clientWidth;
    canvas.height = parent.clientHeight;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return true;
}

/** The x of a bar on the overlay, by its time or else by its index; null when the chart cannot place it. */
export function overlayX(chart: OverlayChart, timestamp?: number, fallbackIndex?: number): number | null {
  try {
    if (typeof timestamp === 'number' && timestamp > 0) {
      const p = chart.convertToPixel({ timestamp }, { paneId: 'candle_pane' });
      const x = Array.isArray(p) ? p[0]?.x : p?.x;
      if (typeof x === 'number' && !isNaN(x)) return x;
    }
    if (typeof fallbackIndex === 'number') {
      const p = chart.convertToPixel({ dataIndex: fallbackIndex }, { paneId: 'candle_pane' });
      const x = Array.isArray(p) ? p[0]?.x : p?.x;
      return typeof x === 'number' && !isNaN(x) ? x : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** The y of a price on the overlay; null when the chart cannot place it. */
export function overlayY(chart: OverlayChart, price: number): number | null {
  try {
    const p = chart.convertToPixel({ value: price }, { paneId: 'candle_pane' });
    const y = Array.isArray(p) ? p[0]?.y : p?.y;
    return typeof y === 'number' && !isNaN(y) ? y : null;
  } catch {
    return null;
  }
}

/** Draws again, once per frame, whenever the chart scrolls, zooms or a pane is dragged; returns what ends it. */
export function redrawWithChart(chart: OverlayChart, draw: () => void): () => void {
  let animId: number | null = null;
  const handleSync = () => {
    if (animId) cancelAnimationFrame(animId);
    animId = requestAnimationFrame(draw);
  };

  chart.subscribeAction('onScroll', handleSync);
  chart.subscribeAction('onZoom', handleSync);
  chart.subscribeAction('onVisibleRangeChange', handleSync);
  chart.subscribeAction('onPaneDrag', handleSync);

  return () => {
    if (animId) cancelAnimationFrame(animId);
    chart.unsubscribeAction('onScroll', handleSync);
    chart.unsubscribeAction('onZoom', handleSync);
    chart.unsubscribeAction('onVisibleRangeChange', handleSync);
    chart.unsubscribeAction('onPaneDrag', handleSync);
  };
}
