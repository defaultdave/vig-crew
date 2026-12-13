import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step } from './events.ts';
import type { AgentRule } from '../settings.ts';
import { roleOf } from './observe.ts';
import type { StepContext } from './events.ts';
import { ME, T0, observed, snapshot } from './fixtures.ts';
import { EVENT_TYPES } from './types.ts';
import type { Observed, PrSnapshot, Review, Role } from './types.ts';

const LATER = '2026-01-05T10:00:00Z';
const ctx = (over: Partial<StepContext> = {}): StepContext => ({ me: ME, at: LATER, stalledHours: 24, baseline: false, ...over });
const review = (id: string, state: string, author = 'reviewer-a'): Review => ({ id, author, bot: false, state, at: LATER, url: `https://example.test/r/${id}` });
const askMe = { id: 'RR_1', reviewer: ME.login, kind: 'user' as const };
const askOther = { id: 'RR_2', reviewer: 'reviewer-a', kind: 'user' as const };
const theirs = { author: 'someone-else' };

type Row = { name: string; prev: PrSnapshot | null; now: Observed; role?: Role; at?: string; fires: string[] };

const fired = (r: Row): string[] => step(r.prev, r.now, r.role ?? 'mine', ctx(r.at ? { at: r.at } : {})).events.map((e) => e.type);

const CHANGES: Row[] = [
  { name: 'checks fail', prev: snapshot(), now: observed({ ci: { state: 'failure', failing: ['check'] } }), fires: ['ci_failed'] },
  { name: 'a new commit fails too', prev: snapshot({ ci: { state: 'failure', failing: ['check'] }, ciSettled: 'failure' }), now: observed({ head: { ref: 'fix/date-picker', oid: 'head2' }, ci: { state: 'failure', failing: ['check'] } }), fires: ['ci_failed'] },
  { name: 'checks pass after a failure, through pending', prev: snapshot({ ci: { state: 'pending', failing: [] }, ciSettled: 'failure' }), now: observed(), fires: ['ci_passed'] },
  { name: 'a reviewer asks for changes', prev: snapshot(), now: observed({ updatedAt: LATER, decision: 'changes_requested', reviews: [review('R_1', 'CHANGES_REQUESTED')] }), fires: ['changes_requested'] },
  { name: 'someone comments', prev: snapshot(), now: observed({ updatedAt: LATER, comments: [{ id: 'C_1', author: 'reviewer-a', bot: false, at: LATER, url: 'https://example.test/c/1' }] }), fires: ['review_comment'] },
  { name: 'a new PR goes from unknown to a conflict', prev: snapshot({ mergeable: 'unknown' }), now: observed({ mergeable: 'conflicting' }), fires: ['conflict'] },
  { name: 'a comment-only review', prev: snapshot(), now: observed({ updatedAt: LATER, reviews: [review('R_2', 'COMMENTED')] }), fires: ['review_comment'] },
  { name: 'approved', prev: snapshot(), now: observed({ updatedAt: LATER, decision: 'approved', reviews: [review('R_3', 'APPROVED')] }), fires: ['approved'] },
  { name: 'the owner is asked to review', prev: null, now: observed({ ...theirs, requests: [askMe] }), role: 'requested', fires: ['review_requested'] },
  { name: 'asked again after reviewing, within one poll: a new request', prev: snapshot({ ...theirs, role: 'requested', requests: [askMe] }), now: observed({ ...theirs, requests: [{ ...askMe, id: 'RR_9' }] }), role: 'requested', fires: ['review_requested'] },
  { name: "the owner's team is asked", prev: snapshot({ ...theirs, role: 'requested', requests: [askMe] }), now: observed({ ...theirs, requests: [askMe, { id: 'RR_3', reviewer: 'Example-Org/Web', kind: 'team' }] }), role: 'requested', fires: ['review_requested'] },
  { name: 'a conflict appears', prev: snapshot(), now: observed({ mergeable: 'conflicting' }), fires: ['conflict'] },
  { name: 'quiet past the threshold while waiting on review', prev: snapshot({ requests: [askOther] }), now: observed({ requests: [askOther] }), at: '2026-01-06T09:00:00Z', fires: ['stalled'] },
  { name: 'merged', prev: snapshot(), now: observed({ state: 'merged', closedAt: LATER }), fires: ['merged'] },
  { name: 'closed', prev: snapshot(), now: observed({ state: 'closed', closedAt: LATER }), fires: ['closed'] },
  { name: 'a PR first seen later fires what its state implies', prev: null, now: observed({ ci: { state: 'failure', failing: ['check'] }, mergeable: 'conflicting' }), fires: ['ci_failed', 'conflict'] },
];

