/**
 * The test-bed cases (issue 61): what each one raises in a watched test-bed repo, and what the desk and the alerts should
 * then show (RFC 5.4, 5.5). Pure: a case makes a plan, and the runner carries it out through `agent-git` only.
 *
 * Which repo a case uses follows from how the poll reads a PR (src/poll/events.ts):
 * - `theirs` is a repo where settings do not list the App, so the App's PR is someone else's PR that asks for the owner.
 * - `mine` is a repo where settings list the App, so the App's PR counts as the owner's. Only the owner's PRs can stall,
 *   fail checks, conflict or collect comments, so those cases live there.
 */
import { LABEL } from '../notify/alerts.ts';

export type RepoRole = 'mine' | 'theirs';
export type Mode = 'automatic' | 'assisted';

export type PlannedFile = { path: string; text: string };
export type PlannedBranch = { name: string; files: PlannedFile[] };
export type Plan = {
  branches: PlannedBranch[];
  /** The PR to open from `head`. `base` is `null` for the repo's default branch. */
  pr: { head: string; base: string | null; title: string; body: string; reviewers: string[] } | null;
  /** A comment the App adds to that PR. */
  comment: string | null;
  /** A review the App leaves on a PR it did not open (the one named with `--pr`). */
  review: { event: 'comment' | 'request-changes'; body: string } | null;
};

export type PlanCtx = { prefix: string; owner: string; n: number };

/** What `expect` knows when it describes a case: the PR if one is open, and the settings that decide the timing. */
export type ExpectCtx = { repo: string; number: number | null; title: string | null; updatedAt: string | null; stalledHours: number; agentLogin: string | null };

export type CaseDef = {
  id: string;
  role: RepoRole;
  mode: Mode;
  summary: string;
  /** What the case cannot promise on its own, in one line. */
  caveat: string | null;
  plan: (ctx: PlanCtx) => Plan;
  expect: (ctx: ExpectCtx) => string[];
};

const MARK = 'Made by the vig-crew test bed. Safe to delete.\n';
const emptyPlan: Plan = { branches: [], pr: null, comment: null, review: null };

/** The branch of a case: `<prefix>testbed-<case>-<n>`. `down` finds everything the test bed made by `<prefix>testbed-`. */
export const branchName = (prefix: string, id: string, n: number, suffix = ''): string => `${prefix}testbed-${id}-${n}${suffix}`;

const bodyOf = (id: string, n: number): string => `Raised by the vig-crew test bed (case \`${id}\`, run ${n}) to check the desk and alerts against real GitHub.\n\nIt touches only \`testbed/\`. \`npm run testbed -- down\` closes it and deletes its branch.\n`;

/** One branch with one new file, and a PR from it to the default branch. */
function simple(id: string, ctx: PlanCtx, file: PlannedFile, extra: Partial<Plan> = {}, reviewers: string[] = []): Plan {
  const head = branchName(ctx.prefix, id, ctx.n);
  return { ...emptyPlan, branches: [{ name: head, files: [file] }], pr: { head, base: null, title: `testbed: ${id} ${ctx.n}`, body: bodyOf(id, ctx.n), reviewers }, ...extra };
}

const at = (c: ExpectCtx): string => `${c.repo}#${c.number ?? '<number>'}`;
const named = (c: ExpectCtx, id: string): string => `${at(c)} ${c.title ?? `testbed: ${id} <n>`}`;

