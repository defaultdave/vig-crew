/**
 * Turns the last snapshot of a PR and what GitHub says now into the next
 * snapshot and the events in between (RFC 5.4). Pure: the clock is passed in.
 *
 * Event ids are built from the thing that changed, so running the same step
 * again gives the same ids and the log can drop what it already holds.
 */
import type { AgentRule } from '../settings.ts';
import { agentKey, byOwnedAgent, requestsFor } from './observe.ts';
import { SNAPSHOT_VERSION } from './types.ts';
import type { EventType, Observed, PollEvent, PrSnapshot, Role } from './types.ts';

/** What a step needs besides the two snapshots. */
export type StepContext = {
  me: { login: string; teams: string[]; agents?: AgentRule[] };
  /** Now, as an ISO string: stamped on events and compared with GitHub's times for `stalled`. */
  at: string;
  stalledHours: number;
  /** True on a repo's first full read, or its first after a gap: state is recorded as if first seen, and nothing fires. */
  baseline: boolean;
  /** Agent logins (bare, lowercase) that settings added since this repo was last read: their PRs are read quietly, once. */
  newAgents?: string[];
};

const HOUR_MS = 3_600_000;
const notMe = (author: string, ctx: StepContext): boolean => author.toLowerCase() !== ctx.me.login.toLowerCase();

/** Waiting on review: open, not a draft, a reviewer asked, no verdict yet. The desk reads it too. */
export const waiting = (pr: Observed): boolean =>
  pr.state === 'open' && !pr.isDraft && pr.requests.length > 0 && pr.decision !== 'approved' && pr.decision !== 'changes_requested';

/**
 * The reviews that are still each reviewer's latest verdict. A comment-only review is no verdict;
 * a later approval or dismissal withdraws an earlier request for changes.
 */
function standing(pr: Observed, reviews: Observed['reviews']): Observed['reviews'] {
  const latest = new Map<string, string>();
  for (const r of pr.reviews) if (r.state !== 'COMMENTED') latest.set(r.author.toLowerCase(), r.id);
  return reviews.filter((r) => latest.get(r.author.toLowerCase()) === r.id);
}

const quietFor = (pr: Observed, ctx: StepContext): number => Date.parse(ctx.at) - Date.parse(pr.updatedAt);

/**
 * Compares a PR with its last snapshot.
 * @param prev the stored snapshot, or `null` for a PR seen for the first time
 * @param now what GitHub says
 * @param role why the PR is kept; a PR that stops asking keeps the role it had
 * @returns the snapshot to store and the events to append, in a fixed order
 */
