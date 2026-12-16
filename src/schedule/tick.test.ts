import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSettings } from '../settings.ts';
import type { RunRecord } from '../poll/types.ts';
import { HANDED_LOCK } from './lock.ts';
import { runTick } from './tick.ts';
import type { StepEnd, TickResult } from './tick.ts';

/** Monday at 10:00 local: day hours, a 5-minute interval. */
const NOW = new Date(2026, 0, 5, 10, 0);
const minutesAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();

function harness(lastPollMinutesAgo: number | null, ends: Partial<Record<'poll' | 'notify', StepEnd>> = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'vig-crew-tick-'));
  if (lastPollMinutesAgo !== null) writeFileSync(join(stateDir, 'runs.jsonl'), `${JSON.stringify({ lane: 'poll', at: minutesAgo(lastPollMinutesAgo), ms: 1, result: 'ok', repos: [], events: 0, dropped: 0 })}\n`);
  const ran: string[] = [];
  const settings = parseSettings({ who: { login: 'me' }, state: { dir: stateDir }, watch: { repos: ['a/b'] } });
  const tick = async (): Promise<Exclude<TickResult, 'held'>> => {
    const r = await runTick({ settings, stateDir, now: () => NOW, run: (step) => (ran.push(step), ends[step] ?? 'ok') });
    assert.notEqual(r, 'held');
    return r as Exclude<TickResult, 'held'>; // checked just above
  };
  const lines = (): RunRecord[] => readFileSync(join(stateDir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as RunRecord);
  return { ran, tick, lines, stateDir, settings };
}

test('a tick polls only when due, and always redraws through notify', async () => {
  const rows: [string, number | null, string[]][] = [['first tick', null, ['poll', 'notify']], ['poll 2 minutes ago', 2, ['notify']], ['poll 5 minutes ago', 5, ['poll', 'notify']]];
  for (const [name, ago, steps] of rows) {
    const h = harness(ago);
    await h.tick();
    assert.deepEqual(h.ran, steps, name);
  }
});

test('a gap longer than twice the interval is recorded once, as a missed window from the last poll', async () => {
  const h = harness(40);
  assert.equal((await h.tick()).missed, true);
  const gap = h.lines().filter((l) => l.lane === 'schedule');
  assert.deepEqual(gap.map((l) => [l.reason, l.since]), [['missed_window', minutesAgo(40)]]);
  assert.equal((await harness(9).tick()).missed, false);
});

test('a step past its time limit is recorded as could not run, or as slept when the Mac slept during it', async () => {
  const rows: [StepEnd, string, string][] = [
    ['timed_out', 'time_limit', 'notify passed its 2-minute limit and was stopped'],
    ['slept', 'slept', 'notify was stopped at its limit after the Mac slept during it'],
  ];
  for (const [end, reason, message] of rows) {
    const poll = harness(null, { poll: end });
    await poll.tick();
    assert.deepEqual(poll.lines().map((l) => [l.lane, l.reason]), [['poll', reason]]);
    const notify = harness(2, { notify: end });
    await notify.tick();
    assert.deepEqual(notify.lines().slice(1).map((l) => [l.lane, l.reason, l.message]), [['schedule', reason, message]]);
  }
});

test('a tick that finds the lock held runs nothing and says so', async () => {
  const h = harness(40);
  writeFileSync(join(h.stateDir, 'lock.json'), JSON.stringify({ pid: process.ppid, since: NOW.toISOString() }));
  // Even with a hand-down meant for a step in the environment, a tick takes its own lock.
  process.env[HANDED_LOCK] = String(process.ppid);
  const r = await runTick({ settings: h.settings, stateDir: h.stateDir, now: () => NOW, run: (step) => (h.ran.push(step), 'ok'), lock: { alive: () => true } }).finally(() => delete process.env[HANDED_LOCK]);
  assert.equal(r, 'held');
  assert.deepEqual(h.ran, []);
  assert.deepEqual(h.lines().map((l) => l.lane), ['poll'], 'no missed window yet: the next tick that runs records it');
});
