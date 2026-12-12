# RFC: vig-crew, one home for the whole agent ecosystem

Status: approved in shape 2026-12-11; open questions in section 9
vig-crew is the whole ecosystem of agent work in one place: the agents, skills, workflows, guards and scripts that today live across vig, its global layer and the work kit, plus the new lanes in this RFC. The goal is an autonomous team that moves your work along, honed on personal projects and taken to work through settings.

The PR watcher and the proof lane are the first new pieces, because they are what front-end work lacks most. They are not the scope.

## 1. Problem

Automated setups let some engineers, mostly on backend work, close far more work per sprint. Front-end work is harder to automate for one reason above the rest: **showing that a change is right.** A reviewer wants to see the bug happen on base and not happen on head, with screenshots and a short video. Producing that by hand is slow, so it is the part a team of agents should take on first.

Around that, most of the remaining time goes on PRs: noticing red CI or requested changes, getting your own PRs to approval, and reviewing other people's. Most of that is noticing and bookkeeping, which a script does for free every few minutes.

Unattended overnight building, the centre of the earlier plan, performed worst and needs the most approvals. It is not the centre here.

## 2. Goals

1. **Prove changes.** For a bug: reproduce it on base, record it, confirm it is gone on head. For any visual change: before and after screenshots and a short captioned video, ready to paste into a PR.
2. **Watch PRs** and tell you within minutes when one needs you: CI failed, changes requested, new comment, review requested, approval, conflict.
3. **Move your PRs to approval:** what blocks each one, suggested reviewers, drafted nudges, and agent fix-ups for red CI or requested changes on a local branch.
4. **Prepare reviews** for your team and other teams: priority order, stack-aware, cheap passes first, comments with confidence and proof. You post.
5. **Run all day**, and keep running overnight for slower work: proof runs, review prep, fix-ups, planning.
6. **Scripts first.** A model is called only by a script, for a named step, under a cap.
7. **Company agnostic.** Nothing in the code names a company, repo, team or tool vendor beyond GitHub. A settings file decides what it watches, how it alerts and how it runs the app. The same repo runs at home and at work.
8. **Measured.** Points or tickets moved per sprint, against your own baseline, is the number that says whether this works.

## 3. Non-goals

- Posting to GitHub, Slack or a tracker as you without your OK on that item. Drafts only, for now.
- Unattended feature builds as the core. A build lane can plug in later, from vig's `/senior --loop`.
- A long-lived orchestrator chat. The orchestrator is a script.
- Replacing your review judgment.

## 4. The ecosystem

What already exists and becomes part of vig-crew:

| Piece | Today | Role in vig-crew |
|---|---|---|
| Agents: `pm`, `senior`, `review`, `qa`, `tech-pm`, `pr-manager`, the narrow checkers, the Council | vig `global/agents` | The crew. Called by lanes, not by a chat that runs everything |
| Skills: `plan-project`, `decompose-ticket`, `design`, `review-pr`, `senior`, `pr-images`, `rebase-auditor` | vig `global/skills` | Entry points you use by hand; lanes reuse the same prompts |
| `review-swarm` workflow | vig `global/workflows` | Review lane tiers 1-2 |
| Guards: push gate, secret guard, GitHub and tracker write guards, cache guard | work kit `hooks/` | The safety layer every session runs under |
| `claude-run`, `cost-audit` | work kit `bin/` | The `ask` wrapper and the cost log |
| `/senior --loop`, local sitter | work kit stage 4 | The build lane, later |
| Squad pipeline: `/team`, foreman, merge desk, overseer | vig `.claude/` | Reviewed and kept, folded or retired as lanes replace them |
| Standards and rules | vig `global/standards`, `global/rules` | Shipped as the default rule set; a project's own files override |
| New: poll, notify, proof, my PRs, review queue, fix-ups, schedule | this RFC | Script-first lanes around the crew |

