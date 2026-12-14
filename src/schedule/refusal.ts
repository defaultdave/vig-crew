/**
 * The words for a refused install or uninstall, built in one place so `schedule` and `setup` read the same.
 * Pure: no launchctl, no environment.
 */

/** Which command was refused. */
export type Refused = 'install' | 'uninstall';

/** What the refusal knows. */
export type Foreign = {
  label: string;
  /** The settings file the loaded job polls with; null when launchd's answer did not show one. */
  loaded: string | null;
  /** The settings file this run resolved. */
  mine: string;
};

/** A path as one shell word, quoted only when it needs it. */
const word = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

/**
 * @param settingsArg the `--settings` path this run was given, or null when it used the default
 * @returns a message that says nothing was changed, whose job is in the way, and the exact commands to go ahead
 */
export function refusalMessage(which: Refused, f: Foreign, settingsArg: string | null): string {
  const who = f.loaded === null ? 'settings that could not be read' : f.loaded;
  const flag = settingsArg === null ? '' : ` --settings ${word(settingsArg)}`;
  if (which === 'install') {
    return `the schedule was not installed: a job named ${f.label} is already loaded and polls with ${who}, not ${f.mine}. To replace it, run: npm run schedule -- install --force${flag}. To install beside it, run: VIG_CREW_LABEL=<a name of your own> npm run schedule -- install${flag}`;
  }
  const go = f.loaded === null ? 'To remove it anyway, rerun with --force' : `To remove it, rerun with --settings ${word(f.loaded)} (or VIG_CREW_SETTINGS=${word(f.loaded)}), or with --force`;
  return `the schedule was not removed: a job named ${f.label} is loaded and polls with ${who}, not ${f.mine}. ${go}`;
}
