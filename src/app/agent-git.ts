/**
 * The agents' only route to GitHub: every call is made as the agents' App, never as the owner.
 *
 *   agent-git push <branch> --bundle <name>
 *   agent-git pr <base> <title> --head <branch> --body-file <name>
 *   agent-git pr-body <number> --body-file <name>
 *   agent-git issue-comment <number> --body-file <name>
 *
 * This runs outside the agent's sandbox, so it never runs code or reads a path the agent controls:
 * - It runs from an installed copy (see install.ts) that the agent cannot write, through a launcher that clears the environment.
 * - It never reads the agent's `.git`. A push comes as a git bundle the agent made inside its sandbox; bodies and bundles are
 *   read only as a direct child of the outbox folder, opened once without following links.
 * - The bundle is copied into a private folder, verified, and one branch is fetched from it into a fresh bare repo that has
 *   no config, then pushed from there to one pinned URL. Only branches under a configured prefix, and never the default branch.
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
import { defaultBranchOf, mintToken, revokeToken, type Permissions } from './token.ts';

/** A call this tool never makes. */
export class Refused extends Error {}

export type ChildResult = { code: number; stdout: string; stderr: string };

export type Deps = {
  git: string;
  gh: string;
  /** "owner/name": the only repo this tool pushes to or writes on. Never from the caller. */
  repo: string;
  /** The one folder bodies and bundles may be read from. */
  outbox: string;
  /** Agents push, and open PRs from, only branches that start with this, such as `claude/`. */
  branchPrefix: string;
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
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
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
    minting = deps.token(permissions);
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
    const base = (await deps.defaultBranch(c.token)).toLowerCase();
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

/** Opens a PR from `head`, a branch under the agent prefix that was pushed before. */
export async function pr(base: string, title: string, head: string, bodyName: string, deps: Deps): Promise<void> {
  assertBranch(base, 'base branch', true); // a PR may target main; only pushing to it is refused
  assertBranch(head, 'head branch');
  assertAgentBranch(head, deps.branchPrefix, 'head branch');
  assertTitle(title);
  const body = readBody(bodyName, deps.outbox);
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

export const USAGE = 'usage: agent-git push <branch> --bundle <name> | pr <base> <title> --head <branch> --body-file <name> | pr-body <number> --body-file <name> | issue-comment <number> --body-file <name>';

type Parsed = { positionals: string[]; bodyFile: string | undefined; bundle: string | undefined; head: string | undefined };

function parse(args: string[]): Parsed {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { 'body-file': { type: 'string' }, bundle: { type: 'string' }, head: { type: 'string' } } });
    return { positionals, bodyFile: values['body-file'], bundle: values.bundle, head: values.head };
  } catch {
    throw new Refused(`refused: ${USAGE}`);
  }
}

/** Runs one command. @returns the exit code: 0 done, 2 refused, 1 any other failure */
export async function main(argv: string[], deps: Deps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    const { positionals: p, bodyFile, bundle, head } = parse(rest);
    const usage = (ok: boolean): void => {
      if (!ok) throw new Refused(`refused: ${USAGE}`);
    };
    if (command === 'push') {
      usage(p.length === 1 && bundle !== undefined && bodyFile === undefined && head === undefined);
      await push(p[0] ?? '', bundle ?? '', deps);
    } else if (command === 'pr') {
      usage(p.length === 2 && head !== undefined && bodyFile !== undefined && bundle === undefined);
      await pr(p[0] ?? '', p[1] ?? '', head ?? '', bodyFile ?? '', deps);
    } else if (command === 'pr-body') {
      usage(p.length === 1 && bodyFile !== undefined && bundle === undefined && head === undefined);
      await prBody(p[0] ?? '', bodyFile ?? '', deps);
    } else if (command === 'issue-comment') {
      usage(p.length === 1 && bodyFile !== undefined && bundle === undefined && head === undefined);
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
export function realDeps(agent: { repo: string; appConfig: string; outbox: string; runRoot: string; branchPrefix: string }): Deps {
  return {
    git: findBin('git'),
    gh: findBin('gh'),
    repo: agent.repo,
    outbox: agent.outbox,
    branchPrefix: agent.branchPrefix,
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
