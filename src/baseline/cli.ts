/**
 * `npm run baseline`: record the merged and closed PRs of the watched repos for a window.
 *   npm run baseline -- --until 2026-12-11            the 4 weeks (baseline.windowDays) before that date
 *   npm run baseline -- --since 2026-11-13 --until 2026-12-11
 *   npm run baseline                                  the last windowDays, up to now
 * Dates are midnight UTC; a full time must end in Z or an offset; `--since` is included, `--until` is not. Running it again adds only what is new.
 * Exit 0 when every watched repo was read, 1 when anything could not run.
 */
import { parseArgs } from 'node:util';
import { createGh } from '../gh.ts';
import { alive } from '../schedule/lock.ts';
import { defaultPath, loadSettings } from '../settings.ts';
import { runBaseline, windowOf } from './baseline.ts';
import { withBaselineLock } from './store.ts';

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' } } });
  const settings = loadSettings(values.settings ?? defaultPath());
  const stateDir = values.state ?? process.env.VIG_CREW_STATE ?? settings.state.dir;
  const now = new Date();
  const window = windowOf(values, now, settings.baseline.windowDays);
  const run = await withBaselineLock(stateDir, alive, () => runBaseline({ settings, stateDir, gh: createGh(), now: () => new Date(), window }));
  if (run === 'held') {
    console.error('baseline did not start: another baseline is running');
    process.exitCode = 1;
  } else {
    const written = run.repos.reduce((n, r) => n + r.written, 0);
    const found = run.repos.reduce((n, r) => n + r.found, 0);
    console.log(`baseline ${run.result === 'ok' ? 'ok' : 'partial'}: ${run.since.slice(0, 10)} to ${run.until.slice(0, 10)}, ${found} PRs seen, ${written} new lines written`);
    for (const r of run.repos.filter((x) => x.result === 'could_not_run')) console.error(`baseline could not read ${r.repo} (${r.reason}): nothing written for it`);
    if (run.result !== 'ok') process.exitCode = 1;
  }
} catch (e) {
  console.error(`baseline could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
