import type { IndicatorVisibility } from '../../types';

/**
 * Drawing model. Anchors are (bar time in ms, price), never bar indices, so a
 * drawing keeps its place when the interval changes or older bars are loaded.
 *
 * Tool names, the flyout groups and the default styles follow the logged-in
 * TradingView capture: ref/tv/auth/flyout-items.json and drawing-defaults.json
 * (ten tools were read from their settings dialogs; the others use the same
 * palette and TradingView's documented line tool defaults).
 */

export interface DPoint {
  /** Bar open time in ms (fractional between bars for freehand strokes). */
  time: number;
  price: number;
}

export interface FibLevel {
  value: number;
  color: string;
  on: boolean;
  /** Line width and style of the level, for the tools whose levels carry their own (pitchforks, Fib time zone). */
  width?: number;
  style?: number;
}

export interface DrawingStyle {
  color?: string;
  width?: number;
  lineStyle?: number;
  /** Background of shapes, channels and ranges. */
  fill?: string;
  fillOn?: boolean;
  textColor?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  /** Text of a line: 0 above, 1 on, 2 below it; 0 left, 1 centre, 2 right along it. */
  textV?: number;
  textH?: number;
  extendLeft?: boolean;
  extendRight?: boolean;
  /** 0 normal, 1 arrow. */
  leftEnd?: number;
  rightEnd?: number;
  midPoint?: boolean;
  priceLabels?: boolean;
  /** Price range, bars, angle next to a line. */
  stats?: boolean;
  /** 0 left, 1 centre, 2 right end of the line. */
  statsPos?: number;
  /** Label on the price / time scale. */
  showPrice?: boolean;
  showTime?: boolean;
  /** Channel middle line. */
  midline?: boolean;
  midColor?: string;
  midWidth?: number;
  midStyle?: number;
  /** Fibonacci. */
  levels?: FibLevel[];
  trendOn?: boolean;
  trendColor?: string;
  levelLabels?: boolean;
  levelPrices?: boolean;
  reverse?: boolean;
  /** Text box. */
  bgOn?: boolean;
  bg?: string;
  borderOn?: boolean;
  border?: string;
  /** Position tools. */
  stopColor?: string;
  profitColor?: string;
  accountSize?: number;
  risk?: number;
  alwaysStats?: boolean;
  /** Label box of ranges and positions. */
  labelBg?: string;
  /** Properties only one tool has (they are named in its entry of the tool table). */
  [key: string]: unknown;
}

export interface Drawing {
  id: string;
  tool: string;
  points: DPoint[];
  style: DrawingStyle;
  text?: string;
  locked?: boolean;
  hidden?: boolean;
  /** Intervals that show it (Visibility tab); undefined = all. */
  visibility?: IndicatorVisibility;
  /** Name in the object tree when renamed. */
  name?: string;
  /** What a tool keeps beside its points and style: the copied bars of a Bars pattern, the seed of a Ghost feed, a picture's address. */
  data?: Record<string, unknown>;
}

export type MagnetMode = 'off' | 'weak' | 'strong';
export type CursorMode = 'cross' | 'dot' | 'arrow' | 'eraser';

/** The cursors flyout (ref/tv/auth 32): Demonstration and Magic are listed as TradingView does, without a function here. */
export const CURSORS: Array<{ id: string; label: string; mode?: CursorMode }> = [
  { id: 'cross', label: 'Cross', mode: 'cross' },
  { id: 'dot', label: 'Dot', mode: 'dot' },
  { id: 'arrowCursor', label: 'Arrow', mode: 'arrow' },
  { id: 'demonstration', label: 'Demonstration' },
  { id: 'magic', label: 'Magic' },
  { id: 'eraser', label: 'Eraser', mode: 'eraser' },
];

/** One row of a drawing's Style tab. */
export type StyleRow =
  | {
      t: 'line';
      label: string;
      color: string;
      width?: string;
      style?: string;
      toggle?: string;
      /** The colour's opacity is the tool's one `transparency` (0-100), shared by its lines, as on TradingView's study line tools. */
      alpha?: string;
    }
  /**
   * `color2`: a second swatch in the same row (TradingView's two-colours row, the Sector's gradient). `alpha`: the
   * colour's opacity is the tool's one `transparency`, as in a line row.
   */
  | { t: 'color'; label: string; color: string; toggle?: string; color2?: string; alpha?: string }
  | { t: 'check'; label: string; key: string }
  | { t: 'select'; label: string; key: string; options: Array<{ value: number; label: string }> }
  /** `toggle`: a checkbox before the label (a study's inline pair: "calculate" and its multiplier). */
  | { t: 'number'; label: string; key: string; min?: number; max?: number; step?: number; toggle?: string }
  /**
   * The levels of `key` (`levels` when left out). `lines`: every level has its own width and style, picked in its
   * colour popup. `labels`: the levels are named, not numbered (a Gann fan's 1/8, a Gann square's 2x1).
   */
  | { t: 'levels'; key?: string; lines?: boolean; labels?: string[] }
  /** A checkbox with TradingView's transparency slider (0-100). */
  | { t: 'opacity'; label: string; key: string; toggle?: string }
  /** "Use one color": one colour for every line of the tool. */
  | { t: 'onecolor'; label: string }
  /** A label's text: its colour, size, bold and italic (the `bold` and `italic` keys); `plain`: colour and size alone. */
  | { t: 'font'; label: string; color: string; size: string; plain?: boolean }
  /** TradingView's emoji row: a checkbox, the plate's colour and the emoji, picked from the icons. */
  | { t: 'emoji'; label: string; toggle: string; color: string; key: string }
  /** A line's width alone, with a checkbox when it can be hidden. */
  | { t: 'width'; label: string; key: string; toggle?: string }
  /** The picture of an Image: shown small, a click on it picks another file. */
  | { t: 'image'; label: string }
  | { t: 'section'; label: string };

export interface ToolDef {
  id: string;
  label: string;
  /** Clicks that place it. 0 = freehand stroke, -1 = any number (double click or Enter ends it). */
  points: number;
  style: DrawingStyle;
  schema: StyleRow[];
  /** Default text: the tool has a Text tab and an inline editor. */
  text?: string;
  /** Which coordinates the Coordinates tab offers. */
  coords?: 'both' | 'price' | 'time';
  coordLabels?: string[];
  /** Anchors are not snapped to bar centres. */
  free?: boolean;
  /** Never saved: gone with the next click (the measure tool). */
  transient?: boolean;
  /** Rows of the Inputs tab (the study line tools). */
  inputs?: StyleRow[];
  /** The style keys the floating toolbar's width button sets together (TradingView's collected `lineWidth`). */
  widthKeys?: string[];
  /** The same for its pencil (line colour) and bucket (background) buttons. */
  colorKeys?: string[];
  fillKeys?: string[];
  /** No Coordinates tab. */
  noCoords?: boolean;
  /** The Text tab has the alignment selects: of a text on a line, or of a channel's label (Top / Inside / Bottom). */
  textAlign?: 'line' | 'channel';
  /** TradingView's `cloneable() false`: no Clone, no Copy, no Ctrl + drag copy. */
  noClone?: boolean;
  /** Rows of the Text tab, under the text (a pin's Background and Border). */
  textRows?: StyleRow[];
  /** What the Text tab's first row leaves out: the text's colour (a signpost's follows the theme), bold and italic. */
  noTextColor?: boolean;
  noBoldItalic?: boolean;
  /** The first field of the Coordinates row sets this style key instead of the price (a signpost's position in per cent). */
  coordStyle?: { key: string; min: number; max: number };
  /** Picked in the toolbar it opens a dialog instead of waiting for clicks on the chart (Image, Post, Idea). */
  dialog?: boolean;
}

const BLUE = '#2962FF';
const ENDS = [
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Arrow' },
];

/** The `source` input of the study line tools, in TradingView's order. */
const SOURCES = ['Open', 'High', 'Low', 'Close', 'HL2', 'HLC3', 'OHLC4'].map((label, value) => ({ value, label }));

const LINE_ROW: StyleRow = { t: 'line', label: 'Line', color: 'color', width: 'width', style: 'lineStyle' };
const BG_ROW: StyleRow = { t: 'color', label: 'Background', color: 'fill', toggle: 'fillOn' };
const TEXT_BOX_ROWS: StyleRow[] = [
  { t: 'color', label: 'Background', color: 'bg', toggle: 'bgOn' },
  { t: 'color', label: 'Border', color: 'border', toggle: 'borderOn' },
];

const TREND_SCHEMA: StyleRow[] = [
  LINE_ROW,
  { t: 'check', label: 'Extend left line', key: 'extendLeft' },
  { t: 'check', label: 'Extend right line', key: 'extendRight' },
  { t: 'select', label: 'Left end', key: 'leftEnd', options: ENDS },
  { t: 'select', label: 'Right end', key: 'rightEnd', options: ENDS },
  { t: 'check', label: 'Middle point', key: 'midPoint' },
  { t: 'check', label: 'Price labels', key: 'priceLabels' },
  { t: 'check', label: 'Stats', key: 'stats' },
  {
    t: 'select', label: 'Stats position', key: 'statsPos',
    options: [
      { value: 0, label: 'Left' },
      { value: 1, label: 'Center' },
      { value: 2, label: 'Right' },
    ],
  },
  { t: 'check', label: 'Always show stats', key: 'alwaysStats' },
];

const trend = (over: DrawingStyle = {}): DrawingStyle => ({
  color: BLUE, width: 2, lineStyle: 0, extendLeft: false, extendRight: false, leftEnd: 0, rightEnd: 0,
  midPoint: false, priceLabels: false, stats: false, statsPos: 2, alwaysStats: false, textColor: BLUE, fontSize: 14, bold: false, italic: false, ...over,
});

