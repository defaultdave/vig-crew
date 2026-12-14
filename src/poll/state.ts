/**
 * Everything the lanes read and write in the state folder, in one place (RFC 5.3).
 * Files only; no other module touches the state folder. The poll writes the
 * logs and snapshots; notify only reads them, and writes `desk.md`, `desk.json` and `notify.json`; the
 * schedule holds `lock.json` while a run works, and a start that finds it held writes `held.jsonl`.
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
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EVENT_TYPES } from './types.ts';
import type { EventType, PollEvent, PollState, PrSnapshot, RunRecord } from './types.ts';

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
  if (!isRecord(raw) || !isRecord(raw.firstRead) || !isRecord(raw.outages)) return { firstRead: {}, away: {}, outages: {}, agents: {} };
  // `away` came after the first poll.json files: one written before it has no repo away.
  const away = isRecord(raw.away) ? raw.away : {};
  // `agents` came later still: one written before it counts as none.
  const agents = isRecord(raw.agents) ? raw.agents : {};
  return { firstRead: raw.firstRead, away, outages: raw.outages, agents } as PollState; // written only by writePollState below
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
export type Pending = {
  repo: string;
  at: string;
  events: PollEvent[];
  next: PrSnapshot[];
  /** The agent logins this read used; absent in a journal written before they were kept. */
  agents?: string[];
};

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

const isEvent = (v: Record<string, unknown>): boolean =>
  typeof v.id === 'string' && typeof v.at === 'string' && typeof v.repo === 'string' && EVENT_TYPES.includes(v.type as EventType) && isRecord(v.detail);
const isRun = (v: Record<string, unknown>): boolean => typeof v.lane === 'string' && typeof v.at === 'string' && (v.result === 'ok' || v.result === 'could_not_run');

/** Every whole event in the log, oldest first. Read only: a last line cut short is skipped here and repaired by the poll. */
export function readEvents(stateDir: string): PollEvent[] {
  return readLog(join(stateDir, 'events.jsonl')).lines.filter(isEvent) as PollEvent[]; // shape checked by isEvent
}

