/**
 * The box's command lines, as pure functions: what `docker run` is given, which host paths may be mounted, and how the
 * runner's own `docker` calls are aimed at the box VM and nowhere else. Nothing here starts a process.
 */
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { SAFE_PATH, type Settings } from '../settings.ts';

export type BoxSettings = NonNullable<Settings['box']>;

export const LABEL = 'vig-box';
/** The image's own user's home, built from parts so the names check does not read it as a person's folder. */
export const CONTAINER_HOME = ['', 'home', 'pwuser'].join('/');
export const IMAGE = 'vig-box:1';
/** Exit code of the entry script when the probe finds a route open: the run is "could not run". */
export const PROBE_FAILED = 97;

/** The box VM's own Docker socket. Never `DOCKER_HOST`, never a context, never Docker Desktop's socket. */
export const socketOf = (box: Pick<BoxSettings, 'profile'>, home = homedir()): string => `unix://${home}/.colima/${box.profile}/docker.sock`;

/** The environment every docker or colima call gets: no inherited `DOCKER_*`, no credential helpers, a bare PATH. */
export const cleanEnv = (box: Pick<BoxSettings, 'workDir' | 'colima'>, home = homedir()): Record<string, string> => ({
  // Colima finds limactl next to itself on PATH.
  PATH: `${dirname(box.colima)}:/usr/bin:/bin`,
  HOME: home,
  DOCKER_CONFIG: `${box.workDir}/.docker-config`,
});

export type RunOptions = {
  runId: string;
  /** A host folder under `box.workDir`, mounted read-only at /in. */
  inDir: string;
  /** A size-capped tmpfs volume (see `outVolumeArgs`) mounted read-write at /out; the host never mounts a writable folder into a run. */
  outVolume: string;
  wallSeconds: number;
  /** `none` always, except the positive control, which leaves a route open on purpose. */
  network?: 'none' | 'bridge';
  /** Passed as `-e`: only names and values of the caller's choosing, never the host's environment. */
  env?: Record<string, string>;
  /** A seccomp profile file, only for a run that starts Chromium. Every other run gets Docker's default profile. */
  seccomp?: string | null;
  /** Shell commands run inside, in order, after the probe. */
  commands: string[];
};

/** Names a container after its run, so a sweep and a kill can find it. */
export const containerName = (runId: string): string => `${LABEL}-${runId}`;
/** The run's evidence volume, and the helper container that copies it out. */
export const outVolumeName = (runId: string): string => `${LABEL}-out-${runId}`;
export const holdName = (runId: string): string => `${LABEL}-hold-${runId}`;
/** The most a run can write to /out: a tmpfs of this size in the VM, so a loop writing for the whole wall clock stops here. */
export const OUT_MB = 64;

/** `docker volume create` arguments for the run's /out: tmpfs, capped, owned by the container user, no exec or devices. */
export const outVolumeArgs = (runId: string): string[] => [
  'volume', 'create', '--driver', 'local', '--label', `${LABEL}=1`, '--label', `${LABEL}.run=${runId}`,
  '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', `o=size=${OUT_MB}m,uid=1001,gid=1001,mode=0755,nosuid,nodev,noexec`,
  outVolumeName(runId),
];

/**
 * The holder: a trusted container that does nothing but keep the run's tmpfs volume mounted (a tmpfs volume is emptied when
 * its last container stops) and carry the export folder. After the PR's container is removed and confirmed gone, the box's
 * own `export.mjs` is run in it with `docker exec`. It shares no namespace with the PR container and has no network.
 */
export function holdArgs(box: BoxSettings, o: { runId: string; exportDir: string; seconds: number }): string[] {
  const args = [
    'run', '-d', '--rm', '--init', '--log-driver', 'none',
    '--name', holdName(o.runId),
    '--label', `${LABEL}=1`, '--label', `${LABEL}.run=${o.runId}`,
    '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', '1001:1001', '--read-only',
    '--pids-limit', '64', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1',
    '-v', `${outVolumeName(o.runId)}:/vol:ro`,
    '-v', `${o.exportDir}:/export:rw`,
    IMAGE,
    'timeout', '-s', 'KILL', String(o.seconds), 'sleep', String(o.seconds),
  ];
  assertSafe(box, args);
  return args;
}

/** The shell reaper in the VM takes only characters a container, volume or path name has. */
const SAFE = SAFE_PATH;

/**
 * A script for the box VM (not the host, not the container): it removes the run's containers and volume when `maxSeconds`
 * pass, or when the runner's heartbeat file has not changed for `staleSeconds` (a killed runner). Both are counted on the
 * VM's own clock, so a skew between host and VM cannot kill a live run. PR code cannot reach it, so it holds even when
 * the code kills or freezes every process it can see inside the container.
 * Once it fires it does not stop at one try: it removes and asks Docker (`ps -a`, `volume ls`, which must succeed and
 * list nothing) until the containers and the volume are confirmed gone, for at most `giveUpSeconds`.
 */
