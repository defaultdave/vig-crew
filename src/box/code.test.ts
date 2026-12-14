import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archiveBlockers, type Rev } from './code.ts';

const plain: Rev = { gitattributes: {}, hasSubmodule: false };
const root = (text: string): Rev => ({ ...plain, gitattributes: { '.gitattributes': text } });

test('a plain pair can be archived; each thing a tarball cannot carry blocks the run', () => {
  const cases: [Rev, Rev, string[]][] = [
    [plain, plain, []],
    [plain, { ...plain, hasSubmodule: true }, ['a submodule']],
    [{ ...plain, hasSubmodule: true }, plain, ['a submodule']],
    [plain, root('*.bin filter=lfs diff=lfs merge=lfs'), ['LFS content']],
    [plain, root('secret.txt export-ignore'), ['changed export-ignore lines']],
    [root('a export-ignore'), plain, ['changed export-ignore lines']],
    [root('# note\na export-ignore\n'), root('a export-ignore\n*.js text'), []],
    [plain, { hasSubmodule: true, gitattributes: { '.gitattributes': 'x filter=lfs\ny export-ignore' } }, ['a submodule', 'LFS content', 'changed export-ignore lines']],
  ];
  for (const [base, head, want] of cases) assert.deepEqual(archiveBlockers(base, head), want);
});

test('a .gitattributes in a subfolder counts as much as the root one', () => {
  const nested = (text: string): Rev => ({ ...plain, gitattributes: { 'src/.gitattributes': text } });
  const cases: [Rev, Rev, string[]][] = [
    [plain, nested('*.bin filter=lfs'), ['LFS content']],
    [plain, nested('real.test.js export-ignore'), ['changed export-ignore lines']],
    [plain, nested('version.txt export-subst'), ['export-subst lines']],
    [root('version.txt export-subst'), plain, ['export-subst lines']],
    // The same line in another folder is a different rule: the paths it applies to changed.
    [nested('a export-ignore'), { ...plain, gitattributes: { 'lib/.gitattributes': 'a export-ignore' } }, ['changed export-ignore lines']],
    [nested('a export-ignore'), nested('a export-ignore'), []],
  ];
  for (const [base, head, want] of cases) assert.deepEqual(archiveBlockers(base, head), want);
});

test('a macro that expands to export-ignore hides it: a line that only names the macro still changes what is archived', () => {
  const hide = root('[attr]hide export-ignore');
  const nested = (text: string): Rev => ({ ...plain, gitattributes: { ...hide.gitattributes, 'src/.gitattributes': text } });
  const cases: [Rev, Rev, string[]][] = [
    [hide, nested('foo.js hide'), ['changed export-ignore lines']],
    [hide, nested('dir/** -hide'), ['changed export-ignore lines']],
    [root('[attr]hide export-ignore\n[attr]gone hide'), { ...plain, gitattributes: { '.gitattributes': '[attr]hide export-ignore\n[attr]gone hide', 'a/.gitattributes': 'x gone' } }, ['changed export-ignore lines']],
    // The PR defines the macro and uses it in one change.
    [plain, root('[attr]hide export-ignore\nfoo.js hide'), ['changed export-ignore lines']],
    [hide, hide, []],
    [hide, nested('foo.js text'), []],
  ];
  for (const [base, head, want] of cases) assert.deepEqual(archiveBlockers(base, head), want);
});

test('a macro that expands to export-subst or LFS is blocked as those are', () => {
  const nested = (macro: string, use: string): Rev => ({ ...plain, gitattributes: { '.gitattributes': macro, 'src/.gitattributes': use } });
  assert.deepEqual(archiveBlockers(plain, nested('[attr]stamp export-subst', 'v.txt stamp')), ['export-subst lines']);
  assert.deepEqual(archiveBlockers(plain, nested('[attr]big filter=lfs', 'a.bin big')), ['LFS content']);
});
