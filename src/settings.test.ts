import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSettings } from './settings.ts';

const example = JSON.parse(readFileSync(new URL('../settings.example.json', import.meta.url), 'utf8'));

test('the checked-in example parses', () => {
  assert.equal(parseSettings(example).who.login, 'your-github-login');
});

test('defaults fill poll and day hours', () => {
  const s = parseSettings({ who: { login: 'me' }, watch: { repos: ['a/b'] } });
  assert.deepEqual([s.who.teams, s.watch.pollMinutes, s.watch.dayHours], [[], { day: 5, night: 30 }, { start: 8, end: 19 }]);
});

test('every problem is reported at once', () => {
  const cases: [unknown, RegExp[]][] = [
    [{ who: {}, watch: { repos: [] } }, [/who.login/, /watch.repos/]],
    [{ who: { login: 'me', teams: ['nope'] }, watch: { repos: ['bad repo'] } }, [/who.teams/, /"bad repo"/]],
    [{ who: { login: 'me' }, watch: { repos: ['a/b'], pollMinutes: { day: 0, night: 5 }, dayHours: { start: 20, end: 8 } } }, [/pollMinutes/, /dayHours/]],
  ];
  for (const [input, patterns] of cases) {
    assert.throws(() => parseSettings(input), (e: Error) => patterns.every((p) => p.test(e.message)));
  }
});
