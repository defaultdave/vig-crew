import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedPath, parseSettings } from '../settings.ts';

/** What agent-git needs from settings: the default repo and the allowlist, the App config, the outbox bodies are read from, and a folder for per-call temp files. */
export type AgentConfig = { repo: string; repos: string[]; appConfig: string; outbox: string; runRoot: string; branchPrefix: string };

const stable = (p: unknown): boolean => typeof p === 'string' && (isAbsolute(p) || p.startsWith('~/'));

/**
 * Reads settings from the fixed path only. `VIG_CREW_SETTINGS` and `$HOME` are ignored, so a caller cannot repoint
 * the repo the token is scoped to, the App config or the outbox. A path that is relative would mean the caller's
 * working folder, so `agent.appConfig` and `state.dir` must be absolute or start with `~/`.
 * @param read how to read the file; tests pass a fake
 * @throws when the file is unreadable, has no `agent` section, or holds a relative path
 */
export function loadAgentConfig(read: (path: string) => string = (p) => readFileSync(p, 'utf8'), installRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')): AgentConfig {
  const raw: unknown = JSON.parse(read(fixedPath()));
  const { agent, state } = parseSettings(raw);
  if (!agent) throw new Error('settings has no "agent" section (appConfig and repo)');
  const r = raw as { agent?: { appConfig?: unknown }; state?: { dir?: unknown } };
  if (!stable(r.agent?.appConfig) || !stable(r.state?.dir)) throw new Error('agent.appConfig and state.dir must be absolute or start with "~/", not relative to a working folder');
  return { repo: agent.repo, repos: agent.repos, branchPrefix: agent.branchPrefix, appConfig: agent.appConfig, outbox: join(state.dir, 'agent-outbox'), runRoot: join(installRoot, 'run') };
}
