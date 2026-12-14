// @ts-check
// The alert strip's rules. Pure: given a run's state and events up to a
// moment, and the thresholds, it lists what needs a look at that moment.
//
//   stuck     an agent working with no event of its own for stuckMinutes,
//             or blocked (waiting on you) for stuckMinutes
//   rejects   an agent rejected rejectRepeat or more times in this run
//   cache     an agent instance's cache hit rate is below cacheHitFloor: a
//             subagent's one whole-run total, or the orchestrator's latest turn
//             once it has an earlier one (its first turn never alerts)
//   error     an agent's turn failed
//
// computeRunAlerts applies them per unit (see foldUnits), so two seniors in
// two units are judged apart and each alert names its unit.

import { fmtDuration, fmtPct } from './format.mjs';
import { MAIN, foldUnits, settleUnits, unitKey, unitTag } from '../shared/state.mjs';

/**
 * @typedef {{ stuckMinutes: number, rejectRepeat: number, cacheHitFloor: number }} Thresholds
 * @typedef {{ id: string, level: 'warn' | 'critical', kind: 'stuck' | 'rejects' | 'cache' | 'error', agent: string, text: string, event_id: string | null, unit?: string | null }} Alert
 * @typedef {{ hubs?: string[], othersBusy?: boolean }} HubOptions
 *   hubs: agents whose silence is normal while others work (default the
 *   orchestrator); othersBusy: work is going on outside these events
 * @typedef {import('../shared/state.mjs').RunState} RunState
 * @typedef {import('../shared/state.mjs').MonitorEvent} MonitorEvent
 */

// A cache rate over a small spend is noise (a first call has nothing cached).
export const CACHE_MIN_TOKENS = 20_000;

/** @param {Alert} x @param {Alert} y */
const criticalFirst = (x, y) => (x.level === y.level ? 0 : x.level === 'critical' ? -1 : 1);

/**
 * @param {RunState} run state at the moment shown
 * @param {MonitorEvent[]} events events up to that moment
 * @param {Thresholds} th
 * @param {number} now the moment, ms since epoch
 * @param {HubOptions} [opts]
 * @returns {Alert[]} critical first
 */
