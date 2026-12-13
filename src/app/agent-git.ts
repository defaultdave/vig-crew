/**
 * The agents' only route to GitHub: every call is made as the agents' App, never as the owner.
 *
 *   agent-git push <branch> --bundle <name>
 *   agent-git pr <base> <title> --head <branch> --body-file <name>
 *   agent-git pr-body <number> --body-file <name>
 *   agent-git issue-comment <number> --body-file <name>
 *   agent-git pr-comment <number> --body-file <name>
 *   agent-git pr-close <number>
 *   agent-git branch-delete <branch>
 *   agent-git review <number> --event comment|request-changes --body-file <name>
 *   (each takes `--repo owner/name`, one of the repos listed in settings; with none, the default `agent.repo`)
 *
 * This runs outside the agent's sandbox, so it never runs code or reads a path the agent controls:
 * - It runs from an installed copy (see install.ts) that the agent cannot write, through a launcher that clears the environment.
 * - It never reads the agent's `.git`. A push comes as a git bundle the agent made inside its sandbox; bodies and bundles are
 *   read only as a direct child of the outbox folder, opened once without following links.
 * - The bundle is copied into a private folder, verified, and one branch is fetched from it into a fresh bare repo that has
 *   no config, then pushed from there to one pinned URL. Only branches under a configured prefix, and never the default branch.
 * - Only repos in the settings allowlist (`agent.repos`) are acted on; any other is refused before a token is minted, and the
 *   token is scoped to that one repo. Pr-close closes only a PR this App opened, from a branch under the prefix. Branch-delete removes a branch under the prefix that is not the
 *   default branch and is not the head or base of an open PR the App did not open (and never in a fork or a repo that has forks). Review never approves.
 * - The token is asked for with only the permissions the command needs. It is never in a file or in argv, is scrubbed from
 *   output, and is revoked afterwards, also when a signal ends the call.
 *
 * Exit 0 done, 2 refused (a call this tool never makes), 1 any other failure.
 */
import { spawn } from 'node:child_process';
import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { appSlugOf, defaultBranchOf, mintToken, revokeToken, type Permissions } from './token.ts';

/** A call this tool never makes. */
export class Refused extends Error {}

export type ChildResult = { code: number; stdout: string; stderr: string };

export type Deps = {
  git: string;
  gh: string;
  /** "owner/name": the repo a call acts on when it names none. Never from the caller. */
  repo: string;
  /** The allowlist, from settings: every repo a call may name with `--repo`. `repo` is in it. */
  repos: string[];
  /** The one folder bodies and bundles may be read from. */
  outbox: string;
  /** Agents push, and open PRs from, only branches that start with this, such as `agent/`. */
  branchPrefix: string;
  /** Where the per-call folder is made: a fixed folder, not `$TMPDIR`. It holds no secret. */
  runRoot: string;
  home: string;
  /** Mints a token for one call: scoped to this one repo, with these permissions. */
  token: (repo: string, permissions: Permissions) => Promise<string>;
  /** The App's slug, from GitHub with the App's own key: its PRs are authored by `<slug>[bot]`. */
  appLogin: () => Promise<string>;
  /** Gives the token back to GitHub. A failure is only warned about. */
  revoke: (token: string) => Promise<void>;
  /** The repo's default branch, asked of GitHub with the token. */
  defaultBranch: (repo: string, token: string) => Promise<string>;
  /** Starts one child with this exact environment and no shell. `secretFd` is written to the child's descriptor 3 and nowhere else. */
  run: (file: string, args: string[], o: { cwd: string; env: Record<string, string>; input?: string; secretFd?: string }) => ChildResult | Promise<ChildResult>;
  print: (text: string) => void;
  warn: (text: string) => void;
  /** Ends the process; swapped out in tests. */
  exit: (code: number) => void;
};

