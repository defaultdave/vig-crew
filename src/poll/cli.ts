/**
 * `npm run poll`: one poll, started by hand or by the scheduler.
 * Exit 0 when every watched repo was read, 1 when anything could not run.
 */
import { parseArgs } from 'node:util';
import { createGh } from '../gh.ts';
import { defaultPath, loadSettings } from '../settings.ts';
import { withLock } from '../schedule/lock.ts';
import { recordNoStart, runPoll } from './poll.ts';

// Known only once settings are read; a poll that cannot read them has nowhere to record that.
let stateDir: string | undefined = process.env.VIG_CREW_STATE;

/** Settings and arguments, or `null` once their failure is recorded. */
async function start(): Promise<{ settings: ReturnType<typeof loadSettings>; stateDir: string } | null> {
  try {
    const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' } } });
    stateDir = values.state ?? stateDir;
    const settings = loadSettings(values.settings ?? defaultPath());
    return { settings, stateDir: stateDir ?? settings.state.dir };
  } catch (e) {
    // Settings or arguments that cannot be read are a "could not run" too, not a silent exit.
    const message = e instanceof Error ? e.message : String(e);
    const dir = stateDir;
    if (dir) await withLock(dir, 'poll', new Date(), () => recordNoStart(dir, 'bad_settings', message, new Date()));
    console.error(`poll could not run: ${message}`);
    process.exitCode = 1;
    return null;
  }
}

const ready = await start();
// runPoll records its own failure (a state folder it cannot write); here it is only reported.
if (ready) try {
  const run = await withLock(ready.stateDir, 'poll', new Date(), () => runPoll({ settings: ready.settings, stateDir: ready.stateDir, gh: createGh(), now: () => new Date() }));
  const kept = run === 'held' ? 0 : run.repos.reduce((n, r) => n + r.kept, 0);
  if (run === 'held') {
    console.error('poll did not start: another run holds the lock');
    process.exitCode = 1;
  } else if (run.result === 'ok') {
    console.log(`poll ok: ${run.repos.length} repos, ${kept} PRs kept, ${run.events} new events`);
  } else {
    const where = run.repos.filter((r) => r.result === 'could_not_run').map((r) => `${r.repo} (${r.reason})`);
    console.error(`poll could not run: ${where.length > 0 ? where.join(', ') : run.reason}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`poll could not run: state folder: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
