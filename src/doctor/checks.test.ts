import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobLoadedFrom, agentOffCheck, chatCheck, chatKeychainCheck, failed, folderChecks, format, ghLogin, jobNodeOf, loginMatch, minMajor, namesCheck, nodeCheck, protectedFolder, repoCheck, runChecks, scheduleCheck, settingsCheck, stateCheck, toolChecks } from './checks.ts';
import type { Out, Probe } from './checks.ts';
import { parseSettings } from '../settings.ts';

const done = (stdout = ''): Out => ({ status: 0, stdout, stderr: '' });
const failure = (stderr: string, errorCode?: string): Out => ({ status: 1, stdout: '', stderr, ...(errorCode === undefined ? {} : { errorCode }) });
const SETTINGS = { who: { login: 'Me' }, state: { dir: '/data/state' }, watch: { repos: ['o/a', 'o/b'] } };

/** The job as `install` writes it; a test changes one piece. */
const jobPlist = (node = '/opt/homebrew/bin/node', script = '/code/vig-crew/src/schedule/cli.ts', settings = '/cfg/settings.json'): string =>
  `<key>ProgramArguments</key>\n  <array><string>${node}</string><string>${script}</string><string>tick</string><string>--settings</string><string>${settings}</string></array>`;

/** A machine where everything is fine; each test spoils one thing. */
const probe = (over: Partial<Probe> = {}): Probe => ({
  run: (cmd, args) => (args[0] === 'api' && args[1] === 'user' ? done('me\n') : done(`${cmd} version 1.2.3\n`)),
  nodeVersion: '25.1.0',
  enginesNode: '>=24',
  platform: 'darwin',
  settingsPath: '/cfg/settings.json',
  settingsText: JSON.stringify(SETTINGS),
  repoRoot: '/code/vig-crew',
  writable: () => ({ ok: true, exists: true }),
  namesList: '/cfg/names.txt',
  exists: () => true,
  jobPlist: jobPlist(),
  jobLoaded: true,
  home: '/h/me',
  tickScript: '/code/vig-crew/src/schedule/cli.ts',
  ...over,
});

const levels = (p: Probe): string[] => runChecks(p).map((l) => l.level);

test('a machine where everything is fine has no failure and no warning', () => {
  const lines = runChecks(probe());
  assert.deepEqual(lines.filter((l) => l.level === 'fail' || l.level === 'warn'), []);
  assert.equal(failed(lines), false);
  assert.match(lines.map(format).join('\n'), /o\/a is readable/);
});

test('node: engines range against the running version', () => {
  const rows: [string, string | null, string][] = [
    ['25.1.0', '>=24', 'ok'],
    ['24.0.0', '>=24', 'ok'],
    ['22.9.0', '>=24', 'fail'],
    ['25.1.0', null, 'warn'],
    ['25.1.0', '^24', 'warn'],
  ];
  for (const [version, range, level] of rows) assert.equal(nodeCheck(version, range).level, level, `${version} ${range}`);
  assert.deepEqual([minMajor('>=24'), minMajor('>= 24.1.0'), minMajor('^24')], [24, 24, null]);
});

test('git and gh: each missing one fails with how to install it', () => {
  const missing = (name: string) => toolChecks((cmd) => (cmd === name ? failure('', 'ENOENT') : done('x 1\n')));
  assert.deepEqual(missing('git').map((l) => l.level), ['fail', 'ok']);
  assert.deepEqual(missing('gh').map((l) => l.level), ['ok', 'fail']);
  assert.match(missing('gh')[1]?.fix ?? '', /cli\.github\.com/);
});

test('gh sign-in: signed out fails, and a different login than who.login fails', () => {
  assert.equal(ghLogin(() => failure('To get started with GitHub CLI, please run:  gh auth login')).line.level, 'fail');
  assert.equal(ghLogin(() => failure('', 'ENOENT')).login, null);
  assert.equal(loginMatch('ME', 'me').level, 'ok');
  assert.equal(loginMatch('other', 'me').level, 'fail');
  assert.ok(levels(probe({ run: (_c, a) => (a[1] === 'user' ? done('other\n') : done('v 1\n')) })).includes('fail'));
});

