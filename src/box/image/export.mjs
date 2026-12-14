// The trusted copy-out, run in its own container after the PR's container is gone: /vol (the run's capped /out, read-only)
// into /export. Plain files only, opened without following a symlink, within the size and count caps. Everything skipped is
// listed on stdout as JSON so the host can report it. The host still checks extensions and first bytes afterwards.
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, writeSync } from 'node:fs';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 50;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const copied = [];
const skipped = [];

for (const name of readdirSync('/vol').sort()) {
  const skip = (reason) => skipped.push({ name: name.slice(0, 80), reason });
  if (!NAME.test(name)) { skip('name not allowed'); continue; }
  if (copied.length >= MAX_FILES) { skip(`more than ${MAX_FILES} files`); continue; }
  let src;
  try {
    src = openSync(`/vol/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    skip(e?.code === 'ELOOP' ? 'symlink' : `not readable (${e?.code})`);
    continue;
  }
  try {
    const st = fstatSync(src);
    if (!st.isFile()) { skip('not a plain file'); continue; }
    if (st.size > MAX_BYTES) { skip(`over ${MAX_BYTES} bytes`); continue; }
    const dst = openSync(`/export/${name}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    try {
      const buf = Buffer.alloc(65536);
      let total = 0;
      for (let n = readSync(src, buf, 0, buf.length, null); n > 0; n = readSync(src, buf, 0, buf.length, null)) {
        total += n;
        if (total > MAX_BYTES) throw new Error('grew past the cap while copying');
        writeSync(dst, buf, 0, n);
      }
    } finally {
      closeSync(dst);
    }
    copied.push(name);
  } catch (e) {
    skip(String(e?.message ?? e).slice(0, 80));
  } finally {
    closeSync(src);
  }
}
console.log(JSON.stringify({ copied, skipped }));