/** GitHub's limit for an issue, comment or PR body, in characters. */
export const MAX_BODY_CHARS = 65_536;
const MAX_BODY_BYTES = MAX_BODY_CHARS * 4;
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
/** A per-call folder older than this was left by a killed run. */
const STALE_MS = 60 * 60 * 1000;
const REVOKE_WAIT_MS = 5000;
const MAX_TITLE_CHARS = 256;
const PROTECTED = ['main', 'master', 'head'];
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const MAX_REVIEWERS = 10;
const NUMBER = /^[1-9][0-9]{0,8}$/;
const OBJECT_ID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
/** Visible ASCII only: the token goes into a YAML line and a file, so it carries no newline or quote surprises. */
const TOKEN_SHAPE = /^[!-~]+$/;
const SAFE_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
/** The one account and host the token is ever given to. */
const ACCOUNT = 'x-access-token';
const HOST = 'github.com';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

/** A branch name an agent may push or open a PR from. Never a protected one, never a refspec, never an option. */
export function assertBranch(branch: string, what = 'branch', allowProtected = false): void {
  const bad = !BRANCH.test(branch) || branch.includes('..') || branch.includes('//') || /[/.]$/.test(branch) || branch.endsWith('.lock');
  if (bad) throw new Refused(`refused: ${JSON.stringify(branch)} is not a plain ${what} name`);
  if (!allowProtected && PROTECTED.includes(branch.toLowerCase())) throw new Refused(`refused: ${branch} is protected; agents never push to it`);
}

const assertNumber = (n: string, what: string): void => {
  if (!NUMBER.test(n)) throw new Refused(`refused: ${JSON.stringify(n)} is not a ${what} number`);
};

function assertTitle(title: string): void {
  if (!title.trim() || hasControl(title) || Array.from(title).length > MAX_TITLE_CHARS) throw new Refused(`refused: the title must be one line of 1 to ${MAX_TITLE_CHARS} characters`);
}

/** The branch must be under the configured agent prefix, and have something after it. */
export function assertAgentBranch(branch: string, prefix: string, what = 'branch'): void {
  if (!branch.startsWith(prefix) || branch.length === prefix.length) throw new Refused(`refused: the ${what} must start with ${prefix}`);
}

/**
 * Reads one file from the outbox and nothing else. `name` must be a bare file name: a direct child, no `/`, no `..`.
 * The outbox must be a real folder at its configured path. We move into it, check that the folder we are in is the one
 * we checked, and open the name relative to it without following a link, so there is no path for the agent to swap under
 * us. The open file must be a regular file with one name and within the size cap.
 * @throws Refused
 */
export function readOutboxFile(name: string, outbox: string, maxBytes: number): Buffer {
  const no = (why: string): Refused => new Refused(`refused: ${why}; give a bare file name from the outbox folder (${outbox})`);
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) throw no(`${JSON.stringify(name)} is not a bare file name`);
  if (!isAbsolute(outbox)) throw no('the outbox path is not absolute');
  let was: string;
  try {
    was = process.cwd();
  } catch {
    was = '/';
  }
  let fd: number | undefined;
  try {
    let checked;
    try {
      checked = lstatSync(outbox);
      if (!checked.isDirectory() || checked.isSymbolicLink() || realpathSync(outbox) !== outbox) throw new Error('not a plain folder');
      process.chdir(outbox);
    } catch {
      throw no('the outbox is missing or is a link');
    }
    const here = statSync('.');
    if (here.dev !== checked.dev || here.ino !== checked.ino) throw no('the outbox changed while it was opened');
    try {
      fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      throw no(`cannot read ${name}`);
    }
    const st = fstatSync(fd);
    if (!st.isFile()) throw no(`${name} is not a regular file`);
    if (st.nlink !== 1) throw no(`${name} has more than one name`);
    if (st.size > maxBytes) throw no(`${name} is too large`);
    return readFileSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      process.chdir(was);
    } catch {
      process.chdir('/');
    }
  }
}

/** A body from the outbox: text, not empty, within GitHub's limit, and nothing that looks like a private key. */
export function readBody(name: string, outbox: string): string {
  const text = readOutboxFile(name, outbox, MAX_BODY_BYTES).toString('utf8');
  if (!text.trim()) throw new Refused('refused: the body is empty');
  if (Array.from(text).length > MAX_BODY_CHARS) throw new Refused(`refused: the body is over ${MAX_BODY_CHARS} characters`);
  if (text.includes('PRIVATE KEY')) throw new Refused('refused: the body holds a private key');
  return text;
}

