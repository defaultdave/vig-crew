# Inventory of the private repo

Issue #19. Written 2026-12-13. Read only: the file itself changes nothing in the private repo. Moves are marked in place; so far only A7 to A9 (2026-12-14). The step 11 gate in `docs/plan.md` ("every RFC 4 row is moved, left in the overlay or retired, on record") is answered by this file, and each later move names the row it carries out.

The private repo is the one that holds the personal setup today: a global layer (agents, skills, rules, standards, a workflow, hooks, a ledger), the squad pipeline, a monitor, and a cloud kit. Relative paths below are inside it. Names, people and machine paths from it are left out on purpose, so a row says "the owner's name" and not the name.

## Marks

| Mark | Meaning |
|---|---|
| **move** | Generic. Comes into this repo, one piece at a time, scrubbed first (RFC 4, decided 2026-12-11). The last column says what must be scrubbed or proven before it lands |
| **moved** | A **move** row that has come in, scrubbed and passing `npm run crew-check`. The private copy stays until the owner swaps it (`crew/README.md`, "Installing the pieces") |
| **overlay** | Personal or tied to one person's setup. Stays in the private repo, which becomes the overlay installed on top of this one |
| **retire** | Replaced by a lane, a decision or a newer piece. Not moved; removed from the private repo once its replacement is in |
| **?** | Could not be classified from the files alone. Each one is a question in "Questions for the owner" |

## Scrub checks used below

