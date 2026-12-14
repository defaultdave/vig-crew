import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, asksOf, commandOf, emptyRun, foldEvents, foldUnits, runStatus, settleQuiet, settleUnits, summarize } from './state.mjs';

const RUN = 'review-pr-71db5ff7-20261127T162435';
let n = 0;
/** @param {Partial<import('./state.mjs').MonitorEvent>} f */
const ev = (f) => ({
  v: 1, ts: `2026-11-27T16:00:${String(n).padStart(2, '0')}.000Z`, event_id: `e${n++}`, run_id: RUN, session_id: 's',
  type: 'tool_call', agent: 'orchestrator', agent_id: null, role: null, stage: null, from_agent: null, to_agent: null,
  verdict_ref: null, verdict: null, metrics: null, ctx: null, source: null, summary: '', ...f,
});
const stateAfter = (events, agent) => foldEvents(events, RUN).agents[agent]?.state;

test('agent state follows its events', () => {
  const start = ev({ type: 'agent_start', agent: 'review' });
  const end = ev({ type: 'agent_end', agent: 'review' });
  const cases = [
    ['started agent is working', [start], 'working'],
    ['finished with no verdict is done', [start, end], 'done'],
    ['reject then finish stays rejected', [start, ev({ type: 'gate_reject', agent: 'review' }), end], 'rejected'],
    ['pass while running keeps working', [start, ev({ type: 'gate_pass', agent: 'review' })], 'working'],
    ['a new round clears the old reject', [start, ev({ type: 'gate_reject', agent: 'review' }), end, ev({ type: 'agent_start', agent: 'review' }), ev({ type: 'agent_end', agent: 'review' })], 'done'],
    ['waiting blocks, activity unblocks', [ev({ type: 'waiting', agent: 'review' }), ev({ type: 'tool_call', agent: 'review' })], 'working'],
    ['a failed turn is an error', [start, ev({ type: 'error', agent: 'review', source: 'hook:StopFailure' })], 'error'],
    ['a failed tool call is not', [start, ev({ type: 'error', agent: 'review', source: 'hook:PostToolUseFailure' })], 'working'],
    ['run end settles working agents', [start, ev({ type: 'run_end', agent: 'orchestrator' })], 'done'],
  ];
  for (const [name, events, want] of cases) assert.equal(stateAfter(events, 'review'), want, name);
});

test('parallel instances of one agent finish together', () => {
  const s = (t) => ev({ type: t, agent: 'qa' });
  assert.equal(stateAfter([s('agent_start'), s('agent_start'), s('agent_end')], 'qa'), 'working');
  assert.equal(stateAfter([s('agent_start'), s('agent_start'), s('agent_end'), s('agent_end')], 'qa'), 'done');
});

test('tokens count agent_end and orchestrator turns once each', () => {
  const m = { tokens_in: 10, tokens_out: 5, cache_read: 80, cache_write: 10 };
  const run = foldEvents([
    ev({ type: 'agent_end', agent: 'qa', metrics: m }),
    ev({ type: 'cache_stats', agent: 'qa', source: 'hook:SubagentStop', metrics: m }),
    ev({ type: 'cache_stats', agent: 'orchestrator', source: 'hook:Stop', metrics: m }),
  ], RUN);
  const sum = summarize(run, Date.now(), 60_000);
  assert.equal(sum.tokens_total, 210);
  assert.equal(sum.cache_hit, 160 / 200);
});

test('run status', () => {
  const now = Date.parse('2026-11-27T16:10:00Z');
  const cases = [
    ['ended', [ev({ type: 'run_start' }), ev({ type: 'run_end' })], 'ended'],
    ['running', [ev({ type: 'run_start' })], 'running'],
    ['waiting', [ev({ type: 'run_start' }), ev({ type: 'waiting' })], 'waiting'],
  ];
  for (const [name, events, want] of cases) assert.equal(runStatus(foldEvents(events, RUN), now, 3_600_000), want, name);
  assert.equal(runStatus(foldEvents([ev({ type: 'run_start' })], RUN), now, 60_000), 'idle', 'idle after idleMs');
});

test('applyEvent does not change its input', () => {
  const before = emptyRun(RUN);
  const copy = structuredClone(before);
  applyEvent(before, ev({ type: 'agent_start', agent: 'review' }));
  assert.deepEqual(before, copy);
});

test('command from run id', () => {
  assert.equal(commandOf(RUN), 'review-pr');
  assert.equal(commandOf('adhoc-myapp-20261127'), 'adhoc');
});

