import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deskView, safeHref } from './desk.mjs';

test('only a plain https://github.com address is a link', () => {
  const cases = [
    ['a PR', 'https://github.com/example-org/app/pull/3', 'https://github.com/example-org/app/pull/3'],
    ['javascript', 'javascript:alert(1)', null],
    ['data', 'data:text/html,<script>1</script>', null],
    ['http', 'http://github.com/a/b', null],
    ['another host', 'https://example.test/a', null],
    ['a lookalike host', 'https://github.com.evil.test/a', null],
    ['credentials', 'https://user:pw' + '@github.com/a', null],
    ['a port', 'https://github.com:8443/a', null],
    ['not a url', 'github.com/a', null],
    ['null', null, null],
  ];
  for (const [name, url, want] of cases) assert.equal(safeHref(/** @type {string | null} */ (url)), want, name);
});

const item = (over) => ({ kind: 'ci_failed', label: 'Checks failed', repo: 'example-org/app', number: 3, title: 'Fix it', url: 'https://github.com/example-org/app/pull/3', at: null, since: null, by: [], botsOnly: false, ...over });
const desk = (over) => ({ available: true, desk: { drawnAt: '2026-01-05T10:00:00.000Z', doneSince: '2026-01-04T19:00:00.000Z', done: [], todo: [], decisions: [], didNotRun: [], schedule: [], lastGoodPoll: null, lastPoll: null, ...over } });

test('no desk, or one that cannot be read, says so instead of an empty desk', () => {
  const cases = [
    ['before the first message', null, /waiting for the server/],
    ['no file', { available: false, reason: 'missing' }, /no desk\.json yet/],
    ['a bad file', { available: false, reason: 'malformed' }, /could not be read/],
  ];
  for (const [name, state, want] of cases) {
    const v = deskView(state);
    assert.equal(v.available, false, name);
    assert.match(/** @type {{ message: string }} */ (v).message, want, name);
  }
});

test('a desk is quiet until something waits; to do keeps its kind and link, done is a count', () => {
  assert.equal(deskView(desk({ done: [item({ kind: 'merged' })] })).quiet, true);
  assert.equal(deskView(desk({ done: [item({ kind: 'merged' }), item({ kind: 'approved' })] })).doneCount, 2);
  assert.equal(deskView(desk({ didNotRun: [{ what: 'poll', message: 'signed_out', since: 's' }] })).quiet, false, 'an outage is not quiet');
  const v = deskView(desk({ todo: [item({ kind: 'review_comment', label: 'New comments', by: ['a', 'bot'], botsOnly: true })] }));
  assert.equal(v.quiet, false);
  assert.deepEqual(v.todo, [{ text: 'example-org/app#3 Fix it', label: 'New comments', href: 'https://github.com/example-org/app/pull/3', detail: ' (a, bot, bots only)' }]);
});

test('a hostile title, repo, author or url stays text and never becomes a link', () => {
  const hostile = '<img src=x onerror=alert(1)> "quoted" </li><script>1</script>';
  const v = deskView(desk({ todo: [item({ title: hostile, repo: hostile, by: [hostile], url: 'javascript:alert(1)' })] }));
  const [r] = v.todo;
  assert.equal(r.href, null);
  assert.equal(r.text, `${hostile}#3 ${hostile}`);
  assert.equal(r.detail, ` (${hostile})`);
});
