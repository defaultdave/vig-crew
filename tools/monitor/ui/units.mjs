// @ts-check
// One row per unit for the dashboard, from the per-unit fold. Pure.

import { emptyRun, runStatus, unitTag } from '../shared/state.mjs';
import { parentLabel } from './names.mjs';

/**
 * @typedef {import('../shared/state.mjs').RunState} RunState
 * @typedef {import('../shared/state.mjs').RunStatus} RunStatus
 * @typedef {import('../shared/state.mjs').AgentInfo} AgentInfo
 * @typedef {{id: string, tag: string, cmd: string, status: RunStatus, quiet: boolean, parent: string, started: string | null, ended: string | null, last_ts: string | null, gates: {pass: number, reject: number, unknown: number}, errors: number, agents: AgentInfo[]}} UnitRow
 */

const STATE_RANK = { working: 0, blocked: 1, error: 2, rejected: 3, done: 4, idle: 5 };

/**
 * One row per declared unit, in declared order; [] when there are none.
 * @param {RunState} run  raw prefix state (units, links)
 * @param {Record<string, RunState>} units  settled groups
 * @param {Map<string, string>} names
 * @param {number} now
 * @param {number} idleMs
 * @returns {UnitRow[]}
 */
export function unitRows(run, units, names, now, idleMs) {
  return Object.values(run.units).map((u) => {
    const s = units[u.id] ?? emptyRun(run.run_id);
    return {
      id: u.id,
      tag: unitTag(u),
      cmd: u.cmd,
      status: runStatus(s, now, idleMs),
      quiet: s.quiet === true,
      parent: parentLabel(names, run.links, u.id),
      started: s.started,
      ended: s.ended,
      last_ts: s.last_ts,
      gates: s.gates,
      errors: s.errors,
      agents: Object.values(s.agents).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name)),
    };
  });
}
