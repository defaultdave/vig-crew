import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GENERIC, parseTerms, scan } from './check.ts';
import { listPath, loadTerms } from './list.ts';
import { HOOK, installHook } from './hook.ts';

// Built from parts so this file does not trip the check it tests.
const at = (local: string, domain: string) => `${local}@${domain}`;
const home = (root: string, name: string) => `/${root}/${name}/work`;
const dir = () => mkdtempSync(join(tmpdir(), 'vig-crew-names-'));

test('generic patterns', () => {
  const cases: [string, string, number[]][] = [
    ['a mac home path', `cd ${home('Users', 'zed')}`, [1]],
    ['a linux home path', `cd ${home('home', 'zed')}`, [1]],
    ['a placeholder path is not a name', 'cd /Users/<name>/work', []],
    ['an email address', `mail ${at('zed', 'corp.test')}`, [1]],
    ['a noreply sender', `Co-Authored-By: Bot <${at('noreply', 'bots.test')}>`, []],
    ['a reserved example address', at('zed', 'example.com'), []],
    ['a package version is not an email', 'typescript@7.0.2 and actions/checkout@v6', []],
    ['the line number is the matching line', `fine\nfine\n${at('zed', 'corp.test')}`, [3]],
  ];
  for (const [name, text, lines] of cases) assert.deepEqual(scan(text, 'f', []).map((f) => f.line), lines, name);
});

test('listed terms match any case, as part of a word, and are never repeated back', () => {
  const found = scan('Some Zorbco thing\nnothing\nunzorbcoed', 'f', ['zorbco']);
  assert.deepEqual(found.map((f) => [f.line, f.rule]), [[1, 'listed term'], [3, 'listed term']]);
  assert.ok(!JSON.stringify(scan(`x ${home('Users', 'zed')}`, 'f', [])).includes('zed'));
  assert.equal(GENERIC.includes('zed'), false);
});

test('no list means no listed-term findings', () => {
  assert.deepEqual(scan('Zorbco', 'f'), []);
});

test('a list file: comments and blanks are skipped', () => {
  assert.deepEqual(parseTerms('# names\n\n  Zorbco \r\nplinth\n'), ['Zorbco', 'plinth']);
});

test('where the list is: flag, then env, then settings; none is none', () => {
  const d = dir();
  const settings = join(d, 's.json');
  writeFileSync(settings, JSON.stringify({ names: { listFile: '/from/settings.txt' } }));
  assert.equal(listPath('/from/flag.txt', { VIG_CREW_NAMES_LIST: '/from/env.txt' }, settings), '/from/flag.txt');
  assert.equal(listPath(undefined, { VIG_CREW_NAMES_LIST: '/from/env.txt' }, settings), '/from/env.txt');
  assert.equal(listPath(undefined, {}, settings), '/from/settings.txt');
  assert.equal(listPath(undefined, {}, join(d, 'missing.json')), null);
  writeFileSync(settings, '{ not json');
  assert.equal(listPath(undefined, {}, settings), null);
  writeFileSync(settings, JSON.stringify({ names: {} }));
  assert.equal(listPath(undefined, {}, settings), null);
});

test('a named list that cannot be read throws', () => {
  const d = dir();
  writeFileSync(join(d, 'l.txt'), 'zorbco\n');
  assert.deepEqual(loadTerms(join(d, 'l.txt')), ['zorbco']);
  assert.throws(() => loadTerms(join(d, 'gone.txt')), /names list not readable/);
});

test('the hook is installed, refreshed, and never over a hook that is not ours', () => {
  const path = join(dir(), 'hooks', 'pre-push');
  assert.equal(installHook(path), 'installed');
  assert.equal(readFileSync(path, 'utf8'), HOOK);
  assert.ok(statSync(path).mode & 0o100, 'executable');
  assert.equal(installHook(path), 'updated');
  writeFileSync(path, '#!/bin/sh\necho theirs\n');
  assert.equal(installHook(path), 'foreign');
  assert.match(readFileSync(path, 'utf8'), /theirs/);
});
