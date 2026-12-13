/**
 * `npm run notify`: alert what the poll found since the last run, and redraw `desk.md`.
 * Exit 0 when the desk was drawn and any notification went out, 1 otherwise.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultPath, loadSettings } from '../settings.ts';
import { isAway } from './away.ts';
import { keychain } from './keychain.ts';
import { macNotifier } from './mac.ts';
import { withLock } from '../schedule/lock.ts';
import { runNotify } from './notify.ts';
import { slackSender } from './slack.ts';

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' } } });
  const settings = loadSettings(values.settings ?? defaultPath());
  const stateDir = values.state ?? process.env.VIG_CREW_STATE ?? settings.state.dir;
  const route = settings.alerts.chat;
  const chat = route ? slackSender(() => keychain(route.keychainItem)) : null;
  const r = await withLock(stateDir, 'notify', new Date(), () => runNotify({ settings, stateDir, send: macNotifier(), chat, away: () => isAway(settings.alerts.idleMinutes), now: () => new Date() }));
  const desk = join(stateDir, 'desk.md');
  if (r === 'held') {
    console.error('notify did not start: another run holds the lock');
    process.exitCode = 1;
  } else if (r.failures.length > 0) {
    console.error(`notify: desk drawn at ${desk}, but: ${r.failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`notify ok: ${r.baseline ? 'first run, nothing alerted' : `${r.alerted} alerted, ${r.chatted} to chat`}; desk at ${desk}`);
  }
} catch (e) {
  console.error(`notify could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
