#!/usr/bin/env node
// vig-crew-monitor hook emitter. Wired as an async command hook on every event it
// handles; Claude Code pipes the hook payload to stdin.
//
// Guarantees, in order of importance:
//   1. Never blocks or changes Claude: prints nothing, always exits 0, and
//      exits on its own after DEADLINE_MS whatever it is doing.
//   2. Records only inside a pipeline run (a session whose prompt started with
//      one of config.runCommands) unless config.capture is "all".
//   3. Writes references and short summaries, never prompts or file contents.
// Failures go to monitor-events/_emitter-errors.log.

import fs from 'node:fs';
import {
  loadConfig, logError, newEvent, append, readRun, writeRun, touchRun, dropSession,
  addSessionRoot, setAgent, getAgent, dropAgent, activeAgentIds, claimLink, getLink, claimUnit, getUnit, ticketOf,
  claimAutostart, waitForRun, claimHandoff,
  claimVerdict, runLabel, labelPr, ctxFromPath, isVerdictPath, roleOf,
  verdictEvent, verdictLines, outcomeOf, verdictSummary, verdictObject,
  sumUsage, readJsonlTail, turnUsage, finalText, subagentFiles, isQualityGate, toolSummary, captureKeys, short,
} from './lib.mjs';

const DEADLINE_MS = 2500;
const MAX_STDIN = 8 * 1024 * 1024;

// Commands whose main thread is the pipeline itself: in these runs the
// subagents are its stages, not separate units. A subagent that calls one of
// them through the Skill tool becomes a unit of its run.
const PIPELINE_COMMANDS = new Set(['team', 'senior', 'review-pr']);
// Roles that mark a session as pipeline work when it has no run yet.
const PIPELINE_ROLES = new Set(['planner', 'engineer', 'git', 'reviewer', 'qa']);
const isPipelineAgent = (agent) => Boolean(agent) && PIPELINE_ROLES.has(roleOf(agent).role);

setTimeout(() => process.exit(0), DEADLINE_MS).unref();

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size <= MAX_STDIN) chunks.push(c);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

// "/review-pr https://github.com/o/r/pull/13 --pr" -> { cmd: 'review-pr', arg: 'o/r#13' }
function parseCommand(prompt, cfg) {
  const text = String(prompt || '');
  let name;
  let rest = '';
  const tagged = text.match(/<command-name>\/?([\w:.-]+)<\/command-name>/);
  if (tagged) {
    name = tagged[1];
    rest = (text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '';
  } else {
    const m = text.trim().match(/^\/([\w:.-]+)(?:\s+([\s\S]*))?$/);
    if (!m) return null;
    [, name, rest = ''] = m;
  }
  const cmd = name.replace(/^.*:/, '');
  if (!cfg.runCommands.includes(cmd)) return null;
  return { cmd, arg: runLabel(rest) };
}

function stamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
}

function fmtK(n) {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n ?? 0);
}

const pct = (x) => (x != null ? `${Math.round(x * 100)}%` : '?%');

function startRun(p, prev, { cmd, arg, note = '' }, source) {
  const sid = p.session_id;
  if (prev) {
    append(newEvent({ run_id: prev.run_id, session_id: sid, type: 'run_end', agent: 'orchestrator', source, summary: `superseded by /${cmd}` }));
  }
  const ctx = ctxFromPath(p.cwd);
  const prArg = labelPr(arg);
  if (ctx && prArg != null) ctx.pr = prArg;
  const run = {
    run_id: `${cmd}-${String(sid).slice(0, 8)}-${stamp()}`,
    session_id: sid, cmd, arg, ctx, started: new Date().toISOString(), roots: p.cwd ? [p.cwd] : [],
  };
  writeRun(sid, run);
  append(newEvent({
    run_id: run.run_id, session_id: sid, type: 'run_start', agent: 'orchestrator', ctx, source,
    summary: `/${cmd}${arg ? ` ${arg}` : ''}${ctx?.repo ? ` (${ctx.repo})` : ''}${note ? `: ${note}` : ''}`,
  }));
  return run;
}

