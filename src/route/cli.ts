/**
 * `npm run route -- <owner/name> [--settings <file>]`: prints how agents publish to a repo, and how.
 * Exit 0 when it printed a route, 2 when the repo name is malformed, 1 when settings could not be read.
 */
import { parseArgs } from 'node:util';
import { defaultPath, isRepoName, loadSettings, publishRoute } from '../settings.ts';
import type { PublishRoute } from '../settings.ts';

const HOW: Record<PublishRoute, string> = {
  app: 'agents publish through the installed agent-git, as the App; you approve on GitHub.',
  owner: 'agents prepare a local branch under the agent prefix and a PR draft in the outbox; you publish under your own name, or a Claude session does once you OK it.',
};

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { settings: { type: 'string' } } });
  const repo = positionals[0];
  if (positionals.length !== 1 || repo === undefined || !isRepoName(repo)) {
    console.error('usage: npm run route -- <owner/name> [--settings <file>]');
    process.exitCode = 2;
  } else {
    const route = publishRoute(loadSettings(values.settings ?? defaultPath()), repo);
    console.log(`${repo}: ${route}\n${HOW[route]}`);
  }
} catch (e) {
  console.error(`route could not run: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
