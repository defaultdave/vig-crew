// @ts-check
// Number and time formatting for the dashboard. Pure.

/**
 * `94k`, `1.2M`, `850`.
 * @param {number | null | undefined} n
 */
export function fmtTokens(n) {
  if (n === null || n === undefined) return '–';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/**
 * `87%`, or `–` when unknown.
 * @param {number | null | undefined} x a share from 0 to 1
 */
export function fmtPct(x) {
  return x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`;
}

/**
 * `45s`, `4m12s`, `1h05m`.
 * @param {number} ms
 */
export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/**
 * Local wall-clock time, `16:24:35`.
 * @param {string | number} t an ISO string or ms since epoch
 */
export function fmtClock(t) {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
}

/**
 * A coarse age: `<1m`, `12m`, `4h`, `3d`.
 * @param {number} ms
 */
export function fmtCoarse(ms) {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** @type {Record<'running' | 'waiting' | 'idle' | 'ended', string>} */
export const STATUS_ICON = { running: '▶', waiting: '⏸', idle: '·', ended: '✓' };

/** The icon for a run that ended by going quiet. */
export const QUIET_ICON = '◌';

/**
 * The word for a run status; a quiet end says so.
 * @param {string} status
 * @param {boolean} quiet
 * @param {number} [quietMs]  how long it has been quiet
 */
export function statusText(status, quiet, quietMs) {
  if (!quiet) return status;
  return quietMs === undefined ? 'ended (quiet)' : `ended (quiet ${fmtCoarse(quietMs)})`;
}

/**
 * The second line of a node or unit pill.
 * @param {import('../shared/state.mjs').AgentInfo | undefined} a
 * @param {number} now
 */
export function nodeSubline(a, now) {
  if (!a) return '· idle';
  const since = a.since ? fmtDuration(now - Date.parse(a.since)) : '';
  const total = a.tokens.input + a.tokens.output + a.tokens.cache_read + a.tokens.cache_write;
  switch (a.state) {
    case 'working':
      return `▶ ${since}${a.active > 1 ? ` ×${a.active}` : ''}`;
    case 'blocked':
      return `⏸ waiting ${since}`;
    case 'rejected':
      return `✗ rejected${a.rejects > 1 ? ` ×${a.rejects}` : ''}`;
    case 'error':
      return '! error';
    case 'done':
      return `✓ ${a.outcome === 'pass' ? 'pass' : a.outcome === 'unknown' ? 'done ?' : 'done'}${total ? ` ${fmtTokens(total)}` : ''}`;
    default:
      return '· idle';
  }
}
