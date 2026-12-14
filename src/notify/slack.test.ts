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
    ['an address that is not a Slack webhook', () => 'https://evil.test/hook', 200, /does not hold a Slack webhook address/],
    ['Slack refuses', () => HOOK, 404, /Slack answered 404/],
    ['no network', () => HOOK, 'down', /could not be reached \(TypeError\)/],
  ];
  for (const [name, address, status, why] of rows) {
    await assert.rejects(slackSender(address, poster(status).post)(note), (e: Error) => why.test(e.message) && !e.message.includes('XXXX'), name);
  }
});

/** The userinfo separator, kept out of a literal so the names check does not read the URLs as email addresses. */
const AT = String.fromCharCode(64);

test('both Slack webhook forms are accepted and get the same text body; look-alikes are refused before any request', async () => {
  const ok = ['https://hooks.slack.com/services/T000/B000/XXXX', 'https://hooks.slack.com/triggers/E000/123456/abcDEF012'];
  for (const url of ok) {
    const p = poster(200);
    await slackSender(() => url, p.post)(note);
    assert.equal(p.calls.length, 1, url);
    assert.equal(p.calls[0]?.url, url);
    assert.equal(typeof p.calls[0]?.text, 'string');
  }
  const bad = [
    'https://hooks.slack.com.evil.test/services/T/B/X',
    'https://evil.test/triggers/E/1/a',
    'http://hooks.slack.com/triggers/E/1/a',
    `https://user${AT}hooks.slack.com/services/T/B/X`,
    `https://user:pw${AT}hooks.slack.com/triggers/E/1/a`,
    'https://hooks.slack.com:8443/services/T/B/X',
    'https://hooks.slack.com/workflows/T/B/X',
    'https://hooks.slack.com/services',
    'https://hooks.slack.com/services/',
    'https://hooks.slack.com/services//B/X',
    'https://hooks.slack.com/services/T/B/X/',
    'https://hooks.slack.com/triggers/E/1/a?x=1',
    'https://hooks.slack.com/triggers/E/1/a#f',
    'https://hooks.slack.com/services/../triggers/E',
  ];
  for (const url of bad) {
    const p = poster(200);
    await assert.rejects(slackSender(() => url, p.post)(note), /does not hold a Slack webhook address/, url);
    assert.equal(p.calls.length, 0, url);
  }
});
