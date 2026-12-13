/**
 * The baseline's files in the state folder: `baseline.jsonl`, one line per finished PR,
 * and `baseline-runs.jsonl`, one line per run saying how each repo went. Written by
 * `npm run baseline` only; appended and flushed to disk, never rewritten.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Reason } from '../gh.ts';
import type { BaselineLine } from './fetch.ts';

const LINES = 'baseline.jsonl';
const RUNS = 'baseline-runs.jsonl';

/** How one repo went in a run. */
export type RepoOutcome = { repo: string; result: 'ok' | 'could_not_run'; reason?: Reason; message?: string; found: number; written: number };

/** One run of the baseline. */
export type BaselineRun = { at: string; since: string; until: string; result: 'ok' | 'could_not_run'; repos: RepoOutcome[] };

/** The identity of a PR in the file. A PR is recorded once, whichever way it ended first. */
export const keyOf = (repo: string, number: number): string => `${repo}#${number}`;

/** Appends text and flushes it. A last line cut short by a crash gets a newline first, so the next line starts clean. */
function appendText(stateDir: string, file: string, text: string): void {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, file);
  const old = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const buf = Buffer.from(`${old !== '' && !old.endsWith('\n') ? '\n' : ''}${text}`);
  const fd = openSync(path, 'a');
  try {
    for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The keys already recorded. A line that does not parse, such as one cut short, is skipped. */
export function recordedKeys(stateDir: string): Set<string> {
  const path = join(stateDir, LINES);
  const keys = new Set<string>();
  if (!existsSync(path)) return keys;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try {
      const v: unknown = JSON.parse(line);
      if (typeof v === 'object' && v !== null && 'repo' in v && 'number' in v && typeof v.repo === 'string' && typeof v.number === 'number') keys.add(keyOf(v.repo, v.number));
    } catch {
      // empty or cut-short line
    }
  }
  return keys;
}

/**
 * Appends the lines not already recorded, in one write, so a repo's lines land together or not at all.
 * @returns how many were written
 */
export function appendLines(stateDir: string, lines: BaselineLine[]): number {
  const have = recordedKeys(stateDir);
  const fresh = lines.filter((l) => {
    const k = keyOf(l.repo, l.number);
    if (have.has(k)) return false;
    have.add(k);
    return true;
  });
  if (fresh.length > 0) appendText(stateDir, LINES, fresh.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return fresh.length;
}

/** Appends one line saying how a run went. */
export function appendRun(stateDir: string, run: BaselineRun): void {
  appendText(stateDir, RUNS, `${JSON.stringify(run)}\n`);
}
