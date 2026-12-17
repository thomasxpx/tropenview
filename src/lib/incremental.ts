import type { InputValue } from '../types.ts';
import { sourceValue, type OHLCV } from './ta.ts';

interface Computed {
  plots: Record<string, number[]>;
  palette?: Record<string, number[]>;
}

export interface StudyStream {
  result: Computed;
  /** First index to refresh in a line series. Shape primitives consume the amended arrays directly. */
  update(bars: OHLCV[]): number;
}

/** A provisional evaluation reads but never commits the rolling sum or recursive seed. */
function average(length: number, kind: 'EMA' | 'SMA' | 'RMA') {
  const alpha = kind === 'RMA' ? 1 / length : 2 / (length + 1);
  let sum = 0;
  let count = 0;
  let previous = NaN;
  return (value: number, closed: boolean, leaving = NaN) => {
    if (Number.isNaN(value)) {
      if (closed && kind === 'SMA') count = sum = 0;
      return NaN;
    }
    if (kind !== 'SMA' && !Number.isNaN(previous)) {
      const next = alpha * value + (1 - alpha) * previous;
      if (closed) previous = next;
      return next;
    }
    let total = sum + value;
    if (count === length) total -= leaving;
    const size = Math.min(count + 1, length);
    const next = size === length ? total / length : NaN;
    if (closed) {
      sum = total;
      count = size;
      previous = next;
    }
    return next;
  };
}

function stream(result: Computed, step: (bars: OHLCV[], index: number, closed: boolean) => void): StudyStream {
  let forming = 0;
  return {
    result,
    update(bars) {
      // On append the previous candle may have changed since the throttled renderer last ran.
      const from = forming;
      const last = bars.length - 1;
      for (; forming < last; forming++) step(bars, forming, true);
      if (last >= 0) step(bars, last, false);
      return from;
    },
  };
}

function rsi(length: number, source: string) {
  const gains = average(length, 'RMA');
  const losses = average(length, 'RMA');
  const values: number[] = [];
  return stream({ plots: { rsi: values } }, (bars, i, closed) => {
    const delta = i ? sourceValue(bars[i], source) - sourceValue(bars[i - 1], source) : NaN;
    const up = gains(Math.max(delta, 0), closed);
    const down = losses(Math.max(-delta, 0), closed);
    values[i] = Number.isNaN(up) || Number.isNaN(down) ? NaN : down === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / down);
  });
}

function macd(inputs: Record<string, InputValue>) {
  const source = String(inputs.source);
  const kind = inputs.oscType === 'SMA' ? 'SMA' : 'EMA';
  const fast = Number(inputs.fast), slow = Number(inputs.slow), smoothing = Number(inputs.signal);
  const short = average(fast, kind);
  const long = average(slow, kind);
  const smooth = average(smoothing, inputs.sigType === 'SMA' ? 'SMA' : 'EMA');
  const macd: number[] = [], signal: number[] = [], hist: number[] = [], colors: number[] = [];
  return stream({ plots: { hist, macd, signal }, palette: { hist: colors } }, (bars, i, closed) => {
    const value = sourceValue(bars[i], source);
    const leaving = (length: number) => kind === 'SMA' && i >= length ? sourceValue(bars[i - length], source) : NaN;
    macd[i] = short(value, closed, leaving(fast)) - long(value, closed, leaving(slow));
    signal[i] = smooth(macd[i], closed, macd[i - smoothing]);
    hist[i] = macd[i] - signal[i];
    const rising = i > 0 && hist[i - 1] < hist[i];
    colors[i] = hist[i] >= 0 ? (rising ? 0 : 1) : rising ? 2 : 3;
  });
}

function fractals(n: number) {
  const up: number[] = [], down: number[] = [];
  return stream({ plots: { up, down } }, (bars, i) => {
    up[i] = down[i] = NaN;
    if (i < 2 * n) return;
    const pivot = i - n;
    // Strict on the right. On the left Pine allows a prefix of up to four non-strict
    // neighbours followed by n strict ones. Clear a provisional marker if the wick changes.
    const marker = (field: 'high' | 'low', sign: number) => {
      const price = bars[pivot][field];
      const level = sign * price;
      for (let k = 1; k <= n; k++) if (!(sign * bars[pivot + k][field] < level)) return NaN;
      let strict = 0;
      for (let k = 1; k <= Math.min(pivot, n + 4); k++) {
        const left = sign * bars[pivot - k][field];
        if (!(left <= level)) return NaN;
        strict = left < level ? strict + 1 : 0;
        if (strict === n) return price;
      }
      return NaN;
    };
    up[pivot] = marker('high', 1);
    down[pivot] = marker('low', -1);
  });
}

/** New history, rewinds, corrections and settings start a new stream. Unsupported studies stay batch. */
export function incrementalStudy(type: string, inputs: Record<string, InputValue>, bars: OHLCV[]): StudyStream | undefined {
  let study: StudyStream;
  if (type === 'FRACTALS') study = fractals(Math.max(2, Math.round(Number(inputs.n))));
  else if (type === 'RSI' && Number.isInteger(inputs.length)) study = rsi(Number(inputs.length), String(inputs.source));
  else if (type === 'MACD' && [inputs.fast, inputs.slow, inputs.signal].every(Number.isInteger)) study = macd(inputs);
  else return;
  study.update(bars);
  return study;
}
