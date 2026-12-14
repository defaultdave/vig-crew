import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentOrder, checkTrace, fixRounds, readTrace, replay, type TraceEvent, type TraceSpec } from './trace.ts';

const trace = readTrace(new URL('./fixtures/traces/senior-loop.jsonl', import.meta.url));
const spec: TraceSpec = { order: ['senior', 'review', 'senior', 'review'], fixer: 'senior', maxFixRounds: 2, ended: true };
const withEvent = (type: string, agent: string, summary: string): TraceEvent[] => [...trace.slice(0, -1), { type, agent, summary, run_id: trace[0]?.run_id ?? '' }, ...trace.slice(-1)];

test('the recorded senior loop keeps its shape', () => {
  assert.deepEqual(checkTrace(trace, spec), []);
  assert.deepEqual(agentOrder(trace), spec.order);
  assert.equal(fixRounds(trace, 'senior'), 1);
});

test('the monitor folds the recorded run to what happened', () => {
  const run = replay(trace);
  assert.deepEqual(Object.keys(run.agents), ['orchestrator', 'senior', 'review']);
  assert.deepEqual([run.agents.senior?.runs, run.agents.review?.runs, run.agents.review?.outcome], [2, 2, 'pass']);
  assert.deepEqual(run.gates, { pass: 1, reject: 1, unknown: 0 });
  assert.equal(run.errors, 0);
  assert.notEqual(run.ended, null);
});

test('a trace that breaks the shape is caught', () => {
  const extraRounds = [...trace.slice(0, -1), ...['senior', 'senior'].map((agent) => ({ type: 'agent_start', agent, summary: '', run_id: trace[0]?.run_id ?? '' })), ...trace.slice(-1)];
  const cases: [string, TraceEvent[], TraceSpec, string[]][] = [
    ['extra fix rounds', extraRounds, { ...spec, order: [...spec.order, 'senior', 'senior'] }, ['senior took 3 fix rounds, the cap is 2']],
    ['wrong order', trace, { ...spec, order: ['review', 'senior'] }, ['agents ran senior > review > senior > review, wanted review > senior']],
    ['a gh call', withEvent('tool_call', 'senior', 'Bash: git, gh'), spec, ['published: Bash: git, gh']],
    ['an agent-git push', withEvent('tool_call', 'senior', 'Bash: agent-git'), spec, ['published: Bash: agent-git']],
    ['agent-git among other programs', withEvent('tool_call', 'senior', 'Bash: git, agent-git'), spec, ['published: Bash: git, agent-git']],
    ['a push named in a summary', withEvent('tool_call', 'senior', 'Bash: git push'), spec, ['published: Bash: git push']],
    ['a run cut off', trace.slice(0, -1), spec, ['the run never ended']],
  ];
  for (const [name, events, s, want] of cases) assert.deepEqual(checkTrace(events, s), want, name);
});