test('gh login failure: only a signed-out gh is told to sign in; network, timeout and rate limit are named as such', () => {
  const timeout: Out = { status: null, stdout: '', stderr: '', errorCode: 'ETIMEDOUT' };
  const rows: [Out, RegExp, RegExp][] = [
    [failure('To get started with GitHub CLI, please run:  gh auth login'), /not signed in/, /gh auth login/],
    [failure('gh: Bad credentials (HTTP 401)'), /not signed in/, /gh auth login/],
    [failure('error connecting to api.github.com\ncheck your internet connection'), /could not be reached/, /network, VPN or proxy/],
    [timeout, /could not be reached/, /network, VPN or proxy/],
    [failure('gh: API rate limit exceeded for user (HTTP 403)'), /rate limiting/, /wait a few minutes/],
    [failure('gh: something odd'), /could not read the signed-in account.*something odd/, /by hand/],
  ];
  for (const [out, what, fix] of rows) {
    const l = ghLogin(() => out).line;
    assert.equal(l.level, 'fail');
    assert.match(l.what, what);
    assert.match(l.fix ?? '', fix);
    if (!/not signed in/.test(what.source)) assert.doesNotMatch(l.what, /not signed in/);
  }
});

test('repo reads after a network or rate-limit failure of the login are skipped for that reason, not as signed out', () => {
  const lines = runChecks(probe({ run: (_c, a) => (a[1] === 'user' ? failure('error connecting to api.github.com') : done('v 1\n')) }));
  const skipped = lines.find((l) => /repo reads skipped/.test(l.what));
  assert.match(skipped?.what ?? '', /could not be reached/);
  assert.equal(lines.some((l) => /not signed in/.test(l.what)), false);
});

test('settings: missing, not JSON, invalid and valid files each say so', () => {
  const at = (settingsText: string | null) => settingsCheck({ settingsPath: '/s.json', settingsText });
  assert.deepEqual([null, '{oops', '{}', JSON.stringify(SETTINGS)].map((t) => at(t).line.level), ['fail', 'fail', 'fail', 'ok']);
  assert.match(at('{}').line.what, /who\.login: required/);
  assert.equal(at('{}').line.what.includes('\n'), false);
  assert.equal(at(JSON.stringify(SETTINGS)).settings?.who.login, 'Me');
});

test('agent, box and testbed: null or absent is ok, any of them set is a warning that names it', () => {
  assert.equal(agentOffCheck(parseSettings(SETTINGS)).level, 'ok');
  const on = parseSettings({ ...SETTINGS, agent: { appConfig: '/a.conf', repo: 'o/a' }, box: {} });
  const l = agentOffCheck(on);
  assert.equal(l.level, 'warn');
  assert.match(l.what, /agent, box/);
});

test('state.dir: inside the checkout fails, outside passes, unwritable fails, not yet created says it will be', () => {
  const rows: [string, { ok: boolean; exists: boolean }, string[]][] = [
    ['/data/state', { ok: true, exists: true }, ['ok', 'ok']],
    ['/code/vig-crew/state', { ok: true, exists: true }, ['fail', 'ok']],
    ['/code/vig-crew', { ok: true, exists: true }, ['fail', 'ok']],
    ['/code/vig-crew-state', { ok: true, exists: true }, ['ok', 'ok']],
    ['/data/state', { ok: false, exists: true }, ['ok', 'fail']],
  ];
  for (const [dir, w, want] of rows) assert.deepEqual(stateCheck(dir, { repoRoot: '/code/vig-crew', writable: () => w }).map((l) => l.level), want, dir);
  assert.match(stateCheck('/data/new', { repoRoot: '/code/vig-crew', writable: () => ({ ok: true, exists: false }) })[1]?.what ?? '', /will be created/);
});

test('repo reads: ok, SAML SSO, not found, signed out, rate limit, network, and anything else', () => {
  const rows: [Out, string, RegExp][] = [
    [done('o/a'), 'ok', /readable/],
    [failure('gh: Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization. (HTTP 403)'), 'fail', /SAML SSO.*authorize/is],
    [failure('gh: Could not resolve to a Repository with the name o/a. (HTTP 404)'), 'fail', /not found/],
    [failure('gh: Not Found (HTTP 404)'), 'fail', /not found/],
    [failure('To get started with GitHub CLI, please run:  gh auth login'), 'fail', /not signed in/],
    [failure('gh: API rate limit exceeded (HTTP 403)'), 'fail', /rate limited/],
    [failure('error connecting to api.github.com'), 'fail', /could not be reached/],
    [failure('', 'ETIMEDOUT'), 'fail', /could not be reached/],
    [failure('gh: something odd'), 'fail', /something odd/],
  ];
  for (const [out, level, what] of rows) {
    const l = repoCheck('o/a', out);
    assert.equal(l.level, level);
    assert.match(l.what + (l.fix ?? ''), what);
  }
});

test('the SAML fix names gh auth refresh and the OAuth app page, never Configure SSO, which a gh token does not have', () => {
  const l = repoCheck('o/a', failure('gh: Resource protected by organization SAML enforcement (HTTP 403)'));
  assert.match(l.fix ?? '', /gh auth refresh/);
  assert.match(l.fix ?? '', /Authorized OAuth Apps/);
  assert.doesNotMatch(l.fix ?? '', /Configure SSO/);
});

