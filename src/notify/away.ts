/**
 * Whether the owner is away from this Mac: idle past a threshold, or the screen locked (RFC 5.5).
 * The only module that runs `ioreg`. The parsers are pure; the runner is swapped out in tests.
 */
import { spawnSync } from 'node:child_process';

/** Starts `ioreg` with these arguments and returns what it printed. Throws if it could not run. */
export type Ioreg = (args: string[]) => string;

const TIME_LIMIT_MS = 10_000;
const NS_PER_SECOND = 1e9;

const realIoreg: Ioreg = (args) => {
  const r = spawnSync('ioreg', args, { encoding: 'utf8', timeout: TIME_LIMIT_MS });
  if (r.error) throw new Error(`ioreg could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ioreg failed: exit ${r.status}`);
  return r.stdout;
};

/**
 * Seconds since the last keyboard or mouse input, from `ioreg -c IOHIDSystem`.
 * @throws Error when the answer has no idle time
 */
export function parseIdleSeconds(text: string): number {
  const m = /"HIDIdleTime" = (\d+)/.exec(text);
  if (!m?.[1]) throw new Error('ioreg gave no idle time');
  return Number(m[1]) / NS_PER_SECOND;
}

/**
 * Whether the screen is locked, from `ioreg -n Root -d1`. No lock key means unlocked.
 * Text mode, not `-a`: the plist mode cannot run inside a sandbox, text mode can.
 */
export function parseLocked(text: string): boolean {
  return /"(IOConsoleLocked|CGSSessionScreenIsLocked)"\s*=\s*Yes/.test(text);
}

/**
 * Asks the machine whether the owner is away: the screen locked, or idle past the threshold.
 * @param idleMinutes the threshold from settings
 * @param ioreg how to run `ioreg`; tests pass a fake
 * @throws Error when it cannot tell
 */
export function isAway(idleMinutes: number, ioreg: Ioreg = realIoreg): boolean {
  if (parseLocked(ioreg(['-n', 'Root', '-d1']))) return true;
  return parseIdleSeconds(ioreg(['-c', 'IOHIDSystem', '-d', '4'])) >= idleMinutes * 60;
}
