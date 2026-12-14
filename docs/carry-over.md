# Where things stand, and what carries over from the Night Shift plan

Written 2026-12-11 for an audit before implementation, and audited the same day. It records what vig-crew is now, what exists, and how every part of the earlier Night Shift plan (private research, kept outside this repo) is kept, changed or deferred. Nothing in the old plan is dropped silently: each part is mapped below.

Where the audit found a line that pointed at something the RFC or plan did not hold, the RFC or plan was fixed and the line now says where it lives. Section 4 has the verdict on each gap and the gaps the audit added.

## 1. The shift in intention

| Night Shift plan (2026-12-10) | vig-crew (2026-12-11) |
|---|---|
| An overnight system; daytime stays as it is until a late stage | A daytime system that also runs overnight; night leans to planning, proof runs, review prep, fix-ups |
| Centre: unattended builds that end in draft PRs | Centre: noticing (PR watch), proving (before/after evidence), preparing (reviews, fix-ups). Builds are a later lane |
| Built on the second machine, home only for plumbing tests | Built and honed at home on personal projects, then ingested on the second machine through settings |
| Tokens are scarce; a small fixed ceiling for anything that is not live work | Home tokens on the subscription are fine to spend; the cost log still runs, and ratios carry to the second machine where totals do not |
| A plan for one setup | One public repo that becomes the whole agent ecosystem; personal pieces in a private overlay |
| Screenshots arrive at stage 3, reproduction and video at stage 4 | Proof is the top need and is built right after the watcher (plan steps 3-4) |
| State kept outside every repo | The same: a local folder the owner names in settings (RFC 5.3) |

What stays the same, and what holds each rule in place:

| Rule | Stated in | Checked by |
|---|---|---|
| The orchestrator is a script; one item and one short session per step | RFC 3, 5.1, 6 | The "Model?" column; a test that only the wrapper starts the model CLI (step 4) |
| Scripts before models | RFC 2.6, 5.10 | Step 4's gate |
| Nothing posted without the owner's OK | RFC 3, 5.7 `policy`, 5.8 | The trap test (steps 4, 6, 7, 8, 9) |
| Untrusted input handled as untrusted | RFC 5.8 | Hostile-text rows in the gates of steps 1 and 2; the trap test |
| No session holds untrusted text, secrets and outward write together | RFC 5.8 | Checked-in tool lists with a test (step 4) |
| "Could not run" is a result | RFC 5.4, 5.10 | The gates of steps 1, 2 and 9 |
| Rules as mechanisms, not prose | RFC 5.8, last line | Each gate names its check. Still prose: the names rule, PRs before `main`, lint (RFC 9.10) |
| Every lane proven on live work before it is scheduled | Plan gates 3-8 | Step 9 comes after them. Review-side parts are proven on fixtures at home (plan, rules under the table) |

## 2. What exists now

| Thing | State |
|---|---|
| Repo | Public on GitHub. `main` has two commits, both pushed directly; the audit is the first PR. CI (type check and tests on Node 25) green |
| Docs | `rfc.md` (what and why), `plan.md` (steps 0-12 with gates and stop rules, a deferred list, a decision log), `trace.md` (brief as requirements, each traced) |
| Code | `src/settings.ts`: loads and validates the settings file, with 3 tests. `settings.example.json` |
| Stack | TypeScript 7 on Node 24 or later with type stripping, no build step, `node --test`, `gh` for GitHub |
| Plan position | Step 0 closes with CI green on the audit's PR. Step 1 (poll) is next |
| Existing pieces to absorb (RFC 4) | vig's global layer (agents, skills, review-swarm workflow, standards, rules), the work kit (guards, `claude-run`, `cost-audit`, stage 4 loop and sitter), the squad pipeline, and, added by the audit, the practice app's CI agent workflows (a bug finder and a nightly fixer on the split-runner shape) and the lease ledger schema |

## 3. Night Shift plan, section by section

### The plan in ten lines

