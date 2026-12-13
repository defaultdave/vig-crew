/** Hand-written test data with made-up names. No recorded response is ever committed (public repo). */
import type { AgentRule } from '../settings.ts';
import type { Observed, PrSnapshot } from './types.ts';
import { SNAPSHOT_VERSION } from './types.ts';

export const ME = { login: 'owner-login', teams: ['example-org/web'], agents: [] as AgentRule[] };
export const REPO = 'example-org/app';
export const T0 = '2026-01-05T09:00:00Z';

/** A quiet open PR by the owner, as GitHub's answer would hold it. Override any field. */
export function rawPr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'PR_1',
    number: 1,
    title: 'Fix date picker overflow',
    url: 'https://example.test/example-org/app/pull/1',
    state: 'OPEN',
    isDraft: false,
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    author: { __typename: 'User', login: ME.login },
    baseRefName: 'main',
    baseRefOid: 'base1',
    headRefName: 'fix/date-picker',
    headRefOid: 'head1',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ __typename: 'CheckRun', name: 'check', conclusion: 'SUCCESS' }] } },
    reviewRequests: { totalCount: 0, nodes: [] },
    reviews: { nodes: [] },
    latestOpinionatedReviews: { nodes: [] },
    comments: { nodes: [] },
    ...over,
  };
}

export const rawRequest = (id: string, login: string): Record<string, unknown> => ({ id, requestedReviewer: { __typename: 'User', login } });
export const rawReview = (id: string, login: string, state: string, at: string): Record<string, unknown> => ({ id, state, submittedAt: at, url: `https://example.test/r/${id}`, author: { __typename: 'User', login } });

/** A quiet open PR by the owner, already parsed. */
export function observed(over: Partial<Observed> = {}): Observed {
  return {
    id: 'PR_1',
    repo: REPO,
    number: 1,
    title: 'Fix date picker overflow',
    url: 'https://example.test/example-org/app/pull/1',
    author: ME.login,
    authorBot: false,
    state: 'open',
    isDraft: false,
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    base: { ref: 'main', oid: 'base1' },
    head: { ref: 'fix/date-picker', oid: 'head1' },
    size: { additions: 10, deletions: 2, files: 1 },
    ci: { state: 'success', failing: [] },
    decision: 'none',
    mergeable: 'mergeable',
    requests: [],
    reviews: [],
    comments: [],
    ...over,
  };
}

/** The snapshot a first poll would have stored for {@link observed}. */
export function snapshot(over: Partial<PrSnapshot> = {}): PrSnapshot {
  return { ...observed(), v: SNAPSHOT_VERSION, seq: 1, role: 'mine', ciSettled: 'success', stalledAt: null, mergeHeld: false, polledAt: T0, ...over };
}