const H = 3_600_000;
const T0 = Date.parse('2026-11-27T16:00:00Z');
let q = 0;
/** @param {number} ms offset from T0 */
const at = (ms, f) => ev({ ts: new Date(T0 + ms).toISOString(), event_id: `q${q++}`, ...f });

test('a silent run ends by going quiet, derived and reversible', () => {
  const events = [
    at(0, { type: 'agent_start', agent: 'senior' }),
    at(1000, { type: 'waiting', agent: 'qa' }),
    at(2000, { type: 'agent_start', agent: 'review' }),
    at(3000, { type: 'gate_reject', agent: 'review' }),
  ];
  const run = foldEvents(events, RUN);
  const last = Date.parse(run.last_ts);
  const cases = [
    ['3h silent with end at 4h is idle', last + 3 * H, 4 * H, 'idle', false],
    ['5h silent is ended (quiet)', last + 5 * H, 4 * H, 'ended', true],
    ['the moment of the last event is not quiet (replay prefix)', last, 4 * H, 'running', false],
    ['default endMs never ends', last + 99 * H, undefined, 'idle', false],
  ];
  for (const [name, now, endMs, status, quiet] of cases) {
    const s = summarize(run, now, H / 2, null, endMs);
    assert.deepEqual([s.status, s.quiet, s.ended], [status, quiet, null], name);
  }
  const settled = settleQuiet(run, last + 5 * H, 4 * H);
  assert.deepEqual([settled.last_ts, settled.events, settled.quiet], [run.last_ts, run.events, true]);
  assert.deepEqual(Object.values(settled.agents).map((a) => [a.name, a.state]), [['senior', 'done'], ['qa', 'done'], ['review', 'rejected']]);
  assert.equal(settleQuiet(run, last + H, 4 * H), run, 'same object when not quiet');
  assert.deepEqual(run, structuredClone(run), 'input unchanged');
  assert.equal(run.ended, null);

  const real = foldEvents([...events, at(4000, { type: 'run_end' })], RUN);
  const r = summarize(real, Date.parse(real.last_ts) + 9 * H, H / 2, null, 4 * H);
  assert.deepEqual([r.status, r.quiet, r.ended === null], ['ended', false, false], 'a real end is not quiet');

  const resumed = foldEvents([...events, at(5 * H, { type: 'tool_call', agent: 'senior' })], RUN);
  const back = summarize(resumed, T0 + 5 * H + 1000, H / 2, null, 4 * H);
  assert.deepEqual([back.status, back.quiet], ['running', false], 'a new event brings it back');
});

test('units settle only when the whole run went quiet', () => {
  const unit = (id, ticket) => at(0, { type: 'unit', agent: null, agent_id: id, unit: { id, cmd: 'senior', ticket, label: null } });
  const base = [
    at(0, { type: 'run_start' }), unit('A', '#1'), unit('B', '#2'), unit('C', '#3'),
    at(1000, { type: 'agent_start', agent: 'senior', agent_id: 'A' }),
    at(1000, { type: 'agent_start', agent: 'senior', agent_id: 'B' }),
    at(1000, { type: 'agent_start', agent: 'senior', agent_id: 'C' }),
    at(2000, { type: 'agent_end', agent: 'senior', agent_id: 'C' }),
  ];
  const quietRun = foldEvents(base, RUN);
  const units = foldUnits(quietRun, base);
  const now = T0 + 6 * H;
  const got = summarize(quietRun, now, H / 2, units, 4 * H).units.map((u) => [u.ticket, u.status, u.quiet, u.last_ts]);
  assert.deepEqual(got, [['#1', 'ended', true, units.A.last_ts], ['#2', 'ended', true, units.B.last_ts], ['#3', 'ended', false, units.C.last_ts]], 'C keeps its own end');

  const events = [...base, at(5 * H + 1000, { type: 'tool_call', agent: 'senior', agent_id: 'B' })];
  const alive = foldEvents(events, RUN);
  const aliveUnits = foldUnits(alive, events);
  assert.equal(settleUnits(alive, aliveUnits, T0 + 5 * H + 2000, 4 * H), aliveUnits, 'run alive: same object');
  const a = summarize(alive, T0 + 5 * H + 2000, H / 2, aliveUnits, 4 * H).units.find((u) => u.ticket === '#1');
  assert.deepEqual([a?.status, a?.quiet], ['idle', false], 'the silent unit is not ended');
});

