/**
 * Tier values shown, never applied (spec 2026-12-03, section 3.4; Stage 8):
 * the tier proposals, a job's size within its tier, and the underpriced
 * flag. All three are read only with `pricingHints` on in Settings (off by
 * default): nothing here changes a job's value, a price or the award. Value
 * stays Connor's (spec section 17).
 */
import { FAILURE_ATTEMPT_SHARE, REVIEWER_SHARE } from '../../shared/market-rules.js';
import { MIN_PROPOSAL_MERGES, type TierProposal } from '../../shared/economy.js';
import type { Job, PricingHint, Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getSettings } from '../settings.js';
import { cityFailureCost, eligibleAgents, expectedCost, guardRecord, reviewCost } from './bids.js';
import { liveEstimator, runCosts, type Estimator, type RunCost } from './cost-estimate.js';

const TIERS: Tier[] = ['low', 'normal', 'high'];
/** The window the clearing price is the median of. */
export const CLEARING_DAYS = 14;

const cents = (x: number): number => Math.round(x * 100) / 100;

/** Whether Connor has turned the hints on. */
export function pricingHintsOn(): boolean {
  return getSettings().pricingHints === true;
}

function quantile(xs: readonly number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/**
 * The value at which an award just breaks even for the city:
 * p V - P - (1 - p)(R + (REVIEWER_SHARE + FAILURE_ATTEMPT_SHARE) V) = 0, at
 * price P, pass rate p and review cost R. Null when p is too low for any
 * value to break even.
 */
export function breakEvenValue(price: number, p: number, review: number): number | null {
  const share = REVIEWER_SHARE + FAILURE_ATTEMPT_SHARE;
  const denom = p - (1 - p) * share;
  if (!(denom > 0)) return null;
  return cents((price + (1 - p) * review) / denom);
}

/** The proposals for each tier, as of `now` (an ISO time), read from the open database. */
export function tierProposals(now: string, runs: readonly RunCost[] = runCosts()): TierProposal[] {
  const db = openDb();
  const from = new Date(Date.parse(now) - CLEARING_DAYS * 86_400_000).toISOString();
  const review = reviewCost(now).credits;
  const values = db.prepare("SELECT json_extract(json, '$.tier') AS tier, json_extract(json, '$.value') AS value FROM jobs").all() as Array<{ tier: Tier; value: number }>;
  return TIERS.map((tier) => {
    const costs = runs.filter((r) => r.tier === tier).map((r) => r.credits);
    const prices = (db.prepare("SELECT json_extract(json, '$.chosen.price') AS price FROM ledger WHERE kind = 'job.awarded' AND at >= ? AND at <= ? AND json_extract(json, '$.tier') = ? AND json_extract(json, '$.chosen.price') IS NOT NULL").all(from, now, tier) as Array<{ price: number }>).map((r) => Number(r.price));
    const rec = db
      .prepare(
        `SELECT COUNT(*) AS runs, COALESCE(SUM(CASE WHEN json_extract(r.json, '$.outcome') = 'merged' THEN 1 ELSE 0 END), 0) AS merges
         FROM runs r JOIN jobs j ON j.id = r.job_id
         WHERE r.stage = 'done' AND json_extract(r.json, '$.outcome') IS NOT NULL AND json_extract(j.json, '$.tier') = ?
           AND json_extract(r.json, '$.outcome') NOT IN ('crashed', 'killed') AND json_extract(r.json, '$.engineFault') IS NOT 1`,
      )
      .get(tier) as { runs: number; merges: number };
    const jobs = db.prepare("SELECT status, json_extract(json, '$.withdrawnBy') AS by FROM jobs WHERE json_extract(json, '$.tier') = ? AND status != 'proposed'").all(tier) as Array<{ status: string; by: string | null }>;
    const dismissed = jobs.filter((j) => j.status === 'withdrawn' && j.by === 'him').length;
    const tierValues = values.filter((v) => v.tier === tier).map((v) => Number(v.value));
    const value = tierValues.length ? quantile(tierValues, 0.5) : 0;
    const runsN = Number(rec.runs);
    const merges = Number(rec.merges);
    const mergeRate = runsN ? merges / runsN : null;
    const clearing = prices.length ? cents(quantile(prices, 0.5)) : null;
    // The floor: the value at which work at the tier's 80th-percentile run cost, asked at cost, still clears at his merge rate.
    const p80 = costs.length ? quantile(costs, 0.8) : null;
    const be = p80 !== null && mergeRate !== null ? breakEvenValue(p80, mergeRate, review) : null;
    const clearBe = clearing !== null && mergeRate !== null ? breakEvenValue(clearing, mergeRate, review) : null;
    const suggested = be !== null && merges >= MIN_PROPOSAL_MERGES ? Math.max(5, Math.ceil(be / 5) * 5) : null;
    const cost = costs.length ? { p25: cents(quantile(costs, 0.25)), p50: cents(quantile(costs, 0.5)), p75: cents(quantile(costs, 0.75)) } : null;
    const parts: string[] = [];
    parts.push(cost ? `runs cost ${cost.p25} to ${cost.p75} credits (median ${cost.p50}) over ${costs.length}` : 'no finished runs yet');
    if (clearing !== null) parts.push(`awards cleared at a median of ${clearing} over the last ${CLEARING_DAYS} days (${prices.length})`);
    if (mergeRate !== null) parts.push(`${merges} of ${runsN} finished runs merged`);
    if (jobs.length) parts.push(`you dismissed ${dismissed} of ${jobs.length} jobs`);
    if (be !== null) parts.push(`work asked at its cost clears from a value of ${be} (at the tier's 80th-percentile cost of ${cents(p80!)})`);
    if (clearBe !== null) parts.push(`at today's clearing price it clears from ${clearBe}`);
    parts.push(suggested !== null ? `lowest value that clears: ${suggested}, against ${value} today; what a job is worth to you is still yours to set` : `no suggestion before ${MIN_PROPOSAL_MERGES} merges on the tier (${merges} so far)`);
    return {
      tier,
      value,
      runs: costs.length,
      cost,
      clearing,
      mergeRate: mergeRate === null ? null : cents(mergeRate),
      dismissRate: jobs.length ? cents(dismissed / jobs.length) : null,
      merges,
      breakEven: be,
      suggested,
      why: `${parts.join('; ')}.`,
    };
  });
}

/**
 * A job's place within its tier and whether it is likely to clear (spec 3.4):
 * the likeliest winner is the eligible agent with the best record on the tier
 * (the guard's pass rate, its own runs over its starting record); its cost
 * estimate's median against the tier's finished runs makes the size (under
 * the 33rd percentile small, over the 67th large), and the job is flagged
 * underpriced when V x its chance is below its 80th-percentile cost plus
 * (1 - p) x what a failure costs the city. Null with no eligible agent or no
 * runs to estimate from.
 */
export function pricingHint(j: Job, est: Estimator | null = liveEstimator(), runs: readonly RunCost[] | null = null): PricingHint | null {
  const agents = eligibleAgents(j);
  if (agents.length === 0 || !est) return null;
  const scored = agents.map((a) => ({ a, g: guardRecord(a.id, j.tier) })).sort((x, y) => y.g.rate - x.g.rate || x.a.id.localeCompare(y.a.id));
  const best = scored.find((s) => s.g.ok) ?? scored[0];
  const cost = expectedCost(j, { firmId: best.a.firmId, agentId: best.a.id, plan: '', price: j.value, confidence: 0 }, est, best.a.model);
  if (!cost.estimate) return null;
  const tierCosts = (runs ?? runCosts()).filter((r) => r.tier === j.tier).map((r) => r.credits);
  const lo = tierCosts.length ? quantile(tierCosts, 1 / 3) : cost.estimate.p50;
  const hi = tierCosts.length ? quantile(tierCosts, 2 / 3) : cost.estimate.p50;
  const size = cost.estimate.p50 < lo ? 'small' : cost.estimate.p50 > hi ? 'large' : 'medium';
  const p = best.g.rate;
  const F = cityFailureCost(j).credits;
  const need = cost.estimate.p80 + (1 - p) * F;
  const worth = j.value * p;
  return {
    size,
    p50: cost.estimate.p50,
    p80: cost.estimate.p80,
    agentId: best.a.id,
    p: cents(p),
    underpriced: worth < need,
    why:
      worth < need
        ? `Unlikely to clear at this value: the likeliest winner's ${Math.round(p * 100)}% chance makes it worth ${cents(worth)} to the city, below its cost of up to ${cents(cost.estimate.p80)} and ${cents((1 - p) * F)} for the chance of a failure.`
        : `A ${size} ${j.tier} job: the likeliest winner's work should cost about ${cost.estimate.p50} credits (up to ${cost.estimate.p80}).`,
  };
}

