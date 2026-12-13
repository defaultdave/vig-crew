import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../settings.ts';
import { CASES } from './cases.ts';
import { agentLoginFor, assertReadOnlyGh, down, expectCases, list, prNumberIn, up, type Env, type Result } from './run.ts';

const LAUNCHER = '/inst/agent-git';
const settings = parseSettings({
  who: { login: 'Me', agents: [{ login: 'crew-app', repos: ['me/mine'] }] },
  state: { dir: '/state' },
  watch: { repos: ['me/mine', 'me/theirs'], stalledHours: 24 },
  agent: { appConfig: '/c/app.conf', repo: 'me/home', repos: ['me/mine', 'me/theirs'] },
  testbed: { mine: 'me/mine', theirs: 'me/theirs' },
});

type Call = { file: string; args: string[]; cwd?: string };
type Opts = {
  refs?: string;
  prs?: Record<string, unknown[]>;
  workflows?: Record<string, string>;
  workflowsFail?: boolean;
  /** Overrides what the launcher answers, by its arguments. */
  agent?: (args: string[]) => Partial<Result> | undefined;
  failGit?: string;
  prView?: unknown;
};

function fake(o: Opts = {}) {
  const calls: Call[] = [];
  const out: string[] = [];
  const files = new Map<string, string>();
  /** What is left in the outbox. */
  const outbox = (): string[] => [...files.keys()].filter((k) => k.startsWith('/state/'));
  const removed: string[] = [];
  const signal: { handler: (() => void) | null } = { handler: null };
  const ok = (stdout = ''): Result => ({ code: 0, stdout, stderr: '' });
  const exec: Env['exec'] = async (file, args, opts) => {
    calls.push({ file, args, ...(opts?.cwd === undefined ? {} : { cwd: opts.cwd }) });
    if (file === LAUNCHER) {
      const made = args[0] === 'pr' ? ok('https://github.com/me/x/pull/12\n') : ok(`ok ${args[0]}\n`);
      return { ...made, ...o.agent?.(args) };
    }
    if (file === 'git') {
      const verb = args.find((a) => ['rev-parse', 'checkout', 'add', 'commit', 'bundle'].includes(a));
      if (verb === o.failGit) return { code: 1, stdout: '', stderr: `${verb} broke` };
      return ok(verb === 'rev-parse' ? 'main\n' : '');
    }
    assert.equal(file, 'gh');
    const [a, b = ''] = args;
    if (a === 'repo') return ok();
    if (a === 'pr' && b === 'list') return ok(JSON.stringify(o.prs?.[args[args.indexOf('--repo') + 1] ?? ''] ?? []));
    if (a === 'pr' && b === 'view') return ok(JSON.stringify(o.prView ?? { author: { login: 'me' }, state: 'OPEN', title: 'mine', baseRefName: 'main' }));
    if (b.includes('matching-refs')) return ok(o.refs ?? '');
    if (b.endsWith('/.github/workflows')) return o.workflowsFail ? { code: 1, stdout: '', stderr: 'HTTP 404' } : ok(Object.keys(o.workflows ?? {}).join('\n'));
    const name = b.split('/').at(-1) ?? '';
    return ok(Buffer.from(o.workflows?.[name] ?? '').toString('base64'));
  };
  const run: Env = {
    settings,
    launcher: LAUNCHER,
    outbox: '/state/agent-outbox',
    exec,
    fs: {
      mkdtemp: () => '/tmp/tb',
      mkdirp: () => undefined,
      write: (p, t) => void files.set(p, t),
      readFile: () => Buffer.from('bundle bytes'),
      remove: (p) => void (files.delete(p), removed.push(p)),
      outboxWrite: (name, data) => void files.set(`/state/agent-outbox/${name}`, String(data)),
    },
    onSignal: (cleanup) => {
      signal.handler = cleanup;
      return () => void (signal.handler = null);
    },
    now: () => new Date('2026-12-13T00:00:00Z'),
    print: (t) => void out.push(t),
  };
  const agent = (verb: string): Call[] => calls.filter((c) => c.file === LAUNCHER && c.args[0] === verb);
  return { run, calls, out: () => out.join(''), outbox, removed, agent, signal };
}

const CI = 'on:\n  pull_request:\n  push:\n    branches: [main]\n';

