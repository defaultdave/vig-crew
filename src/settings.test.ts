import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseSettings, publishRoute } from './settings.ts';

const example = JSON.parse(readFileSync(new URL('../settings.example.json', import.meta.url), 'utf8'));

test('the checked-in example parses', () => {
  assert.equal(parseSettings(example).who.login, 'your-github-login');
});

test('defaults fill poll and day hours', () => {
  const s = parseSettings({ who: { login: 'me' }, state: { dir: '~/somewhere' }, watch: { repos: ['a/b'] } });
  assert.equal(s.state.dir, join(homedir(), 'somewhere'));
  assert.deepEqual([s.who.agents, s.who.teams, s.watch.pollMinutes, s.watch.dayHours, s.watch.stalledHours, s.alerts, s.schedule, s.baseline], [[], [], { day: 5, night: 30 }, { start: 8, end: 19 }, 24, { idleMinutes: 15, chat: null }, { tickSeconds: 60 }, { windowDays: 28 }]);
  assert.equal(s.agent, null);
});

test('every problem is reported at once', () => {
  const cases: [unknown, RegExp[]][] = [
    [{ who: {}, watch: { repos: [] } }, [/who.login/, /state.dir/, /watch.repos/]],
    [{ who: { login: 'me', teams: ['nope'] }, watch: { repos: ['bad repo'] } }, [/who.teams/, /"bad repo"/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'], pollMinutes: { day: 0, night: 5 }, dayHours: { start: 20, end: 8 }, stalledHours: 0 } }, [/pollMinutes/, /dayHours/, /stalledHours/]],
    // Wrong types that JavaScript would coerce into passing: a boolean, a numeric string, a one-item array, a nested list.
    // A chat route must name the one adapter there is and a plain keychain item name: it reaches a command line.
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, alerts: { idleMinutes: 0, chat: { adapter: 'slack-webhook', keychainItem: '-w; id' } } }, [/alerts.idleMinutes/, /alerts.chat/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, alerts: { chat: { adapter: 'email', keychainItem: 'x' } } }, [/alerts.chat/]],
    [{ who: { login: 'Me', agents: ['bare', { login: 'x y', repos: ['me/a'] }, { login: 'bot', repos: [] }, { login: 'bot', repos: ['me/a', 'other/b'] }] }, watch: { repos: ['a/b'] } }, [/"bare" needs a login/, /"x y".*needs a login/, /"repos":\[\]\} needs repos/, /not owned by who.login/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, schedule: { tickSeconds: 5 } }, [/schedule.tickSeconds/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'], pollMinutes: { day: 1, night: 30 } }, schedule: { tickSeconds: 90 } }, [/schedule.tickSeconds: no longer than the shortest poll interval/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, schedule: { tickSeconds: 60.5 } }, [/schedule.tickSeconds/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, baseline: { windowDays: 0 } }, [/baseline.windowDays/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, baseline: { windowDays: 2.5 } }, [/baseline.windowDays/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, agent: { repo: 'a/b' } }, [/agent/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, agent: { appConfig: '~/x', repo: 'not a repo' } }, [/agent/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, agent: { appConfig: '~/x', repo: 'a/b', branchPrefix: 'claude' } }, [/branchPrefix/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, agent: { appConfig: '~/x', repo: 'a/b', branchPrefix: 'claude/' } }, [/branchPrefix.*own sessions/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'] }, agent: { appConfig: '~/x', repo: 'a/b', branchPrefix: '' } }, [/branchPrefix/]],
    [{ who: { login: 'me', teams: [['o/t']] }, watch: { repos: [['a/b']], pollMinutes: { day: '5', night: 5 }, dayHours: { start: [8], end: 19 }, stalledHours: true } }, [/who.teams/, /watch.repos/, /pollMinutes/, /dayHours/, /stalledHours/]],
  ];
  for (const [input, patterns] of cases) {
    assert.throws(() => parseSettings(input), (e: Error) => patterns.every((p) => p.test(e.message)));
  }
});

test('the agent section: the example parses with ~ expanded, and it can be left out', () => {
  const s = parseSettings(example);
  assert.deepEqual(s.agent, { appConfig: join(homedir(), '.config/example-agents/app.conf'), repo: 'your-org/your-app', repos: ['your-org/your-app'], branchPrefix: 'agent/' });
  assert.equal(s.testbed, null);
  assert.equal(parseSettings({ ...example, agent: null }).agent, null);
});

