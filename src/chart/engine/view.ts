/** The chart engine, second layer: where the chart looks. The view and its reset, TradingView's keys and wheel modifiers. */
import { EngineCore } from './core';

export abstract class EngineView extends EngineCore {
  protected muteViewUntil = 0;

  // --- view ------------------------------------------------------------------

  resetView(compact = false): void {
    const ts = this.chart.timeScale();
    this.chart.panes().forEach((_, i) => {
      try {
        this.chart.priceScale(this.side, i).applyOptions({ autoScale: true });
      } catch {
        /* pane without that scale */
      }
    });
    ts.applyOptions({ barSpacing: 6, rightOffset: compact ? 5 : this.settings.canvas.marginRight });
    ts.scrollToPosition(compact ? 5 : this.settings.canvas.marginRight, false);
  }

  /** Put the bar at `ts` (ms) on the left edge, keeping the zoom ("Save chart left edge position when changing interval"). */
  alignLeftEdge(ts: number): void {
    const ts2 = this.chart.timeScale();
    const range = ts2.getVisibleLogicalRange();
    if (!range || this.view.length === 0) return;
    // The bar that contains the time goes to the left edge.
    const from = Math.max(0, Math.min(Math.floor(this.timeToIndex(ts)), this.view.length - 1)) - 0.5;
    ts2.setVisibleLogicalRange({ from, to: from + (range.to - range.from) });
  }

  /** Time (ms) of the first bar on screen and the bar spacing in px (read by the UI check). */
  viewState(): { leftTime: number | null; barSpacing: number } {
    const range = this.visibleIndexRange();
    return { leftTime: range ? this.indexToTime(range.from) : null, barSpacing: this.chart.timeScale().options().barSpacing };
  }

  /** Whether the view is what "Reset chart view" would give: auto scale, default zoom, last bar in place. */
  isDefaultView(): boolean {
    const ts = this.chart.timeScale();
    return this.isAutoScale() && Math.abs(ts.options().barSpacing - 6) < 0.01 && Math.abs(ts.scrollPosition() - this.settings.canvas.marginRight) < 0.6;
  }

  /** Whether the visible price scale of the main pane fits the data by itself. */
  isAutoScale(): boolean {
    try {
      return this.chart.priceScale(this.side, 0).options().autoScale;
    } catch {
      return true;
    }
  }

  setAutoScale(on: boolean): void {
    this.chart.panes().forEach((_, i) => {
      try {
        this.chart.priceScale(this.side, i).applyOptions({ autoScale: on });
      } catch {
        /* pane without that scale */
      }
    });
  }

