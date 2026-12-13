/**
 * `npm run agent-git:install [-- --dir <folder>]`: installs agent-git to a fixed folder outside the repo
 * (default `~/.local/share/vig-crew/agent-git`) and prints the one command to approve. `--dir` is read here, at install time, and nowhere else.
 */
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultInstallDir } from './agent-git.ts';
import { install } from './install.ts';

try {
  const { values } = parseArgs({ options: { dir: { type: 'string' } } });
  const launcher = install(fileURLToPath(new URL('../..', import.meta.url)), values.dir ?? defaultInstallDir(), process.execPath, userInfo().homedir);
  console.log(`installed. Allow only this command, outside the sandbox:\n  ${launcher}`);
} catch (e) {
  console.error(`agent-git:install could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