/** Git config for every git child; `GIT_CONFIG_COUNT` outranks the global and system files. */
const HARDENING: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['core.sshCommand', 'false'],
  ['credential.helper', ''],
  ['http.proxy', ''],
  ['http.sslVerify', 'true'],
  ['http.followRedirects', 'false'],
  ['protocol.allow', 'never'],
  ['protocol.https.allow', 'always'],
  ['push.recurseSubmodules', 'no'],
];

const baseEnv = (deps: Deps, tmp: string): Record<string, string> => ({ PATH: SAFE_PATH, HOME: deps.home, TMPDIR: tmp, LANG: 'C', LC_ALL: 'C' });

function gitEnv(deps: Deps, tmp: string, askpass?: string, extra: [string, string][] = []): Record<string, string> {
  const config = [...HARDENING, ...extra];
  const env: Record<string, string> = { ...baseEnv(deps, tmp), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: String(config.length) };
  if (askpass) env.GIT_ASKPASS = askpass;
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/**
 * The script git runs to ask for a credential. It holds no secret: the token arrives on descriptor 3, which only this
 * call's git child inherits. It answers only the password prompt of the pinned account on github.com and exits 1 for
 * any other prompt, so a redirect to another host gets nothing.
 */
export function askpassScript(): string {
  return `#!/bin/sh\nif [ "$1" = "Password for 'https://${ACCOUNT}@${HOST}': " ]; then\n  exec cat <&3\nfi\nexit 1\n`;
}

type Ctx = { dir: string; askpass: string; ghConfig: string; token: string };

/** The token is in this one spawn's environment, which the sandboxed agent cannot read, and in no file. */
const ghEnv = (deps: Deps, c: Ctx): Record<string, string> => ({ ...baseEnv(deps, c.dir), GH_TOKEN: c.token, GH_HOST: 'github.com', GH_CONFIG_DIR: c.ghConfig, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', NO_COLOR: '1', GIT_CEILING_DIRECTORIES: deps.runRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });

/** Removes per-call folders a killed run left behind. They hold no secret, but they should not pile up. */
export function sweepStale(runRoot: string, now = Date.now()): void {
  let names: string[] = [];
  try {
    names = readdirSync(runRoot);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(runRoot, name);
    try {
      if (name.startsWith('run-') && now - statSync(path).mtimeMs > STALE_MS) rmSync(path, { recursive: true, force: true });
    } catch {
      // gone already, or not ours to remove
    }
  }
}

/**
 * Mints the token and runs `fn` with a fresh private folder, then removes the folder and revokes the token however
 * `fn` ends. The token is kept in memory only. Signal handlers are in place before the token is minted and stay until
 * the revoke has finished. A signal removes the folder, waits for the token (if it is still being minted) and revokes
 * it, a few seconds at most, then exits; a second signal while that runs does nothing.
 */
async function withCredentials<T>(deps: Deps, permissions: Permissions, fn: (c: Ctx) => Promise<T>): Promise<T> {
  let token: string | undefined;
  let dir: string | undefined;
  let revoking: Promise<void> | undefined;
  let signalled = false;
  const revoke = (): Promise<void> =>
    (revoking ??= (async () => {
      if (!token) return;
      try {
        await deps.revoke(token);
      } catch (e) {
        deps.warn(`could not revoke the token: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    })());
  const clean = (): void => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
  let minting: Promise<string> | undefined;
  const onSignal = async (signal: NodeJS.Signals): Promise<void> => {
    if (signalled) return;
    signalled = true;
    clean();
    const settle = async (): Promise<void> => {
      token ??= await minting?.catch(() => undefined);
      await revoke();
    };
    await Promise.race([settle(), new Promise((r) => setTimeout(r, REVOKE_WAIT_MS).unref())]);
    deps.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGHUP' ? 1 : 15));
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    minting = deps.token(deps.repo, permissions);
    token = await minting;
    if (!TOKEN_SHAPE.test(token)) throw new Error('the App token is malformed');
    mkdirSync(deps.runRoot, { recursive: true, mode: 0o700 });
    sweepStale(deps.runRoot);
    dir = mkdtempSync(join(deps.runRoot, 'run-'));
    chmodSync(dir, 0o700);
    const askpass = join(dir, 'askpass.sh');
    writeFileSync(askpass, askpassScript(), { mode: 0o700 });
    const ghConfig = join(dir, 'gh');
    mkdirSync(ghConfig, { mode: 0o700 });
    return await fn({ dir, askpass, ghConfig, token });
  } finally {
    clean();
    await revoke();
    for (const s of SIGNALS) process.removeListener(s, onSignal);
  }
}

/** What a child said, with the token cut out of it in case a tool echoes it. */
const scrub = (text: string, token: string): string => text.split(token).join('***');

async function exec(deps: Deps, token: string, file: string, args: string[], env: Record<string, string>, cwd: string, what: string, o: { input?: string; secretFd?: boolean } = {}): Promise<string> {
  const r = await deps.run(file, args, { cwd, env, ...(o.input === undefined ? {} : { input: o.input }), ...(o.secretFd ? { secretFd: token } : {}) });
  if (r.stderr) deps.warn(scrub(r.stderr, token));
  if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code})`);
  return scrub(r.stdout, token);
}

/** A read-only git call in a folder of ours: hardened env, no token. Returns trimmed stdout, or null on a non-zero exit. */
async function gitRead(deps: Deps, cwd: string, tmp: string, args: string[]): Promise<string | null> {
  const r = await deps.run(deps.git, args, { cwd, env: gitEnv(deps, tmp) });
  return r.code === 0 ? r.stdout.trim() : null;
}

/**
 * Pushes the branch in a bundle to `refs/heads/<branch>` of the one repo. The agent made the bundle inside its sandbox;
 * this never opens its `.git`. The bundle is read from the outbox, copied into the private folder, verified, and just that
 * branch is fetched into a fresh bare repo with no config, then pushed from there to the pinned URL. The branch must be under
 * the agent prefix and is never the default branch. No `+`, no `--force`, nothing but that refspec.
 */
export async function push(branch: string, bundleName: string, deps: Deps): Promise<void> {
  assertBranch(branch);
  assertAgentBranch(branch, deps.branchPrefix);
  const bundle = readOutboxFile(bundleName, deps.outbox, MAX_BUNDLE_BYTES);
  await withCredentials(deps, { contents: 'write' }, async (c) => {
    const base = (await deps.defaultBranch(deps.repo, c.token)).toLowerCase();
    if (branch.toLowerCase() === base) throw new Refused(`refused: ${branch} is the default branch of ${deps.repo}; agents never push to it`);
    const copy = join(c.dir, 'in.bundle');
    writeFileSync(copy, bundle, { mode: 0o600 });
    const bare = join(c.dir, 'push.git');
    await exec(deps, c.token, deps.git, ['init', '--bare', '--template=', bare], gitEnv(deps, c.dir), c.dir, 'git init');
    await exec(deps, c.token, deps.git, ['bundle', 'verify', copy], gitEnv(deps, c.dir), bare, 'git bundle verify');
    // Local files are allowed for this one fetch only: the source is our own copy of the bundle, and objects are checked as they arrive.
    const fetchEnv = gitEnv(deps, c.dir, undefined, [['protocol.file.allow', 'always'], ['transfer.fsckObjects', 'true']]);
    const ref = `refs/heads/${branch}`;
    await exec(deps, c.token, deps.git, ['fetch', '--quiet', '--no-tags', '--', copy, `${ref}:${ref}`], fetchEnv, bare, 'git fetch');
    const sha = await gitRead(deps, bare, c.dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    if (sha === null || !OBJECT_ID.test(sha)) throw new Error('the bundle brought no commit');
    const url = `https://${ACCOUNT}@${HOST}/${deps.repo}.git`;
    deps.print(await exec(deps, c.token, deps.git, ['push', '--no-verify', '--porcelain', url, `${sha}:${ref}`], gitEnv(deps, c.dir, c.askpass), bare, 'git push', { secretFd: true }));
  });
}

/** The PR number at the end of what `gh pr create` printed, only when it is a PR of this repo. */
export function prNumberFrom(output: string, repo: string): string | null {
  const last = output.trim().split('\n').at(-1)?.trim() ?? '';
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9][0-9]{0,8})$/.exec(last);
  return m?.[1]?.toLowerCase() === repo.toLowerCase() ? (m[2] ?? null) : null;
}

/** Opens a PR from `head`, a branch under the agent prefix that was pushed before, and asks the named reviewers. */
export async function pr(base: string, title: string, head: string, bodyName: string, reviewers: string[], deps: Deps): Promise<void> {
  assertBranch(base, 'base branch', true); // a PR may target main; only pushing to it is refused
  assertBranch(head, 'head branch');
  assertAgentBranch(head, deps.branchPrefix, 'head branch');
  assertTitle(title);
  assertReviewers(reviewers);
  const body = readBody(bodyName, deps.outbox);
  await withCredentials(deps, { contents: 'read', pull_requests: 'write' }, async (c) => {
    const args = ['pr', 'create', '--repo', deps.repo, '--base', base, '--head', head, `--title=${title}`, '--body-file', '-'];
    const made = await exec(deps, c.token, deps.gh, args, ghEnv(deps, c), c.dir, 'gh pr create', { input: body });
    deps.print(made);
    if (reviewers.length === 0) return;
    const number = prNumberFrom(made, deps.repo);
    if (number === null) throw new Error('the PR was opened but its number could not be read, so no reviewer was asked');
    await exec(deps, c.token, deps.gh, ['api', '--method', 'POST', `repos/${deps.repo}/pulls/${number}/requested_reviewers`, '--input', '-'], ghEnv(deps, c), c.dir, 'gh api requested_reviewers', { input: JSON.stringify({ reviewers }) });
  });
}

function assertReviewers(reviewers: string[]): void {
  if (reviewers.length > MAX_REVIEWERS) throw new Refused(`refused: at most ${MAX_REVIEWERS} reviewers`);
  for (const r of reviewers) if (!LOGIN.test(r)) throw new Refused(`refused: ${JSON.stringify(r)} is not a GitHub login`);
}

/** Replaces a PR's body. */
export async function prBody(number: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'PR');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { pull_requests: 'write' }, async (c) => {
    deps.print(await exec(deps, c.token, deps.gh, ['pr', 'edit', number, '--repo', deps.repo, '--body-file', '-'], ghEnv(deps, c), c.dir, 'gh pr edit', { input: body }));
  });
}

/**
 * Posts a comment with REST, not `gh issue comment`: that goes through GraphQL `addComment`, which GitHub refuses for an App
 * on a PR number. REST "create an issue comment" is the same endpoint for issues and PRs, but the permission differs:
 * an issue needs Issues write, a PR needs Pull requests write (Issues write alone gets 403 "Resource not accessible by
 * integration" on a PR number). The body goes in on stdin as JSON, never in argv. Prints the new comment's URL.
 */
async function postComment(number: string, bodyFile: string, kind: 'issue' | 'PR', permissions: Permissions, deps: Deps): Promise<void> {
  assertNumber(number, kind);
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, permissions, async (c) => {
    const args = ['api', '--method', 'POST', `repos/${deps.repo}/issues/${number}/comments`, '--input', '-', '--jq', '.html_url'];
    deps.print(await exec(deps, c.token, deps.gh, args, ghEnv(deps, c), c.dir, 'gh api comment', { input: JSON.stringify({ body }) }));
  });
}

/** Comments on an issue, with Issues write. For a PR number use {@link prComment}: Issues write is not enough there. */
export async function issueComment(number: string, bodyFile: string, deps: Deps): Promise<void> {
  await postComment(number, bodyFile, 'issue', { issues: 'write' }, deps);
}

/** Comments on a PR, with Pull requests write only. */
export async function prComment(number: string, bodyFile: string, deps: Deps): Promise<void> {
  await postComment(number, bodyFile, 'PR', { pull_requests: 'write' }, deps);
}

/** Who opened a PR and from where, as GitHub's REST answer gives it. */
type PrFacts = { author: string; type: string; head: string; headRepo: string | null; state: string };

const PR_FACTS_JQ = '{author: .user.login, type: .user.type, head: .head.ref, headRepo: .head.repo.full_name, state: .state}';

function factsOf(raw: unknown): PrFacts {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof r.author !== 'string' || typeof r.type !== 'string' || typeof r.head !== 'string' || typeof r.state !== 'string') throw new Error("GitHub's answer about the PR was not as expected");
  return { author: r.author, type: r.type, head: r.head, headRepo: typeof r.headRepo === 'string' ? r.headRepo : null, state: r.state };
}

/** True for a PR this App opened: a Bot whose login is `<slug>[bot]`. */
export const openedByApp = (f: { author: string; type: string }, slug: string): boolean => f.type === 'Bot' && f.author.toLowerCase() === `${slug.toLowerCase()}[bot]`;

async function prFacts(deps: Deps, c: Ctx, number: string): Promise<PrFacts> {
  const out = await exec(deps, c.token, deps.gh, ['api', `repos/${deps.repo}/pulls/${number}`, '--jq', PR_FACTS_JQ], ghEnv(deps, c), c.dir, 'gh api pull');
  try {
    return factsOf(JSON.parse(out));
  } catch (e) {
    throw e instanceof SyntaxError ? new Error("GitHub's answer about the PR was not JSON") : e;
  }
}

/** Closes a PR, only one this App opened from a branch under the agent prefix in this repo. It does not delete the branch. */
export async function prClose(number: string, deps: Deps): Promise<void> {
  assertNumber(number, 'PR');
  await withCredentials(deps, { pull_requests: 'write' }, async (c) => {
    const f = await prFacts(deps, c, number);
    if (!openedByApp(f, await deps.appLogin())) throw new Refused(`refused: PR #${number} was not opened by this App`);
    if (f.headRepo?.toLowerCase() !== deps.repo.toLowerCase()) throw new Refused(`refused: PR #${number} is not from a branch of ${deps.repo}`);
    assertAgentBranch(f.head, deps.branchPrefix, `head branch of PR #${number}`);
    if (f.state !== 'open') throw new Refused(`refused: PR #${number} is not open`);
    deps.print(await exec(deps, c.token, deps.gh, ['api', '--method', 'PATCH', `repos/${deps.repo}/pulls/${number}`, '--input', '-'], ghEnv(deps, c), c.dir, 'gh api close', { input: JSON.stringify({ state: 'closed' }) }));
  });
}

/** More open PRs than this on one side of a branch, and the list is taken as cut short: the branch is not deleted. */
const MAX_LISTED_PRS = 500;

/**
 * Deletes a branch under the agent prefix. It removes any such branch that is not the default branch, whoever made it,
 * unless deleting it would close someone else's PR: it refuses while an open PR has the branch as its head or its base
 * and was not opened by this App (GitHub closes both kinds when the branch goes). Both lists are read in full, page by page,
 * and a list longer than the cap is refused as cut short. It also refuses when the repo is a fork or has forks, because a
 * PR in another repo can use the branch as its head and this call cannot see it. PRs the App opened do not block it.
 */
export async function branchDelete(branch: string, deps: Deps): Promise<void> {
  assertBranch(branch);
  assertAgentBranch(branch, deps.branchPrefix);
  await withCredentials(deps, { contents: 'write', pull_requests: 'read' }, async (c) => {
    if (branch.toLowerCase() === (await deps.defaultBranch(deps.repo, c.token)).toLowerCase()) throw new Refused(`refused: ${branch} is the default branch of ${deps.repo}`);
    const about = JSON.parse(await exec(deps, c.token, deps.gh, ['api', `repos/${deps.repo}`, '--jq', '{fork: .fork, forks: .forks_count}'], ghEnv(deps, c), c.dir, 'gh api repo')) as { fork?: unknown; forks?: unknown };
    if (about.fork !== false || about.forks !== 0) throw new Refused(`refused: ${deps.repo} is a fork, has forks, or GitHub did not say it has none; a PR in another repo could use ${branch}, so agents do not delete branches there`);
    const owner = deps.repo.split('/')[0] ?? '';
    const slug = await deps.appLogin();
    for (const [side, filter] of [['head', `${owner}:${branch}`], ['base', branch]] as const) {
      // One JSON object per line, across every page.
      const listed = await exec(deps, c.token, deps.gh, ['api', '--method', 'GET', '--paginate', `repos/${deps.repo}/pulls`, '-f', 'state=open', '-f', `${side}=${filter}`, '-f', 'per_page=100', '--jq', '.[] | {author: .user.login, type: .user.type}'], ghEnv(deps, c), c.dir, 'gh api pulls');
      const open = listed.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as { author: string; type: string });
      if (open.length > MAX_LISTED_PRS) throw new Refused(`refused: more than ${MAX_LISTED_PRS} open PRs have ${branch} as their ${side}; the list looks cut short`);
      if (open.some((p) => !openedByApp(p, slug))) throw new Refused(`refused: ${branch} is the ${side} of an open PR that this App did not open`);
    }
    deps.print(await exec(deps, c.token, deps.gh, ['api', '--method', 'DELETE', `repos/${deps.repo}/git/refs/heads/${branch}`], ghEnv(deps, c), c.dir, 'gh api delete branch'));
  });
}

/** The only review events: a comment, or a request for changes. There is no approval, because an App's approval could satisfy a ruleset. */
const REVIEW_EVENTS: Record<string, string> = { comment: 'COMMENT', 'request-changes': 'REQUEST_CHANGES' };

/** Reviews a PR with a comment or a request for changes. Never approves; never reviews a PR this App opened. */
export async function review(number: string, event: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'PR');
  const github = Object.hasOwn(REVIEW_EVENTS, event) ? REVIEW_EVENTS[event] : undefined;
  if (github === undefined || github === 'APPROVE') throw new Refused('refused: --event must be comment or request-changes; agents never approve');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { pull_requests: 'write' }, async (c) => {
    const f = await prFacts(deps, c, number);
    if (openedByApp(f, await deps.appLogin())) throw new Refused(`refused: PR #${number} was opened by this App; agents do not review their own PRs`);
    deps.print(await exec(deps, c.token, deps.gh, ['api', '--method', 'POST', `repos/${deps.repo}/pulls/${number}/reviews`, '--input', '-'], ghEnv(deps, c), c.dir, 'gh api review', { input: JSON.stringify({ event: github, body }) }));
  });
}

