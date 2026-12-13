// @ts-check
// Names for parents the emitter could not name. When a parent started before
// the run, a link is written with from_agent 'subagent'; the parent's own
// events (same agent_id) carry its real name. Pure.

/**
 * @typedef {import('../shared/state.mjs').MonitorEvent} MonitorEvent
 */

export const PLACEHOLDER = 'subagent';

/**
 * agent_id -> name, first real name wins. A link also names its child
 * through to_agent.
 * @param {MonitorEvent[]} events
 * @returns {Map<string, string>}
 */
export function agentNames(events) {
  /** @type {Map<string, string>} */
  const names = new Map();
  for (const ev of events) {
    if (!ev.agent_id || names.has(ev.agent_id)) continue;
    const name = [ev.agent, ev.type === 'link' ? ev.to_agent : null].find((n) => n && n !== PLACEHOLDER);
    if (name) names.set(ev.agent_id, name);
  }
  return names;
}

/**
 * @param {Map<string, string>} names
 * @param {string | null | undefined} id  undefined: the link is not known yet
 * @param {string | null} written  what the event says
 * @returns {string | null}
 */
function nameOf(names, id, written) {
  if (written && written !== PLACEHOLDER && written !== '?') return written;
  if (id === null) return 'orchestrator';
  const known = id === undefined ? undefined : names.get(id);
  return known ?? written;
}

/**
 * The two ends of a link or handoff, with a placeholder parent named.
 * @param {Map<string, string>} names
 * @param {Record<string, string | null>} links  run.links
 * @param {MonitorEvent} ev
 * @returns {{ from: string | null, to: string | null } | null} null for other types
 */
export function edgeEnds(names, links, ev) {
  const parent = ev.agent_id ? links[ev.agent_id] : undefined;
  if (ev.type === 'link') {
    return { from: nameOf(names, ev.parent_id === undefined ? parent : ev.parent_id, ev.from_agent), to: ev.to_agent ?? ev.agent };
  }
  if (ev.type !== 'handoff') return null;
  if (ev.from_agent === ev.agent && ev.to_agent !== ev.agent) {
    return { from: ev.from_agent, to: nameOf(names, parent, ev.to_agent) };
  }
  return { from: nameOf(names, parent, ev.from_agent), to: ev.to_agent };
}

/**
 * ev.summary with only the placeholder parent replaced. A name that stays
 * unresolved leaves the summary as written.
 * @param {Map<string, string>} names
 * @param {Record<string, string | null>} links
 * @param {MonitorEvent} ev
 * @returns {string}
 */
export function eventText(names, links, ev) {
  const ends = edgeEnds(names, links, ev);
  if (!ends) return ev.summary;
  const { from, to } = ends;
  if (ev.type === 'link') {
    return from && from !== PLACEHOLDER ? ev.summary.replace(/^((?:corrected: )?)subagent started /, (_m, p1) => `${p1}${from} started `) : ev.summary;
  }
  if (ev.from_agent === ev.agent && ev.to_agent !== ev.agent) {
    return to && to !== PLACEHOLDER && to !== '?' ? ev.summary.replace(/ → (?:subagent|\?)$/, () => ` → ${to}`) : ev.summary;
  }
  return from && from !== PLACEHOLDER ? ev.summary.replace(/^subagent → /, () => `${from} → `) : ev.summary;
}

/**
 * Whether the row's text may change as names are learned.
 * @param {MonitorEvent} ev
 * @returns {boolean}
 */
export function needsName(ev) {
  if (ev.type === 'link') return ev.from_agent === PLACEHOLDER;
  if (ev.type === 'handoff') return ev.from_agent === PLACEHOLDER || ev.to_agent === PLACEHOLDER || ev.to_agent === null;
  return false;
}

/**
 * Who started a unit, for its row.
 * @param {Map<string, string>} names
 * @param {Record<string, string | null>} links
 * @param {string} unitId
 * @returns {string}
 */
export function parentLabel(names, links, unitId) {
  const id = links[unitId];
  if (id === undefined) return 'parent not known yet';
  if (id === null) return 'orchestrator';
  return names.get(id) ?? `subagent ${id.slice(0, 8)}`;
}
