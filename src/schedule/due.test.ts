import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../settings.ts';
import { fastPolling, intervalMinutes, isDue, missedWindow } from './due.ts';

const watch = parseSettings({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] } }).watch;
/** Local times, so the tests hold in any time zone. */
const at = (hour: number, minute = 0): Date => new Date(2026, 0, 5, hour, minute);

test('day hours poll every 5 minutes and the rest every 30', () => {
  const rows: [Date, number][] = [[at(7, 59), 30], [at(8), 5], [at(18, 59), 5], [at(19), 30]];
  for (const [now, minutes] of rows) assert.equal(intervalMinutes(now, watch), minutes, now.toString());
});

test('a poll is due on the first tick, and once its interval has passed, give or take a tick fired early', () => {
  const rows: [Date | null, Date, boolean][] = [
    [null, at(9), true],
    [at(9), at(9, 4), false],
    [new Date(at(9).getTime() + 20_000), at(9, 5), true],
    [at(9), at(9, 5), true],
    [at(9, 30), at(9), true],
  ];
  for (const [last, now, due] of rows) assert.equal(isDue(last, now, 5, 60), due, `${last} -> ${now}`);
  // A 10-second tick gets 5 seconds of grace, not 30: a 1-minute poll does not run at 30 seconds.
  assert.deepEqual([isDue(at(9), new Date(at(9).getTime() + 30_000), 1, 10), isDue(at(9), new Date(at(9).getTime() + 55_000), 1, 10)], [false, true]);
});

test('a gap longer than twice the interval is a missed window, and the switch between night and day is not', () => {
  const rows: [Date | null, Date, boolean][] = [
    [null, at(9), false],
    [at(9), at(9, 10), false],
    [at(9), at(9, 11), true],
    [at(7, 35), at(8), false],
    [at(18, 58), at(19, 28), false],
    [at(2), at(9), true],
  ];
  for (const [last, now, missed] of rows) assert.equal(missedWindow(last, now, watch), missed, `${last} -> ${now}`);
});

test('fast polling polls every minute until its time and the normal values apply again after it, with no write', () => {
  const fast = { ...watch, fastPollUntil: at(10).toISOString() };
  const rows: [Date, number][] = [[at(9, 59), 1], [at(10), 5], [at(10, 1), 5], [at(2), 1]];
  for (const [now, minutes] of rows) assert.equal(intervalMinutes(now, fast), minutes, now.toString());
  // At night it is 30 normally, and 1 while fast; the same clock, the same file.
  assert.equal(intervalMinutes(at(2), { ...fast, fastPollUntil: at(3).toISOString() }), 1);
  assert.equal(intervalMinutes(at(3), { ...fast, fastPollUntil: at(3).toISOString() }), 30);
  assert.deepEqual([fastPolling(at(9), fast), fastPolling(at(10), fast), fastPolling(at(9), watch)], [true, false, false]);
  // A poll a minute ago is due while fast, not due at the day's 5 minutes.
  assert.deepEqual([isDue(at(9, 58), at(9, 59), intervalMinutes(at(9, 59), fast), 60), isDue(at(10, 1), at(10, 2), intervalMinutes(at(10, 2), fast), 60)], [true, false]);
});

test('fast polling is no missed window: a poll made before it began, or a slow tick, is not a gap', () => {
  const fast = { ...watch, fastPollUntil: at(3).toISOString() };
  // Last poll 02:00 at night, fast switched on at 02:20; and day: 09:55 then fast at 09:58.
  assert.equal(missedWindow(at(2), at(2, 20), fast), false);
  assert.equal(missedWindow(at(9, 55), at(9, 58), { ...watch, fastPollUntil: at(11).toISOString() }), false);
  // A 5-minute tick while fast: the interval is the tick, and the gap between ticks is no miss.
  const slow = { ...watch, fastPollUntil: at(11).toISOString() };
  assert.equal(intervalMinutes(at(10, 5), slow, 300), 5);
  assert.equal(intervalMinutes(at(10, 5), slow, 30), 1);
  assert.equal(missedWindow(at(10), at(10, 5), slow), false);
  // A real miss is still one.
  assert.equal(missedWindow(at(2), at(9), fast), true);
});
