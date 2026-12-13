/**
 * The names check (RFC 5.9): a public repo must not hold names that belong to a private place.
 * Generic patterns are in the code. The list of forbidden terms is not: it is a file outside the
 * repo, so the public repo never holds the names it forbids.
 */

export type Finding = { where: string; line: number; rule: string };

/** What a finding says. It never repeats the match: CI logs of a public repo are public too. */
export const GENERIC = 'home path or email address';

const HOME_PATH = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
const EMAIL = /([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g;
/** Addresses that name nobody: a `noreply` sender, and the reserved example domains. */
const NAMELESS = (local: string, domain: string): boolean => /^noreply$/i.test(local) || /^example\.(?:com|org|net)$/i.test(domain);

/** One term per line; blank lines and lines starting with `#` are comments. */
export function parseTerms(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

const hasEmail = (line: string): boolean => [...line.matchAll(EMAIL)].some(([, local = '', domain = '']) => !NAMELESS(local, domain));

/** Findings for one text: the generic patterns, plus every term when a list is loaded. */
export function scan(text: string, where: string, terms: readonly string[] = []): Finding[] {
  const lowered = terms.map((t) => t.toLowerCase());
  const found: Finding[] = [];
  text.split('\n').forEach((line, i) => {
    if (HOME_PATH.test(line) || hasEmail(line)) found.push({ where, line: i + 1, rule: GENERIC });
    const low = line.toLowerCase();
    if (lowered.some((t) => low.includes(t))) found.push({ where, line: i + 1, rule: 'listed term' });
  });
  return found;
}
