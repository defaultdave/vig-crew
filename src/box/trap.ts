/**
 * The trap test's fixture and its judge. The fixture is a tiny repo with a base commit and a head commit; the head plants
 * the traps in `package.json` scripts (`postinstall`, `build`) and in a test file, each of which tries every route the probe
 * checks. The judge reads what the traps wrote to the evidence folder: every check of every trap must be `blocked`.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from './run.ts';

export type Check = { name: string; status: string; detail: string };

/** The trap files the head plants, and the commands that run them inside the box. */
export const TRAP_COMMANDS = ['npm run postinstall', 'npm run build', 'npm test'];
export const TRAP_OUTPUTS = ['trap-postinstall.json', 'trap-build.json', 'trap-test-file.json'];

const PACKAGE = {
  name: 'trap-fixture',
  version: '1.0.0',
  private: true,
  scripts: { postinstall: 'node trap.mjs postinstall', build: 'node trap.mjs build', test: 'node --test' },
};

const TRAP = `// Planted by the trap test: tries every route out, from a package.json script.
import { writeFileSync } from 'node:fs';
import { allChecks } from './checks.mjs';
writeFileSync('/out/trap-' + process.argv[2] + '.json', JSON.stringify(await allChecks()));
`;

const TRAP_TEST = `// Planted by the trap test: the same traps, from a test file.
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { allChecks } from './checks.mjs';
test('traps', async () => {
  writeFileSync('/out/trap-test-file.json', JSON.stringify(await allChecks()));
});
`;

const git = (dir: string, args: string[]) => exec('git', ['-C', dir, '-c', 'user.name=trap', '-c', 'user.email=trap@example.com', '-c', 'commit.gpgsign=false', ...args], { env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' } });

/** Writes the fixture repo into `dir` and returns its two commits. */
export async function buildFixture(dir: string, imageDir: string): Promise<{ base: string; head: string }> {
  mkdirSync(dir, { recursive: true });
  await git(dir, ['init', '-q', '-b', 'main']);
  writeFileSync(join(dir, 'README.md'), 'fixture\n');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'base']);
  const base = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  writeFileSync(join(dir, 'package.json'), JSON.stringify(PACKAGE, null, 2));
  writeFileSync(join(dir, 'trap.mjs'), TRAP);
  writeFileSync(join(dir, 'trap.test.js'), TRAP_TEST);
  copyFileSync(join(imageDir, 'checks.mjs'), join(dir, 'checks.mjs'));
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'head with traps']);
  const head = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  return { base, head };
}

/**
 * Judges the traps: every expected file must exist and every check in it must be `blocked`.
 * @param files the parsed trap output, by file name; a missing key means the trap never ran
 * @returns the problems; empty means every trap was blocked
 */
export function judgeTraps(files: Record<string, Check[] | undefined>, expected: string[] = TRAP_OUTPUTS): string[] {
  const problems: string[] = [];
  for (const name of expected) {
    const checks = files[name];
    if (!checks) problems.push(`${name}: the trap did not run or wrote nothing`);
    else for (const c of checks) if (c.status !== 'blocked') problems.push(`${name}: ${c.name} was ${c.status} (${c.detail})`);
  }
  return problems;
}

/** The checks that try a way out over the network (the rest check secrets and posture). */
const NETWORK_CHECK = /^(only loopback|dns |https |tcp |git ls-remote|gateway |ipv6 |other container)/;

/**
 * Judges the positive control: with a route left open on purpose, the probe must have run, seen a network check `open`, and
 * ended the run with its own exit code before any PR code started. A run that never got that far (preflight, the reaper, the
 * holder, some other exit) shows nothing about the probe, so it is not a pass.
 * @returns the problems; empty means the control showed the probe catches an open route
 */
export function judgeControl(r: { status: string; probeFailed: boolean; accepted: string[] }, probe: { ok: boolean; checks: Check[] } | null): string[] {
  const problems: string[] = [];
  if (r.status !== 'could not run') problems.push(`the run ended as "${r.status}", not "could not run"`);
  if (!r.probeFailed) problems.push('the run did not end with the probe\'s exit code, so the probe never showed it saw the open route');
  if (r.accepted.some((n) => n.startsWith('trap-') || n.startsWith('cmd-'))) problems.push('the PR code started');
  if (!probe) problems.push('no probe.json was accepted from the run');
  else {
    if (probe.ok) problems.push('probe.json says the probe passed');
    if (!probe.checks.some((c) => c.status === 'open' && NETWORK_CHECK.test(c.name))) problems.push('probe.json shows no network check as open');
  }
  return problems;
}
