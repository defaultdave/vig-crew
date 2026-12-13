/**
 * `npm run tick`: one scheduled tick. `npm run schedule -- print|install|uninstall`: the launchd job.
 * Exit 0 when the tick's steps ended well or the job command worked, 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultPath, loadSettings } from '../settings.ts';
import { LABEL, jobNode, jobPath, plist } from './launchd.ts';
import { HANDED_LOCK } from './lock.ts';
import { runTick } from './tick.ts';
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
    const r = spawnSync(process.execPath, [CLI[step], '--settings', settingsPath, '--state', stateDir], { encoding: 'utf8', timeout: limitMs, killSignal: 'SIGKILL', env: { ...process.env, [HANDED_LOCK]: String(process.pid) } });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
      console.error(`${new Date().toISOString()} ${step}: passed its time limit and was stopped`);
      return 'timed_out';
    }
    if (r.status === 0) return 'ok';
    console.error(`${new Date().toISOString()} ${step}: exit ${r.status}\n${r.stdout}${r.stderr}`.trimEnd());
    return 'failed';
  };

const launchAgent = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? 0}`;

/** Runs launchctl; the arguments are fixed or come from this file, never from settings text. */
function launchctl(args: string[]): { ok: boolean; said: string } {
  const r = spawnSync('launchctl', args, { encoding: 'utf8' });
  return { ok: r.status === 0, said: `${r.stdout}${r.stderr}`.trim() };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { settings: { type: 'string' }, state: { type: 'string' } } });
  const settingsPath = resolve(values.settings ?? defaultPath());
  const settings = loadSettings(settingsPath);
  // A folder named here, not in settings, goes into the job too, so the job writes where this run does.
  const namedState = values.state ?? process.env.VIG_CREW_STATE;
  const stateDir = namedState ?? settings.state.dir;
  const command = positionals[0] ?? 'tick';

  if (command === 'tick') {
    const r = await runTick({ settings, stateDir, now: () => new Date(), run: runStep(settingsPath, stateDir) });
    if (r === 'held') {
      console.error(`${new Date().toISOString()} tick did not start: another run holds the lock`);
      process.exitCode = 1;
    } else if (r.polled === 'failed' || r.polled === 'timed_out' || r.notified !== 'ok') process.exitCode = 1;
    return;
  }

  const logDir = join(stateDir, 'logs');
  const path = jobPath(process.env.PATH ?? '/usr/bin:/bin');
  const job = { node: jobNode(path, existsSync, process.execPath), script: fileURLToPath(import.meta.url), settingsPath, stateDir: namedState === undefined ? null : resolve(namedState), logDir, path };
  if (command === 'print') {
    process.stdout.write(plist(job));
  } else if (command === 'install') {
    mkdirSync(logDir, { recursive: true });
    mkdirSync(dirname(launchAgent), { recursive: true });
    writeFileSync(launchAgent, plist(job));
    launchctl(['bootout', `${domain}/${LABEL}`]); // an older copy, if loaded; absent is fine
    const r = launchctl(['bootstrap', domain, launchAgent]);
    if (!r.ok) throw new Error(`launchctl bootstrap failed: ${r.said}`);
    console.log(`schedule installed: ${LABEL} runs a tick every minute; log at ${join(logDir, 'tick.log')}`);
  } else if (command === 'uninstall') {
    const r = launchctl(['bootout', `${domain}/${LABEL}`]);
    rmSync(launchAgent, { force: true });
    console.log(r.ok ? `schedule removed: ${LABEL}` : `schedule was not loaded; removed ${launchAgent} if it was there`);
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
