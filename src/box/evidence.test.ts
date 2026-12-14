import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_FILES, MAX_FILE_BYTES, checkEvidence, readEvidence } from './evidence.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

/** Makes a folder from name -> content, runs the check, and cleans up. */
function check(files: Record<string, Buffer | string>, extra?: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'box-evidence-'));
  try {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
    extra?.(dir);
    return checkEvidence(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('good files pass: a PNG by its first bytes, JSON and text by being text', () => {
  assert.deepEqual(check({ 'a.png': PNG, 'b.json': '{"x":1}', 'c.txt': 'hello', 'd.webm': Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]), 'e.mp4': Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]) }).rejected, []);
});

test('each kind of bad file is rejected with its reason', () => {
  const r = check(
    { 'fake.png': 'not a png', '.hidden.txt': 'x', 'run.sh': '#!/bin/sh', 'bin.txt': Buffer.from([65, 0, 66]), 'bad name.png': PNG, 'big.log': Buffer.alloc(MAX_FILE_BYTES + 1, 65) },
    (dir) => {
      symlinkSync('/etc/hosts', join(dir, 'link.txt'));
      mkdirSync(join(dir, 'sub.txt'));
    },
  );
  const why = Object.fromEntries(r.rejected.map((x) => [x.name, x.reason]));
  assert.match(why['fake.png'] ?? '', /first bytes/);
  assert.match(why['.hidden.txt'] ?? '', /name/);
  assert.match(why['run.sh'] ?? '', /extension/);
  assert.match(why['bin.txt'] ?? '', /first bytes/);
  assert.match(why['bad name.png'] ?? '', /name/);
  assert.match(why['big.log'] ?? '', /over/);
  assert.match(why['link.txt'] ?? '', /symlink/);
  assert.match(why['sub.txt'] ?? '', /not a plain file/);
  assert.deepEqual(r.accepted, []);
});

test('files past the count cap are rejected', () => {
  const files = Object.fromEntries(Array.from({ length: MAX_FILES + 2 }, (_, i) => [`f${String(i).padStart(3, '0')}.txt`, 'x']));
  const r = check(files);
  assert.equal(r.accepted.length, MAX_FILES);
  assert.equal(r.rejected.length, 2);
});

test('readEvidence reads only an accepted plain file, and never follows a link swapped in after the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'box-evidence-'));
  const secret = join(dir, 'secret-outside');
  try {
    writeFileSync(secret, 'host secret');
    writeFileSync(join(dir, 'probe.json'), '{"ok":true}');
    writeFileSync(join(dir, 'late.txt'), 'fine');
    writeFileSync(join(dir, 'unlisted.txt'), 'x');
    const evidence = checkEvidence(dir);
    assert.equal(readEvidence(dir, evidence, 'probe.json'), '{"ok":true}');
    assert.equal(readEvidence(dir, evidence, 'unlisted.txt'), 'x');
    // Not accepted by the check (never in the folder, or rejected): null.
    assert.equal(readEvidence(dir, { accepted: [], rejected: [] }, 'probe.json'), null);
    assert.equal(readEvidence(dir, evidence, 'missing.json'), null);
    // Swapped for a symlink after the check: the open refuses it.
    rmSync(join(dir, 'late.txt'));
    symlinkSync(secret, join(dir, 'late.txt'));
    assert.equal(readEvidence(dir, evidence, 'late.txt'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
