/**
 * The test-bed commands: `list`, `up <case>`, `down`, `expect [case]` (issue 61).
 *
 * Every write to GitHub goes through the installed `agent-git` launcher, as the owner's App: pushes, PRs, comments, reviews,
 * closing PRs and deleting branches. The owner's own `gh` is used to read only, and {@link assertReadOnlyGh} refuses anything
 * else, so this module has no way to write as the owner. Everything it makes is on a branch `<prefix>testbed-<case>-<n>` and in
 * files under `testbed/`; `down` closes the App's PRs on those branches and deletes them, and touches nothing else.
 * All I/O is passed in ({@link Env}), so tests never touch the network or the file system.
 */
import { CASES, caseById, type CaseDef, type ExpectCtx, type Plan, type PlannedFile } from './cases.ts';
import { wouldFire, type Activity, type WorkflowFile } from './workflows.ts';
import { escapeMd } from '../notify/desk.ts';
import { agentKey } from '../poll/observe.ts';
import type { Settings } from '../settings.ts';

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The App's name as the desk prints an author: the bare slug (`app/x`, `x[bot]` and `x` are one), escaped for Markdown.
 * It comes from the `testbed.app` entry when settings name one, else from the first `who.agents` entry that lists the repo; `null` when none does.
 */
export function agentLoginFor(settings: Settings, repo: string): string | null {
  const named = settings.testbed?.app;
  const entry = named ? settings.who.agents.find((a) => agentKey(a.login) === agentKey(named)) : settings.who.agents.find((a) => a.repos.some((r) => same(r, repo)));
  return entry ? escapeMd(agentKey(entry.login)) : null;
}

export type Result = { code: number; stdout: string; stderr: string };

export type Env = {
  settings: Settings;
  /** The installed agent-git launcher. */
  launcher: string;
  /** `<state.dir>/agent-outbox`: where bodies and bundles are handed to agent-git. */
  outbox: string;
  exec: (file: string, args: string[], o?: { cwd?: string }) => Promise<Result>;
  fs: {
    mkdtemp: () => string;
    mkdirp: (dir: string) => void;
    /** Writes a file in a folder of ours (the private temp folder). */
    write: (path: string, text: string) => void;
    readFile: (path: string) => Buffer;
    remove: (path: string) => void;
    /** Creates a new file in the outbox, never following or replacing anything already there (see outbox.ts). */
    outboxWrite: (name: string, data: string | Buffer) => void;
  };
  /** Runs `cleanup` on SIGINT or SIGTERM, then ends the process. Returns the way to stop listening. */
  onSignal: (cleanup: () => void) => () => void;
  now: () => Date;
  /** Waits; only the scenario runner waits. */
  sleep: (ms: number) => Promise<void>;
  print: (text: string) => void;
};

const READ_FLAGS = new Set(['--jq', '--paginate']);

/**
 * The owner's `gh` may only read: `api` with a `repos/...` path and no method, field or input flag; `pr list`; `pr view`; `repo clone`.
 * @throws when a call is anything else
 */
export function assertReadOnlyGh(args: string[]): void {
  const [a, b] = args;
  if (a === 'pr' && (b === 'list' || b === 'view')) return;
  if (a === 'repo' && b === 'clone') return;
  if (a === 'api' && typeof b === 'string' && b.startsWith('repos/')) {
    for (let i = 2; i < args.length; i++) {
      const flag = args[i] ?? '';
      if (!READ_FLAGS.has(flag)) throw new Error(`testbed: gh ${flag} is not a read`);
      if (flag === '--jq') i++;
    }
    return;
  }
  throw new Error(`testbed: gh ${args.slice(0, 2).join(' ')} is not a read`);
}

