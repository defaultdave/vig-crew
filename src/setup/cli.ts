/**
 * `npm run setup`: asks for every setting, writes the settings file, and offers to install the
 * schedule. Exit 0 when settings were written (and the schedule installed, if asked), 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { defaultPath } from '../settings.ts';
import { ForeignJobError, installJob, isInstalled, jobFor } from '../schedule/install.ts';
import { getIn, startingDraft } from './questions.ts';
import type { Draft } from './questions.ts';
import { runSetup } from './setup.ts';

/** The login gh is signed in as, offered as the first answer; `null` when gh cannot say. */
function ghLogin(): string | null {
  const r = spawnSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 && r.stdout.trim() !== '' ? r.stdout.trim() : null;
}

const isDraft = (v: unknown): v is Draft => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The settings file as JSON, or `null` when there is none.
 * @throws when it is there but is not a JSON object: setup will not start over a file it would lose
 */
function readExisting(path: string): Draft | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`the settings file at ${path} is not valid JSON (${e instanceof Error ? e.message : String(e)}); fix it or move it away, then run setup again`);
  }
  if (!isDraft(raw)) throw new Error(`the settings file at ${path} is not a JSON object; fix it or move it away, then run setup again`);
  return raw;
}

/**
 * Writes the settings whole and renames them in, so a half-written file is never read. The file
 * a link points to is the one written, and the old file is kept as `.bak`.
 */
function writeSettings(path: string, text: string): void {
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  try {
    writeFileSync(tmp, text);
    if (existsSync(target)) copyFileSync(target, `${target}.bak`);
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' } } });
  const path = resolve(values.settings ?? defaultPath());
  const namedState = values.state ?? process.env.VIG_CREW_STATE;
  const existing = readExisting(path);
  const lines = rl[Symbol.asyncIterator]();
  const end = await runSetup(
    {
      ask: async (prompt) => {
        process.stdout.write(prompt);
        const next = await lines.next();
        return next.done ? null : String(next.value);
      },
      say: (line) => console.log(line),
      writeSettings: (text) => writeSettings(path, text),
      install: (settings) => {
        try {
          return installJob(jobFor(settings, path, namedState));
        } catch (e) {
          throw e instanceof ForeignJobError ? e.reworded(values.settings ?? null) : e;
        }
      },
      installed: isInstalled(),
      namedState: namedState === undefined ? null : resolve(namedState),
    },
    path,
    startingDraft(existing, typeof getIn(existing ?? {}, ['who', 'login']) === 'string' ? null : ghLogin()),
  );
  if (end === 'cancelled' || end === 'install_failed') process.exitCode = 1;
} catch (e) {
  console.error(`setup could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  // An open prompt keeps the process alive; close it however setup ended.
  rl.close();
}
