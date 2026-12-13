import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_NODES, layoutNodes } from './layout.mjs';
import { buildLanes, niceTicks, timelineRows } from './timeline.mjs';
import { computeAlerts, computeRunAlerts } from './alerts.mjs';
import { fmtCoarse, fmtDuration, fmtPct, fmtTokens, statusText } from './format.mjs';
import { emptyRun, foldEvents, foldUnits, settleUnits, summarize } from '../shared/state.mjs';
import { agentNames, edgeEnds, eventText, needsName, parentLabel } from './names.mjs';
import { unitRows } from './units.mjs';
import { activityLine, cardModel, chipGroups, followTarget, groupRuns, initialRun, limits, pickRun, runSignal, statusAt } from './office.mjs';

const RUN = 'team-aaaaaaaa-20261127T160000';
const T0 = Date.parse('2026-11-27T16:00:00Z');
let n = 0;
/** @param {number} sec @param {Record<string, unknown>} f */
const ev = (sec, f) => ({
  v: 1, ts: new Date(T0 + sec * 1000).toISOString(), event_id: `e${n++}`, run_id: RUN, session_id: 's', type: 'tool_call', agent: 'orchestrator',
  agent_id: null, role: null, stage: null, from_agent: null, to_agent: null, verdict_ref: null, verdict: null, metrics: null, ctx: null, source: null, summary: '', ...f,
});
const TH = { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 };

test('nodes never move: fixed slots first, new agents appended in order of appearance', () => {
  const early = layoutNodes([ev(0, { agent: 'Explore', stage: 1 })]);
  const later = layoutNodes([ev(0, { agent: 'Explore', stage: 1 }), ev(1, { agent: 'snidely', stage: 5 }), ev(2, { agent: 'mystery', stage: null })]);
  const pos = (l, name) => l.nodes.find((x) => x.name === name);
  for (const [name] of FIXED_NODES) assert.deepEqual(pos(later, name), pos(early, name), name);
  assert.deepEqual(pos(later, 'Explore'), pos(early, 'Explore'));
  assert.equal(pos(later, 'Explore').col, 1);
  assert.equal(pos(later, 'snidely').row, 6, 'below the six fixed review-stage nodes');
  assert.equal(pos(later, 'mystery').col, 7, 'no stage goes to Other');
});

test('lanes pair starts and ends by instance, and waiting runs to the next event', () => {
  const lanes = buildLanes([
    ev(0, { type: 'run_start' }),
    ev(1, { type: 'agent_start', agent: 'qa', agent_id: 'a' }),
    ev(2, { type: 'agent_start', agent: 'qa', agent_id: 'b' }),
    ev(3, { type: 'agent_end', agent: 'qa', agent_id: 'b' }),
    ev(4, { type: 'gate_reject', agent: 'qa' }),
    ev(5, { type: 'waiting' }),
    ev(9, { type: 'tool_call' }),
  ], ['orchestrator', 'qa']);
  assert.deepEqual(lanes.map((l) => l.agent), ['orchestrator', 'qa']);
  const qa = lanes[1];
  assert.deepEqual(qa.spans.map((s) => [s.start - T0, s.end === null ? null : s.end - T0]), [[1000, null], [2000, 3000]]);
  assert.deepEqual(qa.marks.map((m) => m.kind), ['reject']);
  const wait = lanes[0].spans.find((s) => s.kind === 'waiting');
  assert.equal(wait?.end - T0, 9000);
});

