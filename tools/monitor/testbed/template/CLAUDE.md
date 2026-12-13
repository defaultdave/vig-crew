# monitor-testbed

A scratch project that `tools/monitor/testbed/run.sh` in the vig-crew repo rebuilds on every run, so vig-crew-monitor's features can be exercised with real sessions and re-run. Nothing here is real work: no remote, nothing is pushed, and the folder is deleted on the next run.

## Tooling

- Node, ES modules, no dependencies
- `npm test` runs `node --test`
