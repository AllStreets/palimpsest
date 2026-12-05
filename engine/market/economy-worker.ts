/**
 * The economy replay (economy-options.ts) off the engine's one thread (Dec 5).
 * Counting it reads every award round since Dec 1, two to three seconds of
 * synchronous SQLite work, and on the main thread that held every other
 * request, the city's and his clicks, for as long. Here it runs in a worker
 * with its own read connection (the database is in WAL, so it reads beside
 * the engine's writer without waiting on it). Read-only.
 */
import { parentPort, workerData } from 'node:worker_threads';

import { economyOptions } from './economy-options.js';

const { proposals, now } = workerData as { proposals: boolean; now: number };
try {
  parentPort?.postMessage({ ok: true, view: economyOptions(undefined, { proposals, now }) });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
}