export function step(prev: PrSnapshot | null, now: Observed, role: Role, ctx: StepContext): { next: PrSnapshot; events: PollEvent[] } {
  // A snapshot in an older format cannot be compared: it is replaced, silently.
  // A baseline over a stored snapshot (a repo watched again after a gap) is a first read too:
  // nothing is carried from before the gap but the counter, so nothing from the gap fires later.
  const stale = prev !== null && prev.v !== SNAPSHOT_VERSION;
  // A kept PR whose role changed (settings began to count it as the owner's) and an agent's PR first seen
  // because settings just began to count that agent are read as a first read too, so what they already hold is not news.
  const roleChanged = prev !== null && !stale && !ctx.baseline && prev.role !== role;
  const newAgent = prev === null && role === 'mine' && byOwnedAgent(now, ctx.me) && (ctx.newAgents ?? []).includes(agentKey(now.author));
  const old = prev !== null && !stale && !ctx.baseline && !roleChanged ? prev : null;
  // A merge or close between two polls is still news on a role change: it is read from the stored state.
  const was = old ?? (roleChanged ? prev : null);
  const silent = ctx.baseline || stale || newAgent || (roleChanged && now.state === 'open');
  // The counter survives a format change, or later ids could repeat ones already in the log.
  const seq = typeof prev?.seq === 'number' ? prev.seq : 0;

  // GitHub answers "unknown" while it works a merge out. That is no answer.
  const mergeable = now.mergeable === 'unknown' && old ? old.mergeable : now.mergeable;
  const ciSettled = now.ci.state === 'success' || now.ci.state === 'failure' ? now.ci.state : (old?.ciSettled ?? null);
  const stalledNow = role === 'mine' && waiting(now) && quietFor(now, ctx) >= ctx.stalledHours * HOUR_MS;
  const stalledAt = stalledNow ? now.updatedAt : (old?.stalledAt ?? null);

  const mergeHeld = mergeable === 'unknown' && (silent || old?.mergeHeld === true);

  const next: PrSnapshot = { ...now, mergeable, v: SNAPSHOT_VERSION, seq: seq + 1, role, ciSettled, stalledAt, mergeHeld, polledAt: ctx.at };
  if (silent) return { next, events: [] };

  const events: PollEvent[] = [];
  const fire = (type: EventType, key: string, detail: PollEvent['detail'] = {}): void => {
    events.push({ id: `${now.id}:${type}:${key}`, type, at: ctx.at, repo: now.repo, number: now.number, url: now.url, title: now.title, role, detail });
  };

  if (now.state !== 'open') {
    if (was?.state === 'open') fire(now.state, now.closedAt ?? String(seq));
    return { next, events };
  }

  const mine = requestsFor(now, ctx.me);
  // By request, not by reviewer: a request dropped and made again between two polls is a new request.
  const before = new Set(old ? requestsFor(old, ctx.me).map((r) => r.id) : []);
  const asked = mine.filter((r) => !before.has(r.id));
  // An agent's PR that asks for the owner's review is the owner's, and that request is still the news.
  // Keyed on the kept role and the author, not on settings, so an agent removed later still alerts.
  if ((role === 'requested' || (role === 'mine' && notMe(now.author, ctx))) && asked.length > 0) {
    fire('review_requested', asked.map((r) => r.id).join('+'), { reviewers: asked.map((r) => r.reviewer) });
  }
  if (role !== 'mine') return { next, events };

  const seen = new Set(old ? [...old.reviews, ...old.comments].map((x) => x.id) : []);
  // An older item can slide back into view when a newer one is deleted; its date gives it away.
  const fresh = <T extends { id: string; at: string; author: string }>(items: T[]): T[] =>
    items.filter((x) => !seen.has(x.id) && notMe(x.author, ctx) && (old === null || x.at >= old.updatedAt));
  const newReviews = fresh(now.reviews);
  const transition = `${now.head.oid}:${seq}`;

  if (now.ci.state === 'failure' && (old?.ci.state !== 'failure' || old.head.oid !== now.head.oid)) {
    fire('ci_failed', transition, { failing: now.ci.failing });
  }
  if (now.ci.state === 'success' && old?.ciSettled === 'failure' && old.ci.state !== 'success') fire('ci_passed', transition);

  // At first sight only a request that still stands is news, and only the newest.
  const asking = newReviews.filter((x) => x.state === 'CHANGES_REQUESTED');
  for (const r of old ? asking : now.decision === 'changes_requested' ? standing(now, asking).slice(-1) : []) {
    fire('changes_requested', r.id, { by: r.author, url: r.url });
  }
  const said = [...newReviews.filter((r) => r.state === 'COMMENTED'), ...fresh(now.comments)].sort((a, b) => a.at.localeCompare(b.at));
  const newest = said.at(-1);
  if (newest) {
    fire('review_comment', newest.id, { count: said.length, by: [...new Set(said.map((x) => x.author))], bots: said.every((x) => x.bot), url: newest.url });
  }
  if (now.decision === 'approved' && old?.decision !== 'approved') {
    const approval = now.reviews.filter((r) => r.state === 'APPROVED').at(-1);
    fire('approved', approval?.id ?? transition, approval ? { by: approval.author } : {});
  }
  if (mergeable === 'conflicting' && old?.mergeable !== 'conflicting' && old?.mergeHeld !== true) fire('conflict', transition);
  if (stalledNow && old?.stalledAt !== now.updatedAt) {
    fire('stalled', now.updatedAt, { hours: Math.floor(quietFor(now, ctx) / HOUR_MS), reviewers: now.requests.filter((r) => !mine.includes(r)).map((r) => r.reviewer) });
  }
  return { next, events };
}
