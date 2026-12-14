/**
 * `npm run notify`: alert what the poll found since the last run, and redraw `desk.md`.
 * Exit 0 when the desk was drawn and any notification went out, 1 otherwise.
 * `--test-chat` instead sends one fixed message to chat and does nothing else.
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
import { testChat } from './testchat.ts';

try {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, state: { type: 'string' }, 'test-chat': { type: 'boolean' } } });
  const settings = loadSettings(values.settings ?? defaultPath());
  if (values['test-chat']) {
    // One fixed message: no poll, no desk, no state, no lock, and no away check.
    const route = settings.alerts.chat;
    const t = await testChat(route ? slackSender(() => keychain(route.keychainItem)) : null);
    (t.ok ? console.log : console.error)(t.text);
    process.exit(t.ok ? 0 : 1);
  }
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
