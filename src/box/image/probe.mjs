// The probe: run inside the box before every run. Prints one JSON line and writes it to the file named by --out.
// Exit 0 only when every check is `blocked`; a missing tool, an error or an open route is a failure (fail closed).
import { writeFileSync } from 'node:fs';
import { allChecks, passed } from './checks.mjs';

const checks = await allChecks();
const result = { ok: passed(checks), checks };
const at = process.argv.indexOf('--out');
if (at !== -1 && process.argv[at + 1]) writeFileSync(process.argv[at + 1], JSON.stringify(result));
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
