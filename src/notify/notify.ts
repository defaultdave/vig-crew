/**
 * One notify run (RFC 5.5): alert what is new, then redraw the desk.
 *
 * Notify only reads what the poll wrote. It remembers which event ids it has dealt with in
 * `notify.json`, and saves them before the notification is sent: a run killed in between loses
 * that one notification rather than repeating it later, and its events are still on the desk.
 * A notification that fails is kept on the desk under "did not run", and its events are sent
 * again with the next run's, until one gets through.
 */
import type { Settings } from '../settings.ts';
import { readEvents, readNotifyState, readPollState, readRuns, readSnapshots, writeDesk, writeNotifyState } from '../poll/state.ts';
import type { NotifyState } from '../poll/state.ts';
import { notification, planAlerts } from './alerts.ts';
import { renderDesk } from './desk.ts';
import type { Notifier } from './mac.ts';

/** What a notify run needs: settings, the state folder, a way to notify, and the clock. */
export type NotifyDeps = { settings: Settings; stateDir: string; send: Notifier; now: () => Date };

/** How a notify run ended. */
export type NotifyResult = { alerted: number; baseline: boolean; failure: string | null };

/**
 * Runs notify once.
 * @returns how many events were alerted, whether this was the baseline run, and a failed notification's message
 * @throws when the state folder cannot be read or written
 */
export function runNotify(deps: NotifyDeps): NotifyResult {
  const now = deps.now();
  const events = readEvents(deps.stateDir);
  const before = readNotifyState(deps.stateDir);
  const { handled, alert } = planAlerts(events, before);
  let state: NotifyState = { handled, failure: before?.failure ?? null, unsent: before?.unsent ?? [] };
  writeNotifyState(deps.stateDir, state);

  const note = notification(alert);
  let failed: string | null = null;
  if (note) {
    try {
      deps.send(note);
      state = { ...state, failure: null, unsent: [] };
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
      // The failure keeps the time it began, so the desk says how long notifications have been down.
      state = { ...state, failure: { message: failed, since: state.failure?.since ?? now.toISOString() }, unsent: alert.map((e) => e.id) };
    }
    writeNotifyState(deps.stateDir, state);
  }

  const snapshots = deps.settings.watch.repos.flatMap((repo) => readSnapshots(deps.stateDir, repo));
  writeDesk(deps.stateDir, renderDesk({ now, settings: deps.settings, snapshots, events, runs: readRuns(deps.stateDir), poll: readPollState(deps.stateDir), notify: state }));
  return { alerted: note && !failed ? alert.length : 0, baseline: before === null, failure: failed };
}
