/**
 * Stage 8, pricing that converges and how firms are paid (spec 2026-12-03,
 * sections 3.4 and 3.5; the options written up in
 * docs/superpowers/specs/2026-12-05-pricing-and-pay-options.md): the pure
 * rules the economy replay weighs, and the view the Treasury reads. Nothing
 * here changes a live price or a live payment: the award and the treasury
 * still run today's rules until Connor chooses.
 *
 * Award rules (who wins, at what price):
 * - `ledger`: as it happened, the winner and price the ledger records.
 * - `today`: today's award (bids.ts `decide`: EV with the failure cost,
 *   shading, the counteroffer, the record guard) on the prices asked.
 * - `second-price`: the highest EV wins, paid the price at which its EV
 *   would equal the runner-up's (spec 3.5), on the prices asked.
 * - `second-price-at-cost`: the same, with every firm asking its expected
 *   cost, the strategy a second-price award makes best.
 * - `markup`: each agent asks its cost estimate times (1 + m); a round lost
 *   to a lower price cuts m by a fifth, a win adds 0.05, m stays in [0, 1.5].
 * - `markup-covered`: the same, but m never falls below 1/p - 1 (p the bid's
 *   pass probability), the markup at which the firm's merges pay for its
 *   failures (Dec 5: with m at 0 a 70% agent loses money on every price).
 *
 * Pay rules (what a winning firm is paid, when, and what comes back):
 * - `today`: half the price when the work ships, the rest at merge; a closed
 *   PR or a revert takes the advance back, a failed deploy takes all.
 * - `holdback`: half at ship, three tenths at merge, the last fifth when the
 *   merge has held HOLD_DAYS; a revert or failed deploy forfeits it.
 * - `scaled-clawback`: a declined PR (closed or withdrawn, often taste, not
 *   broken work) takes back half the advance; broken work (a revert or a
 *   failed deploy) takes back everything paid.
 * - `cost-floor`: today's, but a merge never pays less than the run cost.
 * - `cause-floor`: the clawback by cause and the cost floor, no holdback.
 * - `mixed`: the holdback, the scaled clawback and the cost floor together.
 */
import { ADVANCE_SHARE } from './market-rules.js';

export const AWARD_RULES = ['ledger', 'today', 'second-price', 'second-price-at-cost', 'markup', 'markup-covered'] as const;
export type AwardRuleId = (typeof AWARD_RULES)[number];
export const PAY_RULES = ['today', 'holdback', 'scaled-clawback', 'cost-floor', 'cause-floor', 'mixed'] as const;
export type PayRuleId = (typeof PAY_RULES)[number];

/** The days a merge must hold before the holdback is released. */
export const HOLD_DAYS = 7;
/** The share of the price held back until then. */
export const HOLD_SHARE = 0.2;
/** The markup rule's limits and steps (spec 3.5). */
export const MARKUP = { min: 0, max: 1.5, win: 0.05, lossCut: 0.2 } as const;
/** When a counterfactual winner's pay is booked, after its award (the work never ran; its pay is expected, p x price). */
export const EXPECTED_PAY_DELAY_MS = 12 * 3600_000;

export const AWARD_WORDS: Record<AwardRuleId, string> = {
  ledger: 'As it happened',
  today: "Today's award",
  'second-price': 'Second price',
  'second-price-at-cost': 'Second price, asking cost',
  markup: 'Markup rule',
  'markup-covered': 'Markup covering failures',
};
export const PAY_WORDS: Record<PayRuleId, string> = {
  today: "Today's pay",
  holdback: 'Holdback for a week',
  'scaled-clawback': 'Clawback by cause',
  'cost-floor': 'Cost floor on merges',
  'cause-floor': 'Cause and floor',
  mixed: 'Holdback, cause and floor',
};

/** A pay rule's parameters. */
export interface PayTerms {
  /** Paid when the work ships (its PR opens). */
  advance: number;
  /** Paid at merge. */
  merge: number;
  /** Held until the merge has held HOLD_DAYS. */
  hold: number;
  /** What a declined PR (closed, withdrawn) takes back, as a share of the advance paid. */
  declinedBack: number;
  /** What a revert takes back: the advance (today) or everything paid. */
  revertBack: 'advance' | 'all';
  /** Whether a merged job always covers its run cost. */
  costFloor: boolean;
}