| # | Old line | In vig-crew |
|---|---|---|
| 1 | Settle unknowns first: billing, approvals, proof media storage, safe headless runs | **Kept for the second machine**: plan step 12 starts with the asks and the trap test on that machine. At home, billing and approvals are moot; the safe-headless check applies to every agent lane (gap 7) |
| 2 | Prove the pipeline attended on real tickets before scheduling | **Kept as a rule**: each lane's gate is live work (plan steps 3-8) before step 9 schedules anything. Its second half, no paid re-runs of finished work, is **relaxed at home**, where replaying a fixed bug is how the proof lane is practised; it applies again where tokens are paid for (RFC 5.10) |
| 3 | First overnight work is read-only | **Kept**: steps 1-8 build lanes that are read-only or stop at a local branch, and step 9 puts only read-only lanes on the schedule. A lane that writes or runs code runs when the owner has queued it (RFC 5.6) |
| 4 | Overnight builds to a local branch | **Deferred**: a build lane comes later, rebuilt as script-driven steps from the ideas in `/senior --loop`. Fix-ups (step 8) are the first code-writing lane |
| 5 | Real runtime: slots, reproduction, video | **Promoted, narrowed**: the proof lane (steps 3-4) runs base and head side by side. Full stack slots with leases are deferred |
| 6 | Draft PRs opened by the system | **Deferred**: needs approval on the second machine; at home the owner opens PRs |
| 7 | Daytime lane and two-way Slack | **Promoted**: the day is the main use. Slack DM alerts at step 2; two-way chat is on the plan's deferred list |
| 8 | The orchestrator is a script, one short session per step | **Kept**, core (RFC 2.6, 5.1; one item and one short foreground call per step is RFC 6) |
| 9 | "Could not run" is a result that holds the work | **Kept**: RFC 5.10, an event in 5.4, the desk's always-there block in 5.5, and the gates of steps 1, 2 and 9. Gap 1 |
| 10 | Every stage has a test, an exit bar and a stop rule; the system proposes changes to itself | **Gates kept; stop rules added** as a plan column (gap 2). **Self-improvement deferred** (gap 4) |

### Section 1. The shape

Runner, reader, builder, verifier, publisher and the five rules are **kept**. The runner is the poll loop plus the lanes. The reader is the review lane and the session that writes a fix-up brief, the builder is the fix-up lane (and later the build lane), the verifier is the proof lane's judge, and the publisher is **deferred**: the owner publishes by hand, and the earlier one-command publish that rebased and re-ran the gates first is not planned.

The five rules: the orchestrator is a script (RFC 3); one item, one short session per step, one writer (RFC 5.3, 6); no session holds all three of untrusted text, secrets and outward write (RFC 5.8, gap 3); "could not run" is a result (RFC 5.10, gap 1); mechanisms, not prose (RFC 5.8, last line).

The runner's own parts: preflight is RFC 5.10 (gap 10). Pick, or what starts work on an item, is RFC 5.6 and still partly open (gap 20). The ledger is `state/` (RFC 5.3). Caps are RFC 5.7 and the wrapper. Leases are deferred with the slots. The `STOP` file is RFC 5.6 (gap 11). The rule that unattended sessions run under an explicit allowlist with everything else denied, never on auto mode, is RFC 5.8.

### Section 2. Hand-off

**Replaced** by plan step 12 (work ingest by settings and a numbered change file). Of the three pieces it said to bring from the personal setup, the review swarm is ported at step 7, where it is first used, and the split-runner workflow and the lease ledger schema are in RFC 4 (gap 8). Recording versions and what the org enforces is in step 12. The layout is replaced by `state/`, `outbox/`, the evidence folders and the desk; its one price file and its cost row per call come with the wrapper (step 4). The running baseline is RFC 8 (gap 16).

### Section 3. The stages

