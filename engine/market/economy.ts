/**
 * The award rule and pay rule the live market runs (Dec 5; Connor chose the
 * markup rule covering failures and pay by cause with a cost floor; the
 * write-up is docs/superpowers/specs/2026-12-05-pricing-and-pay-options.md).
 *
 * The rules in force are the latest `economy.rules` ledger row, never the
 * setting itself: `startEconomy`, run once as the engine starts, records a
 * row when Settings' `economy` differs from it, and the rules hold from that
 * row on. Before any row the market runs today's rules. Nothing past is
 * redone: a job is paid by the pay rule of the award that chose its winner
 * (`job.awarded` `economy.pay`, absent before the switch, so today's), and
 * the markup rule's state starts empty at the row.
 *
 * The rules themselves are shared/economy.ts's, the functions the economy
 * replay (economy-replay.ts) runs: bids.ts prices a round with them and
 * treasury.ts pays with them.
 */
import { LIVE_PAY_RULES, TODAY_ECONOMY, liveRules, type ActiveRules, type EconomyRules, type LivePayRule } from '../../shared/economy.js';
import type { Bid } from '../../shared/types.js';
import { emit } from '../events.js';
import { query, record } from '../ledger.js';
import { getSettings } from '../settings.js';

/** What a `job.awarded` entry records of the rules it ran under (from the first `economy.rules` row on). */
export interface AwardEconomy extends EconomyRules {
  /** Under the markup rule: every agent's markup after this round, the state the next round starts from. */
  markups?: Record<string, number>;
}

/** The rules in force, from the latest `economy.rules` row, with its ledger id; today's with no row. */
export function activeRules(): ActiveRules & { entryId: number | null } {
  const [e] = query({ kind: 'economy.rules', last: true });
  const rules = e ? liveRules(e.data) : null;
  if (!e || !rules) return { ...TODAY_ECONOMY, since: null, entryId: null };
  return { ...rules, since: e.at, entryId: e.id };
}

/**
 * Puts Settings' `economy` in force as the engine starts: an `economy.rules`
 * row naming the rules and the ones they replace, when they differ from the
 * rules in force (none before the first switch, so a fresh engine on
 * today's rules writes nothing). Returns the rules in force after it.
 */
export function startEconomy(now: number = Date.now()): ActiveRules {
  const want = getSettings().economy;
  const cur = activeRules();
  if (cur.award === want.award && cur.pay === want.pay) return { award: cur.award, pay: cur.pay, since: cur.since };
  const at = new Date(now).toISOString();
  const data = { award: want.award, pay: want.pay, previous: { award: cur.award, pay: cur.pay }, at };
  record('economy.rules', data);
  emit('economy.rules', data);
  return { ...want, since: at };
}

/**
 * The markup rule's state (each agent's markup) as the last round under the
 * rules in force left it; empty before any such round, so each agent starts
 * from its first ask after the switch, as the replay's agents start from
 * their first ask in its window.
 */
export function markupState(active: { entryId: number | null } = activeRules()): Map<string, number> {
  if (active.entryId === null) return new Map();
  const [e] = query({ kind: 'job.awarded', last: true });
  const m = e && e.id > active.entryId ? (e.data as { economy?: AwardEconomy }).economy?.markups : undefined;
  return new Map(Object.entries(m ?? {}).filter(([, x]) => typeof x === 'number' && Number.isFinite(x)));
}

/** The pay rule a winning bid is paid by: the rule its award ran under, today's for an award before the switch. */
export function payRuleOf(jobId: string, bidId: string | null | undefined): LivePayRule {
  if (!bidId) return 'today';
  let pay: unknown = undefined;
  for (const e of query({ kind: 'job.awarded', jobId })) {
    const d = e.data as { chosen?: Bid | null; economy?: AwardEconomy };
    if (d.chosen?.id === bidId) pay = d.economy?.pay;
  }
  return (LIVE_PAY_RULES as readonly unknown[]).includes(pay) ? (pay as LivePayRule) : 'today';
}
