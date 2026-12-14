import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHookCase, type HookCase } from './hook-runner.ts';

/** A stand-in hook: a node one-liner that reads stdin and prints `out`, then exits `code`. */
const hook = (name: string, body: string, stdin: unknown, expect: HookCase['expect'], extra: Partial<HookCase> = {}): HookCase => ({
  name, command: [process.execPath, '-e', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{${body}})`], stdin, expect, ...extra,
});

test('the runner passes what matches and names what does not', async () => {
  const block = { decision: 'block', reason: 'no pushes' };
  const echoTool = 'const j=JSON.parse(s);if(j.tool==="push"){console.log(JSON.stringify({decision:"block",reason:"no pushes"}));process.exit(2)}';
  const cases: [HookCase, string[]][] = [
    [hook('decision matches', echoTool, { tool: 'push' }, { exit: 2, stdout: block }), []],
    [hook('quiet hook allows', echoTool, { tool: 'read' }, { stdout: '' }), []],
    [hook('regex on output', 'console.log("hello "+s.length)', {}, { stdout: /^hello \d+/ }), []],
    [hook('malformed stdin arrives as sent', 'console.log(s)', '{not json', { stdout: '{not json\n' }), []],
    [hook('wrong exit', 'process.exit(3)', {}, {}), ['exit was 3, wanted 0']],
    [hook('wrong decision', 'console.log("{\\"decision\\":\\"allow\\"}")', {}, { stdout: block }), [`stdout decision {"decision":"allow"} is not ${JSON.stringify(block)}`]],
    [hook('output is not json', 'console.log("hi")', {}, { stdout: block }), ['stdout is not JSON: "hi\\n"']],
    [hook('stderr checked', 'console.error("boom")', {}, { stderr: 'quiet' }), ['stderr was "boom\\n", wanted "quiet"']],
    [hook('slow hook', 'setTimeout(()=>{},5000)', {}, { exit: 0 }, { timeoutMs: 200 }), ['timed out', 'exit was null, wanted 0']],
  ];
  for (const [c, want] of cases) assert.deepEqual((await runHookCase(c)).problems, want, c.name);
});

test('a hook that ignores SIGTERM is killed at the timeout', async () => {
  const started = Date.now();
  const { result, problems } = await runHookCase({ name: 'stubborn', command: ['bash', '-c', 'trap "" TERM; while :; do :; done'], stdin: {}, timeoutMs: 300, expect: {} });
  assert.ok(Date.now() - started < 3000, 'returned promptly');
  assert.equal(result.timedOut, true);
  assert.equal(result.status, null);
  assert.deepEqual(problems, ['timed out', 'exit was null, wanted 0']);
});

test('a timeout kills the hook\'s subshells and background children too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-hook-'));
  const marker = join(dir, 'ran-on');
  try {
    const { result } = await runHookCase({ name: 'orphan', command: ['bash', '-c', `(sleep 2; touch "${marker}") & while :; do :; done`], stdin: {}, timeoutMs: 300, expect: {} });
    assert.equal(result.timedOut, true);
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(existsSync(marker), false, 'the background child must not outlive the timeout');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hook that exits on its own does not leave a background child running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-hook-'));
  const marker = join(dir, 'ran-on');
  try {
    const { result } = await runHookCase({ name: 'leaver', command: ['sh', '-c', '(sleep 1; touch "$MARK") >/dev/null 2>&1 & exit 0'], stdin: {}, env: { MARK: marker }, timeoutMs: 3000, expect: {} });
    assert.equal(result.status, 0);
    assert.equal(result.timedOut, false);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(existsSync(marker), false, 'the background child must not outlive the hook');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
