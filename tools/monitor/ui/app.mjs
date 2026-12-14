// @ts-check
// The dashboard: wires the server's API and WebSocket to the graph, timeline,
// alert strip, event table and detail panel. Decisions (state, layout, lanes,
// alerts, formatting) live in the pure modules it imports; this file only
// fetches, keeps the current selection, and draws. All text from events goes
// in with textContent, never as HTML.
//
// Live mode follows the newest event. Replay mode (slider, Play, "Replay to
// here") shows the run as it was after event N: the same fold over a prefix.

import { MAIN, applyEvent, emptyRun, foldUnits, runStatus, settleQuiet, settleUnits, unitKey, unitTag } from '../shared/state.mjs';
import { COLUMNS, GEOM, edgePath, layoutNodes } from './layout.mjs';
import { niceTicks, timelineRows } from './timeline.mjs';
import { computeRunAlerts } from './alerts.mjs';
import { QUIET_ICON, STATUS_ICON, fmtClock, fmtDuration, fmtPct, fmtTokens, nodeSubline, statusText } from './format.mjs';
import { cardModel, followTarget, groupRuns, initialRun, limits, statusAt } from './office.mjs';
import { unitRows } from './units.mjs';
import { buildScreen, healthAnnouncement, parseSeen } from './screen.mjs';
import { FAST_CHOICES, FIELDS, fastPatch, fastStatus, formModel, patchFrom } from './settings.mjs';
import { agentNames, edgeEnds, eventText, needsName } from './names.mjs';

/**
 * @typedef {import('../shared/state.mjs').MonitorEvent} MonitorEvent
 * @typedef {import('../shared/state.mjs').RunState} RunState
 * @typedef {import('../shared/state.mjs').RunSummary} RunSummary
 * @typedef {import('./alerts.mjs').Thresholds} Thresholds
 * @typedef {import('./layout.mjs').NodeBox} NodeBox
 * @typedef {{ kind: 'event', id: string } | { kind: 'agent', name: string, unit?: string }} Selection
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const THRESHOLD_KEY = 'vig-crew-monitor.thresholds';
/** The page behind the drawer: skip link, header, desk and footer. */
const PAGE_REGIONS = 'body > .skip, body > header, body > main, body > footer';
const SEEN_KEY = 'vig-crew-monitor.lastLook';
const TL = { width: 1200, labelW: 168, right: 16, top: 28, laneH: 32, headH: 22 };
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');

const app = {
  /** @type {{ alerts: Thresholds, idleMinutes: number, endAfterMinutes: number, maxRuns: number } | null} */
  config: null,
  /** @type {Thresholds} */
  thresholds: { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 },
  /** @type {Map<string, RunSummary>} */
  runs: new Map(),
  /** @type {string | null} */
  runId: null,
  /** @type {MonitorEvent[]} */
  events: [],
  ids: new Set(),
  /** @type {MonitorEvent[] | null} events that arrived while the run was loading */
  pending: null,
  /** @type {number | null} null = live; else the index of the last event shown */
  cursor: null,
  fold: { n: 0, state: emptyRun('') },
  /** @type {Selection | null} */
  selection: null,
  /** @type {ReturnType<typeof setInterval> | null} */
  playTimer: null,
  retryMs: 1000,
  /** @type {import('./desk.mjs').DeskState | null} */
  desk: null,
  /** @type {import('./screen.mjs').Connection} */
  conn: { live: false, text: 'connecting…' },
  /** @type {Record<string, string> | null} where each run stood when the owner last looked; null: never */
  seen: null,
  /** @type {any} what GET /api/settings last gave when the panel was opened or saved: { ok, path, version, editable, shown, ... } */
  settings: null,
  /** @type {string | null} the stored fast-poll time, kept fresh in the background for the health strip */
  fastUntil: null,
  screenSig: '',
  /** @type {string | null} what the health live region last announced a change of; null before the first draw */
  healthSig: null,
  /** @type {import('./screen.mjs').Screen | null} */
  screen: null,
  graphKey: '',
  /** @type {Map<string, { g: SVGGElement, rect: SVGRectElement, sub: SVGTextElement, title: SVGTitleElement, spoke: SVGPathElement | null, box: NodeBox }>} */
  nodeEls: new Map(),
  tableKey: '',
  loadSeq: 0,
  /** @type {{ id: string, units: Record<string, RunState> } | null} */
  unitsMemo: null,
  /** @type {{ id: string, map: Map<string, string> } | null} */
  namesMemo: null,
  /** @type {{ td: HTMLElement, ev: MonitorEvent }[]} table cells whose text may change as names are learned */
  nameCells: [],
  unitIds: '',
  /** @type {Map<string, { chip: HTMLElement, meta: HTMLElement, pills: Map<string, HTMLButtonElement> }>} */
  unitEls: new Map(),
  officeId: '',
  /** What the last render drew from: moment shown, clock for durations, raw and settled states. */
  view: {
    now: 0,
    at: 0,
    raw: emptyRun(''),
    shown: emptyRun(''),
    /** @type {Record<string, RunState>} */
    units: {},
    /** @type {Map<string, string>} */
    names: new Map(),
    /** @type {Record<string, string | null>} links over the whole run */
    links: {},
  },
};

/** @param {string} id */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @template {keyof SVGElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {string} [text]
 * @returns {SVGElementTagNameMap[K]}
 */
function svg(tag, attrs = {}, text) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, string>} [attrs]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function html(tag, attrs = {}, text) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

// ------------------------------------------------------------------ state

/** How many events the current view shows. */
const shownCount = () => (app.cursor === null ? app.events.length : app.cursor + 1);

/**
 * The moment the view shows, in ms: now when live, else the cursor event's
 * time. Quiet is judged against it, so a replayed prefix is never quiet.
 */
function clock() {
  return app.cursor === null ? Date.now() : Date.parse(app.events[app.cursor]?.ts ?? '') || Date.now();
}

/** The run folded over the events shown. Reuses the last fold when moving forward. */
function stateShown() {
  const n = shownCount();
  if (app.fold.n > n || app.fold.state.run_id !== (app.runId ?? '')) app.fold = { n: 0, state: emptyRun(app.runId ?? '') };
  let { state } = app.fold;
  for (let i = app.fold.n; i < n; i++) state = applyEvent(state, app.events[i]);
  app.fold = { n, state };
  return state;
}

/** The whole run, regardless of the replay cursor. */
function stateFull() {
  if (app.cursor === null) return stateShown();
  return app.events.reduce(applyEvent, emptyRun(app.runId ?? ''));
}

/**
 * One raw state per unit (plus MAIN) over the events shown, kept until the
 * run or the number of events shown changes.
 * @param {RunState} raw
 * @returns {Record<string, RunState>}
 */
function unitsShown(raw) {
  if (!Object.keys(raw.units).length) return { [MAIN]: raw };
  const id = `${app.loadSeq}|${shownCount()}`;
  if (app.unitsMemo?.id !== id) app.unitsMemo = { id, units: foldUnits(raw, app.events.slice(0, shownCount())) };
  return app.unitsMemo.units;
}

/**
 * agent_id -> name over every loaded event (a name is a fact, whatever the
 * replay cursor says). Rewrites table cells that were waiting for a name.
 * @param {Record<string, string | null>} links
 */
