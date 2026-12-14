// HTTP guards and helpers. The server listens on 127.0.0.1 only; the Host and
// Origin checks stop a web page on another site from reaching it through DNS
// rebinding (a hostname that resolves to 127.0.0.1 after the page loads).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerResponse } from 'node:http';

const LOCAL_NAMES = ['127.0.0.1', 'localhost'];

/**
 * Whether a request's Host header names this server.
 * @param host the Host header
 * @param port the port the server listens on
 */
export function allowedHost(host: string | undefined, port: number): boolean {
  return !!host && LOCAL_NAMES.some((n) => host === `${n}:${port}`);
}

/**
 * Whether a request's Origin may use this server. No Origin means the client
 * is not a web page (curl, a script) and is allowed.
 * @param origin the Origin header
 * @param port the port the server listens on
 */
export function allowedOrigin(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true;
  return LOCAL_NAMES.some((n) => origin === `http://${n}:${port}`);
}

/** What a write request carries that the guard looks at. */
export interface WriteRequest {
  host: string | undefined;
  origin: string | undefined;
  contentType: string | undefined;
  token: string | undefined;
}

/**
 * Whether a request may change settings, or the refusal. Stricter than a read: the Origin must be present and be
 * this server's own (a page on another site always sends one), the body must be declared JSON (a cross-site form
 * cannot send that without a preflight this server never answers), and the per-start token from the page's own HTML
 * must match.
 * @param req the headers that matter
 * @param port the port the server listens on
 * @param token the token this start handed out
 * @returns null when allowed
 */
export function writeRefusal(req: WriteRequest, port: number, token: string): { status: 403 | 415; message: string } | null {
  if (!allowedHost(req.host, port)) return { status: 403, message: 'forbidden host' };
  if (req.origin === undefined || !allowedOrigin(req.origin, port)) return { status: 403, message: 'forbidden origin' };
  if (!/^application\/json\s*(;|$)/i.test(req.contentType ?? '')) return { status: 415, message: 'content-type must be application/json' };
  const a = Buffer.from(req.token ?? '');
  const b = Buffer.from(token);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { status: 403, message: 'missing or wrong token' };
  return null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * The file under `root` that a URL path names, or null if it would leave
 * `root` or has a type the server does not serve.
 * @param root the directory being served
 * @param urlPath the decoded path after the mount point
 */
export function staticPath(root: string, urlPath: string): string | null {
  if (urlPath.includes('\0')) return null;
  const full = path.resolve(root, `.${path.posix.normalize(`/${urlPath}`)}`);
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) return null;
  return TYPES[path.extname(full)] ? full : null;
}

/** Headers on every response. */
export const BASE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  // The page can change settings: no other site may frame it.
  'x-frame-options': 'DENY',
};

/** Sends `body` as JSON. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

/** Sends a JSON error: `{ error: message }`. */
export function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

/**
 * Sends a static file, or a 404 when it is missing.
 * @param res the response
 * @param file an absolute path from `staticPath`
 * @param head true for a HEAD request
 */
export function sendFile(res: ServerResponse, file: string, head: boolean): void {
  let body: Buffer;
  try {
    body = fs.readFileSync(file);
  } catch {
    sendError(res, 404, 'not found');
    return;
  }
  res.writeHead(200, { ...BASE_HEADERS, 'content-type': TYPES[path.extname(file)], 'content-length': body.length });
  res.end(head ? undefined : body);
}
