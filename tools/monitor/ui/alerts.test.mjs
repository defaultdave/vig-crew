import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAlerts } from './alerts.mjs';
import { emptyRun } from '../shared/state.mjs';

const th = { stuckMinutes: 10, rejectRepeat: 3, cacheHitFloor: 0.6 };
const call = (agent, agent_id, cache_hit, event_id) => ({ type: 'cache_stats', agent, agent_id, event_id, metrics: { cache_hit, tokens_in: 30_000 } });
const stats = (cache_hit) => [call('orchestrator', null, 0.9, 'e0'), call('orchestrator', null, cache_hit, 'e1')];

test('cache alert agrees with the rounded percentages it prints', () => {
  for (const [hit, raised] of [[0.596, false], [0.59, true]]) {
    const out = computeAlerts(emptyRun('r'), stats(hit), th, Date.now()).filter((a) => a.kind === 'cache');
    assert.equal(out.length, raised ? 1 : 0, String(hit));
  }
});

test('cache alert is judged per agent instance, and an orchestrator first call never alerts', () => {
  const cases = [
    ['new workflow agent low, other one high earlier: no "was" from another agent', [call('workflow-subagent', 'a1', 0.9, 'e1'), call('workflow-subagent', 'a2', 0.48, 'e2')], ['workflow-subagent (a2) cache hit 48%, floor 60%']],
    ['subagent whole-run total above floor', [call('workflow-subagent', 'a1', 0.9, 'e1')], []],
    ['same workflow agent drops', [call('workflow-subagent', 'a1', 0.9, 'e1'), call('workflow-subagent', 'a2', 0.8, 'e2'), call('workflow-subagent', 'a1', 0.48, 'e3')], ['workflow-subagent (a1) cache hit 48% (was 90%), floor 60%']],
    ['subagent single whole-run total below floor, no "was"', [call('senior', 's1', 0.3, 'e1')], ['senior cache hit 30%, floor 60%']],
    ['orchestrator first call low', [call('orchestrator', null, 0.3, 'e1')], []],
    ['no id: keyed by name', [call('senior', null, 0.9, 'e1'), call('senior', null, 0.4, 'e2')], ['senior cache hit 40% (was 90%), floor 60%']],
  ];
  for (const [name, events, texts] of cases) {
    const out = computeAlerts(emptyRun('r'), events, th, Date.now()).filter((a) => a.kind === 'cache');
    assert.deepEqual(out.map((a) => a.text), texts, name);
  }
});

test('cache alert ids differ per instance', () => {
  const events = [call('workflow-subagent', 'a1', 0.9, 'e1'), call('workflow-subagent', 'a1', 0.4, 'e2'), call('workflow-subagent', 'a2', 0.9, 'e3'), call('workflow-subagent', 'a2', 0.4, 'e4')];
  const out = computeAlerts(emptyRun('r'), events, th, Date.now()).filter((a) => a.kind === 'cache');
  assert.deepEqual(out.map((a) => a.id).sort(), ['cache:a1', 'cache:a2']);
});
