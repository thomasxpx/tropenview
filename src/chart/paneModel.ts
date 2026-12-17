/**
 * Heights of a chart's panes: the price pane and one pane per indicator below it.
 *
 * TradingView's own model (chunk 81242): every pane owns a stretch factor, 1000 when it is created and the main
 * pane's doubled when the chart is made; a pane's height is its factor over the sum of the factors. A pane that
 * comes or goes therefore changes the height of every other pane.
 *
 * OpenView deviates in one point: an indicator pane resized by dragging keeps that
 * height when another pane is added or removed. Such a pane is "pinned": it holds its share of the chart's height
 * (a share, not pixels, so that it follows the window and another device's screen as TradingView's factors do). The
 * panes never resized keep TradingView's share (1000 over 2000 + 1000 per indicator pane) and the price pane takes
 * what is left, so the room of a new pane comes from the price pane. That holds down to the price pane's minimum:
 * below it every pane gives room in proportion.
 */

/** TradingView's stretch factor of a new pane, and the main pane's (doubled). */
const PANE_STRETCH = 1000;
const MAIN_PANE_STRETCH = 2 * PANE_STRETCH;
/** The least the price pane keeps of the chart when panes are added beside pinned ones. */
export const MAIN_PANE_MIN_SHARE = 0.3;
/** What the price pane is left with when the saved shares add up to the whole chart or more (never from a drag). */
const HAIRLINE_SHARE = 0.02;
/** Two layouts are the same when no pane differs by more than this share (a twelfth of a pixel on a 800px chart). */
const SAME_SHARE = 1e-4;
/** A stretch factor the drag left as it was (the library rewrites the factors of the two panes beside the separator only). */
const SAME_FACTOR = 0.01;

/** A pinned pane's share of the chart, or undefined for a pane that was never resized. */
export type PinnedShare = number | undefined;

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** The sum TradingView's model has for a chart with this many indicator panes, none of them resized. */
function defaultFactorSum(subPanes: number): number {
  return MAIN_PANE_STRETCH + PANE_STRETCH * subPanes;
}

/**
 * Every pane's share of the chart (they add up to 1), the price pane first.
 * `pinned` has one entry per indicator pane in pane order.
 */
export function paneShares(pinned: PinnedShare[]): number[] {
  const factorSum = defaultFactorSum(pinned.length);
  const subs = pinned.map((share) => share ?? PANE_STRETCH / factorSum);
  const taken = sum(subs);
  const pinnedTotal = sum(pinned.map((share) => share ?? 0));
  // The price pane gives room down to its minimum, which is never more than a drag left it (the pinned panes alone)
  // nor than TradingView's own model would give it (so a chart with nothing pinned is TradingView's to the pixel).
  const floor = Math.min(MAIN_PANE_MIN_SHARE, MAIN_PANE_STRETCH / factorSum, Math.max(1 - pinnedTotal, HAIRLINE_SHARE));
  const main = 1 - taken;
  if (main >= floor) return [main, ...subs];
  const total = floor + taken;
  return [floor / total, ...subs.map((share) => share / total)];
}

/** The shares as stretch factors for the chart library, on the scale of TradingView's factors. */
export function paneFactors(pinned: PinnedShare[]): number[] {
  const factorSum = defaultFactorSum(pinned.length);
  return paneShares(pinned).map((share) => share * factorSum);
}

/**
 * The pins after a separator was dragged. `before` and `after` are the stretch factors of all panes (price pane
 * first) as the model set them and as the drag left them. The indicator panes beside the dragged separator are
 * pinned at the share they have now. Where that does not give back the heights on screen (the price pane was
 * dragged under its minimum, or the panes were sharing a squeeze), every indicator pane is pinned as it stands, so
 * nothing moves when the pointer is released.
 */
export function pinsAfterDrag(before: number[], after: number[], pinned: PinnedShare[]): PinnedShare[] {
  const total = sum(after);
  const onScreen = after.map((factor) => factor / total);
  const dragged = pinned.map((share, k) => (Math.abs(after[k + 1] - before[k + 1]) > SAME_FACTOR ? onScreen[k + 1] : share));
  const kept = paneShares(dragged).every((share, i) => Math.abs(share - onScreen[i]) <= SAME_SHARE);
  return kept ? dragged : onScreen.slice(1);
}

/**
 * Pane heights saved before the pins were TradingView's stretch factors: one per indicator pane after a drag (1000
 * for a pane without one) and the main pane's (2000). They become pins that leave the chart as it looks: each pane's
 * factor over the sum is its share. Without any saved factor nothing is pinned.
 */
export function pinsFromFactors(mainFactor: number | undefined, subFactors: Array<number | undefined>): PinnedShare[] {
  if (mainFactor === undefined && subFactors.every((factor) => factor === undefined)) return subFactors.map(() => undefined);
  const factors = subFactors.map((factor) => factor ?? PANE_STRETCH);
  const total = (mainFactor ?? MAIN_PANE_STRETCH) + sum(factors);
  return factors.map((factor) => factor / total);
}