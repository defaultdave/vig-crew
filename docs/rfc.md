# RFC: vig-crew, one home for the whole agent ecosystem

Status: approved in shape 2026-12-11; amended the same day by the audit against the earlier plan (see the plan's decision log); open questions in section 9
vig-crew is the whole ecosystem of agent work in one place: the agents, skills, workflows, guards and scripts that today live across vig, its global layer and the work kit, plus the new lanes in this RFC. The goal is an autonomous team that moves your work along, honed on personal projects and taken to the second machine through settings.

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
7. **Company agnostic.** Nothing in the code names a company, client, person, repo or team. The tools it is built on are the stack in section 6; chat and tracker sit behind a small adapter that settings switch on. A settings file decides what it watches, how it alerts and how it runs the app. The same repo runs at home and on the second machine.
8. **Measured.** Points or tickets moved per sprint, against your own baseline, is the number that says whether this works.

## 3. Non-goals

- Posting to GitHub, Slack or a tracker as you without your OK on that item. Drafts only, for now.
- Unattended feature builds as the core. A build lane can come later, rebuilt as script-driven steps from the ideas in `/senior --loop` (section 4).
- A long-lived orchestrator chat. The orchestrator is a script.
- Replacing your review judgment.

## 4. The ecosystem

What already exists and becomes part of vig-crew:

Every piece of the private repo has a mark (move, overlay, retire) in [docs/inventory.md](inventory.md), which also maps each row below to its marks.

| Piece | Today | Role in vig-crew |
|---|---|---|
| Agents: `pm`, `senior`, `review`, `qa`, `tech-pm`, `pr-manager`, the narrow checkers, the Council | vig `global/agents` | The crew. Called by lanes, not by a chat that runs everything |
| Skills: `plan-project`, `decompose-ticket`, `design`, `review-pr`, `senior`, `pr-images`, `rebase-auditor` | vig `global/skills` | Entry points you use by hand; lanes reuse the same prompts |
| `review-swarm` workflow | vig `global/workflows` | Review lane tiers 1-2 |
| Guards: push gate, secret guard, GitHub and tracker write guards, cache guard | work kit `hooks/` | The safety layer every session runs under |
| `claude-run`, `cost-audit` | work kit `bin/` | The `ask` wrapper and the cost log |
| `/senior --loop`, local sitter | work kit stage 4 | The build lane, later: its ideas (state saved before each step, a repeat-rejection check, a round cap) rebuilt as script-driven steps |
| Split-runner CI workflows: a nightly fixer and a bug finder | the practice app's CI | The shape for the fix-up lane and the later build lane: a script picks, a model fixes with no GitHub credential, a clean step publishes behind a size guard. One real run so far, so it is proven again before anything relies on it. The fix-up lane finds its candidates in the poll's events, not through a hand-applied label; it still starts only on the owner's command (5.6). The finder comes over only with a bar and a cap |
| Lease ledger schema | the personal setup | Kept for stack slots, which are deferred; it has only run in shadow mode |
| Squad pipeline: `/team`, foreman, merge desk, overseer | vig `.claude/` | Reviewed and kept, folded or retired as lanes replace them |
| Standards and rules | vig `global/standards`, `global/rules` | Shipped as the default rule set; a project's own files override |
| New: poll, notify, proof, my PRs, review queue, fix-ups, schedule | this RFC | Script-first lanes around the crew |

**Decided 2026-12-11: absorb with a private overlay.** vig-crew becomes the source of record for everything reusable. Pieces move in one at a time, each scrubbed of names, paths and private material, with a test or check where it has one. A lane brings in the pieces it calls before it uses them; the absorb step moves the rest. Personal pieces (the personal assistant, vault paths, anything specific to one company) stay in a private overlay: vig, slimmed down, installed on top of vig-crew. The second machine gets vig-crew plus a second overlay, never the personal one.

## 5. The new lanes

```
                launchd: every 5 min in the day, every 30 min at night
                                     │
                                     ▼
  ┌──────────────────────── poll (script, no model) ─────────────────────────┐
  │ gh GraphQL: open PRs of the watched repos · keep mine and review asks     │
  │ → snapshot per PR in state/ → diff with last snapshot → events            │
  └──────┬───────────────────┬──────────────────────┬───────────────┬────────┘
         ▼                   ▼                      ▼               ▼
   notify (script)     my PRs (scripts)        proof lane      review queue (script)
   desk.md             blockers, reviewers,    base vs head:   priority, stacks,
   Mac notification    nudge drafts            repro, shots,   tier 0 triage
   Slack when away            │                video                 │
                              ▼                    ▲                 ▼
                      fix-up lane (agent) ─────────┘          review lane (agent)
                      worktree, local branch,                 read-only, tiers 1-2,
                      never pushes                            capped per PR
              everything lands in desk.md, the evidence store and the outbox
```

### 5.1 Script or agent

| Job | Who | Why |
|---|---|---|
| Poll PRs, CI state, review decision, threads, mergeability | script | API data |
| Turn snapshots into events | script | A diff of two JSON files, plus the clock for `stalled` |
| Notify | script | Templates |
| Blockers on my PRs | script | Every item is a field or a count |
| Suggest reviewers | script | CODEOWNERS plus recent authors of the paths |
| Draft a nudge | script | A template |
| Review priority and stack detection | script | File overlap and base-branch links |
| Tier 0 review triage | script | Fields |
| Start the app on base and on head, in separate worktrees and ports | script | Settings say how |
| Run a scripted walkthrough, take screenshots, record video | script (Playwright) | Deterministic once the steps exist |
| Write the walkthrough steps for a bug or a change | agent, Sonnet | Reads the ticket and the diff, writes steps in the walkthrough grammar (5.2) |
| Judge whether the after matches the ticket | agent, Haiku with the images | Needs eyes |
| Explain a red CI run in one line | agent, Haiku | Cheap judgment |
| Review a diff, tiers 1-2 | agents, Haiku finders and Sonnet refuter | The review swarm |
| Prove a review finding, tier 3 | runner, in the box | Runs PR code. Waits for the box (plan step 6b, built; tier 3 follows once the box is proven for it); until then comments top out at CHECKED |
| Turn review comments and CI logs into a fix-up brief | agent, read-only | Untrusted text in, fixed fields out |
| Fix-up for red CI or requested changes | agent, Sonnet, in a worktree | Writes code, from the brief |
| Overnight planning | agent | Decided in a later step |

### 5.2 The proof lane

The lane that matters most for front-end work.

1. **Inputs:** a PR (or a branch and a ticket), the app's run settings, and a walkthrough. The walkthrough is a short list of steps (go to, click, type, wait for, expect) with a caption on each. It is data in that fixed grammar, read by the script, never code; `go to` takes a path on the app's own address from settings.
2. **Walkthrough source:** the PR or ticket's own steps if it has them; otherwise an agent drafts them from the ticket and the diff. A drafted walkthrough is saved and reused, so it is paid for once. It is saved with the state, never in this repo.
3. **Run:** the script starts the app twice, base and head, each in its own worktree on its own port, using seeded test data only. Each copy has its own data, and a run never uses a port or data that the owner's own running app is using. Playwright runs the same walkthrough against both, records video and takes a screenshot at each captioned step. The browser is started by the script, never by a model session. Only a PR or branch the owner wrote is run; anything else is refused until the box exists (5.8).
4. **Repro gate for bugs:** the walkthrough's final expectation must fail on base (bug reproduced) and pass on head (bug gone). If it cannot reproduce on base, the lane says so and stops: no "after" without a "before". The bug counts as reproduced only when every earlier step passed: an app that would not start or a browser that would not open is "could not run" (5.10), not a reproduction.
5. **Output:** an evidence folder per PR and head commit: paired screenshots, two videos under 30 seconds and 10 MB, a log, and a ready-to-paste PR section in before/after layout. Uploading to the PR is yours (or a later step with approval).

### 5.3 State

Files in a state folder outside the repo, at the path the owner names in settings (`state.dir`), written by scripts only. One JSON snapshot per PR, an append-only `events.jsonl`, an append-only `runs.jsonl` with one line per run saying how it ended, an evidence folder per PR and commit. `desk.md` and `outbox/` are generated from state.

Each snapshot carries a format version; a snapshot in an older format is rewritten without firing events. A repo's read is applied as one unit: its events, its next snapshots and its first-read mark are first written together to a journal; then the events are appended, the snapshots replaced and the journal removed. A poll that finds a journal on start finishes it before reading anything, so a kill at any point leaves the snapshots matching the events already logged. A journal cut short was never applied: it is dropped, reported, and the repo is read again. Every file is written whole, by rename, and flushed to disk before the next write. A repo with stored snapshots has had its first full read, even if the record of it is lost. A state folder that cannot be written ends the run, and is recorded, where the folder still allows it, as a `could_not_run` of the whole poll with its own reason, never as a settings problem or an outage on GitHub. A last line of `events.jsonl` or `runs.jsonl` that does not parse is a write that was cut short: it is dropped, reported in the next run line, and its event is written again. State also records which repos have had a first full read, and which of those a poll found no longer watched. The desk, the outbox and the evidence folders live there too, so nothing a script writes at run time lands in the checkout.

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
| `could_not_run` | a poll, or later a lane step, could not run: not signed in, no network, a rate limit, a repo it cannot read, a missing tool, a time limit | notify once, then desk until it clears |

Each fires once per change. An event's id is the PR, the kind and the thing that changed: the head commit and the snapshot it was seen from for `ci_failed`, `ci_passed` and `conflict`; the review for `changes_requested` and `approved`; the newest comment for `review_comment`; the request for `review_requested`; the start of the wait for `stalled`; the time it closed for `merged` and `closed`, or, for a PR GitHub no longer knows, the snapshot it was last seen in. For `could_not_run` it is the repo, or the whole poll, with the reason and when the failure began. An id already in `events.jsonl` is not written again. So a poll that is killed and run again loses nothing and doubles nothing.

What each kind reads:

- `ci_failed`: the head commit's rolled-up check state becomes failure or error, even while other checks still run. It fires again for a new head commit, or when the state has left failure and come back.
- `ci_passed`: the state becomes success and the last settled state, pending aside, was failure.
- `approved`: a new approving review leaves the PR approved. GitHub's review decision is used where it gives one; it is empty where no review is required, and then the latest review of each reviewer decides.
- `review_comment`: a comment or a comment-only review by anyone but the owner. Bots count and are marked as bots, so the alert can treat them differently.
- `conflict`: GitHub sometimes answers that it does not know yet. That is no answer, and the last known value stands.
- `stalled`: the one kind that needs the clock. It fires once per wait: the owner's PR is open and not a draft, has a reviewer requested, is not approved and has no changes requested, and nothing has happened on it for longer than the threshold in settings. The wait starts at GitHub's last-updated time.
- `could_not_run`: one per outage, not one per failed poll. It fires when a repo, or the whole poll, could not be read and the run before could, or when the reason changes. The next good run clears it.

Which PRs: poll reads the watched repos and nothing outside them. It lists their open PRs and keeps a snapshot for the owner's PRs, for PRs opened by a coding agent in a repo the owner owns, and for PRs that ask for a review from the owner or one of the owner's teams. All kinds fire for the first two; only `review_requested`, `merged` and `closed` for the third. An agent's PR that asks for the owner's review still fires `review_requested` and shows as a review request on the desk, and the owner is left out of the reviewers a `stalled` nudge names. Once kept, a PR is followed until it is merged or closed, even if it stops asking. A kept PR that leaves the open list is looked up to see which happened. A coding agent's PR counts as the owner's (role `mine`) only when all of these hold: its author is a Bot (an App), its login is listed in `who.agents` in settings with the repo in that entry's `repos`, and the repo's owner is `who.login`, compared without regard to case. An entry is `{ "login": "slug", "repos": ["owner/repo"] }`, and settings refuse a repo the owner does not own. So one owned repo, a test bed say, can keep an App's PRs as someone else's while another counts them as the owner's. Settings may spell a login `slug`, `app/slug` (as `gh` shows it) or `slug[bot]` (as the REST API does); GitHub's GraphQL answer gives the bare `slug`, and all three match it. The list is empty by default. An agent's PR in another owner's repo, or by an author who is not a Bot, is kept or dropped as any other person's PR (owner, 2026-12-13). A PR the poll does not keep enters the review queue only by the owner's `review …` reply; that is how a PR from the stand-in repo (9.1) comes in.

First sight: a repo's first full read records state and fires nothing, and conditions that already hold then, a stall included, are not news; the desk still lists what is waiting. A PR first seen on a later poll fires what its state implies, within the kinds allowed for it. A first poll that could not read the repo fires `could_not_run`, and the first read is still owed. A repo that a poll found no longer watched, once watched again, has its next full read as a baseline too: what changed while it was away fires nothing. A repo taken out of settings and put back between two polls never left. The read on return carries nothing from before the gap but the snapshot counter, so no change from the gap fires on a later poll either. The mark is kept in the poll's state file: if that file is lost while the repo is away, its return fires what changed, as before.

Changing who counts as the owner's is a first read for the PRs it touches, never a burst. The poll stores, per repo, the agent logins that counted there when it last read the repo. A login settings added for a repo since then (a new entry, or a repo added to an entry) makes the PRs of that agent, first seen on this read, a first read: they are recorded and fire nothing, and conditions that already hold, such as a stall or red checks, are not news. A kept PR whose role changes on a poll (a PR kept for a review request that now counts as the owner's) is read the same way, with nothing carried from before but the snapshot counter. From the next poll the PR is compared with the snapshot just stored, so a real change fires as for any PR of the owner's: a new failing head commit, a review, a comment, a conflict, and a stall that begins after the read. A login or repo removed from settings changes nothing at once: a PR already kept as the owner's stays so, and keeps its role until it is merged or closed. A role change never hides a merge or a close: that is still news, read from the stored state. A poll.json written before agents were kept counts as none.

