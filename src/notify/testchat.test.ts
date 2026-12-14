import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_NOTE, testChat } from './testchat.ts';

test('chat off: says so and fails, sending nothing', async () => {
  assert.deepEqual(await testChat(null), { ok: false, text: 'chat is off: alerts.chat is null in settings, so nothing was sent' });
});

test('chat on: one fixed message, no repo content, ok', async () => {
  const sent: unknown[] = [];
  const r = await testChat(async (n) => void sent.push(n));
  assert.equal(r.ok, true);
  assert.deepEqual(sent, [TEST_NOTE]);
  assert.match(TEST_NOTE.title + TEST_NOTE.body, /^vig-crew: chat test.*reach you here\.$/);
});

test('a failing send reports the reason and fails', async () => {
  const r = await testChat(async () => {
    throw new Error('chat: Slack answered 404');
  });
  assert.deepEqual(r, { ok: false, text: 'chat test failed: chat: Slack answered 404' });
});
