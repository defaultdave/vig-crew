import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LABEL, jobNode, jobPath, labelFrom, loadedSettings, plist } from './launchd.ts';

test('the job runs a tick at the interval in settings, with each argument as its own string, escaped for XML', () => {
  const text = plist({ label: LABEL, node: '/usr/local/bin/node', script: '/repo/src/schedule/cli.ts', settingsPath: '/cfg/a&b/<settings>.json', stateDir: null, tickSeconds: 90, logDir: '/state/logs', path: '/opt/bin:/usr/bin' });
  assert.match(text, new RegExp(`<key>Label</key><string>${LABEL}</string>`));
  assert.match(text, /<array><string>\/usr\/local\/bin\/node<\/string><string>\/repo\/src\/schedule\/cli\.ts<\/string><string>tick<\/string><string>--settings<\/string><string>\/cfg\/a&amp;b\/&lt;settings&gt;\.json<\/string><\/array>/);
  assert.match(plist({ label: LABEL, node: '/n', script: '/s', settingsPath: '/c', stateDir: '/elsewhere', tickSeconds: 60, logDir: '/l', path: '/p' }), /<string>\/c<\/string><string>--state<\/string><string>\/elsewhere<\/string><\/array>/);
  assert.match(text, /<key>StartInterval<\/key><integer>90<\/integer>/);
  assert.match(text, /<key>PATH<\/key><string>\/opt\/bin:\/usr\/bin<\/string>/);
  assert.match(text, /<key>StandardOutPath<\/key><string>\/state\/logs\/tick\.log<\/string>/);
});

test("the job's PATH drops npm's project folders, and its node is the stable one first on that PATH", () => {
  const path = jobPath('/repo/node_modules/.bin:/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/opt/homebrew/bin');
  assert.equal(path, '/opt/homebrew/bin:/usr/bin');
  assert.equal(jobNode(path, (f) => f === '/opt/homebrew/bin/node' || f === '/usr/bin/node', '/cellar/25/node'), '/opt/homebrew/bin/node');
  assert.equal(jobNode(path, () => false, '/cellar/25/node'), '/cellar/25/node');
});

test('the label is the default unless VIG_CREW_LABEL names another, and it must be safe for a file name and launchctl', () => {
  const table: [string, string | undefined, string | 'throws'][] = [
    ['unset', undefined, LABEL],
    ['empty', '', LABEL],
    ['an override', 'vig-crew.rehearsal-1', 'vig-crew.rehearsal-1'],
    ['a slash', 'a/b', 'throws'],
    ['a space', 'a b', 'throws'],
    ['a leading dash', '-x', 'throws'],
    ['a leading dot', '.x', 'throws'],
    ['a path climb', '../x', 'throws'],
  ];
  for (const [name, env, want] of table) {
    if (want === 'throws') assert.throws(() => labelFrom(env), /not a usable label/, name);
    else assert.equal(labelFrom(env), want, name);
  }
});

test('the plist carries the label it is given', () => {
  assert.match(plist({ label: 'vig-crew.rehearsal', node: '/n', script: '/s', settingsPath: '/c', stateDir: null, tickSeconds: 60, logDir: '/l', path: '/p' }), /<key>Label<\/key><string>vig-crew\.rehearsal<\/string>/);
});

test('the loaded job\'s settings path is read from launchctl print output', () => {
  const printed = (args: string): string => `gui/501/x = {\n\tstate = waiting\n\targuments = {\n${args}\t}\n\tdomain = gui/501\n}`;
  const table: [string, string, string | null][] = [
    ['a tick job', printed('\t\t/n\n\t\t/s/cli.ts\n\t\ttick\n\t\t--settings\n\t\t/cfg/settings.json\n'), '/cfg/settings.json'],
    ['with --state after', printed('\t\t/n\n\t\t--settings\n\t\t/cfg/s.json\n\t\t--state\n\t\t/st\n'), '/cfg/s.json'],
    ['no --settings', printed('\t\t/n\n\t\ttick\n'), null],
    ['no arguments block', 'gui/501/x = {\n\tprogram = /bin/x\n}', null],
  ];
  for (const [name, text, want] of table) assert.equal(loadedSettings(text), want, name);
});
