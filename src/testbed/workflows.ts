/**
 * Which workflows of a test-bed repo a case would start. The test bed only reads each workflow's `on:` block, with a
 * small reader for the shapes GitHub Actions files use (inline, list and block forms; `branches`, `branches-ignore`,
 * `tags`, `paths`, `paths-ignore`, `types`). It is a warning, not a gate: when a file is odd, it errs towards "would fire".
 */

export type Trigger = {
  event: string;
  types: string[] | null;
  branches: string[] | null;
  branchesIgnore: string[] | null;
  tags: string[] | null;
  paths: string[] | null;
  pathsIgnore: string[] | null;
};

/** One thing a case does that a workflow can listen for. */
export type Activity =
  | { kind: 'push'; branch: string; files: string[] }
  | { kind: 'pr'; base: string; files: string[] }
  | { kind: 'review'; base: string; files: string[] }
  | { kind: 'comment' };

const indentOf = (line: string): number => line.length - line.trimStart().length;
const unquote = (v: string): string => v.trim().replace(/^(["'])(.*)\1$/, '$2');

/** `[a, "b"]`, `a`, or empty. */
function inline(value: string): string[] {
  const v = value.trim();
  if (v === '') return [];
  const inner = v.startsWith('[') ? v.replace(/^\[/, '').replace(/\]\s*$/, '') : v;
  return inner.split(',').map(unquote).filter((x) => x !== '');
}

/** The items under `key:` in a block of lines: inline after the key, or `- item` lines below it. `null` when the key is absent. */
function listOf(block: string[], key: string): string[] | null {
  const at = block.findIndex((l) => new RegExp(`^${key}:`).test(l.trim()));
  if (at < 0) return null;
  const here = indentOf(block[at] ?? '');
  const rest = (block[at] ?? '').trim().slice(key.length + 1);
  const items = inline(rest);
  for (const l of block.slice(at + 1)) {
    if (l.trim() === '') continue;
    const deeper = indentOf(l) > here || (indentOf(l) === here && l.trim().startsWith('- '));
    if (!deeper) break;
    if (l.trim().startsWith('- ')) items.push(unquote(l.trim().slice(2)));
  }
  return items;
}

/**
 * The triggers in a workflow file's text.
 * @returns one entry per event under the top-level `on:`; empty when there is none
 */
export function parseTriggers(yaml: string): Trigger[] {
  const lines = yaml.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd());
  const start = lines.findIndex((l) => /^(on|"on"|'on'|true):/.test(l));
  if (start < 0) return [];
  const head = (lines[start] ?? '').replace(/^(on|"on"|'on'|true):/, '').trim();
  const bare = (event: string): Trigger => ({ event, types: null, branches: null, branchesIgnore: null, tags: null, paths: null, pathsIgnore: null });
  if (head !== '') return inline(head).map(bare);
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() === '') continue;
    if (indentOf(l) === 0) break;
    body.push(l);
  }
  const base = Math.min(...body.map(indentOf));
  const out: Trigger[] = [];
  let i = 0;
  while (i < body.length) {
    const line = body[i] ?? '';
    const text = line.trim();
    if (indentOf(line) !== base) {
      i++;
      continue;
    }
    if (text.startsWith('- ')) {
      out.push(bare(unquote(text.slice(2))));
      i++;
      continue;
    }
    const event = text.replace(/:.*$/, '');
    const inner: string[] = [];
    i++;
    while (i < body.length && indentOf(body[i] ?? '') > base) inner.push(body[i++] ?? '');
    out.push({ ...bare(unquote(event)), types: listOf(inner, 'types'), branches: listOf(inner, 'branches'), branchesIgnore: listOf(inner, 'branches-ignore'), tags: listOf(inner, 'tags'), paths: listOf(inner, 'paths'), pathsIgnore: listOf(inner, 'paths-ignore') });
  }
  return out;
}

/** GitHub's filter patterns: `*` stays inside one path part, `**` crosses parts, `?` is one character. */
export function globToRegExp(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? '';
    if (ch === '*' && pattern[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** In order, a pattern adds a match and a `!` pattern removes it. */
function matches(value: string, patterns: string[]): boolean {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) {
      if (globToRegExp(p.slice(1)).test(value)) hit = false;
    } else if (globToRegExp(p).test(value)) hit = true;
  }
  return hit;
}

const branchOk = (t: Trigger, branch: string): boolean => (t.branches === null || matches(branch, t.branches)) && (t.branchesIgnore === null || !matches(branch, t.branchesIgnore));

function pathsOk(t: Trigger, files: string[]): boolean {
  if (t.paths !== null) return files.some((f) => matches(f, t.paths ?? []));
  if (t.pathsIgnore !== null) return files.some((f) => !matches(f, t.pathsIgnore ?? []));
  return true;
}

const typeOk = (t: Trigger, type: string, byDefault: boolean): boolean => (t.types === null ? byDefault : t.types.includes(type));

/** Whether one trigger starts for one activity. */
export function fires(t: Trigger, a: Activity): boolean {
  switch (a.kind) {
    case 'push':
      return t.event === 'push' && !(t.tags !== null && t.branches === null && t.branchesIgnore === null) && branchOk(t, a.branch) && pathsOk(t, a.files);
    case 'pr':
      return (t.event === 'pull_request' || t.event === 'pull_request_target') && typeOk(t, 'opened', true) && branchOk(t, a.base) && pathsOk(t, a.files);
    case 'review':
      return t.event === 'pull_request_review' && typeOk(t, 'submitted', true) && branchOk(t, a.base);
    case 'comment':
      return t.event === 'issue_comment' && typeOk(t, 'created', true);
  }
}

export type WorkflowFile = { name: string; text: string };
export type Warning = { name: string; events: string[] };

/**
 * The workflows that would start, with the events that start them.
 * A `workflow_run` workflow is listed as "may follow": it starts after another workflow, which cannot be told from here.
 */
export function wouldFire(files: WorkflowFile[], activities: Activity[]): Warning[] {
  const out: Warning[] = [];
  for (const f of files) {
    const triggers = parseTriggers(f.text);
    const events = new Set<string>();
    for (const t of triggers) {
      if (activities.some((a) => fires(t, a))) events.add(t.event);
      else if (t.event === 'workflow_run') events.add('workflow_run (may follow another workflow)');
    }
    if (events.size > 0) out.push({ name: f.name, events: [...events] });
  }
  return out;
}
