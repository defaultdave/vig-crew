/** `npm run hooks`: installs the git pre-push hook that runs the names check with the private list. */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { installHook } from './hook.ts';

const path = resolve(execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-push'], { encoding: 'utf8' }).trim());
const result = installHook(path);
if (result === 'foreign') {
  console.error(`hooks: ${path} exists and is not ours; left alone. Add "npm run --silent names" to it by hand.`);
  process.exitCode = 1;
} else {
  console.log(`hooks: pre-push ${result} at ${path}`);
}
