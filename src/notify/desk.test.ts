import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../settings.ts';
import { ME, REPO, snapshot } from '../poll/fixtures.ts';
import type { PollEvent, PrSnapshot, RunRecord } from '../poll/types.ts';
import { buildDesk, doneSince, escapeMd, itemText, local, renderDesk, renderDeskModel } from './desk.ts';
import type { DeskInput } from './desk.ts';
import { event, settingsFor } from './fixtures.ts';

/** Local times, so the tests hold in any time zone. Monday 2026-01-05. */
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 0, day, hour, minute);
const iso = (day: number, hour: number): string => at(day, hour).toISOString();

const desk = (over: Partial<DeskInput> = {}): string =>
  renderDesk({ now: at(6, 9), settings: settingsFor('/state'), snapshots: [], events: [], runs: [], poll: { firstRead: {}, away: {}, outages: {}, agents: {} }, notify: { handled: [], mac: { failure: null, unsent: [] }, chat: { failure: null, unsent: [] }, awayCheck: null }, ...over });

const section = (text: string, title: string): string => text.split(`## ${title}\n`)[1]?.split('\n## ')[0] ?? '';

test('done counts from the evening before the current day began', () => {
  const cases: [string, Date, Date][] = [
    ['before the day starts', at(6, 7), at(4, 19)],
    ['during the day', at(6, 9), at(5, 19)],
    ['in the evening', at(6, 21), at(5, 19)],
  ];
  for (const [name, now, since] of cases) assert.equal(local(doneSince(now, { start: 8, end: 19 })), local(since), name);
});

test('the first desk of the day shows what finished overnight, newest first, and not what came before', () => {
  const events = [event('merged', { id: 'm', at: iso(5, 23) }), event('ci_passed', { id: 'p', at: iso(6, 8) }), event('approved', { id: 'old', at: iso(5, 18) })];
  const done = section(desk({ now: at(6, 8, 30), events }), 'Done');
  assert.match(done, /Checks passed: .*\n- Merged: /);
  assert.doesNotMatch(done, /Approved/);
});

test('every kind that finishes work, and every kind the RFC keeps off notifications, reaches the desk', () => {
  const botSaid = { id: 'C_1', author: 'ci-bot', bot: true, at: '2026-01-05T09:30:00Z', url: 'https://example.test/c/1' };
  const stalled = snapshot({ requests: [{ id: 'RR_1', reviewer: 'reviewer-a', kind: 'user' }], stalledAt: '2026-01-05T09:00:00Z', comments: [botSaid] });
  const text = desk({ snapshots: [stalled], events: ['ci_passed', 'merged', 'closed', 'approved'].map((t) => event(t as 'merged', { id: t, at: iso(6, 8) })) });
  for (const label of ['Checks passed', 'Merged', 'Closed', 'Approved', 'Waiting on review since', 'New comments']) assert.match(text, new RegExp(`- ${label}`), label);
  assert.match(text, /ci-bot, bots only/);
});

const said = (author: string, at: string) => ({ id: `C_${author}_${at}`, author, bot: false, at, url: `https://example.test/c/${author}` });

test('to do shows what stands now on each kept PR, however old, and nothing that has moved on', () => {
  const rows: [string, Partial<PrSnapshot>, string | null][] = [
    ['checks failing', { ci: { state: 'failure', failing: ['check'] } }, 'Checks failed'],
    ['changes requested', { decision: 'changes_requested' }, 'Changes requested'],
    ['a conflict', { mergeable: 'conflicting' }, 'Conflict'],
    ['a stall moved on by a new update', { requests: [{ id: 'RR_1', reviewer: 'reviewer-a', kind: 'user' }], stalledAt: '2026-01-04T09:00:00Z' }, null],
    ['asked to review', { role: 'requested', author: 'someone-else', requests: [{ id: 'RR_2', reviewer: ME.login, kind: 'user' }] }, 'Review requested'],
    ['a request since withdrawn', { role: 'requested', author: 'someone-else', requests: [] }, null],
    ['merged since', { state: 'merged', ci: { state: 'failure', failing: [] } }, null],
    ['in a repo no longer watched', { repo: 'example-org/other', ci: { state: 'failure', failing: [] } }, null],
    ['a comment not yet answered', { comments: [said('reviewer-a', '2026-01-02T09:00:00Z')] }, 'New comments'],
    ['a comment the owner answered', { comments: [said('reviewer-a', '2026-01-02T09:00:00Z'), said(ME.login, '2026-01-02T10:00:00Z')] }, null],
  ];
  for (const [name, over, label] of rows) {
    const todo = section(desk({ snapshots: [snapshot(over)] }), 'To do');
    const url = label === 'New comments' ? 'https://example.test/c/reviewer-a' : 'https://example.test/example-org/app/pull/1';
    const tail = label === 'New comments' ? ' (reviewer-a)' : '';
    assert.equal(todo.trim(), label ? `- ${label}: [${REPO}\\#1 Fix date picker overflow](${url})${tail}` : '- Nothing waiting.', name);
  }
});

