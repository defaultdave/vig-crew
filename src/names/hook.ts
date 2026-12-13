import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MARK = '# vig-crew names check';
export const HOOK = `#!/bin/sh\n${MARK}\nexec npm run --silent names -- --pre-push\n`;

/** Writes the pre-push hook at `path`. A hook this repo did not write is left alone. */
export function installHook(path: string): 'installed' | 'updated' | 'foreign' {
  const had = existsSync(path);
  if (had && !readFileSync(path, 'utf8').includes(MARK)) return 'foreign';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, HOOK);
  chmodSync(path, 0o755);
  return had ? 'updated' : 'installed';
}
