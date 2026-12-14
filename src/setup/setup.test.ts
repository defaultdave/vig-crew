import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TRIES, runSetup } from './setup.ts';
import type { SetupIO } from './setup.ts';
import { QUESTIONS } from './questions.ts';
import type { Draft } from './questions.ts';
import { parseSettings, publishRoute } from '../settings.ts';
import type { Settings } from '../settings.ts';

const FILE: Draft = { who: { login: 'me' }, watch: { repos: ['o/r'] } };
const keepAll = (): string[] => QUESTIONS.map(() => '');

function harness(answers: (string | null)[], opts: { installed?: boolean; installFails?: boolean } = {}) {
  const said: string[] = [];
  const written: string[] = [];
  const installs: Settings[] = [];
  const queue = [...answers];
  const io: SetupIO = {
    ask: async () => (queue.length > 0 ? (queue.shift() ?? null) : null),
    say: (line) => said.push(line),
    writeSettings: (text) => written.push(text),
    install: (s) => {
      if (opts.installFails) throw new Error('launchctl bootstrap failed: 5');
      installs.push(s);
      return 'schedule installed';
    },
    installed: opts.installed ?? false,
    namedState: null,
  };
  return { run: (start: Draft = FILE) => runSetup(io, '/cfg/settings.json', start), said, written, installs };
}

test('Enter keeps every answer, writes the settings, and does not install the schedule unasked', async () => {
  const h = harness([...keepAll(), '', '']);
  assert.equal(await h.run(), 'written');
  assert.deepEqual(h.installs, []);
  const saved = JSON.parse(h.written[0] ?? '{}');
  assert.deepEqual([saved.who.login, saved.watch.repos, saved.watch.pollMinutes, saved.schedule], ['me', ['o/r'], { day: 5, night: 30 }, { tickSeconds: 60 }]);
  assert.ok(h.said.some((l) => /Not installed/.test(l)));
});

test('saying yes installs the schedule with the answers given', async () => {
  const answers = keepAll();
  answers[QUESTIONS.length - 1] = '120';
  const h = harness([...answers, 'y', 'y']);
  assert.equal(await h.run(), 'installed');
  assert.deepEqual(h.installs.map((s) => s.schedule.tickSeconds), [120]);
});

test('an answer it cannot use is asked again; input that ends or never gets it right writes nothing', async () => {
  const retried = harness(['not a login!', ...keepAll(), '', '']);
  assert.equal(await retried.run(), 'written');
  assert.ok(retried.said.some((l) => /Not used: a GitHub login/.test(l)));
  const rows: [string, (string | null)[], RegExp][] = [
    ['input ends', ['', null], /Stopped/],
    ['never right', [...Array.from({ length: MAX_TRIES }, () => 'not a login!'), ...keepAll(), '', ''], /Not used: a GitHub login/],
    ['owner says no to writing', [...keepAll(), 'n'], /Watching o\/r as me/],
  ];
  for (const [name, answers, seen] of rows) {
    const h = harness(answers);
    assert.equal(await h.run(), 'cancelled', name);
    assert.deepEqual(h.written, [], name);
    assert.ok(h.said.some((l) => seen.test(l)), name);
  }
});

test('a failed install keeps the written settings and says why', async () => {
  const h = harness([...keepAll(), '', 'yes'], { installFails: true });
  assert.equal(await h.run(), 'install_failed');
  assert.equal(h.written.length, 1);
  assert.ok(h.said.some((l) => /could not be installed: launchctl bootstrap failed/.test(l)));
});

test('Enter keeps a value already in the file exactly as it is, even one the question would not take as typed', async () => {
  const h = harness([...keepAll(), '', '']);
  assert.equal(await h.run({ ...FILE, who: { login: 'first.last' }, watch: { repos: ['o/r'], pollMinutes: { day: 2.5, night: 30 }, dayHours: { start: 7.5, end: 19 } }, extra: { keep: true } }), 'written');
  const saved = JSON.parse(h.written[0] ?? '{}');
  assert.deepEqual([saved.who.login, saved.watch.pollMinutes.day, saved.watch.dayHours, saved.extra], ['first.last', 2.5, { start: 7.5, end: 19 }, { keep: true }]);
});

test('setup says which state folder the job would use, and that a running schedule reads settings every tick', async () => {
  const h = harness([...keepAll(), '', ''], { installed: true });
  await h.run();
  assert.ok(h.said.some((l) => /reads settings on every tick/.test(l)));
  assert.ok(h.said.some((l) => /keep its state in .*vig-crew-state, from settings/.test(l)));
});

test('a login changed after agents were written is caught at Enter on the agents question, not at the end', async () => {
  const keep = keepAll();
  const loginAt = QUESTIONS.findIndex((q) => q.prompt.startsWith('Your GitHub login'));
  const agentsAt = QUESTIONS.findIndex((q) => q.prompt.startsWith('Coding agents'));
  const answers = [...keep.slice(0, agentsAt), '', 'bot@me2/app', ...keep.slice(agentsAt + 1), '', ''];
  answers[loginAt] = 'me2';
  const h = harness(answers);
  const start = { who: { login: 'me', agents: [{ login: 'bot', repos: ['me/app'] }] }, watch: { repos: ['o/r'] } };
  assert.equal(await h.run(start), 'written');
  assert.match(h.said.join('\n'), /me\/app: not owned by me2/);
  assert.deepEqual((JSON.parse(h.written[0] ?? '{}') as { who: { agents: unknown } }).who.agents, [{ login: 'bot', repos: ['me2/app'] }]);
});

test('a fresh setup with nothing about agents, box or testbed writes settings that load with all three off and every repo on the owner route', async () => {
  const answers = QUESTIONS.map((q) => (q.prompt.startsWith('Repos') ? 'o/r' : q.prompt.startsWith('Your GitHub') ? 'me' : q.prompt.startsWith('Coding agents') ? 'none' : ''));
  const h = harness([...answers, '', 'n'], {});
  assert.equal(await h.run({}), 'written');
  const saved = JSON.parse(h.written[0] ?? '{}');
  assert.equal('agent' in saved || 'box' in saved || 'testbed' in saved, false);
  const loaded = parseSettings(saved);
  assert.deepEqual([loaded.agent, loaded.box, loaded.testbed, publishRoute(loaded, 'o/r')], [null, null, null, 'owner']);
});