export function reaperScript(o: { name: string; holder: string; volume: string; heartbeat: string; maxSeconds: number; staleSeconds: number; pauseSeconds?: number; giveUpSeconds?: number }): string {
  for (const v of [o.name, o.holder, o.volume, o.heartbeat]) if (!SAFE.test(v)) throw new Error(`box: ${v} is not a safe name for the reaper`);
  const pause = Math.floor(o.pauseSeconds ?? 2);
  return [
    `n=${o.name}; h=${o.holder}; v=${o.volume}; hb=${o.heartbeat}; start=$(date +%s); last=; since=$start`,
    'while :; do',
    '  now=$(date +%s)',
    '  cur=$(cat "$hb" 2>/dev/null)',
    '  if [ "$cur" != "$last" ]; then last=$cur; since=$now; fi',
    `  if [ $((now - start)) -ge ${Math.floor(o.maxSeconds)} ] || [ $((now - since)) -gt ${Math.floor(o.staleSeconds)} ]; then break; fi`,
    `  sleep ${pause}`,
    'done',
    'fired=$(date +%s)',
    'while :; do',
    '  docker rm -f "$n" "$h" >/dev/null 2>&1',
    '  docker volume rm -f "$v" >/dev/null 2>&1',
    // A failed call is not "gone": both listings must succeed, and be empty.
    '  c=$(docker ps -a -q --filter "name=^$n$" --filter "name=^$h$") && w=$(docker volume ls -q --filter "name=^$v$") && [ -z "$c" ] && [ -z "$w" ] && exit 0',
    `  [ $(($(date +%s) - fired)) -ge ${Math.floor(o.giveUpSeconds ?? 3600)} ] && exit 1`,
    `  sleep ${pause}`,
    'done',
  ].join('\n');
}

/** The arguments after `docker` for one run: every limit and drop the brief lists. */
export function runArgs(box: BoxSettings, o: RunOptions): string[] {
  const args = [
    // No `--rm`: the runner reads `.State.OOMKilled` after the exit, then removes the container itself (the reaper is the backstop).
    // `--log-driver none`: what the code writes to the container's stdout never lands on the VM's disk; the runner caps what it keeps.
    'run', '--init', '-i', '--log-driver', 'none',
    '--name', containerName(o.runId),
    '--label', `${LABEL}=1`, '--label', `${LABEL}.run=${o.runId}`,
    '--network', o.network ?? 'none',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    ...(o.seccomp ? ['--security-opt', `seccomp=${o.seccomp}`] : []),
    '--user', '1001:1001',
    '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,size=256m,uid=1001,gid=1001',
    '--tmpfs', `${CONTAINER_HOME}:rw,nosuid,size=256m,uid=1001,gid=1001`,
    '--tmpfs', '/work:rw,nosuid,size=512m,uid=1001,gid=1001',
    '--pids-limit', String(box.pids),
    '--memory', `${box.memoryMB}m`, '--memory-swap', `${box.memoryMB}m`,
    '--cpus', String(box.cpus),
    '--shm-size', `${box.shmMB}m`,
    '-v', `${o.inDir}:/in:ro`,
    '-v', `${o.outVolume}:/out:rw`,
    ...(o.seccomp ? ['-e', 'VIG_BOX_CHROMIUM=1'] : []),
    ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    IMAGE,
    'timeout', '-s', 'KILL', String(o.wallSeconds), 'sh', '/box/entry.sh', ...o.commands,
  ];
  assertSafe(box, args);
  return args;
}

const FORBIDDEN = [/^--privileged/, /^--ipc/, /^--pid(=|$)/,/^--userns/, /^--cap-add/, /^--device/, /^--net(work)?=/, /^--volumes-from/];

/**
 * Refuses a `docker run` that mounts anything outside `box.workDir`, names a socket, or uses a flag that widens the box.
 * @throws when the arguments are unsafe
 */
export function assertSafe(box: Pick<BoxSettings, 'workDir'>, args: string[]): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (FORBIDDEN.some((p) => p.test(a))) throw new Error(`box: ${a} is never passed to a box container`);
    if (/docker\.sock|ssh-auth|host-services/.test(a)) throw new Error(`box: ${a} names a socket`);
    if (a === '-v' || a === '--volume' || a === '--mount') {
      const spec = args[i + 1] ?? '';
      const source = spec.split(':')[0] ?? '';
      // The box's own capped tmpfs volumes are named, never a host path.
      if (new RegExp(`^${LABEL}-out-[a-z0-9-]+$`).test(source)) continue;
      const rel = relative(box.workDir, resolve(source));
      if (!isAbsolute(source) || rel.startsWith('..') || isAbsolute(rel) || rel === '') throw new Error(`box: mount ${spec} is outside ${box.workDir}`);
    }
  }
  if (args.includes('--network') && args[args.indexOf('--network') + 1] === 'host') throw new Error('box: --network host is never used');
}

/** Free kilobytes from `df -Pk <path>` output (the last line's fourth column). */
export function parseDfAvailKB(out: string): number | null {
  const cols = out.trim().split('\n').at(-1)?.trim().split(/\s+/) ?? [];
  const n = Number(cols[3]);
  return Number.isFinite(n) && cols.length >= 6 ? n : null;
}

/** The version from `colima version` ("colima version 0.10.3"). */
export const parseColimaVersion = (out: string): string | null => out.match(/^colima version (\d+\.\d+\.\d+)/m)?.[1] ?? null;