test('agent entries keep their spelling and repos, whatever the case of the owner', () => {
  const agents = [{ login: 'app/helper', repos: ['Me/a'] }, { login: 'other[bot]', repos: ['me/a', 'me/b'] }];
  assert.deepEqual(parseSettings({ who: { login: 'me', agents }, state: { dir: '/s' }, watch: { repos: ['a/b'] } }).who.agents, agents);
});

const bed = (over: Record<string, unknown> = {}, testbed: unknown = { mine: 'me/mine', theirs: 'me/theirs' }) => ({
  who: { login: 'Me', agents: [{ login: 'crew-app', repos: ['me/mine'] }] },
  state: { dir: '/s' },
  watch: { repos: ['me/mine', 'me/theirs'] },
  agent: { appConfig: '/c/app.conf', repo: 'me/home', repos: ['me/mine', 'ME/theirs', 'me/home'] },
  testbed,
  ...over,
});

test('agent.repos: the default repo comes first, repeats go, and each repo must be the owner\'s', () => {
  assert.deepEqual(parseSettings(bed()).agent?.repos, ['me/home', 'me/mine', 'ME/theirs']);
  assert.throws(() => parseSettings(bed({ agent: { appConfig: '/c', repo: 'me/home', repos: ['other/x'] } })), /agent.repos: other\/x is not owned by who.login/);
  assert.throws(() => parseSettings(bed({ agent: { appConfig: '/c', repo: 'me/home', repos: 'me/x' } })), /agent.repos: list/);
  // One installation covers one account: with a list, agent.repo must share the owner of every entry.
  assert.throws(() => parseSettings(bed({ agent: { appConfig: '/c', repo: 'your-org/app', repos: ['me/mine'] }, testbed: null })), /agent.repos: me\/mine is not owned by your-org, the owner of agent.repo/);
  assert.deepEqual(parseSettings(bed({ agent: { appConfig: '/c', repo: 'ME/home', repos: ['me/mine'] }, testbed: null })).agent?.repos, ['ME/home', 'me/mine']);
  assert.equal(parseSettings({ ...example, agent: { appConfig: '~/x', repo: 'your-org/your-app' } }).agent?.repos.length, 1, 'no list, no owner rule');
});

test('testbed: two repos, both allowed for the agent and watched, one the App counts as the owner\'s and one not', () => {
  assert.deepEqual(parseSettings(bed()).testbed, { mine: 'me/mine', theirs: 'me/theirs', app: null, launcher: null });
  assert.equal(parseSettings(bed({}, { mine: 'me/mine', theirs: 'me/theirs', launcher: '~/x/agent-git' })).testbed?.launcher, join(homedir(), 'x/agent-git'));
  assert.equal(parseSettings(bed({}, null)).testbed, null);
  assert.equal(parseSettings(bed({}, { mine: 'me/mine', theirs: 'me/theirs', app: 'app/CREW-app' })).testbed?.app, 'app/CREW-app');
  const two = { who: { login: 'me', agents: [{ login: 'crew-app', repos: ['me/mine'] }, { login: 'other-app', repos: ['me/theirs'] }] } };
  assert.equal(parseSettings(bed(two, { mine: 'me/mine', theirs: 'me/theirs', app: 'crew-app' })).testbed?.theirs, 'me/theirs', 'another agent may list theirs when testbed.app names the App');
  assert.throws(() => parseSettings(bed(two, { mine: 'me/mine', theirs: 'me/theirs' })), /testbed.theirs: must be a repo where who.agents does not list/, 'with no testbed.app, any entry counts');
  assert.throws(() => parseSettings(bed({ who: { login: 'me', agents: [{ login: 'crew-app', repos: ['me/mine', 'me/theirs'] }] } }, { mine: 'me/mine', theirs: 'me/theirs', app: 'crew-app' })), /testbed.theirs/);
  const cases: [Record<string, unknown>, unknown, RegExp][] = [
    [{}, { mine: 'me/mine' }, /testbed: \{ "mine"/],
    [{}, { mine: 'me/mine', theirs: 'me/mine' }, /two different repos/],
    [{ agent: { appConfig: '/c', repo: 'me/home', repos: ['me/mine'] } }, { mine: 'me/mine', theirs: 'me/theirs' }, /testbed.theirs: me\/theirs must be in agent.repos/],
    [{ watch: { repos: ['me/mine'] } }, { mine: 'me/mine', theirs: 'me/theirs' }, /testbed.theirs: me\/theirs must be in watch.repos/],
    [{}, { mine: 'me/theirs', theirs: 'me/mine' }, /testbed.mine: must be a repo where who.agents lists[\s\S]*testbed.theirs: must be a repo where who.agents does not/],
    [{ who: { login: 'me' } }, { mine: 'me/mine', theirs: 'me/theirs' }, /testbed.mine: must be a repo where who.agents lists/],
    [{}, { mine: 'me/mine', theirs: 'me/theirs', launcher: 'bin/agent-git' }, /testbed.launcher/],
    [{ who: { login: 'me', agents: [{ login: 'crew-app', repos: ['me/theirs'] }, { login: 'other-app', repos: ['me/mine'] }] } }, { mine: 'me/mine', theirs: 'me/home', app: 'crew-app' }, /testbed.mine: must be a repo where who.agents lists the App \(crew-app\)/],
    [{}, { mine: 'me/mine', theirs: 'me/theirs', app: 'nobody' }, /testbed.app: a login that who.agents lists/],
    [{ agent: null }, { mine: 'me/mine', theirs: 'me/theirs' }, /testbed: needs the "agent" section/],
  ];
  for (const [over, testbed, re] of cases) assert.throws(() => parseSettings(bed(over, testbed)), re, JSON.stringify(testbed));
});

test('publishRoute: the App route only for a repo in agent.repos', () => {
  const base = { who: { login: 'me' }, state: { dir: '~/s' }, watch: { repos: ['me/a'] } };
  const withApp = parseSettings({ ...base, agent: { appConfig: '~/app.conf', repo: 'me/a', repos: ['me/b'] } });
  const cases: [string, ReturnType<typeof parseSettings>, string, 'app' | 'owner'][] = [
    ['no agent section', parseSettings(base), 'me/a', 'owner'],
    ['the default repo', withApp, 'me/a', 'app'],
    ['a listed repo', withApp, 'me/b', 'app'],
    ['a listed repo, other case', withApp, 'Me/B', 'app'],
    ['an unlisted repo', withApp, 'team/c', 'owner'],
  ];
  for (const [name, settings, repo, want] of cases) assert.equal(publishRoute(settings, repo), want, name);
});

const withBox = (box: unknown) => parseSettings({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] }, box });