test('last_event is the latest meaningful event, else the latest of any type, cut to 80 chars', () => {
  const long = 'x'.repeat(200);
  const cases = [
    ['tool calls do not replace a meaningful event', [ev({ type: 'agent_start', agent: 'senior', summary: 'senior started' }), ev({ type: 'tool_call', summary: 'Read a.ts' }), ev({ type: 'cache_stats' })], 'agent_start', 'senior started'],
    ['a newer meaningful event replaces it', [ev({ type: 'agent_start' }), ev({ type: 'gate_pass', summary: 'review APPROVE' })], 'gate_pass', 'review APPROVE'],
    ['with nothing meaningful the latest of any type is kept', [ev({ type: 'tool_call', summary: 'a' }), ev({ type: 'tool_call', summary: 'b' })], 'tool_call', 'b'],
    ['an event with no summary does not throw', [ev({ type: 'waiting', summary: undefined })], 'waiting', ''],
    ['long text is cut', [ev({ type: 'waiting', summary: long })], 'waiting', `${'x'.repeat(79)}…`],
  ];
  for (const [name, events, type, text] of cases) {
    const last = foldEvents(events, RUN).last_event;
    assert.deepEqual([last?.type, last?.text], [type, text], name);
  }
  // A quiet end must not replace it with the synthetic run_end.
  const run = foldEvents([ev({ type: 'tool_call', summary: 'b' })], RUN);
  assert.equal(summarize(run, Date.parse(run.last_ts) + 5 * 3_600_000, 60_000, null, 3_600_000).last_event?.text, 'b');
});

test('asks: what waits on the owner, read from each agent and not from the last event', () => {
  const sec = (s) => `2026-11-27T16:10:${String(s).padStart(2, '0')}.000Z`;
  const wait = (agent, s, summary) => ev({ ts: sec(s), type: 'waiting', agent, summary });
  const cases = [
    ['a prompt, kept when a sibling then ends', [wait('a', 1, 'permission prompt: Bash'), ev({ ts: sec(5), type: 'agent_end', agent: 'b' })], [['a', 'blocked', sec(1), 'permission prompt: Bash']]],
    ['a prompt answered by the agent working again', [wait('a', 1, 'permission prompt: Bash'), ev({ ts: sec(2), type: 'tool_call', agent: 'a' })], []],
    ['a failed turn', [ev({ ts: sec(1), type: 'error', agent: 'a', source: 'hook:StopFailure' })], [['a', 'error', sec(1), '']]],
    ['a failed turn then the same agent works on (the owner answered)', [ev({ ts: sec(1), type: 'error', agent: 'a', source: 'hook:StopFailure' }), ev({ ts: sec(9), type: 'tool_call', agent: 'a' })], []],
    ['a failed tool call is not a failed turn', [ev({ ts: sec(1), type: 'error', agent: 'a', source: 'hook:PostToolUseFailure' })], []],
    ['oldest first', [wait('b', 8, 'turn ended'), wait('a', 3, 'turn ended')], [['a', 'blocked', sec(3), 'turn ended'], ['b', 'blocked', sec(8), 'turn ended']]],
    ['a second failed turn still asks', [ev({ ts: sec(1), type: 'error', agent: 'a', source: 'hook:StopFailure' }), ev({ ts: sec(59), type: 'error', agent: 'a', source: 'hook:StopFailure' })], [['a', 'error', sec(59), '']]],
    ['a new wait while still blocked restarts its age', [wait('a', 1, 'turn ended'), wait('a', 30, 'permission prompt: Bash')], [['a', 'blocked', sec(30), 'permission prompt: Bash']]],
    ['a run that ended asks nothing', [wait('a', 1, 'permission prompt'), ev({ ts: sec(2), type: 'run_end', agent: 'orchestrator' })], []],
  ];
  for (const [name, events, want] of cases) assert.deepEqual(asksOf(foldEvents(events, RUN)).map((a) => [a.agent, a.kind, a.since, a.text]), want, name);
});

test('asks survive the run going quiet: silence does not answer a prompt', () => {
  const events = [at(0, { type: 'waiting', agent: 'a', summary: 'permission prompt: Bash' })];
  const run = foldEvents(events, RUN);
  const later = Date.parse(run.last_ts) + 5 * 3_600_000;
  const s = summarize(run, later, 1_800_000, null, 4 * 3_600_000);
  assert.equal(s.quiet, true);
  assert.deepEqual(s.asks.map((a) => [a.agent, a.kind]), [['a', 'blocked']]);
});