test('the detail block is always there, and says what did not run and when the last good poll was', () => {
  const run = (result: 'ok' | 'could_not_run', hour: number): RunRecord => ({ lane: 'poll', at: iso(6, hour), ms: 1, result, ...(result === 'ok' ? {} : { reason: 'network' as const }), repos: [], events: 0, dropped: 0 });
  const empty = desk();
  for (const line of ['- Did not run: nothing', '- Schedule: nothing missed', '- Fallbacks: none', '- Cost: no model calls', '- Last good poll: never', '- Last poll: never']) assert.ok(empty.includes(line), line);
  const broken = desk({
    runs: [run('ok', 7), run('could_not_run', 8)],
    poll: { firstRead: {}, away: {}, agents: {}, outages: { '*': { reason: 'signed_out', since: iso(6, 8) }, [REPO]: { reason: 'network', since: iso(6, 7) } } },
    notify: { handled: [], mac: { failure: { message: 'osascript failed: denied', since: iso(6, 8) }, unsent: ['a', 'b'] }, chat: { failure: { message: 'chat: Slack answered 404', since: iso(6, 8) }, unsent: [] }, awayCheck: { message: 'ioreg gave no idle time', since: iso(6, 8) } },
  });
  assert.match(broken, /- Did not run:\n {2}- poll: signed_out, since .* \(\[log\]\(events\.jsonl\)\)\n {2}- example-org\/app: network, since .*\n {2}- Mac notification: osascript failed: denied, since .*; 2 not sent yet, tried again next run\n {2}- Chat: chat: Slack answered 404, since [^;\n]*\n {2}- Away check: ioreg gave no idle time, since .*; chat was sent anyway\n/);
  const gaps = desk({ runs: [run('ok', 8), { lane: 'schedule', at: iso(6, 8), ms: 0, result: 'could_not_run', reason: 'missed_window', since: iso(5, 23), repos: [], events: 0, dropped: 0 }] });
  assert.match(gaps, new RegExp(`- Schedule:\\n {2}- ${local(at(6, 8))}: missed window, no poll from ${local(at(5, 23))}\\n`));
  assert.match(broken, new RegExp(`- Last good poll: ${local(at(6, 7))}\n- Last poll: ${local(at(6, 8))}, could not run \\(network\\) \\(\\[log\\]\\(runs\\.jsonl\\)\\)`));
});

test('a title or link full of Markdown, HTML or script renders as plain text', () => {
  const hostile = '](javascript:alert(1)) <script>x</script> **bold** `code` # head\nnext &lt;b&gt; \u202eevil';
  const e: PollEvent = event('merged', { id: 'h', at: iso(6, 8), title: hostile, url: 'javascript:alert(1)' });
  const done = section(desk({ events: [e] }), 'Done');
  // Each must be gone or escaped: a backslash before it makes Markdown show it as text.
  for (const raw of [/(^|[^\\])<script/, /[^\\]\]\(javascript/, /[^\\]\*\*bold/, /(^|[^\\])&lt;/, /\u202e/]) assert.doesNotMatch(done, raw);
  assert.equal(done.split('\n').filter((l) => l.startsWith('- ')).length, 1);
  assert.equal(escapeMd('a_b*c[d]<e>'), 'a\\_b\\*c\\[d\\]\\<e\\>');
});

test("an agent's PR that asks for the owner's review is on the desk as a review request", () => {
  const repo = `${ME.login}/app`;
  const settings = parseSettings({ who: { ...ME, agents: [{ login: 'my-agents', repos: [repo] }] }, state: { dir: '/state' }, watch: { repos: [repo] } });
  const agentPr = { repo, author: 'my-agents', authorBot: true };
  const asked = snapshot({ ...agentPr, requests: [{ id: 'RR_2', reviewer: ME.login, kind: 'user' }] });
  assert.match(section(desk({ settings, snapshots: [asked] }), 'To do'), /- Review requested: /);
  assert.match(section(desk({ settings, snapshots: [snapshot({ ...agentPr })] }), 'To do'), /Nothing waiting/);
  const removed = parseSettings({ who: ME, state: { dir: '/state' }, watch: { repos: [repo] } });
  assert.match(section(desk({ settings: removed, snapshots: [asked] }), 'To do'), /- Review requested: /, 'agent removed from settings');
});

