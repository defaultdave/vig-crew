/** `npm run testbed -- list | up <case> [--pr <number>] | down | expect [case]`: see run.ts. */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultInstallDir } from '../app/agent-git.ts';
import { loadSettings } from '../settings.ts';
import { writeOutboxFile } from './outbox.ts';
import { down, expectCases, list, up, type Env, type Result } from './run.ts';
import { check, play } from './play.ts';
import { readEvents } from '../poll/state.ts';

const USAGE = 'usage: npm run testbed -- list | up <case> [--pr <number>] | down | expect [case] | play <scenario> [--fast] [--pr <number>] | check <scenario> <run> [--pr <number>]';

const exec: Env['exec'] = (file, args, o) =>
  new Promise<Result>((resolve) => {
    execFile(file, args, { cwd: o?.cwd, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr: error !== null && typeof error.code === 'string' ? `${stderr}${error.message}` : stderr });
    });
  });

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { pr: { type: 'string' }, fast: { type: 'boolean', default: false } } });
  const [command, name, run] = positionals;
  const settings = loadSettings();
  const env: Env = {
    settings,
    launcher: settings.testbed?.launcher ?? join(defaultInstallDir(), 'agent-git'),
    outbox: join(settings.state.dir, 'agent-outbox'),
    exec,
    fs: {
      mkdtemp: () => mkdtempSync(join(tmpdir(), 'vig-crew-testbed-')),
      mkdirp: (d) => void mkdirSync(d, { recursive: true }),
      write: (p, t) => writeFileSync(p, t, { mode: 0o600 }),
      readFile: (p) => readFileSync(p),
      remove: (p) => rmSync(p, { recursive: true, force: true }),
      outboxWrite: (name, data) => writeOutboxFile(join(settings.state.dir, 'agent-outbox'), name, data),
    },
    // A Ctrl-C or a kill removes the clone and the files handed to the outbox, then ends with the usual code for the signal.
    onSignal: (cleanup) => {
      const handlers = (['SIGINT', 'SIGTERM'] as const).map((sig) => {
        const handler = (): void => {
          cleanup();
          process.exit(sig === 'SIGINT' ? 130 : 143);
        };
        process.on(sig, handler);
        return [sig, handler] as const;
      });
      return () => handlers.forEach(([sig, handler]) => process.removeListener(sig, handler));
    },
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    print: (t) => void process.stdout.write(t),
  };
  const pr = values.pr === undefined ? null : Number(values.pr);
  if (pr !== null && !Number.isInteger(pr)) throw new Error('--pr must be a PR number');
  if (command === 'list' && name === undefined) process.exitCode = list(env);
  else if (command === 'up' && name !== undefined) process.exitCode = await up(name, pr, env);
  else if (command === 'down' && name === undefined) process.exitCode = await down(env);
  else if (command === 'expect') process.exitCode = await expectCases(name, env);
  else if (command === 'play' && name !== undefined && run === undefined) process.exitCode = await play(name, { fast: values.fast, pr }, env);
  else if (command === 'check' && name !== undefined && run !== undefined && /^[1-9][0-9]*$/.test(run)) process.exitCode = await check(name, Number(run), pr, readEvents(settings.state.dir), env);
  else throw new Error(USAGE);
} catch (e) {
  console.error(`testbed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
