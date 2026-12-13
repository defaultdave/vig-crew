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
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { mintToken, revokeToken, type Permissions } from './token.ts';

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
  /** Where the per-call temp directory is made: a fixed folder, not `$TMPDIR`. */
  runRoot: string;
  home: string;
  /** Mints a token for one call with these permissions. */
  token: (permissions: Permissions) => Promise<string>;
  /** Gives the token back to GitHub. A failure is only warned about. */
  revoke: (token: string) => Promise<void>;
  /** Starts one child with this exact environment and no shell. */
  run: (file: string, args: string[], o: { cwd: string; env: Record<string, string>; input?: string }) => ChildResult | Promise<ChildResult>;
  print: (text: string) => void;
  warn: (text: string) => void;
  /** Ends the process; swapped out in tests. */
  exit: (code: number) => void;
};

/** GitHub's limit for an issue, comment or PR body, in characters. */
export const MAX_BODY_CHARS = 65_536;
const MAX_BODY_BYTES = MAX_BODY_CHARS * 4;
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
 * Reads a body, and only from the outbox. Links are resolved first, so a link that leads out of the folder, a path
 * elsewhere (the App config, its key, anything) and a file that is not a regular file are all refused.
 * @throws Refused
 */
export function readBody(path: string, outbox: string): string {
  let real: string;
  let root: string;
  try {
    root = realpathSync(outbox);
    real = realpathSync(path);
  } catch {
    throw new Refused(`refused: cannot read the body file ${path}; bodies live in the outbox folder (${outbox})`);
  }
  if (!real.startsWith(root + sep)) throw new Refused('refused: the body file must be inside the outbox folder');
  const st = statSync(real);
  if (!st.isFile()) throw new Refused('refused: the body file is not a regular file');
  if (st.size > MAX_BODY_BYTES) throw new Refused('refused: the body file is too large');
  const text = readFileSync(real, 'utf8');
  if (!text.trim()) throw new Refused('refused: the body is empty');
  const length = Array.from(text).length;
  if (length > MAX_BODY_CHARS) throw new Refused(`refused: the body is ${length} characters; the limit is ${MAX_BODY_CHARS}`);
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

function gitEnv(deps: Deps, tmp: string, askpass?: string): Record<string, string> {
  const env: Record<string, string> = { ...baseEnv(deps, tmp), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: String(HARDENING.length) };
  if (askpass) env.GIT_ASKPASS = askpass;
  HARDENING.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The script git runs to ask for a credential. It answers only the password prompt of the pinned account on
 * github.com, with the contents of the token file, and exits 1 for any other prompt, so a redirect to another host gets nothing.
 */
export function askpassScript(tokenFile: string): string {
  return `#!/bin/sh\nif [ "$1" = "Password for 'https://${ACCOUNT}@${HOST}': " ]; then\n  exec cat ${shq(tokenFile)}\nfi\nexit 1\n`;
}

type Ctx = { dir: string; askpass: string; ghConfig: string; token: string };

const ghEnv = (deps: Deps, c: Ctx): Record<string, string> => ({ ...baseEnv(deps, c.dir), GH_HOST: 'github.com', GH_CONFIG_DIR: c.ghConfig, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', NO_COLOR: '1' });

/**
 * Mints the token, writes the credential files into a fresh private directory, runs `fn`, then removes the
 * directory and revokes the token however `fn` ends. A signal removes the directory too.
 */
async function withCredentials<T>(deps: Deps, permissions: Permissions, fn: (c: Ctx) => Promise<T>): Promise<T> {
  const token = await deps.token(permissions);
  const revoke = async (): Promise<void> => {
    try {
      await deps.revoke(token);
    } catch (e) {
      deps.warn(`could not revoke the token: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  };
  let dir: string | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    deps.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGHUP' ? 1 : 15));
  };
  for (const s of SIGNALS) process.once(s, onSignal);
  try {
    if (!TOKEN_SHAPE.test(token)) throw new Error('the App token is malformed');
    mkdirSync(deps.runRoot, { recursive: true, mode: 0o700 });
    dir = mkdtempSync(join(deps.runRoot, 'run-'));
    chmodSync(dir, 0o700);
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, token, { mode: 0o600 });
    const askpass = join(dir, 'askpass.sh');
    writeFileSync(askpass, askpassScript(tokenFile), { mode: 0o700 });
    const ghConfig = join(dir, 'gh');
    mkdirSync(ghConfig, { mode: 0o700 });
    writeFileSync(join(ghConfig, 'hosts.yml'), `github.com:\n    oauth_token: ${token}\n    git_protocol: https\n    user: x-access-token\n`, { mode: 0o600 });
    return await fn({ dir, askpass, ghConfig, token });
  } finally {
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    if (dir) rmSync(dir, { recursive: true, force: true });
    await revoke();
  }
}

/** What a child said, with the token cut out of it in case a tool echoes it. */
const scrub = (text: string, token: string): string => text.split(token).join('***');

async function exec(deps: Deps, token: string, file: string, args: string[], env: Record<string, string>, cwd: string, what: string, input?: string): Promise<string> {
  const r = await deps.run(file, args, { cwd, env, ...(input === undefined ? {} : { input }) });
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
 * Checks that `dir` is a git worktree of the configured repo: its raw `origin` URL names that repo. The worktree is the
 * agent's and its config is the agent's, so this is a guard against mistakes. The push does not depend on it.
 * @returns the real path of the worktree and the git common dir
 * @throws Refused
 */
export async function checkWorktree(dir: string, deps: Deps): Promise<{ worktree: string; commonDir: string }> {
  let worktree: string;
  try {
    worktree = realpathSync(dir);
  } catch {
    throw new Refused(`refused: ${dir} is not a folder`);
  }
  const commonDir = await gitRead(deps, worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (commonDir === null || !commonDir.startsWith('/') || hasControl(commonDir)) throw new Refused(`refused: ${dir} is not a git worktree`);
  // The raw value, not `remote get-url`, which would apply a rewrite from the worktree's own config.
  const origin = await gitRead(deps, worktree, ['config', '--get', 'remote.origin.url']);
  if (origin === null || !new RegExp(`^https://github\\.com/${escapeRegExp(deps.repo)}(\\.git)?/?$`, 'i').test(origin)) throw new Refused(`refused: ${dir} is not a worktree of ${deps.repo}`);
  return { worktree, commonDir };
}

/**
 * Pushes the local branch to `refs/heads/<branch>` of the one repo. The commit goes from a fresh bare repo that has no
 * config and borrows the worktree's objects, to the pinned URL, so nothing in the worktree's config (a URL rewrite, a
 * proxy, a TLS setting) can redirect it. No `+`, no `--force`, nothing but that refspec.
 */
export async function push(branch: string, repoDir: string, deps: Deps): Promise<void> {
  assertBranch(branch);
  const { worktree, commonDir } = await checkWorktree(repoDir, deps);
  const sha = await gitRead(deps, worktree, ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${branch}^{commit}`]);
  if (sha === null || !OBJECT_ID.test(sha)) throw new Refused(`refused: ${branch} is not a local branch of ${repoDir}`);
  await withCredentials(deps, { contents: 'write' }, async (c) => {
    const bare = join(c.dir, 'push.git');
    await exec(deps, c.token, deps.git, ['init', '--bare', '--template=', bare], gitEnv(deps, c.dir), c.dir, 'git init');
    mkdirSync(join(bare, 'objects', 'info'), { recursive: true });
    writeFileSync(join(bare, 'objects', 'info', 'alternates'), `${join(commonDir, 'objects')}\n`);
    const url = `https://${ACCOUNT}@${HOST}/${deps.repo}.git`;
    deps.print(await exec(deps, c.token, deps.git, ['push', '--no-verify', '--porcelain', url, `${sha}:refs/heads/${branch}`], gitEnv(deps, c.dir, c.askpass), bare, 'git push'));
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
    deps.print(await exec(deps, c.token, deps.gh, args, ghEnv(deps, c), c.dir, 'gh pr create', body));
  });
}

/** Replaces a PR's body. */
export async function prBody(number: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'PR');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { pull_requests: 'write' }, async (c) => {
    deps.print(await exec(deps, c.token, deps.gh, ['pr', 'edit', number, '--repo', deps.repo, '--body-file', '-'], ghEnv(deps, c), c.dir, 'gh pr edit', body));
  });
}

/** Comments on an issue. */
export async function issueComment(number: string, bodyFile: string, deps: Deps): Promise<void> {
  assertNumber(number, 'issue');
  const body = readBody(bodyFile, deps.outbox);
  await withCredentials(deps, { issues: 'write' }, async (c) => {
    deps.print(await exec(deps, c.token, deps.gh, ['issue', 'comment', number, '--repo', deps.repo, '--body-file', '-'], ghEnv(deps, c), c.dir, 'gh issue comment', body));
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
function realRun(file: string, args: string[], o: { cwd: string; env: Record<string, string>; input?: string }): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: o.cwd, env: o.env, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 60_000 });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e) => reject(new Error(`could not run ${file}: ${e.message}`)));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (o.input !== undefined) child.stdin?.end(o.input);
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
    run: realRun,
    print: (t) => process.stdout.write(t),
    warn: (t) => process.stderr.write(t),
    exit: (code) => process.exit(code),
  };
}
