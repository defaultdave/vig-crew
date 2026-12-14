// @ts-check
// Folds a run's events into the state the dashboard shows. Pure: the same
// events in the same order give the same state, so the server (live) and the
// browser (replay slider) share this file and agree.
//
// One node per agent name (the graph has fixed nodes, not one per instance).
// Parallel instances of one agent are counted in `active`.

/**
 * @typedef {'idle' | 'working' | 'blocked' | 'rejected' | 'error' | 'done'} AgentState
 *
 * @typedef {object} Verdict
 * @property {string} key
 * @property {string} value
 * @property {number | null} round
 * @property {number | null} blocking
 * @property {boolean | null} shortcircuit
 * @property {string} origin
 *
 * @typedef {object} Metrics
 * @property {number} [tokens_in]
 * @property {number} [tokens_out]
 * @property {number} [cache_read]
 * @property {number} [cache_write]
 * @property {number} [cache_hit]
 * @property {number} [context_tokens]
 * @property {number} [duration_ms]
 * @property {string} [model]
 *
 * @typedef {object} Ctx
 * @property {string | null} [repo]
 * @property {string | null} [branch]
 * @property {number | null} [pr]
 * @property {string | null} [squad_id]
 *
 * @typedef {object} Unit
 * @property {string} id            agent_id of the agent that owns the work
 * @property {string} cmd           how it runs: team, review-pr, senior
 * @property {string | null} ticket
 * @property {string | null} label
 *
 * @typedef {object} MonitorEvent
 * @property {number} v
 * @property {string} ts
 * @property {string} event_id
 * @property {string} run_id
 * @property {string | null} session_id
 * @property {string} type
 * @property {string | null} agent
 * @property {string | null} agent_id
 * @property {string | null} role
 * @property {number | null} stage
 * @property {string | null} from_agent
 * @property {string | null} to_agent
 * @property {string | null} [parent_id]  link: the spawning agent_id, null for the main thread
 * @property {Unit | null} [unit]        unit: the unit this agent owns
 * @property {string | null} verdict_ref
 * @property {Verdict | null} verdict
 * @property {Metrics | null} metrics
 * @property {Ctx | null} ctx
 * @property {string | null} source
 * @property {string} summary
 *
 * @typedef {object} LastEvent
 * @property {string} ts
 * @property {string} type
 * @property {string | null} agent
 * @property {string} text    the event's own summary, cut to LAST_EVENT_CHARS
 *
 * @typedef {object} Tokens
 * @property {number} input
 * @property {number} output
 * @property {number} cache_read
 * @property {number} cache_write
 *
 * @typedef {object} AgentInfo
 * @property {string} name
 * @property {string | null} role
 * @property {number | null} stage
 * @property {AgentState} state
 * @property {number} active        instances running now
 * @property {number} runs          instances started
 * @property {string | null} since  when the current state began
 * @property {string | null} last_ts
 * @property {'pass' | 'reject' | 'unknown' | null} outcome
 * @property {string | null} verdict_ref
 * @property {number} rejects
 * @property {number} errors
 * @property {Tokens} tokens
 * @property {string | null} last_event_id
 * @property {string} note          what the agent last waited for (the waiting event's summary), '' when it never did
 *
 * @typedef {object} RunState
 * @property {string} run_id
 * @property {string} command
 * @property {string | null} started
 * @property {string | null} ended
 * @property {string | null} last_ts
 * @property {string} title
 * @property {Ctx} ctx
 * @property {number} events
 * @property {Record<string, AgentInfo>} agents
 * @property {{ pass: number, reject: number, unknown: number }} gates
 * @property {number} errors
 * @property {Tokens} tokens
 * @property {Record<string, string | null>} links  child agent_id -> parent agent_id (null: main thread)
 * @property {Record<string, Unit>} units           keyed by the owning agent_id
 * @property {LastEvent | null} last_event  latest meaningful event, else the latest of any type
 * @property {boolean} [quiet]   set (true) only on states derived by settleQuiet
 *
 * @typedef {'running' | 'waiting' | 'idle' | 'ended'} RunStatus
 *
 * @typedef {object} RunSummary
 * @property {string} run_id
 * @property {string} command
 * @property {RunStatus} status
 * @property {string} title
 * @property {Ctx} ctx
 * @property {string | null} started
 * @property {string | null} ended
 * @property {string | null} last_ts
 * @property {number} events
 * @property {{ pass: number, reject: number, unknown: number }} gates
 * @property {number} errors
 * @property {number} tokens_total
 * @property {number | null} cache_hit
 * @property {Record<string, AgentState>} agents
 * @property {boolean} quiet        ended by going quiet (no real run_end); `ended` stays null
 * @property {UnitSummary[]} units   one per unit, in the order they were declared
 * @property {LastEvent | null} last_event
 * @property {Ask[]} asks            agents that wait on the owner or whose failed turn is still the last word, oldest first
 *
 * @typedef {object} Ask
 * @property {string} agent
 * @property {'blocked' | 'error'} kind   blocked: waiting (a permission prompt or a turn end); error: a failed turn
 * @property {string} since          when the agent entered that state
 * @property {string} text           the waiting event's summary ('' for a failure)
 *
 * @typedef {object} UnitSummary
 * @property {string} id
 * @property {string} cmd
 * @property {string | null} ticket
 * @property {string | null} label
 * @property {RunStatus} status     ended once the unit's own agent has finished
 * @property {boolean} quiet
 * @property {string | null} started
 * @property {string | null} last_ts
 * @property {{ pass: number, reject: number, unknown: number }} gates
 * @property {number} errors
 * @property {number} tokens_total
 * @property {Record<string, AgentState>} agents
 */

