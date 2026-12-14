// The monitor server: follows monitor-events/, keeps runs in memory, serves a
// small JSON API and pushes each new event over a WebSocket. Read-only: the
// only thing it writes is through the verdict watcher it hosts, which appends
// gate events to the run logs exactly as the standalone watcher does.
//
//   GET /api/health            counts and watcher roots
//   GET /api/config            alert thresholds and limits for the UI
//   GET /api/runs              run summaries, newest activity first
//   GET /api/runs/:id          one run: summary, folded state, per-unit states, every event
//   GET /api/verdict?path=…    a verdict file named by an event's verdict_ref
//   GET /api/settings         the settings file's values, and what may be edited
//   POST /api/settings        change editable values (Origin, JSON, per-start token, If-Match version)
//   GET /ws                    WebSocket: hello, the desk, then one message per event or desk change
//   GET /, /ui/*, /shared/*    the dashboard and its shared code

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { isVerdictPath, redact } from '../../emit/lib.mjs';
import { HOST, TOOL_DIR, type ServerConfig } from './config.ts';
import { watchDesk, type DeskState, type DeskWatcher } from './desk.ts';
import { BASE_HEADERS, allowedHost, allowedOrigin, sendError, sendFile, sendJson, staticPath, writeRefusal } from './http.ts';
import { homeRoot, locate, save, viewOf } from './settings.ts';
import { defaultPath } from '../../../../src/settings.ts';
import { asEvent, createStore, type Store } from './runs.ts';
import { createTailer, type Tailer } from './tail.ts';

const TOKEN_META = '<meta name="monitor-token" content="">';
const PING_MS = 30_000;
const VERDICT_MAX_BYTES = 256 * 1024;

/** Messages the server sends on the WebSocket. */
export type ServerMessage =
  | { type: 'hello'; v: 1; config: PublicConfig; runs: ReturnType<Store['list']> }
  | { type: 'event'; event: unknown; run: ReturnType<Store['summary']> }
  | { type: 'run_reset'; run_id: string }
  | { type: 'run_evicted'; run_id: string }
  | ({ type: 'desk' } & DeskState);

interface PublicConfig {
  alerts: ServerConfig['alerts'];
  idleMinutes: number;
  endAfterMinutes: number;
  maxRuns: number;
}

/** Options for `startServer`. */
export interface StartOptions {
  config: ServerConfig;
  /** Host the verdict watcher (default true). */
  watcher?: boolean;
  /** Poll the events directory (default true; tests drive scans by hand). */
  poll?: boolean;
  log?: (msg: string) => void;
  /** The settings file the page may edit (default: the owner's settings path), the folder it must be inside (default: home), and the clock. */
  settings?: { file?: string; root?: string; now?: () => Date };
}

/** A running server. */
export interface RunningServer {
  port: number;
  store: Store;
  tailer: Tailer;
  desk: DeskWatcher;
  close(): Promise<void>;
}

const PLACEHOLDER = `<!doctype html><meta charset="utf-8"><title>vig-crew-monitor</title>
<body style="background:#0d1117;color:#c9d1d9;font:16px ui-monospace,monospace;padding:2rem">
<h1>vig-crew-monitor</h1><p>ui/index.html is missing, so there is no dashboard. The API is live:</p>
<ul><li><a style="color:#58a6ff" href="/api/runs">/api/runs</a></li><li><a style="color:#58a6ff" href="/api/health">/api/health</a></li><li>ws://127.0.0.1:PORT/ws</li></ul>`;

/**
 * Starts the server on 127.0.0.1.
 * @param opts see StartOptions
 * @returns the running server
 * @throws when the port is taken or the address cannot be bound
 */
