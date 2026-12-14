// @ts-check
// The desk panel's decisions, as pure functions: what to say for a desk (or for
// no desk) and which links may be followed. Everything a desk holds came from
// GitHub through a file, so the drawing code puts every string in as text and
// only ever sets an href that `safeHref` returned.

/**
 * @typedef {{ kind: string, label: string, repo: string, number: number | null, title: string, url: string | null, at: string | null, waitingSince: string | null, since: string | null, by: string[], botsOnly: boolean }} DeskItem
 * @typedef {{ drawnAt: string, doneSince: string, done: DeskItem[], todo: DeskItem[], decisions: DeskItem[], didNotRun: { what: string, message: string, since: string }[], schedule: { at: string, message: string }[], lastGoodPoll: string | null, lastPoll: { at: string, ok: boolean, reason: string | null } | null }} Desk
 * @typedef {{ available: true, desk: Desk } | { available: false, reason: 'missing' | 'malformed' }} DeskState
 * @typedef {{ text: string, label: string, href: string | null, detail: string }} DeskRow
 * @typedef {{ available: false, message: string } | { available: true, drawnAt: string, quiet: boolean, todo: DeskRow[], doneCount: number, decisions: DeskRow[], notRun: string[], lastGoodPoll: string | null }} DeskView
 */

/**
 * The address to link to, or null. Only https://github.com/ pages are links: no other scheme or host, no credentials, no port.
 * @param {string | null} url
 * @returns {string | null}
 */
export function safeHref(url) {
  if (typeof url !== 'string') return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const plain = u.protocol === 'https:' && u.hostname === 'github.com' && u.port === '' && u.username === '' && u.password === '';
  return plain ? u.href : null;
}

/** @param {DeskItem} i */
const itemText = (i) => `${i.repo}#${i.number ?? '?'} ${i.title}`.trim();

/**
 * @param {DeskItem} i
 * @returns {DeskRow}
 */
function row(i) {
  const by = i.by.length ? ` (${i.by.join(', ')}${i.botsOnly ? ', bots only' : ''})` : '';
  return { text: itemText(i), label: i.label, href: safeHref(i.url), detail: by };
}

/**
 * What the panel shows for the desk the server last sent.
 * @param {DeskState | null} state null before the first message
 * @returns {DeskView}
 */
export function deskView(state) {
  if (state === null) return { available: false, message: 'desk not available (waiting for the server)' };
  if (!state.available) return { available: false, message: state.reason === 'missing' ? 'desk not available (no desk.json yet; run npm run notify)' : 'desk not available (desk.json could not be read)' };
  const d = state.desk;
  const notRun = d.didNotRun.map((n) => `${n.what}: ${n.message}`);
  return {
    available: true,
    drawnAt: d.drawnAt,
    quiet: d.todo.length === 0 && d.decisions.length === 0 && notRun.length === 0,
    todo: d.todo.map(row),
    doneCount: d.done.length,
    decisions: d.decisions.map(row),
    notRun,
    lastGoodPoll: d.lastGoodPoll,
  };
}
