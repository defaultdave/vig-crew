// Shared code for the vig-crew-monitor emitter (hooks) and the verdict watcher.
// Plain Node, no dependencies, so hooks never depend on a build step.
//
// Rule for everything here: events carry references, counts and short
// summaries. Never prompts, file contents, command arguments or tool output.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const TOOL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Event folder: VIG_CREW_EVENTS, else monitor-events inside the state folder (VIG_CREW_STATE,
// else ~/vig-crew-state, the default in settings.example.json). server/src/config.ts keeps the same rule.
export const EVENTS_DIR = process.env.VIG_CREW_EVENTS || path.join(process.env.VIG_CREW_STATE || path.join(os.homedir(), 'vig-crew-state'), 'monitor-events');
const SESS_DIR = path.join(EVENTS_DIR, '_sessions');
const MARK_DIR = path.join(EVENTS_DIR, '_verdicts');
export const ROOTS_FILE = path.join(EVENTS_DIR, '_roots.json');
const ERR_LOG = path.join(EVENTS_DIR, '_emitter-errors.log');
const CAPTURE_LOG = path.join(EVENTS_DIR, '_capture.log');

const DEFAULT_CONFIG = {
  capture: 'runs',
  runCommands: ['team', 'review-pr', 'senior', 'pm', 'foreman', 'team-sitter', 'merge-desk', 'overseer'],
  verdictRoots: [],
  captureKeys: false,
};

export function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(path.join(TOOL_DIR, 'config.json'), 'utf8')) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function ensureDir(d) {
  fs.mkdirSync(d, { recursive: true });
}

export function logError(where, err) {
  try {
    ensureDir(EVENTS_DIR);
    const msg = redact(String(err?.stack || err)).split('\n').slice(0, 3).join(' | ').slice(0, 400);
    fs.appendFileSync(ERR_LOG, `${new Date().toISOString()} ${where} ${msg}\n`);
  } catch {
    // nowhere left to report; stay silent
  }
}

// ---------------------------------------------------------------- redaction

const SECRET_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g,
  /((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)\S+/gi,
  /\b[A-Za-z0-9+_-]{40,}\b/g,
];

export function redact(s) {
  let out = String(s ?? '');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, keep) => (typeof keep === 'string' && m.startsWith(keep) ? `${keep}[redacted]` : '[redacted]'));
  }
  return out;
}

