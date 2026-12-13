// @ts-check
// Turns a run's events into timeline lanes, one per agent: spans for when an
// agent was running or waiting, and marks for single moments (verdicts,
// errors, tool calls, handoffs). Pure; the drawing is in app.mjs.

import { MAIN, unitKey, unitTag } from '../shared/state.mjs';

/**
 * @typedef {'active' | 'waiting'} SpanKind
 * @typedef {'pass' | 'reject' | 'unknown' | 'error' | 'tool' | 'handoff' | 'run'} MarkKind
 * @typedef {{ start: number, end: number | null, kind: SpanKind, event_id: string }} Span
 * @typedef {{ t: number, kind: MarkKind, event_id: string, summary: string }} Mark
 * @typedef {{ agent: string, spans: Span[], marks: Mark[] }} Lane
 * @typedef {{ kind: 'head', unit: string, title: string } | { kind: 'lane', unit: string, lane: Lane }} TimelineRow
 * @typedef {import('../shared/state.mjs').MonitorEvent} MonitorEvent
 * @typedef {import('../shared/state.mjs').RunState} RunState
 */

const MARK_OF = /** @type {Record<string, MarkKind>} */ ({
  gate_pass: 'pass',
  gate_reject: 'reject',
  gate_unknown: 'unknown',
  error: 'error',
  tool_call: 'tool',
  handoff: 'handoff',
  run_start: 'run',
  run_end: 'run',
});

/**
 * One lane per agent, in `order` (agents with no lane in `order` are added
 * at the end). An open span has `end: null` and runs to the timeline's end.
 * @param {MonitorEvent[]} events in order
 * @param {string[]} order lane order (the graph's node order)
 * @returns {Lane[]}
 */
export function buildLanes(events, order) {
  /** @type {Map<string, Lane>} */
  const lanes = new Map();
  /** @type {Map<string, { span: Span, agent_id: string | null }[]>} open active spans per agent */
  const open = new Map();
  /** @type {Map<string, Span>} open waiting span per agent */
  const waiting = new Map();
  const lane = (/** @type {string} */ agent) => {
    let l = lanes.get(agent);
    if (!l) {
      l = { agent, spans: [], marks: [] };
      lanes.set(agent, l);
      open.set(agent, []);
    }
    return l;
  };

  /** @param {number} t */
  const closeAll = (t) => {
    for (const [agent, list] of open) {
      for (const o of list) o.span.end = t;
      open.set(agent, []);
    }
  };

  for (const ev of events) {
    if (!ev.agent) {
      // A run end with no agent still closes every open span.
      if (ev.type === 'run_end') closeAll(Date.parse(ev.ts));
      continue;
    }
    const t = Date.parse(ev.ts);
    const l = lane(ev.agent);
    const w = waiting.get(ev.agent);
    if (w && ev.type !== 'waiting') {
      w.end = t;
      waiting.delete(ev.agent);
    }
    const starts = ev.type === 'agent_start' || ev.type === 'run_start';
    const ends = ev.type === 'agent_end';
    if (starts) {
      /** @type {Span} */
      const span = { start: t, end: null, kind: 'active', event_id: ev.event_id };
      l.spans.push(span);
      open.get(ev.agent)?.push({ span, agent_id: ev.agent_id });
    } else if (ends) {
      const list = open.get(ev.agent) ?? [];
      // Match the instance by id; an end with no id closes the oldest.
      const i = Math.max(0, list.findIndex((o) => o.agent_id === ev.agent_id));
      const closed = list.splice(i, 1)[0];
      if (closed) closed.span.end = t;
    } else if (ev.type === 'waiting' && !w) {
      /** @type {Span} */
      const span = { start: t, end: null, kind: 'waiting', event_id: ev.event_id };
      l.spans.push(span);
      waiting.set(ev.agent, span);
    }
    if (ev.type === 'run_end') closeAll(t);
    const kind = MARK_OF[ev.type];
    if (kind) l.marks.push({ t, kind, event_id: ev.event_id, summary: ev.summary });
  }
  const rank = new Map(order.map((name, i) => [name, i]));
  return [...lanes.values()].sort((a, b) => (rank.get(a.agent) ?? 1e9) - (rank.get(b.agent) ?? 1e9));
}

/**
 * Lanes grouped by unit: the run's own pipeline first, then each unit in
 * declared order. An agent's lanes sit under the unit its agent_id resolves
 * to under `run`'s links. Heading rows appear only when the run has units.
 * @param {MonitorEvent[]} events all loaded events
 * @param {string[]} order node order
 * @param {RunState} run raw prefix state: unitOf at the moment shown
 * @returns {TimelineRow[]}
 */
export function timelineRows(events, order, run) {
  const units = Object.values(run.units);
  const keys = [MAIN, ...units.map((u) => u.id)];
  /** @type {Record<string, MonitorEvent[]>} */
  const groups = Object.fromEntries(keys.map((k) => [k, []]));
  for (const ev of events) {
    if (ev.type === 'run_start' || ev.type === 'run_end') {
      // Run markers are the orchestrator's: it lives in MAIN only.
      for (const k of keys) groups[k].push(k === MAIN ? ev : { ...ev, agent: null });
    } else {
      groups[unitKey(run, ev)]?.push(ev);
    }
  }
  /** @type {TimelineRow[]} */
  const rows = [];
  for (const k of keys) {
    const lanes = buildLanes(groups[k], order);
    if (!lanes.length) continue;
    if (units.length) {
      const u = run.units[k];
      rows.push({ kind: 'head', unit: k, title: u ? `${unitTag(u)} · ${u.cmd}` : 'Run pipeline' });
    }
    for (const lane of lanes) rows.push({ kind: 'lane', unit: k, lane });
  }
  return rows;
}

const STEPS_S = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];

/**
 * Ticks at round offsets from the start (`+30s`, `+1m00s`), start excluded.
 * @param {number} t0 ms
 * @param {number} t1 ms
 * @param {number} maxTicks
 * @returns {number[]} tick times in ms, inside [t0, t1]
 */
export function niceTicks(t0, t1, maxTicks) {
  const span = Math.max(1, t1 - t0);
  const step = (STEPS_S.find((s) => (span / 1000) / s <= maxTicks) ?? STEPS_S[STEPS_S.length - 1]) * 1000;
  const out = [];
  for (let t = t0 + step; t <= t1; t += step) out.push(t);
  return out;
}
