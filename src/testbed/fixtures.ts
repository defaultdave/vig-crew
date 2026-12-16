/** The fake environment the test-bed tests share: every exec answered in memory, a clock that moves only when slept. */
import assert from 'node:assert/strict';
import { parseSettings } from '../settings.ts';
import type { Env, Result } from './run.ts';

export const LAUNCHER = '/inst/agent-git';
export const settings = parseSettings({
  who: { login: 'Me', agents: [{ login: 'crew-app', repos: ['me/mine'] }] },
  state: { dir: '/state' },
  watch: { repos: ['me/mine', 'me/theirs'], stalledHours: 24 },
  agent: { appConfig: '/c/app.conf', repo: 'me/home', repos: ['me/mine', 'me/theirs'] },
  testbed: { mine: 'me/mine', theirs: 'me/theirs' },
});

type Call = { file: string; args: string[]; cwd?: string };
export type Opts = {
  refs?: string;
  prs?: Record<string, unknown[]>;
  workflows?: Record<string, string>;
  workflowsFail?: boolean;
  /** Overrides what the launcher answers, by its arguments. */
  agent?: (args: string[]) => Partial<Result> | undefined;
  failGit?: string;
  prView?: unknown;
};

export function fake(o: Opts = {}) {
  const calls: Call[] = [];
  const out: string[] = [];
  const files = new Map<string, string>();
  /** What is left in the outbox. */
  const outbox = (): string[] => [...files.keys()].filter((k) => k.startsWith('/state/'));
  const removed: string[] = [];
  const signal: { handler: (() => void) | null } = { handler: null };
  let clock = Date.parse('2026-12-13T00:00:00Z');
  const slept: number[] = [];
  const ok = (stdout = ''): Result => ({ code: 0, stdout, stderr: '' });
  const exec: Env['exec'] = async (file, args, opts) => {
    calls.push({ file, args, ...(opts?.cwd === undefined ? {} : { cwd: opts.cwd }) });
    if (file === LAUNCHER) {
      const made = args[0] === 'pr' ? ok('https://github.com/me/x/pull/12\n') : ok(`ok ${args[0]}\n`);
      return { ...made, ...o.agent?.(args) };
    }
    if (file === 'git') {
      const verb = args.find((a) => ['rev-parse', 'checkout', 'add', 'commit', 'bundle'].includes(a));
      if (verb === o.failGit) return { code: 1, stdout: '', stderr: `${verb} broke` };
      return ok(verb === 'rev-parse' ? 'main\n' : '');
    }
    assert.equal(file, 'gh');
    const [a, b = ''] = args;
    if (a === 'repo') return ok();
    if (a === 'pr' && b === 'list') return ok(JSON.stringify(o.prs?.[args[args.indexOf('--repo') + 1] ?? ''] ?? []));
    if (a === 'pr' && b === 'view') return ok(JSON.stringify(o.prView ?? { author: { login: 'me' }, state: 'OPEN', title: 'mine', baseRefName: 'main' }));
    if (b.includes('matching-refs')) return ok(o.refs ?? '');
    if (b.endsWith('/.github/workflows')) return o.workflowsFail ? { code: 1, stdout: '', stderr: 'HTTP 404' } : ok(Object.keys(o.workflows ?? {}).join('\n'));
    const name = b.split('/').at(-1) ?? '';
    return ok(Buffer.from(o.workflows?.[name] ?? '').toString('base64'));
  };
  const run: Env = {
    settings,
    launcher: LAUNCHER,
    outbox: '/state/agent-outbox',
    exec,
    fs: {
      mkdtemp: () => '/tmp/tb',
      mkdirp: () => undefined,
      write: (p, t) => void files.set(p, t),
      readFile: () => Buffer.from('bundle bytes'),
      remove: (p) => void (files.delete(p), removed.push(p)),
      outboxWrite: (name, data) => void files.set(`/state/agent-outbox/${name}`, String(data)),
    },
    onSignal: (cleanup) => {
      signal.handler = cleanup;
      return () => void (signal.handler = null);
    },
    now: () => new Date(clock),
    sleep: async (ms) => void ((clock += ms), slept.push(ms)),
    print: (t) => void out.push(t),
  };
  const agent = (verb: string): Call[] => calls.filter((c) => c.file === LAUNCHER && c.args[0] === verb);
  return { run, calls, out: () => out.join(''), outbox, removed, agent, signal, slept };
}
