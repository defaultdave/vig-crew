import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askpassScript, type ChildResult, type Deps, main } from './agent-git.ts';
import type { Permissions } from './token.ts';

const TOKEN = 'ghs_TOPSECRETtoken123';
const SHA = 'a'.repeat(40);
type Seen = { token: string; mode: number; hosts: string; askpass: string; alternates?: string };
type Call = { file: string; args: string[]; env: Record<string, string>; input?: string; cwd: string; dir: string; seen?: Seen };
type Override = (file: string, args: string[], call: Call) => Partial<ChildResult> | undefined;

/** A fake git and gh: reads answer like a worktree of me/app on a branch, everything else succeeds. */
function setup(over: { run?: Override; token?: (p: Permissions) => Promise<string>; revoke?: (t: string) => Promise<void>; origin?: string } = {}) {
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
  mkdirSync(worktree);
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
    run: (file, args, o) => {
      const dir = o.env.TMPDIR!;
      const call: Call = { file, args, env: o.env, cwd: o.cwd, dir, ...(o.input === undefined ? {} : { input: o.input }) };
      if (existsSync(join(dir, 'token'))) {
        call.seen = { token: readFileSync(join(dir, 'token'), 'utf8'), mode: statSync(join(dir, 'token')).mode & 0o777, hosts: readFileSync(join(dir, 'gh', 'hosts.yml'), 'utf8'), askpass: readFileSync(join(dir, 'askpass.sh'), 'utf8') };
        const alt = join(o.cwd, 'objects', 'info', 'alternates');
        if (existsSync(alt)) call.seen.alternates = readFileSync(alt, 'utf8');
      }
      calls.push(call);
      if (args[0] === 'init') mkdirSync(args.at(-1)!, { recursive: true });
      const reads: Record<string, string> = { 'rev-parse --path-format=absolute --git-common-dir': `${worktree}/.git\n`, 'config --get remote.origin.url': `${over.origin ?? 'https://github.com/me/app.git'}\n`, 'symbolic-ref --short -q HEAD': 'claude/feature\n' };
      const read = args[0] === 'rev-parse' && args[1] === '--verify' ? `${SHA}\n` : reads[args.slice(0, 4).join(' ').trim()] ?? reads[args.join(' ')];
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

const writers = (calls: Call[]) => calls.filter((c) => c.file === '/bin/gh' || c.args[0] === 'push' || c.args[0] === 'init');

test('push: the commit by id to the pinned URL from a fresh bare repo that borrows the worktree objects; no force', async () => {
  const t = setup();
  assert.equal(await main(['push', 'claude/app-identity', '--repo-dir', t.worktree], t.deps), 0);
  const [init, push] = writers(t.calls) as [Call, Call];
  assert.equal(init.args[0], 'init');
  assert.deepEqual([push.file, push.args], ['/bin/git', ['push', '--no-verify', '--porcelain', `https://${'x-access-token'}@github.com/me/app.git`, `${SHA}:refs/heads/claude/app-identity`]]);
  assert.ok(!push.args.some((a) => /^(-f|--force|--mirror|--delete)/.test(a) || a.startsWith('+')));
  assert.equal(push.cwd, join(push.dir, 'push.git'), 'runs in the bare repo, never in the worktree');
  assert.equal(push.seen?.alternates, `${t.worktree}/.git/objects\n`);
  assert.equal(push.env.GIT_ASKPASS, join(push.dir, 'askpass.sh'));
  assert.equal(push.env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(push.env.HOME, '/h/x');
  assert.deepEqual(Object.keys(push.env).filter((k) => !/^(GIT_|PATH$|HOME$|TMPDIR$|LANG$|LC_ALL$)/.test(k)), []);
  assert.deepEqual(t.asked, [{ contents: 'write' }]);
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

test('bodies come only from the outbox: the App config, its key, other folders and links out of it are refused', async () => {
  const t = setup();
  const secret = join(t.root, 'app.conf');
  writeFileSync(secret, 'APP_KEY=/somewhere/key\n');
  mkdirSync(join(t.root, 'other'));
  const elsewhere = join(t.root, 'other', 'note.md');
  writeFileSync(elsewhere, 'not in the outbox');
  symlinkSync(secret, join(t.outbox, 'link-to-conf.md'));
  symlinkSync(join(t.root, 'other'), join(t.outbox, 'link-to-dir'));
  mkdirSync(join(t.outbox, 'sub'));
  const refused = [secret, elsewhere, join(t.outbox, 'link-to-conf.md'), join(t.outbox, 'link-to-dir', 'note.md'), join(t.outbox, '..', 'app.conf'), join(t.outbox, 'sub'), join(t.outbox, 'missing.md'), '/etc/hosts'];
  for (const path of refused) {
    assert.equal(await main(['issue-comment', '60', '--body-file', path], t.deps), 2, path);
  }
  assert.deepEqual([t.asked.length, writers(t.calls).length], [0, 0]);
  assert.ok(!t.out.join('').includes('APP_KEY'));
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
  for (const [text, re] of [['  \n', /empty/], ['x'.repeat(65_537), /65537 characters/]] as const) {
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

test('askpass answers only the password prompt of the pinned account on github.com', () => {
  const dir = mkdtempSync(join(tmpdir(), 'askpass-test-'));
  writeFileSync(join(dir, 'token'), TOKEN);
  writeFileSync(join(dir, 'ask.sh'), askpassScript(join(dir, 'token')), { mode: 0o700 });
  const ask = (prompt: string) => spawnSync(join(dir, 'ask.sh'), [prompt], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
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
  const probes: { rewrites: number | null; objectType: string; urlmatch: string }[] = [];
  const u = setup({ origin: undefined });
  u.deps.git = git;
  u.deps.run = (file, args, o) => {
    if (args[0] === 'push') {
      probes.push({ rewrites: sh(o.cwd, ['config', '--get-regexp', '^url\\.'], o.env).status, objectType: sh(o.cwd, ['cat-file', '-t', sha], o.env).stdout.trim(), urlmatch: sh(o.cwd, ['config', '--get-urlmatch', 'http.sslVerify', 'https://github.com/me/app.git'], o.env).stdout.trim() });
      return { code: 0, stdout: '', stderr: '' };
    }
    const r = spawnSync(file, args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  assert.equal(await main(['push', 'feat', '--repo-dir', wt], u.deps), 0, u.err.join(''));
  assert.deepEqual(probes, [{ rewrites: 1, objectType: 'commit', urlmatch: 'true' }]);
});

test('the token: only in files that exist during the call, never in argv, env, output or errors; revoked afterwards', async () => {
  const t = setup({ run: (file, a) => (file === '/bin/gh' || a[0] === 'push' || a[0] === 'init' ? { stdout: `url ${TOKEN}\n`, stderr: file === '/bin/gh' ? `echoed ${TOKEN}\n` : '' } : undefined) });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 0);
  assert.equal(await main(['issue-comment', '60', '--body-file', t.body('hi')], t.deps), 0);
  const writes = writers(t.calls);
  assert.equal(writes.length, 3);
  for (const c of writes) {
    assert.ok(![...c.args, ...Object.values(c.env), c.file, c.cwd].some((v) => v.includes(TOKEN)), 'token in argv or env');
    assert.equal(c.seen?.token, TOKEN);
    assert.equal(c.seen?.mode, 0o600);
    assert.match(c.seen!.hosts, new RegExp(`oauth_token: ${TOKEN}`));
    assert.ok(!c.seen!.askpass.includes(TOKEN), 'the askpass script holds a path, not the token');
    assert.equal(existsSync(c.dir), false, 'temp dir removed afterwards');
  }
  assert.ok(!t.out.concat(t.err).join('').includes(TOKEN));
  assert.match(t.out.join(''), /url \*\*\*/);
  const gh = writes.at(-1)!;
  assert.equal(gh.env.GH_CONFIG_DIR, join(gh.dir, 'gh'));
  assert.ok(!('GH_TOKEN' in gh.env) && !('GITHUB_TOKEN' in gh.env));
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

test('a signal removes the temp dir and exits; the handlers are gone afterwards', async () => {
  const before = SIGNALS_COUNT();
  const t = setup({
    run: (_f, a, call) => {
      if (a[0] !== 'push') return undefined;
      assert.equal(SIGNALS_COUNT(), before + 3);
      process.listeners('SIGTERM').at(-1)!('SIGTERM');
      assert.equal(existsSync(call.dir), false);
      return undefined;
    },
  });
  assert.equal(await main(['push', 'claude/x', '--repo-dir', t.worktree], t.deps), 0);
  assert.deepEqual(t.exits, [143]);
  assert.equal(SIGNALS_COUNT(), before);
});

function SIGNALS_COUNT(): number {
  return process.listenerCount('SIGINT') + process.listenerCount('SIGTERM') + process.listenerCount('SIGHUP');
}