  /** Times (ms) on the left and right edge of the pane. */
  visibleTimeRange(): { from: number; to: number } | null {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || this.bars.length === 0) return null;
    return { from: this.indexToTimeExact(range.from), to: this.indexToTimeExact(range.to) };
  }

  /** Scroll so that `ts` (ms) sits on the right edge, keeping the zoom ("Sync in layout: Time"). */
  setRightEdgeTime(ts: number): void {
    const scale = this.chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    if (!range || this.bars.length === 0) return;
    const to = this.timeToIndex(ts);
    if (Math.abs(to - range.to) < 0.01) return;
    // The move this causes must not be sent back to the chart it came from.
    this.muteViewUntil = performance.now() + 250;
    scale.setVisibleLogicalRange({ from: to - (range.to - range.from), to });
  }

  /** Centre the view on a time (ms), keeping the zoom. */
  goTo(ts: number): void {
    const scale = this.chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    const n = this.bars.length;
    if (!range || n === 0) return;
    const half = (range.to - range.from) / 2;
    const index = Math.max(0, Math.min(n - 1, this.timeToIndex(ts)));
    scale.setVisibleLogicalRange({ from: index - half, to: index + half });
  }

  protected realtimeUntil = 0;

  scrollToRealtime(): void {
    this.realtimeUntil = performance.now() + 600;
    this.chart.timeScale().scrollToPosition(this.settings.canvas.marginRight, true);
  }

  /** Show the bars from `fromTs` (ms) to the last bar. */
  showFrom(fromTs: number | null): void {
    const n = this.bars.length;
    if (n === 0) return;
    const from = fromTs === null ? 0 : Math.max(0, Math.floor(this.timeToIndex(fromTs)));
    this.chart.timeScale().setVisibleLogicalRange({ from: from - 0.5, to: n - 1 + 2.5 });
  }

  zoom(factor: number): void {
    const ts = this.chart.timeScale();
    const spacing = ts.options().barSpacing;
    ts.applyOptions({ barSpacing: Math.max(0.5, Math.min(60, spacing * factor)) });
  }

  scrollBars(bars: number): void {
    const ts = this.chart.timeScale();
    ts.scrollToPosition(ts.scrollPosition() + bars, true);
  }

  // --- TradingView's chart keys and wheel modifiers --------------------------------

  protected moveRaf = 0;
  /** A glide started with Ctrl / Alt + arrow that is slowing down or running. */
  protected glide: { dir: number; v: number; last: number; on: boolean } | null = null;

  /**
   * ← / →: the chart moves by one bar at once and, while the key stays down, by one more every 100 ms after the first
   * 300 ms (TradingView's scrollHelper.moveByBar). `dir` 1 goes back in time.
   */
  moveByBar(dir: 1 | -1): void {
    this.stopMove(true);
    const ts = this.chart.timeScale();
    if (this.bars.length === 0) return;
    // Whole bars from here on: the right offset is put on a bar first, as TradingView does.
    const start = Math.round(ts.scrollPosition());
    const began = performance.now();
    let shown = 0;
    const tick = (): void => {
      if (this.disposed) return;
      const steps = Math.floor(Math.max(0, performance.now() - began - 300) / 100) + 1;
      if (steps !== shown) {
        shown = steps;
        ts.scrollToPosition(start - dir * steps, false);
      }
      this.moveRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  /**
   * Ctrl + ← / → (Alt on a Mac; Alt works everywhere): the chart glides while the key is down, speeding up to 1.1 px per
   * ms over about a third of a second and slowing down the same way after `stopMove` (TradingView's scrollHelper.move).
   */
  move(dir: 1 | -1): void {
    this.stopMove(true);
    if (this.bars.length === 0) return;
    const ts = this.chart.timeScale();
    const glide = { dir, v: 0, last: performance.now(), on: true };
    this.glide = glide;
    const ACCEL = 0.003;
    const TOP = 1.1;
    const tick = (): void => {
      if (this.disposed || this.glide !== glide) return;
      const now = performance.now();
      const dt = Math.min(64, now - glide.last);
      glide.last = now;
      const before = glide.v;
      glide.v = glide.on ? Math.min(TOP, before + ACCEL * dt) : Math.max(0, before - ACCEL * dt);
      const px = ((before + glide.v) / 2) * dt;
      if (px > 0) ts.scrollToPosition(ts.scrollPosition() - (dir * px) / ts.options().barSpacing, false);
      if (!glide.on && glide.v <= 0) {
        this.glide = null;
        return;
      }
      this.moveRaf = requestAnimationFrame(tick);
    };
    this.moveRaf = requestAnimationFrame(tick);
  }

  /** The arrow key went up: bar steps stop at once, a glide slows down to a stop. */
  stopMove(now = false): void {
    if (this.glide && !now) {
      this.glide.on = false;
      return;
    }
    this.glide = null;
    cancelAnimationFrame(this.moveRaf);
    this.moveRaf = 0;
  }

  /** Alt + Shift + ←: the first loaded bar goes to the left edge, the zoom stays. */
  scrollToFirstBar(): void {
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range || this.bars.length === 0) return;
    ts.setVisibleLogicalRange({ from: -0.5, to: -0.5 + (range.to - range.from) });
  }

  /**
   * Ctrl / ⌘ + ↑ / ↓. TradingView's zoomIn / zoomOut drag the time scale by a fifth of its width, which makes the bars
   * 1.25 times wider or narrower with the right edge fixed.
   */
  zoomStep(inward: boolean): void {
    this.zoom(inward ? 1.25 : 0.8);
  }

  /** Ctrl / ⌘ + Alt + Q, TradingView's "Reset time scale": default bar width and the last bar back in place. */
  resetTimeScale(): void {
    const ts = this.chart.timeScale();
    ts.applyOptions({ barSpacing: 6, rightOffset: this.settings.canvas.marginRight });
    ts.scrollToPosition(this.settings.canvas.marginRight, false);
  }

  /**
   * The wheel with a modifier, as on TradingView: Ctrl / ⌘ zooms around the pointer ("focused zoom") and Shift moves
   * the chart left or right, 80 px per notch. The plain wheel stays with Lightweight Charts.
   */
  protected onWheel = (e: WheelEvent): void => {
    const mod = e.ctrlKey || e.metaKey;
    const sideways = e.shiftKey && !mod;
    if ((!mod && !sideways) || this.bars.length === 0) return;
    const scale = e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 1.2 : e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 0.32 : 0.01;
    // Some browsers hand a Shift + wheel over as a horizontal one already.
    const delta = (e.deltaY !== 0 ? e.deltaY : e.deltaX) * scale;
    if (delta === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ts = this.chart.timeScale();
    const spacing = ts.options().barSpacing;
    if (sideways) {
      ts.scrollToPosition(ts.scrollPosition() - (80 * delta) / spacing, false);
      return;
    }
    const rect = this.el.getBoundingClientRect();
    const x = e.clientX - rect.left - this.paneLeft();
    const step = Math.sign(-delta) * Math.min(1, Math.abs(delta));
    const min = this.settings.scales.extendedZoomOut ? 0.1 : 0.5;
    const next = Math.max(min, spacing + step * (spacing / 10));
    // The bar under the pointer keeps its place: with the right edge fixed it would slide by the change of its distance
    // to that edge, so the right offset takes that up. (Lightweight Charts applies both on its next paint, in this order.)
    const toRightEdge = ts.width() - 1 - x;
    ts.applyOptions({ barSpacing: next });
    ts.scrollToPosition(ts.scrollPosition() + toRightEdge * (1 / next - 1 / spacing), false);
  };

  /** Dragging the pane scrolls the chart (off while a drawing is placed or moved; the wheel keeps working). */
  setDragScroll(on: boolean): void {
    this.chart.applyOptions({
      handleScroll: { pressedMouseMove: on, horzTouchDrag: on, vertTouchDrag: on, mouseWheel: true },
      handleScale: { pinch: on },
    });
  }
}