function namesShown(links) {
  const id = `${app.loadSeq}|${app.events.length}`;
  if (app.namesMemo?.id !== id) {
    const map = agentNames(app.events);
    app.namesMemo = { id, map };
    for (const c of app.nameCells) {
      const text = eventText(map, links, c.ev);
      if (c.td.textContent !== text) c.td.textContent = text;
    }
  }
  return app.namesMemo.map;
}

function loadThresholds() {
  const base = app.config?.alerts ?? app.thresholds;
  try {
    const saved = JSON.parse(localStorage.getItem(THRESHOLD_KEY) ?? 'null');
    app.thresholds = saved ? { ...base, ...saved } : { ...base };
  } catch {
    app.thresholds = { ...base };
  }
  const form = /** @type {HTMLFormElement} */ ($('threshold-form'));
  /** @type {HTMLInputElement} */ (form.elements.namedItem('stuckMinutes')).value = String(app.thresholds.stuckMinutes);
  /** @type {HTMLInputElement} */ (form.elements.namedItem('rejectRepeat')).value = String(app.thresholds.rejectRepeat);
  /** @type {HTMLInputElement} */ (form.elements.namedItem('cacheHitFloor')).value = String(Math.round(app.thresholds.cacheHitFloor * 100));
}

// ------------------------------------------------------------------ data

/** @param {string} runId */
async function loadRun(runId) {
  app.runId = runId;
  app.loadSeq++;
  app.unitsMemo = null;
  app.namesMemo = null;
  app.nameCells = [];
  app.unitIds = '';
  app.unitEls = new Map();
  app.officeId = '';
  app.pending = [];
  app.cursor = null;
  stopPlay();
  app.selection = null;
  app.graphKey = '';
  app.tableKey = '';
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
  if (app.runId !== runId) return;
  if (!res.ok) {
    app.events = [];
    app.ids = new Set();
    app.pending = null;
    render();
    renderDetail();
    return;
  }
  const body = await res.json();
  if (app.runId !== runId) return;
  /** @type {MonitorEvent[]} */
  const events = body.events;
  const ids = new Set(events.map((e) => e.event_id));
  for (const ev of app.pending ?? []) {
    if (!ids.has(ev.event_id)) {
      events.push(ev);
      ids.add(ev.event_id);
    }
  }
  app.events = events;
  app.ids = ids;
  app.pending = null;
  app.fold = { n: 0, state: emptyRun(runId) };
  render();
  renderDetail();
}

/** @param {MonitorEvent} ev */
function onLiveEvent(ev) {
  if (ev.run_id !== app.runId) {
    const follow = /** @type {HTMLInputElement} */ ($('follow')).checked;
    const next = follow && app.cursor === null ? followTarget(app.runs, app.runId, ev, Date.now(), limits(app.config)) : null;
    if (next) void loadRun(next);
    return;
  }
  if (app.pending) {
    app.pending.push(ev);
    return;
  }
  if (app.ids.has(ev.event_id)) return;
  app.events.push(ev);
  app.ids.add(ev.event_id);
  if (app.cursor === null && ev.type === 'handoff') pulse(ev);
}

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => {
    app.retryMs = 1000;
    app.conn = { live: true, text: 'live' };
    renderScreen();
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.type === 'hello') {
      app.config = msg.config;
      loadThresholds();
      app.runs = new Map(msg.runs.map((/** @type {RunSummary} */ r) => [r.run_id, r]));
      const follow = /** @type {HTMLInputElement} */ ($('follow')).checked;
      const id = initialRun(msg.runs, Date.now(), limits(app.config), app.runId && app.runs.has(app.runId) ? app.runId : null, follow);
      // A reconnect may have missed events: reload the run in full.
      if (id) void loadRun(id);
      else render();
    } else if (msg.type === 'event') {
      if (msg.run) app.runs.set(msg.run.run_id, msg.run);
      onLiveEvent(msg.event);
      render();
    } else if (msg.type === 'run_reset') {
      if (msg.run_id === app.runId) void loadRun(msg.run_id);
    } else if (msg.type === 'desk') {
      app.desk = msg;
      renderScreen();
    } else if (msg.type === 'run_evicted') {
      app.runs.delete(msg.run_id);
      render();
    }
  };
  ws.onclose = () => {
    app.conn = { live: false, text: `disconnected, retrying in ${Math.round(app.retryMs / 1000)}s` };
    renderScreen();
    setTimeout(connect, app.retryMs);
    app.retryMs = Math.min(app.retryMs * 2, 10_000);
  };
}

// ------------------------------------------------------------------ screen

/**
 * Draws the desk screen from the model `buildScreen` makes. Every string goes in as text; a link is made only
 * from an address `safeHref` allowed. The model is drawn again only when it changes, so focus survives the clock.
 */
function renderScreen() {
  const m = buildScreen({ desk: app.desk, runs: [...app.runs.values()], now: Date.now(), lim: limits(app.config), th: app.thresholds, conn: app.conn, seen: app.seen, fastUntil: app.fastUntil });
  app.screen = m;
  const sig = JSON.stringify(m);
  if (sig === app.screenSig) return;
  app.screenSig = sig;
  const main = $('screen');
  const focused = main.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.focus : undefined;

  // Tell assistive tech when health changes (the connection above all), not on every redraw; the first draw is silent.
  const said = healthAnnouncement(m.health);
  if (said.sig !== app.healthSig) {
    if (app.healthSig !== null) $('health-live').textContent = said.text;
    app.healthSig = said.sig;
  }
  $('health').replaceChildren(
    ...m.health.map((h) => {
      const li = html('li', { class: `health-item ${h.level}` });
      li.append(html('span', { class: 'health-icon', 'aria-hidden': 'true' }, h.icon), html('span', { class: 'health-label' }, `${h.label}: `), document.createTextNode(h.text));
      return li;
    }),
  );

  $('needs-n').textContent = String(m.needs.length);
  $('needs-note').textContent = m.needsNote;
  $('needs-note').hidden = m.needsNote === '';
  $('needs-list').replaceChildren(
    ...m.needs.map((n) => {
      const li = html('li', { class: `desk-item ${n.level}` });
      li.append(html('span', { class: 'desk-kind' }, `${n.level === 'critical' ? '✗' : '⚠'} ${n.label}`));
      if (n.runId) {
        const b = html('button', { type: 'button', class: 'linkish', 'data-focus': n.id }, n.text);
        const runId = n.runId;
        b.addEventListener('click', () => openRun(runId));
        li.append(b);
      } else if (n.href) li.append(html('a', { href: n.href, rel: 'noopener noreferrer', target: '_blank', 'data-focus': n.id }, n.text));
      else li.append(document.createTextNode(n.text));
      if (n.detail) li.append(html('span', { class: 'desk-detail' }, ` ${n.detail}`));
      if (n.age) li.append(html('span', { class: 'desk-age' }, ` · waiting ${n.age}`));
      return li;
    }),
  );

  $('moving-n').textContent = String(m.movingCount);
  $('moving-note').hidden = m.movingCount > 0;
  $('moving-groups').replaceChildren(
    ...m.moving.map((g) => {
      const sec = html('section', { class: 'project' });
      const hid = `project-${g.project.replace(/[^a-z0-9]+/gi, '-')}`;
      sec.setAttribute('aria-labelledby', hid);
      sec.append(html('h3', { class: 'sub-h', id: hid }, g.project));
      const ul = html('ul', { class: 'moving-list' });
      for (const r of g.rows) {
        const li = html('li', { class: `moving-row${r.changed ? ' changed' : ''}` });
        const b = html('button', { type: 'button', class: 'moving-main', 'data-focus': r.id });
        b.append(html('span', { class: 'moving-state' }, r.state), html('span', { class: 'moving-cmd' }, r.cmd), html('span', { class: 'moving-what' }, r.what));
        if (r.inState) b.append(html('span', { class: 'moving-age' }, `${r.inState} since last change`));
        if (r.changed) b.append(html('span', { class: 'badge changed-badge' }, '● changed since you looked'));
        for (const x of r.badges) b.append(html('span', { class: `badge ${x.kind}` }, `${x.kind === 'stuck' ? '⚠' : '✗'} ${x.text}`));
        b.addEventListener('click', () => openRun(r.runId));
        li.append(b);
        if (r.activity) li.append(html('span', { class: 'moving-activity' }, r.activity));
        if (r.units.length || r.unitsEnded) {
          const us = html('ul', { class: 'moving-units' });
          for (const u of r.units) {
            const ui = html('li');
            ui.append(html('strong', {}, u.tag), document.createTextNode(` ${u.state}`));
            for (const x of u.badges) ui.append(html('span', { class: `badge ${x.kind}` }, `${x.kind === 'stuck' ? '⚠' : '✗'} ${x.text}`));
            us.append(ui);
          }
          if (r.unitsEnded) us.append(html('li', { class: 'muted' }, `+${r.unitsEnded} ended`));
          li.append(us);
        }
        ul.append(li);
      }
      sec.append(ul);
      return sec;
    }),
  );

  $('done-n').textContent = String(m.done.length + m.doneMore);
  $('done-note').hidden = m.done.length > 0;
  $('done-list').replaceChildren(
    ...m.done.map((d) => {
      const li = html('li', { class: 'done-item' });
      li.append(html('span', { class: 'desk-kind done-kind' }, `✓ ${d.label}`));
      if (d.href) li.append(html('a', { href: d.href, rel: 'noopener noreferrer', target: '_blank' }, d.text));
      else li.append(document.createTextNode(d.text));
      if (d.when) li.append(html('span', { class: 'desk-age' }, ` · ${d.when}`));
      return li;
    }),
  );
  if (m.doneMore) $('done-list').append(html('li', { class: 'muted' }, `+${m.doneMore} more`));

  $('foot-tokens').textContent = m.footer.tokens;
  $('foot-cache').textContent = m.footer.cache;
  $('foot-cache').className = m.footer.drop ? 'cache-drop' : '';
  if (focused) /** @type {HTMLElement | null} */ (main.querySelector(`[data-focus="${CSS.escape(focused)}"]`))?.focus();
}

