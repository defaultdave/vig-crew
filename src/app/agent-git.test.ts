import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askpassScript, type ChildResult, type Deps, main, readBody, readOutboxFile, sweepStale } from './agent-git.ts';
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
function setup(over: { run?: Override; token?: (p: Permissions) => Promise<string>; revoke?: (t: string) => Promise<void>; defaultBranch?: string } = {}) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const asked: Permissions[] = [];
  const revoked: string[] = [];
  const exits: number[] = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-git-test-')));
  const outbox = join(root, 'outbox');
    mkdirSync(outbox);
  let n = 0;
  const deps: Deps = {
    git: '/bin/git',
    gh: '/bin/gh',
    repo: 'me/app',
    outbox,
    branchPrefix: 'claude/',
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
      const read = args[0] === 'rev-parse' && args[1] === '--verify' ? `${SHA}\n` : undefined;
      return { code: 0, stdout: read ?? `ok ${file}\n`, stderr: '', ...over.run?.(file, args, call) };
    },
    print: (t) => out.push(t),
    warn: (t) => err.push(t),
    exit: (c) => void exits.push(c),
  };
  /** Writes a body into the outbox and returns its bare name. */
  const body = (text: string): string => {
    const name = `body-${n++}.md`;
    writeFileSync(join(outbox, name), text);
    return name;
  };
  const bundle = (name = 'b.bundle'): string => {
    writeFileSync(join(outbox, name), 'fake bundle');
    return name;
  };
  return { deps, calls, out, err, asked, revoked, exits, root, outbox, body, bundle };
}

const writers = (calls: Call[]) => calls.filter((c) => c.file === '/bin/gh' || ['push', 'init', 'fetch', 'bundle'].includes(c.args[0]!));

test('push: the bundle is copied into the run folder, verified, one branch fetched into a fresh bare repo, then pushed by commit id to the pinned URL', async () => {
  const t = setup();
  assert.equal(await main(['push', 'claude/app-identity', '--bundle', t.bundle()], t.deps), 0);
  const [init, verify, fetch, push] = writers(t.calls) as [Call, Call, Call, Call];
  assert.deepEqual([init.args[0], verify.args.slice(0, 2), fetch.args[0]], ['init', ['bundle', 'verify'], 'fetch']);
  const copy = join(init.dir, 'in.bundle');
  assert.deepEqual(verify.args, ['bundle', 'verify', copy]);
  assert.deepEqual(fetch.args, ['fetch', '--quiet', '--no-tags', '--', copy, 'refs/heads/claude/app-identity:refs/heads/claude/app-identity']);
  const keys = (c: Call): string[] => Object.entries(c.env).filter(([k]) => k.startsWith('GIT_CONFIG_KEY_')).map(([, v]) => v);
  assert.ok(keys(fetch).includes('transfer.fsckObjects') && keys(fetch).includes('protocol.file.allow'));
  assert.ok(!keys(push).includes('protocol.file.allow') && !keys(verify).includes('protocol.file.allow'), 'local files are allowed for the fetch only');
  assert.deepEqual([push.file, push.args], ['/bin/git', ['push', '--no-verify', '--porcelain', `https://${'x-access-token'}@github.com/me/app.git`, `${SHA}:refs/heads/claude/app-identity`]]);
  assert.ok(!push.args.some((a) => /^(-f|--force|--mirror|--delete)/.test(a) || a.startsWith('+')));
  assert.equal(push.cwd, join(push.dir, 'push.git'), 'runs in the bare repo');
  assert.equal(push.env.GIT_ASKPASS, join(push.dir, 'askpass.sh'));
  assert.equal(push.env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(push.env.HOME, '/h/x');
  assert.deepEqual(Object.keys(push.env).filter((k) => !/^(GIT_|PATH$|HOME$|TMPDIR$|LANG$|LC_ALL$)/.test(k)), []);
  assert.deepEqual(t.asked, [{ contents: 'write' }]);
  assert.ok(t.calls.every((c) => c.cwd.startsWith(join(t.root, 'run'))), 'no git call runs anywhere the agent chose');
});

test('push goes only to branches under the agent prefix, and never to the default branch, whatever it is called; the token is still revoked', async () => {
  for (const branch of ['release/1.0', 'gh-pages', 'someone-elses-pr', 'claude', 'claude/', 'Claude/x']) {
    const t = setup();
    assert.equal(await main(['push', branch, '--bundle', t.bundle()], t.deps), 2, branch);
    assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0], branch);
  }
});