test('ticks land on round offsets from the start', () => {
  assert.deepEqual(niceTicks(T0, T0 + 60_500, 7).map((t) => t - T0), [10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
});

test('alerts', () => {
  const at = (sec) => T0 + sec * 1000;
  const cache = (hit, sec) => ev(sec, { type: 'cache_stats', agent: 'review', source: 'hook:SubagentStop', metrics: { tokens_in: 0, cache_read: 50_000 * hit, cache_write: 50_000 * (1 - hit), cache_hit: hit } });
  const cases = [
    ['quiet working agent is stuck', [ev(0, { type: 'agent_start', agent: 'senior' })], at(11 * 60), ['stuck:senior']],
    ['not yet stuck', [ev(0, { type: 'agent_start', agent: 'senior' })], at(9 * 60), []],
    ['orchestrator quiet while an agent works is fine', [ev(0, { type: 'run_start' }), ev(1, { type: 'agent_start', agent: 'qa' }), ev(11 * 60, { type: 'tool_call', agent: 'qa' })], at(12 * 60), []],
    ['waiting on you too long', [ev(0, { type: 'waiting' })], at(11 * 60), ['stuck:orchestrator']],
    ['repeated rejection', [ev(0, { type: 'gate_reject', agent: 'review' }), ev(1, { type: 'gate_reject', agent: 'review' })], at(2), ['rejects:review']],
    ['cache below floor', [cache(0.9, 0), cache(0.4, 1)], at(2), ['cache:review']],
    ['cache recovered', [cache(0.4, 0), cache(0.9, 1)], at(2), []],
    ['failed turn', [ev(0, { type: 'error', agent: 'qa', source: 'hook:StopFailure' })], at(1), ['error:qa']],
    ['ended run is never stuck', [ev(0, { type: 'agent_start', agent: 'senior' }), ev(1, { type: 'run_end' })], at(60 * 60), []],
  ];
  for (const [name, events, now, want] of cases) {
    const ids = computeAlerts(foldEvents(events, RUN), events, TH, now).map((a) => a.id);
    assert.deepEqual(ids, want, name);
  }
});

test('alerts per unit name the unit and judge its agents apart', () => {
  const at = (sec) => T0 + sec * 1000;
  const unit = (id, ticket) => ev(0, { type: 'unit', agent: null, agent_id: id, unit: { id, cmd: 'senior', ticket, label: null } });
  const base = [ev(0, { type: 'run_start' }), unit('A', '#1'), unit('B', '#2'), ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'A' }), ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'B' })];
  const cases = [
    ['the quiet senior is named by its unit', [ev(11 * 60, { agent: 'senior', agent_id: 'B' })], [['A:stuck:senior', '#1: senior no activity for 11m59s']]],
    ['a unit agent is quiet while its reviewer works', [
      ev(2, { type: 'link', agent: null, agent_id: 'R', parent_id: 'A' }), ev(2, { type: 'agent_start', agent: 'review', agent_id: 'R' }),
      ev(11 * 60, { agent: 'review', agent_id: 'R' }), ev(11 * 60, { agent: 'senior', agent_id: 'B' }),
    ], []],
  ];
  for (const [name, more, want] of cases) {
    const events = [...base, ...more];
    const got = computeRunAlerts(foldEvents(events, RUN), events, TH, at(12 * 60)).map((a) => [a.id, a.text]);
    assert.deepEqual(got, want, name);
  }
});

test('formatting', () => {
  assert.deepEqual([fmtTokens(850), fmtTokens(94_200), fmtTokens(1_250_000), fmtTokens(null)], ['850', '94k', '1.3M', '–']);
  assert.deepEqual([fmtDuration(45_000), fmtDuration(252_000), fmtDuration(3_900_000)], ['45s', '4m12s', '1h05m']);
  assert.equal(fmtPct(0.867), '87%');
  assert.deepEqual([fmtCoarse(30_000), fmtCoarse(12 * 60_000), fmtCoarse(4 * 3_600_000), fmtCoarse(3 * 86_400_000)], ['<1m', '12m', '4h', '3d']);
  assert.deepEqual([statusText('ended', true, 4 * 3_600_000), statusText('ended', true), statusText('running', false)], ['ended (quiet 4h)', 'ended (quiet)', 'running']);
});

const H = 3_600_000;
const unitEv = (id, ticket, cmd = 'senior') => ev(0, { type: 'unit', agent: null, agent_id: id, unit: { id, cmd, ticket, label: null } });

