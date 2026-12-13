import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedPath, parseSettings } from '../settings.ts';

/** What agent-git needs from settings: the repo, the App config, the outbox bodies are read from, and a folder for per-call temp files. */
export type AgentConfig = { repo: string; appConfig: string; outbox: string; runRoot: string };

/**
 * Reads settings from the fixed path only. `VIG_CREW_SETTINGS` and `$HOME` are ignored, so a caller cannot repoint
 * the repo the token is scoped to, the App config or the outbox.
 * @param read how to read the file; tests pass a fake
 * @throws when the file is unreadable or has no `agent` section
 */
export function loadAgentConfig(read: (path: string) => string = (p) => readFileSync(p, 'utf8'), installRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')): AgentConfig {
  const { agent, state } = parseSettings(JSON.parse(read(fixedPath())));
  if (!agent) throw new Error('settings has no "agent" section (appConfig and repo)');
  return { repo: agent.repo, appConfig: agent.appConfig, outbox: join(state.dir, 'agent-outbox'), runRoot: join(installRoot, 'run') };
}
