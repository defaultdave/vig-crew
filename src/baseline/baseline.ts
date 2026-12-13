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
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FULL = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** Whether year, month and day name a real day: `2026-02-31` would otherwise roll over to March. */
const real = (y: string, m: string, d: string): boolean => {
  const t = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return t.getUTCFullYear() === Number(y) && t.getUTCMonth() === Number(m) - 1 && t.getUTCDate() === Number(d);
};

/** A date (`2026-12-11`, taken as midnight UTC) or a full time that names its zone (`Z` or `+02:00`). A time with no zone is refused, not read as local. */
function parseTime(text: string, flag: string): Date {
  const m = DATE.exec(text) ?? FULL.exec(text);
  const d = m && real(m[1] ?? '', m[2] ?? '', m[3] ?? '') ? new Date(DATE.test(text) ? `${text}T00:00:00Z` : text) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new Error(`${flag}: "${text}" is not a date like 2026-12-11, or a time with Z or an offset`);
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
      const lines = fetchRepo(deps.gh, repo, deps.window, deps.now);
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
