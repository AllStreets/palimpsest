/**
 * Children a test file starts through the real spawner are each their own
 * process group (detached), so they do not die with the test process: when
 * run-de751bdd0eac's `npm test` was stopped mid-file, school-arenas' hanging
 * arena grade (`node --test test/count.test.js`, capped at 3 s by a timer in
 * the test process that died with it) ran on for 10 hours at 100% of a core.
 *
 * guardSpawner() notes every child a spawner starts until it is done.
 * killSpawned() kills each one's group; a test file calls it in afterEach,
 * and it runs on its own when the process exits or is sent SIGTERM, SIGINT
 * or SIGHUP. Only SIGKILL of the test process escapes it, which the
 * engine's ended-run sweep covers.
 */
import type { Spawned, Spawner } from '../engine/exec.js';

const live = new Set<Spawned>();
let installed = false;

/** Kills every guarded child still running, with its whole group. Returns how many. */
export function killSpawned(): number {
  let n = 0;
  for (const s of [...live]) {
    // Spawned.kill signals the group only while it is provably still ours.
    s.kill('SIGKILL');
    live.delete(s);
    n += 1;
  }
  return n;
}

function install(): void {
  if (installed) return;
  installed = true;
  process.once('exit', () => killSpawned());
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(sig, () => {
      killSpawned();
      // The default action, now that the children are gone.
      process.kill(process.pid, sig);
    });
  }
}

/** Wraps a spawner so every child it starts is killed by killSpawned() (and at the process's end) if still running. */
export function guardSpawner(inner: Spawner): Spawner {
  install();
  return (cmd, args, opts) => {
    const s = inner(cmd, args, opts);
    live.add(s);
    void s.done.finally(() => live.delete(s));
    return s;
  };
}

/** How many guarded children are still running (for tests). */
export function spawnedCount(): number {
  return live.size;
}
