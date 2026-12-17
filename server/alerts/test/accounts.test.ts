import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_ONLY_KEYS, MAX_AHEAD_MS, SECRET_KEYS, SYNC_LIMITS, accepts, fingerprint, formatCode, nextVersion, parseCode, syncable, validChange } from '../../../src/shared/sync.ts';
import { Accounts, ensureSyncKey, parseSyncKey, weakCode } from '../accounts.ts';
import { Bucket, DayCounter, Guard, RateLimiter } from '../limits.ts';
import { readEnvValue } from '../telegram.ts';

const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
const KEY = Buffer.alloc(32, 7);

function rig(options: Partial<ConstructorParameters<typeof Accounts>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'openview-accounts-'));
  const clock = { now: T0 };
  const lines: string[] = [];
  const codes: string[] = [];
  const make = () =>
    new Accounts({
      dir,
      key: KEY,
      log: (line) => lines.push(line),
      now: () => clock.now,
      ownerChatId: '1234567890',
      ...(codes.length ? { draw: () => codes.shift() ?? '999999' } : {}),
      ...options,
    });
  return { dir, clock, lines, codes, make, accounts: make(), drop: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------------------
// Which keys are a setup, and which version wins
// ---------------------------------------------------------------------------

test('synced keys: every openview_ key of a setup, never a cache, a ledger or the sign-in itself', () => {
  for (const key of [
    'openview_layouts_v1', 'openview_panels_v1', 'openview_grid_layout', 'openview_drawings_v2_BTCUSDT', 'openview_drawings_v2_=BINANCE:XMRUSDT/BINANCE:ZECUSDT',
    'openview_watchlists_v3', 'openview_chart_settings_v1', 'openview_chart_templates_v1', 'openview_drawing_defaults_v1', 'openview_drawing_prefs_v1',
    'openview_indicators_v2', 'openview_fav_indicators', 'openview_fav_intervals', 'openview_custom_intervals', 'openview_pane_scale_v1', 'openview_alert_chats_v1',
    'openview_alpaca_keys_v1', 'openview_custom_colors_v1', 'openview_tv_session_v1', 'openview_watchlist_hl_seeded',
  ])
    assert.ok(syncable(key), key);
  for (const key of [
    'openview_cache_v1_binance_klines', 'openview_net_v1_binance', 'openview_oi_v1_BTC', 'openview_oi_v1_index', 'openview_hl_universe_v1', 'openview_tv_symbols_v1', 'openview_dex_pairs_v1',
    'openview_account_v1', 'openview_sync_meta_v1', 'openview_alerts_service_v1', 'openview_markets_service_v1', 'openview_drawing_clipboard_v1', 'openview_layout_pending',
    'theme', 'other_key', 'openview_', `openview_${'x'.repeat(200)}`, 'openview_with space', 'openview_new\nline',
  ])
    assert.ok(!syncable(key), key);
  for (const key of LOCAL_ONLY_KEYS) assert.ok(!syncable(key), key);
  for (const key of SECRET_KEYS) assert.ok(syncable(key), key);
});

test('versions: the clock, but always above what was seen; of two the newer stays', () => {
  assert.equal(nextVersion(0, 1000), 1000);
  // A browser whose clock is behind still writes a newer version than the one it saw.
  assert.equal(nextVersion(5000, 1000), 5001);
  assert.equal(nextVersion(5000.4, 9000.9), 9000);
  assert.ok(accepts(null, { v: 1 }));
  assert.ok(accepts({ v: 5 }, { v: 6 }));
  assert.ok(!accepts({ v: 5 }, { v: 5 }));
  assert.ok(!accepts({ v: 5 }, { v: 4 }));
  assert.ok(accepts({ v: 5, d: 1 }, { v: 6 }));
  assert.ok(!accepts(null, { v: 0 }));
  assert.ok(!accepts(null, { v: NaN }));
  assert.ok(validChange({ k: 'openview_panels_v1', v: 5, s: '[]' }));
  assert.ok(validChange({ k: 'openview_panels_v1', v: 5, d: 1 }));
  assert.ok(!validChange({ k: 'openview_panels_v1', v: 5 }));
  assert.ok(!validChange({ k: 'openview_panels_v1', v: 5, s: '[]', d: 1 }));
  assert.ok(!validChange({ k: 'openview_cache_v1_x', v: 5, s: '[]' }));
  assert.ok(!validChange({ k: 'openview_panels_v1', v: -1, s: '[]' }));
  assert.ok(!validChange({ k: 'openview_panels_v1', v: 5, s: 7 }));
  assert.equal(fingerprint('abc'), fingerprint('abc'));
  assert.notEqual(fingerprint('abc'), fingerprint('abd'));
  assert.equal(parseCode(' 123 456 '), '123456');
  assert.equal(parseCode('123-456'), '123456');
  assert.equal(parseCode('12345'), null);
  assert.equal(parseCode('1234567'), null);
  assert.equal(parseCode('12345a'), null);
  assert.equal(parseCode(undefined), null);
  assert.equal(formatCode('123456'), '123 456');
});

// ---------------------------------------------------------------------------
// The counters
// ---------------------------------------------------------------------------

test('rate limits: so many a minute per key, a daily count, each key on its own', () => {
  let now = T0;
  const limiter = new RateLimiter(3, 60_000, () => now);
  assert.ok(limiter.take('a').ok);
  assert.ok(limiter.take('a').ok);
  assert.ok(limiter.take('a').ok);
  const over = limiter.take('a');
  assert.equal(over.ok, false);
  assert.ok(over.retryAfterMs > 0 && over.retryAfterMs <= 60_000);
  assert.ok(limiter.take('b').ok, 'another key has its own count');
  now += 60_001;
  assert.ok(limiter.take('a').ok, 'a minute later there is room again');
  assert.equal(limiter.take('c', 5).ok, false, 'a cost above the limit never fits');

  const day = new DayCounter(2, () => now);
  assert.ok(day.take('x'));
  assert.ok(day.take('x'));
  assert.ok(!day.take('x'));
  assert.ok(day.take('y'));
  now += 24 * 3600_000;
  assert.ok(day.take('x'), 'the next day starts at nothing');
});

test('wrong codes: ten in ten minutes pause the source, twice as long each time; another source is untouched', () => {
  let now = T0;
  const guard = new Guard({ now: () => now });
  for (let i = 0; i < 9; i++) assert.equal(guard.fail('inv:a'), 0);
  assert.equal(guard.left('inv:a'), 1);
  assert.equal(guard.lockedFor('inv:a'), 0);
  assert.equal(guard.fail('inv:a'), 10 * 60_000, 'the tenth wrong code pauses for ten minutes');
  assert.equal(guard.lockedFor('inv:a'), 10 * 60_000);
  assert.equal(guard.lockedFor('inv:b'), 0);
  now += 10 * 60_000 + 1;
  assert.equal(guard.lockedFor('inv:a'), 0);
  for (let i = 0; i < 9; i++) assert.equal(guard.fail('inv:a'), 0);
  assert.equal(guard.fail('inv:a'), 20 * 60_000, 'the second pause is twice the first');
  now += 20 * 60_000 + 1;
  for (let i = 0; i < 10; i++) guard.fail('inv:a');
  assert.equal(guard.lockedFor('inv:a'), 40 * 60_000);
  // Wrong codes spread thinner than ten in ten minutes never pause.
  const slow = new Guard({ now: () => now });
  for (let i = 0; i < 40; i++) {
    assert.equal(slow.fail('inv:c'), 0);
    now += 70_000;
  }
  // The pause never grows past a day, and a quiet day forgets the count.
  const long = new Guard({ now: () => now });
  let pause = 0;
  for (let round = 0; round < 12; round++) {
    for (let i = 0; i < 10; i++) pause = long.fail('inv:d') || pause;
    now += pause + 1;
  }
  assert.equal(pause, 24 * 3600_000);
  now += 25 * 3600_000;
  for (let i = 0; i < 9; i++) long.fail('inv:d');
  assert.equal(long.fail('inv:d'), 10 * 60_000);
});

test('the queue for new series: a burst, then so many a minute, the accounts served in turn', async () => {
  let now = T0;
  const bucket = new Bucket(12, 12, () => now);
  const ran: string[] = [];
  for (let i = 0; i < 12; i++) bucket.schedule('a', () => ran.push(`a${i}`));
  assert.equal(ran.length, 12, 'the first twelve start at once');
  // The thirteenth and what follows wait: three of account a, then one of account b.
  for (let i = 12; i < 15; i++) bucket.schedule('a', () => ran.push(`a${i}`));
  bucket.schedule('b', () => ran.push('b0'));
  const cancelled = bucket.schedule('a', () => ran.push('never'));
  cancelled();
  assert.equal(ran.length, 12);
  assert.equal(bucket.waiting(), 4);
  assert.ok(bucket.waitEstimate() > 15_000, 'a start queued now waits behind four others at five seconds each');
  // Its timer is set for five seconds of real time: the order of the turns is tried on a faster one.
  bucket.close();

  const fast = new Bucket(6000, 2, () => now);
  const order: string[] = [];
  fast.schedule('a', () => order.push('a0'));
  fast.schedule('a', () => order.push('a1'));
  for (let i = 2; i < 5; i++) fast.schedule('a', () => order.push(`a${i}`));
  fast.schedule('b', () => order.push('b0'));
  assert.deepEqual(order, ['a0', 'a1']);
  // 10 ms a token at 6000 a minute.
  const step = async () => {
    now += 10;
    const before = order.length;
    for (let i = 0; i < 200 && order.length === before; i++) await new Promise((r) => setTimeout(r, 5));
  };
  await step();
  await step();
  await step();
  await step();
  // b did not wait behind a's three: a had the last turn, so the next one was b's.
  assert.deepEqual(order, ['a0', 'a1', 'b0', 'a2', 'a3', 'a4']);
  assert.equal(fast.stats.queued, 4);
  fast.close();
});

// ---------------------------------------------------------------------------
// Codes and accounts
// ---------------------------------------------------------------------------

test('a new account: a random six digit code that is free and not a guessable one; the files do not hold it', () => {
  const r = rig();
  r.codes.push('111111', '123456', '987654', '482913');
  const accounts = r.make();
  try {
    assert.ok(weakCode('000000') && weakCode('123456') && weakCode('654321') && weakCode('890123') && !weakCode('482913') && !weakCode('112233'));
    const made = accounts.create('inv:abc');
    assert.ok(made.ok);
    if (!made.ok) return;
    assert.equal(made.value.code, '482913', 'the weak draws were passed over');
    const id = made.value.account.id;
    assert.match(id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(accounts.idOf('482913'), id);
    assert.notEqual(accounts.idOf('482914'), id);
    // Nothing on disk names the code.
    const meta = readFileSync(join(r.dir, id, 'account.json'), 'utf8');
    assert.ok(!meta.includes('482913'));
    assert.equal(statSync(join(r.dir, id, 'account.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(r.dir, id)).mode & 0o777, 0o700);
    // Another box key gives other ids: the files of one box open nothing on another.
    const other = new Accounts({ dir: mkdtempSync(join(tmpdir(), 'openview-accounts-')), key: Buffer.alloc(32, 9), log: () => undefined });
    assert.notEqual(other.idOf('482913'), id);

    // The code opens the account from any invite; the account remembers through which.
    const found = accounts.resolve('482 913', 'inv:phone');
    assert.ok(found.ok && found.value.id === id);
    assert.deepEqual(Object.keys(found.ok ? found.value.seenVia : {}).sort(), ['inv:abc', 'inv:phone']);
    // A start from the files: the account is there again.
    const again = r.make();
    const back = again.resolve('482913', 'lan:192.168.1.20');
    assert.ok(back.ok && back.value.id === id && back.value.created === T0);
  } finally {
    r.drop();
  }
});

test('wrong codes count against the invite they came through: ten and it waits, the right code included', () => {
  const r = rig();
  r.codes.push('482913');
  const accounts = r.make();
  try {
    assert.ok(accounts.create('inv:owner').ok);
    for (let i = 0; i < 9; i++) {
      const out = accounts.resolve(String(100000 + i), 'inv:guesser');
      assert.ok(!out.ok && out.status === 401 && out.code === 'code');
    }
    const tenth = accounts.resolve('100009', 'inv:guesser');
    assert.ok(!tenth.ok && tenth.status === 429 && tenth.code === 'locked' && (tenth.retryAfterMs ?? 0) === 600_000);
    // Paused: even the right code is not looked at.
    const right = accounts.resolve('482913', 'inv:guesser');
    assert.ok(!right.ok && right.status === 429);
    // The person whose code it is, on their own invite, is not held up by someone else's guessing.
    assert.ok(accounts.resolve('482913', 'inv:owner').ok);
    // Something that is not a code is refused without being counted.
    for (let i = 0; i < 30; i++) assert.ok(!accounts.resolve('abc', 'inv:typo').ok);
    assert.ok(accounts.resolve('482913', 'inv:typo').ok);
    r.clock.now += 600_001;
    assert.ok(accounts.resolve('482913', 'inv:guesser').ok);
  } finally {
    r.drop();
  }
});

test('new accounts: a few a day per invite, a cap for the box', () => {
  const r = rig({ limits: { createPerDay: 2, accounts: 4 } });
  try {
    assert.ok(r.accounts.create('inv:a').ok);
    assert.ok(r.accounts.create('inv:a').ok);
    const third = r.accounts.create('inv:a');
    assert.ok(!third.ok && third.status === 429);
    assert.ok(r.accounts.create('inv:b').ok);
    assert.ok(r.accounts.create('lan:192.168.1.20').ok);
    const full = r.accounts.create('lan:192.168.1.21');
    assert.ok(!full.ok && full.status === 507);
  } finally {
    r.drop();
  }
});

test("the owner's account: the first one made from the LAN or through the owner's invite; the CLI can name another", () => {
  const r = rig();
  try {
    const friend = r.accounts.create('inv:friend');
    assert.ok(friend.ok && !friend.value.account.owner, 'an invite that is not the owner\'s makes an ordinary account');
    const owned: string[] = [];
    r.accounts.onOwner((a) => owned.push(a.id));
    const mine = r.accounts.create('inv:sample', true);
    assert.ok(mine.ok && mine.value.account.owner);
    assert.deepEqual(owned, [mine.ok ? mine.value.account.id : '']);
    // The box's default chat is the owner's without a check, and nobody else's at all.
    assert.ok(mine.ok && r.accounts.chatVerified(mine.value.account.id, '1234567890'));
    assert.ok(friend.ok && !r.accounts.chatVerified(friend.value.account.id, '1234567890'));
    const later = r.accounts.create('lan:192.168.1.20');
    assert.ok(later.ok && !later.value.account.owner, 'there is an owner already');
    // Named by hand: one owner at a time.
    assert.ok(later.ok && r.accounts.setOwner(later.value.account.id));
    assert.equal(r.accounts.ownerId(), later.ok ? later.value.account.id : '');
    assert.equal(r.accounts.list().filter((a) => a.owner).length, 1);
    assert.equal(r.make().ownerId(), later.ok ? later.value.account.id : '', 'and it is the owner after a restart');
  } finally {
    r.drop();
  }

  const lan = rig();
  try {
    const first = lan.accounts.create('lan:192.168.1.20');
    assert.ok(first.ok && first.value.account.owner, 'the first account made from the LAN is the owner\'s');
  } finally {
    lan.drop();
  }
});

// ---------------------------------------------------------------------------
// The setup
// ---------------------------------------------------------------------------

test('drawing compare-and-set fences stale and legacy writers, including after a restart', () => {
  const r = rig();
  try {
    const made = r.accounts.create('lan:1');
    assert.ok(made.ok);
    const account = made.value.account;
    const k = 'openview_drawings_v2_BTCUSDT';
    const empty = '{"v":2,"drawings":[]}';
    const first = '{"v":2,"drawings":[{"id":"a"}]}';
    const legacy = r.accounts.push(account, [{ k, v: T0, s: empty }]);
    assert.ok(legacy.ok && legacy.value.results[0].ok);
    const saved = r.accounts.push(account, [{ k, v: 0, base: T0, s: first }]);
    assert.ok(saved.ok && saved.value.results[0].ok);
    const version = saved.value.results[0].v;
    assert.ok(version > T0);
    const again = r.make();
    const loaded = again.get(account.id)!;
    for (const change of [{ v: 0, base: T0, s: empty }, { v: T0 + 50000, s: empty }, { v: 0, base: T0, d: 1 }]) {
      const stale = again.push(loaded, [{ k, ...change }]);
      assert.ok(stale.ok);
      assert.deepEqual(stale.value.results, [{ k, ok: false, v: version, s: first }]);
      assert.deepEqual(stale.value.accepted, []);
    }
    const erased = again.push(loaded, [{ k, v: 0, base: version, d: 1 }]);
    assert.ok(erased.ok && erased.value.results[0].ok);
    const retry = again.push(loaded, [{ k, v: 0, base: version, s: first }]);
    assert.ok(retry.ok && !retry.value.results[0].ok && retry.value.results[0].d === 1);
  } finally {
    r.drop();
  }
});

test('sync: the newer version of a key stays, an older one gets the newer back; a removal travels too', () => {
  const r = rig();
  try {
    const made = r.accounts.create('lan:1');
    assert.ok(made.ok);
    if (!made.ok) return;
    const a = made.value.account;
    assert.deepEqual(r.accounts.pull(a, 0).changes, []);

    const first = r.accounts.push(a, [
      { k: 'openview_watchlists_v3', v: T0 - 5000, s: '{"lists":[1]}' },
      { k: 'openview_drawings_v2_BTCUSDT', v: T0 - 4000, s: '{"v":2,"drawings":[]}' },
    ]);
    assert.ok(first.ok && first.value.prev === 0 && first.value.rev === 2 && first.value.results.every((x) => x.ok));

    // Another browser sends an older version of one key and a newer of the other.
    const second = r.accounts.push(a, [
      { k: 'openview_watchlists_v3', v: T0 - 9000, s: '{"lists":["old"]}' },
      { k: 'openview_drawings_v2_BTCUSDT', v: T0 - 1000, s: '{"v":2,"drawings":[{"id":"a"}]}' },
    ]);
    assert.ok(second.ok);
    if (!second.ok) return;
    assert.deepEqual(second.value.results[0], { k: 'openview_watchlists_v3', ok: false, v: T0 - 5000, s: '{"lists":[1]}' }, 'the older one is answered with what the box holds');
    assert.deepEqual(second.value.results[1], { k: 'openview_drawings_v2_BTCUSDT', ok: true, v: T0 - 1000 });
    assert.deepEqual(second.value.accepted, ['openview_drawings_v2_BTCUSDT']);
    assert.equal(second.value.rev, 3);

    // The same version sent twice (an answer that got lost) is fine and changes nothing.
    const twice = r.accounts.push(a, [{ k: 'openview_drawings_v2_BTCUSDT', v: T0 - 1000, s: '{"v":2,"drawings":[{"id":"a"}]}' }]);
    assert.ok(twice.ok && twice.value.results[0].ok && twice.value.rev === 3 && twice.value.accepted.length === 0);

    // What came after a revision.
    assert.deepEqual(r.accounts.pull(a, 2).changes, [{ k: 'openview_drawings_v2_BTCUSDT', v: T0 - 1000, s: '{"v":2,"drawings":[{"id":"a"}]}' }]);
    assert.equal(r.accounts.pull(a, 3).changes.length, 0);
    assert.equal(r.accounts.pull(a, 0).changes.length, 2);
    assert.equal(r.accounts.pull(a, 99).changes.length, 2, 'a browser ahead of the box gets everything');

    // A removal is a version like any other, and is told to the browsers that still have the key.
    const gone = r.accounts.push(a, [{ k: 'openview_watchlists_v3', v: T0, d: 1 }]);
    assert.ok(gone.ok && gone.value.results[0].ok);
    assert.deepEqual(r.accounts.pull(a, 3).changes, [{ k: 'openview_watchlists_v3', v: T0, d: 1 }]);
    assert.equal(r.accounts.usage(a).keys, 1);
    // A value older than the removal does not bring the key back; a newer one does.
    const stale = r.accounts.push(a, [{ k: 'openview_watchlists_v3', v: T0 - 1, s: 'x' }]);
    assert.ok(stale.ok && stale.value.results[0].ok === false && stale.value.results[0].d === 1);
    assert.ok(r.accounts.push(a, [{ k: 'openview_watchlists_v3', v: T0 + 1, s: 'back' }]).ok);

    // A browser whose clock is a year ahead does not win for a year.
    const ahead = r.accounts.push(a, [{ k: 'openview_grid_layout', v: T0 + 365 * 24 * 3600_000, s: '2x2' }]);
    assert.ok(ahead.ok && ahead.value.results[0].v === T0 + MAX_AHEAD_MS);

    // After a restart the box holds the same.
    const again = r.make();
    const back = again.get(a.id)!;
    assert.equal(back.rev, a.rev);
    assert.deepEqual(again.pull(back, 0).changes.map((c) => c.k), ['openview_drawings_v2_BTCUSDT', 'openview_grid_layout', 'openview_watchlists_v3']);
  } finally {
    r.drop();
  }
});

test('sync: what is not a setup key is refused, and so is what does not fit', () => {
  const r = rig();
  try {
    const made = r.accounts.create('lan:1');
    if (!made.ok) throw new Error('no account');
    const a = made.value.account;
    const out = r.accounts.push(a, [
      { k: 'openview_cache_v1_klines', v: T0, s: 'x' },
      { k: 'openview_account_v1', v: T0, s: '{"code":"1"}' },
      { k: 'not_ours', v: T0, s: 'x' },
      { k: 'openview_panels_v1', v: T0, s: 5 },
      { k: 'openview_panels_v1', v: T0, s: 'x'.repeat(SYNC_LIMITS.valueBytes + 1) },
      { k: 'openview_grid_layout', v: T0, s: '1x1' },
    ]);
    assert.ok(out.ok);
    if (!out.ok) return;
    assert.deepEqual(out.value.results.map((x) => x.error ?? 'ok'), ['invalid', 'invalid', 'invalid', 'invalid', 'too_large', 'ok']);
    assert.equal(r.accounts.usage(a).keys, 1);
    assert.equal(r.accounts.push(a, 'nope').ok, false);
    assert.equal(r.accounts.push(a, Array.from({ length: SYNC_LIMITS.pushChanges + 1 }, (_, i) => ({ k: `openview_k${i}`, v: T0, s: '' }))).ok, false);
    // An account's size is capped: four values of six megabytes do not fit in twenty.
    const big = 'y'.repeat(SYNC_LIMITS.valueBytes);
    const results: string[] = [];
    for (let i = 0; i < 4; i++) {
      const one = r.accounts.push(a, [{ k: `openview_drawings_v2_BIG${i}`, v: T0, s: big }]);
      results.push(one.ok ? (one.value.results[0].error ?? 'ok') : 'refused');
    }
    assert.deepEqual(results, ['ok', 'ok', 'ok', 'full']);
    assert.ok(r.accounts.usage(a).bytes <= SYNC_LIMITS.accountBytes);
    // Replacing a large value with a small one makes room again.
    assert.ok(r.accounts.push(a, [{ k: 'openview_drawings_v2_BIG0', v: T0 + 1, s: 'small' }]).ok);
    const fits = r.accounts.push(a, [{ k: 'openview_drawings_v2_BIG3', v: T0, s: big }]);
    assert.ok(fits.ok && fits.value.results[0].ok);
  } finally {
    r.drop();
  }
});

test("a person's API keys are written encrypted and come back only under their own account", () => {
  const r = rig();
  try {
    const a = r.accounts.create('lan:1');
    const b = r.accounts.create('inv:friend');
    if (!a.ok || !b.ok) throw new Error('no accounts');
    const secret = JSON.stringify({ keyId: 'PKTESTKEYID12345', secret: 'never-on-disk-in-the-clear-0123456789' });
    assert.ok(r.accounts.push(a.value.account, [{ k: 'openview_alpaca_keys_v1', v: T0, s: secret }, { k: 'openview_grid_layout', v: T0, s: '2x2' }]).ok);
    // On disk: not the key id, not the secret, in no file of the account.
    const folder = join(r.dir, a.value.account.id, 'keys');
    const files = readdirSync(folder);
    assert.equal(files.length, 2);
    const all = files.map((f) => readFileSync(join(folder, f), 'utf8')).join('\n');
    assert.ok(!all.includes('PKTESTKEYID12345') && !all.includes('never-on-disk'));
    assert.ok(all.includes('"2x2"'), 'an ordinary key is kept as it is');
    assert.equal(statSync(join(folder, files[0])).mode & 0o777, 0o600);
    // The account's own browser gets it back as it was.
    assert.deepEqual(r.accounts.pull(a.value.account, 0).changes.find((c) => c.k === 'openview_alpaca_keys_v1'), { k: 'openview_alpaca_keys_v1', v: T0, s: secret });
    // The other account has nothing of it.
    assert.deepEqual(r.accounts.pull(b.value.account, 0).changes, []);
    // After a restart with the same box key it still opens; the sealed text moved to another account's folder does not.
    const again = r.make();
    assert.equal(again.pull(again.get(a.value.account.id)!, 0).changes.find((c) => c.k === 'openview_alpaca_keys_v1')?.s, secret);
    const name = files.find((f) => readFileSync(join(folder, f), 'utf8').includes('"e"'))!;
    const stolen = join(r.dir, b.value.account.id, 'keys');
    again.pull(again.get(b.value.account.id)!, 0);
    writeFileSync(join(stolen, name), readFileSync(join(folder, name), 'utf8'));
    const third = r.make();
    assert.equal(third.pull(third.get(b.value.account.id)!, 0).changes.find((c) => c.k === 'openview_alpaca_keys_v1'), undefined, 'a sealed key is bound to its account');
    // With another box key the sealed value does not open (and the code no longer leads to the account).
    const foreign = new Accounts({ dir: r.dir, key: Buffer.alloc(32, 1), log: () => undefined });
    assert.equal(foreign.pull(foreign.get(a.value.account.id)!, 0).changes.find((c) => c.k === 'openview_alpaca_keys_v1'), undefined);
    assert.notEqual(foreign.idOf(a.value.code), a.value.account.id);
  } finally {
    r.drop();
  }
});

test('the box key: made once in the env file, read back the same, never replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openview-env-'));
  try {
    const file = join(dir, '.env');
    writeFileSync(file, 'TELEGRAM_BOT_TOKEN=abc', { mode: 0o600 });
    const key = ensureSyncKey(file, readEnvValue);
    assert.equal(key.length, 32);
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^TELEGRAM_BOT_TOKEN=abc\nOPENVIEW_SYNC_KEY=[A-Za-z0-9+/]{43}=\n$/);
    assert.ok(ensureSyncKey(file, readEnvValue).equals(key), 'a second start reads the same key');
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(parseSyncKey('short'), null);
    assert.equal(parseSyncKey(key.toString('hex'))?.equals(key), true);
    assert.throws(() => new Accounts({ dir, key: Buffer.alloc(16), log: () => undefined }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Telegram chats
// ---------------------------------------------------------------------------

test('a chat is an account\'s only after the check sent there was typed in: ten minutes, five tries, a few a day', () => {
  const r = rig();
  try {
    const owner = r.accounts.create('lan:1');
    const friend = r.accounts.create('inv:friend');
    if (!owner.ok || !friend.ok) throw new Error('no accounts');
    const a = owner.value.account;
    const b = friend.value.account;
    assert.ok(!r.accounts.chatVerified(b.id, '-100200'));
    const started = r.accounts.startCheck(b, '-100200', 'Friends');
    assert.ok(started.ok);
    if (!started.ok) return;
    assert.match(started.value.check, /^\d{6}$/);
    assert.ok(!readFileSync(join(r.dir, b.id, 'chats.json'), 'utf8').includes(started.value.check), 'the check itself is not written down');
    const wrong = started.value.check === '000000' ? '000001' : '000000';
    const miss = r.accounts.confirmCheck(b, '-100200', wrong);
    assert.ok(!miss.ok && miss.code === 'wrong_check');
    assert.ok(!r.accounts.chatVerified(b.id, '-100200'));
    // The right check of another account does not verify it for that account.
    assert.ok(!r.accounts.confirmCheck(a, '-100200', started.value.check).ok);
    const done = r.accounts.confirmCheck(b, '-100200', started.value.check);
    assert.ok(done.ok && done.value.title === 'Friends' && done.value.how === 'check');
    assert.ok(r.accounts.chatVerified(b.id, '-100200'));
    assert.ok(!r.accounts.chatVerified(a.id, '-100200'), 'verified for the account that typed it, and for no other');
    assert.ok(r.make().chatVerified(b.id, '-100200'), 'and it stays after a restart');

    // Five wrong checks end it.
    const second = r.accounts.startCheck(b, '-100300');
    if (!second.ok) throw new Error('no check');
    const bad = second.value.check === '111111' ? '111112' : '111111';
    for (let i = 0; i < 4; i++) assert.equal((r.accounts.confirmCheck(b, '-100300', bad) as { code?: string }).code, 'wrong_check');
    assert.equal((r.accounts.confirmCheck(b, '-100300', bad) as { code?: string }).code, 'no_check');
    assert.equal((r.accounts.confirmCheck(b, '-100300', second.value.check) as { code?: string }).code, 'no_check', 'the right check comes too late');

    // It lasts ten minutes.
    const third = r.accounts.startCheck(b, '-100300');
    if (!third.ok) throw new Error('no check');
    r.clock.now += 10 * 60_000 + 1;
    assert.equal((r.accounts.confirmCheck(b, '-100300', third.value.check) as { code?: string }).code, 'no_check');

    // Three check messages a day to one chat, five a day in all: the bot is not a way to write to people.
    assert.ok(r.accounts.startCheck(b, '-100300').ok);
    const overChat = r.accounts.startCheck(b, '-100300');
    assert.ok(!overChat.ok && overChat.status === 429);
    assert.ok(r.accounts.startCheck(b, '-100400').ok);
    const overDay = r.accounts.startCheck(b, '-100500');
    assert.ok(!overDay.ok && overDay.status === 429);
    r.clock.now += 24 * 3600_000;
    assert.ok(r.accounts.startCheck(b, '-100500').ok, 'the next day there are checks again');

    // The box's default chat cannot even be asked for by another account.
    const taken = r.accounts.startCheck(b, '1234567890');
    assert.ok(!taken.ok && taken.status === 403);
    // A person can let go of a chat; the owner's default chat stays.
    assert.ok(r.accounts.forgetChat(b, '-100200'));
    assert.ok(!r.accounts.chatVerified(b.id, '-100200'));
    assert.ok(!r.accounts.forgetChat(a, '1234567890'));
    assert.ok(r.accounts.chatVerified(a.id, '1234567890'));
  } finally {
    r.drop();
  }
});

// ---------------------------------------------------------------------------
// Images and removal
// ---------------------------------------------------------------------------

test('images belong to who sent them; uploads and new links are counted by the day; a removed account leaves nothing', () => {
  const r = rig({ limits: { uploadsPerDay: 2, linksPerDay: 2 } });
  try {
    const one = r.accounts.create('lan:1');
    const two = r.accounts.create('inv:friend');
    if (!one.ok || !two.ok) throw new Error('no accounts');
    const a = one.value.account;
    const b = two.value.account;
    const id = `${'ab'.repeat(32)}.png`;
    assert.equal(r.accounts.uploadRefusal(a, 1000), null);
    r.accounts.addImage(a, id, 1000, true);
    assert.ok(r.accounts.ownsImage(a.id, id));
    assert.ok(!r.accounts.ownsImage(b.id, id));
    assert.ok(r.accounts.imageKnown(id));
    // The same bytes sent by the other person: now both may read it.
    r.accounts.addImage(b, id, 1000, false);
    assert.ok(r.accounts.ownsImage(b.id, id));
    r.accounts.addImage(a, `${'cd'.repeat(32)}.png`, 1000, true);
    assert.match(r.accounts.uploadRefusal(a, 1000) ?? '', /today/);
    assert.equal(r.accounts.uploadRefusal(b, 1000), null);
    assert.ok(r.accounts.takeLink(a) && r.accounts.takeLink(a) && !r.accounts.takeLink(a));
    r.clock.now += 24 * 3600_000;
    assert.equal(r.accounts.uploadRefusal(a, 1000), null);
    assert.ok(r.accounts.takeLink(a));

    const removed: string[] = [];
    r.accounts.onRemoved((x) => removed.push(x));
    assert.ok(r.accounts.remove(b.id));
    assert.deepEqual(removed, [b.id]);
    assert.equal(r.accounts.get(b.id), null);
    assert.ok(!r.accounts.ownsImage(b.id, id));
    assert.ok(!readdirSync(r.dir).includes(b.id));
    assert.equal(r.make().get(b.id), null);
  } finally {
    r.drop();
  }
});