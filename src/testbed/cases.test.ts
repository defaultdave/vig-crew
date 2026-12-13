import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchName, CASES, caseById } from './cases.ts';

const ctx = { prefix: 'agent/', owner: 'me', n: 3 };

test('every case is named once, runs in a known repo role, and has an expectation', () => {
  assert.equal(new Set(CASES.map((c) => c.id)).size, CASES.length);
  for (const c of CASES) {
    assert.ok(['mine', 'theirs'].includes(c.role), c.id);
    assert.ok(c.expect({ repo: 'me/x', number: 1, title: 't', updatedAt: null, stalledHours: 24, agentLogin: 'app' }).length > 0, c.id);
    assert.equal(caseById(c.id), c);
  }
});

test('whatever a case plans stays on prefixed test-bed branches and in files under testbed/, and asks only the owner for review', () => {
  for (const c of CASES) {
    const plan = c.plan(ctx);
    for (const b of plan.branches) {
      assert.ok(b.name.startsWith('agent/testbed-'), `${c.id} ${b.name}`);
      assert.ok(b.name.endsWith('-3') || b.name.endsWith('-3-base'), b.name);
      for (const f of b.files) assert.match(f.path, /^testbed\/[\w.-]+$/, `${c.id} ${f.path}`);
    }
    if (plan.pr) {
      assert.ok(plan.branches.some((b) => b.name === plan.pr?.head), c.id);
      assert.ok(plan.pr.reviewers.every((r) => r === 'me'), c.id);
      assert.ok(plan.pr.title.startsWith('testbed: '));
    }
  }
});

test("which repo each case needs follows from the poll: only the owner's PRs stall, fail checks, conflict or collect comments", () => {
  const roles = Object.fromEntries(CASES.map((c) => [c.id, `${c.role}/${c.mode}`]));
  assert.deepEqual(roles, { 'review-requested': 'theirs/automatic', stalled: 'mine/automatic', comment: 'mine/automatic', 'changes-requested': 'mine/assisted', 'ci-failing': 'mine/automatic', conflict: 'mine/automatic' });
});

test('the cases that wait on a review ask for it, the conflict one adds the same path on both sides, and the CI one is a badly formatted but valid JSON file', () => {
  assert.deepEqual(caseById('stalled')?.plan(ctx).pr?.reviewers, ['me']);
  assert.deepEqual(caseById('comment')?.plan(ctx).pr?.reviewers, []);
  assert.ok(caseById('comment')?.plan(ctx).comment);
  const [base, head] = caseById('conflict')?.plan(ctx).branches ?? [];
  assert.equal(base?.files[0]?.path, head?.files[0]?.path);
  assert.notEqual(base?.files[0]?.text, head?.files[0]?.text);
  const json = caseById('ci-failing')?.plan(ctx).branches[0]?.files[0]?.text ?? '';
  assert.doesNotThrow(() => JSON.parse(json));
  assert.notEqual(json, `${JSON.stringify(JSON.parse(json), null, 2)}\n`);
  assert.deepEqual(caseById('changes-requested')?.plan(ctx).review?.event, 'request-changes');
  assert.equal(branchName('agent/', 'x', 2, '-base'), 'agent/testbed-x-2-base');
});
