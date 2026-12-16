import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhError, classify, createGh } from '../gh.ts';
import type { Gh, Reason, Spawned } from '../gh.ts';
import { parseSettings } from '../settings.ts';
import type { AgentRule } from '../settings.ts';
import { ME, REPO, rawPr, rawRequest, rawReview } from './fixtures.ts';
import { LIST_QUERY, NODES_QUERY, VIEWER_QUERY, parsePr } from './observe.ts';
import { runPoll } from './poll.ts';

type Raw = Record<string, unknown>;
type World = { login?: string; remaining?: number; open: Raw[]; more?: Raw[]; gone?: Raw[]; fail?: Reason; failRepo?: Reason; cursor?: unknown };

/** A stand-in for `gh` that answers from a small world the test controls. */
const fakeGh = (world: World): Gh => (query, variables) => {
  if (world.fail) throw new GhError(world.fail, 'induced');
  if (query === VIEWER_QUERY) return { viewer: { login: world.login ?? ME.login }, rateLimit: { remaining: world.remaining ?? 4000 } };
  if (world.failRepo) throw new GhError(world.failRepo, 'induced');
  if (query === LIST_QUERY && world.more && variables.after === null) return { repository: { pullRequests: { pageInfo: { hasNextPage: true, endCursor: 'cursor' in world ? world.cursor : 'page2' }, nodes: world.open } } };
  if (query === LIST_QUERY) return { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: variables.after === 'page2' ? (world.more ?? []) : world.open } } };
  if (query === NODES_QUERY) return { nodes: world.gone ?? [] };
  throw new Error('unexpected query');
};

/** A state folder and a poll over it. `repos` is what settings watch from the next poll on. */
function harness() {
  const stateDir = mkdtempSync(join(tmpdir(), 'vig-crew-poll-'));
  let repos = [REPO];
  let agents: AgentRule[] = [];
  let minute = 0;
  const poll = (world: World) => {
    const settings = parseSettings({ who: { ...ME, agents }, state: { dir: stateDir }, watch: { repos } });
    return runPoll({ settings, stateDir, gh: fakeGh(world), now: () => new Date(Date.UTC(2026, 0, 5, 9, minute++)) });
  };
  const lines = (file: string): Raw[] => {
    const path = join(stateDir, file);
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Raw) : [];
  };
  const watch = (next: string[]): void => {
    repos = next;
  };
  const trust = (next: AgentRule[]): void => {
    agents = next;
  };
  return { stateDir, poll, watch, trust, types: () => lines('events.jsonl').map((e) => e.type), lines };
}

const OTHER = 'example-org/other';

const failing = { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'check', conclusion: 'FAILURE' }] } } };

test('a first read fires nothing, a change fires once, and a replay adds nothing', () => {
  const h = harness();
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), [], 'first read');
  h.poll({ open: [rawPr()] });
  h.poll({ open: [rawPr()] });
  assert.deepEqual(h.types(), ['ci_passed']);
});

test('a poll killed between its writes and run again loses nothing and doubles nothing', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  const before = readFileSync(join(h.stateDir, 'prs', REPO, '1.json'), 'utf8');
  // The run that was killed: its events reached the log, a later one was cut short, no snapshot was replaced.
  const killed = runPollDry(h, { open: [rawPr(failing)] });
  appendFileSync(join(h.stateDir, 'events.jsonl'), `${JSON.stringify(killed)}\n{"id":"cut sho`);
  assert.equal(readFileSync(join(h.stateDir, 'prs', REPO, '1.json'), 'utf8'), before);
  const run = h.poll({ open: [rawPr(failing)] });
  assert.deepEqual([h.types(), run.events, run.dropped], [['ci_failed'], 0, 1]);
});

