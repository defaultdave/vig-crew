/**
 * `npm run tick`: one scheduled tick. `npm run schedule -- print|install|uninstall`: the launchd job.
 * Exit 0 when the tick's steps ended well or the job command worked, 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultPath, loadSettings } from '../settings.ts';
import { ForeignJobError, currentLabel, installJob, jobFor, uninstallJob } from './install.ts';
import { plist } from './launchd.ts';
import { HANDED_LOCK } from './lock.ts';
import { runTick } from './tick.ts';
import { sleptSince } from '../sleep.ts';
import type { StepRunner } from './tick.ts';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = { poll: join(here, '..', 'poll', 'cli.ts'), notify: join(here, '..', 'notify', 'cli.ts') };

/**
 * Runs a step as its own process. Its output is kept back unless it failed, so the job's log
 * holds what went wrong and not a line a minute.
 */
const runStep =
  (settingsPath: string, stateDir: string): StepRunner =>
  (step, limitMs) => {
    const started = Date.now();
    const r = spawnSync(process.execPath, [CLI[step], '--settings', settingsPath, '--state', stateDir], { encoding: 'utf8', timeout: limitMs, killSignal: 'SIGKILL', env: { ...process.env, [HANDED_LOCK]: String(process.pid) } });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
      if (sleptSince(started)) {
        console.error(`${new Date().toISOString()} ${step}: stopped at its time limit after the Mac slept`);
        return 'slept';
      }
      console.error(`${new Date().toISOString()} ${step}: passed its time limit and was stopped`);
      return 'timed_out';
    }
    if (r.status === 0) return 'ok';
    console.error(`${new Date().toISOString()} ${step}: exit ${r.status}\n${r.stdout}${r.stderr}`.trimEnd());
    return 'failed';
  };

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { settings: { type: 'string' }, state: { type: 'string' }, force: { type: 'boolean' } } });
  const settingsPath = resolve(values.settings ?? defaultPath());
  const command = positionals[0] ?? 'tick';
  // Undo must work after the settings file is gone, and it only needs the file's path to know whose job it is.
  if (command === 'uninstall') {
    try {
      console.log(uninstallJob(currentLabel(), settingsPath, values.force === true));
    } catch (e) {
      throw e instanceof ForeignJobError ? e.reworded(values.settings ?? null) : e;
    }
    return;
  }
  const settings = loadSettings(settingsPath);
  // A folder named here, not in settings, goes into the job too, so the job writes where this run does.
  const namedState = values.state ?? process.env.VIG_CREW_STATE;
  const stateDir = namedState ?? settings.state.dir;

  if (command === 'tick') {
    const r = await runTick({ settings, stateDir, now: () => new Date(), run: runStep(settingsPath, stateDir) });
    if (r === 'held') {
      console.error(`${new Date().toISOString()} tick did not start: another run holds the lock`);
      process.exitCode = 1;
    } else if (r.polled === 'failed' || r.polled === 'timed_out' || r.notified !== 'ok') process.exitCode = 1;
    return;
  }

  const job = jobFor(settings, settingsPath, namedState);
  if (command === 'print') {
    process.stdout.write(plist(job));
  } else if (command === 'install') {
    try {
      console.log(installJob(job, values.force === true));
    } catch (e) {
      throw e instanceof ForeignJobError ? e.reworded(values.settings ?? null) : e;
    }
  } else {
    throw new Error(`unknown command "${command}": use tick, print, install or uninstall`);
  }
}

try {
  await main();
} catch (e) {
  console.error(`schedule could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
