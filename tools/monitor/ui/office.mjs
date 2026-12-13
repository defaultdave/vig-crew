// @ts-check
// The Office: every run the server holds, grouped by whether it is live, and
// the rules for which run the page shows. Pure.
//
// Summaries from the WebSocket go stale (the server only sends one when an
// event arrives), so statusAt judges each one again at the moment asked.

import { wentQuiet, unitTag } from '../shared/state.mjs';
import { FIXED_NODES, labelOf } from './layout.mjs';
import { fmtCoarse, fmtDuration, STATUS_ICON, QUIET_ICON, statusText } from './format.mjs';

/**
 * @typedef {import('../shared/state.mjs').RunSummary} RunSummary
 * @typedef {import('../shared/state.mjs').RunStatus} RunStatus
 * @typedef {import('../shared/state.mjs').MonitorEvent} MonitorEvent
 * @typedef {{idleMs: number, endMs: number}} Limits
 * @typedef {{status: RunStatus, quiet: boolean}} StatusAt
 * @typedef {{level: 'critical' | 'warn', text: string}} Signal
 * @typedef {{run: RunSummary, status: RunStatus, quiet: boolean, signal: Signal | null}} OfficeRow
 */

/**
 * @param {{idleMinutes?: number, endAfterMinutes?: number} | null | undefined} config
 * @returns {Limits}
 */
export function limits(config) {
  return { idleMs: (config?.idleMinutes ?? 30) * 60_000, endMs: (config?.endAfterMinutes ?? 240) * 60_000 };
}

/**
 * A summary's status at `now`.
 * @param {RunSummary} s
 * @param {number} now
 * @param {Limits} lim
 * @returns {StatusAt}
 */
export function statusAt(s, now, lim) {
  if (s.ended) return { status: 'ended', quiet: false };
  if (wentQuiet(s, now, lim.endMs)) return { status: 'ended', quiet: true };
  const old = !!s.last_ts && now - Date.parse(s.last_ts) > lim.idleMs;
  if ((s.status === 'running' || s.status === 'waiting') && old) return { status: 'idle', quiet: false };
  // Ended with no end time: the server judged it quiet at its own clock; here it is not.
  if (s.status === 'ended') return { status: 'idle', quiet: false };
  return { status: s.status, quiet: false };
}

/** @param {string[]} names @param {string} what */
function list(names, what) {
  const shown = names.slice(0, 3).join(', ');
  return `${shown}${names.length > 3 ? ` +${names.length - 3}` : ''} ${what}`;
}

/**
 * The most alert-worthy thing about a run, from its summary.
 * @param {RunSummary} s
 * @param {RunStatus} status  the run's status now
 * @returns {Signal | null}
 */
export function runSignal(s, status) {
  // Whole-run agents are keyed by name and include every unit's agents: keep only the main pipeline's,
  // so an ended unit's agents are dropped and live unit agents are listed once, under their unit tag.
  const inUnit = new Set(s.units.flatMap((u) => Object.keys(u.agents)));
  /** @type {{name: string, state: string}[]} */
  const all = Object.entries(s.agents).filter(([name]) => !inUnit.has(name)).map(([name, state]) => ({ name, state }));
  for (const u of s.units) {
    if (u.status === 'ended') continue;
    for (const [name, state] of Object.entries(u.agents)) all.push({ name: `${unitTag(u)}: ${name}`, state });
  }
  const names = (/** @type {string} */ st) => all.filter((a) => a.state === st).map((a) => a.name);
  if (names('error').length) return { level: 'critical', text: list(names('error'), 'failed') };
  if (names('rejected').length) return { level: 'warn', text: list(names('rejected'), 'rejected') };
  if (status !== 'ended' && names('blocked').length) return { level: 'warn', text: list(names('blocked'), 'waiting on you') };
  return null;
}

/**
 * @param {RunSummary[]} runs
 * @param {number} now
 * @param {Limits} lim
 * @param {number} [endedLimit]
 * @returns {{live: OfficeRow[], idle: OfficeRow[], ended: OfficeRow[], endedMore: number}}
 */
