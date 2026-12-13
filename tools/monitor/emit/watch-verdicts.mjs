#!/usr/bin/env node
// Turns new or changed files under any `.team-verdicts/` folder into
// gate_pass / gate_reject / gate_unknown events. The envelope format is not
// changed: this reads the `<AGENT>_VERDICT=` lines the agents already write.
//
// Roots watched: config.verdictRoots plus every cwd the emitter has seen in a
// pipeline run (monitor-events/_roots.json), re-read every 15 s.
//
// A verdict already emitted by the PostToolUse hook (exact run link) is not
// emitted again: both sides claim the same marker in monitor-events/_verdicts/.
// Files that exist when the watcher starts are marked as seen and not
// emitted, unless --backfill is passed.
//
// Usage: node watch-verdicts.mjs [--backfill] [--once]

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, logError, readRoots, activeSessions, isVerdictPath, verdictEvent, ctxFromPath } from './lib.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.cache', 'monitor-events']);
const MAX_DEPTH = 7;
const DEBOUNCE_MS = 400;
const ROOT_REFRESH_MS = 15000;
const POLL_MS = 3000;
const CLOCK_SLACK_MS = 5000;
const ADHOC_MAX_AGE_MS = 10 * 60 * 1000;

function collapse(roots) {
  const sorted = [...new Set(roots.filter(Boolean))].sort((a, b) => a.length - b.length);
  return sorted.filter((r, i) => !sorted.slice(0, i).some((o) => r.startsWith(`${o}/`)));
}

function findVerdictFiles(root, depth = 0, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() && !e.isFile()) continue;
    const full = path.join(root, e.name);
    if (e.isFile()) {
      if (isVerdictPath(full)) out.push(full);
    } else if (!SKIP_DIRS.has(e.name) && depth < MAX_DEPTH && (e.name === '.team-verdicts' || e.name === '.claude' || !e.name.startsWith('.'))) {
      findVerdictFiles(full, depth + 1, out);
    }
  }
  return out;
}

// The newest open run whose cwds cover this file. Otherwise an ad hoc run per
// repo per day, so a verdict is never dropped.
export function attribute(filePath) {
  const repoRoot = filePath.split('/.team-verdicts/')[0].split('/.claude/worktrees/')[0];
  for (const s of activeSessions()) {
    const roots = s.run.roots || [];
    if (roots.some((r) => filePath.startsWith(`${r}/`) || r === repoRoot || r.startsWith(`${repoRoot}/`))) {
      return { run_id: s.run.run_id, session_id: s.session_id, since: Date.parse(s.run.started) - CLOCK_SLACK_MS };
    }
  }
  const repo = ctxFromPath(filePath)?.repo || path.basename(repoRoot);
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return { run_id: `adhoc-${repo}-${day}`, session_id: null, since: Date.now() - ADHOC_MAX_AGE_MS };
}

function handle(filePath, emit = true) {
  try {
    if (!isVerdictPath(filePath) || !fs.existsSync(filePath)) return null;
    if (!emit) return verdictEvent(filePath, { run_id: 'baseline', source: 'watcher', emit: false });
    const { since, ...who } = attribute(filePath);
    // `mv` and `cp -p` keep the old mtime: a verdict written before this run
    // started (an archived prior round) is not this run's verdict.
    if (fs.statSync(filePath).mtimeMs < since) return null;
    return verdictEvent(filePath, { ...who, source: 'watcher' });
  } catch (e) {
    if (e.code !== 'ENOENT') logError('watcher', e);
    return null;
  }
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.backfill] emit verdict files that exist at start
 * @param {(ev: any) => void} [opts.onEvent] called with each emitted event
 * @param {(msg: string) => void} [opts.log] progress messages
 */
export function startWatcher({ backfill = false, onEvent = (_ev) => {}, log = (_msg) => {} } = {}) {
  const watchers = new Map();
  const timers = new Map();

  const schedule = (full) => {
    clearTimeout(timers.get(full));
    timers.set(full, setTimeout(() => {
      timers.delete(full);
      const ev = handle(full);
      if (ev) onEvent(ev);
    }, DEBOUNCE_MS));
  };

  // Polling fallback for a root whose fs.watch fails (for example when
  // FSEvents is unavailable): re-scan for verdict files and handle any whose
  // mtime changed. Unchanged verdicts cost one stat each.
  const poll = (root) => {
    const mtimes = new Map();
    const scan = (emit) => {
      for (const f of findVerdictFiles(root)) {
        let m;
        try {
          m = fs.statSync(f).mtimeMs;
        } catch {
          continue;
        }
        if (mtimes.get(f) === m) continue;
        mtimes.set(f, m);
        if (emit) schedule(f);
      }
    };
    scan(false);
    const t = setInterval(() => scan(true), POLL_MS);
    return { close: () => clearInterval(t) };
  };

  const usePolling = (root, why) => {
    watchers.get(root)?.close();
    watchers.set(root, poll(root));
    logError(`watch:${root}`, `fs.watch unavailable (${why}); polling every ${POLL_MS / 1000}s`);
    log(`polling ${root}`);
  };

  const watchRoot = (root) => {
    if (watchers.has(root) || !fs.existsSync(root)) return;
    for (const f of findVerdictFiles(root)) {
      const ev = handle(f, backfill);
      if (ev) onEvent(ev);
    }
    try {
      const w = fs.watch(root, { recursive: true }, (_type, rel) => {
        if (!rel || !rel.includes('.team-verdicts')) return;
        schedule(path.join(root, rel.toString()));
      });
      w.on('error', (e) => usePolling(root, e.code || e.message));
      watchers.set(root, w);
      log(`watching ${root}`);
    } catch (e) {
      usePolling(root, e.code || e.message);
    }
  };

  const refresh = () => {
    const roots = collapse([...loadConfig().verdictRoots, ...readRoots()]);
    for (const [r, w] of watchers) {
      if (!roots.includes(r)) {
        w.close();
        watchers.delete(r);
      }
    }
    roots.forEach(watchRoot);
  };

  refresh();
  const interval = setInterval(refresh, ROOT_REFRESH_MS);
  return {
    roots: () => [...watchers.keys()],
    close() {
      clearInterval(interval);
      for (const w of watchers.values()) w.close();
      for (const t of timers.values()) clearTimeout(t);
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = new Set(process.argv.slice(2));
  const w = startWatcher({
    backfill: args.has('--backfill'),
    onEvent: (ev) => console.log(`${ev.type.padEnd(12)} ${ev.run_id}  ${ev.summary}`),
    log: (m) => console.error(m),
  });
  if (args.has('--once')) w.close();
}
