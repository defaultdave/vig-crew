# Requirements trace

The brief, copied in full, then each item linked to where it is handled. Recheck after every decision.

## Brief (2026-12-11), as requirements

1. Move away from a night-shift-only setup; unattended overnight building performed poorly.
2. It still runs overnight, but its main use is throughout the day, with more of the night given to planning.
3. Do as much as possible with scripts instead of agents.
4. Watch for PRs whose CI failed.
5. Watch for change requests.
6. Help push PRs to approval: keep them ready, draft reviewer nudges, suggest reviewers, prepare fix-ups.
7. Help review PRs for the owner's team and for other teams.
8. Build and test on the home machine first; subscription tokens may be spent freely there.
9. Alert by desktop notification and a desk file, with a Slack DM when the owner is away.
10. Public repo, checked by its own GitHub CI.
11. Ingestible into a company workflow on a work machine.
12. Company agnostic: settings decide how it behaves.
13. Honed on personal projects, as vig was.
14. Combines everything already built into an autonomous team that moves the owner's work along.
15. A throughput target, in points per sprint, that the owner sets; the owner's work is mostly front end.
16. Front-end work needs the team to do the set-up work for the owner.
17. Prove changes are right: reproduce bugs, show before and after with screenshots and video.
18. The repo is the whole ecosystem of agent work, not a PR watcher.

Decisions made while settling the brief are in the plan's decision log.

## Trace

| # | Requirement | Handled in |
|---|---|---|
| R1 | Move away from the night-shift-only idea | RFC 1, 3; plan decision log |
| R2 | Still runs overnight | RFC 2.5; plan steps 9, 10 |
| R3 | Used throughout the day | RFC 2.2, 5.5; plan steps 1, 2, 9 |
| R4 | Probably more planning | RFC 9.3 (open); plan step 10 |
| R5 | Scripts over agents wherever possible | RFC 2.6, 5.1; plan "Model?" column |
| R6 | Watch for PRs where CI failed | RFC 5.4 `ci_failed`; plan steps 1, 2, 6 |
| R7 | Watch for change requests | RFC 5.4 `changes_requested`, `review_comment`; plan steps 1, 2 |
| R8 | Push PRs for approval: keep ready | RFC 2.3, 5.1; plan step 5 |
| R9 | Push PRs for approval: draft nudges | RFC 5.1, 5.4 `stalled`; plan step 5 |
| R10 | Push PRs for approval: pick reviewers | RFC 5.1; plan step 5 |
| R11 | Push PRs for approval: agent fix-ups | RFC 2.3, 5.8; plan step 8 |
| R12 | Help review PRs for the team | RFC 2.4; plan step 7 |
| R13 | Help review PRs for other teams | RFC 2.4, 9.1; plan step 7 |
| R14 | Build on this machine first | RFC 5.9; plan decision log |
| R15 | Tokens on the subscription are fine | plan decision log; cost log still runs (RFC 5.8) |
| R16 | Alerts: Mac notification, file, Slack when away | RFC 5.5; plan step 2 |
| R17 | Public repo with own GitHub CI | RFC 5.9; plan step 0 |
| R18 | Ingest into company workflow at work | RFC 5.7; plan step 12 |
| R19 | Company agnostic; settings decide behaviour | RFC 2.7, 5.7; plan step 0 (settings example) |
| R20 | Hone it on personal projects, like vig | RFC 5.9; plan steps 3, 4 (Ramble) |
| R21 | Combine everything already built | RFC 4; plan step 11 |
| R22 | Throughput target in points per sprint | RFC 2.8, 8; plan step 10 |
| R23 | Front-end work: the team sets you up for success | RFC 1, 2.1, 5.2 |
| R24 | Prove changes: bug repro, before and after, screenshots and video | RFC 2.1, 5.2; plan steps 3, 4, 8 |
| R25 | The whole ecosystem of agent work, not a PR watcher | RFC title, 4; plan step 11 |
