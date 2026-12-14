// @ts-check
// The desk screen's decisions, as pure functions. It is open all day, so it is
// quiet by default and what waits stands out. From the desk the server last
// sent and the run summaries the page holds, `buildScreen` makes one model:
//
//   health   last good poll, could-not-run, missed windows, gone-quiet runs, connection
//   needs    permission prompts and failed turns, then PR to-dos by age, then
//            turn-ended waits older than WAIT_MINUTES
//   moving   one row per run that is not ended, grouped by project, with its units
//   done     merges, approvals, CI recoveries and units with a verdict
//   footer   tokens today (captured sessions only) and the cache-hit drop
//
// Stuck and repeated-rejection badges use the alert strip's thresholds and its
// rules, applied to a run summary: an agent working or blocked while the run
// has had no event for stuckMinutes, and rejections at rejectRepeat (counted
// per unit when the run has units, so three units rejected once each is not
// "repeated"). Everything a model holds came from GitHub or a session, so the
// drawing code puts every string in as text; a link is only a `safeHref`.

import { CACHE_MIN_TOKENS } from './alerts.mjs';
import { deskView, safeHref } from './desk.mjs';
import { fmtClock, fmtCoarse, fmtPct, fmtTokens, QUIET_ICON, STATUS_ICON, statusText } from './format.mjs';
import { statusAt } from './office.mjs';
import { fastStatus } from './settings.mjs';
import { unitTag } from '../shared/state.mjs';

/**
 * @typedef {import('./desk.mjs').DeskState} DeskState
 * @typedef {import('./office.mjs').Limits} Limits
 * @typedef {import('./alerts.mjs').Thresholds} Thresholds
 * @typedef {import('../shared/state.mjs').RunSummary} RunSummary
 * @typedef {import('../shared/state.mjs').RunStatus} RunStatus
 * @typedef {{ live: boolean, text: string }} Connection
 * @typedef {{ level: 'ok' | 'warn' | 'bad', icon: string, label: string, text: string }} HealthItem
 * @typedef {{ kind: 'permission' | 'failed' | 'turn_wait', since: string, detail: string }} RunNeed
 * @typedef {{ id: string, rank: 0 | 1 | 2, level: 'critical' | 'warn', label: string, text: string, detail: string, href: string | null, age: string, runId: string | null, sinceMs: number | null }} NeedRow
 * @typedef {{ kind: 'stuck' | 'rejects', text: string }} Badge
 * @typedef {{ tag: string, state: string, badges: Badge[] }} UnitLine
 * @typedef {{ id: string, runId: string, cmd: string, what: string, state: string, inState: string, activity: string, badges: Badge[], units: UnitLine[], unitsEnded: number, changed: boolean, sig: string }} MovingRow
 * @typedef {{ project: string, rows: MovingRow[] }} MovingGroup
 * @typedef {{ id: string, label: string, text: string, href: string | null, when: string }} DoneRow
 * @typedef {{ tokens: string, cache: string, drop: boolean }} Footer
 * @typedef {{ health: HealthItem[], needs: NeedRow[], needsNote: string, moving: MovingGroup[], movingCount: number, done: DoneRow[], doneMore: number, footer: Footer, seen: Record<string, string> }} Screen
 * @typedef {Map<string, { status: RunStatus, quiet: boolean }>} StatusMap
 */

/** A turn that ended and waits this long is something that waits on the owner. Under it the run is "at prompt". */
export const WAIT_MINUTES = 10;
/** A last good poll older than this is stale (the schedule ticks every minute; a poll runs when due). */
export const POLL_STALE_MINUTES = 60;
/** The most done rows drawn. */
export const DONE_LIMIT = 12;

const PERMISSION = /^permission[ _]prompt/;
const MIN = 60_000;

/**
 * @param {string | null | undefined} iso
 * @returns {number | null}
 */
const ms = (iso) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : t;
};

/**
 * @param {number | null} then
 * @param {number} now
 */
const ageOf = (then, now) => (then === null ? '' : fmtCoarse(now - then));

/**
 * @param {Record<string, string>} agents
 * @param {string} state
 */
const has = (agents, state) => Object.values(agents).includes(state);