/** TradingView's 24 Fibonacci levels in the order of its settings dialog (ref/tv/auth/drawing-defaults.json). */
export const FIB_LEVELS: FibLevel[] = [
  { value: 0, color: '#808080', on: true },
  { value: 0.236, color: '#F23645', on: true },
  { value: 0.382, color: '#FF9800', on: true },
  { value: 0.5, color: '#4CAF50', on: true },
  { value: 0.618, color: '#089981', on: true },
  { value: 0.786, color: '#00BCD4', on: true },
  { value: 1, color: '#808080', on: true },
  { value: 1.618, color: '#2962FF', on: true },
  { value: 2.618, color: '#F23645', on: true },
  { value: 3.618, color: '#9C27B0', on: true },
  { value: 4.236, color: '#E91E63', on: true },
  { value: 1.272, color: '#FF9800', on: false },
  { value: 1.414, color: '#F23645', on: false },
  { value: 2.272, color: '#FF9800', on: false },
  { value: 2.414, color: '#4CAF50', on: false },
  { value: 2, color: '#089981', on: false },
  { value: 3, color: '#00BCD4', on: false },
  { value: 3.272, color: '#808080', on: false },
  { value: 3.414, color: '#2962FF', on: false },
  { value: 4, color: '#F23645', on: false },
  { value: 4.272, color: '#9C27B0', on: false },
  { value: 4.414, color: '#E91E63', on: false },
  { value: 4.618, color: '#FF9800', on: false },
  { value: 4.764, color: '#089981', on: false },
];

const FIB_STYLE: DrawingStyle = {
  color: '#808080', width: 2, lineStyle: 0, trendOn: true, trendColor: '#808080', levels: FIB_LEVELS, levelLabels: true, levelPrices: true,
  fillOn: true, transparency: 80, extendLeft: false, extendRight: false, reverse: false, fontSize: 12,
};
const FIB_SCHEMA: StyleRow[] = [
  { t: 'line', label: 'Trend line', color: 'trendColor', toggle: 'trendOn' },
  { t: 'number', label: 'Levels line width', key: 'width', min: 1, max: 4, step: 1 },
  { t: 'check', label: 'Extend left', key: 'extendLeft' },
  { t: 'check', label: 'Extend right', key: 'extendRight' },
  { t: 'levels' },
  // TradingView: "Use one color", then Background with its transparency slider (LineToolFibRetracement's fillBackground, transparency 80).
  { t: 'onecolor', label: 'Use one color' },
  { t: 'opacity', label: 'Background', key: 'transparency', toggle: 'fillOn' },
  { t: 'check', label: 'Levels', key: 'levelLabels' },
  { t: 'check', label: 'Prices', key: 'levelPrices' },
  { t: 'check', label: 'Reverse', key: 'reverse' },
];

const shape = (color: string, rgb: string): DrawingStyle => ({ color, width: 2, lineStyle: 0, fillOn: true, fill: `rgba(${rgb}, 0.2)` });
const SHAPE_SCHEMA: StyleRow[] = [{ t: 'line', label: 'Border', color: 'color', width: 'width', style: 'lineStyle' }, BG_ROW];

const POSITION_STYLE: DrawingStyle = {
  color: '#808080', width: 1, lineStyle: 0, textColor: '#FFFFFF', fontSize: 12, stopColor: 'rgba(242, 54, 69, 0.2)', profitColor: 'rgba(8, 153, 129, 0.2)',
  accountSize: 1000, risk: 25, alwaysStats: false, priceLabels: true,
};
const POSITION_SCHEMA: StyleRow[] = [
  { t: 'line', label: 'Lines', color: 'color', width: 'width' },
  { t: 'color', label: 'Stop color', color: 'stopColor' },
  { t: 'color', label: 'Target color', color: 'profitColor' },
  { t: 'color', label: 'Text', color: 'textColor' },
  { t: 'number', label: 'Font size', key: 'fontSize', min: 8, max: 40, step: 1 },
  { t: 'number', label: 'Account size', key: 'accountSize', min: 0, step: 100 },
  { t: 'number', label: 'Risk, %', key: 'risk', min: 0.01, max: 100, step: 1 },
  { t: 'check', label: 'Price labels', key: 'priceLabels' },
  { t: 'check', label: 'Always show stats', key: 'alwaysStats' },
];

const RANGE_STYLE: DrawingStyle = {
  color: BLUE, width: 2, lineStyle: 0, textColor: '#FFFFFF', fontSize: 12, labelBg: '#222222', fillOn: true, fill: 'rgba(41, 98, 255, 0.15)',
};
const RANGE_SCHEMA: StyleRow[] = [
  { t: 'line', label: 'Line', color: 'color', width: 'width' },
  BG_ROW,
  { t: 'color', label: 'Text', color: 'textColor' },
  { t: 'number', label: 'Font size', key: 'fontSize', min: 8, max: 40, step: 1 },
  { t: 'color', label: 'Label background', color: 'labelBg' },
];

const AXIS_LINE_SCHEMA = (price: boolean, time: boolean): StyleRow[] => [
  LINE_ROW,
  ...(price ? [{ t: 'check', label: 'Price label', key: 'showPrice' } as StyleRow] : []),
  ...(time ? [{ t: 'check', label: 'Time label', key: 'showTime' } as StyleRow] : []),
];

const TEXT_STYLE: DrawingStyle = {
  textColor: BLUE, fontSize: 14, bold: false, italic: false, bgOn: false, bg: 'rgba(41, 98, 255, 0.25)', borderOn: false, border: '#707070',
};

/** Flat top/bottom and Disjoint channel share TradingView's GeneralTrendFiguresDefinitionsViewModel: line, prices, background. */
const TREND_FIGURE_SCHEMA: StyleRow[] = [
  LINE_ROW,
  { t: 'check', label: 'Extend left line', key: 'extendLeft' },
  { t: 'check', label: 'Extend right line', key: 'extendRight' },
  { t: 'select', label: 'Left end', key: 'leftEnd', options: ENDS },
  { t: 'select', label: 'Right end', key: 'rightEnd', options: ENDS },
  { t: 'color', label: 'Prices', color: 'priceColor', toggle: 'priceLabels' },
  BG_ROW,
];
const trendFigure = (color: string, rgb: string): DrawingStyle => ({
  color, width: 2, lineStyle: 0, fillOn: true, fill: `rgba(${rgb}, 0.2)`, extendLeft: false, extendRight: false, leftEnd: 0, rightEnd: 0,
  priceLabels: false, priceColor: color, priceSize: 12, textColor: color, fontSize: 14, bold: false, italic: false, textV: 0, textH: 0,
});

/** LineToolPitchfork (module 444042): the median, nine levels, the background's transparency, the style. */
const PITCHFORK_LEVELS: FibLevel[] = (
  [
    [0.25, '#FFB74D', false], [0.382, '#81C784', false], [0.5, '#089981', true], [0.618, '#089981', false], [0.75, '#00BCD4', false],
    [1, '#2962FF', true], [1.5, '#9C27B0', false], [1.75, '#E91E63', false], [2, '#F77C80', false],
  ] as Array<[number, string, boolean]>
).map(([value, color, on]) => ({ value, color, on, width: 2, style: 0 }));
const pitchfork = (forkStyle: number): DrawingStyle => ({
  medianColor: '#F23645', medianWidth: 2, medianStyle: 0, levels: PITCHFORK_LEVELS, fillOn: true, transparency: 80, extendLines: false, forkStyle,
});
const PITCHFORK_SCHEMA: StyleRow[] = [
  { t: 'check', label: 'Extend lines', key: 'extendLines' },
  { t: 'line', label: 'Median', color: 'medianColor', width: 'medianWidth', style: 'medianStyle' },
  { t: 'levels', lines: true },
  { t: 'onecolor', label: 'Use one color' },
  { t: 'opacity', label: 'Background', key: 'transparency', toggle: 'fillOn' },
  {
    // In the order of TradingView's options: Original, Schiff, Modified Schiff, Inside (its LineToolPitchforkStyle values).
    t: 'select', label: 'Style', key: 'forkStyle',
    options: [
      { value: 0, label: 'Original' },
      { value: 3, label: 'Schiff' },
      { value: 1, label: 'Modified Schiff' },
      { value: 2, label: 'Inside' },
    ],
  },
];
const forkTool = (id: string, label: string, forkStyle: number): ToolDef => ({
  id, label, points: 3, style: pitchfork(forkStyle), schema: PITCHFORK_SCHEMA, colorKeys: ['medianColor'], widthKeys: ['medianWidth'],
});

/** Levels as `[coefficient, colour, shown]` rows; `lines` gives each its own width and style. */
const lv = (rows: Array<[number, string, boolean?]>, lines = false): FibLevel[] =>
  rows.map(([value, color, on = true]) => ({ value, color, on, ...(lines ? { width: 2, style: 0 } : {}) }));
