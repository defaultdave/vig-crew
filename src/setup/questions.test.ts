import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finish, getIn, parseCount, parseHours, parseList, parseYes, QUESTIONS, setIn, startingDraft } from './questions.ts';
import type { Draft } from './questions.ts';

const ask = (prompt: string) => {
  const q = QUESTIONS.find((x) => x.prompt.startsWith(prompt));
  assert.ok(q, prompt);
  return q;
};

test('answers are read as lists, whole numbers, hours and yes or no, and refused when they are not', () => {
  assert.deepEqual([parseList('a/b, c/d e/f'), parseList('none'), parseList('-')], [['a/b', 'c/d', 'e/f'], [], []]);
  assert.deepEqual([parseCount(' 5 ', 1), parseCount('2.5', 1), parseHours('8 - 19'), parseHours('7.5-19'), parseYes('', false), parseYes('YES', false), parseYes('n', true)], [5, 2.5, { start: 8, end: 19 }, { start: 7.5, end: 19 }, false, true, false]);
  for (const bad of [() => parseCount('0', 1), () => parseCount('2.5', 1, true), () => parseCount('5m', 1), () => parseHours('19-8'), () => parseHours('8-25'), () => parseHours('eight'), () => parseYes('maybe', true)]) assert.throws(bad);
});

test('each question refuses an answer settings would refuse', () => {
  const rows: [string, string][] = [
    ['Your GitHub login', 'not a login!'],
    ['Teams', 'just-a-name'],
    ['Coding agents', 'helper'],
    ['Coding agents', 'helper@me/a+nope'],
    ['Coding agents', 'bad name@me/a'],
    ['Repos', 'none'],
    ['Repos', 'a/b, nope'],
    ['State folder', ' '],
    ['Keychain item', '-w; id'],
    ['Seconds between', '5'],
    ['Seconds between', '61.5'],
  ];
  for (const [prompt, answer] of rows) assert.throws(() => ask(prompt).apply({}, answer), `${prompt}: ${answer}`);
  assert.throws(() => ask('Seconds between').apply({ watch: { pollMinutes: { day: 1, night: 30 } } }, '90'), /no longer than the shortest poll interval, 60 seconds/);
  assert.throws(() => ask('Coding agents').apply({ who: { login: 'me' } }, 'bot@other-org/app'), /not owned by me/);
  assert.deepEqual(getIn(ask('Coding agents').apply({ who: { login: 'me' } }, 'bot@Me/app'), ['who', 'agents']), [{ login: 'bot', repos: ['Me/app'] }]);
  assert.deepEqual(ask('Your GitHub login').apply({}, 'jdoe_acme'), { who: { login: 'jdoe_acme' } });
});

test('answers are stored where settings read them, other keys are kept, and the draft is not changed', () => {
  const start: Draft = { mine: 1, alerts: { idleMinutes: 15, chat: { adapter: 'slack-webhook', keychainItem: 'old' } } };
  let d = start;
  const answers: [string, string][] = [
    ['Your GitHub login', 'octo-cat'],
    ['Teams', 'none'],
    ['Coding agents', 'app/helper@octo-cat/a+octo-cat/b, other[bot]@octo-cat/c'],
    ['Repos', 'o/a, o/b'],
    ['State folder', '~/state'],
    ['Minutes between polls in day', '2'],
    ['Minutes between polls outside', '45'],
    ['Day hours', '9-17'],
    ['Keychain item', 'none'],
    ['Seconds between', '120'],
  ];
  for (const [prompt, answer] of answers) d = ask(prompt).apply(d, answer);
  const s = finish(d);
  assert.deepEqual([s.who, s.watch.repos, s.watch.pollMinutes.day, s.watch.dayHours, s.alerts.chat, s.schedule.tickSeconds, d.mine], [{ login: 'octo-cat', teams: [], agents: [{ login: 'app/helper', repos: ['octo-cat/a', 'octo-cat/b'] }, { login: 'other[bot]', repos: ['octo-cat/c'] }] }, ['o/a', 'o/b'], 2, { start: 9, end: 17 }, null, 120, 1]);
  assert.deepEqual(start.alerts, { idleMinutes: 15, chat: { adapter: 'slack-webhook', keychainItem: 'old' } });
  assert.deepEqual(setIn({ a: 1 }, ['b', 'c'], 2), { a: 1, b: { c: 2 } });
});

test('current answers come from the settings file, then defaults, and gh login only fills a missing login', () => {
  const file = { who: { login: 'me', teams: ['o/t'], agents: [{ login: 'h', repos: ['me/a', 'me/b'] }] }, watch: { repos: ['o/r'], dayHours: { start: 7, end: 18 } }, alerts: { chat: { adapter: 'slack-webhook', keychainItem: 'k' } } };
  const d = startingDraft(file, 'gh-login');
  const shown = ['Your GitHub login', 'Teams', 'Coding agents', 'Repos', 'State folder', 'Day hours', 'Keychain item', 'Seconds between'].map((p) => ask(p).current(d));
  assert.deepEqual(shown, ['me', 'o/t', 'h@me/a+me/b', 'o/r', '~/vig-crew-state', '7-18', 'k', '60']);
  assert.equal(ask('Your GitHub login').current(startingDraft(null, 'gh-login')), 'gh-login');
  assert.equal(ask('Repos').current(startingDraft(null, null)), '');
});
