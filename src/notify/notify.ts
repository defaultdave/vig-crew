/**
 * One notify run (RFC 5.5): alert what is new, then redraw the desk.
 *
 * Notify only reads what the poll wrote. It remembers which event ids it has dealt with in
 * `notify.json`, and saves them before anything is sent: a run killed in between loses those
 * alerts rather than repeating them later, and the desk still shows what stands.
 *
 * Two channels. The Mac notification goes every run that has something to alert. Chat, when
 * settings name one, goes only while the owner is away (idle past the threshold, or the screen
 * locked). A send that fails is kept on the desk under "did not run", and its events go again
 * with that channel's next send until one gets through. Chat owes nothing once the owner is back.
 */
import type { Settings } from '../settings.ts';
import { readEvents, readNotifyState, readPollState, readRuns, readSnapshots, writeDesk, writeDeskJson, writeNotifyState } from '../poll/state.ts';
import type { ChannelState, NotifyState } from '../poll/state.ts';
import type { PollEvent } from '../poll/types.ts';
import { notification, owed, planAlerts } from './alerts.ts';
import { buildDesk, renderDeskModel } from './desk.ts';
import type { Note, Notifier } from './mac.ts';
import type { ChatSender } from './slack.ts';

/** What a notify run needs: settings, the state folder, the channels, whether the owner is away, and the clock. */
export type NotifyDeps = {
  settings: Settings;
  stateDir: string;
  send: Notifier;
  /** The chat channel, when settings name one. */
  chat: ChatSender | null;
  /** Whether the owner is away; throws when it cannot tell. Asked only when chat is set up and owed something. */
  away: () => boolean;
  now: () => Date;
};

/** How a notify run ended. */
export type NotifyResult = { alerted: number; chatted: number; baseline: boolean; failures: string[] };

const QUIET: ChannelState = { failure: null, unsent: [] };
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Sends one channel's alerts and says how the channel stands after. */
async function deliver(channel: ChannelState, alert: PollEvent[], send: (note: Note) => void | Promise<void>, at: string): Promise<{ state: ChannelState; sent: number; failure: string | null }> {
  const note = notification(alert);
  if (!note) return { state: channel, sent: 0, failure: null };
  try {
    await send(note);
    return { state: QUIET, sent: alert.length, failure: null };
  } catch (e) {
    // The failure keeps the time it began, so the desk says how long this channel has been down.
    const failure = message(e);
    return { state: { failure: { message: failure, since: channel.failure?.since ?? at }, unsent: alert.map((x) => x.id) }, sent: 0, failure };
  }
}

/**
 * Runs notify once. State is saved before each send and right after it, so a kill at any point
 * repeats nothing that went out.
 * @returns how many events went to each channel, whether this was the baseline run, and what failed
 * @throws when the state folder cannot be read or written
 */
export async function runNotify(deps: NotifyDeps): Promise<NotifyResult> {
  const now = deps.now();
  const at = now.toISOString();
  const events = readEvents(deps.stateDir);
  const before = readNotifyState(deps.stateDir);
  const { handled, fresh } = planAlerts(events, before);
  let state: NotifyState = { handled, mac: before?.mac ?? QUIET, chat: before?.chat ?? QUIET, awayCheck: before?.awayCheck ?? null };
  const save = (): void => writeNotifyState(deps.stateDir, state);
  save();
  const failures: string[] = [];

  const mac = await deliver(state.mac, owed(events, state.mac.unsent, fresh), deps.send, at);
  state = { ...state, mac: mac.state };
  save();
  if (mac.failure) failures.push(mac.failure);

  let chatted = 0;
  const forChat = owed(events, state.chat.unsent, fresh);
  if (!deps.chat) {
    // No chat in settings: it owes nothing and has no failure to show.
    state = { ...state, chat: QUIET, awayCheck: null };
  } else if (forChat.length > 0) {
    let away: boolean;
    try {
      away = deps.away();
      state = { ...state, awayCheck: null };
    } catch (e) {
      // Better a message the owner did not need than one they missed. The desk says why.
      away = true;
      state = { ...state, awayCheck: { message: message(e), since: state.awayCheck?.since ?? at } };
      failures.push(`chat: could not tell whether the owner is away: ${message(e)}`);
    }
    if (away) {
      const chat = await deliver(state.chat, forChat, deps.chat, at);
      state = { ...state, chat: chat.state };
      chatted = chat.sent;
      if (chat.failure) failures.push(chat.failure);
    } else {
      // The owner is at the machine: the Mac notification covers it, and chat owes nothing.
      state = { ...state, chat: QUIET };
    }
  }
  save();

  const snapshots = deps.settings.watch.repos.flatMap((repo) => readSnapshots(deps.stateDir, repo));
  const desk = buildDesk({ now, settings: deps.settings, snapshots, events, runs: readRuns(deps.stateDir), poll: readPollState(deps.stateDir), notify: state });
  writeDesk(deps.stateDir, renderDeskModel(desk));
  writeDeskJson(deps.stateDir, `${JSON.stringify(desk, null, 2)}\n`);
  return { alerted: mac.sent, chatted, baseline: before === null, failures };
}