test("the owner's gh may read and nothing else", () => {
  const reads = [['pr', 'list', '--repo', 'a/b'], ['pr', 'view', '3'], ['repo', 'clone', 'a/b', 'dir'], ['api', 'repos/a/b/contents/x', '--jq', '.content'], ['api', 'repos/a/b/git/matching-refs/heads/x', '--paginate', '--jq', '.[].ref']];
  for (const a of reads) assert.doesNotThrow(() => assertReadOnlyGh(a), a.join(' '));
  const writes = [['pr', 'create'], ['pr', 'close', '1'], ['pr', 'merge', '1'], ['issue', 'comment', '1'], ['api', 'repos/a/b/issues', '-f', 'title=x'], ['api', 'repos/a/b/pulls/1', '--method', 'PATCH'], ['api', 'repos/a/b/pulls/1', '-X', 'DELETE'], ['api', 'repos/a/b/x', '--input', '-'], ['api', 'user'], ['api', 'graphql'], ['repo', 'delete', 'a/b'], ['auth', 'token'], []];
  for (const a of writes) assert.throws(() => assertReadOnlyGh(a), /not a read/, a.join(' '));
});

test('up review-requested: pushes, then opens the PR asking the owner, in the repo where the App is not listed, all through the launcher', async () => {
  const t = fake({ workflows: { 'ci.yml': CI } });
  assert.equal(await up('review-requested', null, t.run), 0);
  assert.deepEqual(t.agent('push')[0]?.args, ['push', 'agent/testbed-review-requested-1', '--bundle', 'agent-testbed-review-requested-1.bundle', '--repo', 'me/theirs']);
  assert.deepEqual(t.agent('pr')[0]?.args, ['pr', 'main', 'testbed: review-requested 1', '--head', 'agent/testbed-review-requested-1', '--body-file', 'testbed-review-requested-1-body.md', '--repo', 'me/theirs', '--reviewer', 'Me']);
  assert.ok(t.calls.filter((c) => c.file === 'gh').every((c) => ['api', 'pr', 'repo'].includes(c.args[0] ?? '')), 'gh only reads');
  assert.match(t.out(), /ci\.yml: pull_request/, 'the workflow that will run is named');
  assert.match(t.out(), /Raised review-requested run 1 in me\/theirs: https:\/\/github\.com\/me\/x\/pull\/12/);
  assert.match(t.out(), /Review requested: me\/theirs#12 testbed: review-requested 1/);
});

test('the bundle is made from a clone of the target repo, on a branch off its default branch, with only a file under testbed/', async () => {
  const t = fake();
  await up('comment', null, t.run);
  const git = t.calls.filter((c) => c.file === 'git').map((c) => c.args.filter((a) => a !== '-c' && !/^(core|commit|user)\./.test(a)));
  assert.deepEqual(git, [['rev-parse', '--abbrev-ref', 'HEAD'], ['checkout', '--quiet', '-b', 'agent/testbed-comment-1', 'main'], ['add', '--', 'testbed/comment-1.md'], ['commit', '--quiet', '-m', 'testbed: comment 1'], ['bundle', 'create', '/tmp/tb/agent-testbed-comment-1.bundle', 'refs/heads/agent/testbed-comment-1'], ['checkout', '--quiet', 'main']]);
  assert.ok(t.calls.filter((c) => c.file === 'git').every((c) => c.cwd === '/tmp/tb/repo' && c.args.includes('core.hooksPath=/dev/null')));
  assert.deepEqual(t.calls.find((c) => c.args[0] === 'repo')?.args, ['repo', 'clone', 'me/mine', '/tmp/tb/repo', '--', '--quiet', '--no-tags', '--single-branch']);
});

test('comment: the PR is opened, then the App comments on it by the number agent-git printed; the files it handed over are removed', async () => {
  const t = fake();
  assert.equal(await up('comment', null, t.run), 0);
  assert.deepEqual(t.agent('issue-comment')[0]?.args, ['issue-comment', '12', '--body-file', 'testbed-comment-1-comment.md', '--repo', 'me/mine']);
  assert.equal(t.agent('pr')[0]?.args.includes('--reviewer'), false);
  assert.match(t.out(), /bots only/);
  assert.deepEqual(t.outbox(), [], 'outbox is emptied');
  assert.ok(t.removed.includes('/tmp/tb'));
});

test('conflict: two branches add the same file differently, the base one is pushed first, and the PR goes from one into the other', async () => {
  const t = fake();
  const texts: string[] = [];
  const write = t.run.fs.write;
  t.run.fs.write = (p, text) => (p.endsWith('conflict-1.txt') && texts.push(text), write(p, text));
  assert.equal(await up('conflict', null, t.run), 0);
  assert.deepEqual(t.agent('push').map((c) => c.args[1]), ['agent/testbed-conflict-1-base', 'agent/testbed-conflict-1']);
  assert.equal(texts.length, 2);
  assert.notEqual(texts[0], texts[1]);
  assert.deepEqual(t.agent('pr')[0]?.args.slice(1, 5), ['agent/testbed-conflict-1-base', 'testbed: conflict 1', '--head', 'agent/testbed-conflict-1']);
});

test('the run number is one past the highest branch the case already has, base branches included', async () => {
  const t = fake({ refs: 'refs/heads/agent/testbed-conflict-1\nrefs/heads/agent/testbed-conflict-4-base\nrefs/heads/agent/testbed-conflict-2\n' });
  await up('conflict', null, t.run);
  assert.deepEqual(t.agent('push').map((c) => c.args[1]), ['agent/testbed-conflict-5-base', 'agent/testbed-conflict-5']);
});

test('workflow warnings: those that run are named, none is said, and an unreadable folder is not taken as safe', async () => {
  const cases: [Opts, RegExp][] = [
    [{ workflows: { 'ci.yml': CI, 'nightly.yml': 'on:\n  schedule:\n    - cron: "0 0 * * *"\n' } }, /ci\.yml: pull_request(?![\s\S]*nightly)/],
    [{ workflows: { 'nightly.yml': 'on:\n  schedule:\n    - cron: "0 0 * * *"\n' } }, /No workflow in me\/mine runs/],
    [{ workflows: { 'ci.yml': 'on:\n  pull_request:\n    paths-ignore: ["testbed/**"]\n' } }, /No workflow in me\/mine runs/],
    [{ workflowsFail: true }, /Could not read the workflows of me\/mine[\s\S]*assume any of them may run/],
  ];
  for (const [opts, re] of cases) {
    const t = fake(opts);
    assert.equal(await up('ci-failing', null, t.run), 0);
    assert.match(t.out(), re);
    assert.ok(t.out().toLowerCase().indexOf('workflow') < t.out().indexOf('Raised'), 'the warning comes before anything is raised');
  }
});

test('a failure part way says how to clean up, and still removes the clone and the outbox files; a refusal from agent-git is not hidden', async () => {
  const t = fake({ agent: (a) => (a[0] === 'pr' ? { code: 2, stderr: 'refused: nope\n' } : undefined) });
  await assert.rejects(up('stalled', null, t.run), /agent-git pr refused: refused: nope/);
  assert.match(t.out(), /down/);
  assert.deepEqual(t.outbox(), []);
  assert.ok(t.removed.includes('/tmp/tb'));
  const g = fake({ failGit: 'bundle' });
  await assert.rejects(up('stalled', null, g.run), /git bundle failed/);
  assert.equal(g.agent('push').length, 0);
});

test('changes-requested is assisted: it needs your own open PR, then the App only reviews it; nothing is cloned or pushed', async () => {
  await assert.rejects(up('changes-requested', null, fake().run), /needs --pr/);
  const other = fake({ prView: { author: { login: 'someone' }, state: 'OPEN', title: 't' } });
  await assert.rejects(up('changes-requested', 5, other.run), /must be open and opened by Me/);
  const closed = fake({ prView: { author: { login: 'ME' }, state: 'CLOSED', title: 't' } });
  await assert.rejects(up('changes-requested', 5, closed.run), /must be open/);
  const t = fake();
  assert.equal(await up('changes-requested', 5, t.run), 0);
  assert.deepEqual(t.agent('review')[0]?.args, ['review', '5', '--event', 'request-changes', '--body-file', 'testbed-changes-requested-pr5-review.md', '--repo', 'me/mine']);
  assert.equal(t.calls.filter((c) => c.file === 'git' || c.args[0] === 'repo').length, 0);
  assert.match(t.out(), /dismiss the review yourself/);
});

test('an unknown case, and a settings file with no testbed section, are refused', async () => {
  await assert.rejects(up('nope', null, fake().run), /no such case/);
  const bare = fake();
  bare.run.settings = parseSettings({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] } });
  await assert.rejects(up('comment', null, bare.run), /no "testbed" section/);
  await assert.rejects(down(bare.run), /no "testbed" section/);
});

