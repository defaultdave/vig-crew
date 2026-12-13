import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TYPES } from '../poll/types.ts';
import { channelOf, notification, planAlerts } from './alerts.ts';
import { event } from './fixtures.ts';

test('each kind alerts as RFC 5.4 says, and comments only by bots stay on the desk', () => {
  const desk = new Set(['ci_passed', 'stalled', 'merged', 'closed']);
  for (const type of EVENT_TYPES) assert.equal(channelOf(event(type)), desk.has(type) ? 'desk' : 'notify', type);
  assert.deepEqual(
    [channelOf(event('review_comment', { detail: { bots: true } })), channelOf(event('review_comment', { detail: { bots: false } }))],
    ['desk', 'notify'],
  );
});

test('a first run handles everything and alerts nothing; later runs alert each new event once', () => {
  const old = event('ci_failed', { id: 'a' });
  const first = planAlerts([old], null);
  assert.deepEqual([first.handled, first.alert], [['a'], []]);
  const fresh = [event('approved', { id: 'b' }), event('merged', { id: 'c' })];
  const second = planAlerts([old, ...fresh], { handled: first.handled, failure: null, unsent: [] });
  assert.deepEqual([second.handled, second.alert.map((e) => e.id)], [['a', 'b', 'c'], ['b']]);
  assert.deepEqual(planAlerts([old, ...fresh], { handled: second.handled, failure: null, unsent: [] }).alert, []);
  const retried = planAlerts([old, ...fresh, event('conflict', { id: 'd' })], { handled: second.handled, failure: { message: 'x', since: 'y' }, unsent: ['b'] });
  assert.deepEqual(retried.alert.map((e) => e.id), ['b', 'd'], 'a failed notification goes again, first');
});

test('one notification per run: counted, the first few named, and text from GitHub kept to one plain line', () => {
  assert.equal(notification([]), null);
  const hostile = event('ci_failed', { title: 'line one\nline two\u0007 "quoted" $(id) <b>\u202e\u200b' });
  assert.deepEqual(notification([hostile]), { title: 'vig-crew: 1 alert', body: 'Checks failed: example-org/app#1 line one line two "quoted" $(id) <b>' });
  const many = notification(['ci_failed', 'approved', 'conflict', 'could_not_run', 'review_requested'].map((t) => event(t as 'ci_failed')));
  assert.equal(many?.title, 'vig-crew: 5 alerts');
  assert.match(many?.body ?? '', /^Checks failed: .*; Approved: .*; Conflict: .*; and 2 more on the desk$/);
});
