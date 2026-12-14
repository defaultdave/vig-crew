import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from './config.ts';

test('endAfterMinutes defaults to 240, is read from server, and never sits below idleMinutes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-cfg-'));
  try {
    const cases: [string, Record<string, unknown>, number][] = [
      ['absent', {}, 240],
      ['set', { endAfterMinutes: 600 }, 600],
      ['below idle is raised to it', { endAfterMinutes: 10, idleMinutes: 30 }, 30],
      ['not a number', { endAfterMinutes: 'x' }, 240],
    ];
    for (const [name, server, want] of cases) {
      const file = path.join(dir, 'config.json');
      fs.writeFileSync(file, JSON.stringify({ server }));
      assert.equal(loadServerConfig(file, {}).endAfterMinutes, want, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the events folder is VIG_CREW_EVENTS, else monitor-events in VIG_CREW_STATE, else in ~/vig-crew-state', () => {
  const cases: [string, Record<string, string>, string][] = [
    ['explicit folder wins', { VIG_CREW_EVENTS: '/ev', VIG_CREW_STATE: '/st' }, '/ev'],
    ['state folder', { VIG_CREW_STATE: '/st' }, path.join('/st', 'monitor-events')],
    ['documented default', {}, path.join(os.homedir(), 'vig-crew-state', 'monitor-events')],
  ];
  for (const [name, env, want] of cases) assert.equal(loadServerConfig('/no/such/config.json', env).eventsDir, want, name);
});

test('the state folder, where desk.json is, is VIG_CREW_STATE, else ~/vig-crew-state, whatever the events folder is', () => {
  const cases: [string, Record<string, string>, string][] = [
    ['explicit', { VIG_CREW_STATE: '/st' }, '/st'],
    ['events folder set does not move it', { VIG_CREW_EVENTS: '/ev' }, path.join(os.homedir(), 'vig-crew-state')],
  ];
  for (const [name, env, want] of cases) assert.equal(loadServerConfig('/no/such/config.json', env).stateDir, want, name);
});
