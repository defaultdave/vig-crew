/**
 * Renders `desk.md` from the state folder's contents (RFC 5.5). Pure: the clock and every file come in as values.
 *
 * Three headings, always present: done, to do, decisions. Under them a detail block that is
 * always there, even when empty, so a stale desk cannot pass for a quiet one: what did not run,
 * fallbacks, cost, and when the last good poll was. Every PR line links to the PR.
 *
 * Done lists what finished since the evening before the current day began (`dayHours` in
 * settings), so the first desk of the day still shows what happened overnight. To do is read
 * from the snapshots, so it shows what stands now, not what once fired: comments stay there
 * until the owner comments or reviews after them. Lines in the detail block link to the log.
 */
import type { Settings } from '../settings.ts';
import { waiting } from '../poll/events.ts';
import { requestsFor } from '../poll/observe.ts';
import type { NotifyState } from '../poll/state.ts';
import type { PollEvent, PollState, PrSnapshot, RunRecord } from '../poll/types.ts';
import { LABEL, plain, subject } from './alerts.ts';

/** Everything the desk is drawn from. */
export type DeskInput = {
  now: Date;
  settings: Settings;
  /** Stored snapshots of the watched repos. */
  snapshots: PrSnapshot[];
  events: PollEvent[];
  runs: RunRecord[];
  poll: PollState;
  notify: NotifyState;
};

/** Kinds that say a piece of work finished or moved forward. */
const DONE_KINDS = new Set(['merged', 'closed', 'approved', 'ci_passed']);

const pad = (n: number): string => String(n).padStart(2, '0');

