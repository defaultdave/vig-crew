import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slackSender } from './slack.ts';

const HOOK = 'https://hooks.slack.com/services/T000/B000/XXXX';
const note = { title: 'vig-crew: 1 alert', body: 'Checks failed: a/b#1 <!channel> & <https://evil.test|click> *bold* `code`' };

/** A fake fetch that records what it was asked and answers with a status, or throws. */
function poster(status: number | 'down') {
  const calls: Record<string, unknown>[] = [];
  const post = (async (url: string, init: RequestInit) => {
    if (status === 'down') throw new TypeError(`fetch failed for ${url}`);
    calls.push({ url, ...(JSON.parse(String(init.body)) as Record<string, unknown>) });
    return new Response('', { status });
  }) as typeof fetch;
  return { calls, post };
}

test('a message goes to the webhook as plain text, so text from GitHub cannot ping, link or format', async () => {
  const p = poster(200);
  await slackSender(() => HOOK, p.post)(note);
  assert.deepEqual(p.calls, [{ url: HOOK, text: 'vig-crew: 1 alert\nChecks failed: a/b#1 &lt;!channel&gt; &amp; &lt;https://evil.test|click&gt; *bold* `code`', mrkdwn: false, unfurl_links: false, unfurl_media: false }]);
});

test('a send that fails says why, and never quotes the address', async () => {
  const rows: [string, () => string, number | 'down', RegExp][] = [
    ['an address that is not a Slack webhook', () => 'https://evil.test/hook', 200, /does not hold a Slack incoming-webhook address/],
    ['Slack refuses', () => HOOK, 404, /Slack answered 404/],
    ['no network', () => HOOK, 'down', /could not be reached \(TypeError\)/],
  ];
  for (const [name, address, status, why] of rows) {
    await assert.rejects(slackSender(address, poster(status).post)(note), (e: Error) => why.test(e.message) && !e.message.includes('XXXX'), name);
  }
});
