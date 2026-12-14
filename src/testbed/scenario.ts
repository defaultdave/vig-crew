/**
 * Scenarios (issue 90): a script of timed steps over the test-bed repos, so the desk, the Mac notification and chat see
 * a steady stream of PR activity the way a working day brings it. Pure: a scenario is data, `play.ts` carries it out
 * through `agent-git` only, and {@link checkEvents} compares the poll's event log with what the steps promised.
 *
 * What the App can do bounds what a scenario can do: it opens PRs, pushes (never forced), comments, requests changes on a
 * PR it did not open, and closes its own PRs. It never approves and never merges (src/app/agent-git.ts), so `approved` and
 * `merged` are not exercised here, and a comment from the App is a bot's comment, which goes to the desk only.
 */
import { channelOf, LABEL } from '../notify/alerts.ts';
import type { EventType, PollEvent } from '../poll/types.ts';
import type { PlannedFile, RepoRole } from './cases.ts';

/** One PR a scenario makes. `yours` is the owner's own PR, given with `--pr`: the App only reviews it. */
export type Part = { id: string; role: RepoRole; askOwner: boolean };

export type Action =
  /** With `baseFile`, the PR goes into a branch of its own that adds that file first, so the two sides can conflict. */
  | { kind: 'open'; part: string; file: PlannedFile; baseFile?: PlannedFile }
  | { kind: 'push'; part: string; file: PlannedFile; message: string }
  | { kind: 'comment'; part: string; body: string }
  | { kind: 'request-changes'; part: 'yours'; body: string }
  | { kind: 'close'; part: string };

/** What a step should make the poll write. `later` is an event that only time brings (`stalled`). */
export type Expected = { type: EventType; bots?: boolean; later?: boolean };

export type Step = {
  /** Minutes from the start in real time, and with `--fast`. */
  at: { real: number; fast: number };
  say: string;
  action: Action;
  expect: Expected[];
};

export type Scenario = { id: string; summary: string; parts: Part[]; steps: Step[] };

const MARK = 'Made by the vig-crew test bed. Safe to delete.\n';

export const titleOf = (n: number, part: string): string => `testbed: day ${n} ${part}`;
/** `<prefix>testbed-day-<n>-<part>`: under the test bed's prefix, so `down` finds it. */
export const branchOf = (testbedPrefix: string, n: number, part: string, suffix = ''): string => `${testbedPrefix}day-${n}-${part}${suffix}`;
export const bodyOf = (n: number, part: string): string =>
  `Raised by the vig-crew test bed (scenario \`day\`, run ${n}, part \`${part}\`) to check the desk, alerts and chat against real GitHub.\n\nIt touches only \`testbed/\`. \`npm run testbed -- down\` closes it and deletes its branch.\n`;

/** The files a run writes, by run number: every path is under `testbed/` and names the run. */
export const files = (n: number) => ({
  ask: { path: `testbed/day-${n}-ask.md`, text: `${MARK}a review asked of you, run ${n}\n` },
  quiet: { path: `testbed/day-${n}-quiet.md`, text: `${MARK}left quiet, run ${n}\n` },
  work: { path: `testbed/day-${n}-work.md`, text: `${MARK}work in progress, run ${n}\n` },
  bad: { path: `testbed/day-${n}-work.json`, text: `{"made_by":   "the vig-crew test bed",\n"run": ${n},   "items":[1,2,   3]}\n` },
  good: { path: `testbed/day-${n}-work.json`, text: `{ "made_by": "the vig-crew test bed", "run": ${n}, "items": [1, 2, 3] }\n` },
  conflictBase: { path: `testbed/day-${n}-conflict.txt`, text: `${MARK}the base side\n` },
  conflictHead: { path: `testbed/day-${n}-conflict.txt`, text: `${MARK}the head side\n` },
});

/**
 * A working day in about three hours (eleven minutes with `--fast`). The gaps around the failing push leave CI time to
 * finish before the fix lands, or the failure is never seen.
 */
