import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { applyPlan, differingLines, formatPlan, ok, planLink, repoRoots, runLink, type Action } from './link.ts';

/** A repo folder with crew/agents/{a,b}.md, and an empty target folder outside it. All in one temp folder. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crew-link-')));
  const crewDir = join(root, 'repo', 'crew');
  mkdirSync(join(crewDir, 'agents'), { recursive: true });
  writeFileSync(join(crewDir, 'agents', 'a.md'), 'one\ntwo\nthree\n');
  writeFileSync(join(crewDir, 'agents', 'b.md'), 'bee\n');
  writeFileSync(join(crewDir, 'agents', 'notes.txt'), 'not a piece\n');
  const target = join(root, 'target');
  mkdirSync(target);
  return { root, crewDir, target, source: (n: string) => join(crewDir, 'agents', n) };
}
const actions = (crewDir: string, target: string): Action[] => planLink({ crewDir, target }).steps.map((s) => s.action);

test('what each state of a file in the target plans', () => {
  const cases: [string, (t: ReturnType<typeof setup>) => void, Action, RegExp][] = [
    ['absent', () => {}, 'link', /create link/],
    ['linked', (t) => symlinkSync(t.source('a.md'), join(t.target, 'a.md')), 'linked', /already linked/],
    ['identical file', (t) => writeFileSync(join(t.target, 'a.md'), 'one\ntwo\nthree\n'), 'replace', /keep it as a\.md\.pre-crew/],
    ['different file', (t) => writeFileSync(join(t.target, 'a.md'), 'one\nTWO\nthree\nfour\n'), 'differs', /2 lines only in the target file, 1 only in the crew copy/],
    ['link elsewhere', (t) => symlinkSync(t.source('b.md'), join(t.target, 'a.md')), 'elsewhere', /a link to .*b\.md/],
    ['link that does not resolve', (t) => symlinkSync(join(t.target, 'gone'), join(t.target, 'a.md')), 'elsewhere', /refused/],
    ['a folder', (t) => mkdirSync(join(t.target, 'a.md')), 'blocked', /not a regular file/],
    ['identical file but the backup name is taken', (t) => (writeFileSync(join(t.target, 'a.md'), 'one\ntwo\nthree\n'), writeFileSync(join(t.target, 'a.md.pre-crew'), 'old')), 'blocked', /already exists/],
  ];
  for (const [name, arrange, want, note] of cases) {
    const t = setup();
    arrange(t);
    const step = planLink({ crewDir: t.crewDir, target: t.target }).steps[0];
    assert.equal(step?.name, 'a.md', name);
    assert.equal(step?.action, want, name);
    assert.match(step?.note ?? '', note, name);
  }
});

test('only .md files in agents are pieces, and a plan changes nothing', () => {
  const t = setup();
  const plan = planLink({ crewDir: t.crewDir, target: t.target });
  assert.deepEqual(plan.steps.map((s) => s.name), ['a.md', 'b.md']);
  assert.deepEqual(readdirSync(t.target), []);
  assert.equal(ok(plan), true);
});

test('the difference note shows counts and no content', () => {
  const t = setup();
  writeFileSync(join(t.target, 'a.md'), 'secret one\ntwo\nthree\n');
  const text = formatPlan(planLink({ crewDir: t.crewDir, target: t.target }), false);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /1 line only in the target file, 1 only in the crew copy/);
});

test('apply links what is absent, replaces what is identical, and leaves the rest alone', () => {
  const t = setup();
  writeFileSync(join(t.target, 'a.md'), 'one\ntwo\nthree\n');
  writeFileSync(join(t.target, 'b.md'), 'mine\n');
  const plan = planLink({ crewDir: t.crewDir, target: t.target });
  assert.equal(ok(plan), false);
  const { done } = applyPlan(plan);
  assert.deepEqual(done.map((s) => s.name), ['a.md']);
  assert.equal(readlinkSync(join(t.target, 'a.md')), t.source('a.md'));
  assert.equal(readFileSync(join(t.target, 'a.md.pre-crew'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(lstatSync(join(t.target, 'a.md.pre-crew')).isFile(), true);
  assert.equal(readFileSync(join(t.target, 'b.md'), 'utf8'), 'mine\n');
  assert.deepEqual(actions(t.crewDir, t.target), ['linked', 'differs']);
});

test('a second apply does nothing', () => {
  const t = setup();
  assert.equal(applyPlan(planLink({ crewDir: t.crewDir, target: t.target })).done.length, 2);
  const again = planLink({ crewDir: t.crewDir, target: t.target });
  assert.deepEqual([ok(again), applyPlan(again).done.length], [true, 0]);
  assert.equal(formatPlan(again, true), 'a.md: already linked\nb.md: already linked');
});

test('a target that is a link is resolved and named first, and the work happens in the real folder', () => {
  const t = setup();
  const alias = join(t.root, 'alias');
  symlinkSync(t.target, alias);
  const plan = planLink({ crewDir: t.crewDir, target: alias });
  assert.equal(plan.folder, t.target);
  assert.match(formatPlan(plan, false).split('\n')[0] ?? '', new RegExp(`^${alias} is a link; acting in its real folder ${t.target}$`));
  applyPlan(plan);
  assert.equal(readlinkSync(join(t.target, 'a.md')), t.source('a.md'));
});

test('a target inside the repo, a missing target and a file target are refused whole', () => {
  const t = setup();
  const inside = join(t.root, 'repo', 'out');
  mkdirSync(inside);
  const viaLink = join(t.root, 'sneaky');
  symlinkSync(inside, viaLink);
  writeFileSync(join(t.root, 'plain'), 'x');
  for (const [target, why] of [[inside, /inside this repo/], [viaLink, /inside this repo/], [join(t.root, 'nope'), /does not exist/], [join(t.root, 'plain'), /not a folder/]] as const) {
    const plan = planLink({ crewDir: t.crewDir, target });
    assert.match(plan.refusal ?? '', why, target);
    assert.equal(ok(plan), false);
    assert.deepEqual(applyPlan(plan), { done: [], failed: null });
  }
  assert.deepEqual(readdirSync(inside), []);
});

test('an empty crew is ok and says so', () => {
  const t = setup();
  const empty = join(t.root, 'other', 'crew');
  mkdirSync(empty, { recursive: true });
  const plan = planLink({ crewDir: empty, target: t.target });
  assert.deepEqual([ok(plan), formatPlan(plan, false)], [true, 'no pieces in crew/']);
});

test('differing lines, as counts', () => {
  const cases: [string, string, number, number][] = [
    ['a\nb', 'a\nb', 0, 0],
    ['a\nb\nc', 'a\nc', 1, 0],
    ['a\nc', 'a\nb\nc', 0, 1],
    ['a\nX', 'a\nY', 1, 1],
    ['', 'a', 1, 1],
  ];
  for (const [a, b, onlyInTarget, onlyInCrew] of cases) assert.deepEqual(differingLines(a, b), { onlyInTarget, onlyInCrew }, `${a} | ${b}`);
});

test('the command: exit 0 when linkable, 1 on a refusal, 2 on bad usage; print mode changes nothing', () => {
  const t = setup();
  const run = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL('./main.ts', import.meta.url)), ...args], { encoding: 'utf8' });
  const printed = run('link', '--target', t.target);
  // from a linked worktree (where an agent may be running this suite) the command refuses, by design
  const inWorktree = repoRoots(fileURLToPath(new URL('../../crew', import.meta.url))).linkedWorktree;
  assert.equal(printed.status, inWorktree ? 1 : 0);
  assert.match(printed.stdout, /spec-compliance\.md: create link .* -> .*crew\/agents\/spec-compliance\.md/);
  assert.deepEqual(readdirSync(t.target), []);
  writeFileSync(join(t.target, 'perf-check.md'), 'not the crew copy\n');
  assert.equal(run('link', '--target', t.target).status, 1);
  assert.equal(run('--target', t.target).status, 2);
  assert.equal(run('link', '--target', join(t.root, 'nope')).status, 1);
});

const gitIn = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.email=none', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

/** A real git repo with a crew/ folder, and a linked worktree of it. */
function setupWorktree() {
  const t = setup();
  const main = join(t.root, 'repo');
  gitIn(main, 'init', '-q');
  gitIn(main, 'add', '.');
  gitIn(main, 'commit', '-q', '-m', 'init');
  const wt = join(main, '.claude', 'worktrees', 'w1');
  assert.equal(gitIn(main, 'worktree', 'add', '-q', '-b', 'w1', wt).status, 0);
  return { ...t, main, wt, wtCrew: join(wt, 'crew') };
}

