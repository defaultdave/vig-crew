/**
 * `/opt/homebrew/bin/node <clone>/src/app/install-cli.ts [--dir <folder>] [--writable <folder>]...`, run from a separate
 * clone kept outside every folder the agent can write (never through npm, which would run what is in `node_modules/.bin`):
 * installs agent-git from the committed code to a fixed folder (default `~/.local/share/vig-crew/agent-git`) and prints
 * the commit and the one command to approve.
 * `--dir` and `--writable` are read here, at install time, and nowhere else. List every folder your agent sandbox can
 * write with `--writable`; the install refuses to go under any of them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultInstallDir } from './agent-git.ts';
import { install, NODE_CANDIDATES, pickNode } from './install.ts';

try {
  const { values } = parseArgs({ options: { dir: { type: 'string' }, writable: { type: 'string', multiple: true } } });
  const major = (p: string): number => Number(execFileSync(p, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8', env: {} }).trim());
  const node = pickNode(NODE_CANDIDATES, existsSync, major);
  if (!node) console.error(`warning: no node 24 or later at ${NODE_CANDIDATES.join(' or ')}; pinning ${process.execPath}, which may move on an upgrade`);
  const done = install(fileURLToPath(new URL('../..', import.meta.url)), values.dir ?? defaultInstallDir(), node ?? process.execPath, userInfo().homedir, values.writable ?? []);
  console.log(`installed commit ${done.head}, node ${node ?? process.execPath}`);
  for (const f of done.files) console.log(`  ${f.sha256}  ${f.file}`);
  console.log(`Allow only this command, outside the sandbox:\n  ${done.launcher}`);
} catch (e) {
  console.error(`install-cli could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
