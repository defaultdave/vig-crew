# Where things stand, and what carries over from the Night Shift plan

Written 2026-12-11 for an audit before implementation. It records what vig-crew is now, what exists, and how every part of the earlier Night Shift plan (private research, kept outside this repo) is kept, changed or deferred. Nothing in the old plan is dropped silently: each part is mapped below.

## 1. The shift in intention

| Night Shift plan (2026-12-10) | vig-crew (2026-12-11) |
|---|---|
| An overnight system; daytime stays as it is until a late stage | A daytime system that also runs overnight; night leans to planning, proof runs, review prep, fix-ups |
| Centre: unattended builds that end in draft PRs | Centre: noticing (PR watch), proving (before/after evidence), preparing (reviews, fix-ups). Builds are a later lane |
| Built on the work machine, home only for plumbing tests | Built and honed at home on personal projects, then ingested at work through settings |
| Tokens are scarce; $3 ceiling for anything that is not live work | Home tokens on the subscription are fine to spend; the cost log still runs so work numbers can be estimated |
| A plan for one setup | One public repo that becomes the whole agent ecosystem; personal pieces in a private overlay |
| Photo and video proof arrives at stage 4 | Proof is the top need and is built right after the watcher (plan steps 3-4) |

What stays the same: the orchestrator is a script, scripts before models, nothing posted without the owner's OK, untrusted input handled as untrusted, rules as mechanisms rather than prose, every lane proven on live work before it is scheduled.

## 2. What exists now

| Thing | State |
|---|---|
| Repo | Public on GitHub, `main` has one commit. CI (type check and tests on Node 25) green |
| Docs | `rfc.md` (what and why), `plan.md` (12 gated steps, decision log), `trace.md` (brief as requirements, each traced) |
| Code | `src/settings.ts`: loads and validates the settings file, with 3 table tests. `settings.example.json` |
| Stack | TypeScript 7 on Node 25 with type stripping, no build step, `node --test`, `gh` for GitHub |
| Plan position | Step 0 done apart from open questions. Step 1 (poll) is next |
| Existing pieces to absorb (RFC 4) | vig's global layer (agents, skills, review-swarm workflow, standards, rules), the work kit (guards, `claude-run`, `cost-audit`, stage 4 loop and sitter), the squad pipeline |
| Not yet in the RFC inventory | Ramble's own CI agent workflows (a bug finder and a nightly fixer built on the split-runner shape). They are the only scheduler-to-ticket runs on record and belong in the absorb list |

## 3. Night Shift plan, section by section

### The plan in ten lines

| # | Old line | In vig-crew |
|---|---|---|
| 1 | Settle unknowns first: billing, approvals, proof media storage, safe headless runs | **Kept for work** (plan step 12). At home, billing and approvals are moot; the safe-headless check still applies to every agent lane |
| 2 | Prove the pipeline attended on real tickets before scheduling | **Kept as a rule**: each lane's gate is live work (plan steps 3-8) before step 9 schedules anything |
| 3 | First overnight work is read-only | **Kept**: steps 1-7 are read-only or local-branch only |
| 4 | Overnight builds to a local branch | **Deferred**: a build lane plugs in later from vig's `/senior --loop`. Fix-ups (step 8) are the first code-writing lane |
| 5 | Real runtime: slots, reproduction, video | **Promoted, narrowed**: the proof lane (steps 3-4) runs base and head side by side. Full stack slots with leases are deferred |
| 6 | Draft PRs opened by the system | **Deferred**: needs approval at work; at home the owner opens PRs |
| 7 | Daytime lane and two-way Slack | **Promoted**: the day is the main use. Slack DM alerts at step 2; two-way Slack later |
| 8 | The orchestrator is a script, one short session per step | **Kept**, core (RFC 2.6, 5.1) |
| 9 | "Could not run" is a result that holds the work | **Kept in intent, missing from the RFC.** Gap 1 |
| 10 | Every stage has a test, an exit bar and a stop rule; the system proposes changes to itself | **Gates kept; stop rules and self-improvement missing.** Gaps 2 and 4 |

### Section 1. The shape

Runner, reader, builder, verifier, publisher and the five rules are **kept**. The runner is the poll loop plus the lanes. The reader is the review lane, the builder is the fix-up lane (and later the build lane), the verifier is the proof lane's judge, and the publisher is **deferred** (the owner publishes). "No session holds all three of untrusted text, secrets and outward write" is in RFC 5.8 in substance but not as a stated rule. Gap 3.

### Section 2. Hand-off

**Replaced** by plan step 12 (work ingest by settings and a numbered change file). The three pieces it said to bring from the personal setup (the review swarm, the split-runner workflow, the lease ledger schema) move to plan step 11 (absorb).

### Section 3. The stages

