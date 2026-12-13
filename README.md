# vig-crew

An ecosystem of agent work for one engineer: a crew of Claude Code agents, skills and guards, plus script-first lanes that keep work moving all day.

- **Watch PRs** and alert when CI fails, changes are requested, or a review is wanted.
- **Prove changes**: reproduce a bug on base, show it gone on head, with before and after screenshots and video.
- **Move your PRs to approval**: blockers, reviewer picks, drafted nudges, fix-ups on a local branch.
- **Prepare reviews** for your team and others: prioritised, stack-aware, cheap passes first, every comment with its confidence and proof.

Scripts do the noticing and bookkeeping. Models are called by scripts, for named steps, under caps. Nothing is posted as you without your OK.

It is company agnostic: a settings file (`~/.config/vig-crew/settings.json`, see `settings.example.json`) decides what it watches and how it runs.

The local monitor (a read-only dashboard of runs and agents, fed by a hook) is in `tools/monitor`; see its README.

Status: early. See `docs/plan.md` for where it stands and `docs/rfc.md` for the design.

## Develop

Node 24 or later.

    npm ci
    npm run check
    npm run lint
    npm test
    npm run names

`npm run lint` is oxlint (correctness rules, warnings denied; config in `.oxlintrc.json`). CI runs these on every PR as one job, `check`, with the names check last. The monitor under `tools/monitor` has its own `package.json`, so CI also runs `npm ci`, `npm run typecheck` and `npm test` there (the monitor's step runs before the names check).

### Names check

This repo is public, so it must hold no company, client, person or private path names. `npm run names` fails when a tracked file, a commit message on the branch (since `origin/main`, or `--base <ref>`), or a line any of those commits added holds a forbidden term. A line added and removed again within the branch is still found, because it stays in history. It prints the file and line and never the match.

Two layers. The generic patterns are built in: a home directory (`/Users/<name>`, `/home/<name>`, `C:\\Users\\<name>`, with or without what follows) and any email address except these: a `noreply` local part, `noreply.github.com` and `users.noreply.github.com`, `support@github.com`, the `git` user of a remote (`git@host:org/repo`), and `example.com`, `example.org`, `example.net`. Package versions such as `pkg@1.0.0-alpha.beta` are not addresses. The private list is a plain file, one term per line, `#` for comments, matched case-insensitively as part of a word. It lives outside the repo, so the repo never holds the names it forbids. Point to it with, in order, `--list <file>`, the `VIG_CREW_NAMES_LIST` environment variable, or `names.listFile` in the settings file (see `settings.example.json`). With none of those the check runs the generic patterns only and says the private list was not loaded. A list that is named and cannot be read fails the check.

    npm run hooks

Installs a git pre-push hook that runs the check, with your private list, on the commits being pushed (their messages and added lines, read from what git sends the hook), not on what is checked out. It leaves a pre-push hook it did not write alone. CI checks a PR against `main` and a push from the commit before it. It has no private list: it runs the generic patterns, and also the terms if you add them as a repository secret named `NAMES_LIST` (the file's contents). Fork PRs get no secrets, so they run the generic patterns only.

### Ruleset on `main`

GitHub settings are changed by the owner, not by a script here. This requires a PR and a passing `check` (the CI job) before anything lands on `main`; run it once with `gh` signed in as an admin of the repo:

    gh api repos/defaultdave/vig-crew/rulesets --method POST --input - <<'JSON'
    {
      "name": "main requires a PR and a green check",
      "target": "branch",
      "enforcement": "active",
      "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
      "bypass_actors": [],
      "rules": [
        {
          "type": "pull_request",
          "parameters": {
            "required_approving_review_count": 0,
            "dismiss_stale_reviews_on_push": false,
            "require_code_owner_review": false,
            "require_last_push_approval": false,
            "required_review_thread_resolution": false
          }
        },
        {
          "type": "required_status_checks",
          "parameters": {
            "strict_required_status_checks_policy": false,
            "required_status_checks": [{ "context": "check" }]
          }
        }
      ]
    }
    JSON

## Run

    npm run setup

Setup asks for each setting in turn: your login, teams, coding agents, the repos to watch, the state folder, poll intervals, day hours, when a PR counts as stalled, when you count as away, chat, and the seconds between scheduled ticks. Press Enter to keep the answer in brackets; it starts from your settings file if there is one, and keys it does not ask about are kept. A settings file that is not valid JSON stops setup, so it is never overwritten unread. Nothing is written until every answer is in and you agree, and the old file is kept beside it as `settings.json.bak`. If the settings file is a link, the file it points to is the one written. `--settings <file>` and `--state <folder>` (or `VIG_CREW_STATE`) work as for the other commands. Last, it offers to install the schedule (below); the default is no, so the schedule is optional. Run it again any time to change an answer. To write the file by hand instead, copy `settings.example.json` to `~/.config/vig-crew/settings.json`. `gh` must be signed in as the login in that file.

    npm run poll

One poll: it reads the open PRs of the watched repos, keeps a snapshot of yours and of those asking for your review in the state folder you named in settings (`state.dir`), and appends what changed to `events.jsonl` there. The first poll of a repo records state and fires nothing. It exits 1 when a repo could not be read, and says why in `runs.jsonl`. To point it elsewhere: `npm run poll -- --settings <file> --state <folder>`.

    npm run notify

Run after a poll. It sends one macOS notification for what is new and worth one (failed checks, change requests, approvals, review requests, conflicts, comments by people, a poll that could not run), and redraws `desk.md` in the state folder: what finished since last evening, what waits on you now, decisions, and a detail block that says what did not run and when the last good poll was. Its first run only records what is already there. It takes the same `--settings` and `--state` options.

Chat when away: with `alerts.chat` set in settings, the same alerts also go to Slack while the Mac has been idle for `alerts.idleMinutes` or its screen is locked. Create a Slack incoming webhook that posts to you, then store its address in the keychain under the item name in settings (the example uses `vig-crew-chat`); the `-w` with no value makes `security` ask for it, so it stays out of your shell history:

    security add-generic-password -s vig-crew-chat -a "$USER" -w

Leave `alerts.chat` out, or set it to `null`, for no chat.

### On a schedule

Optional. Install it from `npm run setup`, or with:

    npm run schedule -- install

This writes a launchd job (`~/Library/LaunchAgents/vig-crew.tick.plist`) that starts a tick every `schedule.tickSeconds` seconds (60 by default, and no longer than the shortest poll interval) while the Mac is awake. A tick reads settings each time, so a change to settings takes effect at the next tick; reinstall only to change the seconds between ticks. A tick polls when the day or night interval in settings has passed, then runs notify; each step has a time limit. A tick holds a lock for its whole run, and a poll or notify started by hand takes the same lock, so the two never overlap; a start that finds it held says so on the desk and stops. A gap longer than twice the interval (the Mac asleep, say) shows on the desk as a missed window. The job's own output, kept only when a step fails, is in `logs/tick.log` in the state folder. `npm run schedule -- print` shows the job without installing it; `npm run schedule -- uninstall` removes it.

## Licence

MIT. See [LICENSE](LICENSE).
