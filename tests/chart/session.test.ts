import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplayEngine } from '../../src/services/replayEngine.ts';
import { ChartSession } from '../../src/chart/chartSession.ts';

const bar = (timestamp: number, close = 1) => ({ timestamp, open: 1, high: 2, low: 0, close, volume: 1 });
const page = (time: number) => ({ bars: [bar(time)], hasMore: true, precision: 2 });

test('late history, ticks and page completion cannot affect the new session or release its page lock', async () => {
  const requests: { resolve: (value: ReturnType<typeof page>) => void }[] = [];
  const ticks: ((value: ReturnType<typeof bar>) => void)[] = [];
  let active = 0;
  const session = new ChartSession({
    fetchBars() {
      return new Promise(resolve => requests.push({ resolve }));
    },
    subscribeBars(_id, _symbol, _interval, tick) {
      ticks.push(tick);
      assert.equal(++active, 1);
    },
    unsubscribeBars() { active--; },
  });
  const replay = new ReplayEngine();
  const frames: number[][] = [];
  const open = (symbol: string, playing = false) => session.open({
    id: 'one', symbol, interval: '1h', limit: 1000, replay, playing, focused: () => true,
    history: bars => frames.push(bars.map(b => b.timestamp)),
    tick: b => frames.push([b.timestamp]), error: assert.fail,
  });
  const stale = open('A');
  const initial = open('B');
  requests[1].resolve(page(2));
  await initial;
  requests[0].resolve(page(1));
  await stale;
  assert.deepEqual(frames, [[2]]);
  const oldPage = session.older();
  const next = open('C');
  const source = page(10);
  requests[3].resolve(source);
  await next;
  const currentPage = session.older();
  requests[2].resolve(page(1));
  await oldPage;
  void session.older();
  assert.equal(requests.length, 5);
  ticks[0](bar(99));
  ticks[1](bar(9));
  ticks[1](bar(10, 2));
  ticks[1](bar(11));
  requests[4].resolve(page(8));
  await currentPage;
  assert.deepEqual(source.bars, [bar(10)]);
  assert.deepEqual(session.bars, [bar(8), bar(10, 2), bar(11)]);
  assert.deepEqual(frames, [[2], [10], [10], [11], [8, 10, 11]]);
  replay.startReplay(8);
  await open('C', true);
  ticks[1](bar(12));
  replay.stepForward();
  assert.deepEqual(frames.slice(-2), [[8], [10]]);
  assert.equal(active, 0);
  session.close();
  replay.stepForward();
  assert.deepEqual(frames.at(-1), [10]);
});
