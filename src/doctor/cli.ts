/**
 * `npm run doctor`: a read-only preflight for a fresh machine. One line per check; exit 1 on any fail.
 * It writes nothing, prints no token and calls no model. Its only network use is one cheap `gh api` read per watched repo.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { listPath } from '../names/list.ts';
import { agentFile, currentLabel, target } from '../schedule/install.ts';
import { defaultPath } from '../settings.ts';
import { failed, format, jobLoadedFrom, runChecks } from './checks.ts';
import type { Out, Probe } from './checks.ts';

const TIME_LIMIT_MS = 20_000;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const run: Probe['run'] = (cmd, args): Out => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: TIME_LIMIT_MS, maxBuffer: 1024 * 1024 });
  const code = r.error && 'code' in r.error && typeof r.error.code === 'string' ? r.error.code : undefined;
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(code === undefined ? {} : { errorCode: code }) };
};

/** Looks at the folder, or the nearest one above it that exists; never creates anything. */
const writable: Probe['writable'] = (dir) => {
  let at = resolve(dir);
  const exists = existsSync(at);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  try {
    accessSync(at, constants.W_OK);
    return { ok: true, exists };
  } catch {
    return { ok: false, exists };
  }
};

const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null);

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' } } });
  const settingsPath = resolve(values.settings ?? defaultPath());
  const engines = (JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { engines?: { node?: unknown } }).engines?.node;
  const label = currentLabel();
  const jobPlist = read(agentFile(label));
  const lines = runChecks({
    run,
    nodeVersion: process.versions.node,
    enginesNode: typeof engines === 'string' ? engines : null,
    platform: process.platform,
    settingsPath,
    settingsText: read(settingsPath),
    repoRoot: root,
    writable,
    namesList: listPath(undefined, process.env, settingsPath),
    exists: existsSync,
    jobPlist,
    jobLoaded: jobPlist === null || process.platform !== 'darwin' ? null : jobLoadedFrom(run('launchctl', ['print', target(label)])),
    home: homedir(),
    tickScript: resolve(root, 'src', 'schedule', 'cli.ts'),
  });
  for (const l of lines) console.log(format(l));
  const bad = lines.filter((l) => l.level === 'fail').length;
  console.log(failed(lines) ? `\ndoctor: ${bad} failing; fix them and run npm run doctor again` : '\ndoctor: no failures');
  if (failed(lines)) process.exitCode = 1;
} catch (e) {
  console.error(`doctor could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
