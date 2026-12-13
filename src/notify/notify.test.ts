import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvents } from '../poll/state.ts';
import type { PollEvent } from '../poll/types.ts';
import { event, settingsFor } from './fixtures.ts';
import type { Note } from './mac.ts';
import { runNotify } from './notify.ts';

/** A state folder, a notifier that records or fails, and a run over them. */
function harness() {
  const stateDir = mkdtempSync(join(tmpdir(), 'vig-crew-notify-'));
  const sent: Note[] = [];
  const handledAtSend: string[][] = [];
  let failing = false;
  const run = (...events: PollEvent[]) => {
    appendEvents(stateDir, events);
    return runNotify({
      settings: settingsFor(stateDir),
      stateDir,
      now: () => new Date('2026-01-05T10:00:00Z'),
      send: (note) => {
        // Saved before sending: a run killed here must not alert these again.
        handledAtSend.push(JSON.parse(readFileSync(join(stateDir, 'notify.json'), 'utf8')).handled as string[]);
        if (failing) throw new Error('osascript failed: denied');
        sent.push(note);
      },
    });
  };
  const fail = (on: boolean): void => {
    failing = on;
  };
  return { stateDir, sent, handledAtSend, run, fail, desk: () => readFileSync(join(stateDir, 'desk.md'), 'utf8') };
}

test('the first run alerts nothing, a new event alerts once, and the desk is drawn every time', () => {
  const h = harness();
  assert.deepEqual(h.run(event('ci_failed', { id: 'old' })), { alerted: 0, baseline: true, failure: null });
  h.run(event('approved', { id: 'a' }), event('merged', { id: 'm' }), event('review_comment', { id: 'b', detail: { bots: true } }));
  h.run();
  assert.deepEqual(h.sent, [{ title: 'vig-crew: 1 alert', body: 'Approved: example-org/app#1 Fix date picker overflow' }]);
  assert.deepEqual(h.handledAtSend, [['old', 'a', 'm', 'b']], 'the ids were on disk before the notification went');
  assert.match(h.desk(), /^# Desk/);
});

test('a notification that fails is on the desk, and goes again with the next until one gets through', () => {
  const h = harness();
  h.run();
  h.fail(true);
  assert.equal(h.run(event('ci_failed', { id: 'x' })).failure, 'osascript failed: denied');
  assert.match(h.desk(), /Mac notification: osascript failed: denied, since /);
  h.fail(false);
  h.run(event('conflict', { id: 'y' }));
  h.run();
  assert.deepEqual([h.sent.map((n) => n.body), /Mac notification/.test(h.desk())], [['Checks failed: example-org/app#1 Fix date picker overflow; Conflict: example-org/app#1 Fix date picker overflow'], false]);
});