test('a quiet run stops stuck and waiting alerts and keeps reject, cache and error', () => {
  const cache = (hit, sec) => ev(sec, { type: 'cache_stats', agent: 'review', source: 'hook:SubagentStop', metrics: { tokens_in: 0, cache_read: 50_000 * hit, cache_write: 50_000 * (1 - hit), cache_hit: hit } });
  const cases = [
    ['working senior is stuck while the run is open', [ev(0, { type: 'agent_start', agent: 'senior' })], Infinity, ['stuck:senior']],
    ['working senior quiet 5h', [ev(0, { type: 'agent_start', agent: 'senior' })], 4 * H, []],
    ['blocked is stuck while open', [ev(0, { type: 'waiting' })], Infinity, ['stuck:orchestrator']],
    ['blocked and quiet', [ev(0, { type: 'waiting' })], 4 * H, []],
    ['rejects stay', [ev(0, { type: 'gate_reject', agent: 'review' }), ev(1, { type: 'gate_reject', agent: 'review' })], 4 * H, ['rejects:review']],
    ['error stays', [ev(0, { type: 'error', agent: 'qa', source: 'hook:StopFailure' })], 4 * H, ['error:qa']],
    ['cache stays', [cache(0.9, 0), cache(0.4, 1)], 4 * H, ['cache:review']],
  ];
  for (const [name, events, endMs, want] of cases) {
    const got = computeRunAlerts(foldEvents(events, RUN), events, TH, T0 + 5 * H, { endMs }).map((a) => a.id);
    assert.deepEqual(got, want, name);
  }
  const events = [ev(0, { type: 'run_start' }), unitEv('A', '#1'), unitEv('B', '#2'), ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'A' }), ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'B' }), ev(5 * H - 5, { agent: 'senior', agent_id: 'B' })];
  const now = T0 + 5 * H;
  const live = computeRunAlerts(foldEvents(events, RUN), events, TH, now, { endMs: 4 * H }).map((a) => a.id);
  assert.deepEqual(live, ['A:stuck:senior'], 'a unit silent inside a live run keeps its alert');
});

test('lanes group under the unit an agent resolves to at the moment shown', () => {
  const shape = (rows) => rows.map((r) => (r.kind === 'head' ? `# ${r.title}` : `${r.unit === 'main' ? 'main' : r.unit}:${r.lane.agent}`));
  const order = ['orchestrator', 'senior', 'review'];
  const plain = [ev(0, { type: 'run_start' }), ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'A' })];
  assert.deepEqual(shape(timelineRows(plain, order, foldEvents(plain, RUN))), ['main:orchestrator', 'main:senior'], 'no units: lanes only');

  const events = [
    ev(0, { type: 'run_start' }), unitEv('A', '#1'), unitEv('B', '#2'),
    ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'A' }),
    ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'B' }),
    ev(2, { type: 'agent_start', agent: 'review', agent_id: 'R' }),
    ev(3, { type: 'link', agent: null, agent_id: 'R', parent_id: 'A' }),
    ev(9, { type: 'run_end', agent: null }),
  ];
  const before = shape(timelineRows(events, order, foldEvents(events.slice(0, 6), RUN)));
  assert.deepEqual(before, ['# Run pipeline', 'main:orchestrator', 'main:review', '# #1 · senior', 'A:senior', '# #2 · senior', 'B:senior']);
  const after = timelineRows(events, order, foldEvents(events, RUN));
  assert.deepEqual(shape(after), ['# Run pipeline', 'main:orchestrator', '# #1 · senior', 'A:senior', 'A:review', '# #2 · senior', 'B:senior']);
  const senior = after.find((r) => r.kind === 'lane' && r.unit === 'B')?.lane;
  assert.equal(senior?.spans[0].end, T0 + 9000, 'an agent-less run_end closes unit spans');
});