test('run from a linked worktree: a target in the main checkout is refused, and nothing is applied', () => {
  const t = setupWorktree();
  const inMain = join(t.main, 'docs');
  mkdirSync(inMain);
  const plan = planLink({ crewDir: t.wtCrew, target: inMain });
  assert.match(plan.refusal ?? '', /inside this repo/);
  assert.equal(ok(plan), false);

  const plain = planLink({ crewDir: t.wtCrew, target: t.target });
  assert.match(plain.worktree ?? '', /linked worktree of .*repo: run this from/);
  assert.equal(ok(plain), false);
  assert.match(formatPlan(plain, false), /^refused: .*linked worktree/m);
  const lines: string[] = [];
  assert.equal(runLink({ crewDir: t.wtCrew, target: t.target, apply: true }, (l) => lines.push(l)), 1);
  assert.deepEqual(readdirSync(t.target), []);
  assert.match(lines.join('\n'), /apply: nothing changed/);
});

test('run from the main checkout of a git repo: no worktree note, links point at the main checkout', () => {
  const t = setupWorktree();
  const plan = planLink({ crewDir: t.crewDir, target: t.target });
  assert.equal(plan.worktree, null);
  assert.equal(ok(plan), true);
  assert.equal(runLink({ crewDir: t.crewDir, target: t.target, apply: true }, () => {}), 0);
  assert.equal(readlinkSync(join(t.target, 'a.md')), t.source('a.md'));
});