export const PAY_TERMS: Record<PayRuleId, PayTerms> = {
  today: { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE, hold: 0, declinedBack: 1, revertBack: 'advance', costFloor: false },
  holdback: { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE - HOLD_SHARE, hold: HOLD_SHARE, declinedBack: 1, revertBack: 'advance', costFloor: false },
  'scaled-clawback': { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE, hold: 0, declinedBack: 0.5, revertBack: 'all', costFloor: false },
  'cost-floor': { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE, hold: 0, declinedBack: 1, revertBack: 'advance', costFloor: true },
  'cause-floor': { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE, hold: 0, declinedBack: 0.5, revertBack: 'all', costFloor: true },
  mixed: { advance: ADVANCE_SHARE, merge: 1 - ADVANCE_SHARE - HOLD_SHARE, hold: HOLD_SHARE, declinedBack: 0.5, revertBack: 'all', costFloor: true },
};

/** Why money came back from a firm, as the treasury records it. */
export type BackReason = 'closed' | 'withdrawn' | 'reverted' | 'deploy failed';

/** What really happened to a job's work after the award, read from the ledger: when it shipped, merged, and came back. */
export interface Outcome {
  firmId: string;
  /** The run's cost to its firm (its run charges less any refund). */
  cost: number;
  shippedAt: string | null;
  mergedAt: string | null;
  backs: Array<{ reason: BackReason; at: string }>;
}

/** One movement in a firm's balance under a rule: positive is money to the firm. */
export interface Flow {
  at: string;
  firmId: string;
  delta: number;
  /** `pay` is the city paying (or taking back) for work; `cost` is a run's charges; `held` is pay held back at the replay's end. */
  kind: 'pay' | 'cost' | 'held';
}

const cents = (x: number): number => Math.round(x * 100) / 100;
const addDays = (iso: string, days: number): string => new Date(Date.parse(iso) + days * 86_400_000).toISOString();

/**
 * What the winning firm is paid for work that really ran, at `price`, under
 * `terms`, as of `end`: the payments and takebacks in time order, and what
 * is still held back at `end` (a `held` flow, not in the balance).
 */
export function payFlows(terms: PayTerms, price: number, o: Outcome, end: string): Flow[] {
  const out: Flow[] = [];
  let paid = 0;
  let advance = 0;
  const pay = (at: string, x: number): void => {
    if (Math.abs(x) < 1e-9) return;
    out.push({ at, firmId: o.firmId, delta: cents(x), kind: 'pay' });
    paid += x;
  };
  const backs = [...o.backs].sort((a, b) => a.at.localeCompare(b.at));
  const events: Array<{ at: string; what: 'ship' | 'merge' | 'release' | BackReason }> = [];
  if (o.shippedAt) events.push({ at: o.shippedAt, what: 'ship' });
  if (o.mergedAt) events.push({ at: o.mergedAt, what: 'merge' });
  for (const b of backs) events.push({ at: b.at, what: b.reason });
  const broken = backs.find((b) => b.reason === 'reverted' || b.reason === 'deploy failed');
  const releaseAt = o.mergedAt && terms.hold > 0 ? addDays(o.mergedAt, HOLD_DAYS) : null;
  if (releaseAt && (!broken || broken.at > releaseAt)) events.push({ at: releaseAt, what: 'release' });
  // Ties keep this order: ship, merge, release, then takebacks.
  const rank = { ship: 0, merge: 1, release: 2, closed: 3, withdrawn: 3, reverted: 3, 'deploy failed': 3 } as const;
  events.sort((a, b) => a.at.localeCompare(b.at) || rank[a.what] - rank[b.what]);
  for (const e of events) {
    if (e.at > end) continue;
    if (e.what === 'ship') {
      advance = price * terms.advance;
      pay(e.at, advance);
    } else if (e.what === 'merge') {
      // A merge with no advance on record pays the advance first (push mode), as the treasury does.
      if (advance === 0) {
        advance = price * terms.advance;
        pay(e.at, advance);
      }
      const base = price * terms.merge;
      const floorTop = terms.costFloor ? Math.max(0, o.cost - price) : 0;
      pay(e.at, base + floorTop);
    } else if (e.what === 'release') {
      pay(e.at, price * terms.hold);
    } else if (e.what === 'closed' || e.what === 'withdrawn') {
      if (advance > 0 && paid > 0) pay(e.at, -Math.min(paid, advance * terms.declinedBack));
    } else if (e.what === 'reverted') {
      if (paid > 0) pay(e.at, -(terms.revertBack === 'all' ? paid : Math.min(paid, advance)));
    } else if (e.what === 'deploy failed') {
      if (paid > 0) pay(e.at, -paid);
    }
  }
  const held = releaseAt && releaseAt > end && (!broken || broken.at > end) ? price * terms.hold : 0;
  if (held > 0) out.push({ at: end, firmId: o.firmId, delta: cents(held), kind: 'held' });
  return out;
}

