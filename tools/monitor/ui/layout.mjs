// @ts-check
// Where each agent sits on the graph. Columns are pipeline stages, left to
// right. The pipeline's own agents have fixed slots and are always drawn;
// any other agent gets the next free row in its stage's column, in order of
// first appearance, so a node never moves once placed. Positions come from a
// run's full event list (not the replay cursor), so replay does not move them.

/** Column titles, by stage (index 7 is agents with no stage). */
export const COLUMNS = ['Orchestrator', 'Assess', 'Implement', 'Verify', 'Commit', 'Review + QA', 'Complete', 'Other'];
const OTHER_COL = 7;

/** The pipeline's agents: [name, column]. Order within a column is row order. */
export const FIXED_NODES = /** @type {const} */ ([
  ['orchestrator', 0],
  ['tech-pm', 1],
  ['senior', 2],
  ['verify', 3],
  ['pr-manager', 4],
  ['review', 5],
  ['qa', 5],
  ['spec-compliance', 5],
  ['a11y-audit', 5],
  ['perf-check', 5],
  ['architecture-audit', 5],
  ['pipeline', 6],
]);

/** Shorter names for long agent types (the tooltip keeps the full name). */
const LABELS = /** @type {Record<string, string>} */ ({
  'architecture-audit': 'architecture',
  'spec-compliance': 'spec',
  'a11y-audit': 'a11y',
  'perf-check': 'perf',
  'critical-thinker': 'critical',
  'claude-code-guide': 'cc-guide',
  'general-purpose': 'general',
});

/** Node and grid sizes in SVG units. */
export const GEOM = { left: 12, top: 52, colW: 158, nodeW: 140, nodeH: 50, rowH: 62, bottom: 14 };

/**
 * @typedef {object} NodeBox
 * @property {string} name
 * @property {string} label
 * @property {number} col
 * @property {number} row
 * @property {number} x
 * @property {number} y
 * @property {boolean} fixed
 */

/** @param {string} name */
export const labelOf = (name) => LABELS[name] ?? name;

/**
 * Agents in order of first appearance, with the stage of their first event.
 * @param {{ agent: string | null, stage: number | null }[]} events
 * @returns {{ name: string, stage: number | null }[]}
 */
export function agentsInOrder(events) {
  const seen = new Map();
  for (const ev of events) if (ev.agent && !seen.has(ev.agent)) seen.set(ev.agent, ev.stage);
  return [...seen].map(([name, stage]) => ({ name, stage }));
}

/**
 * Positions for every node, and the size of the drawing.
 * @param {{ agent: string | null, stage: number | null }[]} events the run's full event list
 * @returns {{ nodes: NodeBox[], width: number, height: number }}
 */
export function layoutNodes(events) {
  const rows = COLUMNS.map(() => 0);
  /** @type {NodeBox[]} */
  const nodes = [];
  const place = (/** @type {string} */ name, /** @type {number} */ col, /** @type {boolean} */ fixed) => {
    const row = rows[col]++;
    nodes.push({ name, label: labelOf(name), col, row, x: GEOM.left + col * GEOM.colW, y: GEOM.top + row * GEOM.rowH, fixed });
  };
  for (const [name, col] of FIXED_NODES) place(name, col, true);
  /** @type {Set<string>} */
  const fixedNames = new Set(FIXED_NODES.map(([n]) => n));
  for (const { name, stage } of agentsInOrder(events)) {
    if (fixedNames.has(name)) continue;
    place(name, stage !== null && stage >= 0 && stage < OTHER_COL ? stage : OTHER_COL, false);
  }
  const maxRows = Math.max(...rows);
  return {
    nodes,
    width: GEOM.left * 2 + COLUMNS.length * GEOM.colW - (GEOM.colW - GEOM.nodeW),
    height: GEOM.top + maxRows * GEOM.rowH - (GEOM.rowH - GEOM.nodeH) + GEOM.bottom,
  };
}

/**
 * The SVG path a handoff travels: from the orchestrator out to an agent (or
 * the reverse), else straight between two agents.
 * @param {NodeBox} from
 * @param {NodeBox} to
 * @returns {string}
 */
export function edgePath(from, to) {
  const mid = (/** @type {NodeBox} */ n) => n.y + GEOM.nodeH / 2;
  if (from.col === to.col) {
    const x = from.x + GEOM.nodeW / 2;
    const [y1, y2] = from.row < to.row ? [from.y + GEOM.nodeH, to.y] : [from.y, to.y + GEOM.nodeH];
    return `M ${x} ${y1} L ${x} ${y2}`;
  }
  const leftToRight = from.col < to.col;
  const x1 = leftToRight ? from.x + GEOM.nodeW : from.x;
  const x2 = leftToRight ? to.x : to.x + GEOM.nodeW;
  const bend = Math.min(80, Math.abs(x2 - x1) / 2) * (leftToRight ? 1 : -1);
  return `M ${x1} ${mid(from)} C ${x1 + bend} ${mid(from)}, ${x2 - bend} ${mid(to)}, ${x2} ${mid(to)}`;
}
