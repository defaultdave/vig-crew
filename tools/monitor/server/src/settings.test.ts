import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILE_ERROR, leavesOf, locate, save, viewOf, type SaveResult } from './settings.ts';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const BASE = {
  who: { login: 'me', teams: [], agents: [] },
  extra: { keepMe: [1, 2, 3] },
  state: { dir: '/s' },
  watch: { repos: ['a/b'], pollMinutes: { day: 5, night: 30 }, dayHours: { start: 8, end: 19 }, stalledHours: 24 },
  alerts: { idleMinutes: 15, chat: { adapter: 'slack-webhook', keychainItem: 'item-name' } },
  schedule: { tickSeconds: 60 },
};

/** A temp folder standing in for home, with a settings file in it. */
function fixture(content: unknown = BASE): { root: string; file: string; version: string; cleanup: () => void } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-set-')));
  const file = path.join(root, 'settings.json');
  fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
  const found = locate(file, root);
  assert.ok(found.ok);
  return { root, file, version: found.version, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (body: unknown, content: unknown = BASE): { result: SaveResult; file: string; root: string } => {
  const f = fixture(content);
  try {
    return { result: save(f.file, f.root, f.version, body, NOW, {}), file: f.file, root: f.root };
  } finally {
    f.cleanup();
  }
};

test('each field is checked by the settings rules, and the message lands on its group', () => {
  const ahead = (min: number): string => new Date(NOW.getTime() + min * 60_000).toISOString();
  const cases: [string, unknown, string | null][] = [
    ['poll day below 1', { watch: { pollMinutes: { day: 0 } } }, 'watch.pollMinutes'],
    ['poll night not a number', { watch: { pollMinutes: { night: '5' } } }, 'watch.pollMinutes'],
    ['poll shorter than the tick', { watch: { pollMinutes: { day: 0.5 } } }, 'watch.pollMinutes'],
    ['poll equal to the tick', { watch: { pollMinutes: { day: 1 } } }, null],
    ['day start after end', { watch: { dayHours: { start: 20 } } }, 'watch.dayHours'],
    ['day end past 24', { watch: { dayHours: { end: 25 } } }, 'watch.dayHours'],
    ['day start negative', { watch: { dayHours: { start: -1 } } }, 'watch.dayHours'],
    ['day hours 0 to 24', { watch: { dayHours: { start: 0, end: 24 } } }, null],
    ['stalled below 1', { watch: { stalledHours: 0 } } , 'watch.stalledHours'],
    ['stalled 1', { watch: { stalledHours: 1 } }, null],
    ['idle below 1', { alerts: { idleMinutes: 0 } }, 'alerts.idleMinutes'],
    ['idle a boolean', { alerts: { idleMinutes: true } }, 'alerts.idleMinutes'],
    ['fast poll in the past', { watch: { fastPollUntil: ahead(-1) } }, 'watch.fastPollUntil'],
    ['fast poll not a time', { watch: { fastPollUntil: 'soon' } }, 'watch.fastPollUntil'],
    ['fast poll over a day away', { watch: { fastPollUntil: ahead(24 * 60 + 1) } }, 'watch.fastPollUntil'],
    ['fast poll 30 minutes', { watch: { fastPollUntil: ahead(30) } }, null],
  ];
  for (const [name, body, bad] of cases) {
    const { result } = run(body);
    if (bad === null) assert.equal(result.status, 200, name);
    else {
      assert.equal(result.status, 400, name);
      assert.ok(result.status === 400 && bad in result.errors, `${name}: ${JSON.stringify(result)}`);
    }
  }
});

test('a body may name only allowlisted keys; any other key refuses the whole body', () => {
  const cases: [string, unknown][] = [
    ['a repo list', { watch: { repos: ['x/y'] } }],
    ['the login', { who: { login: 'you' } }],
    ['the tick', { schedule: { tickSeconds: 10 } }],
    ['an allowed key beside a refused one', { watch: { stalledHours: 5 }, state: { dir: '/x' } }],
    ['an object where a number belongs', { watch: { pollMinutes: 5 } }],
    ['a prototype key', JSON.parse('{"__proto__":{"x":1}}')],
    ['an empty body', {}],
    ['an array', []],
  ];
  for (const [name, body] of cases) {
    const parsed = leavesOf(body);
    assert.ok('error' in parsed, name);
    const { result, file } = run(body);
    assert.equal(result.status, 400, name);
    assert.ok(result.status === 400 && FILE_ERROR in result.errors, name);
    assert.ok(file);
  }
});

test('a write keeps every other key in its place, keeps the old file as .bak, and leaves no temp file', () => {
  const f = fixture();
  try {
    const before = fs.readFileSync(f.file, 'utf8');
    const out = save(f.file, f.root, f.version, { watch: { pollMinutes: { day: 7 }, fastPollUntil: new Date(NOW.getTime() + 600_000).toISOString() }, alerts: { idleMinutes: 20 } }, NOW, {});
    assert.equal(out.status, 200);
    const after = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.deepEqual(Object.keys(after), Object.keys(BASE), 'top-level order kept');
    assert.deepEqual(after.extra, BASE.extra, 'an unknown section survives');
    assert.deepEqual(after.who, BASE.who);
    assert.deepEqual(after.alerts.chat, BASE.alerts.chat);
    assert.deepEqual([after.watch.pollMinutes, after.alerts.idleMinutes], [{ day: 7, night: 30 }, 20]);
    assert.equal(fs.readFileSync(`${f.file}.bak`, 'utf8'), before, 'the previous file, byte for byte');
    assert.deepEqual(fs.readdirSync(f.root).sort(), ['settings.json', 'settings.json.bak']);
    assert.ok(fs.readFileSync(f.file, 'utf8').endsWith('\n'));

    // Clearing fast polling removes the key.
    const found = locate(f.file, f.root);
    assert.ok(found.ok);
    assert.equal(save(f.file, f.root, found.version, { watch: { fastPollUntil: null } }, NOW, {}).status, 200);
    assert.equal('fastPollUntil' in JSON.parse(fs.readFileSync(f.file, 'utf8')).watch, false);
  } finally {
    f.cleanup();
  }
});

test('half of a group the file leaves to its defaults is written out with the other half', () => {
  const { watch: _w, ...rest } = BASE;
  const f = fixture({ ...rest, watch: { repos: ['a/b'] } });
  try {
    assert.equal(save(f.file, f.root, f.version, { watch: { pollMinutes: { day: 9 } } }, NOW, {}).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).watch.pollMinutes, { day: 9, night: 30 });
  } finally {
    f.cleanup();
  }
});