test('the box section: left out is null, the example parses with ~ expanded, an empty one takes the defaults', () => {
  assert.equal(withBox(undefined).box, null);
  assert.equal(parseSettings(example).box?.workDir, join(homedir(), 'vig-box-work'));
  assert.deepEqual(withBox({}).box, { profile: 'vig-box', colima: '/opt/homebrew/bin/colima', docker: '/usr/local/bin/docker', colimaVersion: '0.10.3', workDir: join(homedir(), 'vig-box-work'), minFreeDiskGB: 10, cpus: 1, memoryMB: 1024, pids: 256, shmMB: 512, wallSeconds: 600 });
});

test('the box section refuses the default profile, relative paths and non-whole limits', () => {
  const cases: [unknown, RegExp][] = [
    [{ profile: 'default' }, /box.profile/],
    [{ profile: 'Has Space' }, /box.profile/],
    [{ colima: 'colima' }, /box.colima/],
    [{ docker: 5 }, /box.docker/],
    [{ colimaVersion: 'latest' }, /box.colimaVersion/],
    [{ workDir: 'relative/dir' }, /box.workDir/],
    [{ workDir: '~/Library/Application Support/vig-box' }, /box.workDir/],
    [{ workDir: '/work/a+b' }, /box.workDir/],
    [{ wallSeconds: 0 }, /box.wallSeconds/],
    [{ memoryMB: 1.5 }, /box.memoryMB/],
    [{ pids: '256' }, /box.pids/],
    ['yes', /box/],
  ];
  for (const [box, pattern] of cases) assert.throws(() => withBox(box), pattern);
});

test('watch.fastPollUntil is an ISO time with a zone, kept when set and absent otherwise; an expired one is fine', () => {
  const base = { who: { login: 'me' }, state: { dir: '/s' } };
  const watch = (extra: object) => ({ ...base, watch: { repos: ['a/b'], ...extra } });
  assert.equal('fastPollUntil' in parseSettings(watch({})).watch, false);
  assert.equal(parseSettings(watch({ fastPollUntil: '2020-01-01T00:00:00Z' })).watch.fastPollUntil, '2020-01-01T00:00:00Z');
  for (const bad of ['soon', '2026-12-14', '2026-12-14T10:00:00', 5, ['2026-12-14T10:00:00Z']]) assert.throws(() => parseSettings(watch({ fastPollUntil: bad })), /watch.fastPollUntil/, String(bad));
});