test('each event in RFC 5.4 fires on its change', () => {
  for (const row of CHANGES) assert.deepEqual(fired(row), row.fires, row.name);
});

test('the table covers every PR event kind in RFC 5.4', () => {
  // could_not_run is about a repo, not a PR: poll.test.ts covers it.
  assert.deepEqual([...new Set(CHANGES.flatMap((r) => r.fires)), 'could_not_run'].sort(), [...EVENT_TYPES].sort());
});

test('nothing fires when nothing changed, or when the change is not news', () => {
  const quiet: Row[] = [
    { name: 'no change', prev: snapshot(), now: observed(), fires: [] },
    { name: 'still failing on the same commit', prev: snapshot({ ci: { state: 'failure', failing: ['check'] }, ciSettled: 'failure' }), now: observed({ ci: { state: 'failure', failing: ['check', 'lint'] } }), fires: [] },
    { name: 'pending is not passed', prev: snapshot({ ci: { state: 'failure', failing: ['check'] }, ciSettled: 'failure' }), now: observed({ ci: { state: 'pending', failing: [] } }), fires: [] },
    { name: 'GitHub does not know yet about a conflict', prev: snapshot({ mergeable: 'conflicting' }), now: observed({ mergeable: 'unknown' }), fires: [] },
    { name: "the owner's own comment", prev: snapshot(), now: observed({ updatedAt: LATER, comments: [{ id: 'C_2', author: ME.login, bot: false, at: LATER, url: 'https://example.test/c/2' }] }), fires: [] },
    { name: 'an old comment that slid back into view', prev: snapshot({ updatedAt: LATER }), now: observed({ updatedAt: LATER, comments: [{ id: 'C_0', author: 'reviewer-a', bot: false, at: T0, url: 'https://example.test/c/0' }] }), fires: [] },
    { name: 'waiting, but under the threshold', prev: snapshot({ requests: [askOther] }), now: observed({ requests: [askOther] }), at: '2026-01-06T08:59:00Z', fires: [] },
    { name: 'a conflict that held at first sight, when GitHub did not know yet', prev: snapshot({ mergeable: 'unknown', mergeHeld: true }), now: observed({ mergeable: 'conflicting' }), fires: [] },
    { name: 'a first-seen PR with an old change request that no longer stands', prev: null, now: observed({ decision: 'none', reviews: [review('R_1', 'CHANGES_REQUESTED')] }), fires: [] },
    { name: 'a request for review already seen, under its own id', prev: snapshot({ ...theirs, role: 'requested', requests: [askMe] }), now: observed({ ...theirs, requests: [{ ...askMe, reviewer: ME.login.toUpperCase() }] }), role: 'requested', fires: [] },
    { name: 'a draft is not waiting on review', prev: snapshot({ requests: [askOther] }), now: observed({ isDraft: true, requests: [askOther] }), at: '2026-01-06T09:00:00Z', fires: [] },
    { name: 'stalled already fired for this wait', prev: snapshot({ requests: [askOther], stalledAt: T0 }), now: observed({ requests: [askOther] }), at: '2026-01-07T09:00:00Z', fires: [] },
    { name: "red checks on someone else's PR", prev: snapshot({ ...theirs, role: 'requested', requests: [askMe] }), now: observed({ ...theirs, requests: [askMe], ci: { state: 'failure', failing: ['check'] } }), role: 'requested', fires: [] },
    { name: 'still asked, not asked again', prev: snapshot({ ...theirs, role: 'requested', requests: [askMe] }), now: observed({ ...theirs, requests: [askMe] }), role: 'requested', fires: [] },
  ];
  for (const row of quiet) assert.deepEqual(fired(row), [], row.name);
  // "Unknown" must not wipe the last known answer, or the conflict would fire again when GitHub makes up its mind.
  assert.equal(step(snapshot({ mergeable: 'conflicting' }), observed({ mergeable: 'unknown' }), 'mine', ctx()).next.mergeable, 'conflicting');
});

