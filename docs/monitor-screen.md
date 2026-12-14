# The monitor's one screen

Approved by the owner on 2026-12-13 (issue #21). Build option 0 first (#74), then option A (#75, built).

The screen answers two questions at a glance: what waits on the owner, and what is moving. It is open all day, so it is quiet by default and what waits stands out. Moving is grouped by project.

## Options

| Option | Shows | Size (new lines, excluding tests and deletions) | Decision |
|---|---|---|---|
| 0 Minimal | Desk panel above today's page | 300 to 450 | Build first (#74) |
| A Desk | Health, Needs you, Moving, Done | 800 to 1,100 | Build second, on the same `desk.json` model (#75) |
| B Timeline | One time axis for runs, PRs and polls | 1,000 to 1,400 | Not now; its timeline stays in the drawer |
| C Board | One card per ticket or PR, in columns | 900 to 1,200, plus an emitter change | Not now; revisit once #22 and #42 settle the stages and the ticket source |

Neither chosen step needs a join between monitor runs and PRs. That join does not work yet: `ctx.repo` is a folder name while PRs key on `owner/repo`, and `ctx` is set once per run, so hub units carry no repo or branch.

## Option 0

`npm run notify` writes `desk.json` next to `desk.md` in the state folder on each run, both drawn from one model (`buildDesk` in `src/notify/desk.ts`). The monitor server watches `<state folder>/desk.json` and pushes it over its WebSocket on connect and on change. The monitor never imports `src/` and never loads settings. A missing or malformed file shows as "desk not available". The panel shows the drawn-at time, To do items (kind and link), the Done count, and Decisions.

## Option A

Built on the same model (#75):

- Health: last good poll, could-not-run, missed windows, gone-quiet runs, connection. `STOP` comes at step 4 and pause at step 9.
- Needs you: permission prompts and failed turns first, then PR to-dos by age, then turn-ended waits older than 10 minutes. A plain turn end shows as "at prompt" under Moving.
- Moving: one row per run, grouped by project, with hub units inside the row. "Stuck" and "repeated rejections" are badges. Movement shows as time in state plus a highlight of what changed since the owner last looked.
- Done: merges, approvals, CI recoveries and units with a verdict. Runs that went quiet are not counted.
- Footer: tokens today, labelled "captured sessions only", and the cache-hit drop.
- Drawer: graph, timeline, events, replay and the handoff dot.

```
[last poll 09:40 ok | 0 could-not-run | 1 gone quiet | live]
NEEDS YOU  PR #12 red CI 2h | vig-crew /senior permission prompt 14m
MOVING     vig-crew  /pm  3 units  reviewer running 12m  [stuck]
           app-x  /senior  at prompt 40m
DONE       PR #9 merged | PR #11 approved
tokens today 410k (captured sessions only)
```

### Built (2026-12-13)

The screen is `tools/monitor/ui/screen.mjs` (every decision, with table tests) drawn by `ui/app.mjs`; the earlier views sit in a drawer opened by the *Details* button. Choices the design left open:

- `desk.json` items gained `waitingSince` (to-do items only): the first unanswered comment, the changes-requested review or the stall, else the PR's last update. It orders "PR to-dos by age"; `desk.md` is unchanged.
- Runs come from run summaries, so the alert rules are applied to a summary: stuck means an agent working or waiting while the whole run has had no event for `stuckMinutes`; repeated rejections are counted per unit when a run has units. A permission prompt, a failed turn or a turn-end wait is read from the run summary's `asks`, built from each waiting agent's own state and time (not the run's latest event, which a sibling's event replaces); a failed turn stops asking once that agent says anything again, and a permission prompt or failed turn stays under Needs you after the run goes quiet (a turn end does not: a session closed at its prompt looks the same, so it counts as gone quiet).
- The page behind the drawer is `inert` while it is open (the drawer is a modal dialog); the health strip's changes are announced through a live region.
- A run that needs the owner is listed once, under Needs you, not again under Moving.
- "Time in state" is the time since the run's last meaningful event. "Since last look" is kept as each run's signature in `localStorage`, saved when the tab is left or closed or on *Mark all seen*.
- Tokens today sum runs that started since local midnight; the cache-hit drop names the worst run under the floor (runs under 20k tokens are not judged, as in the alert strip).

## Limits that apply

- Scripted lanes from steps 3 to 9 appear only once the `ask` wrapper writes monitor events.
- After #30, only `/pm` and `/senior` are captured.
- PR titles, branches, authors and repos are text from GitHub: the screen sets them as text, never HTML, and links only `https://github.com/` addresses. `escapeMd` covers Markdown only.
- The server binds to 127.0.0.1 only. Private-repo data is readable by anything that can reach the port.
- The new home of the events folder (inventory M8) must be settled before option A.
- Both views show the same drawn-at time. A shared model reduces drift between `desk.md` and `desk.json` but does not remove it.
- Still open for #75: whether a wait longer than N minutes goes through notify, and capacity (slots, tokens or both).
