# Step 3 spike brief: where the browser runs

Status: draft for the owner to decide on. Nothing here is built. A builder works from it once the owner has answered the open questions in section 9.

Markers: **(unconfirmed)** means the research did not check the claim. **(start)** means a number is a guess to calibrate, as the plan uses the word. `<state.dir>` and `<box.workDir>` stand for settings values. No home path is written here, and none may be pasted into the plan, the trace or a PR (section 7).

## 1. What the spike answers, and when it starts

The proof lane records an app in a browser. Browser runs have never been dependable (carry-over, "browser QA has never been dependable"; gap 6). The only routes with a record of working ran the browser in a container. The spike answers one question before anything else in step 3 is built: **is there a place where a script can start a browser and record a clip, every time, from a terminal and from the scheduler?**

The gate for the spike (plan, step 3) asks for:

- a clip of two fixed local pages, one standing for base and one for head;
- recorded 5 times running (start) from a terminal and from `launchd`, locally and in a container;
- each clip under 30 seconds and under 10 MB;
- a browser that will not start ends as "could not run";
- where evidence is kept, and who can open it, is settled.

The spike is logged as its own row before other step 3 work (plan, decision log, gap 6).

The stop rule: no dependable place to run the browser after the spike means stop, because the lane has nothing to stand on. Section 8 says when "after the spike" arrives.

**Start condition.** No piece of the spike starts until the step 2 gate is closed (plan: no step starts past an open gate; the gate waits on the five working days Monday 14 to Friday 18 December). The spike adds a dependency, changes the box image and loads a second LaunchAgent next to the tick job that the step 2 gate is measuring. The spike's LaunchAgent has its own label, its own lock and its own state folder, and it never touches the tick job.

**Which runs count.** Chromium cannot start inside the Claude Code sandbox (a mach port error), and the box cannot be driven from there either: `npm run box` writes `<box.workDir>/.docker-config/config.json` on every call, even for `status`, and that write fails in the agent sandbox. So a run counts toward a leg only when the owner starts it from a real terminal, or when `launchd` starts it. No run from an agent session counts, on any leg.

## 2. The two fixed pages

Each page is one small static HTML file with no outside assets: no web fonts, no fetched images, no CDN scripts.

- `base.html` has a full-width banner in one solid colour (red) with the word BASE in large type, plus a button and a short list.
- `head.html` has the same layout, a different banner colour (green) with the word HEAD, and the button moved and recoloured.
- Both pages have one scripted change so the clip shows motion: the driver clicks the button, a panel opens, and its text changes.

The spike tests the place the browser runs, not an app. Fixed pages remove app start-up, data and network as causes of failure, so every failure points at the browser or its host.

Determinism: no clock, date or random values, CSS transitions off, a fixed viewport of 1280x720 (start), system fonts from a generic family only.

**Serving.** The driver starts a tiny static server on `127.0.0.1` and a system-picked port (port 0), because the real lane opens a path on the app's own address over HTTP (RFC 5.2). Rules for the server:

- bind `127.0.0.1` explicitly, never `0.0.0.0` or `::`;
- serve only the two fixed files, from a folder of their own, with directory listing off;
- stop it in a `finally` block, and count it in the "nothing left behind" check (section 5);
- in the box it starts after the probe, from the driver. Loopback there is not in doubt: the probe's "only loopback" check passes only when `lo` is the single interface under `--network none`. There is no `file://` fallback.

## 3. Where the browser runs

Four legs: {terminal, launchd} x {host, box}.

