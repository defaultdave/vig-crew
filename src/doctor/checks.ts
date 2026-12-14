/**
 * The checks behind `npm run doctor`: a read-only preflight for a fresh machine (RFC 5.10).
 * Pure: every fact about the machine comes in through {@link Probe}, so a table test reaches each
 * line without a network, a `gh`, or a launchd. Nothing here writes, prints a token, or calls a model.
 */
import { isAbsolute, relative, resolve } from 'node:path';
import { parseSettings } from '../settings.ts';
import type { Settings } from '../settings.ts';

/** How one check ended. `info` is a fact, not a verdict. */
export type Level = 'ok' | 'warn' | 'fail' | 'info';

/** One printed line: what was checked and, unless it is fine, how to put it right. */
export type Line = { level: Level; what: string; fix?: string };

/** What a finished command looked like; `errorCode` is `ENOENT` when the program is not installed. */
export type Out = { status: number | null; stdout: string; stderr: string; errorCode?: string };

/** Everything the checks read from the machine. The real one is in `cli.ts`; tests pass a table. */
export type Probe = {
  /** Runs a program with a time limit; never throws. */
  run: (cmd: string, args: string[]) => Out;
  nodeVersion: string;
  /** `engines.node` from package.json, such as `>=24`, or `null` when absent. */
  enginesNode: string | null;
  platform: string;
  settingsPath: string;
  /** The settings file's text, or `null` when it is not there. */
  settingsText: string | null;
  /** The folder this repo is checked out in. */
  repoRoot: string;
  /** Whether a folder can be written to: the folder itself, or the nearest one that exists above it. */
  writable: (dir: string) => { ok: boolean; exists: boolean };
  /** The private names list, as the names check would find it, or `null` for none. */
  namesList: string | null;
  exists: (path: string) => boolean;
  /** The launchd job's property list, or `null` when it is not installed. */
  jobPlist: string | null;
  /** Whether launchd has the job loaded: `null` when that could not be asked (not macOS, or `launchctl` failed to run). */
  jobLoaded: boolean | null;
  /** The home folder, for the macOS folders a background job may not read. */
  home: string;
  /** Where `src/schedule/cli.ts` is in this checkout: what a job installed from here would run. */
  tickScript: string;
};

const line = (level: Level, what: string, fix?: string): Line => (fix === undefined ? { level, what } : { level, what, fix });
const first = (text: string): string => (text.trim().split('\n')[0] ?? '').slice(0, 160);
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The major version a range such as `>=24` or `>=24.1.0` asks for, or `null` for any other shape. */
export function minMajor(range: string): number | null {
  const m = /^>=\s*v?(\d+)(?:\.\d+){0,2}$/.exec(range.trim());
  return m ? Number(m[1]) : null;
}

/** Node against `engines.node`. */
export function nodeCheck(version: string, range: string | null): Line {
  if (range === null) return line('warn', `Node ${version}: package.json names no engines.node`, 'add "engines": { "node": ">=24" }');
  const need = minMajor(range);
  if (need === null) return line('warn', `Node ${version}: cannot read engines.node "${range}"`, 'use a range such as ">=24"');
  const have = Number(version.split('.')[0]);
  return have >= need ? line('ok', `Node ${version} meets ${range}`) : line('fail', `Node ${version} is older than ${range}`, `install Node ${need} or newer (Homebrew: brew install node), then open a new terminal`);
}

/** Whether `git` and `gh` are there, with versions. */
export function toolChecks(run: Probe['run']): Line[] {
  const git = run('git', ['--version']);
  const gh = run('gh', ['--version']);
  return [
    git.status === 0 ? line('ok', `git: ${first(git.stdout)}`) : line('fail', 'git is not installed', 'install the Xcode command line tools: xcode-select --install'),
    gh.status === 0 ? line('ok', `gh: ${first(gh.stdout)}`) : line('fail', 'gh is not installed', 'install the GitHub CLI from https://cli.github.com, or brew install gh'),
  ];
}