/** @returns {Tokens} */
const zeroTokens = () => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 });

/**
 * @param {Tokens} t
 * @param {Metrics | null} m
 * @returns {Tokens}
 */
function addTokens(t, m) {
  if (!m) return t;
  return {
    input: t.input + (m.tokens_in ?? 0),
    output: t.output + (m.tokens_out ?? 0),
    cache_read: t.cache_read + (m.cache_read ?? 0),
    cache_write: t.cache_write + (m.cache_write ?? 0),
  };
}

/**
 * Share of input tokens served from cache: read / (input + read + write).
 * @param {Tokens} t
 * @returns {number | null} null when nothing was read yet
 */
export function cacheHit(t) {
  const all = t.input + t.cache_read + t.cache_write;
  return all > 0 ? t.cache_read / all : null;
}

/**
 * The command a run was started by, from its id (`review-pr-<sid8>-<ts>`).
 * @param {string} runId
 * @returns {string}
 */
export function commandOf(runId) {
  const m = /^(.*)-[0-9a-f]{8}-\d{8}T\d{6}$/.exec(runId);
  if (m) return m[1];
  return runId.startsWith('adhoc-') ? 'adhoc' : runId;
}

/**
 * @param {string} runId
 * @returns {RunState}
 */
export function emptyRun(runId) {
  return {
    run_id: runId,
    command: commandOf(runId),
    started: null,
    ended: null,
    last_ts: null,
    title: runId,
    ctx: {},
    events: 0,
    agents: {},
    gates: { pass: 0, reject: 0, unknown: 0 },
    errors: 0,
    tokens: zeroTokens(),
    links: {},
    units: {},
    last_event: null,
  };
}

/**
 * @param {string} name
 * @param {MonitorEvent} ev
 * @returns {AgentInfo}
 */
function emptyAgent(name, ev) {
  return {
    name,
    role: ev.role,
    stage: ev.stage,
    state: 'idle',
    active: 0,
    runs: 0,
    since: null,
    last_ts: null,
    outcome: null,
    verdict_ref: null,
    rejects: 0,
    errors: 0,
    tokens: zeroTokens(),
    last_event_id: null,
    note: '',
  };
}

