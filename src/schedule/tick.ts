/**
 * One scheduled tick (RFC 5.10): poll if due, then notify, each under a time limit.
 *
 * launchd starts a tick every minute. The tick takes the lock for its whole run and hands it to
 * the poll and notify it starts as their own processes, so its own lines are written under the
 * same lock and a run started by hand cannot slip in between. It records a missed window when the
 * gap since the last poll is longer than twice the interval. A step past its limit is killed and
 * recorded as "could not run", or as "slept" when the Mac slept during it, which shows on the desk and does not alert.
 */
import type { Settings } from '../settings.ts';
import { recordNoStart } from '../poll/poll.ts';
import { appendRun, readRuns } from '../poll/state.ts';
import type { RunRecord } from '../poll/types.ts';
import { intervalMinutes, isDue, missedWindow } from './due.ts';
import { withLock } from './lock.ts';
import type { LockOptions } from './lock.ts';

/** How one step ended. */
/** `slept`: stopped at its limit after the Mac slept during it, which is not the step's fault. */
export type StepEnd = 'ok' | 'failed' | 'timed_out' | 'slept';

/** Runs `poll` or `notify` as its own process under a time limit, handing it the lock. Swapped out in tests. */
export type StepRunner = (step: 'poll' | 'notify', limitMs: number) => StepEnd;

/** What a tick needs: settings, the state folder, the clock and the step runner. */
export type TickDeps = { settings: Settings; stateDir: string; now: () => Date; run: StepRunner; lock?: LockOptions };

/** A poll of every watched repo takes seconds; minutes means it is stuck. */
export const POLL_LIMIT_MS = 5 * 60_000;
/** Notify reads local files and sends at most two messages. */
export const NOTIFY_LIMIT_MS = 2 * 60_000;

/** What a tick did, or `held` when another run held the lock and the tick did nothing. */
export type TickResult = { polled: StepEnd | 'not_due'; notified: StepEnd; missed: boolean } | 'held';

const scheduleLine = (at: string, reason: 'missed_window' | 'time_limit' | 'slept', message: string, since?: string): RunRecord => ({
  lane: 'schedule',
  at,
  ms: 0,
  result: 'could_not_run',
  reason,
  repos: [],
  events: 0,
  dropped: 0,
  message,
  ...(since ? { since } : {}),
});

/**
 * Runs one tick.
 * @returns whether it polled and how that ended, how notify ended, and whether it recorded a missed window
 */
export async function runTick(deps: TickDeps): Promise<TickResult> {
  const now = deps.now();
  return withLock(
    deps.stateDir,
    'tick',
    now,
    () => {
      const at = now.toISOString();
      const last = readRuns(deps.stateDir).filter((r) => r.lane === 'poll').at(-1);
      const lastPoll = last ? new Date(last.at) : null;
      const due = isDue(lastPoll, now, intervalMinutes(now, deps.settings.watch, deps.settings.schedule.tickSeconds), deps.settings.schedule.tickSeconds);
      // A gap that long always makes a poll due, and the poll's own run line ends the gap: one gap, one line.
      const missed = missedWindow(lastPoll, now, deps.settings.watch);
      if (missed && last) appendRun(deps.stateDir, scheduleLine(at, 'missed_window', `no poll from ${last.at} to ${at}`, last.at));

      let polled: StepEnd | 'not_due' = 'not_due';
      if (due) {
        polled = deps.run('poll', POLL_LIMIT_MS);
        if (polled === 'timed_out') recordNoStart(deps.stateDir, 'time_limit', `poll passed its ${POLL_LIMIT_MS / 60_000}-minute limit and was stopped`, deps.now());
        if (polled === 'slept') recordNoStart(deps.stateDir, 'slept', 'poll was stopped at its limit after the Mac slept during it', deps.now());
      }
      const notified = deps.run('notify', NOTIFY_LIMIT_MS);
      if (notified === 'timed_out') appendRun(deps.stateDir, scheduleLine(deps.now().toISOString(), 'time_limit', `notify passed its ${NOTIFY_LIMIT_MS / 60_000}-minute limit and was stopped`));
      if (notified === 'slept') appendRun(deps.stateDir, scheduleLine(deps.now().toISOString(), 'slept', 'notify was stopped at its limit after the Mac slept during it'));
      return { polled, notified, missed };
    },
    { handedBy: null, ...deps.lock },
  );
}
