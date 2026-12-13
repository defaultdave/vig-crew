/**
 * One poll: preflight, then each watched repo in turn (RFC 5.3, 5.4, 5.10).
 *
 * A repo is read in full or not at all. If it cannot be read, its snapshots
 * stay as they were and the only thing that fires is `could_not_run`, once per
 * outage. A missing answer is never read as "no PRs".
 */
import { GhError } from '../gh.ts';
import type { Gh, Reason } from '../gh.ts';
import type { Settings } from '../settings.ts';
import { step } from './events.ts';
import type { StepContext } from './events.ts';
import { LIST_QUERY, NODES_QUERY, VIEWER_QUERY, agentsFor, parsePr, rec, roleOf } from './observe.ts';
import { appendEvents, appendRun, clearPending, readPending, readPollState, readSnapshots, repairLog, writePending, writePollState, writeSnapshot } from './state.ts';
import type { Pending } from './state.ts';
import type { Observed, PollEvent, PollState, PrSnapshot, RepoResult, RunRecord } from './types.ts';

/** Pages of 50 open PRs read per repo before the poll gives up rather than guess at the rest. */
const MAX_PAGES = 20;
/** Below this much of the hourly budget the poll stands down, so the owner's own `gh` still works. */
const RATE_FLOOR = 100;
const WHOLE_POLL = '*';
/** GitHub answers at most 100 ids in one lookup. */
const LOOKUP_BATCH = 50;

export type PollDeps = { settings: Settings; stateDir: string; gh: Gh; now: () => Date };

/** Checks sign-in, that it is the login in settings, and the budget. Throws {@link GhError}. */
function preflight(gh: Gh, login: string): void {
  const data = rec(gh(VIEWER_QUERY, {}), 'data');
  const viewer = rec(data.viewer, 'viewer').login;
  if (typeof viewer !== 'string' || viewer.toLowerCase() !== login.toLowerCase()) {
    throw new GhError('wrong_login', 'gh is signed in as a different login than who.login in settings');
  }
  const remaining = rec(data.rateLimit, 'rateLimit').remaining;
  if (typeof remaining !== 'number' || remaining < RATE_FLOOR) throw new GhError('rate_limit', 'hourly budget nearly spent');
}

/** Every open PR of a repo. Throws rather than return part of the list. */
function listOpen(gh: Gh, repo: string): Observed[] {
  const [owner = '', name = ''] = repo.split('/');
  const found: Observed[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = rec(gh(LIST_QUERY, { owner, name, after }), 'data');
    const prs = rec(rec(data.repository, 'repository').pullRequests, 'pullRequests');
    if (!Array.isArray(prs.nodes)) throw new GhError('bad_answer', 'unexpected answer at pullRequests.nodes');
    found.push(...prs.nodes.map((n) => parsePr(n, repo)));
    const info = rec(prs.pageInfo, 'pageInfo');
    if (info.hasNextPage !== true) return found;
    if (typeof info.endCursor !== 'string') throw new GhError('bad_answer', 'unexpected answer at pageInfo.endCursor');
    after = info.endCursor;
  }
  throw new GhError('too_many', `more than ${MAX_PAGES * 50} open PRs`);
}

/** Kept PRs that left the open list, looked up to see whether they were merged or closed. */
function lookUp(gh: Gh, gone: PrSnapshot[], repo: string): Observed[] {
  const found: Observed[] = [];
  for (let i = 0; i < gone.length; i += LOOKUP_BATCH) {
    const batch = gone.slice(i, i + LOOKUP_BATCH);
    const data = rec(gh(NODES_QUERY, { ids: batch.map((s) => s.id) }), 'data');
    if (!Array.isArray(data.nodes)) throw new GhError('bad_answer', 'unexpected answer at nodes');
    found.push(...data.nodes.filter((n) => n !== null).map((n) => parsePr(n, repo)));
  }
  // A PR GitHub no longer knows (deleted, or its repo replaced) is closed as far as anyone can tell.
  // It has no close time, so its `closed` id falls back to the stored snapshot's counter: a rerun gives the same id.
  const answered = new Set(found.map((p) => p.id));
  const vanished = gone.filter((s) => !answered.has(s.id)).map((s): Observed => ({ ...s, state: 'closed', closedAt: null }));
  return [...found, ...vanished];
}

