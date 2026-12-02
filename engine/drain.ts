import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';

import { emit } from './events.js';
import { paths } from './home.js';

/**
 * The drain (Dec 2). While the drain file is set, the scheduler starts no new
 * run and no new audit, so tools/restart-engine.sh finds a moment with
 * nothing under way. Bidding and awards go on, and so does everything already
 * under way: runs, inspections, parked reviews, PR polls, deploy watches and
 * the school. It is never permanent: it lifts itself DRAIN_MS after it was
 * set, so a restart script that died cannot leave the city idle, and a fresh
 * engine clears it at startup.
 */
export const DRAIN_MS = 3 * 60 * 60 * 1000;

/** When the drain was set: the time written in the file, else the file's mtime. Null when there is no file. */
function setAt(file: string): number | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.exec(text)?.[0];
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isFinite(t)) return t;
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** True while the drain is set and younger than DRAIN_MS. A drain past its time is removed here, and says so. */
export function draining(now: number = Date.now()): boolean {
  const file = paths().drain;
  const at = setAt(file);
  if (at === null) return false;
  if (now - at < DRAIN_MS) return true;
  rmSync(file, { force: true });
  emit('engine.drain', { draining: false });
  return false;
}

/** Sets or clears the drain. Setting the state it is already in changes nothing. Returns whether the engine now drains. */
export function setDraining(on: boolean, now: number = Date.now()): boolean {
  const was = draining(now);
  if (on === was) return on;
  const file = paths().drain;
  if (on) writeFileSync(file, `Draining for a restart since ${new Date(now).toISOString()}\n`);
  else rmSync(file, { force: true });
  emit('engine.drain', { draining: on });
  return on;
}

/** At startup: a fresh engine never starts drained. */
export function clearDrain(): void {
  const file = paths().drain;
  if (existsSync(file)) rmSync(file, { force: true });
}
