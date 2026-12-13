/**
 * Writing into the agent outbox as the owner. The sandboxed agent can write to that folder too, so a name it planted
 * (a link to a file of the owner's) must never be followed: every file is created new with O_EXCL and O_NOFOLLOW, in a
 * folder that is itself checked not to be a link, the same care `agent-git` takes when it reads from there.
 */
import { closeSync, constants, lstatSync, mkdirSync, openSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const BARE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Creates `name` in `outbox` with `data`, mode 0600. We move into the checked folder and open the name relative to it, so
 * the folder cannot be swapped for a link between the check and the open.
 * @throws when the name is not bare, the outbox is a link or not a folder, or the name already exists (a link included)
 */
export function writeOutboxFile(outbox: string, name: string, data: string | Buffer): void {
  if (!BARE.test(name)) throw new Error(`outbox: ${JSON.stringify(name)} is not a bare file name`);
  if (!isAbsolute(outbox)) throw new Error('outbox: the folder path is not absolute');
  mkdirSync(outbox, { recursive: true, mode: 0o700 });
  const checked = lstatSync(outbox);
  if (checked.isSymbolicLink() || !checked.isDirectory()) throw new Error('outbox: the folder is a link or not a folder; not writing into it');
  let was: string;
  try {
    was = process.cwd();
  } catch {
    was = '/';
  }
  let fd: number | undefined;
  try {
    process.chdir(outbox);
    const here = statSync('.');
    if (here.dev !== checked.dev || here.ino !== checked.ino) throw new Error('outbox: the folder changed while it was opened');
    try {
      fd = openSync(name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch {
      throw new Error(`outbox: ${name} already exists or cannot be created; remove it and run again`);
    }
    writeFileSync(fd, data);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      process.chdir(was);
    } catch {
      process.chdir('/');
    }
  }
}
