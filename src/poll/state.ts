/**
 * Everything the poll writes, in one place (RFC 5.3). Files only; no other
 * module touches the state folder.
 *
 * Order matters. A repo's events, its next snapshots and its first-read mark
 * are first written together to a journal (`pending.json`). Then the events are
 * appended, the snapshots replaced and the journal removed. A poll killed
 * anywhere in between finds the journal on its next start and finishes it, so
 * the snapshots always match the events already in the log. {@link appendEvents}
 * drops the ids the log already holds, so finishing twice adds nothing.
 *
 * Every write is flushed to disk before the next one starts, so a power loss
 * cannot leave a later write on disk and an earlier one lost.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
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

/** Writes text and flushes it to disk before returning. A write that runs out of room throws. */
function writeSynced(path: string, text: string, flag: 'w' | 'a'): void {
  const fd = openSync(path, flag);
  try {
    // One write call may take only part of the text; the rest is written until none is left or the disk refuses.
    const buf = Buffer.from(text);
    for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Flushes a folder, so a rename or removal in it survives a power loss. */
function syncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Replaces a file with `text`: written to a temporary name, flushed, then renamed over the old one. */
function replaceFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeSynced(tmp, text, 'w');
  renameSync(tmp, path);
  syncDir(dirname(path));
}

/** Writes a file whole, as JSON. */
function writeWhole(path: string, value: unknown): void {
  replaceFile(path, `${JSON.stringify(value, null, 2)}\n`);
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
  if (!isRecord(raw) || !isRecord(raw.firstRead) || !isRecord(raw.outages)) return { firstRead: {}, away: {}, outages: {} };
  // `away` came after the first poll.json files: one written before it has no repo away.
  const away = isRecord(raw.away) ? raw.away : {};
  return { firstRead: raw.firstRead, away, outages: raw.outages } as PollState; // written only by writePollState below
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
  replaceFile(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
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
  if (values.length > 0) writeSynced(path, values.map((v) => `${JSON.stringify(v)}\n`).join(''), 'a');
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

/**
 * Appends one line saying how a run ended.
 * @returns 1 if a cut-short last line was dropped first, else 0
 */
export function appendRun(stateDir: string, run: RunRecord): number {
  return append(join(stateDir, 'runs.jsonl'), [run]);
}

/** One repo's read, written whole before any of it is applied. */
export type Pending = { repo: string; at: string; events: PollEvent[]; next: PrSnapshot[] };

const PENDING = 'pending.json';

const isPending = (v: unknown): v is Pending =>
  isRecord(v) && typeof v.repo === 'string' && typeof v.at === 'string' && Array.isArray(v.events) && Array.isArray(v.next) && v.next.every(isSnapshot);

/** Journals a repo's read before it is applied. */
export function writePending(stateDir: string, pending: Pending): void {
  writeWhole(join(stateDir, PENDING), pending);
}

/**
 * The journal a killed poll left behind.
 * @returns the journal, `broken` for one cut short (nothing of it was applied yet), or `null`
 */
export function readPending(stateDir: string): Pending | 'broken' | null {
  const path = join(stateDir, PENDING);
  if (!existsSync(path)) return null;
  const raw = readJson(path);
  return isPending(raw) ? raw : 'broken';
}

/** Removes the journal once everything in it is on disk. */
export function clearPending(stateDir: string): void {
  rmSync(join(stateDir, PENDING), { force: true });
  syncDir(stateDir);
}