**Decided 2026-12-11: absorb with a private overlay.** vig-crew becomes the source of record for everything reusable. Pieces move in one at a time, each scrubbed of names, paths and private material, with a test or check where it has one. Personal pieces (the personal assistant, vault paths, anything specific to one company) stay in a private overlay: vig, slimmed down, installed on top of vig-crew. The work machine gets vig-crew plus a work overlay, never the personal one.

## 5. The new lanes

```
                launchd: every 5 min in the day, every 30 min at night
                                     │
                                     ▼
  ┌──────────────────────── poll (script, no model) ─────────────────────────┐
  │ gh GraphQL: my PRs · PRs requesting me or my team · watched repos         │
  │ → snapshot per PR in state/ → diff with last snapshot → events            │
  └──────┬───────────────────┬──────────────────────┬───────────────┬────────┘
         ▼                   ▼                      ▼               ▼
   notify (script)     my PRs (scripts)        proof lane      review queue (script)
   desk.md             blockers, reviewers,    base vs head:   priority, stacks,
   Mac notification    nudge drafts            repro, shots,   tier 0 triage
   Slack when away            │                video                 │
                              ▼                    ▲                 ▼
                      fix-up lane (agent) ─────────┘          review lane (agent)
                      worktree, local branch,                 read-only, tiers 1-3,
                      never pushes                            capped per PR
              everything lands in desk.md, the evidence store and the outbox
```

### 5.1 Script or agent

| Job | Who | Why |
|---|---|---|
| Poll PRs, CI state, review decision, threads, mergeability | script | API data |
| Turn snapshots into events | script | A diff of two JSON files |
| Notify | script | Templates |
| Blockers on my PRs | script | Every item is a field or a count |
| Suggest reviewers | script | CODEOWNERS plus recent authors of the paths |
| Draft a nudge | script | A template |
| Review priority and stack detection | script | File overlap and base-branch links |
| Tier 0 review triage | script | Fields |
| Start the app on base and on head, in separate worktrees and ports | script | Settings say how |
| Run a scripted walkthrough, take screenshots, record video | script (Playwright) | Deterministic once the steps exist |
| Write the walkthrough steps for a bug or a change | agent, Sonnet | Reads the ticket and the diff, writes Playwright steps |
| Judge whether the after matches the ticket | agent, Haiku with the images | Needs eyes |
| Explain a red CI run in one line | agent, Haiku | Cheap judgment |
| Review a diff, tiers 1-2 | agents, Haiku finders and Sonnet refuter | The review swarm |
| Prove a review finding, tier 3 | agent, in a worktree | Needs a run |
| Fix-up for red CI or requested changes | agent, Sonnet, in a worktree | Writes code |
| Overnight planning | agent | Decided in a later step |

### 5.2 The proof lane

The lane that matters most for front-end work.

1. **Inputs:** a PR (or a branch and a ticket), the app's run settings, and a walkthrough. The walkthrough is a short list of steps (go to, click, type, wait for, expect) with a caption on each.
2. **Walkthrough source:** the PR or ticket's own steps if it has them; otherwise an agent drafts them from the ticket and the diff. A drafted walkthrough is saved and reused, so it is paid for once.
3. **Run:** the script starts the app twice, base and head, each in its own worktree on its own port, using seeded test data only. Playwright runs the same walkthrough against both, records video and takes a screenshot at each captioned step.
4. **Repro gate for bugs:** the walkthrough's final expectation must fail on base (bug reproduced) and pass on head (bug gone). If it cannot reproduce on base, the lane says so and stops: no "after" without a "before".
5. **Output:** an evidence folder per PR and head commit: paired screenshots, two videos under 30 seconds and 10 MB, a log, and a ready-to-paste PR section in before/after layout. Uploading to the PR is yours (or a later step with approval).

### 5.3 State

Files under `state/`, written by scripts only. One JSON snapshot per PR, an append-only `events.jsonl`, an evidence folder per PR and commit. `desk.md` and `outbox/` are generated from state.

### 5.4 Events

