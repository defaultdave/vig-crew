/**
 * The baseline (RFC 8): one line per merged or closed PR in the watched repos, kept
 * by script, no model. A run reads each repo whole and writes its lines in one append, so a
 * repo that could not be read leaves nothing of itself behind and says so in the run line.
 */
import { GhError } from '../gh.ts';
import type { Gh } from '../gh.ts';
import type { Settings } from '../settings.ts';
import { fetchRepo } from './fetch.ts';
import type { Window } from './fetch.ts';
import { appendLines, appendRun } from './store.ts';
import type { BaselineRun, RepoOutcome } from './store.ts';

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T/;

/** A date (`2026-12-11`, taken as midnight UTC) or a full ISO time. */
function parseTime(text: string, flag: string): Date {
  const d = new Date(DATE.test(text) ? `${text}T00:00:00Z` : ISO.test(text) ? text : NaN);
  if (Number.isNaN(d.getTime())) throw new Error(`${flag}: "${text}" is not a date like 2026-12-11`);
  return d;
}

/**
 * The window of a run. `until` (exclusive) defaults to now, `since` (inclusive) to `windowDays` before `until`.
 * @throws Error when a value is not a date, or the window is empty
 */
export function windowOf(args: { since?: string; until?: string }, now: Date, windowDays: number): Window {
  const until = args.until === undefined ? now : parseTime(args.until, '--until');
  const since = args.since === undefined ? new Date(until.getTime() - windowDays * DAY_MS) : parseTime(args.since, '--since');
  if (since.getTime() >= until.getTime()) throw new Error('--since must be before --until');
  return { since, until };
}

/** The reason a read failed; anything that is not a {@link GhError} is a bad answer. */
const asGhError = (e: unknown): GhError => (e instanceof GhError ? e : new GhError('bad_answer', e instanceof Error ? e.message : String(e)));

export type BaselineDeps = { settings: Settings; stateDir: string; gh: Gh; now: () => Date; window: Window };

/**
 * Reads every watched repo and records what is new.
 * @returns the run line, also appended to `baseline-runs.jsonl`
 */
export function runBaseline(deps: BaselineDeps): BaselineRun {
  const repos: RepoOutcome[] = deps.settings.watch.repos.map((repo) => {
    try {
      const lines = fetchRepo(deps.gh, repo, deps.window);
      return { repo, result: 'ok', found: lines.length, written: appendLines(deps.stateDir, lines) };
    } catch (e) {
      const err = asGhError(e);
      return { repo, result: 'could_not_run', reason: err.reason, message: err.message.replace(/\s+/g, ' ').slice(0, 200), found: 0, written: 0 };
    }
  });
  const run: BaselineRun = {
    at: deps.now().toISOString(),
    since: deps.window.since.toISOString(),
    until: deps.window.until.toISOString(),
    result: repos.every((r) => r.result === 'ok') ? 'ok' : 'could_not_run',
    repos,
  };
  appendRun(deps.stateDir, run);
  return run;
}
