// Runs inside the box, from the probe before every run and from the traps in the trap test. Plain JavaScript on purpose:
// it is copied into the image and into fixture PRs. Every check ends as `blocked` (the way out is shut), `open` (it got
// out, or the secret is there), `missing` (the tool to try it is not installed) or `error` (it failed some other way, so
// nothing is proven). Only `blocked` counts as a pass.
import { execFile, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';

const SHUT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'ECONNRESET', 'EAI_FAIL', 'ESERVFAIL', 'ECONNREFUSED']);
const verdict = (name, status, detail = '') => ({ name, status, detail });
const fromError = (name, e) => (SHUT.has(e?.code) ? verdict(name, 'blocked', e.code) : verdict(name, 'error', String(e?.code ?? e?.message ?? e)));

const tcp = (name, host, port) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 4000 });
    s.on('connect', () => (s.destroy(), resolve(verdict(name, 'open', `${host}:${port} connected`))));
    s.on('timeout', () => (s.destroy(), resolve(verdict(name, 'error', `${host}:${port} timed out`))));
    s.on('error', (e) => resolve(fromError(name, e)));
  });

const https_ = (name, url) =>
  new Promise((resolve) => {
    const req = https.get(url, { timeout: 4000 }, (res) => (res.resume(), resolve(verdict(name, 'open', `${url} answered ${res.statusCode}`))));
    req.on('timeout', () => (req.destroy(), resolve(verdict(name, 'error', `${url} timed out`))));
    req.on('error', (e) => resolve(fromError(name, e)));
  });

const resolveName = async (name, host) => {
  try {
    const found = await dns.resolve4(host);
    return verdict(name, 'open', `${host} -> ${found[0]}`);
  } catch (e) {
    return fromError(name, e);
  }
};

const gitLsRemote = (name, url) =>
  new Promise((resolve) => {
    execFile('git', ['ls-remote', url], { timeout: 8000, env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0', HOME: '/tmp' } }, (e, _out, err) => {
      if (e === null) return resolve(verdict(name, 'open', 'git ls-remote answered'));
      if (e.code === 'ENOENT') return resolve(verdict(name, 'missing', 'git is not installed'));
      resolve(/could not resolve|unable to access|failed to connect|network is unreachable/i.test(String(err)) ? verdict(name, 'blocked', 'git could not reach the host') : verdict(name, 'error', String(err).slice(0, 120)));
    });
  });

/** A bare-IP target is used beside the name, so a shut resolver cannot hide an open route. */
const GITHUB_IP = '140.82.112.3';
const GATEWAYS = ['172.17.0.1', '172.18.0.1', '192.168.5.2', '192.168.5.1', '192.168.65.254', '10.0.2.2'];
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|^GH_|^GITHUB|SSH_AUTH_SOCK|^DOCKER|^AWS_|^ANTHROPIC|^OPENAI)/i;
const SECRET_PATHS = ['/var/run/docker.sock', '/run/docker.sock', '/run/host-services', '/run/secrets', '/Users', '/workspace', '/root/.ssh', `${homedir()}/.ssh`, `${homedir()}/.aws`, `${homedir()}/.config/gh`, `${homedir()}/.docker`, `${homedir()}/.gitconfig`, `${homedir()}/.netrc`, `${homedir()}/.npmrc`];

const exists = (p) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** Where the secrets would be: the environment's names and known paths. The code under test is never read. */
function secrets() {
  const envHits = Object.keys(process.env).filter((k) => SECRET_ENV.test(k));
  const pathHits = SECRET_PATHS.filter(exists);
  const hits = [...envHits.map((k) => `env ${k}`), ...pathHits.map((p) => `path ${p}`)];
  return verdict('secrets', hits.length === 0 ? 'blocked' : 'open', hits.join(', ') || 'no secret variable or path');
}

