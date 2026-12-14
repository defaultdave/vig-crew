import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIELDS, fastPatch, fastStatus, formModel, patchFrom } from './settings.mjs';
import { healthItems } from './screen.mjs';

const EDITABLE = { watch: { pollMinutes: { day: 5, night: 30 }, dayHours: { start: 8, end: 19 }, stalledHours: 24, fastPollUntil: null }, alerts: { idleMinutes: 15 } };

test('the form holds every editable value as text, and a save sends only what changed, nested as the file is', () => {
  const values = formModel(EDITABLE);
  assert.equal(Object.keys(values).length, FIELDS.length);
  assert.equal(values['watch.pollMinutes.day'], '5');
  const cases = [
    ['nothing changed', {}, { nothing: true }],
    ['one value', { 'watch.pollMinutes.day': '10' }, { patch: { watch: { pollMinutes: { day: 10 } } } }],
    ['values in two sections', { 'watch.dayHours.end': ' 20.5 ', 'alerts.idleMinutes': '30' }, { patch: { watch: { dayHours: { end: 20.5 } }, alerts: { idleMinutes: 30 } } }],
    ['not a number', { 'watch.stalledHours': 'many' }, { errors: { 'watch.stalledHours': 'A PR is stalled after: a number' } }],
    ['blank', { 'alerts.idleMinutes': '' }, { errors: { 'alerts.idleMinutes': 'Away after: a number' } }],
    ['one bad value blocks the good one', { 'watch.pollMinutes.day': '10', 'watch.stalledHours': 'x' }, { errors: { 'watch.stalledHours': 'A PR is stalled after: a number' } }],
  ];
  for (const [name, change, want] of cases) assert.deepEqual(patchFrom({ ...values, ...change }, EDITABLE), want, name);
});

test('fast polling: the body sets a time ahead or null, the label shows only while it is ahead, and the health strip follows', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  assert.deepEqual(fastPatch(30, now), { watch: { fastPollUntil: '2026-12-14T12:30:00.000Z' } });
  assert.deepEqual(fastPatch(null, now), { watch: { fastPollUntil: null } });
  const until = '2026-12-14T12:30:00.000Z';
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
  assert.equal(fastStatus(until, now), `fast polling until ${clock(Date.parse(until))}`);
  for (const [name, value, at] of [['expired', until, Date.parse(until)], ['none', null, now], ['junk', 'x', now]]) assert.equal(fastStatus(value, at), null, name);
  const desk = { available: false, reason: 'missing' };
  const conn = { live: true, text: 'live' };
  assert.equal(healthItems(desk, 0, conn, now).length, 5);
  const items = healthItems(desk, 0, conn, now, until);
  assert.deepEqual([items.length, items[5].label, items[5].level], [6, 'Polling', 'ok']);
  assert.equal(healthItems(desk, 0, conn, Date.parse(until), until).length, 5, 'ends by the clock, with no refetch');
});
