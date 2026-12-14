# The second machine: the read-only slice

This is the install checklist for running vig-crew on a second machine, such as the work machine, with nothing that writes or calls a model. It covers poll, notify, the desk, the baseline and the schedule. Settings have `agent` left out (so every repo takes the `owner` publish route), and there is no App, no `agent-git`, no box, no agent lanes and no model calls. The owner decided this on 2026-12-14 (plan decision log); the rest of step 12 stays where it is.

Everything below runs as you, with your own `gh` sign-in, and only reads GitHub. `docs/work-machine-install.md` is the same install as a short runbook, with what a Claude session on that machine may run and what stays yours.

## 1. Prerequisites

- **Node 24 or later** (`node --version`). Homebrew: `brew install node`. npm comes with node. Prefer Homebrew's node over a version manager (nvm, fnm): the schedule bakes in the absolute path of the node it was installed with, and a version manager removes that path when you upgrade (see step 8).
- **git** (`git --version`; the Xcode command line tools include it).
- **gh**, the GitHub CLI (`gh --version`). Homebrew: `brew install gh`.
- macOS, for the notification and the schedule. On another system, poll, notify and the desk work; the schedule does not.
- Homebrew is optional: it is only one way to get the three above.

## 2. Clone and install

Clone this repo into a folder of your choice, outside every folder you keep other work in, and **not inside `~/Documents`, `~/Desktop`, `~/Downloads` or an iCloud or other synced folder**. On macOS a background job started by launchd is not allowed to read those folders, so a schedule installed from a clone there fails on every tick, with the error only in `logs/tick.log`. A folder such as `~/code` works. The same goes for the state folder. `npm run doctor` warns about both. Then:

    git clone https://github.com/defaultdave/vig-crew.git ~/code/vig-crew
    cd ~/code/vig-crew
    npm ci

Every command below runs from that folder. The whole read-only slice (steps 2 to 7) takes under a minute of commands; `npm ci` is most of it (about 15 seconds).

## 3. Sign in to GitHub

    gh auth login

Sign in with the account that is yours on the work side. If the organization enforces SAML SSO, authorize the token for it: run `gh auth refresh -h github.com` and, on the browser page it opens, authorize the organization. (`gh auth login` makes an OAuth app token, listed on GitHub under Settings, Applications, Authorized OAuth Apps, GitHub CLI; that page shows which organizations it may use, and an organization owner may have to approve it. "Configure SSO" belongs to personal access tokens and does not appear for this one.) `npm run doctor` tells you when this is the problem.

## 4. Settings

    npm run setup

Setup writes `~/.config/vig-crew/settings.json` (or the file named by `VIG_CREW_SETTINGS` or `--settings <file>`) and says where. Run it again any time: Enter keeps each answer, and the old file is kept beside it as `settings.json.bak`. Answer for the work account: your login, your teams, `none` for coding agents, the repos to watch, a state folder outside this checkout (the default `~/vig-crew-state` is fine), the poll times, and `none` for chat unless you have set it up. Setup does not ask about `agent`, `box` or `testbed`, and writes none of them; leave them out of the file on this machine. Say no when it offers to install the schedule: that comes at step 8.

Company names, if you want the names check to know them, go in a private list file **outside the repo** (one term per line), named in settings under `names.listFile` or in `VIG_CREW_NAMES_LIST`. They never go in a file in this repo, a commit message, or a PR.

## 5. Doctor

    npm run doctor

It reads and prints, one line per check: Node against `engines`, git and gh with versions, the gh login against `who.login`, the settings file, `agent`, `box` and `testbed` being off, the state folder (outside this checkout, writable), one cheap read of each watched repo, the names list, the schedule job (macOS), and chat. It writes nothing, prints no token and calls no model. A line is `OK`, `WARN`, `FAIL` or `INFO`, and a failing one says how to fix it; the exit code is 1 on any failure. Run it until it shows no failures. Warnings are fine to read and decide on.

## 6. One poll and one notify, by hand

    npm run poll
    npm run notify

Open `desk.md` in the state folder and compare it with the GitHub pages: your open PRs, those waiting on your review, their checks. The first poll of a repo records state and fires nothing, so there is nothing to alert on yet, and the desk's "Done" starts empty even if PRs merged today (the baseline in step 7 is what records those). Judge this step by the desk alone: the same open PRs, authors, review states and checks as the GitHub pages; do not compare "Done". Do not post anything on GitHub to test it. Poll never alerts on your own activity (your comments and reviews are filtered out, and the desk counts your own comment as your answer), so a comment of your own would show nothing and would look like a failure when it is not. A real alert comes later, when someone else comments on or reviews a PR you watch; if you want to see one before the schedule is on, run poll and notify again after that happens. Fix settings if the desk and GitHub disagree before going on.

## 7. Baseline

    npm run baseline

It records one line per merged or closed PR in the watched repos for the last `baseline.windowDays` days (28 by default). Running it again adds only what is new. The dates it prints are UTC, so near midnight the end date can be a day ahead of your local date; the desk prints local times.

## 8. Schedule

First look at the job without installing it. Use `-s` so npm's banner stays out of the output:

    npm run -s schedule -- print

It is the launchd property list: the node it will run, this clone's `src/schedule/cli.ts`, your settings file and the log path. Then:

    npm run schedule -- install