test("parents written as subagent are named from the agent's own events", () => {
  const link = (f) => ev(5, { type: 'link', agent: null, agent_id: 'C', parent_id: 'P', from_agent: 'subagent', to_agent: 'review', summary: 'subagent started review (check the diff)', ...f });
  const names = agentNames([ev(0, { agent: 'foreman', agent_id: 'P' }), ev(1, { type: 'link', agent: null, agent_id: 'Q', to_agent: 'qa', from_agent: 'x' }), ev(2, { agent: 'subagent', agent_id: 'Z' })]);
  assert.deepEqual([names.get('P'), names.get('Q'), names.has('Z')], ['foreman', 'qa', false]);
  const links = { C: 'P', D: null, E: 'Z' };
  const handoffBack = ev(6, { type: 'handoff', agent: 'review', agent_id: 'C', from_agent: 'review', to_agent: null, summary: 'review → ?' });
  const handoffFwd = ev(6, { type: 'handoff', agent: 'review', agent_id: 'C', from_agent: 'subagent', to_agent: 'review', summary: 'subagent → review' });
  const cases = [
    ['named from another event of that id', link({}), 'foreman started review (check the diff)'],
    ['corrected prefix kept', link({ summary: 'corrected: subagent started review (x)' }), 'corrected: foreman started review (x)'],
    ['a real name is untouched', link({ from_agent: 'pm', summary: 'pm started review (x)' }), 'pm started review (x)'],
    ['unknown stays subagent', link({ parent_id: 'Z' }), 'subagent started review (check the diff)'],
    ['null parent is the orchestrator', link({ parent_id: null }), 'orchestrator started review (check the diff)'],
    ['forward handoff', handoffFwd, 'foreman → review'],
    ['back handoff with no named parent', handoffBack, 'review → foreman'],
  ];
  for (const [name, e, want] of cases) assert.equal(eventText(names, links, e), want, name);
  assert.deepEqual(edgeEnds(names, links, handoffBack), { from: 'review', to: 'foreman' });
  assert.equal(edgeEnds(names, links, ev(0)), null);
  assert.deepEqual([needsName(link({})), needsName(handoffBack), needsName(link({ from_agent: 'pm' })), needsName(ev(0))], [true, true, false, false]);
  assert.deepEqual([parentLabel(names, {}, 'X'), parentLabel(names, { X: null }, 'X'), parentLabel(names, { X: 'P' }, 'X'), parentLabel(names, { X: 'ffffffff-1' }, 'X')], ['parent not known yet', 'orchestrator', 'foreman', 'subagent ffffffff']);
});

/** @param {Record<string, unknown>} f */
const sum = (f) => ({ run_id: 'r', command: 'team', status: 'running', title: 't', ctx: {}, started: null, ended: null, quiet: false, last_ts: new Date(T0).toISOString(), events: 1, gates: { pass: 0, reject: 0, unknown: 0 }, errors: 0, tokens_total: 0, cache_hit: null, agents: {}, units: [], ...f });
const LIM = limits({ idleMinutes: 30, endAfterMinutes: 240 });
const ago = (ms) => new Date(T0 - ms).toISOString();

