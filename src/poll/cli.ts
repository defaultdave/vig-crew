/**
 * `npm run poll`: one poll, started by hand or by the scheduler.
 * Exit 0 when every watched repo was read, 1 when anything could not run.
 */
import { parseArgs } from 'node:util';
import { createGh } from '../gh.ts';
import { defaultPath, loadSettings } from '../settings.ts';
import { recordNoStart, runPoll } from './poll.ts';

// Known only once settings are read; a poll that cannot read them has nowhere to record that.
let stateDir: string | undefined = process.env.VIG_CREW_STATE;

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' } } });
  stateDir = values.state ?? stateDir;
  const settings = loadSettings(values.settings ?? defaultPath());
  stateDir ??= settings.state.dir;
  const run = runPoll({ settings, stateDir, gh: createGh(), now: () => new Date() });
  const kept = run.repos.reduce((n, r) => n + r.kept, 0);
  if (run.result === 'ok') {
    console.log(`poll ok: ${run.repos.length} repos, ${kept} PRs kept, ${run.events} new events`);
  } else {
    const where = run.repos.filter((r) => r.result === 'could_not_run').map((r) => `${r.repo} (${r.reason})`);
    console.error(`poll could not run: ${where.length > 0 ? where.join(', ') : run.reason}`);
    process.exitCode = 1;
  }
} catch (e) {
  // Settings or arguments that cannot be read are a "could not run" too, not a silent exit.
  const message = e instanceof Error ? e.message : String(e);
  if (stateDir) recordNoStart(stateDir, 'bad_settings', message, new Date());
  console.error(`poll could not run: ${message}`);
  process.exitCode = 1;
}
