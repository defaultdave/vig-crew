/**
 * Everything the poll writes, in one place (RFC 5.3). Files only; no other
 * module touches the state folder.
 *
 * Order matters: events are appended before the snapshots that explain them
 * are replaced. A poll killed in between derives the same events again, and
 * {@link appendEvents} drops the ids the log already holds.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PollEvent, PollState, PrSnapshot, RunRecord } from './types.ts';

const SEGMENT = /^[\w.-]+$/;

/** A repo name becomes two folder names; `.` and `..` would climb out of the state folder. */
function repoDir(stateDir: string, repo: string): string {
  const parts = repo.split('/');
  if (parts.length !== 2 || parts.some((p) => !SEGMENT.test(p) || p === '.' || p === '..')) throw new Error(`state: "${repo}" is not "owner/repo"`);
  return join(stateDir, 'prs', ...parts);
}

/** A file that is missing, empty or cut short reads as nothing, so one bad file cannot stop every later poll. */
function readJson(path: string): unknown {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Writes a file whole: to a temporary name, then renamed over the old one. */
function writeWhole(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSnapshot = (v: unknown): v is PrSnapshot => isRecord(v) && typeof v.id === 'string' && typeof v.number === 'number' && typeof v.v === 'number';

/** Every stored snapshot of a repo. A file that is not a snapshot is skipped, never trusted. */
export function readSnapshots(stateDir: string, repo: string): PrSnapshot[] {
  const dir = repoDir(stateDir, repo);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => readJson(join(dir, f)))
    .filter(isSnapshot);
}

/** Replaces one PR's snapshot. */
export function writeSnapshot(stateDir: string, snapshot: PrSnapshot): void {
  writeWhole(join(repoDir(stateDir, snapshot.repo), `${snapshot.number}.json`), snapshot);
}

/** What the poll remembers about repos between runs. */
export function readPollState(stateDir: string): PollState {
  const raw = readJson(join(stateDir, 'poll.json'));
  if (!isRecord(raw) || !isRecord(raw.firstRead) || !isRecord(raw.outages)) return { firstRead: {}, outages: {} };
  return { firstRead: raw.firstRead, outages: raw.outages } as PollState; // written only by writePollState below
}

export function writePollState(stateDir: string, state: PollState): void {
  writeWhole(join(stateDir, 'poll.json'), state);
}

/** Lines of a log that parse, and whether the last line was a write cut short. */
function readLog(path: string): { lines: Record<string, unknown>[]; cut: boolean } {
  if (!existsSync(path)) return { lines: [], cut: false };
  const text = readFileSync(path, 'utf8');
  // A last line with no newline was cut on its final byte: the next append would be glued to it.
  const open = text !== '' && !text.endsWith('\n');
  const raw = text.split('\n').filter((l) => l !== '');
  const lines: Record<string, unknown>[] = [];
  let cut = false;
  raw.forEach((line, i) => {
    try {
      const value: unknown = JSON.parse(line);
      if (isRecord(value)) lines.push(value);
    } catch {
      if (i === raw.length - 1) cut = true;
    }
  });
  if (open && !cut) return { lines: lines.slice(0, -1), cut: true };
  return { lines, cut };
}

/** Rewrites a log without its broken last line, so the next append starts on a clean line. */
function repair(path: string, lines: Record<string, unknown>[]): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  renameSync(tmp, path);
}

/**
 * Drops a cut-short last line from a log.
 * @returns 1 if a line was dropped, else 0
 */
export function repairLog(stateDir: string, file: 'events.jsonl' | 'runs.jsonl'): number {
  const path = join(stateDir, file);
  const { lines, cut } = readLog(path);
  if (cut) repair(path, lines);
  return cut ? 1 : 0;
}

function append(path: string, values: unknown[]): number {
  mkdirSync(dirname(path), { recursive: true });
  const { lines, cut } = readLog(path);
  if (cut) repair(path, lines);
  if (values.length > 0) appendFileSync(path, values.map((v) => `${JSON.stringify(v)}\n`).join(''));
  return cut ? 1 : 0;
}

/**
 * Appends events that are not already in the log.
 * @returns how many were written, and how many cut-short lines were dropped
 */
export function appendEvents(stateDir: string, events: PollEvent[]): { written: number; dropped: number } {
  const path = join(stateDir, 'events.jsonl');
  const dropped = repairLog(stateDir, 'events.jsonl');
  const have = new Set(readLog(path).lines.map((l) => l.id));
  const fresh = events.filter((e, i) => !have.has(e.id) && events.findIndex((x) => x.id === e.id) === i);
  append(path, fresh);
  return { written: fresh.length, dropped };
}

/** Appends one line saying how a run ended. */
export function appendRun(stateDir: string, run: RunRecord): void {
  append(join(stateDir, 'runs.jsonl'), [run]);
}