test('office status, groups and signals', () => {
  const cases = [
    ['stale running becomes idle', sum({}), T0 + H, { status: 'idle', quiet: false }],
    ['quiet past endMs even when the server said running', sum({}), T0 + 5 * H, { status: 'ended', quiet: true }],
    ['a real end is not quiet', sum({ status: 'ended', ended: ago(0) }), T0 + 9 * H, { status: 'ended', quiet: false }],
    ['server said ended with no end time', sum({ status: 'ended' }), T0 + 60_000, { status: 'idle', quiet: false }],
  ];
  for (const [name, s, now, want] of cases) assert.deepEqual(statusAt(s, now, LIM), want, name);

  const runs = [
    sum({ run_id: 'live1', last_ts: ago(2000) }), sum({ run_id: 'live2', last_ts: ago(1000), status: 'waiting' }),
    sum({ run_id: 'idle1', status: 'idle', last_ts: ago(H) }),
    ...Array.from({ length: 3 }, (_, i) => sum({ run_id: `end${i}`, status: 'ended', ended: ago(5 * H + i), last_ts: ago(5 * H + i) })),
  ];
  const g = groupRuns(runs, T0, LIM, 2);
  assert.deepEqual([g.live.map((r) => r.run.run_id), g.idle.map((r) => r.run.run_id), g.ended.map((r) => r.run.run_id), g.endedMore], [['live2', 'live1'], ['idle1'], ['end0', 'end1'], 1]);

  const unit = (f) => ({ id: 'u', cmd: 'senior', ticket: '#7', label: null, status: 'running', agents: {}, ...f });
  const signals = [
    ['error beats rejected beats blocked', sum({ agents: { a: 'blocked', b: 'rejected', c: 'error' } }), 'running', { level: 'critical', text: 'c failed' }],
    ['rejected', sum({ agents: { b: 'rejected', a: 'blocked' } }), 'running', { level: 'warn', text: 'b rejected' }],
    ['blocked dropped when ended', sum({ agents: { a: 'blocked' } }), 'ended', null],
    ['ended units are skipped', sum({ units: [unit({ status: 'ended', agents: { s: 'error' } })] }), 'running', null],
    ['ended unit agents in whole-run map are dropped', sum({ agents: { senior: 'error' }, units: [unit({ status: 'ended', agents: { senior: 'error' } })] }), 'running', null],
    ['live unit agent is listed once', sum({ agents: { senior: 'error' }, units: [unit({ agents: { senior: 'error' } })] }), 'running', { level: 'critical', text: '#7: senior failed' }],
    ['unit prefix, first 3 then +N', sum({ units: [unit({ agents: { a: 'blocked', b: 'blocked', c: 'blocked', d: 'blocked' } })] }), 'running', { level: 'warn', text: '#7: a, #7: b, #7: c +1 waiting on you' }],
  ];
  for (const [name, s, status, want] of signals) assert.deepEqual(runSignal(s, status), want, name);
});

test('run selection prefers live work and never a quiet-ended run', () => {
  const run = (run_id, f) => sum({ run_id, ...f });
  const live = run('live', { last_ts: ago(1000) });
  const newerIdle = run('idle', { status: 'idle', last_ts: ago(0) });
  const waiting = run('wait', { status: 'waiting', last_ts: ago(5000) });
  const real = run('real', { status: 'ended', ended: ago(20 * H), last_ts: ago(20 * H) });
  const quiet = run('quiet', { last_ts: ago(9 * H) });
  const now = T0 + 1;
  assert.deepEqual([
    pickRun([newerIdle, live], now, LIM), pickRun([newerIdle, waiting], now, LIM), pickRun([quiet, real], now, LIM), pickRun([quiet], now, LIM), pickRun([], now, LIM),
  ], ['live', 'wait', 'real', 'quiet', null]);

  assert.deepEqual([
    initialRun([live, newerIdle], now, LIM, 'live', true),
    initialRun([live, newerIdle], now, LIM, 'idle', true),
    initialRun([live, newerIdle], now, LIM, 'idle', false),
    initialRun([newerIdle, real], now, LIM, null, true),
  ], ['live', 'live', 'idle', 'idle']);

  const map = (...rs) => new Map(rs.map((r) => [r.run_id, r]));
  const e = (run_id, type) => ev(0, { run_id, type });
  assert.deepEqual([
    followTarget(map(live, newerIdle), 'idle', e('live', 'run_start'), now, LIM),
    followTarget(map(live, newerIdle), 'live', e('idle', 'tool_call'), now, LIM),
    followTarget(map(live, newerIdle), 'idle', e('live', 'tool_call'), now, LIM),
    followTarget(map(live, waiting), 'wait', e('live', 'tool_call'), now, LIM),
    followTarget(map(live), 'live', e('live', 'tool_call'), now, LIM),
  ], ['live', null, 'live', null, null]);
});

