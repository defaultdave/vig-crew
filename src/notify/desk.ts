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
import type { EventType, PollEvent, PollState, PrSnapshot, RunRecord } from '../poll/types.ts';
import { LABEL, plain } from './alerts.ts';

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

/** One line of the desk: a PR or event, with the facts a screen needs to draw it. */
export type DeskItem = {
  /** The event or to-do kind, e.g. `ci_failed`, `merged`. */
  kind: EventType;
  /** The owner-facing name of the kind. */
  label: string;
  repo: string;
  number: number | null;
  /** The PR title with control characters removed; plain text, never markup. */
  title: string;
  url: string | null;
  /** When it happened, for done items; `null` for to-do items. */
  at: string | null;
  /**
   * For to-do items, when it began to wait on the owner, so a screen can order by age: the first unanswered comment,
   * the changes-requested review, the stall; else the PR's last update, the closest the snapshot holds. `null` for done items.
   */
  waitingSince: string | null;
  /** For a stall: when it started waiting. */
  since?: string;
  /** For new comments: who wrote them, and whether every one is a bot. */
  by?: string[];
  botsOnly?: boolean;
};

/** One thing that did not run, from the poll or from a notification channel. */
export type DeskNotRun = {
  kind: 'outage' | 'channel' | 'away';
  /** `poll`, a repo, `Mac notification`, `Chat` or `Away check`. */
  what: string;
  message: string;
  since: string;
  /** Messages a channel could not send yet. */
  unsent?: number;
};

/** The facts under the detail heading. */
export type DeskDetail = {
  didNotRun: DeskNotRun[];
  schedule: { at: string; message: string }[];
  fallbacks: string[];
  cost: string;
  lastGoodPoll: string | null;
  lastPoll: { at: string; ok: boolean; reason: string | null } | null;
};

/** What the desk says, as data. `desk.md` and `desk.json` are both drawn from it, so they cannot drift. */
export type DeskModel = {
  /** When the desk was drawn (ISO). */
  drawnAt: string;
  /** Where the done list starts (ISO). */
  doneSince: string;
  done: DeskItem[];
  todo: DeskItem[];
  decisions: DeskItem[];
  detail: DeskDetail;
};

const itemOf = (pr: PrSnapshot, kind: EventType, more: Partial<DeskItem> = {}): DeskItem => ({ kind, label: LABEL[kind], repo: pr.repo, number: pr.number, title: plain(pr.title), url: pr.url, at: null, waitingSince: pr.updatedAt, ...more });

/** What stands on one open PR, as to-do items. */
function todoOf(pr: PrSnapshot, me: Settings['who']): DeskItem[] {
  if (pr.role === 'requested') return requestsFor(pr, me).length > 0 ? [itemOf(pr, 'review_requested')] : [];
  // An agent's PR that asks for the owner's review is the owner's, and the request is still what to act on.
  const items: DeskItem[] = pr.role === 'mine' && !same(pr.author, me.login) && requestsFor(pr, me).length > 0 ? [itemOf(pr, 'review_requested')] : [];
  if (pr.ci.state === 'failure') items.push(itemOf(pr, 'ci_failed'));
  if (pr.decision === 'changes_requested') items.push(itemOf(pr, 'changes_requested', { waitingSince: pr.reviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.at).sort().at(-1) ?? pr.updatedAt }));
  if (pr.mergeable === 'conflicting') items.push(itemOf(pr, 'conflict'));
  // A stall stands while nothing has happened since it fired.
  if (pr.stalledAt !== null && pr.stalledAt === pr.updatedAt && waiting(pr)) items.push(itemOf(pr, 'stalled', { since: pr.stalledAt, waitingSince: pr.stalledAt }));
  const said = unanswered(pr, me);
  if (said.length > 0) items.push(itemOf(pr, 'review_comment', { waitingSince: said[0]?.at ?? pr.updatedAt, url: said.at(-1)?.url ?? pr.url, by: [...new Set(said.map((c) => c.author))], botsOnly: said.every((c) => c.bot) }));
  return items;
}

const doneItem = (e: PollEvent): DeskItem => ({ kind: e.type, label: LABEL[e.type], repo: e.repo, number: e.number, title: plain(e.title ?? ''), url: e.url, at: e.at, waitingSince: null });

/** The PR (`repo#number title`) an item is about, as one run of plain text. */
export const itemText = (i: DeskItem): string => `${i.repo}#${i.number ?? '?'} ${i.title}`.trim();

/** The `did not run` entries: open outages from the poll, and a notification that failed. */
function notRun(input: DeskInput): DeskNotRun[] {
  const items: DeskNotRun[] = Object.entries(input.poll.outages)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([scope, o]) => ({ kind: 'outage', what: scope === '*' ? 'poll' : scope, message: o.reason, since: o.since }));
  for (const [what, channel] of [['Mac notification', input.notify.mac], ['Chat', input.notify.chat]] as const) {
    const f = channel.failure;
    if (f) items.push({ kind: 'channel', what, message: f.message, since: f.since, unsent: channel.unsent.length });
  }
  const check = input.notify.awayCheck;
  if (check) items.push({ kind: 'away', what: 'Away check', message: check.message, since: check.since });
  return items;
}

