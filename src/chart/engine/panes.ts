/** The chart engine, fifth layer: the heights of the indicator panes (src/chart/paneModel.ts), collapsing and maximizing them. */
import { paneFactors, type PinnedShare, pinsAfterDrag } from '../paneModel';
import { EngineIndicators } from './indicators';

/** Height of a collapsed pane: TradingView's collapsedHeight() is the bottom of the pane's legend, 33px at least. */
const COLLAPSED_PANE_HEIGHT = 33;
/** The least Lightweight Charts gives a pane: what is left of the panes around a maximized one (TradingView: nothing). */
const HIDDEN_PANE_HEIGHT = 2;

export abstract class EnginePanes extends EngineIndicators {
  /** Sub-panes in the order of the instance list, each with the height the pane model gives it. */
  protected arrangePanes(): void {
    this.subRuntimes().forEach((rt, k) => {
      try {
        const pane = rt.host!.getPane();
        if (pane.paneIndex() !== k + 1) pane.moveTo(k + 1);
      } catch {
        /* pane is gone */
      }
    });
    this.applyStretch();
  }

  /** The share of the chart each resized indicator pane keeps, by instance id (paneModel.ts). */
  protected pinnedShares = new Map<string, number>();

  /** The pins of the sub-panes in pane order (undefined: never resized). */
  protected pins(): PinnedShare[] {
    return this.subRuntimes().map((rt) => this.pinnedShares.get(rt.inst.id));
  }

  /** The factors of the model, main pane first; null while the panes and the indicators do not line up. */
  protected modelFactors(): number[] | null {
    const pins = this.pins();
    if (this.chart.panes().length !== pins.length + 1) return null;
    return paneFactors(pins);
  }

  /**
   * Give every pane the factor of the pane model: a pane the user resized keeps its share of the chart when a pane
   * comes or goes, the others have TradingView's and the main pane what is left.
   */
  protected applyStretch(): void {
    const factors = this.modelFactors();
    if (!factors) return;
    // A maximized or collapsed pane has the heights in px; its base is what comes back afterwards.
    if (this.paneFactors) {
      if (this.paneFactors.length === factors.length) this.paneFactors = factors;
      return;
    }
    this.chart.panes().forEach((pane, i) => {
      if (Math.abs(pane.getStretchFactor() - factors[i]) > 1e-6) pane.setStretchFactor(factors[i]);
    });
  }

  /** After a pointer was released: a separator drag left new factors on its two panes; the panes it resized are pinned. */
  protected onPointerRelease = (): void => {
    requestAnimationFrame(() => {
      if (this.disposed || this.paneFactors) return;
      const model = this.modelFactors();
      if (!model || model.length < 2) return;
      const now = this.chart.panes().map((pane) => pane.getStretchFactor());
      if (now.every((f, i) => Math.abs(f - model[i]) < 0.01)) return;
      const pins = pinsAfterDrag(model, now, this.pins());
      const shares: Record<string, number> = {};
      this.subRuntimes().forEach((rt, k) => {
        const share = pins[k];
        if (share === undefined) return;
        this.pinnedShares.set(rt.inst.id, share);
        shares[rt.inst.id] = share;
      });
      this.cb.onPaneShares?.(shares);
    });
  };

  /** Top edge (px from the chart's top) and height of the pane an indicator lives in. */
  paneBox(id: string | null): { top: number; height: number; index: number } | null {
    try {
      let index = 0;
      if (id !== null) {
        const rt = this.runtimes.get(id);
        if (!rt || !rt.host || rt.def.pane !== 'sub') return null;
        index = rt.host.getPane().paneIndex();
      }
      const el = this.chart.panes()[index]?.getHTMLElement();
      if (!el) return null;
      const box = el.getBoundingClientRect();
      const root = this.el.getBoundingClientRect();
      return { top: box.top - root.top, height: box.height, index };
    } catch {
      return null;
    }
  }

  /** Stretch factors of the panes as the user left them, kept while a pane is maximized or panes are collapsed. */
  protected paneFactors: number[] | null = null;
  protected collapsedPanes = new Set<number>();
  protected maximizedPane: number | null = null;
  protected paneObserver: ResizeObserver | null = null;

