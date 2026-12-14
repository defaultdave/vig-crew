/**
 * What may leave the box: the host checks names, first bytes, symlinks and size of every file in the `out` folder before
 * anything is used. What the files say is still untrusted text.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 50;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const startsWith = (head: Buffer, bytes: number[], at = 0): boolean => bytes.every((b, i) => head[at + i] === b);
const isText = (head: Buffer): boolean => !head.includes(0);

/** First-bytes check per extension; an extension not listed is refused. */
const SIGNATURES: Record<string, (head: Buffer) => boolean> = {
  png: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  webm: (h) => startsWith(h, [0x1a, 0x45, 0xdf, 0xa3]),
  mp4: (h) => startsWith(h, [0x66, 0x74, 0x79, 0x70], 4),
  json: (h) => isText(h) && /^\s*[[{]/.test(h.toString('utf8')),
  txt: isText,
  log: isText,
  md: isText,
};

export type EvidenceResult = { accepted: string[]; rejected: { name: string; reason: string }[] };

/** Checks one file's name, type, size and first bytes; `null` when it passes. */
export function refusal(name: string, dir: string): string | null {
  if (!NAME.test(name)) return 'name not allowed';
  const ext = name.split('.').pop() ?? '';
  const check = SIGNATURES[ext];
  if (!check) return `extension .${ext} not allowed`;
  const path = join(dir, name);
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return 'symlink';
  if (!st.isFile()) return 'not a plain file';
  if (st.size > MAX_FILE_BYTES) return `over ${MAX_FILE_BYTES} bytes`;
  // Opened without following a link and checked again on the open file, so a swap after the lstat is caught.
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return 'symlink or unreadable';
  }
  try {
    const open = fstatSync(fd);
    if (!open.isFile() || open.size > MAX_FILE_BYTES) return 'not a plain file within the size cap';
    const head = Buffer.alloc(Math.min(open.size, 4096));
    readSync(fd, head, 0, head.length, 0);
    return check(head) ? null : `first bytes do not match .${ext}`;
  } finally {
    closeSync(fd);
  }
}

/**
 * The text of one file the evidence check accepted, or `null` for a file it did not accept. Opened without following a
 * symlink, as a plain file within the size cap: nothing in the evidence folder is read any other way.
 */
export function readEvidence(dir: string, evidence: EvidenceResult, name: string): string | null {
  if (!evidence.accepted.includes(name)) return null;
  let fd: number;
  try {
    fd = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Sorts a flat folder of evidence into accepted and rejected files. Subfolders and anything past the count cap are rejected. */
export function checkEvidence(dir: string): EvidenceResult {
  const result: EvidenceResult = { accepted: [], rejected: [] };
  for (const name of readdirSync(dir).sort()) {
    const why = result.accepted.length >= MAX_FILES ? `more than ${MAX_FILES} files` : refusal(name, dir);
    if (why === null) result.accepted.push(name);
    else result.rejected.push({ name, reason: why });
  }
  return result;
}
