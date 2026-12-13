import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRuns } from '../poll/state.ts';
import { HANDED_LOCK, LOCK_LIMIT_MS, handedBy, withLock } from './lock.ts';

const NOW = new Date('2026-01-05T10:00:00Z');
const OTHER = 99999;
const state = () => mkdtempSync(join(tmpdir(), 'vig-crew-lock-'));
const hold = (dir: string, since: Date, pid = OTHER, name = 'lock.json') => writeFileSync(join(dir, name), JSON.stringify({ pid, since: since.toISOString() }));
const said = (dir: string) => readRuns(dir).map((r) => r.message ?? '');

test('a run holds the lock while it works and gives it back after, even when it throws', async () => {
  const dir = state();
  assert.equal(await withLock(dir, 'poll', NOW, () => existsSync(join(dir, 'lock.json')), { handedBy: null }), true);
  await assert.rejects(withLock(dir, 'poll', NOW, () => { throw new Error('boom'); }, { handedBy: null }), /boom/);
  assert.equal(existsSync(join(dir, 'lock.json')), false);
});

test('a lock held by a live run stops a second start, which says so; one left behind is broken and reported', async () => {
  const rows: [string, Date, boolean, unknown, RegExp][] = [
    ['held by a live run', NOW, true, 'held', /poll did not start: another run \(process 99999\) holds the lock/],
    ['its process is gone', NOW, false, 'ran', /broke a lock left by process 99999/],
    ['older than its limit', new Date(NOW.getTime() - LOCK_LIMIT_MS - 1), true, 'ran', /broke a lock left by process 99999/],
  ];
  for (const [name, since, live, result, message] of rows) {
    const dir = state();
    hold(dir, since);
    assert.equal(await withLock(dir, 'poll', NOW, () => 'ran', { alive: () => live, handedBy: null }), result, name);
    assert.match(said(dir)[0] ?? '', message, name);
  }
});

test('a stale lock is not broken while another start breaks it, nor once another start has taken it', async () => {
  const busy = state();
  hold(busy, NOW);
  hold(busy, NOW, 4242, 'lock.breaking');
  assert.equal(await withLock(busy, 'poll', NOW, () => 'ran', { alive: (pid) => pid === 4242, handedBy: null }), 'held');
  const retaken = state();
  hold(retaken, NOW);
  // While this start judges the old lock, another start breaks it and takes it.
  const alive = (pid: number) => (pid === OTHER ? (hold(retaken, NOW, 4242), false) : true);
  assert.equal(await withLock(retaken, 'poll', NOW, () => 'ran', { alive, handedBy: null }), 'held');
  assert.match(said(retaken)[0] ?? '', /\(process 4242\) holds the lock/);
});

test('a step runs under the lock its tick handed down, and only that tick', async () => {
  const dir = state();
  hold(dir, NOW, 4242);
  assert.equal(await withLock(dir, 'poll', NOW, () => 'ran', { alive: () => true, handedBy: 4242 }), 'ran');
  assert.equal(existsSync(join(dir, 'lock.json')), true, 'the tick still holds it');
  assert.equal(await withLock(dir, 'poll', NOW, () => 'ran', { alive: () => true, handedBy: 7 }), 'held');
  assert.deepEqual([handedBy({ [HANDED_LOCK]: '4242' }, 4242), handedBy({ [HANDED_LOCK]: '4242' }, 7), handedBy({}, 4242)], [4242, null, null]);
});
