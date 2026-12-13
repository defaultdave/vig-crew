/**
 * `npm run names`: fails when a tracked file, a commit message on this branch, or a line any of its commits added holds a forbidden term.
 * `--pre-push` (the git hook) checks what the push sends instead, read from stdin.
 * Exit 0 clean, 1 a finding or a named list that cannot be read. It says where, never what.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { scan, type Finding } from './check.ts';
import { listPath, loadTerms } from './list.ts';
import { parsePushes, scanAdded } from './range.ts';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const refExists = (ref: string): boolean => { try { git('rev-parse', '--verify', '--quiet', ref); return true; } catch { return false; } };

/** Commits on this branch and not on the base: `--base`, else `origin/main`, else `main`, else every commit. */
function commitRange(base: string | undefined): string {
  if (base && !refExists(base)) throw new Error(`base ${JSON.stringify(base)} is not a known commit`);
  const from = base ?? ['origin/main', 'main'].find(refExists);
  return from ? `${from}..HEAD` : 'HEAD';
}

/** Messages and added lines of every commit in `range`. */
function scanCommits(range: string, terms: readonly string[]): Finding[] {
  const found: Finding[] = [];
  for (const entry of git('log', '--format=%H%x00%B%x01', range).split('\x01')) {
    const [sha, body] = entry.trim().split('\0');
    if (sha && body) found.push(...scan(body, `commit ${sha.slice(0, 10)}`, terms));
  }
  found.push(...scanAdded(git('log', '-p', '--no-ext-diff', '--no-color', '--unified=0', '--format=%x01%H', range), terms));
  return found;
}

function main(): number {
  const { values } = parseArgs({ options: { list: { type: 'string' }, base: { type: 'string' }, 'pre-push': { type: 'boolean' } } });
  const path = listPath(values.list, process.env);
  let terms: string[] = [];
  if (path) {
    try {
      terms = loadTerms(path);
    } catch (e) {
      console.error(`names: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  const findings: Finding[] = [];
  try {
    if (values['pre-push']) {
      // What is being pushed, not what is checked out: each pushed commit, its message and the lines it adds.
      const fallback = ['origin/main', 'main'].find(refExists);
      for (const { localSha, remoteSha } of parsePushes(readFileSync(0, 'utf8'))) {
        const from = remoteSha && refExists(remoteSha) ? remoteSha : fallback;
        findings.push(...scanCommits(from ? `${from}..${localSha}` : localSha, terms));
      }
    } else {
      for (const file of git('ls-files', '-z').split('\0').filter(Boolean)) {
        let text: string;
        try { text = readFileSync(file, 'utf8'); } catch { continue; } // deleted in the working tree
        if (text.includes('\0')) continue; // binary
        findings.push(...scan(text, file, terms));
      }
      findings.push(...scanCommits(commitRange(values.base), terms));
    }
  } catch (e) {
    console.error(`names: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  for (const f of findings) console.error(`names: ${f.where}:${f.line}: ${f.rule}`);
  console.log(path ? `names: private list loaded (${terms.length} terms)` : 'names: private list not loaded, generic patterns only');
  if (findings.length) console.error(`names: ${findings.length} finding${findings.length === 1 ? '' : 's'}`);
  return findings.length ? 1 : 0;
}

process.exitCode = main();
