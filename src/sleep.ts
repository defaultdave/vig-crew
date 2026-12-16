/**
 * Whether the Mac went to sleep while a step ran. A step that the system put to sleep part way
 * (a Power Nap wake that sleeps again, a closed lid) runs past its time limit through no fault of
 * its own; that stop is "slept", not "could not run", and it does not alert.
 *
 * macOS keeps the time of the last sleep in `kern.sleeptime`. Elsewhere, or when it cannot be read,
 * the answer is "did not sleep", so a real hang is never hidden.
 */
import { spawnSync } from 'node:child_process';

/**
 * The last sleep time in `sysctl -n kern.sleeptime` output, such as `{ sec = 1797403914, usec = 589452 } Wed Dec 16 …`.
 * @returns milliseconds since the epoch, or `null` when the text has no time
 */
export function parseSleepTime(text: string): number | null {
  const m = /sec = (\d+), usec = (\d+)/.exec(text);
  if (!m?.[1] || !m[2]) return null;
  const ms = Number(m[1]) * 1000 + Math.floor(Number(m[2]) / 1000);
  return ms > 0 ? ms : null;
}

/** Reads the last sleep time; `null` off macOS or when `sysctl` fails. Swapped out in tests. */
export type LastSleep = () => number | null;

export const lastSleep: LastSleep = () => {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.sleeptime'], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? parseSleepTime(r.stdout) : null;
};

/**
 * Whether the machine slept after `startedMs`.
 * @param startedMs when the step started, in milliseconds since the epoch
 */
export const sleptSince = (startedMs: number, read: LastSleep = lastSleep): boolean => {
  const at = read();
  return at !== null && at > startedMs;
};