export const USAGE =
  'usage: agent-git push <branch> --bundle <name> | pr <base> <title> --head <branch> --body-file <name> [--reviewer <login>]... | pr-body <number> --body-file <name> | issue-comment <number> --body-file <name> | pr-comment <number> --body-file <name> | pr-close <number> | branch-delete <branch> | review <number> --event comment|request-changes --body-file <name>   (each: [--repo owner/name])';

/** What each command takes: positional count, flags it needs, flags it may take. `--repo` is allowed on every one. */
const VERBS: Record<string, { args: number; required: string[]; optional: string[] }> = {
  push: { args: 1, required: ['bundle'], optional: [] },
  pr: { args: 2, required: ['head', 'body-file'], optional: ['reviewer'] },
  'pr-body': { args: 1, required: ['body-file'], optional: [] },
  'issue-comment': { args: 1, required: ['body-file'], optional: [] },
  'pr-comment': { args: 1, required: ['body-file'], optional: [] },
  'pr-close': { args: 1, required: [], optional: [] },
  'branch-delete': { args: 1, required: [], optional: [] },
  review: { args: 1, required: ['event', 'body-file'], optional: [] },
};

type Parsed = { positionals: string[]; values: Record<string, string | string[] | undefined> };

function parse(args: string[]): Parsed {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { 'body-file': { type: 'string' }, bundle: { type: 'string' }, head: { type: 'string' }, repo: { type: 'string' }, event: { type: 'string' }, reviewer: { type: 'string', multiple: true } } });
    return { positionals, values };
  } catch {
    throw new Refused(`refused: ${USAGE}`);
  }
}

