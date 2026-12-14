import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForeignJobError, agentFile, installJob, uninstallJob } from './install.ts';
import type { Ctl } from './install.ts';
import type { Job } from './launchd.ts';

/** A launchd that holds jobs in memory: `loaded` maps a target to the settings file its job polls with. */
function fake(loaded: Record<string, string> = {}): { ctl: Ctl; calls: string[][]; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'vig-crew-install-'));
  const calls: string[][] = [];
  const ctl: Ctl = {
    uid: 501,
    agentsDir: join(dir, 'agents'),
    launchctl: (args) => {
      calls.push(args);
      if (args[0] === 'print') {
        const s = loaded[args[1] ?? ''];
        return s === undefined ? { ok: false, said: 'Could not find service' } : { ok: true, said: `x = {\n\targuments = {\n\t\t/n\n\t\ttick\n\t\t--settings\n\t\t${s}\n\t}\n}` };
      }
      return { ok: true, said: '' };
    },
  };
  return { ctl, calls, dir };
}

const job = (dir: string, label = 'vig-crew.tick'): Job => ({ label, node: '/n', script: '/s', settingsPath: '/mine/settings.json', stateDir: null, logDir: join(dir, 'logs'), tickSeconds: 60, path: '/p' });
const mutating = (calls: string[][]): string[] => calls.filter((c) => c[0] !== 'print').map((c) => c.join(' '));

test('install replaces a loaded job that polls with the same settings, and writes the plist under its label', () => {
  const { ctl, calls, dir } = fake({ 'gui/501/vig-crew.tick': '/mine/settings.json' });
  installJob(job(dir), false, ctl);
  assert.deepEqual(mutating(calls), ['bootout gui/501/vig-crew.tick', `bootstrap gui/501 ${agentFile('vig-crew.tick', ctl.agentsDir)}`]);
  assert.match(readFileSync(agentFile('vig-crew.tick', ctl.agentsDir), 'utf8'), /<string>vig-crew\.tick<\/string>/);
});

test('install and uninstall leave a loaded job that polls with other settings alone, unless forced', () => {
  const table: [string, 'install' | 'uninstall', boolean, boolean][] = [
    ['install, not forced', 'install', false, true],
    ['uninstall, not forced', 'uninstall', false, true],
    ['install, forced', 'install', true, false],
    ['uninstall, forced', 'uninstall', true, false],
  ];
  for (const [name, which, force, refused] of table) {
    const { ctl, calls, dir } = fake({ 'gui/501/vig-crew.tick': '/someone/elses/settings.json' });
    const act = (): unknown => (which === 'install' ? installJob(job(dir), force, ctl) : uninstallJob('vig-crew.tick', '/mine/settings.json', force, ctl));
    if (refused) {
      assert.throws(act, /loaded and polls with \/someone\/elses\/settings\.json/, name);
      assert.deepEqual(mutating(calls), [], name);
      assert.equal(existsSync(agentFile('vig-crew.tick', ctl.agentsDir)), false, name);
    } else {
      act();
      assert.ok(mutating(calls).some((c) => c.startsWith('bootout')), name);
    }
  }
});

test('a rehearsal under its own label does not see the real job, so it can install and uninstall freely', () => {
  const { ctl, calls, dir } = fake({ 'gui/501/vig-crew.tick': '/real/settings.json' });
  installJob(job(dir, 'vig-crew.rehearsal'), false, ctl);
  uninstallJob('vig-crew.rehearsal', '/mine/settings.json', false, ctl);
  assert.deepEqual(mutating(calls).map((c) => c.split(' ').slice(0, 2).join(' ')), ['bootout gui/501/vig-crew.rehearsal', 'bootstrap gui/501', 'bootout gui/501/vig-crew.rehearsal']);
  assert.equal(existsSync(agentFile('vig-crew.rehearsal', ctl.agentsDir)), false);
});

test('uninstall works with no settings file on disk, and says so when nothing was loaded', () => {
  const { ctl, dir } = fake();
  writeFileSync(join(dir, 'unrelated'), '');
  assert.equal(uninstallJob('vig-crew.tick', join(dir, 'gone', 'settings.json'), false, ctl), `schedule removed: vig-crew.tick`);
});

test('a refused install carries what the CLIs need to re-word it with the settings they were given', () => {
  const { ctl, dir } = fake({ 'gui/501/vig-crew.tick': '/someone/elses/settings.json' });
  assert.throws(
    () => installJob(job(dir), false, ctl),
    (e: unknown) => e instanceof ForeignJobError && /install --force --settings \/given\.json\./.test(e.reworded('/given.json').message) && !/pass --force/.test(e.message),
  );
});