/**
 * The state an agent is in once its last instance has finished.
 * @param {AgentInfo} a
 * @returns {AgentState}
 */
const restingState = (a) => (a.outcome === 'reject' ? 'rejected' : 'done');

/**
 * The agent's next fields for one event about it. Returns only what changes.
 * @param {AgentInfo} a
 * @param {MonitorEvent} ev
 * @returns {Partial<AgentInfo>}
 */
function agentDelta(a, ev) {
  switch (ev.type) {
    case 'run_start':
      return { state: 'working' };
    case 'agent_start':
      // A new round: the previous verdict no longer describes this agent.
      return { state: 'working', active: a.active + 1, runs: a.runs + 1, outcome: a.active > 0 ? a.outcome : null };
    case 'agent_end': {
      const active = Math.max(0, a.active - 1);
      const tokens = addTokens(a.tokens, ev.metrics);
      return active > 0 ? { active, tokens } : { active, tokens, state: restingState(a) };
    }
    case 'gate_pass':
      return { outcome: 'pass', verdict_ref: ev.verdict_ref ?? a.verdict_ref, state: a.active > 0 ? a.state : 'done' };
    case 'gate_reject':
      return { outcome: 'reject', verdict_ref: ev.verdict_ref ?? a.verdict_ref, rejects: a.rejects + 1, state: 'rejected' };
    case 'gate_unknown':
      return { outcome: 'unknown', verdict_ref: ev.verdict_ref ?? a.verdict_ref };
    case 'waiting':
      return { state: 'blocked', note: cut(typeof ev.summary === 'string' ? ev.summary : '') };
    case 'error':
      // A failed tool call is counted; only a failed turn marks the agent.
      return ev.source === 'hook:StopFailure' ? { errors: a.errors + 1, state: 'error' } : { errors: a.errors + 1 };
    case 'cache_stats':
      // Subagent totals arrive on agent_end; the orchestrator's arrive per turn.
      return ev.source === 'hook:Stop' ? { tokens: addTokens(a.tokens, ev.metrics) } : {};
    case 'run_end':
      return a.state === 'working' || a.state === 'blocked' ? { state: restingState(a), active: 0 } : {};
    case 'link':
    case 'unit':
      // Bookkeeping about an agent, often sent after it finished.
      return {};
    default:
      // tool_call, handoff: activity clears a block.
      return a.state === 'blocked' || a.state === 'idle' ? { state: 'working' } : {};
  }
}

/**
 * Whether an event adds to the run's token total (each spend counted once).
 * @param {MonitorEvent} ev
 */
const spendsTokens = (ev) => ev.type === 'agent_end' || (ev.type === 'cache_stats' && ev.source === 'hook:Stop');

/** Longest `last_event.text`. */
export const LAST_EVENT_CHARS = 80;

/** @param {string} text */
function cut(text) {
  return text.length > LAST_EVENT_CHARS ? `${text.slice(0, LAST_EVENT_CHARS - 1)}…` : text;
}

/**
 * Whether an event says what a run is doing (tool calls and cache stats do not).
 * @param {string} type
 * @returns {boolean}
 */
export function isMeaningful(type) {
  return /^(run_start|agent_start|agent_end|handoff|verdict|gate_(pass|reject|unknown)|waiting|error|unit|lease|dispatcher)/.test(type);
}

/**
 * The run's last_event after one more event: a meaningful event always
 * replaces it; any other type only when no meaningful one is held yet.
 * @param {LastEvent | null} last
 * @param {MonitorEvent} ev
 * @returns {LastEvent | null}
 */
export function nextLastEvent(last, ev) {
  if (last && isMeaningful(last.type) && !isMeaningful(ev.type)) return last;
  return { ts: ev.ts, type: ev.type, agent: ev.agent, text: cut(typeof ev.summary === 'string' ? ev.summary : '') };
}

