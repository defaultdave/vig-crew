/**
 * `/opt/homebrew/bin/node <clone>/src/app/install-cli.ts --sha <40-hex commit> --repo <owner/name> [--dir <folder>] [--writable <folder>]...`
 * Run it from a separate clone kept outside every folder the agent can write, never through npm (which would run what is in
 * `node_modules/.bin`). It clones the repo afresh from GitHub, verifies it, and installs the files of that commit (default
 * folder `~/.local/share/vig-crew/agent-git`), then prints the commit, a hash per file and the one command to approve. The
 * options are read here, at install time, and nowhere else. List every folder your agent sandbox can write with `--writable`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultInstallDir } from './agent-git.ts';
import { install, NODE_CANDIDATES, pickNode } from './install.ts';

try {
  const { values } = parseArgs({ options: { sha: { type: 'string' }, repo: { type: 'string' }, dir: { type: 'string' }, writable: { type: 'string', multiple: true } } });
  const major = (p: string): number => Number(execFileSync(p, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8', env: {} }).trim());
  const node = pickNode(NODE_CANDIDATES, existsSync, major);
  if (!node) console.error(`warning: no node 24 or later at ${NODE_CANDIDATES.join(' or ')}; pinning ${process.execPath}, which may move on an upgrade`);
  if (!values.sha || !values.repo) throw new Error('--sha <40-hex commit> and --repo <owner/name> are required');
  const done = install({ installerRoot: fileURLToPath(new URL('../..', import.meta.url)), sha: values.sha, repo: values.repo, dir: values.dir ?? defaultInstallDir(), node: node ?? process.execPath, home: userInfo().homedir, writable: values.writable ?? [] });
  console.log(`installed commit ${done.head}, node ${node ?? process.execPath}`);
  for (const f of done.files) console.log(`  ${f.sha256}  ${f.file}`);
  console.log(`Allow only this command, outside the sandbox:\n  ${done.launcher}`);
} catch (e) {
  console.error(`install-cli could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