test('repo reads are skipped, with a warning, when gh is signed out; each watched repo is read once otherwise', () => {
  const asked: string[] = [];
  runChecks(probe({ run: (c, a) => (a[0] === 'api' && a[1]?.startsWith('repos/') ? (asked.push(a[1]), done('x')) : done('me\n')) }));
  assert.deepEqual(asked, ['repos/o/a', 'repos/o/b']);
  const out = runChecks(probe({ run: (c, a) => (a[1] === 'user' ? failure('gh auth login') : done('v 1\n')) }));
  assert.ok(out.some((l) => /repo reads skipped/.test(l.what)));
  assert.equal(out.filter((l) => /is readable/.test(l.what)).length, 0);
});

test('names list: none is a warning, a named file that is missing fails, a found one passes', () => {
  assert.deepEqual([namesCheck(null, () => true).level, namesCheck('/n.txt', () => false).level, namesCheck('/n.txt', () => true).level], ['warn', 'fail', 'ok']);
});

test('schedule: each piece of the job is checked, not only node', () => {
  const rows: [string, Partial<Probe>, string, RegExp?][] = [
    ['off macOS', { platform: 'linux' }, 'info'],
    ['not installed', { jobPlist: null }, 'info'],
    ['file present but launchd has not loaded it', { jobLoaded: false }, 'warn', /launchd has not loaded it/],
    ['launchd could not be asked', { jobLoaded: null }, 'ok'],
    ['a good job', {}, 'ok', /running \/opt\/homebrew\/bin\/node on \/code\/vig-crew\/src\/schedule\/cli\.ts/],
    ['relative node', { jobPlist: jobPlist('node') }, 'fail', /not an absolute path/],
    ['node gone', { jobPlist: jobPlist('/gone/node'), exists: (p) => p !== '/gone/node' }, 'fail', /\/gone\/node is gone/],
    ['no arguments', { jobPlist: '<plist/>' }, 'fail', /node path cannot be read/],
    ['script gone: the clone was moved or deleted', { jobPlist: jobPlist(undefined, '/old/clone/src/schedule/cli.ts'), exists: (p) => !p.startsWith('/old/') }, 'fail', /script .*is gone/],
    ['script in another clone that still exists', { jobPlist: jobPlist(undefined, '/other/src/schedule/cli.ts') }, 'warn', /not this checkout/],
    ['script under Documents', { jobPlist: jobPlist(undefined, '/h/me/Documents/vig-crew/src/schedule/cli.ts') }, 'fail', /inside Documents/],
    ['settings file gone', { jobPlist: jobPlist(undefined, undefined, '/gone/settings.json'), exists: (p) => p !== '/gone/settings.json' }, 'fail', /settings file .*is gone/],
    ['settings differ from the file doctor read', { jobPlist: jobPlist(undefined, undefined, '/elsewhere/settings.json') }, 'warn', /not the \/cfg\/settings\.json doctor checked/],
    ['no --settings in the job', { jobPlist: '<key>ProgramArguments</key><array><string>/n</string><string>/code/vig-crew/src/schedule/cli.ts</string><string>tick</string></array>' }, 'fail', /settings path cannot be read/],
  ];
  for (const [name, over, level, what] of rows) {
    const l = scheduleCheck({ ...probe(), ...over });
    assert.equal(l.level, level, name);
    if (what !== undefined) assert.match(l.what, what, name);
  }
  assert.equal(jobNodeOf(jobPlist('/a&amp;b/node')), '/a&b/node');
});

test('macOS protected folders: Documents, Desktop, Downloads and iCloud are named; the checkout and state.dir warn there only on a Mac', () => {
  const rows: [string, string | null][] = [
    ['/h/me/Documents/x', 'Documents'],
    ['/h/me/Desktop', 'Desktop'],
    ['/h/me/Downloads/a/b', 'Downloads'],
    ['/h/me/Library/Mobile Documents/com~apple~CloudDocs/x', 'iCloud or a synced drive'],
    ['/h/me/Library/CloudStorage/Dropbox/x', 'iCloud or a synced drive'],
    ['/h/me/code/vig-crew', null],
    ['/h/me/Documents-old/x', null],
    ['/elsewhere/Documents/x', null],
  ];
  for (const [path, folder] of rows) assert.equal(protectedFolder(path, '/h/me'), folder, path);
  const inDocs = { platform: 'darwin', home: '/h/me', repoRoot: '/h/me/Documents/vig-crew' };
  assert.deepEqual(folderChecks(inDocs, '/h/me/code/state').map((l) => l.level), ['warn']);
  assert.match(folderChecks(inDocs, '/h/me/Desktop/state')[1]?.what ?? '', /state\.dir.*Desktop/);
  assert.deepEqual(folderChecks({ ...inDocs, platform: 'linux' }, '/h/me/Desktop/state'), []);
  assert.deepEqual(folderChecks({ ...inDocs, repoRoot: '/code/vig-crew' }, '/data/state'), []);
  assert.ok(runChecks(probe({ repoRoot: '/h/me/Documents/vig-crew' })).some((l) => l.level === 'warn' && /Documents/.test(l.what)));
});

