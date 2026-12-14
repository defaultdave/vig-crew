import { readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** One agent and the repos where its PRs count as the owner's. The login is `slug`, `app/slug` or `slug[bot]`; each repo is owned by `who.login`. */
export type AgentRule = { login: string; repos: string[] };

export type Settings = {
  who: {
    login: string;
    teams: string[];
    /** Coding agents whose PRs, in the listed repos, count as the owner's (RFC 5.4). */
    agents: AgentRule[];
  };
  /** Where state, the desk, the outbox and evidence are kept: a folder of the owner's choosing, outside the repo. */
  state: { dir: string };
  watch: {
    repos: string[];
    pollMinutes: { day: number; night: number };
    dayHours: { start: number; end: number };
    /** Quiet hours after which the owner's PR, waiting on review, counts as stalled. A starting guess. */
    stalledHours: number;
    /** Until this ISO time every tick polls (fast polling, set from the monitor); after it the day and night values apply again, with no further write. Absent when off. */
    fastPollUntil?: string;
  };
  /** How alerts reach the owner beyond the desk and the Mac notification (RFC 5.5, 5.7). */
  alerts: {
    /** Minutes without keyboard or mouse after which the owner counts as away. */
    idleMinutes: number;
    /** Where alerts go while the owner is away, or `null` for nowhere. The address lives in the keychain item named here. */
    chat: { adapter: 'slack-webhook'; keychainItem: string } | null;
  };
  /** How the launchd job runs, once installed (RFC 5.10). */
  schedule: {
    /** Seconds between ticks. A tick polls only when the day or night interval is due, and redraws the desk. */
    tickSeconds: number;
  };
  /** The baseline of merged and closed PRs (RFC 8). */
  baseline: {
    /** Days a run looks back from its end date when no start date is given. */
    windowDays: number;
  };
  /** The agents' own GitHub identity (a GitHub App). `null` when not set up: `agent-git` then refuses to run, and every repo takes the `owner` publish route (see `publishRoute`). */
  agent: {
    /** The App's KEY=VALUE config file, kept outside the repo and outside the agent sandbox. */
    appConfig: string;
    /** The default repo ("owner/name") an agent token is scoped to when a call names none. */
    repo: string;
    /** Every repo agent-git may act on, each owned by `who.login`. Always holds `repo`, first. A call for any other is refused before a token is minted. */
    repos: string[];
    /** Agents push only to branches under this prefix (default `agent/`). Never `claude/`: owner sessions use it. */
    branchPrefix: string;
  } | null;
  /**
   * The two test-bed repos the test-bed script raises cases in (RFC 5.4 checks against real GitHub), or `null`.
   * `mine` is one where `who.agents` lists the App, so its PRs count as the owner's; `theirs` is one where it does not.
   * Both are in `agent.repos` and `watch.repos`.
   */
  testbed: {
    mine: string;
    theirs: string;
    /** The App's login as `who.agents` lists it, when you have more than one entry. `mine` is checked against that entry, and its name is the one the expected lines show. `null` means any entry that lists the repo. */
    app: string | null;
    /** The installed agent-git launcher the script calls, or `null` for the default install folder. */
    launcher: string | null;
  } | null;
  /**
   * The box (RFC 5.8, 9.11): a dedicated Colima VM that runs code from a PR the owner did not write, one container per run, no network. `null` when not set up.
   * Never the `default` Colima profile and never Docker Desktop: the runner talks to this profile's own socket.
   */
  box: {
    /** The Colima profile that holds the box VM and nothing else. */
    profile: string;
    /** Absolute paths, because launchd's PATH lacks `/usr/local/bin`. */
    colima: string;
    docker: string;
    /** The one Colima release the box has been proven on. A different one ends a run as "could not run". */
    colimaVersion: string;
    /** The only host folder the VM mounts: each run gets an `in` and an `out` folder under it. */
    workDir: string;
    /** A run needs at least this much free disk, in the VM and in `workDir`'s volume. */
    minFreeDiskGB: number;
    cpus: number;
    memoryMB: number;
    pids: number;
    shmMB: number;
    /** Wall-clock limit of one run, enforced inside the container as well as by the runner. */
    wallSeconds: number;
  } | null;
};

/** The settings file at its fixed place, from the passwd entry: neither `VIG_CREW_SETTINGS` nor `$HOME` can move it. Used where the caller is not trusted. */
export const fixedPath = (): string => join(userInfo().homedir, '.config', 'vig-crew', 'settings.json');

export const defaultPath = (): string => process.env.VIG_CREW_SETTINGS ?? join(homedir(), '.config', 'vig-crew', 'settings.json');

/** Shorter ticks only spend time starting processes: the poll itself is never due more than once a minute. */
export const MIN_TICK_SECONDS = 10;

const REPO = /^[\w.-]+\/[\w.-]+$/;
/** Checked by type first: `true >= 1` and `"5" >= 1` hold in JavaScript, and `[["o/r"]]` passes a regex test. */
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isName = (v: unknown): v is string => typeof v === 'string' && REPO.test(v);
const AGENT = /^(app\/)?[\w.-]+(\[bot\])?$/;

/** Expands a leading `~` and makes the path absolute. */
/** The characters a box folder may have: the reaper in the VM takes the heartbeat path inside a shell script, so nothing else is allowed. */
export const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

const expand = (path: string): string => resolve(path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path);

const agentKey = (login: string): string => login.toLowerCase().replace(/^app\//, '').replace(/\[bot\]$/, '');
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** How agents publish to a repo: `app` through agent-git, as the App, or `owner`: a local branch and a drafted PR the owner publishes. */
export type PublishRoute = 'app' | 'owner';

/** `app` only for a repo in `agent.repos` (case ignored); every other repo, and every repo when `agent` is null, is `owner`. */
export const publishRoute = (settings: Pick<Settings, 'agent'>, repo: string): PublishRoute =>
  settings.agent?.repos.some((r) => sameName(r, repo)) ? 'app' : 'owner';

/** Whether `repo` is shaped like "owner/name". */
export const isRepoName = isName;

/** `agent.repo` first, then `agent.repos` without repeats. Each extra repo must be "owner/name" and owned by the owner. */
function agentRepoList(agent: Partial<NonNullable<Settings['agent']>> | null, owner: string, errors: string[]): string[] {
  if (agent === null || !isName(agent.repo)) return [];
  const extra: unknown = agent.repos ?? [];
  if (!Array.isArray(extra) || extra.some((r) => !isName(r))) {
    errors.push('agent.repos: list of "owner/repo"');
    return [agent.repo];
  }
  const list = [agent.repo];
  const installOwner = agent.repo.split('/')[0] ?? '';
  for (const r of extra as string[]) {
    if (owner && !sameName(r.split('/')[0] ?? '', owner)) errors.push(`agent.repos: ${r} is not owned by who.login`);
    // One installation covers one account, and a token is asked for by repo name inside it: the whole list shares agent.repo's owner.
    else if (!sameName(r.split('/')[0] ?? '', installOwner)) errors.push(`agent.repos: ${r} is not owned by ${installOwner}, the owner of agent.repo (one App installation covers one account)`);
    else if (!list.some((l) => sameName(l, r))) list.push(r);
  }
  return list;
}

/** The test-bed section: both repos named, allowed for the agent, watched, and one counted as the owner's and one not. */
function testbedOf(raw: Partial<NonNullable<Settings['testbed']>> | null, agentRepos: string[], watched: unknown, agents: AgentRule[], errors: string[]): Settings['testbed'] {
  if (raw === null) return null;
  if (typeof raw !== 'object' || !isName(raw.mine) || !isName(raw.theirs)) {
    errors.push('testbed: { "mine": "owner/repo", "theirs": "owner/repo" } or left out');
    return null;
  }
  const { mine, theirs } = raw;
  const watching = Array.isArray(watched) ? (watched as string[]) : [];
  const app = raw.app ?? null;
  if (app !== null && !(typeof app === 'string' && AGENT.test(app) && agents.some((a) => typeof a?.login === 'string' && agentKey(a.login) === agentKey(app)))) {
    errors.push('testbed.app: a login that who.agents lists');
    return null;
  }
  /** Whether the entry for the App (the named one, else any entry) lists the repo. */
  const listing = (repo: string): boolean => agents.some((a) => (app === null || (typeof a.login === 'string' && agentKey(a.login) === agentKey(app))) && Array.isArray(a.repos) && a.repos.some((r) => sameName(r, repo)));
  if (sameName(mine, theirs)) errors.push('testbed: mine and theirs must be two different repos');
  for (const [role, repo] of [['mine', mine], ['theirs', theirs]] as const) {
    if (!agentRepos.some((r) => sameName(r, repo))) errors.push(`testbed.${role}: ${repo} must be in agent.repos`);
    if (!watching.some((r) => sameName(r, repo))) errors.push(`testbed.${role}: ${repo} must be in watch.repos`);
  }
  if (!listing(mine)) errors.push(`testbed.mine: must be a repo where who.agents lists the App${app === null ? '' : ` (${app})`}, so its PRs count as the owner's`);
  if (listing(theirs)) errors.push('testbed.theirs: must be a repo where who.agents does not list the App (the `testbed.app` entry, when one is named), so its PRs stay someone else\'s');
  const launcher = raw.launcher ?? null;
  if (launcher !== null && !(typeof launcher === 'string' && (isAbsolute(launcher) || launcher.startsWith('~/')))) errors.push('testbed.launcher: an absolute path, or "~/..."');
  return { mine, theirs, app, launcher: typeof launcher === 'string' ? expand(launcher) : null };
}

/** The box section: every value has a default, the paths are absolute, and the profile is never `default`. */
function boxOf(raw: Partial<NonNullable<Settings['box']>> | null | undefined, errors: string[]): Settings['box'] {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') {
    errors.push('box: an object or left out');
    return null;
  }
  const before = errors.length;
  const profile = raw.profile ?? 'vig-box';
  if (!(typeof profile === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(profile) && profile !== 'default')) errors.push('box.profile: a Colima profile name for boxes only, never "default"');
  const path = (key: 'colima' | 'docker', fallback: string): string => {
    const v = raw[key] ?? fallback;
    if (!(typeof v === 'string' && isAbsolute(v))) errors.push(`box.${key}: an absolute path`);
    return typeof v === 'string' ? v : fallback;
  };
  const colima = path('colima', '/opt/homebrew/bin/colima');
  const docker = path('docker', '/usr/local/bin/docker');
  const colimaVersion = raw.colimaVersion ?? '0.10.3';
  if (!(typeof colimaVersion === 'string' && /^\d+\.\d+\.\d+$/.test(colimaVersion))) errors.push('box.colimaVersion: "major.minor.patch"');
  const workDir = raw.workDir ?? '~/vig-box-work';
  if (!(typeof workDir === 'string' && (isAbsolute(workDir) || workDir.startsWith('~/')))) errors.push('box.workDir: an absolute path, or "~/..."');
  else if (!SAFE_PATH.test(expand(workDir))) errors.push('box.workDir: letters, digits, "." "_" "-" and "/" only, once "~" is expanded (the reaper in the VM takes the path in a script)');
  const whole = (key: 'minFreeDiskGB' | 'cpus' | 'memoryMB' | 'pids' | 'shmMB' | 'wallSeconds', fallback: number): number => {
    const v = raw[key] ?? fallback;
    if (!(isNum(v) && Number.isInteger(v) && v >= 1)) errors.push(`box.${key}: a whole number, at least 1`);
    return isNum(v) ? v : fallback;
  };
  const limits = { minFreeDiskGB: whole('minFreeDiskGB', 10), cpus: whole('cpus', 1), memoryMB: whole('memoryMB', 1024), pids: whole('pids', 256), shmMB: whole('shmMB', 512), wallSeconds: whole('wallSeconds', 600) };
  if (errors.length > before) return null;
  return { profile: profile as string, colima, docker, colimaVersion: colimaVersion as string, workDir: expand(workDir as string), ...limits };
}

/** The settings file is not valid: `errors` holds one line per problem, each starting with the key it concerns (`watch.dayHours: ...`). */
export class SettingsError extends Error {
  errors: string[];
  constructor(errors: string[]) {
    super(`settings:\n  ${errors.join('\n  ')}`);
    this.errors = errors;
  }
}

/** An ISO-8601 time with a zone, as `Date.prototype.toISOString` writes it or with an offset. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const isIsoTime = (v: unknown): v is string => typeof v === 'string' && ISO_TIME.test(v) && !Number.isNaN(Date.parse(v));

export function parseSettings(raw: unknown): Settings {
  const errors: string[] = [];
  const s = raw as (Omit<Partial<Settings>, 'alerts' | 'schedule' | 'baseline' | 'agent' | 'testbed' | 'box'> & { alerts?: Partial<Settings['alerts']>; schedule?: Partial<Settings['schedule']>; baseline?: Partial<Settings['baseline']>; agent?: Partial<NonNullable<Settings['agent']>> | null; testbed?: Partial<NonNullable<Settings['testbed']>> | null; box?: Partial<NonNullable<Settings['box']>> | null }) | null;
  if (!s || typeof s !== 'object') throw new Error('settings: not an object');

  if (typeof s.who?.login !== 'string' || !s.who.login) errors.push('who.login: required');
  const teams = s.who?.teams ?? [];
  if (!Array.isArray(teams) || teams.some((t) => !isName(t))) errors.push('who.teams: list of "org/team"');

  const agents = s.who?.agents ?? [];
  const ownerOf = (repo: string): string => repo.split('/')[0]?.toLowerCase() ?? '';
  if (!Array.isArray(agents)) errors.push('who.agents: list of { "login", "repos" }');
  else {
    for (const a of agents as Partial<AgentRule>[]) {
      const shown = JSON.stringify(a);
      if (typeof a?.login !== 'string' || !AGENT.test(a.login)) errors.push(`who.agents: ${shown} needs a login as "slug", "app/slug" or "slug[bot]"`);
      else if (!Array.isArray(a.repos) || a.repos.length === 0 || a.repos.some((r) => !isName(r))) errors.push(`who.agents: ${shown} needs repos, a list of "owner/repo"`);
      else if (typeof s.who?.login === 'string' && a.repos.some((r) => ownerOf(r) !== s.who!.login.toLowerCase())) errors.push(`who.agents: ${shown} lists a repo not owned by who.login`);
    }
  }

  const dir = s.state?.dir;
  if (typeof dir !== 'string' || !dir) errors.push('state.dir: required, a folder outside the repo');

  const repos = s.watch?.repos;
  if (!Array.isArray(repos) || repos.length === 0) errors.push('watch.repos: at least one "owner/repo"');
  else for (const r of repos) if (!isName(r)) errors.push(`watch.repos: ${JSON.stringify(r)} is not "owner/repo"`);

  const poll = s.watch?.pollMinutes ?? { day: 5, night: 30 };
  if (!(isNum(poll.day) && isNum(poll.night) && poll.day >= 1 && poll.night >= 1)) errors.push('watch.pollMinutes: day and night must be at least 1');

  const hours = s.watch?.dayHours ?? { start: 8, end: 19 };
  if (!(isNum(hours.start) && isNum(hours.end) && hours.start >= 0 && hours.end <= 24 && hours.start < hours.end)) errors.push('watch.dayHours: 0 <= start < end <= 24');

  const stalledHours = s.watch?.stalledHours ?? 24;
  if (!(isNum(stalledHours) && stalledHours >= 1)) errors.push('watch.stalledHours: at least 1');

  // Past values are fine here: an expired fast-poll time is simply over. The editor bounds a new one.
  const fastPollUntil = s.watch?.fastPollUntil ?? null;
  if (fastPollUntil !== null && !isIsoTime(fastPollUntil)) errors.push('watch.fastPollUntil: an ISO time with a zone, such as 2026-12-14T15:30:00Z');

  const alerts = s.alerts ?? {};
  const idleMinutes = alerts.idleMinutes ?? 15;
  if (!(isNum(idleMinutes) && idleMinutes >= 1)) errors.push('alerts.idleMinutes: at least 1');
  const chat = alerts.chat ?? null;
  // Only one adapter so far; the keychain item name is passed to `security` as an argument, so it is kept to a plain name.
  if (chat !== null && !(chat.adapter === 'slack-webhook' && typeof chat.keychainItem === 'string' && /^[\w.-]+$/.test(chat.keychainItem))) {
    errors.push('alerts.chat: { "adapter": "slack-webhook", "keychainItem": "<keychain item name>" } or null');
  }

  const tickSeconds = s.schedule?.tickSeconds ?? 60;
  if (!(isNum(tickSeconds) && Number.isInteger(tickSeconds) && tickSeconds >= MIN_TICK_SECONDS)) errors.push(`schedule.tickSeconds: a whole number, at least ${MIN_TICK_SECONDS}`);
  // A tick longer than the shortest poll interval would stretch that interval and look like a missed window on every tick.
  else if (isNum(poll.day) && isNum(poll.night) && tickSeconds > Math.min(poll.day, poll.night) * 60) errors.push('schedule.tickSeconds: no longer than the shortest poll interval');

  const windowDays = s.baseline?.windowDays ?? 28;
  if (!(isNum(windowDays) && Number.isInteger(windowDays) && windowDays >= 1 && windowDays <= 366)) errors.push('baseline.windowDays: a whole number of days, 1 to 366');

  // Both are required once the section exists: no default path, because a default would name the owner's config folder in a public repo.
  const agent = s.agent ?? null;
  if (agent !== null && (typeof agent !== 'object' || typeof agent.appConfig !== 'string' || !agent.appConfig || !isName(agent.repo))) {
    errors.push('agent: { "appConfig": "<path to the App config file>", "repo": "owner/name" } or left out');
  } else if (agent !== null && agent.branchPrefix !== undefined && !(typeof agent.branchPrefix === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*\/$/.test(agent.branchPrefix))) {
    errors.push('agent.branchPrefix: a folder-like prefix such as "agent/"');
  } else if (agent !== null && agent.branchPrefix?.toLowerCase() === 'claude/') {
    errors.push('agent.branchPrefix: "claude/" is where the owner\'s own sessions branch; choose another, such as "agent/"');
  }

  const agentRepos = agentRepoList(agent, typeof s.who?.login === 'string' ? s.who.login : '', errors);
  const testbed = testbedOf(s.testbed ?? null, agentRepos, repos, agents as AgentRule[], errors);
  const box = boxOf(s.box, errors);
  if (agent === null && s.testbed) errors.push('testbed: needs the "agent" section');

  if (errors.length) throw new SettingsError(errors);
  return { who: { login: s.who!.login, teams, agents }, state: { dir: expand(dir as string) }, watch: { repos: repos!, pollMinutes: poll, dayHours: hours, stalledHours, ...(fastPollUntil === null ? {} : { fastPollUntil }) }, alerts: { idleMinutes, chat }, schedule: { tickSeconds }, baseline: { windowDays }, agent: agent === null ? null : { appConfig: expand(agent.appConfig as string), repo: agent.repo as string, repos: agentRepos, branchPrefix: agent.branchPrefix ?? 'agent/' }, testbed, box };
}

export function loadSettings(path = defaultPath()): Settings {
  return parseSettings(JSON.parse(readFileSync(path, 'utf8')));
}
