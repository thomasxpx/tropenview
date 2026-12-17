import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawingBase, mergeDrawings } from '../../src/services/drawingMerge.ts';

const doc = (...entries: string[]) => JSON.stringify({ v: 2, drawings: entries.map(([id, price]) => ({ id, price })) });

test('rebase preserves unrelated entities, deletion in either direction and deliberate order changes', () => {
  const base = drawingBase(doc('a1', 'b1', 'c1'))!;
  assert.equal(mergeDrawings(base, doc('a2', 'b1'), doc('a1', 'c2', 'd1')), doc('a2', 'd1'));
  assert.equal(mergeDrawings(base, doc('b1', 'a1', 'c1'), doc('a1', 'b2', 'c1')), doc('b2', 'a1', 'c1'));
  assert.equal(mergeDrawings(base, doc('a1', 'b2', 'c1'), doc('a2', 'b1', 'c1')), doc('a2', 'b2', 'c1'));
  assert.equal(mergeDrawings(base, doc('a3', 'b1', 'c1'), doc('a2', 'b1', 'c1')), doc('a2', 'b1', 'c1'));
  assert.equal(mergeDrawings(base, doc('a1', 'b1', 'c1', 'd1'), null), doc('d1'));
  assert.equal(mergeDrawings(base, null, doc('a1', 'b1', 'c1', 'd1')), doc('d1'));
  assert.equal(mergeDrawings([], doc('x1'), doc('y1')), doc('y1', 'x1'));
  assert.equal(mergeDrawings(base, doc('a1'), 'bad'), undefined);
  assert.equal(drawingBase(doc('a1', 'a2')), undefined);
});

test('a merged document must not silently exceed the renderer drawing cap', () => {
  const shapes = Array.from({ length: 500 }, (_, id) => ({ id: String(id) }));
  const full = JSON.stringify({ v: 2, drawings: shapes });
  assert.equal(mergeDrawings([], doc('x1'), full), undefined);
});
