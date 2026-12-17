/** Shared UI types. */

/** Chart styles of the TradingView chart-type menu that OpenView draws. */
export type ChartType =
  | 'bars'
  | 'candles'
  | 'hollow'
  | 'line'
  | 'lineMarkers'
  | 'stepLine'
  | 'area'
  | 'baseline'
  | 'columns'
  | 'highLow'
  | 'heikin';

/** Rows x columns, or TradingView's split layouts: '1+2' one chart left and two right, '2/1' two on top and one below. */
export type GridLayout = '1x1' | '1x2' | '2x1' | '1x3' | '3x1' | '1+2' | '2+1' | '2/1' | '1/2' | '2x2' | '1x4' | '4x1' | '1+3';
export type PriceScaleMode = 'normal' | 'log' | 'percent' | 'indexed';
/** 'Etc/UTC', 'exchange' or an IANA zone name. */
export type TimezoneMode = string;
export type RightPanelId = 'watchlist' | 'alerts' | 'details' | 'objects';

export interface ChartPanelConfig {
  id: string;
  symbol: string;
  interval: string;
  scale?: PriceScaleMode;
  /** The main series is hidden ("Hide" in its legend menu). */
  hidden?: boolean;
  /** "Visual order": the main series' place among the series of its pane (undefined = under them, as created). */
  mainOrder?: number;
}

export type InputValue = number | string | boolean;

/** Style of one plot, level or background of an indicator (Style tab). */
export interface PlotStyle {
  color?: string;
  /** Second colour of up/down plots (down / falling). */
  color2?: string;
  /** Palette colours of plots that pick a colour per bar (MACD histogram: four of them). */
  colors?: string[];
  width?: number;
  /** 0 solid, 1 dotted, 2 dashed. */
  lineStyle?: number;
  visible?: boolean;
  /** Overrides the plot kind ("line", "stepline", "histogram", "columns", "circles", "cross", "area"). */
  kind?: string;
  /** Level value for horizontal lines. */
  value?: number;
}

/** Which timeframes show an indicator (Visibility tab). */
export interface IndicatorVisibility {
  seconds?: [boolean, number, number];
  minutes?: [boolean, number, number];
  hours?: [boolean, number, number];
  days?: [boolean, number, number];
  weeks?: [boolean, number, number];
  months?: [boolean, number, number];
}

/** One indicator placed on the chart. */
export interface IndicatorInstance {
  id: string;
  type: string;
  visible: boolean;
  inputs?: Record<string, InputValue>;
  styles?: Record<string, PlotStyle>;
  /** Decimals of the values; undefined = the indicator's default. */
  precision?: number;
  /** Last-value labels on the price scale. */
  labels?: boolean;
  /** Values in the status line. */
  values?: boolean;
  /** Inputs in the status line. */
  args?: boolean;
  visibility?: IndicatorVisibility;
  /** 0..1, canvas overlays only. */
  opacity?: number;
  /** The share of the chart's height the indicator's own pane was dragged to (undefined = never resized; paneModel.ts). */
  paneShare?: number;
}

/** A date-range preset request from the bottom bar. */
export interface RangeRequest {
  /** A chart id, or '*' for every chart of the grid ("Sync in layout: Date range"). */
  panelId: string;
  preset: string;
  nonce: number;
}

export interface PriceAlert {
  id: string;
  symbol: string;
  targetPrice: number;
  condition: 'ABOVE' | 'BELOW';
  createdAt: number;
  triggered: boolean;
  triggeredAt?: number;
}

export interface WatchlistSection {
  id: string;
  title: string;
  symbols: string[];
  collapsed?: boolean;
}
