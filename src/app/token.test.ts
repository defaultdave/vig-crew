import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { appSlugOf, mintToken, parseConf, revokeToken, signAppJwt } from './token.ts';

// A throwaway key made here: no real key is ever read.
const { privateKey: signingKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const CONF = 'APP_ID=111\nAPP_INSTALLATION_ID=222\nAPP_KEY=/keys/app-key\n';
const NOW = 1_800_000_000;
const files = (conf = CONF): ((p: string) => string) => (p) => {
  if (p === '/c/app.conf') return conf;
  if (p === '/keys/app-key') return signingKey;
  throw new Error(`unexpected read ${p}`);
};

type Sent = { url: string; init: RequestInit };
const fakeFetch = (status: number, body: unknown): { fetch: typeof fetch; sent: Sent[] } => {
  const sent: Sent[] = [];
  const f = async (url: string, init: RequestInit): Promise<Response> => {
    sent.push({ url, init });
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  return { sent, fetch: f as unknown as typeof fetch };
};
const ASKED = { contents: 'write', pull_requests: 'write' } as const;
const reply = (extra: object = {}) => ({ token: 'ghs_secret', repository_selection: 'selected', repositories: [{ name: 'app', full_name: 'me/app' }], permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' }, ...extra });
const mint = (f: typeof fetch, conf = CONF) => mintToken({ confPath: '/c/app.conf', repo: 'me/app', permissions: ASKED, fetch: f, readFile: files(conf), now: () => NOW });
const claims = (jwt: string): unknown => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());

test('conf: required keys, optional client id, quotes, comments, and ~ in the key path', () => {
  assert.deepEqual(parseConf('# note\nAPP_ID="1"\nAPP_CLIENT_ID=Iv1.x\nAPP_INSTALLATION_ID=2\nAPP_KEY=~/k\n', '/c'), { appId: '1', clientId: 'Iv1.x', installationId: '2', keyPath: join(userInfo().homedir, 'k') });
  assert.equal(parseConf(CONF, '/c').clientId, null);
  for (const key of ['APP_ID', 'APP_INSTALLATION_ID', 'APP_KEY']) {
    assert.throws(() => parseConf(CONF.split('\n').filter((l) => !l.startsWith(key)).join('\n'), '/c'), new RegExp(`missing ${key}`));
  }
});

test('conf: CRLF lines and inline comments parse; a relative key path is taken from the conf folder, not the working folder', () => {
  const c = parseConf('APP_ID=123 # the app\r\nAPP_INSTALLATION_ID=2\r\nAPP_KEY=agents-key\r\n', '/etc/conf-dir');
  assert.deepEqual([c.appId, c.installationId, c.keyPath], ['123', '2', '/etc/conf-dir/agents-key']);
  assert.equal(parseConf('APP_ID="a # b"\nAPP_INSTALLATION_ID=2\nAPP_KEY=/k\n', '/c').appId, 'a # b');
});

test('JWT: RS256, verifies with the public key, claims iat/exp/iss; client id wins over app id', () => {
  const jwt = signAppJwt({ appId: '111', clientId: null, installationId: '2', keyPath: '' }, signingKey, NOW);
  const [h, p, s] = jwt.split('.') as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(claims(jwt), { iat: NOW - 60, exp: NOW + 540, iss: '111' });
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(createPublicKey(publicKey), Buffer.from(s, 'base64url')));
  assert.deepEqual(claims(signAppJwt({ appId: '111', clientId: 'Iv1.x', installationId: '2', keyPath: '' }, signingKey, NOW)), { iat: NOW - 60, exp: NOW + 540, iss: 'Iv1.x' });
});

test('mint: asks for the one repo by name and only the permissions given, as a bearer JWT, and returns the token', async () => {
  const { fetch, sent } = fakeFetch(201, reply());
  assert.equal(await mint(fetch), 'ghs_secret');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, 'https://api.github.com/app/installations/222/access_tokens');
  assert.equal(sent[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(sent[0]!.init.body as string), { repositories: ['app'], permissions: ASKED });
  assert.match((sent[0]!.init.headers as Record<string, string>).Authorization!, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
});

test('mint: a grant wider than the one repo is refused, and the token is not in the error', async () => {
  const wider: [string, object][] = [
    ['two repos', { repositories: [{ name: 'app', full_name: 'me/app' }, { name: 'other', full_name: 'me/other' }] }],
    ['another repo', { repositories: [{ name: 'other', full_name: 'me/other' }] }],
    ['same name, other owner', { repositories: [{ name: 'app', full_name: 'them/app' }] }],
    ['all repos', { repository_selection: 'all' }],
    ['no list', { repositories: undefined }],
    ['a permission that was not asked for', { permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' } }],
    ['a higher level', { permissions: { contents: 'admin', pull_requests: 'write' } }],
    ['no permissions in the reply', { permissions: undefined }],
  ];
  for (const [label, extra] of wider) {
    const { fetch, sent } = fakeFetch(201, reply(extra));
    await assert.rejects(mint(fetch), (e: Error) => /more than the one repository and the permissions/.test(e.message) && !e.message.includes('ghs_secret'), label);
    // The token that was thrown away is given back, not left to run for an hour.
    assert.equal(sent[1]!.init.method, 'DELETE', label);
    assert.equal((sent[1]!.init.headers as Record<string, string>).Authorization, 'Bearer ghs_secret', label);
  }
});

test('mint: a reply in other letter case, and a narrower grant than asked, are accepted', async () => {
  const lower = { repositories: [{ name: 'APP', full_name: 'Me/APP' }], permissions: { contents: 'read', metadata: 'read' } };
  assert.equal(await mint(fakeFetch(201, reply(lower)).fetch), 'ghs_secret');
});

test('revoke: DELETE /installation/token with the token itself; a refusal says so', async () => {
  const { fetch, sent } = fakeFetch(204, {});
  await revokeToken('ghs_x', fetch);
  assert.deepEqual([sent[0]!.url, sent[0]!.init.method], ['https://api.github.com/installation/token', 'DELETE']);
  await assert.rejects(revokeToken('ghs_x', fakeFetch(500, {}).fetch), /HTTP 500/);
});

test('mint: refusals and bad answers say why', async () => {
  await assert.rejects(mint(fakeFetch(401, { message: 'Bad credentials' }).fetch), /HTTP 401/);
  await assert.rejects(mint(fakeFetch(201, { repository_selection: 'selected' }).fetch), /no token/);
  await assert.rejects(mint(fakeFetch(201, reply()).fetch, 'APP_ID=1\n'), /missing APP_INSTALLATION_ID/);
  await assert.rejects(mintToken({ confPath: '/c/app.conf', repo: 'no-owner', permissions: ASKED, readFile: files() }), /owner\/name/);
});

test('appSlugOf asks GitHub who the App is with a JWT, never an installation token; a refusal or a reply without a slug fails', async () => {
  const ok = fakeFetch(200, { slug: 'crew-app', id: 1 });
  assert.equal(await appSlugOf({ confPath: '/c/app.conf', fetch: ok.fetch, readFile: files(), now: () => NOW }), 'crew-app');
  assert.equal(ok.sent[0]!.url, 'https://api.github.com/app');
  const auth = (ok.sent[0]!.init.headers as Record<string, string>).Authorization!;
  assert.deepEqual(claims(auth.replace('Bearer ', '')), { iat: NOW - 60, exp: NOW + 540, iss: '111' });
  for (const [status, body, re] of [[401, {}, /HTTP 401/], [200, {}, /no App slug/], [200, { slug: 'a b' }, /no App slug/]] as const) {
    await assert.rejects(appSlugOf({ confPath: '/c/app.conf', fetch: fakeFetch(status, body).fetch, readFile: files(), now: () => NOW }), re);
  }
});