| Leg | What it needs | What is known |
|---|---|---|
| **A. Host, terminal** | `playwright-core` pinned to 1.66.0 and a Chromium build for that release, run by the owner from a real terminal. | The repo has no Playwright today. The newest browser in the shared local cache is revision 1255; 1.66.0 wants 1259 **(unconfirmed for the release; the research read an alpha's list)**. So a one-time browser install is needed, and it uses the network. |
| **B. Host, launchd** | Same as A, started by the spike's LaunchAgent (section 5). | No browser has ever run from `launchd` here. From macOS behaviour, **(unconfirmed)**: a gui-domain agent runs only while the owner is logged in, runs with the screen locked, and does not fire while the Mac sleeps. Playwright's video is a CDP screencast, so it should need no Screen Recording permission. Background priority (`ProcessType`) may slow frame pacing. |
| **C. Box, terminal** | `playwright-core` 1.66.0 baked into the image. A driver and the two pages sent in as `/in/code.tar`. A new `npm run box -- record` subcommand. Chromium launched with `chromiumSandbox: true` under the box seccomp profile. | The image is the Playwright arm64 image pinned by digest. It has browsers under `/ms-playwright` but no Playwright package (the Dockerfile has no RUN step). The headless shell at revision 1259 runs a `--screenshot` under the profile. Whether Playwright's ffmpeg build is in the image, and whether Chromium plus video fits 1 CPU, 1 GB, 512 MB shm and 256 pids, are **(unconfirmed)**. |
| **D. Box, launchd** | Same as C, started by the spike's LaunchAgent. | The box trap test passed from `launchd` (plan, decision log), but how it was started is not recorded in code, so the launch mechanism is built for this spike. Box paths are already absolute because `launchd`'s PATH lacks `/usr/local/bin`. |

**Order:** piece 0 (look inside the image), then A, then C, then B, then D. A is the fastest loop for the driver and checker. C reuses the driver and closes the 6b recording item. B and D add only the launch mechanism, which they share.

## 4. The recording

**Method.** Playwright's `recordVideo` on a browser context (WebM through a CDP screencast and Playwright's bundled ffmpeg). Stitching screenshots is not a fallback worth building: it needs a general ffmpeg, which neither side has, and shows no real motion.

**Clips.** Two per run, `base.webm` and `head.webm`, one context per page, matching the lane's two videos. Each is saved flat into the output folder with a plain name through `video.saveAs`. The box export rejects subfolders, and Playwright's default folder uses random names.

**Video size.** Record at Playwright's default video size, or 800x450 set explicitly, not at the 1280x720 viewport. Encoding on 1 CPU and 1 GB is more likely to drop frames at the larger size. This is from knowledge of Playwright, **(unconfirmed)**: check the docs when building. Log CPU time and peak memory for each box run, so any later limit change has numbers behind it.

**"Full flags", proposed definition for the log:**

