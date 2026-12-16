import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSleepTime, sleptSince } from './sleep.ts';

test('the last sleep time is read from sysctl, and anything else is no time', () => {
  const rows: [string, number | null][] = [
    ['{ sec = 1797403914, usec = 589452 } Wed Dec 16 01:51:54 2026\n', 1797403914589],
    ['{ sec = 0, usec = 0 } Thu Jan  1 00:00:00 1970\n', null],
    ['', null],
  ];
  for (const [text, want] of rows) assert.equal(parseSleepTime(text), want, text);
});

test('a step slept only when the machine slept after it started; an unknown sleep time never counts', () => {
  const rows: [number | null, boolean][] = [[2000, true], [1000, false], [500, false], [null, false]];
  for (const [at, want] of rows) assert.equal(sleptSince(1000, () => at), want, String(at));
});