function base(p, run, extra) {
  const inSub = Boolean(p.agent_id);
  return {
    run_id: run.run_id,
    session_id: p.session_id,
    agent: inSub ? p.agent_type || getAgent(p.session_id, p.agent_id)?.agent || 'subagent' : 'orchestrator',
    agent_id: inSub ? p.agent_id : null,
    ctx: run.ctx,
    source: `hook:${p.hook_event_name}`,
    ...extra,
  };
}

// Draws the handoff into a running child once both its start and its parent
// are known. SubagentStart and the parent's Agent result each record their half
// before calling this, so at least one of them sees both, and claimHandoff lets
// only one draw it.
function startHandoff(p, run, child, source) {
  const sid = p.session_id;
  const known = getAgent(sid, child);
  const link = getLink(sid, child);
  if (!known || !link || !claimHandoff(sid, child)) return;
  append(newEvent({
    run_id: run.run_id, session_id: sid, agent: known.agent, agent_id: child, ctx: run.ctx, source,
    type: 'handoff', from_agent: link.parent_agent, to_agent: known.agent, summary: `${link.parent_agent} → ${known.agent}`,
  }));
}

// Records who spawned `child` (see claimLink) and, while the child still runs,
// the handoff from its parent.
function recordLink(p, run, { child, childAgent, parent, parentAgent, inferred = false, description = '', ending = false, source }) {
  const sid = p.session_id;
  const status = claimLink(sid, child, { parent, parent_agent: parentAgent, inferred });
  if (!status) return;
  append(newEvent({
    run_id: run.run_id, session_id: sid, agent: childAgent, agent_id: child, ctx: run.ctx, source,
    type: 'link', parent_id: parent, from_agent: parentAgent, to_agent: childAgent,
    summary: `${status === 'corrected' ? 'corrected: ' : ''}${parentAgent} started ${childAgent}${description ? ` (${description})` : ''}`,
  }));
  if (!ending) startHandoff(p, run, child, source);
}

function declareUnit(p, run, { agentId, agent, cmd, ticket, label, source }) {
  const unit = { id: agentId, cmd, ticket: ticket || null, label: short(label || '', 80) || null };
  if (!claimUnit(p.session_id, agentId, unit)) return;
  append(newEvent({
    run_id: run.run_id, session_id: p.session_id, type: 'unit', agent, agent_id: agentId, unit, ctx: run.ctx, source,
    summary: `unit ${unit.ticket || unit.label || agentId.slice(0, 8)}: ${agent} (${cmd})`,
  }));
}

// A senior spawned by the main thread of a run that is not itself one pipeline
// (a PM chat, /foreman, a session) owns its own piece of work.
function hubUnit(p, run, { child, childAgent, description, source }) {
  if (PIPELINE_COMMANDS.has(run.cmd) || roleOf(childAgent).role !== 'engineer') return;
  const link = getLink(p.session_id, child);
  if (!link || link.parent !== null) return;
  declareUnit(p, run, { agentId: child, agent: childAgent, cmd: childAgent, ticket: ticketOf(description), label: description, source });
}

// The Agent tool result names the child it started, and the caller is the parent.
function onSpawnResult(p, run) {
  const r = p.tool_response;
  const child = r && typeof r === 'object' ? r.agentId : null;
  if (typeof child !== 'string' || !child) return;
  const sid = p.session_id;
  const childAgent = r.agentType || p.tool_input?.subagent_type || getAgent(sid, child)?.agent || 'subagent';
  const parent = p.agent_id || null;
  const parentAgent = parent ? p.agent_type || getAgent(sid, parent)?.agent || 'subagent' : 'orchestrator';
  const description = short(String(p.tool_input?.description || ''), 80);
  recordLink(p, run, { child, childAgent, parent, parentAgent, description, source: 'hook:PostToolUse' });
  hubUnit(p, run, { child, childAgent, description, source: 'hook:PostToolUse' });
}

