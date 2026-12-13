import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeOutboxFile } from './outbox.ts';

const root = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'outbox-test-')));

test('a file is created new, mode 0600, and the working folder is put back', () => {
  const r = root();
  const outbox = join(r, 'out');
  const cwd = process.cwd();
  writeOutboxFile(outbox, 'a.md', 'hello');
  assert.equal(readFileSync(join(outbox, 'a.md'), 'utf8'), 'hello');
  assert.equal(statSync(join(outbox, 'a.md')).mode & 0o777, 0o600);
  assert.equal(process.cwd(), cwd);
});

test('a planted link, an existing file and a bad name are refused, and what the link points at is untouched', () => {
  const r = root();
  const outbox = join(r, 'out');
  mkdirSync(outbox);
  const victim = join(r, 'victim.txt');
  writeFileSync(victim, 'keep me');
  symlinkSync(victim, join(outbox, 'body.md'));
  symlinkSync(join(r, 'nowhere'), join(outbox, 'dangling.md'));
  writeFileSync(join(outbox, 'taken.md'), 'old');
  for (const name of ['body.md', 'dangling.md', 'taken.md']) assert.throws(() => writeOutboxFile(outbox, name, 'new'), /already exists/, name);
  assert.equal(readFileSync(victim, 'utf8'), 'keep me');
  assert.equal(readFileSync(join(outbox, 'taken.md'), 'utf8'), 'old');
  for (const name of ['', '.', '..', 'a/b.md', '../x', '-rf', 'x\0y']) assert.throws(() => writeOutboxFile(outbox, name, 'x'), /bare file name/, JSON.stringify(name));
  assert.throws(() => writeOutboxFile('out', 'a.md', 'x'), /not absolute/);
});

test('an outbox that is itself a link, or a file, is refused and nothing is written through it', () => {
  const r = root();
  const elsewhere = join(r, 'elsewhere');
  mkdirSync(elsewhere);
  const viaLink = join(r, 'out');
  symlinkSync(elsewhere, viaLink);
  assert.throws(() => writeOutboxFile(viaLink, 'a.md', 'x'), /link or not a folder/);
  assert.deepEqual(statSync(elsewhere).isDirectory(), true);
  assert.throws(() => statSync(join(elsewhere, 'a.md')));
  const asFile = join(r, 'file');
  writeFileSync(asFile, '');
  assert.throws(() => writeOutboxFile(asFile, 'a.md', 'x'));
});
