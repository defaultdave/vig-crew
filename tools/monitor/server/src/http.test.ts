import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { allowedHost, allowedOrigin, staticPath } from './http.ts';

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
