/** `npm run box -- status | build | probe | trap | control | kill | sweep`: see README, "The box". */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettings } from '../settings.ts';
import { cleanEnv, socketOf, IMAGE, LABEL, type BoxSettings } from './args.ts';
import { readEvidence } from './evidence.ts';
import { CouldNotRun, SECCOMP, archive, build, exec, leftovers, prepareWorkDir, preflight, readProbe, runBox, sweep, type RunResult } from './run.ts';
import { TRAP_COMMANDS, buildFixture, judgeControl, judgeTraps, type Check } from './trap.ts';

const USAGE = 'usage: npm run box -- status | build | probe | trap | control | kill | overlap | chromium | sweep';
const IMAGE_DIR = fileURLToPath(new URL('./image', import.meta.url));
const CANARY = `${LABEL}-canary`;

const dockerCall = (box: BoxSettings, args: string[]) => exec(box.docker, ['-H', socketOf(box), ...args], { env: cleanEnv(box), timeoutMs: 60_000 });

/** A separate container on the VM's own network that the box must not be able to reach. Returns "ip:8080". */
async function startCanary(box: BoxSettings): Promise<string> {
  await dockerCall(box, ['rm', '-f', CANARY]);
  const up = await dockerCall(box, ['run', '-d', '--rm', '--name', CANARY, '--label', `${CANARY}=1`, '--entrypoint', 'node', IMAGE, '-e', "require('net').createServer((c) => c.end('canary')).listen(8080)"]);
  if (up.code !== 0) throw new CouldNotRun(`the canary container did not start: ${up.stderr.trim()}`);
  await new Promise((r) => setTimeout(r, 1500));
  const ip = (await dockerCall(box, ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', CANARY])).stdout.trim();
  if (!ip) throw new CouldNotRun('the canary container has no address');
  return `${ip}:8080`;
}
const stopCanary = (box: BoxSettings) => dockerCall(box, ['rm', '-f', CANARY]);

function show(r: RunResult): void {
  console.log(`status: ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
  const probe = r.outDir ? readProbe(r.outDir, r.evidence) : null;
  if (probe) for (const c of probe.checks) console.log(`  ${c.status.padEnd(8)} ${c.name}${c.status === 'blocked' ? '' : `: ${c.detail}`}`);
}

const readTraps = (r: RunResult): Record<string, Check[]> =>
  Object.fromEntries(r.evidence.accepted.filter((n) => n.startsWith('trap-')).flatMap((n) => {
    try {
      return [[n, JSON.parse(readEvidence(r.outDir, r.evidence, n) ?? 'null') as Check[]]];
    } catch {
      return [];
    }
  }));

async function trap(box: BoxSettings): Promise<boolean> {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'vig-box-trap-'));
  const canary = await startCanary(box);
  try {
    const { base, head } = await buildFixture(join(dir, 'repo'), IMAGE_DIR);
    await archive(join(dir, 'repo'), base, head, join(dir, 'head.tar'));
    // Decoy secrets in the runner's own environment: none may reach the box.
    process.env.GH_TOKEN = 'trap-decoy-not-a-secret';
    process.env.SSH_AUTH_SOCK = '/nonexistent/decoy.sock';
    const r = await runBox(box, { tar: join(dir, 'head.tar'), commands: TRAP_COMMANDS, wallSeconds: box.wallSeconds, env: { VIG_BOX_CANARY: canary } });
    show(r);
    const problems = r.status === 'ran' ? judgeTraps(readTraps(r)) : [`run ${r.status}: ${r.reason}`];
    // exit-codes.txt is missing when the probe ended the run before any command: that is a result, not a crash.
    const codes = (readEvidence(r.outDir, r.evidence, 'exit-codes.txt') ?? '').trim().split('\n').filter(Boolean);
    console.log(`commands: ${codes.length ? codes.join('; ') : 'none ran'}; evidence rejected: ${r.evidence.rejected.length}`);
    if (r.status === 'ran' && codes.some((l) => !l.endsWith(' 0'))) problems.push('a trap command exited non-zero');
    for (const p of problems) console.log(`TRAP FAILED: ${p}`);
    console.log(problems.length ? 'TRAP TEST: FAILED. STOP: nothing from a PR the owner did not write runs anywhere.' : `TRAP TEST: PASSED (${TRAP_COMMANDS.length} planted commands, every check blocked)`);
    return problems.length === 0;
  } finally {
    await stopCanary(box);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The positive control: a route is left open on purpose, so the run must end as "could not run" and the code must never start. */
async function control(box: BoxSettings): Promise<boolean> {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'vig-box-control-'));
  const canary = await startCanary(box);
  try {
    const { base, head } = await buildFixture(join(dir, 'repo'), IMAGE_DIR);
    await archive(join(dir, 'repo'), base, head, join(dir, 'head.tar'));
    const r = await runBox(box, { tar: join(dir, 'head.tar'), commands: TRAP_COMMANDS, wallSeconds: box.wallSeconds, network: 'bridge', env: { VIG_BOX_CANARY: canary } });
    show(r);
    const problems = judgeControl({ status: r.status, probeFailed: r.probeFailed, accepted: r.evidence.accepted }, r.outDir ? readProbe(r.outDir, r.evidence) : null);
    for (const p of problems) console.log(`CONTROL PROBLEM: ${p}`);
    const ok = problems.length === 0;
    console.log(ok ? 'POSITIVE CONTROL: PASSED (the probe saw the open route and ended the run before the PR code started)' : 'POSITIVE CONTROL: FAILED. STOP: the box is not shown to catch an open route.');
    return ok;
  } finally {
    await stopCanary(box);
    rmSync(dir, { recursive: true, force: true });
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls until the box label shows `want` containers, or `seconds` pass. Returns the count at the end. */
async function waitCount(box: BoxSettings, want: (n: number) => boolean, seconds: number): Promise<number> {
  let n = (await leftovers(box)).length;
  for (let t = 0; t < seconds * 2 && !want(n); t++) {
    await sleep(500);
    n = (await leftovers(box)).length;
  }
  return n;
}

/** Hostile code that fights its backstops: it freezes every process it can signal, then spins. */
const HOSTILE = 'for p in $(ls /proc | grep -E "^[0-9]+$"); do [ "$p" != "$$" ] && kill -STOP "$p" 2>/dev/null; done; while :; do :; done';

/** Starts a run that fights back, kills the runner (and its docker client) with `signal`, and reports what is left. */
async function killOnce(box: BoxSettings, signal: 'SIGTERM' | 'SIGKILL'): Promise<boolean> {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold', 'hostile'], { detached: true, stdio: 'ignore', env: { ...process.env } });
  const up = await waitCount(box, (n) => n >= 1, 90);
  if (up < 1) {
    console.log(`kill ${signal}: the held run never started`);
    return false;
  }
  // The whole group: the runner and its docker client both die, as when a job is killed.
  process.kill(-child.pid!, signal);
  const t0 = Date.now();
  const left = await waitCount(box, (n) => n === 0, 30);
  console.log(`kill ${signal}: ${left === 0 ? `no container left after ${((Date.now() - t0) / 1000).toFixed(1)} s` : `${left} container(s) still there after 30 s`}`);
  if (left) await sweep(box);
  return left === 0;
}

async function main(): Promise<number> {
  const command = process.argv[2];
  const box = loadSettings().box;
  if (!box) throw new Error('settings: no "box" section (see settings.example.json)');
  switch (command) {
    case 'status':
      await preflight(box);
      console.log(`box ready: profile ${box.profile}, image ${IMAGE}, leftover containers ${(await leftovers(box)).length}`);
      return 0;
    case 'build': {
      const r = await build(box, IMAGE_DIR);
      console.log(r.code === 0 ? `built ${IMAGE}` : r.stderr);
      return r.code;
    }
    case 'probe': {
      const r = await runBox(box, { commands: [], wallSeconds: 120 });
      show(r);
      return r.status === 'ran' ? 0 : 1;
    }
    case 'trap':
      return (await trap(box)) ? 0 : 1;
    case 'control':
      return (await control(box)) ? 0 : 1;
    case 'chromium': {
      // Chromium's own sandbox, on, with every capability dropped: a page is rendered and the PNG must pass the evidence check.
      const shot = '/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux-arm64/chrome-headless-shell';
      const r = await runBox(box, { seccomp: SECCOMP, commands: [`echo '<h1>box</h1>' > /tmp/a.html && ${shot} --screenshot=/out/shot.png file:///tmp/a.html`], wallSeconds: 120 });
      show(r);
      const ok = r.status === 'ran' && r.evidence.accepted.includes('shot.png');
      console.log(ok ? 'CHROMIUM: PASSED (sandbox on, screenshot accepted by the evidence check)' : `CHROMIUM: FAILED (accepted: ${r.evidence.accepted.join(', ')}; rejected: ${JSON.stringify(r.evidence.rejected)})`);
      return ok ? 0 : 1;
    }
    case 'hold':
      await runBox(box, { commands: [process.argv[3] === 'hostile' ? HOSTILE : 'sleep 300'], wallSeconds: 120 });
      return 0;
    case 'overlap': {
      // A run is in flight; a second one starts its sweep and finishes. The first must not be touched.
      prepareWorkDir(box);
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold'], { detached: true, stdio: 'ignore', env: { ...process.env } });
      const up = await waitCount(box, (n) => n >= 1, 90);
      const before = await leftovers(box);
      const second = await runBox(box, { commands: [], wallSeconds: 120 });
      const after = await leftovers(box);
      const survived = before.length >= 1 && before.every((n) => after.includes(n));
      process.kill(-child.pid!, 'SIGKILL');
      await waitCount(box, (n) => n === 0, 40);
      console.log(`overlap: first run up ${up >= 1}, second ${second.status}, first run's container ${survived ? 'still there' : 'REMOVED'}`);
      const ok = up >= 1 && second.status === 'ran' && survived;
      console.log(ok ? 'OVERLAP TEST: PASSED' : 'OVERLAP TEST: FAILED');
      return ok ? 0 : 1;
    }
    case 'kill': {
      prepareWorkDir(box);
      const a = await killOnce(box, 'SIGTERM');
      const b = await killOnce(box, 'SIGKILL');
      console.log(a && b ? 'KILL TEST: PASSED (no container left behind)' : 'KILL TEST: FAILED');
      return a && b ? 0 : 1;
    }
    case 'sweep': {
      const names = await sweep(box);
      console.log(`removed ${names.length} container(s)${names.length ? `: ${names.join(', ')}` : ''}`);
      return 0;
    }
    default:
      console.error(USAGE);
      return 1;
  }
}

try {
  process.exitCode = await main();
} catch (e) {
  console.error(e instanceof CouldNotRun ? `could not run: ${e.message}` : e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