export const CASES: CaseDef[] = [
  {
    id: 'review-requested',
    role: 'theirs',
    mode: 'automatic',
    summary: 'The App opens a PR in a repo where it is not yours and asks for your review.',
    caveat: null,
    plan: (ctx) => simple('review-requested', ctx, { path: `testbed/review-requested-${ctx.n}.md`, text: `${MARK}review requested, run ${ctx.n}\n` }, {}, [ctx.owner]),
    expect: (c) => [
      `Notification: "${LABEL.review_requested}: ${named(c, 'review-requested')}" (event review_requested, role requested).`,
      `Desk, To do: "${LABEL.review_requested}: ${named(c, 'review-requested')}".`,
    ],
  },
  {
    id: 'stalled',
    role: 'mine',
    mode: 'automatic',
    summary: 'The App opens a PR that counts as yours, asks for your review, and nothing happens on it.',
    caveat: 'Only time makes it fire; any activity on the PR (a comment, a push) resets the clock.',
    plan: (ctx) => simple('stalled', ctx, { path: `testbed/stalled-${ctx.n}.md`, text: `${MARK}left quiet, run ${ctx.n}\n` }, {}, [ctx.owner]),
    expect: (c) => {
      const due = c.updatedAt === null ? null : new Date(Date.parse(c.updatedAt) + c.stalledHours * 3_600_000).toISOString();
      return [
        `At once: notification "${LABEL.review_requested}: ${named(c, 'stalled')}" (an agent's PR that asks for you is yours, and the request is news).`,
        due === null ? `After ${c.stalledHours} quiet hours (watch.stalledHours): no notification (desk only); Desk, To do: "${LABEL.stalled} since <time>: ${named(c, 'stalled')}".` : `From ${due} (${c.stalledHours} hours after the PR's last activity, ${c.updatedAt}), on the next poll: Desk, To do: "${LABEL.stalled} since <time>: ${named(c, 'stalled')}"; no notification (desk only).`,
      ];
    },
  },
  {
    id: 'comment',
    role: 'mine',
    mode: 'automatic',
    summary: 'The App opens a PR that counts as yours and comments on it.',
    caveat: null,
    plan: (ctx) => simple('comment', ctx, { path: `testbed/comment-${ctx.n}.md`, text: `${MARK}comment, run ${ctx.n}\n` }, { comment: `Test comment from the vig-crew test bed (run ${ctx.n}).\n` }),
    expect: (c) => [
      `Desk, To do: "${LABEL.review_comment}: ${named(c, 'comment')} (${c.agentLogin ?? '<the App>'}, bots only)".`,
      'No notification: a comment made only by bots goes to the desk only (src/notify/alerts.ts).',
    ],
  },
  {
    id: 'changes-requested',
    role: 'mine',
    mode: 'assisted',
    summary: 'The App requests changes on a PR that you opened (give its number with --pr).',
    caveat: 'The App cannot open a PR as you, so you open one in this repo first. The review cannot be undone by the App: dismiss it yourself afterwards.',
    plan: (ctx) => ({ ...emptyPlan, review: { event: 'request-changes', body: `Test review from the vig-crew test bed (run ${ctx.n}): changes requested.\n` } }),
    expect: (c) => [
      `Notification: "${LABEL.changes_requested}: <your PR in ${c.repo}>" (event changes_requested).`,
      `Desk, To do: "${LABEL.changes_requested}: <your PR in ${c.repo}>" until you dismiss the review or the App's request is answered.`,
    ],
  },
  {
    id: 'ci-failing',
    role: 'mine',
    mode: 'automatic',
    summary: 'The App opens a PR that counts as yours with a badly formatted JSON file, to fail a format check.',
    caveat: 'Only fails where a gate in the repo checks the formatting of testbed/ (for example `prettier --check .`); the warning lists the workflows that run.',
    plan: (ctx) => simple('ci-failing', ctx, { path: `testbed/ci-failing-${ctx.n}.json`, text: `{"made_by":   "the vig-crew test bed",\n"run": ${ctx.n},   "items":[1,2,   3]}\n` }),
    expect: (c) => [
      `Notification: "${LABEL.ci_failed}: ${named(c, 'ci-failing')}" (event ci_failed), once the repo's checks have finished.`,
      `Desk, To do: "${LABEL.ci_failed}: ${named(c, 'ci-failing')}".`,
    ],
  },
  {
    id: 'conflict',
    role: 'mine',
    mode: 'automatic',
    summary: 'The App opens a PR that counts as yours into a second branch, where both branches add the same file differently.',
    caveat: 'GitHub works the merge out a little after the PR opens; the first poll may see "unknown" and a later one the conflict.',
    plan: (ctx) => {
      const head = branchName(ctx.prefix, 'conflict', ctx.n);
      const base = branchName(ctx.prefix, 'conflict', ctx.n, '-base');
      const path = `testbed/conflict-${ctx.n}.txt`;
      return {
        ...emptyPlan,
        branches: [
          { name: base, files: [{ path, text: `${MARK}the base side\n` }] },
          { name: head, files: [{ path, text: `${MARK}the head side\n` }] },
        ],
        pr: { head, base, title: `testbed: conflict ${ctx.n}`, body: bodyOf('conflict', ctx.n), reviewers: [] },
        comment: null,
        review: null,
      };
    },
    expect: (c) => [
      `Notification: "${LABEL.conflict}: ${named(c, 'conflict')}" (event conflict).`,
      `Desk, To do: "${LABEL.conflict}: ${named(c, 'conflict')}".`,
    ],
  },
];

export const caseById = (id: string): CaseDef | undefined => CASES.find((c) => c.id === id);
