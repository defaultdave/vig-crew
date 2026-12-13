import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askpassScript, type ChildResult, type Deps, main, readBody, sweepStale } from './agent-git.ts';
import type { Permissions } from './token.ts';

const TOKEN = 'ghs_TOPSECRETtoken123';
const SHA = 'a'.repeat(40);
type Seen = { files: string[]; askpass: string };
type Call = { file: string; args: string[]; env: Record<string, string>; input?: string; secretFd?: string; cwd: string; dir: string; seen?: Seen };
type Override = (file: string, args: string[], call: Call) => Partial<ChildResult> | undefined;

/** Every file under a folder, as one string each, for a search for a secret. */
function slurp(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? slurp(join(dir, e.name)) : [e.name + readFileSync(join(dir, e.name), 'utf8')]));
}

/** A fake git and gh: reads answer like a worktree of me/app on a branch, everything else succeeds. */
function setup(over: { run?: Override; token?: (p: Permissions) => Promise<string>; revoke?: (t: string) => Promise<void>; origin?: string; defaultBranch?: string } = {}) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const asked: Permissions[] = [];
  const revoked: string[] = [];
  const exits: number[] = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-git-test-')));
  const outbox = join(root, 'outbox');
  const worktree = join(root, 'wt');
  mkdirSync(outbox);
  mkdirSync(join(worktree, '.git'), { recursive: true });
  let n = 0;
  const deps: Deps = {
    git: '/bin/git',
    gh: '/bin/gh',
    repo: 'me/app',
    outbox,
    runRoot: join(root, 'run'),
    home: '/h/x',
    token: over.token ?? (async (p) => (asked.push(p), TOKEN)),
    revoke: over.revoke ?? (async (t) => void revoked.push(t)),
    defaultBranch: async () => over.defaultBranch ?? 'main',
    run: (file, args, o) => {
      const dir = o.env.TMPDIR!;
      const call: Call = { file, args, env: o.env, cwd: o.cwd, dir, ...(o.input === undefined ? {} : { input: o.input }), ...(o.secretFd === undefined ? {} : { secretFd: o.secretFd }) };
      if (dir.startsWith(join(root, 'run'))) call.seen = { files: slurp(dir), askpass: existsSync(join(dir, 'askpass.sh')) ? readFileSync(join(dir, 'askpass.sh'), 'utf8') : '' };
      calls.push(call);
      if (args[0] === 'init') mkdirSync(args.at(-1)!, { recursive: true });
      const reads: Record<string, string> = { 'rev-parse --path-format=absolute --git-common-dir': `${worktree}/.git\n`, 'config --get remote.origin.url': `${over.origin ?? 'https://github.com/me/app.git'}\n`, 'symbolic-ref --short -q HEAD': 'claude/feature\n' };
      const read = args[0] === 'rev-parse' && args[1] === '--verify' ? `${SHA}\n` : reads[args.join(' ')];
      return { code: 0, stdout: read ?? `ok ${file}\n`, stderr: '', ...over.run?.(file, args, call) };
    },
    print: (t) => out.push(t),
    warn: (t) => err.push(t),
    exit: (c) => void exits.push(c),
  };
  const body = (text: string): string => {
    const p = join(outbox, `body-${n++}.md`);
    writeFileSync(p, text);
    return p;
  };
  return { deps, calls, out, err, asked, revoked, exits, root, outbox, worktree, body };
}

const writers = (calls: Call[]) => calls.filter((c) => c.file === '/bin/gh' || ['push', 'init', 'fetch'].includes(c.args[0]!));

