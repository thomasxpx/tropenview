import type { OHLCV } from '../src/lib/ta.ts';
import { rolldown } from 'rolldown';
import assert from 'node:assert/strict';

// Load the app's original batch implementations, including their browser-style imports, in Node.
const build = await rolldown({ input: 'src/lib/indicators.ts', platform: 'node' });
const { output } = await build.generate({ format: 'esm' });
await build.close();
assert.equal(output.length, 1);
const { indicatorDef, instanceInputs } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

export function study(type: string, overrides = {}) {
  const def = indicatorDef(type);
  const inputs = instanceInputs(def, { inputs: overrides });
  return { type, inputs, batch: (bars: OHLCV[]) => def.compute(bars, inputs, { interval: '1h' }) };
}