/**
 * The run after one more event. Does not change `run`.
 * @param {RunState} run
 * @param {MonitorEvent} ev
 * @returns {RunState}
 */
export function applyEvent(run, ev) {
  const next = { ...run, events: run.events + 1, last_ts: ev.ts, last_event: nextLastEvent(run.last_event, ev) };
  if (ev.type === 'run_start') {
    next.started = ev.ts;
    next.title = ev.summary || run.title;
  }
  if (!next.started) next.started = ev.ts;
  if (ev.type === 'run_end') next.ended = ev.ts;
  if (ev.ctx && !run.ctx.repo) next.ctx = { repo: ev.ctx.repo, branch: ev.ctx.branch, pr: ev.ctx.pr, squad_id: ev.ctx.squad_id };
  if (ev.type === 'gate_pass') next.gates = { ...run.gates, pass: run.gates.pass + 1 };
  if (ev.type === 'gate_reject') next.gates = { ...run.gates, reject: run.gates.reject + 1 };
  if (ev.type === 'gate_unknown') next.gates = { ...run.gates, unknown: run.gates.unknown + 1 };
  if (ev.type === 'error') next.errors = run.errors + 1;
  if (spendsTokens(ev)) next.tokens = addTokens(run.tokens, ev.metrics);
  if (ev.type === 'link' && ev.agent_id) next.links = { ...run.links, [ev.agent_id]: ev.parent_id ?? null };
  if (ev.type === 'unit' && ev.agent_id && ev.unit) next.units = { ...run.units, [ev.agent_id]: ev.unit };

  if (ev.type === 'run_end') {
    next.agents = Object.fromEntries(Object.entries(run.agents).map(([k, a]) => [k, { ...a, ...agentDelta(a, ev) }]));
    return next;
  }
  if (!ev.agent) return next;
  const prev = run.agents[ev.agent] ?? emptyAgent(ev.agent, ev);
  const delta = agentDelta(prev, ev);
  // `since` is when the current ask began: a new wait or a new failed turn restarts it even in the same state
  // (the owner answered in between without an event), so its age and the "answered" test read the new one.
  const changed = delta.state !== undefined && (delta.state !== prev.state || ev.type === 'waiting' || delta.state === 'error');
  next.agents = {
    ...run.agents,
    [ev.agent]: { ...prev, ...delta, since: changed || !prev.since ? ev.ts : prev.since, last_ts: ev.ts, last_event_id: ev.event_id },
  };
  return next;
}

/**
 * The unit an agent works for: the nearest of itself and its ancestors that
 * owns a unit. null means the run's own pipeline (the main thread, or an agent
 * whose parent is not known yet). Links can arrive after the agent's other
 * events, so ask again as the run grows.
 * @param {RunState} run
 * @param {string | null} agentId
 * @returns {Unit | null}
 */
export function unitOf(run, agentId) {
  const seen = new Set();
  for (let id = agentId; id && !seen.has(id); id = run.links[id] ?? null) {
    seen.add(id);
    if (run.units[id]) return run.units[id];
  }
  return null;
}

/**
 * @param {MonitorEvent[]} events
 * @param {string} runId
 * @returns {RunState}
 */
export function foldEvents(events, runId) {
  return events.reduce(applyEvent, emptyRun(runId));
}

/**
 * ended: run_end seen. running: an agent is working. waiting: something is
 * blocked and nothing works. idle: no event for `idleMs`, or nothing to do.
 * @param {RunState} run
 * @param {number} now   ms since epoch
 * @param {number} idleMs
 * @returns {RunStatus}
 */
export function runStatus(run, now, idleMs) {
  if (run.ended) return 'ended';
  if (run.last_ts && now - Date.parse(run.last_ts) > idleMs) return 'idle';
  const states = Object.values(run.agents).map((a) => a.state);
  if (states.includes('working')) return 'running';
  if (states.includes('blocked')) return 'waiting';
  return 'idle';
}