/**
 * Whether a repo's next full read is a silent baseline: on its first read, or on its first read
 * after it was watched again. Stored snapshots prove a first read happened even when its record was lost.
 */
function isBaseline(state: PollState, repo: string, keptCount: number): boolean {
  if (state.away[repo] !== undefined) return true;
  return state.firstRead[repo] === undefined && keptCount === 0;
}

/** Reads one repo and works out its events and next snapshots. Writes nothing. */
function readRepo(deps: PollDeps, repo: string, base: Omit<StepContext, 'baseline'>, state: PollState): { events: PollEvent[]; next: PrSnapshot[]; open: number } {
  const open = listOpen(deps.gh, repo);
  const kept = new Map(readSnapshots(deps.stateDir, repo).map((s) => [s.id, s]));
  const before = state.agents[repo] ?? [];
  const ctx: StepContext = { ...base, baseline: isBaseline(state, repo, kept.size), newAgents: agentsFor(base.me, repo).filter((a) => !before.includes(a)) };
  const listed = new Set(open.map((p) => p.id));
  const gone = [...kept.values()].filter((s) => s.state === 'open' && !listed.has(s.id));
  const events: PollEvent[] = [];
  const next: PrSnapshot[] = [];
  for (const pr of [...open, ...lookUp(deps.gh, gone, repo)]) {
    const prev = kept.get(pr.id) ?? null;
    // A kept PR of the owner's is never demoted: it keeps its role until merged or closed, whatever settings say now.
    const role = prev?.role === 'mine' ? 'mine' : (roleOf(pr, ctx.me) ?? prev?.role);
    if (!role) continue;
    const result = step(prev, pr, role, ctx);
    events.push(...result.events);
    next.push(result.next);
  }
  return { events, next, open: open.length };
}

/**
 * Opens an outage, or keeps the one already open, and returns its event.
 * The outage is saved before the event is written and the id comes from when it began,
 * so every failing poll offers the same id and the log keeps one line per outage.
 */
function outage(stateDir: string, state: PollState, scope: string, reason: Reason, message: string, at: string): PollEvent[] {
  if (state.outages[scope]?.reason !== reason) {
    state.outages[scope] = { reason, since: at };
    writePollState(stateDir, state);
  }
  const since = state.outages[scope]?.since ?? at;
  return [{ id: `could_not_run:${scope}:${reason}:${since}`, type: 'could_not_run', at, repo: scope, number: null, url: null, title: null, role: null, detail: { reason, message: message.replace(/\s+/g, ' ') } }];
}

/**
 * Records a poll that could not start or could not finish (settings unreadable, bad arguments, a state folder it cannot write):
 * an event once per outage and a run line every time.
 */
export function recordNoStart(stateDir: string, reason: Reason, message: string, now: Date): RunRecord {
  const at = now.toISOString();
  const state = readPollState(stateDir);
  const dropped = repairLog(stateDir, 'runs.jsonl');
  const logged = appendEvents(stateDir, outage(stateDir, state, WHOLE_POLL, reason, message, at));
  const run: RunRecord = { lane: 'poll', at, ms: 0, result: 'could_not_run', reason, repos: [], events: logged.written, dropped: dropped + logged.dropped };
  appendRun(stateDir, run);
  return run;
}

/**
 * Applies a journalled read: its events, then its snapshots, then the repo's first-read mark.
 * A repo that was away is back once this read is applied.
 * Safe to run twice: events already in the log are dropped, and the rest are whole-file writes.
 */
function apply(deps: PollDeps, state: PollState, pending: Pending, log: (events: PollEvent[]) => void): void {
  log(pending.events);
  for (const snapshot of pending.next) writeSnapshot(deps.stateDir, snapshot);
  state.firstRead[pending.repo] ??= pending.at;
  delete state.away[pending.repo];
  if (pending.agents) state.agents[pending.repo] = pending.agents;
  delete state.outages[pending.repo];
  writePollState(deps.stateDir, state);
  clearPending(deps.stateDir);
}

