/**
 * `npm run crew -- link [--target <dir>] [--apply]`: print, or with `--apply` do, the symlinks that install the crew's pieces.
 * Exit 0 when every piece is linked or linkable, 1 on any refusal, 2 on a usage error.
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultTarget, runLink } from './link.ts';

const USAGE = 'usage: npm run crew -- link [--target <dir>] [--apply]';
const crewDir = fileURLToPath(new URL('../../crew', import.meta.url));

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { target: { type: 'string' }, apply: { type: 'boolean' } } });
  if (positionals.length !== 1 || positionals[0] !== 'link') {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    process.exitCode = runLink({ crewDir, target: values.target ?? defaultTarget(), apply: values.apply === true }, (line) => console.log(line));
  }
} catch (e) {
  console.error(`${USAGE}\ncrew link could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 2;
}
