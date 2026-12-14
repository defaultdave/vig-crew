/**
 * `npm run crew-check [<crew folder>]`: layer 1 static checks over `crew/` (default) or the folder given.
 * Exit 0 clean, 1 a finding or a folder that is not there. Reads only; no piece is run.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCrew } from './check.ts';

const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../../crew', import.meta.url)));
if (!existsSync(root)) {
  console.error(`crew-check: ${root} does not exist`);
  process.exit(1);
}
const { pieces, findings } = checkCrew(root);
for (const f of findings) console.error(`${f.file}: ${f.rule}: ${f.message}`);
console.log(`crew-check: ${pieces} piece${pieces === 1 ? '' : 's'}, ${findings.length} finding${findings.length === 1 ? '' : 's'}`);
process.exit(findings.length ? 1 : 0);
