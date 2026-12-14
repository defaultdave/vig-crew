/**
 * The box runner: preflight, build, one container per run, the label sweep, and the evidence check.
 * Every call to `docker` and `colima` is by absolute path, with a clean environment, aimed at the box VM's own socket.
 * A run ends as `ran`, `timed out` or `could not run`; nothing else is ever reported as a pass.
 */
import { execFile, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { archiveBlockers, type Rev } from './code.ts';
import { checkEvidence, readEvidence, type EvidenceResult } from './evidence.ts';
import { IMAGE, LABEL, PROBE_FAILED, cleanEnv, containerName, holdArgs, holdName, outVolumeArgs, outVolumeName, parseColimaVersion, parseDfAvailKB, reaperScript, runArgs, socketOf, type BoxSettings, type RunOptions } from './args.ts';

export type Result = { code: number; stdout: string; stderr: string };

/** The most of a run's stdout or stderr the runner keeps. The rest is read and dropped, so the code cannot fill this process's memory. */
export const MAX_OUTPUT_BYTES = 1024 * 1024;
/** Appends `chunk` to `text` up to `max` characters; what does not fit is dropped and the end is marked once. */
export function appendCapped(text: string, chunk: string, max = MAX_OUTPUT_BYTES): string {
  if (text.length >= max) return text;
  const room = max - text.length;
  return chunk.length <= room ? text + chunk : `${text}${chunk.slice(0, room)}\n[output cut at ${max} bytes]\n`;
}

/** What exit code 137 (SIGKILL) means: the wall clock, the memory limit, or a kill by the code itself. */
export function killedBy(o: { timedOut: boolean; elapsedMs: number; wallSeconds: number; memoryMB: number; oomKilled: boolean }): { status: 'timed out' | 'could not run'; reason: string } {
  if (o.timedOut) return { status: 'timed out', reason: `the wall clock of ${o.wallSeconds} s ended the run` };
  if (o.oomKilled) return { status: 'could not run', reason: `the run went over the memory limit of ${o.memoryMB} MB and was killed` };
  if (o.elapsedMs >= o.wallSeconds * 1000) return { status: 'timed out', reason: `the wall clock of ${o.wallSeconds} s ended the run` };
  return { status: 'could not run', reason: `the run was killed (exit 137) after ${Math.round(o.elapsedMs / 1000)} s, before the wall clock of ${o.wallSeconds} s, and not by the memory limit` };
}

/** Runs a program to the end; never rejects. A program that cannot start has code 127. */
export function exec(file: string, args: string[], o: { env: Record<string, string>; cwd?: string; timeoutMs?: number; input?: string | Buffer } = { env: {} }): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { env: o.env, cwd: o.cwd, encoding: 'utf8', timeout: o.timeoutMs ?? 300_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 127;
      resolve({ code, stdout, stderr: error !== null && typeof error.code === 'string' ? `${stderr}${error.message}` : stderr });
    });
    if (o.input !== undefined) child.stdin?.end(o.input);
  });
}

/**
 * Chromium's sandbox needs user namespaces and chroot, which Docker's default profile refuses with every capability dropped.
 * A profile, not `--no-sandbox` (see README, "The box"). It is wider than Docker's default, so it goes only to a run that
 * starts Chromium (`seccomp: SECCOMP`), never to the probe, the traps or any other run.
 */
export const SECCOMP = fileURLToPath(new URL('./image/seccomp.json', import.meta.url));

/** The box has not been built, or is not fit to use. The message says what to do. */
export class CouldNotRun extends Error {}

const docker = (box: BoxSettings, args: string[], timeoutMs?: number): Promise<Result> =>
  exec(box.docker, ['-H', socketOf(box), ...args], { env: cleanEnv(box), timeoutMs });

/** Makes the work folder and a Docker config with no credential helpers, so a pull never reaches another VM's helper. */
export function prepareWorkDir(box: BoxSettings): void {
  mkdirSync(join(box.workDir, 'runs'), { recursive: true });
  mkdirSync(join(box.workDir, '.docker-config'), { recursive: true });
  writeFileSync(join(box.workDir, '.docker-config', 'config.json'), '{}');
}

