/**
 * The launchd job that starts a tick every minute (RFC 6). Pure: builds the property list from values.
 * Every value is escaped for XML, and each argument is its own string: no shell reads them.
 */

/** The job's name in launchd. Generic: it names the tool, not its owner. */
export const LABEL = 'vig-crew.tick';
/** launchd starts a tick this often; the tick decides whether a poll is due. */
export const TICK_SECONDS = 60;

/** What the job runs, and where. */
export type Job = {
  /** Absolute path of the `node` binary to run with. */
  node: string;
  /** Absolute path of `src/schedule/cli.ts` in the checkout. */
  script: string;
  settingsPath: string;
  /** The state folder, when it was named outside settings; `null` lets settings decide. */
  stateDir: string | null;
  /** Folder for the job's own output: the state folder's `logs`. */
  logDir: string;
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
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>${[job.node, job.script, 'tick', '--settings', job.settingsPath, ...(job.stateDir === null ? [] : ['--state', job.stateDir])].map(str).join('')}</array>
  <key>StartInterval</key><integer>${TICK_SECONDS}</integer>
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
