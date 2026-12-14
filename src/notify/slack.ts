/**
 * The Slack adapter: one message to the owner through an incoming webhook (RFC 5.5, 9.2).
 * The only module that calls Slack. The webhook address comes from the keychain at send time
 * and is never put in an error, so it cannot reach the desk or a log.
 */
import type { Note } from './mac.ts';

/** Sends one message, or rejects with why it could not. */
export type ChatSender = (note: Note) => Promise<void>;

/**
 * Only Slack's own webhook host is accepted, so a changed keychain item cannot send alerts elsewhere.
 * Two forms, both taking the body `{"text": ...}`: an incoming webhook (`/services/T.../B.../token`) and a
 * Workflow Builder webhook (`/triggers/...`), whose workflow must define one text variable named `text`.
 * https only, no port, credentials, query or fragment, and no empty path segment.
 */
const WEBHOOK = /^https:\/\/hooks\.slack\.com\/(?:services|triggers)(?:\/\w+)+$/;
const TIME_LIMIT_MS = 10_000;

/** Slack reads `&`, `<` and `>` as markup; escaped, text from GitHub shows as itself. */
export const escapeSlack = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Builds a {@link ChatSender} on a Slack incoming webhook.
 * @param address reads the webhook address, from the keychain in use
 * @param post how to make the request; tests pass a fake
 */
export function slackSender(address: () => string, post: typeof fetch = fetch): ChatSender {
  return async (note) => {
    const url = address();
    if (!WEBHOOK.test(url)) throw new Error('chat: the keychain item does not hold a Slack webhook address (services or triggers)');
    let response: Response;
    try {
      response = await post(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // mrkdwn off: `*`, `_`, `~` and backticks in a title show as written; no link previews.
        body: JSON.stringify({ text: escapeSlack(`${note.title}\n${note.body}`), mrkdwn: false, unfurl_links: false, unfurl_media: false }),
        signal: AbortSignal.timeout(TIME_LIMIT_MS),
      });
    } catch (e) {
      // The fetch error can quote the address; only its name is kept.
      throw new Error(`chat: Slack could not be reached (${e instanceof Error ? e.name : 'error'})`);
    }
    if (!response.ok) throw new Error(`chat: Slack answered ${response.status}`);
  };
}
