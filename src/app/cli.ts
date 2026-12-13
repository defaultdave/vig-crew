/** The installed entry point of agent-git (see install.ts and agent-git.ts). Settings come from the fixed path only. */
import { main, realDeps } from './agent-git.ts';
import { loadAgentConfig } from './config.ts';

try {
  process.exitCode = await main(process.argv.slice(2), realDeps(loadAgentConfig()));
} catch (e) {
  console.error(`agent-git could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