/** Settings parsed, or the reason they could not be. */
export function settingsCheck(p: Pick<Probe, 'settingsPath' | 'settingsText'>): { line: Line; settings: Settings | null; raw: unknown } {
  if (p.settingsText === null) return { line: line('fail', `no settings file at ${p.settingsPath}`, 'run npm run setup'), settings: null, raw: null };
  let raw: unknown;
  try {
    raw = JSON.parse(p.settingsText);
  } catch (e) {
    return { line: line('fail', `settings at ${p.settingsPath} are not valid JSON (${message(e)})`, 'fix the file, or run npm run setup'), settings: null, raw: null };
  }
  try {
    return { line: line('ok', `settings at ${p.settingsPath} are valid`), settings: parseSettings(raw), raw };
  } catch (e) {
    return { line: line('fail', `settings at ${p.settingsPath} are not valid: ${message(e).replace(/\s*\n\s*/g, '; ')}`, 'fix the file, or run npm run setup'), settings: null, raw };
  }
}

/** The agent, box and test-bed sections: this machine runs read-only, so each should be null or absent. */
export function agentOffCheck(s: Settings): Line {
  const on = (['agent', 'box', 'testbed'] as const).filter((k) => s[k] !== null);
  return on.length === 0
    ? line('ok', 'agent, box and testbed are off: every repo takes the owner publish route')
    : line('warn', `settings turn on ${on.join(', ')}: agents stay off on this machine until their own steps are done`, `leave ${on.join(', ')} out of the settings file here`);
}

/** What a failed `gh` call says went wrong, so a network or rate-limit problem is not blamed on the sign-in. */
export type GhFailure = 'saml' | 'not_found' | 'rate_limit' | 'network' | 'signed_out' | 'other';

/** Sorts a failed `gh` result by cause. */
export function classifyGh(r: Out): GhFailure {
  const said = r.stderr;
  if (/saml|sso/i.test(said)) return 'saml';
  if (/not found|http 404/i.test(said)) return 'not_found';
  if (/rate limit/i.test(said)) return 'rate_limit';
  if (r.errorCode === 'ETIMEDOUT' || r.status === null || /error connecting|internet connection|dial tcp|no such host|timeout|proxy|tls|certificate/i.test(said)) return 'network';
  if (/gh auth login|bad credentials|http 401|requires authentication/i.test(said)) return 'signed_out';
  return 'other';
}

/** The login `gh` is signed in as, or the reason it is not; `blocked` says why the repo reads cannot go on. */
export function ghLogin(run: Probe['run']): { login: string | null; blocked: string | null; line: Line } {
  const r = run('gh', ['api', 'user', '--jq', '.login']);
  if (r.errorCode === 'ENOENT') return { login: null, blocked: 'gh is not installed', line: line('fail', 'gh is not installed, so its login cannot be read') };
  if (r.status === 0 && r.stdout.trim() !== '') return { login: r.stdout.trim(), blocked: null, line: line('ok', `gh is signed in as ${r.stdout.trim()}`) };
  const said = first(r.stderr) || 'no answer';
  switch (classifyGh(r)) {
    case 'network':
      return { login: null, blocked: 'GitHub could not be reached', line: line('fail', `GitHub could not be reached, so the sign-in could not be checked (${said})`, 'check the network, VPN or proxy, then run doctor again; signing in again will not fix this') };
    case 'rate_limit':
      return { login: null, blocked: 'GitHub is rate limiting this account', line: line('fail', `GitHub is rate limiting this account, so the sign-in could not be checked (${said})`, 'wait a few minutes and run doctor again') };
    case 'signed_out':
      return { login: null, blocked: 'gh is not signed in', line: line('fail', `gh is not signed in (${said})`, 'run gh auth login with the account that reviews PRs here, then authorize the token for the organization (SSO) if it asks') };
    default:
      return { login: null, blocked: 'the sign-in could not be read', line: line('fail', `gh could not read the signed-in account (${said})`, 'run gh api user by hand to see the full message') };
  }
}

