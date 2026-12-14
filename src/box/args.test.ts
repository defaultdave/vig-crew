import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { OUT_MB, assertSafe, cleanEnv, holdArgs, outVolumeArgs, parseColimaVersion, parseDfAvailKB, reaperScript, runArgs, socketOf, type BoxSettings } from './args.ts';

const box: BoxSettings = { profile: 'vig-box', colima: '/opt/homebrew/bin/colima', docker: '/usr/local/bin/docker', colimaVersion: '0.10.3', workDir: '/w', minFreeDiskGB: 10, cpus: 1, memoryMB: 1024, pids: 256, shmMB: 512, wallSeconds: 600 };
const at = (...parts: string[]): string => ['', ...parts].join('/');
const run = { runId: 'r1', inDir: '/w/runs/r1/in', outVolume: 'vig-box-out-r1', wallSeconds: 60, commands: ['npm test'] };

test('a run drops every capability, shuts the network and sets every limit', () => {
  const a = runArgs(box, run).join(' ');
  for (const part of ['--log-driver none', '--network none', '--cap-drop ALL', '--security-opt no-new-privileges', '--user 1001:1001', '--read-only', '--pids-limit 256', '--memory 1024m', '--cpus 1', '--shm-size 512m', '--label vig-box=1', '-v /w/runs/r1/in:/in:ro', '-v vig-box-out-r1:/out:rw', 'timeout -s KILL 60 sh /box/entry.sh npm test']) {
    assert.ok(a.includes(part), part);
  }
  assert.ok(!/--ipc|--privileged|docker\.sock/.test(a));
  // Not `--rm`: the runner reads the exit state (OOM) before it removes the container.
  assert.ok(!runArgs(box, run).includes('--rm'));
  assert.ok(holdArgs(box, { runId: 'r1', exportDir: '/w/runs/r1/out', seconds: 1 }).join(' ').includes('--log-driver none'));
});

test('the run gets the Docker default seccomp profile; only a Chromium run is handed the wider one', () => {
  const plain = runArgs(box, run).join(' ');
  assert.ok(!plain.includes('seccomp=') && !plain.includes('VIG_BOX_CHROMIUM'));
  const chromium = runArgs(box, { ...run, seccomp: '/p/seccomp.json' }).join(' ');
  assert.ok(chromium.includes('seccomp=/p/seccomp.json') && chromium.includes('VIG_BOX_CHROMIUM=1'));
});

test('/out is a size-capped tmpfs volume, and the holder keeps it mounted and reads it read-only with no network', () => {
  const v = outVolumeArgs('r1').join(' ');
  for (const part of ['type=tmpfs', `size=${OUT_MB}m`, 'noexec', 'vig-box-out-r1', 'label vig-box.run=r1']) assert.ok(v.includes(part), part);
  const e = holdArgs(box, { runId: 'r1', exportDir: '/w/runs/r1/out', seconds: 180 }).join(' ');
  for (const part of ['--network none', '--cap-drop ALL', '--read-only', 'vig-box-out-r1:/vol:ro', '-v /w/runs/r1/out:/export:rw', 'sleep 180']) assert.ok(e.includes(part), part);
});

test('the reaper names its container, volume and clocks, and refuses names that could carry a command', () => {
  const ok = { name: 'vig-box-r1', holder: 'vig-box-hold-r1', volume: 'vig-box-out-r1', heartbeat: '/w/runs/r1/alive', maxSeconds: 165, staleSeconds: 10 };
  const script = reaperScript(ok);
  for (const part of ['n=vig-box-r1', 'h=vig-box-hold-r1', 'v=vig-box-out-r1', 'hb=/w/runs/r1/alive', '-ge 165', '-gt 10', 'docker rm -f', 'docker volume rm -f']) assert.ok(script.includes(part), part);
  for (const bad of ['a;b', 'a b', '$(x)', 'a`b`']) assert.throws(() => reaperScript({ ...ok, name: bad }), /not a safe name/);
});

test('only the positive control opens the network, and only to the bridge', () => {
  assert.ok(runArgs(box, { ...run, network: 'bridge' }).join(' ').includes('--network bridge'));
});

