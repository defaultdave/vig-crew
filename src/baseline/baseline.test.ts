import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync as put, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhError } from '../gh.ts';
import type { Gh, Reason } from '../gh.ts';
import { parseSettings } from '../settings.ts';
import { runBaseline, windowOf } from './baseline.ts';
import { withBaselineLock } from './store.ts';
import { BASELINE_QUERY } from './fetch.ts';

type Raw = Record<string, unknown>;

const REPO = 'example-org/app';
const OTHER = 'example-org/other';
const WINDOW = windowOf({ since: '2026-11-13', until: '2026-12-11' }, new Date('2026-12-13T00:00:00Z'), 28);

/** A finished PR as GitHub's answer holds it. Override any field. */
const raw = (number: number, over: Raw = {}): Raw => ({
  number,
  title: `Change ${number}`,
  state: 'MERGED',
  createdAt: '2026-11-20T09:00:00Z',
  updatedAt: '2026-11-25T09:00:00Z',
  mergedAt: '2026-11-25T09:00:00Z',
  closedAt: '2026-11-25T09:00:00Z',
  author: { login: 'author-one' },
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  reviews: { totalCount: 2, nodes: [{ state: 'COMMENTED', submittedAt: '2026-11-21T10:00:00Z', author: { login: 'author-one' } }, { state: 'APPROVED', submittedAt: '2026-11-22T10:00:00Z', author: { login: 'reviewer-one' } }] },
  ...over,
});

/** A stand-in for `gh`: each repo has pages of PRs, or a reason it fails. */
const fakeGh = (world: Record<string, Raw[][] | Reason>, asked: unknown[] = []): Gh => (query, variables) => {
  assert.equal(query, BASELINE_QUERY);
  asked.push(variables);
  const repo = `${variables.owner}/${variables.name}`;
  const pages = world[repo];
  if (typeof pages === 'string') throw new GhError(pages, 'induced');
  const at = variables.after === null ? 0 : Number(variables.after);
  return { repository: { pullRequests: { pageInfo: { hasNextPage: at + 1 < (pages?.length ?? 0), endCursor: String(at + 1) }, nodes: pages?.[at] ?? [] } } };
};

function harness(repos = [REPO]) {
  const stateDir = mkdtempSync(join(tmpdir(), 'vig-crew-baseline-'));
  const settings = parseSettings({ who: { login: 'owner-login' }, state: { dir: stateDir }, watch: { repos } });
  const run = (world: Record<string, Raw[][] | Reason>, window = WINDOW) => runBaseline({ settings, stateDir, gh: fakeGh(world), now: () => new Date('2026-12-13T08:00:00Z'), window });
  const read = (file: string): Raw[] => (existsSync(join(stateDir, file)) ? readFileSync(join(stateDir, file), 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l) as Raw]; } catch { return []; } }) : []);
  return { stateDir, run, lines: () => read('baseline.jsonl'), runs: () => read('baseline-runs.jsonl') };
}

test('a run records each PR once, however often it is repeated', () => {
  const h = harness();
  const world = { [REPO]: [[raw(1), raw(2)]] };
  assert.equal(h.run(world).repos[0]?.written, 2);
  assert.equal(h.run(world).repos[0]?.written, 0);
  assert.equal(h.run({ [REPO]: [[raw(1), raw(3)]] }).repos[0]?.written, 1);
  assert.deepEqual(h.lines().map((l) => l.number), [1, 2, 3]);
});

test('a line holds the fields the measure needs, and merged and closed differ in their end time', () => {
  const h = harness();
  h.run({ [REPO]: [[raw(1), raw(2, { state: 'CLOSED', mergedAt: null, closedAt: '2026-12-01T09:00:00Z', reviews: { totalCount: 0, nodes: [] }, author: null })]] });
  assert.deepEqual(h.lines(), [
    { repo: REPO, number: 1, author: 'author-one', title: 'Change 1', createdAt: '2026-11-20T09:00:00Z', endedAt: '2026-11-25T09:00:00Z', state: 'merged', additions: 10, deletions: 2, files: 3, reviews: 2, firstReviewAt: '2026-11-22T10:00:00Z', firstApprovalAt: '2026-11-22T10:00:00Z', reviewRounds: 0 },
    { repo: REPO, number: 2, author: 'ghost', title: 'Change 2', createdAt: '2026-11-20T09:00:00Z', endedAt: '2026-12-01T09:00:00Z', state: 'closed', additions: 10, deletions: 2, files: 3, reviews: 0, firstReviewAt: null, firstApprovalAt: null, reviewRounds: 0 },
  ]);
});