export async function gh(env: Env, args: string[]): Promise<string> {
  assertReadOnlyGh(args);
  const r = await env.exec('gh', args);
  if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed (exit ${r.code}): ${r.stderr.trim().split('\n')[0] ?? ''}`);
  return r.stdout;
}

/** One call of agent-git. The caller reads the exit code: 0 done, 2 refused, 1 failed. */
const agentGit = (env: Env, args: string[]): Promise<Result> => env.exec(env.launcher, args);

export async function agentGitOk(env: Env, args: string[]): Promise<string> {
  const r = await agentGit(env, args);
  if (r.code !== 0) throw new Error(`agent-git ${args[0] ?? ''} ${r.code === 2 ? 'refused' : 'failed'}: ${(r.stderr.trim() || r.stdout.trim()).split('\n')[0] ?? ''}`);
  return r.stdout;
}

export const testbedOf = (env: Env): NonNullable<Settings['testbed']> => {
  const tb = env.settings.testbed;
  if (!tb || !env.settings.agent) throw new Error('settings has no "testbed" section (mine and theirs) or no "agent" section');
  return tb;
};
export const prefixOf = (env: Env): string => `${env.settings.agent?.branchPrefix ?? 'agent/'}testbed-`;
const repoOf = (env: Env, c: CaseDef): string => testbedOf(env)[c.role];

/** The expectation of a case, with what is known about its PR. */
function expectCtx(env: Env, c: CaseDef, found: { number: number; title: string; updatedAt: string } | null): ExpectCtx {
  return { repo: repoOf(env, c), number: found?.number ?? null, title: found?.title ?? null, updatedAt: found?.updatedAt ?? null, stalledHours: env.settings.watch.stalledHours, agentLogin: agentLoginFor(env.settings, repoOf(env, c)) };
}

export type Found = { number: number; title: string; url: string; updatedAt: string; headRefName: string };

export async function openPrs(env: Env, repo: string): Promise<Found[]> {
  const out = await gh(env, ['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '200', '--json', 'number,title,url,updatedAt,headRefName']);
  const list: unknown = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error('gh pr list did not answer with a list');
  return list as Found[];
}

/** The open test-bed PR of a case, if there is one. The newest wins. */
async function foundFor(env: Env, c: CaseDef): Promise<Found | null> {
  if (c.mode === 'assisted') return null;
  const mine = (await openPrs(env, repoOf(env, c))).filter((p) => p.headRefName.startsWith(`${prefixOf(env)}${c.id}-`));
  return mine.sort((a, b) => b.number - a.number)[0] ?? null;
}

/** `list`: every case, where it runs and how. */
export function list(env: Env): number {
  const tb = testbedOf(env);
  for (const c of CASES) {
    env.print(`${c.id}\n  repo: ${tb[c.role]} (${c.role})   mode: ${c.mode}\n  ${c.summary}\n`);
    if (c.caveat) env.print(`  Note: ${c.caveat}\n`);
    for (const line of c.expect(expectCtx(env, c, null))) env.print(`  Expect: ${line}\n`);
  }
  return 0;
}

/** `expect [case]`: what the desk and alerts should show, with the open PR's own numbers and times when one is found. */
export async function expectCases(id: string | undefined, env: Env): Promise<number> {
  testbedOf(env);
  const chosen = id === undefined ? CASES : [caseById(id)];
  for (const c of chosen) {
    if (!c) throw new Error(`no such case: ${id}; try "list"`);
    let found: Found | null = null;
    try {
      found = await foundFor(env, c);
    } catch (e) {
      env.print(`(could not look for the open PR: ${e instanceof Error ? e.message : String(e)})\n`);
    }
    env.print(`${c.id}${found ? ` (${found.url})` : ''}\n`);
    for (const line of c.expect(expectCtx(env, c, found))) env.print(`  ${line}\n`);
  }
  return 0;
}

/** The workflows that would run for what a plan does, read from the target repo. */
export async function workflowWarnings(env: Env, repo: string, plan: Plan, base: string): Promise<string[]> {
  let files: WorkflowFile[];
  try {
    const names = (await gh(env, ['api', `repos/${repo}/contents/.github/workflows`, '--jq', '.[] | select(.type == "file") | .name'])).split('\n').map((l) => l.trim()).filter((n) => /\.ya?ml$/.test(n));
    files = [];
    for (const name of names) {
      const b64 = await gh(env, ['api', `repos/${repo}/contents/.github/workflows/${name}`, '--jq', '.content']);
      files.push({ name, text: Buffer.from(b64.replace(/\s/g, ''), 'base64').toString('utf8') });
    }
  } catch (e) {
    return [`Could not read the workflows of ${repo} (${e instanceof Error ? e.message : String(e)}); assume any of them may run.`];
  }
  const activities: Activity[] = [];
  const allFiles = plan.branches.flatMap((b) => b.files.map((f) => f.path));
  for (const b of plan.branches) activities.push({ kind: 'push', branch: b.name, files: b.files.map((f) => f.path) });
  if (plan.pr) activities.push({ kind: 'pr', base: plan.pr.base ?? base, files: plan.branches.find((b) => b.name === plan.pr?.head)?.files.map((f) => f.path) ?? allFiles });
  if (plan.comment) activities.push({ kind: 'comment' });
  if (plan.review) activities.push({ kind: 'review', base, files: [] });
  const fire = wouldFire(files, activities);
  if (fire.length === 0) return [`No workflow in ${repo} runs for this case.`];
  return [`These workflows in ${repo} will run for this case:`, ...fire.map((w) => `  ${w.name}: ${w.events.join(', ')}`)];
}

/** The next free run number for a case: one past the highest `<prefix>testbed-<case>-<n>` branch in the repo. */
async function nextRun(env: Env, repo: string, id: string): Promise<number> {
  const out = await gh(env, ['api', `repos/${repo}/git/matching-refs/heads/${prefixOf(env)}${id}-`, '--paginate', '--jq', '.[].ref']);
  const used = out.split('\n').map((l) => /-(\d+)(?:-base)?$/.exec(l.trim())?.[1]).filter((x): x is string => x !== undefined).map(Number);
  return Math.max(0, ...used) + 1;
}

const GIT_QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=vig-crew test bed', '-c', 'user.email=testbed@users.noreply.github.com'];

export async function git(env: Env, cwd: string, args: string[]): Promise<string> {
  const r = await env.exec('git', [...GIT_QUIET, ...args], { cwd });
  if (r.code !== 0) throw new Error(`git ${args[0] ?? ''} failed (exit ${r.code}): ${r.stderr.trim().split('\n')[0] ?? ''}`);
  return r.stdout;
}

/** A clone in the private temp folder, and the way to hand a file to agent-git. */
export type Bench = { repo: string; clone: string; tmp: string; /** The repo's default branch, checked out between pushes. */ base: string; outboxFile: (stem: string, ext: string, text: string | Buffer) => string };

/**
 * Commits files under `testbed/` on a branch of the clone and pushes it as the App, then goes back to the default branch.
 * @param from where a new branch starts, or `null` to add a commit to a branch made earlier (a plain push: agent-git never forces)
 */
export async function commitAndPush(env: Env, b: Bench, branch: string, files: PlannedFile[], message: string, from: string | null): Promise<void> {
  await git(env, b.clone, from === null ? ['checkout', '--quiet', branch] : ['checkout', '--quiet', '-b', branch, from]);
  for (const f of files) {
    env.fs.mkdirp(`${b.clone}/testbed`);
    env.fs.write(`${b.clone}/${f.path}`, f.text);
    await git(env, b.clone, ['add', '--', f.path]);
  }
  await git(env, b.clone, ['commit', '--quiet', '-m', message]);
  // Bundled in our private folder, then copied into the outbox as a new file: git must not write where the agent can plant a link.
  // A later push to the same branch needs a new name: the outbox never replaces a file.
  const stem = from === null ? `${branch}-${message}` : branch;
  const bundle = outboxName(stem, 'bundle');
  await git(env, b.clone, ['bundle', 'create', `${b.tmp}/${bundle}`, `refs/heads/${branch}`]);
  b.outboxFile(stem, 'bundle', env.fs.readFile(`${b.tmp}/${bundle}`));
  await agentGitOk(env, ['push', branch, '--bundle', bundle, '--repo', b.repo]);
  await git(env, b.clone, ['checkout', '--quiet', b.base]);
}

/** The PR number in the URL `agent-git pr` prints. */
export const prNumberIn = (out: string): number | null => {
  const m = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/([1-9][0-9]*)/.exec(out);
  return m?.[1] === undefined ? null : Number(m[1]);
};

/** The outbox name of a file made for one run: bare, no slash. */
export const outboxName = (stem: string, ext: string): string => `${stem.replace(/[^A-Za-z0-9._-]+/g, '-')}.${ext}`;

/**
 * `up <case>`: raises a case through agent-git.
 * @param pr for an assisted case, the number of your own PR in the case's repo
 */
export async function up(id: string, pr: number | null, env: Env): Promise<number> {
  const c = caseById(id);
  if (!c) throw new Error(`no such case: ${id}; try "list"`);
  const tb = testbedOf(env);
  const repo = tb[c.role];
  const owner = env.settings.who.login;
  const written: string[] = [];
  const outboxFile = (stem: string, ext: string, text: string | Buffer): string => {
    const name = outboxName(stem, ext);
    env.fs.outboxWrite(name, text);
    written.push(`${env.outbox}/${name}`);
    return name;
  };
  const tmp = env.fs.mkdtemp();
  const cleanup = (): void => {
    for (const p of written.splice(0)) env.fs.remove(p);
    env.fs.remove(tmp);
  };
  const stopListening = env.onSignal(cleanup);
  try {
    if (c.mode === 'assisted') {
      if (pr === null) throw new Error(`${c.id} needs --pr <number>: a PR you opened in ${repo}`);
      const info: unknown = JSON.parse(await gh(env, ['pr', 'view', String(pr), '--repo', repo, '--json', 'author,state,title,baseRefName']));
      const { author, state, baseRefName } = info as { author?: { login?: string }; state?: string; baseRefName?: string };
      if (author?.login?.toLowerCase() !== owner.toLowerCase() || state !== 'OPEN') throw new Error(`PR #${pr} in ${repo} must be open and opened by ${owner}`);
      const plan = c.plan({ prefix: env.settings.agent?.branchPrefix ?? 'agent/', owner, n: 1 });
      for (const line of await workflowWarnings(env, repo, plan, baseRefName ?? 'main')) env.print(`${line}\n`);
      const body = outboxFile(`testbed-${c.id}-pr${pr}-review`, 'md', plan.review?.body ?? '');
      await agentGitOk(env, ['review', String(pr), '--event', plan.review?.event ?? 'comment', '--body-file', body, '--repo', repo]);
      env.print(`Raised ${c.id} on ${repo}#${pr}. \`down\` cannot undo it: dismiss the review yourself.\n`);
      for (const line of c.expect({ ...expectCtx(env, c, null), number: pr })) env.print(`  ${line}\n`);
      return 0;
    }
    const n = await nextRun(env, repo, c.id);
    const plan = c.plan({ prefix: env.settings.agent?.branchPrefix ?? 'agent/', owner, n });
    const clone = `${tmp}/repo`;
    await gh(env, ['repo', 'clone', repo, clone, '--', '--quiet', '--no-tags', '--single-branch']);
    const base = (await git(env, clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    for (const line of await workflowWarnings(env, repo, plan, base)) env.print(`${line}\n`);
    try {
      const bench: Bench = { repo, clone, tmp, base, outboxFile };
      for (const b of plan.branches) await commitAndPush(env, bench, b.name, b.files, `testbed: ${c.id} ${n}`, base);
      let number: number | null = null;
      let url = '';
      if (plan.pr) {
        const body = outboxFile(`testbed-${c.id}-${n}-body`, 'md', plan.pr.body);
        const args = ['pr', plan.pr.base ?? base, plan.pr.title, '--head', plan.pr.head, '--body-file', body, '--repo', repo, ...plan.pr.reviewers.flatMap((r) => ['--reviewer', r])];
        url = (await agentGitOk(env, args)).trim().split('\n').at(-1) ?? '';
        number = prNumberIn(url);
        if (plan.comment) {
          if (number === null) throw new Error('the PR was opened but its number could not be read, so the comment was not made');
          await agentGitOk(env, ['pr-comment', String(number), '--body-file', outboxFile(`testbed-${c.id}-${n}-comment`, 'md', plan.comment), '--repo', repo]);
        }
      }
      env.print(`Raised ${c.id} run ${n} in ${repo}${url ? `: ${url}` : ''}\n`);
      for (const line of c.expect({ ...expectCtx(env, c, null), number, title: plan.pr?.title ?? null })) env.print(`  ${line}\n`);
      return 0;
    } catch (e) {
      env.print('Stopped part way: run `npm run testbed -- down` to close and delete what was made.\n');
      throw e;
    }
  } finally {
    stopListening();
    cleanup();
  }
}

