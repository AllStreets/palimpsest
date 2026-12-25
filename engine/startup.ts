/**
 * The engine's startup timing (Dec 25): a restart that morning took about three minutes before the engine
 * listened, at high CPU, with nothing in the log to say which step held it, and the restart script gave up
 * after two. `startupClock` marks each step as it ends; `startupLine` names the slowest once the engine
 * listens, when the whole took STARTUP_LOG_MS or more.
 */

/** A startup this long or more is logged with its slowest steps. */
export const STARTUP_LOG_MS = 30_000;

export interface StartupClock {
  /** Marks the step that has just ended. */
  mark(step: string): void;
  /** The steps so far, each with its own time in ms. */
  steps(): Array<{ step: string; ms: number }>;
}

export function startupClock(now: () => number = Date.now): StartupClock {
  let last = now();
  const out: Array<{ step: string; ms: number }> = [];
  return {
    mark(step) {
      const t = now();
      out.push({ step, ms: t - last });
      last = t;
    },
    steps: () => out.map((s) => ({ ...s })),
  };
}

/** The line for a startup of these steps, its three slowest named, or null when the whole was short. */
export function startupLine(steps: Array<{ step: string; ms: number }>): string | null {
  const total = steps.reduce((n, s) => n + s.ms, 0);
  if (!(total >= STARTUP_LOG_MS)) return null;
  const slow = [...steps].sort((a, b) => b.ms - a.ms).slice(0, 3).map((s) => `${s.step} ${Math.round(s.ms / 1000)} s`);
  return `palimpsest: the engine took ${Math.round(total / 1000)} s to start (slowest: ${slow.join(', ')})`;
}
