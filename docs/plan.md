# Execution plan: vig-crew

The RFC (`docs/rfc.md`) owns what and why. This owns how and when. Each step has a gate; no step starts past an open gate.

**Now:** step 0 done except open questions. An audit of the docs against the Night Shift plan (`docs/carry-over.md`, section 4 gaps) comes before step 1.

| Step | What | Model? | Gate (done when) | Status |
|---|---|---|---|---|
| 0 | RFC, plan, trace. Public repo with its own CI. Settings example | no | RFC approved; CI green on the first PR | in progress |
| 1 | `poll`: PRs through `gh` GraphQL, snapshots, events. Reads settings | no | Table tests on fixtures cover every event in RFC 5.4; one live run on the owner's repos is correct | todo |
| 2 | `notify`: desk.md, Mac notification, Slack when away | no | Each channel shown working once; idle detection tested both ways | todo |
| 3 | Proof lane, scripts: start the app on base and head, run a hand-written walkthrough, screenshots and video, PR section | no | On a Ramble PR with a visual change, the evidence folder is right and the PR section pastes cleanly | todo |
| 4 | Proof lane, agents: draft a walkthrough from a ticket and diff; repro gate; judge the after | yes | 3 Ramble bugs: reproduced on base, gone on head, judged correctly | todo |
| 5 | My PRs: blockers, reviewer picks, nudge drafts | no | Every blocker matches the GitHub page on the owner's open PRs | todo |
| 6 | `ask` wrapper: tags, caps, cost log. CI-failure explainer | yes | Stubbed tests for caps; 3 real red runs explained correctly | todo |
| 7 | Review queue and review lane, tiers 0-3 | yes | 5 PRs compared with the owner's own read | todo |
| 8 | Fix-up lane, with proof re-run on the fix | yes | 3 real cases; branch usable as is or after light edits | todo |
| 9 | Schedule: launchd day and night, lock, reply grammar | no | A day with no duplicate and no missed alerts | todo |
| 10 | Overnight planning lane; points measure | yes | Decided after step 9 | todo |
| 11 | Absorb vig: inventory, move reusable pieces one at a time with a scrub check, slim vig to a private overlay | no | Install from vig-crew plus overlay gives the same `~/.claude` as today | todo |
| 12 | Work machine: settings for work, adapters, a numbered change file to ingest it | no | Dry run in a temp home | todo |

## Decision log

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
