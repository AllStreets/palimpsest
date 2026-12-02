import type { Health } from './api.js';

/**
 * Reads the engine's health into the running head: the stop switch and the drain. Run on load and on every
 * reconnect of the event stream, because a drain that a fresh engine cleared at startup sent nothing the
 * app was there to hear. A read that fails is tried once more after retryMs, so the label never waits for
 * the next reconnect.
 */
export function syncHealth(
  read: () => Promise<Health>,
  to: { setStopped(stopped: boolean): void; setDraining(draining: boolean): void },
  retryMs = 2000,
): Promise<void> {
  const once = (): Promise<boolean> =>
    read().then(
      (h) => {
        to.setStopped(h.stopped);
        to.setDraining(h.draining === true);
        return true;
      },
      () => false,
    );
  return once().then(async (ok) => {
    if (ok || retryMs <= 0) return;
    await new Promise((r) => setTimeout(r, retryMs));
    await once();
  });
}
