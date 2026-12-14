import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './server.ts';

const RUN = 'review-pr-aaaaaaaa-20261127T160000';

function event(i: number, fields: Record<string, unknown> = {}): string {
  return `${JSON.stringify({
    v: 1, ts: `2026-11-27T16:00:0${i}.000Z`, event_id: `e${i}`, run_id: RUN, session_id: 's', type: 'tool_call', agent: 'orchestrator',
    agent_id: null, role: null, stage: null, from_agent: null, to_agent: null, verdict_ref: null, verdict: null, metrics: null, ctx: null, source: null, summary: '', ...fields,
  })}\n`;
}

/** GET with an explicit Host header (fetch does not let a test set it). */
function get(port: number, p: string, host = `127.0.0.1:${port}`): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { host } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text }));
    }).on('error', reject);
  });
}

test('serves runs, streams new events, and refuses other hosts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-srv-'));
  const verdict = path.join(dir, 'repo', '.team-verdicts', 'qa.md');
  fs.mkdirSync(path.dirname(verdict), { recursive: true });
  fs.writeFileSync(verdict, 'QA_VERDICT=PASS\n');
  fs.writeFileSync(path.join(dir, `${RUN}.jsonl`), event(0, { type: 'run_start', summary: '/review-pr x' }) + event(1) + event(1) + 'not json\n');

  const srv = await startServer({
    config: { port: 0, maxRuns: 10, idleMinutes: 30, endAfterMinutes: 240, eventsDir: dir, stateDir: dir, alerts: { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 } },
    watcher: false,
    poll: false,
  });
  try {
    const runs = await get(srv.port, '/api/runs');
    assert.equal(runs.status, 200);
    assert.equal(runs.body.length, 1);
    assert.equal(runs.body[0].events, 2, 'duplicate event_id and bad line skipped');

    assert.equal((await get(srv.port, '/api/runs', `evil.example:${srv.port}`)).status, 403);
    assert.equal((await get(srv.port, `/api/runs/nope`)).status, 404);
    assert.equal((await get(srv.port, `/api/verdict?path=${encodeURIComponent(verdict)}`)).status, 404, 'not linked by any event yet');
    assert.equal((await get(srv.port, '/api/health')).body.parseErrors, 1);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const messages: any[] = [];
    const nextMessage = (n: number) => new Promise<void>((resolve) => {
      const check = () => (messages.length >= n ? resolve() : setTimeout(check, 10));
      check();
    });
    ws.onmessage = (m) => messages.push(JSON.parse(String(m.data)));
    await nextMessage(1);
    assert.equal(messages[0].type, 'hello');
    assert.equal(messages[0].runs[0].run_id, RUN);
    assert.equal(messages[0].config.endAfterMinutes, 240);

    fs.appendFileSync(path.join(dir, `${RUN}.jsonl`), event(2, { type: 'gate_pass', agent: 'qa', verdict_ref: verdict }));
    srv.tailer.scan();
    await nextMessage(3);
    assert.deepEqual(messages[1], { type: 'desk', available: false, reason: 'missing' }, 'no desk.json yet');
    assert.equal(messages[2].type, 'event');
    assert.equal(messages[2].event.type, 'gate_pass');
    assert.equal(messages[2].run.gates.pass, 1);

    // notify writes desk.json by replacing it; the watcher pushes what it now holds.
    fs.writeFileSync(path.join(dir, 'desk.json'), JSON.stringify({ drawnAt: '2026-01-05T10:00:00.000Z', done: [], todo: [], decisions: [] }));
    srv.desk.check();
    await nextMessage(4);
    assert.equal(messages[3].type, 'desk');
    assert.equal(messages[3].available, true);
    assert.equal(messages[3].desk.drawnAt, '2026-01-05T10:00:00.000Z');
    ws.close();

    const one = await get(srv.port, `/api/runs/${RUN}`);
    assert.equal(one.body.events.length, 3);
    assert.equal(one.body.state.agents.qa.outcome, 'pass');
    const v = await get(srv.port, `/api/verdict?path=${encodeURIComponent(verdict)}`);
    assert.equal(v.status, 200);
    assert.match(v.body.text, /QA_VERDICT=PASS/);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a verdict link that is a symlink out of .team-verdicts is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-srv-'));
  const vdir = path.join(dir, 'repo', '.team-verdicts');
  fs.mkdirSync(vdir, { recursive: true });
  const outside = path.join(dir, 'private-notes.md');
  fs.writeFileSync(outside, 'SECRET\n');
  const good = path.join(vdir, 'qa.md');
  fs.writeFileSync(good, 'QA_VERDICT=PASS\n');
  const escape = path.join(vdir, 'escape.md');
  fs.symlinkSync(outside, escape);
  const refs = [good, escape];
  fs.writeFileSync(path.join(dir, `${RUN}.jsonl`), event(0, { type: 'run_start', summary: '/review-pr x' }) + refs.map((r, i) => event(i + 1, { type: 'gate_pass', agent: 'qa', verdict_ref: r })).join(''));
  const srv = await startServer({
    config: { port: 0, maxRuns: 10, idleMinutes: 30, endAfterMinutes: 240, eventsDir: dir, stateDir: dir, alerts: { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 } },
    watcher: false,
    poll: false,
  });
  try {
    const cases: [string, string, number][] = [['regular verdict file', good, 200], ['symlink to a file outside', escape, 404]];
    for (const [name, p, want] of cases) assert.equal((await get(srv.port, `/api/verdict?path=${encodeURIComponent(p)}`)).status, want, name);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A request with every header settable, since fetch will not set Host or Origin freely. */
function send(port: number, method: string, p: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: any; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, body: text.startsWith('{') ? JSON.parse(text) : text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('settings: the token comes in the page, a write needs it with the right Origin, type and version', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewmon-srv-')));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ who: { login: 'me' }, state: { dir: '/s' }, watch: { repos: ['a/b'] } }, null, 2));
  const srv = await startServer({
    config: { port: 0, maxRuns: 10, idleMinutes: 30, endAfterMinutes: 240, eventsDir: dir, stateDir: dir, alerts: { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 } },
    watcher: false,
    poll: false,
    settings: { file, root: dir, now: () => new Date('2026-12-14T12:00:00.000Z') },
  });
  try {
    const own = `http://127.0.0.1:${srv.port}`;
    const token = /<meta name="monitor-token" content="([0-9a-f]{64})">/.exec((await get(srv.port, '/')).body)?.[1];
    assert.ok(token, 'the page carries a per-start token');
    assert.equal((await get(srv.port, '/api/config')).body.token, undefined, 'no endpoint hands it out');

    const view = (await get(srv.port, '/api/settings')).body;
    assert.equal(view.ok, true);
    assert.equal((await get(srv.port, '/api/settings', `evil.example:${srv.port}`)).status, 403, 'a read checks Host too');

    const json = { 'content-type': 'application/json', origin: own, 'x-monitor-token': token, 'if-match': `"${view.version}"` };
    const body = JSON.stringify({ watch: { stalledHours: 6 } });
    const cases: [string, Record<string, string>, number][] = [
      ['no token', { 'x-monitor-token': '' }, 403],
      ['other origin', { origin: 'http://evil.example' }, 403],
      ['no origin', { origin: '' }, 403],
      ['form type', { 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['no version', { 'if-match': '' }, 428],
      ['stale version', { 'if-match': `"${'0'.repeat(32)}"` }, 409],
    ];
    for (const [name, over, want] of cases) {
      const headers = Object.fromEntries(Object.entries({ ...json, ...over }).filter(([, v]) => v !== ''));
      assert.equal((await send(srv.port, 'POST', '/api/settings', headers, body)).status, want, name);
    }
    assert.equal((await send(srv.port, 'POST', '/api/settings', { ...json, host: `evil.example:${srv.port}` }, body)).status, 403, 'rebinding host');
    assert.equal((await send(srv.port, 'POST', '/api/runs', json, body)).status, 405, 'no other endpoint takes a write');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).watch.stalledHours, undefined, 'nothing written so far');

    const ok = await send(srv.port, 'POST', '/api/settings', json, body);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.editable.watch.stalledHours, 6);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).watch.stalledHours, 6);
    assert.equal((await send(srv.port, 'POST', '/api/settings', json, body)).status, 409, 'the same version again is stale');
    const bad = await send(srv.port, 'POST', '/api/settings', { ...json, 'if-match': `"${ok.body.version}"` }, JSON.stringify({ watch: { stalledHours: 0 } }));
    assert.deepEqual([bad.status, Object.keys(bad.body.errors)], [400, ['watch.stalledHours']]);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