- headless, using the headless shell;
- `chromiumSandbox: true`, set explicitly on host and box (Playwright's default adds `--no-sandbox`, **(unconfirmed)** here);
- in the box, the existing widened seccomp profile, on purpose, with every capability still dropped, `no-new-privileges`, a read-only root and `--network none`. Under `VIG_BOX_CHROMIUM=1` the probe records the user-namespace check as "blocked" without testing it, so in these runs that guarantee is assumed and not measured;
- `record` passes no `-e`, mount or flag beyond what `chromium` passes, so `assertSafe` still covers it. Any change to the box is logged as a 6b change;
- `recordVideo` on at the size above;
- a fresh temporary profile each run, never `launchPersistentContext`.

The box must pass the seccomp profile for `record`, both for `VIG_BOX_CHROMIUM=1` and for the user-namespace calls the sandbox needs.

**Limits.** Each clip under 30 s and under 10,000,000 bytes (section 5 checks that on its own; the evidence check's cap is 10 MiB and is looser). The driver keeps each page up about 4 s (start). A 720p clip of this kind should be far under the cap **(unconfirmed)**; the spike measures it.

**Encoding.** Whatever Playwright gives, VP8 in WebM **(unconfirmed)**. No re-encode in the spike. If a clip nears the cap, log a gap. Whether GitHub plays WebM inline is a later step 3 concern.

**How the driver gets Playwright (ESM).** ESM ignores `NODE_PATH`, so a driver sent in under `/work` cannot `import` a package baked under `/box/node_modules`. The driver loads it with `createRequire('/box/package.json')`, or the package sits where the driver resolves it. Say which in the build.

**What goes in the image, and what does not.** The image changes once, to add the pinned library. The driver and the two pages are sent in as `/in/code.tar` (a `git archive` of a spike folder), which `entry.sh` already unpacks into `/work`. A driver fix during the 5-run streaks then costs no image rebuild and no rerun of probe, trap, control and chromium.

**Supply chain for the image change.** Install `playwright-core` at exactly 1.66.0 with `npm ci --ignore-scripts` and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, from a lockfile with integrity hashes committed under `src/box/image/`. Leave `/box` root-owned on the read-only root. Bump the digest and tag together and rerun probe, trap, control and chromium (README, "The box"). Log it as the first "fetch step for dependencies" (plan, decision log).

## 5. The runs

**Count.** Each leg runs 5 times running (start), 20 runs in all.

- "Running" means 5 in a row, with no fix or edit between them. A failure resets that leg's streak, and the failure is logged.
- For the `launchd` legs, each run is a separate start of a fresh process. One job looping 5 times inside itself does not count.

**The launchd mechanism.**

- Bootstrap one spike plist per leg, with its own label prefix `vig-crew.spike.`, no `RunAtLoad` and no interval. Keep the plist under `<state.dir>/spike/`, not in `~/Library/LaunchAgents`, so a forgotten job cannot rerun at every login.
- Start each run with `launchctl kickstart`, which gives a fresh process each time **(unconfirmed for a job with no trigger)**. End with `bootout` and delete the plist, in a trap that also runs on failure.
- Before each run, sweep any stale `vig-crew.spike.*` job or plist.
- `launchd` never kills a hung job, so the job's program is a wrapper with its own wall limit and SIGKILL, as the schedule CLI does with `spawnSync` and a timeout. The wrapper also writes the run's `runs.jsonl` line.
- The plist's `EnvironmentVariables` holds a fixed minimal `PATH` (`/usr/bin:/bin` plus node's folder) and `HOME`, and nothing else. Plists are world-readable, so no token or settings value goes in. A gui-domain agent can reach the login Keychain; the spike driver must not call `security`.

**Proof of the leg.** The script records how it was started, from what it can detect: whether stdin or stdout is a TTY, the launchd job label in the environment, and the parent process. A run whose detected launcher does not match its leg does not count toward the streak. A terminal run cannot be logged as a `launchd` run by a flag.

**A run passes when all of these hold:**

1. `base.webm` and `head.webm` both exist and are accepted by the evidence check (`src/box/evidence.ts`: allowed extension, first bytes, not a symlink, at most 10 MiB). Host legs reuse the same check.
2. Each clip is under 10,000,000 bytes (checked separately from the evidence check) and under 30 s. The duration bound is the wall time from `newContext` until `context.close()` resolves, measured by the driver and cross-checked by the host's own clock. A WebM Duration element, if one exists, is logged and not relied on.
3. Each clip shows the right page. The driver reads the banner colour and the BASE or HEAD text from the page before each end screenshot and writes them to `result.json`. The host treats that as a claim. It checks only what needs no decoding: the files are accepted, and `base.png` and `head.png` differ in bytes. No PNG or WebM decoder is added to the host, because this checker becomes the lane's checker and the lane will see PR output.
4. The run ended inside its wall limit and left nothing behind: no browser or server process, no temporary profile, no container or volume, and in the box no run folder under `<box.workDir>/runs/`.
5. The evidence folder and its files have the modes in section 6, checked after the copy.

Pixel-level determinism (byte-identical screenshots from run to run) is logged as an observation. It is not a pass condition, because font drift would reset streaks over something the gate does not ask for.

**Logged per run.** One JSON line in `<state.dir>/spike/runs.jsonl`, shaped like `RunRecord`: run id, leg, streak number, detected launcher, start and end time, wall seconds, exit code, `result` (`pass`, `fail` or `could_not_run` with a reason), size and wall-time bound of each clip, the page-check claim, Playwright version and browser revision, CPU time and peak memory for box runs, and the absolute evidence path (absolute paths stay in this file under `state.dir` and never leave it).

**The "could not run" mapping in the box.** `entry.sh` always ends with `exit 0`, and a command's exit code goes only to `/out/exit-codes.txt`. So a driver whose browser will not start still returns `status: 'ran'`. `record` therefore decides from evidence, never from the container status alone. It returns `could_not_run`, with the driver's reason, unless all of these hold:

- the container status is `ran`;
- `exit-codes.txt` was accepted by the check and every code in it is 0 (an untrusted claim, read through the check as `trap` reads its files);
- the driver's `result.json` was accepted and says `pass`;
- both clips were accepted.

A missing file is never a pass. `entry.sh` is not changed; if a change seems needed, log it as a 6b change.

**Forced runs.** These are extra and sit outside the 5-run streaks.

- *Will not start:* point `executablePath` at a path that does not exist (host) or a non-executable file (box). The expected result is a `could_not_run` line.
- *Sandbox really on:* one box run without the seccomp profile. The expected result is `could_not_run`, which shows Chromium did not silently fall back to `--no-sandbox`.
- *Hang:* give the launch a 1 s timeout (host), or set the box wall limit below a launch time. The box returns `status: 'timed out'` (`killedBy`); the spike records it as `result: 'could_not_run', reason: 'time_limit'`. The gate does not ask for this run; keep it only if it is cheap.

## 6. Evidence

The spike must settle this, and the result becomes a row in the decision log.

**Where.** Spike evidence goes in `<state.dir>/evidence/spike/<runId>/`, in the state folder and outside the repo (RFC 5.3). Box output lands first in `<box.workDir>/runs/<runId>/out`.

**Moving it.** `record` creates `<state.dir>/evidence` itself at mode 0700 and does not rely on its parent's mode. It copies only the accepted files in as new files at 0600. It never renames, because a rename keeps the 0777 folder (`chmodSync(outDir, 0o777)` in `runBox`) and the exporter's 0644 files. Then it removes `<box.workDir>/runs/<runId>` in a `finally`, whatever the outcome (pass, fail, could not run, files refused), the way `trap` and `control` do. The copy happens before the command returns, so the 1-hour sweep of old run folders cannot delete evidence first. Files that failed the check are never copied. The evidence decision row names the 0777 window and what closes it.

**Who can open it.** Only the owner's local user: folders 0700, files 0600, never in the repo, never in a cloud-synced folder, never uploaded by a script. Uploading to a PR stays with the owner (RFC 5.2). The checker asserts those modes on every spike folder and file after the copy.

**Never in evidence.** Browser profiles, cookies, storage state, Playwright traces and HAR files, environment dumps, tokens, anything from a real account, and any file the check refuses.

**The shared browser cache.** The shared Playwright cache on this Mac holds persistent MCP browser profiles with cookies, and a browser install can remove builds that other projects use. So:

- both the install and the runs use a spike-owned `PLAYWRIGHT_BROWSERS_PATH` under `<state.dir>`;
- the driver refuses any `userDataDir` or `executablePath` under the shared cache;
- the temporary profile is deleted at the end of the run and counts in the "nothing left behind" check, on host and box.

Spike evidence is deleted once the gate row is logged. Retention for the lane's evidence is not settled here (Suggestions).

## 7. Writing about it

Plan, trace and PR text name locations only as `<state.dir>/evidence/...` and `<box.workDir>/...`. Measured output is summarised, never pasted with a home path in it. Run `npm run names` before the spike PR. This is a public repo.

## 8. What the spike does not do, done when, stop rule

**Does not do:**

- run a real app, a worktree, seeding or a port from `apps` settings;
- touch or refuse a PR (the "owner wrote it" check is later step 3 work);
- call a model, upload anything, or write a PR section;
- build a walkthrough grammar or captions;
- change the box's limits or safety flags unless a measured failure forces it, and then it logs the change;
- run a `launchd` leg with the screen locked as a requirement (see open question 6).

**Done when** (one row per gate item):

| Gate item | Done when |
|---|---|
| A clip of two fixed local pages | `base.html` and `head.html` exist as in section 2, and every passing run has both clips accepted and the page-check claim right |
| 5 times running from a terminal and from `launchd`, locally and in a container | Legs A, B, C and D each have 5 passing runs in a row, in `runs.jsonl`, each with a matching detected launcher |
| Each under 30 s and 10 MB | Every clip in those 20 runs is under 30 s (the wall-time bound) and under 10,000,000 bytes, with the values logged |
| A browser that will not start ends as "could not run" | The forced "will not start" run ends as `could_not_run` with a reason on the host and in the box |
| Where evidence is kept and who can open it is settled | A decision-log row records the location, the modes, the 0777 window and what closes it; the checker asserts the modes |
| Logged before other step 3 work | A spike row in the decision log, with `docs/trace.md` rechecked |
| Nothing left behind | After the last run: no spike plist, the job not loaded, no run folder, no stray process, container or volume |

**Stop rule, and when it fires.** A leg is "not dependable" after 3 streak resets (start) or one working day spent on it (start), whichever comes first. The gate passes only when all four legs pass. A partial result is a failed gate. Then the owner either changes the gate wording in the plan (a logged decision) or applies the stop rule: stop step 3 and log it. If every leg hits its cap, the stop rule applies.

Host legs A and B prove only the owner's own runs. They never become a route for a PR the owner did not write (RFC 5.8; the 6b stop rule). A narrowing of the gate that drops both box legs also blocks proof runs on other people's PRs, and that is logged.

## 9. Open questions for the owner

1. **What "full flags" means.** Recommended: the definition in section 4, written into the log. The step 6b row is then updated by the owner, and only if they accept this.
2. **One clip or two per run?** Recommended: two (`base.webm`, `head.webm`), as the lane will produce.
3. **How Playwright gets into the image.** Recommended: `playwright-core` 1.66.0 with `npm ci --ignore-scripts`, a lockfile with integrity hashes under `src/box/image/`, digest and tag bumped together, and the four box checks rerun (section 4).
4. **Where the host copy of Playwright lives.** Recommended: a separate `spike/package.json` with its own lockfile (like `tools/monitor`), using `playwright-core`, so the root tree and CI's `npm ci` stay as they are. The browser install is a one-time step by the owner with network, into a spike-owned browsers folder.
5. **Launchd mechanism.** Recommended: section 5 (one bootstrap per leg, `kickstart` per run, wrapper with a wall limit, `bootout` and plist deleted in a trap).
6. **Screen locked, or logged out.** Recommended: leave them out of the gate. If the owner wants a locked-screen run per `launchd` leg, it is a logged addition to the gate. "Logged out" is unsupported and documented as such.
7. **Box resource limits.** Recommended: keep the defaults (1 CPU, 1 GB, 512 MB shm, 256 pids), measure, and raise one only after a measured failure, logged.
8. **If only the host legs pass.** Owner's choice: accept it as a narrowed gate (a logged decision, and no proof runs on other people's PRs until the box legs pass), or stop. Recommended: stop, because that is the plan's own rule.
9. **Tracking issue.** Step 3 is presumably #32 (plan: "Steps 3 to 12 | #32 to #41") **(unconfirmed)**. Recommended: confirm it and name it in the spike PR.
10. **Box state.** Live state of the Colima VM is **(unconfirmed)**: up or down, image present, free disk. The owner runs `npm run box -- status` from a terminal before leg C.