const GRAY = '#808080';
const OPACITY_ROW: StyleRow = { t: 'opacity', label: 'Background', key: 'transparency', toggle: 'fillOn' };
const ONE_COLOR_ROW: StyleRow = { t: 'onecolor', label: 'Use one color' };
const TREND_LINE_ROW: StyleRow = { t: 'line', label: 'Trend line', color: 'trendColor', width: 'trendWidth', style: 'trendStyle', toggle: 'trendOn' };
const LABEL_H = [
  { value: 0, label: 'Left' },
  { value: 1, label: 'Center' },
  { value: 2, label: 'Right' },
];
const LABEL_V = [
  { value: 0, label: 'Top' },
  { value: 1, label: 'Middle' },
  { value: 2, label: 'Bottom' },
];
/** The eleven levels of Fib circles and Fib speed resistance arcs. */
const CIRCLE_LEVELS: Array<[number, string, boolean?]> = [
  [0.236, '#F23645'], [0.382, '#FF9800'], [0.5, '#089981'], [0.618, '#4CAF50'], [0.786, '#00BCD4'], [1, GRAY], [1.618, BLUE], [2.618, '#E91E63'],
  [3.618, BLUE], [4.236, '#E91E63'], [4.618, '#F23645'],
];
/** The seven price and time levels of the Fib speed resistance fan and the Gann box. */
const BOX_LEVELS: Array<[number, string, boolean?]> = [[0, GRAY], [0.25, '#FF9800'], [0.382, '#00BCD4'], [0.5, '#4CAF50'], [0.618, '#089981'], [0.75, BLUE], [1, GRAY]];
const BOX_LABEL_ROWS = (which: 'price' | 'time'): StyleRow[] =>
  which === 'price'
    ? [{ t: 'section', label: 'Price levels' }, { t: 'levels' }, { t: 'check', label: 'Left labels', key: 'showLeft' }, { t: 'check', label: 'Right labels', key: 'showRight' }]
    : [{ t: 'section', label: 'Time levels' }, { t: 'levels', key: 'levels2' }, { t: 'check', label: 'Top labels', key: 'showTop' }, { t: 'check', label: 'Bottom labels', key: 'showBottom' }];
const BOX_LABELS: DrawingStyle = { showLeft: true, showRight: true, showTop: true, showBottom: true };
/** The Gann squares (module 880916): six levels, eleven fan lines `x`x`y`, eleven arcs `x`x`y`. */
const GANN_SQUARE: DrawingStyle = {
  levels: lv([[0, GRAY], [1, '#FF9800'], [2, '#00BCD4'], [3, '#4CAF50'], [4, '#089981'], [5, GRAY]], true),
  levels2: lv(
    [[0, '#B39DDB', false], [1, '#F23645', false], [2, GRAY, false], [3, '#FF9800', false], [4, '#00BCD4'], [5, '#4CAF50'], [6, '#089981'], [7, '#089981', false],
      [8, BLUE, false], [9, '#9575CD', false], [10, '#B39DDB', false]],
    true
  ),
  levels3: lv(
    [[0, '#FF9800'], [1, '#FF9800'], [2, '#FF9800'], [3, '#00BCD4'], [4, '#00BCD4'], [5, '#4CAF50'], [6, '#4CAF50'], [7, '#089981'], [8, '#089981'], [9, BLUE], [10, BLUE]],
    true
  ),
  fillOn: true, transparency: 80, reverse: false,
};
const GANN_SQUARE_SCHEMA: StyleRow[] = [
  { t: 'section', label: 'Levels' },
  { t: 'levels', lines: true, labels: ['0', '1', '2', '3', '4', '5'] },
  { t: 'section', label: 'Fans' },
  { t: 'levels', key: 'levels2', lines: true, labels: ['8x1', '5x1', '4x1', '3x1', '2x1', '1x1', '1x2', '1x3', '1x4', '1x5', '1x8'] },
  { t: 'section', label: 'Arcs' },
  { t: 'levels', key: 'levels3', lines: true, labels: ['1x0', '1x1', '1.5x0', '2x0', '2x1', '3x0', '3x1', '4x0', '4x1', '5x0', '5x1'] },
  ONE_COLOR_ROW,
  OPACITY_ROW,
  { t: 'check', label: 'Reverse', key: 'reverse' },
];

/** TradingView's fifteen Elliott degrees, Supermillennium (0) to Minuscule (14). */
export const ELLIOTT_DEGREES = [
  'Supermillennium', 'Millennium', 'Submillennium', 'Grand supercycle', 'Supercycle', 'Cycle', 'Primary', 'Intermediate', 'Minor', 'Minute', 'Minuette', 'Subminuette', 'Micro',
  'Submicro', 'Minuscule',
];
/** Curve and Double curve (GeneralBezierDefinitionsViewModel): the line with its ends, the extensions, the background. */
const BEZIER_STYLE: DrawingStyle = { width: 2, lineStyle: 0, leftEnd: 0, rightEnd: 0, extendLeft: false, extendRight: false, fillOn: false };
const BEZIER_SCHEMA: StyleRow[] = [
  LINE_ROW,
  { t: 'select', label: 'Left end', key: 'leftEnd', options: ENDS },
  { t: 'select', label: 'Right end', key: 'rightEnd', options: ENDS },
  { t: 'check', label: 'Extend left line', key: 'extendLeft' },
  { t: 'check', label: 'Extend right line', key: 'extendRight' },
  BG_ROW,
];
/** A pattern: its line, the tags' text and, for the ones TradingView fills, the background at 85% transparency. */
const patternTool = (id: string, label: string, points: number, color: string, fill?: string): ToolDef => ({
  id, label, points,
  style: { color, width: 2, textColor: '#FFFFFF', fontSize: 12, bold: false, italic: false, ...(fill ? { fillOn: true, fill } : {}) },
  schema: [{ t: 'font', label: 'Label', color: 'textColor', size: 'fontSize' }, { t: 'line', label: 'Border', color: 'color', width: 'width' }, ...(fill ? [BG_ROW] : [])],
});
const elliottTool = (id: string, label: string, points: number, color: string): ToolDef => ({
  id, label, points,
  style: { color, width: 2, showWave: true, degree: 7 },
  schema: [
    { t: 'color', label: 'Color', color: 'color' },
    { t: 'width', label: 'Wave', key: 'width', toggle: 'showWave' },
    { t: 'select', label: 'Degree', key: 'degree', options: ELLIOTT_DEGREES.map((name, value) => ({ value, label: name })) },
  ],
});

