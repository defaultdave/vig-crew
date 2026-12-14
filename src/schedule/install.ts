/**
 * Installs and removes the launchd job (RFC 6). Used by `npm run schedule` and by `npm run setup`.
 * launchctl is given fixed arguments and paths this module builds, never text from settings.
 * The job's label is `vig-crew.tick` unless `VIG_CREW_LABEL` names another (see `labelFrom`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings } from '../settings.ts';
import { jobNode, jobPath, labelFrom, loadedSettings, plist } from './launchd.ts';
import type { Job } from './launchd.ts';
import { refusalMessage } from './refusal.ts';
import type { Foreign, Refused } from './refusal.ts';

/** What install and uninstall touch outside this module: tests pass fakes. */
export type Ctl = {
  /** Runs `launchctl` with these arguments. */
  launchctl: (args: string[]) => { ok: boolean; said: string };
  /** The folder holding the job's property list. */
  agentsDir: string;
  /** The login's user id, for the `gui/<uid>` domain. */
  uid: number;
};

/** The real thing: `launchctl`, `~/Library/LaunchAgents`, this user. */
export const realCtl: Ctl = {
  launchctl: (args) => {
    const r = spawnSync('launchctl', args, { encoding: 'utf8' });
    return { ok: r.status === 0, said: `${r.stdout}${r.stderr}`.trim() };
  },
  agentsDir: join(homedir(), 'Library', 'LaunchAgents'),
  uid: process.getuid?.() ?? 0,
};

/** The label this run uses: `VIG_CREW_LABEL`, else `vig-crew.tick`. */
export const currentLabel = (): string => labelFrom(process.env.VIG_CREW_LABEL);

/** Where the job's property list is written. */
export const agentFile = (label: string, dir: string = realCtl.agentsDir): string => join(dir, `${label}.plist`);

/** The job's address in launchd. */
export const target = (label: string, uid: number = realCtl.uid): string => `gui/${uid}/${label}`;

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'cli.ts');

/**
 * The job for these settings.
 * @param namedState a state folder named outside settings (`--state`, `VIG_CREW_STATE`), passed into the job
 */
export function jobFor(settings: Settings, settingsPath: string, namedState: string | undefined): Job {
  const stateDir = namedState ?? settings.state.dir;
  const path = jobPath(process.env.PATH ?? '/usr/bin:/bin');
  return {
    label: currentLabel(),
    node: jobNode(path, existsSync, process.execPath),
    script: CLI,
    settingsPath: resolve(settingsPath),
    stateDir: namedState === undefined ? null : resolve(namedState),
    logDir: join(stateDir, 'logs'),
    tickSeconds: settings.schedule.tickSeconds,
    path,
  };
}

/** A refusal to touch a loaded job that is another's; the CLIs re-word it with the `--settings` they were given. */
export class ForeignJobError extends Error {
  readonly which: Refused;
  readonly foreign: Foreign;

  constructor(which: Refused, foreign: Foreign) {
    super(refusalMessage(which, foreign, null));
    this.which = which;
    this.foreign = foreign;
  }

  /** The same refusal, naming the settings file this run was given. */
  reworded(settingsArg: string | null): Error {
    return new Error(refusalMessage(this.which, this.foreign, settingsArg));
  }
}

/**
 * Refuses when a job with this label is loaded and polls with another settings file: it is somebody else's job
 * (another clone, another account's settings), and replacing or removing it would stop theirs.
 * @throws with the label, the other settings file and how to go ahead
 */
function refuseForeign(which: Refused, label: string, settingsPath: string, force: boolean, ctl: Ctl): void {
  if (force) return;
  const r = ctl.launchctl(['print', target(label, ctl.uid)]);
  if (!r.ok) return; // not loaded: nothing of anyone's to damage
  const loaded = loadedSettings(r.said);
  if (loaded !== null && resolve(loaded) === resolve(settingsPath)) return;
  throw new ForeignJobError(which, { label, loaded, mine: settingsPath });
}

/**
 * Writes the job and loads it, replacing a copy already loaded that polls with the same settings.
 * @param force replace a loaded job even when it polls with other settings
 * @returns a line for the owner saying what now runs and where its log is
 * @throws when launchd refuses the job, or the loaded job is another's (see `refuseForeign`)
 */
export function installJob(job: Job, force = false, ctl: Ctl = realCtl): string {
  refuseForeign('install', job.label, job.settingsPath, force, ctl);
  mkdirSync(job.logDir, { recursive: true });
  mkdirSync(ctl.agentsDir, { recursive: true });
  const file = agentFile(job.label, ctl.agentsDir);
  writeFileSync(file, plist(job));
  ctl.launchctl(['bootout', target(job.label, ctl.uid)]); // an older copy, if loaded; absent is fine
  const r = ctl.launchctl(['bootstrap', `gui/${ctl.uid}`, file]);
  if (!r.ok) throw new Error(`launchctl bootstrap failed: ${r.said}`);
  return `schedule installed: ${job.label} runs a tick every ${job.tickSeconds} seconds while the Mac is awake; log at ${join(job.logDir, 'tick.log')}; remove it with npm run schedule -- uninstall`;
}

/**
 * Unloads the job and removes its file. It needs no settings file: it only needs to know whose job it is.
 * @param settingsPath the settings file this run would poll with; a loaded job that polls with another is left alone
 * @param force remove it even then
 * @returns a line for the owner
 * @throws when the loaded job is another's (see `refuseForeign`)
 */
export function uninstallJob(label: string, settingsPath: string, force = false, ctl: Ctl = realCtl): string {
  refuseForeign('uninstall', label, settingsPath, force, ctl);
  const r = ctl.launchctl(['bootout', target(label, ctl.uid)]);
  rmSync(agentFile(label, ctl.agentsDir), { force: true });
  return r.ok ? `schedule removed: ${label}` : `schedule was not loaded; removed ${agentFile(label, ctl.agentsDir)} if it was there`;
}

/** Whether the job's file is in place. */
export const isInstalled = (): boolean => existsSync(agentFile(currentLabel()));