const asGhError = (e: unknown): GhError => (e instanceof GhError ? e : new GhError('bad_answer', e instanceof Error ? e.message : String(e)));

/**
 * Runs one poll and records how it ended.
 * @returns the run record, also appended to `runs.jsonl`
 */
export function runPoll(deps: PollDeps): RunRecord {
  try {
    return pollOnce(deps);
  } catch (e) {
    // Only state writes throw out of a poll: GitHub's failures are outages, handled per repo.
    // The run ends; the journal, if any, stays for the next. Recorded if the folder lets it, as no settings problem.
    const message = e instanceof Error ? e.message : String(e);
    try {
      recordNoStart(deps.stateDir, 'state_unwritable', message, deps.now());
    } catch {
      // The folder refuses even that: the caller's exit code and message are all that is left.
    }
    throw e;
  }
}

function pollOnce(deps: PollDeps): RunRecord {
  const started = deps.now();
  const at = started.toISOString();
  const { who, watch } = deps.settings;
  const state = readPollState(deps.stateDir);
  const repos: RepoResult[] = [];
  let written = 0;
  let dropped = repairLog(deps.stateDir, 'runs.jsonl');
  let failed: Reason | undefined;
  const log = (events: PollEvent[]): void => {
    const r = appendEvents(deps.stateDir, events);
    written += r.written;
    dropped += r.dropped;
  };

  // A poll killed while applying a repo's read left its journal: finish it before reading anything.
  // A journal cut short was never applied, so it is dropped and that repo is simply read again.
  const leftover = readPending(deps.stateDir);
  if (leftover === 'broken') {
    clearPending(deps.stateDir);
    dropped += 1;
  } else if (leftover) {
    apply(deps, state, leftover, log);
  }

  try {
    preflight(deps.gh, who.login);
    delete state.outages[WHOLE_POLL];
  } catch (e) {
    const err = asGhError(e);
    failed = err.reason;
    log(outage(deps.stateDir, state, WHOLE_POLL, err.reason, err.message, at));
  }

  for (const repo of failed ? [] : watch.repos) {
    let read: ReturnType<typeof readRepo>;
    try {
      read = readRepo(deps, repo, { me: who, at, stalledHours: watch.stalledHours }, state);
    } catch (e) {
      const err = asGhError(e);
      failed ??= err.reason;
      log(outage(deps.stateDir, state, repo, err.reason, err.message, at));
      repos.push({ repo, result: 'could_not_run', reason: err.reason, open: 0, kept: 0 });
      continue;
    }
    // Journalled first and applied per repo: a poll killed on a later repo leaves this one whole.
    // A state folder that cannot be written is not an outage on GitHub: it ends the run, and the journal stays for the next.
    const pending: Pending = { repo, at, events: read.events, next: read.next, agents: agentsFor(who, repo) };
    writePending(deps.stateDir, pending);
    apply(deps, state, pending, log);
    repos.push({ repo, result: 'ok', open: read.open, kept: read.next.length });
  }

  // An outage of a repo that is no longer watched has nothing left to clear it.
  for (const scope of Object.keys(state.outages)) if (scope !== WHOLE_POLL && !watch.repos.includes(scope)) delete state.outages[scope];
  // A repo read before and not watched now is away. If it is watched again, what changed meanwhile is not news (owner, 2026-12-13).
  // Only a poll that runs while it is out of settings sees it go: taken out and put back between two polls, it never left.
  for (const repo of Object.keys(state.firstRead)) if (!watch.repos.includes(repo)) state.away[repo] ??= at;
  writePollState(deps.stateDir, state);
  const run: RunRecord = { lane: 'poll', at, ms: deps.now().getTime() - started.getTime(), result: failed ? 'could_not_run' : 'ok', repos, events: written, dropped };
  if (failed) run.reason = failed;
  // A cut-short last line of runs.jsonl was already dropped above, so this append never finds one.
  appendRun(deps.stateDir, run);
  return run;
}
