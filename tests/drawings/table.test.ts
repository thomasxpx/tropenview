import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellTextHeight, cellTextWidth, insertColumn, insertRow, layoutTable, minColumnWidth, minRowHeight, newTable, nextCell, removeColumn, removeRow, scaleSizes, tableOf } from '../../src/chart/drawings/tools/tableMath.ts';

test("a new table is TradingView's: three rows of three empty cells, 120 wide, as low as a line of text", () => {
  const t = newTable();
  assert.deepEqual(t.cells, [['', '', ''], ['', '', ''], ['', '', '']]);
  assert.deepEqual(t.widths, [120, 120, 120]);
  const layout = layoutTable(t, 14, () => 1);
  // A cell's one line: 14px of text, 8px over and under it and two borders (TradingView's cell height, which an
  // empty text has too); the 31 of one border is only the floor of a height that is kept.
  assert.deepEqual(layout.heights, [32, 32, 32]);
  assert.deepEqual(layout.xs, [0, 120, 240, 360]);
  assert.deepEqual(layout.ys, [0, 32, 64, 96]);
  assert.equal(cellTextHeight(0, 14), 32);
  assert.equal(cellTextHeight(1, 14), 32);
  assert.equal(minRowHeight(14), 31);
  assert.equal(minColumnWidth(8), 26);
  assert.equal(cellTextWidth(120, 8), 102);
  assert.equal(cellTextWidth(20, 8), 8);
});

test('a row is as high as its tallest text, or as it was made', () => {
  const t = { ...newTable(), heights: [0, 80, 0] };
  const layout = layoutTable(t, 14, (text) => (text === 'long' ? 3 : 1));
  assert.deepEqual(layout.heights, [32, 80, 32]);
  t.cells[2][1] = 'long';
  // Three lines of 14px, 30% of a line between them, 16px of padding and two borders.
  assert.equal(cellTextHeight(3, 14), 3 * 14 + 2 * 14 * 0.3 + 16 + 2);
  assert.equal(layoutTable(t, 14, (text) => (text === 'long' ? 3 : 1)).heights[2], cellTextHeight(3, 14));
});

test('a corner drag shares the new size among the columns, none under its minimum', () => {
  const near = (a: number[], b: number[]): void => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} against ${b}`));
  near(scaleSizes([120, 120, 120], [26, 26, 26], 720), [240, 240, 240]);
  near(scaleSizes([120, 120, 120], [26, 26, 26], 180), [60, 60, 60]);
  // Under the minimums' sum it stops there.
  near(scaleSizes([120, 120, 120], [26, 26, 26], 10), [26, 26, 26]);
  // A column at its minimum stays out of a shrink; the others take all of it.
  near(scaleSizes([26, 100, 200], [26, 26, 26], 176), [26, 50, 100]);
  // One that reaches its minimum on the way hands the rest on.
  const out = scaleSizes([30, 100, 200], [26, 26, 26], 126);
  assert.equal(out[0], 26);
  assert.ok(Math.abs(out[0] + out[1] + out[2] - 126) < 0.02, `${out}`);
  assert.deepEqual(scaleSizes([50, 50], [10, 10], 100), [50, 50]);
});

test('rows and columns are added beside a cell and removed, the last ones stay', () => {
  let t = newTable();
  t.cells[0][0] = 'a';
  t.cells[2][2] = 'z';
  t = insertColumn(t, 0);
  assert.deepEqual(t.cells[0], ['a', '', '', '']);
  assert.deepEqual(t.widths, [120, 120, 120, 120]);
  t = insertRow(t, -1);
  assert.equal(t.cells.length, 4);
  assert.deepEqual(t.cells[2], ['', '', '', 'z']);
  assert.deepEqual(t.cells[3], ['', '', '', '']);
  t = removeColumn(t, 1);
  t = removeRow(t, 0);
  assert.deepEqual(t.cells, [['', '', ''], ['', '', 'z'], ['', '', '']]);
  const one = { cells: [['x']], widths: [120], heights: [0] };
  assert.equal(removeRow(one, 0), one);
  assert.equal(removeColumn(one, 0), one);
});

test('Tab goes on to the next cell, row by row and around; what a drawing keeps is made a table', () => {
  assert.deepEqual(nextCell(3, 3, [0, 0]), [0, 1]);
  assert.deepEqual(nextCell(3, 3, [0, 2]), [1, 0]);
  assert.deepEqual(nextCell(3, 3, [2, 2]), [0, 0]);
  assert.deepEqual(nextCell(3, 3, [0, 0], true), [2, 2]);
  assert.deepEqual(tableOf(null), newTable());
  assert.deepEqual(tableOf({ cells: [['a', 5], ['b']], widths: [50], heights: 'x' }), { cells: [['a', ''], ['b', '']], widths: [50, 120], heights: [0, 0] });
});