/** The tools built from TradingView's decoded line tools, by flyout group (their geometry is in ./tools). */
const MORE_TOOLS: ToolDef[] = [
  // Channels
  { id: 'flatTopBottom', label: 'Flat top/bottom', points: 3, style: trendFigure('#FF9800', '255, 152, 0'), schema: TREND_FIGURE_SCHEMA, text: '', textAlign: 'channel', noCoords: true },
  { id: 'disjointChannel', label: 'Disjoint channel', points: 3, style: trendFigure('#089981', '8, 153, 129'), schema: TREND_FIGURE_SCHEMA, text: '', textAlign: 'channel', noCoords: true },
  // Pitchforks
  forkTool('pitchfork', 'Pitchfork', 0),
  forkTool('schiffPitchfork', 'Schiff pitchfork', 3),
  forkTool('modifiedSchiff', 'Modified Schiff pitchfork', 1),
  forkTool('insidePitchfork', 'Inside pitchfork', 2),
  // Fibonacci
  {
    id: 'fibChannel', label: 'Fib channel', points: 3,
    style: {
      levels: FIB_LEVELS, width: 2, lineStyle: 0, extendLeft: false, extendRight: false, levelPrices: true, levelLabels: true, coeffsAsPercents: false, labelH: 0,
      fillOn: true, transparency: 80, fontSize: 12,
    },
    schema: [
      { t: 'number', label: 'Levels line width', key: 'width', min: 1, max: 4, step: 1 },
      { t: 'check', label: 'Extend left', key: 'extendLeft' },
      { t: 'check', label: 'Extend right', key: 'extendRight' },
      { t: 'levels' },
      ONE_COLOR_ROW,
      OPACITY_ROW,
      { t: 'check', label: 'Levels', key: 'levelLabels' },
      { t: 'check', label: 'Prices', key: 'levelPrices' },
      { t: 'check', label: 'Percents', key: 'coeffsAsPercents' },
      { t: 'select', label: 'Labels', key: 'labelH', options: [LABEL_H[0], LABEL_H[2]] },
    ],
    colorKeys: [], widthKeys: ['width'],
  },
  {
    id: 'fibTimeZone', label: 'Fib time zone', points: 2,
    style: {
      levels: lv([[0, GRAY], [1, BLUE], [2, BLUE], [3, BLUE], [5, BLUE], [8, BLUE], [13, BLUE], [21, BLUE], [34, BLUE], [55, BLUE], [89, BLUE]], true),
      trendColor: GRAY, trendWidth: 1, trendStyle: 2, fillOn: false, transparency: 80, levelLabels: true, labelH: 2, labelV: 2,
    },
    schema: [
      { t: 'line', label: 'Trend line', color: 'trendColor', width: 'trendWidth', style: 'trendStyle' },
      { t: 'levels', lines: true },
      ONE_COLOR_ROW,
      OPACITY_ROW,
      { t: 'check', label: 'Labels', key: 'levelLabels' },
      { t: 'select', label: 'Labels position', key: 'labelH', options: LABEL_H },
      { t: 'select', label: 'Labels height', key: 'labelV', options: LABEL_V },
    ],
    colorKeys: ['trendColor'], widthKeys: ['trendWidth'],
  },
  {
    id: 'fibFan', label: 'Fib speed resistance fan', points: 2,
    style: {
      levels: lv(BOX_LEVELS), levels2: lv(BOX_LEVELS), width: 2, lineStyle: 0, ...BOX_LABELS, gridOn: true, gridColor: 'rgba(21, 56, 153, 0.8)', gridWidth: 1, gridStyle: 0,
      fillOn: true, transparency: 80, reverse: false,
    },
    schema: [
      ...BOX_LABEL_ROWS('price'),
      ...BOX_LABEL_ROWS('time'),
      ONE_COLOR_ROW,
      OPACITY_ROW,
      { t: 'line', label: 'Grid', color: 'gridColor', width: 'gridWidth', style: 'gridStyle', toggle: 'gridOn' },
      { t: 'check', label: 'Reverse', key: 'reverse' },
    ],
    colorKeys: [], widthKeys: ['width'],
  },
  {
    id: 'fibTime', label: 'Trend-based fib time', points: 3,
    style: {
      levels: lv(
        [[0, GRAY], [0.382, '#F23645'], [0.5, '#81C784', false], [0.618, '#4CAF50'], [1, '#089981'], [1.382, '#00BCD4'], [1.618, GRAY], [2, BLUE], [2.382, '#E91E63'],
          [2.618, '#9C27B0'], [3, '#673AB7']],
        true
      ),
      trendOn: true, trendColor: GRAY, trendWidth: 2, trendStyle: 2, fillOn: true, transparency: 80, levelLabels: true, labelH: 2, labelV: 2,
    },
    schema: [
      TREND_LINE_ROW,
      { t: 'levels', lines: true },
      ONE_COLOR_ROW,
      OPACITY_ROW,
      { t: 'check', label: 'Labels', key: 'levelLabels' },
      { t: 'select', label: 'Labels position', key: 'labelH', options: LABEL_H },
      { t: 'select', label: 'Labels height', key: 'labelV', options: LABEL_V },
    ],
    colorKeys: ['trendColor'], widthKeys: ['trendWidth'],
  },
  {
    id: 'fibCircles', label: 'Fib circles', points: 2,
    style: { levels: lv(CIRCLE_LEVELS, true), trendOn: true, trendColor: GRAY, trendWidth: 2, trendStyle: 2, fillOn: true, transparency: 80, levelLabels: true, coeffsAsPercents: false },
    schema: [TREND_LINE_ROW, { t: 'levels', lines: true }, ONE_COLOR_ROW, OPACITY_ROW, { t: 'check', label: 'Levels', key: 'levelLabels' }, { t: 'check', label: 'Percents', key: 'coeffsAsPercents' }],
    colorKeys: ['trendColor'], widthKeys: ['trendWidth'],
  },
  {
    id: 'fibSpiral', label: 'Fib spiral', points: 2,
    style: { color: '#00BCD4', width: 2, lineStyle: 0, counterclockwise: false },
    schema: [LINE_ROW, { t: 'check', label: 'Counterclockwise', key: 'counterclockwise' }],
  },
  {
    id: 'fibArcs', label: 'Fib speed resistance arcs', points: 2,
    style: { levels: lv(CIRCLE_LEVELS, true), trendOn: true, trendColor: GRAY, trendWidth: 2, trendStyle: 2, fillOn: true, transparency: 80, levelLabels: true, fullCircles: false },
    schema: [TREND_LINE_ROW, { t: 'levels', lines: true }, ONE_COLOR_ROW, OPACITY_ROW, { t: 'check', label: 'Levels', key: 'levelLabels' }, { t: 'check', label: 'Full circles', key: 'fullCircles' }],
    colorKeys: ['trendColor'], widthKeys: ['trendWidth'],
  },
  {
    id: 'fibWedge', label: 'Fib wedge', points: 3,
    style: {
      levels: lv(
        [[0.236, '#F23645'], [0.382, '#FF9800'], [0.5, '#4CAF50'], [0.618, '#089981'], [0.786, '#00BCD4'], [1, GRAY], [1.618, BLUE, false], [2.618, '#F23645', false],
          [3.618, '#673AB7', false], [4.236, '#E91E63', false], [4.618, '#E91E63', false]],
        true
      ),
      trendOn: true, trendColor: GRAY, trendWidth: 2, trendStyle: 0, fillOn: true, transparency: 80, levelLabels: true,
    },
    schema: [TREND_LINE_ROW, { t: 'levels', lines: true }, ONE_COLOR_ROW, OPACITY_ROW, { t: 'check', label: 'Levels', key: 'levelLabels' }],
    colorKeys: ['trendColor'], widthKeys: ['trendWidth'],
  },
  {
    // LineToolPitchfan: the pitchfork's median and levels as rays from the first point (its own level colours).
    id: 'pitchfan', label: 'Pitchfan', points: 3,
    style: {
      medianColor: '#F23645', medianWidth: 2, medianStyle: 0, fillOn: true, transparency: 80,
      levels: lv(
        [[0.25, '#FFB74D', false], [0.382, '#81C784', false], [0.5, '#00BCD4'], [0.618, '#089981', false], [0.75, '#00BCD4', false], [1, BLUE], [1.5, '#9C27B0', false],
          [1.75, '#E91E63', false], [2, '#F77C80', false]],
        true
      ),
    },
    schema: [{ t: 'line', label: 'Median', color: 'medianColor', width: 'medianWidth', style: 'medianStyle' }, { t: 'levels', lines: true }, ONE_COLOR_ROW, OPACITY_ROW],
    colorKeys: ['medianColor'], widthKeys: ['medianWidth'],
  },
  // Gann
  {
    id: 'gannBox', label: 'Gann box', points: 2,
    style: {
      levels: lv(BOX_LEVELS), levels2: lv(BOX_LEVELS), width: 2, lineStyle: 0, ...BOX_LABELS, fillOn: true, transparency: 80, fillOn2: true, transparency2: 80, reverse: false,
      fansOn: false, fansColor: '#9C9C9C',
    },
    schema: [
      ...BOX_LABEL_ROWS('price'),
      ...BOX_LABEL_ROWS('time'),
      ONE_COLOR_ROW,
      { t: 'opacity', label: 'Price background', key: 'transparency', toggle: 'fillOn' },
      { t: 'opacity', label: 'Time background', key: 'transparency2', toggle: 'fillOn2' },
      { t: 'check', label: 'Reverse', key: 'reverse' },
      { t: 'color', label: 'Angles', color: 'fansColor', toggle: 'fansOn' },
    ],
    colorKeys: [], widthKeys: ['width'],
  },
  { id: 'gannSquareFixed', label: 'Gann square fixed', points: 2, style: GANN_SQUARE, schema: GANN_SQUARE_SCHEMA, colorKeys: [], widthKeys: [] },
  {
    id: 'gannSquare', label: 'Gann square', points: 2,
    style: { ...GANN_SQUARE, levelLabels: true, textColor: BLUE, fontSize: 12, bold: false, italic: false },
    schema: [...GANN_SQUARE_SCHEMA, { t: 'check', label: 'Ranges and ratio', key: 'levelLabels' }],
    colorKeys: [], widthKeys: [],
  },
  {
    id: 'gannFan', label: 'Gann fan', points: 2,
    style: {
      levels: lv([[0.125, '#FF9800'], [0.25, '#089981'], [1 / 3, '#4CAF50'], [0.5, '#089981'], [1, '#00BCD4'], [2, BLUE], [3, '#9C27B0'], [4, '#E91E63'], [8, '#F23645']], true),
      fillOn: true, transparency: 80, levelLabels: true,
    },
    schema: [{ t: 'levels', lines: true, labels: ['1/8', '1/4', '1/3', '1/2', '1/1', '2/1', '3/1', '4/1', '8/1'] }, ONE_COLOR_ROW, OPACITY_ROW, { t: 'check', label: 'Labels', key: 'levelLabels' }],
    colorKeys: [], widthKeys: [],
  },
  // Patterns
  patternTool('xabcd', 'XABCD pattern', 5, BLUE, 'rgba(41, 98, 255, 0.15)'),
  patternTool('cypher', 'Cypher pattern', 5, BLUE, 'rgba(41, 98, 255, 0.15)'),
  patternTool('headShoulders', 'Head and shoulders', 7, '#089981', 'rgba(8, 153, 129, 0.15)'),
  patternTool('abcd', 'ABCD pattern', 4, '#089981'),
  patternTool('trianglePattern', 'Triangle pattern', 4, '#673AB7', 'rgba(103, 58, 183, 0.15)'),
  patternTool('threeDrives', 'Three drives pattern', 7, '#673AB7'),
  elliottTool('elliottImpulse', 'Elliott impulse wave (1·2·3·4·5)', 6, '#3D85C6'),
  elliottTool('elliottCorrection', 'Elliott correction wave (A·B·C)', 4, '#3D85C6'),
  elliottTool('elliottTriangle', 'Elliott triangle wave (A·B·C·D·E)', 6, '#FF9800'),
  elliottTool('elliottDouble', 'Elliott double combo wave (W·X·Y)', 4, '#6AA84F'),
  elliottTool('elliottTriple', 'Elliott triple combo wave (W·X·Y·X·Z)', 6, '#6AA84F'),
  // Sector (LineToolProjection): the border, and the two colours its background runs between.
  {
    id: 'projection', label: 'Sector', points: 3,
    style: { color: '#9C9C9C', width: 2, fillOn: true, fill: 'rgba(41, 98, 255, 0.2)', fill2: 'rgba(156, 39, 176, 0.2)' },
    schema: [{ t: 'color', label: 'Background', color: 'fill', color2: 'fill2' }, { t: 'line', label: 'Border', color: 'color', width: 'width' }],
  },
  {
    // LineToolPrediction: the curve, and the colours of its two labels and of the SUCCESS / FAILURE tag.
    id: 'forecast', label: 'Position forecast', points: 2, noClone: true,
    style: {
      color: BLUE, width: 2, transparency: 10, sourceTextColor: '#FFFFFF', sourceBackColor: BLUE, sourceStrokeColor: BLUE, targetTextColor: '#FFFFFF', targetBackColor: BLUE,
      targetStrokeColor: BLUE, successTextColor: '#FFFFFF', successBackground: '#4CAF50', failureTextColor: '#FFFFFF', failureBackground: '#F23645',
    },
    schema: [
      { t: 'line', label: 'Line', color: 'color', width: 'width' },
      { t: 'color', label: 'Source text', color: 'sourceTextColor' },
      { t: 'color', label: 'Source background', color: 'sourceBackColor', alpha: 'transparency' },
      { t: 'color', label: 'Source border', color: 'sourceStrokeColor' },
      { t: 'color', label: 'Target text', color: 'targetTextColor' },
      { t: 'color', label: 'Target background', color: 'targetBackColor' },
      { t: 'color', label: 'Target border', color: 'targetStrokeColor' },
      { t: 'color', label: 'Success text', color: 'successTextColor' },
      { t: 'color', label: 'Success background', color: 'successBackground' },
      { t: 'color', label: 'Failure text', color: 'failureTextColor' },
      { t: 'color', label: 'Failure background', color: 'failureBackground' },
    ],
  },
  {
    // LineToolBarsPattern: the bars between its two clicks, copied (they are kept in `data.pattern`).
    id: 'barsPattern', label: 'Bars pattern', points: 2, noCoords: true,
    style: { barColor: BLUE, mode: 0, mirrored: false, flipped: false },
    schema: [
      { t: 'color', label: 'Color', color: 'barColor' },
      {
        t: 'select', label: 'Mode', key: 'mode',
        options: [
          { value: 0, label: 'HL bars' }, { value: 2, label: 'OC bars' }, { value: 1, label: 'Line - close' }, { value: 3, label: 'Line - open' }, { value: 4, label: 'Line - high' },
          { value: 5, label: 'Line - low' }, { value: 6, label: 'Line - HL/2' },
        ],
      },
      { t: 'check', label: 'Mirrored', key: 'mirrored' },
      { t: 'check', label: 'Flipped', key: 'flipped' },
    ],
  },
  {
    // LineToolGhostFeed: random candles along its segments; their height in minticks starts at the chart's average bar.
    id: 'ghostFeed', label: 'Ghost feed', points: -1,
    style: {
      averageHL: 20, variance: 50, transparency: 50, upColor: '#ACE5DC', downColor: '#FAA1A4', drawBorder: true, borderUpColor: '#089981', borderDownColor: '#F23645',
      drawWick: true, wickColor: '#808080',
    },
    inputs: [
      { t: 'number', label: 'Avg HL in minticks', key: 'averageHL', min: 1, max: 50000, step: 1 },
      { t: 'number', label: 'Variance', key: 'variance', min: 1, max: 100, step: 1 },
    ],
    schema: [
      { t: 'color', label: 'Candles', color: 'upColor', color2: 'downColor' },
      { t: 'color', label: 'Borders', color: 'borderUpColor', color2: 'borderDownColor', toggle: 'drawBorder' },
      { t: 'color', label: 'Wick', color: 'wickColor', toggle: 'drawWick' },
      { t: 'opacity', label: 'Transparency', key: 'transparency' },
    ],
  },
  // Volume-based: the study line tools; inputs, colours and widths are their studies' metainfo.
  {
    // LineToolAnchoredVWAP (AnchoredVWAP@tv-basicstudies): from the bar of its one point on.
    id: 'anchoredVwap', label: 'Anchored VWAP', points: 1, noCoords: true, noClone: true,
    style: {
      bandsMode: 0, band1: true, mult1: 1, band2: false, mult2: 2, band3: false, mult3: 3, source: 5,
      vwapColor: '#1E88E5', vwapWidth: 1,
      lower1On: true, lower1Color: '#4CAF50', lower1Width: 1, upper1On: true, upper1Color: '#4CAF50', upper1Width: 1,
      bgOn: true, bg: 'rgba(76, 175, 80, 0.05)',
      lower2On: true, lower2Color: '#808000', lower2Width: 1, upper2On: true, upper2Color: '#808000', upper2Width: 1,
      lower3On: true, lower3Color: '#00897B', lower3Width: 1, upper3On: true, upper3Color: '#00897B', upper3Width: 1,
      priceLabel: true,
    },
    inputs: [
      { t: 'section', label: 'Bands Settings' },
      { t: 'select', label: 'Bands Calculation Mode', key: 'bandsMode', options: [{ value: 0, label: 'Standard Deviation' }, { value: 1, label: 'Percentage' }] },
      { t: 'number', label: 'Bands Multiplier #1', key: 'mult1', min: 0, step: 0.5, toggle: 'band1' },
      { t: 'number', label: 'Bands Multiplier #2', key: 'mult2', min: 0, step: 0.5, toggle: 'band2' },
      { t: 'number', label: 'Bands Multiplier #3', key: 'mult3', min: 0, step: 0.5, toggle: 'band3' },
      { t: 'select', label: 'Source', key: 'source', options: ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'].map((label, value) => ({ value, label })) },
    ],
    schema: [
      { t: 'line', label: 'VWAP', color: 'vwapColor', width: 'vwapWidth' },
      { t: 'line', label: 'Lower band #1', color: 'lower1Color', width: 'lower1Width', toggle: 'lower1On' },
      { t: 'line', label: 'Upper band #1', color: 'upper1Color', width: 'upper1Width', toggle: 'upper1On' },
      { t: 'color', label: 'Background #1', color: 'bg', toggle: 'bgOn' },
      { t: 'line', label: 'Lower band #2', color: 'lower2Color', width: 'lower2Width', toggle: 'lower2On' },
      { t: 'line', label: 'Upper band #2', color: 'upper2Color', width: 'upper2Width', toggle: 'upper2On' },
      { t: 'line', label: 'Lower band #3', color: 'lower3Color', width: 'lower3Width', toggle: 'lower3On' },
      { t: 'line', label: 'Upper band #3', color: 'upper3Color', width: 'upper3Width', toggle: 'upper3On' },
      { t: 'check', label: 'Price label', key: 'priceLabel' },
    ],
  },
  {
    // LineToolAnchoredVolumeProfile (VbPAnchored@tv-basicstudies): the profile of the bars from its one point on.
    id: 'anchoredVolumeProfile', label: 'Anchored volume profile', points: 1, coords: 'time', noClone: true,
    style: {
      rowsLayout: 0, rows: 24, volume: 0, vaVolume: 70,
      profileOn: true, showValues: false, valuesColor: '#424242', percentWidth: 30, direction: 1,
      upColor: 'rgba(41, 98, 255, 0.25)', downColor: 'rgba(251, 192, 45, 0.25)', vaUpColor: 'rgba(41, 98, 255, 0.7)', vaDownColor: 'rgba(251, 192, 45, 0.7)',
      vahOn: false, vahColor: BLUE, vahWidth: 2, vahStyle: 0, valOn: false, valColor: BLUE, valWidth: 2, valStyle: 0,
      pocOn: true, pocColor: '#F44336', pocWidth: 2, pocStyle: 0,
      devPocOn: false, devPocColor: '#F44336', devPocWidth: 1, devPocStyle: 0, devVaOn: false, devVaColor: BLUE, devVaWidth: 1, devVaStyle: 0,
      boxColor: 'rgba(55, 166, 239, 0.06)', labelsOnScale: true,
    },
    inputs: [
      { t: 'select', label: 'Rows Layout', key: 'rowsLayout', options: [{ value: 0, label: 'Number Of Rows' }, { value: 1, label: 'Ticks Per Row' }] },
      { t: 'number', label: 'Row Size', key: 'rows', min: 1, max: 1000000, step: 1 },
      { t: 'select', label: 'Volume', key: 'volume', options: [{ value: 0, label: 'Up/Down' }, { value: 1, label: 'Total' }, { value: 2, label: 'Delta' }] },
      { t: 'number', label: 'Value Area Volume', key: 'vaVolume', min: 0, max: 100, step: 1 },
    ],
    schema: [
      { t: 'check', label: 'Volume profile', key: 'profileOn' },
      { t: 'color', label: 'Values', color: 'valuesColor', toggle: 'showValues' },
      { t: 'number', label: 'Width (% of the box)', key: 'percentWidth', min: 0, max: 100, step: 1 },
      { t: 'select', label: 'Placement', key: 'direction', options: [{ value: 1, label: 'Right' }, { value: 0, label: 'Left' }] },
      { t: 'color', label: 'Up Volume', color: 'upColor' },
      { t: 'color', label: 'Down Volume', color: 'downColor' },
      { t: 'color', label: 'Value Area Up', color: 'vaUpColor' },
      { t: 'color', label: 'Value Area Down', color: 'vaDownColor' },
      { t: 'line', label: 'VAH', color: 'vahColor', width: 'vahWidth', style: 'vahStyle', toggle: 'vahOn' },
      { t: 'line', label: 'VAL', color: 'valColor', width: 'valWidth', style: 'valStyle', toggle: 'valOn' },
      { t: 'line', label: 'POC', color: 'pocColor', width: 'pocWidth', style: 'pocStyle', toggle: 'pocOn' },
      { t: 'line', label: 'Developing POC', color: 'devPocColor', width: 'devPocWidth', style: 'devPocStyle', toggle: 'devPocOn' },
      { t: 'line', label: 'Developing VA', color: 'devVaColor', width: 'devVaWidth', style: 'devVaStyle', toggle: 'devVaOn' },
      { t: 'color', label: 'Histogram Box', color: 'boxColor' },
      { t: 'check', label: 'Labels on price scale', key: 'labelsOnScale' },
    ],
  },
  // Cycles
  { id: 'cyclicLines', label: 'Cyclic lines', points: 2, style: { color: '#80CCDB', width: 2, lineStyle: 0 }, schema: [LINE_ROW] },
  { id: 'timeCycles', label: 'Time cycles', points: 2, style: { color: '#159980', width: 2, lineStyle: 0, fillOn: true, fill: 'rgba(106, 168, 79, 0.5)' }, schema: [LINE_ROW, BG_ROW] },
  { id: 'sineLine', label: 'Sine line', points: 2, style: { color: '#159980', width: 2, lineStyle: 0 }, schema: [LINE_ROW] },
  // Shapes
  { id: 'rotatedRectangle', label: 'Rotated rectangle', points: 3, style: { color: '#4CAF50', width: 2, fillOn: true, fill: 'rgba(76, 175, 80, 0.2)' }, schema: [{ t: 'line', label: 'Border', color: 'color', width: 'width' }, BG_ROW], noCoords: true },
  { id: 'arc', label: 'Arc', points: 3, style: { color: '#E91E63', width: 2, fillOn: true, fill: 'rgba(233, 30, 99, 0.2)' }, schema: [{ t: 'line', label: 'Border', color: 'color', width: 'width' }, BG_ROW] },
  { id: 'curve', label: 'Curve', points: 2, style: { ...BEZIER_STYLE, color: BLUE, fill: 'rgba(41, 98, 255, 0.2)' }, schema: BEZIER_SCHEMA },
  { id: 'doubleCurve', label: 'Double curve', points: 2, style: { ...BEZIER_STYLE, color: '#673AB7', fill: 'rgba(103, 58, 183, 0.2)' }, schema: BEZIER_SCHEMA },
];

const LIST: ToolDef[] = [
  // Lines
  { id: 'trendLine', label: 'Trendline', points: 2, style: trend(), schema: TREND_SCHEMA, text: '' },
  { id: 'ray', label: 'Ray', points: 2, style: trend({ extendRight: true }), schema: TREND_SCHEMA, text: '' },
  { id: 'infoLine', label: 'Info line', points: 2, style: trend({ stats: true, alwaysStats: true }), schema: TREND_SCHEMA, text: '' },
  { id: 'extendedLine', label: 'Extended line', points: 2, style: trend({ extendLeft: true, extendRight: true }), schema: TREND_SCHEMA, text: '' },
  { id: 'trendAngle', label: 'Trend angle', points: 2, style: trend(), schema: [LINE_ROW] },
  { id: 'hLine', label: 'Horizontal line', points: 1, coords: 'price', style: { color: BLUE, width: 2, lineStyle: 0, showPrice: true, textColor: BLUE, fontSize: 12 }, schema: AXIS_LINE_SCHEMA(true, false), text: '' },
  { id: 'hRay', label: 'Horizontal ray', points: 1, style: { color: BLUE, width: 2, lineStyle: 0, showPrice: true, textColor: BLUE, fontSize: 12 }, schema: AXIS_LINE_SCHEMA(true, false), text: '' },
  { id: 'vLine', label: 'Vertical line', points: 1, coords: 'time', style: { color: BLUE, width: 2, lineStyle: 0, showTime: true, textColor: BLUE, fontSize: 14 }, schema: AXIS_LINE_SCHEMA(false, true) },
  { id: 'crossLine', label: 'Crossline', points: 1, style: { color: BLUE, width: 2, lineStyle: 0, showPrice: true, showTime: true }, schema: AXIS_LINE_SCHEMA(true, true) },
  {
    id: 'parallelChannel', label: 'Parallel channel', points: 3,
    style: { color: BLUE, width: 2, lineStyle: 0, extendLeft: false, extendRight: false, fillOn: true, fill: 'rgba(41, 98, 255, 0.2)', midline: true, midColor: BLUE, midWidth: 1, midStyle: 2 },
    schema: [
      LINE_ROW,
      { t: 'line', label: 'Middle', color: 'midColor', width: 'midWidth', style: 'midStyle', toggle: 'midline' },
      BG_ROW,
      { t: 'check', label: 'Extend left line', key: 'extendLeft' },
      { t: 'check', label: 'Extend right line', key: 'extendRight' },
    ],
  },
  {
    // LineToolRegressionTrend (kit/drawings/regressiontrend.json): the study's inputs and its three lines.
    id: 'regressionTrend', label: 'Regression trend', points: 2, coords: 'time',
    style: {
      upperDev: 2, lowerDev: -2, useUpper: true, useLower: true, source: 3,
      baseOn: true, baseColor: '#F23645', baseWidth: 1, baseStyle: 2,
      upOn: true, upColor: '#2962FF', upWidth: 2, upStyle: 0,
      downOn: true, downColor: '#2962FF', downWidth: 2, downStyle: 0,
      extendLines: false, showPearsons: true, transparency: 70,
    },
    inputs: [
      { t: 'number', label: 'Upper Deviation', key: 'upperDev', min: -500, max: 500, step: 1 },
      { t: 'number', label: 'Lower Deviation', key: 'lowerDev', min: -500, max: 500, step: 1 },
      { t: 'check', label: 'Use Upper Deviation', key: 'useUpper' },
      { t: 'check', label: 'Use Lower Deviation', key: 'useLower' },
      { t: 'select', label: 'Source', key: 'source', options: SOURCES },
    ],
    schema: [
      { t: 'line', label: 'Base', color: 'baseColor', width: 'baseWidth', style: 'baseStyle', toggle: 'baseOn', alpha: 'transparency' },
      { t: 'line', label: 'Up', color: 'upColor', width: 'upWidth', style: 'upStyle', toggle: 'upOn', alpha: 'transparency' },
      { t: 'line', label: 'Down', color: 'downColor', width: 'downWidth', style: 'downStyle', toggle: 'downOn', alpha: 'transparency' },
      { t: 'check', label: 'Extend lines', key: 'extendLines' },
      { t: 'check', label: "Pearson's R", key: 'showPearsons' },
    ],
    widthKeys: ['upWidth', 'downWidth', 'baseWidth'],
  },
  // Fibonacci
  { id: 'fibRetracement', label: 'Fib retracement', points: 2, style: FIB_STYLE, schema: FIB_SCHEMA },
  { id: 'fibExtension', label: 'Trend-based fib extension', points: 3, style: FIB_STYLE, schema: FIB_SCHEMA },
  // Forecasting and measurement
  { id: 'longPosition', label: 'Long position', points: 1, style: POSITION_STYLE, schema: POSITION_SCHEMA, coordLabels: ['Entry', 'Target', 'Stop'] },
  { id: 'shortPosition', label: 'Short position', points: 1, style: POSITION_STYLE, schema: POSITION_SCHEMA, coordLabels: ['Entry', 'Target', 'Stop'] },
  { id: 'priceRange', label: 'Price range', points: 2, style: RANGE_STYLE, schema: RANGE_SCHEMA },
  { id: 'dateRange', label: 'Date range', points: 2, style: RANGE_STYLE, schema: RANGE_SCHEMA },
  { id: 'datePriceRange', label: 'Date and price range', points: 2, style: RANGE_STYLE, schema: RANGE_SCHEMA },
  { id: 'measure', label: 'Measure', points: 2, style: RANGE_STYLE, schema: [], transient: true },
  // Shapes
  { id: 'brush', label: 'Brush', points: 0, free: true, style: { color: '#00BCD4', width: 2, lineStyle: 0, fillOn: false, fill: 'rgba(0, 188, 212, 0.5)' }, schema: [LINE_ROW, BG_ROW] },
  { id: 'highlighter', label: 'Highlighter', points: 0, free: true, style: { color: 'rgba(242, 54, 69, 0.2)', width: 20 }, schema: [{ t: 'color', label: 'Line', color: 'color' }] },
  { id: 'arrowMarker', label: 'Arrow marker', points: 2, style: { color: '#1E53E5', textColor: '#1E53E5', fontSize: 16, bold: true, italic: false }, schema: [{ t: 'color', label: 'Color', color: 'color' }], text: '' },
  { id: 'arrow', label: 'Arrow', points: 2, style: trend({ rightEnd: 1 }), schema: TREND_SCHEMA, text: '' },
  { id: 'arrowUp', label: 'Arrow mark up', points: 1, style: { color: '#089981', textColor: '#089981', fontSize: 14 }, schema: [{ t: 'color', label: 'Color', color: 'color' }], text: '' },
  { id: 'arrowDown', label: 'Arrow mark down', points: 1, style: { color: '#F23645', textColor: '#F23645', fontSize: 14 }, schema: [{ t: 'color', label: 'Color', color: 'color' }], text: '' },
  { id: 'rectangle', label: 'Rectangle', points: 2, style: { ...shape('#9C27B0', '156, 39, 176'), extendLeft: false, extendRight: false }, schema: [...SHAPE_SCHEMA, { t: 'check', label: 'Extend left', key: 'extendLeft' }, { t: 'check', label: 'Extend right', key: 'extendRight' }], text: '' },
  { id: 'path', label: 'Path', points: -1, style: { color: BLUE, width: 2, lineStyle: 0, leftEnd: 0, rightEnd: 1 }, schema: [LINE_ROW, { t: 'select', label: 'Left end', key: 'leftEnd', options: ENDS }, { t: 'select', label: 'Right end', key: 'rightEnd', options: ENDS }] },
  { id: 'circle', label: 'Circle', points: 2, style: shape('#FF9800', '255, 152, 0'), schema: SHAPE_SCHEMA, text: '' },
  { id: 'ellipse', label: 'Ellipse', points: 2, free: false, style: shape('#F23645', '242, 54, 69'), schema: SHAPE_SCHEMA, text: '' },
  { id: 'polyline', label: 'Polyline', points: -1, style: shape('#00BCD4', '0, 188, 212'), schema: SHAPE_SCHEMA },
  { id: 'triangle', label: 'Triangle', points: 3, style: shape('#089981', '8, 153, 129'), schema: SHAPE_SCHEMA },
  // Text and notes
  { id: 'text', label: 'Text', points: 1, style: TEXT_STYLE, schema: TEXT_BOX_ROWS, text: 'Text' },
  {
    id: 'note', label: 'Note', points: 1,
    style: { color: BLUE, textColor: '#FFFFFF', fontSize: 14, bold: false, italic: false, bgOn: true, bg: 'rgba(41, 98, 255, 0.7)', borderOn: true, border: BLUE },
    schema: [{ t: 'color', label: 'Marker', color: 'color' }, ...TEXT_BOX_ROWS], text: 'Note',
  },
  {
    id: 'priceNote', label: 'Price note', points: 2,
    style: { color: BLUE, width: 2, lineStyle: 0, textColor: '#FFFFFF', fontSize: 12, bg: BLUE, bgOn: true },
    schema: [LINE_ROW, { t: 'color', label: 'Label background', color: 'bg' }, { t: 'color', label: 'Label text', color: 'textColor' }],
  },
  {
    id: 'callout', label: 'Callout', points: 2,
    style: { color: '#0097A7', width: 2, textColor: '#FFFFFF', fontSize: 14, bold: false, italic: false, bgOn: true, bg: 'rgba(0, 151, 167, 0.7)', borderOn: true, border: '#0097A7' },
    schema: TEXT_BOX_ROWS, text: 'Text',
  },
  {
    id: 'priceLabel', label: 'Price label', points: 1,
    style: { textColor: '#FFFFFF', fontSize: 14, bgOn: true, bg: BLUE, borderOn: true, border: BLUE },
    schema: [{ t: 'color', label: 'Text', color: 'textColor' }, { t: 'number', label: 'Font size', key: 'fontSize', min: 8, max: 40, step: 1 }, ...TEXT_BOX_ROWS],
  },
  {
    // LineToolNote, TradingView's "Pin": the pin over its point, its text in a balloon while it is hovered or selected.
    id: 'pin', label: 'Pin', points: 1, text: '',
    style: { markerColor: BLUE, textColor: '#DBDBDB', fontSize: 14, bold: false, italic: false, bgOn: true, bg: '#222222', borderOn: false, border: '#464646' },
    schema: [{ t: 'color', label: 'Label', color: 'markerColor' }],
    textRows: TEXT_BOX_ROWS, fillKeys: ['bg'],
  },
  {
    // LineToolTable: three rows of three cells at its point; its cells, widths and heights are kept in `data.table`.
    id: 'table', label: 'Table', points: 1, free: true,
    style: { bg: '#000000', border: '#555555', textColor: '#DBDBDB', fontSize: 14, horzAlign: 0 },
    schema: [
      { t: 'color', label: 'Background', color: 'bg' },
      { t: 'color', label: 'Border', color: 'border' },
      { t: 'font', label: 'Text', color: 'textColor', size: 'fontSize', plain: true },
      { t: 'select', label: 'Text alignment', key: 'horzAlign', options: [{ value: 0, label: 'Left' }, { value: 1, label: 'Center' }, { value: 2, label: 'Right' }] },
    ],
    fillKeys: ['bg'], colorKeys: ['border'],
  },
  {
    // LineToolComment: a balloon that stands on its point with its lower left corner.
    id: 'comment', label: 'Comment', points: 1, text: '', noBoldItalic: true,
    style: { textColor: '#FFFFFF', fontSize: 16, bg: BLUE, border: BLUE },
    schema: [],
    textRows: [{ t: 'color', label: 'Background', color: 'bg' }, { t: 'color', label: 'Border', color: 'border' }],
    fillKeys: ['bg'], colorKeys: ['border'],
  },
  {
    // LineToolSignpost: a label on a pole over (or under) a bar, `position` per cent of the room there; an emoji plate.
    id: 'signpost', label: 'Signpost', points: 1, text: '', noTextColor: true,
    style: { showImage: false, emoji: '🙂', plateColor: BLUE, fontSize: 12, bold: false, italic: false, position: 50 },
    schema: [{ t: 'emoji', label: 'Emoji pin', toggle: 'showImage', color: 'plateColor', key: 'emoji' }],
    coordLabels: ['#1 (vertical position %, bar)'], coordStyle: { key: 'position', min: -100, max: 100 },
    fillKeys: ['plateColor'],
  },
  {
    // LineToolFlagMark: a pennant on a pole of 20px that stands on its point.
    id: 'flagMark', label: 'Flag mark', points: 1,
    style: { flagColor: BLUE },
    schema: [{ t: 'color', label: 'Flag', color: 'flagColor' }],
    fillKeys: ['flagColor'],
  },
  // Content
  {
    // LineToolImage: a picture around its point, sized by its four corners in its own shape. `data.image` names it in
    // the box's store; `cssWidth` and `cssHeight` are its size on the chart. Made by a paste, a drop or its dialog.
    id: 'image', label: 'Image', points: 1, free: true, dialog: true, noCoords: true,
    style: { transparency: 0, cssWidth: 0, cssHeight: 0 },
    schema: [{ t: 'image', label: 'Image' }, { t: 'opacity', label: 'Transparency', key: 'transparency' }],
  },
  {
    // LineToolTweet, TradingView's "Post": an X post as a card over the bar of its time (`data.post`), `position` per
    // cent of the room there. No Style and no Coordinates tab, no clone.
    id: 'post', label: 'Post', points: 1, dialog: true, noCoords: true, noClone: true,
    style: { position: 50 },
    schema: [],
  },
  {
    // LineToolIdea: a TradingView idea as a card, the same way (`data.idea`).
    id: 'idea', label: 'Idea', points: 1, dialog: true, noCoords: true, noClone: true,
    style: { position: 50 },
    schema: [],
  },
  // Icons
  { id: 'emoji', label: 'Icon', points: 1, style: { fontSize: 32 }, schema: [{ t: 'number', label: 'Size', key: 'fontSize', min: 10, max: 120, step: 2 }] },
];

LIST.push(...MORE_TOOLS);

const BY_ID = new Map(LIST.map((t) => [t.id, t]));

export function toolDef(id: string | null | undefined): ToolDef | undefined {
  return id ? BY_ID.get(id) : undefined;
}

/** Names saved by the klinecharts versions and by phase B. */
export const LEGACY_TOOLS: Record<string, string> = {
  segment: 'trendLine',
  rayLine: 'ray',
  straightLine: 'extendedLine',
  horizontalStraightLine: 'hLine',
  horizontalRayLine: 'hRay',
  horizontalSegment: 'hRay',
  verticalStraightLine: 'vLine',
  verticalRayLine: 'vLine',
  priceLine: 'hLine',
  rect: 'rectangle',
  fibonacciLine: 'fibRetracement',
  priceChannelLine: 'parallelChannel',
  parallelStraightLine: 'parallelChannel',
};

// ---------------------------------------------------------------------------
// Left toolbar: TradingView's groups, sections and tool names
// ---------------------------------------------------------------------------

export interface ToolEntry {
  /** Tool id; entries TradingView has and OpenView cannot draw are marked `off` (they say so when picked). */
  id: string;
  /** TradingView's name, also the key of the tool's icon in ref/tv/auth/icons-auth.json. */
  label: string;
  hint?: string;
  off?: boolean;
}

interface ToolSection {
  title: string;
  tools: ToolEntry[];
}

export interface ToolGroup {
  id: string;
  /** Tooltip of the flyout arrow. */
  name: string;
  /** Flyout width in TradingView (flyout-items.json). */
  width: number;
  sections: ToolSection[];
}

const on = (id: string, label: string, hint?: string): ToolEntry => ({ id, label, hint });
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- every TradingView tool is built today; the next one OpenView cannot draw is entered with this (its flyout row is dimmed and says so, ui-check has the step)
const off = (id: string, label: string): ToolEntry => ({ id, label, off: true });

export const TOOL_GROUPS: ToolGroup[] = [
  {
    id: 'lines', name: 'Trend tools', width: 280,
    sections: [
      {
        title: 'Lines',
        tools: [
          on('trendLine', 'Trendline', 'Alt + T'), on('ray', 'Ray'), on('infoLine', 'Info line'), on('extendedLine', 'Extended line'), on('trendAngle', 'Trend angle'),
          on('hLine', 'Horizontal line', 'Alt + H'), on('hRay', 'Horizontal ray', 'Alt + J'), on('vLine', 'Vertical line', 'Alt + V'), on('crossLine', 'Crossline', 'Alt + C'),
        ],
      },
      { title: 'Channels', tools: [on('parallelChannel', 'Parallel channel'), on('regressionTrend', 'Regression trend'), on('flatTopBottom', 'Flat top/bottom'), on('disjointChannel', 'Disjoint channel')] },
      {
        title: 'Pitchforks',
        tools: [on('pitchfork', 'Pitchfork'), on('schiffPitchfork', 'Schiff pitchfork'), on('modifiedSchiff', 'Modified Schiff pitchfork'), on('insidePitchfork', 'Inside pitchfork')],
      },
    ],
  },
  {
    id: 'fib', name: 'Gann and Fibonacci tools', width: 287,
    sections: [
      {
        title: 'Fibonacci',
        tools: [
          on('fibRetracement', 'Fib retracement', 'Alt + F'), on('fibExtension', 'Trend-based fib extension'), on('fibChannel', 'Fib channel'), on('fibTimeZone', 'Fib time zone'),
          on('fibFan', 'Fib speed resistance fan'), on('fibTime', 'Trend-based fib time'), on('fibCircles', 'Fib circles'), on('fibSpiral', 'Fib spiral'),
          on('fibArcs', 'Fib speed resistance arcs'), on('fibWedge', 'Fib wedge'), on('pitchfan', 'Pitchfan'),
        ],
      },
      { title: 'Gann', tools: [on('gannBox', 'Gann box'), on('gannSquareFixed', 'Gann square fixed'), on('gannSquare', 'Gann square'), on('gannFan', 'Gann fan')] },
    ],
  },
  {
    id: 'patterns', name: 'Patterns', width: 353,
    sections: [
      {
        title: 'Chart patterns',
        tools: [
          on('xabcd', 'XABCD pattern'), on('cypher', 'Cypher pattern'), on('headShoulders', 'Head and shoulders'), on('abcd', 'ABCD pattern'),
          on('trianglePattern', 'Triangle pattern'), on('threeDrives', 'Three drives pattern'),
        ],
      },
      {
        title: 'Elliott waves',
        tools: [
          on('elliottImpulse', 'Elliott impulse wave (1·2·3·4·5)'), on('elliottCorrection', 'Elliott correction wave (A·B·C)'), on('elliottTriangle', 'Elliott triangle wave (A·B·C·D·E)'),
          on('elliottDouble', 'Elliott double combo wave (W·X·Y)'), on('elliottTriple', 'Elliott triple combo wave (W·X·Y·X·Z)'),
        ],
      },
      { title: 'Cycles', tools: [on('cyclicLines', 'Cyclic lines'), on('timeCycles', 'Time cycles'), on('sineLine', 'Sine line')] },
    ],
  },
  {
    id: 'prediction', name: 'Forecasting and measurement tools', width: 292,
    sections: [
      {
        title: 'Forecasting',
        tools: [
          on('longPosition', 'Long position'), on('shortPosition', 'Short position'), on('forecast', 'Position forecast'), on('barsPattern', 'Bars pattern'),
          on('ghostFeed', 'Ghost feed'), on('projection', 'Sector'),
        ],
      },
      {
        title: 'Volume-based',
        tools: [on('anchoredVwap', 'Anchored VWAP'), on('frvp', 'Fixed range volume profile'), on('anchoredVolumeProfile', 'Anchored volume profile')],
      },
      { title: 'Measurers', tools: [on('priceRange', 'Price range'), on('dateRange', 'Date range'), on('datePriceRange', 'Date and price range')] },
    ],
  },
  {
    id: 'shapes', name: 'Geometric shapes', width: 268,
    sections: [
      { title: 'Brushes', tools: [on('brush', 'Brush'), on('highlighter', 'Highlighter')] },
      { title: 'Arrows', tools: [on('arrowMarker', 'Arrow marker'), on('arrow', 'Arrow'), on('arrowUp', 'Arrow mark up'), on('arrowDown', 'Arrow mark down')] },
      {
        title: 'Shapes',
        tools: [
          on('rectangle', 'Rectangle', 'Alt + Shift + R'), on('rotatedRectangle', 'Rotated rectangle'), on('path', 'Path'), on('circle', 'Circle'), on('ellipse', 'Ellipse'),
          on('polyline', 'Polyline'), on('triangle', 'Triangle'), on('arc', 'Arc'), on('curve', 'Curve'), on('doubleCurve', 'Double curve'),
        ],
      },
    ],
  },
  {
    id: 'text', name: 'Annotation tools', width: 189,
    sections: [
      {
        title: 'Text and notes',
        tools: [
          on('text', 'Text'), on('note', 'Note'), on('priceNote', 'Price note'), on('pin', 'Pin'), on('table', 'Table'), on('callout', 'Callout'),
          on('comment', 'Comment'), on('priceLabel', 'Price label'), on('signpost', 'Signpost'), on('flagMark', 'Flag mark'),
        ],
      },
      { title: 'Content', tools: [on('image', 'Image'), on('post', 'Post'), on('idea', 'Idea')] },
    ],
  },
];

/** TradingView's name of every tool of the flyouts, by tool id. */
export const TOOL_NAMES: Record<string, string> = Object.fromEntries(
  TOOL_GROUPS.flatMap((g) => g.sections.flatMap((s) => s.tools.map((t) => [t.id, t.label] as const)))
);

/**
 * Alt (+ Shift) shortcuts of the tools, TradingView's `lineToolsSelectHotkeys`. `here` is its action "drawRightThere":
 * the line is drawn at the crosshair at once; the others pick the tool ("setTool").
 */
export const TOOL_HOTKEYS: Array<{ key: string; shift?: boolean; tool: string; here?: boolean }> = [
  { key: 't', tool: 'trendLine' },
  { key: 'h', tool: 'hLine', here: true },
  { key: 'j', tool: 'hRay', here: true },
  { key: 'v', tool: 'vLine', here: true },
  { key: 'c', tool: 'crossLine', here: true },
  { key: 'f', tool: 'fibRetracement' },
  { key: 'r', shift: true, tool: 'rectangle' },
];

export const EMOJI_SECTIONS: Array<{ title: string; items: string[] }> = [
  {
    title: 'Smiles & people',
    // TradingView's list in its order: the rows rendered in ref/tv/auth/dom/31-flyout-font-icons.html.
    items: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '☺️', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘',
      '😗', '😙', '😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🤩', '🥳', '😏', '😒', '😞', '😔',
      '😟', '😕', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵',
      '🥶', '😱', '😨', '😰', '😥', '😓', '🤗', '🤔', '🤭', '🤫', '🤥', '😶', '😐', '😑', '😬', '🙄', '😯', '😦',
      '😧', '😮', '😲', '🥱', '😴', '🤤', '😪', '😵', '🤐', '🥴', '🤢', '🤮', '🤧', '😷', '🤒', '🤕', '🤑', '🤠',
      '😈', '👿', '👹', '👺', '🤡', '💩', '👻', '💀', '☠️', '👽', '👾', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼',
      '😽', '🙀', '😿', '😾', '👋', '🤚', '🖐', '✋', '🖖', '👌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉',
      '👆', '🖕', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✍️', '💅',
      '🤳', '💪', '🦾', '🦵', '🦿', '🦶', '👂', '🦻', '👃',
    ],
  },
  {
    title: 'Animals & nature',
    items: ['🐂', '🐻', '🐳', '🦈', '🐸', '🐶', '🐱', '🦊', '🦁', '🐵', '🦅', '🦄', '🐝', '🌙', '☀️', '⭐', '⚡', '🔥', '🌊', '❄️', '🌈', '🍀', '🌹', '🌵'],
  },
  {
    title: 'Food & drink',
    items: ['🍎', '🍋', '🍉', '🍇', '🍓', '🍒', '🍕', '🍔', '🍟', '🌮', '🍿', '🍩', '🍪', '🎂', '☕', '🍺'],
  },
  {
    title: 'Activity',
    items: ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🎱', '🏓', '🥊', '⛳', '🎯', '🎮', '🎲', '🏆', '🥇', '🎉'],
  },
  {
    title: 'Travel & places',
    items: ['🚀', '✈️', '🚗', '🚕', '🚌', '🚲', '⛵', '🚢', '🏠', '🏦', '🏭', '🗽', '🗻', '🏝️', '🌋', '🌍'],
  },
  {
    title: 'Objects',
    items: ['💰', '💵', '💎', '💡', '🔔', '🔒', '🔑', '⏰', '⌛', '📈', '📉', '📊', '📌', '📍', '✏️', '🔨', '🧲', '🧨', '💣', '🎁', '📱', '💻', '🔍', '🏁'],
  },
  {
    title: 'Symbols',
    items: ['✅', '❌', '⚠️', '❓', '❗', '💯', '🔴', '🟢', '🔵', '🟡', '⬆️', '⬇️', '➡️', '⬅️', '↗️', '↘️', '🔺', '🔻', '➕', '➖', '♻️', '💤', '❤️', '💔'],
  },
];