test('the window includes its start and leaves out its end', () => {
  const h = harness();
  const ended = (n: number, at: string) => raw(n, { mergedAt: at, updatedAt: at });
  h.run({ [REPO]: [[ended(1, '2026-12-11T00:00:00Z'), ended(2, '2026-12-10T23:59:59Z'), ended(3, '2026-11-13T00:00:00Z'), ended(4, '2026-11-12T23:59:59Z')]] });
  assert.deepEqual(h.lines().map((l) => l.number), [2, 3]);
});

test('paging stops at the first PR last touched before the window, and goes on while newer ones fill the page', () => {
  const h = harness();
  const asked: unknown[] = [];
  const old = raw(9, { updatedAt: '2026-10-01T00:00:00Z', mergedAt: '2026-10-01T00:00:00Z' });
  const run = runBaseline({ settings: parseSettings({ who: { login: 'o' }, state: { dir: h.stateDir }, watch: { repos: [REPO] } }), stateDir: h.stateDir, gh: fakeGh({ [REPO]: [[raw(1)], [raw(2), old], [raw(3)]] }, asked), now: () => new Date(), window: WINDOW });
  assert.equal(asked.length, 3, 'two pages down to the old PR, then one re-read of the head');
  assert.equal(run.repos[0]?.written, 2);
});

test('a repo that could not be read writes nothing, says why, and does not stop the others', () => {
  const h = harness([REPO, OTHER]);
  // The first page reads; the second fails: still nothing of the repo is kept.
  const flaky: Gh = (query, variables) => {
    if (variables.name === 'app' && variables.after !== null) throw new GhError('rate_limit', 'induced');
    return fakeGh({ [REPO]: [[raw(1)], [raw(2)]], [OTHER]: [[raw(5)]] })(query, variables);
  };
  const run = runBaseline({ settings: parseSettings({ who: { login: 'o' }, state: { dir: h.stateDir }, watch: { repos: [REPO, OTHER] } }), stateDir: h.stateDir, gh: flaky, now: () => new Date('2026-12-13T08:00:00Z'), window: WINDOW });
  assert.equal(run.result, 'could_not_run');
  assert.deepEqual(run.repos.map((r) => [r.repo, r.result, r.reason, r.written]), [[REPO, 'could_not_run', 'rate_limit', 0], [OTHER, 'ok', undefined, 1]]);
  assert.deepEqual(h.lines().map((l) => l.repo), [OTHER]);
  assert.equal(h.runs().length, 1);
});

test('a malformed answer is a could_not_run with a bad_answer reason', () => {
  const h = harness();
  const run = h.run({ [REPO]: [[raw(1, { additions: 'many' })]] });
  assert.deepEqual([run.repos[0]?.result, run.repos[0]?.reason, h.lines().length], ['could_not_run', 'bad_answer', 0]);
});

test('a title full of shell characters and quotes is kept as data, and a cut-short last line is stepped over', () => {
  const h = harness();
  const title = `$(rm -rf ~) \`id\` "quoted" 'single'; echo \\ | <b>x</b>\nnext line`;
  writeFileSync(join(h.stateDir, 'baseline.jsonl'), '{"repo":"example-org/app","number":7,"au');
  h.run({ [REPO]: [[raw(1, { title })]] });
  assert.equal(h.lines().length, 1);
  assert.equal(h.lines()[0]?.title, title);
  appendFileSync(join(h.stateDir, 'baseline.jsonl'), '{"repo":"x"');
  assert.equal(h.run({ [REPO]: [[raw(1, { title }), raw(2)]] }).repos[0]?.written, 1);
});

