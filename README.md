# vig-crew

An ecosystem of agent work for one engineer: a crew of Claude Code agents, skills and guards, plus script-first lanes that keep work moving all day.

- **Watch PRs** and alert when CI fails, changes are requested, or a review is wanted.
- **Prove changes**: reproduce a bug on base, show it gone on head, with before and after screenshots and video.
- **Move your PRs to approval**: blockers, reviewer picks, drafted nudges, fix-ups on a local branch.
- **Prepare reviews** for your team and others: prioritised, stack-aware, cheap passes first, every comment with its confidence and proof.

Scripts do the noticing and bookkeeping. Models are called by scripts, for named steps, under caps. Nothing is posted as you without your OK.

It is company agnostic: a settings file (`~/.config/vig-crew/settings.json`, see `settings.example.json`) decides what it watches and how it runs.

The local monitor (a dashboard of runs and agents, fed by a hook, read-only apart from a Settings panel that edits poll times, day hours, stalled hours, idle minutes and a timed fast poll) is in `tools/monitor`; see its README, section "Settings". It shows the desk too: notify writes `desk.json` beside `desk.md`, and the monitor's desk panel draws it.

Status: the watch-and-alert part (poll, notify, the desk, Mac notifications, chat when away, the baseline and the schedule) is built and running, with its gate under way. The monitor, CI, the App route for agents and the box are built. The lanes that prove, review and fix (steps 3 to 11) are not built yet. A second machine can run the read-only slice today: `docs/second-machine.md`. See the "Now" line in `docs/plan.md` for details and `docs/rfc.md` for the design.

## Develop

Node 24 or later.

    npm ci
    npm run check
    npm run lint
    npm test
    npm run names

`npm run lint` is oxlint (correctness rules, warnings denied; config in `.oxlintrc.json`). CI runs these on every PR in the `check` job, on Linux and macOS. The monitor under `tools/monitor` has its own `package.json`, so `check` also runs `npm ci`, `npm run typecheck` and `npm test` there.

### Crew tests

The crew's own pieces (agents, skills, hooks) live in `crew/` (so far the three read-only reviewers; `npm run crew -- link` installs them into `~/.claude/agents` by symlink); see `crew/README.md` for the rules and the install order. Tests for them come in four layers (#53); three run now, none calls a model.

- Layer 1, `npm run crew-check`: static checks over `crew/` (tools and a model tier declared, a read-only agent with no write tool, publishing skills with `disable-model-invocation: true` and publishing agents with `publishes: reviewed`, links that resolve, shell blocks that parse). It also runs inside `npm test`. Fixtures are in `src/crew/fixtures/crew/`.
- Layer 2, `src/crew/hook-runner.ts`: run a hook command with a JSON fixture on stdin and assert its exit, decision and output. `src/crew/emit-hook.test.ts` uses it on the monitor's emit hook; guards get the same treatment as they move in.
- Layer 3, seeded evals: waits for the `ask` wrapper (step 4). `crew/README.md` records whether `claude plugin eval` covers it.
- Layer 4, `src/crew/trace.ts`: replay a recorded run (`src/crew/fixtures/traces/*.jsonl`) through the monitor's fold and assert its shape: agent order, a fix-round cap, nothing published.

Every real failure becomes a fixture.

### CI

