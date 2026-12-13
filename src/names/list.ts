import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultPath } from '../settings.ts';
import { parseTerms } from './check.ts';

const expand = (p: string): string => resolve(p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p);

/**
 * Where the private list is, or `null` for none: `--list`, then `VIG_CREW_NAMES_LIST`, then the
 * `names.listFile` key of the settings file. Settings are read as plain JSON here and ignored when
 * absent or unreadable, so a check with no settings still runs its generic patterns.
 */
export function listPath(flag: string | undefined, env: NodeJS.ProcessEnv, settingsPath = defaultPath()): string | null {
  const direct = flag || env.VIG_CREW_NAMES_LIST;
  if (direct) return expand(direct);
  if (!existsSync(settingsPath)) return null;
  try {
    const file = (JSON.parse(readFileSync(settingsPath, 'utf8')) as { names?: { listFile?: unknown } }).names?.listFile;
    return typeof file === 'string' && file ? expand(file) : null;
  } catch {
    return null;
  }
}

/** The terms in the file at `path`. A list that is named and cannot be read throws: it is never a silent pass. */
export function loadTerms(path: string): string[] {
  try {
    return parseTerms(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`names list not readable: ${e instanceof Error ? e.message.replace(/^.*?: /, '') : 'unknown error'}`, { cause: e });
  }
}
