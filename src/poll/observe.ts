/**
 * The boundary with GitHub's answer: the query text, and the narrowing that
 * turns an untyped answer into an {@link Observed} or throws. Nothing past this
 * file reads raw API data.
 */
import { GhError } from '../gh.ts';
import type { AgentRule } from '../settings.ts';
import type { CiState, Comment, Decision, Mergeable, Observed, PrState, Review, ReviewRequest, Role } from './types.ts';

const PR_FIELDS = `
fragment Pr on PullRequest {
  id number title url state isDraft createdAt updatedAt closedAt
  author { __typename login }
  baseRefName baseRefOid headRefName headRefOid
  additions deletions changedFiles
  mergeable reviewDecision
  statusCheckRollup { state contexts(last: 50) { nodes {
    __typename
    ... on CheckRun { name conclusion }
    ... on StatusContext { context state }
  } } }
  reviewRequests(first: 100) { totalCount nodes { id requestedReviewer {
    __typename
    ... on User { login }
    ... on Team { slug organization { login } }
  } } }
  reviews(last: 30) { nodes { id state submittedAt url author { __typename login } } }
  latestOpinionatedReviews(first: 30) { nodes { state } }
  comments(last: 20) { nodes { id createdAt url author { __typename login } } }
}`;

/** Who is signed in, and how much of the hourly budget is left. The preflight. */
export const VIEWER_QUERY = 'query { viewer { login } rateLimit { remaining } }';