test('down closes only open PRs on test-bed branches, deletes only test-bed branches, in both repos, and lists what agent-git left alone', async () => {
  const t = fake({
    prs: {
      'me/mine': [{ number: 3, headRefName: 'agent/testbed-comment-1' }, { number: 4, headRefName: 'agent/real-work' }, { number: 5, headRefName: 'feature/testbed-x' }],
      'me/theirs': [{ number: 9, headRefName: 'agent/testbed-review-requested-2' }],
    },
    refs: 'refs/heads/agent/testbed-comment-1\nrefs/heads/agent/testbed-comment-1-base\n',
    agent: (a) => (a[0] === 'pr-close' && a[1] === '9' ? { code: 2, stderr: 'refused: PR #9 was not opened by this App\n' } : a[0] === 'branch-delete' && a[1] === 'agent/testbed-comment-1-base' && a.includes('me/theirs') ? { code: 2, stderr: 'refused: an open PR\n' } : undefined),
  });
  assert.equal(await down(t.run), 0);
  assert.deepEqual(t.agent('pr-close').map((c) => c.args), [['pr-close', '3', '--repo', 'me/mine'], ['pr-close', '9', '--repo', 'me/theirs']]);
  assert.deepEqual(t.agent('branch-delete').map((c) => c.args.slice(1)), [['agent/testbed-comment-1', '--repo', 'me/mine'], ['agent/testbed-comment-1-base', '--repo', 'me/mine'], ['agent/testbed-comment-1', '--repo', 'me/theirs'], ['agent/testbed-comment-1-base', '--repo', 'me/theirs']]);
  assert.match(t.out(), /closed me\/mine#3/);
  assert.match(t.out(), /left me\/theirs#9: refused: PR #9 was not opened by this App/);
  assert.match(t.out(), /left me\/theirs agent\/testbed-comment-1-base/);
  assert.match(t.out(), /Done; 2 left alone\./);
});

test('down exits 1 when agent-git fails, and carries on with the rest', async () => {
  const t = fake({ prs: { 'me/mine': [{ number: 3, headRefName: 'agent/testbed-comment-1' }] }, refs: 'refs/heads/agent/testbed-comment-1\n', agent: (a) => (a[0] === 'pr-close' ? { code: 1, stderr: 'boom' } : undefined) });
  assert.equal(await down(t.run), 1);
  assert.equal(t.agent('branch-delete').length, 2, 'both repos list the branch');
  assert.match(t.out(), /could not close me\/mine#3: boom/);
  assert.match(t.out(), /failed\./);
});

test("expect: the stalled time comes from the open PR's last activity and watch.stalledHours; without a PR it says how long", async () => {
  const t = fake({ prs: { 'me/mine': [{ number: 8, title: 'testbed: stalled 1', url: 'https://github.com/me/mine/pull/8', updatedAt: '2026-12-12T10:00:00Z', headRefName: 'agent/testbed-stalled-1' }] } });
  assert.equal(await expectCases('stalled', t.run), 0);
  assert.match(t.out(), /pull\/8/);
  assert.match(t.out(), /From 2026-12-13T10:00:00\.000Z \(24 hours after/);
  assert.match(t.out(), /Waiting on review since <time>: me\/mine#8 testbed: stalled 1/);
  const none = fake();
  await expectCases('stalled', none.run);
  assert.match(none.out(), /After 24 quiet hours/);
  await assert.rejects(expectCases('nope', none.run), /no such case/);
});

test('list and expect with no case cover every case, with its repo and mode', async () => {
  const t = fake();
  await expectCases(undefined, t.run);
  const expected = t.out();
  assert.equal(list(t.run), 0);
  for (const c of CASES) assert.ok(expected.includes(`${c.id}\n`) && t.out().includes(`${c.id}\n  repo:`), c.id);
  assert.match(t.out(), /review-requested\n {2}repo: me\/theirs \(theirs\) {3}mode: automatic/);
  assert.match(t.out(), /changes-requested\n {2}repo: me\/mine \(mine\) {3}mode: assisted/);
  assert.match(t.out(), /Note: The App cannot open a PR as you/);
});

test('the PR number is read from the URL agent-git prints, and from nothing else', () => {
  assert.equal(prNumberIn('x\nhttps://github.com/o/r/pull/42\n'), 42);
  for (const bad of ['', 'https://example.com/o/r/pull/4', 'https://github.com/o/r/issues/4', 'https://github.com/o/r/pull/0']) assert.equal(prNumberIn(bad), null, bad);
});

test('the bundle is made in the private folder and copied into the outbox as a new file, never written there by git', async () => {
  const t = fake();
  let during: string[] = [];
  const exec = t.run.exec;
  t.run.exec = async (file, args, o) => {
    if (file === LAUNCHER && args[0] === 'push') during = t.outbox();
    return exec(file, args, o);
  };
  await up('comment', null, t.run);
  assert.deepEqual(during, ['/state/agent-outbox/agent-testbed-comment-1.bundle']);
  assert.ok(!t.calls.some((c) => c.file === 'git' && c.args.some((a) => a.startsWith('/state/'))), 'no git call names the outbox');
});

test('an outbox name that cannot be created stops the run, and nothing that was not ours is removed', async () => {
  const t = fake();
  t.run.fs.outboxWrite = () => {
    throw new Error('outbox: x already exists or cannot be created');
  };
  await assert.rejects(up('comment', null, t.run), /already exists/);
  assert.deepEqual(t.removed, ['/tmp/tb'], 'only our own temp folder');
  assert.equal(t.agent('push').length, 0);
});

test('a SIGINT or SIGTERM during up removes the clone and the files in the outbox, and the listener is dropped when up ends', async () => {
  const t = fake();
  let seen: string[] = [];
  const exec = t.run.exec;
  t.run.exec = async (file, args, o) => {
    if (file === LAUNCHER && args[0] === 'pr') {
      t.signal.handler?.();
      seen = t.outbox();
    }
    return exec(file, args, o);
  };
  await up('comment', null, t.run);
  assert.deepEqual(seen, [], 'the outbox was emptied when the signal came');
  assert.ok(t.removed.includes('/tmp/tb'));
  assert.equal(t.signal.handler, null);
});

test('the assisted case reads the PR\'s own base for the workflow warning', async () => {
  const files = { 'review.yml': 'on:\n  pull_request_review:\n    branches: [develop]\n' };
  const develop = fake({ workflows: files, prView: { author: { login: 'me' }, state: 'OPEN', title: 't', baseRefName: 'develop' } });
  await up('changes-requested', 5, develop.run);
  assert.match(develop.out(), /review\.yml: pull_request_review/);
  const main = fake({ workflows: files });
  await up('changes-requested', 5, main.run);
  assert.match(main.out(), /No workflow in me\/mine runs/);
});

test('down fails when agent-git refuses the call itself (an old install, a repo off the allowlist); a refusal about the PR or branch is only left alone', async () => {
  for (const stderr of ['refused: usage: agent-git push <branch> ...\n', 'refused: "me/mine" is not a repo this tool may act on (settings agent.repos)\n']) {
    const t = fake({ prs: { 'me/mine': [{ number: 3, headRefName: 'agent/testbed-comment-1' }] }, refs: '', agent: () => ({ code: 2, stderr }) });
    assert.equal(await down(t.run), 1, stderr);
    assert.match(t.out(), /could not close me\/mine#3: refused/);
    assert.match(t.out(), /install it again/);
    assert.doesNotMatch(t.out(), /left alone/);
  }
});

test('expect names the App as the desk does: the bare slug, escaped; testbed.app picks the entry', () => {
  const login = (agents: unknown[], app?: string): string | null => {
    const s = parseSettings({ who: { login: 'me', agents }, state: { dir: '/s' }, watch: { repos: ['me/mine', 'me/theirs'] }, agent: { appConfig: '/c', repo: 'me/home', repos: ['me/mine', 'me/theirs'] }, testbed: { mine: 'me/mine', theirs: 'me/theirs', ...(app ? { app } : {}) } });
    return agentLoginFor(s, 'me/mine');
  };
  assert.equal(login([{ login: 'app/crew_app', repos: ['me/mine'] }]), 'crew\\_app');
  assert.equal(login([{ login: 'crew-app[bot]', repos: ['me/mine'] }]), 'crew-app');
  assert.equal(login([{ login: 'other', repos: ['me/mine'] }, { login: 'crew-app', repos: ['me/mine'] }], 'app/crew-app'), 'crew-app');
});
