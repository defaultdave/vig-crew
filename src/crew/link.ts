/**
 * The link command (`npm run crew -- link`): install the crew's pieces into a folder by symlink.
 * `planLink` only looks; `applyPlan` changes the folder. Content is never printed, only counts of differing lines.
 * Agents are the first kind; skills and hooks join as rows of `KINDS` with the same shape.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** What kinds of piece exist: the folder in `crew/`, which files in it count, and where the default target is. */
const KINDS = [{ dir: 'agents', accepts: (name: string) => name.endsWith('.md'), defaultTarget: () => join(homedir(), '.claude', 'agents') }] as const;

export const BACKUP_SUFFIX = '.pre-crew';

export type Action =
  | 'link' // nothing there: create the link
  | 'linked' // already the link we would make
  | 'replace' // a regular file with the same content: keep it as a backup, then link
  | 'differs' // a regular file with other content: refused
  | 'elsewhere' // a link to somewhere else, or a link that does not resolve: refused
  | 'blocked'; // a folder or anything else, or a backup already in the way: refused

export interface Step {
  /** File name in the target folder. */
  name: string;
  /** Absolute path of the crew file the link points to. */
  source: string;
  /** Absolute path of the link in the target folder. */
  dest: string;
  action: Action;
  /** One line for the printed plan. */
  note: string;
}

export interface Plan {
  /** Folder the steps act in: the target with links resolved. */
  folder: string;
  /** A line to print first when the target is a link to somewhere, else null. */
  resolvedNote: string | null;
  /** Set when crew/ is in a linked worktree: links made from there would dangle once it is removed. Nothing is applied then. */
  worktree: string | null;
  /** Set when the whole target is refused; there are no steps then. */
  refusal: string | null;
  steps: Step[];
}

/** Lines in each text that the other does not have in the same order (a longest common subsequence over lines), as counts. */
export function differingLines(a: string, b: string): { onlyInTarget: number; onlyInCrew: number } {
  const x = a.split('\n');
  const y = b.split('\n');
  let prev: number[] = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const row: number[] = [0];
    for (let j = 1; j <= y.length; j++) row[j] = x[i - 1] === y[j - 1] ? (prev[j - 1] ?? 0) + 1 : Math.max(prev[j] ?? 0, row[j - 1] ?? 0);
    prev = row;
  }
  const common = prev[y.length] ?? 0;
  return { onlyInTarget: x.length - common, onlyInCrew: y.length - common };
}

const isInside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** Every piece in `crewDir`, as `{ name, source }`, in name order. */
export function listPieces(crewDir: string): { name: string; source: string }[] {
  const out: { name: string; source: string }[] = [];
  for (const kind of KINDS) {
    const dir = join(crewDir, kind.dir);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) if (kind.accepts(name)) out.push({ name, source: resolve(dir, name) });
  }
  return out;
}

export const defaultTarget = (): string => KINDS[0].defaultTarget();

function stepFor(name: string, source: string, folder: string): Step {
  const dest = join(folder, name);
  const base = { name, source, dest };
  let st;
  try {
    st = lstatSync(dest);
  } catch {
    return { ...base, action: 'link', note: `create link ${dest} -> ${source}` };
  }
  if (st.isSymbolicLink()) {
    let same = false;
    try {
      same = realpathSync(dest) === realpathSync(source);
    } catch {
      // a link that does not resolve is not ours
    }
    return same
      ? { ...base, action: 'linked', note: 'already linked' }
      : { ...base, action: 'elsewhere', note: `refused: a link to ${resolve(folder, readlinkSync(dest))}, not to the crew file` };
  }
  if (!st.isFile()) return { ...base, action: 'blocked', note: 'refused: not a regular file' };
  const have = readFileSync(dest);
  const want = readFileSync(source);
  if (!have.equals(want)) {
    const d = differingLines(have.toString('utf8'), want.toString('utf8'));
    return { ...base, action: 'differs', note: `refused: content differs (${d.onlyInTarget} line${d.onlyInTarget === 1 ? '' : 's'} only in the target file, ${d.onlyInCrew} only in the crew copy)` };
  }
  if (existsSync(dest + BACKUP_SUFFIX) || isLink(dest + BACKUP_SUFFIX)) return { ...base, action: 'blocked', note: `refused: ${name + BACKUP_SUFFIX} already exists, so the backup would overwrite it` };
  return { ...base, action: 'replace', note: `identical to the crew copy: keep it as ${name + BACKUP_SUFFIX}, then link` };
}

const isLink = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

const git = (cwd: string, ...args: string[]): string | null => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

/**
 * The checkout that owns `crewDir`: its own top folder, the main checkout when it is a linked worktree (found through git's common dir),
 * and whether it is a linked worktree. Outside a git repo the folder above `crewDir` is the root and it is not a worktree.
 */
