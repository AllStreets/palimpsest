/**
 * The market's rules as pure functions and constants: tiers, the award, the
 * reputation score and era, firm money and the job transition table. Shared
 * by the engine and the UI; imports nothing from engine/.
 */
import type { Agent, BudgetWindow, CheckResult, Era, Job, JobStatus, ModelRef, Repo, RepoChecks, Reputation, Run, Settings, Tier } from './types.js';

/**
 * Credits as every screen and sentence sets them (Phase 5 audit): a
 * thousands comma, a whole number bare, anything else to the cent, and a
 * true minus. Never three places, never a minus on nothing.
 */
export function creditsText(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const cents = Math.round(n * 100);
  if (cents === 0) return '0';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const part = abs % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '−' : ''}${grouped}${part === 0 ? '' : `.${String(part).padStart(2, '0')}`}`;
}

/**
 * Credits in a column of figures (the books, a ledger, a balance column):
 * the same comma and true minus as creditsText, but always two places, so
 * the points stand in one line down the column.
 */
export function creditsFixed(n: number): string {
  if (!Number.isFinite(n)) return '0.00';
  const cents = Math.round(n * 100);
  const abs = Math.abs(cents);
  const grouped = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '−' : ''}${grouped}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * How much of a plan window stands used now, the one figure the brief,
 * Settings and the treasury all show: the larger of his last reading and
 * the estimate (the reading plus what the city spent since), whole. Null
 * when nothing has read the window and nothing has been spent in it.
 */
export function windowNowPct(w: Pick<BudgetWindow, 'usedPct' | 'estimatedPct'>): number | null {
  if (w.usedPct === null && w.estimatedPct <= 0) return null;
  return Math.round(Math.max(w.estimatedPct, w.usedPct ?? 0));
}

/** A job's value (the bid ceiling) by tier, in credits (ruling 3). */
export const TIER_VALUE: Record<Tier, number> = { low: 20, normal: 60, high: 150 };

/** The three issue labels that post a job: normal, low and high. */
export function TIER_LABELS(base = 'palimpsest'): [string, string, string] {
  return [base, `${base}:low`, `${base}:high`];
}

const TIER_ORDER: Tier[] = ['low', 'normal', 'high'];

/** The job's tier from an issue's labels: null when it carries no tier label; with more than one, the highest wins. */
export function tierFromLabels(labels: string[], base = 'palimpsest'): Tier | null {
  const [normal, low, high] = TIER_LABELS(base);
  let best = -1;
  for (const label of labels) {
    const tier: Tier | null = label === high ? 'high' : label === normal ? 'normal' : label === low ? 'low' : null;
    if (tier) best = Math.max(best, TIER_ORDER.indexOf(tier));
  }
  return best < 0 ? null : TIER_ORDER[best];
}

/** The overclaim an agent without a record of its own is charged (ruling 4); a firm with no resolved bids shows it too. */
export const NEW_AGENT_OVERCLAIM = 0.15;
/** How many of an agent's (or a firm's) most recent resolved bids its overclaim is measured over. */
export const OVERCLAIM_WINDOW = 20;
/**
 * How many resolved bids' worth the new agent overclaim counts for in an
 * agent's own overclaim, until it has OVERCLAIM_WINDOW of its own (Dec 1):
 * the record moves the trim one bid at a time, never all at once.
 */
export const OWN_RECORD_WEIGHT = 3;

export const START_BALANCE = 300;
export const HIRE_FEE = 80;
export const REVIEWER_SHARE = 0.05;
/** The share of its bid a firm is paid when its work passes inspection and ships; the rest comes at merge (Dec 1). */
export const ADVANCE_SHARE = 0.5;
export const MAX_ATTEMPTS = 2;
/** Dollars of Anthropic API spend to credits, for the firm's books (ruling 18). */
export const CREDITS_PER_USD = 20;
/** Continuous hours below zero before a firm is bankrupt (ruling 6). */
export const BANKRUPT_HOURS = 72;
/**
 * The bench (economy change D): a firm at or below this many credits places
 * no bids until its balance is back above it. It still earns review pay, the
 * city pays it STIPEND credits a local day, and its 72-hour clock is paused.
 */
export const BENCH_AT = -150;
/** What the city pays a benched firm, once per local day (economy change D). */
export const STIPEND = 15;

/** Whether an active firm is benched: at or below BENCH_AT. */
export function benched(f: { balance: number; status: 'active' | 'bankrupt' | 'dissolved' }): boolean {
  return f.status === 'active' && f.balance <= BENCH_AT;
}

/**
 * How long a job waits before its next round of bids after rounds in a row
 * that awarded nothing (the economy change of Nov 19): the first wait, which
 * doubles with each such round, and the longest it can grow to.
 */
export const BID_COOL_OFF = { firstMs: 10 * 60_000, capMs: 24 * 3600_000 } as const;

/** The wait after `rounds` rounds in a row with no award: 10 min x 2^(rounds - 1), at most 24 hours. */
export function coolOffMs(rounds: number): number {
  const k = Math.max(1, Math.floor(Number.isFinite(rounds) ? rounds : 1));
  return Math.min(BID_COOL_OFF.capMs, BID_COOL_OFF.firstMs * 2 ** Math.min(k - 1, 32));
}

/** Rounds away floating point noise (0.9 * 0.8 is 0.7200000000000001), so the books show the numbers people expect. */
function tidy(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/**
 * What a bid's plan call reads, as one string (Dec 1). An agent that bid on a
 * job before, with this the same, bids that plan, price and confidence again
 * with no plan call and pays nothing for it; its calibrated pass probability
 * and EV are worked out fresh each round. It is the job's repo, title, body,
 * scope, acceptance, tier and value, the repo summary, and the agent's model,
 * persona, instructions, workflow and how many firm examples it reads, and
 * the repo's lessons when it has any (a new lesson buys a new plan). If the
 * budget holds its model, a kept plan sits out as a fresh one would. His edit of the job or the school
 * changing the agent buys a new plan. The firm's merged examples are left
 * out, so one merge elsewhere does not buy every open job a new plan.
 */
export function planInput(
  job: Pick<Job, 'repo' | 'title' | 'body' | 'scope' | 'acceptance' | 'tier' | 'value'>,
  agent: Pick<Agent, 'model' | 'persona' | 'instructions' | 'workflow' | 'memory'>,
  repoSummary: string,
  lessons: readonly string[] = [],
): string {
  const read = [job.repo, job.title, job.body, job.scope, job.acceptance, job.tier, job.value, repoSummary, agent.model, agent.persona, agent.instructions ?? null, agent.workflow, agent.memory?.examples ?? 0];
  // The repo's lessons only when it has any, so a plan kept on a repo with none still matches.
  return JSON.stringify(lessons.length ? [...read, [...lessons]] : read);
}

/** The calibrated pass probability: stated confidence discounted by the bidding agent's overclaim. */
export function calibrated(confidence: number, overclaim: number): number {
  return tidy(clamp01(confidence) * (1 - clamp01(overclaim)));
}

/**
 * Expected value of a bid to the city (Dec 3, spec 3.1): calibrated pass
 * probability times the job's value, minus the price, minus the chance of
 * failing times what a failed attempt costs the city (`failure`, failureCost;
 * zero is the rule before Dec 3).
 */
export function expectedValue(calibratedP: number, value: number, price: number, failure: number = 0): number {
  const f = Number.isFinite(failure) && failure > 0 ? failure : 0;
  return tidy(calibratedP * value - price - (1 - calibratedP) * f);
}

/**
 * The share of the job's value a failed attempt burns (Dec 3, spec 3.1 and
 * the Stage 1 start): a quarter, on any attempt. The last attempt is not
 * charged more: winBar's even-chance rule is its one extra guard, so a
 * last-attempt failure is not counted twice.
 */
export const FAILURE_ATTEMPT_SHARE = 0.25;
/** What one review of a failed run is taken to cost the city when the ledger has none to measure (Dec 3; the live mean was about 1.45). */
export const REVIEW_COST_DEFAULT = 1.5;
/** How many of the latest reviewed runs the measured review cost is the mean of. */
export const REVIEW_COST_WINDOW = 20;

/** What a failed attempt costs the city, and its parts (Dec 3, spec 3.1). */
export interface FailureCost {
  /** The whole cost, F in the award's expected value. */
  credits: number;
  /** The review and judge calls of one inspection, measured from the ledger. */
  review: number;
  /** REVIEWER_SHARE of the job's value, paid to the reviewer's firm. */
  reviewerPay: number;
  /** The attempt the failure uses: FAILURE_ATTEMPT_SHARE of the value. */
  attempt: number;
  /** Whether the job is on its last attempt. */
  lastAttempt: boolean;
}

/**
 * The city's cost of a failed attempt on a job worth `value` (Dec 3, spec
 * 3.1): the review (`reviewCost`, measured from the ledger; REVIEW_COST_DEFAULT
 * when it is not a finite, non-negative number), the reviewer's pay, and the
 * attempt it burns.
 */
export function failureCost(value: number, lastAttempt: boolean, reviewCost: number): FailureCost {
  const review = Number.isFinite(reviewCost) && reviewCost >= 0 ? tidy(reviewCost) : REVIEW_COST_DEFAULT;
  const reviewerPay = tidy(value * REVIEWER_SHARE);
  const attempt = tidy(value * FAILURE_ATTEMPT_SHARE);
  return { credits: tidy(review + reviewerPay + attempt), review, reviewerPay, attempt, lastAttempt };
}

/** What a failure cost is made of, in plain words: "a review of 1.50, the reviewer's pay of 1 and 5 for the attempt it uses". */
export function failureParts(f: FailureCost): string {
  return `a review of ${creditsText(f.review)}, the reviewer's pay of ${creditsText(f.reviewerPay)} and ${creditsText(f.attempt)} for the ${f.lastAttempt ? 'last attempt' : 'attempt'} it uses`;
}