| Old stage | In vig-crew |
|---|---|
| 0 Answers before building | At home: done in effect. At work: step 12, with the asks list and the trap test |
| 1 Build the pipeline and pilot on live tickets | Spread across steps 1-8: each lane's gate is a live pilot. The 5 seeded bad diffs for the gate move to step 8 (fix-up lane) |
| 2 Read-only night shift (review prep, briefs, digest, report) | Review prep: step 7. Report: `desk.md` (step 2). Ticket readiness and briefs: **not yet planned** (gap 5). Comms digest: partly covered by PR events; tracker and chat digest deferred |
| 3 Overnight builds to a local branch | Deferred (build lane). Fix-ups at step 8 are the narrow first version |
| 4 Runtime: slots, repro, video | Repro and video: steps 3-4. Slots with leases, template databases: deferred |
| 5 Draft PRs | Deferred; needs approval at work |
| 6 Daytime lane, two-way comms, ticket movement | Alerts: step 2. Reply grammar: step 9. Outbox with send and ticket movement: deferred |
| 7 Scale and full self-improvement | Deferred; self-improvement basics are gap 4 |

### Section 4. The PR review lane

**Kept whole**: priority tiers, stack handling, tiers 0-3, the output format, confidence as PROVEN / CHECKED / HUNCH by what was done, the verdict rule, the safety rules, and learning from which comments were posted. Plan step 7. The spec should be copied into the RFC when step 7 starts, so it lives in this repo.

### Section 5. The draft gate

**Kept** for code-writing lanes (fix-ups now, builds later): every row is a recorded fact. The by-class checks move earlier: the visual and copy classes' before-and-after checks are exactly the proof lane (steps 3-4).

### Section 6. Where the agent runs

At home: the host, with worktrees per run and guards active. **The box** (container or VM with no GitHub route) is **deferred** until a lane needs to run untrusted PR code; review proof runs (tier 3) on other people's PRs need it. The audit finding that browser runs have never been dependable inside the check sandbox makes a browser spike the first task of step 3 (gap 6).

### Section 7. The morning report

**Kept** as `desk.md`, rewritten every poll under the three headings, with a morning edition after the night. The rule that "did not run", fallbacks and cost appear every day, even when empty, is **missing**. Gap 1.

### Section 8. Communication and talking back

**Kept**: replies are data in a fixed grammar, approvals count only from the owner, every inbound message is untrusted. Plan step 9. Slack alerts at step 2.

### Section 9. Audit, self-improvement, self-healing, spend rules

**Kept in intent, not yet planned.** No step builds the weekly check, the retry and dead-letter handling, no-progress stops, or the "the system proposes at most 3 small diffs a week" loop. Spend rules 1, 2, 5 and 6 still apply at home; rule 4 ($3 ceiling) applies only at work. Gap 4.

### Section 10. Day-one asks

**Kept for work**, unchanged, in plan step 12. Two are now urgent for the proof lane at work: where screenshots and video may be stored (ask 16) and seeded test users.

### Sections 11-13. Decisions, open questions, spikes

Decisions 1-7 still stand for the work machine. Open questions carry over, with two answered: 2 (build or switch on) is partly answered by building only what is the owner's, and 4 (who else benefits) is strengthened, since the proof lane helps reviewers who run no agents. Spikes 4 (a before-and-after clip under 10 MB) and 5 (evidence storage and who can open it) move to step 3.

### Appendices

- **A. Reuse, prove, fix, leave**: becomes the checklist for step 11. "Leave behind" stays left behind: the multi-role office pipeline, the two-lane merge design, Council agents as reviewers, a lead chat as orchestrator, dashboards before data.
- **B. Kit repair list**: fixed as each piece is absorbed in step 11.
- **C. Where each ask is answered**: superseded by `trace.md`.

### The trap test and change 001

The home trap test showed the push gate and the permission layer hold, and produced one fix to the guard settings. **Kept**: every agent lane here runs under the same guards, and the trap test is re-run against vig-crew's own agent lanes before step 9 schedules anything (gap 7).

### Findings that shaped this

Still binding: nothing has run scheduler to PR; checks that could not run were reported as passes; browser QA has never been dependable; prose rules recur, mechanisms hold; the orchestrating chat is the bill; cost tools undercount, so ratios are trusted over totals; unfiltered automation got switched off, so every lane needs a bar and a cap; small slices land.

## 4. Gaps for the audit

| # | Gap | Proposed fix |
|---|---|---|
| 1 | "Could not run" as a result, and the always-shown fields (did not run, fallbacks, cost) | Add to RFC 5.5 and the desk format; a test in step 2 |
| 2 | Stop rules per step | Add a stop-rule column to the plan |
| 3 | The "risky three" rule is implied, not stated | State it in RFC 5.8 and enforce it per lane by tool lists |
| 4 | Self-healing, weekly check, self-improvement loop, spend rules | A plan step after step 9 |
| 5 | Ticket readiness and briefs (old stage 2) | A planning-lane step, tied to open question 3 |
| 6 | A proven place to run a browser | First task of step 3 |
| 7 | Trap test against vig-crew's own agent lanes | Gate on step 9 |
| 8 | Ramble's CI agent workflows missing from the absorb list | Add to RFC 4 |
| 9 | The review lane spec lives only in the private research | Copy into the RFC at step 7 |

## 5. Open questions (from the RFC)

1. Which public repo stands in for other teams' PRs?
2. Slack workspace and webhook or bot.
3. Overnight planning: planning what, from where?
4. Thresholds: stalled after how long, poll intervals, caps.
5. Points at home, where there is no tracker.
6. Overlay mechanics and the order pieces move in.
