/**
 * The only module that reads the macOS keychain. A secret is read when it is needed and never
 * written to a file, a log line or an error message (RFC 5.5, 5.8).
 */
import { spawnSync } from 'node:child_process';

/** Reads one secret by its keychain item name. Swapped out in tests. */
export type Keychain = (item: string) => string;

const TIME_LIMIT_MS = 10_000;
/** What `security` exits with when the item does not exist. */
const NOT_FOUND = 44;

/**
 * Reads a generic password from the login keychain.
 * @param item the item's service name, as in settings
 * @throws Error naming the item, never its value
 */
export const keychain: Keychain = (item) => {
  const r = spawnSync('security', ['find-generic-password', '-s', item, '-w'], { encoding: 'utf8', timeout: TIME_LIMIT_MS });
  if (r.error) throw new Error(`keychain: could not run security: ${r.error.message}`);
  if (r.status === NOT_FOUND) throw new Error(`keychain: no item named "${item}"`);
  if (r.status !== 0) throw new Error(`keychain: could not read "${item}" (exit ${r.status})`);
  const value = r.stdout.trim();
  if (!value) throw new Error(`keychain: "${item}" is empty`);
  return value;
};
