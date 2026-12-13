# vig-crew

An ecosystem of agent work for one engineer: a crew of Claude Code agents, skills and guards, plus script-first lanes that keep work moving all day.

- **Watch PRs** and alert when CI fails, changes are requested, or a review is wanted.
- **Prove changes**: reproduce a bug on base, show it gone on head, with before and after screenshots and video.
- **Move your PRs to approval**: blockers, reviewer picks, drafted nudges, fix-ups on a local branch.
- **Prepare reviews** for your team and others: prioritised, stack-aware, cheap passes first, every comment with its confidence and proof.

Scripts do the noticing and bookkeeping. Models are called by scripts, for named steps, under caps. Nothing is posted as you without your OK.

It is company agnostic: a settings file (`~/.config/vig-crew/settings.json`, see `settings.example.json`) decides what it watches and how it runs.

Status: early. See `docs/plan.md` for where it stands and `docs/rfc.md` for the design.

## Develop

Node 24 or later.

    npm ci
    npm run check
    npm test

## Run

Copy `settings.example.json` to `~/.config/vig-crew/settings.json` and fill it in. `gh` must be signed in as the login in that file.

    npm run poll

One poll: it reads the open PRs of the watched repos, keeps a snapshot of yours and of those asking for your review in the state folder you named in settings (`state.dir`), and appends what changed to `events.jsonl` there. The first poll of a repo records state and fires nothing. It exits 1 when a repo could not be read, and says why in `runs.jsonl`. To point it elsewhere: `npm run poll -- --settings <file> --state <folder>`.

    npm run notify

Run after a poll. It sends one macOS notification for what is new and worth one (failed checks, change requests, approvals, review requests, conflicts, comments by people, a poll that could not run), and redraws `desk.md` in the state folder: what finished since last evening, what waits on you now, decisions, and a detail block that says what did not run and when the last good poll was. Its first run only records what is already there. It takes the same `--settings` and `--state` options.

Chat when away: with `alerts.chat` set in settings, the same alerts also go to Slack while the Mac has been idle for `alerts.idleMinutes` or its screen is locked. Create a Slack incoming webhook that posts to you, then store its address in the keychain under the item name in settings (the example uses `vig-crew-chat`); the `-w` with no value makes `security` ask for it, so it stays out of your shell history:

    security add-generic-password -s vig-crew-chat -a "$USER" -w

Leave `alerts.chat` out, or set it to `null`, for no chat.

### On a schedule

    npm run schedule -- install

This writes a launchd job (`~/Library/LaunchAgents/vig-crew.tick.plist`) that starts `npm run tick` every minute while the Mac is awake. A tick polls when the day or night interval in settings has passed, then runs notify; each step has a time limit. A tick holds a lock for its whole run, and a poll or notify started by hand takes the same lock, so the two never overlap; a start that finds it held says so on the desk and stops. A gap longer than twice the interval (the Mac asleep, say) shows on the desk as a missed window. The job's own output, kept only when a step fails, is in `logs/tick.log` in the state folder. `npm run schedule -- print` shows the job without installing it; `npm run schedule -- uninstall` removes it.
