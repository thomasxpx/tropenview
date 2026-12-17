import type { ReplayBar as KLineBar, ReplayEngine } from '../services/replayEngine.ts';

interface Market {
  fetchBars(symbol: string, interval: string, options: { limit: number; endTime?: number }):
    Promise<{ bars: KLineBar[]; precision: number; hasMore: boolean }>;
  subscribeBars(id: string, symbol: string, interval: string, tick: (bar: KLineBar) => void, last: KLineBar): void;
  unsubscribeBars(id: string): void;
}

interface SessionOptions {
  id: string;
  symbol: string;
  interval: string;
  sessionKey?: string;
  limit: number;
  replay: ReplayEngine;
  playing: boolean;
  focused(): boolean;
  history(bars: KLineBar[], reason: 'initial' | 'older' | 'start' | 'backward', precision?: number): void;
  tick(bar: KLineBar, visible: KLineBar[]): void;
  error(error: unknown, paging: boolean): void;
}

/** Each open owns its own cancellation token, page lock and exactly one live or replay listener. */
export class ChartSession {
  private readonly market: Market;
  private current?: SessionOptions;
  private release?: () => void;
  private key = '';
  private paging = false;
  private hasMore = false;
  bars: KLineBar[] = [];
  liveCount = 0;

  constructor(market: Market) {
    this.market = market;
  }

  close() {
    this.current = undefined;
    this.release?.();
    this.release = undefined;
  }

  async open(options: SessionOptions) {
    this.close();
    const owner = this.current = { ...options };
    const { id, symbol, interval, sessionKey, limit, replay, playing } = owner;
    const key = JSON.stringify([symbol, interval, sessionKey]);
    this.paging = this.hasMore = false;
    if (playing && this.key === key && this.bars.length && replay.isReplaying) {
      this.followReplay(owner);
      owner.history(replay.getVisibleBars(), 'start');
      return;
    }
    this.key = key;
    this.bars = [];
    this.liveCount = 0;
    if (owner.focused()) {
      if (playing) replay.stop();
      replay.setBars([]);
    }
    try {
      const page = await this.market.fetchBars(symbol, interval, { limit });
      if (this.current !== owner) return;
      this.bars = page.bars.slice();
      this.hasMore = page.hasMore;
      if (owner.focused()) replay.setBars(this.bars);
      owner.history(this.bars, 'initial', page.precision);
      const last = this.bars[this.bars.length - 1];
      if (!last || this.current !== owner) return;
      if (playing) {
        this.followReplay(owner);
        replay.startReplay();
        return;
      }
      this.release = () => this.market.unsubscribeBars(id);
      this.market.subscribeBars(id, symbol, interval, incoming => {
        if (this.current !== owner) return;
        const lastIndex = this.bars.length - 1;
        const timestamp = this.bars[lastIndex].timestamp;
        if (incoming.timestamp < timestamp) return;
        const bar = { ...incoming };
        this.bars[bar.timestamp === timestamp ? lastIndex : lastIndex + 1] = bar;
        this.liveCount++;
        if (owner.focused()) replay.updateLast(bar);
        owner.tick(bar, this.bars);
      }, { ...last });
    } catch (error) {
      if (this.current === owner) owner.error(error, false);
    }
  }

  private followReplay(owner: SessionOptions) {
    this.release = owner.replay.subscribe(({ type, bars, currentBar }) => {
      if (this.current !== owner) return;
      if (type === 'step' && currentBar) owner.tick(currentBar, bars);
      else if (type === 'start' || type === 'backward') owner.history(bars, type);
    });
  }

  async older() {
    const owner = this.current;
    const first = this.bars[0];
    if (!owner || owner.playing || !first || !this.hasMore || this.paging) return;
    this.paging = true;
    try {
      const page = await this.market.fetchBars(owner.symbol, owner.interval, { limit: 1000, endTime: first.timestamp - 1 });
      if (this.current !== owner) return;
      const older = page.bars.filter(bar => bar.timestamp < first.timestamp);
      this.hasMore = page.hasMore && older.length > 0;
      if (!older.length) return;
      this.bars = older.concat(this.bars);
      if (owner.focused()) owner.replay.setBars(this.bars);
      owner.history(this.bars, 'older');
    } catch (error) {
      if (this.current !== owner) return;
      this.hasMore = false;
      owner.error(error, true);
    } finally {
      if (this.current === owner) this.paging = false;
    }
  }
}