/** The owner has looked: remember where every run stands, so the next change shows. */
function markSeen() {
  if (!app.screen) return;
  app.seen = { ...app.screen.seen };
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(app.seen));
  } catch {
    // Storage full or refused: the highlight just does not persist.
  }
  renderScreen();
}

/** @param {string} runId */
function openRun(runId) {
  void loadRun(runId);
  setDrawer(true);
}

/** @param {boolean} open */
function setDrawer(open) {
  $('drawer').hidden = !open;
  $('drawer-toggle').setAttribute('aria-expanded', String(open));
  // The drawer is a modal over the page: what it covers cannot take focus (WCAG 2.4.11). Closing it makes
  // the header reachable again first, so focus can return to the toggle.
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(PAGE_REGIONS))) el.inert = open;
  if (open) {
    $('drawer-title').focus();
    render();
  } else $('drawer-toggle').focus();
}

// ------------------------------------------------------------------ settings

/** The per-start value the server put in this page's own HTML; a write must send it back. */
const monitorToken = () => document.querySelector('meta[name="monitor-token"]')?.getAttribute('content') ?? '';

/** @param {string} text @param {boolean} [bad] */
function settingsStatus(text, bad = false) {
  const el = $('settings-status');
  el.textContent = text;
  el.className = bad ? 'settings-status field-error' : 'settings-status';
}

