/**
 * The launchd job that starts a tick every minute (RFC 6). Pure: builds the property list from values.
 * Every value is escaped for XML, and each argument is its own string: no shell reads them.
 */

/** The job's name in launchd. Generic: it names the tool, not its owner. */
export const LABEL = 'vig-crew.tick';

/**
 * The label to use: `VIG_CREW_LABEL` when set, else {@link LABEL}. launchd has one namespace per login, so a
 * second clone, or a rehearsal, that kept the default would replace or remove the real job. The label also names
 * the plist file and goes to `launchctl` as an argument, so only letters, digits, `.`, `_` and `-` are accepted.
 * @throws when the value has any other character, or starts with `-` or `.`
 */
export function labelFrom(env: string | undefined): string {
  if (env === undefined || env === '') return LABEL;
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(env)) throw new Error(`VIG_CREW_LABEL "${env}" is not a usable label: use letters, digits, ".", "_" and "-"`);
  return env;
}

/**
 * The settings file a loaded job polls with, from `launchctl print` output: the argument after `--settings`
 * inside the `arguments = { ... }` block. `null` when the output has no such block.
 */
export function loadedSettings(printed: string): string | null {
  const block = /arguments = \{\n([^}]*)\}/.exec(printed)?.[1];
  if (block === undefined) return null;
  const args = block.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const at = args.indexOf('--settings');
  return at === -1 ? null : (args[at + 1] ?? null);
}

/** What the job runs, and where. */
export type Job = {
  /** The job's name in launchd and its plist file; see {@link labelFrom}. */
  label: string;
  /** Absolute path of the `node` binary to run with. */
  node: string;
  /** Absolute path of `src/schedule/cli.ts` in the checkout. */
  script: string;
  settingsPath: string;
  /** The state folder, when it was named outside settings; `null` lets settings decide. */
  stateDir: string | null;
  /** Folder for the job's own output: the state folder's `logs`. */
  logDir: string;
  /** Seconds between ticks; the tick decides whether a poll is due. */
  tickSeconds: number;
  /** PATH for the job, so it finds `gh`, `osascript`, `ioreg` and `security`. */
  path: string;
};

/**
 * The PATH the job runs with: the installer's own, without npm's per-project folders, which
 * `npm run` puts in front and which mean nothing to a job started by launchd.
 */
export function jobPath(path: string): string {
  return [...new Set(path.split(':').filter((dir) => dir !== '' && !dir.includes('node_modules')))].join(':');
}

/**
 * Picks the `node` the job runs: the first on the PATH, a stable link such as Homebrew's,
 * rather than the versioned folder it points to today, which an upgrade removes.
 * @param exists says whether a path is a file; tests pass a fake
 * @param fallback used when no `node` is on the PATH
 */
export function jobNode(path: string, exists: (file: string) => boolean, fallback: string): string {
  return path.split(':').map((dir) => `${dir}/node`).find(exists) ?? fallback;
}

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const str = (s: string): string => `<string>${xml(s)}</string>`;

/**
 * The property list for the job.
 * @returns the whole file, ready to write to `~/Library/LaunchAgents/<label>.plist`
 */
export function plist(job: Job): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(job.label)}
  <key>ProgramArguments</key>
  <array>${[job.node, job.script, 'tick', '--settings', job.settingsPath, ...(job.stateDir === null ? [] : ['--state', job.stateDir])].map(str).join('')}</array>
  <key>StartInterval</key><integer>${job.tickSeconds}</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key>${str(job.path)}</dict>
  <key>StandardOutPath</key>${str(`${job.logDir}/tick.log`)}
  <key>StandardErrorPath</key>${str(`${job.logDir}/tick.log`)}
</dict>
</plist>
`;
}
