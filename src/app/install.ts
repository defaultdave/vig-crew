/**
 * Installs agent-git outside every folder an agent can write, so the approved command never runs code the agent edited.
 * Copies the few sources it needs and writes a launcher that clears the environment (no `NODE_OPTIONS`, no `PATH` tricks)
 * and runs the installed copy with the node that ran the install.
 */
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';

/** Sources the installed copy needs, relative to the repo root. */
export const SOURCES = ['src/app/agent-git.ts', 'src/app/token.ts', 'src/app/config.ts', 'src/app/cli.ts', 'src/settings.ts'] as const;

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The launcher: a fixed environment, an absolute node, and the installed entry point. */
export function launcher(dir: string, node: string, home: string): string {
  return `#!/bin/sh\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME=${shq(home)} ${shq(node)} ${shq(join(dir, 'src/app/cli.ts'))} "$@"\n`;
}

/**
 * @param repoRoot the checkout to copy from
 * @param dir where to install; must be outside `repoRoot`
 * @returns the path of the launcher, the one command to approve
 * @throws when `dir` is inside the checkout, or relative
 */
export function install(repoRoot: string, dir: string, node: string, home: string): string {
  const target = resolve(dir);
  const root = realpathSync(repoRoot);
  const inside = (a: string, b: string): boolean => !relative(a, b).startsWith('..') && !isAbsolute(relative(a, b));
  if (!isAbsolute(dir) || inside(root, target) || inside(target, root)) throw new Error(`install folder ${dir} must be an absolute path outside this checkout`);
  rmSync(join(target, 'src'), { recursive: true, force: true });
  for (const file of SOURCES) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    copyFileSync(join(root, file), join(target, file));
    chmodSync(join(target, file), 0o444);
  }
  writeFileSync(join(target, 'package.json'), '{ "type": "module" }\n');
  const path = join(target, 'agent-git');
  rmSync(path, { force: true });
  writeFileSync(path, launcher(target, node, home), { mode: 0o755 });
  return path;
}
