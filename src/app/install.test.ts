import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { install, SOURCES } from './install.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

test('install copies the sources outside the checkout and writes a launcher that clears the environment', () => {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'install-test-'))), 'agent-git');
  const launcher = install(repoRoot, dir, '/opt/node/bin/node', '/h/x');
  assert.equal(launcher, join(dir, 'agent-git'));
  for (const f of SOURCES) assert.equal(readFileSync(join(dir, f), 'utf8'), readFileSync(join(repoRoot, f), 'utf8'), f);
  assert.equal(statSync(launcher).mode & 0o777, 0o755);
  assert.equal(readFileSync(launcher, 'utf8'), `#!/bin/sh\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME='/h/x' '/opt/node/bin/node' '${join(dir, 'src/app/cli.ts')}' "$@"\n`);
  assert.equal(statSync(join(dir, 'src/app/agent-git.ts')).mode & 0o222, 0, 'installed sources are read-only');
  install(repoRoot, dir, '/opt/node/bin/node', '/h/x');
  assert.ok(existsSync(launcher), 'installing again replaces it');
});

test('install refuses a folder inside the checkout, around it, or relative', () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'install-test-')));
  mkdirSync(join(outside, 'repo'));
  for (const dir of [join(repoRoot, 'installed'), join(repoRoot, 'src'), 'relative/dir', join(repoRoot, '..')]) {
    assert.throws(() => install(repoRoot, dir, '/n', '/h'), /absolute path outside this checkout/, dir);
  }
});
