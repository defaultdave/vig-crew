/**
 * The one-shot chat test behind `npm run notify -- --test-chat`: one fixed message through the
 * configured sender, so a new webhook can be proved before real alerts depend on it. The message
 * carries no PR or repo content. Nothing here polls, draws the desk, touches state or asks whether
 * the owner is away.
 */
import type { Note } from './mac.ts';
import type { ChatSender } from './slack.ts';

/** The message sent: fixed text, nothing from GitHub. */
export const TEST_NOTE: Note = { title: 'vig-crew: chat test', body: 'If you can read this, alerts while you are away will reach you here.' };

/** What happened, as one line for the terminal. */
export type TestResult = { ok: boolean; text: string };

/**
 * Sends {@link TEST_NOTE}.
 * @param chat the sender settings name, or `null` when chat is off
 * @returns ok with a sent line, or the reason it was not; never rejects, never holds the webhook address
 */
export async function testChat(chat: ChatSender | null): Promise<TestResult> {
  if (chat === null) return { ok: false, text: 'chat is off: alerts.chat is null in settings, so nothing was sent' };
  try {
    await chat(TEST_NOTE);
    return { ok: true, text: 'chat test ok: one message was sent; check Slack' };
  } catch (e) {
    return { ok: false, text: `chat test failed: ${e instanceof Error ? e.message : 'unknown error'}` };
  }
}
