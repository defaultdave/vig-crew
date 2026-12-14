import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvents } from '../poll/state.ts';
import type { PollEvent } from '../poll/types.ts';
import { event, settingsFor } from './fixtures.ts';
import type { Note } from './mac.ts';
import { runNotify } from './notify.ts';

/** A state folder, two channels that record or fail, a presence the test sets, and a run over them. */
function harness(withChat = true) {
  const stateDir = mkdtempSync(join(tmpdir(), 'vig-crew-notify-'));
  const sent: Note[] = [];
  const chatted: Note[] = [];
  const handledAtSend: string[][] = [];
  const world = { macFails: false, chatFails: false, away: false as boolean | 'unknown', chatOn: withChat };
  const saved = (): { mac: { unsent: string[] } } => JSON.parse(readFileSync(join(stateDir, 'notify.json'), 'utf8'));
  const macOwedAtChat: string[][] = [];
  const run = (...events: PollEvent[]) => {
    appendEvents(stateDir, events);
    return runNotify({
      settings: settingsFor(stateDir),
      stateDir,
      now: () => new Date('2026-01-05T10:00:00Z'),
      send: (note) => {
        // Saved before sending: a run killed here must not alert these again.
        handledAtSend.push(JSON.parse(readFileSync(join(stateDir, 'notify.json'), 'utf8')).handled as string[]);
        if (world.macFails) throw new Error('osascript failed: denied');
        sent.push(note);
      },
      chat: world.chatOn
        ? async (note) => {
            // The Mac send is saved before chat starts: a kill here must not send it again.
            macOwedAtChat.push(saved().mac.unsent);
            if (world.chatFails) throw new Error('chat: Slack answered 500');
            chatted.push(note);
          }
        : null,
      away: () => {
        if (world.away === 'unknown') throw new Error('ioreg gave no idle time');
        return world.away;
      },
    });
  };
  return { stateDir, sent, chatted, handledAtSend, macOwedAtChat, world, run, desk: () => readFileSync(join(stateDir, 'desk.md'), 'utf8') };
}

const body = (...labels: string[]): string => labels.map((l) => `${l}: example-org/app#1 Fix date picker overflow`).join('; ');

test('the first run alerts nothing, a new event alerts once, and the desk is drawn every time', async () => {
  const h = harness();
  assert.deepEqual(await h.run(event('ci_failed', { id: 'old' })), { alerted: 0, chatted: 0, baseline: true, failures: [] });
  await h.run(event('approved', { id: 'a' }), event('merged', { id: 'm' }), event('review_comment', { id: 'b', detail: { bots: true } }));
  await h.run();
  assert.deepEqual(h.sent, [{ title: 'vig-crew: 1 alert', body: body('Approved') }]);
  assert.deepEqual(h.handledAtSend, [['old', 'a', 'm', 'b']], 'the ids were on disk before the notification went');
  assert.match(h.desk(), /^# Desk/);
  const json = JSON.parse(readFileSync(join(h.stateDir, 'desk.json'), 'utf8')) as { drawnAt: string; done: { kind: string }[] };
  assert.equal(json.drawnAt, '2026-01-05T10:00:00.000Z');
  assert.deepEqual(json.done.map((i) => i.kind).sort(), ['approved', 'merged'], 'desk.json is written beside desk.md with the same done items');
});

test('a send that fails is on the desk, and goes again with the next until one gets through', async () => {
  const h = harness();
  await h.run();
  h.world.macFails = true;
  assert.deepEqual((await h.run(event('ci_failed', { id: 'x' }))).failures, ['osascript failed: denied']);
  assert.match(h.desk(), /Mac notification: osascript failed: denied, since /);
  h.world.macFails = false;
  await h.run(event('conflict', { id: 'y' }));
  await h.run();
  assert.deepEqual([h.sent.map((n) => n.body), /Mac notification/.test(h.desk())], [[body('Checks failed', 'Conflict')], false]);
});

test('chat goes only while the owner is away, or cannot be told; it owes nothing once they are back', async () => {
  const h = harness();
  await h.run();
  await h.run(event('ci_failed', { id: 'here' }));
  h.world.away = true;
  await h.run(event('approved', { id: 'gone' }));
  h.world.away = 'unknown';
  const unsure = await h.run(event('conflict', { id: 'unsure' }));
  assert.match(h.desk(), /Away check: ioreg gave no idle time, since .*; chat was sent anyway/);
  h.world.chatFails = true;
  h.world.away = true;
  await h.run(event('changes_requested', { id: 'lost' }));
  assert.match(h.desk(), /Chat: chat: Slack answered 500, since .*; 1 not sent yet/);
  h.world.chatFails = false;
  h.world.away = false;
  await h.run(event('ci_failed', { id: 'back', at: '2026-01-05T11:00:00Z' }));
  assert.doesNotMatch(h.desk(), /Chat:|Away check/, 'back at the machine, chat owes nothing and shows no old failure');
  h.world.away = true;
  await h.run();
  assert.deepEqual(h.chatted.map((n) => n.body), [body('Approved'), body('Conflict')]);
  assert.deepEqual(unsure.failures, ['chat: could not tell whether the owner is away: ioreg gave no idle time']);
});

test('with no chat in settings, nothing asks whether the owner is away, and an old chat failure is cleared', async () => {
  const h = harness();
  await h.run();
  h.world.away = true;
  h.world.chatFails = true;
  await h.run(event('ci_failed', { id: 'x' }));
  h.world.chatOn = false;
  h.world.away = 'unknown';
  assert.deepEqual((await h.run(event('conflict', { id: 'y' }))).failures, []);
  assert.doesNotMatch(h.desk(), /Chat:/);
});

test('each send is saved as soon as it is done, so a kill before the next one repeats nothing', async () => {
  const h = harness();
  await h.run();
  h.world.macFails = true;
  await h.run(event('ci_failed', { id: 'x' }));
  h.world.macFails = false;
  h.world.away = true;
  await h.run(event('conflict', { id: 'y' }));
  assert.deepEqual(h.macOwedAtChat.at(-1), []);
});

test('a notify.json from before chat keeps its Mac failure and what it owes', async () => {
  const h = harness();
  await h.run(event('ci_failed', { id: 'x' }));
  writeFileSync(join(h.stateDir, 'notify.json'), JSON.stringify({ handled: ['x'], failure: { message: 'osascript failed: denied', since: '2026-01-05T09:00:00Z' }, unsent: ['x'] }));
  await h.run();
  assert.deepEqual(h.sent.map((n) => n.body), [body('Checks failed')]);
});
