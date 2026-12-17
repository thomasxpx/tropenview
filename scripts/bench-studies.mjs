import assert from 'node:assert/strict';
import { study } from './study-oracles.ts';
import { incrementalStudy } from '../src/lib/incremental.ts';
import { heikinAshi, updateHeikin } from '../src/lib/ta.ts';

const studies = ['RSI', 'MACD', 'FRACTALS'].map(type => study(type));
for (const length of [1000, 10000, 50000]) {
  const bars = Array.from({ length }, (_, i) => {
    const close = 100 + Math.sin(i / 5);
    return { timestamp: i * 3600000, open: 100, high: close + 1, low: close - 1, close, volume: 50 };
  });
  const streams = studies.map(({ type, inputs }) => incrementalStudy(type, inputs, bars));
  const view = heikinAshi(bars);
  function measure(label, run) {
    const times = [];
    for (let i = 0; i < 110; i++) {
      bars.at(-1).close = 100 + i / 200;
      const start = performance.now();
      const results = run();
      const elapsed = performance.now() - start;
      if (i >= 10) times.push(elapsed);
      if (results[0]?.plots) {
        for (const result of results) assert.ok(Object.values(result.plots).every(plot => plot.length === length));
      } else assert.equal(results.length, length);
    }
    times.sort((a, b) => a - b);
    console.log(length, label, 'median / p95 ms', times[49].toFixed(5), times[94].toFixed(5));
  }
  measure('batch', () => studies.map(s => s.batch(bars)));
  measure('stream', () => streams.map(s => { s.update(bars); return s.result; }));
  measure('HA batch', () => heikinAshi(bars));
  measure('HA stream', () => { updateHeikin(view, bars.at(-1), length - 1); return view; });
  assert.deepEqual(view, heikinAshi(bars));
  streams.forEach((s, i) => assert.deepEqual(s.result, studies[i].batch(bars)));
}