export function short(s, n = 100) {
  const one = redact(String(s ?? '')).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/**
 * The label a run gets in the Office: the ticket, not the flags. Leading flags
 * are skipped (`--base` takes a value); `--loop` adds a "loop " prefix. A PR
 * URL becomes owner/repo#N, `resume <id>` is kept, #N and KEY-123 stay, and
 * free text is cut to about 40 characters. Nothing longer is ever kept.
 * @param {string} rest the text after the command name
 * @returns {string}
 */
export function runLabel(rest) {
  const words = String(rest || '').trim().split(/\s+/).filter(Boolean);
  let loop = false;
  while (words.length && words[0].startsWith('--')) {
    const flag = words.shift();
    if (flag === '--loop') loop = true;
    else if (flag === '--base') words.shift();
  }
  const text = words.join(' ');
  const quoted = text.match(/^(["'])([\s\S]*?)(?:\1|$)/);
  let label;
  const prUrl = (t) => t.match(/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/);
  if (quoted) {
    const qpr = prUrl(quoted[2].trim());
    label = qpr ? `${qpr[1]}#${qpr[2]}` : short(quoted[2], 40);
  }
  else if (words[0] === 'resume') label = short(words.slice(0, 2).join(' '), 60);
  else if (/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(words[0] || '') || /^(#\d+|[A-Z][A-Z0-9]*-\d+|\d+)$/.test(words[0] || '')) {
    const pr = words[0].match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
    label = pr ? `${pr[1]}#${pr[2]}` : short(words[0], 60);
  } else {
    while (words.length && words[words.length - 1].startsWith('--')) words.pop();
    label = short(words.join(' '), 40);
  }
  return loop ? (label ? `loop ${label}` : 'loop') : label;
}

/**
 * The PR number a run label names, or null. Only a bare `#N` or `owner/repo#N`
 * (after an optional "loop ") counts; `#N` at the end of free text does not.
 * @param {string} label a label from {@link runLabel}
 * @returns {number | null}
 */
export function labelPr(label) {
  const m = String(label || '').match(/^(?:loop )?(?:[\w.-]+\/[\w.-]+)?#(\d+)$/);
  return m ? Number(m[1]) : null;
}

// ------------------------------------------------------------- roles/stages

const ROLE_MAP = {
  orchestrator: ['orchestrator', 0],
  'team-sitter': ['orchestrator', 0],
  'tech-pm': ['planner', 1],
  Explore: ['researcher', 1],
  Plan: ['researcher', 1],
  'general-purpose': ['researcher', 1],
  'claude-code-guide': ['researcher', 1],
  claude: ['researcher', 1],
  senior: ['engineer', 2],
  verify: ['gate', 3],
  'pr-manager': ['git', 4],
  review: ['reviewer', 5],
  'spec-compliance': ['reviewer', 5],
  'a11y-audit': ['reviewer', 5],
  'perf-check': ['reviewer', 5],
  'architecture-audit': ['reviewer', 5],
  qa: ['qa', 5],
  'critical-thinker': ['adversarial', 5],
  'know-it-all': ['adversarial', 5],
  'creative-peer': ['adversarial', 5],
  snidely: ['adversarial', 5],
  baseline: ['adversarial', 5],
  synthesizer: ['synthesizer', 6],
  pipeline: ['gate', 6],
};

export function roleOf(agent) {
  const bare = String(agent || '').replace(/^.*:/, '');
  const [role, stage] = ROLE_MAP[bare] || ROLE_MAP[agent] || ['other', null];
  return { role, stage };
}

// ------------------------------------------------------------------ events

export function newEvent(fields) {
  const agent = fields.agent ?? null;
  const { role, stage } = agent ? roleOf(agent) : { role: null, stage: null };
  return {
    v: 1,
    ts: new Date().toISOString(),
    event_id: `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    run_id: fields.run_id,
    session_id: fields.session_id ?? null,
    type: fields.type,
    agent,
    agent_id: fields.agent_id ?? null,
    role: fields.role ?? role,
    stage: fields.stage ?? stage,
    from_agent: fields.from_agent ?? null,
    to_agent: fields.to_agent ?? null,
    parent_id: fields.parent_id ?? null,
    unit: fields.unit ?? null,
    verdict_ref: fields.verdict_ref ?? null,
    verdict: fields.verdict ?? null,
    metrics: fields.metrics ?? null,
    ctx: fields.ctx ?? null,
    source: fields.source ?? null,
    summary: short(fields.summary ?? '', 160),
  };
}

function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}

export function append(ev) {
  ensureDir(EVENTS_DIR);
  fs.appendFileSync(path.join(EVENTS_DIR, `${safeName(ev.run_id)}.jsonl`), `${JSON.stringify(ev)}\n`);
  return ev;
}

// ------------------------------------------------------------ session state
//
// Hooks run async and can fire at the same moment (two agents spawned in one
// message), so session state is one small file per item, never one shared
// JSON that two processes rewrite:
//   _sessions/<sid>/run.json            the open run (written at run start)
//   _sessions/<sid>/roots/<hash>        each cwd seen in the run
//   _sessions/<sid>/agents/<agent_id>   {agent, started}
//   _sessions/<sid>/verdicts/<hash>     recent verdicts, for stdout/file dedupe
// run.json's mtime is the session's last activity.

const sdir = (sid, ...rest) => path.join(SESS_DIR, safeName(sid), ...rest);
const hashOf = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

function writeAtomic(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function readRun(sid) {
  if (!sid) return null;
  const run = readJson(sdir(sid, 'run.json'));
  if (!run) return null;
  try {
    run.roots = fs.readdirSync(sdir(sid, 'roots')).map((h) => fs.readFileSync(sdir(sid, 'roots', h), 'utf8'));
  } catch {
    run.roots = [];
  }
  return run;
}

export function writeRun(sid, run) {
  fs.rmSync(sdir(sid), { recursive: true, force: true });
  const { roots = [], ...rest } = run;
  writeAtomic(sdir(sid, 'run.json'), JSON.stringify(rest));
  roots.forEach((r) => addSessionRoot(sid, r));
}

export function touchRun(sid) {
  try {
    const now = new Date();
    fs.utimesSync(sdir(sid, 'run.json'), now, now);
  } catch {
    // session gone; nothing to touch
  }
}

export function dropSession(sid) {
  fs.rmSync(sdir(sid), { recursive: true, force: true });
  fs.rmSync(autostartFile(sid), { force: true });
}

// Beside the session folder, because writeRun clears that folder.
const autostartFile = (sid) => path.join(SESS_DIR, `${safeName(sid)}.autostart`);

// A session with no run gets one from its first pipeline agent. Two hooks can
// see that agent at the same moment (SubagentStart and the Agent tool result);
// the one that claims this starts the run, the other waits for it.
export function claimAutostart(sid) {
  return createOnce(autostartFile(sid), new Date().toISOString());
}

// The run another hook is starting, or null after `ms`.
export function waitForRun(sid, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const run = readRun(sid);
    if (run || Date.now() > until) return run;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

// Records a cwd for the run (and for the watcher). Returns true if new.
export function addSessionRoot(sid, dir) {
  if (!dir) return false;
  const file = sdir(sid, 'roots', hashOf(dir));
  if (fs.existsSync(file)) return false;
  writeAtomic(file, dir);
  addRoot(dir);
  return true;
}

export function setAgent(sid, agentId, info) {
  writeAtomic(sdir(sid, 'agents', safeName(agentId)), JSON.stringify(info));
}

export function getAgent(sid, agentId) {
  return agentId ? readJson(sdir(sid, 'agents', safeName(agentId))) : null;
}

export function dropAgent(sid, agentId) {
  fs.rmSync(sdir(sid, 'agents', safeName(agentId)), { force: true });
}

// The ids of the subagents running now (started, not yet stopped), leaving
// out `except`.
export function activeAgentIds(sid, except = null) {
  const skip = except ? safeName(except) : null;
  try {
    return fs.readdirSync(sdir(sid, 'agents')).filter((f) => !f.endsWith('.tmp') && f !== skip);
  } catch {
    return [];
  }
}

// Writes `file` only if it does not exist yet, atomically with its content
// (concurrent hooks race for it). Returns true if this call created it.
function createOnce(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Who spawned each subagent: { parent, parent_agent, inferred }, parent null
// for the main thread. The first exact report wins. An inferred link (no other
// subagent was running when this one started, so the main thread spawned it)
// gives way to an exact one. Returns 'new', 'corrected' (an exact report
// changed the parent) or null (nothing to emit).
export function claimLink(sid, child, link) {
  const file = sdir(sid, 'links', safeName(child));
  if (createOnce(file, JSON.stringify(link))) return 'new';
  const had = readJson(file);
  if (link.inferred || (had && !had.inferred)) return null;
  writeAtomic(file, JSON.stringify(link));
  return had && had.parent === link.parent ? null : 'corrected';
}

// The start handoff to `child` is drawn once, by whichever hook first knows
// both that the child runs and who its parent is. Returns true to draw it.
export function claimHandoff(sid, child) {
  return createOnce(sdir(sid, 'handoffs', safeName(child)), '');
}

export function getLink(sid, child) {
  return child ? readJson(sdir(sid, 'links', safeName(child))) : null;
}

// A unit is the agent that owns one piece of work in a run (a squad's /team
// orchestrator, or one senior fanned out by a PM chat). Returns true if new.
export function claimUnit(sid, agentId, unit) {
  return createOnce(sdir(sid, 'units', safeName(agentId)), JSON.stringify(unit));
}

export function getUnit(sid, agentId) {
  return agentId ? readJson(sdir(sid, 'units', safeName(agentId))) : null;
}

// The ticket a piece of text names: an issue or PR URL, #N, or KEY-N.
export function ticketOf(text) {
  const s = String(text || '');
  const m = s.match(/github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/(\d+)/) || s.match(/(?:^|[\s(])#(\d+)\b/) || s.match(/\b([A-Z][A-Z0-9]+-\d+)\b/);
  if (!m) return null;
  return /^\d+$/.test(m[1]) ? `#${m[1]}` : m[1];
}

// One verdict can reach us up to four ways: the Agent tool result, the end of
// the subagent's transcript, its file via the Write hook, and its file via the
// watcher. The first report of an agent + outcome wins; the same pair within
// DEDUPE_MS is dropped. The key name is left out on purpose: an agent may write
// ARCHITECTURE_AUDIT_VERDICT= in its file and ARCH_VERDICT= on stdout for the
// same verdict. A repeated verdict in a later round (minutes later, after a
// re-dispatch) is reported again. Returns true to emit.
const DEDUPE_MS = 60 * 1000;
export function claimVerdict(sid, agent, verdicts) {
  if (!sid) return true;
  const file = sdir(sid, 'verdicts', hashOf(`${agent}|${outcomeOf(verdicts)}`));
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < DEDUPE_MS) return false;
  } catch {
    // not reported yet
  }
  writeAtomic(file, '');
  return true;
}

// Sessions with an open run, newest activity first. Used by the watcher to
// attribute a verdict file to a run.
export function activeSessions() {
  let names = [];
  try {
    names = fs.readdirSync(SESS_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const run = readRun(n);
    if (!run) continue;
    try {
      out.push({ session_id: run.session_id || n, run, _mtime: fs.statSync(sdir(n, 'run.json')).mtimeMs });
    } catch {
      // removed between readdir and stat
    }
  }
  return out.sort((a, b) => b._mtime - a._mtime);
}

// -------------------------------------------------------------------- roots

export function readRoots() {
  try {
    return JSON.parse(fs.readFileSync(ROOTS_FILE, 'utf8')).roots || [];
  } catch {
    return [];
  }
}

export function addRoot(dir) {
  if (!dir) return;
  const roots = readRoots();
  if (roots.some((r) => dir === r || dir.startsWith(`${r}/`))) return;
  const next = roots.filter((r) => !r.startsWith(`${dir}/`)).concat(dir);
  ensureDir(EVENTS_DIR);
  const tmp = `${ROOTS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ roots: next }, null, 2));
  fs.renameSync(tmp, ROOTS_FILE);
}

// ---------------------------------------------------------- repo/branch ctx

function findGit(start) {
  let dir = start;
  for (let i = 0; i < 25 && dir && dir !== path.dirname(dir); i++) {
    const g = path.join(dir, '.git');
    try {
      const st = fs.statSync(g);
      return { top: dir, git: g, isFile: st.isFile() };
    } catch {
      dir = path.dirname(dir);
    }
  }
  return null;
}

function branchOf(found) {
  try {
    let headFile = path.join(found.git, 'HEAD');
    if (found.isFile) {
      const m = fs.readFileSync(found.git, 'utf8').match(/gitdir:\s*(.+)/);
      if (m) headFile = path.join(path.resolve(found.top, m[1].trim()), 'HEAD');
    }
    const head = fs.readFileSync(headFile, 'utf8').trim();
    const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    return ref ? ref[1] : head.slice(0, 7);
  } catch {
    return null;
  }
}

// Derives repo, branch, squad and PR from a path alone (no git subprocess).
export function ctxFromPath(p) {
  if (!p) return null;
  const isDir = fs.existsSync(p) && fs.statSync(p).isDirectory();
  const ctx = { repo: null, branch: null, pr: null, squad_id: null, worktree: null, cwd: isDir ? p : path.dirname(p) };
  const wt = p.match(/^(.*?)\/\.claude\/worktrees\/([^/]+)(?:\/([^/]+))?/);
  if (wt) {
    ctx.repo = path.basename(wt[1]);
    ctx.worktree = wt[3] && /^(issue-|pr-)/.test(wt[3]) ? `${wt[2]}/${wt[3]}` : wt[2];
    if (wt[3] && /^issue-/.test(wt[3])) ctx.squad_id = wt[2];
  }
  const found = findGit(ctx.cwd);
  if (found) {
    if (!ctx.repo) ctx.repo = path.basename(found.top);
    ctx.branch = branchOf(found);
  }
  const pr = p.match(/\/\.team-verdicts\/pr-(\d+)\//) || p.match(/\/review-only\/pr-(\d+)-/);
  if (pr) ctx.pr = Number(pr[1]);
  return ctx;
}

// ------------------------------------------------------------------ verdicts

const PASS = new Set(['APPROVE', 'APPROVE_WITH_NITS', 'PASS']);
const REJECT = new Set(['REQUEST_CHANGES', 'FAIL', 'CHANGES_RECOMMENDED', 'BLOCK', 'BLOCKED', 'REJECT']);

export function classify(value) {
  if (PASS.has(value)) return 'pass';
  if (REJECT.has(value)) return 'reject';
  return 'unknown';
}

// A verdict file is an absolute, already-normalised path (so no `..` or `.` segments) whose
// folder chain holds a real `.team-verdicts` segment, ending in a visible `.md` file.
export function isVerdictPath(p) {
  if (typeof p !== 'string' || !p.endsWith('.md') || !path.isAbsolute(p) || path.resolve(p) !== p) return false;
  const base = path.basename(p);
  const dirs = path.dirname(p).split(path.sep);
  const at = dirs.lastIndexOf('.team-verdicts');
  return !base.startsWith('.') && at !== -1 && dirs[at + 1] !== 'screenshots';
}

// `<PREFIX>_VERDICT=<VALUE>` lines plus their `_BLOCKING_COUNT` and
// `_SHORTCIRCUIT` companions. Used for verdict files and for the text an
// agent returns (its stdout contract). Free text after the value is dropped.
export function verdictLines(text) {
  const src = String(text || '');
  const seen = new Map();
  for (const m of src.matchAll(/^\W{0,4}([A-Z][A-Z0-9_]*)_VERDICT=\s*([A-Z][A-Z_]*)/gm)) {
    if (!seen.has(m[1])) seen.set(m[1], m[2]);
  }
  const num = (prefix, suffix) => {
    const m = src.match(new RegExp(`^\\W{0,4}${prefix}_${suffix}=\\s*(\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  return [...seen].map(([prefix, value]) => ({
    key: `${prefix}_VERDICT`,
    value,
    outcome: classify(value),
    blocking: num(prefix, 'BLOCKING_COUNT'),
    shortcircuit: num(prefix, 'SHORTCIRCUIT'),
  }));
}

// Files whose agent put the key line on stdout only: "**Verdict: X**" or a
// heading ending "— X". Accepted only for a known verdict value.
function inferVerdict(text, fileAgent) {
  const src = String(text);
  const m = src.match(/^\W*verdict\W*[:=]\W*([A-Z][A-Z_]{3,})/im) || src.match(/^#{1,3} .*[—–-]\s*([A-Z][A-Z_]{3,})\s*$/m);
  if (!m || classify(m[1]) === 'unknown') return [];
  const prefix = fileAgent.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return [{ key: `${prefix}_VERDICT`, value: m[1], outcome: classify(m[1]), blocking: null, shortcircuit: null, inferred: true }];
}

function overall(verdicts) {
  if (!verdicts.length) return 'unknown';
  if (verdicts.some((v) => v.outcome === 'reject')) return 'reject';
  return verdicts.every((v) => v.outcome === 'pass') ? 'pass' : 'unknown';
}

export function parseVerdict(text, filePath) {
  const base = path.basename(filePath, '.md');
  const round = base.match(/^r(\d+)-/);
  const fileAgent = base.replace(/^r\d+-/, '');
  let verdicts = verdictLines(text);
  if (!verdicts.length) verdicts = inferVerdict(text, fileAgent);
  const aggregate = fileAgent === 'team-verdicts' || verdicts.length > 1;
  return {
    agent: aggregate ? 'pipeline' : fileAgent,
    round: round ? Number(round[1]) : null,
    outcome: overall(verdicts),
    verdicts,
  };
}

export const outcomeOf = overall;

export const signatureOf = (verdicts) => verdicts.map((v) => `${v.key}=${v.value}`).join(',') || 'none';

export function verdictSummary(agent, verdicts, round) {
  const blocking = verdicts.reduce((n, v) => n + (v.blocking || 0), 0);
  const label = verdicts.length ? verdicts.map((v) => `${v.key.replace('_VERDICT', '')}=${v.value}`).join(' ') : 'no verdict line';
  return `${agent}${round ? ` r${round}` : ''}: ${label}${blocking ? ` (${blocking} blocking)` : ''}`;
}

export function verdictObject(verdicts, round, origin) {
  const first = verdicts[0];
  const blocking = verdicts.reduce((n, v) => n + (v.blocking || 0), 0);
  return {
    key: first?.key ?? null,
    value: first?.value ?? null,
    round,
    blocking: blocking || (first?.blocking ?? null),
    shortcircuit: first?.shortcircuit ?? null,
    origin,
    inferred: first?.inferred || undefined,
    all: verdicts.length > 1 ? verdicts : undefined,
  };
}

// Builds a gate_* event for a verdict file, or returns null if this exact
// verdict for this path was already emitted (by the hook or the watcher), or
// if the agent's returned text already reported it.
export function verdictEvent(filePath, { run_id, session_id = null, agent_id = null, source, emit = true }) {
  const st = fs.statSync(filePath);
  if (st.size > 2 * 1024 * 1024) return null;
  const parsed = parseVerdict(fs.readFileSync(filePath, 'utf8'), filePath);
  // No verdict line: not a verdict (pr-body.md, notes). Claim no marker, so a
  // later rewrite that adds the line still reports.
  if (!parsed.verdicts.length) return null;
  const signature = signatureOf(parsed.verdicts);
  if (!claimMarker(`${filePath}\0${Math.floor(st.mtimeMs)}\0${signature}`)) return null;
  if (!emit) return null;
  if (parsed.verdicts.length && !claimVerdict(session_id, parsed.agent, parsed.verdicts)) return null;
  return append(
    newEvent({
      run_id,
      session_id,
      type: `gate_${parsed.outcome}`,
      agent: parsed.agent,
      agent_id,
      verdict_ref: filePath,
      verdict: verdictObject(parsed.verdicts, parsed.round, 'file'),
      ctx: ctxFromPath(filePath),
      source,
      summary: verdictSummary(parsed.agent, parsed.verdicts, parsed.round),
    }),
  );
}

function claimMarker(key) {
  ensureDir(MARK_DIR);
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  try {
    fs.writeFileSync(path.join(MARK_DIR, hash), '', { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

// -------------------------------------------------------------- transcripts

export function readJsonlTail(file, maxBytes = 8 * 1024 * 1024) {
  const st = fs.statSync(file);
  const start = Math.max(0, st.size - maxBytes);
  const len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buf.toString('utf8').split('\n');
  if (start > 0) lines.shift();
  const out = [];
  for (const l of lines) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      // partial or non-JSON line
    }
  }
  return out;
}

// Sums usage over assistant messages. A message split across several lines
// repeats the same usage, so lines are de-duplicated by message id.
export function sumUsage(objs) {
  const byId = new Map();
  let first = null;
  let last = null;
  let tools = 0;
  let model = null;
  for (const o of objs) {
    if (o.timestamp) {
      first ??= o.timestamp;
      last = o.timestamp;
    }
    const m = o.message;
    if (o.type !== 'assistant' || !m?.usage || m.model === '<synthetic>') continue;
    byId.set(m.id || o.uuid, m.usage);
    model = m.model || model;
    if (Array.isArray(m.content)) tools += m.content.filter((c) => c?.type === 'tool_use').length;
  }
  if (!byId.size) return null;
  let tin = 0;
  let tout = 0;
  let cr = 0;
  let cw = 0;
  let cw1h = 0;
  let lastUsage = null;
  for (const u of byId.values()) {
    tin += u.input_tokens || 0;
    tout += u.output_tokens || 0;
    cr += u.cache_read_input_tokens || 0;
    cw += u.cache_creation_input_tokens || 0;
    cw1h += u.cache_creation?.ephemeral_1h_input_tokens || 0;
    lastUsage = u;
  }
  const denom = tin + cr + cw;
  return {
    tokens_in: tin,
    tokens_out: tout,
    cache_read: cr,
    cache_write: cw,
    cache_write_1h: cw1h,
    cache_hit: denom ? Math.round((cr / denom) * 1000) / 1000 : null,
    context_tokens: lastUsage
      ? (lastUsage.input_tokens || 0) + (lastUsage.cache_read_input_tokens || 0) + (lastUsage.cache_creation_input_tokens || 0)
      : null,
    api_calls: byId.size,
    tool_uses: tools,
    duration_ms: first && last ? Date.parse(last) - Date.parse(first) : null,
    model,
  };
}

// The last few things a subagent said (text blocks and tool inputs such as
// its hand-back report), for reading its verdict lines. Never stored.
export function finalText(objs, lastN = 6) {
  const out = [];
  for (let i = objs.length - 1; i >= 0 && out.length < lastN; i--) {
    const m = objs[i].message;
    if (objs[i].type !== 'assistant' || !Array.isArray(m?.content)) continue;
    for (const c of m.content) {
      if (c?.type === 'text' && c.text) out.push(c.text);
      else if (c?.type === 'tool_use' && c.input) out.push(Object.values(c.input).filter((v) => typeof v === 'string').join('\n'));
    }
  }
  return out.join('\n');
}

// Usage for the main thread since the last real user prompt (one turn).
export function turnUsage(transcriptPath) {
  const objs = readJsonlTail(transcriptPath).filter((o) => !o.isSidechain);
  let startIdx = 0;
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    const c = o.message?.content;
    const isPrompt = o.type === 'user' && (typeof c === 'string' || (Array.isArray(c) && c.some((b) => b?.type === 'text')));
    if (isPrompt) {
      startIdx = i;
      break;
    }
  }
  return sumUsage(objs.slice(startIdx));
}

export function subagentFiles(p) {
  const base = p.agent_transcript_path
    ? p.agent_transcript_path.replace(/\.jsonl$/, '')
    : p.transcript_path && p.agent_id
      ? path.join(path.dirname(p.transcript_path), p.session_id, 'subagents', `agent-${p.agent_id}`)
      : null;
  return base ? { transcript: `${base}.jsonl`, meta: `${base}.meta.json` } : null;
}

// ------------------------------------------------------------ tool summaries

const GATE_RE = /\b(npm (run )?(build|test|lint|typecheck)|npx (eslint|tsc|vitest|jest|playwright test)|pnpm (run )?(build|test|lint)|yarn (build|test|lint))\b/;

export function isQualityGate(cmd) {
  return GATE_RE.test(String(cmd || ''));
}

// Program names only, never arguments: "cd x && npm test | tail" -> "npm, tail"
function programs(cmd) {
  const names = [];
  const noHeredocs = String(cmd || '').replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?=\n|$)/g, '');
  const joined = noHeredocs.replace(/\\\n/g, ' ').replace(/\$\(/g, '; ');
  for (const seg of joined.split(/&&|\|\||;|\||\n/)) {
    const words = seg.trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    const w = (words[0] || '').replace(/^[({"']+/, '');
    if (!w || w === 'cd' || w.startsWith('-') || w.startsWith('#')) continue;
    const name = path.basename(w);
    if (/^[A-Za-z][\w.+-]*$/.test(name) && !names.includes(name)) names.push(name);
    if (names.length >= 3) break;
  }
  return names.join(', ');
}

export function toolSummary(name, input = {}) {
  switch (name) {
    case 'Bash':
      return `Bash: ${programs(input.command) || '?'}`;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `${name}: ${path.basename(input.file_path || input.notebook_path || '')}`;
    case 'Agent':
    case 'Task':
      return `${name}: ${input.subagent_type || 'general-purpose'}`;
    case 'Skill':
      return `Skill: ${input.skill || '?'}`;
    case 'WebFetch':
      try {
        return `WebFetch: ${new URL(input.url).hostname}`;
      } catch {
        return 'WebFetch';
      }
    default:
      return name || 'tool';
  }
}

export function captureKeys(p) {
  try {
    ensureDir(EVENTS_DIR);
    const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : typeof o);
    const line = {
      ts: new Date().toISOString(),
      event: p.hook_event_name,
      tool: p.tool_name,
      keys: keys(p),
      tool_input: p.tool_input ? keys(p.tool_input) : undefined,
      tool_response: p.tool_response ? keys(p.tool_response) : undefined,
      agent_id_present: 'agent_id' in p,
      agent_type: p.agent_type,
    };
    fs.appendFileSync(CAPTURE_LOG, `${JSON.stringify(line)}\n`);
  } catch (e) {
    logError('captureKeys', e);
  }
}