/** A time as the owner reads it: local, to the minute. */
export function local(at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Where the done list starts: the end of the working day before the current one began.
 * @param now the time the desk is drawn
 * @param day the day's start and end hours, local
 * @returns the evening before the latest day start at or before `now`
 */
export function doneSince(now: Date, day: { start: number; end: number }): Date {
  const start = new Date(now);
  start.setHours(Math.floor(day.start), 0, 0, 0);
  if (start.getTime() > now.getTime()) start.setDate(start.getDate() - 1);
  const evening = new Date(start);
  evening.setDate(evening.getDate() - 1);
  evening.setHours(Math.floor(day.end), 0, 0, 0);
  return evening;
}

/** Text from GitHub as Markdown that renders as itself: no link, emphasis, heading or HTML can be formed from it. */
export function escapeMd(text: string): string {
  return plain(text).replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&');
}

/** Only a plain https address becomes a link; anything else is left out. */
const safeUrl = (url: string | null): string | null => (url !== null && /^https:\/\/[^\s()<>"'`]+$/.test(url) ? url : null);

const link = (text: string, url: string | null): string => {
  const safe = safeUrl(url);
  return safe ? `[${escapeMd(text)}](${safe})` : escapeMd(text);
};

const prLink = (pr: PrSnapshot): string => link(`${pr.repo}#${pr.number} ${pr.title}`, pr.url);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Comments by others newer than the owner's latest comment or review on the PR: what the owner has not answered.
 * Verdict reviews are left out; changes requested has its own line.
 */
function unanswered(pr: PrSnapshot, me: Settings['who']): PrSnapshot['comments'] {
  const said = [...pr.comments, ...pr.reviews.filter((r) => r.state === 'COMMENTED')];
  const mine = [...pr.comments, ...pr.reviews].filter((x) => same(x.author, me.login)).map((x) => x.at);
  const answered = mine.reduce((a, b) => (b > a ? b : a), '');
  return said.filter((x) => !same(x.author, me.login) && x.at > answered).sort((a, b) => a.at.localeCompare(b.at));
}

const commentLine = (pr: PrSnapshot, said: PrSnapshot['comments']): string => {
  const by = [...new Set(said.map((c) => c.author))].map(escapeMd).join(', ');
  const bots = said.every((c) => c.bot) ? ', bots only' : '';
  return `${LABEL.review_comment}: ${link(`${pr.repo}#${pr.number} ${pr.title}`, said.at(-1)?.url ?? pr.url)} (${by}${bots})`;
};

/** What stands on one open PR, as to-do lines. */
function todoOf(pr: PrSnapshot, me: Settings['who']): string[] {
  if (pr.role === 'requested') return requestsFor(pr, me).length > 0 ? [`${LABEL.review_requested}: ${prLink(pr)}`] : [];
  // An agent's PR that asks for the owner's review is the owner's, and the request is still what to act on.
  const lines: string[] = pr.role === 'mine' && !same(pr.author, me.login) && requestsFor(pr, me).length > 0 ? [`${LABEL.review_requested}: ${prLink(pr)}`] : [];
  if (pr.ci.state === 'failure') lines.push(`${LABEL.ci_failed}: ${prLink(pr)}`);
  if (pr.decision === 'changes_requested') lines.push(`${LABEL.changes_requested}: ${prLink(pr)}`);
  if (pr.mergeable === 'conflicting') lines.push(`${LABEL.conflict}: ${prLink(pr)}`);
  // A stall stands while nothing has happened since it fired.
  if (pr.stalledAt !== null && pr.stalledAt === pr.updatedAt && waiting(pr)) lines.push(`${LABEL.stalled} since ${local(pr.stalledAt)}: ${prLink(pr)}`);
  const said = unanswered(pr, me);
  if (said.length > 0) lines.push(commentLine(pr, said));
  return lines;
}

const eventLine = (e: PollEvent): string => `${LABEL[e.type]}: ${link(subject(e), e.url)} (${local(e.at)})`;

const section = (title: string, lines: string[], empty: string): string => `## ${title}\n\n${(lines.length > 0 ? lines : [empty]).map((l) => `- ${l}`).join('\n')}\n`;

/** The `did not run` lines: open outages from the poll, and a notification that failed. */
function notRun(input: DeskInput): string[] {
  const lines = Object.entries(input.poll.outages)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([scope, o]) => `${scope === '*' ? 'poll' : escapeMd(scope)}: ${o.reason}, since ${local(o.since)} ([log](events.jsonl))`);
  for (const [name, channel] of [['Mac notification', input.notify.mac], ['Chat', input.notify.chat]] as const) {
    const f = channel.failure;
    const unsent = channel.unsent.length;
    if (f) lines.push(`${name}: ${escapeMd(f.message)}, since ${local(f.since)}${unsent > 0 ? `; ${unsent} not sent yet, tried again next run` : ''}`);
  }
  const check = input.notify.awayCheck;
  if (check) lines.push(`Away check: ${escapeMd(check.message)}, since ${local(check.since)}; chat was sent anyway`);
  return lines;
}

/**
 * Draws the desk.
 * @returns the whole of `desk.md`
 */
export function renderDesk(input: DeskInput): string {
  const since = doneSince(input.now, input.settings.watch.dayHours);
  const recent = input.events.filter((e) => Date.parse(e.at) >= since.getTime()).sort((a, b) => b.at.localeCompare(a.at));
  const watched = new Set(input.settings.watch.repos);
  const open = input.snapshots
    .filter((s) => s.state === 'open' && watched.has(s.repo))
    .sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);

  const done = recent.filter((e) => DONE_KINDS.has(e.type)).map(eventLine);
  const todo = open.flatMap((pr) => todoOf(pr, input.settings.who));

  const polls = input.runs.filter((r) => r.lane === 'poll');
  const lastGood = polls.filter((r) => r.result === 'ok').at(-1);
  const last = polls.at(-1);
  const notRunLines = notRun(input);
  // What the schedule recorded since done began: missed windows, a held or broken lock, a step past its limit.
  const schedule = input.runs.filter((r) => r.lane === 'schedule' && Date.parse(r.at) >= since.getTime());
  const scheduleLines = schedule.map((r) => `${local(r.at)}: ${r.reason === 'missed_window' && r.since ? `missed window, no poll from ${local(r.since)}` : escapeMd(r.message ?? r.reason ?? 'unknown')}`);

  return [
    `# Desk\n\nDrawn ${local(input.now)}. Done counts from ${local(since)}.\n`,
    section('Done', done, `Nothing since ${local(since)}.`),
    section('To do', todo, 'Nothing waiting.'),
    section('Decisions', [], 'None.'),
    '## Detail\n',
    `- Did not run:${notRunLines.length > 0 ? '' : ' nothing'}${notRunLines.map((l) => `\n  - ${l}`).join('')}`,
    `- Schedule:${scheduleLines.length > 0 ? '' : ' nothing missed'}${scheduleLines.map((l) => `\n  - ${l}`).join('')}`,
    '- Fallbacks: none',
    '- Cost: no model calls',
    `- Last good poll: ${lastGood ? local(lastGood.at) : 'never'}`,
    `- Last poll: ${last ? `${local(last.at)}, ${last.result === 'ok' ? 'ok' : `could not run (${last.reason ?? 'unknown'})`} ([log](runs.jsonl))` : 'never'}`,
    '',
  ].join('\n');
}