/** The event a poll of this world would write, worked out in a scratch copy of the state. */
function runPollDry(h: ReturnType<typeof harness>, world: World): Raw {
  const copy = harness();
  copy.poll({ open: [rawPr()] });
  copy.poll(world);
  const event = copy.lines('events.jsonl')[0];
  assert.ok(event, 'the dry run produced an event');
  // Same PR, same snapshot generation, same head commit: the id does not depend on when it ran.
  return { ...event, at: 'killed' };
}

test('a repo that could not be read keeps its snapshots and fires one could_not_run per outage', () => {
  const cases: [string, World, Reason][] = [
    ['signed out', { open: [], fail: 'signed_out' }, 'signed_out'],
    ['signed in as someone else', { open: [], login: 'another-login' }, 'wrong_login'],
    ['no network on the repo read', { open: [], failRepo: 'network' }, 'network'],
    ['rate limited', { open: [], failRepo: 'rate_limit' }, 'rate_limit'],
    ['hourly budget nearly spent', { open: [], remaining: 50 }, 'rate_limit'],
  ];
  for (const [name, world, reason] of cases) {
    const h = harness();
    h.poll({ open: [rawPr()] });
    const before = readFileSync(join(h.stateDir, 'prs', REPO, '1.json'), 'utf8');
    const run = h.poll(world);
    h.poll(world);
    assert.deepEqual([run.result, run.reason, h.types()], ['could_not_run', reason, ['could_not_run']], name);
    assert.equal(readFileSync(join(h.stateDir, 'prs', REPO, '1.json'), 'utf8'), before, name);
    h.poll({ open: [rawPr()] });
    h.poll(world);
    assert.deepEqual(h.types(), ['could_not_run', 'could_not_run'], `${name}: a new outage fires again`);
    assert.equal(h.lines('runs.jsonl').length, 5, `${name}: every run is recorded`);
  }
});

test('events are written before the snapshots that explain them, and state files that broke do not stop the poll', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  const snapshotPath = join(h.stateDir, 'prs', REPO, '1.json');
  const before = readFileSync(snapshotPath, 'utf8');
  // The log cannot be written: the run must fail without moving the snapshot on, or the event would be lost for good.
  writeFileSync(join(h.stateDir, 'events.jsonl'), '');
  chmodSync(join(h.stateDir, 'events.jsonl'), 0o444);
  try {
    h.poll({ open: [rawPr(failing)] });
  } catch {
    // the outage could not be logged either; all that matters is what is on disk
  }
  assert.equal(readFileSync(snapshotPath, 'utf8'), before);
  chmodSync(join(h.stateDir, 'events.jsonl'), 0o644);
  // A real event cut on its last byte, an emptied snapshot of another PR, and a lost poll.json outage record.
  h.poll({ open: [rawPr(failing)] });
  truncateSync(join(h.stateDir, 'events.jsonl'), readFileSync(join(h.stateDir, 'events.jsonl')).length - 1);
  writeFileSync(snapshotPath, before);
  writeFileSync(join(h.stateDir, 'prs', REPO, '9.json'), '');
  const run = h.poll({ open: [rawPr(failing)] });
  assert.deepEqual([h.types(), run.result, run.dropped], [['ci_failed'], 'ok', 1]);
  // A run line cut short is dropped and counted too, and the log reads whole afterwards.
  appendFileSync(join(h.stateDir, 'runs.jsonl'), '{"lane":"poll","at');
  assert.equal(h.poll({ open: [rawPr(failing)] }).dropped, 1);
  assert.ok(h.lines('runs.jsonl').every((r) => r.lane === 'poll'));
});

test('an outage whose event was lost in a kill is written once, under the id it began with', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  h.poll({ open: [], failRepo: 'network' });
  const first = h.lines('events.jsonl')[0]?.id;
  // Killed after the outage was saved and before its event reached the log.
  writeFileSync(join(h.stateDir, 'events.jsonl'), '');
  h.poll({ open: [], failRepo: 'network' });
  h.poll({ open: [], failRepo: 'network' });
  assert.deepEqual(h.lines('events.jsonl').map((e) => e.id), [first]);
});

