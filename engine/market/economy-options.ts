/**
 * The Stage 8 decision package as one view (shared/economy.ts
 * EconomyOptionsView): every award rule crossed with every pay rule since a
 * day (economy-replay.ts), the cost estimator's error held out by time with
 * one shrinkage weight against one per level, and the tier proposals when
 * asked for. Read-only. tools/replay-economy.ts prints it from a snapshot;
 * GET /api/economy serves it to the Treasury, counted at most once per
 * ECONOMY_TTL_MS, with the rules the live market runs (`active`, Dec 5).
 */
import type { EconomyOptionsView } from '../../shared/economy.js';
import { heldOut, runCosts, type FitOptions } from './cost-estimate.js';
import { readHistory, simulate, simulateAll } from './economy-replay.js';
import { activeRules } from './economy.js';
import { tierProposals } from './pricing-hints.js';

/** The day the replay starts: Dec 1, local midnight, when bids began to be kept and priced near cost. */
export const ECONOMY_SINCE_DAY = '2026-12-01';
/** How long a counted view serves (the replay reads every round since Dec 1; a few seconds of work). */
export const ECONOMY_TTL_MS = 30 * 60_000;

export function sinceIso(day: string = ECONOMY_SINCE_DAY): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toISOString();
}

/** The whole view from the open database: `shared` replays with the estimator of before Dec 5; `proposals` adds the tier proposals. */
export function economyOptions(since: string = sinceIso(), opts: FitOptions & { proposals?: boolean; now?: number } = {}): EconomyOptionsView {
  const h = readHistory(since, { shared: opts.shared });
  const runs = runCosts();
  const before = heldOut(runs, since, { shared: true });
  const after = heldOut(runs, since);
  const strip = (x: typeof before) => ({ n: x.n, mae: x.mae, meanBias: x.meanBias, coverage: x.coverage });
  return {
    since,
    end: h.end,
    estimator: before.n ? { before: strip(before), after: strip(after) } : null,
    results: simulateAll(h),
    recorded: simulate(h, 'ledger', 'today', undefined, { asRecorded: true }),
    proposals: opts.proposals ? tierProposals(h.end, runs) : null,
    at: new Date(opts.now ?? Date.parse(h.end)).toISOString(),
    active: liveActive(),
  };
}

/** The rules the live market runs, without the ledger id. */
function liveActive(): EconomyOptionsView['active'] {
  const a = activeRules();
  return { award: a.award, pay: a.pay, since: a.since };
}
