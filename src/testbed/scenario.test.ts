import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchOf, checkEvents, day, expectLines, titleOf, type Step } from './scenario.ts';
import type { PollEvent } from '../poll/types.ts';

const s = day(4);

test('day: every file is under testbed/ and names the run, steps keep their order at both speeds, and CI has time between the bad and the fixed push', () => {
  for (const st of s.steps) {
    const a = st.action;
    if (a.kind === 'open' || a.kind === 'push') for (const f of [a.file, ...(a.kind === 'open' && a.baseFile ? [a.baseFile] : [])]) assert.match(f.path, /^testbed\/day-4-[\w.-]+$/);
    assert.ok(s.parts.some((p) => p.id === a.part), a.part);
  }
  for (const speed of ['real', 'fast'] as const) {
    const at = s.steps.map((st) => st.at[speed]);
    assert.deepEqual(at, [...at].sort((x, y) => x - y), speed);
  }
  const pushes = s.steps.filter((st) => st.action.kind === 'push');
  assert.ok((pushes[1]?.at.fast ?? 0) - (pushes[0]?.at.fast ?? 0) >= 3);
  assert.equal(branchOf('agent/testbed-', 4, 'work'), 'agent/testbed-day-4-work');
});

const step = (expect: Step['expect']): Step => ({ at: { real: 0, fast: 0 }, say: '', action: { kind: 'close', part: 'ask' }, expect });
const ctx = { subject: 'me/mine#7 testbed: day 4 work', idleMinutes: 10, chat: true, stalledHours: 24 };

test('expected lines: a notifying event names the Mac, chat while away and the desk; bot comments, closes and stalled stay on the desk', () => {
  const cases: [Step['expect'], boolean, RegExp[]][] = [
    [[{ type: 'ci_failed' }], true, [/^Mac notification, once the checks finish: "Checks failed: me\/mine#7/, /^Chat: the same, only if you are away .*idle 10 minutes/, /^Desk: "Checks failed/]],
    [[{ type: 'conflict' }], false, [/^Mac notification, once GitHub/, /^Chat: not set up/, /^Desk:/]],
    [[{ type: 'review_comment', bots: true }], true, [/^Desk only \(bots only\): "New comments: .*No notification, no chat/]],
    [[{ type: 'closed' }], true, [/^Desk only: "Closed: /]],
    [[{ type: 'stalled', later: true }], true, [/^After 24 quiet hours .*desk only: "Waiting on review/]],
    [[], true, [/^No alert expected/]],
  ];
  for (const [expect, chat, want] of cases) {
    const lines = expectLines(step(expect), { ...ctx, chat });
    assert.equal(lines.length, want.length, JSON.stringify(expect));
    want.forEach((re, i) => assert.match(lines[i] ?? '', re));
  }
});

const ev = (type: PollEvent['type'], repo: string, title: string | null, number: number | null = 1): PollEvent => ({ id: `${repo}:${type}:${title}`, type, at: '2026-12-14T10:00:00Z', repo, number, url: null, title, role: 'mine', detail: {} });

test('check: events are matched by repo and run title (your PR by number); stalled is not due before its time; the review step is skipped without --pr', () => {
  const events = [ev('review_requested', 'me/theirs', titleOf(4, 'ask')), ev('review_requested', 'me/mine', titleOf(4, 'quiet')), ev('ci_failed', 'me/mine', titleOf(4, 'work')), ev('ci_passed', 'me/mine', titleOf(3, 'work')), ev('changes_requested', 'me/mine', 'mine', 9)];
  const at = (now: string, yours: number | null) => checkEvents(s, 4, events, { mine: 'me/mine', theirs: 'me/theirs', yours, now: new Date(now), stalledDue: new Date('2026-12-15T10:00:00Z') });
  const early = at('2026-12-14T12:00:00Z', null);
  const result = (rows: typeof early, part: string, type: string) => rows.find((r) => r.part === part && r.type === type)?.result;
  assert.equal(result(early, 'ask', 'review_requested'), 'seen');
  assert.equal(result(early, 'work', 'ci_failed'), 'seen');
  assert.equal(result(early, 'work', 'ci_passed'), 'missing', 'run 3 is another run');
  assert.equal(result(early, 'quiet', 'stalled'), 'not due');
  assert.equal(result(early, 'yours', 'changes_requested'), 'skipped');
  const late = at('2026-12-15T11:00:00Z', 9);
  assert.equal(result(late, 'quiet', 'stalled'), 'missing');
  assert.equal(result(late, 'yours', 'changes_requested'), 'seen');
});
