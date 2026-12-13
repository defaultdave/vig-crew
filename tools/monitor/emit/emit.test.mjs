// Runs the real hook emitter on fake payloads in a temp events folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foldEvents, unitOf } from '../shared/state.mjs';

const EMIT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'emit.mjs');

/** A scratch session; `prompt` (default an open /review-pr run) is sent first when given. */
function session(prompt = '/review-pr https://github.com/o/r/pull/9') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-emit-'));
  const events = path.join(dir, 'events');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.team-verdicts'), { recursive: true });
  const common = { session_id: 'sess-1', cwd: repo, transcript_path: path.join(dir, 'proj', 'sess-1.jsonl') };
  const env = { ...process.env, VIG_CREW_EVENTS: events };
  const send = (payload) => execFileSync(process.execPath, [EMIT], { input: JSON.stringify({ ...common, ...payload }), env });
  /** Sends payloads as concurrent hook processes, the way Claude Code fires them. */
  const sendAll = (payloads) => Promise.all(payloads.map((payload) => new Promise((resolve) => {
    const child = spawn(process.execPath, [EMIT], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('exit', resolve);
    child.stdin.end(JSON.stringify({ ...common, ...payload }));
  })));
  const read = () => fs.readdirSync(events).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(events, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  if (prompt) send({ hook_event_name: 'UserPromptSubmit', prompt });
  return { dir, repo, send, sendAll, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('one verdict reported under two key names is one gate event', () => {
  const s = session();
  try {
    const file = path.join(s.repo, '.team-verdicts', 'architecture-audit.md');
    fs.writeFileSync(file, 'ARCHITECTURE_AUDIT_VERDICT=REQUEST_CHANGES\n');
    s.send({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'architecture-audit' });
    s.send({ hook_event_name: 'PostToolUse', agent_id: 'a1', agent_type: 'architecture-audit', tool_name: 'Write', tool_input: { file_path: file } });
    s.send({ hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'architecture-audit', last_assistant_message: `ARCH_VERDICT=REQUEST_CHANGES\nWROTE=${file}` });
    const gates = s.read().filter((e) => e.type.startsWith('gate_'));
    assert.deepEqual(gates.map((g) => [g.type, g.verdict.origin]), [['gate_reject', 'file']]);
  } finally {
    s.done();
  }
});

test('a stop for an agent that never started and left no transcript is ignored', () => {
  const s = session();
  try {
    s.send({ hook_event_name: 'SubagentStop', agent_id: 'ghost', agent_type: '', agent_transcript_path: path.join(s.dir, 'nope', 'agent-ghost.jsonl') });
    assert.equal(s.read().filter((e) => e.type === 'agent_end').length, 0);
  } finally {
    s.done();
  }
});

/** The Agent tool result for a background spawn. */
const spawned = (parent, child, type, description = '') => ({
  hook_event_name: 'PostToolUse', tool_name: 'Agent', ...parent,
  tool_input: { subagent_type: type, description, run_in_background: true },
  tool_response: { isAsync: true, agentId: child, agentType: type },
});
const MAIN = {};
const as = (id, type) => ({ agent_id: id, agent_type: type });

test('a /foreman squad is a unit: its senior, its gates and its handoffs belong to it', () => {
  const s = session('/foreman start /repo 42');
  try {
    s.send({ hook_event_name: 'SubagentStart', ...as('sq', 'general-purpose') });
    s.send(spawned(MAIN, 'sq', 'general-purpose', 'Squad for #42'));
    s.send({ hook_event_name: 'PostToolUse', ...as('sq', 'general-purpose'), tool_name: 'Skill', tool_input: { skill: 'team', args: '42 --pr' } });
    s.send({ hook_event_name: 'SubagentStart', ...as('se', 'senior') });
    s.send(spawned(as('sq', 'general-purpose'), 'se', 'senior', 'Implement #42'));
    s.send({ hook_event_name: 'PostToolUse', ...as('sq', 'general-purpose'), tool_name: 'Bash', tool_input: { command: 'npm run build && npm test' } });
    const events = s.read();
    const run = foldEvents(events, events[0].run_id);
    assert.deepEqual(run.links, { sq: null, se: 'sq' });
    assert.deepEqual([unitOf(run, 'se')?.ticket, unitOf(run, 'sq')?.cmd], ['#42', 'team']);
    assert.deepEqual(events.filter((e) => e.type === 'handoff').map((e) => [e.from_agent, e.to_agent]), [['orchestrator', 'general-purpose'], ['general-purpose', 'senior']]);
    assert.deepEqual(events.filter((e) => e.type === 'gate_pass').map((e) => [e.agent, e.agent_id]), [['verify', 'sq']]);
  } finally {
    s.done();
  }
});

test('a PM chat records a run, and each senior it fans out is a unit', () => {
  const s = session('/pm start the ready units');
  try {
    s.send({ hook_event_name: 'SubagentStart', ...as('s1', 'senior') });
    s.send(spawned(MAIN, 's1', 'senior', 'Implement #12 page-home'));
    s.send({ hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'senior', args: '#13' } });
    const events = s.read();
    assert.deepEqual([...new Set(events.map((e) => e.run_id.split('-')[0]))], ['pm']);
    assert.deepEqual(events.filter((e) => e.type === 'unit').map((e) => [e.agent_id, e.unit.ticket]), [['s1', '#12']]);
  } finally {
    s.done();
  }
});

test('a session with no run starts one at its first pipeline agent, and takes the parent from the meta file', () => {
  const s = session(null);
  try {
    const base = path.join(s.dir, 'sub', 'agent-se');
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(`${base}.jsonl`, '');
    fs.writeFileSync(`${base}.meta.json`, JSON.stringify({ agentType: 'senior', spawnDepth: 2, parentAgentId: 'gp', description: 'Fix ENG-7' }));
    s.send({ hook_event_name: 'SubagentStart', ...as('gp', 'general-purpose') });
    s.send({ hook_event_name: 'SubagentStart', ...as('se', 'senior') });
    s.send({ hook_event_name: 'SubagentStop', ...as('se', 'senior'), agent_transcript_path: `${base}.jsonl` });
    const events = s.read();
    assert.equal(events[0].type, 'run_start');
    assert.deepEqual(events.filter((e) => e.type === 'link').map((e) => [e.agent_id, e.parent_id]), [['se', 'gp']]);
  } finally {
    s.done();
  }
});

test('an inferred main-thread parent gives way to the Agent result that names the real one', () => {
  const s = session();
  try {
    s.send({ hook_event_name: 'SubagentStart', ...as('c', 'review') });
    s.send(spawned(as('x', 'general-purpose'), 'c', 'review'));
    const links = s.read().filter((e) => e.type === 'link');
    assert.deepEqual(links.map((e) => [e.parent_id, e.summary.startsWith('corrected')]), [[null, false], ['x', true]]);
  } finally {
    s.done();
  }
});

test('the first spawn of a session starts one run and draws one handoff, whatever order its hooks arrive in', async () => {
  const start = { hook_event_name: 'SubagentStart', ...as('s1', 'senior') };
  const result = spawned(MAIN, 's1', 'senior', 'Implement #1');
  for (const [label, deliver] of [
    ['result first', (s) => { s.send(result); s.send(start); }],
    ['at the same moment', (s) => s.sendAll([start, result])],
  ]) {
    const s = session(null);
    try {
      await deliver(s);
      const events = s.read();
      const count = (type) => events.filter((e) => e.type === type).length;
      assert.deepEqual([count('run_start'), count('handoff'), count('unit')], [1, 1, 1], label);
      assert.equal(events.find((e) => e.type === 'handoff').from_agent, 'orchestrator', label);
    } finally {
      s.done();
    }
  }
});

test('run labels name the ticket, skip flags, and mark --loop', async () => {
  const { runLabel } = await import('./lib.mjs');
  const long = 'slugify: add an exported slugify(text) to src/text.js that lowercases';
  for (const [rest, want] of [
    ['--loop "' + long + '" --pr', 'loop slugify: add an exported slugify(text) …'],
    ['--skip-qa --base main #12', '#12'],
    ['--loop resume squad-7', 'loop resume squad-7'],
    ['https://github.com/o/r/pull/13 --pr', 'o/r#13'],
    ['ABC-123', 'ABC-123'],
    ['--loop', 'loop'],
    ['--loop "https://github.com/o/r/pull/13"', 'loop o/r#13'],
    ['fix the login redirect --no-pr', 'fix the login redirect'],
  ]) assert.equal(runLabel(rest), want, rest);
});

test('only a bare #N or owner/repo#N label names a PR', async () => {
  const { labelPr } = await import('./lib.mjs');
  for (const [label, want] of [
    ['#12', 12], ['loop o/r#13', 13], ['o/r#13', 13],
    ['fix the nav bug #42', null], ['ABC-123', null], ['', null],
  ]) assert.equal(labelPr(label), want, label);
});

test('a verdict-less .team-verdicts file makes no event, and a later rewrite with a verdict still does', () => {
  const s = session();
  try {
    const file = path.join(s.repo, '.team-verdicts', 'pr-body.md');
    const write = () => s.send({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: file } });
    fs.writeFileSync(file, '## Summary\nbody\n');
    write();
    assert.equal(s.read().filter((e) => e.type.startsWith('gate_')).length, 0);
    fs.writeFileSync(file, 'PR_BODY_VERDICT=APPROVE\n');
    write();
    assert.equal(s.read().filter((e) => e.type.startsWith('gate_')).length, 1);
  } finally {
    s.done();
  }
});

test('a verdict path is absolute, normalised and under a .team-verdicts folder', async () => {
  const { isVerdictPath } = await import('./lib.mjs');
  const cases = [
    ['/r/.team-verdicts/review-x.md', true],
    ['/r/.team-verdicts/pr-1/review-x.md', true],
    ['/r/.team-verdicts/../../etc/notes.md', false],
    ['/r/.team-verdicts/../x/.team-verdicts/../../etc/a.md', false],
    ['/r/.team-verdicts/./a.md', false],
    ['.team-verdicts/a.md', false],
    ['/r/not.team-verdicts/a.md', false],
    ['/r/.team-verdicts/a.txt', false],
    ['/r/.team-verdicts/.hidden.md', false],
    ['/r/.team-verdicts/screenshots/a.md', false],
    ['', false],
  ];
  for (const [p, want] of cases) assert.equal(isVerdictPath(p), want, p);
});
