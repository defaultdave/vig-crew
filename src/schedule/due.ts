/**
 * When the schedule polls (RFC 5.7, 5.10). Pure: the clock and the last poll come in as values.
 * launchd starts a tick every minute; a tick polls only when the day or night interval has passed.
 */
import type { Settings } from '../settings.ts';

/** Grace for a tick that fires a little early: half a tick, at most 30 seconds, so a short tick cannot poll early. */
const graceMs = (tickSeconds: number): number => Math.min(30_000, (tickSeconds * 1000) / 2);
const MINUTE_MS = 60_000;

/** While fast polling is on, every tick polls: the interval is one minute, or the tick when that is longer. */
export const FAST_POLL_MINUTES = 1;

/** Whether fast polling is on at `now`: `watch.fastPollUntil` is set and still ahead. Past it, the normal values apply again with nothing to write. */
export function fastPolling(now: Date, watch: Pick<Settings['watch'], 'fastPollUntil'>): boolean {
  const until = watch.fastPollUntil === undefined ? Number.NaN : Date.parse(watch.fastPollUntil);
  return now.getTime() < until;
}

/** The day or night interval at this local time, whatever the fast poll says. */
export function normalIntervalMinutes(now: Date, watch: Settings['watch']): number {
  const hour = now.getHours() + now.getMinutes() / 60;
  return hour >= watch.dayHours.start && hour < watch.dayHours.end ? watch.pollMinutes.day : watch.pollMinutes.night;
}

/**
 * The poll interval in minutes at this local time: while fast polling is on, one minute (never shorter
 * than a tick, so a slow tick still polls on every tick), else day hours use `pollMinutes.day` and the rest `night`.
 */
export function intervalMinutes(now: Date, watch: Settings['watch'], tickSeconds = 60): number {
  if (fastPolling(now, watch)) return Math.max(FAST_POLL_MINUTES, tickSeconds / 60);
  return normalIntervalMinutes(now, watch);
}

/**
 * Whether a poll is due: none yet, the interval has passed since the last one, or the last one
 * is stamped after now (the clock was set back), so polling never waits on a clock that jumped.
 */
export function isDue(lastPoll: Date | null, now: Date, minutes: number, tickSeconds: number): boolean {
  if (lastPoll === null) return true;
  const gap = now.getTime() - lastPoll.getTime();
  return gap < 0 || gap >= minutes * MINUTE_MS - graceMs(tickSeconds);
}

/**
 * Whether the gap since the last poll is longer than twice the interval: a missed window (RFC 5.10).
 * The longer of the intervals at the last poll and now is used, so the switch between night and
 * day polling is not taken for a gap. Fast polling is left out: when the last poll was made is no
 * sign of when fast polling began, so a poll made before it would read as a missed window.
 */
export function missedWindow(lastPoll: Date | null, now: Date, watch: Settings['watch']): boolean {
  if (lastPoll === null) return false;
  const minutes = Math.max(normalIntervalMinutes(lastPoll, watch), normalIntervalMinutes(now, watch));
  return now.getTime() - lastPoll.getTime() > 2 * minutes * MINUTE_MS;
}
