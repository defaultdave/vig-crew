import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CouldNotRun, MAX_OUTPUT_BYTES, SECCOMP, appendCapped, archive, exec, isAbsent, killedBy, readRev, removeAndConfirm, sweep } from './run.ts';
import type { BoxSettings } from './args.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'vig-box-test-'));
const GIT = { PATH: '/usr/bin:/bin:/opt/homebrew/bin' };
const git = (dir: string, ...args: string[]) => exec('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { env: GIT });

/** A repo with a base commit and a head commit that adds `files`; returns both. */
async function repo(files: Record<string, string>): Promise<{ dir: string; base: string; head: string }> {
  const dir = tmp();
  await git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-q', '-m', 'base');
  const base = (await git(dir, 'rev-parse', 'HEAD')).stdout.trim();
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-q', '-m', 'head');
  return { dir, base, head: (await git(dir, 'rev-parse', 'HEAD')).stdout.trim() };
}

test('every .gitattributes in the tree is read, not only the root one', async () => {
  const { dir, head } = await repo({ '.gitattributes': '*.md text\n', 'src/deep/.gitattributes': 'v.txt export-subst\n', 'src/app.js': 'x\n' });
  const rev = await readRev(dir, head);
  assert.deepEqual(Object.keys(rev.gitattributes).sort(), ['.gitattributes', 'src/deep/.gitattributes']);
  assert.equal(rev.hasSubmodule, false);
});

test('a PR that adds a nested .gitattributes with export-subst, export-ignore or LFS is refused; a plain one is archived', async () => {
  const cases: [Record<string, string>, RegExp][] = [
    [{ 'src/.gitattributes': 'x export-subst\n' }, /export-subst/],
    [{ 'src/.gitattributes': 'y filter=lfs\n' }, /LFS/],
    [{ 'src/.gitattributes': 'z export-ignore\n' }, /export-ignore/],
  ];
  for (const [files, want] of cases) {
    const { dir, base, head } = await repo(files);
    await assert.rejects(archive(dir, base, head, join(tmp(), 'a.tar')), (e: unknown) => e instanceof CouldNotRun && want.test(e.message));
  }
  const { dir, base, head } = await repo({ 'src/app.js': 'x\n', 'src/.gitattributes': '*.js text\n' });
  const file = join(tmp(), 'a.tar');
  await archive(dir, base, head, file);
  assert.ok(readFileSync(file).length > 0);
});

test('the Chromium seccomp profile does not allow io_uring', () => {
  const profile = JSON.parse(readFileSync(SECCOMP, 'utf8')) as { syscalls: { names: string[] }[] };
  const names = profile.syscalls.flatMap((s) => s.names);
  assert.ok(names.length > 100);
  assert.deepEqual(names.filter((n) => n.includes('io_uring')), []);
});

test('a sweep removes the volumes of dead runs: volumes are listed with .Name, not .Names', async () => {
  const dir = tmp();
  const log = join(dir, 'calls.log');
  const fake = join(dir, 'docker');
  writeFileSync(fake, [
    '#!/bin/sh',
    `echo "$*" >> ${log}`,
    'case "$*" in',
    '  *"volume ls"*) case "$*" in *"{{.Names}}"*) echo "can\'t evaluate field Names in type *formatter.volumeContext" >&2; exit 1 ;; esac; echo "vig-box-out-dead dead" ;;',
    '  *"ps -a"*) echo "vig-box-dead dead" ;;',
    'esac',
    'exit 0',
  ].join('\n'));
  chmodSync(fake, 0o755);
  const box = { profile: 'vig-box', colima: '/c/colima', docker: fake, colimaVersion: '0.10.3', workDir: join(dir, 'work'), minFreeDiskGB: 1, cpus: 1, memoryMB: 64, pids: 8, shmMB: 8, wallSeconds: 10 } satisfies BoxSettings;
  const removed = await sweep(box);
  assert.deepEqual(removed, ['vig-box-dead']);
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /volume rm -f vig-box-out-dead/);
});

test('only "No such object" from docker inspect says a container is gone', () => {
  const cases: [Parameters<typeof isAbsent>[0], boolean][] = [
    [{ code: 1, stdout: '[]', stderr: 'Error: No such object: vig-box-r1' }, true],
    [{ code: 0, stdout: '[{}]', stderr: '' }, false],
    [{ code: 1, stdout: '', stderr: 'error during connect: Get "http://x/v1.47/containers/x/json": EOF' }, false],
    [{ code: 127, stdout: '', stderr: 'Command failed: ETIMEDOUT' }, false],
  ];
  for (const [r, want] of cases) assert.equal(isAbsent(r), want);
});

test('the runner keeps only the first MAX_OUTPUT_BYTES of what a run prints, and says so once', () => {
  assert.equal(appendCapped('ab', 'cd', 10), 'abcd');
  const cut = appendCapped('ab', 'cdefghijklmnop', 6);
  assert.ok(cut.startsWith('abcdef') && cut.includes('[output cut at 6 bytes]'));
  assert.equal(appendCapped(cut, 'more', 6), cut);
  let text = '';
  for (let i = 0; i < 100; i++) text = appendCapped(text, 'x'.repeat(65_536));
  assert.ok(text.length < MAX_OUTPUT_BYTES + 100);
});

test('exit 137 is a timeout only at the wall clock; the memory limit and a kill by the code are told apart', () => {
  const base = { timedOut: false, elapsedMs: 20_000, wallSeconds: 600, memoryMB: 1024, oomKilled: false };
  const cases: [Partial<typeof base>, string, RegExp][] = [
    [{ timedOut: true }, 'timed out', /wall clock of 600 s/],
    [{ elapsedMs: 600_500 }, 'timed out', /wall clock of 600 s/],
    [{ oomKilled: true }, 'could not run', /memory limit of 1024 MB/],
    [{}, 'could not run', /killed \(exit 137\) after 20 s/],
  ];
  for (const [over, status, reason] of cases) {
    const k = killedBy({ ...base, ...over });
    assert.equal(k.status, status);
    assert.match(k.reason, reason);
  }
});

test('a container is confirmed gone only when inspect says it does not exist, never when the daemon cannot be asked', async () => {
  const dir = tmp();
  const fake = join(dir, 'docker');
  const boxWith = (inspectBody: string): BoxSettings => {
    writeFileSync(fake, ['#!/bin/sh', 'case "$*" in', `  *inspect*) ${inspectBody} ;;`, 'esac', 'exit 0'].join('\n'));
    chmodSync(fake, 0o755);
    return { profile: 'vig-box', colima: '/c/colima', docker: fake, colimaVersion: '0.10.3', workDir: join(dir, 'work'), minFreeDiskGB: 1, cpus: 1, memoryMB: 64, pids: 8, shmMB: 8, wallSeconds: 10 };
  };
  const wait = { tries: 3, delayMs: 1 };
  assert.equal(await removeAndConfirm(boxWith('echo "Cannot connect to the Docker daemon" >&2; exit 1'), 'vig-box-r1', wait), false);
  assert.equal(await removeAndConfirm(boxWith('echo "Error: No such object: vig-box-r1" >&2; exit 1'), 'vig-box-r1', wait), true);
});