/** A failure cost in plain words: "7.50 (a review of 1.50, the reviewer's pay of 1 and 5 for the attempt it uses)". */
export function failureWords(f: FailureCost): string {
  return `${creditsText(f.credits)} (${failureParts(f)})`;
}

/**
 * Price shading (Dec 1): the least expected value a bid shaded at the award
 * must keep, in credits. A bid whose expected value is not above zero at
 * its asked price is shaded down to the largest whole price that leaves at
 * least this much.
 */
export const SHADE_MARGIN = 0.5;
/** How many of an agent's latest finished runs on a tier its expected cost there is the mean of. */
export const RUN_COST_WINDOW = 10;
/**
 * What the work is taken to cost a firm when neither a trusted appraiser
 * nor the agent's own runs on the tier say: half the tier's value. The real
 * runs have cost about 5 credits on low and normal jobs, so this is high on
 * purpose, and a firm with no record is rarely shaded.
 */
export const DEFAULT_RUN_COST: Record<Tier, number> = { low: 10, normal: 30, high: 75 };

/**
 * The most of its asked price a shaded bid may lose: shading is for a bid
 * just short of break-even. Over the week to Dec 1, shading with no cap
 * would have cut a median of 14 credits and paid a local agent 1 credit for
 * a low job; at 10% it takes only the near-misses.
 */