## 10. Rough size

| # | Piece | Size | Depends on |
|---|---|---|---|
| 0 | Look inside the current image with one box run, no rebuild: `ls /ms-playwright; env`, and whether Playwright's ffmpeg and the full Chromium build are there. The answer decides whether the image change needs more than the library | small | owner's OK, step 2 gate closed |
| 1 | The two pages and the loopback static server | small | none |
| 2 | Host setup: `spike/package.json`, `playwright-core` pinned, browser install once (owner, network) | small | owner's OK |
| 3 | Image change: library baked in, digest bump, rerun of the box checks | medium | 0, owner's OK, network at build in the VM |
| 4 | Driver: server, launch with the sandbox on, two clips and end screenshots, `result.json`, start failure mapped to could-not-run | small to medium | 1 |
| 5 | Checker: evidence check reuse, size and wall-time checks, modes, `runs.jsonl` | small | alongside 4 |
| 6 | `npm run box -- record`, mirroring `chromium`, with the mapping in section 5 and the copy in section 6 | small | 3, 4 |
| 7 | Spike LaunchAgent wrapper | small to medium | 4 |
| 8 | Runs: legs A, C, B, D (20 runs) plus the forced runs | about one sitting (start) | 5, 6, 7 |
| 9 | Decision-log rows (spike result, evidence location, full flags) and the trace recheck | small | 8 |

Pieces 1, 2 and 3 can start together once piece 0 answers. Pieces 4 and 5 run alongside each other. Leg A can start as soon as 1, 2, 4 and 5 are done, without waiting for the box.

## Suggestions (not part of the spike)

- Retention for the lane's evidence and its per-PR layout (`<state.dir>/evidence/<owner>/<repo>/pr-<n>/<headSha>/`): step 3's later work. A retention rule needs a deleter, and nothing builds one yet.
- A PNG or WebM check inside the box for the lane, so the host never decodes PR output.
- A general ffmpeg in the image, only if a clip nears the cap or the PR section needs MP4.
