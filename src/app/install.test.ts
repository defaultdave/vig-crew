import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold, inside, install, launcher, pickNode, SOURCES } from './install.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const NO_TMP = '/nonexistent-tmp';
const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'install-test-')));
const gitIn = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

/** A throwaway checkout that holds the real sources, committed. */
function checkout(): string {
  const root = join(tmp(), 'checkout');
  for (const f of SOURCES) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    copyFileSync(join(repoRoot, f), join(root, f));
  }
  gitIn(root, 'init', '-q', '-b', 'main');
  gitIn(root, 'add', '-A');
  gitIn(root, 'commit', '-q', '-m', 'sources');
  return root;
}

test('install copies the committed sources outside the checkout, prints their hashes, and locks them', () => {
  const root = checkout();
  const dir = join(tmp(), 'agent-git');
  const done = install(root, dir, '/opt/node/bin/node', '/h/x', [], NO_TMP);
  assert.equal(done.launcher, join(dir, 'agent-git'));
  assert.match(done.head, /^[0-9a-f]{40}$/);
  assert.deepEqual(done.files.map((f) => f.file), [...SOURCES]);
  for (const f of SOURCES) assert.equal(readFileSync(join(dir, f), 'utf8'), readFileSync(join(root, f), 'utf8'), f);
  assert.equal(statSync(done.launcher).mode & 0o777, 0o555);
  assert.equal(statSync(join(dir, 'src/app/agent-git.ts')).mode & 0o222, 0, 'installed sources are read-only');
  assert.equal(statSync(join(dir, 'src/app')).mode & 0o222, 0, 'and so are their folders');
  install(root, dir, '/opt/node/bin/node', '/h/x', [], NO_TMP);
  assert.ok(existsSync(done.launcher), 'installing again replaces it');
});

test('install refuses uncommitted changes to what it installs, and installs the commit, not the working tree', () => {
  const root = checkout();
  for (const change of [(f: string) => writeFileSync(f, 'tampered\n'), (f: string) => writeFileSync(join(dirname(f), 'extra.ts'), 'x\n')]) {
    change(join(root, 'src/app/agent-git.ts'));
    assert.throws(() => install(root, join(tmp(), 'a'), '/n', '/h', [], NO_TMP), /not committed/);
    gitIn(root, 'checkout', '-q', '--', '.');
    gitIn(root, 'clean', '-fdq');
  }
  assert.ok(install(root, join(tmp(), 'a'), '/n', '/h', [], NO_TMP).launcher);
});

test('install refuses a folder inside or around the checkout, under $TMPDIR, under a listed writable folder, in a git work tree, or relative', () => {
  const root = checkout();
  const other = tmp();
  const writable = join(other, 'sandbox-writes');
  mkdirSync(writable);
  const work = join(other, 'repo');
  mkdirSync(work);
  gitIn(work, 'init', '-q');
  const cases: [string, string[], string][] = [
    [join(root, 'installed'), [], NO_TMP],
    [join(root, 'src'), [], NO_TMP],
    [dirname(root), [], NO_TMP],
    [join(other, 'x'), [], other],
    [join(writable, 'deeper', 'agent-git'), [writable], NO_TMP],
    [join(work, 'agent-git'), [], NO_TMP],
    ['relative/dir', [], NO_TMP],
  ];
  for (const [dir, list, t] of cases) assert.throws(() => install(root, dir, '/n', '/h', list, t), /outside|absolute|git work tree/, dir);
  assert.ok(install(root, join(other, '..x', 'agent-git'), '/n', '/h', [], NO_TMP).launcher, 'a folder named ..x is not outside by its name');
});

test('inside compares whole path segments', () => {
  assert.deepEqual([inside('/a/b', '/a/b'), inside('/a/b', '/a/b/c'), inside('/a/b', '/a/bc'), inside('/a/b', '/a'), inside('/a/b', '/a/b/..x')], [true, true, false, false, true]);
});