/** Signed-in login against `who.login`. */
export function loginMatch(signedIn: string, expected: string): Line {
  return signedIn.toLowerCase() === expected.toLowerCase()
    ? line('ok', `signed-in login matches who.login (${expected})`)
    : line('fail', `gh is signed in as ${signedIn} but settings say who.login is ${expected}`, 'sign in as that account with gh auth login, or fix who.login in settings');
}

/** The state folder: outside this checkout, and somewhere that can be written. */
export function stateCheck(dir: string, p: Pick<Probe, 'repoRoot' | 'writable'>): Line[] {
  const rel = relative(resolve(p.repoRoot), resolve(dir));
  const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  const w = p.writable(dir);
  return [
    inside ? line('fail', `state.dir ${dir} is inside this checkout`, 'pick a folder outside the repo in settings') : line('ok', `state.dir ${dir} is outside this checkout`),
    w.ok ? line('ok', `state.dir ${dir} is writable${w.exists ? '' : ' (it will be created)'}`) : line('fail', `state.dir ${dir} cannot be written`, 'pick a folder you own in settings, or fix its permissions'),
  ];
}

/** One repo read, by what `gh api repos/<repo>` said. */
export function repoCheck(repo: string, r: Out): Line {
  if (r.status === 0) return line('ok', `${repo} is readable`);
  switch (classifyGh(r)) {
    case 'saml':
      return line('fail', `${repo}: the organization enforces SAML SSO and this token is not authorized for it`, 'run gh auth refresh -h github.com and, in the browser page it opens, authorize the organization; if the page offers no way, an organization owner must approve the GitHub CLI app (GitHub > Settings > Applications > Authorized OAuth Apps > GitHub CLI shows the organizations it may use)');
    case 'not_found':
      return line('fail', `${repo}: not found`, 'check the name in watch.repos; for a private repo, the signed-in account must be able to see it');
    case 'signed_out':
      return line('fail', `${repo}: gh is not signed in`, 'run gh auth login');
    case 'rate_limit':
      return line('fail', `${repo}: rate limited`, 'wait a few minutes and run doctor again');
    case 'network':
      return line('fail', `${repo}: GitHub could not be reached`, 'check the network or a proxy, then run doctor again');
    default:
      return line('fail', `${repo}: could not be read (${first(r.stderr) || 'no answer'})`, 'run gh api repos/<owner>/<name> by hand to see the full message');
  }
}

/** The private names list, if settings or the environment name one. */
export function namesCheck(list: string | null, exists: Probe['exists']): Line {
  if (list === null) return line('warn', 'no private names list is set: the names check runs its generic patterns only', 'put a list outside the repo and name it in settings under names.listFile');
  return exists(list) ? line('ok', `names list found at ${list}`) : line('fail', `names list not found at ${list}`, 'create the file (one term per line) or fix names.listFile in settings');
}

const unxml = (t: string): string => t.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The job's ProgramArguments, in order: `node`, the script, `tick`, then flags. `null` when they cannot be read. */
export function jobArgsOf(plist: string): string[] | null {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist);
  if (m?.[1] === undefined) return null;
  const args = [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((a) => unxml(a[1] ?? ''));
  return args.length === 0 ? null : args;
}

/** The first string in the job's ProgramArguments: the `node` it runs with. */
export function jobNodeOf(plist: string): string | null {
  return jobArgsOf(plist)?.[0] ?? null;
}

/** The `--settings` file baked into the job, or `null` when it has none. */
export function jobSettingsOf(plist: string): string | null {
  const args = jobArgsOf(plist) ?? [];
  const at = args.indexOf('--settings');
  return at === -1 ? null : (args[at + 1] ?? null);
}