/** Reads the settings from the server; the view when it answered, else null. */
async function fetchSettings() {
  try {
    const res = await fetch('/api/settings');
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Keeps the health strip's fast-poll time fresh while the panel is shut; never touches an open form. */
async function refreshFastUntil() {
  const view = await fetchSettings();
  app.fastUntil = view?.ok ? view.editable.watch.fastPollUntil : null;
}

/**
 * Sends a change. 200 gives the new view; 400 gives errors by field; 409 means the file changed since it was loaded.
 * @param {Record<string, unknown>} patch
 * @returns {Promise<{ ok: true } | { ok: false, errors: Record<string, string> }>}
 */
async function postSettings(patch) {
  /** @type {Response} */
  let res;
  try {
    res = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-monitor-token': monitorToken(), 'if-match': `"${app.settings.version}"` }, body: JSON.stringify(patch) });
  } catch {
    return { ok: false, errors: { _file: 'could not reach the monitor' } };
  }
  const body = await res.json().catch(() => ({}));
  if (res.ok) {
    app.settings = body;
    app.fastUntil = body.editable.watch.fastPollUntil;
    return { ok: true };
  }
  if (res.status === 409) return { ok: false, errors: { _file: `${body.error} (close and reopen Settings)` } };
  return { ok: false, errors: body.errors ?? { _file: body.error ?? `refused (${res.status})` } };
}

/** @param {Record<string, string>} errors */
function showErrors(errors) {
  for (const f of FIELDS) {
    const msg = errors[f.group] ?? '';
    // A group's message sits under its first input; the others flag themselves and point at it (aria-describedby).
    $(`err-${f.path}`).textContent = msg && firstOfGroup(f).path === f.path ? msg : '';
    $(`in-${f.path}`).setAttribute('aria-invalid', String(msg !== ''));
  }
  $('settings-file-error').textContent = errors._file ?? '';
}

/**
 * @param {{ path: string, group: string }} f
 * The first field of a field's group: where the group's one error message is written. */
function firstOfGroup(f) {
  return FIELDS.find((o) => o.group === f.group) ?? f;
}

/** @param {[string, string][]} rows */
function defList(rows) {
  const dl = html('dl');
  for (const [k, v] of rows) dl.append(html('dt', {}, k), html('dd', {}, v));
  return dl;
}

/** Draws the panel from `app.settings`. With `keepForm`, the inputs and what was typed in them stay as they are. */
function renderSettings(keepForm = false) {
  const view = app.settings;
  if (!view?.ok) {
    $('settings-note').textContent = view ? `${view.reason}${view.errors.length ? `: ${view.errors.join('; ')}` : ''}` : 'The monitor could not read the settings.';
    for (const id of ['settings-form', 'fast', 'settings-shown']) $(id).hidden = true;
    return;
  }
  $('settings-note').textContent = `Settings file: ${view.path}. A change applies on the next scheduled tick; nothing is reinstalled.`;
  if (!keepForm) {
    const model = formModel(view.editable);
    $('settings-fields').replaceChildren(
      ...FIELDS.map((f) => {
        const row = html('div', { class: 'settings-row' });
        const input = html('input', { id: `in-${f.path}`, name: f.path, type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-describedby': `unit-${f.path} err-${firstOfGroup(f).path}` });
        input.value = model[f.path] ?? '';
        row.append(html('label', { for: input.id }, f.label), input, html('span', { id: `unit-${f.path}`, class: 'unit' }, f.unit), html('p', { id: `err-${f.path}`, class: 'field-error', role: 'alert' }));
        return row;
      }),
    );
    $('settings-file-error').textContent = '';
  }
  $('settings-form').hidden = false;
  $('fast').hidden = false;
  $('settings-shown').hidden = false;

  const status = fastStatus(view.editable.watch.fastPollUntil, Date.now());
  $('fast-state').textContent = status ?? 'Off: polling follows the day and night times above.';
  $('fast-buttons').replaceChildren(
    ...FAST_CHOICES.map((m) => html('button', { type: 'button', 'data-minutes': String(m) }, `Poll every minute for ${m} min`)),
    ...(status ? [html('button', { type: 'button', 'data-minutes': 'stop' }, 'Stop fast polling')] : []),
  );

  const s = view.shown;
  $('shown-body').replaceChildren(
    defList([['Who', s.who.login], ['Teams', s.who.teams.join(', ') || 'none']]),
    defList([['Watched repos', s.watch.repos.join(', ')]]),
    defList([['Schedule tick', `${s.schedule.tickSeconds} seconds`], ['Schedule label', s.schedule.label ?? 'not usable']]),
    defList([['State folder', s.state.dir]]),
    defList([['Chat alerts', s.alerts.chat ? `on (${s.alerts.chat.adapter}, keychain item "${s.alerts.chat.keychainItem}")` : 'off']]),
    defList([['Agent', s.features.agent ? 'on' : 'off'], ['Box', s.features.box ? 'on' : 'off'], ['Test bed', s.features.testbed ? 'on' : 'off']]),
  );
}

/** @param {boolean} open */
async function setSettings(open) {
  $('settings').hidden = !open;
  $('settings-toggle').setAttribute('aria-expanded', String(open));
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(PAGE_REGIONS))) el.inert = open;
  if (!open) return void $('settings-toggle').focus();
  settingsStatus('Loading…');
  $('settings-title').focus();
  app.settings = await fetchSettings();
  renderSettings();
  // A file that cannot be loaded is said in the live region too, not only in the note under the heading.
  if (app.settings?.ok) settingsStatus('');
  else settingsStatus($('settings-note').textContent ?? 'The monitor could not read the settings.', true);
}

/** @param {Event} e */
async function onSettingsSubmit(e) {
  e.preventDefault();
  const values = Object.fromEntries(FIELDS.map((f) => [f.path, /** @type {HTMLInputElement} */ ($(`in-${f.path}`)).value]));
  const result = patchFrom(values, app.settings.editable);
  if ('nothing' in result) return settingsStatus('Nothing changed.');
  if ('errors' in result) {
    showErrors(result.errors);
    return settingsStatus('Not saved: fix the marked fields.', true);
  }
  settingsStatus('Saving…');
  const done = await postSettings(result.patch);
  if (done.ok) {
    showErrors({});
    // The inputs are rebuilt from the saved values; focus goes back to the one that had it.
    const focusId = document.activeElement instanceof HTMLElement ? document.activeElement.id : '';
    renderSettings();
    if (focusId) document.getElementById(focusId)?.focus();
    return settingsStatus('Saved. The next scheduled tick uses these values.');
  }
  showErrors(done.errors);
  settingsStatus('Not saved.', true);
}

/** @param {string | undefined} minutes a choice from FAST_CHOICES, or "stop" */
async function onFast(minutes) {
  settingsStatus('Saving…');
  const done = await postSettings(fastPatch(minutes === 'stop' ? null : Number(minutes), Date.now()));
  if (done.ok) {
    renderSettings(true);
    // The buttons are rebuilt: focus the one just pressed, or the first when it is gone (Stop after a stop).
    const buttons = /** @type {HTMLElement[]} */ ([...$('fast-buttons').querySelectorAll('button')]);
    (buttons.find((b) => b.dataset.minutes === minutes) ?? buttons[0])?.focus();
    return settingsStatus(minutes === 'stop' ? 'Fast polling stopped.' : 'Fast polling started.');
  }
  settingsStatus(Object.values(done.errors).join('; '), true);
}

// ------------------------------------------------------------------ header

/** @param {RunSummary} r */
function runLabel(r) {
  const where = r.ctx?.repo ? ` ${r.ctx.repo}${r.ctx.pr ? `#${r.ctx.pr}` : ''}` : '';
  const when = r.started ? ` · ${fmtClock(r.started)}` : '';
  const { status, quiet } = statusAt(r, Date.now(), limits(app.config));
  return `${r.command}${where} · ${statusText(status, quiet)}${when} · ${r.events} ev`;
}

/** @param {RunState} full */
function renderHeader(full) {
  const select = /** @type {HTMLSelectElement} */ ($('run-select'));
  const runs = [...app.runs.values()].sort((a, b) => (b.last_ts ?? '').localeCompare(a.last_ts ?? ''));
  const sig = runs.map(runLabel).join('|') + app.runId;
  if (select.dataset.sig !== sig) {
    select.dataset.sig = sig;
    select.replaceChildren(...(runs.length ? runs.map((r) => html('option', { value: r.run_id }, runLabel(r))) : [html('option', { value: '' }, 'no runs yet')]));
    if (app.runId) select.value = app.runId;
  }
  const lim = limits(app.config);
  const status = app.runId ? runStatus(full, Date.now(), lim.idleMs) : '';
  const quiet = full.quiet === true;
  const statusLabel = app.runId ? `${quiet ? QUIET_ICON : STATUS_ICON[/** @type {keyof typeof STATUS_ICON} */ (status)]} ${statusText(status, quiet, Date.now() - Date.parse(full.last_ts ?? ''))}` : '';
  const chip = $('run-status');
  chip.textContent = statusLabel;
  chip.className = `chip ${status}${quiet ? ' quiet' : ''}`;
  const t = full.tokens;
  const total = t.input + t.output + t.cache_read + t.cache_write;
  const hit = t.input + t.cache_read + t.cache_write ? t.cache_read / (t.input + t.cache_read + t.cache_write) : null;
  const end = full.ended ? Date.parse(full.ended) : Date.now();
  const dur = full.started ? fmtDuration(end - Date.parse(full.started)) : '–';
  $('run-stats').textContent = app.runId
    ? `${fmtTokens(total)} tokens · cache ${fmtPct(hit)} · ${full.gates.pass} pass · ${full.gates.reject} reject · ${dur}`
    : '';
  document.title = app.runId ? `${statusLabel} · ${full.command} · vig-crew-monitor` : 'vig-crew-monitor';
}

// ------------------------------------------------------------------ graph

/** @param {ReturnType<typeof layoutNodes>} layout */
function buildGraph(layout) {
  const root = /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('graph')));
  root.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
  root.replaceChildren();
  app.nodeEls = new Map();
  COLUMNS.forEach((title, i) => {
    const x = GEOM.left + i * GEOM.colW;
    root.append(svg('text', { class: 'col-title', x, y: 26 }, title));
    if (i > 0 && i < COLUMNS.length - 1) root.append(svg('text', { class: 'col-arrow', x: x - (GEOM.colW - GEOM.nodeW) / 2 - 4, y: 26 }, '›'));
  });
  const hub = layout.nodes.find((n) => n.name === 'orchestrator');
  const spokes = svg('g');
  const nodes = svg('g');
  const pulses = svg('g', { id: 'pulses' });
  root.append(spokes, nodes, pulses);
  for (const box of layout.nodes) {
    const spoke = hub && box !== hub ? svg('path', { class: 'spoke', d: edgePath(hub, box) }) : null;
    if (spoke) spokes.append(spoke);
    const g = svg('g', { class: 'node idle', tabindex: 0, role: 'button', 'data-agent': box.name });
    const title = svg('title', {}, box.name);
    const rect = svg('rect', { x: box.x, y: box.y, width: GEOM.nodeW, height: GEOM.nodeH, rx: 7 });
    const name = svg('text', { class: 'name', x: box.x + 10, y: box.y + 21 }, box.label);
    const sub = svg('text', { class: 'sub', x: box.x + 10, y: box.y + 40 }, '· idle');
    g.append(title, rect, name, sub);
    g.addEventListener('click', () => select({ kind: 'agent', name: box.name }));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select({ kind: 'agent', name: box.name });
      }
    });
    nodes.append(g);
    app.nodeEls.set(box.name, { g, rect, sub, title, spoke, box });
  }
}