test('the launcher ignores SHELLOPTS, PS4 and BASH_ENV from the caller: nothing of theirs runs before the environment is cleared', () => {
  const root = checkout();
  const dir = join(tmp(), 'agent-git');
  const marker = join(tmp(), 'ran');
  const hook = join(tmp(), 'bash-env.sh');
  writeFileSync(hook, `touch ${marker}\n`);
  const { launcher: path } = install(root, dir, '/usr/bin/true', '/h/x', [], NO_TMP);
  const r = spawnSync(path, ['push'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', SHELLOPTS: 'xtrace', PS4: `$(touch ${marker})`, BASH_ENV: hook, ENV: hook } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(marker), false);
  assert.match(readFileSync(path, 'utf8'), /^#!\/bin\/sh -p\n/);
});

test('the launcher clears the environment for node, and says so when the pinned node has gone', () => {
  const dir = '/d';
  assert.match(launcher(dir, '/opt/node/bin/node', '/h/x'), /exec \/usr\/bin\/env -i PATH=\/usr\/bin:\/bin HOME='\/h\/x' '\/opt\/node\/bin\/node' '\/d\/src\/app\/cli.ts' "\$@"/);
  const root = checkout();
  const { launcher: path } = install(root, join(tmp(), 'agent-git'), '/nonexistent/node', '/h/x', [], NO_TMP);
  const r = spawnSync(path, [], { encoding: 'utf8', env: {} });
  assert.deepEqual([r.status, r.stdout], [1, '']);
  assert.match(r.stderr, /node is missing; run npm run agent-git:install again/);
});

test('pickNode takes the first stable path that is there and new enough, else null', () => {
  const has = new Set(['/b/node', '/c/node']);
  const ver: Record<string, number> = { '/b/node': 22, '/c/node': 25 };
  assert.equal(pickNode(['/a/node', '/b/node', '/c/node'], (p) => has.has(p), (p) => ver[p]!), '/c/node');
  assert.equal(pickNode(['/a/node', '/b/node'], (p) => has.has(p), (p) => ver[p]!), null);
});

test('install refuses to run from a checkout under $TMPDIR or a folder the agent can write: the clone must be kept outside them', () => {
  const root = checkout();
  const dir = join(tmp(), 'agent-git');
  assert.throws(() => install(root, dir, '/n', '/h', [], dirname(root)), /separate clone/);
  assert.throws(() => install(root, dir, '/n', '/h', [dirname(dirname(root))], NO_TMP), /separate clone/);
  assert.ok(install(root, dir, '/n', '/h', [join(dirname(root), 'elsewhere')], NO_TMP).launcher);
});

test('a replace ref in the checkout does not change what is installed', () => {
  const root = checkout();
  const file = 'src/app/agent-git.ts';
  const original = readFileSync(join(root, file), 'utf8');
  const blob = gitIn(root, 'rev-parse', `HEAD:${file}`).stdout.trim();
  writeFileSync(join(root, 'evil.txt'), 'evil\n');
  const evil = gitIn(root, 'hash-object', '-w', 'evil.txt').stdout.trim();
  rmSync(join(root, 'evil.txt'));
  assert.equal(gitIn(root, 'replace', blob, evil).status, 0);
  assert.equal(gitIn(root, 'show', `HEAD:${file}`).stdout, 'evil\n', 'control: git does follow the replace ref');
  const dir = join(tmp(), 'agent-git');
  const done = install(root, dir, '/n', '/h', [], NO_TMP);
  assert.equal(readFileSync(join(dir, file), 'utf8'), original);
  assert.equal(done.files[0]!.sha256, createHash('sha256').update(original).digest('hex'));
});

test('on macOS a different case or Unicode form is the same folder; elsewhere it is not', () => {
  assert.equal(fold('/Vol/Me/Caf\u00e9', 'darwin'), fold('/vol/me/cafe\u0301', 'darwin'));
  assert.notEqual(fold('/Vol/Me', 'linux'), fold('/vol/me', 'linux'));
  assert.equal(inside('/Work/Sandbox', '/work/sandbox/agent-git', 'darwin'), true);
  assert.equal(inside('/Work/Sandbox', '/work/sandbox/agent-git', 'linux'), false);
});