test('a first read, or an older-format snapshot, records state and fires nothing', () => {
  const failing = observed({ ci: { state: 'failure', failing: ['check'] }, requests: [askOther] });
  const first = step(null, failing, 'mine', ctx({ baseline: true, at: '2026-01-07T09:00:00Z' }));
  const migrated = step(snapshot({ v: 0, seq: 57 }), failing, 'mine', ctx());
  assert.deepEqual([first.events, migrated.events, first.next.ciSettled, first.next.stalledAt, migrated.next.v, migrated.next.seq], [[], [], 'failure', T0, 1, 58]);
});

test('a baseline over a stored snapshot carries nothing from it but its counter, so the gap never fires later', () => {
  const before = snapshot({ seq: 4, mergeable: 'mergeable', ciSettled: 'failure', ci: { state: 'failure', failing: ['check'] } });
  const now = observed({ mergeable: 'unknown', ci: { state: 'pending', failing: [] } });
  const back = step(before, now, 'mine', ctx({ baseline: true })).next;
  const first = step(null, now, 'mine', ctx({ baseline: true })).next;
  assert.deepEqual(back, { ...first, seq: 5 });
  const later = observed({ mergeable: 'conflicting' });
  assert.deepEqual(step(back, later, 'mine', ctx({ at: '2026-01-05T11:00:00Z' })).events.map((e) => e.type), []);
});

test('at first sight, a request for changes names the reviewer whose request still stands', () => {
  const at = (r: Review, minute: number): Review => ({ ...r, at: `2026-01-05T10:0${minute}:00Z` });
  const reviews = [at(review('R_A', 'CHANGES_REQUESTED', 'reviewer-a'), 0), at(review('R_B', 'CHANGES_REQUESTED', 'reviewer-b'), 5), at(review('R_B2', 'APPROVED', 'reviewer-b'), 9)];
  const events = step(null, observed({ decision: 'changes_requested', reviews }), 'mine', ctx()).events;
  assert.deepEqual(events.map((e) => [e.type, e.detail.by]), [['changes_requested', 'reviewer-a']]);
});

test('a comment event says whether only bots spoke', () => {
  const by = (bot: boolean, id: string) => ({ id, author: bot ? 'ci-bot' : 'reviewer-a', bot, at: LATER, url: `https://example.test/c/${id}` });
  const detail = (comments: ReturnType<typeof by>[]) => step(snapshot(), observed({ updatedAt: LATER, comments }), 'mine', ctx()).events[0]?.detail;
  assert.deepEqual([detail([by(true, 'C_1')])?.bots, detail([by(true, 'C_1'), by(false, 'C_2')])?.bots], [true, false]);
});

test('the same step run twice gives the same event ids', () => {
  const args = [snapshot(), observed({ updatedAt: LATER, ci: { state: 'failure', failing: ['check'] }, reviews: [review('R_1', 'CHANGES_REQUESTED')] }), 'mine', ctx()] as const;
  assert.deepEqual(step(...args).events.map((e) => e.id), step(...args).events.map((e) => e.id));
});

