import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusalMessage } from './refusal.ts';
import type { Foreign, Refused } from './refusal.ts';

const other: Foreign = { label: 'vig-crew.tick', loaded: '/other/settings.json', mine: '/mine/settings.json' };

test('a refusal names the other job and gives commands that exist, never a flag the command lacks', () => {
  const table: [string, Refused, Foreign, string | null, RegExp[], RegExp[]][] = [
    ['install, default settings', 'install', other, null, [/not installed/, /polls with \/other\/settings\.json/, /install --force\./, /VIG_CREW_LABEL=<a name of your own> npm run schedule -- install$/], [/pass --force/]],
    ['install, settings given', 'install', other, '/mine/settings.json', [/install --force --settings \/mine\/settings\.json\./, /VIG_CREW_LABEL=<a name of your own> npm run schedule -- install --settings \/mine\/settings\.json$/], []],
    ['install, loaded job unreadable', 'install', { ...other, loaded: null }, null, [/settings that could not be read/], []],
    ['uninstall, readable', 'uninstall', other, null, [/not removed/, /polls with \/other\/settings\.json, not \/mine\/settings\.json/, /rerun with --settings \/other\/settings\.json \(or VIG_CREW_SETTINGS=\/other\/settings\.json\), or with --force/], [/VIG_CREW_LABEL/]],
    ['uninstall, unreadable', 'uninstall', { ...other, loaded: null }, null, [/rerun with --force/], [/--settings/, /VIG_CREW_LABEL/]],
    ['uninstall, path with a space', 'uninstall', { ...other, loaded: '/o t/s.json' }, null, [/--settings '\/o t\/s\.json'/], []],
  ];
  for (const [name, which, f, arg, has, hasNot] of table) {
    const m = refusalMessage(which, f, arg);
    for (const re of has) assert.match(m, re, name);
    for (const re of hasNot) assert.doesNotMatch(m, re, name);
  }
});
