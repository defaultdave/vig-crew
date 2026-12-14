/**
 * Layer 2 of the crew tests (#53): run a hook command with a fixture on stdin and compare what it did with what was expected.
 * A hook takes JSON on stdin and answers with an exit code and, often, a decision on stdout; no model is involved.
 * Reusable for guards as they move in: give the command, the fixture, and the expected exit and output.
 */
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

export interface HookExpect {
  /** Exit status. Default 0. */
  exit?: number;
  /** An exact string, a pattern, or an object that the printed JSON must equal. Left out: not checked. */
  stdout?: string | RegExp | object;
  /** An exact string or a pattern. Left out: not checked. */
  stderr?: string | RegExp;
}

export interface HookCase {
  name: string;
  /** Program and arguments, run without a shell. */
  command: string[];
  /** An object is sent as JSON; a string is sent as it is, which is how a malformed payload is tried. */
  stdin: unknown;
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  expect: HookExpect;
}

export interface HookResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Runs the hook in its own process group. At the timeout, and again when the hook exits on its own, the whole group is killed, so a subshell or a background child does not run on after the hook is judged.
 */
export function runHook(c: Pick<HookCase, 'command' | 'stdin' | 'env' | 'cwd' | 'timeoutMs'>): Promise<HookResult> {
  const [program, ...args] = c.command;
  if (!program) throw new Error('hook case has an empty command');
  const input = typeof c.stdin === 'string' ? c.stdin : JSON.stringify(c.stdin);
  return new Promise((resolve) => {
    const child = spawn(program, args, { env: { ...process.env, ...c.env }, cwd: c.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.stdin.on('error', () => {});
    child.on('error', (e) => (spawnError = e.message));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, c.timeoutMs ?? 10_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      // The hook is done; anything it left running in its group goes with it. ESRCH means the group is already empty.
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') spawnError ||= `could not kill the hook's process group: ${(e as Error).message}`;
      }
      resolve({ status: timedOut ? null : code, stdout, stderr: stderr || spawnError, timedOut });
    });
    child.stdin.end(input);
  });
}

const textProblem = (label: string, got: string, want: string | RegExp): string | null => {
  if (typeof want === 'string') return got === want ? null : `${label} was ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`;
  return want.test(got) ? null : `${label} ${JSON.stringify(got)} does not match ${want}`;
};

/** What differs between a result and its expectation; an empty list means the hook did as expected. */
export function problems(result: HookResult, expect: HookExpect): string[] {
  const out: string[] = [];
  if (result.timedOut) out.push('timed out');
  const exit = expect.exit ?? 0;
  if (result.status !== exit) out.push(`exit was ${result.status}, wanted ${exit}`);
  const { stdout } = expect;
  if (stdout !== undefined && typeof stdout !== 'string' && !(stdout instanceof RegExp)) {
    try {
      if (!isDeepStrictEqual(JSON.parse(result.stdout), stdout)) out.push(`stdout decision ${result.stdout.trim()} is not ${JSON.stringify(stdout)}`);
    } catch {
      out.push(`stdout is not JSON: ${JSON.stringify(result.stdout)}`);
    }
  } else if (stdout !== undefined) {
    const p = textProblem('stdout', result.stdout, stdout);
    if (p) out.push(p);
  }
  if (expect.stderr !== undefined) {
    const p = textProblem('stderr', result.stderr, expect.stderr);
    if (p) out.push(p);
  }
  return out;
}

/** Runs a case and returns what differed, with the result for any further assertion. */
export async function runHookCase(c: HookCase): Promise<{ result: HookResult; problems: string[] }> {
  const result = await runHook(c);
  return { result, problems: problems(result, c.expect) };
}