/** The level lists a style can carry (price levels, time levels or fan lines, arcs). */
export const LEVEL_KEYS = ['levels', 'levels2', 'levels3'] as const;

/** One colour for every line of a tool: the named keys and every level (TradingView's "Use one color" and its toolbar pencil). */
export function oneColour(style: DrawingStyle, keys: string[], color: string): DrawingStyle {
  const patch: DrawingStyle = Object.fromEntries(keys.map((k) => [k, color]));
  for (const key of LEVEL_KEYS) {
    const levels = style[key];
    if (Array.isArray(levels)) patch[key] = (levels as FibLevel[]).map((l) => ({ ...l, color }));
  }
  return patch;
}

/** The same for the line width: the named keys and every level that carries its own. */
export function oneWidth(style: DrawingStyle, keys: string[], width: number): DrawingStyle {
  const patch: DrawingStyle = Object.fromEntries(keys.map((k) => [k, width]));
  for (const key of LEVEL_KEYS) {
    const levels = style[key];
    if (Array.isArray(levels) && (levels as FibLevel[]).some((l) => l.width !== undefined)) patch[key] = (levels as FibLevel[]).map((l) => (l.width !== undefined ? { ...l, width } : l));
  }
  return patch;
}

let seq = 0;
export function newDrawingId(): string {
  seq = (seq + 1) % 1e6;
  return `d${Date.now().toString(36)}${seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Deep copy (drawings are plain JSON). */
export function cloneDrawing<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const MAX_STROKE_POINTS = 600;
export { MAX_DRAWINGS } from '../../shared/sync';