/** The group for events outside every unit: the run's own pipeline. */
export const MAIN = 'main';

/**
 * Which group an event belongs to under the run's current links: a unit's id,
 * or MAIN.
 * @param {RunState} run
 * @param {MonitorEvent} ev
 * @returns {string}
 */
export function unitKey(run, ev) {
  return unitOf(run, ev.agent_id)?.id ?? MAIN;
}

/** Run markers apply to every group. */
const everyGroup = (/** @type {MonitorEvent} */ ev) => ev.type === 'run_start' || ev.type === 'run_end';

/**
 * The groups after one more event, while the run's links stay as they are.
 * A `link` or `unit` event can move earlier events between groups, so after
 * one of those call foldUnits instead. Does not change `units`.
 * @param {Record<string, RunState>} units
 * @param {RunState} run   the run with `ev` already applied
 * @param {MonitorEvent} ev
 * @returns {Record<string, RunState>}
 */
export function stepUnits(units, run, ev) {
  const keys = everyGroup(ev) ? Object.keys(units) : [unitKey(run, ev)];
  const next = { ...units };
  for (const key of keys) {
    // Run markers belong to the orchestrator, which lives in MAIN only.
    const e = key !== MAIN && everyGroup(ev) ? { ...ev, agent: null } : ev;
    let state = applyEvent(next[key] ?? emptyRun(run.run_id), e);
    // A unit is over when the agent that owns it finishes.
    if (ev.type === 'agent_end' && ev.agent_id === key) state = { ...state, ended: ev.ts };
    next[key] = state;
  }
  return next;
}

/**
 * One state per unit, plus MAIN, folded from the events that belong to each
 * under the run's current links. Run markers go to every group.
 * @param {RunState} run    the whole run folded (for its links and units)
 * @param {MonitorEvent[]} events
 * @returns {Record<string, RunState>}
 */
export function foldUnits(run, events) {
  /** @type {Record<string, RunState>} */
  const start = { [MAIN]: emptyRun(run.run_id) };
  for (const id of Object.keys(run.units)) start[id] = emptyRun(run.run_id);
  return events.reduce((units, ev) => stepUnits(units, run, ev), start);
}

/**
 * @param {RunState} run
 * @param {Record<string, RunState>} units  from foldUnits / stepUnits
 * @param {number} now
 * @param {number} idleMs
 * @returns {UnitSummary[]}
 */
export function unitSummaries(run, units, now, idleMs) {
  return Object.values(run.units).map((u) => {
    const s = units[u.id] ?? emptyRun(run.run_id);
    const t = s.tokens;
    return {
      id: u.id,
      cmd: u.cmd,
      ticket: u.ticket,
      label: u.label,
      status: runStatus(s, now, idleMs),
      quiet: s.quiet === true,
      started: s.started,
      last_ts: s.last_ts,
      gates: s.gates,
      errors: s.errors,
      tokens_total: t.input + t.output + t.cache_read + t.cache_write,
      agents: Object.fromEntries(Object.values(s.agents).map((a) => [a.name, a.state])),
    };
  });
}

/**
 * Whether a run with no real end has had no event for longer than `endMs`.
 * @param {{ended: string | null, last_ts: string | null}} r  RunState or RunSummary
 * @param {number} now
 * @param {number} [endMs]
 * @returns {boolean}
 */
export function wentQuiet(r, now, endMs = Infinity) {
  return !r.ended && !!r.last_ts && now - Date.parse(r.last_ts) > endMs;
}

/**
 * A unit's short name: ticket, label, or the start of its id.
 * @param {Unit} u
 * @returns {string}
 */
export const unitTag = (u) => u.ticket ?? u.label ?? u.id.slice(0, 8);

/**
 * `s` as if a run_end had arrived at `ts`, marked quiet. The event is
 * synthetic and never stored; counts and the last event time are unchanged.
 * @param {RunState} s
 * @param {string} ts
 * @returns {RunState}
 */
