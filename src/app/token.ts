/**
 * Mints a one-hour installation token for the agents' GitHub App, scoped to one repo.
 *
 * The App may be installed on more repos than this one, so the request names the repo and the reply is
 * checked: a token granted anything wider is discarded, never returned. The config path and the repo come
 * from settings (`agent.appConfig`, `agent.repo`). The signing key is read here and never logged; errors
 * carry a status or a reason, never the token or the key.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, resolve } from 'node:path';

export type AppConf = { appId: string; clientId: string | null; installationId: string; keyPath: string };

/**
 * Parses KEY=VALUE lines (LF or CRLF). Required: APP_ID, APP_INSTALLATION_ID, APP_KEY. Optional: APP_CLIENT_ID.
 * Blank lines and `#` comment lines are skipped; an unquoted value ends at ` #`. A relative APP_KEY is
 * resolved against `confDir`, never against the caller's working folder.
 */
export function parseConf(text: string, confDir: string): AppConf {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)=(.*)$/.exec(line);
    if (m?.[1] === undefined || m[2] === undefined) continue;
    const raw = m[2].trim();
    values.set(m[1], /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, ''));
  }
  const required = (key: string): string => {
    const v = values.get(key);
    if (!v) throw new Error(`app config is missing ${key}`);
    return v;
  };
  return {
    appId: required('APP_ID'),
    clientId: values.get('APP_CLIENT_ID') || null,
    installationId: required('APP_INSTALLATION_ID'),
    keyPath: resolve(confDir, required('APP_KEY').replace(/^~(?=\/)/, userInfo().homedir)),
  };
}

const b64url = (input: string | Buffer): string => Buffer.from(input).toString('base64url');

/** RS256 JWT for the App: issued 60 s back for clock drift, expires 9 min ahead, issuer the client id or else the app id. */
export function signAppJwt(conf: AppConf, keyPem: string, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: conf.clientId ?? conf.appId }));
  const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(keyPem);
  return `${header}.${payload}.${b64url(signature)}`;
}

export type Permissions = Partial<Record<'contents' | 'pull_requests' | 'issues', 'read' | 'write'>>;

export type MintOptions = {
  /** The App config file (`agent.appConfig`). */
  confPath: string;
  /** The one repo, "owner/name" (`agent.repo`). */
  repo: string;
  /** What this call needs, and nothing more: the token is asked for these and a wider reply is refused. */
  permissions: Permissions;
  fetch?: typeof fetch;
  readFile?: (path: string) => string;
  /** Seconds since the epoch. */
  now?: () => number;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const LEVEL: Record<string, number> = { read: 1, write: 2, admin: 3 };

/** True when every permission in a reply is one that was asked for, at no higher level. `metadata: read` always comes with a token. */
export function withinRequested(reply: unknown, asked: Permissions): boolean {
  if (!isRecord(reply)) return false;
  return Object.entries(reply).every(([key, level]) => {
    const have = LEVEL[String(level)];
    if (have === undefined) return false;
    if (key === 'metadata') return have === 1;
    const want = (asked as Record<string, string | undefined>)[key];
    return want !== undefined && have <= (LEVEL[want] ?? 0);
  });
}

const API = 'https://api.github.com';

/** Gives a token back to GitHub so it stops working now, not in an hour. */
export async function revokeToken(token: string, doFetch: typeof fetch = fetch): Promise<void> {
  const res = await doFetch(`${API}/installation/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  if (!res.ok) throw new Error(`GitHub would not revoke the token: HTTP ${res.status}`);
}

/** The repo's default branch, from GitHub, with a token that has at least metadata read. */
export async function defaultBranchOf(repo: string, token: string, doFetch: typeof fetch = fetch): Promise<string> {
  const res = await doFetch(`${API}/repos/${repo}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  if (!res.ok) throw new Error(`GitHub would not say which branch is the default: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!isRecord(body) || typeof body.default_branch !== 'string' || !body.default_branch) throw new Error("GitHub's reply had no default branch");
  return body.default_branch;
}

/**
 * The App's slug, asked of GitHub with a short-lived JWT signed by the App's own key. No installation token is involved.
 * The App's PRs and comments are authored by `<slug>[bot]`.
 * @throws when the config or key cannot be read, or GitHub refuses or answers without a slug
 */
export async function appSlugOf(options: { confPath: string; fetch?: typeof fetch; readFile?: (path: string) => string; now?: () => number }): Promise<string> {
  const read = options.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const doFetch = options.fetch ?? fetch;
  const conf = parseConf(read(options.confPath), dirname(resolve(options.confPath)));
  const jwt = signAppJwt(conf, read(conf.keyPath), options.now?.() ?? Math.floor(Date.now() / 1000));
  const res = await doFetch(`${API}/app`, { headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  if (!res.ok) throw new Error(`GitHub would not say which App this is: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!isRecord(body) || typeof body.slug !== 'string' || !/^[\w.-]+$/.test(body.slug)) throw new Error("GitHub's reply had no App slug");
  return body.slug;
}

/**
 * Mints the token.
 * @returns the token, valid for one hour, for `repo` only, with at most `permissions`
 * @throws when the config or key cannot be read, GitHub refuses, or the grant is wider than asked (the token is revoked first)
 */
export async function mintToken(options: MintOptions): Promise<string> {
  const read = options.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const doFetch = options.fetch ?? fetch;
  const [owner, name] = options.repo.split('/');
  if (!owner || !name || options.repo.split('/').length !== 2) throw new Error('repo must be "owner/name"');
  const conf = parseConf(read(options.confPath), dirname(resolve(options.confPath)));
  const jwt = signAppJwt(conf, read(conf.keyPath), options.now?.() ?? Math.floor(Date.now() / 1000));
  const res = await doFetch(`${API}/app/installations/${encodeURIComponent(conf.installationId)}/access_tokens`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ repositories: [name], permissions: options.permissions }),
  });
  if (!res.ok) throw new Error(`GitHub refused the token request: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!isRecord(body) || typeof body.token !== 'string' || !body.token) throw new Error("GitHub's reply had no token");
  // Exactly the one repo, case-insensitively as GitHub names are, and no more permissions than asked. A missing list means "all", so it is refused too.
  const repos = body.repositories;
  const same = (a: unknown, b: string): boolean => String(a).toLowerCase() === b.toLowerCase();
  const onlyRepo =
    body.repository_selection === 'selected' &&
    Array.isArray(repos) &&
    repos.length === 1 &&
    isRecord(repos[0]) &&
    same(repos[0].name, name) &&
    (repos[0].full_name === undefined || same(repos[0].full_name, options.repo));
  if (!onlyRepo || !withinRequested(body.permissions, options.permissions)) {
    await revokeToken(body.token, doFetch).catch(() => undefined);
    throw new Error('GitHub granted the token more than the one repository and the permissions requested; revoked it');
  }
  return body.token;
}
