import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from './runs.ts';
import { foldEvents, foldUnits, type MonitorEvent } from '../../shared/state.mjs';

const RUN = 'pm-aaaaaaaa-20261127T170000';
const T0 = Date.UTC(2026, 10, 27, 17, 0, 0);
let n = 0;
const ev = (f: Partial<MonitorEvent>): MonitorEvent => ({
  v: 1, ts: new Date(T0 + n * 1000).toISOString(), event_id: `e${n++}`, run_id: RUN, session_id: 's', type: 'tool_call', agent: 'orchestrator',
  agent_id: null, role: null, stage: null, from_agent: null, to_agent: null, verdict_ref: null, verdict: null, metrics: null, ctx: null, source: null, summary: '', ...f,
} as MonitorEvent);
const unit = (id: string, ticket: string) => ev({ type: 'unit', agent: null, agent_id: id, unit: { id, cmd: 'senior', ticket, label: null } });

test('the store keeps per-unit state live, and a unit ends with its own agent', () => {
  const events = [
    ev({ type: 'run_start' }),
    unit('A', '#1'), unit('B', '#2'),
    ev({ type: 'agent_start', agent: 'senior', agent_id: 'A' }),
    ev({ type: 'agent_start', agent: 'senior', agent_id: 'B' }),
    // A child whose link arrives after its first event moves into A on the link.
    ev({ type: 'agent_start', agent: 'review', agent_id: 'C' }),
    ev({ type: 'link', agent: null, agent_id: 'C', parent_id: 'A' }),
    ev({ type: 'agent_end', agent: 'review', agent_id: 'C' }),
    ev({ type: 'agent_end', agent: 'senior', agent_id: 'A' }),
    ev({ type: 'tool_call' }),
  ];
  const store = createStore(10, 60_000);
  for (const e of events) store.add(`${RUN}.jsonl`, e);

  const run = store.get(RUN);
  assert.ok(run);
  assert.deepEqual(run.units, foldUnits(run.state, events), 'stepping live matches a full fold');
  assert.deepEqual(run.state, foldEvents(events, RUN), 'stepping live matches a full refold, last_event included');
  assert.equal(store.summary(RUN, T0 + n * 1000)?.last_event?.type, 'agent_end');
  const got = store.summary(RUN, T0 + n * 1000)?.units.map((u) => [u.ticket, u.status, u.agents]);
  assert.deepEqual(got, [['#1', 'ended', { senior: 'done', review: 'done' }], ['#2', 'running', { senior: 'working' }]]);
});

test('a quiet run is ended in its summary only and runs again on its next event', () => {
  const store = createStore(10, 30 * 60_000, 4 * 3_600_000);
  const first = [ev({ type: 'run_start' }), ev({ type: 'agent_start', agent: 'senior', agent_id: 'A' })];
  for (const e of first) store.add(`${RUN}.jsonl`, e);
  const quiet = store.summary(RUN, T0 + 5 * 3_600_000);
  assert.deepEqual([quiet?.status, quiet?.quiet, quiet?.ended], ['ended', true, null]);
  assert.equal(store.list(T0 + 5 * 3_600_000)[0].quiet, true, 'the run list agrees');
  const stored = store.get(RUN);
  assert.deepEqual([stored?.state.ended, stored?.events.length], [null, 2]);
  store.add(`${RUN}.jsonl`, { ...ev({ type: 'tool_call', agent: 'senior', agent_id: 'A' }), ts: new Date(T0 + 5 * 3_600_000).toISOString() });
  const back = store.summary(RUN, T0 + 5 * 3_600_000 + 1000);
  assert.deepEqual([back?.status, back?.quiet], ['running', false]);
});
