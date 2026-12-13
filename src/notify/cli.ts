/**
 * `npm run notify`: alert what the poll found since the last run, and redraw `desk.md`.
 * Exit 0 when the desk was drawn and any notification went out, 1 otherwise.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultPath, loadSettings } from '../settings.ts';
import { macNotifier } from './mac.ts';
import { runNotify } from './notify.ts';

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' } } });
  const settings = loadSettings(values.settings ?? defaultPath());
  const stateDir = values.state ?? process.env.VIG_CREW_STATE ?? settings.state.dir;
  const r = runNotify({ settings, stateDir, send: macNotifier(), now: () => new Date() });
  const desk = join(stateDir, 'desk.md');
  if (r.failure) {
    console.error(`notify: desk drawn at ${desk}, but the notification failed: ${r.failure}`);
    process.exitCode = 1;
  } else {
    console.log(`notify ok: ${r.baseline ? 'first run, nothing alerted' : `${r.alerted} alerted`}; desk at ${desk}`);
  }
} catch (e) {
  console.error(`notify could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