/**
 * Where a poll can be killed while it applies a repo's read. Each entry blocks the write that comes
 * next, so it throws as a kill would, and returns how to unblock it.
 */
const readOnly = (path: string, dir: boolean): (() => void) => {
  if (!existsSync(path) && dir) mkdirSync(path, { recursive: true });
  if (!existsSync(path)) writeFileSync(path, '');
  chmodSync(path, 0o555);
  return () => chmodSync(path, dir ? 0o755 : 0o644);
};
const KILL_POINTS: [string, (stateDir: string) => () => void][] = [
  ['after the journal, before the events', (d) => readOnly(join(d, 'events.jsonl'), false)],
  ['after the events, before the snapshots', (d) => readOnly(join(d, 'prs', REPO), true)],
  // A folder where poll.json goes: only the rename onto it fails. Its old content is lost, as a crash could lose it.
  ['after the snapshots, before the first-read mark', (d) => {
    rmSync(join(d, 'poll.json'), { force: true });
    mkdirSync(join(d, 'poll.json', 'blocked'), { recursive: true });
    return () => rmSync(join(d, 'poll.json'), { recursive: true });
  }],
];

/** Runs `world` with the poll stopped at a kill point, then lets writes through again. */
function killedPoll(h: ReturnType<typeof harness>, block: (stateDir: string) => () => void, world: World): void {
  const unblock = block(h.stateDir);
  try {
    assert.throws(() => h.poll(world), /EACCES|EPERM|EISDIR|ENOTEMPTY|EEXIST/);
    assert.ok(existsSync(join(h.stateDir, 'pending.json')), 'killed after the journal was written');
  } finally {
    unblock();
  }
}

test('a poll killed anywhere while applying a read, and run again, loses nothing and doubles nothing', () => {
  // A blocked write is also recorded as a state outage; only the PR events are compared here.
  const prEvents = (h: ReturnType<typeof harness>) => h.types().filter((t) => t !== 'could_not_run');
  for (const [name, point] of KILL_POINTS) {
    // A change seen by the killed run, then the next change: both fire once.
    const h = harness();
    h.poll({ open: [rawPr()] });
    killedPoll(h, point, { open: [rawPr(failing)] });
    h.poll({ open: [rawPr()] });
    h.poll({ open: [rawPr()] });
    assert.deepEqual(prEvents(h), ['ci_failed', 'ci_passed'], name);
  }
  // A first read killed part way is still the first read: the next change is news.
  // It fires nothing, so it has no events to stop before.
  for (const [name, point] of KILL_POINTS.slice(1)) {
    const f = harness();
    killedPoll(f, point, { open: [rawPr()] });
    f.poll({ open: [rawPr(failing)] });
    assert.deepEqual(prEvents(f), ['ci_failed'], `${name}, on a first read`);
  }
});

test('a state folder that cannot be written ends the run and is recorded as such, not as bad settings', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  killedPoll(h, KILL_POINTS[1]![1], { open: [rawPr(failing)] });
  const last = h.lines('runs.jsonl').at(-1);
  assert.deepEqual([last?.result, last?.reason, h.lines('events.jsonl').map((e) => e.detail && (e.detail as Raw).reason).filter(Boolean)], ['could_not_run', 'state_unwritable', ['state_unwritable']]);
});

test('stored snapshots prove a first read even when its record is gone', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  rmSync(join(h.stateDir, 'poll.json'));
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), ['ci_failed']);
});

