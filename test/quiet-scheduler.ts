/**
 * The scheduler for tests: createScheduler with the ended-run sweep stubbed
 * to a no-op, so no scheduler test runs the real ps or lsof or signals a real
 * process. A test that means to check the sweep passes its own `sweep`.
 */
import { createScheduler as realCreateScheduler, type Scheduler, type SchedulerDeps } from '../engine/market/runs.js';

export function createScheduler(deps: SchedulerDeps): Scheduler {
  return realCreateScheduler({ sweep: async () => undefined, ...deps });
}
