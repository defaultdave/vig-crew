# Work machine install: the runbook

The read-only slice on a second machine, step by step, written so a Claude session on that machine can walk the owner through it and run the parts it may run. `docs/second-machine.md` is the source of truth for the why and the details; when the two disagree, that file wins, and this one gets fixed.

What it installs: poll, notify, the desk, Mac notifications, the baseline, the schedule, and optionally chat to Slack. Not the App, `agent-git`, the box, agent lanes, the monitor hook, or anything that calls a model (plan step 12).

## If you are a Claude session following this

- **The owner does, you do not:** sign in (`gh auth login`, the SSO page), store the Slack address in the keychain, and answer the employer questions. Never type, read or print a token or the webhook address. Never run `security find-generic-password` with `-w`.
- **You may run:** the checks in step 1, the clone and `npm ci`, `npm run doctor`, `npm run poll`, `npm run notify`, `npm run baseline`, `npm run -s schedule -- print`, and, with the owner's yes at that step, `npm run schedule -- install` and `npm run notify -- --test-chat`.
- `npm run setup` is a questionnaire; let the owner answer it in their own terminal.
- **Post nothing** on GitHub or Slack to test anything, apart from the one test message in step 9.
- **Doctor's output names the work repos.** It goes to the owner's chat, never into this repo, a commit, a PR or an issue. The same goes for every company, repo or person name you see on that machine.
- Stop and report at the first step whose "working looks like" line does not hold. Do not work around a failure by changing settings the owner did not choose.

## The steps

### 0. Employer rules (owner, before anything)

The five questions at the end of `docs/second-machine.md`: background jobs, the gh CLI and its token, storing PR metadata, where screenshots go later, and posting PR titles to the owner in Slack. If the last is no, skip step 9.

### 1. Prerequisites (1 min)

    node --version
    git --version
    gh --version

Node 24 or later. If anything is missing: `brew install node gh`. Prefer Homebrew's node to nvm or fnm: the schedule bakes in node's path.

### 2. Clone and install (1 min)

    git clone https://github.com/defaultdave/vig-crew.git ~/code/vig-crew
    cd ~/code/vig-crew
    npm ci

Not inside `~/Documents`, `~/Desktop`, `~/Downloads` or iCloud: launchd jobs cannot read those. Every later command runs from this folder.

Working looks like: `npm ci` ends with 0 vulnerabilities, in about 15 seconds.

### 3. Sign in to GitHub (owner, 3 min)

    gh auth login
    gh auth refresh -h github.com

The work account. The second command is only for an organization with SAML SSO: authorize the organization on the page it opens.

### 4. Settings (owner, 2 min)

    npm run setup

Answers: the login, the teams, `none` for coding agents, the work repos to watch, state folder `~/vig-crew-state`, `none` for chat for now, and **no** to installing the schedule. Enter keeps a default; rerunning keeps the answers and writes a `.bak`.

Working looks like: `Settings written to ~/.config/vig-crew/settings.json`.

### 5. Doctor (1 min)

    npm run doctor

Run it until there are no `FAIL` lines; each says how to fix it. `WARN` and `INFO` are for reading. It writes nothing and sends nothing. This is the first test of SSO and the corporate network.

Working looks like: the last line is `doctor: no failures`.

### 6. One poll and one notify (1 min)

    npm run poll
    npm run notify
    open ~/vig-crew-state/desk.md

Compare the desk with GitHub: the owner's open PRs, those waiting on their review, their checks. Ignore "Done": it starts empty. The owner's own activity never alerts, so posting something would prove nothing.

Working looks like: `poll ok` and `notify ok: first run`, and the desk's open PRs match GitHub.

### 7. Baseline (1 min)

    npm run baseline

Records the last 28 days of merged and closed PRs. Its dates are UTC.

### 8. Schedule (1 min, owner's yes)

    npm run -s schedule -- print
    npm run schedule -- install
    npm run doctor

Look at the job first, then install it. It ticks every minute while the Mac is awake and polls when due. Log: `~/vig-crew-state/logs/tick.log`. Reinstall after changing node versions.

Working looks like: doctor shows `OK schedule is installed`; a warning means launchd has not loaded it.

### 9. Slack, optional (5 min)

Get an address one of two ways:

- **Incoming webhook:** a Slack app that posts to the owner (may need admin approval). It looks like `https://hooks.slack.com/services/...`.
- **Workflow Builder:** a workflow started by a webhook, with one text variable named exactly `text`, and a step that sends it to the owner as a direct message. It looks like `https://hooks.slack.com/triggers/...`.

Then:

    security add-generic-password -s vig-crew-chat -a "$USER" -w
    npm run setup
    npm run doctor
    npm run notify -- --test-chat

The first command (owner) asks for the address, so it stays out of shell history. In setup, the owner answers the chat question with the keychain item `vig-crew-chat`. Real alerts go to Slack only while the Mac is idle or locked.

Working looks like: `chat test ok`, and the message arrives in Slack.

## Report back

To the owner's chat, not to the repo: doctor's output, whether the desk matched GitHub in step 6, whether the Slack message arrived, and any step that did not do what its "working looks like" line says.

## Undo

    npm run schedule -- uninstall
    security delete-generic-password -s vig-crew-chat
    rm -rf ~/vig-crew-state ~/.config/vig-crew ~/code/vig-crew

Uninstall first, from the clone, with the same settings and `VIG_CREW_LABEL` used at install; it needs no settings file. `gh auth logout` signs the CLI out. Deleting the folders is permanent: confirm with the owner before running the last line.

## Proven before the first install, and not

| Piece | Status |
|---|---|
| Clone, `npm ci`, setup, doctor, poll, notify, baseline | Ran end to end in a throwaway home on the public repo (#85) |
| Schedule install and uninstall | Proven under a throwaway label beside another loaded job; not yet run under its own name on a clean Mac |
| Slack send | Tested with stubs only; step 9 is the first real send |
| SAML SSO | Doctor names the fix, but no SSO organization has been tried |