export function groupRuns(runs, now, lim, endedLimit = 10) {
  /** @type {{live: OfficeRow[], idle: OfficeRow[], ended: OfficeRow[]}} */
  const g = { live: [], idle: [], ended: [] };
  for (const run of runs) {
    const { status, quiet } = statusAt(run, now, lim);
    const row = { run, status, quiet, signal: runSignal(run, status) };
    (status === 'ended' ? g.ended : status === 'idle' ? g.idle : g.live).push(row);
  }
  const newest = (/** @type {OfficeRow} */ a, /** @type {OfficeRow} */ b) => (b.run.last_ts ?? '').localeCompare(a.run.last_ts ?? '');
  for (const k of /** @type {const} */ (['live', 'idle', 'ended'])) g[k].sort(newest);
  return { ...g, ended: g.ended.slice(0, endedLimit), endedMore: Math.max(0, g.ended.length - endedLimit) };
}

/**
 * 0 running or waiting, 1 idle, 2 really ended, 3 ended by going quiet.
 * @param {RunSummary} s
 * @param {number} now
 * @param {Limits} lim
 * @returns {number}
 */
export function rankOf(s, now, lim) {
  const { status, quiet } = statusAt(s, now, lim);
  return status === 'ended' ? (quiet ? 3 : 2) : status === 'idle' ? 1 : 0;
}

/**
 * Lowest rank, then newest activity.
 * @param {RunSummary[]} runs
 * @param {number} now
 * @param {Limits} lim
 * @returns {string | null}
 */
export function pickRun(runs, now, lim) {
  let best = null;
  let bestRank = 99;
  for (const r of runs) {
    const k = rankOf(r, now, lim);
    if (k < bestRank || (k === bestRank && best && (r.last_ts ?? '') > (best.last_ts ?? ''))) {
      best = r;
      bestRank = k;
    }
  }
  return best?.run_id ?? null;
}

/**
 * The run to show on load and on reconnect.
 * @param {RunSummary[]} runs
 * @param {number} now
 * @param {Limits} lim
 * @param {string | null} currentId  the run on screen, if the server still has it
 * @param {boolean} follow
 * @returns {string | null}
 */
export function initialRun(runs, now, lim, currentId, follow) {
  const current = currentId ? runs.find((r) => r.run_id === currentId) : undefined;
  if (current && rankOf(current, now, lim) === 0) return current.run_id;
  const best = pickRun(runs, now, lim);
  const bestRun = runs.find((r) => r.run_id === best);
  if (follow && bestRun && rankOf(bestRun, now, lim) === 0) return best;
  return current?.run_id ?? best;
}

/**
 * Whether a live event for another run should take the view.
 * @param {Map<string, RunSummary>} runs  already updated with the event's run
 * @param {string | null} currentId
 * @param {MonitorEvent} ev
 * @param {number} now
 * @param {Limits} lim
 * @returns {string | null}
 */
export function followTarget(runs, currentId, ev, now, lim) {
  if (ev.run_id === currentId) return null;
  const run = runs.get(ev.run_id);
  if (!run || rankOf(run, now, lim) !== 0) return null;
  if (ev.type === 'run_start') return ev.run_id;
  const current = currentId ? runs.get(currentId) : undefined;
  return !current || rankOf(current, now, lim) >= 1 ? ev.run_id : null;
}

/**
 * @typedef {import('../shared/state.mjs').AgentState} AgentState
 * @typedef {{name: string, label: string, state: AgentState, glyph: string, word: string}} Chip
 * @typedef {{tag: string | null, chips: Chip[]}} ChipGroup
 * @typedef {object} CardModel
 * @property {string} runId
 * @property {string} cls         class list for the button
 * @property {string} statusText  icon and word
 * @property {string} cmd
 * @property {string} what
 * @property {string} meta
 * @property {Signal | null} signal
 * @property {string} age         "last 4m ago", or ''
 * @property {ChipGroup[]} groups  empty for an ended run
 * @property {string} activity    "<agent> <what> <age> ago", or '' for an ended run
 * @property {string} sig         changes when anything the card shows changes
 */

/** State -> [glyph, word]; the word keeps state readable without colour. */
const CHIP_TEXT = /** @type {Record<AgentState, [string, string]>} */ ({
  idle: ['·', 'idle'],
  working: ['▶', 'working'],
  blocked: ['⏸', 'waiting'],
  rejected: ['✗', 'rejected'],
  error: ['!', 'error'],
  done: ['✓', 'done'],
});

