/**
 * One run at a time (RFC 5.10). A tick holds the lock for its whole run and hands it to the poll
 * and notify it starts; a poll or notify started by hand takes it for itself. So a run started by
 * hand never overlaps a scheduled one.
 *
 * A start that finds the lock held writes one line saying so and does nothing else.
 * A lock whose process is gone, or older than {@link LOCK_LIMIT_MS}, is broken, taken over and reported.
 */
import { appendRun, dropLock, noteWithoutLock, readLockHolder, takeLock } from '../poll/state.ts';
import type { RunRecord } from '../poll/types.ts';

/** Longer than a whole tick (its steps' limits added up), so only a lock left behind is ever this old. */
export const LOCK_LIMIT_MS = 15 * 60_000;

/** Set by a tick on the steps it starts: the lock it holds is theirs to use. */
export const HANDED_LOCK = 'VIG_CREW_LOCK_FROM';

/** Whether a process id still runs. A process owned by someone else still counts as running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The process that handed this one the lock: the parent, when it says so and the lock names it. */
export function handedBy(env: NodeJS.ProcessEnv = process.env, parent: number = process.ppid): number | null {
  return env[HANDED_LOCK] === String(parent) ? parent : null;
}

const line = (at: string, message: string, since?: string): RunRecord => ({
  lane: 'schedule',
  at,
  ms: 0,
  result: 'could_not_run',
  reason: 'locked',
  repos: [],
  events: 0,
  dropped: 0,
  message,
  ...(since ? { since } : {}),
});

/** How {@link withLock} tells who is running; tests pass fakes. */
export type LockOptions = { alive?: (pid: number) => boolean; handedBy?: number | null };

/**
 * Runs `fn` while holding the lock, or under the lock a tick handed down.
 * @param who names the run in the line written when the lock is held, e.g. `poll`
 * @returns what `fn` returned, or `held` when another run holds the lock
 */
export async function withLock<T>(stateDir: string, who: string, now: Date, fn: () => T | Promise<T>, opts: LockOptions = {}): Promise<T | 'held'> {
  const parent = opts.handedBy === undefined ? handedBy() : opts.handedBy;
  if (parent !== null && readLockHolder(stateDir)?.pid === parent) return fn();
  const at = now.toISOString();
  const lock = takeLock(stateDir, now, LOCK_LIMIT_MS, opts.alive ?? alive);
  if (!lock.taken) {
    noteWithoutLock(stateDir, line(at, `${who} did not start: another run (process ${lock.holder.pid}) holds the lock`, lock.holder.since));
    return 'held';
  }
  try {
    if (lock.broke) appendRun(stateDir, line(at, `broke a lock left by process ${lock.broke.pid}`, lock.broke.since));
    return await fn();
  } finally {
    dropLock(stateDir);
  }
}