test('a branch that is the default branch is refused even under the prefix, and the token is revoked', async () => {
  const t = setup({ defaultBranch: 'claude/Trunk' });
  assert.equal(await main(['push', 'claude/trunk', '--bundle', t.bundle()], t.deps), 2);
  assert.match(t.err.join(''), /default branch/);
  assert.equal(writers(t.calls).length, 0);
  assert.deepEqual(t.revoked, [TOKEN]);
});

test('the permissions each command asks for are only what it needs', async () => {
  const cases: [string[], Permissions][] = [
    [['push', 'claude/x', '--bundle', '{bundle}'], { contents: 'write' }],
    [['pr', 'main', 'T', '--head', 'claude/x', '--body-file', '{body}'], { contents: 'read', pull_requests: 'write' }],
    [['pr-body', '12', '--body-file', '{body}'], { pull_requests: 'write' }],
    [['issue-comment', '60', '--body-file', '{body}'], { issues: 'write' }],
  ];
  for (const [argv, want] of cases) {
    const t = setup();
    const [b, bundle] = [t.body('text'), t.bundle()];
    assert.equal(await main(argv.map((a) => a.replace('{bundle}', bundle).replace('{body}', b)), t.deps), 0, argv.join(' '));
    assert.deepEqual(t.asked, [want], argv.join(' '));
  }
});

test('refused before any token is minted or write is started', async () => {
  const cases: [string[], RegExp][] = [
    [['push', 'main', '--bundle', '{bundle}'], /protected/],
    [['push', 'MAIN', '--bundle', '{bundle}'], /protected/],
    [['push', '+claude/x', '--bundle', '{bundle}'], /not a plain/],
    [['push', 'claude/x:main', '--bundle', '{bundle}'], /not a plain/],
    [['push', 'a..b', '--bundle', '{bundle}'], /not a plain/],
    [['push', 'claude/x'], /usage/],
    [['push', 'claude/x', '--repo-dir', '/somewhere', '--bundle', '{bundle}'], /usage/],
    [['push', 'claude/x', '--bundle', '{bundle}', '--force'], /usage/],
    [['push', 'claude/x', '--bundle', 'sub/b.bundle'], /bare file name/],
    [['push', 'claude/x', '--bundle', '../b.bundle'], /bare file name/],
    [['push', 'claude/x', '--bundle', 'missing.bundle'], /cannot read/],
    [['pr', 'main', 'Two\nlines', '--head', 'claude/x', '--body-file', '{body}'], /title/],
    [['pr', 'main', 'T', '--head', 'feature/x', '--body-file', '{body}'], /must start with claude\//],
    [['pr', 'main', 'T', '--head', 'main', '--body-file', '{body}'], /protected|must start/],
    [['pr', 'main', 'T', '--body-file', '{body}'], /usage/],
    [['pr', 'main', 'T', '--head', 'claude/x', '--body', 'inline'], /usage/],
    [['pr-body', 'abc', '--body-file', '{body}'], /PR number/],
    [['pr-body', '12'], /usage/],
    [['issue-comment', '0', '--body-file', '{body}'], /issue number/],
    [['merge', '1'], /usage/],
    [[], /usage/],
  ];
  for (const [argv, re] of cases) {
    const t = setup();
    const [b, bundle] = [t.body('text'), t.bundle()];
    assert.equal(await main(argv.map((a) => a.replace('{bundle}', bundle).replace('{body}', b)), t.deps), 2, argv.join(' '));
    assert.match(t.err.join(''), re, argv.join(' '));
    assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0], argv.join(' '));
  }
});

