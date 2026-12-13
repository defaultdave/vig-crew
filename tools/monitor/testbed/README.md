# vig-crew-monitor testbed

Re-runnable scenarios that drive real Claude Code sessions, so each vig-crew-monitor feature can be checked against a known run. Each scenario starts `claude` in a terminal tab with its command as the **typed** first prompt. That matters: a command placed in a start-session brief is wrapped by the desktop app, never runs as a command, and opens no vig-crew-monitor run.

## Run one

In a terminal tab, from the root of this repo:

```bash
bash tools/monitor/testbed/run.sh loop-one
```

The script rebuilds `~/crew-monitor-testbed` from `template/` (a git repo with no remote, a `.monitor-testbed` marker, and a project card with `gate: npm test`, `qa: off`, `publish: print`), parks any squads a previous testbed run left in the Dispatcher (a piece of the private pipeline; without it that step is skipped), and starts `claude --model sonnet --permission-mode auto` there. It refuses to delete the testbed path if the marker is missing.

The `loop-one`, `loop-two` and `cap` scenarios (and the squad-release step) need the private Dispatcher (`~/.claude/bin/dispatcher.sh` and its database), which is not part of this repo. Without it they still start the session, but no Dispatcher events appear. A Dispatcher writes its events to the same events folder as the monitor, so it must be given `VIG_CREW_EVENTS` (or `VIG_CREW_STATE`) with the folder the monitor reads.

Watch at the same time:

- the monitor at `http://127.0.0.1:4317` (`npm run monitor` in `tools/monitor/`)
- `python3 tools/monitor/testbed/watch.py`, which prints one line per run, agent, unit, link, verdict, error and Dispatcher event from now on, and leaves tool calls out
- `~/.claude/bin/dispatcher.sh status` for squads and leases

## Scenarios

| Scenario | Command typed | What the monitor and the watcher should show |
|---|---|---|
| `pm` | `/pm` in the testbed | a `pm-…` run (`run_start`, orchestrator `waiting` at the end); no agents; no Dispatcher squad |
| `loop-one` | `/senior --loop "<ticket A>"` | a `senior-…` run labelled with the ticket; `senior` (implement), then `review` in round 0, more rounds only on REQUEST_CHANGES; Dispatcher `unit_start`, a `builder` lease for senior, `unit_end`; the unit block and printed push commands in the session; nothing pushed |
| `loop-two` | ticket A, then ticket B pasted into the same session (the script prints it and saves it to the testbed's `NEXT.txt`) | two squads in `dispatcher.sh status`. **Open:** the emitter makes a unit only for a senior a PM chat spawns, so each typed `/senior --loop` starts its own run and ends the one before; two unit rows in one run wait on that design call |
| `cap` | `loop-two` with `caps set builder 1` | while both seniors run, a `lease_refused` with `would_refuse` in the `dispatcher-<date>` run; nothing blocks (shadow mode). Restore with `run.sh caps-restore` |
| `review-pr` | `/review-pr $REVIEW_PR_URL`: **requires `REVIEW_PR_URL`**, a PR URL you may review, no default; the script refuses to run without it. It does not rebuild the testbed: run it from a checkout of the repo that owns the PR | a `review-pr-…` run; `review`, `qa` and the enabled specialists as agents; verdict events; nothing posted (no `--pr`) |

The ticket texts are in `run.sh`. Each carries its acceptance criteria and `in_scope_globs`, so `--loop` writes its scope manifest without pausing.

Not covered live: quiet-ended runs (`endAfterMinutes` is 240) and the stalled-unit alerts. Their unit tests cover them, and replay in the monitor shows a recorded run again.

## Cost and cleanup

`pm` costs one short session. Each `--loop` unit spends a senior and at least one review pass; `review-pr` spends review, QA and the specialists.

The next run deletes and rebuilds the testbed; `run.sh reset` does only that. `review-pr` leaves its review worktree behind, as the skill always does.

The first run in a new testbed folder asks you to trust the folder and whether to use the `playwright` MCP server from your own MCP settings; answer both in the terminal tab. Only you can.

Environment: `VIG_CREW_TESTBED` (path), `TESTBED_MODEL` (default `sonnet`), `TESTBED_MODE` (default `auto`).