export function repoRoots(crewDir: string): { own: string; main: string; linkedWorktree: boolean } {
  const own = realpathSync(dirname(crewDir));
  const gitDir = git(crewDir, 'rev-parse', '--git-dir');
  const common = git(crewDir, 'rev-parse', '--git-common-dir');
  if (gitDir === null || common === null) return { own, main: own, linkedWorktree: false };
  const commonAbs = realpathSync(resolve(crewDir, common));
  const main = basename(commonAbs) === '.git' ? dirname(commonAbs) : commonAbs;
  return { own, main, linkedWorktree: realpathSync(resolve(crewDir, gitDir)) !== commonAbs };
}

/** Look at the target and say what linking would do for each piece. Changes nothing. */
export function planLink(opts: { crewDir: string; target: string }): Plan {
  const crewDir = resolve(opts.crewDir);
  const roots = repoRoots(crewDir);
  const target = resolve(opts.target);
  const worktree = roots.linkedWorktree ? `${roots.own} is a linked worktree of ${roots.main}: run this from ${roots.main}, or the links would point into a folder that goes away` : null;
  const empty = (refusal: string): Plan => ({ folder: target, resolvedNote: null, worktree, refusal, steps: [] });
  if (!existsSync(target)) return empty(`refused: the target folder ${target} does not exist`);
  const folder = realpathSync(target);
  if (!lstatSync(folder).isDirectory()) return empty(`refused: ${target} is not a folder`);
  if (isInside(roots.own, folder) || isInside(roots.main, folder)) return { ...empty(`refused: the target ${folder} is inside this repo`), folder };
  const resolvedNote = folder === target ? null : `${target} is a link; acting in its real folder ${folder}`;
  return { folder, resolvedNote, worktree, refusal: null, steps: listPieces(crewDir).map((p) => stepFor(p.name, p.source, folder)) };
}

/** True when every piece is linked or can be linked. */
export const ok = (plan: Plan): boolean => plan.refusal === null && plan.worktree === null && plan.steps.every((s) => s.action === 'link' || s.action === 'linked' || s.action === 'replace');

export function formatPlan(plan: Plan, applied: boolean): string {
  const lines: string[] = [];
  if (plan.resolvedNote) lines.push(plan.resolvedNote);
  if (plan.worktree) lines.push(`refused: ${plan.worktree}`);
  if (plan.refusal) lines.push(plan.refusal);
  for (const s of plan.steps) {
    const note = applied && (s.action === 'link' || s.action === 'replace') ? s.note.replace(/^create link/, 'created link').replace(/^identical to the crew copy: keep it as/, 'identical to the crew copy: kept it as').replace(/, then link$/, ', then linked') : s.note;
    lines.push(`${s.name}: ${note}`);
  }
  if (plan.steps.length === 0 && !plan.refusal) lines.push('no pieces in crew/');
  return lines.join('\n');
}

/** What `applyPlan` did: the steps done, and the step that failed (the rest are not tried). */
export interface Applied {
  done: Step[];
  failed: { step: Step; message: string } | null;
}

/** Do the `link` and `replace` steps, telling `onDone` after each. A refused step is left alone. The first step that throws stops the run. */
export function applyPlan(plan: Plan, onDone: (step: Step) => void = () => {}): Applied {
  const done: Step[] = [];
  if (plan.refusal || plan.worktree) return { done, failed: null };
  for (const s of plan.steps) {
    try {
      if (s.action === 'link') {
        symlinkSync(s.source, s.dest);
      } else if (s.action === 'replace') {
        renameSync(s.dest, s.dest + BACKUP_SUFFIX);
        try {
          symlinkSync(s.source, s.dest);
        } catch (e) {
          renameSync(s.dest + BACKUP_SUFFIX, s.dest);
          throw e;
        }
      } else continue;
    } catch (e) {
      return { done, failed: { step: s, message: e instanceof Error ? e.message : String(e) } };
    }
    done.push(s);
    onDone(s);
  }
  return { done, failed: null };
}

/**
 * The whole command, with its output going to `out` a line at a time. Print mode shows the plan. With `apply` the plan is shown first (the real folder
 * when the target is a link, then each step), then each step is reported as it is done, and a step that throws is named with what was done before it.
 * Returns the exit code: 0 when every piece is linked or linkable, 1 on a refusal or a failed apply.
 */
export function runLink(opts: { crewDir: string; target: string; apply: boolean }, out: (line: string) => void): number {
  const plan = planLink(opts);
  const good = ok(plan);
  out(formatPlan(plan, false));
  if (!opts.apply) {
    out(good ? 'print only: nothing changed. Add --apply to do it.' : 'print only: nothing changed; at least one piece is refused.');
    return good ? 0 : 1;
  }
  if (plan.worktree) out('apply: nothing changed.');
  const { done, failed } = applyPlan(plan, (s) => out(`done: ${formatPlan({ ...plan, resolvedNote: null, worktree: null, steps: [s] }, true)}`));
  if (failed) {
    out(`FAILED: ${failed.step.name}: ${failed.message}`);
    out(`stopped there; done before it: ${done.length === 0 ? 'nothing' : done.map((s) => s.name).join(', ')}; not tried: ${plan.steps.slice(plan.steps.indexOf(failed.step) + 1).filter((s) => s.action === 'link' || s.action === 'replace').map((s) => s.name).join(', ') || 'nothing'}`);
    return 1;
  }
  return good ? 0 : 1;
}
