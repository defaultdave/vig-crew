/**
 * Installs agent-git outside every folder an agent can write, so the approved command never runs code the agent edited.
 * The bytes come from nowhere local: the installer clones the repo afresh from GitHub into a private temp folder (so every
 * object is hashed on arrival), checks it with `git fsck --strict`, checks that the commit you named is in it, reads the
 * needed files with `git show <sha>:<file>` and removes the clone. The checkout the installer runs from supplies this code
 * and nothing else, and it must not sit under a folder the agent can write. The launcher has no shell parsing of the
 * caller's environment: `sh -p` ignores `SHELLOPTS`, `BASH_ENV` and imported functions, and its first act is `env -i`.
 *
 * File modes are a second line. The real protection is that the install folder is outside every folder the agent
 * sandbox may write, and that is the owner's to guarantee: the agent runs as the same user.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Sources the installed copy needs, relative to the repo root. */
export const SOURCES = ['src/app/agent-git.ts', 'src/app/token.ts', 'src/app/config.ts', 'src/app/cli.ts', 'src/settings.ts'] as const;

/** Where a stable node usually lives; a versioned path (a Homebrew Cellar folder) disappears on upgrade. */
export const NODE_CANDIDATES = ['/opt/homebrew/bin/node', '/usr/local/bin/node'] as const;

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** A path as the file system compares it: on macOS, case and Unicode form do not tell two folders apart. */
export function fold(path: string, platform: string = process.platform): string {
  return platform === 'darwin' ? path.normalize('NFC').toLowerCase() : path;
}

/** True when `inner` is `outer` or below it, by whole path segments (a folder named `..x` is not outside) and as the file system compares them. */
export function inside(outer: string, inner: string, platform: string = process.platform): boolean {
  const rel = relative(fold(outer, platform), fold(inner, platform));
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
  return join(realpathSync.native(at), ...rest);
}

/**
 * The launcher: no shell parsing of the caller's environment, a fixed environment, an absolute node, and the installed
 * entry point. If node has gone it says how to install again: from the separate clone, with an absolute node, never npm.
 */
export function launcher(dir: string, node: string, home: string, installer: string): string {
  const again = `agent-git: node is missing. Install again from your separate clone, with an absolute node and never npm: <absolute node> ${join(installer, 'src/app/install-cli.ts')} --sha <40-hex commit> --repo <owner/name> --writable <folder the agent can write>`;
  return `#!/bin/sh -p\n[ -x ${shq(node)} ] || { echo ${shq(again)} >&2; exit 1; }\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME=${shq(home)} ${shq(node)} ${shq(join(dir, 'src/app/cli.ts'))} "$@"\n`;
}

/** The first candidate that is there and runs a node of at least `minMajor`, else null. */
export function pickNode(candidates: readonly string[], exists: (p: string) => boolean, major: (p: string) => number, minMajor = 24): string | null {
  return candidates.find((c) => exists(c) && major(c) >= minMajor) ?? null;
}