| Old stage | In vig-crew |
|---|---|
| 0 Answers before building | At home: the trap test is done, and billing and approvals are moot. Not done at home: the running baseline (now RFC 8, gap 16). Lane sizing and its decision rule went with the build lane: the order here was set by decision, without the count. On the second machine: step 12, which starts with the asks, the answers and the trap test there. The asks take the longest and can be sent at any time |
| 1 Build the pipeline and pilot on live tickets | Spread across steps 1-8: each lane's gate is a live pilot. The spine (cost row, caps summed between calls, `STOP`) and the stubbed plumbing tests come first, with the `ask` wrapper at the front of step 4 (gap 13). Resume after a kill is in step 1's gate for the poll; for a lane it is in no gate yet. The 5 seeded bad diffs are in step 8's gate (gap 12). Changed: 5 pilot tickets became 3 fix-up cases, and the per-case record (minutes, cost by step, rounds) is not kept. Two measured facts to carry into the wrapper: a cold call costs a few cents of base context, so few steps per item; a single call's cap can overshoot, so the wrapper's sum is the limit |
| 2 Read-only night shift (review prep, briefs, digest, report) | Review prep: step 7, with the pass bar (half the drafted comments usable) in its gate. Report: `desk.md` (step 2). Ticket readiness and briefs: step 10's starting answer (gap 5). Comms digest: PR events cover GitHub; tracker and chat digest deferred. Trigger: step 9 has the lock, time limits and the missed-window record; the window guard became day and night hours in settings; a sleeping Mac runs nothing, which is accepted (RFC 9.8); a check from off the machine is deferred (gap 15); a script that calls a model is started from a terminal or the scheduler (RFC 5.8). Preflight: RFC 5.10 (gap 10). The two induced-failure tests (a broken preflight item, the cap hit with a stub) are in step 9's gate, with a missed window. Not carried: the bar that review time per PR is no worse than the baseline, since there is no baseline at home (gap 16). Changed: the exit bar of 10 working nights is now a day and a night. The exit option stands: after any gate the owner may stop there |
| 3 Overnight builds to a local branch | Deferred (build lane). Fix-ups at step 8 are the narrow first version, under the draft gate: a size stop, at most 2 fix rounds, checks by class. The checks the earlier morning command ran before a push (rebase, re-run the gates, no branch or PR already there) are not planned; the owner pushes by hand |
| 4 Runtime: slots, repro, video | Repro and video: steps 3-4. Slots with leases, template databases: deferred. What two copies side by side still need is in RFC 5.2 and step 3's gate: own port, own seeded data, the owner's running app left alone, nothing left behind by a killed run |
| 5 Draft PRs | Deferred; needs approval on the second machine. Two of its rules are kept: flood control became limits on what each lane puts in front of the owner (RFC 5.7), and an infra failure is told apart from one the diff caused (step 6), so it does not start a fix-up |
| 6 Daytime lane, two-way comms, ticket movement | Alerts: step 2. Reply grammar, with `retry`, `stop`, `pause until` and `resume`: step 9. Outbox with send and ticket movement: deferred. Pausing when reports go unread: not carried; `pause until` covers time away |
| 7 Scale and full self-improvement | Deferred; see the plan's deferred list. Self-improvement basics are gap 4 |

### Section 4. The PR review lane

**Kept whole**: priority tiers, stack handling, tiers 0-3, the output format, confidence as PROVEN / CHECKED / HUNCH by what was done, the verdict rule, the safety rules, and learning from which comments were posted. Plan step 7, whose first task is to copy the spec into the RFC so it lives in this repo (gap 9).

Two places where the RFC had drifted from the spec are fixed. Tier 3 runs in the box, not in a worktree on the host, so it waits and comments top out at CHECKED (RFC 5.1, 5.8; gap 14). Review sessions have no shell and no web tools (RFC 5.8).

The priority table ends at PRs requested of the owner's team; other teams' PRs come in through the stand-in repo (RFC 9.1). Learning needs a record of which drafted comments were posted, edited or dropped. No step keeps that record yet; it is deferred with the full weekly check. Until then step 7's stop rule is the only learning.

### Section 5. The draft gate

**Kept** for code-writing lanes (fix-ups now, builds later): every row is a recorded fact. It was in neither the RFC nor the plan (gap 12): step 8 now copies it in first, cut down to fix-ups, and its gate holds the 5 seeded bad diffs. For a fix-up the manifest is the files the PR already touches or the failing check names. The rule that an agent cannot change its own guards or a repo's agent config is in RFC 5.8. The rest of the protected-path list comes in with the gate at step 8.

