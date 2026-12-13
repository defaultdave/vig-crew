/**
 * The setup questionnaire's flow, with its input and output passed in so tests can drive it.
 *
 * It asks each question, keeping the current answer on Enter and asking again after an answer it
 * cannot use. It writes the settings file only once every answer is in and the owner says so.
 * Installing the schedule is a separate question whose default is no: setup never installs it unasked.
 */
import { finish, getIn, parseYes, QUESTIONS } from './questions.ts';
import type { Draft } from './questions.ts';
import type { Settings } from '../settings.ts';

/** How setup talks to the owner and to the machine. */
export type SetupIO = {
  /** Asks one line; `null` when input has ended. */
  ask: (prompt: string) => Promise<string | null>;
  say: (line: string) => void;
  writeSettings: (text: string) => void;
  /** Installs the schedule; returns a line for the owner, or throws. */
  install: (settings: Settings) => string;
  /** Whether the schedule is installed already. */
  installed: boolean;
  /** The state folder the job would use, when named outside settings (`--state`, `VIG_CREW_STATE`). */
  namedState: string | null;
};

/** How setup ended. */
export type SetupEnd = 'cancelled' | 'written' | 'installed' | 'install_failed';

/** Answers it cannot use before setup gives up, so input that never ends well cannot loop for ever. */
export const MAX_TRIES = 5;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Asks until `use` accepts an answer; `null` when input ends or the tries run out. */
async function askUntil<T>(io: SetupIO, prompt: string, use: (answer: string) => T): Promise<T | null> {
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const answer = await io.ask(prompt);
    if (answer === null) return null;
    try {
      return use(answer);
    } catch (e) {
      io.say(`  Not used: ${message(e)}.`);
    }
  }
  return null;
}

/**
 * Runs setup.
 * @param path the settings file, shown to the owner
 * @returns how it ended; nothing is written unless every answer was taken and the owner agreed
 */
export async function runSetup(io: SetupIO, path: string, start: Draft): Promise<SetupEnd> {
  const stop = (): SetupEnd => (io.say('Stopped: nothing was written.'), 'cancelled');
  io.say(`vig-crew setup. Press Enter to keep the answer in brackets. Settings go to ${path}.`);
  let draft = start;
  for (const q of QUESTIONS) {
    io.say('');
    io.say(`${q.prompt}. ${q.help}`);
    const current = q.current(draft);
    // Enter keeps a value already in the file exactly as it is; a value not there yet is stored from its default.
    const kept = getIn(draft, q.path) !== undefined;
    const next = await askUntil(io, `  [${current}]: `, (a) => (a.trim() === '' ? (kept ? (q.check?.(draft), draft) : q.apply(draft, current)) : q.apply(draft, a)));
    if (next === null) return stop();
    draft = next;
  }

  let settings: Settings;
  try {
    settings = finish(draft);
  } catch (e) {
    io.say(message(e));
    return stop();
  }
  io.say('');
  io.say(`Watching ${settings.watch.repos.join(', ')} as ${settings.who.login}; polls every ${settings.watch.pollMinutes.day} minutes from ${settings.watch.dayHours.start}:00 to ${settings.watch.dayHours.end}:00, every ${settings.watch.pollMinutes.night} otherwise.`);
  const write = await askUntil(io, `Write these settings to ${path}? [Y/n]: `, (a) => parseYes(a, true));
  if (write !== true) return stop();
  io.writeSettings(`${JSON.stringify(draft, null, 2)}\n`);
  io.say(`Settings written to ${path}.`);

  io.say('');
  io.say(
    io.installed
      ? 'The schedule is installed. It reads settings on every tick, so these take effect at the next one; reinstall only to change the seconds between ticks.'
      : 'The schedule is optional. Without it, run npm run poll and npm run notify yourself.',
  );
  io.say(`The job would keep its state in ${io.namedState ?? settings.state.dir}${io.namedState === null ? ', from settings' : ', named outside settings'}.`);
  const install = await askUntil(io, `${io.installed ? 'Reinstall' : 'Install'} the schedule, a launchd job that ticks every ${settings.schedule.tickSeconds} seconds while the Mac is awake? [y/N]: `, (a) => parseYes(a, false));
  if (install !== true) {
    io.say(io.installed ? 'The schedule keeps its tick interval as installed, and reads these settings from its next tick.' : 'Not installed. Run npm run setup again, or npm run schedule -- install, when you want it.');
    return 'written';
  }
  try {
    io.say(io.install(settings));
    return 'installed';
  } catch (e) {
    io.say(`The schedule could not be installed: ${message(e)}`);
    return 'install_failed';
  }
}