/**
 * Builds what the desk says. Pure: `renderDesk` and `desk.json` both come from this.
 * @returns the desk as data
 */
export function buildDesk(input: DeskInput): DeskModel {
  const since = doneSince(input.now, input.settings.watch.dayHours);
  const recent = input.events.filter((e) => Date.parse(e.at) >= since.getTime()).sort((a, b) => b.at.localeCompare(a.at));
  const watched = new Set(input.settings.watch.repos);
  const open = input.snapshots
    .filter((s) => s.state === 'open' && watched.has(s.repo))
    .sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);

  const polls = input.runs.filter((r) => r.lane === 'poll');
  const lastGood = polls.filter((r) => r.result === 'ok').at(-1);
  const last = polls.at(-1);
  // What the schedule recorded since done began: missed windows, a held or broken lock, a step past its limit.
  const schedule = input.runs.filter((r) => r.lane === 'schedule' && Date.parse(r.at) >= since.getTime());

  return {
    drawnAt: input.now.toISOString(),
    doneSince: since.toISOString(),
    done: recent.filter((e) => DONE_KINDS.has(e.type)).map(doneItem),
    todo: open.flatMap((pr) => todoOf(pr, input.settings.who)),
    decisions: [],
    detail: {
      didNotRun: notRun(input),
      schedule: schedule.map((r) => ({ at: r.at, message: r.reason === 'missed_window' && r.since ? `missed window, no poll from ${local(r.since)}` : (r.message ?? r.reason ?? 'unknown') })),
      fallbacks: [],
      cost: 'no model calls',
      lastGoodPoll: lastGood?.at ?? null,
      lastPoll: last ? { at: last.at, ok: last.result === 'ok', reason: last.result === 'ok' ? null : (last.reason ?? 'unknown') } : null,
    },
  };
}

const itemLine = (i: DeskItem): string => {
  const head = i.since ? `${i.label} since ${local(i.since)}` : i.label;
  const tail = i.by ? ` (${i.by.map(escapeMd).join(', ')}${i.botsOnly ? ', bots only' : ''})` : i.at ? ` (${local(i.at)})` : '';
  return `${head}: ${link(itemText(i), i.url)}${tail}`;
};

const section = (title: string, lines: string[], empty: string): string => `## ${title}\n\n${(lines.length > 0 ? lines : [empty]).map((l) => `- ${l}`).join('\n')}\n`;

const notRunLine = (n: DeskNotRun): string => {
  if (n.kind === 'outage') return `${n.what === 'poll' ? 'poll' : escapeMd(n.what)}: ${n.message}, since ${local(n.since)} ([log](events.jsonl))`;
  if (n.kind === 'away') return `${n.what}: ${escapeMd(n.message)}, since ${local(n.since)}; chat was sent anyway`;
  const unsent = n.unsent ?? 0;
  return `${n.what}: ${escapeMd(n.message)}, since ${local(n.since)}${unsent > 0 ? `; ${unsent} not sent yet, tried again next run` : ''}`;
};

/**
 * Draws a desk model as Markdown.
 * @returns the whole of `desk.md`
 */
export function renderDeskModel(m: DeskModel): string {
  const d = m.detail;
  const notRunLines = d.didNotRun.map(notRunLine);
  const scheduleLines = d.schedule.map((s) => `${local(s.at)}: ${escapeMd(s.message)}`);
  const last = d.lastPoll;
  return [
    `# Desk\n\nDrawn ${local(m.drawnAt)}. Done counts from ${local(m.doneSince)}.\n`,
    section('Done', m.done.map(itemLine), `Nothing since ${local(m.doneSince)}.`),
    section('To do', m.todo.map(itemLine), 'Nothing waiting.'),
    section('Decisions', m.decisions.map(itemLine), 'None.'),
    '## Detail\n',
    `- Did not run:${notRunLines.length > 0 ? '' : ' nothing'}${notRunLines.map((l) => `\n  - ${l}`).join('')}`,
    `- Schedule:${scheduleLines.length > 0 ? '' : ' nothing missed'}${scheduleLines.map((l) => `\n  - ${l}`).join('')}`,
    `- Fallbacks: ${d.fallbacks.length > 0 ? d.fallbacks.join(', ') : 'none'}`,
    `- Cost: ${d.cost}`,
    `- Last good poll: ${d.lastGoodPoll ? local(d.lastGoodPoll) : 'never'}`,
    `- Last poll: ${last ? `${local(last.at)}, ${last.ok ? 'ok' : `could not run (${last.reason ?? 'unknown'})`} ([log](runs.jsonl))` : 'never'}`,
    '',
  ].join('\n');
}

/**
 * Draws the desk.
 * @returns the whole of `desk.md`
 */
export function renderDesk(input: DeskInput): string {
  return renderDeskModel(buildDesk(input));
}