test('only a bare file name from the outbox is read: nested paths, absolute paths, the App config, links, extra names and key text are refused', async () => {
  const t = setup();
  const secret = join(t.root, 'app.conf');
  writeFileSync(secret, 'APP_KEY=/somewhere/key\n');
  mkdirSync(join(t.root, 'other'));
  writeFileSync(join(t.root, 'other', 'note.md'), 'not in the outbox');
  mkdirSync(join(t.outbox, 'sub'));
  writeFileSync(join(t.outbox, 'sub', 'note.md'), 'one level down is still not a direct child');
  symlinkSync(secret, join(t.outbox, 'link-to-conf.md'));
  symlinkSync(join(t.root, 'other'), join(t.outbox, 'link-to-dir'));
  linkSync(secret, join(t.outbox, 'hard-link-to-conf.md'));
  writeFileSync(join(t.outbox, 'pem.md'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n');
  const refused = [secret, join(t.outbox, 'body.md'), 'sub/note.md', 'link-to-dir/note.md', '../app.conf', '..', '.', '', 'link-to-conf.md', 'hard-link-to-conf.md', 'pem.md', 'sub', 'missing.md', '/etc/hosts'];
  for (const name of refused) {
    assert.equal(await main(['issue-comment', '60', '--body-file', name], t.deps), 2, JSON.stringify(name));
  }
  assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0]);
  assert.ok(![...t.out, ...t.err].join('').includes('APP_KEY=') && ![...t.out, ...t.err].join('').includes('abc'));
});

test('an outbox that is itself a link or is relative is refused, and the working folder is put back after a read', () => {
  const t = setup();
  const name = basenameOf(t.body('hello'));
  const cwd = process.cwd();
  assert.equal(readBody(name, t.outbox), 'hello');
  assert.equal(process.cwd(), cwd);
  const viaLink = join(t.root, 'outbox-link');
  symlinkSync(t.outbox, viaLink);
  assert.throws(() => readBody(name, viaLink), /outbox/);
  assert.throws(() => readBody(name, 'outbox'), /not absolute/);
  assert.throws(() => readOutboxFile('nope', t.outbox, 10), /cannot read/);
  assert.throws(() => readOutboxFile(name, t.outbox, 2), /too large/);
  assert.equal(process.cwd(), cwd);
});

const basenameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

