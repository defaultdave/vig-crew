// Follows the run logs in monitor-events/ (one `<run_id>.jsonl` per run, append
// only). Each file is read from where the last read stopped; a partial last
// line waits for its newline. A file that shrinks was rewritten, so it is
// read again from the start and reported as reset.
//
// fs.watch on the directory gives prompt updates where it works; a poll every
// POLL_MS is the backstop (fs.watch is unavailable in some sandboxes).
//
// Only the newest `maxRuns` files are read at start. An older file is read in
// full if it changes later.

import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const POLL_MS = 1000;
const READ_CHUNK = 1 << 20;

/** Complete lines in `text`, and the unfinished rest. */
export function splitLines(text: string): { lines: string[]; rest: string } {
  const parts = text.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.filter((l) => l.trim() !== ''), rest };
}

/** Whether a file in the events directory is a run log (not local state). */
export function isRunLog(name: string): boolean {
  return name.endsWith('.jsonl') && !name.startsWith('_') && !name.startsWith('.');
}

interface FileState {
  offset: number;
  rest: string;
  decoder: StringDecoder;
}

/** Callbacks the tailer reports to. */
export interface TailHandlers {
  /** Complete lines appended to `file` (a base name). */
  onLines(file: string, lines: string[]): void;
  /** `file` was truncated or replaced and is being read again from the start. */
  onReset(file: string): void;
}

/** A running tailer. */
export interface Tailer {
  /** Reads whatever is new now (also runs on every poll). */
  scan(): void;
  /** Stops following `file` until it changes again. */
  forget(file: string): void;
  close(): void;
}

/**
 * Starts following `dir`.
 * @param dir the events directory
 * @param maxRuns how many of the newest run logs to read at start
 * @param handlers where lines and resets go
 * @param opts.poll set false in tests to drive `scan()` by hand
 * @returns the tailer
 */
export function createTailer(dir: string, maxRuns: number, handlers: TailHandlers, opts: { poll?: boolean } = {}): Tailer {
  const files = new Map<string, FileState>();
  // Files not being followed, with the mtime they were skipped at.
  const parked = new Map<string, number>();

  const list = (): { name: string; mtimeMs: number; size: number }[] => {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names.filter(isRunLog)) {
      try {
        const st = fs.statSync(path.join(dir, name));
        if (st.isFile()) out.push({ name, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // removed between readdir and stat
      }
    }
    return out;
  };

  const readFrom = (name: string, state: FileState, size: number): void => {
    if (size <= state.offset) return;
    const fd = fs.openSync(path.join(dir, name), 'r');
    try {
      const buf = Buffer.alloc(Math.min(READ_CHUNK, size - state.offset));
      let text = state.rest;
      while (state.offset < size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - state.offset), state.offset);
        if (n <= 0) break;
        state.offset += n;
        text += state.decoder.write(buf.subarray(0, n));
      }
      const { lines, rest } = splitLines(text);
      state.rest = rest;
      if (lines.length) handlers.onLines(name, lines);
    } finally {
      fs.closeSync(fd);
    }
  };

  const follow = (name: string, size: number): void => {
    const state: FileState = { offset: 0, rest: '', decoder: new StringDecoder('utf8') };
    files.set(name, state);
    parked.delete(name);
    readFrom(name, state, size);
  };

  const scan = (): void => {
    for (const f of list()) {
      const state = files.get(f.name);
      if (state) {
        if (f.size < state.offset) {
          handlers.onReset(f.name);
          follow(f.name, f.size);
        } else {
          readFrom(f.name, state, f.size);
        }
      } else if (parked.get(f.name) !== f.mtimeMs) {
        follow(f.name, f.size);
      }
    }
  };

  // Start: the newest maxRuns by mtime, the rest parked.
  const initial = list().sort((a, b) => b.mtimeMs - a.mtimeMs);
  initial.slice(maxRuns).forEach((f) => parked.set(f.name, f.mtimeMs));
  initial.slice(0, maxRuns).reverse().forEach((f) => follow(f.name, f.size));

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, { persistent: false }, () => scan());
    watcher.on('error', () => {
      watcher?.close();
      watcher = null;
    });
  } catch {
    // polling only
  }
  const timer = opts.poll === false ? null : setInterval(scan, POLL_MS);
  timer?.unref();

  return {
    scan,
    forget(name) {
      const state = files.get(name);
      if (!state) return;
      files.delete(name);
      try {
        parked.set(name, fs.statSync(path.join(dir, name)).mtimeMs);
      } catch {
        parked.set(name, 0);
      }
    },
    close() {
      if (timer) clearInterval(timer);
      watcher?.close();
    },
  };
}