/**
 * Before any run: the VM is up and is the box VM, Colima is the pinned release, and disk is above the floor in the VM and on the host.
 * @throws CouldNotRun with the reason
 */
export async function preflight(box: BoxSettings): Promise<void> {
  prepareWorkDir(box);
  const env = cleanEnv(box);
  const version = await exec(box.colima, ['version'], { env, timeoutMs: 20_000 });
  if (version.code !== 0) throw new CouldNotRun(`colima did not run at ${box.colima}: ${version.stderr.trim()}`);
  const found = parseColimaVersion(version.stdout);
  if (found !== box.colimaVersion) throw new CouldNotRun(`colima is ${found ?? 'unknown'}, the box is proven on ${box.colimaVersion}`);
  const status = await exec(box.colima, ['status', '--profile', box.profile], { env, timeoutMs: 20_000 });
  if (status.code !== 0) throw new CouldNotRun(`the VM is not up: colima start --profile ${box.profile} (see README, "The box")`);
  const info = await docker(box, ['info', '--format', '{{.Name}}'], 30_000);
  if (info.stdout.trim() !== `colima-${box.profile}`) throw new CouldNotRun(`the Docker socket is not the box VM's (it reports ${info.stdout.trim() || 'nothing'})`);
  const df = await exec(box.colima, ['ssh', '--profile', box.profile, '--', 'df', '-Pk', '/var/lib/docker'], { env, timeoutMs: 30_000 });
  const vmKB = parseDfAvailKB(df.stdout);
  const floorKB = box.minFreeDiskGB * 1024 * 1024;
  if (vmKB === null || vmKB < floorKB) throw new CouldNotRun(`free disk in the VM is ${vmKB === null ? 'unknown' : `${Math.floor(vmKB / 1024 / 1024)} GB`}, the floor is ${box.minFreeDiskGB} GB`);
  const fs = statfsSync(box.workDir);
  if (fs.bavail * fs.bsize < box.minFreeDiskGB * 1024 ** 3) throw new CouldNotRun(`free disk on the host is under ${box.minFreeDiskGB} GB`);
  const image = await docker(box, ['image', 'inspect', IMAGE, '--format', '{{.Id}}'], 30_000);
  if (image.code !== 0) throw new CouldNotRun(`the image ${IMAGE} is not built: npm run box -- build`);
}

/** A run is live while its runner keeps touching `alive` in its folder. */
const HEARTBEAT_MS = 2000;
const LIVE_MS = 20_000;
const REAPER_STALE_SECONDS = 10;
const runDirOf = (box: BoxSettings, runId: string): string => join(box.workDir, 'runs', runId);
const isLive = (runDir: string): boolean => {
  try {
    return Date.now() - statSync(join(runDir, 'alive')).mtimeMs < LIVE_MS;
  } catch {
    return false;
  }
};

/** `name run-id` lines from a docker `ls` or `ps` that was asked for `{{.Names}} {{.Label "vig-box.run"}}` (`{{.Name}}` for volumes). */
const pairs = (out: string): [string, string][] => out.split('\n').filter(Boolean).map((l) => l.trim().split(/\s+/) as [string, string]);

/**
 * Clears what earlier runs left: containers and volumes of runs whose runner is no longer alive, and run folders of dead
 * runs more than an hour old. A run that is live (its heartbeat is fresh) is never touched, so two runs can overlap.
 * Returns the container names removed.
 */
