/**
 * The agents' only route to GitHub: every call is made as the agents' App, never as the owner.
 *
 *   agent-git push <branch> --repo-dir <worktree>
 *   agent-git pr <base> <title> --repo-dir <worktree> --body-file <file>
 *   agent-git pr-body <number> --body-file <file>
 *   agent-git issue-comment <number> --body-file <file>
 *
 * This runs outside the agent's sandbox, so it never runs code or reads a path the agent controls:
 * - It runs from an installed copy (see install.ts) that the agent cannot write, through a launcher that clears the environment.
 * - A body is read only from the agent outbox folder, after links are resolved. Nothing else is ever opened for the agent.
 * - The worktree is named with `--repo-dir` and must belong to the configured repo. Its git config is never used for the
 *   push: the commit is pushed from a fresh, config-less bare repo to one pinned URL.
 * - The token is asked for with only the permissions the command needs. It reaches `git` and `gh` only through files in a
 *   private temp folder, never argv or the environment, is scrubbed from output, and is revoked afterwards.
 *
 * Exit 0 done, 2 refused (a call this tool never makes), 1 any other failure.
 */
import { spawn } from 'node:child_process';
import { accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { defaultBranchOf, mintToken, revokeToken, type Permissions } from './token.ts';

/** A call this tool never makes. */
export class Refused extends Error {}

export type ChildResult = { code: number; stdout: string; stderr: string };

export type Deps = {
  git: string;
  gh: string;
  /** "owner/name": the only repo this tool pushes to or writes on. Never from the caller. */
  repo: string;
  /** The one folder bodies may be read from. */
  outbox: string;
  /** Where the per-call folder is made: a fixed folder, not `$TMPDIR`. It holds no secret. */
  runRoot: string;
  home: string;
  /** Mints a token for one call with these permissions. */
  token: (permissions: Permissions) => Promise<string>;
  /** Gives the token back to GitHub. A failure is only warned about. */
  revoke: (token: string) => Promise<void>;
  /** The repo's default branch, asked of GitHub with the token. */
  defaultBranch: (token: string) => Promise<string>;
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
/** A per-call folder older than this was left by a killed run. */
const STALE_MS = 60 * 60 * 1000;
const REVOKE_WAIT_MS = 5000;
const MAX_TITLE_CHARS = 256;
const PROTECTED = ['main', 'master', 'head'];
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const NUMBER = /^[1-9][0-9]{0,8}$/;
const OBJECT_ID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
/** Visible ASCII only: the token goes into a YAML line and a file, so it carries no newline or quote surprises. */
const TOKEN_SHAPE = /^[!-~]+$/;
const SAFE_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
/** A temp folder git cannot write to, for read-only calls in the agent's worktree. */
const NO_TMP = '/var/empty';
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

/**
 * Reads a body, and only from the outbox. The outbox itself must be a real folder at its configured path (no link
 * anywhere in it). The body is opened once, without following a link, and read from that descriptor: what was checked
 * is what is read, so swapping a file or folder for a link mid-call gains nothing. A file with another name (a hard
 * link to the App config or key), a non-regular file and anything outside the outbox are refused.
 * @throws Refused
 */
export function readBody(path: string, outbox: string): string {
  const no = (why: string): Refused => new Refused(`refused: ${why}; bodies live in the outbox folder (${outbox})`);
  if (!isAbsolute(outbox)) throw no('the outbox path is not absolute');
  let real: string;
  try {
    const ob = lstatSync(outbox);
    if (!ob.isDirectory() || ob.isSymbolicLink() || realpathSync(outbox) !== outbox) throw new Error('not a plain folder');
    real = realpathSync(path);
  } catch {
    throw no(`cannot read ${path}, or the outbox is missing or is a link`);
  }
  if (!real.startsWith(outbox + sep)) throw no('the body file is outside the outbox');
  let fd: number | undefined;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile()) throw no('the body file is not a regular file');
    if (st.nlink !== 1) throw no('the body file has more than one name');
    if (st.size > MAX_BODY_BYTES) throw no('the body file is too large');
    const here = lstatSync(real);
    if (here.dev !== st.dev || here.ino !== st.ino || realpathSync(real) !== real) throw no('the body file changed while it was opened');
    const text = readFileSync(fd, 'utf8');
    if (!text.trim()) throw no('the body is empty');
    if (Array.from(text).length > MAX_BODY_CHARS) throw no(`the body is over ${MAX_BODY_CHARS} characters`);
    if (text.includes('PRIVATE KEY')) throw no('the body holds a private key');
    return text;
  } catch (e) {
    throw e instanceof Refused ? e : no(`cannot read ${path}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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
 * `fn` ends. The token is kept in memory only. Signal handlers are in place before the token is minted; a signal
 * removes the folder, revokes the token (waiting a few seconds at most), and exits.
 */
async function withCredentials<T>(deps: Deps, permissions: Permissions, fn: (c: Ctx) => Promise<T>): Promise<T> {
  let token: string | undefined;
  let dir: string | undefined;
  let revoked = false;
  const revoke = async (): Promise<void> => {
    if (!token || revoked) return;
    revoked = true;
    try {
      await deps.revoke(token);
    } catch (e) {
      deps.warn(`could not revoke the token: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  };
  const clean = (): void => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
  const onSignal = async (signal: NodeJS.Signals): Promise<void> => {
    clean();
    await Promise.race([revoke(), new Promise((r) => setTimeout(r, REVOKE_WAIT_MS).unref())]);
    deps.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGHUP' ? 1 : 15));
  };
  for (const s of SIGNALS) process.once(s, onSignal);
  try {
    token = await deps.token(permissions);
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
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    clean();
    await revoke();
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

/** A read-only git call in the agent's worktree: no token, no credential, hardened env. Returns trimmed stdout, or null on a non-zero exit. */
async function gitRead(deps: Deps, worktree: string, args: string[]): Promise<string | null> {
  const r = await deps.run(deps.git, args, { cwd: worktree, env: gitEnv(deps, NO_TMP) });
  return r.code === 0 ? r.stdout.trim() : null;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Checks that `dir` is a git worktree of the configured repo: its raw `origin` URL names that repo, its `.git` and the
 * common dir point at each other, and the object store borrows nothing from elsewhere. The worktree is the agent's, so
 * these are guards against mistakes and against the agent naming another repository on disk; the push itself does not
 * rely on the worktree's config.
 * @returns the real path of the worktree
 * @throws Refused
 */
export async function checkWorktree(dir: string, deps: Deps): Promise<{ worktree: string }> {
  const not = (why: string): Refused => new Refused(`refused: ${dir} ${why}`);
  let worktree: string;
  try {
    worktree = realpathSync(dir);
  } catch {
    throw not('is not a folder');
  }
  const reported = await gitRead(deps, worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (reported === null || !reported.startsWith('/') || hasControl(reported)) throw not('is not a git worktree');
  // The raw value, not `remote get-url`, which would apply a rewrite from the worktree's own config.
  const origin = await gitRead(deps, worktree, ['config', '--get', 'remote.origin.url']);
  if (origin === null || !new RegExp(`^https://github\\.com/${escapeRegExp(deps.repo)}(\\.git)?/?$`, 'i').test(origin)) throw not(`is not a worktree of ${deps.repo}`);
  try {
    const common = realpathSync(reported);
    const dotgit = join(worktree, '.git');
    if (lstatSync(dotgit).isDirectory()) {
      if (realpathSync(dotgit) !== common) throw not('has a .git that is not its common dir');
    } else {
      // A linked worktree: `.git` names <common>/worktrees/<name>, and that folder names this `.git` back.
      const m = /^gitdir: (.+)\n?$/.exec(readFileSync(dotgit, 'utf8'));
      const gd = realpathSync(resolve(worktree, m?.[1] ?? ''));
      const back = realpathSync(readFileSync(join(gd, 'gitdir'), 'utf8').trim());
      if (!m || dirname(dirname(gd)) !== common || basename(dirname(gd)) !== 'worktrees' || back !== realpathSync(dotgit)) throw not('is not linked to its common dir both ways');
    }
    if (existsSync(join(common, 'objects', 'info', 'alternates'))) throw not('borrows objects from another repository');
  } catch (e) {
    throw e instanceof Refused ? e : not('is not a git worktree');
  }
  return { worktree };
}

/**
 * Pushes the local branch to `refs/heads/<branch>` of the one repo, never to its default branch. The branch's objects are
 * fetched into a fresh bare repo that has no config, and pushed from there to the pinned URL, so nothing in the worktree's
 * config (a URL rewrite, a proxy, a TLS setting) can redirect it and no object store of the agent's is borrowed. No `+`,
 * no `--force`, nothing but that refspec.
 */
export async function push(branch: string, repoDir: string, deps: Deps): Promise<void> {
  assertBranch(branch);
  const { worktree } = await checkWorktree(repoDir, deps);
  const local = await gitRead(deps, worktree, ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${branch}^{commit}`]);
  if (local === null || !OBJECT_ID.test(local)) throw new Refused(`refused: ${branch} is not a local branch of ${repoDir}`);
  await withCredentials(deps, { contents: 'write' }, async (c) => {
    const base = (await deps.defaultBranch(c.token)).toLowerCase();
    if (branch.toLowerCase() === base) throw new Refused(`refused: ${branch} is the default branch of ${deps.repo}; agents never push to it`);
    const bare = join(c.dir, 'push.git');
    await exec(deps, c.token, deps.git, ['init', '--bare', '--template=', bare], gitEnv(deps, c.dir), c.dir, 'git init');
    // Local files are allowed for this one call only: the source is the worktree, read by the fetch and nothing else.
    const ref = `refs/heads/${branch}`;
    await exec(deps, c.token, deps.git, ['fetch', '--quiet', '--no-tags', '--', worktree, `${ref}:${ref}`], gitEnv(deps, c.dir, undefined, [['protocol.file.allow', 'always']]), bare, 'git fetch');
    const sha = await gitRead(deps, bare, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    if (sha === null || !OBJECT_ID.test(sha)) throw new Error('git fetch brought no commit');
    const url = `https://${ACCOUNT}@${HOST}/${deps.repo}.git`;
    deps.print(await exec(deps, c.token, deps.git, ['push', '--no-verify', '--porcelain', url, `${sha}:${ref}`], gitEnv(deps, c.dir, c.askpass), bare, 'git push', { secretFd: true }));
  });
}

/** Opens a PR from the branch the worktree is on. */
export async function pr(base: string, title: string, repoDir: string, bodyFile: string, deps: Deps): Promise<void> {
  assertBranch(base, 'base branch', true); // a PR may target main; only pushing to it is refused
  assertTitle(title);
  const body = readBody(bodyFile, deps.outbox);
  const { worktree } = await checkWorktree(repoDir, deps);
  const head = await gitRead(deps, worktree, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (head === null) throw new Refused('refused: the worktree is not on a branch');
  assertBranch(head, 'head branch');
  await withCredentials(deps, { contents: 'read', pull_requests: 'write' }, async (c) => {
    const args = ['pr', 'create', '--repo', deps.repo, '--base', base, '--head', head, `--title=${title}`, '--body-file', '-'];
    deps.print(await exec(deps, c.token, deps.gh, args, ghEnv(deps, c), c.dir, 'gh pr create', { input: body }));
  });
}

/** Replaces a PR's body. */
export async function prBody(number: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'PR');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { pull_requests: 'write' }, async (c) => {
    deps.print(await exec(deps, c.token, deps.gh, ['pr', 'edit', number, '--repo', deps.repo, '--body-file', '-'], ghEnv(deps, c), c.dir, 'gh pr edit', { input: body }));
  });
}

/** Comments on an issue. */
export async function issueComment(number: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'issue');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { issues: 'write' }, async (c) => {
    deps.print(await exec(deps, c.token, deps.gh, ['issue', 'comment', number, '--repo', deps.repo, '--body-file', '-'], ghEnv(deps, c), c.dir, 'gh issue comment', { input: body }));
  });
}

export const USAGE = 'usage: agent-git push <branch> --repo-dir <worktree> | pr <base> <title> --repo-dir <worktree> --body-file <file> | pr-body <number> --body-file <file> | issue-comment <number> --body-file <file>';

type Parsed = { positionals: string[]; bodyFile: string | undefined; repoDir: string | undefined };

function parse(args: string[]): Parsed {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { 'body-file': { type: 'string' }, 'repo-dir': { type: 'string' } } });
    return { positionals, bodyFile: values['body-file'], repoDir: values['repo-dir'] };
  } catch {
    throw new Refused(`refused: ${USAGE}`);
  }
}

