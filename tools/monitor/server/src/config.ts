// Server settings from tools/monitor/config.json. The bind address is not
// configurable: the monitor only ever listens on 127.0.0.1.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The directory holding package.json, config.json, ui/ and shared/. */
export const TOOL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The only address the server binds to. */
export const HOST = '127.0.0.1';

/** Default alert thresholds for the UI. */
export interface AlertConfig {
  stuckMinutes: number;
  rejectRepeat: number;
  cacheHitFloor: number;
}

/** Everything the server reads from config.json, with defaults filled in. */
export interface ServerConfig {
  port: number;
  maxRuns: number;
  idleMinutes: number;
  /** An open run with no event for this long reads as ended (quiet). Never below idleMinutes. */
  endAfterMinutes: number;
  eventsDir: string;
  /** The state folder (`VIG_CREW_STATE`, else `~/vig-crew-state`): where `desk.json` is. */
  stateDir: string;
  alerts: AlertConfig;
}

const DEFAULTS = {
  port: 4317,
  maxRuns: 200,
  idleMinutes: 30,
  endAfterMinutes: 240,
  alerts: { stuckMinutes: 10, rejectRepeat: 2, cacheHitFloor: 0.6 },
};

/** A positive integer from `value`, else `fallback`. */
function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Reads config.json (a missing or unreadable file gives the defaults).
 * @param file path to config.json
 * @param env process environment, for VIG_CREW_EVENTS, VIG_CREW_STATE and VIG_CREW_MONITOR_PORT
 * @returns the resolved settings
 */
export function loadServerConfig(file = path.join(TOOL_DIR, 'config.json'), env = process.env): ServerConfig {
  let raw: { server?: Record<string, unknown>; alerts?: Partial<AlertConfig> } = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // defaults
  }
  const server = raw.server ?? {};
  const envPort = env.VIG_CREW_MONITOR_PORT === undefined ? undefined : Number(env.VIG_CREW_MONITOR_PORT);
  const idleMinutes = positiveInt(server.idleMinutes, DEFAULTS.idleMinutes);
  const stateDir = env.VIG_CREW_STATE || path.join(os.homedir(), 'vig-crew-state');
  return {
    port: envPort !== undefined && Number.isInteger(envPort) && envPort >= 0 ? envPort : positiveInt(server.port, DEFAULTS.port),
    maxRuns: positiveInt(server.maxRuns, DEFAULTS.maxRuns),
    idleMinutes,
    endAfterMinutes: Math.max(positiveInt(server.endAfterMinutes, DEFAULTS.endAfterMinutes), idleMinutes),
    eventsDir: env.VIG_CREW_EVENTS || path.join(stateDir, 'monitor-events'),
    stateDir,
    alerts: { ...DEFAULTS.alerts, ...(raw.alerts ?? {}) },
  };
}
