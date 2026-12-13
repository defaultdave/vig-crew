/**
 * Reads the merged and closed PRs of one repo from GitHub, and narrows each to a
 * {@link BaselineLine}. The boundary with GitHub's answer, as `poll/observe.ts` is
 * for open PRs: nothing past this file reads raw API data.
 */
import { GhError } from '../gh.ts';
import type { Gh } from '../gh.ts';
import { rec } from '../poll/observe.ts';

/** One finished PR, as kept in `baseline.jsonl`. Times are ISO 8601, UTC. */
export type BaselineLine = {
  repo: string;
  number: number;
  author: string;
  /** Stored as data and never put on a command line; it may hold any character. */
  title: string;
  createdAt: string;
  /** When it merged, or for a closed PR when it closed. */
  endedAt: string;
  state: 'merged' | 'closed';
  additions: number;
  deletions: number;
  files: number;
  /** Reviews on it, as GitHub counts them (the author's own included). */
  reviews: number;
  /** When someone other than the author first reviewed it, or `null` if no one did. */
  firstReviewAt: string | null;
  /** When someone other than the author first approved it, or `null`. */
  firstApprovalAt: string | null;
  /** Times a reviewer other than the author sent it back (CHANGES_REQUESTED), among the first 50 reviews. */
  reviewRounds: number;
};

/** The window of a run: a PR is in it when it ended at or after `since` and before `until`. */
export type Window = { since: Date; until: Date };

/** Newest-touched first, so a read can stop at the first PR last touched before the window. */
export const BASELINE_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED, CLOSED], first: 50, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title state createdAt updatedAt closedAt mergedAt
        author { login }
        additions deletions changedFiles
        reviews(first: 50) { totalCount nodes { state submittedAt author { login } } }
      }
    }
  }
}`;

/** More pages than this is a repo too busy for one read; it is refused, never cut short. */
export const MAX_PAGES = 40;

const bad = (path: string): never => {
  throw new GhError('bad_answer', `unexpected answer at ${path}`);
};
const str = (v: unknown, path: string): string => (typeof v === 'string' ? v : bad(path));
const num = (v: unknown, path: string): number => (typeof v === 'number' ? v : bad(path));
const time = (v: unknown, path: string): string => (Number.isNaN(Date.parse(str(v, path))) ? bad(path) : (v as string));

/**
 * Narrows one raw pull request.
 * @returns the line, or `null` for a PR that has no end time yet
 * @throws GhError `bad_answer` naming the field that was not as expected
 */
export function parseLine(raw: unknown, repo: string): BaselineLine | null {
  const p = rec(raw, 'pullRequest');
  const state = str(p.state, 'state');
  if (state !== 'MERGED' && state !== 'CLOSED') return null;
  const endedAt = state === 'MERGED' ? p.mergedAt : p.closedAt;
  if (endedAt === null || endedAt === undefined) return null;
  const author = p.author === null ? 'ghost' : str(rec(p.author, 'author').login, 'author.login');
  const reviews = rec(p.reviews, 'reviews');
  const list = Array.isArray(reviews.nodes) ? reviews.nodes.map((n) => rec(n, 'reviews.nodes')) : bad('reviews.nodes');
  const theirs = list
    .filter((r) => r.state !== 'PENDING' && typeof r.submittedAt === 'string' && (r.author === null ? 'ghost' : rec(r.author, 'reviews.author').login) !== author)
    .map((r) => ({ state: r.state, at: time(r.submittedAt, 'reviews.submittedAt') }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return {
    repo,
    number: num(p.number, 'number'),
    author,
    title: str(p.title, 'title'),
    createdAt: time(p.createdAt, 'createdAt'),
    endedAt: time(endedAt, 'endedAt'),
    state: state === 'MERGED' ? 'merged' : 'closed',
    additions: num(p.additions, 'additions'),
    deletions: num(p.deletions, 'deletions'),
    files: num(p.changedFiles, 'changedFiles'),
    reviews: num(reviews.totalCount, 'reviews.totalCount'),
    firstReviewAt: theirs[0]?.at ?? null,
    firstApprovalAt: theirs.find((r) => r.state === 'APPROVED')?.at ?? null,
    reviewRounds: theirs.filter((r) => r.state === 'CHANGES_REQUESTED').length,
  };
}

/** Re-reads of the head of the list, after the first read, to catch PRs that moved up while it was read. */
const MAX_REREADS = 3;

/**
 * Every merged or closed PR of a repo that ended inside the window. All pages are read
 * before anything is returned, so a repo that fails midway yields nothing.
 *
 * The list is ordered by last touch, which moves while it is read: a PR touched after the
 * read began jumps to the head, ahead of the cursor, and would be missed. So after a read
 * the head is read again, back to where the last read began, until a read finds nothing new.
 * @throws GhError when any page could not be read
 */
export function fetchRepo(gh: Gh, repo: string, window: Window, now: () => Date = () => new Date()): BaselineLine[] {
  const [owner, name] = repo.split('/');
  const found = new Map<number, BaselineLine>();
  const since = window.since.getTime();
  /** One read from the head down to the first PR last touched before `floor`. Returns whether it found a PR it had not seen. */
  const read = (floor: number): boolean => {
    let fresh = false;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = rec(gh(BASELINE_QUERY, { owner: owner ?? '', name: name ?? '', after }), 'data');
      const prs = rec(rec(data.repository, 'repository').pullRequests, 'pullRequests');
      const nodes = Array.isArray(prs.nodes) ? prs.nodes : bad('pullRequests.nodes');
      const info = rec(prs.pageInfo, 'pageInfo');
      let reachedOlder = false;
      for (const node of nodes) {
        const line = parseLine(node, repo);
        // A PR's last touch is never before its end, so one touched before `floor` ended before the window or was seen already.
        if (Date.parse(time(rec(node, 'pullRequest').updatedAt, 'updatedAt')) < floor) reachedOlder = true;
        if (line && Date.parse(line.endedAt) >= since && Date.parse(line.endedAt) < window.until.getTime()) {
          fresh ||= !found.has(line.number);
          found.set(line.number, line);
        }
      }
      if (reachedOlder || info.hasNextPage !== true) return fresh;
      after = typeof info.endCursor === 'string' ? info.endCursor : bad('pageInfo.endCursor');
    }
    throw new GhError('too_many', `more than ${MAX_PAGES * 50} merged or closed PRs touched since ${window.since.toISOString()}`);
  };
  let began = now().getTime();
  read(since);
  for (let again = 0; again < MAX_REREADS; again++) {
    const floor = began;
    began = now().getTime();
    if (!read(floor)) break;
  }
  return [...found.values()];
}