/** On macOS a background job may not read these folders without a permission prompt nobody sees. */
const PROTECTED = ['Documents', 'Desktop', 'Downloads'];

/** The protected folder a path is inside (`Documents`, `Desktop`, `Downloads`, `iCloud`), or `null`. */
export function protectedFolder(path: string, home: string): string | null {
  const h = resolve(home);
  const rel = relative(h, resolve(path));
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  const [top, second] = rel.split(/[\\/]/);
  if (top !== undefined && PROTECTED.includes(top)) return top;
  if (top === 'Library' && (second === 'Mobile Documents' || second === 'CloudStorage')) return 'iCloud or a synced drive';
  return null;
}

/** The checkout and the state folder, on a Mac: a scheduled job cannot read them from a protected folder. */
export function folderChecks(p: Pick<Probe, 'platform' | 'home' | 'repoRoot'>, stateDir: string | null): Line[] {
  if (p.platform !== 'darwin') return [];
  const lines: Line[] = [];
  const where: [string, string][] = [['this checkout', p.repoRoot]];
  if (stateDir !== null) where.push(['state.dir', stateDir]);
  for (const [name, path] of where) {
    const folder = protectedFolder(path, p.home);
    if (folder !== null) lines.push(line('warn', `${name} (${path}) is inside ${folder}: macOS blocks a scheduled background job from reading it`, 'use a folder outside Documents, Desktop, Downloads and iCloud, such as ~/code'));
  }
  return lines;
}

/** The schedule on a Mac: whether it is installed, and whether the job's node, script and settings will work under launchd. */
export function scheduleCheck(p: Pick<Probe, 'platform' | 'jobPlist' | 'jobLoaded' | 'exists' | 'home' | 'tickScript' | 'settingsPath'>): Line {
  if (p.platform !== 'darwin') return line('info', `schedule: launchd is macOS only; this is ${p.platform}`);
  if (p.jobPlist === null) return line('info', 'schedule is not installed', 'when the desk matches GitHub, run npm run schedule -- install');
  const reinstall = 'reinstall from this checkout: npm run schedule -- install';
  const args = jobArgsOf(p.jobPlist);
  const [node, script] = args ?? [];
  if (node === undefined) return line('fail', 'schedule is installed but its node path cannot be read', reinstall);
  if (!isAbsolute(node)) return line('fail', `schedule runs node as "${node}", not an absolute path`, reinstall);
  if (!p.exists(node)) return line('fail', `schedule is installed but ${node} is gone`, reinstall);
  if (script === undefined || !isAbsolute(script)) return line('fail', 'schedule is installed but its script path cannot be read', reinstall);
  if (!p.exists(script)) return line('fail', `schedule is installed but its script ${script} is gone (was the clone moved or deleted?)`, reinstall);
  const blocked = protectedFolder(script, p.home);
  if (blocked !== null) return line('fail', `schedule runs ${script}, inside ${blocked}: macOS blocks a background job from reading it, so every tick fails`, 'clone outside Documents, Desktop, Downloads and iCloud, then reinstall: npm run schedule -- install');
  const settings = jobSettingsOf(p.jobPlist);
  if (settings === null || !isAbsolute(settings)) return line('fail', 'schedule is installed but its settings path cannot be read', reinstall);
  if (!p.exists(settings)) return line('fail', `schedule is installed but its settings file ${settings} is gone`, reinstall);
  if (resolve(settings) !== resolve(p.settingsPath)) return line('warn', `schedule polls with settings at ${settings}, not the ${p.settingsPath} doctor checked`, 'run npm run doctor -- --settings with that file, or reinstall with the settings you mean');
  if (resolve(script) !== resolve(p.tickScript)) return line('warn', `schedule runs ${script}, not this checkout's ${p.tickScript}`, reinstall);
  if (p.jobLoaded === false) return line('warn', `schedule file is in place, running ${node} on ${script}, but launchd has not loaded it, so no tick runs`, 'load it: npm run schedule -- install');
  return line('ok', `schedule is installed, running ${node} on ${script}`);
}