test('a repo watched again after a poll that did not watch it is read silently once, then fires as before', () => {
  const merged = rawPr({ state: 'MERGED', closedAt: '2026-01-05T08:00:00Z' });
  const cases: [string, World, World, string[]][] = [
    ['a PR still open changed', { open: [rawPr(failing)] }, { open: [rawPr()] }, ['ci_passed']],
    ['a PR merged while away', { open: [], gone: [merged] }, { open: [rawPr({ ...failing, id: 'PR_2', number: 2 })] }, ['ci_failed']],
  ];
  for (const [name, back, after, fired] of cases) {
    const h = harness();
    h.poll({ open: [rawPr()] });
    h.watch([OTHER]);
    h.poll({ open: [] });
    h.watch([REPO]);
    h.poll(back);
    assert.deepEqual(h.types(), [], `${name}: the read on return`);
    h.poll(after);
    assert.deepEqual(h.types(), fired, `${name}: a change after the return`);
  }
});

test('a repo taken out of settings and put back between two polls never left', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  h.watch([OTHER]);
  h.watch([REPO]);
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), ['ci_failed']);
});

test('a repo watched again whose first read back fails still owes a silent read', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  h.watch([OTHER]);
  h.poll({ open: [] });
  h.watch([REPO]);
  h.poll({ open: [], failRepo: 'cannot_read' });
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), ['could_not_run']);
});

test('a poll.json written before repos could be away is read with none away', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  const old = JSON.parse(readFileSync(join(h.stateDir, 'poll.json'), 'utf8')) as Raw;
  delete old.away;
  writeFileSync(join(h.stateDir, 'poll.json'), JSON.stringify(old));
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), ['ci_failed']);
});

test('a journal cut short was never applied: it is dropped, reported, and the repo is read again', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  writeFileSync(join(h.stateDir, 'pending.json'), '{"repo":"example-org/app","ev');
  const run = h.poll({ open: [rawPr(failing)] });
  assert.deepEqual([h.types(), run.dropped, existsSync(join(h.stateDir, 'pending.json'))], [['ci_failed'], 1, false]);
});

test('every page of a repo is read, and a title with a newline stays one line of the log', () => {
  const hostile = 'line one\n{"id":"forged","type":"merged"} $(id)';
  const second = rawPr({ id: 'PR_2', number: 2, title: hostile, headRefName: hostile });
  const h = harness();
  h.poll({ open: [rawPr()], more: [second] });
  h.poll({ open: [rawPr()], more: [{ ...second, ...failing }] });
  const events = h.lines('events.jsonl');
  const stored = JSON.parse(readFileSync(join(h.stateDir, 'prs', REPO, '2.json'), 'utf8')) as { title: string; head: { ref: string } };
  assert.deepEqual([events.map((e) => e.type), events[0]?.title, stored.title, stored.head.ref], [['ci_failed'], hostile, hostile, hostile]);
});

test('a looked-up PR that GitHub no longer knows is closed, not asked about for ever', () => {
  const h = harness();
  h.poll({ open: [rawPr()] });
  h.poll({ open: [], gone: [] });
  h.poll({ open: [], gone: [] });
  assert.deepEqual(h.types(), ['closed']);
});

test('a first poll that could not read the repo still owes the first read', () => {
  const h = harness();
  h.poll({ open: [], failRepo: 'cannot_read' });
  h.poll({ open: [rawPr(failing)] });
  assert.deepEqual(h.types(), ['could_not_run']);
});

test('a kept PR that leaves the open list is looked up: merged, closed, or left alone', () => {
  const theirs = { author: { __typename: 'User', login: 'someone-else' } };
  const asked = rawPr({ ...theirs, id: 'PR_2', number: 2, reviewRequests: { totalCount: 1, nodes: [rawRequest('RR_1', ME.login)] } });
  const h = harness();
  h.poll({ open: [] });
  h.poll({ open: [rawPr(), asked, rawPr({ ...theirs, id: 'PR_3', number: 3 })] });
  assert.deepEqual(readdirSync(join(h.stateDir, 'prs', REPO)).sort(), ['1.json', '2.json'], 'a PR that is neither is not kept');
  // PR 2 stops asking (the owner reviewed) and is still followed; then both leave the list.
  h.poll({ open: [rawPr(), rawPr({ ...theirs, id: 'PR_2', number: 2, reviews: { nodes: [rawReview('R_9', ME.login, 'APPROVED', '2026-01-05T09:30:00Z')] } })] });
  h.poll({ open: [], gone: [rawPr({ state: 'MERGED', closedAt: '2026-01-05T09:40:00Z' }), rawPr({ ...theirs, id: 'PR_2', number: 2, state: 'CLOSED', closedAt: '2026-01-05T09:41:00Z' })] });
  h.poll({ open: [], gone: [] });
  assert.deepEqual(h.types(), ['review_requested', 'merged', 'closed']);
});

