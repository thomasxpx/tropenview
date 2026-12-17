import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyFor } from '../../src/chart/history.ts';

test('history is per chart and symbol, guards changed entities and preserves unrelated remote work', () => {
  const history = historyFor('a', 'btc');
  let lines = [{ id: 'b', price: 1 }];
  const initial = lines;
  lines = [...lines, { id: 'a', price: 2 }];
  history.entities(initial, lines, () => lines, next => { lines = next; });
  let setting = 1;
  history.value(0, setting, () => setting, next => { setting = next; });
  historyFor('a', 'eth').undo();
  historyFor('b', 'btc').undo();
  assert.equal(setting, 1);
  history.undo();
  assert.equal(setting, 0);
  lines = [{ id: 'b', price: 10 }, lines[1], { id: 'c', price: 4 }];
  history.undo();
  assert.deepEqual(lines, [{ id: 'b', price: 10 }, { id: 'c', price: 4 }]);
  history.redo();
  assert.deepEqual(lines.map(l => l.id), ['b', 'a', 'c']);
  lines = lines.map(l => l.id === 'a' ? { ...l, price: 8 } : l);
  history.undo();
  assert.equal(lines[1].price, 8);
  history.value(0, 3, () => setting, next => { setting = next; });
  assert.equal(history.canRedo(), false);
});
