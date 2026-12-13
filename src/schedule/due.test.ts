import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../settings.ts';
import { intervalMinutes, isDue, missedWindow } from './due.ts';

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
