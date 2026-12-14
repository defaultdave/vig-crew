# vig-crew-monitor

A local view of what the crew pipeline is doing while it runs. It observes; it never changes what agents do or decide. The one thing it can change is a short allowlist of settings (see "Settings").

Status: the dashboard, with the Office (every run at a glance), one row per unit, a timeline grouped by unit, parent names taken from agent ids, and runs that end by going quiet. Events record who spawned each agent and which unit of work it belongs to.

## Start it

```bash
cd tools/monitor
npm ci             # once; the monitor has its own package.json, separate from the repo root
npm run monitor    # then open http://127.0.0.1:4317
```

It reads the newest runs already in the events folder (see below), follows new events as they are written, and hosts the verdict watcher, so there is nothing else to start. Stop it with Ctrl-C. `npm run monitor -- --no-watcher` skips the watcher. `VIG_CREW_MONITOR_PORT=4400` overrides the port, and `VIG_CREW_EVENTS` reads another events folder.

**Events folder.** `VIG_CREW_EVENTS` if set, else `monitor-events/` inside the state folder, which is `VIG_CREW_STATE` if set, else `~/vig-crew-state` (the default of `state.dir` in `settings.example.json`). Anything outside this repo that writes events (a producer such as a dispatcher) must be given the same folder, by setting `VIG_CREW_EVENTS` (or `VIG_CREW_STATE`) to the path the monitor reads; otherwise its events land elsewhere and never show. The monitor does not read the settings file: if your `state.dir` differs, set `VIG_CREW_STATE` (or `VIG_CREW_EVENTS`) the same way for the server and for the hook. The server, the emitter, the watcher and `testbed/watch.py` all use this rule.

Requires Node 24 or later, which runs the TypeScript sources directly (no build step).

### Capture (once per machine)

The server only shows what the emitter writes, and the emitter runs as a user-level hook. Add this group to each of these 10 events under `hooks` in `~/.claude/settings.json`: `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `SubagentStart`, `SubagentStop`, `PermissionRequest`, `Notification`, `Stop`, `StopFailure`, `SessionEnd`. Use absolute paths to `node` and to the emitter (`/path/to/node` and `/path/to/vig-crew` are placeholders for your own):

```json
{ "hooks": [{ "type": "command", "command": "/path/to/node /path/to/vig-crew/tools/monitor/emit/emit.mjs", "async": true, "timeout": 5 }] }
```

What the emitter writes, and where: for each hook call it appends at most one JSON line per event to `<events folder>/<run_id>.jsonl`, and keeps small per-session working files under `<events folder>/_sessions/`. It is async, prints nothing, always exits 0 and stops itself after 2.5 s. It records only inside a run, which starts when a prompt begins with a command in `runCommands` (`config.json`), and it writes references, counts and short redacted summaries, never prompts, file contents, command arguments or tool output. Its own failures go to `<events folder>/_emitter-errors.log`. The full layout is under **Local state** below.

Back up `settings.json` first. Removing the 10 groups turns capture off (see **Turning it off**).

## Using the dashboard

- **The screen** (the page itself; design in `docs/monitor-screen.md`): open all day, quiet by default, and what waits stands out. It is drawn from the desk and the run summaries, and every state has a glyph and a word as well as a colour.
  - *Health strip*: last good poll (stale after 60 minutes), what could not run, missed windows, runs that went quiet today, and the connection.
  - *Needs you*: permission prompts and failed turns first (longest waiting first), then PR to-dos oldest first, then turns that ended and have waited 10 minutes. Each comes from the waiting agent's own state and time (the summary's `asks`), not from the run's last event, so a sibling's later event does not clear it; a failed turn counts only until that agent says anything again; and a permission prompt or failed turn nobody answered stays here past `endAfterMinutes` instead of dropping into the gone-quiet count (a turn end that went quiet is counted as gone quiet, since a session closed at its prompt looks the same). A run listed here is not repeated under Moving. A plain turn end under 10 minutes reads "at prompt" under Moving. Click a run to open it in the drawer.
  - *Moving*: one row per run that is not ended, grouped by project (the repo folder), with its live units inside. Badges: *stuck* (an agent working or waiting while the run has had no event for `stuckMinutes`) and *rejected N×* (at `rejectRepeat`, counted per unit when there are units). "Since last change" is the time since the run's last meaningful event. A row that changed since the owner last looked is marked "changed since you looked". "Looked" means leaving the tab, closing it, or pressing *Mark all seen*; it is kept in `localStorage` (`vig-crew-monitor.lastLook`) per browser, and the first visit marks nothing.
  - *Done*: what the desk counts (merged, closed, approved, checks passed) and ended units with a verdict, newest first, 12 at most. A run that went quiet is not counted.
  - *Footer*: tokens today from the sessions captured here (runs started since local midnight; not the whole bill) and the cache-hit rate, with the worst run named when it is under `cacheHitFloor`.
  - The desk is what `npm run notify` last wrote to `<state folder>/desk.json` (`VIG_CREW_STATE`, else `~/vig-crew-state`; this does not follow `VIG_CREW_EVENTS`). The server checks it every second and pushes a `desk` message on connect and on change; a missing or malformed file reads "desk not available" and the PR to-dos say so rather than showing none. Only `https://github.com/` addresses become links, and all text is set as text.
