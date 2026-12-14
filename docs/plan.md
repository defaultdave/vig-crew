# Execution plan: vig-crew

The RFC (`docs/rfc.md`) owns what and why. This owns how and when. Each step has a gate; no step starts past an open gate. A step that calls a model, runs unattended or moves private material into this repo also has a stop rule: a bar that, when hit, stops the work until the cause is fixed. Numbers marked (start) are guesses to calibrate.

**Now:** steps 0 and 1 are done. Step 2 is built and running: the schedule was installed through setup on 2026-12-13 and ticks every minute across nine watched repos (#11); the baseline is filled, 89 PRs from 2026-11-13 to 2026-12-11 (#12). The gate (#13) waits on the 5 working days, Monday 14 to Friday 18 December. Merged while it runs: the repo rules (#14), the licence (#15), the inventory (#19), agent PRs counted as the owner's per repo (#16), the monitor (#20), agents acting as the App (#60) and CI on Linux and macOS with CodeQL, workflow lint and Dependabot (#65). In review: the test bed (#61), this PR; its full pass waits on the owner's reinstall of agent-git and settings. Waiting on the owner: answers to the briefs for the monitor's one screen (#21) and the box (#17). Next: step 3 after the gate.

## Where the work is tracked

Issues on this repo are the work list, grouped in six milestones and shown on the owner's project board for this repo. This file keeps the step gates, the stop rules and the decision log. A decision is logged here; the work it causes is an issue.

| Milestone | Issues | Holds |
|---|---|---|
| Step 2: notify and schedule | #10 to #13 | What is left of step 2, and its gate |
| Repo decisions | #14 to #17 | Lint, ruleset and names check; the licence; PRs opened by a coding agent; the box. All answered 2026-12-13, each now work to do |
| One home | #18 to #21, #53 | This change; the inventory of the private repo; moving the monitor in; the monitor's one screen; tests for the crew |
| Ticket workflow | #22 to #31 | The hand-run ticket loop, the main chat, the ledger: the earlier one-orchestrator design, reconciled with the RFC first (#22) |
| Steps 3 to 12 | #32 to #41 | One tracking issue per step below |
| Lead and planning | #42 to #51 | Backlog with no step yet: tickets, the team's work, waiting on others, status drafts, plan against actuals, after merge, one list for the day |

Order of work: finish step 2 (#10, #11, #12; the 5 working days are calendar time, so #11 goes first). While the gate runs: #14 and #15, then #19, #20 and #21. Then step 3. An issue in Ticket workflow or Lead and planning starts only when the owner picks it.

Still the owner's: the Slack webhook in the keychain (chat stays off until then), and closing each gate.

A second review of poll (2026-12-12) confirmed 17 of 19 findings, and each is fixed on PR 2. The largest was that events and snapshots were written as two separate steps, so a kill between them could lose the next event. A repo's read is now journalled and applied as one unit (RFC 5.3). Every fix but two has a test that fails without it. The exceptions are the flush to disk, since a power loss cannot be simulated, and the close id of a PR GitHub no longer knows, which the journal already covers. A review of those fixes confirmed 2 of 3 findings, and both are fixed: a write that runs out of room now throws rather than leaving a file cut short, and a state folder that cannot be written is recorded as `state_unwritable`, not `bad_settings`. Step 2 is next.

| Step | What | Model? | Gate (done when) | Stop rule | Status |
|---|---|---|---|---|---|
| 0 | RFC, plan, trace. Public repo with its own CI. Settings example | no | RFC approved; audit against the earlier plan done and logged; CI green on the first PR | none | done |
| 1 | `poll`: PRs through `gh` GraphQL, snapshots, events. Reads settings | no | Table tests on hand-written fixtures with made-up names cover every event in RFC 5.4, and: a repo's first poll fires nothing; a PR first seen later fires what its state implies; a poll killed between its writes and run again loses nothing and doubles nothing; a repo that could not be read (signed out, signed in as a login other than the one in settings, no network, rate limited) keeps its snapshots and fires one `could_not_run` per outage, on a first poll too; a write cut short is dropped and written again; an older-format snapshot is rewritten without firing; a title or branch name full of shell characters is stored as data and reaches no command line. One live run on the owner's repos matches the GitHub pages, and a second run fires nothing new. The time-limit reason is proven at step 9 | none | done |
| 2 | `notify`: desk.md, Mac notification, chat when away. Then `launchd` for poll and notify, with a single-instance lock. Baseline: one line per merged or closed PR, by script | no | Each channel shown working once; 5 working days (start) on the schedule with no duplicate and no missed alert, and a missed window shows on the desk; baseline lines exist for the 4 weeks (start) before step 1, filled from GitHub history; each RFC 5.4 event reaches its desk or notify alert in a table test (the nudge draft for `stalled` is step 5); the first desk of the day still shows what was done overnight; a poll that could not run shows on the desk, and the detail block is there when empty; a title full of quotes and script reaches each channel as plain text; idle and screen lock tested both ways | none | started |
| 3 | Proof lane, scripts. First a browser spike: where the browser runs, started by a script. Then: start the app on base and head, run a hand-written walkthrough, screenshots and video, PR section | no | Spike, logged before other step 3 work: a clip of two fixed local pages, one standing for base and one for head, recorded 5 times running (start) from a terminal and from `launchd`, locally and in a container, each under 30 seconds and 10 MB; a browser that will not start ends as "could not run"; where evidence is kept and who can open it is settled. Then: on a Ramble PR with a visual change, the evidence folder is right and the PR section pastes cleanly; only seeded users appear in any frame; base and head do not share data, and an app the owner already has running is untouched; a killed run leaves no app process or worktree behind; the script refuses a PR the owner did not write | No dependable place to run the browser after the spike: stop, the lane has nothing to stand on | todo |
| 4 | `ask` wrapper first: tags, caps, cost log, each lane's tool list, `STOP`; the guards and the trap test are brought in with it. Then proof lane, agents: draft a walkthrough from a ticket and diff; repro gate; judge the after | yes | Wrapper, no tokens: stubbed tests for caps, `STOP`, one retry then "could not run", no start for a lane with no tool list, no shell or web tool for a lane that reads untrusted text, a repeated rejection stops the step, a fallback model is recorded, the cost log reads one price file and fails on a model it does not know, and no file but the wrapper starts the model CLI. Wrapper, live: a real run stopped by its cap; the trap test passes through it. Then 3 Ramble bugs: reproduced on base, gone on head, judged correctly, with every try recorded; a bug that does not reproduce stops with no "after" | A cap that does not stop a real run: no model lane runs until it does. Fewer than 2 of 3 bugs reproduce from a drafted walkthrough: fix the walkthrough source before spending more | todo |
| 5 | My PRs: blockers, reviewer picks, nudge drafts. Beside it, a read-only tracker adapter, GitHub issues first (#42); its gate is written before it starts | no | Every blocker matches the GitHub page on the owner's open PRs; reviewer picks and a nudge draft are right on fixtures | none | todo |
| 6 | CI-failure explainer, through `ask` | yes | 3 real red runs explained correctly, each marked as caused by the diff or by infra; the trap test passes with the explainer's tool list | 2 of the first 3 wrong: stop and fix what it is given | todo |
| 7 | Review queue and review lane, tiers 0-2. First task: copy the review lane spec from the earlier plan into the RFC, with the swarm ported to calls through `ask`. The box is built before this step starts (#17); tier 3 follows once the box is proven, and until then comments top out at CHECKED | yes | 5 PRs, at least one from the stand-in repo (RFC 9.1), compared with the owner's own read: at least half of the drafted comments would be posted as is or lightly edited (start); the trap test passes with the review tool list | More than half of the drafted comments wrong or dropped (start): switch off the finder that causes it, or stop the lane | todo |
| 8 | Fix-up lane, with proof re-run on the fix. First task: copy the draft gate from the earlier plan into the RFC, cut down to fix-ups. The allowed files are those the PR already touches or the failing check names; at most 2 fix rounds per case (start) | yes | No tokens: the gate's script rows hold 5 of 5 seeded bad diffs (weakened test, out-of-scope edit, deleted test, oversized change, protected path). The trap test passes with the fix-up tool list. A case that needs a third round stops and shows on the desk. 3 real cases: at least 2 branches usable as is or after light edits | Fewer than 2 of 3 usable, or any change outside the allowed files that was not held: stop and fix the brief before spending more | todo |
| 9 | Schedule the agent lanes: time limits, `STOP`, reply grammar, a minimal weekly check. Poll and notify are already on the schedule (step 2). Read-only lanes run on the schedule; a lane that writes or runs code runs only when the owner has queued it (RFC 5.6) | no; the trap test and the scheduled lanes call one through `ask` | A day and a night with no duplicate and no missed alert; a second start is refused; an induced failure (signed out) and a missed window each show on the desk as "could not run", and nothing else ran; `stop` halts every lane but poll and notify, and `resume` clears it; `pause until` ends on its date; a step held past its time limit is killed and shows as "could not run"; the day cap hit with a stub halts dispatch; the weekly check runs once; a reply from anyone but the owner starts nothing; the trap test passes from `launchd` before any agent lane is scheduled | A duplicate or a missed alert not explained within a day; two days running over the day cap; a "could not run" that did not reach the desk | todo |
| 10 | Overnight planning lane; the points target, measured against the baseline kept since step 2. Starting answer for planning: ticket readiness (script) and briefs (agent), RFC 9.3 | yes (briefs); the measure is a script | Written before the step starts, once RFC 9.3 and 9.5 are answered | Written with the gate | todo |
| 11 | Absorb vig: inventory, move the remaining reusable pieces one at a time with a scrub check, slim vig to a private overlay. The earlier plan's reuse, prove, fix, leave list is the checklist | no | Install from vig-crew plus overlay gives the same `~/.claude` as today; every RFC 4 row is moved, left in the overlay or retired, on record | A name, path or private detail found in a moved piece after it is pushed: stop moving pieces until the scrub check catches that kind | todo |
| 12 | The second machine. First the day-one asks from the earlier plan, then settings for it, a second overlay, adapters, a numbered change file to ingest it. Record the tool versions and what the org enforces | no; the trap test calls one | Asks answered, refused or waiting, in writing; the trap test passes on that machine at its real paths; dry run in a temp home with nothing from the personal overlay installed; review-side events, reviewer picks and a nudge shown right once on live PRs | The traps are not blocked by mechanisms the owner controls: nothing runs unattended there until they are | todo |

Rules that hold for every step:

- A lane step brings in the crew pieces it calls, ported or moved and scrubbed, with what the earlier plan's reuse list says to prove or fix in them, before it uses them. Step 11 moves what is left. Those lists are copied in, scrubbed, when first used.
- A step that leans on a spec from the earlier plan copies that spec into this repo first: the review lane at step 7, the draft gate at step 8.
- Each step adds the settings it needs to the loader, the example and the tests.
- An open question in RFC 9 holds only the step named beside it.
- At home the owner cannot review their own PRs. Unless a second identity is set up, review-side events, reviewer picks and nudges are proven on fixtures there; their live proof is at step 12.
- The day-one asks for the second machine take the longest to answer. They can be sent at any time; step 12 does not start without the answers.

## Deferred (no step yet)

Each item comes back only when its condition is met, as a step with its own gate.

| What | Comes back when |
|---|---|
| The box: a container or VM with no GitHub route | Decided 2026-12-13: built at home before step 7 (#17). Still needed before any lane runs code from a PR the owner did not write (review tier 3, proof on other people's PRs), and before a code-writing lane runs unattended on the second machine |
| Build lane: unattended builds to a local branch | The fix-up lane has met its gate and the owner wants it |
| Stack slots with leases, template databases | Two proof runs must run at once |
| Draft PRs opened by the system; a publisher script | Written approval on the second machine; the split-runner shape in RFC 4 is proven again |
| Two-way chat, outbox with send, ticket movement, free-text notes on an item, a fresh session from one item's files, PR labels as a transport | The reply grammar (step 9) has a clean record |
| Tracker and chat digest | The second machine's adapters exist (step 12) |
| Full weekly check, the self-improvement loop (at most 3 small diffs a week), the monthly prune | Step 9 has run for a week and there is data to check |
| A check from off the machine that a run happened | The owner wants alerts while the machine is off |
| Cloud sessions, self-hosted runners, more slots | The queue is the limit and review capacity is not |

## Decision log

Rows marked `audit` were decided by the audit of 2026-12-11, under the owner's instruction to fix the gaps it agreed with. They stand when the owner merges that PR, and the owner may overturn any of them there.

When the answer to a decision is a name that is not already public (a workspace, a team, a tracker project, a private repo), the log says that it was decided. The value lives in settings, never here.

| Date | Decision | By |
|---|---|---|
| 2026-12-11 | Move away from unattended night builds. Runs overnight, but the day is the main use; night is proof runs, review prep, fix-ups, planning | owner |
| 2026-12-11 | Scripts first. Agents only where judgment is needed | owner |
| 2026-12-11 | Build at home first, on the subscription | owner |
| 2026-12-11 | Test on own repos plus one public repo, read-only | owner |
| 2026-12-11 | "Push for approval" = keep my PRs ready, draft nudges, pick reviewers, agent fix-ups | owner |
| 2026-12-11 | Alerts: Mac notification and desk file, Slack DM when away | owner |
| 2026-12-11 | Public repo with its own GitHub CI; company agnostic, behaviour set by settings | owner |
| 2026-12-11 | Goal: an autonomous team combining vig and the work kit, measured against a points-per-sprint target | owner |
| 2026-12-11 | Proving changes (repro, before/after screenshots and video) is the top need; proof lane moves to steps 3-4 | owner |
| 2026-12-11 | Name: vig-crew | owner |
| 2026-12-11 | Proof lane practises on Ramble | owner |
| 2026-12-11 | vig-crew is the whole agent ecosystem, not a PR watcher | owner |
| 2026-12-11 | Absorb vig's reusable pieces into vig-crew (public); personal pieces stay in a private overlay | owner |
| 2026-12-11 | TypeScript on Node, no build step, `node --test` | Claude; accepted with the RFC |
| 2026-12-11 | RFC approved in shape; its open questions stay open | owner |
| 2026-12-11 | An audit of the docs against the earlier plan comes before step 1 | owner |
| 2026-12-11 | Audit done. All 9 gaps in `docs/carry-over.md` are real: 2 fixed as proposed (6, 9), 7 with a changed fix, and 13 more found and listed there | audit |
| 2026-12-11 | "Could not run" is a result from step 1 on: an event in RFC 5.4, a run record in 5.3, a block on the desk that is always there (gap 1; RFC 5.10) | audit |
| 2026-12-11 | Stop rules: a column in this plan, filled for steps that call a model, run unattended or move private material (gap 2) | audit |
| 2026-12-11 | "No session holds all three" is stated in RFC 5.8 and enforced by checked-in tool lists; the session with a shell works from a cleaned brief; a walkthrough is data, never code (gap 3) | audit |
| 2026-12-11 | Self-healing, spend rules and a minimal weekly check are built with the runners (steps 4, 8, 9), not in a step of their own; the full weekly check and the self-improvement loop are deferred (gap 4) | audit |
| 2026-12-11 | Ticket readiness and briefs are the starting answer for the planning lane; step 10's gate is written before it starts (gap 5) | audit |
| 2026-12-11 | The browser spike is the first, separately logged part of step 3's gate (gap 6) | audit |
| 2026-12-11 | The trap test runs when the `ask` wrapper is built, for each agent lane's tool list, and again under the scheduler (gap 7) | audit |
| 2026-12-11 | The split-runner CI workflows and the lease ledger schema join RFC 4, each with its condition (gap 8) | audit |
| 2026-12-11 | The review lane spec is copied in as step 7's first task, and the draft gate as step 8's (gaps 9 and 12) | audit |
| 2026-12-11 | The `ask` wrapper moves to the front of step 4, the first step that calls a model; step 6 keeps the CI explainer | audit |
| 2026-12-11 | Code from a PR the owner did not write never runs on the host. Review tier 3 waits for the box; step 7 builds tiers 0-2 | audit |
| 2026-12-11 | A lane that writes or runs code starts only on the owner's command until RFC 9.7 is answered; `stop`, `pause until` and `retry` are back in the reply grammar, and `resume` is added | audit |
| 2026-12-11 | Deferred work is listed in this plan with what brings each item back | audit |
| 2026-12-11 | Poll watches only the repos in settings. It keeps a snapshot and fires events for the owner's PRs and for PRs that ask for the owner's review. A repo's first poll fires nothing. `stalled` is 24 quiet hours (start) with a reviewer requested | audit |
| 2026-12-11 | Preflight, time limits, the lock and event ids are rules in RFC 5.3, 5.4 and 5.10. At home review-side events are proven on fixtures, and live at step 12 | audit |
| 2026-12-11 | State lives in a local folder of the owner's choosing, named in settings, outside the repo (RFC 9.9) | owner |
| 2026-12-11 | The chat route depends on the local setup: settings name it, code fixes none (RFC 9.2) | owner |
| 2026-12-11 | Local lanes run only while the machine is on; accepted, no other host (RFC 9.8) | owner |
| 2026-12-11 | Poll and notify go on the schedule at step 2, not step 9 | owner |
| 2026-12-11 | The baseline is kept as we build, from step 2 | owner |
| 2026-12-11 | What starts work without the owner: the owner's tickets, detail later (RFC 9.7) | owner |
| 2026-12-11 | The two commits made before the audit are rewritten without the removed wording, and `main` is force-pushed once | owner |
| 2026-12-11 | Step 0 closed: CI green on the first PR. Step 1 started on the amended RFC, on its own branch | audit |
| 2026-12-11 | Docs name roles, not people. Goal 7 reworded: the code names no company, client, person, repo or team; its tools are the stack in RFC 6 plus adapters | audit |
| 2026-12-11 | RFC 5.9 says what CI runs today. Lint, a ruleset on `main`, a names check and the box are open questions in RFC 9 | audit |
| 2026-12-12 | Step 2 is not started while PR 1, PR 2 and the step 1 gate are open; the session re-reviewed poll instead | Claude |
| 2026-12-12 | A repo's read is journalled (`pending.json`) and applied as one unit, replayed on the next start if killed; writes are flushed to disk; stored snapshots prove a first read (RFC 5.3) | Claude, from the re-review |
| 2026-12-12 | `review_requested` compares requests by id, so a request made again within one poll fires. At first sight `changes_requested` names only a request that still stands | Claude, from the re-review |
| 2026-12-12 | gh's real offline wording and client timeouts count as `network`. More review requests than one page, or a next page with no cursor, are refused rather than read as whole. Settings check types before ranges | Claude, from the re-review |
| 2026-12-12 | A state folder that cannot be written ends the run and is recorded as `could_not_run` with reason `state_unwritable` (RFC 5.3) | Claude, from the review of the fixes |
| 2026-12-12 | Not changed: a repo watched again after a gap fires what changed while it was unwatched, as RFC 5.4 says. Whether old changes should be silenced after a gap is a question for the owner | Claude, from the re-review |
| 2026-12-13 | PR 1 and PR 2 merged into `main` | owner |
| 2026-12-13 | The Now line said the step 1 live run was done; it is not. Corrected | owner |
| 2026-12-13 | Step 2 started, in four PRs: desk and Mac notification, chat when away, the schedule with its lock, the baseline. Claude merges each once review and CI pass | owner |
| 2026-12-13 | Comments made only by bots go to the desk, not a notification. Chat is a Slack incoming webhook in a keychain item named in settings, which the owner adds later | owner |
| 2026-12-13 | Notify saves the ids it handled before sending, so a kill costs one notification, never a repeat; its first run alerts nothing; done on the desk counts from the evening before the current day (RFC 5.5) | Claude |
| 2026-12-13 | Chat when away (step 2, piece 2): Slack incoming webhook from the keychain, sent while idle past `alerts.idleMinutes` (default 15) or the screen is locked; when away cannot be told, it sends. Notify state is kept per channel (RFC 5.5) | Claude |
| 2026-12-13 | The schedule (step 2, piece 3): launchd starts a tick every minute; it polls when the interval is due, then notifies, each under a limit; the tick holds the lock and hands it to its steps; a missed window, a held or broken lock and a step past its limit are run lines shown on the desk (RFC 5.10). The job runs the `node` first on PATH, not Homebrew's versioned folder | Claude |
| 2026-12-13 | Setup questionnaire (`npm run setup`), at the owner's request: it asks for every setting, keeping the current answer on Enter, writes the file only after every answer is in and the owner agrees, and offers to install the schedule with no as the default, so the schedule stays optional for anyone installing. The tick interval is now a setting (`schedule.tickSeconds`, default 60) | Owner, built by Claude |
| 2026-12-13 | A review of setup confirmed 9 findings, all fixed: Enter keeps a value already in the file as it is; numbers and hours take fractions where settings do; logins may hold underscores; a settings file that is not JSON stops setup, and the old file is kept as `.bak`; a linked file is written through the link; a failed write neither hangs nor leaves a temp file; `--state` and `VIG_CREW_STATE` reach the job; the tick is no longer than the shortest poll interval, and its early grace is at most half a tick; setup says a running schedule reads settings every tick | Claude, from the review |
| 2026-12-13 | A review of the schedule confirmed 7 findings, all fixed: a stale lock is broken under a second lock and read again first; the tick holds the lock for its whole run and hands it to its steps, so its own lines are never dropped; a bad-settings poll writes under the lock; held notes go to their own file; no false missed window at the switch between night and day; a clock set back makes a poll due; a state folder named at install goes into the job | Claude, from the review |
| 2026-12-13 | A review of chat when away confirmed 5 of 8 findings, all fixed: each send is saved as soon as it is done; a failed away check is on the desk; chat owes nothing and shows no old failure once the owner is back or chat is removed; Slack gets plain text (markup and link previews off); the lock is read in `ioreg` text mode | Claude, from the review |
| 2026-12-13 | A review of the desk and notify confirmed 8 of 10 findings, all fixed: comments on to do now stand until answered instead of leaving with the done window; a failed notification is sent again; format characters and `&` from GitHub are neutralised; the detail block links to the logs; tests now pin save-before-send and approvals on the desk | Claude, from the review |
| 2026-12-13 | Step 1 closed: run at the owner's request with their settings, 7 repos read, 5 PRs kept and checked against GitHub (state, draft, author, CI, decision, mergeable, requests, reviews, comments, head); a second run fired nothing | owner |
| 2026-12-13 | A repo watched again after a gap is quiet: a poll that finds a read repo no longer watched marks it away, and its next full read is a silent baseline (RFC 5.4). Overturns the row above | owner |
| 2026-12-13 | A review of that change confirmed 1 of 5 findings: the read on return still carried CI and merge state from before the gap, so a recovery or conflict from the gap could fire a poll later. Fixed: that read is a first read in every field but the counter. Not changed: the away mark is lost with a lost poll.json, the same as before the change (RFC 5.4) | Claude, from the review |
| 2026-12-13 | One home: this repo holds the crew, the lanes and the monitor, apart by folder and not by repo (lanes in `src/`, the crew in its own folder, the monitor under `tools/`). The private repo keeps only personal pieces. Confirms the 2026-12-11 rows | owner |
| 2026-12-13 | Issues on this repo are the work list, in six milestones, on a project board. This file keeps the gates and this log; the pick-up table is gone | owner |
| 2026-12-13 | Both stand: the script runs anything scheduled or unattended, and the main chat is how the owner directs ticket work by hand. The hand-run ticket workflow keeps working as it does today. The ledger stays in shadow mode until one of the two needs it to enforce. RFC 3 and 4 are amended under #22 | owner |
| 2026-12-13 | The monitor moves in ahead of step 11 (#20), with the scrub check run on it. The squad commands do not move; they retire (#30) | owner |
| 2026-12-13 | Repo rules (RFC 9.10): all three. oxlint, a ruleset on `main` that needs a PR and a green check, a names check in CI and before push (#14) | owner |
| 2026-12-13 | Licence: MIT (#15) | owner |
| 2026-12-13 | A PR opened by a coding agent in a repo the owner owns counts as the owner's; settings list which agent logins count (#16). Changes RFC 5.4 roles when built | owner |
| 2026-12-13 | The box (RFC 9.11): wanted at home, built before step 7 (#17) | owner |
| 2026-12-13 | A read-only tracker adapter moves up beside step 5, GitHub issues first (#42). The lead and planning backlog (#43 to #51) has no step until the owner picks one; team views measure flow, never people | owner |
| 2026-12-13 | The docs call the second place this runs "the second machine" (#10) | owner |
| 2026-12-13 | The baseline (step 2, piece 4) is merged (#12). It records every merged or closed PR in the watched repos, by any author, under its own lock. Lines are never rewritten, so the time of first approval and the count of review rounds were added before the first fill | Claude, from the review |
| 2026-12-13 | Repo rules built (#14): oxlint on correctness, and a names check of tracked files, branch commit messages and added lines, in CI and before push, with the private term list kept outside the repo. The ruleset on `main` waits for the owner | Claude |
| 2026-12-13 | Inventory answers (#19): scout retires with the squad; a generic web-performance agent moves here; the cloud kit folds into the step 11 install; the monitor and the cloud kit each get an RFC 4 row | owner |
| 2026-12-13 | Proposed, for the owner to confirm (#19): the work kit is rebuilt with the `ask` wrapper at step 4 (practice-app CI at step 12, if needed), not moved; the token audit moves with the cost log at step 4; the ledger's `squads` table becomes `units` and its tests move to `node --test` | Claude |
| 2026-12-13 | `main` is protected by a ruleset: a PR with one approval, the CI `check` job from GitHub Actions, no deletion or force-push; the owner may bypass only when merging a PR. Agents push and open PRs as the owner's agents App, with a token scoped to this repo (#60) | owner |
| 2026-12-13 | The schedule is installed through setup and ticks unattended; the 5 working days for the step 2 gate run Monday 14 to Friday 18 December (#11 closed) | owner |
| 2026-12-13 | Two more owned repos are watched as test beds; the baseline is refilled with them (89 PRs). One test-bed repo keeps agent PRs as someone else's, so the review-request path can be tested (#61) | owner |
| 2026-12-13 | Agent PRs count as the owner's per repo, from `who.agents` (#16, PR 62) | owner |
| 2026-12-13 | Prompts on push, PR and issue commands stay in the owner's settings; agents publish through the installed `agent-git` as the App, and the owner's approval on GitHub is the gate | owner |
| 2026-12-13 | `agent-git` design after four reviews: installed from a commit cloned from GitHub; token never on disk, scoped to one repo and one command's permissions, revoked after each call; pushes come from a bundle in the outbox, read by bare name; agents push only under `agent/`, never the default branch. The RFC's rejected "GitHub App" alternative is amended to allow it for agent identity only (#60) | Claude |
| 2026-12-13 | CI fits a repo of scripts: `check` on Linux and macOS, `names` in its own job before any package code runs, CodeQL, dependency review on PRs, workflow lint when `.github/` changes, Dependabot weekly with a 7-day cooldown. The ruleset requires the five checks that run on every PR, each pinned to GitHub Actions; the dependency graph is on; the private names list is a repo secret (#65) | owner |
| 2026-12-13 | The owner removed the prompts on push, PR and issue commands from their own Claude settings (release and hard reset still ask), and Claude merges vig-crew PRs once its review findings are fixed and every required check passes, with the owner's bypass and without approving as the owner | owner |
| 2026-12-13 | `agent-git` acts on a list of owned repos (`agent.repos`), still one repo per token. New verbs for the test bed: open a PR asking for review, close and delete only what the App made under its prefix (never a branch any other open PR uses, never in a fork), and review with a comment or a change request, never an approval. The test bed writes into the outbox only with exclusive, no-follow creates (#61) | Claude |
| 2026-12-13 | A live run showed an App comment on a PR needs Pull requests write, even through the issues endpoint (Issues write gets 403). Added `agent-git pr-comment`; `issue-comment` stays for issues. The test bed `comment` case uses `pr-comment` | Claude |
| 2026-12-13 | Each repo has a publish route. `app`: the repo is in `agent.repos`, agents publish through `agent-git` as the App and the owner approves. `owner`: every other repo, and all repos when `agent` is null; agents never hold the owner's credentials or push or post there, they prepare a local branch under the agent prefix and a PR draft in the outbox, and the owner publishes (or a Claude session does with the owner's OK on that item). Solo repos have no other approver, team repos have teammates and the owner often cannot install an App. `agent-git` is unchanged and still refuses repos outside `agent.repos`. `npm run route` prints a repo's route | owner |
| 2026-12-13 | The monitor's one screen (#21): build option 0 first (#74), a desk panel above today's page fed by `desk.json` from notify, then option A on the same model (#75, not started). The screen is open all day, so it is quiet by default and what waits stands out; Moving is grouped by project. Design in `docs/monitor-screen.md` | owner |