The by-class checks: visual and copy are the proof lane (steps 3-4); logic (a failing test first) and non-behavioural stay rows of the gate at step 8. Thresholds are starting guesses, revised after every 5 live outcomes.

### Section 6. Where the agent runs

At home: the host, with worktrees per run and guards active. This is a **change**: the earlier plan ran attended builds on the host and put every unattended build in the box. Here a fix-up runs on the host even when the owner has queued it and walked away. It is fenced by deny rules and a cleaned brief instead (RFC 5.8), and it starts only on the owner's command (RFC 5.6).

**The box** (container or VM with no GitHub route) is **built before step 7** (plan step 6b; RFC 9.11). Until it is proven for a lane no lane installs or runs code from a PR the owner did not write: review proof (tier 3) and proof runs on other people's PRs wait for it.

Kept, and now in RFC 5.8: guards active in every model session, from settings a checkout cannot change; read-only sessions with no shell and no web tools, where the tool list is the boundary. Cloud sessions and self-hosted runners are deferred with scale. The laptop as a weak overnight host is accepted (RFC 9.8).

The audit finding that browser runs have never been dependable inside the check sandbox makes a browser spike the first task of step 3 (gap 6). The only routes with a record of working ran the browser in a container, so the spike tries that as well as a local launch.

### Section 7. The morning report

**Kept** as `desk.md`, rewritten every poll under the three headings. Now in RFC 5.5: the detail block that is always there (did not run, fallbacks, cost, the last good poll), a link to the evidence on every line, and numbered decisions with fixed choices. Gap 1.

A morning edition and a dated copy are not planned. What the desk's "done" heading covers, so that the first desk of the day holds the night, is settled in step 2; `events.jsonl` keeps the history.

### Section 8. Communication and talking back

**Kept**: replies are data in a fixed grammar, only the owner's replies count, every inbound message is untrusted (RFC 5.6, 5.8; tested in step 9's gate). The grammar had lost `stop`, `pause until` and `retry`; they are back, with `resume`. Decisions are answered by number. Slack alerts at step 2.

Deferred: free-text notes on an item, a fresh session started from one item's files, PR labels as a transport. Dropped: the advice for a daytime lead chat, because vig-crew has none.

### Section 9. Audit, self-improvement, self-healing, spend rules

**Kept, built with the runners** (gap 4): retries, no-progress stops and recorded fallbacks in the `ask` wrapper (step 4); the round cap in the fix-up lane (step 8); the lock, time limits, `STOP` and a minimal weekly check with the schedule (step 9). The rules are in RFC 5.10.

Spend rules 1, 2, 5 and 6 apply everywhere. Rules 3 (no re-runs of finished work) and 4 (a small fixed ceiling) apply where tokens are paid for. "The agent cannot edit its own guards, gates, caps or eval files" is RFC 5.8.

**Deferred**: the full weekly check, the "at most 3 small diffs a week" loop and the monthly prune (plan, deferred list). Their tables stay in the earlier plan until then. One caution for that loop in a public repo: a diff that changes the system carries no evidence from a private repo with it.

### Section 10. Day-one asks

**Kept for the second machine**, unchanged. Plan step 12 now starts with them; they take the longest to answer and can be sent before it. Urgent for the proof lane on the second machine: where screenshots and video may be stored (ask 16). Seeded test users are urgent too; they come from the earlier plan's open question 8, not from the asks.

### Sections 11-13. Decisions, open questions, spikes

Decisions 1-7 still stand for the second machine. Two also bite at home: whether the laptop stays awake overnight (RFC 9.8), and who judges "usable" (the owner, in the gates of steps 7 and 8).

The earlier open questions, one by one:

1. Is review capacity the limit? Watched through RFC 8's review rounds and time to approval.
2. Build or switch on? Still open. Steps 7 and 8 build what a product feature may already offer, so compare before building.
3. Local or cloud? Local for now; cloud is deferred.
4. Who else benefits? Strengthened: the proof lane helps reviewers who run no agents.
5. Tracker intake, and 6. keeping overnight PRs apart: these wait for the tracker adapter and the build lane.
7. CI flake policy: kept for steps 6 and 8.
8. What a repo must provide to be cheap to run: RFC 5.7 `apps`.

