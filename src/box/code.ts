/**
 * Code goes into the box as `git archive` tarballs. Four things a tarball cannot carry honestly end the run as "could not run":
 * submodules, LFS content, `export-ignore` lines that the PR changed, and `export-subst` (they decide what `git archive`
 * leaves out or rewrites). `git archive` reads a `.gitattributes` in every folder of the tree, so every one is read.
 */

/** What is read from one revision of the repo: the text of every `.gitattributes` in the tree, by its path. */
export type Rev = { gitattributes: Record<string, string>; hasSubmodule: boolean };

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
const all = (r: Rev): string[] => Object.entries(r.gitattributes).flatMap(([path, text]) => lines(text).map((l) => `${path}: ${l}`));

const EXPORT_IGNORE = /\bexport-ignore\b/;
const EXPORT_SUBST = /\bexport-subst\b/;
const LFS = /\bfilter=lfs\b/;

/** The attribute names on a line (`-x`, `!x` and `x=v` count as `x`), without the pattern in front. */
const attrsOf = (line: string): string[] => line.replace(/^[^:]*: /, '').split(/\s+/).slice(1).map((t) => t.replace(/^[-!]/, '').split('=')[0] ?? '');

/**
 * Names of the macros (`[attr]name attrs...`, any file, either revision) whose definition leads to `what`, directly or through
 * another macro. A line `foo.js hide` carries `export-ignore` when `hide` is such a macro, with no such token on the line.
 */
function macrosFor(revs: Rev[], what: RegExp): Set<string> {
  const defs = new Map<string, string[]>();
  for (const l of revs.flatMap(all)) {
    const m = l.replace(/^[^:]*: /, '').match(/^\[attr\](\S+)\s*(.*)$/);
    if (m) defs.set(m[1] ?? '', [...(defs.get(m[1] ?? '') ?? []), m[2] ?? '']);
  }
  const found = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, bodies] of defs) {
      if (!found.has(name) && bodies.some((b) => what.test(b) || b.split(/\s+/).some((t) => found.has(t.replace(/^[-!]/, '').split('=')[0] ?? '')))) {
        found.add(name);
        grew = true;
      }
    }
  }
  return found;
}

/** The lines of `r` that carry `what`, by token or by a macro that expands to it. */
const carrying = (r: Rev, what: RegExp, macros: Set<string>): string[] => all(r).filter((l) => what.test(l) || attrsOf(l).some((a) => macros.has(a)));

/** Reasons the pair cannot be run from tarballs; empty when it can. */
export function archiveBlockers(base: Rev, head: Rev): string[] {
  const out: string[] = [];
  const both = [base, head];
  const hit = (what: RegExp) => (r: Rev): string[] => carrying(r, what, macrosFor(both, what));
  if (base.hasSubmodule || head.hasSubmodule) out.push('a submodule');
  if (both.some((r) => hit(LFS)(r).length)) out.push('LFS content');
  const a = new Set(hit(EXPORT_IGNORE)(base));
  const b = new Set(hit(EXPORT_IGNORE)(head));
  if (a.size !== b.size || [...a].some((l) => !b.has(l))) out.push('changed export-ignore lines');
  if (both.some((r) => hit(EXPORT_SUBST)(r).length)) out.push('export-subst lines');
  return out;
}