export async function sweep(box: BoxSettings): Promise<string[]> {
  // Containers have `.Names`, volumes only `.Name`: the wrong one makes docker fail with no output.
  const format = (field: 'Names' | 'Name'): string => `{{.${field}}} {{.Label "${LABEL}.run"}}`;
  const dead = (run: string): boolean => !run || !isLive(runDirOf(box, run));
  const listed = await docker(box, ['ps', '-a', '--filter', `label=${LABEL}`, '--format', format('Names')]);
  const names = pairs(listed.stdout).filter(([, run]) => dead(run ?? '')).map(([n]) => n);
  if (names.length) await docker(box, ['rm', '-f', ...names]);
  const vols = await docker(box, ['volume', 'ls', '--filter', `label=${LABEL}`, '--format', format('Name')]);
  const deadVols = pairs(vols.stdout).filter(([, run]) => dead(run ?? '')).map(([n]) => n);
  if (deadVols.length) await docker(box, ['volume', 'rm', '-f', ...deadVols]);
  const runs = join(box.workDir, 'runs');
  try {
    for (const d of readdirSync(runs)) {
      const dir = join(runs, d);
      if (!isLive(dir) && Date.now() - statSync(dir).mtimeMs > 3_600_000) rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // no runs folder yet: nothing to clear
  }
  return names;
}

/** Containers carrying the box label (running or not): all of them, or only one run's. */
export async function leftovers(box: BoxSettings, runId?: string): Promise<string[]> {
  const filter = runId ? `label=${LABEL}.run=${runId}` : `label=${LABEL}`;
  const listed = await docker(box, ['ps', '-a', '--filter', filter, '--format', '{{.Names}}']);
  return listed.stdout.split('\n').filter(Boolean);
}

/** True only when `docker inspect` says the object does not exist. A daemon that cannot be reached, or a call that timed out, says nothing. */
export const isAbsent = (r: Result): boolean => r.code !== 0 && /No such (object|container)/i.test(r.stderr);

/** Removes one container and waits until Docker says it no longer exists. False when that is not shown after the wait. */
export async function removeAndConfirm(box: BoxSettings, name: string, wait: { tries: number; delayMs: number } = { tries: 40, delayMs: 500 }): Promise<boolean> {
  for (let i = 0; i < wait.tries; i++) {
    if (i % 10 === 0) await docker(box, ['rm', '-f', name], 30_000);
    if (isAbsent(await docker(box, ['inspect', name], 30_000))) return true;
    await new Promise((r) => setTimeout(r, wait.delayMs));
  }
  return false;
}

/** Starts the reaper inside the box VM; it outlives this process, the host's scheduler and everything the PR can reach. */
async function startReaper(box: BoxSettings, o: { name: string; holder: string; volume: string; heartbeat: string; maxSeconds: number }): Promise<boolean> {
  let script: string;
  try {
    script = reaperScript({ ...o, staleSeconds: REAPER_STALE_SECONDS });
  } catch {
    return false;
  }
  const b64 = Buffer.from(script).toString('base64');
  const command = `nohup setsid sh -c "$(echo ${b64} | base64 -d)" </dev/null >/dev/null 2>&1 &`;
  const r = await exec(box.colima, ['ssh', '--profile', box.profile, '--', 'sh', '-c', command], { env: cleanEnv(box), timeoutMs: 30_000 });
  return r.code === 0;
}

/** Builds the box image from `src/box/image`, in the box VM. */
export async function build(box: BoxSettings, contextDir: string): Promise<Result> {
  prepareWorkDir(box);
  return docker(box, ['build', '--platform', 'linux/arm64', '-t', IMAGE, contextDir], 900_000);
}

export type RunResult = {
  /** `ran`: the entry script finished. `timed out`: the wall clock ended it. `could not run`: preflight or the probe said no. */
  status: 'ran' | 'timed out' | 'could not run';
  reason: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  evidence: EvidenceResult;
  /** True when the run ended with the probe's own exit code: it ran, and found a route open or could not check one. */
  probeFailed: boolean;
  /** The `out` folder, still on the host until the caller removes it. */
  outDir: string;
};

export type BoxRun = Omit<RunOptions, 'runId' | 'inDir' | 'outVolume'> & { tar?: string };

/** The run's own id: time and random bytes, safe in a container name. */
export const newRunId = (): string => `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

/**
 * One run in one container. Preflight and a sweep come first; the container is named for the run, killed at the wall clock
 * plus a grace period, and removed on a signal. The guarantee that it ends even if this process is killed is the reaper in
 * the VM; the in-container `timeout` and the stdin watcher are conveniences, since the code can signal them.
 */
export async function runBox(box: BoxSettings, run: BoxRun): Promise<RunResult> {
  const empty: EvidenceResult = { accepted: [], rejected: [] };
  const base = { stdout: '', stderr: '', exitCode: null, evidence: empty, outDir: '', probeFailed: false };
  try {
    await preflight(box);
  } catch (e) {
    if (e instanceof CouldNotRun) return { ...base, status: 'could not run', reason: e.message };
    throw e;
  }
  await sweep(box);
  const runId = newRunId();
  const runDir = runDirOf(box, runId);
  const inDir = join(runDir, 'in');
  const outDir = join(runDir, 'out');
  mkdirSync(inDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  // The exporter's user is not the host user: it must be able to write here. Only the box's own script ever does.
  chmodSync(outDir, 0o777);
  const heartbeat = join(runDir, 'alive');
  const beat = (): void => writeFileSync(heartbeat, String(Date.now()));
  beat();
  const beating = setInterval(beat, HEARTBEAT_MS);
  try {
    return await runLive(box, run, { runId, runDir, inDir, outDir, heartbeat });
  } finally {
    clearInterval(beating);
  }
}

async function runLive(box: BoxSettings, run: BoxRun, p: { runId: string; runDir: string; inDir: string; outDir: string; heartbeat: string }): Promise<RunResult> {
  const { runId, inDir, outDir } = p;
  const empty: EvidenceResult = { accepted: [], rejected: [] };
  const none = { stdout: '', stderr: '', exitCode: null, evidence: empty, outDir, probeFailed: false };
  if (run.tar) copyFileSync(run.tar, join(inDir, 'code.tar'));
  const name = containerName(runId);
  const volume = outVolumeName(runId);
  const cleanUp = async (): Promise<void> => {
    const left = await leftovers(box, runId);
    if (left.length) await docker(box, ['rm', '-f', ...left], 30_000);
    await docker(box, ['volume', 'rm', '-f', volume], 30_000);
  };
  const holder = holdName(runId);
  const created = await docker(box, outVolumeArgs(runId), 30_000);
  if (created.code !== 0) return { ...none, status: 'could not run', reason: `the evidence volume was not created: ${created.stderr.trim()}` };
  // The reaper comes first, so a runner that dies at any later point has a reaper that will clear what it started.
  // It also covers the wall clock and a grace period, and time for the copy-out.
  const reaped = await startReaper(box, { name, holder, volume, heartbeat: p.heartbeat, maxSeconds: run.wallSeconds + 45 });
  if (!reaped) {
    await cleanUp();
    return { ...none, status: 'could not run', reason: 'the reaper could not be started in the box VM, so no run is allowed' };
  }
  // The holder keeps the tmpfs volume mounted for as long as the run and its copy-out take.
  const held = await docker(box, holdArgs(box, { runId, exportDir: outDir, seconds: run.wallSeconds + 120 }), 60_000);
  if (held.code !== 0) {
    await cleanUp();
    return { ...none, status: 'could not run', reason: `the evidence holder did not start: ${held.stderr.trim().split('\n').at(-1) ?? ''}` };
  }
  const args = runArgs(box, { ...run, runId, inDir, outVolume: volume });
  const kill = (): void => void exec(box.docker, ['-H', socketOf(box), 'rm', '-f', name], { env: cleanEnv(box), timeoutMs: 30_000 });
  const onSignal = (): void => {
    kill();
    setTimeout(() => process.exit(143), 3000).unref();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  let timedOut = false;
  const startedAt = Date.now();
  const out = await new Promise<Result>((resolve) => {
    const child = spawn(box.docker, ['-H', socketOf(box), ...args], { env: cleanEnv(box), stdio: ['pipe', 'pipe', 'pipe'] });
    // Never written to and never closed: the entry script ends the container when this pipe closes (a killed runner).
    // That is a convenience. The guarantee is the reaper in the VM, which PR code cannot signal.
    child.stdin.on('error', () => undefined);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout = appendCapped(stdout, d.toString())));
    child.stderr.on('data', (d: Buffer) => (stderr = appendCapped(stderr, d.toString())));
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, (run.wallSeconds + 15) * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
  process.removeListener('SIGTERM', onSignal);
  process.removeListener('SIGINT', onSignal);
  const elapsedMs = Date.now() - startedAt;
  // The container is not `--rm`, so what the kernel did to it can still be read here.
  const oomKilled = out.code === 137 && !timedOut ? (await docker(box, ['inspect', '-f', '{{.State.OOMKilled}}', name], 30_000)).stdout.trim() === 'true' : false;
  // The PR's container must be gone, and known to be gone, before anything it wrote is looked at.
  const gone = await removeAndConfirm(box, name);
  const shown = { stdout: out.stdout, stderr: out.stderr, exitCode: out.code, evidence: empty, outDir, probeFailed: out.code === PROBE_FAILED };
  if (!gone) return { ...shown, status: 'could not run', reason: 'the container could not be removed, so its evidence is not read' };
  const copied = await docker(box, ['exec', holder, 'node', '/box/export.mjs'], 90_000);
  await cleanUp();
  if (copied.code !== 0) return { ...shown, status: 'could not run', reason: `the evidence could not be copied out: ${copied.stderr.trim().split('\n').at(-1) ?? ''}` };
  const evidence = checkEvidence(outDir);
  try {
    const report = JSON.parse(copied.stdout.trim().split('\n').at(-1) ?? '{}') as { skipped?: { name: string; reason: string }[] };
    for (const s of report.skipped ?? []) evidence.rejected.push({ name: String(s.name), reason: String(s.reason) });
  } catch {
    // no report: the host's own check above still stands
  }
  shown.evidence = evidence;
  // 137 is a SIGKILL: `timeout -s KILL` at the wall clock, the memory limit, or the code killing the entry script.
  if (out.code === 137 || timedOut) return { ...shown, ...killedBy({ timedOut, elapsedMs, wallSeconds: run.wallSeconds, memoryMB: box.memoryMB, oomKilled }) };
  if (out.code === PROBE_FAILED) return { ...shown, status: 'could not run', reason: 'the probe found a route open or could not check one' };
  if (out.code !== 0) return { ...shown, status: 'could not run', reason: `the container ended with code ${out.code}: ${out.stderr.trim().split('\n').at(-1) ?? ''}` };
  return { ...shown, status: 'ran', reason: '' };
}

/** Reads what the archive needs to know about one revision: every `.gitattributes` in the tree (git archive honours them all). */
export async function readRev(repo: string, rev: string): Promise<Rev> {
  const env = { PATH: '/usr/bin:/bin:/opt/homebrew/bin' };
  const tree = await exec('git', ['-C', repo, 'ls-tree', '-r', '-z', rev], { env });
  const entries = tree.stdout.split('\0').filter(Boolean);
  const paths = entries.map((e) => e.slice(e.indexOf('\t') + 1)).filter((p) => p === '.gitattributes' || p.endsWith('/.gitattributes'));
  const gitattributes: Record<string, string> = {};
  for (const path of paths) {
    const shown = await exec('git', ['-C', repo, 'show', `${rev}:${path}`], { env });
    if (shown.code === 0) gitattributes[path] = shown.stdout;
  }
  return { gitattributes, hasSubmodule: entries.some((e) => e.startsWith('160000 ')) };
}

/**
 * Writes `git archive` of `rev` to `file`. A repo that cannot be archived honestly is refused with the reasons.
 * @throws CouldNotRun
 */
export async function archive(repo: string, base: string, head: string, file: string): Promise<void> {
  const blockers = archiveBlockers(await readRev(repo, base), await readRev(repo, head));
  if (blockers.length) throw new CouldNotRun(`could not run from a tarball: ${blockers.join(', ')}`);
  mkdirSync(dirname(file), { recursive: true });
  const r = await exec('git', ['-C', repo, 'archive', '--format=tar', '-o', file, head], { env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' } });
  if (r.code !== 0) throw new CouldNotRun(`git archive failed: ${r.stderr.trim()}`);
}

/** The container's probe result, when the evidence check accepted a `probe.json`. */
export function readProbe(outDir: string, evidence: EvidenceResult): { ok: boolean; checks: { name: string; status: string; detail: string }[] } | null {
  try {
    const text = readEvidence(outDir, evidence, 'probe.json');
    return text === null ? null : (JSON.parse(text) as { ok: boolean; checks: { name: string; status: string; detail: string }[] });
  } catch {
    return null;
  }
}