test('bodies are sent on stdin, never argv; empty and oversized ones are refused', async () => {
  const t = setup();
  const untrusted = '$(rm -rf /) `x` --title=evil; --admin\n';
  assert.equal(await main(['pr', 'main', 'A title', '--head', 'claude/feature', '--body-file', basenameOf(t.body(untrusted))], t.deps), 0);
  assert.equal(await main(['pr-body', '12', '--body-file', basenameOf(t.body('new body'))], t.deps), 0);
  assert.equal(await main(['issue-comment', '60', '--body-file', basenameOf(t.body('hello'))], t.deps), 0);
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
    assert.equal(await main(['issue-comment', '60', '--body-file', basenameOf(u.body(text))], u.deps), 2);
    assert.match(u.err.join(''), re);
    assert.equal(u.asked.length, 0);
  }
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

test('a real bundle: only the requested branch lands in a bare repo with no url rewrites or alternates, and nothing runs outside the run folder', async (ctx) => {
  const git = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find((p) => existsSync(p));
  if (!git) return ctx.skip('no git');
  const u = setup();
  const sh = (cwd: string, args: string[], env: Record<string, string> = {}) => spawnSync(git, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: u.root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env } });
  const wt = join(u.root, 'agent-wt');
  mkdirSync(wt);
  sh(wt, ['init', '-q', '-b', 'claude/feat']);
  sh(wt, ['config', 'url.file:///nonexistent/.pushInsteadOf', 'https://github.com/']);
  sh(wt, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x']);
  sh(wt, ['branch', 'claude/other']);
  const sha = sh(wt, ['rev-parse', 'HEAD']).stdout.trim();
  assert.equal(sh(wt, ['bundle', 'create', join(u.outbox, 'feat.bundle'), 'refs/heads/claude/feat', 'refs/heads/claude/other']).status, 0);
  const probes: { refs: string; type: string; rewrites: number | null; alternates: boolean }[] = [];
  u.deps.git = git;
  u.deps.run = (file, args, o) => {
    assert.ok(o.cwd.startsWith(join(u.root, 'run')), `cwd ${o.cwd} is ours`);
    if (args[0] === 'push') {
      probes.push({ refs: sh(o.cwd, ['for-each-ref', '--format=%(refname)'], o.env).stdout.trim(), type: sh(o.cwd, ['cat-file', '-t', sha], o.env).stdout.trim(), rewrites: sh(o.cwd, ['config', '--get-regexp', '^url\\.'], o.env).status, alternates: existsSync(join(o.cwd, 'objects', 'info', 'alternates')) });
      return { code: 0, stdout: '', stderr: '' };
    }
    const r = spawnSync(file, args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  assert.equal(await main(['push', 'claude/feat', '--bundle', 'feat.bundle'], u.deps), 0, u.err.join(''));
  assert.deepEqual(probes, [{ refs: 'refs/heads/claude/feat', type: 'commit', rewrites: 1, alternates: false }]);
  writeFileSync(join(u.outbox, 'junk.bundle'), 'not a bundle at all');
  assert.equal(await main(['push', 'claude/feat', '--bundle', 'junk.bundle'], u.deps), 1, 'a bundle that does not verify is a failure, and the token is revoked');
  assert.equal(u.revoked.length, 2);
});

test('the token is in no file: git gets it on descriptor 3 only, gh in its own environment only; never in argv, output or errors; revoked afterwards', async () => {
  const t = setup({ run: (file, a) => (file === '/bin/gh' || ['push', 'init', 'fetch', 'bundle'].includes(a[0]!) ? { stdout: `url ${TOKEN}\n`, stderr: file === '/bin/gh' ? `echoed ${TOKEN}\n` : '' } : undefined) });
  assert.equal(await main(['push', 'claude/x', '--bundle', t.bundle()], t.deps), 0);
  assert.equal(await main(['issue-comment', '60', '--body-file', t.body('hi')], t.deps), 0);
  const writes = writers(t.calls);
  assert.equal(writes.length, 5);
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
  assert.equal(await main(['push', 'claude/x', '--bundle', t.bundle()], t.deps), 1);
  assert.match(t.err.join(''), /rejected[\s\S]*could not revoke the token: HTTP 500[\s\S]*git push failed \(exit 1\)/);
  assert.equal(existsSync(writers(t.calls)[0]!.dir), false);
  const u = setup({ token: async () => 'bad\ntoken' });
  assert.equal(await main(['push', 'claude/x', '--bundle', u.bundle()], u.deps), 1);
  assert.equal(writers(u.calls).length, 0);
  assert.ok(!u.err.join('').includes('bad\ntoken'));
});

const signalCount = (): number => process.listenerCount('SIGINT') + process.listenerCount('SIGTERM') + process.listenerCount('SIGHUP');
const lastHandler = (): ((s: string) => Promise<void>) => process.listeners('SIGTERM').at(-1) as unknown as (s: string) => Promise<void>;

test('a signal during the call removes the temp dir, revokes the token and exits; the handlers are in place before the token is minted, and stay until the revoke is done', async () => {
  const before = signalCount();
  let whileMinting = 0;
  let signalled: Promise<void> | undefined;
  let during = -1;
  const t = setup({
    token: async () => {
      whileMinting = signalCount() - before;
      return TOKEN;
    },
    revoke: async (token) => {
      during = signalCount() - before;
      t.revoked.push(token);
    },
    run: (_f, a, call) => {
      if (a[0] === 'push') signalled = lastHandler()('SIGTERM').then(() => assert.equal(existsSync(call.dir), false));
      return undefined;
    },
  });
  assert.equal(await main(['push', 'claude/x', '--bundle', t.bundle()], t.deps), 0);
  await signalled;
  assert.equal(whileMinting, 3);
  assert.equal(during, 3, 'the handlers are still there while the DELETE runs');
  assert.deepEqual(t.exits, [143]);
  assert.deepEqual(t.revoked, [TOKEN], 'revoked once, though both the handler and the normal exit ask');
  assert.equal(signalCount(), before);
});

test('a second signal while the first is revoking does nothing; a signal while the token is still being minted revokes it once it arrives', async () => {
  let release: (t: string) => void = () => undefined;
  let revokeStarted = 0;
  const t = setup({ token: () => new Promise((r) => (release = r)), revoke: async (token) => void (revokeStarted++, t.revoked.push(token)) });
  const running = main(['issue-comment', '60', '--body-file', t.body('hi')], t.deps);
  const first = lastHandler()('SIGTERM');
  const second = lastHandler()('SIGTERM');
  release(TOKEN);
  await Promise.all([first, second, running]);
  assert.deepEqual([t.revoked, revokeStarted], [[TOKEN], 1]);
  assert.deepEqual(t.exits, [143], 'one exit, not two');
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
