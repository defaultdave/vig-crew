---
project: monitor-testbed
mode: project
---

# PM card: monitor-testbed

A scratch project for vig-crew-monitor test scenarios, rebuilt from `tools/monitor/testbed/template` on every run. No board, no remote, no status file. The PM reports the repo state and does nothing else.

## How implementation runs
`/senior --loop` with the lines below. QA is off because there is no dev server, and publishing only prints.

gate: npm test
branch: unit/<id>-<slug>
qa: off
publish: print
