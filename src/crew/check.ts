/**
 * Layer 1 of the crew tests (#53): static checks over `crew/`, no model, nothing executed.
 * Pieces are agents (`agents/*.md`), skills (`skills/<name>/SKILL.md`) and hook scripts (`hooks/*.sh`).
 * The rules are in `crew/README.md`; each finding names a rule code, so a fixture can be made per rule.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type Rule = 'front-matter' | 'tools' | 'model' | 'access' | 'read-only-writes' | 'disable-model-invocation' | 'publishes' | 'link' | 'shell';

export interface Finding {
  /** Path of the piece, relative to the crew folder. */
  file: string;
  rule: Rule;
  message: string;
}

export interface Report {
  pieces: number;
  findings: Finding[];
}

/** The model tiers an agent may declare. */
export const MODEL_TIERS = ['haiku', 'sonnet', 'opus'] as const;
/** Values of the `access` field. Leaving it out means nothing is promised. */
export const ACCESS_VALUES = ['read', 'write'] as const;
/** Tools a read-only agent may not list. Bash is here because a shell can write. */
export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'] as const;

/**
 * What pushes, comments or spends. A skill whose text matches needs `disable-model-invocation: true`, a field Claude Code reads on skills.
 * It is not an agent field and Claude Code ignores it there, so an agent whose text matches carries `publishes: reviewed` instead:
 * a record that the owner read what it publishes, not a guard (nothing stops a model starting the agent).
 * Covers `git push`, `gh pr create|merge|comment`, `gh issue comment`, `gh release`, any `gh api`, the `agent-git` publish subcommands, and the ask wrapper.
 * Any `gh api` counts, whatever its flags or line breaks: telling a read from a write by regex missed continuation lines and a GET later on the line,
 * and a piece that calls the API is reviewed and marked anyway.
 */
const PUBLISHES = new RegExp(
  [
    String.raw`\bgit\s+push\b`,
    String.raw`\bgh\s+pr\s+(?:create|merge|comment)\b`,
    String.raw`\bgh\s+issue\s+comment\b`,
    String.raw`\bgh\s+release\b`,
    String.raw`\bgh\s+api\b`,
    String.raw`\bagent-git\s+(?:push|pr|pr-body|issue-comment|pr-comment|pr-close|branch-delete)\b`,
    String.raw`\bnpm\s+run\s+ask\b`,
    String.raw`\bask\s+wrapper\b`,
  ].join('|'),
  'i',
);

/** The first publishing phrase in a text, or null. */
export const publishes = (text: string): string | null => PUBLISHES.exec(text)?.[0] ?? null;

export type FrontMatter = Map<string, string | string[]>;

const unquote = (v: string): string => (v.length >= 2 && /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v);

/** The `---` block at the top of a file, and the text after it. Quotes around a value are dropped. Values are strings, or lists for `[a, b]`, `a, b` is left a string. */
export function parseFrontMatter(text: string): { data: FrontMatter; body: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return null;
  const data: FrontMatter = new Map();
  let listKey: string | null = null;
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const list = data.get(listKey);
      data.set(listKey, [...(Array.isArray(list) ? list : []), unquote((item[1] ?? '').trim())]);
      continue;
    }
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] ?? '';
    const raw = (kv[2] ?? '').trim();
    listKey = raw === '' ? key : null;
    const bracket = /^\[(.*)\]$/.exec(raw);
    data.set(key, bracket ? (bracket[1] ?? '').split(',').map((s) => unquote(s.trim())).filter(Boolean) : unquote(raw));
  }
  return { data, body: text.slice(m[0].length) };
}

/** A field as a list: `tools: Read, Grep`, `tools: [Read, Grep]` and a block list all read the same. */
export function listOf(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : value.split(',')).map((s) => unquote(s.trim())).filter(Boolean);
}

/** Fenced blocks of a markdown text: the language word on the fence and the lines inside. */
export function fencedBlocks(text: string): { lang: string; code: string }[] {
  const blocks: { lang: string; code: string }[] = [];
  let open: { fence: string; lang: string; lines: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (!open) {
      if (m) open = { fence: m[1] ?? '```', lang: (m[2] ?? '').toLowerCase(), lines: [] };
    } else if (m && (m[1] ?? '').startsWith(open.fence) && line.trim() === (m[1] ?? '')) {
      blocks.push({ lang: open.lang, code: open.lines.join('\n') });
      open = null;
    } else {
      open.lines.push(line);
    }
  }
  return blocks;
}

