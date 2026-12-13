/** Shapes shared by the poll: what it sees, what it keeps and what it reports (RFC 5.3, 5.4). */
import type { Reason } from '../gh.ts';

/** Why the poll keeps a PR: it is the owner's, or it asks for the owner's review. */
export type Role = 'mine' | 'requested';

export type CiState = 'success' | 'failure' | 'pending' | 'none';
export type Decision = 'approved' | 'changes_requested' | 'review_required' | 'none';
export type Mergeable = 'mergeable' | 'conflicting' | 'unknown';
export type PrState = 'open' | 'merged' | 'closed';

export type ReviewRequest = { id: string; reviewer: string; kind: 'user' | 'team' | 'other' };
export type Review = { id: string; author: string; bot: boolean; state: string; at: string; url: string };
export type Comment = { id: string; author: string; bot: boolean; at: string; url: string };

/** One PR as GitHub describes it now. Titles and branch names are untrusted text, kept as data. */
export type Observed = {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  /** The author is a Bot (an App), as GraphQL's `__typename` says. */
  authorBot: boolean;
  state: PrState;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  base: { ref: string; oid: string };
  head: { ref: string; oid: string };
  size: { additions: number; deletions: number; files: number };
  ci: { state: CiState; failing: string[] };
  decision: Decision;
  mergeable: Mergeable;
  requests: ReviewRequest[];
  reviews: Review[];
  comments: Comment[];
};

/** Format version of a stored snapshot. An older one is rewritten without firing events. */
export const SNAPSHOT_VERSION = 1;

/** What is stored per PR: the last observation plus what the poll must remember between runs. */
export type PrSnapshot = Observed & {
  v: number;
  /** Counts the snapshots written for this PR; part of an event id, so a replay gives the same id. */
  seq: number;
  role: Role;
  /** The last check state that was not pending, so "passed after a failure" survives a pending spell. */
  ciSettled: 'success' | 'failure' | null;
  /** The `updatedAt` for which `stalled` already fired, or held at first sight. */
  stalledAt: string | null;
  /** True while "unknown" stands in for a merge answer nobody has seen: a conflict found later is then not news. */
  mergeHeld: boolean;
  polledAt: string;
};

/** Every event kind in RFC 5.4. A test fails if the table tests miss one. */
export const EVENT_TYPES = [
  'ci_failed',
  'ci_passed',
  'changes_requested',
  'review_comment',
  'approved',
  'review_requested',
  'conflict',
  'stalled',
  'merged',
  'closed',
  'could_not_run',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** One line of `events.jsonl`. `id` is stable: the same change always gives the same id. */
export type PollEvent = {
  id: string;
  type: EventType;
  at: string;
  /** `owner/repo`, or `*` when the whole poll could not run. */
  repo: string;
  number: number | null;
  url: string | null;
  title: string | null;
  role: Role | null;
  detail: Record<string, string | number | boolean | string[]>;
};

/** How one repo fared in a run. */
export type RepoResult = { repo: string; result: 'ok' | 'could_not_run'; reason?: Reason; open: number; kept: number };

/**
 * One line of `runs.jsonl`: how a run ended. Never absent, so a failed poll cannot pass for a quiet one.
 * The schedule writes a line too, for a window it missed (RFC 5.10).
 */
export type RunRecord = {
  lane: 'poll' | 'schedule';
  /** For a missed window: when the last poll before the gap ran. */
  since?: string;
  /** For a schedule line: what happened, in a few words for the desk. */
  message?: string;
  at: string;
  ms: number;
  result: 'ok' | 'could_not_run';
  reason?: Reason;
  repos: RepoResult[];
  events: number;
  dropped: number;
};

/** What the poll remembers about repos between runs. */
export type PollState = {
  /** When each repo had its first full read; before that, a read is a baseline and fires nothing. */
  firstRead: Record<string, string>;
  /**
   * Repos with a first read that a poll found no longer watched, and when. Watched again,
   * such a repo's next full read is a baseline: what changed while it was away fires nothing.
   */
  away: Record<string, string>;
  /** Outages still open, by repo or `*`, so `could_not_run` fires once per outage. */
  outages: Record<string, { reason: Reason; since: string }>;
  /** The agent logins each repo was last read with, so a login added to settings is told apart from a new PR (RFC 5.4). */
  agents: Record<string, string[]>;
};