| Event | Fires when | Default alert |
|---|---|---|
| `ci_failed` | head commit's checks go to failure | notify |
| `ci_passed` | go to success after a failure | desk |
| `changes_requested` | a new CHANGES_REQUESTED review | notify |
| `review_comment` | new thread or comment by someone else | notify, batched |
| `approved` | review decision goes to APPROVED | notify |
| `review_requested` | you or your team added as reviewer | notify |
| `conflict` | mergeable goes to CONFLICTING | notify |
| `stalled` | your PR waiting on review past a threshold | desk, nudge draft |
| `merged` / `closed` | state change | desk |

Each fires once per change.

### 5.5 Alerts

`desk.md` always, rewritten each poll under three headings: done, to do, decisions. A macOS notification per poll that has events. A Slack DM to yourself when the machine has been idle for a set time or the screen is locked. Secrets such as the webhook URL live in the OS keychain, named in settings, never in the repo.

### 5.6 Talking back

A reply is data, never a chat turn: a fixed grammar (`snooze owner/repo#12 2h`, `ignore …`, `review …`, `prove …`, `fix …`) in a file or command, parsed by a script.

### 5.7 Settings: how it stays company agnostic

One settings file per machine, outside the repo by default (`~/.config/vig-crew/settings.json`), with a checked-in example. It holds:

- **who:** your GitHub login, your team slugs.
- **watch:** repos and how often to poll by day and night.
- **alerts:** which channels, idle threshold, keychain item names.
- **apps:** per repo, how to install, seed and start the app, its port range, health URL, and test-user credentials by keychain name.
- **caps:** per-PR and per-day spend, model per tier.
- **policy:** which actions are allowed (all drafts by default).

Code reads settings; it never assumes a host, vendor, path or name. Ingesting it at work is writing that file and, where the company has its own tracker or chat, adding an adapter behind the same small interface.

### 5.8 Safety

- PR text, comments and code are untrusted. Review sessions have read-only tools and no credentials, and never use a PR checkout as their working directory.
- Fix-up and walkthrough sessions run in a worktree with no GitHub credential and never push.
- Proof runs use seeded test users only. Nothing from a real account appears in a frame.
- Every model call goes through one wrapper that tags it and checks the caps.

### 5.9 Public repo, own CI

The repo is public on GitHub. Its own CI (GitHub Actions) runs type checks, lint and the tests on every PR. vig-crew is built through PRs that vig-crew itself watches and later proves, so it is honed on its own work and on Ramble, the practice app for the proof lane.

## 6. Stack

- TypeScript on Node 25, run directly with type stripping, no build step. `node --test` for tests. `tsc --noEmit` for types.
- `gh` for GitHub. No token handling in our code.
- Playwright for the proof lane.
- `launchd` for scheduling, `osascript` for notifications.
- `claude -p` for every model call, through one wrapper.

## 7. Alternatives considered

| Option | Why not |
|---|---|
| Bash and jq, like the work kit | Fine for guards; poor for snapshot diffs and priority rules |
| A GitHub App or webhook server | Needs admin rights at work and a public endpoint; polling needs neither |
| GitHub notifications API as the source | Misses CI changes, mixes in noise; may be used as a hint later |
| An agent that watches in a loop | The research's own finding: chats are the biggest cost and the main source of bookkeeping errors |
| Recording proof by hand with a screen recorder | The status quo this replaces |

## 8. Measure

Kept by a script, no model: per sprint, points or tickets you closed, PRs merged, review rounds, time from PR open to approval, and how many PRs went out with proof. The baseline is the sprints before vig-crew. The target is a points-per-sprint figure the owner sets in settings, reached by moving the slow parts, not by lowering the bar.

## 9. Open questions

1. Which public repo stands in for other teams' PRs in the review lane?
2. Slack: which workspace, and an incoming webhook or a bot?
3. Overnight planning: planning what, from where (GitHub issues at home, the tracker at work)?
4. Thresholds: stalled after how long, poll intervals, caps.
5. Points: where the number comes from at home, where there is no tracker. GitHub issue labels are a candidate.
6. Overlay mechanics: how the private overlay installs on top (symlinks into `~/.claude` as vig does today, or a layered install), and the order pieces move in.