const STAGE_ORDER = new Map(/** @type {[string, number][]} */ (FIXED_NODES.map(([name], i) => [name, i])));

/**
 * Chips for the agents that started, in pipeline order (the graph's fixed
 * agents first, then the rest in order of first appearance).
 * @param {Record<string, AgentState>} agents
 * @returns {Chip[]}
 */
export function chipsFor(agents) {
  return Object.entries(agents)
    .filter(([, state]) => state !== 'idle')
    .map(([name, state], i) => ({ name, state, at: STAGE_ORDER.get(name) ?? FIXED_NODES.length + i }))
    .sort((a, b) => a.at - b.at)
    .map(({ name, state }) => ({ name, label: labelOf(name), state, glyph: CHIP_TEXT[state][0], word: CHIP_TEXT[state][1] }));
}

/**
 * Whole-run agents first, then one group per unit under its tag. Whole-run
 * agents include every unit's, so those named by a unit are left out.
 * @param {RunSummary} s
 * @returns {ChipGroup[]}
 */
export function chipGroups(s) {
  const inUnit = new Set(s.units.flatMap((u) => Object.keys(u.agents)));
  const main = chipsFor(Object.fromEntries(Object.entries(s.agents).filter(([name]) => !inUnit.has(name))));
  const groups = s.units.map((u) => ({ tag: unitTag(u), chips: chipsFor(u.agents) })).filter((g) => g.chips.length);
  return main.length ? [{ tag: null, chips: main }, ...groups] : groups;
}

/**
 * "<agent> <what> <age> ago" from the run's last event.
 * @param {RunSummary} s
 * @param {number} now
 * @returns {string} '' when the run has no events
 */
export function activityLine(s, now) {
  const e = s.last_event;
  if (!e) return '';
  const who = e.agent ?? 'run';
  const text = e.text || e.type.replace(/_/g, ' ');
  const ms = Math.max(0, now - Date.parse(e.ts));
  const age = ms < 60_000 ? fmtDuration(ms) : fmtCoarse(ms);
  return `${text.startsWith(who) ? text : `${who} ${text}`} · ${age} ago`;
}

/**
 * Everything one Office card shows, decided here so app.mjs only draws it.
 * Ended cards keep the short form (no chips, no activity). `sig` leaves the
 * per-second activity age out so cards are not rebuilt every tick; the caller
 * patches `activity` into the existing card instead.
 * @param {OfficeRow} r
 * @param {number} now
 * @returns {CardModel}
 */
export function cardModel(r, now) {
  const run = r.run;
  const tags = run.units.slice(0, 3).map((u) => unitTag(u)).join(', ') + (run.units.length > 3 ? ` +${run.units.length - 3}` : '');
  const where = run.ctx?.repo ? `${run.ctx.repo}${run.ctx.pr ? `#${run.ctx.pr}` : ''}` : '';
  const ms = now - Date.parse(run.last_ts ?? '');
  const live = r.status !== 'ended';
  const groups = live ? chipGroups(run) : [];
  const activity = live ? activityLine(run, now) : '';
  const model = {
    runId: run.run_id,
    cls: `office-row ${r.status}${r.quiet ? ' quiet' : ''}`,
    statusText: `${r.quiet ? QUIET_ICON : STATUS_ICON[r.status]} ${statusText(r.status, r.quiet, ms)}`,
    cmd: run.command,
    what: run.units.length ? [where, tags].filter(Boolean).join(' · ') : run.title,
    meta: `${run.gates.pass} pass · ${run.gates.reject} reject · ${run.units.length} units`,
    signal: r.signal,
    age: run.last_ts ? `last ${fmtCoarse(ms)} ago` : '',
    groups,
    activity,
  };
  const chips = groups.map((g) => `${g.tag ?? ''}[${g.chips.map((c) => `${c.name}=${c.state}`).join(',')}]`).join(';');
  return { ...model, sig: [model.runId, model.cls, model.statusText, model.what, model.meta, model.signal?.text, model.age, chips, activity.replace(/ · [^·]* ago$/, '')].join(':') };
}
