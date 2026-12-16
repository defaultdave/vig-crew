/**
 * The only module that runs `gh`. Everything else takes a {@link Gh} function,
 * so tests never touch the network.
 *
 * A failed call is turned into a {@link GhError} with a reason, because RFC 5.10
 * makes "could not run" a result with a cause, never an empty answer.
 */
import { spawnSync } from 'node:child_process';
import { sleptSince } from './sleep.ts';

/** Why a call could not be answered. Stored in state and shown on the desk. */
export type Reason =
  | 'signed_out'
  | 'wrong_login'
  | 'network'
  | 'rate_limit'
  | 'cannot_read'
  | 'gh_missing'
  | 'time_limit'
  /** Stopped at its time limit after the Mac slept during it: shown on the desk, never alerted. */
  | 'slept'
  | 'bad_answer'
  | 'bad_settings'
  | 'state_unwritable'
  | 'too_many'
  | 'locked'
  | 'missed_window';

/** A call that could not be answered, with its reason. */
export class GhError extends Error {
  reason: Reason;
  constructor(reason: Reason, message: string) {
    super(message);
    this.name = 'GhError';
    this.reason = reason;
  }
}

/** Runs one GraphQL query and returns its `data`. Throws {@link GhError}. */
export type Gh = (query: string, variables: Record<string, string | number | string[] | null>) => unknown;

/** What a finished `gh` process looked like: the part of `spawnSync`'s result we read. */
export type Spawned = { status: number | null; stdout: string; stderr: string; errorCode?: string; /** The machine slept while it ran. */ slept?: boolean };

/** Starts `gh` with the request body on stdin. Swapped out in tests. */
export type Spawn = (args: string[], input: string) => Spawned;

const TIME_LIMIT_MS = 30_000;

const realSpawn: Spawn = (args, input) => {
  const started = Date.now();
  const r = spawnSync('gh', args, { input, encoding: 'utf8', timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 * 1024 });
  const errorCode = r.error && 'code' in r.error && typeof r.error.code === 'string' ? r.error.code : undefined;
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', errorCode, ...(errorCode === 'ETIMEDOUT' && sleptSince(started) ? { slept: true } : {}) };
};

const PATTERNS: [RegExp, Reason][] = [
  [/gh auth login|authentication|bad credentials|http 401/i, 'signed_out'],
  [/rate limit|rate_limited/i, 'rate_limit'],
  [/could not resolve to a|not_found|forbidden|http 404/i, 'cannot_read'],
  // Offline, gh prints "error connecting to api.github.com" and "check your internet connection", not the Go error under it.
  [/error connecting to|check your internet connection|dial tcp|no such host|connection (refused|reset)|network is unreachable|i\/o timeout|tls handshake|unexpected eof|client\.timeout|deadline exceeded/i, 'network'],
];

/**
 * Names the reason a `gh` run failed. Only what `gh` itself said is read: stdout holds
 * PR titles and branch names, and other people's text must not pick the reason.
 * @param r the finished process
 * @returns the reason, `bad_answer` when nothing matches
 */
export function classify(r: Spawned): Reason {
  if (r.errorCode === 'ENOENT') return 'gh_missing';
  if (r.errorCode === 'ETIMEDOUT') return r.slept === true ? 'slept' : 'time_limit';
  for (const [pattern, reason] of PATTERNS) if (pattern.test(r.stderr)) return reason;
  return 'bad_answer';
}

/** First line of what `gh` said, cut short: enough for a desk line, never a dump. */
const brief = (r: Spawned): string => (r.stderr.trim().split('\n')[0] ?? '').slice(0, 200);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Builds a {@link Gh} on top of the `gh` CLI. The query and its variables go
 * in as one JSON body on stdin, so no value from settings or GitHub is ever
 * part of a command line.
 * @param spawn how to start `gh`; tests pass a fake
 */
export function createGh(spawn: Spawn = realSpawn): Gh {
  return (query, variables) => {
    const r = spawn(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables }));
    let body: unknown = null;
    try {
      body = JSON.parse(r.stdout);
    } catch {
      if (r.status === 0) throw new GhError('bad_answer', 'gh did not answer with JSON');
    }
    const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors.filter(isRecord) : [];
    // A looked-up PR that no longer exists comes back as null with a NOT_FOUND error. That is an answer.
    const onlyMissingNodes = errors.length > 0 && errors.every((e) => e.type === 'NOT_FOUND' && Array.isArray(e.path) && e.path[0] === 'nodes');
    if (isRecord(body) && isRecord(body.data) && (errors.length === 0 ? r.status === 0 : onlyMissingNodes)) return body.data;
    if (r.status !== 0) throw new GhError(classify(r), brief(r) || 'gh failed');
    // Errors in a clean exit: the reason comes from the error types, never from the data beside them.
    const types = errors.map((e) => String(e.type)).join(' ');
    throw new GhError(classify({ status: 1, stdout: '', stderr: types }), 'gh answered with errors');
  };
}