/**
 * @param {RunState} state
 * @param {number} now
 */
function renderGraph(state, now) {
  const layout = layoutNodes(app.events);
  const key = `${app.runId}|${layout.nodes.map((n) => n.name).join(',')}`;
  if (key !== app.graphKey) {
    app.graphKey = key;
    buildGraph(layout);
  }
  for (const [name, el] of app.nodeEls) {
    const a = state.agents[name];
    const st = a?.state ?? 'idle';
    const selected = app.selection?.kind === 'agent' && app.selection.name === name && !app.selection.unit;
    el.g.setAttribute('class', `node ${st}${a ? '' : ' unused'}${selected ? ' selected' : ''}`);
    el.sub.textContent = nodeSubline(a, now);
    el.g.setAttribute('aria-label', `${name}: ${st}`);
    const t = a?.tokens;
    el.title.textContent = a && t
      ? `${name} · ${st}\nruns ${a.runs} · rejects ${a.rejects} · errors ${a.errors}\ntokens ${fmtTokens(t.input + t.output + t.cache_read + t.cache_write)} · cache ${fmtPct(t.input + t.cache_read + t.cache_write ? t.cache_read / (t.input + t.cache_read + t.cache_write) : null)}`
      : `${name} · not used in this run`;
    el.spoke?.setAttribute('class', `spoke${a ? '' : ' unused'}${st === 'working' || st === 'blocked' ? ' live' : ''}`);
  }
  $('graph-when').textContent = `${app.cursor === null ? 'live' : `as of ${fmtClock(app.view.now)}`}${Object.keys(app.view.raw.units).length ? ' · run pipeline' : ''}`;
}

/**
 * Sends a pulse along the edge of a handoff. The only motion on the page.
 * @param {MonitorEvent} ev
 */
function pulse(ev) {
  if (unitKey(app.view.raw, ev) !== MAIN) return;
  const ends = edgeEnds(app.view.names, app.view.raw.links, ev);
  const from = app.nodeEls.get(ends?.from ?? '');
  const to = app.nodeEls.get(ends?.to ?? '');
  const layer = document.getElementById('pulses');
  if (!from || !to || !layer) return;
  const spoke = (from.spoke ?? to.spoke);
  spoke?.classList.add('flash');
  setTimeout(() => spoke?.classList.remove('flash'), 700);
  if (REDUCED_MOTION.matches) return;
  const dot = svg('circle', { class: 'pulse', r: 6, cx: 0, cy: 0 });
  const motion = svg('animateMotion', { dur: '0.7s', path: edgePath(from.box, to.box), fill: 'freeze', begin: 'indefinite' });
  dot.append(motion);
  layer.append(dot);
  motion.beginElement();
  setTimeout(() => dot.remove(), 800);
}

// ------------------------------------------------------------------ timeline

/** @param {RunState} full */
function renderTimeline(full) {
  const root = /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('timeline')));
  const order = layoutNodes(app.events).nodes.map((n) => n.name);
  const rows = timelineRows(app.events, order, app.view.raw);
  const heightOf = (/** @type {import('./timeline.mjs').TimelineRow} */ r) => (r.kind === 'head' ? TL.headH : TL.laneH);
  const height = TL.top + Math.max(TL.laneH, rows.reduce((sum, r) => sum + heightOf(r), 0)) + 8;
  root.setAttribute('viewBox', `0 0 ${TL.width} ${height}`);
  root.replaceChildren();
  if (!app.events.length) {
    root.append(svg('text', { class: 'tick-label', x: TL.labelW, y: TL.top + 18 }, 'no events'));
    return;
  }
  const t0 = Date.parse(app.events[0].ts);
  const lastTs = Date.parse(app.events[app.events.length - 1].ts);
  const idleMs = limits(app.config).idleMs;
  // An open run runs to now; one that ended or went quiet stops at its last event.
  const open = !full.ended && Date.now() - lastTs < idleMs;
  const t1 = Math.max(t0 + 1000, open ? Date.now() : lastTs);
  const x0 = TL.labelW;
  const x1 = TL.width - TL.right;
  const x = (/** @type {number} */ t) => x0 + ((t - t0) / (t1 - t0)) * (x1 - x0);

  for (const t of niceTicks(t0, t1, 8)) {
    root.append(svg('line', { class: 'tick-line', x1: x(t), x2: x(t), y1: TL.top - 6, y2: height - 4 }));
    root.append(svg('text', { class: 'tick-label', x: x(t) + 3, y: TL.top - 10 }, `+${fmtDuration(t - t0)}`));
  }
  const selectedId = app.selection?.kind === 'event' ? app.selection.id : null;

  let rowY = TL.top;
  for (const row of rows) {
    const y = rowY;
    rowY += heightOf(row);
    if (row.kind === 'head') {
      root.append(svg('text', { class: 'unit-head-label', x: 8, y: y + 16 }, row.title));
      root.append(svg('line', { class: 'lane-sep', x1: 0, x2: TL.width, y1: y + TL.headH, y2: y + TL.headH }));
      continue;
    }
    const lane = row.lane;
    const mid = y + TL.laneH / 2;
    const bg = svg('rect', { class: 'lane-bg', x: 0, y, width: TL.width, height: TL.laneH });
    bg.addEventListener('click', (e) => selectNearest(lane.agent, row.unit, e, root, t0, t1));
    root.append(bg, svg('line', { class: 'lane-sep', x1: 0, x2: TL.width, y1: y + TL.laneH, y2: y + TL.laneH }));
    root.append(svg('text', { class: 'lane-label', x: 8, y: mid + 5 }, lane.agent));
    for (const s of lane.spans) {
      const end = s.end ?? t1;
      const r = svg('rect', { class: `mark span-${s.kind}`, x: x(s.start), y: mid - 6, width: Math.max(2, x(end) - x(s.start)), height: 12, rx: 3 });
      r.append(svg('title', {}, `${lane.agent} ${s.kind === 'active' ? 'running' : 'waiting'} ${fmtClock(s.start)}–${s.end ? fmtClock(s.end) : open ? 'now' : 'last event'} (${fmtDuration(end - s.start)})`));
      r.addEventListener('click', () => select({ kind: 'event', id: s.event_id }));
      root.append(r);
    }
    for (const m of lane.marks) {
      const mx = x(m.t);
      const g = svg('g', { class: `mark${m.event_id === selectedId ? ' selected' : ''}` });
      g.append(svg('rect', { class: 'mark-hit', x: mx - 6, y: y + 2, width: 12, height: TL.laneH - 4, rx: 3 }));
      if (m.kind === 'pass') g.append(svg('circle', { class: 'mark-pass', cx: mx, cy: mid, r: 6 }));
      else if (m.kind === 'unknown') g.append(svg('circle', { class: 'mark-unknown', cx: mx, cy: mid, r: 5 }));
      else if (m.kind === 'reject') g.append(svg('path', { class: 'mark-reject', d: `M ${mx} ${mid - 8} L ${mx + 8} ${mid} L ${mx} ${mid + 8} L ${mx - 8} ${mid} Z` }));
      else if (m.kind === 'error') g.append(svg('path', { class: 'mark-error', d: `M ${mx} ${mid - 8} L ${mx + 8} ${mid + 6} L ${mx - 8} ${mid + 6} Z` }));
      else {
        const half = m.kind === 'run' ? 12 : m.kind === 'handoff' ? 9 : 5;
        g.append(svg('line', { class: `mark-${m.kind}`, x1: mx, x2: mx, y1: mid - half, y2: mid + half }));
      }
      g.append(svg('title', {}, `${fmtClock(m.t)} ${m.summary}`));
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        select({ kind: 'event', id: m.event_id });
      });
      root.append(g);
    }
  }

  if (app.cursor !== null) {
    const cx = x(app.view.now);
    root.append(svg('rect', { class: 'future', x: cx, y: TL.top - 6, width: Math.max(0, x1 - cx + TL.right), height: height - TL.top + 6 }));
    root.append(svg('line', { class: 'cursor', x1: cx, x2: cx, y1: TL.top - 6, y2: height }));
  }
}

