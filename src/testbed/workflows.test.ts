import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fires, globToRegExp, parseTriggers, wouldFire, type Activity } from './workflows.ts';

const events = (yaml: string): string[] => parseTriggers(yaml).map((t) => t.event);

test('triggers are read from the inline, list and block forms of on:', () => {
  assert.deepEqual(events('name: x\non: push\njobs:\n  a: {}'), ['push']);
  assert.deepEqual(events('on: [push, pull_request]\n'), ['push', 'pull_request']);
  assert.deepEqual(events('on:\n  - push\n  - pull_request\njobs: {}'), ['push', 'pull_request']);
  assert.deepEqual(events('on:\n  pull_request:\n  push:\n    branches: [main]\n  schedule:\n    - cron: "1 2 * * 1"\njobs: {}'), ['pull_request', 'push', 'schedule']);
  assert.deepEqual(events('"on":\n  workflow_dispatch:\n    inputs:\n      area:\n        default: ""\njobs: {}'), ['workflow_dispatch']);
  assert.deepEqual(events('name: no triggers here'), []);
});

test('filters are read from inline lists, block lists and scalars; comments are ignored', () => {
  const [push, pr] = parseTriggers("on:\n  push:\n    branches:\n      - main   # the default\n      - 'release/**'\n  pull_request:\n    types: [opened]\n    paths: ['src/**', '!src/docs/**']\n    branches-ignore: wip\njobs: {}");
  assert.deepEqual([push?.branches, push?.paths], [['main', 'release/**'], null]);
  assert.deepEqual([pr?.types, pr?.paths, pr?.branchesIgnore], [['opened'], ['src/**', '!src/docs/**'], ['wip']]);
});

test('patterns: * stays in one part, ** crosses parts, ! takes a match back', () => {
  const cases: [string, string, boolean][] = [
    ['*', 'agent/x', false],
    ['**', 'agent/x', true],
    ['agent/**', 'agent/testbed-x-1', true],
    ['main', 'main', true],
    ['main', 'mainline', false],
    ['testbed/*.md', 'testbed/a.md', true],
    ['a.b', 'axb', false],
  ];
  for (const [pattern, value, want] of cases) assert.equal(globToRegExp(pattern).test(value), want, `${pattern} ${value}`);
});

const pr = (over: Partial<Extract<Activity, { kind: 'pr' }>> = {}): Activity => ({ kind: 'pr', base: 'main', files: ['testbed/a.md'], ...over });
const push = (branch = 'agent/testbed-x-1'): Activity => ({ kind: 'push', branch, files: ['testbed/a.md'] });
const run = (yaml: string, a: Activity): boolean => parseTriggers(yaml).some((t) => fires(t, a));

test('a PR, push, review or comment starts a workflow only when its filters let it through', () => {
  const cases: [string, Activity, boolean][] = [
    ['on:\n  pull_request:', pr(), true],
    ['on:\n  pull_request:\n    branches: [main]', pr({ base: 'agent/testbed-x-1-base' }), false],
    ['on:\n  pull_request:\n    branches: [main]', pr(), true],
    ['on:\n  pull_request:\n    types: [closed]', pr(), false],
    ['on:\n  pull_request:\n    paths: ["src/**"]', pr(), false],
    ['on:\n  pull_request:\n    paths-ignore: ["testbed/**"]', pr(), false],
    ['on:\n  pull_request:\n    paths-ignore: ["docs/**"]', pr(), true],
    ['on:\n  pull_request_target:\n    types: [opened, edited]', pr(), true],
    ['on:\n  push:\n    branches: [main]', push(), false],
    ['on:\n  push:', push(), true],
    ['on:\n  push:\n    branches-ignore: ["agent/**"]', push(), false],
    ['on:\n  push:\n    tags: ["v*"]', push(), false],
    ['on:\n  schedule:\n    - cron: "0 0 * * *"\n  workflow_dispatch:', push(), false],
    ['on:\n  pull_request_review:\n    types: [submitted]', { kind: 'review', base: 'main', files: [] }, true],
    ['on:\n  pull_request_review:\n    types: [dismissed]', { kind: 'review', base: 'main', files: [] }, false],
    ['on:\n  issue_comment:', { kind: 'comment' }, true],
    ['on:\n  issues:', { kind: 'comment' }, false],
  ];
  for (const [yaml, activity, want] of cases) assert.equal(run(yaml, activity), want, `${yaml.replace(/\n/g, ' ')} / ${activity.kind}`);
});

test('wouldFire lists each workflow once with the events that start it, and flags a workflow_run as possible', () => {
  const files = [
    { name: 'ci.yml', text: 'on:\n  pull_request:\n  push:\n    branches: [main]\n' },
    { name: 'both.yml', text: 'on: [push, pull_request]\n' },
    { name: 'nightly.yml', text: 'on:\n  schedule:\n    - cron: "0 0 * * *"\n' },
    { name: 'after.yml', text: 'on:\n  workflow_run:\n    workflows: [CI]\n' },
  ];
  assert.deepEqual(wouldFire(files, [push(), pr()]), [
    { name: 'ci.yml', events: ['pull_request'] },
    { name: 'both.yml', events: ['push', 'pull_request'] },
    { name: 'after.yml', events: ['workflow_run (may follow another workflow)'] },
  ]);
});
