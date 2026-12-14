// The one thing the monitor writes besides the verdict watcher's gate events: a short allowlist of the
// settings file's values (poll times, day hours, stalled hours, idle minutes, a timed fast poll).
//
// The rules, in one place:
// - Validation is `parseSettings` from src/settings.ts, run on the file as it would be after the change. Nothing is
//   checked twice by hand except what that function cannot know (a fast-poll time must be ahead and at most a day away).
// - A body names only allowlisted keys; any other key is refused whole, not skipped.
// - The change is merged into the JSON the file holds, so every other key keeps its value and its place.
// - The file is replaced atomically (temp file in the same folder, fsync, rename) and the old one stays as `.bak`.
// - The file must be a regular file, not a symlink, and its real path must be under the root (the home folder by
//   default). One rule, no exceptions: a link would let a write land somewhere the owner never named.
// - A write names the version (a hash of the file's text) the page was drawn from; if the file changed since, 409.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { labelFrom } from '../../../../src/schedule/launchd.ts';
import { SettingsError, isIsoTime, parseSettings, type Settings } from '../../../../src/settings.ts';

/** Every key a write may name, as a dotted path. Nothing else is ever written. */
export const EDITABLE = [
  'watch.pollMinutes.day',
  'watch.pollMinutes.night',
  'watch.dayHours.start',
  'watch.dayHours.end',
  'watch.stalledHours',
  'watch.fastPollUntil',
  'alerts.idleMinutes',
] as const;
export type EditableKey = (typeof EDITABLE)[number];

/** The longest fast poll a write may ask for. */
export const FAST_POLL_MAX_MINUTES = 24 * 60;

/** The error key for a problem that is not about a field being changed (the file itself, or a section nobody can edit here). */
export const FILE_ERROR = '_file';

/** The groups an error is shown under: a message about `watch.dayHours` belongs to both of its inputs. */
const GROUPS = ['watch.pollMinutes', 'watch.dayHours', 'watch.stalledHours', 'watch.fastPollUntil', 'alerts.idleMinutes'] as const;

/** What the page may edit, as the file holds it now (defaults filled in). */
export interface EditableValues {
  watch: { pollMinutes: { day: number; night: number }; dayHours: { start: number; end: number }; stalledHours: number; fastPollUntil: string | null };
  alerts: { idleMinutes: number };
}

/** What the page shows and cannot change. Names only: no secret is read or shown. */
export interface ShownValues {
  who: { login: string; teams: string[] };
  watch: { repos: string[] };
  schedule: { tickSeconds: number; label: string | null };
  state: { dir: string };
  alerts: { chat: { adapter: string; keychainItem: string } | null };
  features: { agent: boolean; box: boolean; testbed: boolean };
}

/** What `GET /api/settings` sends. */
export type SettingsView =
  | { ok: true; path: string; version: string; editable: EditableValues; shown: ShownValues; fastPollMaxMinutes: number }
  | { ok: false; path: string; reason: string; errors: string[] };

/** The file, read once: its text, what it parses to as JSON, and its version. */
export type Located = { ok: true; file: string; text: string; raw: Record<string, unknown>; version: string; mode: number } | { ok: false; reason: string };

/** The home folder as the passwd entry gives it (not `$HOME`): the default root a settings file must be under. */
export const homeRoot = (): string => os.userInfo().homedir;

/** A hash of the file's text: it changes when and only when the text does. */
export const versionOf = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

/**
 * Finds and reads the settings file, refusing a symlink or a path that resolves outside `root`.
 * @param file the settings file
 * @param root the folder it must be inside
 */