/** `GIT_NO_REPLACE_OBJECTS`: a replace ref must not change what `git show` returns. */
const GIT_ENV = { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' };
const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** Runs git with a fixed environment and only https (and `file` when the source is a local test repo). */
function git(args: string[], o: { cwd?: string; gitDir?: string; allowFile?: boolean } = {}): Buffer {
  const config = [['core.fsmonitor', 'false'], ['core.pager', 'cat'], ['protocol.allow', 'never'], ['protocol.https.allow', 'always'], ...(o.allowFile ? [['protocol.file.allow', 'always']] : [])];
  const env: Record<string, string> = { ...GIT_ENV, GIT_CONFIG_COUNT: String(config.length) };
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k!;
    env[`GIT_CONFIG_VALUE_${i}`] = v!;
  });
  return execFileSync('git', [...(o.gitDir ? ['--git-dir', o.gitDir] : []), ...args], { env, ...(o.cwd ? { cwd: o.cwd } : {}), maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function setMode(path: string, dirMode: number, fileMode: number): void {
  if (statSync(path).isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) setMode(join(path, name), dirMode, fileMode);
    chmodSync(path, dirMode);
  } else chmodSync(path, fileMode);
}

export type Installed = { launcher: string; head: string; files: { file: string; sha256: string }[] };

export type InstallOptions = {
  /** The checkout the installer runs from. Its code is trusted, so it must be outside every folder the agent can write. */
  installerRoot: string;
  /** The commit to install, 40 hex characters. */
  sha: string;
  /** "owner/name" of the repo to clone, from GitHub over https. */
  repo: string;
  /** Where to install; absolute, and not inside the installer's checkout, `$TMPDIR`, a git work tree, or any `writable` folder. */
  dir: string;
  node: string;
  home: string;
  /** Folders the agent sandbox can write; neither the installer nor the install may be under any of them. */
  writable?: readonly string[];
  tmp?: string;
  /** Where the temporary clone is made; it lives only for the install. */
  workRoot?: string;
  /** Tests only: clone from this URL (a local `file://` bare repo) instead of GitHub. */
  cloneUrl?: string;
};

/**
 * @returns the launcher (the one command to approve), the commit installed and each file's hash
 * @throws when a check fails, the clone does not verify, or the commit is not in it
 */
export function install(o: InstallOptions): Installed {
  const tmp = o.tmp ?? tmpdir();
  if (!SHA.test(o.sha)) throw new Error('--sha must be a full 40-character commit id');
  if (!o.cloneUrl && !REPO.test(o.repo)) throw new Error('--repo must be "owner/name"');
  const root = realpathSync.native(o.installerRoot);
  const agentWritable = [realish(tmp), ...(o.writable ?? []).map(realish)];
  const under = agentWritable.find((w) => inside(w, root));
  if (under) throw new Error(`the installer's checkout (${root}) is under a folder the agent can write (${under}); run the installer from a separate clone kept outside them`);
  if (!isAbsolute(o.dir)) throw new Error(`install folder ${o.dir} must be an absolute path`);
  const target = realish(o.dir);
  const bad = [root, ...agentWritable].find((w) => inside(w, target) || inside(target, w));
  if (bad) throw new Error(`install folder ${o.dir} must be outside the installer's checkout, $TMPDIR and every folder the agent can write (${bad})`);
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  try {
    if (git(['rev-parse', '--is-inside-work-tree'], { cwd: ancestor }).toString().trim() === 'true') throw new Error('inside a git work tree');
  } catch (e) {
    if (e instanceof Error && e.message === 'inside a git work tree') throw new Error(`install folder ${o.dir} is inside a git work tree, which an agent may write`);
  }

  const url = o.cloneUrl ?? `https://github.com/${o.repo}.git`;
  const work = mkdtempSync(join(o.workRoot ?? tmpdir(), 'agent-git-install-'));
  let contents: { file: string; data: Buffer }[];
  try {
    chmodSync(work, 0o700);
    const bare = join(work, 'repo.git');
    git(['clone', '--quiet', '--bare', '--no-local', '--', url, bare], { allowFile: url.startsWith('file://') });
    git(['fsck', '--strict', '--no-dangling'], { gitDir: bare });
    git(['cat-file', '-e', `${o.sha}^{commit}`], { gitDir: bare });
    contents = SOURCES.map((file) => ({ file, data: git(['show', `${o.sha}:${file}`], { gitDir: bare }) }));
  } catch (e) {
    const said = e instanceof Error && 'stderr' in e ? String((e as { stderr: Buffer }).stderr).trim().split('\n')[0] : '';
    throw new Error(`could not get commit ${o.sha} from ${url}: ${said || (e instanceof Error ? e.message : String(e))}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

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
  writeFileSync(path, launcher(target, o.node, o.home, root), { mode: 0o555 });
  return { launcher: path, head: o.sha, files: contents.map(({ file, data }) => ({ file, sha256: createHash('sha256').update(data).digest('hex') })) };
}