test('push: the branch is fetched into a fresh config-less bare repo, then pushed by commit id to the pinned URL; no alternates, no force', async () => {
  const t = setup();
  assert.equal(await main(['push', 'claude/app-identity', '--repo-dir', t.worktree], t.deps), 0);
  const [init, fetch, push] = writers(t.calls) as [Call, Call, Call];
  assert.deepEqual([init.args[0], fetch.args[0]], ['init', 'fetch']);
  assert.deepEqual(fetch.args, ['fetch', '--quiet', '--no-tags', '--', t.worktree, 'refs/heads/claude/app-identity:refs/heads/claude/app-identity']);
  assert.equal(fetch.cwd, join(fetch.dir, 'push.git'));
  assert.ok(Object.entries(fetch.env).some(([k, v]) => k.startsWith('GIT_CONFIG_KEY_') && v === 'protocol.file.allow'), 'local files allowed for the fetch');
  assert.deepEqual([push.file, push.args], ['/bin/git', ['push', '--no-verify', '--porcelain', `https://${'x-access-token'}@github.com/me/app.git`, `${SHA}:refs/heads/claude/app-identity`]]);
  assert.ok(!Object.entries(push.env).some(([, v]) => v === 'protocol.file.allow'), 'not for the push');
  assert.ok(!push.args.some((a) => /^(-f|--force|--mirror|--delete)/.test(a) || a.startsWith('+')));
  assert.equal(push.cwd, join(push.dir, 'push.git'), 'runs in the bare repo, never in the worktree');
  assert.ok(!existsSync(join(push.cwd, 'objects', 'info', 'alternates')) && !push.seen!.files.some((f) => f.startsWith('alternates')), 'no borrowed object store');
  assert.equal(push.env.GIT_ASKPASS, join(push.dir, 'askpass.sh'));
  assert.equal(push.env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(push.env.HOME, '/h/x');
  assert.deepEqual(Object.keys(push.env).filter((k) => !/^(GIT_|PATH$|HOME$|TMPDIR$|LANG$|LC_ALL$)/.test(k)), []);
  assert.deepEqual(t.asked, [{ contents: 'write' }]);
});

test('push never goes to the default branch of the repo, whatever it is called, and the token is still revoked', async () => {
  const t = setup({ defaultBranch: 'Trunk' });
  assert.equal(await main(['push', 'trunk', '--repo-dir', t.worktree], t.deps), 2);
  assert.match(t.err.join(''), /default branch/);
  assert.equal(writers(t.calls).length, 0);
  assert.deepEqual(t.revoked, [TOKEN]);
  const ok = setup({ defaultBranch: 'trunk' });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', ok.worktree], ok.deps), 0);
});

test('the permissions each command asks for are only what it needs', async () => {
  const cases: [string[], Permissions][] = [
    [['push', 'claude/x', '--repo-dir', '{wt}'], { contents: 'write' }],
    [['pr', 'main', 'T', '--repo-dir', '{wt}', '--body-file', '{body}'], { contents: 'read', pull_requests: 'write' }],
    [['pr-body', '12', '--body-file', '{body}'], { pull_requests: 'write' }],
    [['issue-comment', '60', '--body-file', '{body}'], { issues: 'write' }],
  ];
  for (const [argv, want] of cases) {
    const t = setup();
    const b = t.body('text');
    assert.equal(await main(argv.map((a) => a.replace('{wt}', t.worktree).replace('{body}', b)), t.deps), 0, argv.join(' '));
    assert.deepEqual(t.asked, [want], argv.join(' '));
  }
});

test('refused before any token is minted or write is started', async () => {
  const cases: [string[], RegExp][] = [
    [['push', 'main', '--repo-dir', '{wt}'], /protected/],
    [['push', 'MAIN', '--repo-dir', '{wt}'], /protected/],
    [['push', 'master', '--repo-dir', '{wt}'], /protected/],
    [['push', '+claude/x', '--repo-dir', '{wt}'], /not a plain/],
    [['push', 'claude/x:main', '--repo-dir', '{wt}'], /not a plain/],
    [['push', 'a..b', '--repo-dir', '{wt}'], /not a plain/],
    [['push', 'claude/x'], /usage/],
    [['push', 'claude/x', '--repo-dir', '{wt}', '--force'], /usage/],
    [['push', 'claude/x', '--repo-dir', '/nowhere/at/all'], /not a folder/],
    [['pr', 'main', 'Two\nlines', '--repo-dir', '{wt}', '--body-file', '{body}'], /title/],
    [['pr', 'main', 'T', '--body-file', '{body}'], /usage/],
    [['pr', 'main', 'T', '--repo-dir', '{wt}', '--body', 'inline'], /usage/],
    [['pr-body', 'abc', '--body-file', '{body}'], /PR number/],
    [['pr-body', '12'], /usage/],
    [['issue-comment', '0', '--body-file', '{body}'], /issue number/],
    [['merge', '1'], /usage/],
    [[], /usage/],
  ];
  for (const [argv, re] of cases) {
    const t = setup();
    const b = t.body('text');
    assert.equal(await main(argv.map((a) => a.replace('{wt}', t.worktree).replace('{body}', b)), t.deps), 2, argv.join(' '));
    assert.match(t.err.join(''), re, argv.join(' '));
    assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0], argv.join(' '));
  }
});

