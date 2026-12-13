import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { fixedPath, defaultPath } from '../settings.ts';
import { loadAgentConfig } from './config.ts';

const settings = (repo: string) => JSON.stringify({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] }, agent: { appConfig: '/c/app.conf', repo } });

test('settings come from the fixed path: VIG_CREW_SETTINGS and HOME cannot repoint the repo scope', () => {
  const saved = { s: process.env.VIG_CREW_SETTINGS, h: process.env.HOME };
  process.env.VIG_CREW_SETTINGS = '/evil/settings.json';
  process.env.HOME = '/evil';
  try {
    assert.equal(defaultPath(), '/evil/settings.json', 'control: the ordinary commands do follow it');
    assert.equal(fixedPath(), join(userInfo().homedir, '.config/vig-crew/settings.json'));
    const asked: string[] = [];
    const cfg = loadAgentConfig((p) => (asked.push(p), settings('me/app')), '/install');
    assert.deepEqual(asked, [fixedPath()]);
    assert.deepEqual(cfg, { repo: 'me/app', appConfig: '/c/app.conf', outbox: '/s/agent-outbox', runRoot: '/install/run' });
  } finally {
    for (const [k, v] of [['VIG_CREW_SETTINGS', saved.s], ['HOME', saved.h]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('no agent section is a clear refusal', () => {
  assert.throws(() => loadAgentConfig(() => JSON.stringify({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] } })), /no "agent" section/);
});
