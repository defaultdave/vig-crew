import { scan, type Finding } from './check.ts';

const ZEROS = /^0+$/;

/** Lines `git push` gives a pre-push hook: `<local ref> <local sha> <remote ref> <remote sha>`. */
export type Push = { localSha: string; remoteSha: string | null };

/** The pushes that add commits: a deleted ref (all-zero local sha) has nothing to check; a new ref has no remote sha. */
export function parsePushes(stdin: string): Push[] {
  const out: Push[] = [];
  for (const line of stdin.split('\n')) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (localSha && !ZEROS.test(localSha)) out.push({ localSha, remoteSha: remoteSha && !ZEROS.test(remoteSha) ? remoteSha : null });
  }
  return out;
}

/**
 * Findings in the lines that `git log -p --format=%x01%H --unified=0` shows as added, by commit.
 * A line a later commit removes again is still found: it was in history.
 */
export function scanAdded(log: string, terms: readonly string[] = []): Finding[] {
  const found: Finding[] = [];
  for (const entry of log.split('\x01').slice(1)) {
    const [sha = '', ...lines] = entry.split('\n');
    let path = '';
    let at = 0;
    for (const line of lines) {
      if (line.startsWith('+++ ')) path = line.slice(4).replace(/^b\//, '');
      else if (line.startsWith('@@')) at = Number(/\+(\d+)/.exec(line)?.[1] ?? 1) - 1;
      else if (line.startsWith('+')) {
        at += 1;
        for (const f of scan(line.slice(1), `commit ${sha.slice(0, 10)} ${path}`, terms)) found.push({ ...f, line: at });
      }
    }
  }
  return found;
}
