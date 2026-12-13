/**
 * The only module that runs `osascript`: one macOS notification (RFC 5.5, 6).
 * The title and body go in as arguments to a fixed script, never as part of
 * its source, so text from GitHub cannot become AppleScript.
 */
import { spawnSync } from 'node:child_process';

/** One notification. Plain text: see `plain` in alerts.ts. */
export type Note = { title: string; body: string };

/** Shows a notification, or throws with why it could not. */
export type Notifier = (note: Note) => void;

/** What a finished `osascript` looked like: the part of `spawnSync`'s result we read. */
export type Ran = { status: number | null; stderr: string; errorCode?: string };

/** Starts `osascript` with these arguments. Swapped out in tests. */
export type Run = (args: string[]) => Ran;

/** The script never changes; argv carries the text. */
export const SCRIPT = ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run'];

/** Long enough for a notification to be handed over, short enough that a stuck one cannot hold the run. */
const TIME_LIMIT_MS = 10_000;

const realRun: Run = (args) => {
  const r = spawnSync('osascript', args, { encoding: 'utf8', timeout: TIME_LIMIT_MS });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return { status: r.status, stderr: r.stderr ?? '', ...(code ? { errorCode: code } : {}) };
};

/**
 * Builds a {@link Notifier} on top of `osascript`.
 * @param run how to start `osascript`; tests pass a fake
 * @throws Error naming why the notification was not shown
 */
export function macNotifier(run: Run = realRun): Notifier {
  return (note) => {
    // osascript stops reading options at its first plain argument. The title is ours and starts with a letter,
    // so a body from GitHub that starts with "-" is still only an argument.
    if (!/^\w/.test(note.title)) throw new Error('notification title must start with a letter or digit');
    const r = run([...SCRIPT, note.title, note.body]);
    if (r.errorCode === 'ENOENT') throw new Error('osascript not found: notifications need macOS');
    if (r.errorCode === 'ETIMEDOUT') throw new Error('osascript did not finish in time');
    if (r.status !== 0) throw new Error(`osascript failed: ${(r.stderr.trim().split('\n')[0] ?? '').slice(0, 200) || `exit ${r.status}`}`);
  };
}
