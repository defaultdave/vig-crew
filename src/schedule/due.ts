/**
 * When the schedule polls (RFC 5.7, 5.10). Pure: the clock and the last poll come in as values.
 * launchd starts a tick every minute; a tick polls only when the day or night interval has passed.
 */
import type { Settings } from '../settings.ts';

/** Grace for a tick that fires a little early: half a tick, at most 30 seconds, so a short tick cannot poll early. */
const graceMs = (tickSeconds: number): number => Math.min(30_000, (tickSeconds * 1000) / 2);
const MINUTE_MS = 60_000;

/** The poll interval in minutes at this local time: day hours use `pollMinutes.day`, the rest `night`. */
export function intervalMinutes(now: Date, watch: Settings['watch']): number {
  const hour = now.getHours() + now.getMinutes() / 60;
  return hour >= watch.dayHours.start && hour < watch.dayHours.end ? watch.pollMinutes.day : watch.pollMinutes.night;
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
 * day polling is not taken for a gap.
 */
export function missedWindow(lastPoll: Date | null, now: Date, watch: Settings['watch']): boolean {
  if (lastPoll === null) return false;
  const minutes = Math.max(intervalMinutes(lastPoll, watch), intervalMinutes(now, watch));
  return now.getTime() - lastPoll.getTime() > 2 * minutes * MINUTE_MS;
}