export const SHADE_MAX_CUT = 0.1;
/** The least pass probability a bid may have to be shaded: an agent more likely to fail than pass is not bought cheap. */
export const SHADE_MIN_P = 0.5;

/** The largest whole price at which p x value - price - (1 - p) x failure is at least SHADE_MARGIN: shading's and the counteroffer's reach. */
function reachOf(p: number, value: number, failure: number): number {
  const f = Number.isFinite(failure) && failure > 0 ? failure : 0;
  return Math.floor(tidy(p * value - (1 - p) * f - SHADE_MARGIN));
}

/** Why a bid is or is not shaded (Dec 1): `price` when it is; else what stopped it, with the price it would have needed (`reach`). */
export type ShadeCheck =
  | { kind: 'positive' }
  | { kind: 'hopeless' }
  | { kind: 'chance'; reach: number }
  | { kind: 'cut'; reach: number }
  | { kind: 'cost'; reach: number }
  | { kind: 'shaded'; price: number };

/**
 * Whether a bid is shaded at the award (Dec 1), and to what. A bid whose
 * expected value at `asked` is above zero is left alone (`positive`).
 * Otherwise its reach is the largest whole price at which p x value -
 * price - (1 - p) x failure (the failure cost, Dec 3) is at least SHADE_MARGIN; under 1 or not below `asked` it is
 * `hopeless`. It is then refused when p is under SHADE_MIN_P (`chance`),
 * when the reach cuts more than SHADE_MAX_CUT of `asked` (`cut`), or when
 * the reach is below `cost()`, the firm's expected cost for the work
 * (`cost`; read last, and only then). Else it is shaded to the reach.
 */
export function shadeCheck(p: number, value: number, asked: number, cost: () => number, failure: number = 0): ShadeCheck {
  if (expectedValue(p, value, asked, failure) > 0) return { kind: 'positive' };
  const reach = reachOf(p, value, failure);
  if (!Number.isFinite(reach) || reach < 1 || reach >= asked) return { kind: 'hopeless' };
  if (p < SHADE_MIN_P) return { kind: 'chance', reach };
  if (asked - reach > tidy(SHADE_MAX_CUT * asked)) return { kind: 'cut', reach };
  if (reach < cost()) return { kind: 'cost', reach };
  return { kind: 'shaded', price: reach };
}

/**
 * The counteroffer (Dec 2): the least pass probability a bidder must have to
 * be offered a price when no bid is worth its own. The same bar as shading:
 * the city does not buy work more likely to fail than pass, however cheap.
 */
export const COUNTER_MIN_P = SHADE_MIN_P;

/** The counteroffer's record guard (Dec 2): how many finished runs on the tier an agent needs before its own pass rate there can keep it from an offer. */
export const COUNTER_MIN_RUNS = 3;
/** The least Laplace-smoothed pass rate on the tier, (merges + 1) / (runs + 2), an agent with COUNTER_MIN_RUNS or more needs to be offered a price. */
export const COUNTER_MIN_RECORD = 0.4;

/** An agent's pass rate on a tier, Laplace-smoothed: (merges + 1) / (runs + 2). */
export function smoothedPassRate(merges: number, runs: number): number {
  return tidy((merges + 1) / (runs + 2));
}

/**
 * Whether an agent's own record on the job's tier lets the city make it a
 * counteroffer (Dec 2): with fewer than COUNTER_MIN_RUNS finished runs there
 * it is not judged by its record (the chance bar alone holds); with more, its
 * smoothed pass rate must be at least COUNTER_MIN_RECORD. Wren at 0 merged of
 * 3 is at 0.2 and is not offered; Oskar at 1 of 3 is at 0.4 and is.
 */
export function counterRecordOk(merges: number, runs: number, prior: RecordPrior | null = null): boolean {
  return guardRate(merges, runs, prior).ok;
}

/** How many runs' worth a new agent's starting record counts for in the record guard (Dec 3, spec 3.2). */
export const RECORD_PRIOR_WEIGHT = 3;

/** A starting record (Dec 3, spec 3.2): the finished runs on the tier, and their merges, of the agent's model (or, for a graduate, its parent). */
export interface RecordPrior {
  merges: number;
  runs: number;
}