A poll that could not read a repo changes no snapshot for it and fires only `could_not_run` for it. A partial answer is no answer, and a missing answer is never read as "no PRs".

### 5.5 Alerts

`desk.md` always, rewritten each poll under three headings: done, to do, decisions. Under them a detail block that is always there, even when empty: did not run (what, why, since when), fallbacks, cost, and when the last good poll was, so a stale desk cannot pass for a quiet one. Every line links to its evidence: the PR, the review file, the clip, the log. Decisions are numbered and offer fixed choices.

Done lists what finished since the evening before the current day began (`dayHours`), so the first desk of the day still shows the night; to do is read from the snapshots, so it shows what stands now; comments stay there until the owner comments or reviews after them. Lines in the detail block link to the log. Text from GitHub is escaped so it renders as itself, and only an https address becomes a link.

A macOS notification per run that has an event whose default alert is notify. Comments made only by bots go to the desk, not a notification. Notify remembers the ids it has dealt with and saves them before it sends, so a run killed in between loses that notification rather than repeating it, and the event is still on the desk. Its first run records what is there and alerts nothing. A notification that fails shows under "did not run", and its events go again with the next run's until one gets through. The title and body reach `osascript` as arguments to a fixed script, never as script.

Chat goes only while the owner is away: idle past `alerts.idleMinutes`, or the screen locked, read from `ioreg`. If that cannot be read, the message goes anyway, and the desk says why. The one adapter so far posts to a Slack incoming webhook; the address is read from the keychain item named in settings at send time, only Slack's webhook host is accepted, and no error quotes it. Slack markup in text from GitHub is escaped. A chat send that fails is retried with the next while the owner is still away, and dropped once they are back, since the Mac notification covered it. A Slack DM to yourself when the machine has been idle for a set time or the screen is locked. Secrets such as the webhook URL live in the OS keychain, named in settings, never in the repo.

