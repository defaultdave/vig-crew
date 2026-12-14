// The desk: `desk.json` in the state folder, written by `npm run notify`. The
// monitor only reads it. Whatever the file holds is untrusted: it is reduced to
// the fields the screen draws, every one a string, number, boolean or null, so
// a bad or hostile file can neither crash the server nor smuggle anything on.

import fs from 'node:fs';
import path from 'node:path';

/** One line of the desk (a PR or an event). */
export interface DeskItem {
  kind: string;
  label: string;
  repo: string;
  number: number | null;
  title: string;
  url: string | null;
  at: string | null;
  /** For a to-do item, when it began to wait on the owner (or the PR's last update); null for done items and older files. */
  waitingSince: string | null;
  since: string | null;
  by: string[];
  botsOnly: boolean;
}

/** The desk as the screen draws it. */
export interface Desk {
  drawnAt: string;
  doneSince: string;
  done: DeskItem[];
  todo: DeskItem[];
  decisions: DeskItem[];
  didNotRun: { what: string; message: string; since: string }[];
  schedule: { at: string; message: string }[];
  lastGoodPoll: string | null;
  lastPoll: { at: string; ok: boolean; reason: string | null } | null;
}

/** What the desk panel shows: the desk, or why there is none. */
export type DeskState = { available: true; desk: Desk } | { available: false; reason: 'missing' | 'malformed' };

const MAX_ITEMS = 500;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : []);

function item(v: unknown): DeskItem | null {
  if (!isObject(v)) return null;
  const kind = str(v.kind);
  const repo = str(v.repo);
  if (kind === null || repo === null) return null;
  return {
    kind,
    label: str(v.label) ?? kind,
    repo,
    number: typeof v.number === 'number' && Number.isFinite(v.number) ? v.number : null,
    title: str(v.title) ?? '',
    url: str(v.url),
    at: str(v.at),
    waitingSince: str(v.waitingSince),
    since: str(v.since),
    by: list(v.by).flatMap((a) => (typeof a === 'string' ? [a] : [])),
    botsOnly: v.botsOnly === true,
  };
}

const items = (v: unknown): DeskItem[] => list(v).flatMap((x) => item(x) ?? []);

/**
 * Reads the text of a `desk.json`.
 * @param text the file's contents
 * @returns the desk, or `null` when it is not JSON or lacks the drawn time or the three lists
 */
export function parseDesk(text: string): Desk | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw)) return null;
  const drawnAt = str(raw.drawnAt);
  if (drawnAt === null || Number.isNaN(Date.parse(drawnAt)) || !Array.isArray(raw.done) || !Array.isArray(raw.todo) || !Array.isArray(raw.decisions)) return null;
  const detail = isObject(raw.detail) ? raw.detail : {};
  const last = isObject(detail.lastPoll) ? detail.lastPoll : null;
  return {
    drawnAt,
    doneSince: str(raw.doneSince) ?? drawnAt,
    done: items(raw.done),
    todo: items(raw.todo),
    decisions: items(raw.decisions),
    didNotRun: list(detail.didNotRun).flatMap((n) => (isObject(n) ? [{ what: str(n.what) ?? 'unknown', message: str(n.message) ?? '', since: str(n.since) ?? '' }] : [])),
    schedule: list(detail.schedule).flatMap((n) => (isObject(n) ? [{ at: str(n.at) ?? '', message: str(n.message) ?? '' }] : [])),
    lastGoodPoll: str(detail.lastGoodPoll),
    lastPoll: last && str(last.at) !== null ? { at: str(last.at) ?? '', ok: last.ok === true, reason: str(last.reason) } : null,
  };
}

/** Reads `desk.json` from the state folder; a missing or malformed file is a state, never a throw. */
export function readDesk(stateDir: string): DeskState {
  let text: string;
  try {
    text = fs.readFileSync(path.join(stateDir, 'desk.json'), 'utf8');
  } catch {
    return { available: false, reason: 'missing' };
  }
  const desk = parseDesk(text);
  return desk ? { available: true, desk } : { available: false, reason: 'malformed' };
}

/** Follows the desk. */
export interface DeskWatcher {
  /** The desk as last read. */
  current(): DeskState;
  /** Reads now; calls `onChange` when the result differs from the last. */
  check(): void;
  close(): void;
}

/**
 * Watches `desk.json` by polling its file stamp, which `notify`'s atomic replace always changes.
 * @param stateDir the state folder
 * @param onChange called with the new state, not for the first read
 * @param opts.poll set false in tests to drive `check()` by hand
 */
export function watchDesk(stateDir: string, onChange: (state: DeskState) => void, opts: { poll?: boolean; intervalMs?: number } = {}): DeskWatcher {
  const file = path.join(stateDir, 'desk.json');
  const stamp = (): string => {
    try {
      const st = fs.statSync(file);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      return 'none';
    }
  };
  let seen = stamp();
  let state = readDesk(stateDir);
  const check = (): void => {
    const now = stamp();
    if (now === seen) return;
    seen = now;
    const next = readDesk(stateDir);
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    onChange(state);
  };
  const timer = opts.poll === false ? null : setInterval(check, opts.intervalMs ?? 1000);
  timer?.unref();
  return {
    current: () => state,
    check,
    close: () => {
      if (timer) clearInterval(timer);
    },
  };
}