export function computeAlerts(run, events, th, now, { hubs = ['orchestrator'], othersBusy = false } = {}) {
  /** @type {Alert[]} */
  const out = [];
  const stuckMs = th.stuckMinutes * 60_000;
  const agents = Object.values(run.agents);
  const othersWorking = (/** @type {string} */ name) => agents.some((a) => a.name !== name && a.state === 'working');

  for (const a of agents) {
    if (a.state === 'error') {
      out.push({ id: `error:${a.name}`, level: 'critical', kind: 'error', agent: a.name, text: `${a.name} failed`, event_id: a.last_event_id });
    }
    if (a.rejects >= th.rejectRepeat) {
      out.push({ id: `rejects:${a.name}`, level: 'critical', kind: 'rejects', agent: a.name, text: `${a.name} rejected ${a.rejects}× this run`, event_id: a.last_event_id });
    }
    if (run.ended) continue;
    if (a.state === 'blocked' && a.since && now - Date.parse(a.since) > stuckMs) {
      out.push({ id: `stuck:${a.name}`, level: 'warn', kind: 'stuck', agent: a.name, text: `${a.name} waiting ${fmtDuration(now - Date.parse(a.since))}`, event_id: a.last_event_id });
    }
    // A hub goes quiet while its agents work; that is not stuck.
    const quietIsNormal = hubs.includes(a.name) && (othersBusy || othersWorking(a.name));
    if (a.state === 'working' && !quietIsNormal && a.last_ts && now - Date.parse(a.last_ts) > stuckMs) {
      out.push({ id: `stuck:${a.name}`, level: 'warn', kind: 'stuck', agent: a.name, text: `${a.name} no activity for ${fmtDuration(now - Date.parse(a.last_ts))}`, event_id: a.last_event_id });
    }
  }

  // One series per agent instance: a type name such as workflow-subagent is
  // shared by every agent a workflow spawns, and a new one always writes its
  // prompt prefix to cache, so its first call must not be read against another
  // agent's earlier call. The orchestrator has no agent_id and keys by name.
  /** @type {Map<string, { agent: string, id: string | null, list: MonitorEvent[] }>} */
  const cache = new Map();
  for (const ev of events) {
    if (ev.type !== 'cache_stats' || !ev.agent || typeof ev.metrics?.cache_hit !== 'number') continue;
    const m = ev.metrics;
    if ((m.tokens_in ?? 0) + (m.cache_read ?? 0) + (m.cache_write ?? 0) < CACHE_MIN_TOKENS) continue;
    const key = ev.agent_id ?? ev.agent;
    const series = cache.get(key) ?? { agent: ev.agent, id: ev.agent_id ?? null, list: [] };
    series.list.push(ev);
    cache.set(key, series);
  }
  for (const [key, { agent, id, list }] of cache) {
    // A turn-by-turn series (the orchestrator, no id) needs a call before the
    // latest to drop from: its first call is mostly cache writes. A subagent
    // writes one cache_stats at its end, a whole-run total and not a first
    // call, so that one sample is judged against the floor with no "was".
    if (list.length < 2 && !id) continue;
    const last = list[list.length - 1];
    const hit = /** @type {number} */ (last.metrics?.cache_hit);
    // Judge the rates as displayed, so the text never reads "60%, floor 60%".
    if (Math.round(hit * 100) >= Math.round(th.cacheHitFloor * 100)) continue;
    const prev = list[list.length - 2]?.metrics?.cache_hit;
    const trend = typeof prev === 'number' ? ` (was ${fmtPct(prev)})` : '';
    const shared = [...cache.values()].some((o) => o.agent === agent && o.id !== id);
    const unit = id ? run.units?.[id] : null;
    const label = id && shared ? `${agent} (${unit?.label || unit?.ticket || id.slice(0, 8)})` : agent;
    out.push({ id: `cache:${key}`, level: 'warn', kind: 'cache', agent, text: `${label} cache hit ${fmtPct(hit)}${trend}, floor ${fmtPct(th.cacheHitFloor)}`, event_id: last.event_id });
  }

  return out.sort(criticalFirst);
}

/**
 * Alerts for a whole run, judged unit by unit. Alerts inside a unit carry its
 * id and start with its ticket or label. A unit's own agent is a hub inside
 * it, and the run's orchestrator is not stuck while any unit works.
 * @param {RunState} run raw state at the moment shown
 * @param {MonitorEvent[]} events events up to that moment
 * @param {Thresholds} th
 * @param {number} now
 * @param {{ endMs?: number, states?: Record<string, RunState> | null }} [opts]
 *   endMs: a run silent this long counts as ended, so stuck and waiting stop;
 *   states: raw per-unit states for these events, when the caller has them
 * @returns {Alert[]} critical first
 */
export function computeRunAlerts(run, events, th, now, { endMs = Infinity, states: given = null } = {}) {
  const states = settleUnits(run, given ?? foldUnits(run, events), now, endMs);
  /** @type {Record<string, MonitorEvent[]>} */
  const groups = Object.fromEntries(Object.keys(states).map((k) => [k, []]));
  for (const ev of events) {
    const keys = ev.type === 'run_start' || ev.type === 'run_end' ? Object.keys(groups) : [unitKey(run, ev)];
    for (const k of keys) groups[k].push(ev);
  }
  const unitBusy = Object.entries(states).some(([k, s]) => k !== MAIN && Object.values(s.agents).some((a) => a.state === 'working'));

  /** @type {Alert[]} */
  const out = computeAlerts(states[MAIN], groups[MAIN], th, now, { othersBusy: unitBusy }).map((a) => ({ ...a, unit: null }));
  for (const u of Object.values(run.units)) {
    const root = groups[u.id].find((e) => e.agent_id === u.id && e.agent)?.agent;
    const tag = unitTag(u);
    const hubs = root ? ['orchestrator', root] : ['orchestrator'];
    for (const a of computeAlerts(states[u.id], groups[u.id], th, now, { hubs })) {
      out.push({ ...a, id: `${u.id}:${a.id}`, text: `${tag}: ${a.text}`, unit: u.id });
    }
  }
  return out.sort(criticalFirst);
}
