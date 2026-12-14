/**
 * Layer 2 over the monitor's emit hook: payloads in, what it printed and what it recorded out.
 * The monitor's own emit tests cover the pipeline logic; these hold the hook's promise to Claude Code:
 * it prints nothing, exits 0 and never blocks, whatever arrives, and records short summaries only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHookCase } from './hook-runner.ts';

const EMIT = fileURLToPath(new URL('../../tools/monitor/emit/emit.mjs', import.meta.url));
const common = { session_id: 'sess-fixture', cwd: '/work/demo', transcript_path: '/work/none/sess-fixture.jsonl' };
const START = { ...common, hook_event_name: 'UserPromptSubmit', prompt: '/review-pr https://github.com/o/r/pull/9' };

interface Case {
  name: string;
  /** Start a pipeline run first, so the payload lands in one. */
  inRun: boolean;
  stdin: unknown;
  /** [type, summary] of the events recorded after the run's own start. */
  events: [string, string][];
  /** The emitter logs a failure it swallowed. */
  logsError?: boolean;
}

const cases: Case[] = [
  { name: 'a tool call is recorded by tool and file name', inRun: true, stdin: { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/work/demo/notes.txt' } }, events: [['tool_call', 'Read: notes.txt']] },
  { name: 'a permission request shows as waiting, with the program and not its arguments, and decides nothing', inRun: true, stdin: { ...common, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf secret-dir' } }, events: [['waiting', 'permission prompt: Bash: rm']] },
  { name: 'a stop whose transcript is missing still shows the run waiting on the owner, and logs the miss', inRun: true, stdin: { ...common, hook_event_name: 'Stop' }, events: [['waiting', 'turn ended, waiting on you']], logsError: true },
  { name: 'a failed turn is an error', inRun: true, stdin: { ...common, hook_event_name: 'StopFailure', error: 'rate_limit' }, events: [['error', 'turn failed: rate_limit']] },
  { name: 'an unknown event is ignored', inRun: true, stdin: { ...common, hook_event_name: 'SomethingNew' }, events: [] },
  { name: 'a payload with no session is ignored', inRun: true, stdin: { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }, events: [] },
  { name: 'a session outside a pipeline run records nothing', inRun: false, stdin: { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'a.txt' } }, events: [] },
  { name: 'malformed JSON is logged, not fatal', inRun: true, stdin: '{"hook_event_name": "PostToolUse", ', events: [], logsError: true },
  { name: 'an empty payload is ignored', inRun: true, stdin: '', events: [] },
];

for (const c of cases) {
  test(`emit: ${c.name}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crew-emit-'));
    try {
      const env = { VIG_CREW_EVENTS: join(dir, 'events') };
      const hook = { command: [process.execPath, EMIT], env, expect: { exit: 0, stdout: '' } };
      if (c.inRun) assert.deepEqual((await runHookCase({ ...hook, name: 'start', stdin: START })).problems, []);
      const { problems } = await runHookCase({ ...hook, name: c.name, stdin: c.stdin });
      assert.deepEqual(problems, []);
      const events = join(dir, 'events');
      const recorded = existsSync(events)
        ? readdirSync(events).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readFileSync(join(events, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; summary: string }))
        : [];
      assert.deepEqual(recorded.filter((e) => e.type !== 'run_start').map((e) => [e.type, e.summary]), c.events);
      assert.equal(existsSync(join(events, '_emitter-errors.log')), c.logsError === true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
