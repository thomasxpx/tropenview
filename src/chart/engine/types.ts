/** What the layers of the chart engine (src/chart/engine.ts) share: its callbacks, an indicator's runtime, small constants. */
import { type IPriceLine, type ISeriesApi, LineStyle, type SeriesType } from 'lightweight-charts';
import { Computed, IndicatorDef, ResolvedPlot } from '../../lib/indicators';
import type { IndicatorInstance } from '../../types';
import { AxisLabelsPrimitive, BandsPrimitive, FillPrimitive, PivotsPrimitive, ShapesPrimitive } from '../primitives';

export type AnySeries = ISeriesApi<SeriesType>;

export interface EngineCallbacks {
  /** Bar index under the crosshair (null = none: show the last bar). */
  onHover?: (index: number | null) => void;
  /** The chart recalculated its views: positions of panes, scales and bars may have changed. */
  onPaint?: () => void;
  onRange?: (info: { atRealtime: boolean; nearStart: boolean }) => void;
  /** Crosshair position for the other charts of a grid (time in ms; null = left the chart). */
  onCrosshair?: (time: number | null, price: number | null) => void;
  /** The time (ms) on the right edge after the view moved, for "Sync in layout: Time". */
  onViewTime?: (rightEdge: number) => void;
  /** A pane separator was dragged: the share of the chart each indicator pane is pinned at now (by instance id). */
  onPaneShares?: (shares: Record<string, number>) => void;
}

export interface Runtime {
  inst: IndicatorInstance;
  def: IndicatorDef;
  signature: string;
  structure: string;
  scaleId: string;
  plots: ResolvedPlot[];
  series: Map<string, AnySeries>;
  host: AnySeries | null;
  priceLines: IPriceLine[];
  fill: FillPrimitive | null;
  pivots: PivotsPrimitive | null;
  shapes: ShapesPrimitive | null;
  bands: BandsPrimitive | null;
  labels: AxisLabelsPrimitive | null;
  stream?: import('../../lib/incremental').StudyStream;
  computed: Computed | null;
}

export const TRANSPARENT = 'rgba(0, 0, 0, 0)';

export function lwcStyle(tv: number | undefined): LineStyle {
  return tv === 1 ? LineStyle.SparseDotted : tv === 2 ? LineStyle.LargeDashed : LineStyle.Solid;
}
