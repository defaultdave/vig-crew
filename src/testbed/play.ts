/**
 * `play <scenario>` and `check <scenario> <run>` (issue 90).
 *
 * `play` clones both test-bed repos into a private temp folder, then carries out a scenario's steps at their times
 * (real time, or `--fast`), each through the installed `agent-git` as the App, and prints after each step what the desk,
 * the Mac notification and chat should show. Like `up`, the owner's own `gh` only reads, and everything made is on a
 * branch under the test bed's prefix, so `down` cleans it up. `check` reads the poll's event log and says, per expected
 * event, whether it was seen.
 */
import { agentGitOk, commitAndPush, gh, git, openPrs, prefixOf, prNumberIn, testbedOf, workflowWarnings, outboxName, type Bench, type Env } from './run.ts';
import { branchOf, bodyOf, checkEvents, expectLines, SCENARIOS, titleOf, type CheckRow, type Scenario, type Step } from './scenario.ts';
import type { Plan, RepoRole } from './cases.ts';
import type { PollEvent } from '../poll/types.ts';

const MINUTE = 60_000;

const scenarioOf = (name: string, n: number): Scenario => {
  const make = Object.hasOwn(SCENARIOS, name) ? SCENARIOS[name] : undefined;
  if (!make) throw new Error(`no such scenario: ${name}; there is ${Object.keys(SCENARIOS).join(', ')}`);
  return make(n);
};