Every move runs the names check (#14). These are the kinds of finding this inventory saw, so a row can say which one applies.

| Code | What it is |
|---|---|
| N | The owner's name, or a personal repo or product name, in prose, examples or comments |
| P | A machine path (home folder, workspace folder, a symlink target) in a comment, a hook example or a default |
| E | An environment variable, folder or file name that carries the private repo's name; becomes a setting or a neutral name |
| X | An example tied to one company, client or app; replace with a neutral one |
| T | No test or check yet; one is added before it moves |

## 1. Agents

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| A1 | `pm` (global/agents) | agent | Project manager: loads a project's PM card and memory, keeps status and decisions, starts units | move | Generic role; RFC 4 lists it in the crew | N heavily (about 30 mentions of the owner and personal project lists); the portfolio mode names a personal workspace root, so it reads that from settings; E |
| A2 | `senior` | agent | Implements one ticket in production style, runs the quality gates | move | Core crew member | Clean on the names grep; prove the scope echo still holds with the lanes' tool lists |
| A3 | `review` | agent | Reviews a diff for bugs, security and maintainability | move | Core crew member; the review lane calls it | Review agent's shell use is proven at step 7 (carry-over, appendix A) |
| A4 | `qa` | agent | Browser-based test of the frontend through Playwright | move | Core crew member | Browser runs have never been dependable (carry-over); prove with the step 3 spike first |
| A5 | `tech-pm` | agent | Triages issues, refines requirements, plans work | move | Core crew member | None found |
| A6 | `pr-manager` | agent | Stacked PR chains: order, stack blocks, mechanical rebases | move | Generic; uses `rebase-auditor` | Needs K6 (rebase-auditor) to move with it |
| A7 | `spec-compliance` | agent | Per-criterion pass or fail on a diff (haiku) | **moved** (2026-12-14, `crew/agents/spec-compliance.md`) | Narrow checker | None found |
| A8 | `a11y-audit` | agent | WCAG 2.2 AA audit of a frontend diff (haiku) | **moved** (2026-12-14, `crew/agents/a11y-audit.md`) | Narrow checker | None found |
| A9 | `perf-check` | agent | Performance anti-pattern check on a React diff (haiku) | **moved** (2026-12-14, `crew/agents/perf-check.md`) | Narrow checker | None found |
| A10 | `architecture-audit` | agent | Layer, leak and swallowed-error check (haiku); reads the project's architecture file, else the default | move | Narrow checker | Moves with the default standard (S2) it falls back to |
| A11 | `critical-thinker` | agent | Council: weak assumptions and unsupported claims | move | RFC 4 lists the Council in the crew | None found |
| A12 | `know-it-all` | agent | Council: devil's advocate, edge cases | move | Same | None found |
| A13 | `creative-peer` | agent | Council: generative options | move | Same | None found |
| A14 | `snidely` | agent | Council: inverse signal, reads enthusiasm as a warning | move | Same | None found |
| A15 | `synthesizer` | agent | Reads the Council's output for consensus and gaps (opus) | move | Same | None found |
| A16 | `baseline` | agent | Unprimed control for the Council | move | Same | None found |
| A17 | Personal assistant agent (untracked, local only) | agent | Manages a notes vault, todos, goals and daily plans | overlay | Personal; names a vault | Never moves |
| A18 | Web performance specialist agent (untracked, local only) | agent | Performance questions, drills, article drafts | move | Owner answered 2026-12-13: a generic version comes over | N and X: strip the personal persona, memory and examples; keep the method |
| A19 | `benchmark` agent (`.claude/agents`) | agent | Scores benchmark phases of the squad pipeline | retire | Measures `/team`, which retires (#30) | Retire with the squad commands |

## 2. Skills

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| K1 | `decompose-ticket` (+ 3 worked examples) | skill | Cuts a ticket into reviewable pieces before code | move | Entry point in RFC 4 | X in the examples if any are company-flavoured; none found by grep |
| K2 | `design` | skill | Writes or reviews an RFC or design doc | move | Entry point in RFC 4 | None found |
| K3 | `plan-project` (+ templates, references, lib, `bin/plan.mjs`) | skill | Intake, plan, range estimate, proposal, tickets | move | Entry point in RFC 4; has code | X: the SKILL and the project-setup reference name personal projects; T: `bin/plan.mjs` (the CLI) has no test; `lib/` has a test against the skill's example plan, which moves with it |
| K4 | `pm` skill (`SKILL.md`, `CARD.md`) | skill | `/pm` entry that starts the pm agent in the current chat; the card template | move | Pairs with A1 | N (owner name in both); the card template is generic, the personal card contents stay out |
| K5 | `pr-images` (+ `bin/capture.mjs`, `bin/verify.sh`) | skill | Screenshots into a PR body without committing images | move | Matches the proof lane's evidence need (plan steps 3 and 4) | N and X heavily: the body cites personal repos, decision records and a rule dated by the owner; rewrite those as the generic rule. T: the two scripts have no test |
| K6 | `rebase-auditor` (+ `bin/rebase-auditor.sh`) | skill | Pre and post rebase snapshot; surfaces silent deletions | move | Entry point in RFC 4; used by A6 | T: add a test with a fixture rebase |
| K7 | `review-pr` (+ `specialists-enabled.txt`) | skill | Review, QA and enabled specialists against an existing PR | move | RFC 4 entry; the review lane reuses its prompts | The enabled-specialists file becomes a setting; the output-target doc D1 moves with it. Drop the optional squad-office dispatcher block and the office specialists path (the bundled list or a setting replaces them) |
| K8 | `senior` skill (`SKILL.md`) | skill | `/senior <ticket>`: worktree, scope manifest, senior agent, gates, stops before push | move | RFC 4 entry; hand-run ticket work keeps working (plan log, 2026-12-13) | P and N: paths in examples; keep the stop-before-push rule |
| K9 | `senior` loop (`loop.md`) | skill | `--loop` method: one unit through build, gate, review, fixes, publish | move | RFC 4: ideas for the later build lane. Reference only, never wired | N about 15 mentions of personal projects and cards; mark as reference, not a runnable lane |
| K10 | `scout` skill (`.claude/skills`) | skill | Weekly digest of changes to the Claude and agent landscape, with a state file | retire | Owner answered 2026-12-13: retires with the squad | Retire with the squad commands (#30) |
| K11 | `benchmark` skill (`.claude/skills`) | skill | Runs the squad benchmark prompt | retire | Measures `/team`, which retires | Retire with the squad commands |
| K12 | Synced app skills (`global/skills/synced`, ignored) | skill | Skills the desktop apps sync into the user folder | overlay | Not authored in the repo; ignored by git | Nothing to move |
| K13 | Trash folder (`global/skills/.trash`, untracked) | skill | Old skills set aside | retire | Not part of the repo's content | Owner empties it |

## 3. Workflow, rules, standards

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| W1 | `review-swarm.js` | workflow | Haiku finders per dimension, dedupe in code, one verifier per finding, one verdict file | move | RFC 4: review lane tiers 1 and 2 (step 7) | T: it has no test; the workflow's pure parts (dedupe, render) get one. Name check clean |
| R1 | `scope-discipline` | rule | Scope manifest, echo before coding, reviewers audit the diff | move | RFC 4: shipped default rule set; always loads | Points at a rationale doc (R4); that doc moves with it |
| R2 | `code-standards` | rule | Short form of the code standards; loads on JS or TS files | move | Same | None found |
| R3 | `quality-gates` | rule | What gates run and in what order; loads on JS or TS files | move | Same | None found |
| R4 | Rule rationale docs for R1 to R3 (`docs/rules`) | doc | The why and history behind each rule | move | Rules link to them | Two of the five (office-discipline, scope-collision) retire with R5 and R6 |
| R5 | `office-discipline` (rule and its rationale doc) | rule | Every squad start or stop goes through the per-checkout dispatcher | retire | Describes the squad office | Retire with the squad commands |
| R6 | `scope-collision` (rule and its rationale doc) | rule | How squads with overlapping scope are reconciled | retire | Same | Same |
| S1 | `react-nextjs.md` (156 rules, 12 sections) | standard | The full rule set; rules marked A adapt per project | move | RFC 4: shipped default; already written company agnostic | Names check; check that cited sources still resolve |
| S2 | `architecture.md` | standard | Default layer rules; a project's own file replaces it | move | Same | None found |
| S3 | `stack-decisions.md` | standard | Template that settles the A rules per project | move | Same | None found |
| S4 | `standards/README.md` | standard | Index and how to use them | move | Same | Text says the folder is a symlink on one machine; reword. The lines on enabling specialists point at the squad office file that retires (SQ-B); point them at the setting |

## 4. Hooks and guards (in the repo)

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| H1 | Command guard (`secret-guard.sh`) | hook | Blocks shell commands that name credential files | move | RFC 4: the safety layer every session runs under | T: no test file; a table test of blocked and allowed commands first. Also copied by the cloud kit (C1) |
| H2 | Branch delete guard | hook | Allows deleting only unit-style branches without a prompt, asks otherwise | move | A guard; the policy is small and generic | E: the branch prefix becomes a setting; T |
| H3 | Ledger hook (`dispatcher-hook.sh` and its test) | hook | One hook script for every event; turns payloads into ledger calls | move | Goes with the ledger (L1) | Moves with L1; its test already exists |
| H4 | Test output trimmer (`trim-test-output.sh`, `trim-view.sh`) | hook | Keeps long test output short, saves the full log | move | Useful guard for token cost | Wired in at user level and runs on every shell call (its header comment still says draft, which is out of date); T: it has no test. P and N in the how-to-enable comment |
| H5 | Token tracker (`.claude/office/hooks`) | hook | Credits agent token cost to the per-checkout dispatcher | retire | Writes to the squad office's database | Retire with the squad commands; the cost log in this repo replaces it (step 4) |
| H6 | Project settings that wire H5 (`.claude/settings.json`) | config | Project-level hook entry for the token tracker | retire | Wires only H5 | Same |
| H7 | User-level hook wiring (monitor emitter on 10 events, ledger hook on its events, and the PreToolUse shell-call guards H1, H2 and H4) | config | Lives in the user's settings, outside the repo, with dated backups beside it | overlay | Per-machine; the install step writes it from a template | Not read here. The install step in step 11 generates it from this repo's pieces, including the PreToolUse guards |

## 5. The ledger

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| L1 | Machine-wide ledger CLI (`global/bin/dispatcher.sh`) | ledger | Capacity ledger: leases, counts, token log, would-refuse log. Shadow mode only: never refuses | move | Plan log 2026-12-13: stays in shadow mode until a lane needs it to enforce; RFC 4 keeps its schema for stack slots | E: the database folder and event folder env names; P in defaults; proven as is (it has tests) |
| L2 | Ledger schema (`schema.sql`) | ledger | Tables for meta, resources, sessions, squads, leases, token log | move | RFC 4 row, "lease ledger schema" | Rename the `squads` table to `units` (the monitor already says units); owner answer 2026-12-13, proposed, to confirm (Q4) |
| L3 | Command-to-lease table (`dispatcher-commands.tsv`) | ledger | Which shell commands take which leases | move | Config of L1; "until project cards hold it" | Becomes a setting |
| L4 | Ledger tests (`dispatcher.test.sh`, `testlib.sh`) | script | Run against a scratch folder so the real database is untouched | move | Tests travel with the code | Port to `node --test` when it moves (repo rule); proposed, to confirm (Q4) |
| L5 | Ledger doc (`global/docs/dispatcher.md`) | doc | How the ledger works, resources, caps | move | Documents L1 | N and P in the examples |
| L6 | Per-checkout dispatcher (`.claude/office/bin/dispatcher.sh`, `schema.sql`) | ledger | The squad office's own capacity database | retire | Used by `/team`; `review-pr` (K7) calls it only when present; shares nothing with L1 | Retire with the squad commands |

## 6. The monitor (move, #20)

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| M1 | Monitor server (`tools/.../server`: config, http, main, runs, server, tail; 5 test files) | monitor | Local read-only server: reads event files, groups runs, serves the dashboard | move | Plan log 2026-12-13: moves in ahead of step 11 (#20) | E: default event folder and env names; the scrub check runs on it (#20) |
| M2 | Monitor dashboard (`ui`: office view, timeline, alerts, units; 13 files) | monitor | The one-screen view of runs, with stuck and repeat-rejection alerts | move | Same | N and X in sample data if any; the one-screen rework is #21 |
| M3 | Event emitter (`emit/emit.mjs`, `lib.mjs`, test) | monitor | User-level hook that writes events | move | The capture half of the monitor | P: README hook example has a machine path; E |
| M4 | Verdict watcher (`emit/watch-verdicts.mjs`) | monitor | Watches verdict files and turns them into events | move | Hosted by the server | E |
| M5 | Shared state (`shared/state.mjs`, test) | monitor | Pure state logic used by server and UI | move | Part of the monitor | The test names a personal repo; replace with a neutral one (X) |
| M6 | Monitor testbed (`testbed/`: run script, watcher, template project, README) | monitor | Fake project used to exercise the monitor end to end | move | Proof that the monitor works | X: the run script points at a real PR in a personal repo; use a fixture. P |
| M7 | Monitor config and package files (`config.json`, `package*.json`, `tsconfig.json`, README) | monitor | Thresholds, scripts, docs | move | Part of the monitor | P in README; node floor 23.6 against this repo's Node 24 |
| M8 | Monitor event folder (`.vig-events`, ignored) | monitor | Event logs and local state | overlay | Runtime state, never in git | Not moved. This repo's state lives in the folder named in settings |

## 7. Cloud kit

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| C1 | Cloud kit (`bin/cloud-kit.mjs`, `cloud-kit/kit.mjs`, `kit.json`, `kit.test.mjs`) | tool | Copies the crew into a project's `.claude/` so cloud sessions (which see only the clone) get the same team; check for drift | move | Generic mechanism; the crew moving here changes its source | N and E: `kit.json` names the source repo and a personal convention file; the source becomes this repo; the test names personal repos. Owner answered 2026-12-13: folds into the step 11 install. One kit entry copies D2 (overlay), so it needs the generic conventions file D2 promises, or the entry is dropped (Q5) |
| C2 | Cloud kit generated files (`cloud-kit/files/`: a GitHub rule, a README, a Playwright server script) | tool | Files the kit writes into other repos | move | Same | The GitHub rule says to leave PR creation to the owner by name (N) |
| C3 | Cloud sessions doc (`docs/cloud-sessions-dev-team.md`) | doc | How cloud sessions get the team | move | Documents C1 | N and X |

## 8. Squad pipeline (retire, #30)

All of this retires. The hand-run ticket workflow (K8) keeps working; scheduled and unattended work moves to scripts (plan log 2026-12-13).

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| SQ-T | `/team` command | command | Orchestrates tech-pm, senior, review, qa for an issue | retire | The orchestrator is a script, not a chat (RFC 3). Lanes replace it | #30 |
| SQ-S | `/team-sitter` command | command | Babysits the pipeline: merges approved PRs, starts the next work | retire | A lane and the poll replace it; merging is not unattended here | #30 |
| SQ-F | `/foreman` command | command | Squad status, start, stop, publish | retire | Replaced by the desk and the schedule | #30 |
| SQ-M | `/merge-desk` command (+ `merge-desk.sh`) | command | Per-repo merge queue worker | retire | Nothing is merged without the owner (RFC 3) | #30 |
| SQ-O | `/overseer` command (+ `overseer.sh`) | command | Read-only patrol of squads: stalls, zombies, stale merges | retire | The poll's "could not run" and run lines cover it | #30 |
| SQ-V | Wayfinding command for the private repo itself | command | Reads state, roadmap and issues; presents next steps | retire | `/pm` covers status and next steps | #30 |
| SQ-B | Board renderer (`board.sh`) and the office's other scripts and files (`specialists-enabled.txt`, state files; its `schema.sql` is L6) | script | Renders the squad board and holds office state | retire | Outputs of the squad office | #30 |
| SQ-R | Team reference (`.claude/docs/team-reference.md`) | doc | Reference for the squad pipeline | retire | Describes retired pieces | #30 |
| SQ-C | Scout state helper (`scout.sh`) and state file | script | Snapshot helper for K10 | retire | Follows K10: owner answered 2026-12-13 | Retire with K10 |

## 9. Root, docs and local-only files

| # | Piece | Kind | What it does | Mark | Reason | Before it moves |
|---|---|---|---|---|---|---|
| D1 | Agent output target (`global/docs/agent-output-target.md`) | doc | Comment-mode or file-mode output for review agents | move | The review agents point at it | None found |
| D2 | Global instructions (`global/CLAUDE.md`) | config | The entry table, agent split, conventions loaded in every project | overlay | Personal paths and the owner's workflow; this repo ships its own README of entry points | A generic version is written for this repo when the install step exists |
| D3 | Repo `CLAUDE.md`, `README.md`, `.gitignore` | doc | The private repo's own instructions and ignores | overlay | Describe the private repo | None |
| D4 | Design notes (`docs/designs`, 6 files) | doc | Past designs: the one-orchestrator RFC, push check, command guard, work kit, monitor handoff, skills adoption | retire | History and rationale; the live decisions are already in this repo's RFC and plan. Several name personal projects | Re-read each once and open an issue here for anything still open (Q6), then retire; the one-home decision keeps only personal pieces in the overlay |
| D5 | Private planning notes (`docs/**/local`, ignored) | doc | Local planning | overlay | Ignored by git on purpose | None |
| D6 | Personal commands, gitignored (13 files) | command | Personal command files | overlay | Personal, gitignored by design | None |
| D7 | Local runtime state (`.claude/memory`, `.claude/worktrees`, office database, logs, `settings.local.json`, a scheduler lock file) | config | Per-machine state, all ignored by git | overlay | Never in git | The step 11 install handles `settings.local.json` the way it handles H7 |

## 10. Pieces named in RFC 4 that are not in the private repo

RFC 4 lists pieces that come from "the work kit" and "the practice app's CI". The private repo does not hold them, so this inventory could not mark them against files. They are marked here as the RFC decided, and Q2 asks where they are.

| # | Piece | Kind | Mark | Note |
|---|---|---|---|---|
| X1 | Push gate, GitHub and tracker write guards, cache guard | hook | retire | Not in the private repo, so nothing moves. Rebuilt with the `ask` wrapper at step 4 (proposed 2026-12-13, owner to confirm) |
| X2 | `claude-run`, `cost-audit` | script | retire | Not in the private repo, so nothing moves. Rebuilt as the `ask` wrapper and the cost log at step 4 (proposed, owner to confirm) |
| X3 | Token audit script (kept outside git) | script | move | Moves with the cost log at step 4, scrubbed and with a test (proposed 2026-12-13, owner to confirm; Q2) |
| X4 | Split-runner CI workflows: nightly fixer and bug finder | script | retire | Not in the private repo, so nothing moves. Rebuilt at step 12 if needed (proposed, owner to confirm); the finder only with a bar and a cap (RFC 4) |
| X5 | Local sitter and stage 4 loop | script | retire | RFC 4: ideas only, rebuilt as script-driven steps for the later build lane; K9 holds the ideas |

## Counts

| Mark | Rows |
|---|---|
| move | 56 |
| overlay | 9 |
| retire | 23 |
| ? | 0 |

(Counted over the rows above; rows that group many files, such as the monitor server or the examples of a skill, count once.)

## RFC section 4, row by row

| RFC 4 row | Mark | Inventory rows | Note |
|---|---|---|---|
| Agents: the crew, the narrow checkers, the Council | move | A1 to A16 | Two personal agents (A17, A18) stay in the overlay; one benchmark agent (A19) retires |
| Skills: `plan-project`, `decompose-ticket`, `design`, `review-pr`, `senior`, `pr-images`, `rebase-auditor` | move | K1 to K9 | Also `pm` (K4). `scout` is a question (K10); `benchmark` retires (K11) |
| `review-swarm` workflow | move | W1 | Step 7 |
| Guards: push gate, secret guard, GitHub and tracker write guards, cache guard | move (H1, H2); rebuilt (X1) | H1, H2, X1 | The secret guard and the branch guard move. The rest are in the work kit, not here: rebuilt with the `ask` wrapper at step 4 (proposed, Q2) |
| `claude-run`, `cost-audit` | rebuilt (X2); token audit moves (X3) | X2, X3 | Not in the private repo. Rebuilt as the `ask` wrapper and cost log at step 4; the token audit script moves with the cost log, scrubbed and tested (proposed, Q2) |
| `/senior --loop`, local sitter | move (ideas only); sitter retires | K9, X5 | Reference for the later build lane, not wired |
| Split-runner CI workflows: a nightly fixer and a bug finder | rebuilt if needed | X4 | Not in the private repo; step 12 if needed (proposed, Q2) |
| Lease ledger schema | move | L1 to L5 | Shadow mode. The per-checkout ledger (L6) retires |
| Squad pipeline: `/team`, foreman, merge desk, overseer | retire | Section 8 (SQ rows), A19, K11, R5, R6, H5, H6, L6 | Decided 2026-12-13 (#30). Not "folded or retired" any more: all retire |
| Standards and rules | move | R1 to R4, S1 to S4 | The two squad rules retire (R5, R6) |
| New: poll, notify, proof, my PRs, review queue, fix-ups, schedule | not from the private repo | none | Built here, so nothing to mark |

Two rows are proposed for RFC 4, which the coordinator amends:

| New RFC 4 row | Mark | Inventory rows | Note |
|---|---|---|---|
| The monitor: server, dashboard, emitter, verdict watcher, shared state, testbed | move | M1 to M7 | Decided 2026-12-13 (#20); moves ahead of step 11 |
| The cloud kit: copies the crew into a project's `.claude/` for cloud sessions | move, folded into the step 11 install | C1 to C3 | Owner answered 2026-12-13 (Q5) |

The root and local files (D1 to D7) have no RFC 4 row; they are overlay, retire or the review agents' output doc.

## Questions for the owner

1. **Scout (K10, SQ-C).** Answered 2026-12-13: retire with the squad.
2. **Work kit and practice-app CI (X1 to X4).** Proposed 2026-12-13, owner to confirm: the work kit pieces are not moved because they are not in the private repo; they are rebuilt with the `ask` wrapper at step 4 (guards, cost log), and the token audit script moves with the cost log at step 4, scrubbed and with a test. The practice app's CI workflows are rebuilt at step 12 if needed, not moved.
3. **Performance specialist (A18).** Answered 2026-12-13: a generic version comes over (move, scrub N and X).
4. **Ledger shape (L2, L4).** Proposed 2026-12-13, owner to confirm: rename the `squads` table to `units` (the monitor already calls them units), and port the bash tests to `node --test` when it moves (repo rule).
5. **Cloud kit (C1 to C3).** Answered 2026-12-13: folds into the step 11 install. RFC 4 gets a row for it and one for the monitor (mapping above).
6. **Design notes (D4).** Open. The coordinator is listing the open decisions in the six notes for the owner. The row is marked retire after a re-read, with an issue opened here for anything still open.