function onSubagentStop(p, run) {
  const sid = p.session_id;
  const known = getAgent(sid, p.agent_id);
  const agent = p.agent_type || known?.agent || 'subagent';
  const files = subagentFiles(p);
  // A stop for an agent we never saw start and that left no transcript is
  // Claude Code's own housekeeping (it can arrive minutes after the run went
  // idle), not a pipeline agent.
  if (!known && !(files && fs.existsSync(files.transcript))) return;
  let metrics = null;
  let meta = null;
  let said = typeof p.last_assistant_message === 'string' ? p.last_assistant_message : '';
  if (files) {
    try {
      const objs = readJsonlTail(files.transcript, 16 * 1024 * 1024);
      metrics = sumUsage(objs);
      said = `${said}\n${finalText(objs)}`;
    } catch (e) {
      if (e.code !== 'ENOENT') logError('subagent-transcript', e);
    }
    try {
      meta = JSON.parse(fs.readFileSync(files.meta, 'utf8'));
    } catch {
      // meta file is optional
    }
  }
  const description = short(String(meta?.description || ''), 80);
  // The meta file names the parent of a nested agent; depth 1 means the main thread.
  if (meta && Number.isInteger(meta.spawnDepth)) {
    const parent = meta.spawnDepth > 1 ? meta.parentAgentId || null : null;
    if (meta.spawnDepth === 1 || parent) {
      const parentAgent = parent ? getAgent(sid, parent)?.agent || 'subagent' : 'orchestrator';
      recordLink(p, run, { child: p.agent_id, childAgent: agent, parent, parentAgent, description, ending: true, source: 'hook:SubagentStop' });
      hubUnit(p, run, { child: p.agent_id, childAgent: agent, description, source: 'hook:SubagentStop' });
    }
  }
  // Wall clock from SubagentStart beats the transcript's first-to-last span.
  if (known?.started) {
    metrics ??= {};
    metrics.duration_ms = Date.now() - Date.parse(known.started);
  }
  const common = { run_id: run.run_id, session_id: sid, agent, agent_id: p.agent_id, ctx: run.ctx, source: 'hook:SubagentStop' };
  const tokens = metrics?.tokens_in != null ? metrics.tokens_in + metrics.tokens_out + metrics.cache_read + metrics.cache_write : null;
  const secs = metrics?.duration_ms != null ? `${Math.round(metrics.duration_ms / 1000)}s` : '?s';
  append(newEvent({
    ...common, type: 'agent_end', metrics,
    summary: `${agent} finished${description ? ` (${description})` : ''}: ${tokens != null ? `${fmtK(tokens)} tokens, ` : ''}${secs}${metrics?.cache_hit != null ? `, ${pct(metrics.cache_hit)} cache hit` : ''}`,
  }));
  if (metrics?.cache_read != null) {
    append(newEvent({
      ...common, type: 'cache_stats', metrics,
      summary: `${agent}: cache read ${fmtK(metrics.cache_read)}, write ${fmtK(metrics.cache_write)}, hit ${pct(metrics.cache_hit)}`,
    }));
  }
  stdoutVerdict(p, run, { text: said, agent, agentId: p.agent_id, source: 'hook:SubagentStop' });
  // Back to whoever spawned it; unknown when no source has named the parent.
  const backTo = getLink(sid, p.agent_id)?.parent_agent ?? null;
  append(newEvent({ ...common, type: 'handoff', from_agent: agent, to_agent: backTo, summary: `${agent} → ${backTo ?? '?'}` }));
  dropAgent(sid, p.agent_id);
}

// The verdict an agent reports on its stdout contract (REVIEW_VERDICT=...,
// WROTE=<path>). Only those key lines are read; the text is not kept.
function stdoutVerdict(p, run, { text, agent, agentId, source }) {
  const verdicts = verdictLines(text);
  if (!verdicts.length) return;
  const wrote = (String(text).match(/^\W{0,4}WROTE=\s*(\S+)/m) || [])[1];
  const ref = wrote && isVerdictPath(wrote) ? wrote : null;
  const round = ref ? Number((ref.match(/\/r(\d+)-[^/]+\.md$/) || [])[1]) || null : null;
  if (!claimVerdict(p.session_id, agent, verdicts)) return;
  append(newEvent({
    run_id: run.run_id, session_id: p.session_id, type: `gate_${outcomeOf(verdicts)}`, agent,
    agent_id: agentId || null, verdict_ref: ref, verdict: verdictObject(verdicts, round, 'stdout'),
    ctx: run.ctx, source, summary: verdictSummary(agent, verdicts, round),
  }));
}

