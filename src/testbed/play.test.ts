import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fake } from './fixtures.ts';
import { check, play } from './play.ts';
import { titleOf } from './scenario.ts';
import type { PollEvent } from '../poll/types.ts';

const verbs = (t: ReturnType<typeof fake>) => t.calls.filter((c) => c.file === '/inst/agent-git').map((c) => [c.args[0], c.args[1], c.args.includes('--reviewer') ? 'asks' : '', c.args[c.args.indexOf('--repo') + 1]].filter(Boolean).join(' '));

test('play --fast: every step goes through agent-git in order at its minute, only the review asks for the owner, and nothing is left in the outbox', async () => {
  const t = fake({ refs: 'refs/heads/agent/testbed-day-2-work\nrefs/heads/agent/testbed-comment-7\n' });
  assert.equal(await play('day', { fast: true, pr: null }, t.run), 0);
  assert.deepEqual(verbs(t), [
    'push agent/testbed-day-3-ask me/theirs',
    'pr main asks me/theirs',
    'push agent/testbed-day-3-quiet me/mine',
    'pr main asks me/mine',
    'push agent/testbed-day-3-work me/mine',
    'pr main me/mine',
    'pr-comment 12 me/mine',
    'push agent/testbed-day-3-work me/mine',
    'push agent/testbed-day-3-work me/mine',
    'push agent/testbed-day-3-conflict-base me/mine',
    'push agent/testbed-day-3-conflict me/mine',
    'pr agent/testbed-day-3-conflict-base me/mine',
    'pr-close 12 me/theirs',
  ]);
  const bundles = t.agent('push').map((c) => c.args[c.args.indexOf('--bundle') + 1]);
  assert.equal(new Set(bundles).size, bundles.length, 'a later push to a branch hands over a new file');
  assert.equal(t.slept.reduce((a, b) => a + b, 0), 10 * 60_000);
  assert.match(t.out(), /8\/9 .*: skipped, no --pr/);
  assert.match(t.out(), /Mac notification: "Review requested: me\/theirs#12 testbed: day 3 ask"/);
  assert.deepEqual(t.outbox(), []);
});

test('play --pr: the review step needs your own open PR, and then requests changes on it', async () => {
  const theirs = fake({ prView: { author: { login: 'someone' }, state: 'OPEN' } });
  await assert.rejects(play('day', { fast: true, pr: 9 }, theirs.run), /must be open and opened by Me/);
  assert.deepEqual(theirs.agent('push'), []);
  const yours = fake();
  await play('day', { fast: true, pr: 9 }, yours.run);
  assert.deepEqual(yours.agent('review').map((c) => c.args.slice(0, 4)), [['review', '9', '--event', 'request-changes']]);
});

test('play: a failure part way says how to clean up and still removes the clone and outbox files; an unknown scenario is refused', async () => {
  const t = fake({ agent: (args) => (args[0] === 'pr-comment' ? { code: 2, stderr: 'refused: no\n' } : undefined) });
  await assert.rejects(play('day', { fast: true, pr: null }, t.run), /agent-git pr-comment refused/);
  assert.match(t.out(), /npm run testbed -- down/);
  assert.deepEqual(t.outbox(), []);
  assert.ok(t.removed.includes('/tmp/tb'));
  await assert.rejects(play('night', { fast: true, pr: null }, fake().run), /no such scenario: night/);
});

test('check: exit 0 while only stalled is outstanding and not yet due, 1 when an event is missing', async () => {
  const ev = (type: PollEvent['type'], repo: string, part: string): PollEvent => ({ id: `${type}${part}`, type, at: '2026-12-13T00:01:00Z', repo, number: 1, url: null, title: titleOf(3, part), role: null, detail: {} });
  const all = [ev('review_requested', 'me/theirs', 'ask'), ev('closed', 'me/theirs', 'ask'), ev('review_requested', 'me/mine', 'quiet'), ev('review_comment', 'me/mine', 'work'), ev('ci_failed', 'me/mine', 'work'), ev('ci_passed', 'me/mine', 'work'), ev('conflict', 'me/mine', 'conflict')];
  const t = fake({ prs: { 'me/mine': [{ number: 5, title: titleOf(3, 'quiet'), url: '', updatedAt: '2026-12-12T12:00:00Z', headRefName: 'agent/testbed-day-3-quiet' }] } });
  assert.equal(await check('day', 3, null, all, t.run), 0);
  assert.match(t.out(), /not due +quiet +stalled \(due from 2026-12-13T12:00:00.000Z\)/);
  assert.equal(await check('day', 3, null, all.slice(1), fake().run), 1);
});