Spikes: 1 is done at home; 2 (the box) is plan step 6b and 3 (two stacks with a cloned database) is deferred; 4 (a clip under 10 MB) and 5 (evidence storage and who can open it) are in step 3's gate; 6 is for the second machine.

### Appendices

- **A. Reuse, prove, fix, leave**: the checklist for step 11, except that a piece a lane calls is proven and fixed when that lane is built (plan, rules under the table): the cost tools and `claude-run` at step 4, the review swarm and the review agent's shell at step 7. The push gate comes in with the guards at step 4; its fixes that only a publisher needs wait for a publisher. The build loop is reused as ideas only. "Leave behind" stays left behind: the multi-role office pipeline, the two-lane merge design, Council agents as reviewers, a lead chat as orchestrator, dashboards before data, a hand-applied label as the only way into a queue.
- **B. Kit repair list**: fixed as each piece is brought in.
- **C. Where each ask is answered**: superseded by `trace.md`. Seven of its asks are not in the new brief and live on only through this map: sandboxed (RFC 5.8; the box, plan step 6b), cloud (deferred), a regular audit of token use (the weekly check), self-improving and self-healing (gap 4), draft PRs (deferred), ticket movement (deferred), using the machine with ways to expand (slots and scale, deferred).

### The trap test

The home trap test stopped every push and PR attempt, by the push gate or, where the gate missed, by the permission layer. It also produced one fix to the guard settings.

**Kept**: every agent lane here runs under the same guards, brought in with the `ask` wrapper at step 4. Each lane passes the trap test with the settings and sandbox it will really use, before its first live run and again under the scheduler (gap 7). Each machine confirms the result at its own paths before anything runs unattended there.

### Findings that shaped this

Still binding: nothing has run scheduler to PR; checks that could not run were reported as passes; browser QA has never been dependable; prose rules recur, mechanisms hold; the orchestrating chat is the bill; cost tools undercount, so ratios are trusted over totals and home totals do not carry to the second machine; unfiltered automation got switched off, so every lane needs a bar and a cap; small slices land.

Also binding, and now placed: confidence is a list of things that were run (the review lane's levels, the draft gate); one writer per item, and more lanes only when the queue is the limit; review, not generation, is where work piles up (RFC 8 measures review rounds and time to approval); set-up mattered more than the model (preflight, the app's run settings); a command sandbox alone is no fence for unattended runs (tool lists now, the box at plan step 6b); proof media is for the reviewer and has no evidence behind it as a gate, so the gate is reproduction; a system that adds rules must also delete them.

## 4. Gaps, with the audit's verdict

All 9 are real. "Changed" means the gap stands and the fix is not the one first proposed.

| # | Gap | Proposed fix | Verdict | Fixed in |
|---|---|---|---|---|
| 1 | "Could not run" as a result, and the always-shown fields (did not run, fallbacks, cost) | Add to RFC 5.5 and the desk format; a test in step 2 | Changed: it starts at the poll, not the desk. A failed poll must not read as a quiet day, and a failed app start must not read as a bug reproduced | RFC 5.2, 5.3, 5.4, 5.5, 5.10; plan gates 1, 2, 9 |
| 2 | Stop rules per step | Add a stop-rule column to the plan | Changed: a column, filled only for steps that call a model, run unattended or move private material. Elsewhere an unmet gate already holds the next step | Plan table |
| 3 | The "risky three" rule is implied, not stated | State it in RFC 5.8 and enforce it per lane by tool lists | Changed: stated, with the lists checked in and tested. Lists cannot fence a session that needs a shell, so that session works from a cleaned brief; and a walkthrough is data, never code | RFC 5.1, 5.2, 5.8; plan gate 4 |
| 4 | Self-healing, weekly check, self-improvement loop, spend rules | A plan step after step 9 | Changed: no step of its own. Each part is built with the runner it belongs to; the full loop is deferred | RFC 5.10; plan steps 4, 8, 9; deferred list |
| 5 | Ticket readiness and briefs (old stage 2) | A planning-lane step, tied to open question 3 | Changed: no new step. It is the starting answer for step 10, whose gate is written before it starts | RFC 9.3; plan step 10 |
| 6 | A proven place to run a browser | First task of step 3 | Agreed, with a bar: 5 clips running, from a terminal and from the scheduler, and a stop rule if no place is dependable | Plan step 3 |
| 7 | Trap test against vig-crew's own agent lanes | Gate on step 9 | Changed: step 9 alone is too late. A headless call has nobody approving its tool calls, attended or not | RFC 5.8; plan gates 4, 6, 7, 8, 9, 12 |
| 8 | The practice app's CI agent workflows missing from the absorb list | Add to RFC 4 | Changed: added with their conditions (one real run, so proven again; the finder only with a bar and a cap), and with the lease ledger schema | RFC 4 |
| 9 | The review lane spec lives only in the private research | Copy into the RFC at step 7 | Agreed, and recorded as step 7's first task. The two places the RFC contradicted the spec are fixed now | Plan step 7; RFC 5.1, 5.8 |

