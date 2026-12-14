/**
 * The setup questions (`npm run setup`). Pure: each question reads its current answer from the
 * draft and writes a checked answer back, so a unit test reaches every rule.
 *
 * The draft is the settings file as JSON. Keys no question asks about are kept as they are.
 */
import { MIN_TICK_SECONDS, parseSettings } from '../settings.ts';
import type { Settings } from '../settings.ts';

/** The settings file being built, as JSON. */
export type Draft = Record<string, unknown>;

/** One question: what it asks, the answer it starts from, and how an answer is checked and stored. */
export type Question = {
  /** Where the answer is stored; Enter keeps a value already there exactly as it is. */
  path: string[];
  prompt: string;
  /** One line on what the answer changes. */
  help: string;
  /** The answer kept when the owner presses Enter, written as they would type it. */
  current: (draft: Draft) => string;
  /**
   * Stores an answer.
   * @throws with a message for the owner when the answer cannot be used
   */
  apply: (draft: Draft, answer: string) => Draft;
  /**
   * Checks an answer kept with Enter against the rest of the draft, which may have changed since it was given.
   * @throws with a message for the owner when the kept answer no longer fits
   */
  check?: (draft: Draft) => void;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The value at `path`, or `undefined`. */
export function getIn(draft: Draft, path: string[]): unknown {
  let at: unknown = draft;
  for (const key of path) at = isRecord(at) ? at[key] : undefined;
  return at;
}

/** A copy of `draft` with `value` at `path`; the draft itself is not changed. */
export function setIn(draft: Draft, path: string[], value: unknown): Draft {
  const [key, ...rest] = path;
  if (key === undefined) return draft;
  const child = isRecord(draft[key]) ? (draft[key] as Draft) : {};
  return { ...draft, [key]: rest.length === 0 ? value : setIn(child, rest, value) };
}

const NONE = /^(none|-)$/i;
const LOGIN = /^[A-Za-z0-9][\w-]{0,99}$/;
const PAIR = /^[\w.-]+\/[\w.-]+$/;
const ITEM = /^[\w.-]+$/;
const AGENT = /^(app\/)?[\w.-]+(\[bot\])?$/;

/** Splits a list typed with commas or spaces. `none` or `-` is the empty list. */
export function parseList(text: string): string[] {
  return NONE.test(text.trim()) ? [] : text.split(/[\s,]+/).filter((x) => x !== '');
}

/**
 * A number of at least `min`; whole only when `whole` is set.
 * @throws when the text is not one
 */
export function parseCount(text: string, min: number, whole = false): number {
  const t = text.trim();
  const n = Number(t);
  if (!(whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(t) || n < min) throw new Error(`${whole ? 'a whole number' : 'a number'}, at least ${min}`);
  return n;
}

/**
 * Day hours typed as `start-end`, such as `8-19`.
 * @throws when they are not hours with start before end
 */
export function parseHours(text: string): { start: number; end: number } {
  const m = /^(\d{1,2}(?:\.\d+)?)\s*-\s*(\d{1,2}(?:\.\d+)?)$/.exec(text.trim());
  const start = Number(m?.[1]);
  const end = Number(m?.[2]);
  if (!m || start >= end || end > 24) throw new Error('two hours as start-end, such as 8-19, with start before end and end at most 24');
  return { start, end };
}

/**
 * A yes or no; Enter takes `fallback`.
 * @throws when the answer is neither
 */
export function parseYes(text: string, fallback: boolean): boolean {
  const t = text.trim().toLowerCase();
  if (t === '') return fallback;
  if (t === 'y' || t === 'yes') return true;
  if (t === 'n' || t === 'no') return false;
  throw new Error('y or n');
}

const list = (v: unknown): string => (Array.isArray(v) && v.length > 0 ? v.join(', ') : 'none');
const text = (v: unknown, fallback: string): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : fallback);
const pairs = (answer: string, what: string): string[] => {
  const items = parseList(answer);
  const bad = items.filter((x) => !PAIR.test(x));
  if (bad.length > 0) throw new Error(`${bad.join(', ')}: each must be ${what}`);
  return items;
};

/**
 * One agent entry typed as `login@owner/repo+owner/repo`.
 * @throws when the login or a repo is not shaped as settings need
 */
export function agentRule(entry: string): { login: string; repos: string[] } {
  const [login = '', joined = '', ...extra] = entry.split('@');
  const repos = joined.split('+');
  if (!AGENT.test(login) || extra.length > 0 || repos.some((r) => !PAIR.test(r))) throw new Error(`${entry}: each must be login@owner/repo, joining repos with +`);
  return { login, repos };
}

/** Asks for a whole number at `path`, at least `min`. */
const count = (path: string[], prompt: string, help: string, fallback: number, min: number, whole = false): Question => ({
  path,
  prompt,
  help,
  current: (d) => text(getIn(d, path), String(fallback)),
  apply: (d, a) => setIn(d, path, parseCount(a, min, whole)),
});

const agentRepos = (rules: unknown): string[] => (Array.isArray(rules) ? rules.filter(isRecord).flatMap((a) => (Array.isArray(a.repos) ? a.repos.filter((r): r is string => typeof r === 'string') : [])) : []);

/** @throws when a repo is not owned by the draft's login */
function ownedBy(d: Draft, repos: string[]): void {
  const login = text(getIn(d, ['who', 'login']), '').toLowerCase();
  const foreign = repos.filter((r) => r.split('/')[0]?.toLowerCase() !== login);
  if (foreign.length > 0) throw new Error(`${foreign.join(', ')}: not owned by ${login || 'your login'}`);
}

/** Every question, in the order asked. */
export const QUESTIONS: Question[] = [
  {
    path: ['who', 'login'],
    prompt: 'Your GitHub login',
    help: 'PRs by this login are yours; gh must be signed in as it.',
    current: (d) => text(getIn(d, ['who', 'login']), ''),
    apply: (d, a) => {
      if (!LOGIN.test(a.trim())) throw new Error('a GitHub login: letters, digits, dashes and underscores');
      return setIn(d, ['who', 'login'], a.trim());
    },
  },
  {
    path: ['who', 'teams'],
    prompt: 'Teams whose review requests count as yours',
    help: 'As org/team, separated by commas; none for no teams.',
    current: (d) => list(getIn(d, ['who', 'teams'])),
    apply: (d, a) => setIn(d, ['who', 'teams'], pairs(a, 'org/team')),
  },
  {
    path: ['who', 'agents'],
    prompt: 'Coding agents whose PRs count as yours, with the repos',
    help: 'As login@owner/repo, joining several repos with +, such as my-agents@me/app+me/lib; entries separated by commas. The repos must be yours. none for no agents.',
    current: (d) => {
      const rules = getIn(d, ['who', 'agents']);
      const shown = Array.isArray(rules) ? rules.filter(isRecord).map((a) => `${text(a.login, '')}@${Array.isArray(a.repos) ? a.repos.join('+') : ''}`) : [];
      return shown.length > 0 ? shown.join(', ') : 'none';
    },
    apply: (d, a) => {
      const rules = parseList(a).map(agentRule);
      ownedBy(d, rules.flatMap((r) => r.repos));
      return setIn(d, ['who', 'agents'], rules);
    },
    // The login is asked first and may have changed since the agents were written.
    check: (d) => ownedBy(d, agentRepos(getIn(d, ['who', 'agents']))),
  },
  {
    path: ['watch', 'repos'],
    prompt: 'Repos to watch',
    help: 'As owner/repo, separated by commas.',
    current: (d) => (Array.isArray(getIn(d, ['watch', 'repos'])) ? list(getIn(d, ['watch', 'repos'])) : ''),
    apply: (d, a) => {
      const repos = pairs(a, 'owner/repo');
      if (repos.length === 0) throw new Error('at least one owner/repo');
      return setIn(d, ['watch', 'repos'], repos);
    },
  },
  {
    path: ['state', 'dir'],
    prompt: 'State folder',
    help: 'Where the desk, logs and snapshots are kept: a folder outside this repo.',
    current: (d) => text(getIn(d, ['state', 'dir']), '~/vig-crew-state'),
    apply: (d, a) => {
      if (a.trim() === '') throw new Error('a folder');
      return setIn(d, ['state', 'dir'], a.trim());
    },
  },
  count(['watch', 'pollMinutes', 'day'], 'Minutes between polls in day hours', 'How fresh the desk is while you work.', 5, 1),
  count(['watch', 'pollMinutes', 'night'], 'Minutes between polls outside day hours', 'Slower at night spends fewer GitHub calls.', 30, 1),
  {
    path: ['watch', 'dayHours'],
    prompt: 'Day hours',
    help: 'Local hours as start-end, such as 8-19.',
    current: (d) => {
      const h = getIn(d, ['watch', 'dayHours']);
      return isRecord(h) ? `${text(h.start, '8')}-${text(h.end, '19')}` : '8-19';
    },
    apply: (d, a) => setIn(d, ['watch', 'dayHours'], parseHours(a)),
  },
  count(['watch', 'stalledHours'], 'Quiet hours before your PR counts as stalled', 'A PR of yours waiting on review this long shows as stalled.', 24, 1),
  count(['alerts', 'idleMinutes'], 'Idle minutes before you count as away', 'While away, alerts also go to chat, if chat is set up.', 15, 1),
  {
    path: ['alerts', 'chat'],
    prompt: 'Keychain item holding a Slack webhook for chat',
    help: 'none for no chat. docs/second-machine.md, step 9, says how to add the item.',
    current: (d) => {
      const chat = getIn(d, ['alerts', 'chat']);
      return isRecord(chat) && typeof chat.keychainItem === 'string' ? chat.keychainItem : 'none';
    },
    apply: (d, a) => {
      if (NONE.test(a.trim())) return setIn(d, ['alerts', 'chat'], null);
      if (!ITEM.test(a.trim())) throw new Error('a keychain item name (letters, digits, dot, dash, underscore), or none');
      return setIn(d, ['alerts', 'chat'], { adapter: 'slack-webhook', keychainItem: a.trim() });
    },
  },
  {
    ...count(['schedule', 'tickSeconds'], 'Seconds between scheduled ticks', 'Used only if the schedule is installed; no longer than the shortest poll interval. A tick polls only when due, and redraws the desk.', 60, MIN_TICK_SECONDS, true),
    apply: (d, a) => {
      const seconds = parseCount(a, MIN_TICK_SECONDS, true);
      const shortest = Math.min(...['day', 'night'].map((k) => getIn(d, ['watch', 'pollMinutes', k])).filter((m): m is number => typeof m === 'number'));
      if (seconds > shortest * 60) throw new Error(`no longer than the shortest poll interval, ${shortest * 60} seconds`);
      return setIn(d, ['schedule', 'tickSeconds'], seconds);
    },
  },
];

/**
 * The draft to start from: the settings file if there is one, else nothing but a login suggestion.
 * @param existing the parsed settings file, or `null`
 * @param login the login `gh` is signed in as, if known
 */
export function startingDraft(existing: unknown, login: string | null): Draft {
  const draft: Draft = isRecord(existing) ? existing : {};
  return login !== null && typeof getIn(draft, ['who', 'login']) !== 'string' ? setIn(draft, ['who', 'login'], login) : draft;
}

/**
 * Checks the finished draft as settings.
 * @throws with every problem when it is not valid
 */
export const finish = (draft: Draft): Settings => parseSettings(draft);