/**
 * Whether work is going on in a run or unit with nothing heard from it for `stuckMinutes`.
 * @param {{ agents: Record<string, string>, last_ts: string | null }} r
 * @param {number} now
 * @param {Thresholds} th
 */
export function isStuck(r, now, th) {
  const t = ms(r.last_ts);
  return t !== null && (has(r.agents, 'working') || has(r.agents, 'blocked')) && now - t > th.stuckMinutes * MIN;
}

/**
 * The most rejections one piece of work has had: per unit when there are units, else the run's.
 * @param {RunSummary} run
 */
export const rejectsOf = (run) => (run.units.length ? Math.max(...run.units.map((u) => u.gates.reject)) : run.gates.reject);

/**
 * @param {{ agents: Record<string, string>, last_ts: string | null }} r
 * @param {number} rejects
 * @param {number} now
 * @param {Thresholds} th
 * @returns {Badge[]}
 */
function badgesOf(r, rejects, now, th) {
  /** @type {Badge[]} */
  const out = [];
  if (isStuck(r, now, th)) out.push({ kind: 'stuck', text: `stuck, no event for ${ageOf(ms(r.last_ts), now)}` });
  if (rejects >= th.rejectRepeat) out.push({ kind: 'rejects', text: `rejected ${rejects}×` });
  return out;
}

/**
 * What a run asks of the owner, or null, read from the agents that wait (`run.asks`, with their own
 * since times) and not from the run's last event, which a sibling agent's next event replaces. A permission
 * prompt and a failed turn count at once; a turn that ended counts once it has waited WAIT_MINUTES (until
 * then the run is "at prompt" under Moving). A run that went quiet still asks for a prompt or a failure
 * (nobody answered it), but not for a turn end: a session closed at its prompt looks the same and
 * cannot be answered, so it counts as gone quiet instead.
 * Only a run that really ended asks nothing. Among several asks, a prompt or failure beats a turn end,
 * and the oldest comes first.
 * @param {RunSummary} run
 * @param {number} now
 * @returns {RunNeed | null}
 */
export function runNeed(run, now) {
  if (run.ended) return null;
  /** @type {RunNeed[]} */
  const found = [];
  for (const a of run.asks ?? []) {
    const since = ms(a.since);
    if (a.kind === 'error') found.push({ kind: 'failed', since: a.since, detail: 'a turn failed' });
    else if (PERMISSION.test(a.text)) found.push({ kind: 'permission', since: a.since, detail: a.text });
    else if (!run.quiet && since !== null && now - since >= WAIT_MINUTES * MIN) found.push({ kind: 'turn_wait', since: a.since, detail: 'turn ended, waiting on you' });
  }
  const rank = (/** @type {RunNeed} */ n) => (n.kind === 'turn_wait' ? 1 : 0);
  found.sort((x, y) => rank(x) - rank(y) || (ms(x.since) ?? Infinity) - (ms(y.since) ?? Infinity));
  return found[0] ?? null;
}

const NEED_LABEL = { permission: 'Permission prompt', failed: 'Failed turn', turn_wait: 'Turn ended' };