  /**
   * A double click on a pane, as TradingView's pane widget (chunk 81242, _mouseDoubleClickOrDoubleTapEvent): plain, it
   * is "Toggle maximize pane" (the pane takes the whole chart and the others are folded away); with Ctrl / ⌘ on a pane
   * that is not maximized, "Toggle collapse pane" (a 33px strip that keeps its legend). Every pane has its own collapsed
   * flag and the last open pane cannot be collapsed (TradingView's collapsingAvailable). A maximized pane shows its
   * content even when it is collapsed; the same gesture again puts it back.
   */
  togglePane(index: number, collapse: boolean): boolean {
    const panes = this.chart.panes();
    if (panes.length < 2 || !panes[index]) return false;
    if (collapse && this.maximizedPane !== index) {
      if (this.collapsedPanes.has(index)) this.collapsedPanes.delete(index);
      else if (panes.length - this.collapsedPanes.size > 1) this.collapsedPanes.add(index);
      else return false;
    } else this.maximizedPane = this.maximizedPane === index ? null : index;
    this.layoutPanes();
    return true;
  }

  /**
   * Pane heights for the maximized pane and the collapsed ones, set through the stretch factors (TradingView's
   * _adjustSize: a maximized pane gets everything, a collapsed one 33px, the rest share what is left as before).
   * Lightweight Charts never gives a pane less than 2px, so the panes around a maximized one stay as hairlines.
   */
  protected layoutPanes(): void {
    const panes = this.chart.panes();
    const base = this.paneFactors ?? panes.map((pane) => pane.getStretchFactor());
    if (base.length !== panes.length) {
      this.paneFactors = null;
      this.collapsedPanes.clear();
      this.maximizedPane = null;
      return;
    }
    if (this.maximizedPane === null && this.collapsedPanes.size === 0) {
      panes.forEach((pane, i) => pane.setStretchFactor(base[i]));
      this.paneFactors = null;
      this.paneObserver?.disconnect();
      this.paneObserver = null;
      return;
    }
    this.paneFactors = base;
    // The factors are set in px, so the heights come out as asked.
    const total = panes.reduce((sum, pane) => sum + pane.getHeight(), 0);
    if (this.maximizedPane !== null) {
      const rest = HIDDEN_PANE_HEIGHT * (panes.length - 1);
      panes.forEach((pane, i) => pane.setStretchFactor(i === this.maximizedPane ? Math.max(1, total - rest) : HIDDEN_PANE_HEIGHT));
    } else {
      const open = base.reduce((sum, factor, i) => (this.collapsedPanes.has(i) ? sum : sum + factor), 0);
      const room = Math.max(1, total - COLLAPSED_PANE_HEIGHT * this.collapsedPanes.size);
      panes.forEach((pane, i) => pane.setStretchFactor(this.collapsedPanes.has(i) ? COLLAPSED_PANE_HEIGHT : (base[i] / open) * room));
    }
    // A collapsed pane keeps its 33px when the chart is resized.
    if (!this.paneObserver && typeof ResizeObserver !== 'undefined') {
      let height = this.el.clientHeight;
      this.paneObserver = new ResizeObserver(() => {
        if (this.disposed || this.el.clientHeight === height) return;
        height = this.el.clientHeight;
        requestAnimationFrame(() => {
          if (!this.disposed && this.paneFactors) this.layoutPanes();
        });
      });
      this.paneObserver.observe(this.el);
    }
  }

  /** Give the panes their own heights back (the set of panes is about to change). */
  restorePanes(): void {
    if (!this.paneFactors) return;
    this.collapsedPanes.clear();
    this.maximizedPane = null;
    this.layoutPanes();
  }

  /** TradingView's visuallyCollapsed: the pane is a strip that shows its legend only. */
  paneCollapsed(index: number): boolean {
    return this.maximizedPane !== index && this.collapsedPanes.has(index);
  }

  /** Another pane is maximized over this one. */
  paneHidden(index: number): boolean {
    return this.maximizedPane !== null && this.maximizedPane !== index;
  }

  /** Top edge (px from the chart's top) and height of every pane. */
  paneBoxes(): Array<{ top: number; height: number }> {
    const root = this.el.getBoundingClientRect();
    return this.chart.panes().map((pane) => {
      const box = pane.getHTMLElement()?.getBoundingClientRect();
      return box ? { top: box.top - root.top, height: box.height } : { top: 0, height: 0 };
    });
  }

  /** Pane heights and which one is maximized or collapsed (read by the UI check). */
  paneState(): { heights: number[]; factors: number[]; tops: number[]; maximized: number | null; collapsed: number | null; collapsedPanes: number[] } {
    const collapsed = [...this.collapsedPanes].sort((a, b) => a - b);
    return {
      heights: this.chart.panes().map((pane) => pane.getHeight()),
      factors: this.modelFactors() ?? [],
      tops: this.paneBoxes().map((box) => Math.round(box.top)),
      maximized: this.maximizedPane,
      collapsed: collapsed.length > 0 ? collapsed[0] : null,
      collapsedPanes: collapsed,
    };
  }
}