/** Runs one command. @returns the exit code: 0 done, 2 refused, 1 any other failure */
export async function main(argv: string[], deps: Deps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    const { positionals: p, bodyFile, repoDir } = parse(rest);
    const usage = (ok: boolean): void => {
      if (!ok) throw new Refused(`refused: ${USAGE}`);
    };
    if (command === 'push') {
      usage(p.length === 1 && repoDir !== undefined && bodyFile === undefined);
      await push(p[0] ?? '', repoDir ?? '', deps);
    } else if (command === 'pr') {
      usage(p.length === 2 && repoDir !== undefined && bodyFile !== undefined);
      await pr(p[0] ?? '', p[1] ?? '', repoDir ?? '', bodyFile ?? '', deps);
    } else if (command === 'pr-body') {
      usage(p.length === 1 && bodyFile !== undefined && repoDir === undefined);
      await prBody(p[0] ?? '', bodyFile ?? '', deps);
    } else if (command === 'issue-comment') {
      usage(p.length === 1 && bodyFile !== undefined && repoDir === undefined);
      await issueComment(p[0] ?? '', bodyFile ?? '', deps);
    } else usage(false);
    return 0;
  } catch (e) {
    deps.warn(`${e instanceof Error ? e.message : String(e)}\n`);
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

/** The live dependencies for one repo, one App config and one outbox, all from settings the caller cannot change. */
export function realDeps(agent: { repo: string; appConfig: string; outbox: string; runRoot: string }): Deps {
  return {
    git: findBin('git'),
    gh: findBin('gh'),
    repo: agent.repo,
    outbox: agent.outbox,
    runRoot: agent.runRoot,
    // The passwd entry, not $HOME: the caller's environment must not redirect anything.
    home: userInfo().homedir,
    token: (permissions) => mintToken({ confPath: agent.appConfig, repo: agent.repo, permissions }),
    revoke: (token) => revokeToken(token),
    defaultBranch: (token) => defaultBranchOf(agent.repo, token),
    run: realRun,
    print: (t) => process.stdout.write(t),
    warn: (t) => process.stderr.write(t),
    exit: (code) => process.exit(code),
  };
}
