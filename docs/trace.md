# Requirements trace

The brief, restated as requirements, then each item linked to where it is handled. Recheck after every decision.

## Brief (2026-12-11), as requirements

1. Move away from a night-shift-only setup; unattended overnight building performed poorly.
2. It still runs overnight, but it is used for work throughout the day, probably with more planning.
3. Do as much as possible with scripts instead of agents.
4. Watch for PRs whose CI failed.
5. Watch for change requests.
6. Help push PRs to approval: keep them ready, draft reviewer nudges, suggest reviewers, prepare fix-ups.
7. Help review PRs for the owner's team and for other teams.
8. Build and test on the home machine first; subscription tokens may be spent freely there.
9. Alert by desktop notification and a desk file, with a Slack DM when the owner is away.
10. Public repo, checked by its own GitHub CI.
11. Ingestible into a company workflow on the second machine.
12. Company agnostic: settings decide how it behaves.
13. Honed on personal projects, as vig was.
14. Combines everything already built into an autonomous team that moves the owner's work along.
15. A throughput target, in points per sprint, that the owner sets; the owner's work is mostly front end.
16. Because the work is mostly front end, the more the team does to set the owner up for success, the better.
17. Prove changes are right: reproduce bugs, show before and after with screenshots and video.
18. The repo is the whole ecosystem of agent work, not a PR watcher.

Added 2026-12-13, when the work was organised:

19. One home for all of it, tracked as issues like the owner's other projects.
20. The hand-run ticket workflow stays: building the owner's own tickets, not only PRs, messages and new tickets.
21. It serves an engineer who also leads: planning projects, managing other engineers, reviewing, and doing their own work.

Decisions made while settling the brief are in the plan's decision log.

## Trace

| # | Brief | Requirement | Handled in |
|---|---|---|---|
| R1 | 1 | Move away from the night-shift-only idea | RFC 1, 3; plan decision log |
| R2 | 2 | Still runs overnight | RFC 2.5, 5.7 `watch`; plan steps 9, 10; plan decision log |
| R3 | 2 | Used throughout the day | RFC 2.5, 2.2, 5.5; plan steps 1, 2 (on the schedule), 9; plan decision log |
| R4 | 2 | Probably more planning | RFC 2.5, 9.3 (open); plan step 10 |
| R5 | 3 | Scripts over agents wherever possible | RFC 2.6, 3, 5.1, 5.8 (one wrapper), 5.10 (spend); plan "Model?" column, step 4 (`ask` wrapper) |
| R6 | 4 | Watch for PRs where CI failed | RFC 2.2, 5.4 `ci_failed`; plan steps 1, 2, 6 |
| R7 | 5 | Watch for change requests | RFC 2.2, 5.4 `changes_requested`, `review_comment`; plan steps 1, 2 |
| R8 | 6 | Push PRs for approval: keep ready | RFC 2.3, 5.1, 5.4 `conflict`; plan step 5 |
| R9 | 6 | Push PRs for approval: draft nudges | RFC 2.3, 5.1, 5.4 `stalled`; plan steps 1, 5 |
| R10 | 6 | Push PRs for approval: pick reviewers | RFC 2.3, 5.1; plan step 5 |
| R11 | 6 | Push PRs for approval: agent fix-ups | RFC 2.3, 5.1, 5.6 `fix …`, 5.8; plan step 8 |
| R12 | 7 | Help review PRs for the team | RFC 2.4, 4 (`review-swarm`), 5.1, 5.4 `review_requested`, 5.8; plan step 7 |
| R13 | 7 | Help review PRs for other teams | RFC 2.4, 5.8 (code the owner did not write), 9.1 (open); plan step 6b (the box), step 7; plan decision log (one public repo, read-only) |
| R14 | 8 | Build on the home machine first | RFC opening paragraph; plan decision log; plan step 12 (work comes last; its read-only slice was brought forward, `docs/second-machine.md`) |
| R15 | 8 | Tokens on the subscription are fine at home | plan decision log; the cost log still runs (RFC 4, 5.5, 5.7 `caps`; plan step 4) |
| R16 | 9 | Alerts: Mac notification, file, Slack when away | RFC 5.4 (default alert), 5.5, 5.7 `alerts`, 9.2 and 9.8 (answered); plan step 2 |
| R17 | 10 | Public repo with own GitHub CI | RFC 5.9, 9.10 (answered; built except the ruleset, which the owner runs: README); `npm run lint`, `npm run names` and CI job `check`; plan step 0 |
| R18 | 11 | Ingest into company workflow on the second machine | RFC 2.7, 4 (the second machine's overlay), 5.7; plan step 12 |
| R19 | 12 | Company agnostic; settings decide behaviour | RFC 2.7, 5.7, 5.9, 9.10 (answered; names check built: `npm run names`, CI, pre-push hook); plan step 0 (settings example), step 1 (reads settings), step 12 |
| R20 | 13 | Hone it on personal projects, like vig | RFC 5.9; plan steps 3, 4 (Ramble) |
| R21 | 14 | Combine everything already built | RFC 4; plan step 11, and each lane step for the pieces it calls |
| R22 | 15 | Throughput target in points per sprint, set by the owner | RFC 2.8, 5.7 `measure`, 8, 9.5 (open); plan step 2 (baseline), step 10 (target) |
| R23 | 16 | Front-end work: the team sets the owner up for success | RFC 1, 2.1, 5.2, 5.7 `apps`, 9.3 (open: briefs); plan steps 3, 4, 10 |
| R24 | 17 | Prove changes: bug repro, before and after, screenshots and video | RFC 2.1, 5.2; plan steps 3, 4, 8 |
| R25 | 18 | The whole ecosystem of agent work, not a PR watcher | RFC title, 4; plan step 11 |
| R26 | 14 | An autonomous team that moves the owner's work along | RFC opening paragraph, 2.5, 5 (events feed the lanes; code-writing lanes wait for the owner), 5.6, 9.7 (open); plan step 9 |
| R27 | 19 | One home, tracked as issues | Plan "Where the work is tracked", decision log; issues #18 to #21, #53; monitor screen design `docs/monitor-screen.md` |
| R28 | 20 | The hand-run ticket workflow stays | RFC 4 (skills used by hand); plan decision log (both stand); issues #22 to #31 |
| R29 | 21 | Serves an engineer who also leads | Plan step 5 (tracker adapter), step 10; issues #42 to #51 |

## Rows no gate would catch yet

A row is only as good as the gate that would fail if it were quietly not built. These have none yet:

- R4, R22: step 10's gate is not written yet; it is written before the step starts.
- R9, R10: at home nudge drafts and reviewer picks are checked on fixtures only (step 5); live at step 12.
- R5: nothing checks that a step marked "no" calls no model until step 4's test that only the wrapper starts the model CLI.
- R13: step 7's gate names the stand-in repo, which is still an open question (RFC 9.1).
- R19: the names check finds only what the private list and the generic patterns hold; a name in neither passes. It is as good as the list (RFC 5.9).
- R26: what starts a lane without the owner is open (RFC 9.7).
- R28: the RFC still lists a long-lived orchestrator chat as a non-goal; #22 amends it. Nothing checks that the hand-run workflow still installs the same until step 11's gate.
- R29: the lead and planning issues have no step and no gate yet.