/** Every whole run line, oldest first. Read only, as {@link readEvents}. */
export function readRuns(stateDir: string): RunRecord[] {
  const lines = [...readLog(join(stateDir, 'runs.jsonl')).lines, ...readLog(join(stateDir, 'held.jsonl')).lines];
  const runs = lines.filter(isRun) as RunRecord[]; // shape checked by isRun
  return runs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** How one alert channel stands: its last failure, and the events it still owes. */
export type ChannelState = {
  /** The send that last failed and since when, or `null` once one gets through. */
  failure: { message: string; since: string } | null;
  /** Ids of events whose send failed: sent again with the next run's. */
  unsent: string[];
};

/** What notify remembers between runs. */
export type NotifyState = {
  /** Ids of events notify has dealt with: alerted, or held for the desk only. */
  handled: string[];
  mac: ChannelState;
  chat: ChannelState;
  /** Why the last check of whether the owner is away failed, and since when; chat was sent anyway. `null` once it reads. */
  awayCheck: { message: string; since: string } | null;
};

const QUIET: ChannelState = { failure: null, unsent: [] };

const readFailure = (f: unknown): { message: string; since: string } | null =>
  isRecord(f) && typeof f.message === 'string' && typeof f.since === 'string' ? { message: f.message, since: f.since } : null;

function readChannel(raw: unknown): ChannelState {
  if (!isRecord(raw)) return QUIET;
  const failure = readFailure(raw.failure);
  const unsent = Array.isArray(raw.unsent) ? raw.unsent.filter((u): u is string => typeof u === 'string') : [];
  return { failure, unsent };
}

const NOTIFY = 'notify.json';

/** Notify's memory, or `null` if it has never run, or its file is unreadable: then the next run is a baseline. */
export function readNotifyState(stateDir: string): NotifyState | null {
  const raw = readJson(join(stateDir, NOTIFY));
  if (!isRecord(raw) || !Array.isArray(raw.handled) || !raw.handled.every((h) => typeof h === 'string')) return null;
  // The first notify.json files kept the Mac channel's fields at the top, and had no chat.
  return { handled: raw.handled, mac: readChannel(isRecord(raw.mac) ? raw.mac : raw), chat: readChannel(raw.chat), awayCheck: readFailure(raw.awayCheck) };
}

/** Replaces `notify.json` whole. */
export function writeNotifyState(stateDir: string, state: NotifyState): void {
  writeWhole(join(stateDir, NOTIFY), state);
}

/** Who holds the lock: the process and when it took it. */
export type LockHolder = { pid: number; since: string };

const LOCK = 'lock.json';
/** Held only for the moment a stale lock is broken, so two starts cannot both break it. */
const BREAKING = 'lock.breaking';

/**
 * Creates `name` holding `holder`, only if absent. The text is written to a file of its own and
 * then linked in, so the lock is never seen half written.
 * @returns whether this call created it
 */
function publish(stateDir: string, name: string, holder: LockHolder): boolean {
  const tmp = join(stateDir, `${name}.${holder.pid}.tmp`);
  writeSynced(tmp, `${JSON.stringify(holder)}\n`, 'w');
  try {
    linkSync(tmp, join(stateDir, name));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The holder written in `name`, `pid` 0 when it cannot be read, or `null` when there is none. */
function holderOf(stateDir: string, name: string): LockHolder | null {
  if (!existsSync(join(stateDir, name))) return null;
  const raw = readJson(join(stateDir, name));
  return isRecord(raw) && typeof raw.pid === 'number' && typeof raw.since === 'string' ? { pid: raw.pid, since: raw.since } : { pid: 0, since: 'unknown' };
}

const sameHolder = (a: LockHolder | null, b: LockHolder): boolean => a !== null && a.pid === b.pid && a.since === b.since;

/**
 * Takes the single-run lock (RFC 5.10). Created only if absent, so two starts cannot both hold it.
 * A lock whose process is gone, that cannot be read, or older than `limitMs`, is broken and taken
 * over. Breaking happens under a second lock and only after the stale lock is read again, so a
 * start never removes a lock another start has just taken.
 * @param alive says whether a process id still runs; tests pass a fake
 * @returns `taken`, with the holder it broke if any, or `held` with the holder that still runs
 */
export function takeLock(stateDir: string, now: Date, limitMs: number, alive: (pid: number) => boolean): { taken: true; broke: LockHolder | null } | { taken: false; holder: LockHolder } {
  mkdirSync(stateDir, { recursive: true });
  const mine: LockHolder = { pid: process.pid, since: now.toISOString() };
  const live = (h: LockHolder): boolean => h.pid > 0 && alive(h.pid) && now.getTime() - Date.parse(h.since) < limitMs;
  if (publish(stateDir, LOCK, mine)) return { taken: true, broke: null };
  const holder = holderOf(stateDir, LOCK) ?? { pid: 0, since: 'unknown' };
  if (live(holder)) return { taken: false, holder };
  if (!publish(stateDir, BREAKING, mine)) {
    // Another start is breaking it. A breaker that was killed in that moment is cleared for the next start.
    const breaker = holderOf(stateDir, BREAKING);
    if (breaker && !live(breaker)) rmSync(join(stateDir, BREAKING), { force: true });
    return { taken: false, holder };
  }
  try {
    const again = holderOf(stateDir, LOCK);
    if (again !== null && !sameHolder(again, holder)) return { taken: false, holder: again };
    rmSync(join(stateDir, LOCK), { force: true });
    if (publish(stateDir, LOCK, mine)) return { taken: true, broke: holder };
    return { taken: false, holder: holderOf(stateDir, LOCK) ?? holder };
  } finally {
    rmSync(join(stateDir, BREAKING), { force: true });
  }
}

/**
 * Records a line from a start that found the lock held. It goes to `held.jsonl`, which only such
 * starts write, so it cannot clash with the run that holds the lock; {@link readRuns} reads both.
 */
export function noteWithoutLock(stateDir: string, run: RunRecord): void {
  mkdirSync(stateDir, { recursive: true });
  writeSynced(join(stateDir, 'held.jsonl'), `${JSON.stringify(run)}\n`, 'a');
}

/** Who holds the lock now, or `null` when no one does. */
export function readLockHolder(stateDir: string): LockHolder | null {
  return holderOf(stateDir, LOCK);
}

/** Gives the lock back, if this process still holds it. */
export function dropLock(stateDir: string): void {
  if (holderOf(stateDir, LOCK)?.pid === process.pid) rmSync(join(stateDir, LOCK), { force: true });
}

/** Replaces `desk.md` whole, so the owner never opens one half written. */
export function writeDesk(stateDir: string, text: string): void {
  replaceFile(join(stateDir, 'desk.md'), text);
}

/** Replaces `desk.json` whole, so the monitor never reads one half written. */
export function writeDeskJson(stateDir: string, text: string): void {
  replaceFile(join(stateDir, 'desk.json'), text);
}