test('unit rows keep two seniors apart', () => {
  const events = [
    ev(0, { type: 'run_start' }), unitEv('A', '#1'), unitEv('B', '#2'),
    ev(0, { type: 'link', agent: null, agent_id: 'A', parent_id: 'P', from_agent: 'subagent', to_agent: 'senior' }),
    ev(1, { agent: 'foreman', agent_id: 'P' }),
    ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'A' }),
    ev(1, { type: 'agent_start', agent: 'senior', agent_id: 'B' }),
    ev(2, { type: 'agent_start', agent: 'qa', agent_id: 'Q' }), ev(2, { type: 'link', agent: null, agent_id: 'Q', parent_id: 'A' }),
    ev(3, { type: 'agent_start', agent: 'review', agent_id: 'R' }), ev(3, { type: 'link', agent: null, agent_id: 'R', parent_id: 'A' }),
    ev(4, { type: 'agent_end', agent: 'review', agent_id: 'R' }),
  ];
  const run = foldEvents(events, RUN);
  const units = foldUnits(run, events);
  const rows = unitRows(run, units, agentNames(events), T0 + 5000, 30 * 60_000);
  assert.deepEqual(rows.map((r) => [r.tag, r.status, r.parent, r.agents.map((a) => `${a.name}:${a.state}`)]), [
    ['#1', 'running', 'foreman', ['qa:working', 'senior:working', 'review:done']],
    ['#2', 'running', 'parent not known yet', ['senior:working']],
  ]);
  const quiet = unitRows(run, settleUnits(run, units, T0 + 6 * H, 4 * H), agentNames(events), T0 + 6 * H, 30 * 60_000);
  assert.deepEqual(quiet.map((r) => [r.status, r.quiet]), [['ended', true], ['ended', true]]);
  assert.equal(unitRows(emptyRun(RUN), {}, new Map(), 0, 1).length, 0);
});

test('the Office card lists started agents in pipeline order, grouped by unit, with the latest activity', () => {
  const events = [
    ev(0, { type: 'run_start', summary: 'team started' }),
    ev(1, { type: 'unit', agent: null, agent_id: 'A', unit: { id: 'A', cmd: 'senior', ticket: '#41', label: null } }),
    ev(2, { type: 'agent_start', agent: 'review', agent_id: 'R' }),
    ev(3, { type: 'agent_start', agent: 'senior', agent_id: 'A' }),
    ev(4, { type: 'agent_start', agent: 'qa', agent_id: 'Q' }),
    ev(5, { type: 'agent_end', agent: 'qa', agent_id: 'Q', summary: 'qa finished' }),
    ev(6, { type: 'tool_call', agent: 'senior', agent_id: 'A', summary: 'Read x' }),
  ];
  const run = foldEvents(events, RUN);
  const lim = limits(null);
  const now = T0 + 30_000;
  const summary = summarize(run, now, lim.idleMs, foldUnits(run, events));
  const names = (g) => g.chips.map((c) => `${c.glyph}${c.label}`);
  const groups = chipGroups(summary);
  assert.deepEqual(groups.map((g) => [g.tag, names(g)]), [[null, ['▶orchestrator', '▶review', '✓qa']], ['#41', ['▶senior']]]);
  assert.equal(activityLine(summary, now), 'qa finished · 25s ago', 'a tool call is not meaningful');
  const live = cardModel({ run: summary, ...statusAt(summary, now, lim), signal: null }, now);
  const ended = cardModel({ run: { ...summary, ended: summary.last_ts, status: 'ended' }, status: 'ended', quiet: false, signal: null }, now);
  assert.deepEqual([live.groups.length, ended.groups, ended.activity], [2, [], '']);
  const later = cardModel({ run: summary, ...statusAt(summary, now, lim), signal: null }, now + 1000);
  assert.equal(live.sig, later.sig, 'the per-second activity age does not rebuild the card');
  assert.notEqual(live.activity, later.activity, 'but the activity text still ticks');
});
