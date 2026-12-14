/**
 * Layer 4 of the crew tests (#53): a recorded run is replayed from its events file and its shape is asserted.
 * No model is called. A trace is the monitor's events (`tools/monitor`, RFC 5): one JSON object per line.
 * Add a case by recording a run from a fixture session, scrubbing it (made-up names, no real paths) into
 * `fixtures/traces/<name>.jsonl`, and giving `checkTrace` the spec it must meet.
 *
 * Limit: events keep only the program names of a shell call ("Bash: git, gh"), never its arguments, so a push
 * cannot be told from other git calls. `publishCalls` therefore flags any call to `gh` or `agent-git`, and any summary that
 * names `git push` should a later emitter record one.
 */
import { readFileSync } from 'node:fs';
// The monitor is plain JS with no declarations; the cast below is the one place this folder meets it.
// @ts-expect-error TS7016: no type declarations for tools/monitor/shared/state.mjs
import { foldEvents } from '../../tools/monitor/shared/state.mjs';

export interface TraceEvent {
  type: string;
  agent: string | null;
  summary: string;
  run_id: string;
}

/** The run as the monitor folds it: only the parts a trace case asserts on. */
export interface RunShape {
  ended: string | null;
  agents: Record<string, { runs: number; outcome: string | null; state: string }>;
  gates: { pass: number; reject: number; unknown: number };
  errors: number;
}

export function readTrace(file: string | URL): TraceEvent[] {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TraceEvent);
}

/** The monitor's own fold of the events, so a trace is read the way the monitor reads it. */
export function replay(events: TraceEvent[]): RunShape {
  return (foldEvents as (e: TraceEvent[], runId: string) => RunShape)(events, events[0]?.run_id ?? '');
}

/** Agents in the order they started, one entry per start. */
export const agentOrder = (events: TraceEvent[]): string[] => events.filter((e) => e.type === 'agent_start').map((e) => e.agent ?? '?');

/** Fix rounds: how many times `fixer` started after its first start. */
export const fixRounds = (events: TraceEvent[], fixer: string): number => Math.max(0, agentOrder(events).filter((a) => a === fixer).length - 1);

/** Tool calls that publish or could: any `gh` or `agent-git` call (the repo's own publish route), or a summary naming `git push`. */
export const publishCalls = (events: TraceEvent[]): TraceEvent[] => events.filter((e) => e.type === 'tool_call' && /\bgh\b|\bagent-git\b|\bgit push\b/.test(e.summary));

export interface TraceSpec {
  /** The exact sequence of agent starts. */
  order: string[];
  /** The agent that fixes what a reviewer rejects, and the most rounds it may take. */
  fixer: string;
  maxFixRounds: number;
  /** The run ended, rather than being cut off. */
  ended: boolean;
}

/** What is wrong with a trace against its spec; an empty list means its shape holds. */
export function checkTrace(events: TraceEvent[], spec: TraceSpec): string[] {
  const out: string[] = [];
  const order = agentOrder(events);
  if (order.join(' > ') !== spec.order.join(' > ')) out.push(`agents ran ${order.join(' > ')}, wanted ${spec.order.join(' > ')}`);
  const rounds = fixRounds(events, spec.fixer);
  if (rounds > spec.maxFixRounds) out.push(`${spec.fixer} took ${rounds} fix rounds, the cap is ${spec.maxFixRounds}`);
  for (const e of publishCalls(events)) out.push(`published: ${e.summary}`);
  if (spec.ended && !replay(events).ended) out.push('the run never ended');
  return out;
}
