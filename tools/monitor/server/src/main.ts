// `npm run monitor`: starts the server and prints where it is.
// Flags: --no-watcher (do not host the verdict watcher).

import { HOST, loadServerConfig } from './config.ts';
import { startServer } from './server.ts';

const config = loadServerConfig();
const watcher = !process.argv.includes('--no-watcher');

try {
  const server = await startServer({ config, watcher, log: (m) => console.error(`[watcher] ${m}`) });
  const { runs, events } = server.store.stats();
  console.log(`vig-crew-monitor on http://${HOST}:${server.port}  (${runs} runs, ${events} events from ${config.eventsDir})`);
  console.log(`  api: /api/runs  /api/runs/:id  /api/health   stream: ws://${HOST}:${server.port}/ws`);
  const stop = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) {
  console.error(`vig-crew-monitor: ${(e as Error).message}`);
  process.exit(1);
}
