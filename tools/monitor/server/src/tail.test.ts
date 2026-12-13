import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTailer, isRunLog, splitLines } from './tail.ts';

test('splitLines keeps an unfinished last line', () => {
  const cases: [string, string[], string][] = [
    ['a\nb\n', ['a', 'b'], ''],
    ['a\nb', ['a'], 'b'],
    ['\n\na\n', ['a'], ''],
    ['', [], ''],
  ];
  for (const [text, lines, rest] of cases) assert.deepEqual(splitLines(text), { lines, rest }, JSON.stringify(text));
});

test('isRunLog skips local state', () => {
  assert.deepEqual(['r.jsonl', '_roots.json', '_x.jsonl', 'r.log'].filter(isRunLog), ['r.jsonl']);
});

test('tailer reads appends, waits for whole lines, and re-reads a truncated file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-tail-'));
  const file = path.join(dir, 'r.jsonl');
  fs.writeFileSync(file, 'one\n');
  fs.writeFileSync(path.join(dir, 'old.jsonl'), 'old\n');
  fs.utimesSync(path.join(dir, 'old.jsonl'), new Date(0), new Date(0));

  const got: string[] = [];
  const resets: string[] = [];
  const t = createTailer(dir, 1, { onLines: (f, l) => got.push(...l.map((x) => `${f}:${x}`)), onReset: (f) => resets.push(f) }, { poll: false });
  try {
    assert.deepEqual(got, ['r.jsonl:one'], 'only the newest maxRuns at start');
    fs.appendFileSync(file, 'tw');
    t.scan();
    assert.deepEqual(got, ['r.jsonl:one'], 'partial line held');
    fs.appendFileSync(file, 'o\n');
    t.scan();
    assert.deepEqual(got.at(-1), 'r.jsonl:two');
    fs.writeFileSync(file, 'new\n');
    t.scan();
    assert.deepEqual(resets, ['r.jsonl']);
    assert.equal(got.at(-1), 'r.jsonl:new');
    fs.appendFileSync(path.join(dir, 'old.jsonl'), 'more\n');
    t.scan();
    assert.deepEqual(got.slice(-2), ['old.jsonl:old', 'old.jsonl:more'], 'a parked file that changes is read in full');
  } finally {
    t.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