test('a PR that moves to the head while the pages are read is found by the re-read', () => {
  const h = harness();
  let calls = 0;
  const moving: Gh = (_q, variables) => {
    calls++;
    const first = variables.after === null;
    // The first two calls read the old list; PR 3 is touched meanwhile and heads every later read.
    const nodes = calls <= 2 ? (first ? [raw(1)] : [raw(2)]) : [raw(3, { updatedAt: '2026-12-13T09:00:00Z' }), raw(1)];
    return { repository: { pullRequests: { pageInfo: { hasNextPage: calls === 1, endCursor: '1' }, nodes } } };
  };
  const run = runBaseline({ settings: parseSettings({ who: { login: 'o' }, state: { dir: h.stateDir }, watch: { repos: [REPO] } }), stateDir: h.stateDir, gh: moving, now: () => new Date('2026-12-13T08:00:00Z'), window: WINDOW });
  assert.deepEqual([run.result, h.lines().map((l) => l.number)], ['ok', [1, 2, 3]]);
});

test('the first approval and the times a reviewer sent it back are kept, the author\'s own reviews and pending ones left out', () => {
  const h = harness();
  const review = (login: string, state: string, at: string | null) => ({ state, submittedAt: at, author: { login } });
  h.run({ [REPO]: [[raw(1, { reviews: { totalCount: 5, nodes: [review('reviewer-one', 'COMMENTED', '2026-11-21T10:00:00Z'), review('reviewer-one', 'CHANGES_REQUESTED', '2026-11-22T10:00:00Z'), review('author-one', 'APPROVED', '2026-11-23T10:00:00Z'), review('reviewer-two', 'APPROVED', '2026-11-28T10:00:00Z'), review('reviewer-two', 'PENDING', null)] } })]] });
  const [line] = h.lines();
  assert.deepEqual([line?.firstReviewAt, line?.firstApprovalAt, line?.reviewRounds, line?.reviews], ['2026-11-21T10:00:00Z', '2026-11-28T10:00:00Z', 1, 5]);
});

test('a second baseline is refused while one runs, and a lock left by a dead process is taken over', async () => {
  const h = harness();
  let inner: unknown;
  await withBaselineLock(h.stateDir, () => true, async () => {
    inner = await withBaselineLock(h.stateDir, () => true, () => 'ran');
  });
  assert.equal(inner, 'held');
  put(join(h.stateDir, 'baseline.lock'), '999999\n');
  assert.equal(await withBaselineLock(h.stateDir, () => false, () => 'ran'), 'ran');
  assert.equal(existsSync(join(h.stateDir, 'baseline.lock')), false);
});

test('the window comes from the flags, else from windowDays before the end', () => {
  const now = new Date('2026-12-13T08:00:00Z');
  const iso = (w: ReturnType<typeof windowOf>) => [w.since.toISOString(), w.until.toISOString()];
  assert.deepEqual(iso(windowOf({ until: '2026-12-11' }, now, 28)), ['2026-11-13T00:00:00.000Z', '2026-12-11T00:00:00.000Z']);
  assert.deepEqual(iso(windowOf({}, now, 7)), ['2026-12-06T08:00:00.000Z', '2026-12-13T08:00:00.000Z']);
  assert.deepEqual(iso(windowOf({ since: '2026-12-01', until: '2026-12-02T12:00:00Z' }, now, 28)), ['2026-12-01T00:00:00.000Z', '2026-12-02T12:00:00.000Z']);
  assert.deepEqual(iso(windowOf({ until: '2026-12-11T05:00:00+02:00' }, now, 28)), ['2026-11-13T03:00:00.000Z', '2026-12-11T03:00:00.000Z']);
  // A time with no zone would be read as local; a day that does not exist would roll over into the next month.
  const refused = [{ since: 'last week' }, { until: '2026-13-45' }, { until: '2026-02-31' }, { until: '2026-02-30T00:00:00Z' }, { until: '2026-12-11T05:00' }, { until: '2026-12-11T00:00:00' }, { until: '2026-12-11T25:00:00Z' }, { since: '2026-12-11', until: '2026-12-11' }];
  for (const bad of refused) assert.throws(() => windowOf(bad, now, 28), /--/, JSON.stringify(bad));
});