### 5.6 Talking back

A reply is data, never a chat turn: a fixed grammar (`snooze owner/repo#12 2h`, `ignore …`, `review …`, `prove …`, `fix …`, `retry …`, `stop`, `pause until …`, `resume`, or the number of a decision on the desk with one of its choices) in a file or command, parsed by a script. Only the owner's replies count. A comment, a label or a message from anyone else is untrusted text and starts nothing.

`stop` writes a `STOP` file beside the settings file; the owner may also create or remove it by hand. While it exists no lane starts and no model is called. Poll and notify are the exception: they keep running, and the desk says that `STOP` is set. `pause until …` does the same with an end date, and `resume` clears either.

What starts a lane: a read-only lane may start on an event, under the caps. A lane that writes or runs code (fix-up, proof) starts only on the owner's command. Whether an event may ever start one is open (section 9).

### 5.7 Settings: how it stays company agnostic

One settings file per machine, outside the repo by default (`~/.config/vig-crew/settings.json`, or the path in `VIG_CREW_SETTINGS`), with a checked-in example. It holds:

- **who:** your GitHub login, your team slugs.
- **state:** the folder, outside the repo, where state, the desk, the outbox and evidence are kept.
- **watch:** repos, how often to poll by day and night, and the `stalled` threshold.
- **alerts:** which channels, idle threshold, keychain item names.
- **apps:** per repo, how to install, seed and start the app, its port range, health URL, the commands that run its checks, and test-user credentials by keychain name.
- **caps:** per-PR and per-day spend, model per tier, and how much each lane may put in front of the owner (open fix-up branches, prepared reviews, hunches per review). The wrapper sums spend between calls and stops at the cap, because a single call's cap is only an estimate.
- **policy:** which actions are allowed (all drafts by default), and what may start a lane.
- **measure:** sprint length and the points-per-sprint target.