/** The repo a call acts on: the one named with `--repo` if the allowlist has it, else the default. Spelled as the allowlist spells it. */
export function chooseRepo(named: string | undefined, deps: Pick<Deps, 'repo' | 'repos'>): string {
  if (named === undefined) return deps.repo;
  const found = [deps.repo, ...deps.repos].find((r) => r.toLowerCase() === named.toLowerCase());
  if (found === undefined) throw new Refused(`refused: ${JSON.stringify(named)} is not a repo this tool may act on (settings agent.repos)`);
  return found;
}

/** Runs one command. @returns the exit code: 0 done, 2 refused, 1 any other failure */
export async function main(argv: string[], base: Deps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    const { positionals: p, values } = parse(rest);
    const verb = Object.hasOwn(VERBS, command) ? VERBS[command] : undefined;
    if (!verb) throw new Refused(`refused: ${USAGE}`);
    const given = Object.keys(values).filter((k) => values[k] !== undefined);
    const allowed = new Set(['repo', ...verb.required, ...verb.optional]);
    if (p.length !== verb.args || verb.required.some((k) => !given.includes(k)) || given.some((k) => !allowed.has(k))) throw new Refused(`refused: ${USAGE}`);
    const one = (k: string): string => {
      const v = values[k];
      return typeof v === 'string' ? v : '';
    };
    // Before anything else, and so before any token: a repo off the allowlist is a refusal.
    const deps: Deps = { ...base, repo: chooseRepo(typeof values.repo === 'string' ? values.repo : undefined, base) };
    const [a = '', b = ''] = p;
    if (command === 'push') await push(a, one('bundle'), deps);
    else if (command === 'pr') await pr(a, b, one('head'), one('body-file'), Array.isArray(values.reviewer) ? values.reviewer : [], deps);
    else if (command === 'pr-body') await prBody(a, one('body-file'), deps);
    else if (command === 'issue-comment') await issueComment(a, one('body-file'), deps);
    else if (command === 'pr-comment') await prComment(a, one('body-file'), deps);
    else if (command === 'pr-close') await prClose(a, deps);
    else if (command === 'branch-delete') await branchDelete(a, deps);
    else await review(a, one('event'), one('body-file'), deps);
    return 0;
  } catch (e) {
    base.warn(`${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof Refused ? 2 : 1;
  }
}

/** Finds a binary in the fixed search path, never in the caller's `PATH`. */
function findBin(name: string): string {
  for (const dir of SAFE_PATH.split(':')) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // try the next folder
    }
  }
  throw new Error(`${name} not found in ${SAFE_PATH}`);
}

/** Starts a child with exactly `env`, no shell, a time limit, and the input on stdin. */
function realRun(file: string, args: string[], o: { cwd: string; env: Record<string, string>; input?: string; secretFd?: string }): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: o.cwd, env: o.env, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe', ...(o.secretFd === undefined ? [] : ['pipe' as const])], timeout: 60_000 });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e) => reject(new Error(`could not run ${file}: ${e.message}`)));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (o.input !== undefined) child.stdin?.end(o.input);
    // Descriptor 3: the token, for the credential script of this one child. If nothing reads it the write is simply dropped.
    if (o.secretFd !== undefined) (child.stdio[3] as Writable).on('error', () => undefined).end(o.secretFd);
  });
}

/** Where agent-git is installed unless told otherwise at install time. */
export const defaultInstallDir = (): string => join(userInfo().homedir, '.local', 'share', 'vig-crew', 'agent-git');

/** The live dependencies for one App config, one outbox and one repo allowlist, all from settings the caller cannot change. */
export function realDeps(agent: { repo: string; repos: string[]; appConfig: string; outbox: string; runRoot: string; branchPrefix: string }): Deps {
  return {
    git: findBin('git'),
    gh: findBin('gh'),
    repo: agent.repo,
    repos: agent.repos,
    outbox: agent.outbox,
    branchPrefix: agent.branchPrefix,
    runRoot: agent.runRoot,
    // The passwd entry, not $HOME: the caller's environment must not redirect anything.
    home: userInfo().homedir,
    token: (repo, permissions) => mintToken({ confPath: agent.appConfig, repo, permissions }),
    appLogin: () => appSlugOf({ confPath: agent.appConfig }),
    revoke: (token) => revokeToken(token),
    defaultBranch: (repo, token) => defaultBranchOf(repo, token),
    run: realRun,
    print: (t) => process.stdout.write(t),
    warn: (t) => process.stderr.write(t),
    exit: (code) => process.exit(code),
  };
}
