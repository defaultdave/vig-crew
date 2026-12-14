import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScreen, footerStats, healthAnnouncement, healthItems, isStuck, parseSeen, rejectsOf, runNeed, runSig, WAIT_MINUTES } from './screen.mjs';

const NOW = Date.parse('2026-01-05T10:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const TH = { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 };
const LIM = { idleMs: 30 * 60_000, endMs: 240 * 60_000 };
const CONN = { live: true, text: 'live' };
const gates = (pass = 0, reject = 0) => ({ pass, reject, unknown: 0 });

const run = (over = {}) => ({
  run_id: 'senior-aaaa-1', command: 'senior', status: 'running', title: 'a title', ctx: { repo: 'app-x', pr: null }, started: ago(60), ended: null, last_ts: ago(1), events: 5,
  gates: gates(), errors: 0, tokens_total: 0, cache_hit: null, quiet: false, agents: { senior: 'working' }, units: [], asks: [], last_event: { ts: ago(1), type: 'agent_start', agent: 'senior', text: 'senior started' }, ...over,
});
const ask = (agent, kind, min, text = '') => ({ agent, kind, since: ago(min), text });
const waiting = (text, min, over = {}) => run({ agents: { orchestrator: 'blocked' }, asks: [ask('orchestrator', 'blocked', min, text)], last_ts: ago(min), last_event: { ts: ago(min), type: 'waiting', agent: 'orchestrator', text }, ...over });
const failed = (min, over = {}) => run({ agents: { senior: 'error' }, asks: [ask('senior', 'error', min)], ...over });
const unit = (over = {}) => ({ id: 'u1', cmd: 'senior', ticket: '#7', label: null, status: 'running', quiet: false, started: ago(30), last_ts: ago(1), gates: gates(), errors: 0, tokens_total: 0, agents: { senior: 'working' }, ...over });
const item = (over = {}) => ({ kind: 'ci_failed', label: 'Checks failed', repo: 'example-org/app', number: 3, title: 'Fix it', url: 'https://github.com/example-org/app/pull/3', at: null, waitingSince: null, since: null, by: [], botsOnly: false, ...over });
const desk = (over = {}) => ({ available: true, desk: { drawnAt: ago(0), doneSince: ago(600), done: [], todo: [], decisions: [], didNotRun: [], schedule: [], lastGoodPoll: ago(5), lastPoll: { at: ago(5), ok: true, reason: null }, ...over } });
const screen = (runs, over = {}) => buildScreen({ desk: desk(), runs, now: NOW, lim: LIM, th: TH, conn: CONN, seen: null, ...over });

test('what a run asks of the owner: prompts and failures at once, a turn end only after the wait', () => {
  const cases = [
    ['a permission prompt', waiting('permission prompt: Bash(ls)', 0), 'permission'],
    ['a notification permission prompt', waiting('permission_prompt: needs OK', 0), 'permission'],
    ['a failed turn', failed(0), 'failed'],
    ['a turn that just ended is at its prompt, not waiting on you', waiting('turn ended, waiting on you', WAIT_MINUTES - 1), null],
    ['a turn that ended at the limit', waiting('turn ended, waiting on you', WAIT_MINUTES), 'turn_wait'],
    ['a prompt that was answered (no ask left)', run({ last_event: { ts: ago(1), type: 'waiting', agent: 'orchestrator', text: 'permission prompt: Bash' } }), null],
    ['a plain working run', run(), null],
  ];
  for (const [name, r, want] of cases) assert.equal(runNeed(r, NOW)?.kind ?? null, want, name);
  assert.equal(runNeed(waiting('permission prompt: x', 0, { ended: ago(0) }), NOW), null, 'an ended run asks nothing');
});

test('a prompt stays a need when a sibling agent has since sent the latest event', () => {
  // Agent A is blocked on a prompt; a sibling's agent_end replaced last_event, so it is no longer a waiting event.
  const r = run({ agents: { a: 'blocked', b: 'done' }, asks: [ask('a', 'blocked', 3, 'permission prompt: Bash(ls)')], last_event: { ts: ago(1), type: 'agent_end', agent: 'b', text: 'b finished' } });
  const need = runNeed(r, NOW);
  assert.equal(need?.kind, 'permission');
  assert.equal(need?.since, ago(3), 'the wait runs from the blocked agent, not the last event');
  assert.deepEqual(screen([r]).needs.map((n) => [n.id, n.sinceMs]), [['run:senior-aaaa-1', NOW - 3 * 60_000]]);
  assert.deepEqual(screen([r]).moving, [], 'listed once, under Needs you');
});

test('with several asks a prompt or failure beats a turn end, and the oldest comes first', () => {
  const r = run({ asks: [ask('a', 'blocked', 40, 'turn ended, waiting on you'), ask('b', 'blocked', 5, 'permission prompt: x'), ask('c', 'blocked', 9, 'permission prompt: y')] });
  const need = runNeed(r, NOW);
  assert.deepEqual([need?.kind, need?.since], ['permission', ago(9)]);
});

test('a run that went quiet still asks for a prompt or a failure, but a turn end counts as gone quiet', () => {
  const old = 400;
  const prompt = waiting('permission prompt: Bash', old, { quiet: true });
  const failure = failed(old, { quiet: true });
  const turnEnd = waiting('turn ended, waiting on you', old, { quiet: true });
  assert.equal(runNeed(prompt, NOW)?.kind, 'permission');
  assert.equal(runNeed(failure, NOW)?.kind, 'failed');
  assert.equal(runNeed(turnEnd, NOW), null, 'a session closed at its prompt cannot be answered');
  const s = screen([turnEnd]);
  assert.equal(s.needs.length, 0);
  assert.equal(s.health[3].text, '1 gone quiet');
});

test('a failed turn that the owner has answered no longer asks (no ask left), and the run moves again', () => {
  const answered = run({ agents: { senior: 'error' }, asks: [], last_event: { ts: ago(2), type: 'error', agent: 'senior', text: 'StopFailure' } });
  assert.equal(runNeed(answered, NOW), null);
  const s = screen([answered]);
  assert.equal(s.needs.length, 0);
  assert.equal(s.movingCount, 1, 'it is listed under Moving');
});

test('a wait the owner never answered stays under Needs you after the run went silent past endAfterMinutes', () => {
  const longAgo = 241;
  const quietWait = waiting('permission prompt: Bash(ls)', longAgo, { quiet: true });
  const quietTurn = waiting('turn ended, waiting on you', longAgo + 5, { run_id: 'pm-quiet', quiet: true });
  const quietRun = run({ run_id: 'silent', last_ts: ago(longAgo) });
  const s = screen([quietWait, quietTurn, quietRun]);
  assert.deepEqual(s.needs.map((n) => n.id), ['run:senior-aaaa-1']);
  assert.deepEqual(s.moving, [], 'a quiet run is never under Moving');
  assert.equal(s.health[3].text, '2 gone quiet', 'a turn end that went quiet is a session left behind, counted as gone quiet like a silent run');
});

test('Needs you: run prompts and failures first, then PR to-dos oldest first, then turn waits oldest first', () => {
  const runs = [
    waiting('turn ended, waiting on you', 30, { run_id: 'pm-1' }),
    waiting('turn ended, waiting on you', 90, { run_id: 'pm-2' }),
    waiting('permission prompt: Bash(ls)', 3, { run_id: 'senior-1' }),
    failed(20, { run_id: 'senior-2', last_ts: ago(20), last_event: null }),
  ];
  const d = desk({ todo: [item({ number: 1, waitingSince: ago(50) }), item({ number: 2, waitingSince: ago(500) }), item({ number: 3, waitingSince: null }), item({ kind: 'stalled', number: 4, waitingSince: null, since: ago(100) })] });
  const ids = screen(runs, { desk: d }).needs.map((n) => n.id);
  assert.deepEqual(ids, ['run:senior-2', 'run:senior-1', 'pr:ci_failed:example-org/app#2', 'pr:stalled:example-org/app#4', 'pr:ci_failed:example-org/app#1', 'pr:ci_failed:example-org/app#3', 'run:pm-2', 'run:pm-1']);
});

test('a run that waits on the owner is listed once, under Needs you, and not under Moving', () => {
  const s = screen([waiting('permission prompt: x', 0), run({ run_id: 'other' })]);
  assert.deepEqual(s.moving.flatMap((g) => g.rows.map((r) => r.runId)), ['other']);
  assert.equal(s.needs.length, 1);
});

test('with no desk, PR to-dos say so and never read as an empty list', () => {
  const missing = { available: false, reason: 'missing' };
  assert.match(screen([], { desk: missing }).needsNote, /PR to-dos: desk not available/);
  assert.equal(screen([], { desk: null }).needs.length, 0);
  assert.equal(screen([]).needsNote, 'Nothing waiting.');
  assert.equal(screen([waiting('permission prompt: x', 0)], { desk: missing }).needsNote, '');
});

test('stuck uses the alert strip rule on a summary; rejections count per unit', () => {
  const cases = [
    ['working and silent past the limit', { agents: { a: 'working' }, last_ts: ago(11) }, true],
    ['working and recent', { agents: { a: 'working' }, last_ts: ago(9) }, false],
    ['blocked and silent past the limit', { agents: { a: 'blocked' }, last_ts: ago(11) }, true],
    ['everything done is not stuck', { agents: { a: 'done' }, last_ts: ago(300) }, false],
    ['no time yet', { agents: { a: 'working' }, last_ts: null }, false],
  ];
  for (const [name, r, want] of cases) assert.equal(isStuck(r, NOW, TH), want, name);
  const three = run({ gates: gates(0, 3), units: [unit({ id: 'a', gates: gates(0, 1) }), unit({ id: 'b', gates: gates(0, 1) }), unit({ id: 'c', gates: gates(0, 1) })] });
  assert.equal(rejectsOf(three), 1, 'three units rejected once each is not repeated');
  assert.equal(rejectsOf(run({ gates: gates(0, 3) })), 3);
  const rows = screen([run({ gates: gates(0, 2), last_ts: ago(15), run_id: 'r1' })]).moving[0].rows;
  assert.deepEqual(rows[0].badges.map((b) => b.kind), ['stuck', 'rejects']);
});

test('Moving groups runs by project in a fixed order, with live units inside and ended units counted', () => {
  const runs = [
    run({ run_id: 'pm-2', ctx: { repo: 'zeta', pr: null } }),
    run({ run_id: 'pm-1', ctx: { repo: 'alpha', pr: 4 }, command: 'pm', units: [unit({ id: 'a', ticket: '#1', gates: gates(0, 2), last_ts: ago(1) }), unit({ id: 'b', ticket: '#2', status: 'ended' })] }),
    run({ run_id: 'a-0', ctx: { repo: 'alpha', pr: null } }),
    run({ run_id: 'x', ctx: {} }),
    run({ run_id: 'done', status: 'ended', ended: ago(1) }),
  ];
  const s = screen(runs);
  assert.deepEqual(s.moving.map((g) => [g.project, g.rows.map((r) => r.runId)]), [['alpha', ['a-0', 'pm-1']], ['no project', ['x']], ['zeta', ['pm-2']]]);
  const hub = s.moving[0].rows[1];
  assert.equal(hub.what, 'alpha#4 · 2 units');
  assert.deepEqual(hub.units.map((u) => [u.tag, u.badges.map((b) => b.kind)]), [['#1', ['rejects']]]);
  assert.equal(hub.unitsEnded, 1);
  assert.equal(s.movingCount, 4);
});

test('a plain turn end shows as at prompt, with the time in state', () => {
  const [row] = screen([waiting('turn ended, waiting on you', 4)]).moving[0].rows;
  assert.equal(row.state, '⏸ at prompt');
  assert.equal(row.inState, '4m');
});

test('changed since last look: nothing before a first look, then new runs and runs whose state differs', () => {
  const a = run({ run_id: 'a' });
  const b = run({ run_id: 'b' });
  const changed = (seen, runs) => screen(runs, { seen }).moving[0].rows.map((r) => [r.runId, r.changed]);
  assert.deepEqual(changed(null, [a, b]), [['a', false], ['b', false]], 'never looked');
  const seen = { a: runSig(a, 'running'), b: runSig(b, 'running') };
  assert.deepEqual(changed(seen, [a, b]), [['a', false], ['b', false]], 'same');
  const moved = run({ run_id: 'b', last_event: { ts: ago(0), type: 'agent_end', agent: 'senior', text: 'senior finished' } });
  assert.deepEqual(changed(seen, [a, moved]), [['a', false], ['b', true]], 'a new event');
  assert.deepEqual(changed(seen, [a, b, run({ run_id: 'c' })]).at(-1), ['c', true], 'a run that was not there');
  assert.deepEqual(changed(seen, [a, run({ run_id: 'b', gates: gates(1, 0) })]).at(-1), ['b', true], 'a verdict');
  assert.deepEqual(Object.keys(screen([a, b, run({ run_id: 'e', status: 'ended', ended: ago(1) })]).seen).sort(), ['a', 'b'], 'ended runs are not kept');
});

test('what was stored reads back, and anything else reads as never looked', () => {
  const cases = [
    ['a map', '{"a":"x"}', { a: 'x' }],
    ['a value that is not text is dropped', '{"a":"x","b":3}', { a: 'x' }],
    ['an array', '[]', null],
    ['not json', '{', null],
    ['nothing stored', null, null],
  ];
  for (const [name, text, want] of cases) assert.deepEqual(parseSeen(text), want, name);
});

test('Done: the desk counts, then units with a verdict, newest first; a quiet run is not counted', () => {
  const runs = [
    run({ run_id: 'p', units: [unit({ id: 'v', ticket: '#9', status: 'ended', gates: gates(1, 0), last_ts: ago(20) }), unit({ id: 'n', ticket: '#8', status: 'ended', gates: gates(), last_ts: ago(20) }), unit({ id: 'o', ticket: '#6', status: 'ended', gates: gates(1, 0), last_ts: ago(900) })] }),
    run({ run_id: 'q', status: 'running', last_ts: ago(300), units: [unit({ id: 'w', ticket: '#5', status: 'ended', gates: gates(1, 0), last_ts: ago(300) })] }),
  ];
  const d = desk({ done: [item({ kind: 'merged', label: 'Merged', number: 9, at: ago(5), url: 'javascript:alert(1)' }), item({ kind: 'approved', label: 'Approved', number: 10, at: ago(60) })] });
  const s = screen(runs, { desk: d });
  assert.deepEqual(s.done.map((x) => x.label), ['Merged', 'Unit verdict', 'Approved']);
  assert.equal(s.done[0].href, null, 'only a github.com address is a link');
  assert.match(s.done[1].text, /^#9 \(app-x\): 1 pass, 0 reject$/);
  const many = desk({ done: Array.from({ length: 15 }, (_, i) => item({ kind: 'merged', label: 'Merged', number: i, at: ago(i + 1) })) });
  assert.deepEqual([screen([], { desk: many }).done.length, screen([], { desk: many }).doneMore], [12, 3]);
});

test('Health: poll age and failure, did not run, missed windows, gone-quiet runs, connection', () => {
  const quietRun = run({ run_id: 'qq', last_ts: ago(300), status: 'running' });
  const cases = [
    ['all well', desk(), 0, CONN, ['ok', 'ok', 'ok', 'ok', 'ok']],
    ['a stale last good poll', desk({ lastGoodPoll: ago(61) }), 0, CONN, ['warn', 'ok', 'ok', 'ok', 'ok']],
    ['no good poll ever', desk({ lastGoodPoll: null }), 0, CONN, ['warn', 'ok', 'ok', 'ok', 'ok']],
    ['the last poll could not run', desk({ lastPoll: { at: ago(1), ok: false, reason: 'signed_out' } }), 0, CONN, ['bad', 'ok', 'ok', 'ok', 'ok']],
    ['something did not run', desk({ didNotRun: [{ what: 'poll', message: 'signed_out', since: ago(9) }] }), 0, CONN, ['ok', 'bad', 'ok', 'ok', 'ok']],
    ['a missed window', desk({ schedule: [{ at: ago(9), message: 'missed window, no poll from 08:00' }, { at: ago(8), message: 'lock held' }] }), 0, CONN, ['ok', 'ok', 'warn', 'ok', 'ok']],
    ['a run gone quiet', desk(), 2, CONN, ['ok', 'ok', 'ok', 'warn', 'ok']],
    ['disconnected', desk(), 0, { live: false, text: 'disconnected, retrying in 2s' }, ['ok', 'ok', 'ok', 'ok', 'bad']],
    ['no desk', { available: false, reason: 'missing' }, 0, CONN, ['warn', 'warn', 'warn', 'ok', 'ok']],
  ];
  for (const [name, state, quiet, conn, want] of cases) assert.deepEqual(healthItems(state, quiet, conn, NOW).map((h) => h.level), want, name);
  assert.ok(healthItems(desk(), 0, CONN, NOW).every((h) => h.icon && h.text), 'every item has a glyph and a word');
  assert.match(healthItems(desk({ schedule: [{ at: ago(9), message: 'missed window, x' }] }), 0, CONN, NOW)[2].text, /^1 missed window$/);
  assert.equal(screen([quietRun]).health[3].text, '1 gone quiet');
});

test('footer: tokens today count captured runs started today; the cache drop names the worst run under the floor', () => {
  const dayStart = new Date(NOW);
  dayStart.setHours(0, 0, 0, 0);
  const today = new Date(dayStart.getTime() + 60_000).toISOString();
  const yesterday = new Date(dayStart.getTime() - 60_000).toISOString();
  const runs = [
    run({ run_id: 'a', started: today, tokens_total: 100_000, cache_hit: 0.9 }),
    run({ run_id: 'b', started: today, tokens_total: 50_000, cache_hit: 0.4, command: 'pm', ctx: { repo: 'app-x' } }),
    run({ run_id: 'c', started: today, tokens_total: 5_000, cache_hit: 0.1 }),
    run({ run_id: 'old', started: yesterday, tokens_total: 900_000, cache_hit: 0.1 }),
  ];
  const f = footerStats(runs, dayStart.getTime(), TH);
  assert.equal(f.tokens, 'tokens today 155k (captured sessions only)');
  assert.equal(f.cache, 'cache hit 73%; drop: pm app-x at 40%, floor 60%', 'a small run and yesterday are not judged');
  assert.equal(f.drop, true);
  const ok = footerStats(runs.slice(0, 1), dayStart.getTime(), TH);
  assert.deepEqual([ok.cache, ok.drop], ['cache hit 90%', false]);
  assert.equal(footerStats([], dayStart.getTime(), TH).cache, 'cache hit –');
});

test('hostile text from a session or a PR reaches the model unchanged as text, and a bad address is no link', () => {
  const hostile = '<img src=x onerror=alert(1)> "q" </li><script>1</script>';
  const s = screen([waiting(`permission prompt: ${hostile}`, 0, { command: hostile, ctx: { repo: hostile, pr: null } })], { desk: desk({ todo: [item({ title: hostile, url: 'javascript:alert(1)', by: [hostile] })] }) });
  const [run0, pr] = s.needs;
  assert.equal(run0.detail, `permission prompt: ${hostile}`);
  assert.equal(pr.href, null);
  assert.equal(pr.text, `example-org/app#3 ${hostile}`);
  assert.equal(pr.detail, hostile);
});

test('the health live region speaks on a change of level or connection, never on a clock tick', () => {
  const items = (state, conn, now) => healthItems(state, 0, conn, now);
  const live = items(desk(), CONN, NOW);
  const later = items(desk(), CONN, NOW + 120_000);
  assert.equal(healthAnnouncement(later).sig, healthAnnouncement(live).sig, 'ages moving is not a change');
  const dropped = healthAnnouncement(items(desk(), { live: false, text: 'disconnected, retrying in 2s' }, NOW));
  assert.notEqual(dropped.sig, healthAnnouncement(live).sig);
  assert.match(dropped.text, /Connection: disconnected, retrying in 2s/);
  const couldNot = healthAnnouncement(items(desk({ lastPoll: { at: ago(1), ok: false, reason: 'offline' } }), CONN, NOW));
  assert.notEqual(couldNot.sig, healthAnnouncement(live).sig);
  assert.match(couldNot.text, /Poll: could not run/);
  assert.equal(healthAnnouncement(live).text, 'Connection: live', 'ok items stay quiet');
});