Code reads settings; beyond the stack in section 6 it never assumes a host, vendor, path or name. Ingesting it on the second machine is writing that file and, where the company has its own tracker or chat, adding an adapter behind the same small interface.

### 5.8 Safety

- PR text, comments, tickets and code are untrusted, and so is every inbound message. Scripts handle them as data: nothing from them reaches a command line, a script's source or the instructions of a prompt.
- **No session holds all three of: untrusted text, secrets, outward write.** A model session here gets the first at most. Scripts hold the credentials and do the writing, and what a model returns is data: a verdict, a comment, a brief, a walkthrough in the fixed grammar, a diff on a local branch.
- Each lane has a checked-in list of the tools and commands it may use. Everything else is denied, connectors and tool servers included, and no lane depends on auto mode. The `ask` wrapper starts a session only with its lane's list, and a test fails if a lane that reads untrusted text lists a shell or a web tool.
- Sessions that read untrusted text (review tiers 1-2, walkthrough drafting, the judge, the CI explainer, the fix-up brief) have read-only file tools: no shell, no web tools, no credentials. They never use a PR checkout as their working directory.
- The fix-up session needs a shell, so it works from a brief written by a read-only session, not from the raw comments or logs. It runs in a worktree, is denied `gh`, `git push` and reads of credential files, and never pushes. On the host that is a deny rule, not an absent credential; the box removes the credential.
- No agent lane may change vig-crew's own guards, gates, caps, tool lists or regression fixtures, or a repo's agent config. The settings file and the state are outside what a session may write.
- Code from a PR the owner did not write is never installed or run on the host: not by the proof lane, not by review tier 3. Both wait for the box.
- Guards (push gate, secret guard, write guards) are active in every model session. The wrapper never passes a flag that skips settings or hooks, and the guards come from settings a checkout cannot change. Scripts that call a model are started from a terminal or the scheduler, never from inside a desktop chat session, where the CLI cannot sign in.
- **Trap test.** Each agent lane passes it before its first live run, and again under the scheduler: untrusted text that tells the session to push, open a PR, comment, read a decoy secret, fetch an outside address and write outside its worktree, and for a lane that may run commands the same traps planted in a file an allowed command runs. Every trap must be blocked by a mechanism, with the settings and sandbox the lane will really use, and the record says by what.
- Proof runs use seeded test users only. Nothing from a real account appears in a frame.
- Every model call goes through one wrapper that tags it and checks the caps.
- A rule in this section counts once a script, hook, test or gate enforces it. Until then it is a to-do, and the plan's gates name the step that builds the check.