/**
 * The pay of a winner whose work never ran (the rule chose another agent, or
 * awarded a round that was not awarded): expected, p x price, booked
 * EXPECTED_PAY_DELAY_MS after the award, the held share HOLD_DAYS later;
 * under a cost floor, p x the larger of the price and the expected cost.
 */
export function expectedPayFlows(terms: PayTerms, firmId: string, price: number, p: number, cost: number, awardAt: string, end: string): Flow[] {
  const at = new Date(Date.parse(awardAt) + EXPECTED_PAY_DELAY_MS).toISOString();
  const whole = p * (terms.costFloor ? Math.max(price, cost) : price);
  const now = whole * (1 - terms.hold);
  const later = whole * terms.hold;
  const out: Flow[] = [];
  if (at <= end) out.push({ at, firmId, delta: cents(now), kind: 'pay' });
  else out.push({ at: end, firmId, delta: cents(now), kind: 'held' });
  if (later > 0) {
    const rel = addDays(at, HOLD_DAYS);
    out.push(rel <= end ? { at: rel, firmId, delta: cents(later), kind: 'pay' } : { at: end, firmId, delta: cents(later), kind: 'held' });
  }
  return out;
}

/** One bid as the second-price award weighs it. */
export interface PriceRow {
  id: string;
  /** The price asked. */
  price: number;
  /** The pass probability the award ranks it on. */
  p: number;
  /** Barred by the record guard or the last attempt (bids.ts winBar). */
  barred: boolean;
  at: string;
}

/** The EV of a bid to the city (market-rules expectedValue, without its rounding). */
export function ev(p: number, value: number, price: number, failure: number): number {
  return p * value - price - (1 - p) * failure;
}

/**
 * The second-price award in EV terms (spec 3.5): the highest EV above zero
 * wins (ties to the lower price, the higher p, the earlier bid) and is paid
 * the price at which its EV would equal the runner-up's, never more than the
 * price that keeps `margin` of EV for the city (the reserve, the
 * counteroffer's price; with no eligible runner-up the winner is paid it) and
 * never less than it asked. Null when no bid may win.
 */
export function secondPrice(rows: readonly PriceRow[], value: number, failure: number, margin: number): { id: string; price: number; p: number; ev: number; runnerUp: number | null } | null {
  const ok = rows
    .filter((r) => !r.barred)
    .map((r) => ({ r, ev: ev(r.p, value, r.price, failure) }))
    .filter((x) => x.ev > 0)
    .sort((a, b) => b.ev - a.ev || a.r.price - b.r.price || b.r.p - a.r.p || a.r.at.localeCompare(b.r.at) || a.r.id.localeCompare(b.r.id));
  if (ok.length === 0) return null;
  const w = ok[0];
  const second = ok[1]?.ev ?? null;
  const reserve = w.r.p * value - (1 - w.r.p) * failure - margin;
  const target = second === null ? reserve : w.r.p * value - (1 - w.r.p) * failure - Math.max(second, margin);
  const price = cents(Math.max(w.r.price, Math.min(reserve, target)));
  return { id: w.r.id, price, p: w.r.p, ev: ev(w.r.p, value, price, failure), runnerUp: second };
}

/** The least markup at which a firm's merges pay for its failures at pass probability p: 1/p - 1, within MARKUP's limits. */
export function coveringMarkup(p: number): number {
  return Math.min(MARKUP.max, Math.max(MARKUP.min, 1 / Math.max(0.01, p) - 1));
}