/**
 * The record guard's pass rate for an agent on a tier (Dec 3, spec 3.2).
 * With a prior (its model's or its parent's record on the tier, with at
 * least one run), the agent's own runs are added to RECORD_PRIOR_WEIGHT runs
 * at the prior's pass rate q, (merges + w q + 1) / (runs + w + 2), and it is
 * judged at once: a new agent is no longer judged by its stated chance alone.
 * With none it is Dec 2's smoothed rate, judged from COUNTER_MIN_RUNS runs of
 * its own. `ok` is whether it may win or be offered a price.
 */
export function guardRate(merges: number, runs: number, prior: RecordPrior | null): { rate: number; judged: boolean; ok: boolean } {
  const usable = prior !== null && Number.isFinite(prior.runs) && prior.runs > 0;
  const q = usable ? Math.min(1, Math.max(0, prior.merges / prior.runs)) : 0;
  const w = usable ? RECORD_PRIOR_WEIGHT : 0;
  const rate = usable ? tidy((merges + w * q + 1) / (runs + w + 2)) : smoothedPassRate(merges, runs);
  const judged = runs + w >= COUNTER_MIN_RUNS;
  return { rate, judged, ok: !judged || rate >= COUNTER_MIN_RECORD };
}

/** What became of a counteroffer to one bid (Dec 2): `accepted` or `declined` at `price` against the firm's `cost`; else why none was made. */
export type CounterOffer =
  | { kind: 'positive' }
  | { kind: 'hopeless' }
  | { kind: 'chance' }
  | { kind: 'declined'; price: number; cost: number }
  | { kind: 'accepted'; price: number; cost: number };

/**
 * The counteroffer (Dec 2). When a round ends with no bid worth its asked
 * price, even after shading, the city offers a bidder the largest whole price
 * that keeps SHADE_MARGIN of expected value at its chance `p` (the same reach
 * as shadeCheck, with no limit on the cut). None is made to a bid already
 * above zero (`positive`), one whose reach is under 1 (`hopeless`), or one
 * under COUNTER_MIN_P (`chance`; its cost is not read). The firm answers by a
 * fixed rule, with no model call: it takes the offer when it covers `cost()`,
 * its expected cost for the work, and declines it otherwise. So the city's
 * expected value at the agreed price is above zero, and the firm is never
 * paid below its cost.
 */
export function counterOffer(p: number, value: number, asked: number, cost: () => number, failure: number = 0): CounterOffer {
  if (expectedValue(p, value, asked, failure) > 0) return { kind: 'positive' };
  const reach = reachOf(p, value, failure);
  if (!Number.isFinite(reach) || reach < 1 || reach >= asked) return { kind: 'hopeless' };
  if (p < COUNTER_MIN_P) return { kind: 'chance' };
  const c = cost();
  return reach >= c ? { kind: 'accepted', price: reach, cost: c } : { kind: 'declined', price: reach, cost: c };
}

/** The price a bid is shaded to at the award, or null when it is not shaded (shadeCheck). */
export function shadedPrice(p: number, value: number, asked: number, cost: number, failure: number = 0): number | null {
  const c = shadeCheck(p, value, asked, () => cost, failure);
  return c.kind === 'shaded' ? c.price : null;
}

/**
 * Mean of (confidence - outcome) over the last OVERCLAIM_WINDOW resolved bids
 * (oldest first, most recent last), clamped to [0, 1]. NEW_AGENT_OVERCLAIM
 * when there are none. A firm's, for its page.
 */
export function overclaimOf(resolved: Array<{ confidence: number; passed: boolean }>): number {
  const recent = resolved.slice(-OVERCLAIM_WINDOW);
  if (recent.length === 0) return NEW_AGENT_OVERCLAIM;
  const sum = recent.reduce((s, r) => s + (r.confidence - (r.passed ? 1 : 0)), 0);
  return tidy(clamp01(sum / recent.length));
}

/**
 * An agent's own overclaim, which the award trims its bids by (Dec 1): with
 * n of its own resolved bids under OVERCLAIM_WINDOW, (n * mean + k *
 * start) / (n + k) with k = OWN_RECORD_WEIGHT, so a new agent starts at
 * `start` (its model's or parent's overclaim since Dec 3, reputation.ts
 * startingOverclaim; NEW_AGENT_OVERCLAIM when neither has a record) and its
 * record takes over one bid at a time;
 * with a full window, overclaimOf of its last OVERCLAIM_WINDOW.
 */
export function agentOverclaimOf(resolved: Array<{ confidence: number; passed: boolean }>, start: number = NEW_AGENT_OVERCLAIM): number {
  const mean = overclaimOf(resolved);
  const n = Math.min(resolved.length, OVERCLAIM_WINDOW);
  if (n >= OVERCLAIM_WINDOW) return mean;
  const prior = Number.isFinite(start) ? clamp01(start) : NEW_AGENT_OVERCLAIM;
  return tidy((n * mean + OWN_RECORD_WEIGHT * prior) / (n + OWN_RECORD_WEIGHT));
}