On every PR and every push to `main`: `check (ubuntu-latest)` and `check (macos-latest)` (type check, lint, tests, and the monitor's own checks), `names` (the names check, Linux only; see below), `analyze (javascript-typescript)` (CodeQL). On PRs only: `dependency-review` (fails on a high-severity advisory in a changed dependency; it needs the dependency graph turned on, see the owner steps below). CodeQL also runs weekly. `lint-workflows` (actionlint and zizmor) runs only when a PR or push changes something under `.github/`, so it is not a required check. Dependabot opens weekly updates for npm (root and `tools/monitor`) and GitHub Actions. `NAMES_LIST` is an optional repository secret the owner sets; only the `names` job sees it, and without it the check runs the generic patterns only.

### Names check

This repo is public, so it must hold no company, client, person or private path names. `npm run names` fails when a tracked file, a commit message on the branch (since `origin/main`, or `--base <ref>`), or a line any of those commits added holds a forbidden term. A line added and removed again within the branch is still found, because it stays in history. It prints the file and line and never the match.

Two layers. The generic patterns are built in: a home directory (`/Users/<name>`, `/home/<name>`, `C:\\Users\\<name>`, with or without what follows) and any email address except these: a `noreply` local part, `noreply.github.com` and `users.noreply.github.com`, `support@github.com`, the `git` user of a remote (`git@host:org/repo`), and `example.com`, `example.org`, `example.net`. Package versions such as `pkg@1.0.0-alpha.beta` are not addresses. The private list is a plain file, one term per line, `#` for comments, matched case-insensitively as part of a word. It lives outside the repo, so the repo never holds the names it forbids. Point to it with, in order, `--list <file>`, the `VIG_CREW_NAMES_LIST` environment variable, or `names.listFile` in the settings file (see `settings.example.json`). With none of those the check runs the generic patterns only and says the private list was not loaded. A list that is named and cannot be read fails the check.

    npm run hooks

Installs a git pre-push hook that runs the check, with your private list, on the commits being pushed (their messages and added lines, read from what git sends the hook), not on what is checked out. It leaves a pre-push hook it did not write alone. CI checks a PR against `main` and a push from the commit before it. It has no private list: it runs the generic patterns, and also the terms if you add them as a repository secret named `NAMES_LIST` (the file's contents). Fork PRs get no secrets, so they run the generic patterns only.

### Owner steps on GitHub

Settings are changed by the owner, not by a script here. Do these in order, signed in with `gh` as an admin of the repo.

1. Turn on the dependency graph (Settings > Code security > Dependency graph), or `dependency-review` fails on every PR. Confirm it: `gh api repos/defaultdave/vig-crew/dependency-graph/sbom` returns 200 (not 404).
2. Optionally add the `NAMES_LIST` secret (the private list's contents).
3. Update the existing ruleset on `main`; do not create a second one. Find its id with `gh api repos/defaultdave/vig-crew/rulesets`, then replace it with a PUT on that id (a PUT replaces the whole ruleset, so the body below must carry every rule you want to keep). Replace `<id>` with the id. It requires a PR with one approval and the four checks `check (ubuntu-latest)`, `check (macos-latest)`, `analyze (javascript-typescript)` and `dependency-review`, blocks deletion and force pushes, and lets the repository admin role bypass in pull-request mode only. `integration_id` 15368 is GitHub Actions.

        gh api repos/defaultdave/vig-crew/rulesets/<id> --method PUT --input - <<'JSON'
        {
          "name": "main requires a PR and a green check",
          "target": "branch",
          "enforcement": "active",
          "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
          "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }],
          "rules": [
            { "type": "deletion" },
            { "type": "non_fast_forward" },
            {
              "type": "pull_request",
              "parameters": {
                "required_approving_review_count": 1,
                "dismiss_stale_reviews_on_push": true,
                "require_code_owner_review": false,
                "require_last_push_approval": false,
                "required_review_thread_resolution": false
              }
            },
            {
              "type": "required_status_checks",
              "parameters": {
                "strict_required_status_checks_policy": false,
                "required_status_checks": [
                  { "context": "check (ubuntu-latest)", "integration_id": 15368 },
                  { "context": "check (macos-latest)", "integration_id": 15368 },
                  { "context": "analyze (javascript-typescript)", "integration_id": 15368 },
                  { "context": "dependency-review", "integration_id": 15368 },
                  { "context": "names", "integration_id": 15368 }
                ]
              }
            }
          ]
        }
        JSON

## Run

    npm run setup

Setup asks for each setting in turn: your login, teams, coding agents, the repos to watch, the state folder, poll intervals, day hours, when a PR counts as stalled, when you count as away, chat, and the seconds between scheduled ticks. Press Enter to keep the answer in brackets; it starts from your settings file if there is one, and keys it does not ask about are kept. A settings file that is not valid JSON stops setup, so it is never overwritten unread. Nothing is written until every answer is in and you agree, and the old file is kept beside it as `settings.json.bak`. If the settings file is a link, the file it points to is the one written. `--settings <file>` and `--state <folder>` (or `VIG_CREW_STATE`) work as for the other commands. Last, it offers to install the schedule (below); the default is no, so the schedule is optional. Run it again any time to change an answer. To write the file by hand instead, copy `settings.example.json` to `~/.config/vig-crew/settings.json`. `gh` must be signed in as the login in that file.

    npm run doctor

A read-only preflight for a fresh machine: Node, git and gh, the gh login against settings, the settings file, the state folder, one read of each watched repo (it names an organization that enforces SAML SSO on the token), the names list, the schedule job and chat. One line per check, with how to fix a failure; exit 1 on any failure. It writes nothing and prints no token. To run the read-only slice (poll, notify, the desk, the baseline and the schedule, with no agents) on a second machine, follow `docs/second-machine.md`.

    npm run poll

One poll: it reads the open PRs of the watched repos, keeps a snapshot of yours and of those asking for your review in the state folder you named in settings (`state.dir`), and appends what changed to `events.jsonl` there. The first poll of a repo records state and fires nothing. It exits 1 when a repo could not be read, and says why in `runs.jsonl`. To point it elsewhere: `npm run poll -- --settings <file> --state <folder>`.

    npm run notify

Run after a poll. It sends one macOS notification for what is new and worth one (failed checks, change requests, approvals, review requests, conflicts, comments by people, a poll that could not run), and redraws `desk.md` in the state folder (with `desk.json`, the same desk as data, for the monitor): what finished since last evening, what waits on you now, decisions, and a detail block that says what did not run and when the last good poll was. Its first run only records what is already there. It takes the same `--settings` and `--state` options.

Chat when away: with `alerts.chat` set in settings, the same alerts also go to Slack while the Mac has been idle for `alerts.idleMinutes` or its screen is locked. The address in the keychain can be either of two forms, and both are sent the body `{"text": ...}`:

- A Slack incoming webhook (`https://hooks.slack.com/services/...`). It needs a Slack app, which some workspaces make an admin approve.
- A Workflow Builder webhook (`https://hooks.slack.com/triggers/...`). The workflow must define one text variable named `text` and have a step that sends it to you as a message.

Only `https://hooks.slack.com` is accepted, with no port, credentials, query or fragment. Store the address in the keychain under the item name in settings (the example uses `vig-crew-chat`); the `-w` with no value makes `security` ask for it, so it stays out of your shell history:

    security add-generic-password -s vig-crew-chat -a "$USER" -w

To prove it works before relying on it, send one fixed test message (it carries nothing from GitHub, does not poll, does not touch the desk or state, and ignores the away check; it exits 0 when sent, 1 with the reason otherwise):

    npm run notify -- --test-chat

`npm run doctor` checks that the keychain item exists without reading it. Leave `alerts.chat` out, or set it to `null`, for no chat.

### On a schedule

Optional. Install it from `npm run setup`, or with:

    npm run schedule -- install

This writes a launchd job (`~/Library/LaunchAgents/vig-crew.tick.plist`) that starts a tick every `schedule.tickSeconds` seconds (60 by default, and no longer than the shortest poll interval) while the Mac is awake. A tick reads settings each time, so a change to settings takes effect at the next tick; reinstall only to change the seconds between ticks. A tick polls when the day or night interval in settings has passed, then runs notify; each step has a time limit. A tick holds a lock for its whole run, and a poll or notify started by hand takes the same lock, so the two never overlap; a start that finds it held says so on the desk and stops. A gap longer than twice the interval (the Mac asleep, say) shows on the desk as a missed window. The job's own output, kept only when a step fails, is in `logs/tick.log` in the state folder. `npm run -s schedule -- print` shows the job without installing it (`-s` keeps npm's banner out of the output); `npm run schedule -- uninstall` removes it, and needs no settings file, but run it with the same `--settings` (or `VIG_CREW_SETTINGS`) and `VIG_CREW_LABEL` you used at install. The job is named `vig-crew.tick`; `VIG_CREW_LABEL` names another, for a second clone or a rehearsal, and `install` and `uninstall` refuse a loaded job of that name that polls with other settings unless given `--force`, and say which settings file it polls with and the command to go ahead.

### Agents as an App

Agents never use your login. They push branches and open or edit PRs as a GitHub App you own, so you can approve what they open and the App's permissions bound what they can do. Settings name the App's config file, a default repo, and optionally an allowlist of more repos; each token is scoped to the one repo a call names:

    "agent": { "appConfig": "~/.config/example-agents/app.conf", "repo": "you/your-app", "repos": ["you/bed-mine", "you/bed-theirs"] }

Both are required once the section exists; there is no default path. `repo` is the default repo. `repos` is optional: a list of other repos that `agent-git` may act on when a call names one with `--repo owner/name` (`repo` is always in the list). When `repos` is given, every entry must be owned by `who.login` and by the same account as `repo`, because one App installation covers one account. Any repo not listed is refused before a token is minted, and a token is scoped to the one repo the call names. `branchPrefix` is optional (default `agent/`): agents push only to, and open PRs only from, branches under it. `claude/` is refused, because your own sessions branch there and the App could otherwise fast-forward your open PR branches. The config is `KEY=VALUE` lines: `APP_ID`, `APP_INSTALLATION_ID`, `APP_KEY` (the signing key; a relative path is taken from the config's folder) and optionally `APP_CLIENT_ID`.

**Install it from a separate clone.** `agent-git` runs outside the agent sandbox, so it must never run code the agent can edit. That includes the installer, and the bytes it installs. The installer's own code comes from a clone of this repo kept where no agent can write (for example `~/.local/src/vig-crew`, never under the Workspace the agent can write, never under `$TMPDIR`); run it with an absolute node, not through npm (npm would run whatever is in `node_modules/.bin`). The files it installs come from nowhere local: it clones the repo afresh from GitHub into a private temp folder, so every object is hashed on arrival, runs `git fsck --strict`, checks that the commit you named is in it, reads the files with `git show <sha>:<file>` with replace refs off, and deletes the clone.

    git clone --no-local https://github.com/<owner>/<name>.git ~/.local/src/vig-crew
    /opt/homebrew/bin/node ~/.local/src/vig-crew/src/app/install-cli.ts --sha <40-hex commit you reviewed> --repo <owner>/<name> --writable <folder the sandbox can write> [--writable <another>] [--dir <folder>]

It refuses to run from a clone under `$TMPDIR` or any `--writable` folder, and prints the commit and a hash of each file; check the commit is the one you meant. The default install folder is `~/.local/share/vig-crew/agent-git`. `--sha`, `--repo`, `--dir` and `--writable` are read at install time only. List every folder your agent sandbox can write with `--writable`: the install refuses a folder under the installer's clone, under `$TMPDIR`, under any of those (compared as the file system compares them, so on macOS case and Unicode form do not matter), or inside a git work tree. The agent runs as you, so file modes are only a second line: keeping the install folder and the installer's clone outside every sandbox write allowance is on you.

It prints one command, the installed launcher. The launcher starts with `sh -p`, so `SHELLOPTS`, `BASH_ENV` and the like are ignored, and its first act is `env -i` with an absolute node (a stable `/opt/homebrew/bin/node` or `/usr/local/bin/node` when there is one; if node later disappears it prints the install command above). Allow that absolute path and nothing else in your own Claude Code permissions, outside the sandbox. Never allow `npm run` anything or a command npm resolves from a working folder. Run the install again after you review a newer commit.

The agent hands everything over through the outbox, the folder `agent-outbox` in the state folder (`state.dir`); let the agent write there, and nowhere you keep secrets. A push is a git bundle the agent makes inside its sandbox:

    git bundle create <state.dir>/agent-outbox/<name>.bundle refs/heads/<branch>
    <installed>/agent-git push <branch> --bundle <name>.bundle
    <installed>/agent-git pr <base> <title> --head <branch> --body-file <name>
    <installed>/agent-git pr-body <number> --body-file <name>
    <installed>/agent-git issue-comment <number> --body-file <name>
    <installed>/agent-git pr-comment <number> --body-file <name>
    <installed>/agent-git pr-close <number>
    <installed>/agent-git branch-delete <branch>
    <installed>/agent-git review <number> --event comment|request-changes --body-file <name>

`issue-comment` is for issues; on a PR number GitHub answers 403 unless the token has Pull requests write, so use `pr-comment` there. Each takes `--repo owner/name` (one of `agent.repos`; with none, `agent.repo`). `pr` also takes `--reviewer <login>`, repeated for more than one. `pr-close` refuses unless the PR was opened by this App from a branch of that repo under `branchPrefix`, and is open; it never deletes the branch. `branch-delete` removes a branch under `branchPrefix` that is not the default branch, whoever made it (it does not check that the App did). It refuses while an open PR has the branch as its head or its base and was not opened by the App, because GitHub closes both kinds when the branch goes, and it reads both lists of PRs in full, refusing if a list is longer than 500 (taken as cut short). It also refuses when the repo is a fork, has any forks, or GitHub does not say it has none (`fork` is not false or `forks_count` is not 0), because a PR in another repo could use the branch as its head and cannot be seen from here. `review` posts a comment or a request for changes and nothing else: there is no approve, because an App's approval could satisfy a ruleset. It refuses a PR the App opened. Which PRs are the App's is asked of GitHub with the App's own key (`GET /app`), not taken from the caller.

**After merging a change to `agent-git`, install it again** from your separate clone (the command above, with the new `--sha`). The installed copy does not change by itself, so it has none of these verbs until you do.

What it guarantees:

- **Settings are fixed.** The installed copy reads `~/.config/vig-crew/settings.json` by the passwd home, never `VIG_CREW_SETTINGS` or `$HOME`, so a caller cannot repoint the repo, the App config or the branch prefix. `agent.appConfig` and `state.dir` must be absolute or start with `~/`; a relative path would mean the caller's working folder.
- **Only the outbox is read, and never the agent's `.git`.** A body or bundle must be a bare file name, a direct child of the outbox: no `/`, no `..`. The outbox must be a real folder, not a link. `agent-git` moves into it, checks it is the folder it checked, and opens the name relative to it without following a link, so nothing can be swapped underneath. The file must be regular, with one name (a hard link to the App config is refused), and within the size cap. A body that holds `PRIVATE KEY` is refused.
- **Push is from a bundle, to one branch.** The bundle is copied into a private folder, verified, and only `refs/heads/<branch>` is fetched from it into a fresh bare repo with no config, then pushed from there to the one pinned URL. No URL rewrite, proxy or object store of the agent's is involved. `push` never forces, only takes branches under `branchPrefix`, and refuses the repo's default branch (asked of GitHub).
- **One small token per call, never on disk.** It is scoped to the one repo and asked for only the permissions that command needs (push: Contents write; pr: Pull requests write, Contents read; pr-body: Pull requests write; issue-comment: Issues write; pr-comment: Pull requests write; pr-close and review: Pull requests write; branch-delete: Contents write and Pull requests read). A reply with a wider repo list or more permissions is refused and revoked. The token is revoked when the call ends, and also when SIGINT, SIGTERM or SIGHUP ends it: the handlers stay until the revoke is done and a second signal does nothing meanwhile.
- **The token stays out of sight.** `git` and `gh` start with an environment built from nothing and no shell. The token is in no file: git's credential script reads it from a descriptor only that git child inherits and answers only the password prompt of the App's account on github.com, and `gh` has it in its own environment for that one spawn. It is never in argv, in a file, or in output. Per-call folders hold no secret, are removed on exit, and stale ones are swept at the next start.

**Add the repos to an existing App installation.** In GitHub, open the App's installation (Settings, Applications, Configure), choose "Only select repositories", and add `agent.repo` and every repo in `agent.repos`, the test-bed repos included. Do not choose all repositories. An installation covers one account, and a token is asked for by repo name inside it, so every repo in the allowlist must belong to the account the installation is on (`agent.repos` entries must be owned by `who.login`, so keep `agent.repo` there too). Settings cannot check that the installation covers a repo; a repo it does not cover fails at the first token request.

**Permissions** (read and write): Contents, Pull requests, Issues (for `issue-comment`, on issues only: a comment on a PR is `pr-comment`, which needs Pull requests write); Metadata read comes with every App. No Checks, Commit statuses, Workflows, Administration, Secrets or Actions. Without Workflows the App cannot push changes under `.github/`, so those stay your push.

**The signing key** lives outside the repo and cannot be read inside the agent sandbox. That is why the installed `agent-git` is an approved command and runs outside it.

#### Publish routes

Working through the App is optional, and decided per repo. `npm run route -- <owner/name>` prints the route for a repo and how to publish on it.

- **`app`**: the repo is in `agent.repos`. Agents publish through the installed `agent-git`, as the App, and you approve on GitHub. This suits your own repos, where nobody else approves.
- **`owner`**: every other repo, and every repo when `agent` is `null`. Agents never hold your GitHub credentials and never push or post there. They prepare a local branch under the agent prefix (default `agent/`) and write the PR title and body into the outbox; you publish under your own name, or a Claude session does once you say OK to that item. Teammates review as usual. This suits team repos, where you cannot install an App. `agent-git` still refuses any repo outside `agent.repos`.

### Test bed

`npm run testbed` raises scripted cases in two watched test-bed repos, so the desk, alerts and the stalled rule are checked against real GitHub. It acts only through the installed `agent-git`, as the App; your own `gh` is used to read (a clone, the workflow files, open PRs and branches) and a guard in the script refuses any other `gh` call. Settings name the repos:

    "agent":   { "appConfig": "...", "repo": "you/your-app", "repos": ["you/bed-mine", "you/bed-theirs"] },
    "testbed": { "mine": "you/bed-mine", "theirs": "you/bed-theirs", "app": "your-app-login", "launcher": "~/.local/share/vig-crew/agent-git/agent-git" }

Both repos must be in `agent.repos` and `watch.repos`. `mine` must be a repo where `who.agents` lists the App, so its PRs count as yours; `theirs` must be one where it does not, so its PRs stay someone else's. `app` is optional: the App's login as `who.agents` lists it. With more than one entry, name the one that is the App; `mine` is then checked against that entry, and its name is the one `expect` shows. `launcher` is optional (that path is the default).

    npm run testbed -- list              every case, its repo, and what the desk and alerts should show
    npm run testbed -- up <case>         raise one (changes-requested also takes --pr <your PR number>)
    npm run testbed -- expect [case]     the expected lines, with times worked out from the open PR
    npm run testbed -- down              close the App's test-bed PRs and delete its test-bed branches

Everything is on branches `<branchPrefix>testbed-<case>-<n>` and in files under `testbed/`; `down` touches nothing else, and lists whatever `agent-git` refused. The script writes into the agent outbox, which the sandboxed agent can also write, so each file is created new (`O_EXCL`, `O_NOFOLLOW`) in an outbox that is checked not to be a link, and a bundle is made in a private temp folder and copied in. A planted name stops the run rather than being followed. Ctrl-C or a kill during `up` removes the temp folder and the files it handed over. Before raising a case, `up` reads the repo's workflow files and prints which workflows the case will start; read that list first, since a test-bed PR runs the repo's own checks.

| Case | Repo | Mode | What it checks |
| --- | --- | --- | --- |
| `review-requested` | theirs | automatic | the App's PR asks for your review: notification and a to-do line |
| `stalled` | mine | automatic | a PR that counts as yours, left quiet for `watch.stalledHours`: a to-do line, no notification. Only your PRs stall |
| `comment` | mine | automatic | the App comments on its PR: a to-do line marked bots only, no notification |
| `ci-failing` | mine | automatic | a badly formatted JSON file, to fail a format check. Fails only where the repo checks formatting under `testbed/` |
| `conflict` | mine | automatic | two branches add one file differently and the PR goes from one into the other: a conflict |
| `changes-requested` | mine | assisted | the App requests changes on a PR you opened, given with `--pr`. The App cannot open a PR as you, and cannot dismiss its review, so you do both ends |

#### Scenarios

    npm run testbed -- play day [--fast] [--pr <your PR number>]
    npm run testbed -- check day <run> [--pr <your PR number>]

`play` runs a script of timed steps across both repos, as a working day brings them: a PR from someone else asking for your review, an agent PR of yours that asks for you and is then left quiet, a comment, a push that fails the format check and one that fixes it, a conflict, changes requested on your own PR (only with `--pr`), and a close. Real time spreads the steps over about three hours; `--fast` over ten minutes (turn on the monitor's fast poll first). After each step it prints what the desk, the Mac notification and chat should show; chat only sends while you are away, so lock the Mac or leave it idle during a real-time run to see it. `check` reads the poll's event log and prints `seen`, `missing`, `not due` (stalled, before `watch.stalledHours` have passed) or `skipped` for each expected event, and exits 1 if anything due is missing. Everything is on branches `<branchPrefix>testbed-day-<run>-<part>`, so `down` cleans up.

The App opens, pushes (never forced), comments, requests changes on a PR it did not open, and closes its own PRs. It never approves and never merges, so a scenario cannot raise `approved` or `merged`, and its comments are a bot's, which go to the desk only.

### The box

The box runs code from a PR you did not write: a dedicated Colima VM (profile `vig-box`, never `default`, never Docker Desktop) used for nothing else, with one container per run and no network. The runner calls `colima` and `docker` by absolute path (settings `box.colima`, `box.docker`), aims every `docker` call at the VM's own socket, and starts from an empty environment and a Docker config with no credential helpers.

Set up once (Colima and Lima through Homebrew; the VM mounts only its work folder, `box.workDir`, and nothing from your home):

    mkdir -p ~/vig-box-work
    colima start --profile vig-box --cpu 2 --memory 4 --disk 30 --vm-type vz --arch aarch64 --runtime docker --activate=false --mount ~/vig-box-work:w --mount-type virtiofs
    npm run box -- build

Add the `box` section of `settings.example.json` to your settings (every key has a default). Then:

    npm run box -- status      preflight: pinned Colima version, VM up and the box VM, free disk, image built
    npm run box -- probe       the probe, on its own: every route out must be blocked
    npm run box -- trap        the trap test: a fixture PR whose `package.json` scripts and test file try every route
    npm run box -- control     the positive control: a route left open on purpose must end as "could not run"
    npm run box -- kill        a killed run (SIGTERM, then SIGKILL of the runner) whose code freezes every process it can signal leaves no container
    npm run box -- overlap     a second run's sweep leaves a run in flight alone
    npm run box -- chromium    Chromium with its own sandbox on renders a page; the PNG must pass the evidence check
    npm run box -- sweep       removes the containers and volumes of runs that are no longer alive (a run whose heartbeat is fresh is skipped)

Each container runs `--network none`, `--cap-drop ALL`, `no-new-privileges`, as the image's non-root user, with a read-only root (tmpfs for `/tmp`, home and `/work`), pid, memory and CPU limits, `--shm-size` (never `--ipc=host`) and a wall-clock limit that `timeout -s KILL` also holds inside. Two host folders are mounted, both under `box.workDir`: `in` into the run, read-only, and `out` read-write into the evidence holder only (a trusted container with no network, never the run), which is where the export lands. The run's stdout is not logged by Docker (`--log-driver none`), and the runner keeps only the first 1 MB of it. `/out` is a 64 MB tmpfs volume in the VM, so code that writes for the whole wall clock stops at the cap and never reaches the host disk. After the container is removed and confirmed gone, a second container with no network (the box's own `export.mjs`) copies plain files out of the volume into the run's `out` folder, and only then does the host check them. Code comes in as a `git archive` tarball; a submodule, LFS content, `export-subst`, or a changed `export-ignore` line in any `.gitattributes` of the tree ends the run as "could not run". The probe runs inside the box before every run, and a run whose probe finds a route open ends as "could not run" before the code is unpacked. Evidence comes out as files the host checks: name, first bytes, no symlinks, 10 MB each, 50 files at most, and the host reads them only through that check, opened without following a link. What the files show is still untrusted text.

What ends a run that the code fights: a reaper started inside the VM (not the host, not the container) removes the container and its volume at the wall clock plus a grace period, or ten seconds after the runner stops touching its heartbeat file, so a killed runner or a stopped `launchd` job cannot leave one behind. The reaper does not stop at one try: it removes, then asks Docker until the containers and the volume are confirmed gone. The in-container `timeout` and the stdin watcher are only conveniences, since the code runs as the same user and can signal them. A run killed with SIGKILL is told apart: at the wall clock it is "timed out", over the memory limit or killed early it is "could not run" with that reason. The positive control passes only when the probe itself ran, saw a network check open and ended the run, so a run that never started shows nothing. A run's cleanup touches only its own container and volume; a sweep skips any run whose heartbeat is fresh, so two runs can overlap.

Chromium's sandbox needs user namespaces and `chroot`, which Docker's default seccomp profile refuses with every capability dropped. The box therefore has `src/box/image/seccomp.json`: Playwright's published profile plus `chroot`, with `io_uring_*` taken out. It is wider than Docker's default (it allows user namespaces), so it is passed only to a run that starts Chromium (`seccomp: SECCOMP`, which also sets `VIG_BOX_CHROMIUM=1`). The probe, the traps and every other run get Docker's default profile, and the probe checks that `unshare -U` fails there. It is used instead of `--no-sandbox`. The image is the Playwright arm64 image pinned by digest in `src/box/image/Dockerfile`; bump the digest and tag together and run `probe`, `trap`, `control` and `chromium` again.

If a trap gets out, or the positive control runs, stop: nothing from a PR you did not write runs anywhere.

## Licence

MIT. See [LICENSE](LICENSE).