/** A refusal that is not about the PR or branch but about the call itself: an installed agent-git that predates the verbs, or a repo off its allowlist. */
const MISUSE = /refused: (usage:|"[^"]*" is not a repo this tool may act on)/;

/** `down`: closes the App's open test-bed PRs and deletes the test-bed branches, in both repos. Anything agent-git refuses is left and listed. */
export async function down(env: Env): Promise<number> {
  const tb = testbedOf(env);
  const prefix = prefixOf(env);
  let failed = 0;
  let left = 0;
  /** Tells how one agent-git call ended: done, refused (left alone) or failed. */
  const report = (r: Result, verb: string, what: string): void => {
    if (r.code === 0) env.print(`${verb}d ${what}\n`);
    else if (r.code === 2 && !MISUSE.test(r.stderr)) {
      left++;
      env.print(`left ${what}: ${r.stderr.trim()}\n`);
    } else {
      failed++;
      env.print(`could not ${verb} ${what}: ${r.stderr.trim()}${MISUSE.test(r.stderr) ? ' (is the installed agent-git current? install it again from your clone)' : ''}\n`);
    }
  };
  for (const repo of [tb.mine, tb.theirs]) {
    const prs = (await openPrs(env, repo)).filter((p) => p.headRefName.startsWith(prefix));
    for (const p of prs) report(await agentGit(env, ['pr-close', String(p.number), '--repo', repo]), 'close', `${repo}#${p.number}`);
    const refs = (await gh(env, ['api', `repos/${repo}/git/matching-refs/heads/${prefix}`, '--paginate', '--jq', '.[].ref'])).split('\n').map((l) => l.trim().replace(/^refs\/heads\//, '')).filter((b) => b.startsWith(prefix));
    for (const branch of refs) report(await agentGit(env, ['branch-delete', branch, '--repo', repo]), 'delete', `${repo} ${branch}`);
  }
  env.print(`Done${left ? `; ${left} left alone` : ''}${failed ? `; ${failed} failed` : ''}.\n`);
  return failed > 0 ? 1 : 0;
}