This writes a launchd job that ticks while the Mac is awake (poll when due, then notify). Run `npm run doctor` again: it checks that the job's node path, its script path (in this clone) and its settings file are absolute and exist, that they sit outside the macOS protected folders above, and that the job reads the settings file doctor checked. If you later move or delete the clone, reinstall the schedule from the new place. The job's output is in `logs/tick.log` in the state folder. Doctor says "installed" only when launchd has the job loaded; a plist file launchd never loaded shows as a warning. The job also bakes in the absolute node path and your shell's `PATH` at install time, so **reinstall the schedule after you change node versions**; doctor says "node ... is gone" when you need to.

The job is named `vig-crew.tick` in launchd, one name for the whole Mac login, whichever clone or `HOME` you run from. `install` and `uninstall` refuse to act on a loaded job of that name that polls with a different settings file than yours (`install` says the schedule was not installed and prints the command that would replace it, `npm run schedule -- install --force`, and the one that installs beside it under your own label; `uninstall` names the loaded job's settings file for you to rerun with). To rehearse or run a second clone beside a real one, set `VIG_CREW_LABEL=<your own name>` for every `schedule`, `setup` and `doctor` command; the plist file takes that name too.

## 9. Slack, optional

Alerts while you are away can also go to Slack. Skip this if the employer's rules do not allow it (question 5 below). Two ways to get an address, depending on what the workspace allows:

- **Incoming webhook.** Create a Slack app with an incoming webhook that posts to you. A workspace may need an admin to approve a custom app. The address looks like `https://hooks.slack.com/services/...`.
- **Workflow Builder.** If apps are blocked but workflows are allowed, make a workflow that starts from a webhook, add one text variable named `text`, and add a step that sends a message with that variable to you as a direct message. The address looks like `https://hooks.slack.com/triggers/...`. The variable must be named exactly `text`, because that is the key vig-crew sends.

Only `https://hooks.slack.com/services/...` and `https://hooks.slack.com/triggers/...` are accepted. Then:

1. Store the address in the keychain (it asks for the value, so it stays out of your shell history):

       security add-generic-password -s vig-crew-chat -a "$USER" -w

2. Set `alerts.chat` in settings, with `npm run setup` (answer the keychain item question with `vig-crew-chat`) or by hand:

       "alerts": { "idleMinutes": 15, "chat": { "adapter": "slack-webhook", "keychainItem": "vig-crew-chat" } }

3. Run `npm run doctor`. It checks that the keychain item exists, without reading it, and tells you the command above if not. It sends nothing.
4. Run `npm run notify -- --test-chat`. It sends one fixed message ("vig-crew: chat test. If you can read this, alerts while you are away will reach you here.") and prints `chat test ok` or the reason it failed. It does not poll, does not redraw the desk, does not change state, and ignores whether you are away. Check Slack for the message.

Real alerts go to chat only while the Mac has been idle for `alerts.idleMinutes` or its screen is locked; at the machine you get the Mac notification only. **PR titles from the employer's repos will be posted into the employer's Slack**, to you only, so settle that with the employer's rules first.

To undo: `security delete-generic-password -s vig-crew-chat`, and set `alerts.chat` to `null` in settings (or remove it).

## Undo all of it

Start with the schedule; it does not need the settings file, but run it first anyway so nothing is left loaded:

    npm run schedule -- uninstall

Run it with the same `--settings` (or `VIG_CREW_SETTINGS`) and the same `VIG_CREW_LABEL` you used at install; with a different settings file it refuses and names the loaded job's file, and `--force` removes it anyway. Then, if you set up Slack, remove the keychain item and `alerts.chat` as in step 9. Then delete the state folder (the `state.dir` in settings), the settings file (`~/.config/vig-crew/settings.json`, and its `.bak`), the private names list if you made one for this, and the clone. `gh auth logout` signs the CLI out. Nothing else was installed.

## What not to do on this machine yet

- **No App, no `agent-git`.** Agents here would publish as a GitHub App, and that needs the organization's approval first.
- **No box.** It runs code from PRs you did not write, and its traps have not been tested here.
- **No agent lanes, no model calls.** Nothing that calls a model runs unattended on this machine until the trap test passes here, at its real paths (the gate of plan step 12). That needs the answers below first.
- **No monitor hook install.**

Agents never hold your GitHub credentials on the `owner` route: they would prepare a branch and a draft, and you publish.

## Questions to settle with the employer's rules before going further

The read-only slice leans on four things, and the optional Slack step (step 9) on a fifth. Ask, in your own words, and keep the answers in writing:

1. Are scheduled background jobs allowed on the work laptop?
2. Are the `gh` CLI and a signed-in personal access token or OAuth token, authorized for SSO, allowed?
3. May metadata about pull requests (titles, authors, check status) be stored on the laptop, and for how long?
4. Where may screenshots and video of internal work be kept later, and who may open them?
5. May pull request titles and check status be posted to me, only, in the workspace's Slack through an incoming webhook or Workflow Builder? (Step 9 only; skip step 9 if not.)

The later steps will need more (a model's use on code, an App); those wait for step 12.

## What to send back

Send the output of `npm run doctor` to the chat session, not into this repo: it holds repo names. Also say what the desk showed against the GitHub pages in step 6.
