/**
 * The engine's stall watch (Dec 24): on the night of Dec 23 the engine took 20 to 60 seconds to answer for an hour
 * with nothing in its log, and what held the event loop could not be told after. Every LAG_EVERY_MS it logs the
 * longest stall it saw, when that was LAG_LOG_MS or more, with the school step that was running.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { tickStep } from './school/tick.js';

/** A stall this long or more is logged. */
export const LAG_LOG_MS = 5_000;
export const LAG_EVERY_MS = 10 * 60_000;

/** The line for a window whose longest stall was `maxMs`, or null when it was short. */
export function lagLine(maxMs: number, step: { step: string } | null): string | null {
  if (!(maxMs >= LAG_LOG_MS)) return null;
  return `palimpsest: the engine stalled up to ${Math.round(maxMs / 1000)} s in the last ${LAG_EVERY_MS / 60_000} min (school step: ${step?.step ?? 'none'})`;
}

/** Starts the watch; the timer is unref'd. Returns its stop. */
export function watchLag(): () => void {
  const h = monitorEventLoopDelay({ resolution: 100 });
  h.enable();
  const timer = setInterval(() => {
    const line = lagLine(h.max / 1e6, tickStep());
    if (line) console.log(line);
    h.reset();
  }, LAG_EVERY_MS);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    h.disable();
  };
}