function endQuietly(s, ts) {
  if (s.ended) return s;
  /** @type {MonitorEvent} */
  const synth = {
    v: 1, ts, event_id: 'derived:quiet-end', run_id: s.run_id, session_id: null, type: 'run_end', agent: null, agent_id: null,
    role: null, stage: null, from_agent: null, to_agent: null, verdict_ref: null, verdict: null, metrics: null, ctx: null, source: 'derived', summary: '',
  };
  return { ...applyEvent(s, synth), events: s.events, last_ts: s.last_ts, started: s.started, last_event: s.last_event, quiet: true };
}

/**
 * The run as read at `now`: ended by going quiet when it has been silent for
 * longer than `endMs`. Derived, so a later event brings it back.
 * @param {RunState} run
 * @param {number} now
 * @param {number} [endMs]
 * @returns {RunState} the same object when not quiet
 */
export function settleQuiet(run, now, endMs = Infinity) {
  return wentQuiet(run, now, endMs) && run.last_ts ? endQuietly(run, run.last_ts) : run;
}

/**
 * Every group settled at the run's last event, but only when the WHOLE run
 * went quiet. A unit silent inside a live run is not ended.
 * @param {RunState} run  raw whole-run state
 * @param {Record<string, RunState>} units  raw groups
 * @param {number} now
 * @param {number} [endMs]
 * @returns {Record<string, RunState>} `units` itself when not quiet
 */
export function settleUnits(run, units, now, endMs = Infinity) {
  if (!wentQuiet(run, now, endMs) || !run.last_ts) return units;
  const ts = run.last_ts;
  return Object.fromEntries(Object.entries(units).map(([k, s]) => [k, endQuietly(s, ts)]));
}

/**
 * What the run's agents wait on the owner for. Read from the raw state, not the one settled for quiet:
 * going quiet does not answer a prompt. A failed turn counts only while the agent has said nothing since;
 * any later event from it means the owner answered and work went on. A finished run asks nothing.
 * @param {RunState} run  raw state
 * @returns {Ask[]}
 */
export function asksOf(run) {
  if (run.ended) return [];
  return Object.values(run.agents)
    .filter((a) => a.since && (a.state === 'blocked' || (a.state === 'error' && (!a.last_ts || Date.parse(a.last_ts) <= Date.parse(a.since)))))
    .map((a) => ({ agent: a.name, kind: /** @type {'blocked' | 'error'} */ (a.state === 'error' ? 'error' : 'blocked'), since: /** @type {string} */ (a.since), text: a.state === 'blocked' ? a.note : '' }))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.agent.localeCompare(b.agent));
}

/**
 * The short form sent in run lists and with every live event.
 * @param {RunState} run  raw state
 * @param {number} now
 * @param {number} idleMs
 * @param {Record<string, RunState> | null} [units]  raw per-unit states; omit for none
 * @param {number} [endMs]  no event for this long ends the run (quiet)
 * @returns {RunSummary}
 */
export function summarize(run, now, idleMs, units = null, endMs = Infinity) {
  const r = settleQuiet(run, now, endMs);
  const t = r.tokens;
  return {
    run_id: r.run_id,
    command: r.command,
    status: runStatus(r, now, idleMs),
    title: r.title,
    ctx: r.ctx,
    started: r.started,
    ended: run.ended,
    quiet: r.quiet === true,
    last_ts: r.last_ts,
    events: r.events,
    gates: r.gates,
    errors: r.errors,
    tokens_total: t.input + t.output + t.cache_read + t.cache_write,
    cache_hit: cacheHit(t),
    agents: Object.fromEntries(Object.values(r.agents).map((a) => [a.name, a.state])),
    units: units ? unitSummaries(r, settleUnits(run, units, now, endMs), now, idleMs) : [],
    last_event: r.last_event,
    asks: asksOf(run),
  };
}
