import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAlerts } from './alerts.mjs';
import { emptyRun } from '../shared/state.mjs';

const th = { stuckMinutes: 10, rejectRepeat: 3, cacheHitFloor: 0.6 };
const stats = (cache_hit) => [{ type: 'cache_stats', agent: 'orchestrator', event_id: 'e1', metrics: { cache_hit, tokens_in: 30_000 } }];

test('cache alert agrees with the rounded percentages it prints', () => {
  for (const [hit, raised] of [[0.596, false], [0.59, true]]) {
    const out = computeAlerts(emptyRun('r'), stats(hit), th, Date.now()).filter((a) => a.kind === 'cache');
    assert.equal(out.length, raised ? 1 : 0, String(hit));
  }
});