test("an agent is the owner's under any spelling of its login, in a listed repo only, and a human stranger is unchanged", () => {
  const bot = { author: 'my-agents', authorBot: true, repo: `${ME.login}/app` };
  const rule = (login: string, ...repos: string[]) => [{ login, repos: repos.length ? repos : [`${ME.login}/app`] }];
  const rows: [string, AgentRule[], Partial<Observed>, Role | null][] = [
    ['bare slug', rule('my-agents'), bot, 'mine'],
    ['as gh shows it', rule('app/my-agents'), bot, 'mine'],
    ['as REST gives it', rule('My-Agents[bot]'), bot, 'mine'],
    ['repo A is listed', rule('my-agents', `${ME.login}/a`, `${ME.login}/b`), { ...bot, repo: `${ME.login}/A` }, 'mine'],
    ['an owned repo B that is not listed', rule('my-agents', `${ME.login}/a`), { ...bot, repo: `${ME.login}/b` }, null],
    ["another owner's repo, even when listed", rule('my-agents', 'example-org/app'), { ...bot, repo: 'example-org/app' }, null],
    ['an author that is not a Bot', rule('my-agents'), { ...bot, authorBot: false }, null],
    ['a human who is not the owner', rule('my-agents'), { author: 'someone-else' }, null],
    ['a human who asks for review', rule('my-agents'), { author: 'someone-else', requests: [askMe] }, 'requested'],
  ];
  for (const [name, agents, over, want] of rows) assert.equal(roleOf(observed(over), { ...ME, agents }), want, name);
});

test("an agent's PR that asks for the owner's review fires it, and a stall names no nudge for the owner", () => {
  const me = { ...ME, agents: [{ login: 'my-agents', repos: [`${ME.login}/app`] }] };
  const agentPr = { author: 'my-agents', authorBot: true, repo: `${ME.login}/app` };
  const asked = observed({ ...agentPr, requests: [askMe, askOther] });
  const asks = step(snapshot({ ...agentPr }), asked, 'mine', ctx({ me }));
  assert.deepEqual(asks.events.map((e) => e.type), ['review_requested']);
  const stalled = step(snapshot({ ...agentPr, requests: [askMe, askOther] }), observed({ ...asked, updatedAt: T0 }), 'mine', ctx({ me, at: '2026-01-07T10:00:00Z' }));
  assert.deepEqual(stalled.events.map((e) => [e.type, e.detail.reviewers]), [['stalled', ['reviewer-a']]]);
});

test('a role change is read quietly, carries nothing but the counter, and still reports a merge or close', () => {
  const before = snapshot({ ...theirs, role: 'requested', requests: [askMe], ci: { state: 'pending', failing: [] }, ciSettled: 'failure', seq: 4 });
  const quiet = step(before, observed({ ...theirs, requests: [askMe], ci: { state: 'pending', failing: [] } }), 'mine', ctx());
  assert.deepEqual([quiet.events.length, quiet.next.ciSettled, quiet.next.seq], [0, null, 5]);
  assert.deepEqual(step(quiet.next, observed({ ...theirs, requests: [askMe] }), 'mine', ctx()).events.map((e) => e.type), [], 'no ci_passed for a failure never reported');
  for (const state of ['merged', 'closed'] as const) {
    assert.deepEqual(step(before, observed({ ...theirs, state, closedAt: LATER }), 'mine', ctx()).events.map((e) => e.type), [state], state);
  }
});

test("a kept agent PR asks for the owner's review whether or not settings still list the agent", () => {
  const agentPr = { author: 'my-agents', authorBot: true, repo: `${ME.login}/app` };
  const asked = observed({ ...agentPr, requests: [askMe] });
  const kinds = (role: Role, who: string) => step(snapshot({ ...agentPr, role, author: who }), observed({ ...asked, author: who }), role, ctx({ me: { ...ME, agents: [] } })).events.map((e) => e.type);
  assert.deepEqual(kinds('mine', 'my-agents'), ['review_requested'], 'agent removed from settings');
  assert.deepEqual(kinds('mine', ME.login), [], "the owner's own PR asks no one but others");
});
