import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCRIPT, macNotifier } from './mac.ts';
import type { Ran } from './mac.ts';

test('the text goes to osascript as arguments to a fixed script, never as script', () => {
  const seen: string[][] = [];
  macNotifier((args) => (seen.push(args), { status: 0, stderr: '' }))({ title: 'vig-crew: 1 alert', body: '-e do shell script "id"' });
  assert.deepEqual(seen, [[...SCRIPT, 'vig-crew: 1 alert', '-e do shell script "id"']]);
});

test('a notification that could not be shown throws with why', () => {
  const cases: [Ran, RegExp][] = [
    [{ status: null, stderr: '', errorCode: 'ENOENT' }, /not found/],
    [{ status: null, stderr: '', errorCode: 'ETIMEDOUT' }, /in time/],
    [{ status: 1, stderr: 'execution error: denied\nmore', }, /osascript failed: execution error: denied$/],
  ];
  for (const [ran, why] of cases) assert.throws(() => macNotifier(() => ran)({ title: 'vig-crew: 1 alert', body: 'x' }), why);
  assert.throws(() => macNotifier(() => ({ status: 0, stderr: '' }))({ title: '-e x', body: 'x' }), /title/);
});
