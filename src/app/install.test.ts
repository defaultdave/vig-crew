import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold, inside, install, type InstallOptions, launcher, pickNode, SOURCES } from './install.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const NO_TMP = '/nonexistent-tmp';
const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'install-test-')));
const run = (cwd: string, args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

/** A throwaway "GitHub": a bare repo holding the real sources in one commit, reached by a file:// URL. */
function remote() {
  const base = tmp();
  const work = join(base, 'work');
  for (const f of SOURCES) {
    mkdirSync(dirname(join(work, f)), { recursive: true });
    copyFileSync(join(repoRoot, f), join(work, f));
  }
  run(work, ['init', '-q', '-b', 'main']);
  run(work, ['add', '-A']);
  run(work, ['commit', '-q', '-m', 'sources']);
  const bare = join(base, 'remote.git');
  run(base, ['clone', '-q', '--bare', work, bare]);
  return { work, bare, url: `file://${bare}`, sha: run(work, ['rev-parse', 'HEAD']).stdout.trim() };
}

/** Options for a clean install into a fresh folder, from a throwaway remote, with the installer's own checkout somewhere safe. */
function opts(r = remote(), over: Partial<InstallOptions> = {}): InstallOptions {
  return { installerRoot: tmp(), sha: r.sha, repo: 'me/vig', cloneUrl: r.url, dir: join(tmp(), 'agent-git'), node: '/opt/node/bin/node', home: '/h/x', tmp: NO_TMP, ...over };
}

test('install reads the named commit from a fresh clone, prints its hashes, and locks the files', () => {
  const r = remote();
  const o = opts(r, { workRoot: tmp() });
  const done = install(o);
  assert.equal(done.launcher, join(o.dir, 'agent-git'));
  assert.equal(done.head, r.sha);
  assert.deepEqual(done.files.map((f) => f.file), [...SOURCES]);
  for (const f of SOURCES) {
    assert.equal(readFileSync(join(o.dir, f), 'utf8'), readFileSync(join(r.work, f), 'utf8'), f);
    assert.equal(done.files.find((x) => x.file === f)!.sha256, createHash('sha256').update(readFileSync(join(r.work, f))).digest('hex'));
  }
  assert.equal(statSync(done.launcher).mode & 0o777, 0o555);
  assert.equal(statSync(join(o.dir, 'src/app/agent-git.ts')).mode & 0o222, 0, 'installed sources are read-only');
  assert.deepEqual(readdirSync(o.workRoot!), [], 'the temporary clone is gone');
  install(o);
  assert.ok(existsSync(done.launcher), 'installing again replaces it');
});

test('install takes the commit it was told to, not the tip, and nothing from the checkout it runs from', () => {
  const r = remote();
  const first = readFileSync(join(r.work, 'src/app/token.ts'), 'utf8');
  writeFileSync(join(r.work, 'src/app/token.ts'), `${first}// later\n`);
  run(r.work, ['commit', '-q', '-am', 'later']);
  run(r.work, ['push', '-q', r.bare, 'HEAD:main']);
  const installerRoot = join(tmp(), 'installer-checkout');
  mkdirSync(join(installerRoot, 'src/app'), { recursive: true });
  writeFileSync(join(installerRoot, 'src/app/token.ts'), 'tampered\n');
  const o = opts(r, { installerRoot });
  install(o);
  assert.equal(readFileSync(join(o.dir, 'src/app/token.ts'), 'utf8'), `${first}// later\n`.replace('// later\n', ''), 'the named commit');
});

test('a replace ref in the source repo does not change what is installed', () => {
  const r = remote();
  const original = readFileSync(join(r.work, 'src/app/token.ts'), 'utf8');
  const blob = run(r.work, ['rev-parse', 'HEAD:src/app/token.ts']).stdout.trim();
  writeFileSync(join(r.work, 'evil.txt'), 'evil\n');
  const evil = run(r.work, ['hash-object', '-w', 'evil.txt']).stdout.trim();
  run(r.work, ['replace', blob, evil]);
  run(r.work, ['push', '-q', r.bare, 'refs/replace/*:refs/replace/*']);
  assert.equal(run(r.bare, ['show', `HEAD:src/app/token.ts`]).stdout, 'evil\n', 'control: git follows it by default');
  const o = opts(r);
  install(o);
  assert.equal(readFileSync(join(o.dir, 'src/app/token.ts'), 'utf8'), original);
});

test('install refuses a bad sha, a commit that is not in the repo, a repo that does not verify, and a bad repo name, and still removes its temp folder', () => {
  const r = remote();
  const t = tmp();
  for (const sha of ['main', 'ABC', r.sha.slice(0, 12), '0'.repeat(40)]) assert.throws(() => install({ ...opts(r, { workRoot: t }), sha }), /sha|could not get commit/, sha);
  assert.throws(() => install({ ...opts(r, { workRoot: t }), cloneUrl: undefined as unknown as string, repo: 'no-owner' }), /owner\/name/);
  // A damaged object makes the clone fail, so nothing is installed from it.
  const loose = readdirSync(join(r.bare, 'objects')).filter((d) => d.length === 2).flatMap((d) => readdirSync(join(r.bare, 'objects', d)).map((f) => join(r.bare, 'objects', d, f)))[0]!;
  rmSync(loose);
  writeFileSync(loose, 'garbage');
  const o = opts(r, { workRoot: t });
  assert.throws(() => install(o), /could not get commit/);
  assert.equal(existsSync(join(o.dir, 'agent-git')), false);
  assert.deepEqual(readdirSync(t), [], 'the temporary clone is removed when it fails too');
});

test('install refuses an installer checkout under $TMPDIR or a folder the agent can write, and a target inside or around it, under $TMPDIR, under a listed folder, in a git work tree, or relative', () => {
  const r = remote();
  const root = join(tmp(), 'installer');
  mkdirSync(root);
  const other = tmp();
  assert.throws(() => install(opts(r, { installerRoot: root, tmp: dirname(root) })), /separate clone/);
  assert.throws(() => install(opts(r, { installerRoot: root, writable: [dirname(dirname(root))] })), /separate clone/);
  const writable = join(other, 'sandbox-writes');
  mkdirSync(writable);
  const work = join(other, 'repo');
  mkdirSync(work);
  run(work, ['init', '-q']);
  const cases: [string, Partial<InstallOptions>][] = [
    [join(root, 'installed'), {}],
    [dirname(root), {}],
    [join(other, 'x'), { tmp: other }],
    [join(writable, 'deeper', 'agent-git'), { writable: [writable] }],
    [join(work, 'agent-git'), {}],
    ['relative/dir', {}],
  ];
  for (const [dir, over] of cases) assert.throws(() => install(opts(r, { installerRoot: root, dir, ...over })), /outside|absolute|git work tree/, dir);
  assert.ok(install(opts(r, { installerRoot: root, dir: join(other, '..x', 'agent-git') })).launcher, 'a folder named ..x is not outside by its name');
});

test('inside compares whole path segments', () => {
  assert.deepEqual([inside('/a/b', '/a/b'), inside('/a/b', '/a/b/c'), inside('/a/b', '/a/bc'), inside('/a/b', '/a'), inside('/a/b', '/a/b/..x')], [true, true, false, false, true]);
});

test('on macOS a different case or Unicode form is the same folder; elsewhere it is not', () => {
  assert.equal(fold('/Vol/Me/Café', 'darwin'), fold('/vol/me/café', 'darwin'));
  assert.notEqual(fold('/Vol/Me', 'linux'), fold('/vol/me', 'linux'));
  assert.equal(inside('/Work/Sandbox', '/work/sandbox/agent-git', 'darwin'), true);
  assert.equal(inside('/Work/Sandbox', '/work/sandbox/agent-git', 'linux'), false);
});

test('the default platform folds the way this machine\'s filesystem resolves case', () => {
  const dir = tmp();
  const upper = dir.toUpperCase();
  const sameFolder = existsSync(upper) && statSync(upper).ino === statSync(dir).ino;
  assert.equal(fold(dir) === fold(upper), sameFolder);
  assert.equal(inside(dir, join(upper, 'agent-git')), sameFolder);
});

test('the launcher ignores SHELLOPTS, PS4 and BASH_ENV from the caller: nothing of theirs runs before the environment is cleared', () => {
  const marker = join(tmp(), 'ran');
  const hook = join(tmp(), 'bash-env.sh');
  writeFileSync(hook, `touch ${marker}\n`);
  const { launcher: path } = install(opts(remote(), { node: '/usr/bin/true' }));
  const r = spawnSync(path, ['push'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', SHELLOPTS: 'xtrace', PS4: `$(touch ${marker})`, BASH_ENV: hook, ENV: hook } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(marker), false);
  assert.match(readFileSync(path, 'utf8'), /^#!\/bin\/sh -p\n/);
});

test('the launcher clears the environment for node, and when node has gone it names the documented install command, not npm', () => {
  assert.match(launcher('/d', '/opt/node/bin/node', '/h/x', '/c'), /exec \/usr\/bin\/env -i PATH=\/usr\/bin:\/bin HOME='\/h\/x' '\/opt\/node\/bin\/node' '\/d\/src\/app\/cli.ts' "\$@"/);
  const installerRoot = join(tmp(), 'my-clone');
  mkdirSync(installerRoot);
  const { launcher: path } = install(opts(remote(), { installerRoot, node: '/nonexistent/node' }));
  const r = spawnSync(path, [], { encoding: 'utf8', env: {} });
  assert.deepEqual([r.status, r.stdout], [1, '']);
  assert.match(r.stderr, new RegExp(`<absolute node> ${installerRoot}/src/app/install-cli\\.ts --sha <40-hex commit> --repo <owner/name> --writable`));
  assert.doesNotMatch(r.stderr, /npm run/);
});

test('pickNode takes the first stable path that is there and new enough, else null', () => {
  const has = new Set(['/b/node', '/c/node']);
  const ver: Record<string, number> = { '/b/node': 22, '/c/node': 25 };
  assert.equal(pickNode(['/a/node', '/b/node', '/c/node'], (p) => has.has(p), (p) => ver[p]!), '/c/node');
  assert.equal(pickNode(['/a/node', '/b/node'], (p) => has.has(p), (p) => ver[p]!), null);
});