/** The next free run number: one past the highest `<prefix>testbed-<scenario>-<n>-…` branch in either repo. */
async function nextRun(env: Env, name: string, repos: string[]): Promise<number> {
  const used: number[] = [];
  for (const repo of repos) {
    const out = await gh(env, ['api', `repos/${repo}/git/matching-refs/heads/${prefixOf(env)}${name}-`, '--paginate', '--jq', '.[].ref']);
    for (const l of out.split('\n')) {
      const ref = l.trim().replace(/^refs\/heads\//, '');
      const m = ref.startsWith(`${prefixOf(env)}${name}-`) ? /^(\d+)-/.exec(ref.slice(`${prefixOf(env)}${name}-`.length)) : null;
      if (m?.[1] !== undefined) used.push(Number(m[1]));
    }
  }
  return Math.max(0, ...used) + 1;
}

/** What a scenario does in one repo, in the shape `workflowWarnings` reads. */
function planFor(s: Scenario, role: RepoRole, n: number, prefix: string): Plan {
  const parts = s.parts.filter((p) => p.role === role && p.id !== 'yours');
  const steps = s.steps.filter((st) => parts.some((p) => p.id === st.action.part));
  const branches = parts.map((p) => ({ name: branchOf(prefix, n, p.id), files: steps.flatMap((st) => (st.action.kind === 'open' || st.action.kind === 'push') && st.action.part === p.id ? [st.action.file] : []) }));
  const first = branches[0];
  return {
    branches,
    pr: first ? { head: first.name, base: null, title: titleOf(n, parts[0]?.id ?? ''), body: '', reviewers: [] } : null,
    comment: steps.some((st) => st.action.kind === 'comment') ? 'x' : null,
    review: steps.some((st) => st.action.kind === 'request-changes') ? { event: 'request-changes', body: 'x' } : null,
  };
}

const clock = (d: Date): string => d.toISOString().slice(11, 16);

/**
 * `play <scenario> [--fast] [--pr <number>]`.
 * @param pr your own open PR in the `mine` repo, for the step where the App requests changes; without it that step is skipped
 * @returns 0 when every step ran
 * @throws when a step fails; what was made is left for `down`
 */
export async function play(name: string, o: { fast: boolean; pr: number | null }, env: Env): Promise<number> {
  const tb = testbedOf(env);
  const owner = env.settings.who.login;
  const prefix = prefixOf(env);
  scenarioOf(name, 0);
  if (o.pr !== null) {
    const info: unknown = JSON.parse(await gh(env, ['pr', 'view', String(o.pr), '--repo', tb.mine, '--json', 'author,state']));
    const { author, state } = info as { author?: { login?: string }; state?: string };
    if (author?.login?.toLowerCase() !== owner.toLowerCase() || state !== 'OPEN') throw new Error(`PR #${o.pr} in ${tb.mine} must be open and opened by ${owner}`);
  }
  const n = await nextRun(env, name, [tb.mine, tb.theirs]);
  const s = scenarioOf(name, n);
  const written: string[] = [];
  const outboxFile = (stem: string, ext: string, text: string | Buffer): string => {
    const file = outboxName(stem, ext);
    env.fs.outboxWrite(file, text);
    written.push(`${env.outbox}/${file}`);
    return file;
  };
  const tmp = env.fs.mkdtemp();
  const cleanup = (): void => {
    for (const p of written.splice(0)) env.fs.remove(p);
    env.fs.remove(tmp);
  };
  const stopListening = env.onSignal(cleanup);
  try {
    const benches = {} as Record<RepoRole, Bench>;
    for (const role of ['mine', 'theirs'] as const) {
      const clone = `${tmp}/${role}`;
      await gh(env, ['repo', 'clone', tb[role], clone, '--', '--quiet', '--no-tags', '--single-branch']);
      const base = (await git(env, clone, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      benches[role] = { repo: tb[role], clone, tmp, base, outboxFile };
      for (const line of await workflowWarnings(env, tb[role], planFor(s, role, n, prefix), base)) env.print(`${line}\n`);
    }
    const chat = env.settings.alerts.chat !== null;
    const start = env.now().getTime();
    const end = s.steps.at(-1)?.at[o.fast ? 'fast' : 'real'] ?? 0;
    env.print(`Run ${n} of "${s.id}" starts ${clock(new Date(start))} UTC and ends near ${clock(new Date(start + end * MINUTE))} UTC.\n`);
    env.print(o.fast ? 'Fast: turn on the monitor\'s fast poll first, or alerts trail the steps by a poll interval.\n' : `${chat ? 'To see chat, lock the Mac or leave it idle for' : 'Chat is not set up; the Mac notification and the desk are checked. Idle threshold:'} ${env.settings.alerts.idleMinutes} minutes during the run.\n`);
    const numbers = new Map<string, number>();
    if (o.pr !== null) numbers.set('yours', o.pr);
    let k = 0;
    try {
      for (const step of s.steps) {
        k++;
        const wait = start + step.at[o.fast ? 'fast' : 'real'] * MINUTE - env.now().getTime();
        if (wait > 0) await env.sleep(wait);
        const head = `[${clock(env.now())}] ${k}/${s.steps.length} ${step.say}`;
        if (step.action.kind === 'request-changes' && o.pr === null) {
          env.print(`${head}: skipped, no --pr\n`);
          continue;
        }
        await act(env, s, step, n, prefix, benches, numbers, owner);
        const part = s.parts.find((p) => p.id === step.action.part);
        const repo = part?.role === 'theirs' ? tb.theirs : tb.mine;
        const number = numbers.get(step.action.part);
        const subject = `${repo}#${number ?? '?'} ${step.action.part === 'yours' ? '<your PR>' : titleOf(n, step.action.part)}`;
        env.print(`${head}\n`);
        for (const line of expectLines(step, { subject, idleMinutes: env.settings.alerts.idleMinutes, chat, stalledHours: env.settings.watch.stalledHours })) env.print(`  ${line}\n`);
      }
    } catch (e) {
      env.print('Stopped part way: run `npm run testbed -- down` to close and delete what was made.\n');
      throw e;
    }
    env.print(`Done. Check the event log with \`npm run testbed -- check ${s.id} ${n}${o.pr === null ? '' : ` --pr ${o.pr}`}\`; once more after ${env.settings.watch.stalledHours} hours for "stalled". \`down\` cleans up.\n`);
    return 0;
  } finally {
    stopListening();
    cleanup();
  }
}

/** One step through agent-git. PR numbers are kept by part, as agent-git printed them. */
async function act(env: Env, s: Scenario, step: Step, n: number, prefix: string, benches: Record<RepoRole, Bench>, numbers: Map<string, number>, owner: string): Promise<void> {
  const a = step.action;
  const part = s.parts.find((p) => p.id === a.part);
  if (!part) throw new Error(`step names no part of the scenario: ${a.part}`);
  const b = benches[part.role];
  const numberOf = (): string => {
    const got = numbers.get(a.part);
    if (got === undefined) throw new Error(`no PR number for ${a.part}: its PR was not opened`);
    return String(got);
  };
  const branch = branchOf(prefix, n, a.part);
  if (a.kind === 'open') {
    let base = b.base;
    if (a.baseFile) {
      base = branchOf(prefix, n, a.part, '-base');
      await commitAndPush(env, b, base, [a.baseFile], `${titleOf(n, a.part)}, base`, b.base);
    }
    await commitAndPush(env, b, branch, [a.file], titleOf(n, a.part), b.base);
    const body = b.outboxFile(`testbed-day-${n}-${a.part}-body`, 'md', bodyOf(n, a.part));
    const out = await agentGitOk(env, ['pr', base, titleOf(n, a.part), '--head', branch, '--body-file', body, '--repo', b.repo, ...(part.askOwner ? ['--reviewer', owner] : [])]);
    const number = prNumberIn(out);
    if (number === null) throw new Error(`the PR for ${a.part} was opened but its number could not be read`);
    numbers.set(a.part, number);
  } else if (a.kind === 'push') {
    await commitAndPush(env, b, branch, [a.file], a.message, null);
  } else if (a.kind === 'comment') {
    await agentGitOk(env, ['pr-comment', numberOf(), '--body-file', b.outboxFile(`testbed-day-${n}-${a.part}-comment`, 'md', a.body), '--repo', b.repo]);
  } else if (a.kind === 'request-changes') {
    await agentGitOk(env, ['review', numberOf(), '--event', 'request-changes', '--body-file', b.outboxFile(`testbed-day-${n}-yours-review`, 'md', a.body), '--repo', b.repo]);
  } else {
    await agentGitOk(env, ['pr-close', numberOf(), '--repo', b.repo]);
  }
}

/**
 * `check <scenario> <run> [--pr <number>]`: per expected event, seen in the log or not.
 * @param events the poll's event log
 * @returns 0 when nothing due is missing, 1 otherwise
 */
export async function check(name: string, n: number, pr: number | null, events: PollEvent[], env: Env): Promise<number> {
  const tb = testbedOf(env);
  const s = scenarioOf(name, n);
  let stalledDue: Date | null = null;
  try {
    const quiet = (await openPrs(env, tb.mine)).find((p) => p.title === titleOf(n, 'quiet'));
    if (quiet) stalledDue = new Date(Date.parse(quiet.updatedAt) + env.settings.watch.stalledHours * 3_600_000);
  } catch (e) {
    env.print(`(could not look for the quiet PR: ${e instanceof Error ? e.message : String(e)})\n`);
  }
  const rows: CheckRow[] = checkEvents(s, n, events, { mine: tb.mine, theirs: tb.theirs, yours: pr, now: env.now(), stalledDue });
  for (const r of rows) env.print(`${r.result.padEnd(8)} ${r.part.padEnd(9)} ${r.type}${r.at ? ` at ${r.at}` : ''}${r.result === 'not due' && stalledDue ? ` (due from ${stalledDue.toISOString()})` : ''}\n`);
  return rows.some((r) => r.result === 'missing') ? 1 : 0;
}