/**
 * Whether `launchctl print <job>` found the job: exit 0 is loaded, exit 113 is "could not find service",
 * and anything else (the program missing, a timeout) is unknown.
 */
export function jobLoadedFrom(out: Out): boolean | null {
  if (out.errorCode !== undefined) return null;
  return out.status === 0 ? true : out.status === 113 ? false : null;
}

/** Chat: a fact only. */
export function chatCheck(s: Settings): Line {
  return line('info', s.alerts.chat === null ? 'chat is off (alerts go to the desk and the Mac notification)' : `chat is set: ${s.alerts.chat.adapter}, keychain item ${s.alerts.chat.keychainItem}`);
}

/** NOT_FOUND from `security`: no such keychain item. */
const KEYCHAIN_NOT_FOUND = 44;

/**
 * Whether the keychain item chat reads exists, without reading the secret: `find-generic-password`
 * with no `-w` or `-g` prints attributes only, and nothing of its output is kept. Chat on a system
 * other than macOS has no keychain, so it only warns. Sends nothing.
 */
export function chatKeychainCheck(s: Settings, p: Pick<Probe, 'platform' | 'run'>): Line | null {
  const chat = s.alerts.chat;
  if (chat === null) return null;
  if (p.platform !== 'darwin') return line('warn', `chat is set, but the keychain is macOS only and this is ${p.platform}: chat alerts will fail here`, 'set alerts.chat to null in settings on this machine');
  const add = `security add-generic-password -s ${chat.keychainItem} -a "$USER" -w   (it asks for the webhook address; see docs/second-machine.md)`;
  const r = p.run('security', ['find-generic-password', '-s', chat.keychainItem]);
  if (r.status === 0) return line('ok', `keychain item ${chat.keychainItem} exists (its value was not read)`);
  if (r.errorCode === 'ENOENT') return line('warn', 'security is not installed, so the keychain item could not be checked');
  if (r.status === KEYCHAIN_NOT_FOUND) return line('fail', `keychain item ${chat.keychainItem} not found: chat alerts will fail`, add);
  return line('warn', `keychain item ${chat.keychainItem} could not be checked (security exit ${r.status ?? 'none'})`, 'run npm run notify -- --test-chat to see whether chat works');
}

/** All checks, in the order printed. */
export function runChecks(p: Probe): Line[] {
  const lines: Line[] = [nodeCheck(p.nodeVersion, p.enginesNode), ...toolChecks(p.run)];
  const gh = ghLogin(p.run);
  lines.push(gh.line);
  const cfg = settingsCheck(p);
  lines.push(cfg.line);
  const s = cfg.settings;
  if (s === null) lines.push(...folderChecks(p, null));
  if (s !== null) {
    if (gh.login !== null) lines.push(loginMatch(gh.login, s.who.login));
    lines.push(agentOffCheck(s), ...stateCheck(s.state.dir, p), ...folderChecks(p, s.state.dir));
    if (gh.blocked !== null) lines.push(line('warn', `repo reads skipped: ${gh.blocked}`));
    else for (const repo of s.watch.repos) lines.push(repoCheck(repo, p.run('gh', ['api', `repos/${repo}`, '--jq', '.full_name'])));
  }
  lines.push(namesCheck(p.namesList, p.exists), scheduleCheck(p));
  if (s !== null) {
    lines.push(chatCheck(s));
    const k = chatKeychainCheck(s, p);
    if (k !== null) lines.push(k);
  }
  return lines;
}

/** One line as printed. */
export const format = (l: Line): string => `${l.level.toUpperCase().padEnd(4)}  ${l.what}${l.fix === undefined ? '' : `\n      fix: ${l.fix}`}`;

/** Whether any check failed: the exit code is 1 then. */
export const failed = (lines: Line[]): boolean => lines.some((l) => l.level === 'fail');