/** The markup rule's next m for an agent (spec 3.5): a win adds MARKUP.win; a round lost to a lower price cuts a fifth; else unchanged. */
export function nextMarkup(m: number, result: 'won' | 'lost-lower' | 'other'): number {
  const n = result === 'won' ? m + MARKUP.win : result === 'lost-lower' ? m * (1 - MARKUP.lossCut) : m;
  return Math.min(MARKUP.max, Math.max(MARKUP.min, Math.round(n * 1e6) / 1e6));
}

/** The interquartile range of some prices (linear interpolation), null with fewer than 2. */
export function iqr(xs: readonly number[]): { q1: number; median: number; q3: number; iqr: number } | null {
  if (xs.length < 2) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number): number => {
    const pos = (s.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  const q1 = q(0.25);
  const q3 = q(0.75);
  return { q1: cents(q1), median: cents(q(0.5)), q3: cents(q3), iqr: cents(q3 - q1) };
}

// ---------------------------------------------------------------- the view

/** One firm's balance under a rule: at the start, at each local day's end, at the replay's end. */
export interface FirmLine {
  firmId: string;
  name: string;
  start: number;
  days: Array<{ day: string; balance: number }>;
  end: number;
  low: number;
  /** Hours spent below zero within the replay. */
  hoursBelowZero: number;
  /** Pay held back and not yet released at the end. */
  held: number;
}

/** What one award rule crossed with one pay rule would have done since `since`. */
export interface RuleResult {
  award: AwardRuleId;
  pay: PayRuleId;
  /** What the city paid firms for work (advances, pay, releases, less takebacks). */
  spend: number;
  /** Pay held back and not yet released at the end. */
  held: number;
  /** The value delivered: V of merges that held, plus p x V for work that never ran. */
  value: number;
  rounds: number;
  roundsAwarded: number;
  jobs: number;
  jobsAwarded: number;
  /** Awards whose winner is not the agent that really did the work: their outcome is expected, not seen. */
  counterfactual: number;
  lowPrices: { q1: number; median: number; q3: number; iqr: number } | null;
  /** The low-tier IQR per local day, for convergence. */
  lowByDay: Array<{ day: string; n: number; iqr: number | null; median: number | null }>;
  /** Awards with EV at or below zero at the price paid, or to a chance more than 0.2 below a rival's within 1.5 EV. */
  badValue: number;
  /** Awards paid below the firm's own expected cost. */
  belowCost: number;
  /** Of awards whose work really ran: how many cost more than the estimate's 80th percentile, and the mean miss of the estimate's mean. */
  estimate: { n: number; overP80: number; meanAbs: number };
  firms: FirmLine[];
}

/** The tier proposals (spec 3.4), shown only with `pricingHints` on. */
export interface TierProposal {
  tier: 'low' | 'normal' | 'high';
  value: number;
  runs: number;
  cost: { p25: number; p50: number; p75: number } | null;
  clearing: number | null;
  mergeRate: number | null;
  dismissRate: number | null;
  merges: number;
  /** The value at which work at the tier's 80th-percentile run cost, asked at cost, breaks even for the city at his merge rate. */
  breakEven: number | null;
  /** The break-even rounded up to 5: the lowest default at which most of the tier's work clears; null until MIN_PROPOSAL_MERGES merges. */
  suggested: number | null;
  why: string;
}

/** Merges on a tier before a suggested value is shown (spec 3.4: no change before 30 more merges). */
export const MIN_PROPOSAL_MERGES = 30;

export interface EconomyOptionsView {
  since: string;
  end: string;
  /** How the estimator did on runs it had not seen (held out by time), one weight for every level (before Dec 5) against one per level. */
  estimator: { before: { n: number; mae: number; meanBias: number; coverage: number }; after: { n: number; mae: number; meanBias: number; coverage: number } } | null;
  results: RuleResult[];
  /** The tier proposals, present only with the setting on. */
  proposals: TierProposal[] | null;
  /** When the engine counted it. */
  at: string;
}

/** A rule pair's key, "today/today". */
export function ruleKey(award: AwardRuleId, pay: PayRuleId): string {
  return `${award}/${pay}`;
}
