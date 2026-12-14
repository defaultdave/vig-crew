// @ts-check
// The settings panel's decisions, as pure functions: which fields there are, what the form holds, what a save
// sends (only what changed), and what to say about fast polling. The server owns every rule about what is valid;
// the page only refuses what is not a number, so one set of rules decides.

import { fmtClock } from './format.mjs';

/**
 * @typedef {{ watch: { pollMinutes: { day: number, night: number }, dayHours: { start: number, end: number }, stalledHours: number, fastPollUntil: string | null }, alerts: { idleMinutes: number } }} Editable
 * @typedef {{ path: string, group: string, label: string, unit: string }} Field
 * @typedef {{ patch: Record<string, unknown> } | { errors: Record<string, string> } | { nothing: true }} PatchResult
 */

/** The editable fields, in the order the form shows them. `group` is the name the server reports an error under. */
export const FIELDS = /** @type {Field[]} */ ([
  { path: 'watch.pollMinutes.day', group: 'watch.pollMinutes', label: 'Poll every (day)', unit: 'minutes' },
  { path: 'watch.pollMinutes.night', group: 'watch.pollMinutes', label: 'Poll every (night)', unit: 'minutes' },
  { path: 'watch.dayHours.start', group: 'watch.dayHours', label: 'Day starts at', unit: 'hour, 0 to 24' },
  { path: 'watch.dayHours.end', group: 'watch.dayHours', label: 'Day ends at', unit: 'hour, 0 to 24' },
  { path: 'watch.stalledHours', group: 'watch.stalledHours', label: 'A PR is stalled after', unit: 'hours' },
  { path: 'alerts.idleMinutes', group: 'alerts.idleMinutes', label: 'Away after', unit: 'minutes idle' },
]);

/** The fast-poll choices, in minutes. */
export const FAST_CHOICES = [15, 30, 60];

/**
 * The value at a dotted path.
 * @param {unknown} obj
 * @param {string} at
 * @returns {unknown}
 */
export function valueAt(obj, at) {
  return at.split('.').reduce((v, k) => (typeof v === 'object' && v !== null ? /** @type {Record<string, unknown>} */ (v)[k] : undefined), obj);
}

/**
 * What each input holds, as text.
 * @param {Editable} editable
 * @returns {Record<string, string>}
 */
export function formModel(editable) {
  return Object.fromEntries(FIELDS.map((f) => [f.path, String(valueAt(editable, f.path))]));
}

/**
 * The body a save sends: only the fields whose text differs from what was loaded, nested as the file is.
 * A field that is not a number is an error on its own group and nothing is sent.
 * @param {Record<string, string>} values what the inputs hold now
 * @param {Editable} editable what was loaded
 * @returns {PatchResult}
 */
export function patchFrom(values, editable) {
  /** @type {Record<string, string>} */
  const errors = {};
  /** @type {Record<string, unknown>} */
  const patch = {};
  for (const f of FIELDS) {
    const text = (values[f.path] ?? '').trim();
    if (text === String(valueAt(editable, f.path))) continue;
    const n = Number(text);
    if (text === '' || !Number.isFinite(n)) {
      errors[f.group] = `${f.label}: a number`;
      continue;
    }
    const parts = f.path.split('.');
    const leaf = /** @type {string} */ (parts.pop());
    let at = patch;
    for (const p of parts) at = /** @type {Record<string, unknown>} */ (at[p] ??= {});
    at[leaf] = n;
  }
  if (Object.keys(errors).length) return { errors };
  return Object.keys(patch).length ? { patch } : { nothing: true };
}

/**
 * The body that starts fast polling for `minutes`, or stops it (null).
 * @param {number | null} minutes
 * @param {number} nowMs
 */
export const fastPatch = (minutes, nowMs) => ({ watch: { fastPollUntil: minutes === null ? null : new Date(nowMs + minutes * 60_000).toISOString() } });

/**
 * "fast polling until 15:30" while the stored time is ahead, else null. The page's clock ends it; no write is needed.
 * @param {string | null | undefined} until
 * @param {number} nowMs
 * @returns {string | null}
 */
export function fastStatus(until, nowMs) {
  const t = typeof until === 'string' ? Date.parse(until) : Number.NaN;
  return Number.isNaN(t) || t <= nowMs ? null : `fast polling until ${fmtClock(t).slice(0, 5)}`;
}