test('text from GitHub is stored as data and never reaches a command line', () => {
  const hostile = '$(touch pwned) `id` "; rm -rf ~ #';
  const calls: { args: string[]; input: string }[] = [];
  const gh = createGh((args, input) => {
    calls.push({ args, input });
    return { status: 0, stdout: JSON.stringify({ data: { ok: true } }), stderr: '' };
  });
  gh('query', { owner: hostile, name: hostile, after: null });
  assert.deepEqual(calls[0]?.args, ['api', 'graphql', '--input', '-']);
  const pr = parsePr(rawPr({ title: hostile, headRefName: hostile }), REPO);
  assert.deepEqual([pr.title, pr.head.ref], [hostile, hostile]);
});

test('a failed gh run is given a reason, and a malformed answer is refused', () => {
  const cases: [Spawned, Reason][] = [
    [{ status: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }, 'signed_out'],
    [{ status: 1, stdout: '{"errors":[{"type":"NOT_FOUND"}]}', stderr: "gh: Could not resolve to a Repository with the name 'example-org/nope'." }, 'cannot_read'],
    [{ status: 1, stdout: '', stderr: 'gh: API rate limit exceeded' }, 'rate_limit'],
    [{ status: 1, stdout: '', stderr: 'dial tcp: lookup api.example.test: no such host' }, 'network'],
    // What gh prints offline, unless debug is on: the Go error underneath is not shown.
    [{ status: 1, stdout: '', stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com' }, 'network'],
    [{ status: 1, stdout: '', stderr: 'Post "https://api.github.com/graphql": context deadline exceeded (Client.Timeout exceeded while awaiting headers)' }, 'network'],
    [{ status: null, stdout: '', stderr: '', errorCode: 'ETIMEDOUT' }, 'time_limit'],
    [{ status: null, stdout: '', stderr: '', errorCode: 'ETIMEDOUT', slept: true }, 'slept'],
    [{ status: null, stdout: '', stderr: '', errorCode: 'ENOENT' }, 'gh_missing'],
    [{ status: 1, stdout: '', stderr: 'something new' }, 'bad_answer'],
  ];
  for (const [spawned, reason] of cases) assert.equal(classify(spawned), reason);
  assert.throws(() => createGh(() => ({ status: 0, stdout: 'not json', stderr: '' }))('q', {}), /JSON/);
  assert.throws(() => parsePr(rawPr({ number: 'one' }), REPO), /unexpected answer at number/);
});

test("GitHub's answer is read as RFC 5.4 says, and a list cut short is refused", () => {
  const states = (rollup: string, conclusion: string) => ({ statusCheckRollup: { state: rollup, contexts: { nodes: [{ __typename: 'CheckRun', name: 'check', conclusion }] } } });
  const opinions = (...s: string[]) => ({ reviewDecision: null, latestOpinionatedReviews: { nodes: s.map((state) => ({ state })) } });
  const cases: [string, Raw, (pr: ReturnType<typeof parsePr>) => unknown, unknown][] = [
    ['no decision from GitHub: an approval decides', opinions('APPROVED'), (p) => p.decision, 'approved'],
    ['no decision from GitHub: a change request outweighs an approval', opinions('APPROVED', 'CHANGES_REQUESTED'), (p) => p.decision, 'changes_requested'],
    ['a rollup in error is a failure', states('ERROR', 'FAILURE'), (p) => p.ci.state, 'failure'],
    ['a timed-out check is failing', states('FAILURE', 'TIMED_OUT'), (p) => p.ci.failing, ['check']],
    ['a check that could not start is failing', states('FAILURE', 'STARTUP_FAILURE'), (p) => p.ci.failing, ['check']],
  ];
  for (const [name, over, read, want] of cases) assert.deepEqual(read(parsePr(rawPr(over), REPO)), want, name);
  assert.throws(() => parsePr(rawPr({ reviewRequests: { totalCount: 101, nodes: [] } }), REPO), (e: GhError) => e.reason === 'too_many');
  const h = harness();
  const run = h.poll({ open: [rawPr()], more: [rawPr({ id: 'PR_2', number: 2 })], cursor: null });
  assert.deepEqual([run.result, run.reason], ['could_not_run', 'bad_answer'], 'a next page with no cursor');
});

const AGENT = 'example-agent';
const OWNED = `${ME.login}/app`;
const agentPr = (over: Raw = {}): Raw => rawPr({ author: { __typename: 'Bot', login: AGENT }, ...over });

test("an agent's PR is the owner's only in the owner's repo, as a Bot, and only if listed", () => {
  const rule = (...repos: string[]): AgentRule[] => [{ login: AGENT, repos }];
  const rows: [string, string, Raw, AgentRule[], string[]][] = [
    ['in a repo the owner owns', OWNED, agentPr(), rule(OWNED), ['ci_failed']],
    ['owner compared without regard to case', `${ME.login.toUpperCase()}/app`, agentPr(), rule(`${ME.login}/app`), ['ci_failed']],
    ['in someone else\'s repo', REPO, agentPr(), rule(OWNED), []],
    ['an owned repo that is not listed', `${ME.login}/test-bed`, agentPr(), rule(OWNED), []],
    ['not listed', OWNED, agentPr(), [], []],
    ['same login as a plain user', OWNED, rawPr({ author: { __typename: 'User', login: AGENT } }), rule(OWNED), []],
  ];
  for (const [name, repo, pr, agents, want] of rows) {
    const h = harness();
    h.watch([repo]);
    h.trust(agents);
    h.poll({ open: [pr] });
    h.poll({ open: [{ ...pr, ...failing }] });
    assert.deepEqual(h.types(), want, name);
  }
});

test('a login added to settings later is read quietly, and the next real change fires', () => {
  for (const [name, kept] of [['never kept before', false], ['kept for a review request', true]] as const) {
    const h = harness();
    h.watch([OWNED]);
    h.poll({ open: [] });
    const asks = { reviewRequests: { totalCount: 1, nodes: [rawRequest('RR_1', ME.login)] } };
    h.poll({ open: kept ? [agentPr({ ...asks })] : [] });
    h.trust([{ login: AGENT, repos: [OWNED] }]);
    h.poll({ open: [agentPr({ ...failing, ...(kept ? asks : {}) })] });
    assert.deepEqual(h.types(), kept ? ['review_requested'] : [], `${name}: the read after the change`);
    h.poll({ open: [agentPr({ ...failing, headRefOid: 'head2', ...(kept ? asks : {}) })] });
    assert.deepEqual(h.types(), kept ? ['review_requested', 'ci_failed'] : ['ci_failed'], `${name}: a later change`);
  }
});

test("removing an agent from settings leaves a kept PR of the owner's with its role", () => {
  const h = harness();
  h.watch([OWNED]);
  h.trust([{ login: AGENT, repos: [OWNED] }]);
  const asks = { reviewRequests: { totalCount: 1, nodes: [rawRequest('RR_1', ME.login)] } };
  h.poll({ open: [] });
  h.poll({ open: [agentPr(asks)] });
  h.trust([]);
  h.poll({ open: [agentPr(asks)] });
  h.poll({ open: [agentPr({ ...asks, ...failing })] });
  assert.deepEqual(h.types(), ['review_requested', 'ci_failed']);
});
