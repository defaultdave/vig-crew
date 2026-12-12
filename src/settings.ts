import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Settings = {
  who: { login: string; teams: string[] };
  watch: {
    repos: string[];
    pollMinutes: { day: number; night: number };
    dayHours: { start: number; end: number };
  };
};

export const defaultPath = (): string =>
  process.env.VIG_CREW_SETTINGS ?? join(homedir(), '.config', 'vig-crew', 'settings.json');

const REPO = /^[\w.-]+\/[\w.-]+$/;

export function parseSettings(raw: unknown): Settings {
  const errors: string[] = [];
  const s = raw as Partial<Settings> | null;
  if (!s || typeof s !== 'object') throw new Error('settings: not an object');

  if (typeof s.who?.login !== 'string' || !s.who.login) errors.push('who.login: required');
  const teams = s.who?.teams ?? [];
  if (!Array.isArray(teams) || teams.some((t) => !REPO.test(t))) errors.push('who.teams: list of "org/team"');

  const repos = s.watch?.repos;
  if (!Array.isArray(repos) || repos.length === 0) errors.push('watch.repos: at least one "owner/repo"');
  else for (const r of repos) if (!REPO.test(r)) errors.push(`watch.repos: "${r}" is not "owner/repo"`);

  const poll = s.watch?.pollMinutes ?? { day: 5, night: 30 };
  if (!(poll.day >= 1 && poll.night >= 1)) errors.push('watch.pollMinutes: day and night must be at least 1');

  const hours = s.watch?.dayHours ?? { start: 8, end: 19 };
  if (!(hours.start >= 0 && hours.end <= 24 && hours.start < hours.end)) errors.push('watch.dayHours: 0 <= start < end <= 24');

  if (errors.length) throw new Error(`settings:\n  ${errors.join('\n  ')}`);
  return { who: { login: s.who!.login, teams }, watch: { repos: repos!, pollMinutes: poll, dayHours: hours } };
}

export function loadSettings(path = defaultPath()): Settings {
  return parseSettings(JSON.parse(readFileSync(path, 'utf8')));
}
