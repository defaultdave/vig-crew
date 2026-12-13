/**
 * Installs and removes the launchd job (RFC 6). Used by `npm run schedule` and by `npm run setup`.
 * launchctl is given fixed arguments and paths this module builds, never text from settings.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings } from '../settings.ts';
import { LABEL, jobNode, jobPath, plist } from './launchd.ts';
import type { Job } from './launchd.ts';

/** Where the job's property list is written. */
export const LAUNCH_AGENT = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const CLI = join(dirname(fileURLToPath(import.meta.url)), 'cli.ts');
const domain = (): string => `gui/${process.getuid?.() ?? 0}`;

function launchctl(args: string[]): { ok: boolean; said: string } {
  const r = spawnSync('launchctl', args, { encoding: 'utf8' });
  return { ok: r.status === 0, said: `${r.stdout}${r.stderr}`.trim() };
}

/**
 * The job for these settings.
 * @param namedState a state folder named outside settings (`--state`, `VIG_CREW_STATE`), passed into the job
 */
export function jobFor(settings: Settings, settingsPath: string, namedState: string | undefined): Job {
  const stateDir = namedState ?? settings.state.dir;
  const path = jobPath(process.env.PATH ?? '/usr/bin:/bin');
  return {
    node: jobNode(path, existsSync, process.execPath),
    script: CLI,
    settingsPath: resolve(settingsPath),
    stateDir: namedState === undefined ? null : resolve(namedState),
    logDir: join(stateDir, 'logs'),
    tickSeconds: settings.schedule.tickSeconds,
    path,
  };
}

/**
 * Writes the job and loads it, replacing a copy already loaded.
 * @returns a line for the owner saying what now runs and where its log is
 * @throws when launchd refuses the job
 */
export function installJob(job: Job): string {
  mkdirSync(job.logDir, { recursive: true });
  mkdirSync(dirname(LAUNCH_AGENT), { recursive: true });
  writeFileSync(LAUNCH_AGENT, plist(job));
  launchctl(['bootout', `${domain()}/${LABEL}`]); // an older copy, if loaded; absent is fine
  const r = launchctl(['bootstrap', domain(), LAUNCH_AGENT]);
  if (!r.ok) throw new Error(`launchctl bootstrap failed: ${r.said}`);
  return `schedule installed: ${LABEL} runs a tick every ${job.tickSeconds} seconds while the Mac is awake; log at ${join(job.logDir, 'tick.log')}; remove it with npm run schedule -- uninstall`;
}

/** Unloads the job and removes its file. @returns a line for the owner */
export function uninstallJob(): string {
  const r = launchctl(['bootout', `${domain()}/${LABEL}`]);
  rmSync(LAUNCH_AGENT, { force: true });
  return r.ok ? `schedule removed: ${LABEL}` : `schedule was not loaded; removed ${LAUNCH_AGENT} if it was there`;
}

/** Whether the job's file is in place. */
export const isInstalled = (): boolean => existsSync(LAUNCH_AGENT);