export function locate(file: string, root: string): Located {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return { ok: false, reason: `no settings file at ${file}` };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: `${file} is a symlink; the monitor will not read or write through one` };
  if (!st.isFile()) return { ok: false, reason: `${file} is not a regular file` };
  let real: string;
  let realRoot: string;
  try {
    real = fs.realpathSync(file);
    realRoot = fs.realpathSync(root);
  } catch {
    return { ok: false, reason: `cannot resolve ${file}` };
  }
  if (!real.startsWith(`${realRoot}${path.sep}`)) return { ok: false, reason: `${file} is outside ${realRoot}; the monitor only edits a settings file under it` };
  let text: string;
  try {
    text = fs.readFileSync(real, 'utf8');
  } catch {
    return { ok: false, reason: `cannot read ${file}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: `${file} is not valid JSON` };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: `${file} is not a JSON object` };
  return { ok: true, file: real, text, raw: raw as Record<string, unknown>, version: versionOf(text), mode: st.mode & 0o777 };
}

const editableOf = (s: Settings): EditableValues => ({
  watch: { pollMinutes: { ...s.watch.pollMinutes }, dayHours: { ...s.watch.dayHours }, stalledHours: s.watch.stalledHours, fastPollUntil: s.watch.fastPollUntil ?? null },
  alerts: { idleMinutes: s.alerts.idleMinutes },
});

/** The schedule's label when `VIG_CREW_LABEL` or the default gives a usable one; the job itself is not asked. */
function scheduleLabel(env: NodeJS.ProcessEnv): string | null {
  try {
    return labelFrom(env.VIG_CREW_LABEL);
  } catch {
    return null;
  }
}

const shownOf = (s: Settings, env: NodeJS.ProcessEnv): ShownValues => ({
  who: { login: s.who.login, teams: s.who.teams },
  watch: { repos: s.watch.repos },
  schedule: { tickSeconds: s.schedule.tickSeconds, label: scheduleLabel(env) },
  state: { dir: s.state.dir },
  alerts: { chat: s.alerts.chat ? { adapter: s.alerts.chat.adapter, keychainItem: s.alerts.chat.keychainItem } : null },
  features: { agent: s.agent !== null, box: s.box !== null, testbed: s.testbed !== null },
});

/** The view of a located file: its values, or why there are none. */
export function viewOf(found: Located, file: string, env: NodeJS.ProcessEnv = process.env): SettingsView {
  if (!found.ok) return { ok: false, path: file, reason: found.reason, errors: [] };
  try {
    const s = parseSettings(found.raw);
    return { ok: true, path: found.file, version: found.version, editable: editableOf(s), shown: shownOf(s, env), fastPollMaxMinutes: FAST_POLL_MAX_MINUTES };
  } catch (e) {
    return { ok: false, path: found.file, reason: 'the settings file does not pass its own checks, so nothing can be changed here until it does', errors: e instanceof SettingsError ? e.errors : [(e as Error).message] };
  }
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The body's leaves as dotted paths. A key outside the allowlist, or an object where a value belongs, is an error.
 * @returns the leaves, or an error naming the first bad key
 */
export function leavesOf(body: unknown): { leaves: Map<EditableKey, unknown> } | { error: string } {
  if (!isPlain(body)) return { error: 'the body must be a JSON object' };
  const leaves = new Map<EditableKey, unknown>();
  const walk = (node: Record<string, unknown>, prefix: string): string | null => {
    for (const [key, value] of Object.entries(node)) {
      const at = prefix ? `${prefix}.${key}` : key;
      if ((EDITABLE as readonly string[]).includes(at)) leaves.set(at as EditableKey, value);
      else if (isPlain(value) && (EDITABLE as readonly string[]).some((k) => k.startsWith(`${at}.`))) {
        const bad = walk(value, at);
        if (bad) return bad;
      } else return at;
    }
    return null;
  };
  const bad = walk(body, '');
  if (bad) return { error: `unknown key: ${bad}` };
  if (leaves.size === 0) return { error: 'nothing to change' };
  return { leaves };
}

/**
 * The file's JSON with the leaves set, every other key as it was. A sibling the file leaves to its default (the other
 * half of `pollMinutes`, say) is written out from the effective values, so a half-set group cannot appear.
 * `watch.fastPollUntil: null` removes the key.
 */
export function merge(raw: Record<string, unknown>, leaves: Map<EditableKey, unknown>, effective: EditableValues): Record<string, unknown> {
  const out = structuredClone(raw);
  const own = (o: Record<string, unknown>, k: string): Record<string, unknown> => {
    const v = o[k];
    if (isPlain(v)) return v;
    const made: Record<string, unknown> = {};
    o[k] = made;
    return made;
  };
  const effectiveAt = (key: string): unknown => key.split('.').reduce<unknown>((v, k) => (isPlain(v) ? v[k] : undefined), effective);
  for (const [key, value] of leaves) {
    const parts = key.split('.');
    const leaf = parts.pop() as string;
    let parent = out;
    for (const p of parts) parent = own(parent, p);
    if (value === null && key === 'watch.fastPollUntil') delete parent[leaf];
    else parent[leaf] = value;
    // The group's other values, when the file held none of the group.
    const group = parts.join('.');
    if (group === 'watch.pollMinutes' || group === 'watch.dayHours') {
      for (const sibling of group === 'watch.pollMinutes' ? ['day', 'night'] : ['start', 'end']) if (!(sibling in parent)) parent[sibling] = effectiveAt(`${group}.${sibling}`);
    }
  }
  return out;
}

/**
 * Errors by field for the file as it would be after the change. Keys are the editable groups (`watch.dayHours`) or `_file`.
 * An empty object means the change may be written.
 * @param merged the file's JSON after the change
 * @param leaves what the body set
 * @param now the clock, for the fast-poll bounds
 */
export function validate(merged: Record<string, unknown>, leaves: Map<EditableKey, unknown>, now: Date): Record<string, string> {
  const errors: Record<string, string> = {};
  const until = leaves.get('watch.fastPollUntil');
  if (until !== undefined && until !== null) {
    const t = isIsoTime(until) ? Date.parse(until) : Number.NaN;
    if (Number.isNaN(t)) errors['watch.fastPollUntil'] = 'an ISO time with a zone, or null to stop';
    else if (t <= now.getTime()) errors['watch.fastPollUntil'] = 'must be in the future';
    else if (t > now.getTime() + FAST_POLL_MAX_MINUTES * 60_000) errors['watch.fastPollUntil'] = `at most ${FAST_POLL_MAX_MINUTES / 60} hours ahead`;
  }
  let lines: string[] = [];
  try {
    parseSettings(merged);
  } catch (e) {
    lines = e instanceof SettingsError ? e.errors : [(e as Error).message];
  }
  const touched = (group: string): boolean => [...leaves.keys()].some((k) => k.startsWith(group));
  for (const line of lines) {
    const group = GROUPS.find((g) => line.startsWith(`${g}:`));
    const tick = merged.schedule && isPlain(merged.schedule) ? merged.schedule.tickSeconds : undefined;
    if (group) errors[group] ??= line.slice(group.length + 1).trim();
    // The schedule's tick cannot be edited here, so a poll time shorter than it is the poll time's fault.
    else if (line.startsWith('schedule.tickSeconds: no longer') && touched('watch.pollMinutes')) errors['watch.pollMinutes'] ??= `at least ${(Number(tick ?? 60) / 60).toFixed(2).replace(/\.?0+$/, '')} minutes: the schedule ticks every ${tick ?? 60} seconds`;
    else errors[FILE_ERROR] = errors[FILE_ERROR] ? `${errors[FILE_ERROR]}; ${line}` : line;
  }
  return errors;
}

/** Two-space or tab indentation as the file used it, so a write does not reformat the file. */
function indentOf(text: string): string | number {
  const m = /\n([ \t]+)"/.exec(text);
  return m?.[1] ? (m[1].startsWith('\t') ? '\t' : m[1].length) : 2;
}

/** The text of the merged JSON, in the file's own indentation and with its trailing newline kept. */
export const render = (merged: Record<string, unknown>, original: string): string => `${JSON.stringify(merged, null, indentOf(original))}${original.endsWith('\n') ? '\n' : ''}`;

/** Writes `text` to `file` so a reader sees the old file or the new one: temp file beside it, fsync, rename. */
function writeAtomic(file: string, text: string, mode: number): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  try {
    const dir = fs.openSync(path.dirname(file), 'r');
    fs.fsyncSync(dir);
    fs.closeSync(dir);
  } catch {
    // The rename is done; syncing the folder only makes it survive a crash sooner.
  }
}

/** What a write came to. */
export type SaveResult =
  | { status: 200; view: SettingsView }
  | { status: 400; errors: Record<string, string> }
  | { status: 403 | 404; error: string }
  | { status: 409; error: string; version: string };

/**
 * Applies a body of editable keys to the settings file.
 * @param file the settings file
 * @param root the folder the file must be inside
 * @param version the version the page was drawn from
 * @param body the parsed JSON body
 * @param now the clock
 */
export function save(file: string, root: string, version: string, body: unknown, now: Date, env: NodeJS.ProcessEnv = process.env): SaveResult {
  const found = locate(file, root);
  if (!found.ok) return { status: found.reason.startsWith('no settings file') ? 404 : 403, error: found.reason };
  if (found.version !== version) return { status: 409, error: 'the settings file changed since this page loaded it; reload to see the new values', version: found.version };
  const parsed = leavesOf(body);
  if ('error' in parsed) return { status: 400, errors: { [FILE_ERROR]: parsed.error } };
  let effective: EditableValues;
  try {
    effective = editableOf(parseSettings(found.raw));
  } catch (e) {
    return { status: 400, errors: { [FILE_ERROR]: e instanceof SettingsError ? e.errors.join('; ') : (e as Error).message } };
  }
  const merged = merge(found.raw, parsed.leaves, effective);
  const errors = validate(merged, parsed.leaves, now);
  if (Object.keys(errors).length > 0) return { status: 400, errors };
  const text = render(merged, found.text);
  // The previous file, byte for byte, goes aside first; the new one replaces it in one rename.
  writeAtomic(`${found.file}.bak`, found.text, found.mode);
  writeAtomic(found.file, text, found.mode);
  return { status: 200, view: viewOf(locate(file, root), file, env) };
}