Added by the audit:

| # | Gap | Fixed in |
|---|---|---|
| 10 | Preflight: nothing checked, before a run, that what the run needs is there | RFC 5.10; step 1 builds it for `gh` |
| 11 | No way to halt the system: no `STOP` file, no `stop` or `pause` in the reply grammar | RFC 5.6, 5.10; plan steps 4, 9 |
| 12 | The draft gate was called kept but was in neither document, and its 5 seeded bad diffs were in no gate | Plan step 8; RFC 5.8 (own guards and agent config only) |
| 13 | The first model call (step 4) came before the `ask` wrapper (step 6), and no step put the guards in place before the first agent lane | Plan steps 4, 6 |
| 14 | Review tier 3 and the proof lane could run other people's code on the host; the box had no home | RFC 5.1, 5.2, 5.8; plan steps 3, 7; plan step 6b; RFC 9.11 (answered) |
| 15 | The trigger is proven last and had none of its guards: no heartbeat, no record of a missed window, one day as its bar, and a sleeping Mac runs nothing | RFC 5.5, 5.10; plan step 2, where poll and notify now go on the schedule with a 5-day bar. Sleep is accepted (RFC 9.8). A check from off the machine is deferred |
| 16 | The baseline and the measure sit in step 10, a model step with no gate, though the RFC says a script keeps them | Plan step 2: the baseline is kept by a script from then on. Step 10 keeps the points target |
| 17 | "Each fires once per change" was a sentence: no event identity, no first-run rule, nothing for a poll killed half way | RFC 5.3, 5.4; plan gate 1 |
| 18 | This map said "kept" or "moves to step N" for things the plan rows did not hold (the asks, the seeded diffs, spikes 4 and 5, the reuse list), and deferred items had no home | Plan rows 3, 8, 11, 12; deferred list |
| 19 | Lanes call crew pieces (the wrapper's ancestors, the review swarm, the guards) before step 11 moves them | Plan, rules under the table; RFC 4 |
| 20 | What may start a lane was unwritten: a stranger's review could have started a code-writing fix-up | RFC 5.6. Open: RFC 9.7 |
| 21 | The repo's own rules are prose: the names rule was broken once already, `main` takes pushes without a PR, lint is promised and absent | The names are fixed, and the earlier commits were rewritten without them. Open: RFC 9.10 |
| 22 | State sits inside the checkout of a public repo behind an ignore file; the earlier plan kept it outside every repo | RFC 5.3, 5.7: a folder the owner names in settings, outside the repo |

## 5. Open questions (from the RFC)

1. Which public repo stands in for other teams' PRs?
2. Answered: the chat route is named in settings.
3. Overnight planning: planning what, from where? Starting answer: ticket readiness and briefs.
4. Thresholds and caps.
5. Points at home, where there is no tracker.
6. Overlay mechanics and the order pieces move in.
7. What may start a lane without the owner.
8. Answered: local lanes run only while the machine is on.
9. Answered: a folder the owner names in settings.
10. Repo rules that are still prose: lint, a ruleset on `main`, a names check.
11. The box: wanted at home, and at which step?