test('apply prints the real folder before it changes anything, then each step', () => {
  const t = setup();
  const alias = join(t.root, 'alias');
  symlinkSync(t.target, alias);
  const seen: { line: string; files: string[] }[] = [];
  const code = runLink({ crewDir: t.crewDir, target: alias, apply: true }, (line) => seen.push({ line, files: readdirSync(t.target) }));
  assert.equal(code, 0);
  assert.equal(seen[0]?.line.split('\n')[0], `${alias} is a link; acting in its real folder ${t.target}`);
  assert.deepEqual(seen[0]?.files, [], 'the plan is printed before the first change');
  assert.deepEqual(seen.slice(1).map((s) => s.line.replace(/ -> .*/, '')), [`done: a.md: created link ${join(t.target, 'a.md')}`, `done: b.md: created link ${join(t.target, 'b.md')}`]);
});

test('a step that throws is named, with what was done before it and what was not tried; exit 1, not 2', { skip: process.getuid?.() === 0 }, () => {
  const t = setup();
  const alias = join(t.root, 'alias');
  symlinkSync(t.target, alias);
  writeFileSync(join(t.target, 'b.md'), 'bee\n'); // identical: needs a rename into the folder
  // a.md links fine; b.md is replaced by a rename, which a read-only folder refuses once a.md has been linked
  const lines: string[] = [];
  const plan = planLink({ crewDir: t.crewDir, target: alias });
  const code = runLink({ crewDir: t.crewDir, target: alias, apply: true }, (l) => {
    lines.push(l);
    if (l.startsWith('done: a.md')) chmodSync(t.target, 0o555);
  });
  chmodSync(t.target, 0o755);
  assert.equal(plan.steps.length, 2);
  assert.equal(code, 1);
  assert.match(lines[0] ?? '', /is a link; acting in its real folder/);
  const text = lines.join('\n');
  assert.match(text, /done: a\.md: created link/);
  assert.match(text, /FAILED: b\.md: .*EACCES/);
  assert.match(text, /stopped there; done before it: a\.md; not tried: nothing/);
  assert.equal(readFileSync(join(t.target, 'b.md'), 'utf8'), 'bee\n');
});