/**
 * Selects the event of `agent` closest in time to a click on its lane.
 * @param {string} agent
 * @param {string} unit  the unit the lane sits under (MAIN for none)
 * @param {MouseEvent} e
 * @param {SVGSVGElement} root
 * @param {number} t0
 * @param {number} t1
 */
function selectNearest(agent, unit, e, root, t0, t1) {
  const ctm = root.getScreenCTM();
  if (!ctm) return;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
  const t = t0 + ((p.x - TL.labelW) / (TL.width - TL.right - TL.labelW)) * (t1 - t0);
  let best = null;
  for (const ev of app.events) {
    if (ev.agent !== agent || unitKey(app.view.raw, ev) !== unit) continue;
    if (!best || Math.abs(Date.parse(ev.ts) - t) < Math.abs(Date.parse(best.ts) - t)) best = ev;
  }
  if (best) select({ kind: 'event', id: best.event_id });
}

// ------------------------------------------------------------------ alerts

function renderAlerts() {
  const list = $('alert-list');
  const v = app.view;
  const alerts = app.runId
    ? computeRunAlerts(v.raw, app.events.slice(0, shownCount()), app.thresholds, v.now, { endMs: limits(app.config).endMs, states: unitsShown(v.raw) })
    : [];
  const key = alerts.map((a) => a.id + a.text).join('|');
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  if (!alerts.length) {
    const th = app.thresholds;
    list.replaceChildren(html('li', { class: 'alerts-ok' }, `No alerts · stuck > ${th.stuckMinutes} min · rejections ≥ ${th.rejectRepeat} · cache hit < ${fmtPct(th.cacheHitFloor)}`));
    return;
  }
  list.replaceChildren(...alerts.map((a) => {
    const li = html('li');
    const b = html('button', { type: 'button', class: `alert ${a.level}` });
    b.append(html('span', { class: 'icon', 'aria-hidden': 'true' }, a.level === 'critical' ? '✗' : '⚠'), document.createTextNode(`${a.level === 'critical' ? 'Critical' : 'Warning'}: ${a.text}`));
    b.addEventListener('click', () => select(a.event_id ? { kind: 'event', id: a.event_id } : { kind: 'agent', name: a.agent, unit: a.unit ?? undefined }));
    li.append(b);
    return li;
  }));
}

// ------------------------------------------------------------------ table

function renderTable() {
  const body = $('event-rows');
  const wrap = /** @type {HTMLElement} */ (body.closest('.table-wrap'));
  const atBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 40;
  const key = `${app.runId}`;
  if (app.tableKey !== key) {
    app.tableKey = key;
    app.nameCells = [];
    body.replaceChildren();
  }
  for (let i = body.children.length; i < app.events.length; i++) {
    const ev = app.events[i];
    const tr = html('tr', { 'data-id': ev.event_id, tabindex: '0', class: `t-${ev.type}` });
    const text = html('td', {}, eventText(app.view.names, app.view.links, ev));
    if (needsName(ev)) app.nameCells.push({ td: text, ev });
    tr.append(html('td', {}, fmtClock(ev.ts)), html('td', {}, ev.agent ?? ''), html('td', {}, ev.type), text);
    tr.addEventListener('click', () => select({ kind: 'event', id: ev.event_id }));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') select({ kind: 'event', id: ev.event_id });
    });
    body.append(tr);
  }
  const n = shownCount();
  const selectedId = app.selection?.kind === 'event' ? app.selection.id : null;
  [...body.children].forEach((tr, i) => {
    tr.classList.toggle('after', i >= n);
    tr.classList.toggle('selected', /** @type {HTMLElement} */ (tr).dataset.id === selectedId);
  });
  $('event-count').textContent = `${n} / ${app.events.length}`;
  if (app.cursor === null && atBottom) wrap.scrollTop = wrap.scrollHeight;
}

// ------------------------------------------------------------------ replay

function renderScrub() {
  const scrub = /** @type {HTMLInputElement} */ ($('scrub'));
  const max = Math.max(0, app.events.length - 1);
  scrub.max = String(max);
  scrub.value = String(app.cursor ?? max);
  const ev = app.events[app.cursor ?? max];
  $('scrub-label').textContent = ev ? `event ${(app.cursor ?? max) + 1} / ${app.events.length} · ${fmtClock(ev.ts)}` : '';
  $('live').classList.toggle('on', app.cursor === null);
  $('live').setAttribute('aria-pressed', String(app.cursor === null));
}

/** @param {number | null} index */
function setCursor(index) {
  app.cursor = index;
  render();
}

function stopPlay() {
  if (app.playTimer) clearInterval(app.playTimer);
  app.playTimer = null;
  $('play').setAttribute('aria-pressed', 'false');
  $('play').textContent = '▶ Play';
}

function startPlay() {
  if (!app.events.length) return;
  if (app.cursor === null || app.cursor >= app.events.length - 1) app.cursor = 0;
  const ms = Number(/** @type {HTMLSelectElement} */ ($('speed')).value);
  $('play').setAttribute('aria-pressed', 'true');
  $('play').textContent = '⏸ Pause';
  render();
  app.playTimer = setInterval(() => {
    if (app.cursor === null || app.cursor >= app.events.length - 1) {
      stopPlay();
      app.cursor = null;
      render();
      return;
    }
    app.cursor++;
    const ev = app.events[app.cursor];
    render();
    if (ev.type === 'handoff') pulse(ev);
  }, ms);
}

// ------------------------------------------------------------------ detail

/** @param {Selection} sel */
function select(sel) {
  app.selection = sel;
  render();
  renderDetail();
}

/**
 * @param {HTMLElement} parent
 * @param {[string, string][]} rows
 */
function addList(parent, rows) {
  const dl = html('dl');
  for (const [k, v] of rows) dl.append(html('dt', {}, k), html('dd', {}, v));
  parent.append(dl);
}

