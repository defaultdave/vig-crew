import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type Settings = {
  who: { login: string; teams: string[] };
  /** Where state, the desk, the outbox and evidence are kept: a folder of the owner's choosing, outside the repo. */
  state: { dir: string };
  watch: {
    repos: string[];
    pollMinutes: { day: number; night: number };
    dayHours: { start: number; end: number };
    /** Quiet hours after which the owner's PR, waiting on review, counts as stalled. A starting guess. */
    stalledHours: number;
  };
};

export const defaultPath = (): string =>
  process.env.VIG_CREW_SETTINGS ?? join(homedir(), '.config', 'vig-crew', 'settings.json');

const REPO = /^[\w.-]+\/[\w.-]+$/;
/** Checked by type first: `true >= 1` and `"5" >= 1` hold in JavaScript, and `[["o/r"]]` passes a regex test. */
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isName = (v: unknown): v is string => typeof v === 'string' && REPO.test(v);

/** Expands a leading `~` and makes the path absolute. */
const expand = (path: string): string => resolve(path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path);

export function parseSettings(raw: unknown): Settings {
  const errors: string[] = [];
  const s = raw as Partial<Settings> | null;
  if (!s || typeof s !== 'object') throw new Error('settings: not an object');

  if (typeof s.who?.login !== 'string' || !s.who.login) errors.push('who.login: required');
  const teams = s.who?.teams ?? [];
  if (!Array.isArray(teams) || teams.some((t) => !isName(t))) errors.push('who.teams: list of "org/team"');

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

  if (errors.length) throw new Error(`settings:\n  ${errors.join('\n  ')}`);
  return { who: { login: s.who!.login, teams }, state: { dir: expand(dir as string) }, watch: { repos: repos!, pollMinutes: poll, dayHours: hours, stalledHours } };
}

export function loadSettings(path = defaultPath()): Settings {
  return parseSettings(JSON.parse(readFileSync(path, 'utf8')));
}
