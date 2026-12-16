/**
 * Which events alert, and what one notification says (RFC 5.4, 5.5). Pure.
 *
 * Notify keeps the ids it has dealt with. Each run alerts the new events whose
 * channel is `notify`, all in one notification; the rest wait on the desk.
 */
import type { NotifyState } from '../poll/state.ts';
import type { EventType, PollEvent } from '../poll/types.ts';

/** Where an event goes: a notification as well as the desk, or the desk only. */
export type Channel = 'notify' | 'desk';

/** The default alert of each kind, as in the RFC 5.4 table. */
const DEFAULT: Record<EventType, Channel> = {
  ci_failed: 'notify',
  ci_passed: 'desk',
  changes_requested: 'notify',
  review_comment: 'notify',
  approved: 'notify',
  review_requested: 'notify',
  conflict: 'notify',
  stalled: 'desk',
  merged: 'desk',
  closed: 'desk',
  could_not_run: 'notify',
};

/** Short names of each kind, for a notification line and a desk line. */
export const LABEL: Record<EventType, string> = {
  ci_failed: 'Checks failed',
  ci_passed: 'Checks passed',
  changes_requested: 'Changes requested',
  review_comment: 'New comments',
  approved: 'Approved',
  review_requested: 'Review requested',
  conflict: 'Conflict',
  stalled: 'Waiting on review',
  merged: 'Merged',
  closed: 'Closed',
  could_not_run: 'Could not run',
};

/**
 * The channel of one event. Comments made only by bots, and a run the Mac slept through, go to the desk only.
 * @returns `notify` or `desk`
 */
export function channelOf(event: PollEvent): Channel {
  if (event.type === 'review_comment' && event.detail.bots === true) return 'desk';
  // A step the Mac slept through is not an outage: the next poll catches up (owner, 2026-12-16).
  if (event.type === 'could_not_run' && event.detail.reason === 'slept') return 'desk';
  return DEFAULT[event.type];
}

/** Text from GitHub on one line, without control characters, cut to `max`. Plain text for any channel. */
export function plain(text: string, max = 200): string {
  // Control and format characters (bidi overrides, zero-width marks) could reorder or hide the text around them.
  const flat = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Names the PR, or for `could_not_run` the repo or the whole poll. */
export function subject(event: PollEvent): string {
  if (event.type === 'could_not_run') return `${event.repo === '*' ? 'poll' : event.repo} (${String(event.detail.reason ?? 'unknown')})`;
  return `${event.repo}#${event.number ?? '?'} ${plain(event.title ?? '')}`.trim();
}

/**
 * The ids to remember and the new events to alert, given the log and what notify remembers.
 * A first run, or one whose memory was lost, is a baseline: every event so far is handled and none alerts.
 */
export function planAlerts(events: PollEvent[], state: NotifyState | null): { handled: string[]; fresh: PollEvent[] } {
  if (state === null) return { handled: events.map((e) => e.id), fresh: [] };
  const seen = new Set(state.handled);
  const fresh = events.filter((e) => !seen.has(e.id));
  return { handled: [...state.handled, ...fresh.map((e) => e.id)], fresh: fresh.filter((e) => channelOf(e) === 'notify') };
}

/** What one channel sends this run: the events its last send failed on, then the new ones. */
export function owed(events: PollEvent[], unsent: string[], fresh: PollEvent[]): PollEvent[] {
  const retry = new Set(unsent);
  const freshIds = new Set(fresh.map((e) => e.id));
  return [...events.filter((e) => retry.has(e.id) && !freshIds.has(e.id)), ...fresh];
}

/** Lines named in the body before the rest are counted. */
const BODY_LINES = 3;

/**
 * One notification for a run's alerts: the title counts them, the body names the first few.
 * @returns `null` when there is nothing to alert
 */
export function notification(alert: PollEvent[]): { title: string; body: string } | null {
  if (alert.length === 0) return null;
  const lines = alert.slice(0, BODY_LINES).map((e) => `${LABEL[e.type]}: ${subject(e)}`);
  const more = alert.length - BODY_LINES;
  if (more > 0) lines.push(`and ${more} more on the desk`);
  return { title: alert.length === 1 ? 'vig-crew: 1 alert' : `vig-crew: ${alert.length} alerts`, body: plain(lines.join('; '), 600) };
}
