import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAway, parseIdleSeconds, parseLocked } from './away.ts';

const LOCKED = '      "IOConsoleLocked" = Yes\n';
const UNLOCKED = '      "IOConsoleLocked" = No\n';
const idle = (seconds: number): string => `    | |     "HIDIdleTime" = ${seconds * 1e9}\n`;

test('the owner is away when the screen is locked or idle past the threshold, and at the machine otherwise', () => {
  const rows: [string, string, string, boolean][] = [
    ['locked, just used', LOCKED, idle(5), true],
    ['unlocked, idle past 15 minutes', UNLOCKED, idle(16 * 60), true],
    ['unlocked, idle under 15 minutes', UNLOCKED, idle(14 * 60), false],
    ['no lock key, just used', '+-o Root', idle(1), false],
  ];
  for (const [name, root, hid, away] of rows) {
    assert.equal(isAway(15, (args) => (args.includes('Root') ? root : hid)), away, name);
  }
});

test('an answer with no idle time cannot tell, and says so', () => {
  assert.throws(() => parseIdleSeconds('nothing here'), /no idle time/);
  assert.equal(parseLocked('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes,"kCGSSessionOnConsoleKey"=Yes})'), true);
});