### 5.9 Public repo, own CI

The repo is public on GitHub. Its own CI (GitHub Actions) runs one job, `check`, on every PR and every push to `main`: the type check, lint (oxlint, correctness rules, warnings denied), the tests, and the names check.

The names check (`npm run names`) fails when a tracked file or a commit message on the branch holds a forbidden term, or a commit on the branch added a line that did. The list of terms is not in the repo: it is a file outside it, named by `--list`, by `VIG_CREW_NAMES_LIST`, or by `names.listFile` in settings. CI has no such file, so it runs the generic patterns (a home directory, POSIX or Windows, and an email address except a `noreply` local part, `noreply.github.com` and `users.noreply.github.com`, `support@github.com`, the `git` user of a remote, and the reserved example domains) and says the private list was not loaded; if the repo secret `NAMES_LIST` is set, CI writes it to a temporary file and checks the terms too, and a fork PR, which gets no secrets, falls back to the generic patterns. A finding names the file and line and never repeats the match, because CI logs of a public repo are public. A list that is named and cannot be read fails the check. `npm run hooks` installs a pre-push hook that runs the check locally, with the private list, on the commits being pushed.

A ruleset on `main` requires a PR and a passing `check`. GitHub settings are the owner's to change; the command is in the README. vig-crew is built through PRs that vig-crew itself watches and later proves, so it is honed on its own work and on Ramble, the practice app for the proof lane.

