import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDesk, readDesk, watchDesk, type DeskState } from './desk.ts';

const GOOD = { drawnAt: '2026-01-05T10:00:00.000Z', doneSince: '2026-01-04T19:00:00.000Z', done: [], todo: [], decisions: [] };
const ITEM = { kind: 'ci_failed', label: 'Checks failed', repo: 'example-org/app', number: 3, title: 'Fix <b>it</b>', url: 'https://github.com/example-org/app/pull/3', at: null, waitingSince: '2026-01-04T08:00:00.000Z' };

test('a desk.json is read into the fields the screen draws, and anything else is dropped', () => {
  const desk = parseDesk(JSON.stringify({ ...GOOD, todo: [ITEM, { kind: 5 }, 'x', { ...ITEM, number: 'nan', extra: { evil: true }, by: ['a', 7] }], secret: 'x', detail: { lastGoodPoll: '2026-01-05T09:00:00.000Z', lastPoll: { at: '2026-01-05T09:30:00.000Z', ok: false, reason: 'network' }, didNotRun: [{ what: 'poll', message: 'signed_out', since: 's', x: 1 }, null] } }));
  assert.ok(desk);
  assert.equal(desk.todo.length, 2, 'items without a kind and repo are dropped');
  assert.deepEqual(desk.todo[1], { ...ITEM, number: null, since: null, by: ['a'], botsOnly: false });
  assert.equal(parseDesk(JSON.stringify({ ...GOOD, todo: [{ ...ITEM, waitingSince: 5 }] }))?.todo[0]?.waitingSince, null, 'a file from before the field, or a wrong type, has no age');
  assert.equal('secret' in desk, false);
  assert.deepEqual(desk.didNotRun, [{ what: 'poll', message: 'signed_out', since: 's' }]);
  assert.deepEqual(desk.lastPoll, { at: '2026-01-05T09:30:00.000Z', ok: false, reason: 'network' });
});

test('text that is not a desk reads as no desk', () => {
  const cases: [string, string][] = [
    ['not json', '{"drawnAt":'],
    ['an array', '[]'],
    ['no drawn time', JSON.stringify({ ...GOOD, drawnAt: undefined })],
    ['an unreadable drawn time', JSON.stringify({ ...GOOD, drawnAt: 'yesterday' })],
    ['a list that is not a list', JSON.stringify({ ...GOOD, todo: {} })],
  ];
  for (const [name, text] of cases) assert.equal(parseDesk(text), null, name);
});

test('a missing or malformed desk.json is a state, not a crash, and the watcher pushes each change once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-desk-'));
  const file = path.join(dir, 'desk.json');
  try {
    assert.deepEqual(readDesk(path.join(dir, 'nope')), { available: false, reason: 'missing' });
    const pushed: DeskState[] = [];
    const w = watchDesk(dir, (s) => pushed.push(s), { poll: false });
    assert.deepEqual(w.current(), { available: false, reason: 'missing' });
    fs.writeFileSync(file, '{ not json');
    w.check();
    w.check();
    fs.writeFileSync(file, JSON.stringify(GOOD));
    w.check();
    fs.rmSync(file);
    w.check();
    assert.deepEqual(pushed.map((s) => (s.available ? 'desk' : s.reason)), ['malformed', 'desk', 'missing']);
    w.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