/** score = 0.5 * passRate + 0.3 * (1 - brier) + 0.2 * durability, each unknown term at 0.5 (ruling 5). */
export function reputationScore(r: Pick<Reputation, 'passRateAll' | 'brier' | 'durability'>): number {
  const pass = r.passRateAll ?? 0.5;
  const calibration = r.brier === null ? 0.5 : 1 - r.brier;
  const durability = r.durability ?? 0.5;
  return tidy(0.5 * pass + 0.3 * calibration + 0.2 * durability);
}

export const ERA_ORDER: Era[] = ['stone', 'brick', 'glass', 'titanium', 'scifi'];
/** Lower bound of each era's half-open score range: [0, 0.35) stone ... [0.8, 1] scifi. */
const ERA_FLOORS: Array<[number, Era]> = [
  [0.8, 'scifi'],
  [0.65, 'titanium'],
  [0.5, 'glass'],
  [0.35, 'brick'],
  [0, 'stone'],
];

/** The era a score earns, on half-open ranges, capped at the agent's capability era. */
export function eraForScore(score: number, capability: Era): Era {
  const earned = ERA_FLOORS.find(([min]) => score >= min)?.[1] ?? 'stone';
  return ERA_ORDER.indexOf(earned) <= ERA_ORDER.indexOf(capability) ? earned : capability;
}

/** True once a firm has been negative continuously for BANKRUPT_HOURS. */
export function isBankrupt(negativeSince: string | null, now: number | Date = Date.now(), benchedSince: string | null = null): boolean {
  // On the bench the clock is paused, so a benched firm is never bankrupt (economy change D).
  if (!negativeSince || benchedSince) return false;
  const t = typeof now === 'number' ? now : now.getTime();
  return t - Date.parse(negativeSince) >= BANKRUPT_HOURS * 3600_000;
}

/** A dark tower's sale price in credits. */
export function salePrice(floors: number): number {
  return 2 * floors + 20;
}

/** Hiring needs an active firm, a balance above 400, more open jobs than idle agents and fewer than four towers in the quarter. */
export function canHire(balance: number, openJobs: number, idleAgents: number, towers: number, status: 'active' | 'bankrupt' | 'dissolved'): boolean {
  return status === 'active' && balance > 400 && openJobs > idleAgents && towers < 4;
}

/** The market fields a repo starts with, also filled in for rows written before Phase 2. */
export function repoMarketDefaults(): Pick<Repo, 'market' | 'label' | 'checks' | 'halted' | 'strikes' | 'joinedAt' | 'auditedAt'> {
  return { market: false, label: 'palimpsest', checks: null, halted: null, strikes: 0, joinedAt: null, auditedAt: null };
}

/** The registries a job may reach while it installs and works, by the repo's ecosystems (ruling 21). */
export const REGISTRY_HOSTS: Record<'npm' | 'python' | 'rust' | 'go', string[]> = {
  // yarn 1 resolves and fetches from registry.yarnpkg.com (its default, and every yarn.lock's URLs): npm's registry by its other name.
  npm: ['registry.npmjs.org', 'registry.yarnpkg.com'],
  python: ['pypi.org', 'files.pythonhosted.org'],
  rust: ['index.crates.io', 'static.crates.io', 'crates.io'],
  go: ['proxy.golang.org', 'sum.golang.org'],
};

type Ecosystem = keyof typeof REGISTRY_HOSTS;