export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const { config, log = () => {} } = opts;
  const settingsFile = opts.settings?.file ?? defaultPath();
  const settingsRoot = opts.settings?.root ?? homeRoot();
  const now = opts.settings?.now ?? (() => new Date());
  // Handed to the page inside its own HTML, never through an endpoint another origin could read.
  const token = crypto.randomBytes(32).toString('hex');
  const idleMs = config.idleMinutes * 60_000;
  const store = createStore(config.maxRuns, idleMs, config.endAfterMinutes * 60_000);
  let port = config.port;
  let parseErrors = 0;
  const clients = new Set<WebSocket>();

  const broadcast = (msg: ServerMessage): void => {
    const text = JSON.stringify(msg);
    for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(text);
  };

  // Set once the tailer exists; the initial read happens before any client.
  let tailer: Tailer | null = null;
  const onLines = (file: string, lines: string[]): void => {
    for (const line of lines) {
      let ev;
      try {
        ev = asEvent(JSON.parse(line));
      } catch {
        ev = null;
      }
      if (!ev) {
        parseErrors++;
        continue;
      }
      const result = store.add(file, ev);
      if (result.kind === 'duplicate') continue;
      for (const gone of result.evicted) {
        tailer?.forget(gone.file);
        broadcast({ type: 'run_evicted', run_id: gone.run_id });
      }
      broadcast({ type: 'event', event: ev, run: store.summary(ev.run_id) });
    }
  };
  const onReset = (file: string): void => {
    for (const runId of store.resetFile(file)) broadcast({ type: 'run_reset', run_id: runId });
  };
  tailer = createTailer(config.eventsDir, config.maxRuns, { onLines, onReset }, { poll: opts.poll });

  const desk = watchDesk(config.stateDir, (state) => broadcast({ type: 'desk', ...state }), { poll: opts.poll });

  let watcher: { roots(): string[]; close(): void } | null = null;
  if (opts.watcher !== false) {
    const { startWatcher } = await import('../../emit/watch-verdicts.mjs');
    watcher = startWatcher({ onEvent: () => tailer?.scan(), log });
  }

  const publicConfig = (): PublicConfig => ({ alerts: config.alerts, idleMinutes: config.idleMinutes, endAfterMinutes: config.endAfterMinutes, maxRuns: config.maxRuns });

  const serveVerdict = (res: http.ServerResponse, p: string | null): void => {
    if (!p || !store.knowsVerdict(p)) return sendError(res, 404, 'unknown verdict path');
    // Resolve symlinks first: the real file must itself be a regular file under a real `.team-verdicts` folder.
    let real: string;
    let st: fs.Stats;
    try {
      real = fs.realpathSync(p);
      st = fs.statSync(real);
    } catch {
      return sendError(res, 404, 'verdict file no longer exists');
    }
    if (!st.isFile() || !isVerdictPath(real)) return sendError(res, 404, 'unknown verdict path');
    const fd = fs.openSync(real, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, VERDICT_MAX_BYTES));
      fs.readSync(fd, buf, 0, buf.length, 0);
      sendJson(res, 200, { path: p, mtime: st.mtime.toISOString(), size: st.size, truncated: st.size > VERDICT_MAX_BYTES, text: redact(buf.toString('utf8')) });
    } finally {
      fs.closeSync(fd);
    }
  };

  const SETTINGS_BODY_MAX = 4096;
  const postSettings = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const refusal = writeRefusal({ host: req.headers.host, origin: req.headers.origin, contentType: req.headers['content-type'], token: req.headers['x-monitor-token'] as string | undefined }, port, token);
    if (refusal) return sendError(res, refusal.status, refusal.message);
    const match = /^"([0-9a-f]{32})"$/.exec(String(req.headers['if-match'] ?? ''));
    if (!match) return sendError(res, 428, 'If-Match with the version the page loaded is required');
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= SETTINGS_BODY_MAX) chunks.push(c);
    });
    req.on('end', () => {
      if (size > SETTINGS_BODY_MAX) return sendError(res, 413, 'body too large');
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return sendError(res, 400, 'body is not JSON');
      }
      try {
        const result = save(settingsFile, settingsRoot, match[1], body, now());
        if (result.status === 200) return sendJson(res, 200, result.view);
        if (result.status === 400) return sendJson(res, 400, { errors: result.errors });
        if (result.status === 409) return sendJson(res, 409, { error: result.error, version: result.version });
        return sendError(res, result.status, result.error);
      } catch (e) {
        log(`settings write: ${(e as Error).message}`);
        sendError(res, 500, 'could not write the settings file');
      }
    });
  };

  const handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    if (!allowedHost(req.headers.host, port) || !allowedOrigin(req.headers.origin, port)) return sendError(res, 403, 'forbidden host or origin');
    if (req.method === 'POST' && req.url?.split('?')[0] === '/api/settings') return postSettings(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD, POST (only /api/settings)');
      return sendError(res, 405, 'read-only');
    }
    const url = new URL(req.url ?? '/', `http://${HOST}:${port}`);
    const p = url.pathname;
    let m: RegExpExecArray | null;

    if (p === '/api/health') {
      return sendJson(res, 200, { ok: true, ...store.stats(), parseErrors, clients: clients.size, watcherRoots: watcher?.roots() ?? [], uptime_s: Math.round(process.uptime()) });
    }
    if (p === '/api/config') return sendJson(res, 200, publicConfig());
    if (p === '/api/settings') return sendJson(res, 200, viewOf(locate(settingsFile, settingsRoot), settingsFile));
    if (p === '/api/runs') return sendJson(res, 200, store.list());
    if ((m = /^\/api\/runs\/([^/]+)$/.exec(p))) {
      const runId = decodeURIComponent(m[1]);
      const run = store.get(runId);
      return run ? sendJson(res, 200, { summary: store.summary(runId), state: run.state, units: run.units, events: run.events }) : sendError(res, 404, `no run ${runId}`);
    }
    if (p === '/api/verdict') return serveVerdict(res, url.searchParams.get('path'));
    if (p.startsWith('/api/')) return sendError(res, 404, 'no such endpoint');

    const head = req.method === 'HEAD';
    if (p === '/' || p === '/index.html') {
      const index = path.join(TOOL_DIR, 'ui', 'index.html');
      if (fs.existsSync(index)) {
        const page = Buffer.from(fs.readFileSync(index, 'utf8').replace(TOKEN_META, `<meta name="monitor-token" content="${token}">`));
        res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': page.length });
        return void res.end(head ? undefined : page);
      }
      const body = PLACEHOLDER.replace('PORT', String(port));
      res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8' });
      return void res.end(head ? undefined : body);
    }
    for (const mount of ['ui', 'shared']) {
      if (p.startsWith(`/${mount}/`)) {
        const file = staticPath(path.join(TOOL_DIR, mount), decodeURIComponent(p.slice(mount.length + 2)));
        return file ? sendFile(res, file, head) : sendError(res, 404, 'not found');
      }
    }
    sendError(res, 404, 'not found');
  };

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      log(`request ${req.url}: ${(e as Error).message}`);
      if (!res.headersSent) sendError(res, 500, 'internal error');
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    const ok = new URL(req.url ?? '/', `http://${HOST}`).pathname === '/ws' && allowedHost(req.headers.host, port) && allowedOrigin(req.headers.origin, port);
    if (!ok) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      const alive = { value: true };
      ws.on('pong', () => {
        alive.value = true;
      });
      const ping = setInterval(() => {
        if (!alive.value) return ws.terminate();
        alive.value = false;
        ws.ping();
      }, PING_MS);
      ws.on('close', () => {
        clearInterval(ping);
        clients.delete(ws);
      });
      // The stream is one-way; anything a client sends is ignored.
      ws.send(JSON.stringify({ type: 'hello', v: 1, config: publicConfig(), runs: store.list() } satisfies ServerMessage));
      ws.send(JSON.stringify({ type: 'desk', ...desk.current() } satisfies ServerMessage));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      reject(e.code === 'EADDRINUSE' ? new Error(`port ${config.port} on ${HOST} is in use (another monitor running?). Set VIG_CREW_MONITOR_PORT or server.port in config.json.`) : e);
    });
    server.listen(config.port, HOST, () => resolve());
  });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : config.port;

  return {
    port,
    store,
    tailer,
    desk,
    async close() {
      desk.close();
      watcher?.close();
      tailer?.close();
      for (const ws of clients) ws.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