/**
 * Fetches and shows a verdict file under `parent`.
 * @param {HTMLElement} parent
 * @param {string} ref
 */
async function addVerdict(parent, ref) {
  parent.append(html('div', { class: 'label' }, 'Verdict file'), html('div', { class: 'muted' }, ref));
  const pre = html('pre', {}, 'loading…');
  parent.append(pre);
  const sel = app.selection;
  try {
    const res = await fetch(`/api/verdict?${new URLSearchParams({ path: ref })}`);
    const body = await res.json();
    if (app.selection !== sel) return;
    pre.textContent = res.ok ? `${body.text}${body.truncated ? '\n… (truncated)' : ''}` : `(${body.error})`;
  } catch (e) {
    pre.textContent = `(could not load: ${/** @type {Error} */ (e).message})`;
  }
}

function renderDetail() {
  const box = $('detail');
  box.replaceChildren();
  const sel = app.selection;
  if (!sel) {
    box.append(html('p', { class: 'muted' }, 'Click a node, a timeline mark, an alert or an event row.'));
    return;
  }
  if (sel.kind === 'agent') {
    const group = app.view.units[sel.unit ?? MAIN];
    const a = group?.agents[sel.name];
    const unit = sel.unit ? app.view.raw.units[sel.unit] : null;
    box.append(html('h3', {}, unit ? `${sel.name} · ${unitTag(unit)}` : sel.name));
    if (!a) {
      box.append(html('p', { class: 'muted' }, 'Not used in this run (so far).'));
      return;
    }
    const t = a.tokens;
    const all = t.input + t.cache_read + t.cache_write;
    addList(box, [
      ['state', a.state],
      ['since', a.since ? `${fmtClock(a.since)} (${fmtDuration(app.view.at - Date.parse(a.since))})` : '–'],
      ['role / stage', `${a.role ?? '–'} / ${a.stage ?? '–'}`],
      ['instances', `${a.runs} started, ${a.active} running`],
      ['verdict', a.outcome ?? '–'],
      ['rejects / errors', `${a.rejects} / ${a.errors}`],
      ['tokens', `in ${fmtTokens(t.input)} · out ${fmtTokens(t.output)} · cache read ${fmtTokens(t.cache_read)} · write ${fmtTokens(t.cache_write)}`],
      ['cache hit', fmtPct(all ? t.cache_read / all : null)],
    ]);
    if (a.last_event_id) {
      const id = a.last_event_id;
      const b = html('button', { type: 'button' }, 'Show its last event');
      b.addEventListener('click', () => select({ kind: 'event', id }));
      box.append(b);
    }
    if (a.verdict_ref) void addVerdict(box, a.verdict_ref);
    return;
  }
  const index = app.events.findIndex((e) => e.event_id === sel.id);
  const ev = app.events[index];
  if (!ev) {
    box.append(html('p', { class: 'muted' }, 'That event is not in this run.'));
    return;
  }
  box.append(html('h3', {}, `${ev.type} · ${ev.agent ?? '–'}`));
  const t0 = Date.parse(app.events[0].ts);
  /** @type {[string, string][]} */
  const rows = [
    ['time', `${fmtClock(ev.ts)} (+${fmtDuration(Date.parse(ev.ts) - t0)})`],
    ['summary', eventText(app.view.names, app.view.links, ev) || '–'],
    ['source', ev.source ?? '–'],
  ];
  const ends = edgeEnds(app.view.names, app.view.links, ev);
  if (ends) rows.push(['from', ends.from ?? '–'], ['to', ends.to ?? '–']);
  if (ev.agent_id) rows.push(['agent id', ev.agent_id]);
  if (ev.verdict) rows.push(['verdict', `${ev.verdict.key}=${ev.verdict.value} (from ${ev.verdict.origin})`]);
  if (ev.metrics?.tokens_out !== undefined) {
    const m = ev.metrics;
    rows.push(['tokens', `in ${fmtTokens(m.tokens_in)} · out ${fmtTokens(m.tokens_out)} · cache ${fmtPct(m.cache_hit)}${m.duration_ms ? ` · ${fmtDuration(m.duration_ms)}` : ''}`]);
  }
  addList(box, rows);
  const replay = html('button', { type: 'button' }, 'Replay to here');
  replay.addEventListener('click', () => {
    stopPlay();
    setCursor(index);
  });
  box.append(replay);
  if (ev.verdict_ref) void addVerdict(box, ev.verdict_ref);
  box.append(html('div', { class: 'label' }, 'Raw event'), html('pre', {}, JSON.stringify(ev, null, 2)));
}

// ------------------------------------------------------------------ render

function render() {
  const lim = limits(app.config);
  const now = clock();
  const raw = stateShown();
  const shown = settleQuiet(raw, now, lim.endMs);
  // Durations stop at a real or quiet end.
  const at = shown.ended ? Date.parse(shown.ended) : now;
  const fullRaw = stateFull();
  const full = settleQuiet(fullRaw, Date.now(), lim.endMs);
  const units = settleUnits(raw, unitsShown(raw), now, lim.endMs);
  app.view = { now, at, raw, shown, units, names: namesShown(fullRaw.links), links: fullRaw.links };
  renderOffice(Date.now());
  renderHeader(full);
  renderGraph(units[MAIN] ?? shown, at);
  renderUnits();
  renderTimeline(full);
  renderAlerts();
  renderTable();
  renderScrub();
}

// ------------------------------------------------------------------ office

/**
 * The Office: every run the server holds, always at wall-clock time.
 * @param {number} now
 */
function renderOffice(now) {
  const lim = limits(app.config);
  const g = groupRuns([...app.runs.values()], now, lim);
  const rows = [...g.live, ...g.idle, ...g.ended];
  const models = rows.map((r) => cardModel(r, now));
  const byId = new Map(models.map((m) => [m.runId, m]));
  const sig = [app.runId, ...models.map((m) => m.sig), g.endedMore].join('|');
  if (sig === app.officeId) {
    // Same cards: patch the ticking activity age in place so clicks and hover survive.
    for (const m of models) {
      const el = m.activity ? document.querySelector(`.office [data-run="${CSS.escape(m.runId)}"] .office-activity`) : null;
      if (el && el.textContent !== m.activity) el.textContent = m.activity;
    }
    return;
  }
  app.officeId = sig;
  const office = document.querySelector('.office');
  const focused = office?.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.run : undefined;

  /** @param {import('./office.mjs').CardModel} m */
  const card = (m) => {
    const li = html('li');
    const attrs = { type: 'button', class: m.cls, 'data-run': m.runId };
    const b = html('button', m.runId === app.runId ? { ...attrs, 'aria-current': 'true' } : attrs);
    b.append(
      html('span', { class: `office-status chip ${m.cls.replace('office-row ', '')}` }, m.statusText),
      html('span', { class: 'office-cmd' }, m.cmd),
      html('span', { class: 'office-title' }, m.what),
      html('span', { class: 'office-meta' }, m.meta),
    );
    if (m.groups.length) {
      // Chips are plain spans: the card is the only button.
      const strip = html('span', { class: 'office-agents' });
      for (const grp of m.groups) {
        if (grp.tag) strip.append(html('span', { class: 'agent-tag' }, grp.tag));
        for (const c of grp.chips) strip.append(html('span', { class: `agent-chip ${c.state}` }, `${c.glyph} ${c.label} ${c.word}`));
      }
      b.append(strip);
    }
    if (m.activity) b.append(html('span', { class: 'office-activity' }, m.activity));
    if (m.signal) b.append(html('span', { class: `office-signal ${m.signal.level}` }, `${m.signal.level === 'critical' ? '✗' : '⚠'} ${m.signal.text}`));
    b.append(html('span', { class: 'office-age' }, m.age));
    b.addEventListener('click', () => void loadRun(m.runId));
    li.append(b);
    return li;
  };
  /**
   * @param {string} id
   * @param {import('./office.mjs').OfficeRow[]} list
   */
  const fill = (id, list) => {
    $(`office-${id}`).replaceChildren(...list.map((r) => card(/** @type {import('./office.mjs').CardModel} */ (byId.get(r.run.run_id)))));
    $(`office-${id}-n`).textContent = String(id === 'ended' ? list.length + g.endedMore : list.length);
    $(`office-${id}-box`).hidden = list.length === 0;
  };
  fill('live', g.live);
  fill('idle', g.idle);
  fill('ended', g.ended);
  $('office-count').textContent = String(app.runs.size);
  $('office-empty').hidden = app.runs.size > 0;
  const more = $('office-ended-more');
  more.hidden = g.endedMore === 0;
  more.textContent = `+${g.endedMore} older ended runs are in the Run picker`;
  if (focused) /** @type {HTMLElement | null} */ (document.querySelector(`.office [data-run="${CSS.escape(focused)}"]`))?.focus();
}