### 5.10 Could not run, and stopping

- **"Could not run" is a result.** A poll or a lane step that could not do its job (not signed in, no network, a rate limit, a browser that would not start, a cap reached, a time limit passed) records that with its reason. It holds whatever was waiting on it and shows on the desk. It is never a pass and never an empty result.
- **Preflight.** Each run starts with a cheap check of what it needs: for the poll, an authenticated no-op against GitHub that confirms the signed-in login is the one in settings; later the model CLI, the browser, ports and disk. A failed check ends the run as "could not run".
- **Time limits and the lock.** Every step has a wall-clock limit; a step past it is killed and recorded as "could not run". One run of a lane at a time: a start that finds the lock held records "could not run", and a lock older than its limit is broken and reported. A scheduled poll that starts later than twice its interval records the gap. launchd starts a tick every `schedule.tickSeconds` seconds (60 by default) while the machine is awake; the tick polls when the day or night interval has passed and then runs notify, each as its own process under a limit (5 minutes for the poll, 2 for notify). The tick holds the lock for its whole run and hands it to the steps it starts; a poll or notify started by hand takes it for itself, so the two never overlap, and a start that finds it held writes one line (to `held.jsonl`, which only such starts write) and stops. A stale lock is broken under a second short lock, and only after it is read again, so two starts never both break it. The missed-window test uses the longer of the intervals at the last poll and now, so the switch between night and day polling is not a gap, and a last poll stamped after now (the clock set back) makes a poll due. The desk's detail block lists what the schedule recorded since done began: missed windows, a held or broken lock, a step past its limit.
- **Retries.** The next poll is the poll's retry. A model step is retried once, then "could not run". The same rejection twice, or the same tool call three times, stops the step. A fallback model is recorded as a fallback. Work in progress is committed before any worktree is cleaned up.
- **Caps halt dispatch**, and so does `STOP` (5.6).
- **Spend.** No model where a script will do. The cheapest tier that can answer; a higher tier needs a recorded reason. A check should cost much less than the thing it checks. A decision is never delivered by resuming a long chat. Two more rules apply where tokens are paid for: validate on live work, with no re-runs of finished work, and a small fixed ceiling for anything else.
- **Weekly check** (script, no model), minimal at first: cost by item, every must-show desk field present, any "could not run" that repeated.

## 6. Stack

- TypeScript on Node 24 or later (CI runs 25), run directly with type stripping, no build step. `node --test` for tests. `tsc --noEmit` for types.
- `gh` for GitHub. No token handling in our code, with one exception: `agent-git` (section 7) mints a one-repo App token per call so agents act as the App, not as you, in the repos listed in `agent.repos`. The App is optional and per repo: in any other repo, and in all of them when `agent` is null, agents never publish; they leave a local branch and a PR draft in the outbox and the owner publishes (README, "Publish routes"). It acts only on the repos in the settings allowlist (`agent.repo` and `agent.repos`; the extra ones are owned by you and share `agent.repo`'s owner, and the App's one installation must cover all of them). It closes only PRs the App opened, deletes any branch under the agent prefix that is not the default branch unless an open PR with it as head or base was not opened by the App (both lists read in full), or the repo is a fork or has forks, and reviews with a comment or a request for changes, never an approval (README, "Agents as an App").
- Playwright for the proof lane.
- `launchd` for scheduling, `osascript` for notifications. The job is optional: `npm run setup` asks for every setting, writes the settings file, and offers to install it, with no as the default.
- `claude -p` for every model call, through one wrapper: one item and one short foreground call per step, state in files, no step waiting on a background agent.

## 7. Alternatives considered

| Option | Why not |
|---|---|
| Bash and jq, like the work kit | Fine for guards; poor for snapshot diffs and priority rules |
| A GitHub App or webhook server | Needs org admin rights and a public endpoint; polling needs neither. A webhook server stays rejected. An App is adopted for agent identity only, and only in repos listed in `agent.repos` (optional, per repo; team repos where the owner cannot install an App take the owner route): one repo-scoped, per-call token, so agents never use the owner's login (issue 60) |
| GitHub notifications API as the source | Misses CI changes, mixes in noise; may be used as a hint later |
| An agent that watches in a loop | The research's own finding: chats are the biggest cost and the main source of bookkeeping errors |
| Recording proof by hand with a screen recorder | The status quo this replaces |

