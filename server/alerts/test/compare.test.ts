import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignCloses, recessionMarks, type RecessionPeriod } from '../../../src/shared/compare.ts';

const H = 3_600_000;
const D = 24 * H;
const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const shaded = (marks: number[]) => marks.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);

test('alignCloses: the same grid gives the same bar, a missing bar no point', () => {
  const t0 = day(2026, 11, 2);
  const times = [0, 1, 2, 3, 4].map((i) => t0 + i * H);
  const other = [
    { timestamp: t0, close: 10 },
    { timestamp: t0 + H, close: 11 },
    // no bar at +2h
    { timestamp: t0 + 3 * H, close: 13 },
    { timestamp: t0 + 4 * H, close: 14 },
  ];
  assert.deepEqual(alignCloses(times, other, H), [10, 11, NaN, 13, 14]);
  assert.deepEqual(alignCloses(times, undefined, H), [NaN, NaN, NaN, NaN, NaN]);
  assert.deepEqual(alignCloses(times, [], H), [NaN, NaN, NaN, NaN, NaN]);
  assert.deepEqual(alignCloses([], other, H), []);
});

test('alignCloses: a market that opens at half past takes the later of the two hours it shares, and a weekend stays empty', () => {
  // Chart: a stock's hours, 14:30, 15:30, 16:30 UTC. Other: a coin's hours on the full hour.
  const t0 = day(2026, 11, 2) + 14.5 * H;
  const times = [t0, t0 + H, t0 + 2 * H];
  const other = Array.from({ length: 8 }, (_, i) => ({ timestamp: day(2026, 11, 2) + (12 + i) * H, close: 100 + i }));
  // 14:30 to 15:30 shares half an hour with the bar of 14:00 and half with the bar of 15:00: the later one.
  assert.deepEqual(alignCloses(times, other, H), [103, 104, 105]);

  // Chart: a coin's days over a weekend. Other: a stock's days, none on Saturday and Sunday.
  const fri = day(2026, 11, 6);
  const days = [0, 1, 2, 3].map((i) => fri + i * D);
  const stock = [
    { timestamp: fri, close: 50 },
    { timestamp: fri + 3 * D, close: 53 },
  ];
  assert.deepEqual(alignCloses(days, stock, D), [50, NaN, NaN, 53]);
  // A stock's day stamped at New York's midnight (05:00 UTC) belongs to the coin's day it shares 19 hours with,
  // not to the Saturday it reaches 5 hours into.
  const ny = [
    { timestamp: fri + 5 * H, close: 60 },
    { timestamp: fri + 3 * D + 5 * H, close: 63 },
  ];
  assert.deepEqual(alignCloses(days, ny, D), [60, NaN, NaN, 63]);
  // The other way round: a stock's days as the chart, a coin's days on it. Friday's stock bar takes Friday's coin
  // bar (19 hours shared), not Saturday's (5 hours).
  const stockDays = [fri + 5 * H, fri + 3 * D + 5 * H];
  const coin = [0, 1, 2, 3].map((i) => ({ timestamp: fri + i * D, close: 70 + i }));
  assert.deepEqual(alignCloses(stockDays, coin, D), [70, 73]);
});

test('alignCloses: a live bar of the other symbol that has not opened on the chart yet is not taken early', () => {
  const t0 = day(2026, 11, 2);
  const times = [t0, t0 + H];
  // The chart's new hour is there, the other symbol's is not: the older bar is a bar away, no point yet.
  assert.deepEqual(alignCloses(times, [{ timestamp: t0, close: 7 }], H), [7, NaN]);
});

const RECESSIONS: RecessionPeriod[] = [
  [day(2001, 4, 1), day(2001, 11, 30)],
  [day(2008, 1, 1), day(2009, 6, 30)],
  [day(2020, 3, 1), day(2020, 4, 30)],
];

test('recessionMarks: days are shaded from the first to the last day of a recession, the Friday before stays clear', () => {
  // Trading days from Thursday 27 Feb to Tuesday 3 Mar 2020, then the end of April.
  const times = [day(2020, 2, 27), day(2020, 2, 28), day(2020, 3, 2), day(2020, 3, 3), day(2020, 4, 29), day(2020, 4, 30), day(2020, 5, 1)];
  assert.deepEqual(shaded(recessionMarks(times, RECESSIONS, D)), [2, 3, 4, 5]);
  assert.deepEqual(shaded(recessionMarks(times, [], D)), []);
  assert.deepEqual(shaded(recessionMarks(times, undefined, D)), []);
});

test('recessionMarks: months by their calendar month, wherever the first session falls', () => {
  // Monthly bars stamped with the first session of the month: 3 Feb, 2 Mar, 1 Apr, 1 May 2020.
  const times = [day(2020, 2, 3), day(2020, 3, 2), day(2020, 4, 1), day(2020, 5, 1)];
  assert.deepEqual(shaded(recessionMarks(times, RECESSIONS, 30 * D, 1)), [1, 2]);
  // 2008-01 to 2009-06 is eighteen months.
  const months = Array.from({ length: 30 }, (_, i) => Date.UTC(2007, 6 + i, 2));
  const got = shaded(recessionMarks(months, RECESSIONS, 30 * D, 1));
  assert.equal(got.length, 18);
  assert.equal(new Date(months[got[0]]).toISOString().slice(0, 7), '2008-01');
  assert.equal(new Date(months[got[17]]).toISOString().slice(0, 7), '2009-06');
});

test('recessionMarks: a week needs half of it in the recession, a quarter or a year half a month', () => {
  // Weeks from Monday: 24 Feb (one Sunday in March: clear), 2 Mar, 27 Apr (four days of April: shaded), 4 May.
  const weeks = [day(2020, 2, 24), day(2020, 3, 2), day(2020, 4, 27), day(2020, 5, 4)];
  assert.deepEqual(shaded(recessionMarks(weeks, RECESSIONS, 7 * D)), [1, 2]);
  // Quarters: Q4 2019, Q1 2020 (March), Q2 2020 (April), Q3 2020.
  const quarters = [day(2019, 10, 1), day(2020, 1, 2), day(2020, 4, 1), day(2020, 7, 1)];
  assert.deepEqual(shaded(recessionMarks(quarters, RECESSIONS, 91 * D, 3)), [1, 2]);
  // Years: 2000 clear, 2001, 2002 clear, 2007 clear, 2008, 2009, 2010 clear, 2019 clear, 2020, 2021 clear.
  const years = [2000, 2001, 2002, 2007, 2008, 2009, 2010, 2019, 2020, 2021];
  const marks = recessionMarks(years.map((y) => day(y, 1, 2)), RECESSIONS, 365 * D, 12);
  assert.deepEqual(shaded(marks).map((i) => years[i]), [2001, 2008, 2009, 2020]);
});

test('recessionMarks: a recession that still runs shades up to the last bar, hours included', () => {
  const open: RecessionPeriod[] = [[day(2026, 9, 1), null]];
  const hours = [day(2026, 8, 31) + 23 * H, day(2026, 9, 1), day(2026, 9, 1) + H, day(2026, 11, 18)];
  assert.deepEqual(shaded(recessionMarks(hours, open, H)), [1, 2, 3]);
});