// ------------------------------------------------------------------ units

function renderUnits() {
  const v = app.view;
  const rows = unitRows(v.raw, v.units, v.names, v.now, limits(app.config).idleMs);
  $('units-box').hidden = rows.length === 0;
  $('units-count').textContent = String(rows.length);
  const list = $('unit-rows');
  // Rebuild only when the set of units or their agents changes, so focus survives the clock.
  const ids = rows.map((r) => `${r.id}:${r.agents.map((a) => a.name).sort().join(',')}`).join('|');
  if (ids !== app.unitIds) {
    app.unitIds = ids;
    app.unitEls = new Map();
    const active = document.activeElement;
    const keep = active && list.contains(active)
      ? { unit: active.closest('[data-unit]')?.getAttribute('data-unit') ?? '', name: /** @type {HTMLElement} */ (active).dataset.agent ?? '' }
      : null;
    list.replaceChildren(...rows.map((r) => {
      const li = html('li', { class: 'unit-row', 'data-unit': r.id });
      const head = html('div', { class: 'unit-head' });
      const chip = html('span', { class: 'chip' });
      head.append(html('strong', { class: 'unit-tag' }, r.tag), html('span', { class: 'unit-cmd' }, r.cmd), chip);
      const meta = html('span', { class: 'unit-meta' });
      const agents = html('ul', { class: 'unit-agents' });
      /** @type {Map<string, HTMLButtonElement>} */
      const pills = new Map();
      for (const a of r.agents) {
        const b = html('button', { type: 'button', class: 'pill', 'data-agent': a.name });
        b.addEventListener('click', () => select({ kind: 'agent', name: a.name, unit: r.id }));
        pills.set(a.name, b);
        const item = html('li');
        item.append(b);
        agents.append(item);
      }
      li.append(head, meta, agents);
      app.unitEls.set(r.id, { chip, meta, pills });
      return li;
    }));
    if (keep) {
      const els = app.unitEls.get(keep.unit);
      (els?.pills.get(keep.name) ?? els?.pills.values().next().value)?.focus();
    }
  }
  for (const r of rows) {
    const els = app.unitEls.get(r.id);
    if (!els) continue;
    els.chip.className = `chip ${r.status}${r.quiet ? ' quiet' : ''}`;
    els.chip.textContent = `${r.quiet ? QUIET_ICON : STATUS_ICON[r.status]} ${statusText(r.status, r.quiet, r.last_ts ? v.now - Date.parse(r.last_ts) : undefined)}`;
    const dur = r.started ? fmtDuration((r.ended ? Date.parse(r.ended) : v.at) - Date.parse(r.started)) : '–';
    els.meta.textContent = `started by ${r.parent} · ${r.gates.pass} pass · ${r.gates.reject} reject · ${r.errors} errors · ${dur}`;
    for (const a of r.agents) {
      const b = els.pills.get(a.name);
      if (!b) continue;
      b.className = `pill ${a.state}`;
      b.textContent = `${a.name} ${nodeSubline(a, v.at)}`;
      b.setAttribute('aria-label', `${a.name}: ${a.state}, unit ${r.tag}`);
    }
  }
}

function wire() {
  app.seen = parseSeen(localStorage.getItem(SEEN_KEY));
  $('drawer-toggle').addEventListener('click', () => setDrawer(Boolean($('drawer').hidden)));
  $('drawer-close').addEventListener('click', () => setDrawer(false));
  // Escape closes the drawer from anywhere, not only while focus is inside it.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('drawer').hidden) setDrawer(false);
    else if (e.key === 'Escape' && !$('settings').hidden) void setSettings(false);
  });
  $('settings-toggle').addEventListener('click', () => void setSettings(Boolean($('settings').hidden)));
  $('settings-close').addEventListener('click', () => void setSettings(false));
  $('settings-form').addEventListener('submit', (e) => void onSettingsSubmit(e));
  $('fast-buttons').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (b) void onFast(b.dataset.minutes);
  });
  void refreshFastUntil();
  setInterval(() => {
    if ($('settings').hidden) void refreshFastUntil();
  }, 30_000);
  $('mark-seen').addEventListener('click', markSeen);
  // Leaving the tab is a look: what changed while away shows when the owner comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') markSeen();
  });
  addEventListener('pagehide', markSeen);
  $('run-select').addEventListener('change', (e) => {
    const id = /** @type {HTMLSelectElement} */ (e.target).value;
    if (id) void loadRun(id);
  });
  $('scrub').addEventListener('input', (e) => {
    stopPlay();
    setCursor(Number(/** @type {HTMLInputElement} */ (e.target).value));
  });
  $('live').addEventListener('click', () => {
    stopPlay();
    setCursor(null);
  });
  $('play').addEventListener('click', () => (app.playTimer ? stopPlay() : startPlay()));
  $('speed').addEventListener('change', () => {
    if (!app.playTimer) return;
    stopPlay();
    startPlay();
  });
  const form = /** @type {HTMLFormElement} */ ($('threshold-form'));
  form.addEventListener('input', () => {
    const data = new FormData(form);
    const num = (/** @type {string} */ k, /** @type {number} */ d) => {
      const v = Number(data.get(k));
      return Number.isFinite(v) && v > 0 ? v : d;
    };
    app.thresholds = {
      stuckMinutes: num('stuckMinutes', app.thresholds.stuckMinutes),
      rejectRepeat: num('rejectRepeat', app.thresholds.rejectRepeat),
      cacheHitFloor: num('cacheHitFloor', app.thresholds.cacheHitFloor * 100) / 100,
    };
    localStorage.setItem(THRESHOLD_KEY, JSON.stringify(app.thresholds));
    render();
  });
  $('threshold-reset').addEventListener('click', () => {
    localStorage.removeItem(THRESHOLD_KEY);
    loadThresholds();
    render();
  });
  // The clock: durations and stuck alerts move while nothing is written.
  setInterval(() => {
    renderScreen();
    if ($('drawer').hidden) return;
    if (app.cursor === null && app.runId) render();
    else renderOffice(Date.now());
  }, 1000);
}

wire();
connect();