const inputOf = (over: Partial<DeskInput> = {}): DeskInput => ({ now: at(6, 9), settings: settingsFor('/state'), snapshots: [], events: [], runs: [], poll: { firstRead: {}, away: {}, outages: {}, agents: {} }, notify: { handled: [], mac: { failure: null, unsent: [] }, chat: { failure: null, unsent: [] }, awayCheck: null }, ...over });

test('the model carries each item with its kind, repo, number, title and url, and desk.md is drawn from it', () => {
  const pr = snapshot({ ci: { state: 'failure', failing: ['check'] }, comments: [said('reviewer-a', '2026-01-05T09:30:00Z')] });
  const input = inputOf({ snapshots: [pr], events: [event('merged', { id: 'm', at: iso(6, 8), number: 7, title: 'Ship it', url: 'https://github.com/example-org/app/pull/7' })] });
  const model = buildDesk(input);
  assert.equal(model.drawnAt, at(6, 9).toISOString());
  assert.deepEqual(model.done.map((i) => [i.kind, i.repo, i.number, i.title, i.url]), [['merged', REPO, 7, 'Ship it', 'https://github.com/example-org/app/pull/7']]);
  assert.deepEqual(model.todo.map((i) => [i.kind, i.label, i.repo, i.number, i.title]), [['ci_failed', 'Checks failed', pr.repo, pr.number, pr.title], ['review_comment', 'New comments', pr.repo, pr.number, pr.title]]);
  assert.deepEqual(model.todo[1]?.by, ['reviewer-a']);
  assert.deepEqual(model.decisions, []);
  assert.equal(model.detail.lastPoll, null);
  assert.equal(renderDeskModel(model), renderDesk(input));
  assert.equal(itemText({ ...model.done[0]!, number: null, title: '' }), `${REPO}#?`);
});

test('a to-do item says when it began to wait, for a screen that orders by age; a done item does not', () => {
  const review = { id: 'R_1', author: 'reviewer-a', bot: false, state: 'CHANGES_REQUESTED', at: '2026-01-03T10:00:00Z', url: 'https://example.test/r/1' };
  const rows: [string, Partial<PrSnapshot>, string, string][] = [
    ['failed checks: the PR last changed', { ci: { state: 'failure', failing: ['check'] }, updatedAt: '2026-01-04T08:00:00Z' }, 'ci_failed', '2026-01-04T08:00:00Z'],
    ['changes requested: the review', { decision: 'changes_requested', reviews: [review], updatedAt: '2026-01-04T08:00:00Z' }, 'changes_requested', review.at],
    ['a comment: the first one not yet answered', { comments: [said('reviewer-a', '2026-01-02T09:00:00Z'), said('reviewer-b', '2026-01-03T09:00:00Z')] }, 'review_comment', '2026-01-02T09:00:00Z'],
    ['a stall: when it began', { requests: [{ id: 'RR_1', reviewer: 'reviewer-a', kind: 'user' }], stalledAt: '2026-01-05T09:00:00Z', updatedAt: '2026-01-05T09:00:00Z' }, 'stalled', '2026-01-05T09:00:00Z'],
  ];
  for (const [name, over, kind, want] of rows) assert.equal(buildDesk(inputOf({ snapshots: [snapshot(over)] })).todo.find((i) => i.kind === kind)?.waitingSince, want, name);
  assert.equal(buildDesk(inputOf({ events: [event('merged', { id: 'm', at: iso(6, 8) })] })).done[0]?.waitingSince, null);
});

test('the detail facts reach the model: what did not run, missed windows, the last polls', () => {
  const poll = { firstRead: {}, away: {}, agents: {}, outages: { '*': { reason: 'signed_out' as const, since: iso(6, 8) } } };
  const ran: RunRecord = { lane: 'poll', at: iso(6, 7), ms: 1, result: 'ok', repos: [], events: 0, dropped: 0 };
  const missed: RunRecord = { lane: 'schedule', at: iso(6, 8), ms: 0, result: 'could_not_run', reason: 'missed_window', since: iso(5, 23), repos: [], events: 0, dropped: 0 };
  const { detail } = buildDesk(inputOf({ poll, runs: [ran, missed] }));
  assert.deepEqual(detail.didNotRun, [{ kind: 'outage', what: 'poll', message: 'signed_out', since: iso(6, 8) }]);
  assert.equal(detail.schedule[0]?.message, `missed window, no poll from ${local(at(5, 23))}`);
  assert.deepEqual([detail.lastGoodPoll, detail.lastPoll], [iso(6, 7), { at: iso(6, 7), ok: true, reason: null }]);
});
