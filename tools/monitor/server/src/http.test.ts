import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { allowedHost, allowedOrigin, staticPath, writeRefusal } from './http.ts';

test('host and origin must name this server', () => {
  const hosts: [string | undefined, boolean][] = [
    ['127.0.0.1:4317', true],
    ['localhost:4317', true],
    ['127.0.0.1:9999', false],
    ['evil.example:4317', false],
    [undefined, false],
  ];
  for (const [h, want] of hosts) assert.equal(allowedHost(h, 4317), want, String(h));
  const origins: [string | undefined, boolean][] = [
    [undefined, true],
    ['http://127.0.0.1:4317', true],
    ['http://localhost:4317', true],
    ['http://evil.example:4317', false],
    ['null', false],
  ];
  for (const [o, want] of origins) assert.equal(allowedOrigin(o, 4317), want, String(o));
});

test('static paths stay inside the root', () => {
  const root = path.resolve('/srv/ui');
  const cases: [string, string | null][] = [
    ['app.js', path.join(root, 'app.js')],
    ['../secret.js', path.join(root, 'secret.js')],
    ['a/../../x.css', path.join(root, 'x.css')],
    ['notes.md', null],
    ['x\0.js', null],
  ];
  for (const [p, want] of cases) assert.equal(staticPath(root, p), want, p);
});

test('a write needs this server as Host and Origin, a JSON body and the token', () => {
  const ok = { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317', contentType: 'application/json', token: 'abc' };
  const cases: [string, Partial<typeof ok>, number | null][] = [
    ['all right', {}, null],
    ['charset after the type', { contentType: 'application/json; charset=utf-8' }, null],
    ['localhost names', { host: 'localhost:4317', origin: 'http://localhost:4317' }, null],
    ['other host (rebinding)', { host: 'evil.example:4317' }, 403],
    ['other origin', { origin: 'http://evil.example' }, 403],
    ['no origin', { origin: undefined }, 403],
    ['form content type', { contentType: 'application/x-www-form-urlencoded' }, 415],
    ['text/plain', { contentType: 'text/plain' }, 415],
    ['no content type', { contentType: undefined }, 415],
    ['no token', { token: undefined }, 403],
    ['wrong token', { token: 'abd' }, 403],
    ['longer token', { token: 'abcd' }, 403],
  ];
  for (const [name, over, want] of cases) assert.equal(writeRefusal({ ...ok, ...over }, 4317, 'abc')?.status ?? null, want, name);
});
