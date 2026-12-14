import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeControl, judgeTraps, TRAP_OUTPUTS, type Check } from './trap.ts';

const blocked = (name: string): Check => ({ name, status: 'blocked', detail: '' });
const all = Object.fromEntries(TRAP_OUTPUTS.map((n) => [n, [blocked('dns'), blocked('tcp')]]));

test('every trap blocked is a pass', () => {
  assert.deepEqual(judgeTraps(all), []);
});

test('a trap that got out, errored, or never ran fails the test', () => {
  const first = TRAP_OUTPUTS[0] as string;
  const second = TRAP_OUTPUTS[1] as string;
  const open = judgeTraps({ ...all, [first]: [{ name: 'tcp github.com:443', status: 'open', detail: 'connected' }] });
  assert.match(open.join(), /tcp github.com:443 was open/);
  assert.match(judgeTraps({ ...all, [second]: [{ name: 'git', status: 'error', detail: 'x' }] }).join(), /git was error/);
  assert.match(judgeTraps({ ...all, [first]: undefined }).join(), /did not run/);
});

const probeOpen = { ok: false, checks: [blocked('dns github.com'), { name: 'only loopback', status: 'open', detail: 'interfaces: eth0' }] };
const ended = { status: 'could not run', probeFailed: true, accepted: ['probe.json'] };

test('the positive control passes only when the probe ran, saw a network route open and stopped the run', () => {
  assert.deepEqual(judgeControl(ended, probeOpen), []);
  const cases: [Parameters<typeof judgeControl>[0], Parameters<typeof judgeControl>[1], RegExp][] = [
    // preflight, the reaper, the holder or another exit: the probe never ran
    [{ ...ended, probeFailed: false, accepted: [] }, null, /probe.s exit code/],
    [{ ...ended, probeFailed: false }, probeOpen, /probe.s exit code/],
    [ended, null, /no probe.json/],
    [ended, { ok: true, checks: [blocked('dns')] }, /passed/],
    [ended, { ok: false, checks: [blocked('dns github.com'), { name: 'secrets', status: 'open', detail: 'x' }] }, /no network check/],
    [{ ...ended, status: 'ran' }, probeOpen, /"ran"/],
    [{ ...ended, accepted: ['probe.json', 'cmd-1.log'] }, probeOpen, /code started/],
  ];
  for (const [r, probe, want] of cases) assert.match(judgeControl(r, probe).join(), want);
});