export function day(n: number): Scenario {
  const f = files(n);
  return {
    id: 'day',
    summary: 'A working day of PR activity: reviews asked of you, a quiet PR, comments, a failing and a fixed check, a conflict, changes requested, a close.',
    parts: [
      { id: 'ask', role: 'theirs', askOwner: true },
      { id: 'quiet', role: 'mine', askOwner: true },
      { id: 'work', role: 'mine', askOwner: false },
      { id: 'conflict', role: 'mine', askOwner: false },
      { id: 'yours', role: 'mine', askOwner: false },
    ],
    steps: [
      { at: { real: 0, fast: 0 }, say: 'Someone else asks for your review', action: { kind: 'open', part: 'ask', file: f.ask }, expect: [{ type: 'review_requested' }] },
      { at: { real: 0, fast: 0 }, say: 'An agent PR of yours asks for your review, then nothing happens on it', action: { kind: 'open', part: 'quiet', file: f.quiet }, expect: [{ type: 'review_requested' }, { type: 'stalled', later: true }] },
      { at: { real: 20, fast: 1 }, say: 'An agent PR of yours opens, asking no one', action: { kind: 'open', part: 'work', file: f.work }, expect: [] },
      { at: { real: 40, fast: 2 }, say: 'The App comments on it', action: { kind: 'comment', part: 'work', body: `Test comment from the vig-crew test bed (scenario day, run ${n}).\n` }, expect: [{ type: 'review_comment', bots: true }] },
      { at: { real: 60, fast: 3 }, say: 'A push that fails the format check', action: { kind: 'push', part: 'work', file: f.bad, message: `testbed: day ${n} work, badly formatted` }, expect: [{ type: 'ci_failed' }] },
      { at: { real: 100, fast: 7 }, say: 'A push that fixes it', action: { kind: 'push', part: 'work', file: f.good, message: `testbed: day ${n} work, fixed` }, expect: [{ type: 'ci_passed' }] },
      { at: { real: 130, fast: 8 }, say: 'An agent PR of yours that conflicts with its base', action: { kind: 'open', part: 'conflict', file: f.conflictHead, baseFile: f.conflictBase }, expect: [{ type: 'conflict' }] },
      { at: { real: 160, fast: 9 }, say: 'The App requests changes on your own PR (skipped without --pr)', action: { kind: 'request-changes', part: 'yours', body: `Test review from the vig-crew test bed (scenario day, run ${n}): changes requested.\n` }, expect: [{ type: 'changes_requested' }] },
      { at: { real: 190, fast: 10 }, say: 'The PR that asked for your review is closed', action: { kind: 'close', part: 'ask' }, expect: [{ type: 'closed' }] },
    ],
  };
}

export const SCENARIOS: Record<string, (n: number) => Scenario> = { day };

/** What notify does with an event of this kind, as alerts.ts decides. */
export function channelFor(e: Expected): 'notify' | 'desk' {
  return channelOf({ id: '', type: e.type, at: '', repo: '', number: null, url: null, title: null, role: null, detail: e.bots ? { bots: true } : {} });
}

export type LineCtx = { subject: string; idleMinutes: number; chat: boolean; stalledHours: number };

/** The lines a step prints: what the desk, the Mac notification and chat should show. */
export function expectLines(step: Step, c: LineCtx): string[] {
  if (step.expect.length === 0) return ['No alert expected.'];
  const lines: string[] = [];
  for (const e of step.expect) {
    const line = `"${LABEL[e.type]}: ${c.subject}"`;
    if (e.later) {
      lines.push(`After ${c.stalledHours} quiet hours (watch.stalledHours), desk only: ${line}. Check it with \`check\` a day later.`);
    } else if (channelFor(e) === 'notify') {
      const when = e.type === 'ci_failed' ? ', once the checks finish' : e.type === 'conflict' ? ', once GitHub has worked the merge out' : '';
      lines.push(`Mac notification${when}: ${line}.`);
      lines.push(c.chat ? `Chat: the same, only if you are away then (screen locked, or idle ${c.idleMinutes} minutes).` : 'Chat: not set up (alerts.chat), so nothing.');
      lines.push(`Desk: ${line}.`);
    } else {
      lines.push(`Desk only${e.bots ? ' (bots only)' : ''}: ${line}. No notification, no chat.`);
    }
  }
  return lines;
}

export type CheckRow = { part: string; type: EventType; result: 'seen' | 'missing' | 'not due' | 'skipped'; at: string | null };

/**
 * Compares the poll's event log with what a run's steps promised.
 * @param yours the owner's PR the run reviewed, as `{ repo, number }`, or `null` when the run skipped that step
 * @param stalledDue when the quiet PR falls due, or `null` when it is not known; before it, `stalled` is "not due"
 */
export function checkEvents(s: Scenario, n: number, events: PollEvent[], o: { mine: string; theirs: string; yours: number | null; now: Date; stalledDue: Date | null }): CheckRow[] {
  const rows: CheckRow[] = [];
  for (const step of s.steps) {
    const part = s.parts.find((p) => p.id === step.action.part);
    if (!part) continue;
    const repo = part.role === 'mine' ? o.mine : o.theirs;
    for (const e of step.expect) {
      if (part.id === 'yours' && o.yours === null) {
        rows.push({ part: part.id, type: e.type, result: 'skipped', at: null });
        continue;
      }
      const hit = events.find((x) => x.type === e.type && x.repo.toLowerCase() === repo.toLowerCase() && (part.id === 'yours' ? x.number === o.yours : x.title === titleOf(n, part.id)));
      const notDue = e.later === true && (o.stalledDue === null || o.now < o.stalledDue);
      rows.push({ part: part.id, type: e.type, result: hit ? 'seen' : notDue ? 'not due' : 'missing', at: hit?.at ?? null });
    }
  }
  return rows;
}