/** One page of a repo's open PRs, oldest first so pages do not shift while they are read. */
export const LIST_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...Pr }
    }
  }
}${PR_FIELDS}`;

/** PRs by id: how a kept PR that left the open list is found to be merged or closed. */
export const NODES_QUERY = `query($ids: [ID!]!) { nodes(ids: $ids) { __typename ...Pr } }${PR_FIELDS}`;

type Rec = Record<string, unknown>;

const bad = (path: string): never => {
  throw new GhError('bad_answer', `unexpected answer at ${path}`);
};
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a nested object, or throws naming the path. */
export function rec(v: unknown, path: string): Rec {
  return isRec(v) ? v : bad(path);
}
const str = (v: unknown, path: string): string => (typeof v === 'string' ? v : bad(path));
const num = (v: unknown, path: string): number => (typeof v === 'number' ? v : bad(path));
const optStr = (v: unknown, path: string): string | null => (v === null || v === undefined ? null : str(v, path));
const nodes = (v: unknown, path: string): Rec[] => {
  const list = rec(v, path).nodes;
  return Array.isArray(list) ? list.filter(isRec) : bad(`${path}.nodes`);
};

/** A deleted account has no author; bots are told apart so an alert can treat them differently. */
const who = (v: unknown): { login: string; bot: boolean } =>
  isRec(v) && typeof v.login === 'string' ? { login: v.login, bot: v.__typename === 'Bot' } : { login: 'ghost', bot: false };

const CI: Record<string, CiState> = { SUCCESS: 'success', FAILURE: 'failure', ERROR: 'failure', PENDING: 'pending', EXPECTED: 'pending' };
const DECISION: Record<string, Decision> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes_requested', REVIEW_REQUIRED: 'review_required' };
const MERGEABLE: Record<string, Mergeable> = { MERGEABLE: 'mergeable', CONFLICTING: 'conflicting', UNKNOWN: 'unknown' };
const STATE: Record<string, PrState> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);

/** GitHub's decision where it gives one; it is empty where no review is required, and then the latest reviews decide. */
function decisionOf(raw: Rec): Decision {
  if (typeof raw.reviewDecision === 'string') return DECISION[raw.reviewDecision] ?? 'none';
  const states = nodes(raw.latestOpinionatedReviews, 'latestOpinionatedReviews').map((r) => r.state);
  if (states.includes('CHANGES_REQUESTED')) return 'changes_requested';
  return states.includes('APPROVED') ? 'approved' : 'none';
}

function requestOf(r: Rec): ReviewRequest {
  const id = str(r.id, 'reviewRequests.id');
  const to = r.requestedReviewer;
  if (isRec(to) && to.__typename === 'User' && typeof to.login === 'string') return { id, reviewer: to.login, kind: 'user' };
  if (isRec(to) && to.__typename === 'Team' && typeof to.slug === 'string' && isRec(to.organization)) {
    return { id, reviewer: `${str(to.organization.login, 'team.organization.login')}/${to.slug}`, kind: 'team' };
  }
  return { id, reviewer: '', kind: 'other' };
}

/** Every review request on a PR. A list cut short could hide the owner's, so it is refused, never read as whole. */
function allRequests(v: unknown): ReviewRequest[] {
  const list = nodes(v, 'reviewRequests');
  const total = num(rec(v, 'reviewRequests').totalCount, 'reviewRequests.totalCount');
  if (total > list.length) throw new GhError('too_many', `a PR has ${total} review requests, more than one page`);
  return list.map(requestOf);
}

/**
 * Turns one raw pull request into an {@link Observed}.
 * @param raw a `PullRequest` node as the query returns it
 * @param repo `owner/repo` it was read from
 * @throws GhError `bad_answer` naming the field that was not as expected
 */
export function parsePr(raw: unknown, repo: string): Observed {
  const p = rec(raw, 'pullRequest');
  const rollup = p.statusCheckRollup;
  const contexts = isRec(rollup) ? nodes(rollup.contexts, 'statusCheckRollup.contexts') : [];
  const failing = contexts
    .filter((c) => FAILED.has(String(c.conclusion ?? c.state)))
    .map((c) => String(c.name ?? c.context))
    .sort();
  const reviews: Review[] = nodes(p.reviews, 'reviews')
    .filter((r) => typeof r.submittedAt === 'string')
    .map((r) => ({ id: str(r.id, 'reviews.id'), author: who(r.author).login, bot: who(r.author).bot, state: str(r.state, 'reviews.state'), at: str(r.submittedAt, 'reviews.submittedAt'), url: str(r.url, 'reviews.url') }));
  const comments: Comment[] = nodes(p.comments, 'comments').map((c) => ({ id: str(c.id, 'comments.id'), author: who(c.author).login, bot: who(c.author).bot, at: str(c.createdAt, 'comments.createdAt'), url: str(c.url, 'comments.url') }));
  return {
    id: str(p.id, 'id'),
    repo,
    number: num(p.number, 'number'),
    title: str(p.title, 'title'),
    url: str(p.url, 'url'),
    author: who(p.author).login,
    authorBot: who(p.author).bot,
    state: STATE[str(p.state, 'state')] ?? bad('state'),
    isDraft: p.isDraft === true,
    createdAt: str(p.createdAt, 'createdAt'),
    updatedAt: str(p.updatedAt, 'updatedAt'),
    closedAt: optStr(p.closedAt, 'closedAt'),
    base: { ref: str(p.baseRefName, 'baseRefName'), oid: str(p.baseRefOid, 'baseRefOid') },
    head: { ref: str(p.headRefName, 'headRefName'), oid: str(p.headRefOid, 'headRefOid') },
    size: { additions: num(p.additions, 'additions'), deletions: num(p.deletions, 'deletions'), files: num(p.changedFiles, 'changedFiles') },
    ci: { state: isRec(rollup) ? (CI[str(rollup.state, 'statusCheckRollup.state')] ?? 'none') : 'none', failing },
    decision: decisionOf(p),
    mergeable: MERGEABLE[str(p.mergeable, 'mergeable')] ?? 'unknown',
    requests: allRequests(p.reviewRequests),
    reviews,
    comments,
  };
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The requests on a PR that are addressed to the owner or one of the owner's teams. */
export function requestsFor(pr: Observed, me: { login: string; teams: string[] }): ReviewRequest[] {
  return pr.requests.filter((r) => (r.kind === 'user' && same(r.reviewer, me.login)) || (r.kind === 'team' && me.teams.some((t) => same(t, r.reviewer))));
}

/** An agent login as settings or GitHub spell it, reduced to the bare lowercase slug: `app/x`, `x[bot]` and `x` are one. */
export const agentKey = (login: string): string => login.toLowerCase().replace(/^app\//, '').replace(/\[bot\]$/, '');

/** The agents (bare logins) whose PRs count as the owner's in `repo`, which must be a repo the owner owns. */
export function agentsFor(me: { login: string; agents?: AgentRule[] }, repo: string): string[] {
  if (!same(repo.split('/')[0] ?? '', me.login)) return [];
  return (me.agents ?? []).filter((a) => a.repos.some((r) => same(r, repo))).map((a) => agentKey(a.login));
}

/** Whether a PR was opened by a listed agent, an App (a Bot author), in a repo listed for it and owned by the owner. */
export const byOwnedAgent = (pr: Observed, me: { login: string; agents?: AgentRule[] }): boolean => pr.authorBot && agentsFor(me, pr.repo).includes(agentKey(pr.author));

/**
 * Says why the poll would keep this PR, if at all.
 * @returns `mine` for the owner's PR, or a listed agent's in a repo the owner owns; `requested`; or `null` for a PR that is none of these
 */
export function roleOf(pr: Observed, me: { login: string; teams: string[]; agents?: AgentRule[] }): Role | null {
  if (same(pr.author, me.login) || byOwnedAgent(pr, me)) return 'mine';
  return requestsFor(pr, me).length > 0 ? 'requested' : null;
}