const stripCode = (text: string): string => {
  let out = '';
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) inFence = !inFence;
    else if (!inFence) out += `${line.replace(/`[^`\n]*`/g, '')}\n`;
  }
  return out;
};

/** Relative link targets in the prose of a markdown text, without anchors: inline links and reference definitions. Web, mail and absolute links are not checked. */
export function relativeLinks(text: string): string[] {
  const prose = stripCode(text);
  const raws = [
    ...[...prose.matchAll(/\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1] ?? ''),
    ...[...prose.matchAll(/^ {0,3}\[(?!\^)[^\]]+\]:\s*<?([^\s>]+)>?/gm)].map((m) => m[1] ?? ''),
  ];
  const targets: string[] = [];
  for (const raw of raws) {
    if (raw.startsWith('#') || raw.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    const target = raw.replace(/[#?].*$/, '');
    if (target) targets.push(target);
  }
  return targets;
}

/** A target as a path: percent escapes decoded, or left as written when they are malformed. */
const decodeTarget = (target: string): string => {
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
};

/** The nearest folder at or above `start` that holds `.git` (a folder, or a file in a worktree), else `start`. */
function repoRootOf(start: string): string {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return resolve(start);
  }
}

/** Why `bash -n` rejects a script, or null when it parses. The script is read, never run. */
export function shellError(script: string): string | null {
  const r = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8', timeout: 10_000 });
  if (r.error) return `bash could not run: ${r.error.message}`;
  if (r.status === 0) return null;
  return (r.stderr || 'syntax error').split('\n').find(Boolean)?.replace(/^bash: (?:line \d+: )?/, '') ?? 'syntax error';
}

type Kind = 'agent' | 'skill' | 'hook';
interface Piece {
  kind: Kind;
  file: string;
}

const listDir = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** Every piece under a crew folder. */
export function findPieces(root: string): Piece[] {
  const pieces: Piece[] = [];
  for (const f of listDir(join(root, 'agents'))) if (f.endsWith('.md')) pieces.push({ kind: 'agent', file: `agents/${f}` });
  for (const d of listDir(join(root, 'skills'))) if (existsSync(join(root, 'skills', d, 'SKILL.md'))) pieces.push({ kind: 'skill', file: `skills/${d}/SKILL.md` });
  for (const f of listDir(join(root, 'hooks'))) if (f.endsWith('.sh')) pieces.push({ kind: 'hook', file: `hooks/${f}` });
  return pieces;
}

function checkAgentFields(file: string, data: FrontMatter, out: Finding[]): void {
  const add = (rule: Rule, message: string) => out.push({ file, rule, message });
  const tools = listOf(data.get('tools'));
  if (!tools.length) add('tools', 'front matter does not declare tools:');
  const model = data.get('model');
  if (model === undefined || model === '') add('model', 'front matter does not declare a model tier');
  else if (!(MODEL_TIERS as readonly string[]).includes(String(model))) add('model', `model ${JSON.stringify(model)} is not one of ${MODEL_TIERS.join(', ')}`);
  const access = data.get('access');
  if (access !== undefined && !(ACCESS_VALUES as readonly string[]).includes(String(access))) add('access', `access ${JSON.stringify(access)} is not one of ${ACCESS_VALUES.join(', ')}`);
  if (access === 'read') {
    const writes = tools.filter((t) => (WRITE_TOOLS as readonly string[]).includes(t.replace(/\(.*$/, '')));
    if (writes.length) add('read-only-writes', `access: read but tools lists ${writes.join(', ')}`);
  }
}

/** Runs every rule over the pieces under `root` (a crew folder). Nothing in it is executed. A link may not leave `repoRoot` (default: the repo holding `root`). */
export function checkCrew(root: string, repoRoot: string = repoRootOf(root)): Report {
  const findings: Finding[] = [];
  const pieces = findPieces(root);
  for (const { kind, file } of pieces) {
    const text = readFileSync(join(root, file), 'utf8');
    const add = (rule: Rule, message: string) => findings.push({ file, rule, message });
    if (kind === 'hook') {
      const err = shellError(text);
      if (err) add('shell', err);
      continue;
    }
    const fm = parseFrontMatter(text);
    if (!fm) add('front-matter', 'no front matter');
    else if (kind === 'agent') checkAgentFields(file, fm.data, findings);
    const publishing = publishes(text);
    if (publishing && kind === 'agent' && fm?.data.get('publishes') !== 'reviewed') {
      add('publishes', `text pushes, comments or spends (${publishing}) but front matter lacks publishes: reviewed (disable-model-invocation does nothing on an agent)`);
    } else if (publishing && kind !== 'agent' && fm?.data.get('disable-model-invocation') !== 'true') {
      add('disable-model-invocation', `text pushes, comments or spends (${publishing}) but front matter lacks disable-model-invocation: true`);
    }
    for (const target of relativeLinks(text)) {
      const path = resolve(dirname(join(root, file)), decodeTarget(target));
      const out = relative(repoRoot, path);
      if (out === '..' || out.startsWith(`..${sep}`) || isAbsolute(out)) add('link', `link target ${target} leaves the repo`);
      else if (!existsSync(path)) add('link', `link target ${target} does not exist`);
    }
    fencedBlocks(text).forEach(({ lang, code }, i) => {
      if (!['sh', 'bash', 'shell'].includes(lang)) return;
      const err = shellError(code);
      if (err) add('shell', `${lang} block ${i + 1} does not parse: ${err}`);
    });
  }
  return { pieces: pieces.length, findings };
}
