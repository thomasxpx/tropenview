/**
 * The arithmetic of TradingView's Table (pretty/line-tool-table): its cells' sizes, the corner drag that scales
 * them, and the rows and columns added and removed. Unit tested in tests/drawings/table.test.ts.
 */

export const CELL_PADDING = 8;
export const CELL_BORDER = 1;
export const CELL_ACTIVE_LINE = 2;
const CELL_DEFAULT_WIDTH = 120;
const CELL_DEFAULT_HEIGHT = 0;
const CELL_LINE_HEIGHT = 1.3;

export interface TableData {
  cells: string[][];
  /** Column widths in px. */
  widths: number[];
  /** Row heights in px; a row is never lower than its text needs (0 = as low as that). */
  heights: number[];
}

/** A new table: three rows of three empty cells, 120px wide. */
export function newTable(): TableData {
  return {
    cells: Array.from({ length: 3 }, () => ['', '', '']),
    widths: [CELL_DEFAULT_WIDTH, CELL_DEFAULT_WIDTH, CELL_DEFAULT_WIDTH],
    heights: [CELL_DEFAULT_HEIGHT, CELL_DEFAULT_HEIGHT, CELL_DEFAULT_HEIGHT],
  };
}

/** A table from what a drawing keeps (anything else gives a new one): rows of equal length, a size for each. */
export function tableOf(data: unknown): TableData {
  const raw = data as Partial<TableData> | null | undefined;
  if (!raw || !Array.isArray(raw.cells) || raw.cells.length === 0 || !Array.isArray(raw.cells[0]) || raw.cells[0].length === 0) return newTable();
  const cols = raw.cells[0].length;
  const cells = raw.cells.map((row) => Array.from({ length: cols }, (_, c) => (Array.isArray(row) && typeof row[c] === 'string' ? row[c] : '')));
  const size = (list: unknown, n: number, fallback: number): number[] =>
    Array.from({ length: n }, (_, i) => (Array.isArray(list) && typeof list[i] === 'number' && Number.isFinite(list[i]) && list[i] >= 0 ? list[i] : fallback));
  return { cells, widths: size(raw.widths, cols, CELL_DEFAULT_WIDTH), heights: size(raw.heights, cells.length, CELL_DEFAULT_HEIGHT) };
}

/** The lowest a row can be: one line of text, its padding and a border. */
export const minRowHeight = (fontSize: number): number => fontSize + 2 * CELL_PADDING + CELL_BORDER;
/** The narrowest a column can be: one character, its padding and borders. */
export const minColumnWidth = (symbolWidth: number): number => symbolWidth + 2 * CELL_PADDING + 2 * CELL_BORDER;
/** The width a cell's text wraps at. */
export const cellTextWidth = (columnWidth: number, symbolWidth: number): number => Math.max(columnWidth - 2 * CELL_PADDING - 2 * CELL_BORDER, symbolWidth);
/** The height a cell needs for `lines` lines of text. */
export const cellTextHeight = (lines: number, fontSize: number): number =>
  Math.max(1, lines) * fontSize + (Math.max(1, lines) - 1) * (fontSize * (CELL_LINE_HEIGHT - 1)) + 2 * CELL_PADDING + 2 * CELL_BORDER;

const sum = (list: number[]): number => list.reduce((a, b) => a + b, 0);

/**
 * Sizes scaled to a new total, none under its minimum (a corner of the table is dragged). When the table shrinks,
 * what is already at its minimum stays out of the scaling.
 */
export function scaleSizes(sizes: number[], mins: number[], total: number): number[] {
  let have = sum(sizes);
  let want = Math.max(total, sum(mins));
  if (have === want) return [...sizes];
  if (want < have) {
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i] === mins[i]) {
        have -= sizes[i];
        want -= sizes[i];
      }
    }
  }
  const k = have > 0 ? want / have : 1;
  const scaled = sizes.map((s, i) => Math.max(mins[i], s * k));
  // What the minimums added is taken from the others, until it fits.
  return sum(scaled) > Math.max(total, sum(mins)) + 0.01 && scaled.some((s, i) => s > mins[i] + 1e-9) ? scaleSizes(scaled, mins, total) : scaled;
}

/** A row added below `row` (below the last one for -1). */
export function insertRow(t: TableData, row: number): TableData {
  const at = (row < 0 ? t.cells.length - 1 : row) + 1;
  const cells = t.cells.map((r) => [...r]);
  cells.splice(at, 0, new Array(t.widths.length).fill(''));
  const heights = [...t.heights];
  heights.splice(at, 0, CELL_DEFAULT_HEIGHT);
  return { cells, widths: [...t.widths], heights };
}

/** A column added to the right of `column` (of the last one for -1). */
export function insertColumn(t: TableData, column: number): TableData {
  const at = (column < 0 ? t.widths.length - 1 : column) + 1;
  const cells = t.cells.map((r) => {
    const row = [...r];
    row.splice(at, 0, '');
    return row;
  });
  const widths = [...t.widths];
  widths.splice(at, 0, CELL_DEFAULT_WIDTH);
  return { cells, widths, heights: [...t.heights] };
}

/** The table without a row; its last row cannot be removed. */
export function removeRow(t: TableData, row: number): TableData {
  if (t.cells.length <= 1 || row < 0 || row >= t.cells.length) return t;
  return { cells: t.cells.filter((_, i) => i !== row).map((r) => [...r]), widths: [...t.widths], heights: t.heights.filter((_, i) => i !== row) };
}

export function removeColumn(t: TableData, column: number): TableData {
  if (t.widths.length <= 1 || column < 0 || column >= t.widths.length) return t;
  return { cells: t.cells.map((r) => r.filter((_, i) => i !== column)), widths: t.widths.filter((_, i) => i !== column), heights: [...t.heights] };
}

/** The cell Tab goes to from `cell` (Shift + Tab: `back`), row by row, around the ends. */
export function nextCell(rows: number, cols: number, cell: [number, number], back = false): [number, number] {
  const count = rows * cols;
  const at = (cell[0] * cols + cell[1] + (back ? count - 1 : 1)) % count;
  return [Math.floor(at / cols) % rows, at % cols];
}

interface TableLayout {
  /** Left edge of each column and the right edge of the last, from the table's left; the same for the rows. */
  xs: number[];
  ys: number[];
  /** The heights the rows have: their own or what their text needs. */
  heights: number[];
}

/** Where the cells are: the columns as wide as kept, each row as high as kept or as its tallest text. */
export function layoutTable(t: TableData, fontSize: number, linesOf: (text: string, column: number) => number): TableLayout {
  const floor = minRowHeight(fontSize);
  const heights = t.cells.map((row, r) => Math.max(t.heights[r] ?? 0, floor, ...row.map((text, c) => cellTextHeight(linesOf(text, c), fontSize))));
  const edges = (sizes: number[]): number[] => {
    const out = [0];
    for (const s of sizes) out.push(out[out.length - 1] + s);
    return out;
  };
  return { xs: edges(t.widths), ys: edges(heights), heights };
}
