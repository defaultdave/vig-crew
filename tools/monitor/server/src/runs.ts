// In-memory store of runs: each run's events in arrival order and its folded
// state. Events are de-duplicated by event_id. Beyond `maxRuns`, the run with
// the oldest activity is dropped.

import { MAIN, applyEvent, emptyRun, foldUnits, stepUnits, summarize } from '../../shared/state.mjs';
import type { RunState, RunSummary, MonitorEvent } from '../../shared/state.mjs';

interface Entry {
  file: string;
  events: MonitorEvent[];
  ids: Set<string>;
  state: RunState;
  /** Per-unit states (see foldUnits), kept up to date with each event. */
  units: Record<string, RunState>;
}

/** What `add` did with one event. */
export type AddResult = { kind: 'added'; event: MonitorEvent; evicted: { run_id: string; file: string }[] } | { kind: 'duplicate' };

/** The run store. */
export interface Store {
  add(file: string, event: MonitorEvent): AddResult;
  /** Drops every run read from `file` (it is being re-read). */
  resetFile(file: string): string[];
  list(now?: number): RunSummary[];
  get(runId: string): { state: RunState; units: Record<string, RunState>; events: MonitorEvent[] } | null;
  summary(runId: string, now?: number): RunSummary | null;
  /** Whether `p` is the verdict_ref of an event in the store. */
  knowsVerdict(p: string): boolean;
  stats(): { runs: number; events: number };
}

/**
 * Narrows a parsed log line to a v1 event; anything else is rejected.
 * @param value the parsed JSON
 * @returns the event, or null
 */
export function asEvent(value: unknown): MonitorEvent | null {
  if (!value || typeof value !== 'object') return null;
  const e = value as Record<string, unknown>;
  if (e.v !== 1 || typeof e.run_id !== 'string' || typeof e.event_id !== 'string' || typeof e.type !== 'string' || typeof e.ts !== 'string') return null;
  return value as MonitorEvent;
}

/**
 * @param maxRuns runs kept in memory
 * @param idleMs  no event for this long reads as idle
 * @param endMs   no event for this long reads as ended (quiet); summaries only, state stays raw
 * @returns an empty store
 */
export function createStore(maxRuns: number, idleMs: number, endMs = Infinity): Store {
  const runs = new Map<string, Entry>();
  const verdictRefs = new Map<string, number>();

  const drop = (runId: string): void => {
    const entry = runs.get(runId);
    if (!entry) return;
    for (const ev of entry.events) {
      if (!ev.verdict_ref) continue;
      const n = (verdictRefs.get(ev.verdict_ref) ?? 1) - 1;
      if (n > 0) verdictRefs.set(ev.verdict_ref, n);
      else verdictRefs.delete(ev.verdict_ref);
    }
    runs.delete(runId);
  };

  const lastActivity = (e: Entry): number => Date.parse(e.state.last_ts ?? '') || 0;

  return {
    add(file, event) {
      let entry = runs.get(event.run_id);
      if (entry?.ids.has(event.event_id)) return { kind: 'duplicate' };
      if (!entry) {
        entry = { file, events: [], ids: new Set(), state: emptyRun(event.run_id), units: { [MAIN]: emptyRun(event.run_id) } };
        runs.set(event.run_id, entry);
      }
      entry.events.push(event);
      entry.ids.add(event.event_id);
      entry.state = applyEvent(entry.state, event);
      // A link or unit can move earlier events into a unit: refold those.
      entry.units = event.type === 'link' || event.type === 'unit' ? foldUnits(entry.state, entry.events) : stepUnits(entry.units, entry.state, event);
      if (event.verdict_ref) verdictRefs.set(event.verdict_ref, (verdictRefs.get(event.verdict_ref) ?? 0) + 1);

      const evicted: { run_id: string; file: string }[] = [];
      while (runs.size > maxRuns) {
        const oldest = [...runs.values()].filter((e) => e !== entry).sort((a, b) => lastActivity(a) - lastActivity(b))[0];
        if (!oldest) break;
        evicted.push({ run_id: oldest.state.run_id, file: oldest.file });
        drop(oldest.state.run_id);
      }
      return { kind: 'added', event, evicted };
    },
    resetFile(file) {
      const ids = [...runs.values()].filter((e) => e.file === file).map((e) => e.state.run_id);
      ids.forEach(drop);
      return ids;
    },
    list(now = Date.now()) {
      return [...runs.values()]
        .map((e) => summarize(e.state, now, idleMs, e.units, endMs))
        .sort((a, b) => (b.last_ts ?? '').localeCompare(a.last_ts ?? ''));
    },
    get(runId) {
      const e = runs.get(runId);
      return e ? { state: e.state, units: e.units, events: e.events } : null;
    },
    summary(runId, now = Date.now()) {
      const e = runs.get(runId);
      return e ? summarize(e.state, now, idleMs, e.units, endMs) : null;
    },
    knowsVerdict: (p) => verdictRefs.has(p),
    stats: () => ({ runs: runs.size, events: [...runs.values()].reduce((n, e) => n + e.events.length, 0) }),
  };
}
