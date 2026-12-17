/**
 * The maths of TradingView's `RegressionTrend@tv-basicstudies` study, the server side of its Regression trend tool.
 * Decoded from TradingView's own client-side stand-in for the study (chart-api-mock, function `Zn`) and checked
 * against the study itself on its data socket (ref/tv/code/tools/21_regression_trend_probe.mjs): base, upper and
 * lower line and Pearson's R agree to 13 significant figures (tests/drawings/regression.test.ts keeps two of its answers).
 * No imports: the unit test runs this file in node.
 */

interface RegressionBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

/** The study's `source` input: open, high, low, close, hl2, hlc3, ohlc4 (in the order of its options). */
export const REGRESSION_SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'] as const;

function sourceValue(bar: RegressionBar, source: number): number {
  switch (REGRESSION_SOURCES[source]) {
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
    default:
      return bar.close;
  }
}

interface RegressionInputs {
  /** "Upper deviation" and "Lower deviation": multiples of the standard deviation (2 and -2). */
  upper: number;
  lower: number;
  /** Off: the line goes through the bar furthest from the base line instead (its high above, its low below). */
  useUpper: boolean;
  useLower: boolean;
  source: number;
}

interface RegressionLines {
  /** Price at the first and at the last bar. */
  base: [number, number];
  up: [number, number];
  down: [number, number];
  pearsons: number;
  deviation: number;
  slope: number;
}

/** The lines over `bars` (oldest first); null with fewer than two bars. */
export function regressionTrend(bars: readonly RegressionBar[], inputs: RegressionInputs): RegressionLines | null {
  const n = bars.length;
  if (n < 2) return null;
  const values = bars.map((b) => sourceValue(b, inputs.source));
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  values.forEach((v, i) => {
    const x = i + 1;
    sumX += x;
    sumY += v;
    sumXX += x * x;
    sumXY += v * x;
  });
  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const average = sumY / n;
  const intercept = average - (slope * sumX) / n + slope;
  const last = n - 1;
  const middle = intercept + (slope * last) / 2;
  let upDev = 0;
  let downDev = 0;
  let squares = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  bars.forEach((bar, i) => {
    const fitted = intercept + slope * i;
    upDev = Math.max(upDev, bar.high - fitted);
    downDev = Math.max(downDev, fitted - bar.low);
    const dx = values[i] - average;
    const dy = fitted - middle;
    squares += (values[i] - fitted) ** 2;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  });
  const tiny = (v: number): boolean => Math.abs(v) <= 1e-10;
  const pearsons = tiny(sxx) || tiny(syy) ? 0 : sxy / Math.sqrt(sxx * syy);
  const deviation = Math.sqrt(squares / last);
  const line = (offset: number): [number, number] => [intercept + offset, intercept + offset + slope * last];
  return {
    base: line(0),
    up: line(inputs.useUpper === false ? upDev : deviation * inputs.upper),
    down: line(inputs.useLower === false ? -downDev : deviation * inputs.lower),
    pearsons,
    deviation,
    slope,
  };
}

