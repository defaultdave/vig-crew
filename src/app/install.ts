/**
 * Installs agent-git outside every folder an agent can write, so the approved command never runs code the agent edited.
 * It copies the committed files it needs (`git show HEAD:<file>`, never the working tree, and only from a clean tree)
 * and writes a launcher with no shell parsing of the caller's environment: `sh -p` ignores `SHELLOPTS`, `BASH_ENV` and
 * imported functions, and the first thing it runs is `env -i`.
 *
 * File modes are a second line. The real protection is that the install folder is outside every folder the agent
 * sandbox may write, and that is the owner's to guarantee: the agent runs as the same user.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Sources the installed copy needs, relative to the repo root. */
export const SOURCES = ['src/app/agent-git.ts', 'src/app/token.ts', 'src/app/config.ts', 'src/app/cli.ts', 'src/settings.ts'] as const;

/** Where a stable node usually lives; a versioned path (a Homebrew Cellar folder) disappears on upgrade. */
export const NODE_CANDIDATES = ['/opt/homebrew/bin/node', '/usr/local/bin/node'] as const;

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** True when `inner` is `outer` or below it, by whole path segments (a folder named `..x` is not outside). */
export function inside(outer: string, inner: string): boolean {
  const rel = relative(outer, inner);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** The real path of the nearest folder that exists, with the rest of the path appended. */
function realish(path: string): string {
  const rest: string[] = [];
  let at = resolve(path);
  while (!existsSync(at)) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  return join(realpathSync(at), ...rest);
}

/** The launcher: no shell parsing of the caller's environment, a fixed environment, an absolute node, and the installed entry point. */
export function launcher(dir: string, node: string, home: string): string {
  return `#!/bin/sh -p\n[ -x ${shq(node)} ] || { echo 'agent-git: node is missing; run npm run agent-git:install again' >&2; exit 1; }\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME=${shq(home)} ${shq(node)} ${shq(join(dir, 'src/app/cli.ts'))} "$@"\n`;
}

/** The first candidate that is there and runs a node of at least `minMajor`, else null. */
export function pickNode(candidates: readonly string[], exists: (p: string) => boolean, major: (p: string) => number, minMajor = 24): string | null {
  return candidates.find((c) => exists(c) && major(c) >= minMajor) ?? null;
}

const GIT_ENV = { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (root: string, args: string[]): Buffer => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-C', root, ...args], { env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

function setMode(path: string, dirMode: number, fileMode: number): void {
  if (statSync(path).isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) setMode(join(path, name), dirMode, fileMode);
    chmodSync(path, dirMode);
  } else chmodSync(path, fileMode);
}

export type Installed = { launcher: string; head: string; files: { file: string; sha256: string }[] };

/**
 * @param repoRoot the checkout to install from; it must be clean where it matters
 * @param dir where to install; absolute, and not inside the checkout, `$TMPDIR`, a git work tree, or any `writable` folder
 * @param writable folders the agent sandbox can write; the install may not be under any of them
 * @returns the launcher (the one command to approve), the commit installed and each file's hash
 * @throws when a check fails
 */
export function install(repoRoot: string, dir: string, node: string, home: string, writable: readonly string[] = [], tmp: string = tmpdir()): Installed {
  const root = realpathSync(repoRoot);
  if (!isAbsolute(dir)) throw new Error(`install folder ${dir} must be an absolute path`);
  const target = realish(dir);
  const bad = [root, realish(tmp), ...writable.map(realish)].find((w) => inside(w, target) || inside(target, w));
  if (bad) throw new Error(`install folder ${dir} must be outside this checkout, $TMPDIR and every folder the agent can write (${bad})`);
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  try {
    if (git(ancestor, ['rev-parse', '--is-inside-work-tree']).toString().trim() === 'true') throw new Error('inside a git work tree');
  } catch (e) {
    if (e instanceof Error && e.message === 'inside a git work tree') throw new Error(`install folder ${dir} is inside a git work tree, which an agent may write`);
  }
  if (git(root, ['status', '--porcelain', '--untracked-files=all', '--', 'src/app', 'src/settings.ts']).toString().trim()) throw new Error('src/app or src/settings.ts has changes that are not committed; install from a clean, reviewed commit');
  const head = git(root, ['rev-parse', 'HEAD']).toString().trim();
  const contents = SOURCES.map((file) => ({ file, data: git(root, ['show', `HEAD:${file}`]) }));

  if (existsSync(join(target, 'src'))) setMode(join(target, 'src'), 0o755, 0o644);
  rmSync(join(target, 'src'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true, mode: 0o755 });
  for (const { file, data } of contents) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    writeFileSync(join(target, file), data);
  }
  rmSync(join(target, 'package.json'), { force: true });
  writeFileSync(join(target, 'package.json'), '{ "type": "module" }\n');
  setMode(join(target, 'src'), 0o555, 0o444);
  chmodSync(join(target, 'package.json'), 0o444);
  const path = join(target, 'agent-git');
  rmSync(path, { force: true });
  writeFileSync(path, launcher(target, node, home), { mode: 0o555 });
  return { launcher: path, head, files: contents.map(({ file, data }) => ({ file, sha256: createHash('sha256').update(data).digest('hex') })) };
}