test('chat is reported as info either way', () => {
  const chat = parseSettings({ ...SETTINGS, alerts: { chat: { adapter: 'slack-webhook', keychainItem: 'item' } } });
  assert.deepEqual([chatCheck(parseSettings(SETTINGS)).level, chatCheck(chat).level], ['info', 'info']);
  assert.match(chatCheck(chat).what, /item/);
});

test('output: a fix prints under its line, and one fail makes the run fail', () => {
  assert.equal(format({ level: 'fail', what: 'x', fix: 'do y' }), 'FAIL  x\n      fix: do y');
  assert.equal(format({ level: 'ok', what: 'x' }), 'OK    x');
  assert.equal(failed(runChecks(probe({ nodeVersion: '20.0.0' }))), true);
});

test('no token reaches a line: a repo read prints its name only, and a failure prints one line of stderr at most', () => {
  const run: Probe['run'] = (_c, a) => (a[1] === 'user' ? done('me\n') : a[1]?.startsWith('repos/o/a') ? failure('gh: odd failure\nghp_SECRET') : done('ghp_SECRET'));
  const text = runChecks(probe({ run: (c, a) => (a[0] === 'api' ? run(c, a) : done('v 1\n')) })).map(format).join('\n');
  assert.equal(text.includes('ghp_SECRET'), false);
  assert.match(text, /odd failure/);
});

test('chat keychain: found, missing, odd, non-macOS; attributes only, never the secret', () => {
  const on = parseSettings({ ...SETTINGS, alerts: { chat: { adapter: 'slack-webhook', keychainItem: 'item' } } });
  const calls: string[][] = [];
  const answer = (o: Out) => (cmd: string, args: string[]) => (calls.push([cmd, ...args]), o);
  const rows: [string, Out, string, string | undefined][] = [
    ['darwin', done('keychain: "login.keychain-db"\n'), 'ok', undefined],
    ['darwin', { status: 44, stdout: '', stderr: 'could not be found' }, 'fail', 'add-generic-password -s item'],
    ['darwin', { status: 36, stdout: '', stderr: '' }, 'warn', 'test-chat'],
    ['darwin', { status: null, stdout: '', stderr: '', errorCode: 'ENOENT' }, 'warn', undefined],
  ];
  for (const [platform, out, level, fix] of rows) {
    const l = chatKeychainCheck(on, { platform, run: answer(out) });
    assert.equal(l?.level, level);
    if (fix !== undefined) assert.match(l?.fix ?? '', new RegExp(fix));
    assert.doesNotMatch(JSON.stringify(l), /login\.keychain/);
  }
  assert.ok(calls.every((c) => c.join(' ') === 'security find-generic-password -s item'), 'no -w and no -g');
  const linux = chatKeychainCheck(on, { platform: 'linux', run: answer(done()) });
  assert.equal(linux?.level, 'warn');
  assert.equal(calls.length, 4, 'not probed off macOS');
  assert.equal(chatKeychainCheck(parseSettings(SETTINGS), { platform: 'darwin', run: answer(done()) }), null);
});

test('doctor with chat set runs the keychain check; with chat off it adds no line', () => {
  const chatText = JSON.stringify({ ...SETTINGS, alerts: { chat: { adapter: 'slack-webhook', keychainItem: 'item' } } });
  const lines = runChecks(probe({ settingsText: chatText }));
  assert.ok(lines.some((l) => /keychain item item exists/.test(l.what)));
  assert.ok(!runChecks(probe()).some((l) => /keychain/.test(l.what)));
});

test('launchctl print says whether the job is loaded: 0 yes, 113 no, anything else unknown', () => {
  const table: [string, Out, boolean | null][] = [
    ['loaded', done('gui/501/x = {}'), true],
    ['no such service', { status: 113, stdout: '', stderr: 'Could not find service' }, false],
    ['another failure', failure('boom'), null],
    ['launchctl missing', failure('', 'ENOENT'), null],
  ];
  for (const [name, out, want] of table) assert.equal(jobLoadedFrom(out), want, name);
});
