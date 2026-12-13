import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LABEL, jobNode, jobPath, plist } from './launchd.ts';

test('the job runs a tick at the interval in settings, with each argument as its own string, escaped for XML', () => {
  const text = plist({ node: '/usr/local/bin/node', script: '/repo/src/schedule/cli.ts', settingsPath: '/home/a&b/<settings>.json', stateDir: null, tickSeconds: 90, logDir: '/state/logs', path: '/opt/bin:/usr/bin' });
  assert.match(text, new RegExp(`<key>Label</key><string>${LABEL}</string>`));
  assert.match(text, /<array><string>\/usr\/local\/bin\/node<\/string><string>\/repo\/src\/schedule\/cli\.ts<\/string><string>tick<\/string><string>--settings<\/string><string>\/home\/a&amp;b\/&lt;settings&gt;\.json<\/string><\/array>/);
  assert.match(plist({ node: '/n', script: '/s', settingsPath: '/c', stateDir: '/elsewhere', tickSeconds: 60, logDir: '/l', path: '/p' }), /<string>\/c<\/string><string>--state<\/string><string>\/elsewhere<\/string><\/array>/);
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