test('a write against a file that changed since the page loaded it is refused with 409 and writes nothing', () => {
  const f = fixture();
  try {
    fs.writeFileSync(f.file, `${JSON.stringify({ ...BASE, alerts: { ...BASE.alerts, idleMinutes: 99 } }, null, 2)}\n`);
    const changed = fs.readFileSync(f.file, 'utf8');
    const out = save(f.file, f.root, f.version, { watch: { stalledHours: 5 } }, NOW, {});
    assert.equal(out.status, 409);
    assert.equal(fs.readFileSync(f.file, 'utf8'), changed);
    assert.equal(fs.existsSync(`${f.file}.bak`), false);
  } finally {
    f.cleanup();
  }
});

test('a symlinked file, a file outside the root and a missing file are refused', () => {
  const f = fixture();
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-set-')));
  try {
    const link = path.join(f.root, 'link.json');
    fs.symlinkSync(f.file, link);
    assert.equal(save(link, f.root, f.version, { watch: { stalledHours: 5 } }, NOW, {}).status, 403, 'symlink');
    assert.equal(save(f.file, other, f.version, { watch: { stalledHours: 5 } }, NOW, {}).status, 403, 'outside the root');
    assert.equal(save(path.join(f.root, 'nope.json'), f.root, f.version, { watch: { stalledHours: 5 } }, NOW, {}).status, 404, 'missing');
    assert.equal(viewOf(locate(link, f.root), link).ok, false);
  } finally {
    f.cleanup();
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('the view shows names and on/off only, and the editable values with defaults filled in', () => {
  const f = fixture();
  try {
    const view = viewOf(locate(f.file, f.root), f.file, { VIG_CREW_LABEL: 'my.tick' });
    assert.ok(view.ok);
    assert.equal(view.shown.alerts.chat?.keychainItem, 'item-name');
    assert.deepEqual(view.shown.features, { agent: false, box: false, testbed: false });
    assert.equal(view.shown.schedule.label, 'my.tick');
    assert.deepEqual(view.editable.watch.fastPollUntil, null);
    assert.equal(Object.keys(view.shown.alerts.chat ?? {}).length, 2, 'adapter and item name only');
  } finally {
    f.cleanup();
  }
});