/** @param {RunSummary} r */
const whereOf = (r) => (r.ctx?.repo ? `${r.ctx.repo}${r.ctx.pr ? `#${r.ctx.pr}` : ''}` : '');
/** @param {RunSummary} r */
const projectOf = (r) => r.ctx?.repo || 'no project';

/**
 * Where a run stands, so a change is a different string.
 * @param {RunSummary} r
 * @param {string} status
 */
export function runSig(r, status) {
  const e = r.last_event;
  return [status, e?.type, e?.ts, r.gates.pass, r.gates.reject, r.errors, r.units.map((u) => `${u.id}:${u.status}:${u.gates.pass}:${u.gates.reject}`).join(',')].join('|');
}

/**
 * @param {DeskState | null} state
 * @param {RunSummary[]} runs
 * @param {number} now
 * @returns {{ rows: NeedRow[], note: string }}
 */
function needsOf(state, runs, now) {
  /** @type {NeedRow[]} */
  const rows = [];
  for (const r of runs) {
    const need = runNeed(r, now);
    if (!need) continue;
    const since = ms(need.since);
    rows.push({
      id: `run:${r.run_id}`,
      rank: need.kind === 'turn_wait' ? 2 : 0,
      level: need.kind === 'turn_wait' ? 'warn' : 'critical',
      label: NEED_LABEL[need.kind],
      text: [r.command, whereOf(r)].filter(Boolean).join(' '),
      detail: need.detail,
      href: null,
      age: ageOf(since, now),
      runId: r.run_id,
      sinceMs: since,
    });
  }
  if (state?.available) {
    for (const i of [...state.desk.todo, ...state.desk.decisions]) {
      const since = ms(i.waitingSince ?? i.since);
      rows.push({
        id: `pr:${i.kind}:${i.repo}#${i.number}`,
        rank: 1,
        level: 'warn',
        label: i.label,
        text: `${i.repo}#${i.number ?? '?'} ${i.title}`.trim(),
        detail: i.by.length ? `${i.by.join(', ')}${i.botsOnly ? ' (bots only)' : ''}` : '',
        href: safeHref(i.url),
        age: ageOf(since, now),
        runId: null,
        sinceMs: since,
      });
    }
  }
  // Oldest first inside each group; an item with no known age after those with one.
  rows.sort((a, b) => a.rank - b.rank || (a.sinceMs ?? Infinity) - (b.sinceMs ?? Infinity) || a.id.localeCompare(b.id));
  const v = deskView(state);
  const note = rows.length > 0 ? '' : v.available ? 'Nothing waiting.' : `Nothing waiting on runs. PR to-dos: ${v.message}.`;
  return { rows, note };
}

/**
 * @param {RunSummary} r
 * @param {RunStatus} status
 * @param {boolean} quiet
 * @param {number} now
 * @param {Thresholds} th
 * @param {Record<string, string> | null} seen
 * @returns {MovingRow}
 */
function movingRow(r, status, quiet, now, th, seen) {
  const e = r.last_event;
  const since = ms(e?.ts ?? r.last_ts);
  // A turn that ended (and has not waited WAIT_MINUTES, or it would be under Needs you) is a run at its prompt.
  const atPrompt = (r.asks ?? []).some((a) => a.kind === 'blocked');
  const sig = runSig(r, status);
  const live = r.units.filter((u) => u.status !== 'ended');
  return {
    id: r.run_id,
    runId: r.run_id,
    cmd: r.command,
    what: [whereOf(r), r.units.length ? `${r.units.length} unit${r.units.length === 1 ? '' : 's'}` : r.title].filter(Boolean).join(' · '),
    state: atPrompt ? '⏸ at prompt' : `${quiet ? QUIET_ICON : STATUS_ICON[status]} ${statusText(status, quiet)}`,
    inState: ageOf(since, now),
    activity: atPrompt || !e ? '' : `${e.agent ?? 'run'}: ${e.text}`,
    badges: badgesOf(r, rejectsOf(r), now, th),
    units: live.map((u) => ({ tag: unitTag(u), state: `${STATUS_ICON[u.status]} ${statusText(u.status, u.quiet)}`, badges: badgesOf(u, u.gates.reject, now, th) })),
    unitsEnded: r.units.length - live.length,
    changed: seen !== null && seen[r.run_id] !== sig,
    sig,
  };
}

/**
 * Done: what the desk counts, then units with a verdict, newest first. A run that went quiet is not counted.
 * @param {DeskState | null} state
 * @param {RunSummary[]} runs
 * @param {StatusMap} at
 * @param {number} sinceMs
 * @returns {{ at: number, row: DoneRow }[]}
 */
function doneOf(state, runs, at, sinceMs) {
  /** @type {{ at: number, row: DoneRow }[]} */
  const out = [];
  if (state?.available) {
    for (const i of state.desk.done) {
      const t = ms(i.at) ?? 0;
      out.push({ at: t, row: { id: `pr:${i.kind}:${i.repo}#${i.number}:${i.at}`, label: i.label, text: `${i.repo}#${i.number ?? '?'} ${i.title}`.trim(), href: safeHref(i.url), when: t ? fmtClock(t) : '' } });
    }
  }
  for (const r of runs) {
    if (at.get(r.run_id)?.quiet) continue;
    for (const u of r.units) {
      const t = ms(u.last_ts);
      const verdicts = u.gates.pass + u.gates.reject + u.gates.unknown;
      if (u.status !== 'ended' || u.quiet || verdicts === 0 || t === null || t < sinceMs) continue;
      out.push({ at: t, row: { id: `unit:${r.run_id}:${u.id}`, label: 'Unit verdict', text: `${unitTag(u)} (${projectOf(r)}): ${u.gates.pass} pass, ${u.gates.reject} reject`, href: null, when: fmtClock(t) } });
    }
  }
  return out.sort((a, b) => b.at - a.at || a.row.id.localeCompare(b.row.id));
}

/**
 * The poll, the schedule, the runs that went quiet and the connection, each as a word and a glyph so no colour is needed.
 * @param {DeskState | null} state
 * @param {number} quietRuns runs that went quiet since the day began
 * @param {Connection} conn
 * @param {number} now
 * @param {string | null} [fastUntil] the settings' fast-poll time; while it is ahead, a last item says so
 * @returns {HealthItem[]}
 */
export function healthItems(state, quietRuns, conn, now, fastUntil = null) {
  const fast = fastStatus(fastUntil, now);
  const all = healthBase(state, quietRuns, conn, now);
  return fast === null ? all : [...all, { level: 'ok', icon: '✓', label: 'Polling', text: fast }];
}

/** @param {DeskState | null} state @param {number} quietRuns @param {Connection} conn @param {number} now @returns {HealthItem[]} */
function healthBase(state, quietRuns, conn, now) {
  /** @type {(level: HealthItem['level'], label: string, text: string) => HealthItem} */
  const item = (level, label, text) => ({ level, label, text, icon: level === 'ok' ? '✓' : level === 'warn' ? '⚠' : '✗' });
  const quiet = item(quietRuns > 0 ? 'warn' : 'ok', 'Runs', `${quietRuns} gone quiet`);
  const connection = item(conn.live ? 'ok' : 'bad', 'Connection', conn.text);
  if (!state?.available) {
    const v = deskView(state);
    const why = v.available ? 'desk not available' : v.message;
    return [item('warn', 'Poll', why), item('warn', 'Did not run', 'unknown'), item('warn', 'Schedule', 'unknown'), quiet, connection];
  }
  const d = state.desk;
  const good = ms(d.lastGoodPoll);
  const stale = good === null || now - good > POLL_STALE_MINUTES * MIN;
  const last = d.lastPoll;
  const goodText = good === null ? 'last good poll: never' : `last good poll ${fmtClock(good)} (${ageOf(good, now)} ago)`;
  const poll = last && !last.ok ? item('bad', 'Poll', `could not run (${last.reason ?? 'unknown'}); ${goodText}`) : item(stale ? 'warn' : 'ok', 'Poll', stale ? `${goodText}, stale` : goodText);
  const missed = d.schedule.filter((s) => s.message.startsWith('missed window')).length;
  return [
    poll,
    item(d.didNotRun.length > 0 ? 'bad' : 'ok', 'Did not run', `${d.didNotRun.length} could not run`),
    item(missed > 0 ? 'warn' : 'ok', 'Schedule', `${missed} missed window${missed === 1 ? '' : 's'}`),
    quiet,
    connection,
  ];
}

/**
 * What a live region says about the health strip. The strip is drawn again every minute (its ages move),
 * so the signature leaves ages out: it changes when an item's level changes or the connection's words
 * change, and only then should the page announce `text`: the connection, plus every item that is not ok.
 * @param {HealthItem[]} items
 * @returns {{ sig: string, text: string }}
 */
export function healthAnnouncement(items) {
  const sig = items.map((h) => `${h.label}:${h.level}${h.label === 'Connection' ? `:${h.text}` : ''}`).join('|');
  const text = items
    .filter((h) => h.level !== 'ok' || h.label === 'Connection')
    .map((h) => `${h.label}: ${h.text}`)
    .join('. ');
  return { sig, text };
}

/**
 * Tokens today from the runs the monitor captured, and whether any run's cache hit fell below the floor.
 * @param {RunSummary[]} runs
 * @param {number} dayStart ms, local midnight
 * @param {Thresholds} th
 * @returns {Footer}
 */
export function footerStats(runs, dayStart, th) {
  const today = runs.filter((r) => (ms(r.started ?? r.last_ts) ?? 0) >= dayStart);
  const tokens = today.reduce((sum, r) => sum + r.tokens_total, 0);
  const judged = today.filter((r) => typeof r.cache_hit === 'number' && r.tokens_total >= CACHE_MIN_TOKENS);
  const hit = (/** @type {RunSummary} */ r) => /** @type {number} */ (r.cache_hit);
  const weight = judged.reduce((sum, r) => sum + r.tokens_total, 0);
  const overall = weight > 0 ? judged.reduce((sum, r) => sum + hit(r) * r.tokens_total, 0) / weight : null;
  // Judge the rates as displayed, as the alert strip does, so the text never reads "60%, floor 60%".
  const worst = judged.filter((r) => Math.round(hit(r) * 100) < Math.round(th.cacheHitFloor * 100)).sort((a, b) => hit(a) - hit(b))[0];
  const where = worst ? [worst.command, whereOf(worst)].filter(Boolean).join(' ') : '';
  return {
    tokens: `tokens today ${fmtTokens(tokens)} (captured sessions only)`,
    cache: `cache hit ${fmtPct(overall)}${worst ? `; drop: ${where} at ${fmtPct(hit(worst))}, floor ${fmtPct(th.cacheHitFloor)}` : ''}`,
    drop: !!worst,
  };
}

/**
 * Local midnight of the day `now` falls in.
 * @param {number} now
 */
export function dayStartOf(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * The whole screen.
 * @param {{ desk: DeskState | null, runs: RunSummary[], now: number, lim: Limits, th: Thresholds, conn: Connection, seen: Record<string, string> | null, fastUntil?: string | null }} input
 *   seen: each run's signature when the owner last looked, or null when they never have (nothing is "changed" then)
 * @returns {Screen}
 */
export function buildScreen({ desk, runs, now, lim, th, conn, seen, fastUntil = null }) {
  const dayStart = dayStartOf(now);
  /** @type {StatusMap} */
  const at = new Map(runs.map((r) => [r.run_id, statusAt(r, now, lim)]));
  const sinceMs = desk?.available ? (ms(desk.desk.doneSince) ?? dayStart) : dayStart;
  const needs = needsOf(desk, runs, now);
  const asking = new Set(needs.rows.flatMap((n) => (n.runId ? [n.runId] : [])));

  /** @type {Map<string, MovingRow[]>} */
  const groups = new Map();
  /** @type {Record<string, string>} */
  const seenNow = {};
  for (const r of runs) {
    const s = at.get(r.run_id);
    if (!s || s.status === 'ended') continue;
    seenNow[r.run_id] = runSig(r, s.status);
    // A run that waits on the owner is listed once, under Needs you.
    if (asking.has(r.run_id)) continue;
    const list = groups.get(projectOf(r)) ?? [];
    list.push(movingRow(r, s.status, s.quiet, now, th, seen));
    groups.set(projectOf(r), list);
  }
  // A screen that stays open keeps its order: projects by name, runs by id (which starts with the command and time).
  const moving = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([project, rows]) => ({ project, rows: rows.sort((a, b) => a.id.localeCompare(b.id)) }));

  const done = doneOf(desk, runs, at, sinceMs);
  // A quiet run that still waits on the owner is listed under Needs you, so it is not also counted as gone quiet.
  const quietRuns = runs.filter((r) => at.get(r.run_id)?.quiet && !asking.has(r.run_id) && (ms(r.last_ts) ?? 0) >= sinceMs).length;
  return {
    health: healthItems(desk, quietRuns, conn, now, fastUntil),
    needs: needs.rows,
    needsNote: needs.note,
    moving,
    movingCount: moving.reduce((n, g) => n + g.rows.length, 0),
    done: done.slice(0, DONE_LIMIT).map((d) => d.row),
    doneMore: Math.max(0, done.length - DONE_LIMIT),
    footer: footerStats(runs, dayStart, th),
    seen: seenNow,
  };
}

/**
 * Reads what was stored as "where each run stood when the owner last looked". Anything else reads as never looked.
 * @param {string | null} text
 * @returns {Record<string, string> | null}
 */
export function parseSeen(text) {
  try {
    const raw = JSON.parse(text ?? 'null');
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string'));
  } catch {
    return null;
  }
}