test('a folder that is not a worktree of the configured repo is refused', async () => {
  for (const [label, over] of [
    ['another repo', { origin: 'https://github.com/me/other.git' }],
    ['another host', { origin: 'https://evil.example/me/app.git' }],
    ['not a git folder', { run: (_f: string, a: string[]) => (a[0] === 'rev-parse' && a[1] === '--path-format=absolute' ? { code: 128 } : undefined) }],
  ] as const) {
    const t = setup(over);
    assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 2, label);
    assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0], label);
  }
  const ok = setup({ origin: 'https://github.com/Me/App' });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', ok.worktree], ok.deps), 0, 'case and a missing .git do not matter');
});

test('a worktree whose .git is forged, or whose repo borrows objects, is refused: real git, real folders', async (ctx) => {
  const git = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find((p) => existsSync(p));
  if (!git) return ctx.skip('no git');
  const t = setup();
  const sh = (cwd: string, args: string[]) => spawnSync(git, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: t.root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const main1 = join(t.root, 'main1');
  mkdirSync(main1);
  sh(main1, ['init', '-q', '-b', 'feat']);
  sh(main1, ['remote', 'add', 'origin', 'https://github.com/me/app.git']);
  sh(main1, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const linked = join(t.root, 'linked');
  assert.equal(sh(main1, ['worktree', 'add', '-q', '-b', 'other', linked]).status, 0);
  const real = setup();
  real.deps.git = git;
  real.deps.run = (file, args, o) => {
    const r = spawnSync(file, args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  const refuses = async (dir: string): Promise<number> => main(['push', 'feat', '--repo-dir', dir], real.deps);
  // A real linked worktree passes the check, and a real main checkout too (the push itself stops at the fake token step later).
  for (const dir of [linked, main1]) {
    const r = setup();
    r.deps.git = git;
    r.deps.run = real.deps.run;
    const before = r.asked.length;
    await main(['push', dir === linked ? 'other' : 'feat', '--repo-dir', dir], { ...r.deps, token: async () => { throw new Error('stop here'); } });
    assert.match(r.err.join(''), /stop here/, `${dir} got past the worktree check: ${r.err.join('')}`);
    assert.equal(before, 0);
  }
  // A folder that points its .git at another repository's worktree record, without that record pointing back.
  const forged = join(t.root, 'forged');
  mkdirSync(forged);
  writeFileSync(join(forged, '.git'), `gitdir: ${join(main1, '.git', 'worktrees', 'linked')}\n`);
  assert.equal(await refuses(forged), 2);
  assert.match(real.err.join(''), /both ways|not a git worktree/);
  // A repo that borrows objects from another one.
  writeFileSync(join(main1, '.git', 'objects', 'info', 'alternates'), '/somewhere/else/objects\n');
  const r2 = setup();
  r2.deps.git = git;
  r2.deps.run = real.deps.run;
  assert.equal(await main(['push', 'feat', '--repo-dir', main1], r2.deps), 2);
  assert.match(r2.err.join(''), /borrows objects/);
});

test('bodies come only from the outbox: the App config, its key, other folders, links and extra names are refused', async () => {
  const t = setup();
  const secret = join(t.root, 'app.conf');
  writeFileSync(secret, 'APP_KEY=/somewhere/key\n');
  mkdirSync(join(t.root, 'other'));
  const elsewhere = join(t.root, 'other', 'note.md');
  writeFileSync(elsewhere, 'not in the outbox');
  symlinkSync(secret, join(t.outbox, 'link-to-conf.md'));
  symlinkSync(join(t.root, 'other'), join(t.outbox, 'link-to-dir'));
  linkSync(secret, join(t.outbox, 'hard-link-to-conf.md'));
  writeFileSync(join(t.outbox, 'pem.md'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n');
  mkdirSync(join(t.outbox, 'sub'));
  const refused = [secret, elsewhere, join(t.outbox, 'link-to-conf.md'), join(t.outbox, 'link-to-dir', 'note.md'), join(t.outbox, 'hard-link-to-conf.md'), join(t.outbox, 'pem.md'), join(t.outbox, '..', 'app.conf'), join(t.outbox, 'sub'), join(t.outbox, 'missing.md'), '/etc/hosts'];
  for (const path of refused) {
    assert.equal(await main(['issue-comment', '60', '--body-file', path], t.deps), 2, path);
  }
  assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0]);
  assert.ok(![...t.out, ...t.err].join('').includes('APP_KEY=') && ![...t.out, ...t.err].join('').includes('abc'));
});

test('an outbox that is itself a link, or a relative path, is refused even for a file inside it', () => {
  const t = setup();
  const file = t.body('hello');
  assert.equal(readBody(file, t.outbox), 'hello');
  const viaLink = join(t.root, 'outbox-link');
  symlinkSync(t.outbox, viaLink);
  assert.throws(() => readBody(join(viaLink, 'body-0.md'), viaLink), /outbox/);
  assert.throws(() => readBody(file, 'outbox'), /not absolute/);
});

test('bodies are sent on stdin, never argv; empty and oversized ones are refused', async () => {
  const t = setup();
  const untrusted = '$(rm -rf /) `x` --title=evil; --admin\n';
  assert.equal(await main(['pr', 'main', 'A title', '--repo-dir', t.worktree, '--body-file', t.body(untrusted)], t.deps), 0);
  assert.equal(await main(['pr-body', '12', '--body-file', t.body('new body')], t.deps), 0);
  assert.equal(await main(['issue-comment', '60', '--body-file', t.body('hello')], t.deps), 0);
  const gh = t.calls.filter((c) => c.file === '/bin/gh');
  assert.deepEqual(gh.map((c) => c.args), [
    ['pr', 'create', '--repo', 'me/app', '--base', 'main', '--head', 'claude/feature', '--title=A title', '--body-file', '-'],
    ['pr', 'edit', '12', '--repo', 'me/app', '--body-file', '-'],
    ['issue', 'comment', '60', '--repo', 'me/app', '--body-file', '-'],
  ]);
  assert.deepEqual(gh.map((c) => c.input), [untrusted, 'new body', 'hello']);
  assert.ok(!t.calls.some((c) => c.args.some((a) => a.includes('rm -rf') || a.includes('hello'))));
  for (const [text, re] of [['  \n', /empty/], ['x'.repeat(65_537), /over 65536 characters/]] as const) {
    const u = setup();
    assert.equal(await main(['issue-comment', '60', '--body-file', u.body(text)], u.deps), 2);
    assert.match(u.err.join(''), re);
    assert.equal(u.asked.length, 0);
  }
});

test('pr from a protected head is refused before gh runs', async () => {
  const t = setup({ run: (_f, a) => (a[0] === 'symbolic-ref' ? { stdout: 'main\n' } : undefined) });
  assert.equal(await main(['pr', 'main', 'T', '--repo-dir', t.worktree, '--body-file', t.body('b')], t.deps), 2);
  assert.equal(t.asked.length, 0);
});

test('askpass holds no secret, reads the token from descriptor 3, and answers only the pinned account on github.com', () => {
  const dir = mkdtempSync(join(tmpdir(), 'askpass-test-'));
  assert.ok(!askpassScript().includes('ghs_'));
  writeFileSync(join(dir, 'ask.sh'), askpassScript(), { mode: 0o700 });
  writeFileSync(join(dir, 'fd'), TOKEN);
  const ask = (prompt: string) => {
    const fd = openSync(join(dir, 'fd'), 'r');
    try {
      return spawnSync(join(dir, 'ask.sh'), [prompt], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe', fd] });
    } finally {
      closeSync(fd);
    }
  };
  const ACCOUNT = 'x-access-token';
  const ok = ask(`Password for 'https://${ACCOUNT}@github.com': `);
  assert.deepEqual([ok.status, ok.stdout], [0, TOKEN]);
  for (const prompt of [`Password for 'https://${ACCOUNT}@attacker.example': `, `Password for 'https://${ACCOUNT}@github.com.evil.example': `, `Password for 'https://${'other'}@github.com': `, "Username for 'https://github.com': ", '']) {
    const r = ask(prompt);
    assert.deepEqual([r.status, r.stdout], [1, ''], prompt);
  }
});

test('a rewrite in the worktree config does not redirect the push: real git, push probed from where it runs', async (ctx) => {
  const git = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find((p) => existsSync(p));
  if (!git) return ctx.skip('no git');
  const t = setup();
  const sh = (cwd: string, args: string[], env: Record<string, string> = {}) => spawnSync(git, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: t.root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env } });
  const wt = join(t.root, 'real-wt');
  mkdirSync(wt);
  sh(wt, ['init', '-q', '-b', 'feat']);
  sh(wt, ['remote', 'add', 'origin', 'https://github.com/me/app.git']);
  sh(wt, ['config', 'url.file:///nonexistent/.pushInsteadOf', 'https://github.com/']);
  sh(wt, ['config', 'http.https://github.com/.sslVerify', 'false']);
  sh(wt, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const sha = sh(wt, ['rev-parse', 'HEAD']).stdout.trim();
  assert.match(sh(wt, ['config', '--get-regexp', '^url\\.']).stdout, /pushinsteadof/i, 'control: the worktree does carry the rewrite');
  const probes: { rewrites: number | null; objectType: string; urlmatch: string; alternates: boolean }[] = [];
  const u = setup();
  u.deps.git = git;
  u.deps.run = (file, args, o) => {
    if (args[0] === 'push') {
      probes.push({ rewrites: sh(o.cwd, ['config', '--get-regexp', '^url\\.'], o.env).status, objectType: sh(o.cwd, ['cat-file', '-t', sha], o.env).stdout.trim(), urlmatch: sh(o.cwd, ['config', '--get-urlmatch', 'http.sslVerify', 'https://github.com/me/app.git'], o.env).stdout.trim(), alternates: existsSync(join(o.cwd, 'objects', 'info', 'alternates')) });
      return { code: 0, stdout: '', stderr: '' };
    }
    const r = spawnSync(file, args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  assert.equal(await main(['push', 'feat', '--repo-dir', wt], u.deps), 0, u.err.join(''));
  assert.deepEqual(probes, [{ rewrites: 1, objectType: 'commit', urlmatch: 'true', alternates: false }]);
});

test('the token is in no file: git gets it on descriptor 3 only, gh in its own environment only; never in argv, output or errors; revoked afterwards', async () => {
  const t = setup({ run: (file, a) => (file === '/bin/gh' || ['push', 'init', 'fetch'].includes(a[0]!) ? { stdout: `url ${TOKEN}\n`, stderr: file === '/bin/gh' ? `echoed ${TOKEN}\n` : '' } : undefined) });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 0);
  assert.equal(await main(['issue-comment', '60', '--body-file', t.body('hi')], t.deps), 0);
  const writes = writers(t.calls);
  assert.equal(writes.length, 4);
  for (const c of writes) {
    assert.ok(![...c.args, c.file, c.cwd, c.dir].some((v) => v.includes(TOKEN)), 'token in argv');
    assert.ok(!c.seen!.files.some((f) => f.includes(TOKEN)), 'token in a file');
    assert.ok(!c.seen!.askpass.includes(TOKEN));
    assert.equal(existsSync(c.dir), false, 'temp dir removed afterwards');
    const inEnv = Object.values(c.env).some((v) => v.includes(TOKEN));
    assert.equal(inEnv, c.file === '/bin/gh', 'the token is in the environment of gh and of nothing else');
    assert.equal(c.secretFd, c.args[0] === 'push' ? TOKEN : undefined, 'descriptor 3 for the push only');
  }
  const gh = writes.at(-1)!;
  assert.equal(gh.env.GH_TOKEN, TOKEN);
  assert.equal(gh.env.GH_CONFIG_DIR, join(gh.dir, 'gh'));
  assert.ok(!t.out.concat(t.err).join('').includes(TOKEN));
  assert.match(t.out.join(''), /url \*\*\*/);
  assert.deepEqual(t.revoked, [TOKEN, TOKEN]);
});

test('failures: a failing child exits 1, the temp dir is removed and the token revoked; a revoke that fails only warns; a malformed token never reaches a child', async () => {
  const t = setup({ run: (_f, a) => (a[0] === 'push' ? { code: 1, stderr: 'rejected\n' } : undefined), revoke: async () => { throw new Error('HTTP 500'); } });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 1);
  assert.match(t.err.join(''), /rejected[\s\S]*could not revoke the token: HTTP 500[\s\S]*git push failed \(exit 1\)/);
  assert.equal(existsSync(writers(t.calls)[0]!.dir), false);
  const u = setup({ token: async () => 'bad\ntoken' });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', u.worktree], u.deps), 1);
  assert.equal(writers(u.calls).length, 0);
  assert.ok(!u.err.join('').includes('bad\ntoken'));
});

const signalCount = (): number => process.listenerCount('SIGINT') + process.listenerCount('SIGTERM') + process.listenerCount('SIGHUP');

test('a signal removes the temp dir, revokes the token and exits; the handlers are in place before the token is minted and gone afterwards', async () => {
  const before = signalCount();
  let handlersWhileMinting = 0;
  let signalled: Promise<void> | undefined;
  const t = setup({
    token: async () => {
      handlersWhileMinting = signalCount() - before;
      return TOKEN;
    },
    run: (_f, a, call) => {
      if (a[0] === 'push') signalled = (process.listeners('SIGTERM').at(-1) as unknown as (s: string) => Promise<void>)('SIGTERM').then(() => assert.equal(existsSync(call.dir), false));
      return undefined;
    },
  });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 0);
  await signalled;
  assert.equal(handlersWhileMinting, 3);
  assert.deepEqual(t.exits, [143]);
  assert.deepEqual(t.revoked, [TOKEN], 'revoked once, by the handler; the normal exit does not revoke it again');
  assert.equal(signalCount(), before);
});

test('stale per-call folders are swept at startup; recent ones are left', () => {
  const root = mkdtempSync(join(tmpdir(), 'sweep-test-'));
  for (const name of ['run-old', 'run-new', 'keep-me']) mkdirSync(join(root, name));
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  utimesSync(join(root, 'run-old'), old, old);
  utimesSync(join(root, 'keep-me'), old, old);
  sweepStale(root);
  assert.deepEqual(readdirSync(root).sort(), ['keep-me', 'run-new']);
  assert.doesNotThrow(() => sweepStale(join(root, 'missing')));
  assert.ok(statSync(root).isDirectory());
});