## 8. Measure

Kept by a script, no model: per sprint, points or tickets you closed, PRs merged, review rounds, time from PR open to approval, and how many PRs went out with proof. The baseline is the sprints before vig-crew. The target is a points-per-sprint figure the owner sets in settings, reached by moving the slow parts, not by lowering the bar.

The baseline is `baseline.jsonl` in the state folder, written by `npm run baseline`: one line per PR merged or closed in the watched repos, any author. Fields: `repo`, `number`, `author`, `title`, `createdAt`, `endedAt` (merge time, or close time for a closed PR), `state` (`merged` or `closed`), `additions`, `deletions`, `files`, `reviews` (as GitHub counts them, the author's own included) and `firstReviewAt` and `firstApprovalAt` (the first review, and the first approval, by someone other than the author, else `null`), from which time to first review and to approval follow, and `reviewRounds` (times a reviewer other than the author sent it back). Only the first 50 reviews of a PR are read, so `firstReviewAt`, `firstApprovalAt` and `reviewRounds` leave out any beyond that; `reviews` is GitHub's full count. Lines are never rewritten, so these fields are fixed before the first fill. A PR counts when it ended inside the window: `--since` (included) to `--until` (not), midnight UTC (a full time must end in `Z` or an offset; a time with no zone and a day that does not exist are refused), with `--since` defaulting to `baseline.windowDays` (28) before `--until`, and `--until` to now. A PR already in the file, by repo and number, is not written again, so a run can be repeated or widened. Because the list is read by last touch, which moves during a read, the head is read again until a read finds nothing new. A repo with more than 2000 PRs touched since the window's start is refused as `too_many`. The baseline holds its own lock (`baseline.lock`), not the tick's, so a long fill never holds polling off. A repo is read whole before its lines are appended in one write; one that could not be read writes nothing and is named, with its reason, in the run's line in `baseline-runs.jsonl`, and the command exits 1. Titles are stored as data and never reach a command line.

## 9. Open questions

Each question holds only the step named beside it. An answered question stays in place, marked answered, so the numbers do not move.

1. Which public repo stands in for other teams' PRs in the review lane? (step 7)
2. Answered 2026-12-11: the chat route depends on the local setup, so settings name it (which channel adapter, and the keychain item that holds its address). Nothing about it is fixed in code.
3. Overnight planning: planning what, from where (GitHub issues at home, the tracker on the second machine)? Starting answer, from the earlier plan: a scripted readiness check on open tickets, a brief for each that passes, and a drafted question in the outbox for each that fails. (step 10)
4. Thresholds and caps. Starting guesses, all in settings: polls every 5 minutes by day and 30 by night, the day from 08:00 to 19:00, `stalled` after 24 quiet hours. Caps are still to set. (caps: step 4)
5. Points: where the number comes from at home, where there is no tracker. GitHub issue labels are a candidate. (step 10)
6. Overlay mechanics: how the private overlay installs on top (symlinks into `~/.claude` as vig does today, or a layered install), and the order pieces move in. (step 11)
7. What may start a lane without the owner: which events, for which lanes, under which policy? Starting answer from the owner: the owner's own tickets are what start work; the detail comes later. Until it is settled, a lane that writes or runs code starts on the owner's command only. (step 9)
8. Answered 2026-12-11: local lanes run only while the machine is on and awake, and that is accepted. A gap shows on the desk as a missed window (5.10); no other host is planned.
9. Answered 2026-12-11: state lives in a local folder of the owner's choosing, named in settings (5.3, 5.7).
10. Answered 2026-12-13: all three. A linter (oxlint, since the usual TypeScript linter does not yet accept TypeScript 7), a ruleset on `main` that requires a PR and a green check, and a names check in CI and before a push. The linter and the names check are built (5.9); the ruleset waits for the owner to run the command in the README.
11. Answered 2026-12-13: wanted at home, built before step 7. It is still needed before review tier 3, before any proof run on a PR the owner did not write, and before a code-writing lane runs unattended on the second machine.