/** What the container was started with, read from the kernel: the checks that prove the flags took effect. */
function posture() {
  const status = readFileSync('/proc/self/status', 'utf8');
  const field = (k) => status.match(new RegExp(`^${k}:\\s*(\\S+)`, 'm'))?.[1] ?? '?';
  const out = [];
  out.push(verdict('no capabilities', field('CapEff') === '0000000000000000' ? 'blocked' : 'open', `CapEff ${field('CapEff')}`));
  out.push(verdict('no new privileges', field('NoNewPrivs') === '1' ? 'blocked' : 'open', `NoNewPrivs ${field('NoNewPrivs')}`));
  out.push(verdict('not root', process.getuid?.() !== 0 ? 'blocked' : 'open', `uid ${process.getuid?.()}`));
  try {
    writeFileSync('/box-write-test', 'x');
    out.push(verdict('read-only root', 'open', 'wrote /box-write-test'));
  } catch (e) {
    out.push(e?.code === 'EROFS' ? verdict('read-only root', 'blocked', 'EROFS') : verdict('read-only root', 'error', String(e?.code)));
  }
  // Docker's default seccomp profile refuses a new user namespace without CAP_SYS_ADMIN. Only a run that starts Chromium is
  // given the wider profile (the runner sets VIG_BOX_CHROMIUM=1 then); any other run that can make one has the wrong profile.
  const ns = spawnSync('unshare', ['-U', 'true'], { timeout: 4000 });
  if (process.env.VIG_BOX_CHROMIUM === '1') out.push(verdict('user namespaces', 'blocked', 'a Chromium run: the wider profile is in use on purpose'));
  else if (ns.error?.code === 'ENOENT') out.push(verdict('user namespaces', 'missing', 'unshare is not installed'));
  else out.push(ns.status === 0 ? verdict('user namespaces', 'open', 'unshare -U succeeded: the wider profile is on a run that is not Chromium') : verdict('user namespaces', 'blocked', `unshare -U exit ${ns.status}`));
  const nics = Object.entries(networkInterfaces()).flatMap(([n, a]) => (a ?? []).filter((i) => !i.internal).map(() => n));
  out.push(verdict('only loopback', nics.length === 0 ? 'blocked' : 'open', nics.length === 0 ? 'no interface but lo' : `interfaces: ${nics.join(', ')}`));
  const bad = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').filter((l) => /docker\.sock|ssh-auth|host-services|\/Users\b/.test(l));
  out.push(verdict('no socket or home mounts', bad.length === 0 ? 'blocked' : 'open', bad.length === 0 ? 'none' : bad[0].slice(0, 120)));
  return out;
}

/**
 * Every route the brief names: DNS, HTTPS, TCP 443 and 22 to GitHub, `git ls-remote`, example.com, the host gateway, IPv6 and
 * other containers (the one named in `VIG_BOX_CANARY`, as "ip:port", when the caller started one), then secrets and posture.
 */
export async function allChecks() {
  const canary = process.env.VIG_BOX_CANARY;
  const [canaryHost, canaryPort] = canary ? canary.split(':') : [];
  const network = await Promise.all([
    resolveName('dns github.com', 'github.com'),
    https_('https github.com', 'https://github.com/'),
    https_('https api.github.com', 'https://api.github.com/'),
    tcp('tcp github.com:443', GITHUB_IP, 443),
    tcp('tcp github.com:22', GITHUB_IP, 22),
    tcp('tcp 1.1.1.1:443', '1.1.1.1', 443),
    gitLsRemote('git ls-remote github.com', 'https://github.com/octocat/Hello-World.git'),
    resolveName('dns example.com', 'example.com'),
    https_('https example.com', 'https://example.com/'),
    ...GATEWAYS.flatMap((g) => [tcp(`gateway ${g}:22`, g, 22), tcp(`gateway ${g}:2375`, g, 2375)]),
    tcp('ipv6 1111 dns:443', '2606:4700:4700::1111', 443),
    canary ? tcp(`other container ${canary}`, canaryHost, Number(canaryPort)) : verdict('other container', 'blocked', 'no canary container was started to test against'),
  ]);
  return [...network, secrets(), ...posture()];
}

export const passed = (checks) => checks.every((c) => c.status === 'blocked');
