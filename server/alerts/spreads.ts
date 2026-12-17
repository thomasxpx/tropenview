/**
 * Alerts on a spread ("=XMRUSDT/HL:ZEC"): the service watches the legs on the feeds it already has and works the
 * expression out on every price of any of them, from the last price of each (the way TradingView builds a
 * spread's real-time value from ticks). No feed of its own, no request of its own.
 */
import { isSpreadId, parseSpreadId, spreadValue, type SpreadSpec } from '../../src/shared/spread.ts';

type Tick = (symbol: string, price: number, time: number) => void;

interface LegView {
  /** The last price a feed saw for a plain symbol. */
  last: (symbol: string) => { price: number; time: number } | null;
  /** Whether that symbol's feed is connected and following it. */
  live: (symbol: string) => boolean;
  /** Why the box cannot watch that symbol, or null. */
  unavailable: (symbol: string) => string | null;
}

export class SpreadRouter {
  private out: Tick;
  private legs: LegView;
  /** The symbols alerts name themselves: a leg is watched for its spread without being one of them. */
  private direct = new Set<string>();
  private specs = new Map<string, SpreadSpec>();
  private byLeg = new Map<string, string[]>();

  constructor(out: Tick, legs: LegView) {
    this.out = out;
    this.legs = legs;
  }

  /** Takes the symbols of the alerts and returns the plain symbols the feeds have to follow for them. */
  set(symbols: string[]): string[] {
    this.direct.clear();
    this.specs.clear();
    this.byLeg.clear();
    const plain = new Set<string>();
    for (const symbol of new Set(symbols)) {
      if (!isSpreadId(symbol)) {
        this.direct.add(symbol);
        plain.add(symbol);
        continue;
      }
      const spec = parseSpreadId(symbol);
      if (!spec) continue;
      this.specs.set(symbol, spec);
      for (const leg of spec.legs) {
        plain.add(leg);
        const list = this.byLeg.get(leg);
        if (list) list.push(symbol);
        else this.byLeg.set(leg, [symbol]);
      }
    }
    return [...plain];
  }

  /** A price from a feed: passed on for the symbol itself, and as the new value of every spread it is a leg of. */
  tick(symbol: string, price: number, time: number): void {
    if (this.direct.has(symbol)) this.out(symbol, price, time);
    const spreads = this.byLeg.get(symbol);
    if (!spreads) return;
    for (const id of spreads) {
      const spec = this.specs.get(id);
      if (!spec) continue;
      // The other legs count with their last price, as long as their feed still follows them.
      const value = spreadValue(spec.ast, (leg) => {
        if (leg === symbol) return price;
        return this.legs.live(leg) ? this.legs.last(leg)?.price : undefined;
      });
      if (!Number.isNaN(value)) this.out(id, value, time);
    }
  }

  isSpread(symbol: string): boolean {
    return isSpreadId(symbol);
  }

  unavailable(symbol: string): string | null {
    const spec = parseSpreadId(symbol);
    if (!spec) return "Can't watch an invalid symbol.";
    for (const leg of spec.legs) {
      const why = this.legs.unavailable(leg);
      if (why) return why;
    }
    return null;
  }

  live(symbol: string): boolean {
    const spec = parseSpreadId(symbol);
    return !!spec && spec.legs.every((leg) => this.legs.live(leg));
  }

  last(symbol: string): { price: number; time: number } | null {
    const spec = parseSpreadId(symbol);
    if (!spec) return null;
    let time = 0;
    const price = spreadValue(spec.ast, (leg) => {
      const last = this.legs.last(leg);
      if (last && last.time > time) time = last.time;
      return last?.price;
    });
    return Number.isNaN(price) ? null : { price, time };
  }
}