test('a run that mounts outside the work folder, names a socket or widens the box is refused', () => {
  const cases: [string[], RegExp][] = [
    [['run', '-v', `${at('Users', 'me')}:/in:ro`], /outside/],
    [['run', '-v', '/w:/in'], /outside/],
    [['run', '-v', '/w/../etc:/in'], /outside/],
    [['run', '-v', 'relative:/in'], /outside/],
    [['run', '-v', 'some-other-volume:/out'], /outside/],
    [['run', '-v', '/var/run/docker.sock:/s'], /socket|outside/],
    [['run', '--privileged'], /never passed/],
    [['run', '--ipc=host'], /never passed/],
    [['run', '--cap-add', 'NET_ADMIN'], /never passed/],
    [['run', '--network', 'host'], /host/],
    [['run', '-e', 'SSH_AUTH_SOCK=/run/host-services/ssh-auth.sock'], /socket/],
  ];
  for (const [args, pattern] of cases) assert.throws(() => assertSafe(box, args), pattern);
  assert.doesNotThrow(() => assertSafe(box, ['run', '-v', 'vig-box-out-r1:/out:rw']));
});

test('docker calls are aimed at the box VM and start from a clean environment', () => {
  assert.equal(socketOf(box, at('home', 'x')), `unix://${at('home', 'x')}/.colima/vig-box/docker.sock`);
  const env = cleanEnv(box, at('home', 'x'));
  assert.deepEqual(Object.keys(env).sort(), ['DOCKER_CONFIG', 'HOME', 'PATH']);
  assert.ok(env.PATH?.startsWith('/opt/homebrew/bin:'));
});

test('colima and df output are parsed, and anything else is null', () => {
  assert.equal(parseColimaVersion('colima version 0.10.3\ngit commit: abc'), '0.10.3');
  assert.equal(parseColimaVersion('not colima'), null);
  assert.equal(parseDfAvailKB('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vdb1 30785444 340 29195960 1% /var/lib/docker'), 29195960);
  assert.equal(parseDfAvailKB('df: error'), null);
});

test('the reaper keeps trying until Docker lists neither container nor volume, and a failed listing is not "gone"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vig-reaper-'));
  // A docker that fails its first two removals, and whose first two `ps` calls fail outright.
  const fake = [
    '#!/bin/sh',
    'd=$(dirname "$0")',
    'count() { n=$(cat "$d/$1" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$d/$1"; echo $n; }',
    'case "$1" in',
    '  rm) n=$(count rm); if [ "$n" -ge 3 ]; then : > "$d/gone"; fi ;;',
    '  ps) n=$(count ps); [ "$n" -le 2 ] && exit 1; [ -e "$d/gone" ] || echo abc123 ;;',
    'esac',
    'exit 0',
  ].join('\n');
  writeFileSync(join(dir, 'docker'), fake);
  chmodSync(join(dir, 'docker'), 0o755);
  const script = reaperScript({ name: 'vig-box-r1', holder: 'vig-box-hold-r1', volume: 'vig-box-out-r1', heartbeat: join(dir, 'no-heartbeat'), maxSeconds: 0, staleSeconds: 10, pauseSeconds: 0, giveUpSeconds: 60 });
  const r = spawnSync('/bin/sh', ['-c', script], { env: { PATH: `${dir}:/usr/bin:/bin` }, timeout: 20_000 });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(dir, 'rm'), 'utf8').trim(), '3');
  assert.ok(Number(readFileSync(join(dir, 'ps'), 'utf8')) >= 3);
});

test('the reaper gives up, with a failing exit, when Docker never confirms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vig-reaper-'));
  writeFileSync(join(dir, 'docker'), '#!/bin/sh\n[ "$1" = ps ] && exit 1\nexit 0\n');
  chmodSync(join(dir, 'docker'), 0o755);
  const script = reaperScript({ name: 'a', holder: 'b', volume: 'c', heartbeat: join(dir, 'x'), maxSeconds: 0, staleSeconds: 10, pauseSeconds: 0, giveUpSeconds: 0 });
  assert.equal(spawnSync('/bin/sh', ['-c', script], { env: { PATH: `${dir}:/usr/bin:/bin` }, timeout: 20_000 }).status, 1);
});