// Foreground agents return their text in the Agent tool result.
function onAgentResult(p, run) {
  const r = p.tool_response;
  if (!r || typeof r !== 'object' || r.isAsync) return;
  const parts = [r.handbackReport?.text, typeof r.handback === 'string' ? r.handback : null];
  if (Array.isArray(r.content)) parts.push(...r.content.map((c) => c?.text));
  const text = parts.filter((t) => typeof t === 'string').join('\n');
  const agent = r.agentType || p.tool_input?.subagent_type || 'subagent';
  stdoutVerdict(p, run, { text, agent, agentId: r.agentId, source: 'hook:PostToolUse' });
}

function onPostTool(p, run, failed) {
  const input = p.tool_input || {};
  const b = (extra) => base(p, run, extra);

  if (!failed && ['Write', 'Edit', 'MultiEdit'].includes(p.tool_name) && isVerdictPath(input.file_path)) {
    try {
      verdictEvent(input.file_path, { run_id: run.run_id, session_id: p.session_id, agent_id: p.agent_id || null, source: `hook:${p.hook_event_name}` });
    } catch (e) {
      logError('verdict-hook', e);
    }
  }

  if (!failed && (p.tool_name === 'Agent' || p.tool_name === 'Task')) {
    onSpawnResult(p, run);
    onAgentResult(p, run);
  }

  // A subagent that runs a pipeline command is a unit (a /foreman squad runs /team this way).
  if (!failed && p.tool_name === 'Skill' && p.agent_id) {
    const cmd = String(input.skill || '').replace(/^.*:/, '');
    if (PIPELINE_COMMANDS.has(cmd)) {
      const args = String(input.args || '');
      const first = args.trim().split(/\s+/)[0] || '';
      const ticket = /^\d+$/.test(first) ? `#${first}` : ticketOf(args) || short(first, 40);
      declareUnit(p, run, { agentId: p.agent_id, agent: p.agent_type || getAgent(p.session_id, p.agent_id)?.agent || 'subagent', cmd, ticket, label: '', source: 'hook:PostToolUse' });
    }
  }

  if (p.tool_name === 'Bash') {
    const cmd = input.command || '';
    if (failed && /dispatcher\.sh\s+can-spawn-agent/.test(cmd)) {
      append(newEvent(b({ type: 'waiting', summary: 'Dispatcher denied a spawn (budget or agent cap)' })));
    }
    // Stage 3 gates run by the main thread, or by a squad's /team orchestrator
    // (agent_id then names the squad). A senior's own gate runs are not Stage 3.
    const squad = p.agent_id ? getUnit(p.session_id, p.agent_id) : null;
    if ((!p.agent_id || squad?.cmd === 'team') && isQualityGate(cmd)) {
      append(newEvent(b({
        type: failed ? 'gate_reject' : 'gate_pass', agent: 'verify', agent_id: p.agent_id || null,
        metrics: p.duration_ms != null ? { duration_ms: p.duration_ms } : null,
        summary: `quality gates ${failed ? 'failed' : 'passed'}: ${toolSummary('Bash', input).replace('Bash: ', '')}`,
      })));
    }
  }

  const summary = toolSummary(p.tool_name, input);
  if (failed) {
    const first = String(p.error || '').split('\n').find(Boolean) || 'error';
    append(newEvent(b({ type: 'error', summary: `${summary} failed: ${first}` })));
  } else {
    append(newEvent(b({ type: 'tool_call', metrics: p.duration_ms != null ? { duration_ms: p.duration_ms } : null, summary })));
  }

  if (p.cwd && !run.roots.includes(p.cwd)) addSessionRoot(p.session_id, p.cwd);
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;
  const p = JSON.parse(raw);
  const cfg = loadConfig();
  if (cfg.captureKeys) captureKeys(p);

  const ev = p.hook_event_name;
  const sid = p.session_id;
  if (!sid) return;
  let run = readRun(sid);

  if (ev === 'UserPromptSubmit') {
    const cmd = parseCommand(p.prompt, cfg);
    if (cmd) startRun(p, run, cmd, 'hook:UserPromptSubmit');
    return;
  }

  if (ev === 'PostToolUse' && p.tool_name === 'Skill' && !p.agent_id) {
    const cmd = String(p.tool_input?.skill || '').replace(/^.*:/, '');
    // A hub run (a PM chat, /foreman) that calls a pipeline skill on its own
    // thread keeps its run; the skill's work is part of it.
    const hub = run && !PIPELINE_COMMANDS.has(run.cmd) && run.cmd !== 'session';
    if (cfg.runCommands.includes(cmd) && run?.cmd !== cmd && !hub) {
      run = startRun(p, run, { cmd, arg: runLabel(String(p.tool_input?.args || '')) }, 'hook:PostToolUse');
    }
  }

  // A session with no run (a PM chat started with --agent, say) becomes one when
  // it starts its first pipeline agent. Agents started before that are unknown,
  // so this first one's parent is not inferred.
  let fresh = false;
  const spawned = ev === 'SubagentStart' ? p.agent_type
    : ev === 'PostToolUse' && (p.tool_name === 'Agent' || p.tool_name === 'Task') ? p.tool_response?.agentType || p.tool_input?.subagent_type
      : null;
  if (!run && cfg.capture !== 'all' && isPipelineAgent(spawned)) {
    run = claimAutostart(sid)
      ? startRun(p, null, { cmd: 'session', arg: '', note: `first pipeline agent (${spawned})` }, `hook:${ev}`)
      : waitForRun(sid, 1000);
    fresh = Boolean(run);
  }

  if (!run) {
    if (cfg.capture !== 'all' || ev === 'SessionEnd') return;
    run = startRun(p, null, { cmd: 'session', arg: '' }, `hook:${ev}`);
  }
  touchRun(sid);

  switch (ev) {
    case 'SubagentStart': {
      const agent = p.agent_type || 'subagent';
      const others = fresh ? null : activeAgentIds(sid, p.agent_id);
      setAgent(sid, p.agent_id, { agent, started: new Date().toISOString() });
      // With no other subagent running, only the main thread can have spawned
      // this one. Otherwise the parent is named later by the Agent tool result
      // or the meta file, and the handoff is drawn then.
      if (others && !others.length) {
        recordLink(p, run, { child: p.agent_id, childAgent: agent, parent: null, parentAgent: 'orchestrator', inferred: true, source: 'hook:SubagentStart' });
      }
      // The parent's Agent result may have named the parent already.
      startHandoff(p, run, p.agent_id, 'hook:SubagentStart');
      append(newEvent({ run_id: run.run_id, session_id: sid, agent, agent_id: p.agent_id, ctx: run.ctx, source: 'hook:SubagentStart', type: 'agent_start', summary: `${agent} started` }));
      break;
    }
    case 'SubagentStop':
      onSubagentStop(p, run);
      break;
    case 'PostToolUse':
      onPostTool(p, run, false);
      break;
    case 'PostToolUseFailure':
      if (!p.is_interrupt) onPostTool(p, run, true);
      break;
    case 'PermissionRequest':
      append(newEvent(base(p, run, { type: 'waiting', summary: `permission prompt: ${toolSummary(p.tool_name, p.tool_input || {})}` })));
      break;
    case 'Notification':
      append(newEvent(base(p, run, { type: 'waiting', summary: `${p.notification_type || 'notification'}: ${p.message || ''}` })));
      break;
    case 'Stop': {
      let metrics = null;
      try {
        if (p.transcript_path) metrics = turnUsage(p.transcript_path);
      } catch (e) {
        logError('turn-usage', e);
      }
      const bg = Array.isArray(p.background_tasks) ? p.background_tasks.length : Object.keys(p.background_tasks || {}).length;
      if (metrics) {
        append(newEvent(base(p, run, {
          type: 'cache_stats', metrics,
          summary: `orchestrator turn: context ${fmtK(metrics.context_tokens)}, cache hit ${pct(metrics.cache_hit)}${bg ? `, ${bg} background task(s) running` : ''}`,
        })));
      }
      // With background agents still working the run is not waiting on you.
      if (!bg) append(newEvent(base(p, run, { type: 'waiting', summary: 'turn ended, waiting on you' })));
      break;
    }
    case 'StopFailure':
      append(newEvent(base(p, run, { type: 'error', summary: `turn failed: ${p.error || 'unknown'}` })));
      break;
    case 'SessionEnd':
      append(newEvent(base(p, run, { type: 'run_end', summary: `session ended (${p.reason || 'other'})` })));
      dropSession(sid);
      break;
    default:
      break;
  }
}

main()
  .catch((e) => logError('emit', e))
  .finally(() => process.exit(0));