/** The package managers an install command runs, as words of the command (never part of a path or another name), by ecosystem. */
const INSTALL_TOOLS: Array<[Ecosystem, RegExp]> = [
  ['npm', /(?:^|[\s;&|(])(?:npm|npx|pnpm|yarn)\s/],
  ['python', /(?:^|[\s;&|(/])(?:pip3?|uv|poetry|pipenv)\s/],
  ['rust', /(?:^|[\s;&|(])cargo\s/],
  ['go', /(?:^|[\s;&|(])go\s+(?:mod|get|install)\b/],
];

/** The ecosystems an install command names by its package managers (`npm ci --prefix web` is npm), in REGISTRY_HOSTS order. */
export function installEcosystems(command: string | null | undefined): Ecosystem[] {
  if (!command) return [];
  return INSTALL_TOOLS.filter(([, re]) => re.test(command)).map(([e]) => e);
}

/**
 * The ecosystems a repo's runs open registries for: the ones detected from
 * its lockfiles, then any its install command names. An install he set by
 * hand on a repo with no lockfile at its root (vc-analyst-dashboard's
 * `npm ci --prefix backend`, Dec 3) detected none, and its install was
 * stopped at registry.npmjs.org three times.
 */
export function checksEcosystems(checks: Pick<RepoChecks, 'install' | 'ecosystems'> | null | undefined): Ecosystem[] {
  return [...new Set([...(checks?.ecosystems ?? []), ...installEcosystems(checks?.install)])];
}

/** Dependabot's ecosystems (a dependency job's `dependency.ecosystem`) as the registries' ecosystems; Actions updates need none. */
const DEPENDABOT_ECOSYSTEMS: ReadonlyMap<string, Ecosystem> = new Map<string, Ecosystem>([
  ['npm_and_yarn', 'npm'],
  ['bun', 'npm'],
  ['pip', 'python'],
  ['uv', 'python'],
  ['cargo', 'rust'],
  ['gomod', 'go'],
]);

/**
 * The ecosystems a run opens registries for: the repo's (checksEcosystems),
 * then a dependency job's own. A Python repo with an npm site in /site
 * (ONEXUS-Agents, Dec 3) opened only PyPI, so its runs on the site's
 * Dependabot updates could never reach registry.npmjs.org to regenerate
 * site/pnpm-lock.yaml.
 */
export function runEcosystems(checks: Pick<RepoChecks, 'install' | 'ecosystems'> | null | undefined, job: Pick<Job, 'dependency'> | null | undefined): Ecosystem[] {
  // A Map: the ecosystem comes from a branch name, and `constructor` must never find an inherited property.
  const own = job?.dependency ? DEPENDABOT_ECOSYSTEMS.get(job.dependency.ecosystem) : undefined;
  return [...new Set([...checksEcosystems(checks), ...(own ? [own] : [])])];
}

/** Why push mode cannot be on (ruling 23). */
export const PUSH_MODE_NEEDS = 'Push mode needs both a test command and a build command on this repo.';

/** Push mode needs both a test and a build command: null when the checks have both, else the reason. Shared by the engine's gate and the Repos page. */
export function pushModeRefusal(checks: Pick<RepoChecks, 'test' | 'build'> | null): string | null {
  return checks?.test && checks.build ? null : PUSH_MODE_NEEDS;
}

/** How long a protected default branch is remembered before push mode tries a direct push once more (ship.ts). */
export const PROTECTED_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** Wall time one check may take when the repo has no baseline to size it from (the broker's own cap; checks.ts). */
export const CHECK_MS = 15 * 60_000;
/** A check may take this many times as long as the same check took at the repo's baseline (checks.ts checkCapMs). */
export const CHECK_CAP_FACTOR = 2.5;
/** The longest any one check may take, however slow its baseline was. */
export const CHECK_MAX_MS = 40 * 60_000;

/** Every move a job may make. Anything not listed is refused. */
export const LEGAL_MOVES: Record<JobStatus, JobStatus[]> = {
  proposed: ['open', 'withdrawn'],
  open: ['bidding', 'withdrawn', 'halted'],
  bidding: ['awarded', 'open', 'withdrawn', 'halted'], // open: no positive bid this window
  awarded: ['running', 'open', 'failed', 'withdrawn', 'halted'], // open: killed before it started; failed: crashed in preparing or installing
  running: ['inspecting', 'open', 'failed', 'withdrawn', 'halted'], // open: killed (no attempt); failed: crashed or capped
  inspecting: ['shipping', 'failed', 'open', 'withdrawn', 'halted'], // open: killed mid-inspection
  shipping: ['waiting', 'merged', 'failed', 'open', 'halted'], // open: back on the board with no scar
  waiting: ['merged', 'closed', 'withdrawn', 'halted'],
  failed: ['open'], // only while attempts < MAX_ATTEMPTS
  halted: ['open', 'waiting', 'withdrawn'], // resume: back to waiting if halted from waiting (PR still open), else open (ruling 30)
  merged: [],
  closed: [],
  withdrawn: [],
};

export function legalMove(from: JobStatus, to: JobStatus): boolean {
  return LEGAL_MOVES[from]?.includes(to) ?? false;
}

/**
 * Whether a job's round takes an answer at `at`: the job is bidding and its
 * window has not closed. A bid outside it (after the close, on a job awarded
 * or reopened) is refused, so a round never reads as closing while its bids
 * still climb.
 */
export function roundOpen(j: Pick<Job, 'status' | 'bidsCloseAt'> | null | undefined, at: number): boolean {
  if (!j || j.status !== 'bidding' || !j.bidsCloseAt) return false;
  const close = Date.parse(j.bidsCloseAt);
  return Number.isFinite(close) && at < close;
}

// ---------------------------------------------------------------- Phase 3: the audit, the brief, milestones and the tour

/** Credits an audit is assumed to cost when it takes its lease (Phase 3 ruling 5). */
export const AUDIT_ESTIMATE = 20;
/** The most findings one audit keeps, and the most evidence lines per finding (ruling 15). */
export const AUDIT_MAX_FINDINGS = 60;
export const AUDIT_MAX_EVIDENCE = 3;
/** The longest each string of the audit's answer may be, in characters. */
export const AUDIT_TEXT_CAPS = { claim: 400, note: 300, title: 120, body: 4000 } as const;
/** How much README and docs text the prompt carries, in characters, by the model's kind (ruling 1). */
export const AUDIT_READ_CAPS = { claude: 200_000, local: 24_000 } as const;
/** The most characters one tool result may carry to a local model. */
export const AUDIT_LOCAL_RESULT = 8_000;
/** The audit session's turn and wall caps, by the model's kind. */
export const AUDIT_CAPS = { claude: { maxTurns: 60, maxMinutes: 25 }, local: { maxTurns: 40, maxMinutes: 25 } } as const;
/** Days without a floor before a repo is quiet; the first merge after lights it for LIGHTS_DAYS (decision 4). */
export const QUIET_DAYS = 90;
export const LIGHTS_DAYS = 7;
/** A firm's first PR keeps its ribbon until this many days after it merges. */
export const RIBBON_DAYS = 7;
/** The week tour: at most eight stops, six seconds each, four to glide between, three at the exchange each end; fewer than two stops is no tour (ruling 12). */
export const TOUR = { maxStops: 8, dwell: 6, glide: 4, exchange: 3, minStops: 2 } as const;

/** The harness proposal's key on a repo. */
export function HARNESS_KEY(repo: string): string {
  return `${repo}#harness`;
}

/**
 * SHA-1 in plain JavaScript, so the key is the same in the engine and the
 * app (shared/ runs in the browser, where node:crypto is not available).
 */
function sha1Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30) >>> 0;
      b = a;
      a = t;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('');
}

/** The claim as the key hashes it: lower case, one space between words, trimmed. */
export function normaliseClaim(claim: string): string {
  return claim.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** A proposal's key: `<repo>#<sha1 of the normalised claim>[:12]` (ruling 4). The key carries nothing of the claim itself. */
export function proposalKey(repo: string, claim: string): string {
  return `${repo}#${sha1Hex(normaliseClaim(claim)).slice(0, 12)}`;
}

/**
 * The five-hour cap that holds on `day` (YYYY-MM-DD, local): today's limit
 * when he set one for that day, clamped to [5, hardStopPct - 5] and allowed
 * above `dayCapPct`, else `dayCapPct` (ruling 10, decision 7).
 */
export function todayCap(settings: Pick<Settings, 'dayCapPct' | 'hardStopPct' | 'todayCapPct'>, day: string): number {
  const t = settings.todayCapPct;
  if (!t || t.day !== day || typeof t.pct !== 'number' || !Number.isFinite(t.pct)) return settings.dayCapPct;
  const ceiling = Math.max(5, settings.hardStopPct - 5);
  return Math.min(ceiling, Math.max(5, t.pct));
}

/**
 * The parameter tag of an Ollama model name, in billions: `qwen3-coder:30b-a3b`
 * is 30, `qwen2.5-coder:7b` is 7, `qwen3:1.7b` is 1.7, `mixtral:8x7b` is 56 (a mixture
 * loads every expert, so the product is its weight), a name without a tag is 0.
 * The first tag after the colon (or in the name) counts; an `a3b` active-parameter
 * tag does not outrank the total.
 */
export function localSize(name: string): number {
  const tag = name.toLowerCase().split(':')[1] ?? name.toLowerCase();
  // `30b`, `1.7b`, and a mixture's `8x7b`, which loads every expert and so weighs their product.
  const re = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)(?:x(\d+(?:\.\d+)?))?b(?=$|[^a-z0-9])/;
  const m = re.exec(tag) ?? re.exec(name.toLowerCase());
  if (!m) return 0;
  return m[2] === undefined ? Number(m[1]) : Number(m[1]) * Number(m[2]);
}

// ---------------------------------------------------------------- scope globs

/** Paths no job may change, whatever its scope; the audit drops them from a proposal's scope too. */
export const DENY_SCOPE = ['.github/workflows/**', '.env', '.env.*', '**/*.pem', '**/*.key', '**/id_rsa*', '.claude/**', '.git/**'];

/** A glob as a whole-path regex: `**` crosses folders (dot folders too), `*` and `?` stay in one, `{a,b}` alternates. */
export function globRegex(glob: string): RegExp {
  let re = '';
  let i = 0;
  let depth = 0;
  const g = glob.replace(/^\.\//, '').replace(/^\/+/, '');
  while (i < g.length) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        const slashAfter = g[i + 2] === '/';
        const atStart = i === 0 || g[i - 1] === '/';
        if (atStart && slashAfter) {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
        continue;
      }
      re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') {
      re += '(?:';
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      re += ')';
      depth -= 1;
    } else if (ch === ',' && depth > 0) re += '|';
    else re += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
    i += 1;
  }
  return new RegExp(`^${re}${')'.repeat(depth)}$`);
}

const denyRes = DENY_SCOPE.map((g) => ({ g, re: globRegex(g), anywhere: !g.includes('/') }));

/** The last segment of a slash path (no `node:path`, so the app can import this file). */
function lastSegment(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

/** The deny pattern `path` matches, or null. A pattern without a slash matches the file name at any depth; `.git` and `.claude` folders are out at any depth. */
export function denied(rawPath: string): string | null {
  const path = rawPath.toLowerCase(); // macOS disks ignore case; every pattern is lower case
  const parts = path.split('/');
  if (parts.includes('.git')) return '.git/**';
  if (parts.slice(0, -1).includes('.claude')) return '.claude/**';
  if (parts.slice(0, -1).includes('.env')) return '.env';
  for (const d of denyRes) if (d.re.test(path) || (d.anywhere && d.re.test(lastSegment(path)))) return d.g;
  return null;
}

// ---------------------------------------------------------------- runs under way

/** The pool a model's work draws on: his Claude plan, the Anthropic API on his key, or a local model. */
export type WorkPool = 'claude' | 'local' | 'api';

/**
 * Whether `a` works as a graduate of the Institute (Dec 2): a school agent
 * on an `mlx:grad-` model. It answers in its trained edit form
 * (engine/market/grad-work.ts) and always in the single shape, one pass
 * per run. Every other agent, an `mlx:lora-` or `mlx:base` one included,
 * keeps the tool loop and its own shape.
 */
export function isGraduateWorker(a: Pick<Agent, 'model' | 'lineage'>): boolean {
  return a.lineage?.origin === 'school' && typeof a.model === 'string' && a.model.startsWith('mlx:grad-');
}

export function poolOfModel(model: ModelRef): WorkPool {
  if (model.startsWith('claude:')) return 'claude';
  if (model.startsWith('anthropic:')) return 'api';
  return 'local';
}

/**
 * Whether a review by `model` may be the gate a push-mode merge rests on: a
 * Claude model, on his plan or on the API. A local model's review still opens
 * the PR, but it is not enough for a change to merge itself.
 */
export function claudeReviewed(model: ModelRef | null | undefined): boolean {
  if (!model) return false;
  const pool = poolOfModel(model);
  return pool === 'claude' || pool === 'api';
}

export interface RunsUnderWay {
  total: number;
  claude: number;
  local: number;
  api: number;
}

/**
 * The run stage of an inspection parked for a reviewer: its checks passed and
 * every reviewer who could read the change was turned away for now (a budget
 * pause, the school's hold on the local slot, no slot free). It holds no slot
 * and survives an engine restart; the scheduler takes the review up on the
 * first tick a reviewer can start. Not a run under way: tools/restart-engine.sh
 * does not wait for it.
 */
export const AWAITING_REVIEWER = 'awaiting-reviewer' as const;
/** The longest an inspection waits for a reviewer before it ends inconclusive, as it did before it could wait. */
export const MAX_REVIEW_WAIT_MS = 24 * 60 * 60_000;
/**
 * The least time between two tries at a parked review: a review taken up and
 * turned away again (a reviewer's slot taken between the pick and the call)
 * is not taken up again, re-cloned and re-parked on every tick.
 */
export const REVIEW_RETRY_MS = 10 * 60_000;

/** The job statuses while a run is at work on it: the job board's running section. */
export const LIVE_JOB_STATUSES: JobStatus[] = ['awarded', 'running', 'inspecting', 'shipping'];

/**
 * The runs under way, by pool: every run with no end yet whose job is still
 * live (awarded, running, inspecting or shipping). A run whose PR waits on
 * him keeps no end either, but its job is waiting and nothing works on it.
 * The job board, the run pages and the treasury all count these, so the
 * three screens agree whether a run holds one of the runner's slots (a real
 * run) or not (the sample economy's).
 */
export function runsUnderWay(runs: Array<Pick<Run, 'model' | 'endedAt' | 'jobId'> & Partial<Pick<Run, 'stage'>>>, jobs: Array<Pick<Job, 'id' | 'status'>>): RunsUnderWay {
  const live = new Set(jobs.filter((j) => LIVE_JOB_STATUSES.includes(j.status)).map((j) => j.id));
  const out: RunsUnderWay = { total: 0, claude: 0, local: 0, api: 0 };
  for (const r of runs) {
    // A change parked for a reviewer holds no slot and nothing works on it until a reviewer is free.
    if (r.endedAt !== null || !live.has(r.jobId) || r.stage === AWAITING_REVIEWER) continue;
    out.total++;
    out[poolOfModel(r.model)]++;
  }
  return out;
}

/**
 * The runs under way that hold a slot: a run holds the slot its lease took,
 * so the runs the runner really works on are the slots it holds, pool by
 * pool, never more than the runs on the books. Runs on the books with no
 * lease behind them (the sample economy's) are not at work. The treasury's
 * runs line and its slots line both read this one count.
 */
export function runsHoldingSlots(u: RunsUnderWay, held: { claude: number; local: number; api: number }): RunsUnderWay {
  const claude = Math.min(u.claude, held.claude);
  const local = Math.min(u.local, held.local);
  const api = Math.min(u.api, held.api);
  return { total: claude + local + api, claude, local, api };
}

/** A model reference by shape: a provider, a colon and a name (an Ollama name may carry a tag: `qwen2.5-coder:7b`). */
export const AUDIT_MODEL_SHAPE = /^(?:claude|ollama|anthropic|mlx):(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/;
/** The range the audit's credit cap may take. */
export const AUDIT_CREDITS_RANGE = { lo: 10, hi: 200 } as const;

/**
 * A failed check that never answered: the guard refused it, or it ran out of
 * its time cap. It says nothing about the change, so it is the engine's
 * limit, never the firm's failure (no scar, no attempt, no exclusion).
 */
export function unanswered(c: Pick<CheckResult, 'status' | 'inconclusive'>): boolean {
  return c.status === 'fail' && !!c.inconclusive;
}

/** Dec 3: failed refreshes of a conflicting PR before its row says it needs him (engine/market/pr-update.ts). */
export const UPDATE_MAX_FAILURES = 2;

/** What a waiting PR's row says while the city brings it up to date with the default branch, or once it gave up (no em dashes). */
export function prUpdateWords(state: 'updating' | 'needs-you', defaultBranch: string): string {
  return state === 'updating'
    ? `Out of date with ${defaultBranch}; the city is updating it.`
    : `It conflicts with ${defaultBranch} and the city could not update it after ${UPDATE_MAX_FAILURES} tries: it needs you.`;
}
