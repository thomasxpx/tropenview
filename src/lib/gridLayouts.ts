import type { GridLayout } from '../types';

/** Columns and rows of each grid; `cells` places the charts of the split layouts (row / column / row end / column end). */
export const GRID: Record<GridLayout, { cols: number; rows: number; cells?: string[] }> = {
  '1x1': { cols: 1, rows: 1 },
  '1x2': { cols: 2, rows: 1 },
  '2x1': { cols: 1, rows: 2 },
  '1x3': { cols: 3, rows: 1 },
  '3x1': { cols: 1, rows: 3 },
  '1+2': { cols: 2, rows: 2, cells: ['1 / 1 / 3 / 2', '1 / 2 / 2 / 3', '2 / 2 / 3 / 3'] },
  '2+1': { cols: 2, rows: 2, cells: ['1 / 1 / 2 / 2', '2 / 1 / 3 / 2', '1 / 2 / 3 / 3'] },
  '2/1': { cols: 2, rows: 2, cells: ['1 / 1 / 2 / 2', '1 / 2 / 2 / 3', '2 / 1 / 3 / 3'] },
  '1/2': { cols: 2, rows: 2, cells: ['1 / 1 / 2 / 3', '2 / 1 / 3 / 2', '2 / 2 / 3 / 3'] },
  '2x2': { cols: 2, rows: 2 },
  '1x4': { cols: 4, rows: 1 },
  '4x1': { cols: 1, rows: 4 },
  '1+3': { cols: 3, rows: 3, cells: ['1 / 1 / 4 / 3', '1 / 3 / 2 / 4', '2 / 3 / 3 / 4', '3 / 3 / 4 / 4'] },
};

export const GRID_LAYOUTS = Object.keys(GRID) as GridLayout[];
