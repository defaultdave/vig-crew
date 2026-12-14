import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkCrew, fencedBlocks, listOf, parseFrontMatter, publishes, relativeLinks, shellError, type Rule } from './check.ts';

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/crew/${name}`, import.meta.url));
const found = (name: string): [string, Rule][] => checkCrew(fixture(name)).findings.map((f) => [f.file, f.rule]);

test('each rule fires on its fixture and on nothing else', () => {
  const cases: [string, [string, Rule][]][] = [
    ['good', []],
    ['no-front-matter', [['agents/odd.md', 'front-matter']]],
    ['no-tools', [['agents/odd.md', 'tools']]],
    ['no-model', [['agents/odd.md', 'model']]],
    ['unknown-model', [['agents/odd.md', 'model']]],
    ['bad-access', [['agents/odd.md', 'access']]],
    ['read-only-writes', [['agents/odd.md', 'read-only-writes']]],
    ['agent-publishes', [['agents/odd.md', 'publishes']]],
    ['agent-flag-only', [['agents/odd.md', 'publishes']]],
    ['skill-publishes', [['skills/ship/SKILL.md', 'disable-model-invocation']]],
    ['broken-link', [['skills/linky/SKILL.md', 'link']]],
    ['bad-shell', [['skills/sh/SKILL.md', 'shell']]],
    ['bad-hook', [['hooks/guard.sh', 'shell']]],
    ['quoted', []],
    ['link-percent', [['skills/pct/SKILL.md', 'link']]],
    ['link-reference', [['skills/ref/SKILL.md', 'link']]],
    ['link-escapes', [['skills/up/SKILL.md', 'link']]],
    ['link-dotdot-name', []],
  ];
  for (const [name, want] of cases) assert.deepEqual(found(name), want, name);
});

test('the checker reads shell blocks and never runs them', () => {
  assert.equal(checkCrew(fixture('good')).pieces, 4);
  assert.equal(existsSync('never-run.marker'), false);
});

test('the real crew folder passes', () => {
  const { findings } = checkCrew(fileURLToPath(new URL('../../crew', import.meta.url)));
  assert.deepEqual(findings, []);
});

test('front matter reads inline, bracket and block values', () => {
  const fm = parseFrontMatter('---\nmodel: haiku\ntools: [Read, Grep]\nmore:\n  - a\n  - b\n---\nbody\n');
  assert.deepEqual([fm?.data.get('model'), fm?.data.get('tools'), fm?.data.get('more'), fm?.body], ['haiku', ['Read', 'Grep'], ['a', 'b'], 'body\n']);
  assert.equal(parseFrontMatter('no header'), null);
  assert.deepEqual(listOf('Read, Grep'), ['Read', 'Grep']);
});

test('links, fences and shell errors', () => {
  assert.deepEqual(relativeLinks('[^1]: a footnote, not a link\n[ref]: r.md\n[a](x.md#h) [b](https://e.com) [c](#top) [d](/abs) `[e](e.md)`\n```\n[f](f.md)\n```\n![i](img/p.png "t")'), ['x.md', 'img/p.png', 'r.md']);
  assert.deepEqual(fencedBlocks('```sh\nls\n```\ntext\n~~~bash\npwd\n~~~').map((b) => [b.lang, b.code]), [['sh', 'ls'], ['bash', 'pwd']]);
  assert.equal(shellError('echo ok'), null);
  assert.match(shellError('if true; then') ?? '', /./);
});

test('quoted front matter values read as their bare value', () => {
  const fm = parseFrontMatter('---\nmodel: "sonnet"\naccess: \'read\'\nflag: "true"\ntools: ["Read", \'Grep\']\nmore:\n  - "a"\n---\n');
  assert.deepEqual([fm?.data.get('model'), fm?.data.get('access'), fm?.data.get('flag'), fm?.data.get('tools'), fm?.data.get('more')], ['sonnet', 'read', 'true', ['Read', 'Grep'], ['a']]);
});

test('what counts as publishing', () => {
  const cases: [string, boolean][] = [
    ['run git push origin x', true],
    ['gh pr create --fill', true],
    ['agent-git pr main title --head agent/x', true],
    ['agent-git push agent/x --bundle a.bundle', true],
    ['<installed>/agent-git issue-comment 3 --body-file b', true],
    ['gh api -X POST repos/o/r/issues/1/comments', true],
    ['gh api --method=PATCH repos/o/r/pulls/1', true],
    ['gh api repos/o/r/issues/1/comments -f body=hi', true],
    ['gh api repos/o/r/issues/1/comments -F body=@msg.txt', true],
    ['gh api repos/o/r/issues/1/comments --input body.json', true],
    ['gh api repos/o/r/issues/1/comments --raw-field body=hi', true],
    ['gh api repos/o/r/search -f q=x -X GET', true],
    ['gh api repos/o/r/search --method=GET --field q=x', true],
    ['gh api repos/o/r/pulls/1', true],
    ['gh api repos/o/r/pulls -X GET', true],
    ['gh api repos/o/r/issues/1/comments \\\n  -f body=hi', true],
    ['gh api repos/o/r/issues/1/comments \\\n  --method POST', true],
    ['gh api repos/o/r/pulls -f q=x --method GET', true],
    ['read the agent-git README', false],
  ];
  for (const [text, want] of cases) assert.equal(publishes(text) !== null, want, text);
});

test('a link with a stray percent is a finding, not a crash', () => {
  assert.deepEqual(checkCrew(fixture('link-percent')).findings.map((f) => f.message), ['link target 50%.md does not exist']);
});