- **Drawer** (the *Details* button, or click a run on the screen; it is a modal dialog: the page behind it is inert while it is open, Escape closes it from anywhere and returns focus to the button): the views below, unchanged: run picker, alerts, Office, pipeline graph, timeline with replay, events and detail.
- **Office** (in the drawer): every run the server holds, not just the selected one, in three bands: *Running* (running or waiting), *Idle*, and *Ended* (collapsed, newest 10; older ones are in the Run picker). Each card shows the command, repo#PR and unit tags (or the title), status with icon and word, pass and reject counts, unit count, the age of its last event, and one signal when there is one: an agent that failed (critical), was rejected, or is waiting on you (warning, not for ended runs). Running, waiting and idle cards also show an agent strip (a chip per started agent in pipeline order, with a glyph and word for its state, grouped under the unit tag when the run has units) and an activity line from the run's latest meaningful event (`senior finished: 185k tokens · 12s ago`; tool calls do not count), so every live run can be read without opening it. Click a card to select that run. The Office always shows wall-clock time, even during replay.
- **Run picker** (top left): newest activity first. On load, and with *follow new runs* on, a running or waiting run is preferred over an idle one, so a review left open for hours does not take focus from live work. Follow switches only to a live run, and only when that run starts or the current run is not live (never mid-replay). A run that ended by going quiet is chosen only when it is the only run. Labels read `ended (quiet)` for those. The chip and the line under it are the whole run: status, tokens, cache hit rate, gate counts, duration.
- **Ended by going quiet**: a session can die without SessionEnd (a closed terminal, a crash), so its run never gets `run_end`. After `server.endAfterMinutes` with no event the run reads `ended (quiet 4h)` with a dashed chip and the icon `◌`, its clock stops at its last event, working and waiting agents rest, and stuck and waiting alerts stop. Reject, cache and error alerts stay. It is derived when read: nothing is written to the logs or to `<events folder>/_sessions`, and a new event makes the run running again. Only a whole quiet run ends this way; a unit that is silent inside a live run is not ended and keeps its stuck alert.
- **Alert strip**: what needs a look now. Red-bordered is critical, yellow-bordered is a warning; click one to open its event. The rules run once per unit (see [Units](#units)), so two seniors in two units are judged apart, and an alert inside a unit starts with its ticket or label (`#41: senior no activity for 12m`). Rules:
  - *stuck*: an agent working with no event of its own for `stuckMinutes`, or blocked (waiting on you) that long. Stuck and waiting stop for an ended run, whether it ended for real or by going quiet. The orchestrator is not flagged while its agents or any unit work, and a unit's own agent is not flagged while the agents it started work.
  - *repeated rejections*: an agent rejected `rejectRepeat` or more times in the run.
  - *cache hit dropping*: an agent's latest cache hit rate is under `cacheHitFloor`, judged per agent instance (agents sharing a type name such as `workflow-subagent` are told apart by id, and the text adds the unit label or a short id). A subagent reports one whole-run rate when it ends, which alerts with no previous rate; the orchestrator reports each turn and needs two turns, since its first writes the prompt to cache. Calls under 20k input tokens are ignored. The same agent's previous rate is shown beside it.
  - *failed turn*: an agent's turn ended in StopFailure.

  Defaults come from `config.json`; *Thresholds* overrides them in this browser (saved in localStorage) and *Use config.json* goes back.
- **Pipeline graph**: one node per agent, columns in stage order. The pipeline's own agents always have their slot; any other agent (Explore, a council member) takes the next free row in its stage's column the first time it appears, so nothing ever moves. Colour is state, and every state also has an icon and a word:

  | State | Look | Meaning |
  |---|---|---|
  | idle | outline | not started, or not used in this run (dimmed) |
  | working | blue `▶` | running; the time is how long |
  | blocked | yellow `⏸` | waiting on you (a permission prompt, a turn that ended) |
  | rejected | orange `✗` | its last verdict was a rejection (`×2` for repeats) |
  | error | pink `!` | its turn failed |
  | done | green outline `✓` | finished: `pass`, `done`, or `done ?` when the verdict could not be read |

  When a run has units, one row per unit sits above the run's own pipeline: ticket or label, command, who started it, status, pass, reject and error counts, duration, and its agents as buttons with icon and word (click one for its detail). Two seniors in two units are separate rows, and the graph below shows only the run's own pipeline.

  A handoff sends a dot along the edge from the orchestrator to the agent, or back. That is the only motion on the page, and with reduced motion turned on in the OS it becomes a brief highlight of the edge. Hover a node for its tokens and cache rate; click it for the detail panel.
- **Timeline**: one lane per agent, in graph order. With units, lanes sit under headings: the run's pipeline first, then each unit in declared order. A lane sits under the unit its agent resolves to at the moment shown, and moves when replay passes a late link. Bars are running (blue) and waiting (yellow); marks are verdicts, errors, tool calls and handoffs. Hover a mark for its time and summary; click it (or anywhere on a lane, for the nearest event) to open it.
- **Replay**: drag the slider, or press *Play* (1, 4 or 20 events a second). The graph, alerts and table show the run as it was after that event; the timeline dims what had not happened yet. *Replay to here* in the detail panel jumps to an event. *Live* returns to the newest event. Whether a run is quiet is judged at the moment shown, so a replayed prefix is never quiet. Parent names use the whole run.
- **Parent names**: a parent written as `subagent` (it started before the run, so the emitter could not name it) is named from that agent's own events, in the table, the detail panel, handoff edges and unit rows. The log itself is not changed.
- **Events table and detail panel**: every event in order (rows after the replay point are greyed). Clicking a row, mark, node or alert shows the event's fields, its verdict line, the linked verdict file (fetched on demand, redacted), and the raw event JSON.

## How it works

```
Claude Code hooks ──► emit/emit.mjs ──┐
                                      ├──► <events folder>/<run_id>.jsonl ──► server (tail, fold) ──► HTTP + WebSocket ──► browser
.team-verdicts/*.md ──► emit/watch-verdicts.mjs ──┘                              (hosts the watcher)
```

- **Emitter** (`emit/emit.mjs`): an async command hook in `~/.claude/settings.json` on 10 events. It prints nothing, always exits 0, and quits itself after 2.5 s. Errors go to `<events folder>/_emitter-errors.log`.
- **Runs**: the emitter records only inside a pipeline run. A run starts when a prompt begins with one of `config.runCommands` (`/team`, `/review-pr`, `/senior`, `/foreman`, `/team-sitter`, `/merge-desk`, `/overseer`). It ends at the next such command in the same session, or at SessionEnd. Every other session is ignored unless `config.capture` is `"all"`.
- **Verdicts** come from three places, and each is emitted once:
  1. **Stdout.** An agent's returned text carries its contract lines (`REVIEW_VERDICT=…`, `WROTE=<path>`). The emitter reads only those lines from the Agent tool result. This is the authoritative source, because agents are required to put the key line on stdout but not in the file.
  2. **Verdict files written with Write or Edit**, caught by the hook with an exact run link.
  3. **Any other new or changed `.team-verdicts/**/*.md`**, caught by the watcher (`emit/watch-verdicts.mjs`), for example files written from Bash. These are linked to the newest open run covering that folder, or to `adhoc-<repo>-<date>`. If `fs.watch` is unavailable, the watcher polls every 3 s.

  A file without a `*_VERDICT=` line falls back to a `**Verdict: X**` line or a heading ending `— X` (marked `verdict.inferred`). If neither is there, it becomes `gate_unknown`. When two sources report the same agent and verdict within 60 s, only the first is kept (`verdict.origin` says which). A repeated rejection in a later round still shows up.

The server hosts the watcher. To run it on its own without the server:

```bash
node tools/monitor/emit/watch-verdicts.mjs            # new verdicts only
node tools/monitor/emit/watch-verdicts.mjs --backfill # also emit existing files once
```

## Event schema (v1)

One JSON object per line in `<events folder>/<run_id>.jsonl`.

| Field | Type | Meaning |
|---|---|---|
| `v` | 1 | schema version |
| `ts` | ISO string | when the emitter wrote it |
| `event_id` | string | unique per event |
| `run_id` | string | `<cmd>-<session8>-<YYYYMMDDTHHMMSS>`, or `adhoc-<repo>-<YYYYMMDD>` for unattributed verdicts |
| `session_id` | string or null | Claude Code session |
| `type` | see below | |
| `agent` | string | subagent type, `orchestrator` (main session), `verify` (Stage 3 gates) or `pipeline` (aggregate verdict) |
| `agent_id` | string or null | subagent instance; tells two `review` runs apart |
| `role` | string | orchestrator, planner, researcher, engineer, gate, git, reviewer, qa, adversarial, synthesizer, other |
| `stage` | 0–6 or null | pipeline column: 0 orchestrator, 1 assess, 2 implement, 3 verify, 4 commit, 5 review/qa, 6 complete |
| `from_agent`, `to_agent` | string or null | handoffs and links. A handoff back with `to_agent` null means no source has named the parent yet |
| `parent_id` | string or null | links only: the spawning agent's `agent_id`, null for the main thread |
| `unit` | object or null | units only: `{id, cmd, ticket, label}`, where `id` is the owning agent's `agent_id` |
| `verdict_ref` | path or null | the verdict `.md` file |
| `verdict` | object or null | `{key, value, round, blocking, shortcircuit, origin: "stdout"\|"file", inferred?, all?}` |
| `metrics` | object or null | `tokens_in, tokens_out, cache_read, cache_write, cache_write_1h, cache_hit, context_tokens, api_calls, tool_uses, duration_ms, model` (whatever is known) |
| `ctx` | object or null | `{repo, branch, pr, squad_id, worktree, cwd}` |
| `source` | string | `hook:<Event>` or `watcher` |
| `summary` | string | one line for a person, redacted, at most 160 chars |

Token counts are sums over every API call the agent made, which is what you pay for. `context_tokens` is the size of the last call.

### Units

A run is one Claude Code session. A unit is one piece of work inside it. `unitOf(run, agent_id)` in `shared/state.mjs` walks the links up from an agent to the nearest agent that owns a unit; `null` means the run's own pipeline. Links can arrive after an agent's other events (a foreground nested agent is named only when it ends), so a unit is resolved from the folded run, not stamped on each event.

| How you run it | Run | Units |
|---|---|---|
| `/team`, `/review-pr`, `/senior` | that command | none: the main thread is the pipeline |
| `/foreman start <repo> 41 42` | `foreman` | one per squad, ticket from the `/team` arguments |
| `/pm` hub fanning out `senior` agents | `pm` | one per `senior`, ticket from its description |
| `claude --agent <some-pm>` | `session`, from its first pipeline agent | as for `/pm` |

`foldUnits(run, events)` gives one state per unit, plus `main` for everything outside a unit. `run_start` and `run_end` apply to every unit, without creating an orchestrator agent there. A unit has ended once its own agent's `agent_end` arrives. The server keeps these states as events arrive (`stepUnits`), and refolds the run when a `link` or `unit` event moves earlier events into a unit. When the whole run goes quiet (see `endAfterMinutes`), every unit is settled with it, except a unit whose own agent already ended. A unit silent inside a live run is not ended. Each run summary carries `units`: `{id, cmd, ticket, label, status, quiet, started, last_ts, gates, errors, tokens_total, agents}` per unit, in the order they were declared.

### Types

| type | Source |
|---|---|
| `run_start`, `run_end` | UserPromptSubmit with a run command, the Skill tool on the main thread (except inside a hub run such as `/pm` or `/foreman`, which keeps its run), the first pipeline agent of a session that has no run (`session-…` runs, for PM chats started with `claude --agent`), the next run command, SessionEnd |
| `agent_start`, `agent_end` | SubagentStart, SubagentStop (metrics from the subagent transcript, description from its `.meta.json`) |
| `handoff` | parent → agent once the parent is known (at start, or when the `link` arrives), and agent → parent at its end |
| `link` | who spawned an agent: the Agent tool result in the parent (exact), the subagent's `.meta.json` at its end (exact), or SubagentStart when no other subagent is running (inferred: only the main thread could have). An exact source corrects an inferred one; the last link for an agent wins |
| `unit` | an agent that owns one piece of work: a subagent that runs `/team`, `/review-pr` or `/senior` through the Skill tool (a `/foreman` squad), or a `senior` spawned by the main thread of a run that is not itself one pipeline (a `/pm` chat, `/foreman`, a session) |
| `gate_pass`, `gate_reject`, `gate_unknown` | agent stdout verdict lines, verdict files (hook or watcher), Stage 3 quality-gate commands run by the orchestrator or by a squad's `/team` agent (`agent_id` then names the squad) |
| `waiting` | PermissionRequest, Notification, Stop (turn over), a Dispatcher spawn denial |
| `tool_call` | PostToolUse: tool name plus a safe target (file name, program names, subagent type) |
| `error` | PostToolUseFailure, StopFailure: first line only |
| `cache_stats` | each agent end, and each orchestrator turn (Stop) |

### What never goes into an event

Prompts, file contents, Bash arguments, tool output and verdict bodies. Summaries pass through `redact()` in `emit/lib.mjs`, which masks token-shaped strings.

## Adding an event type

1. Pick the source: a hook event Claude Code sends, or a file the watcher can read.
2. In `emit/emit.mjs`, handle it in the `switch` in `main()` (or in `onPostTool` for tool results). Build the event with `newEvent(base(p, sess, { type: 'your_type', summary: '...' }))` and pass it to `append()`. Put numbers in `metrics`, never raw payload text.
3. If it is a new hook event, add an async entry for it in `~/.claude/settings.json` (same command as the others).
4. Add the type to the table above. If it should change what a node shows, add a `case` to `agentDelta()` in `shared/state.mjs` and a row to the table test in `shared/state.test.mjs`. The server passes every event through unchanged, so nothing on the server side needs to change.
5. To draw it on the timeline, map the type to a mark kind in `MARK_OF` in `ui/timeline.mjs`, give the kind a shape in `renderTimeline()` in `ui/app.mjs` and a colour class in `ui/style.css`, and add it to the legend in `ui/index.html`. An unmapped type still appears in the events table and detail panel.
6. Check it with a fake payload and a scratch folder:

```bash
VIG_CREW_EVENTS=$TMPDIR/ev node tools/monitor/emit/emit.mjs <<< '{"hook_event_name":"UserPromptSubmit","session_id":"t","cwd":"'$PWD'","prompt":"/review-pr x"}'
cat $TMPDIR/ev/*.jsonl
```

## Server API

All endpoints are `GET`, except `POST /api/settings` (see "Settings"); any other method gets 405. Responses are JSON with `cache-control: no-store`.

| Endpoint | Returns |
|---|---|
| `/api/runs` | run summaries, newest activity first |
| `/api/runs/:run_id` | `{summary, state, units, events}`: the raw folded state, one raw state per unit (never settled as quiet), and every event in order, for replay |
| `/api/verdict?path=<verdict_ref>` | `{path, mtime, size, truncated, text}` for a verdict file. Only paths that appear as a `verdict_ref` in a loaded event are served, at most 256 KB, passed through `redact()`. 404 if the file is gone (a removed worktree) |
| `/api/config` | alert thresholds and limits (`idleMinutes`, `endAfterMinutes`, `maxRuns`), for the UI |
| `/api/settings` | the settings file's values: what may be edited, what is shown read-only, the file's path and its version |
| `/api/health` | run and event counts, unparseable lines, connected clients, watcher roots |
| `/ws` | the live stream (below) |
| `/`, `/ui/*`, `/shared/*` | the dashboard and the shared state code |

A run summary is `{run_id, command, status, title, ctx, started, ended, last_ts, events, gates: {pass, reject, unknown}, errors, tokens_total, cache_hit, quiet, agents: {<name>: <state>}, units: [...]}`. `status` is `running` (an agent is working), `waiting` (blocked and nothing working), `idle` (nothing to do, or no event for `idleMinutes`) or `ended`. `ended` is the time of the real `run_end`, or null. A run with no `run_end` and no event for `endAfterMinutes` has `status: "ended"`, `quiet: true` and `ended: null`, and its agents are shown settled.

Agent states, one node per agent name: `idle`, `working`, `blocked` (a `waiting` event; the next activity clears it), `rejected` (its last verdict was a rejection), `error` (a failed turn, StopFailure; a failed tool call is only counted), `done`. The rules live in `shared/state.mjs`, which the browser loads too, so the live view and replay agree.

### WebSocket messages

The stream is one way; the server ignores anything a client sends.

| `type` | When | Body |
|---|---|---|
| `hello` | on connect | `{v: 1, config (as `/api/config`), runs: [summary…]}` |
| `event` | each new event, in file order | `{event, run: summary}` |
| `run_reset` | a run log was truncated or replaced; refetch the run | `{run_id}` |
| `run_evicted` | dropped past `maxRuns` | `{run_id}` |
| `desk` | right after `hello`, and when `desk.json` changes | `{available: true, desk}` or `{available: false, reason: 'missing' \| 'malformed'}` |

### Local only

The server listens on 127.0.0.1 and makes no outbound requests. It rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, and any browser `Origin` other than those, so a page on another site cannot reach it through DNS rebinding. There is no login, by design: anyone who can open a local port on this machine can read it. Writing settings needs more (see "Settings").

## Settings

The **Settings** button in the header opens a panel (same drawer style as Details: the page behind it is inert, Escape closes it, every input has a label, results are announced through a status region). It shows the settings file's path and:

- **Read-only here**: who and teams, watched repos, the schedule's tick and label (from `VIG_CREW_LABEL` or the default; the job itself is not asked), the state folder, whether chat alerts are on and the keychain item's *name* (the keychain is never read), and whether agent, box and test bed are on.
- **Change** (the only things it can write): `watch.pollMinutes.day` and `.night`, `watch.dayHours.start` and `.end`, `watch.stalledHours` and `alerts.idleMinutes`. Only the fields you changed are sent. The server checks them with the same `parseSettings` the poll and the schedule use, so a poll time shorter than the schedule's tick, a day that does not start before it ends, a stalled time under 1 and the rest are refused with a message under the field.
- **Fast polling**: "Poll every minute for 15, 30 or 60 minutes" stores `watch.fastPollUntil` (an ISO time, at most 24 hours ahead). Every tick polls until then; past it the normal day and night values apply again with no further write. While it is on, the health strip shows "fast polling until HH:MM". "Stop fast polling" removes the key.

A saved change applies on the next scheduled tick (the tick reads settings fresh); nothing is reinstalled. Which settings file: `VIG_CREW_SETTINGS`, else `~/.config/vig-crew/settings.json`.

How a write is kept safe:

- The server binds to 127.0.0.1 only (not configurable).
- `GET /api/settings` checks `Host` like every other read. `POST /api/settings` also needs an `Origin` that is the monitor's own (a request with none is refused), `Content-Type: application/json`, an `x-monitor-token` header holding a random token made at each start, and an `If-Match` header holding the version the panel loaded. The token reaches the page only inside its own HTML (a `<meta name="monitor-token">`), never from an API a web page could read.
- The body may hold only the seven allowlisted keys; any other key refuses the whole body (400), so repos, teams, login, chat, agent, box, test bed, the state folder and the schedule can never be written from here.
- The change is merged into the JSON the file holds: every other key keeps its value and its place, and the file's indentation is kept. It is written atomically (temp file in the same folder, fsync, rename) and the previous file stays beside it as `settings.json.bak` (one generation: the next save replaces it).
- If the file's text changed since the panel loaded it (the version is a hash of the text), the write is refused with 409 and nothing is written; close and reopen Settings.
- **One rule for links and places**: the settings file must be a regular file that is not a symlink, and its real path must be under the home folder (by the passwd entry, not `$HOME`). Anything else is neither read nor written, and the panel says why.
- Limits: a write is also refused when the file does not pass its own checks today (fix it by hand first), and the comparison of version and rename are two steps, so a hand edit in the same millisecond window is not caught.

Tests: `server/src/settings.test.ts` (validation per field, merge, conflict, links), `server/src/http.test.ts` and `server/src/server.test.ts` (Host, Origin, type, token, version), `ui/settings.test.mjs` (the form model), and `src/schedule/due.test.ts` (the fast-poll decision, in `intervalMinutes`).

## Dependencies

| Package | Kind | Why |
|---|---|---|
| `ws` | runtime | WebSocket server. Node ships a WebSocket client but no server. `ws` has no dependencies of its own |
| `typescript` | dev | `npm run typecheck` (`tsc --noEmit`). Node strips types when it runs the files, so nothing is compiled |
| `@types/node`, `@types/ws` | dev | types for the checker |

Everything else is Node built-ins (`node:http`, `node:fs`, `node:test`). The emitter in `emit/` has no dependencies at all, so the hooks never depend on `npm install`.

## Development

```bash
npm run typecheck  # server (tsconfig.json) and UI (ui/tsconfig.json, with DOM types)
npm test           # node:test over server/, shared/ and ui/
```

| File | What |
|---|---|
| `server/src/main.ts` | `npm run monitor` entry |
| `server/src/server.ts` | HTTP routes, WebSocket, wiring the watcher |
| `server/src/desk.ts` | reads and watches `desk.json`, reducing it to the fields the panel draws |
| `ui/desk.mjs` | the desk panel's text and which links are allowed (`safeHref`) |
| `server/src/tail.ts` | follows the `.jsonl` files by byte offset (fs.watch plus a 1 s poll) |
| `server/src/runs.ts` | in-memory runs, de-duplicated by `event_id`, with per-unit state |
| `server/src/http.ts` | Host/Origin checks, static files |
| `server/src/config.ts` | reads `config.json` (`config.test.ts` covers the `endAfterMinutes` rules) |
| `shared/state.mjs` | folds events into run, unit and agent state, derives quiet endings (`settleQuiet`, `settleUnits`) and `unitTag` (shared with the UI) |
| `ui/index.html`, `ui/style.css` | the page; dark theme, monospace for data |
| `ui/app.mjs` | fetch, WebSocket, selection, drawing (SVG built with DOM calls; all event text goes in as text, never HTML) |
| `ui/layout.mjs` | fixed node positions and edge paths |
| `ui/timeline.mjs` | lanes, spans and marks from events, grouped by unit; time ticks |
| `ui/office.mjs` | run status at a moment, Office groups and signals, which run to show |
| `ui/units.mjs` | one row per unit from the per-unit fold |
| `ui/names.mjs` | names for parents written as `subagent`, from agent ids |
| `ui/alerts.mjs` | the alert rules, per run and per unit; quiet runs stop stuck and waiting |
| `ui/format.mjs` | number and time formatting, status text, coarse ages, node subline |

The UI has no framework and no build: plain ES modules with JSDoc types, checked by `tsc` (`// @ts-check`). It loads nothing from outside the server, and a Content-Security-Policy in `index.html` keeps it that way. Server code is plain TypeScript that Node can run as is: no enums, namespaces or parameter properties (`erasableSyntaxOnly`), and imports keep their `.ts` extension.

## Local state in the events folder

| Path | What |
|---|---|
| `<run_id>.jsonl` | the event log, one per run |
| `_sessions/<session_id>/` | the open run: `run.json`, `roots/`, `agents/`, `links/`, `units/`, `verdicts/`. One small file per item, because hooks run in parallel; links and units are created atomically so the first report wins |
| `_verdicts/` | markers so a verdict file is emitted once |
| `_roots.json` | folders the watcher covers |
| `_emitter-errors.log` | emitter and watcher failures |
| `_archive/` | logs set aside by hand (not listed as runs) |

## Config (`config.json`)

| Key | Meaning |
|---|---|
| `capture` | `"runs"` (default) or `"all"` |
| `runCommands` | slash commands that start a run (includes `pm`) |
| `verdictRoots` | extra folders for the watcher, beyond the cwds seen in runs |
| `captureKeys` | debug: log payload key names (never values) to `<events folder>/_capture.log` |
| `alerts` | `stuckMinutes`, `rejectRepeat`, `cacheHitFloor` (0 to 1): the alert strip's defaults |
| `server.port` | default 4317. The server always binds to 127.0.0.1; the address is not configurable |
| `server.maxRuns` | runs kept in memory and read at start (newest by file time). An older run is read again if its file changes |
| `server.idleMinutes` | an open run with no event for this long shows as `idle` |
| `server.endAfterMinutes` | default 240. An open run with no event for this long counts as ended (quiet). Derived and reversible: the logs are untouched and a new event brings the run back. Never below `idleMinutes` (a lower value is raised to it) |

## Turning it off

Remove the ten entries whose command ends in `tools/monitor/emit/emit.mjs` from `~/.claude/settings.json`, or restore the copy you made before installing them.
