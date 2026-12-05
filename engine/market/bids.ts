/**
 * Bidding and the award (Task 12, spec 7.2, rulings 4, 6 and 28).
 *
 * A job opens for bids for `bidWindowSec`. Each eligible agent takes a
 * `plan` lease (its own small queued pool, ruling 28), reads the job with
 * its persona and up to `memory.examples` of its firm's merged job
 * summaries, and answers with a plan, a price in credits and a confidence.
 * The answer is untrusted model output: a plan that is not text, or a price
 * or confidence that is not a finite number, makes the agent sit out; the
 * price is clamped to [1, value] and the confidence to [0.05, 0.99]. The
 * city discounts the confidence by the agent's own overclaim (its firm's
 * record is not charged to a new hire) and awards the
 * highest expected value above zero, ties to the lower price, then the
 * higher calibrated pass probability.
 *
 * Money: a bid costs the firm what its plan calls cost (Dec 1): a call that
 * answered its real usage, at least PLAN_FLOOR on any model; a call that
 * threw or was stopped, or a Claude answer that reported no tokens, PLAN_ESTIMATE on Claude and the API (what it used is
 * unknown), LOCAL_PLAN_FLOOR on a local model. It is written once as a
 * `credits` row of kind `bid` with the firm's id, through budget `charge()`
 * (the Anthropic API backend writes those rows itself, `chargesItself`).
 * `bid.placed` carries `charged: { kind: 'bid', credits, by }` so the
 * treasury (Task 17) never debits the bid a second time.
 *
 * A kept plan (Dec 1): each bid carries `planKey`, a hash of what its plan
 * call read (market-rules planInput). An agent that bid on the job before
 * under the same key, in any round, bids that plan, price and confidence
 * again with no plan call, no lease and no charge (`reusedFrom` names the bid
 * that paid for it), unless the budget holds its model, when it sits out
 * with the same reason a fresh plan call would; its calibrated pass probability, the firm or appraiser
 * estimate and its EV are worked out fresh. His edit of the job, or the
 * school changing the agent, changes the key and buys a new plan.
 *
 * The plan call is told its firm's expected cost (Dec 2): the same
 * `expectedCost` shading and the counteroffer read, with the award rule in
 * plain words, so a price is anchored on cost, not on the job's value. A
 * kept plan that went unawarded in REPRICE_AFTER rounds at one price is
 * priced again with no plan call (cheaper than a new plan): the whole credit
 * that covers that cost, never above what it asked, and only for an agent
 * with merged work on the tier whose record there passes the counteroffer's
 * guard (`repriced` on the bid; later rounds bid the new price).
 *
 * Price shading (Dec 1): at the award, a bid, fresh or kept, whose expected
 * value is not above zero at its asked price is shaded down to the largest
 * whole price that leaves SHADE_MARGIN, if its pass probability is at least
 * SHADE_MIN_P, the cut is no more than SHADE_MAX_CUT of its asked price, and
 * the price is still no lower than the firm's expected cost for the work
 * (`expectedCost`). The shaded bid keeps
 * `askedPrice`; its `price` is what the firm is paid, and the stored bid is
 * rewritten so the treasury, the run and replay read it.
 *
 * The counteroffer (Dec 2): when no bid, shaded or not, is above zero, the
 * city offers the bidders at COUNTER_MIN_P or better, best chance first, the
 * largest whole price that keeps SHADE_MARGIN (market-rules counterOffer).
 * Each firm takes it when it covers `expectedCost` and declines otherwise, by
 * rule, with no model call. An agent with COUNTER_MIN_RUNS or more finished
 * runs on the tier and a smoothed pass rate there under COUNTER_MIN_RECORD is
 * offered nothing (`excluded` in the ledger). The first that takes it wins at that price, stored
 * as a shaded winner is (`askedPrice`, `countered`); `job.awarded` lists every
 * offer under `counteroffers`.
 *
 * The economy fixes of Dec 3 (spec 2026-12-03 sections 3.1 to 3.3):
 * - Every EV counts what a failed attempt costs the city: p x V - price -
 *   (1 - p) x F, F the review spend measured from the ledger, the reviewer's
 *   pay and a share of the job for the attempt it uses (cityFailureCost).
 *   The award, shading, the counteroffer and the plan prompt all use it, and
 *   `job.awarded` records F with the value and attempts it was worked out at.
 * - A new agent starts from its model's record, or its parent's for a
 *   graduate, or, for a model with none, its kind's (the city's local,
 *   Claude or API models; reputation startingPool): its overclaim, and the
 *   record guard's prior worth RECORD_PRIOR_WEIGHT runs (guardRecord).
 * - `expectedCost` reads the city's cost estimator (cost-estimate.ts) in
 *   place of the agent's mean and its Claude model's mean, and each bid
 *   records the estimate it was made against (`costEstimate`).
 *
 * The award rule in force (Dec 5, economy.ts activeRules; the rules are
 * shared/economy.ts's, the ones the economy replay runs):
 * - `today`: everything above, on the prices the agents asked.
 * - `markup-covered`, Connor's choice: before the award, each bid is priced
 *   at its firm's expected cost times one plus its agent's markup m, never
 *   below 1/p - 1, the markup at which its merges pay for its failures
 *   (markupRound). An agent's m starts from the markup its first ask after
 *   the switch shows over its cost; a win adds 0.05, a round lost to a lower
 *   price cuts a fifth (markupSettle). The award then runs as today's on
 *   those prices (shading, the counteroffer, the record guard), and
 *   `job.awarded` keeps every agent's m under `economy.markups`.
 * - `second-price-at-cost`: each bid asks its expected cost; the highest EV
 *   above zero wins and is paid the price at which its EV matches the
 *   runner-up's (shared secondPrice), with the record guard; no shading and
 *   no counteroffer.
 * A bid the rule priced keeps what its agent asked under `priced`.
 *
 * Storage: each bid, and each agent that sat out, is a row in `bids` keyed
 * to the job and to the round (the window's `bidsCloseAt`), so a job that
 * reopens starts its next round clean.
 *
 * Examples come from the ledger: a job is the firm's when its latest
 * `job.awarded` chose that firm, it is merged when `job.changed` moves it to
 * `merged` (`{ id, to, job: { title } }`), and its summary is the `summary`
 * of the job's last `run.ended` (`{ run: { jobId }, summary }`).
 */
import { createHash, randomUUID } from 'node:crypto';

import { benched, BID_COOL_OFF, COUNTER_MIN_P, denied, MAX_ATTEMPTS, calibrated as calibrate, coolOffMs, COUNTER_MIN_RECORD, counterOffer, creditsText, DEFAULT_RUN_COST, expectedValue, failureCost, failureParts, failureWords, guardRate, planInput, REVIEW_COST_DEFAULT, REVIEW_COST_WINDOW, roundOpen, SHADE_MARGIN, shadeCheck, type FailureCost, type RecordPrior } from '../../shared/market-rules.js';
import type { Agent, Bid, CostSource, FloorSize, Job, Repo, Tier } from '../../shared/types.js';
import { costWords, liveEstimator, type Estimator } from './cost-estimate.js';
import { atCost, awardP, markupRound, markupSettle, secondPrice, type LiveAwardRule, type MarkupBid } from '../../shared/economy.js';
import { activeRules, markupState, type AwardEconomy } from './economy.js';
import { isSourceFile, isTestFile } from '../audit/schema.js';
import { openDb } from '../db.js';
import { emit } from '../events.js';
import { query, record } from '../ledger.js';
import { lessonTexts } from '../repos.js';
import { appraise, appraiseCost } from '../school/hooks.js';
import { getSettings } from '../settings.js';
import { chargesItself } from './anthropic-api.js';
import { acquire, callPaused, charge, creditsFor, PLAN_ESTIMATE, PLAN_FLOOR, planFloor, SPEND_KINDS, unattended } from './budget.js';
import { agent as agentById, firm, isGraduateAgent, listAgents } from './firms.js';
import { job as storedJob, transition } from './jobs.js';
import { EXCHANGE, siteOf, startTrip, whereIs } from './trips.js';
import type { Usage } from './provider.js';
import { providerFor } from './providers.js';
import { agentCalibration, RECORD_PARDONS, reputation, reputationLog, resolvedBids, startingPool, type StartingPool } from './reputation.js';

export const MIN_PRICE = 1;
export const MIN_CONFIDENCE = 0.05;
export const MAX_CONFIDENCE = 0.99;
/** The most examples any agent is shown (Beagle's genome bound). */
export const MAX_EXAMPLES = 8;
/** The longest plan text kept on a bid. */
export const PLAN_MAX = 4000;
/** The longest example summary passed to a plan call. */
const EXAMPLE_MAX = 600;
/** Most plan calls a vote workflow may make for one bid. */
const MAX_VOTES = 7;
/** What an agent whose plan call was queued past the close is told. */
export const NO_SLOT = 'no slot before the window closed';
/** The first wait of a job whose round awarded nothing; each round in a row with no award doubles it, up to a day (coolOffMs). */
export const BID_COOL_OFF_MS = BID_COOL_OFF.firstMs;

const TIER_SIZE: Record<Tier, FloorSize> = { low: 'small', normal: 'medium', high: 'large' };

export interface SatOut {
  jobId: string;
  agentId: string;
  firmId: string;
  reason: string;
  /** How the job's bid list shows it: `sat out: <reason>`. */
  note: string;
  at: string;
}

type Row = { round: string; bid: Bid } | { round: string; satOut: SatOut };

// ---------------------------------------------------------------- storage

function rows(jobId: string, round: string | null): Row[] {
  if (round === null) return [];
  const all = openDb().prepare('SELECT json FROM bids WHERE job_id = ?').all(jobId) as Array<{ json: string }>;
  return all.map((r) => JSON.parse(r.json) as Row).filter((r) => r.round === round);
}

function saveRow(id: string, jobId: string, row: Row): void {
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(id, jobId, JSON.stringify(row));
}

/** The bids and sit-outs of the job's current round, in the order they came in. */
export function bidList(jobId: string): { bids: Bid[]; satOut: SatOut[] } {
  const j = storedJob(jobId);
  const rs = rows(jobId, j?.bidsCloseAt ?? null);
  const bids = rs.flatMap((r) => ('bid' in r ? [r.bid] : [])).sort((a, b) => a.at.localeCompare(b.at));
  const satOut = rs.flatMap((r) => ('satOut' in r ? [r.satOut] : [])).sort((a, b) => a.at.localeCompare(b.at));
  return { bids, satOut };
}

/** The agent's latest bid on the job, from any round, whose plan call read what `planKey` says; null when it has none. */
function keptPlan(jobId: string, agentId: string, planKey: string): Bid | null {
  const all = openDb().prepare('SELECT json FROM bids WHERE job_id = ?').all(jobId) as Array<{ json: string }>;
  let kept: Bid | null = null;
  for (const r of all) {
    const row = JSON.parse(r.json) as Row;
    if (!('bid' in row) || row.bid.agentId !== agentId || row.bid.planKey !== planKey) continue;
    if (!kept || row.bid.at > kept.at) kept = row.bid;
  }
  return kept;
}

/** A bid by id, from any round. */
export function bidById(id: string): Bid | null {
  const row = openDb().prepare('SELECT json FROM bids WHERE id = ?').get(id) as { json: string } | undefined;
  if (!row) return null;
  const r = JSON.parse(row.json) as Row;
  return 'bid' in r ? r.bid : null;
}

// ---------------------------------------------------------------- the window

/** The budget's own reasons for refusing a call (budget.ts `Paused`); `busy` (no free slot) is not one. */
const BUDGET_REASON = /^(stopped|cap|hard|stale|night): /;

/** Whether a sat-out reason is the budget holding the firm out of the round. */
export function heldByBudget(reason: string): boolean {
  return BUDGET_REASON.test(reason);
}

interface CoolState {
  rounds: number;
  until: number | null;
  budgetHeld: boolean;
  /** Empty rounds in a row, held ones included: what a held round's wait grows by. */
  streak: number;
  /** The agents the budget held out of the latest empty round. */
  held: string[];
}

function coolState(jobId: string): CoolState {
  const db = openDb();
  const rows = db
    .prepare(
      `SELECT id, kind, json_extract(json, '$.chosen.id') AS chosen, json_extract(json, '$.coolOffUntil') AS until,
              json_extract(json, '$.at') AS at, json_extract(json, '$.budgetHeld') AS bh, json_extract(json, '$.satOut') AS sat,
              json_extract(json, '$.from') AS f, json_extract(json, '$.to') AS t
       FROM ledger WHERE job_id = ? AND kind IN ('job.awarded', 'job.changed') ORDER BY id DESC`,
    )
    .iterate(jobId) as Iterable<{ id: number | bigint; kind: string; chosen: string | null; until: string | null; at: string | null; bh: number | null; sat: string | null; f: string | null; t: string | null }>;
  let rounds = 0;
  let until: number | null = null;
  let budgetHeld = false;
  let streak = 0;
  let held: string[] = [];
  let seen = false;
  let lastId = 0;
  for (const r of rows) {
    if (r.kind === 'job.changed') {
      if (r.f === r.t || (r.f === 'failed' && r.t === 'open')) break;
      continue;
    }
    if (r.chosen !== null) break;
    let sat: Array<{ agentId?: unknown; reason?: unknown }> = [];
    try {
      sat = r.sat ? (JSON.parse(r.sat) as typeof sat) : [];
    } catch {
      sat = [];
    }
    const heldHere = sat.filter((x) => typeof x.reason === 'string' && heldByBudget(x.reason));
    // A round the budget held a firm out of does not count: the ledger says so (`budgetHeld`), or, for rounds written before it did, the sat-out reasons.
    const isHeld = r.bh === null ? heldHere.length > 0 : r.bh === 1;
    if (!seen) {
      seen = true;
      lastId = Number(r.id);
      budgetHeld = isHeld;
      held = heldHere.map((x) => String(x.agentId));
      if (typeof r.until === 'string' && Number.isFinite(Date.parse(r.until))) until = Date.parse(r.until);
    }
    streak++;
    if (!isHeld) rounds++;
  }
  // The budget opened up (the caps changed through Settings) after the latest empty round: the wait is over, the count stays.
  if (seen && until !== null) {
    const opened = db.prepare("SELECT MAX(id) AS id FROM ledger WHERE kind = 'budget.opened'").get() as { id: number | bigint | null };
    if (opened.id !== null && Number(opened.id) > lastId) until = null;
  }
  return { rounds, until, budgetHeld, streak, held };
}

/**
 * Where a job stands in its cooling off: how many rounds in a row awarded
 * nothing, and until when it waits before the next (null when it need not
 * wait). An award, his edit of the job (a `job.changed` that keeps its
 * status: scope, acceptance or tier) or his retry (failed back to open)
 * ends the run of empty rounds, and with it any wait. A round the budget
 * held a firm out of is not counted (`budgetHeld`), but its wait still grows
 * with the empty rounds in a row, held ones included, so the firms that can
 * bid do not pay for a round every ten minutes all night. The budget opening
 * up after the latest round (a `budget.opened` entry, or a held agent's
 * model callable again; see openBidding) ends the wait but keeps the count.
 */
export function coolOff(jobId: string): { rounds: number; until: number | null; budgetHeld?: true } {
  const c = coolState(jobId);
  return c.budgetHeld ? { rounds: c.rounds, until: c.until, budgetHeld: true } : { rounds: c.rounds, until: c.until };
}

/** When the job may open for bids again after rounds that awarded nothing; else null. */
export function coolingOffUntil(jobId: string): number | null {
  return coolOff(jobId).until;
}

/** "10 minutes", "1 hour 20 minutes", "24 hours": a cooling off, in words. */
function waitWords(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h} ${h === 1 ? 'hour' : 'hours'}${r ? ` ${r} ${r === 1 ? 'minute' : 'minutes'}` : ''}`;
}

/**
 * Opens the job for bids until `now + bidWindowSec`. A job whose last round
 * awarded nothing stays open, unchanged, until its cool-off passes (longer
 * for each such round in a row), so a job no firm will take does not churn
 * every tick; callers read the returned status.
 */
export function openBidding(j: Job, now: number = Date.now()): Job {
  const c = coolState(j.id);
  if (c.until !== null && now < c.until && !(c.budgetHeld && budgetOpenedFor(c.held, now))) return storedJob(j.id) ?? j;
  const closeAt = new Date(now + getSettings().bidWindowSec * 1000).toISOString();
  return transition(j, 'bidding', { bidsCloseAt: closeAt, awardedBid: null });
}

/** Whether any agent the budget held out of the last round could now start a plan call: a window reset, a cap raised or a blocked kind of firm able again. */
function budgetOpenedFor(agentIds: readonly string[], now: number): boolean {
  const models = new Set(listAgents().filter((a) => agentIds.includes(a.id)).map((a) => a.model));
  for (const m of models) if (callPaused(m, PLAN_ESTIMATE, now, 'plan') === null) return true;
  return false;
}

/** Whether one scope glob names test files alone: a test folder or a test name by `isTestFile`, never a climb out (`..`) or an absolute path. */
function testOnlyGlob(glob: string): boolean {
  const g = glob.trim().replace(/^\.\//, '');
  if (!g || g.startsWith('/') || g.split('/').some((p) => p === '..' || p === '.')) return false;
  // As written: globRegex matches case-sensitively, so `TEST/**` names a folder that is not `test/`.
  return isTestFile(g);
}

/** The most paths a graduate's source-fix job may name. */
export const GRADUATE_FIX_PATHS = 5;

/** Base names of configuration, runner, build and dependency files, compared lower-cased: never a graduate's source fix. */
const NOT_A_FIX = [
  /\.config\.[^.]+$/,
  /^[^.]*rc(\.[^.]+)?$/,
  /^(jest|vitest|karma|webpack|vite|rollup|babel|tsup|esbuild|playwright|cypress)\./,
  /^(setup|conftest|manage|noxfile|fabfile|sitecustomize|usercustomize)\.py$/,
  /^(setuptests|test-setup)\./,
  /\.(sh|bash|zsh)$/,
];

/**
 * Whether one scope entry is a file a graduate may fix (Dec 2): an explicit
 * path (no glob character), relative, never climbing out or hidden, never
 * held out of every scope (`denied`: workflows, keys), a source file by its
 * extension and not a test (so no manifest, lockfile, data or prose), and
 * not a configuration, runner or build file by its name.
 */
function fixPath(entry: string): boolean {
  const p = entry.trim().replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /[*?[\]{}!\\]/.test(p)) return false;
  const parts = p.split('/');
  if (parts.some((x) => x === '..' || x === '.' || x === '' || x.startsWith('.'))) return false;
  if (denied(p) || !isSourceFile(p)) return false;
  const name = parts[parts.length - 1].toLowerCase();
  return !NOT_A_FIX.some((re) => re.test(name));
}

/**
 * Why a graduate of the Institute may not bid on `j` (Dec 2, the engine
 * plan's step 2), or null. Its sheltered lane is low-tier jobs of one of
 * two kinds: every scope glob names test files alone (it adds or extends
 * tests), or the scope is a short explicit list of source files, at most
 * GRADUATE_FIX_PATHS, with no glob, test, configuration, workflow or
 * lockfile among them (it fixes the source, as it was trained to). The
 * scope check keeps its change inside that list. A Claude review and no
 * push mode go with it (review.ts, ship.ts), and the record guard
 * (`winBar`) holds as for anyone.
 */
export function graduateLaneRefusal(j: Pick<Job, 'tier' | 'scope'>): string | null {
  if (j.tier !== 'low') return 'a graduate bids only on low-tier jobs';
  if (j.scope.length && j.scope.every(testOnlyGlob)) return null;
  if (j.scope.length && j.scope.length <= GRADUATE_FIX_PATHS && j.scope.every(fixPath)) return null;
  return `a graduate bids only on jobs whose scope is test files alone or a short list (at most ${GRADUATE_FIX_PATHS}) of source files named one by one`;
}

/** Agents that may bid: working, in an active firm that is not benched and the job has not excluded, bidding on its tier; a graduate only in its lane. */
export function eligibleAgents(j: Job): Agent[] {
  const excluded = new Set(j.excludedFirms ?? []);
  return listAgents().filter((a) => {
    if (a.retired || excluded.has(a.firmId) || !a.bidsOn.includes(j.tier)) return false;
    if (isGraduateAgent(a) && graduateLaneRefusal(j)) return false;
    const f = firm(a.firmId);
    return f?.status === 'active' && !benched(f);
  });
}

// ---------------------------------------------------------------- examples

/** Up to `n` of the firm's merged jobs, newest first, as `<title>: <summary>`. */
export function firmExamples(firmId: string, n: number): string[] {
  const want = Math.max(0, Math.min(MAX_EXAMPLES, Math.floor(Number.isFinite(n) ? n : 0)));
  if (want === 0) return [];
  const holder = new Map<string, string>();
  const summary = new Map<string, string>();
  const out: string[] = [];
  for (const e of query({ kind: ['job.awarded', 'run.ended', 'job.changed'] })) {
    const d = (e.data ?? {}) as Record<string, unknown>;
    if (e.kind === 'job.awarded') {
      const chosen = d.chosen as { firmId?: unknown } | null | undefined;
      if (typeof d.jobId === 'string' && chosen && typeof chosen.firmId === 'string') holder.set(d.jobId, chosen.firmId);
    } else if (e.kind === 'run.ended') {
      const run = (d.run ?? {}) as { jobId?: unknown };
      if (typeof run.jobId === 'string' && typeof d.summary === 'string') summary.set(run.jobId, d.summary);
    } else if (e.kind === 'job.changed' && d.to === 'merged' && typeof d.id === 'string') {
      if (holder.get(d.id) !== firmId) continue;
      const title = typeof (d.job as { title?: unknown } | undefined)?.title === 'string' ? (d.job as { title: string }).title : d.id;
      const s = summary.get(d.id);
      out.push((s ? `${title}: ${s}` : title).slice(0, EXAMPLE_MAX));
    }
  }
  return out.reverse().slice(0, want);
}

function repoSummary(fullName: string): string {
  const row = openDb().prepare('SELECT json FROM repos WHERE full_name = ?').get(fullName) as { json: string } | undefined;
  if (!row) return fullName;
  const r = JSON.parse(row.json) as Repo;
  return `${r.fullName}${r.language ? ` (${r.language})` : ''}${r.description ? `: ${r.description}` : ''}`;
}

// ---------------------------------------------------------------- answers

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const tidy = (x: number) => Math.round(x * 1e9) / 1e9;

/**
 * A plan answer checked field by field, or null when it cannot be used. The
 * plan text stays untrusted model output: Task 13 must pass it into the work
 * prompt as quoted data, never as instructions to the engine.
 */
function checked(a: unknown): { plan: string; price: number; confidence: number } | null {
  if (!a || typeof a !== 'object') return null;
  const { plan, price, confidence } = a as Record<string, unknown>;
  if (typeof plan !== 'string' || !finite(price) || !finite(confidence)) return null;
  const text = plan.trim().slice(0, PLAN_MAX);
  if (!text) return null;
  return { plan: text, price, confidence };
}

/** Usage with every field a finite, non-negative number. */
function cleanUsage(u: unknown): Usage {
  const o = (u && typeof u === 'object' ? u : {}) as Record<string, unknown>;
  const n = (x: unknown) => (finite(x) && x > 0 ? x : 0);
  return { weightedTokens: n(o.weightedTokens), seconds: n(o.seconds), usd: n(o.usd), credits: n(o.credits) };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    weightedTokens: a.weightedTokens + b.weightedTokens,
    seconds: a.seconds + b.seconds,
    usd: a.usd + b.usd,
    credits: a.credits + b.credits,
  };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function votes(a: Agent): number {
  if (a.workflow.shape !== 'vote') return 1;
  const n = a.workflow.n;
  return finite(n) ? clamp(Math.floor(n), 1, MAX_VOTES) : 3;
}

function refusalText(r: { reason: string; detail: string }): string {
  if (r.reason === 'busy') return NO_SLOT;
  return `${r.reason}: ${r.detail}`;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------- bidding

function sitOut(j: Job, round: string, a: Agent, reason: string, at: number): null {
  const s: SatOut = { jobId: j.id, agentId: a.id, firmId: a.firmId, reason, note: `sat out: ${reason}`, at: new Date(at).toISOString() };
  saveRow(`sat-${randomUUID().replace(/-/g, '').slice(0, 12)}`, j.id, { round, satOut: s });
  emit('bid.satOut', { satOut: s });
  return null;
}

/**
 * One agent's bid on a job in bidding, or null when it sat out (the reason
 * is kept on the job's bid list) or may not bid at all. Waits for a plan
 * slot until the window closes; a hard stop aborts the call through the
 * lease's signal. Plan calls that finished are charged to the firm even
 * when the agent then sits out.
 */
export async function collectBid(j: Job, a: Agent, now: number = Date.now()): Promise<Bid | null> {
  const cur = storedJob(j.id);
  if (!cur || cur.status !== 'bidding' || !cur.bidsCloseAt) return null;
  if (!eligibleAgents(cur).some((e) => e.id === a.id)) return null;
  const round = cur.bidsCloseAt;
  if (rows(cur.id, round).some((r) => ('bid' in r ? r.bid.agentId : r.satOut.agentId) === a.id)) return null;
  const key = `${cur.id} ${round} ${a.id}`;
  if (inflight.has(key)) return null;
  inflight.add(key);
  try {
    return await bidOnce(cur, round, a, now);
  } catch (err) {
    // One agent's failure (a charge that threw, a store error) never rejects the round for the others.
    console.error(`palimpsest: bid by ${a.id} on ${cur.id} failed: ${errText(err)}`);
    try {
      return sitOut(cur, round, a, `the bid failed: ${errText(err)}`, now);
    } catch {
      return null;
    }
  } finally {
    inflight.delete(key);
  }
}

/** Agents with a plan call under way, per job and round, so one agent never bids twice in a round. */
const inflight = new Set<string>();

async function bidOnce(cur: Job, round: string, a: Agent, now: number): Promise<Bid | null> {
  const real0 = Date.now();
  const clock = () => now + (Date.now() - real0);

  const summary = repoSummary(cur.repo);
  const lessons = lessonTexts(cur.repo);
  const planKey = createHash('sha256').update(planInput(cur, a, summary, lessons)).digest('hex').slice(0, 32);
  // The agent planned this job before and nothing the plan read has changed: it bids that plan again, for nothing.
  const kept = keptPlan(cur.id, a.id, planKey);
  if (kept) {
    // It calls nothing, but a re-bid that won could not start while the budget holds its model: it sits out as a fresh plan would.
    const held = callPaused(a.model, PLAN_ESTIMATE * votes(a), now, 'plan');
    if (held) return sitOut(cur, round, a, refusalText(held), clock());
    // A kept bid the award shaded is bid again at what the agent asked; the award shades it afresh.
    const again = { plan: kept.plan, price: ownAsk(kept), confidence: kept.confidence };
    const reprice = unawardedRounds(cur.id, a.id, planKey) >= REPRICE_AFTER;
    return place(cur, round, a, again, { planKey, reusedFrom: kept.reusedFrom ?? kept.id, cost: 0, calls: 0, by: 'budget', ...(reprice ? { reprice } : {}) }, clock);
  }

  const n = votes(a);
  const got = await acquire(a.model, 'plan', PLAN_ESTIMATE * n, { now, waitUntil: Date.parse(round) });
  if (!got.ok) return sitOut(cur, round, a, refusalText(got.reason), clock());
  const { lease } = got;

  let spent: Usage = { weightedTokens: 0, seconds: 0, usd: 0, credits: 0 };
  /** Plan calls started: every one is charged, so the budget guard never undercounts. */
  let calls = 0;
  /** Credits owed: max(reported, PLAN_FLOOR) per call that answered, planFloor per call that threw or was aborted (the estimate on Claude, its usage unknown). */
  const unanswered = planFloor(a.model);
  let owed = 0;
  let cost = 0;
  let failure: string | null = null;
  let chargeFailure: string | null = null;
  const answers: Array<{ plan: string; price: number; confidence: number }> = [];
  let provider;
  try {
    provider = providerFor(a.model);
    const input = {
      job: cur,
      agent: a,
      persona: a.persona,
      repoSummary: summary,
      examples: firmExamples(a.firmId, a.memory?.examples ?? 0),
      lessons,
      // The firm's expected cost, as the counteroffer reads it, so the plan prices near it (Dec 2).
      cost: planCost(cur, a),
    };
    for (let k = 0; k < n; k++) {
      if (lease.signal.aborted) break;
      calls++;
      let out: unknown;
      try {
        out = await provider.plan(input, lease.signal);
      } catch (err) {
        owed += unanswered;
        throw err;
      }
      const u = cleanUsage((out as { usage?: unknown } | null)?.usage);
      spent = addUsage(spent, u);
      // A Claude answer that reports no tokens at all used an unknown amount of his plan: it pays the estimate, as a call that threw does.
      owed += a.model.startsWith('claude:') && u.weightedTokens === 0 ? unanswered : Math.max(creditsFor(a.model, u), PLAN_FLOOR);
      const ok = checked(out);
      if (ok) answers.push(ok);
    }
  } catch (err) {
    failure = `the plan call failed: ${errText(err)}`;
  } finally {
    // Charge every call started, under the lease so its reservation is replaced by the spend, then free the slot.
    try {
      if (calls > 0) {
        const selfCharged = provider?.kind === 'anthropic' && chargesItself;
        cost = selfCharged
          ? tidy(spent.credits)
          : charge({ runId: null, firmId: a.firmId, model: a.model, kind: 'bid', usage: spent, unattended: unattended(clock()), at: clock(), lease, minCredits: owed });
      }
    } catch (err) {
      chargeFailure = errText(err);
      console.error(`palimpsest: charging the bid by ${a.id} on ${cur.id} failed: ${chargeFailure}`);
    } finally {
      lease.release();
    }
  }

  if (lease.signal.aborted) {
    const why = lease.signal.reason instanceof Error ? lease.signal.reason.message : 'the call was stopped';
    return sitOut(cur, round, a, `stopped mid-plan (${why})`, clock());
  }
  if (failure) return sitOut(cur, round, a, failure, clock());
  if (chargeFailure) return sitOut(cur, round, a, `the bid could not be charged: ${chargeFailure}`, clock());
  if (answers.length === 0) return sitOut(cur, round, a, 'the plan answer was not usable', clock());

  const price = tidy(clamp(median(answers.map((x) => x.price)), MIN_PRICE, Math.max(MIN_PRICE, cur.value)));
  const confidence = tidy(clamp(median(answers.map((x) => x.confidence)), MIN_CONFIDENCE, MAX_CONFIDENCE));
  // The plan of the answer whose price sits nearest the median.
  const plan = [...answers].sort((x, y) => Math.abs(x.price - price) - Math.abs(y.price - price))[0].plan;
  return place(cur, round, a, { plan, price, confidence }, { planKey, cost, calls, by: provider?.kind === 'anthropic' && chargesItself ? 'provider' : 'budget' }, clock);
}

/** How a bid was paid for: what it cost, the plan calls it made, who wrote the charge, and the plan it bids again, if any. */
interface Paid {
  planKey: string;
  reusedFrom?: string;
  cost: number;
  calls: number;
  by: 'budget' | 'provider';
  /** A kept plan unawarded in REPRICE_AFTER rounds: the city prices it again by its cost rule (repriceKept). */
  reprice?: true;
}

/** Rounds a kept plan goes unawarded, at one price, before the city prices it again (Dec 2). */
export const REPRICE_AFTER = 2;

/**
 * The firm's expected cost for an agent's work on a job before it has
 * planned (expectedCost on a bid with no plan yet, at the job's value), and
 * what a failed attempt would cost the city (Dec 3), so the plan prices near
 * its cost under the award's real rule.
 */
function planCost(j: Job, a: Agent): { credits: number; words: string; failure: { credits: number; words: string } } {
  const c = expectedCost(j, { firmId: a.firmId, agentId: a.id, plan: '', price: j.value, confidence: 0 });
  const f = cityFailureCost(j);
  return { credits: c.cost, words: c.words, failure: { credits: f.credits, words: failureParts(f) } };
}

/**
 * How many rounds the agent's plan under `planKey` has gone unawarded at the
 * price it bids now: its bids under that key since the last one the city
 * priced again (that one counted), none of them chosen. A round it sat out
 * has no bid, so it does not count.
 */
function unawardedRounds(jobId: string, agentId: string, planKey: string): number {
  const db = openDb();
  const chosen = new Set(
    (db.prepare("SELECT json_extract(json, '$.chosen.id') AS id FROM ledger WHERE kind = 'job.awarded' AND job_id = ? AND json_extract(json, '$.chosen.id') IS NOT NULL").all(jobId) as Array<{ id: string }>).map((r) => r.id),
  );
  const mine = (db.prepare('SELECT json FROM bids WHERE job_id = ?').all(jobId) as Array<{ json: string }>)
    .map((r) => JSON.parse(r.json) as Row)
    .flatMap((r) => ('bid' in r && r.bid.agentId === agentId && r.bid.planKey === planKey ? [r.bid] : []))
    .sort((x, y) => x.at.localeCompare(y.at));
  let n = 0;
  for (const b of mine) {
    if (chosen.has(b.id)) n = 0;
    else if (b.repriced) n = 1;
    else n++;
  }
  return n;
}

/**
 * A kept plan priced again (Dec 2), with no plan call: the whole credit that
 * covers the firm's expected cost (the counteroffer's figure), never above
 * what it asked or the job's value. Only for an agent with merged work on
 * the tier whose record there passes the counteroffer's guard
 * (counterRecordOk): the city lowers no price for an agent that has not
 * shown it can do this kind of work, so Wren (0 of 3 low runs merged) and
 * Juno (0 of 1) keep the prices they asked. Null when it stays as it is.
 */
function repriceKept(j: Job, b: Pick<Bid, 'firmId' | 'agentId' | 'plan' | 'price' | 'confidence'>): { price: number; repriced: NonNullable<Bid['repriced']> } | null {
  const rec = guardRecord(b.agentId, j.tier);
  if (rec.own.merges < 1 || !rec.ok) return null;
  const c = expectedCost(j, b);
  const price = Math.min(j.value, Math.max(MIN_PRICE, Math.ceil(tidy(c.cost))));
  if (price >= b.price) return null;
  return { price, repriced: { from: b.price, cost: c.cost, costSource: c.source } };
}

/** Enters a bid on the round if the round still takes it, priced by the agent's own record and the job's estimate as they are now. */
function place(cur: Job, round: string, a: Agent, answer: { plan: string; price: number; confidence: number }, paid: Paid, clock: () => number): Bid | null {
  const { plan, confidence } = answer;
  const again = paid.reprice ? repriceKept(cur, { firmId: a.firmId, agentId: a.id, plan, price: answer.price, confidence }) : null;
  const price = again?.price ?? answer.price;
  // The job may have been awarded, withdrawn or reopened while the call ran; a late bid is not entered.
  const still = storedJob(cur.id);
  if (!still || still.status !== 'bidding' || still.bidsCloseAt !== round) return null;
  // Nor is an answer that lands after the round closed, though no tick has awarded the job yet:
  // the round is open only before its close (roundOpen), here as in the sample.
  if (!roundOpen(still, clock())) return sitOut(cur, round, a, 'the plan answered after bidding closed', clock());
  // Nor is a bid of a firm that went bankrupt or dissolved (spec 2.4) while its plan was thought out, or of an agent retired since.
  if (firm(a.firmId)?.status !== 'active' || agentById(a.id)?.retired) return null;

  // The ledger is read and resolved once for both: the agent's own record calibrates its bid; the firm's pass rate is still the fallback estimate.
  const log = reputationLog();
  const resolved = resolvedBids(log);
  const rep = reputation(a.firmId, log, resolved);
  const cal = calibrate(confidence, agentCalibration(a.id, log, resolved).overclaim);
  // What a failure would cost the city (Dec 3), and the cost estimate the bid is made against, kept on the bid for pricing analysis.
  const fail = cityFailureCost(cur);
  const est = expectedCost(cur, { firmId: a.firmId, agentId: a.id, plan, price, confidence });
  const bid: Bid = {
    id: `bid-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    jobId: cur.id,
    firmId: a.firmId,
    agentId: a.id,
    plan,
    price,
    confidence,
    calibrated: cal,
    // the appraiser's estimate once it is trusted and the school is on (Decision 14); else the firm's pass rate at this size, as in Phase 2
    ...estimateOf(cur, { firmId: a.firmId, agentId: a.id, plan, price, confidence }, rep.passRate[TIER_SIZE[cur.tier]] ?? null),
    ev: expectedValue(cal, cur.value, price, fail.credits),
    cost: paid.cost,
    at: new Date(clock()).toISOString(),
    planKey: paid.planKey,
    ...(paid.reusedFrom ? { reusedFrom: paid.reusedFrom } : {}),
    ...(again ? { repriced: again.repriced } : {}),
    costEstimate: { cost: est.cost, source: est.source, p50: est.estimate?.p50 ?? null, p80: est.estimate?.p80 ?? null, mean: est.estimate?.mean ?? null },
    failureCost: fail.credits,
  };
  saveRow(bid.id, cur.id, { round, bid });
  record('bid.placed', { bid, calls: paid.calls, charged: { kind: 'bid', credits: paid.cost, by: paid.by } });
  emit('bid.placed', { bid });
  // The bidder goes to the exchange.
  startTrip(a, 'bid', cur.id, whereIs(a), EXCHANGE, clock());
  return bid;
}

/** Every eligible agent's bid on the job, collected side by side. */
export async function collectBids(j: Job, now: number = Date.now()): Promise<Bid[]> {
  const out = await Promise.all(eligibleAgents(j).map((a) => collectBid(j, a, now)));
  return out.filter((b): b is Bid => b !== null);
}

// ---------------------------------------------------------------- the award

/**
 * The appraiser's P(pass) for a bid (Decision 14), or null: the school off,
 * no current trusted `appraiser-pass`, or anything in it failing (asked
 * through school/hooks.ts, which decisions.ts fills). Read fresh on every
 * call; it never throws.
 */
export function appraisal(j: Job, b: Pick<Bid, 'firmId' | 'agentId' | 'plan' | 'price' | 'confidence'>): number | null {
  const p = appraise(j, b);
  return p === null ? null : tidy(p);
}

/** A new bid's estimate and whose it is: the appraiser's when it answers, else the firm's pass rate (`firmRate`). */
function estimateOf(j: Job, b: Pick<Bid, 'firmId' | 'agentId' | 'plan' | 'price' | 'confidence'>, firmRate: number | null): Pick<Bid, 'appraisal' | 'appraisalSource'> {
  const a = appraisal(j, b);
  return a === null ? { appraisal: firmRate, appraisalSource: 'firm' } : { appraisal: a, appraisalSource: 'appraiser' };
}

/** Highest EV first; ties to the lower price, then the higher calibrated, then the earlier bid: Phase 2's order. */
export function better(a: Bid, b: Bid): number {
  return b.ev - a.ev || a.price - b.price || b.calibrated - a.calibrated || a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
}

/** A bid as the award weighs it with the appraiser: the mean of its calibrated pass probability and the appraisal, and that mean's EV. */
interface Weighed {
  bid: Bid;
  p: number;
  ev: number;
}

/** Highest weighed EV first; ties as `better`, on the weighed probability. */
function betterWeighed(a: Weighed, b: Weighed): number {
  return b.ev - a.ev || a.bid.price - b.bid.price || b.p - a.p || a.bid.at.localeCompare(b.bid.at) || a.bid.id.localeCompare(b.bid.id);
}

/**
 * Each bid weighed with the appraiser (Decision 14), or null when the award
 * is Phase 2's: the school off, the appraiser not trusted, or any bid it
 * could not appraise (one failure and no bid is weighed, so no firm gains
 * from another's missing estimate).
 */
function weighed(j: Pick<Job, 'value'>, bids: readonly Bid[], appraise: (b: Bid) => number | null, failure: number): Weighed[] | null {
  if (bids.length === 0) return null;
  const out: Weighed[] = [];
  for (const b of bids) {
    const a = appraise(b);
    if (a === null) return null;
    const p = tidy((b.calibrated + a) / 2);
    out.push({ bid: { ...b, appraisal: a, appraisalSource: 'appraiser' }, p, ev: expectedValue(p, j.value, b.price, failure) });
  }
  return out;
}

/**
 * The firm's expected cost for a bid's work (`cost`, the floor of shading,
 * the counteroffer and repricing), where the figure came from, in words for
 * the award's `why`, and the estimator's own figures whatever the source
 * (null with no runs to estimate from), so the bid can record them.
 */
export interface Cost {
  cost: number;
  source: CostSource;
  words: string;
  estimate: { p50: number; p80: number; mean: number } | null;
}

/**
 * What the work of a bid is expected to cost its firm (Dec 1, price
 * shading; Dec 3, spec 3.3): the trusted cost appraiser's estimate; else the
 * city's cost estimator, from real run costs by repo, model and tier, each
 * cell shrunk toward its parent (cost-estimate.ts; its mean is the cost, so
 * no firm is floored below what such runs spend on average);
 * else, with no finished run in the city at all, DEFAULT_RUN_COST for the
 * tier. `estimator` is the one to read (the replay passes one fitted on the
 * runs before the round); the live one by default.
 */
export function expectedCost(j: Pick<Job, 'tier' | 'repo'> & Partial<Job>, b: Pick<Bid, 'firmId' | 'agentId' | 'plan' | 'price' | 'confidence'>, estimator: Estimator | null | undefined = undefined, model: string | null = null): Cost {
  const e = estimator === undefined ? liveEstimator() : estimator;
  const q = { agentId: b.agentId, model: model ?? agentById(b.agentId)?.model ?? '', repo: j.repo, tier: j.tier };
  const cell = e?.estimate(q) ?? null;
  const estimate = cell ? { p50: cell.p50, p80: cell.p80, mean: cell.mean } : null;
  if (estimator === undefined) {
    const est = appraiseCost(j as Job, b);
    if (est !== null) return { cost: cents(est), source: 'appraiser', words: "the appraiser's estimate", estimate };
  }
  if (cell) return { cost: cell.mean, source: 'estimate', words: costWords(cell, q), estimate };
  return { cost: DEFAULT_RUN_COST[j.tier], source: 'default', words: `the default for a ${j.tier} job`, estimate };
}

/**
 * What one review of a failed run costs the city (Dec 3, spec 3.1): the mean
 * of the review and judge charges per run over the latest
 * REVIEW_COST_WINDOW runs that had any, written before `before` when given;
 * REVIEW_COST_DEFAULT when there are none.
 */
export function reviewCost(before: string | null = null): { credits: number; runs: number } {
  const rows = openDb()
    .prepare(
      `SELECT SUM(amount) AS credits FROM credits
       WHERE kind IN ('review', 'judge') AND run_id IS NOT NULL AND (? IS NULL OR at < ?)
       GROUP BY run_id ORDER BY MAX(id) DESC LIMIT ?`,
    )
    .all(before, before, REVIEW_COST_WINDOW) as Array<{ credits: number }>;
  if (rows.length === 0) return { credits: REVIEW_COST_DEFAULT, runs: 0 };
  return { credits: cents(rows.reduce((s, r) => s + Number(r.credits), 0) / rows.length), runs: rows.length };
}

/** What a failed attempt on `j` would cost the city now (Dec 3, market-rules failureCost): its review, the reviewer's pay and the attempt it uses. */
export function cityFailureCost(j: Pick<Job, 'value' | 'attempts'>, before: string | null = null): FailureCost {
  return failureCost(j.value, j.attempts >= MAX_ATTEMPTS - 1, reviewCost(before).credits);
}

function cents(x: number): number {
  return Math.round(x * 100) / 100;
}

/** A bid as the award ranks it after shading: the bid (shaded or not), the pass probability it was ranked on and its EV there, and a line for the `why`. */
interface Shaded {
  bid: Bid;
  p: number;
  ev: number;
  line: string | null;
}

/**
 * Shades a bid at the award (Dec 1) on pass probability `p` (its calibrated
 * one, or the school-weighed one when that decides the award). A bid whose
 * EV at its asked price is above zero is left alone. Otherwise it is shaded
 * to the largest whole price that leaves SHADE_MARGIN, within the limits of
 * market-rules shadeCheck: a chance of passing of at least one half, a cut
 * of at most a tenth, and no lower than the firm's expected cost. A bid it
 * could reach but may not is left at its asked price and the `why` says
 * why. `cost` reads each bid's expected cost once per award. Every EV here
 * counts what a failure would cost the city (`failure`, Dec 3).
 */
function shade(j: Pick<Job, 'value'>, b: Bid, p: number, cost: (b: Bid) => Cost, failure: number): Shaded {
  const ev = expectedValue(p, j.value, b.price, failure);
  const check = shadeCheck(p, j.value, b.price, () => cost(b).cost, failure);
  if (check.kind === 'positive' || check.kind === 'hopeless') return { bid: b, p, ev, line: null };
  const name = nameOf(b.agentId);
  const asked = creditsText(b.price);
  if (check.kind === 'chance') return { bid: b, p, ev, line: `${name} asked ${asked} and was not shaded: at a ${Math.round(p * 100)}% chance of passing, the work is more likely to fail than pass.` };
  if (check.kind === 'cut') return { bid: b, p, ev, line: `${name} asked ${asked} and was not shaded: ${check.reach} would cut more than a tenth off the price.` };
  // The cost was read for the check; `cost` keeps it for the award, so this is the same figure.
  const c = cost(b);
  if (check.kind === 'cost') return { bid: b, p, ev, line: `${name} could not be shaded: ${check.reach} would be below the expected cost of ${creditsText(c.cost)} (${c.words}).` };
  const price = check.price;
  const shaded: Bid = { ...b, askedPrice: b.price, price, ev: expectedValue(b.calibrated, j.value, price, failure), shadeCost: c.cost, shadeCostSource: c.source };
  return {
    bid: shaded,
    p,
    ev: expectedValue(p, j.value, price, failure),
    line: `${name} asked ${creditsText(b.price)} and was shaded to ${price}, still above the expected cost of ${creditsText(c.cost)} (${c.words}).`,
  };
}

/** Why a bid may not win the award (Dec 2): its agent's record on the tier, or its chance on the job's last attempt. */
interface Barred {
  kind: 'record' | 'chance';
  reason: string;
}

/**
 * The record guard's view of an agent on a tier (Dec 2; Dec 3, spec 3.2):
 * its own finished runs there (tierRecord), its starting record (the same
 * runs of the other agents on its model or of its parent for a
 * graduate: reputation startingPool; of its kind's agents when its model has
 * none there), and the pass rate and verdict of market-rules guardRate.
 */
export interface GuardRecord {
  own: { runs: number; merges: number };
  prior: RecordPrior | null;
  pool: StartingPool | null;
  /** Whose record the prior is, in words: "its model ollama:qwen3:1.7b", "its parent ...", "the city's local models". */
  priorFrom: string | null;
  rate: number;
  judged: boolean;
  ok: boolean;
}

/** The record guard for `agentId` on `tier`, from the runs that ended before `before` when it is given (the replay's view of a past round). */
export function guardRecord(agentId: string, tier: Tier, before: string | null = null, agents?: readonly Agent[]): GuardRecord {
  const own = tierRecordOf([agentId], tier, before);
  const pool = startingPool(agentId, agents);
  // The others' runs alone: its own are counted once, as its own.
  const others = (ids: readonly string[]) => ids.filter((id) => id !== agentId);
  let prior = pool ? tierRecordOf(others(pool.agentIds), tier, before) : null;
  let priorFrom = pool ? (pool.from === 'parent' ? `its parent ${pool.label}` : `its model ${pool.label}`) : null;
  // A model with no finished run on the tier by another agent starts from its kind's: the city's local, Claude or API models.
  if (pool?.wider && (!prior || prior.runs === 0)) {
    prior = tierRecordOf(others(pool.wider.agentIds), tier, before);
    priorFrom = pool.wider.label;
  }
  const usable = prior && prior.runs > 0 ? prior : null;
  const g = guardRate(own.merges, own.runs, usable);
  return { own, prior: usable, pool: usable ? pool : null, priorFrom: usable ? priorFrom : null, ...g };
}

/** A guard record in plain words: "0 of 1 low runs merged, with ollama:qwen3:1.7b's 0 of 2 as its starting record, a pass rate of 0.167, under 0.4". */
function guardWords(g: GuardRecord, tier: Tier): string {
  const start = g.prior && g.priorFrom ? `, with ${g.priorFrom}${g.priorFrom.endsWith('s') ? "'" : "'s"} ${g.prior.merges} of ${g.prior.runs} as its starting record` : '';
  return `${g.own.merges} of ${g.own.runs} ${tier} runs merged${start}, a ${g.prior ? '' : 'smoothed '}pass rate of ${g.rate}, under ${COUNTER_MIN_RECORD}`;
}

/**
 * Whether a bid may win the award at all (Dec 2). The record guard holds for
 * every award: an agent whose pass rate on the tier, its own runs added to
 * its starting record (guardRecord, Dec 3), is under COUNTER_MIN_RECORD
 * cannot win; with no starting record it is judged only from
 * COUNTER_MIN_RUNS runs of its own. And on a job with one attempt left
 * (attempts at MAX_ATTEMPTS - 1), a bid needs a calibrated chance of at
 * least COUNTER_MIN_P, since one more failure ends the job. Null when it may.
 */
export function winBar(j: Pick<Job, 'tier' | 'attempts'>, b: Pick<Bid, 'agentId' | 'calibrated'>, lastAttempt: boolean = j.attempts >= MAX_ATTEMPTS - 1, rec: GuardRecord = guardRecord(b.agentId, j.tier)): Barred | null {
  if (!rec.ok) return { kind: 'record', reason: guardWords(rec, j.tier) };
  if (lastAttempt && b.calibrated < COUNTER_MIN_P) {
    return { kind: 'chance', reason: `the job has one attempt left and a calibrated chance of ${b.calibrated} is under ${COUNTER_MIN_P}` };
  }
  return null;
}

/** One counteroffer the city made at the award (Dec 2), as `job.awarded` keeps it under `counteroffers`. */
export interface Counteroffer {
  bidId: string;
  agentId: string;
  firmId: string;
  askedPrice: number;
  offered: number;
  /** The pass probability the offer was priced at: the one the award ranks the bid by. */
  p: number;
  /** The firm's expected cost the answer was made by; absent on an offer the agent's record kept back, whose cost is not read. */
  cost?: number;
  costSource?: CostSource;
  accepted: boolean;
  /**
   * Why no offer was made though the chance allowed one: the agent's record
   * on the tier (guardRecord). `runs` and `merges` are its own, `prior` its
   * starting record when it has one (Dec 3), `rate` the guard's pass rate.
   * `offered` is then what it would have been.
   */
  excluded?: { reason: 'record'; runs: number; merges: number; rate: number; prior?: RecordPrior };
}

/** The repairs (their `run.note` `repair`) that took a failed run back from its firm: it no longer counts against the agent's record (reputation.ts RECORD_PARDONS, which the calibration reads too). */
export const PARDONS = RECORD_PARDONS;

/**
 * The agent's own finished runs on a tier and how many of them merged, for
 * the counteroffer's record guard: runs that are done with an outcome, on jobs
 * of that tier. A run still waiting on his merge is not finished. The
 * engine's own failures are not counted (Dec 2): a run that crashed or was
 * killed, or one whose job the engine settled as its fault (`engineFault`).
 * Nor is a run a repair took back from the firm (PARDONS: a reviewer with no
 * tools, a lone local refusal before the second opinion, or the engine's own
 * failure, which the repair also marks on the run).
 */
export function tierRecord(agentId: string, tier: Tier): { runs: number; merges: number } {
  return tierRecordOf([agentId], tier, null);
}

/** tierRecord summed over several agents (a starting pool), counting the runs that ended before `before` when it is given. */
export function tierRecordOf(agentIds: readonly string[], tier: Tier, before: string | null): { runs: number; merges: number } {
  if (agentIds.length === 0) return { runs: 0, merges: 0 };
  const pardons = PARDONS.map(() => '?').join(', ');
  const ids = agentIds.map(() => '?').join(', ');
  const row = openDb()
    .prepare(
      `SELECT COUNT(*) AS runs, COALESCE(SUM(CASE WHEN json_extract(r.json, '$.outcome') = 'merged' THEN 1 ELSE 0 END), 0) AS merges
       FROM runs r JOIN jobs j ON j.id = r.job_id
       WHERE json_extract(r.json, '$.agentId') IN (${ids}) AND r.stage = 'done' AND json_extract(r.json, '$.outcome') IS NOT NULL AND json_extract(j.json, '$.tier') = ?
         AND json_extract(r.json, '$.outcome') NOT IN ('crashed', 'killed') AND json_extract(r.json, '$.engineFault') IS NOT 1
         AND (? IS NULL OR COALESCE(json_extract(r.json, '$.endedAt'), json_extract(r.json, '$.startedAt')) < ?)
         AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.kind = 'run.note' AND l.run_id = r.id AND json_extract(l.json, '$.repair') IN (${pardons}))`,
    )
    .get(...agentIds, tier, before, before, ...PARDONS) as { runs: number; merges: number };
  return { runs: Number(row.runs), merges: Number(row.merges) };
}

/**
 * The counteroffer (Dec 2), for a round in which no bid is worth its price
 * even after shading. The bids at COUNTER_MIN_P or better are offered, best
 * chance first (ties to the lower price, then the earlier bid), the largest
 * whole price that keeps SHADE_MARGIN at that chance after what a failure
 * would cost the city (Dec 3); each firm takes it by market-rules
 * counterOffer, by its expected cost and no model call. The first that takes
 * it wins at the agreed price; the stored bid keeps what it asked. Every
 * offer made, taken or declined, is returned for the ledger.
 */
function counter(j: Pick<Job, 'value' | 'tier'>, bids: ReadonlyArray<{ bid: Bid; p: number }>, cost: (b: Bid) => Cost, guard: (agentId: string) => GuardRecord, barred: ReadonlyMap<string, Barred>, fail: FailureCost): { chosen: Bid | null; offers: Counteroffer[]; lines: string[] } {
  const order = [...bids].sort((x, y) => y.p - x.p || x.bid.price - y.bid.price || x.bid.at.localeCompare(y.bid.at) || x.bid.id.localeCompare(y.bid.id));
  const offers: Counteroffer[] = [];
  const lines: string[] = [];
  const F = fail.credits;
  for (const { bid: b, p } of order) {
    // A bid under even odds on the job's last attempt may not win (winBar): it is offered nothing.
    if (barred.get(b.id)?.kind === 'chance') continue;
    // Whether an offer could be made at all, before its cost or the agent's record is read.
    const could = counterOffer(p, j.value, b.price, () => 0, F);
    // In order of chance: once one is under even odds, so is every bid after it.
    if (could.kind === 'chance') break;
    if (could.kind !== 'accepted' && could.kind !== 'declined') continue;
    const name = nameOf(b.agentId);
    const firmName = firm(b.firmId)?.name ?? b.firmId;
    // The record guard: an agent that has done poorly on this tier is not offered a price, whatever its stated chance.
    const rec = guard(b.agentId);
    if (!rec.ok) {
      offers.push({ bidId: b.id, agentId: b.agentId, firmId: b.firmId, askedPrice: b.price, offered: could.price, p, accepted: false, excluded: { reason: 'record', runs: rec.own.runs, merges: rec.own.merges, rate: rec.rate, ...(rec.prior ? { prior: rec.prior } : {}) } });
      lines.push(`The city made ${name} no offer: ${guardWords(rec, j.tier)}.`);
      continue;
    }
    const o = counterOffer(p, j.value, b.price, () => cost(b).cost, F);
    if (o.kind !== 'accepted' && o.kind !== 'declined') continue;
    const c = cost(b);
    const accepted = o.kind === 'accepted';
    offers.push({ bidId: b.id, agentId: b.agentId, firmId: b.firmId, askedPrice: b.price, offered: o.price, p, cost: c.cost, costSource: c.source, accepted });
    if (!accepted) {
      lines.push(`The city offered ${name} ${o.price} credits; ${firmName} declined: below its expected cost of ${creditsText(c.cost)} (${c.words}).`);
      continue;
    }
    lines.push(
      `No bid had a positive expected value at its price, so the city offered ${name} ${o.price} credits, the most at which a ${Math.round(p * 100)}% chance of passing is still worth awarding once a failure's cost to the city of ${creditsText(F)} is counted. ${firmName} took it: ${o.price} covers its expected cost of ${creditsText(c.cost)} (${c.words}).`,
    );
    const chosen: Bid = { ...b, askedPrice: b.price, price: o.price, ev: expectedValue(b.calibrated, j.value, o.price, F), shadeCost: c.cost, shadeCostSource: c.source, countered: true };
    return { chosen, offers, lines };
  }
  return { chosen: null, offers, lines };
}

function nameOf(agentId: string): string {
  return listAgents().find((x) => x.id === agentId)?.name ?? agentId;
}

function describe(b: Bid): string {
  const again = b.repriced ? ` (priced again from ${b.repriced.from} at its cost of ${creditsText(b.repriced.cost)})` : '';
  const asked = b.priced
    ? ` (asked ${b.priced.asked}${b.askedPrice !== undefined && b.askedPrice !== b.price ? `, the rule's ${b.askedPrice}` : ''})`
    : b.askedPrice !== undefined
      ? ` (asked ${b.askedPrice})`
      : '';
  return `${nameOf(b.agentId)} (${b.firmId}) at ${b.price} credits${again}${asked}, confidence ${b.confidence}, calibrated ${b.calibrated}, EV ${b.ev}`;
}

/**
 * What the award reads besides the bids (Dec 3): what a failure would cost
 * the city, each bid's expected cost, each agent's record guard, and the
 * appraiser's estimate of a bid (null when the school does not weigh in).
 * The live award reads them from the store; the replay
 * (tools/replay-awards.ts) from the ledger as it stood before the round.
 */
export interface AwardContext {
  failure: FailureCost;
  cost: (b: Bid) => Cost;
  guard: (agentId: string) => GuardRecord;
  appraise: (b: Bid) => number | null;
}

/** What the award decided, before anything is written. */
export interface Decision {
  chosen: Bid | null;
  /** Phase 2's choice, without the appraiser. */
  plainChoice: Bid | null;
  /** Every bid as the award ranks it, best first, at the price it would be paid. */
  ranked: Bid[];
  /** The bids with the pass probability they were ranked on and their EV there, in rank order. */
  weighedRanked: Array<{ bid: Bid; p: number; ev: number }>;
  /** Whether the appraiser weighed in, and whether it changed the choice. */
  school: boolean;
  moved: boolean;
  appraisals: Record<string, number | null> | null;
  countered: { chosen: Bid | null; offers: Counteroffer[]; lines: string[] } | null;
  shadeLines: string[];
  barred: Map<string, Barred>;
}

/**
 * The award's choice among a round's bids (Dec 2; failure cost Dec 3),
 * with nothing read but `ctx` and nothing written. Every bid's EV is worked
 * out afresh with the round's failure cost; each is shaded on the pass
 * probability it is ranked by; bids the record guard or the last attempt
 * bars may not win; the highest EV above zero wins; with none, the
 * counteroffer. With the appraiser (Decision 14) each bid is ranked on the
 * mean of its calibrated chance and the appraisal.
 */
export function decide(j: Pick<Job, 'value' | 'tier' | 'attempts'>, bids0: readonly Bid[], ctx: AwardContext): Decision {
  const F = ctx.failure.credits;
  const bids = bids0.map((b) => ({ ...b, ev: expectedValue(b.calibrated, j.value, b.price, F), failureCost: F }));
  const phase2Shaded = bids.map((b) => shade(j, b, b.calibrated, ctx.cost, F));
  const phase2 = phase2Shaded.map((s) => s.bid).sort(better);
  // Who may not win at all (Dec 2, winBar): a poor record on the tier, or under even odds on the last attempt.
  const lastAttempt = j.attempts >= MAX_ATTEMPTS - 1;
  const barred = new Map<string, Barred>();
  for (const b of bids) {
    const why = winBar(j, b, lastAttempt, ctx.guard(b.agentId));
    if (why) barred.set(b.id, why);
  }
  const plain = phase2.find((b) => b.ev > 0 && !barred.has(b.id)) ?? null;
  // Decision 14: with a trusted appraiser and the school on, each bid's pass probability is the mean of its calibrated confidence and the appraisal.
  const school = weighed(j, bids, ctx.appraise, F)?.map((w) => shade(j, w.bid, w.p, ctx.cost, F)) ?? null;
  const schoolRanked = school ? [...school].sort(betterWeighed) : null;
  const schoolBest = schoolRanked ? (schoolRanked.find((w) => w.ev > 0 && !barred.has(w.bid.id))?.bid ?? null) : null;
  // The counteroffer (Dec 2): no bid worth its price, even shaded, so the city offers the best chances a break-even price, on the same pass probability.
  // Phase 2's own counteroffer is worked out under the appraiser too, so `moved` compares like with like.
  const plainCounter = plain ? null : counter(j, phase2Shaded, ctx.cost, ctx.guard, barred, ctx.failure);
  const schoolCounter = schoolRanked && !schoolBest ? counter(j, schoolRanked, ctx.cost, ctx.guard, barred, ctx.failure) : null;
  const countered = schoolRanked ? schoolCounter : plainCounter;
  const plainChoice = plain ?? plainCounter?.chosen ?? null;
  const chosen = schoolRanked ? (schoolBest ?? schoolCounter?.chosen ?? null) : plainChoice;
  // A countered winner is weighed as agreed: it stands in the list at the price it is paid, as a shaded one does.
  const swap = (b: Bid) => (chosen?.countered && b.id === chosen.id ? chosen : b);
  const ranked = (schoolRanked ? schoolRanked.map((w) => w.bid) : phase2).map(swap);
  const weighedRanked = schoolRanked
    ? schoolRanked.map((w) => ({ bid: swap(w.bid), p: w.p, ev: swap(w.bid) === w.bid ? w.ev : expectedValue(w.p, j.value, swap(w.bid).price, F) }))
    : ranked.map((b) => ({ bid: b, p: b.calibrated, ev: b.ev }));
  const moved = school !== null && (chosen?.id ?? null) !== (plainChoice?.id ?? null);
  const shadeLines = (school ?? phase2Shaded)
    .filter((s) => s.line !== null)
    .sort((x, y) => ranked.findIndex((b) => b.id === x.bid.id) - ranked.findIndex((b) => b.id === y.bid.id))
    .map((s) => s.line as string);
  return {
    chosen,
    plainChoice,
    ranked,
    weighedRanked,
    school: school !== null,
    moved,
    appraisals: school ? Object.fromEntries(school.map((w) => [w.bid.id, w.bid.appraisal])) : null,
    countered,
    shadeLines,
    barred,
  };
}

/** The live award's context: the failure cost now, each bid's expected cost, each agent's record guard and each bid's appraisal read once. */
function liveContext(j: Job): AwardContext {
  const costs = new Map<string, Cost>();
  const guards = new Map<string, GuardRecord>();
  const appraisals = new Map<string, number | null>();
  return {
    failure: cityFailureCost(j),
    cost: (b) => costs.get(b.id) ?? (costs.set(b.id, expectedCost(j, b)), costs.get(b.id)!),
    guard: (id) => guards.get(id) ?? (guards.set(id, guardRecord(id, j.tier)), guards.get(id)!),
    appraise: (b) => (appraisals.has(b.id) ? appraisals.get(b.id)! : (appraisals.set(b.id, appraisal(j, b)), appraisals.get(b.id)!)),
  };
}

/** What an agent asked for a bid, before any rule priced it, shaded it or countered it. */
export function ownAsk(b: Pick<Bid, 'price' | 'askedPrice' | 'priced'>): number {
  return b.priced?.asked ?? b.askedPrice ?? b.price;
}

/** Each bid's pass probability as the award ranks it (shared awardP): with the appraiser only when it appraises every bid of the round, as `weighed`. */
function awardPs(bids: readonly Bid[], ctx: AwardContext): Map<string, number> {
  const a = bids.map((b) => ctx.appraise(b));
  const school = a.length > 0 && a.every((x) => x !== null);
  return new Map(bids.map((b, i) => [b.id, awardP(b.calibrated, a[i], school)]));
}

/** The markup rule covering failures on a round (Dec 5): each bid at its rule price, the rows shared markupRound read, and the prices; `state` moves as markupRound moves it. */
export function markupBids(bids: readonly Bid[], ctx: AwardContext, state: Map<string, number>): { priced: Bid[]; rows: MarkupBid[]; prices: Map<string, number> } {
  const ps = awardPs(bids, ctx);
  const rows: MarkupBid[] = bids.map((b) => ({ id: b.id, agentId: b.agentId, asked: ownAsk(b), cost: ctx.cost(b).cost, p: ps.get(b.id)! }));
  const prices = markupRound(state, rows, true);
  const priced = bids.map((b, i) => ({ ...b, price: prices.get(b.id)!, priced: { rule: 'markup-covered' as const, asked: rows[i].asked, cost: rows[i].cost, m: state.get(b.agentId)! } }));
  return { priced, rows, prices };
}

/**
 * The second price at cost (Dec 5, shared secondPrice): each bid asks its
 * expected cost (atCost); the highest EV above zero among those the record
 * guard and the last attempt let win takes the job at the price that
 * matches the runner-up's EV, never above the reserve, never below its
 * cost. No shading and no counteroffer. The same Decision shape as `decide`.
 */
export function decideSecondPrice(j: Pick<Job, 'value' | 'tier' | 'attempts'>, bids0: readonly Bid[], ctx: AwardContext): Decision {
  const F = ctx.failure.credits;
  const ps = awardPs(bids0, ctx);
  const school = bids0.length > 0 && bids0.every((b) => ctx.appraise(b) !== null);
  const lastAttempt = j.attempts >= MAX_ATTEMPTS - 1;
  const barred = new Map<string, Barred>();
  const bids: Bid[] = bids0.map((b) => {
    const cost = ctx.cost(b).cost;
    const price = atCost(cost);
    const p = ps.get(b.id)!;
    return { ...b, price, ev: expectedValue(p, j.value, price, F), failureCost: F, priced: { rule: 'second-price-at-cost' as const, asked: ownAsk(b), cost }, ...(school ? { appraisal: ctx.appraise(b), appraisalSource: 'appraiser' as const } : {}) };
  });
  for (const b of bids) {
    const why = winBar(j, b, lastAttempt, ctx.guard(b.agentId));
    if (why) barred.set(b.id, why);
  }
  const w = secondPrice(
    bids.map((b) => ({ id: b.id, price: b.price, p: ps.get(b.id)!, barred: barred.has(b.id), at: b.at })),
    j.value,
    F,
    SHADE_MARGIN,
  );
  const ranked0 = bids.map((b) => ({ bid: b, p: ps.get(b.id)!, ev: b.ev })).sort(betterWeighed);
  const chosen0 = w ? (bids.find((b) => b.id === w.id) ?? null) : null;
  const chosen: Bid | null = chosen0 && w ? { ...chosen0, price: w.price, ev: expectedValue(w.p, j.value, w.price, F) } : null;
  const swap = (b: Bid): Bid => (chosen && b.id === chosen.id ? chosen : b);
  const weighedRanked = ranked0.map((x) => ({ bid: swap(x.bid), p: x.p, ev: chosen && x.bid.id === chosen.id ? chosen.ev : x.ev }));
  return {
    chosen,
    plainChoice: chosen,
    ranked: weighedRanked.map((x) => x.bid),
    weighedRanked,
    school,
    moved: false,
    appraisals: school ? Object.fromEntries(bids.map((b) => [b.id, ctx.appraise(b)])) : null,
    countered: null,
    shadeLines: [],
    barred,
  };
}

/** A sentence for the award's `why` on the rule that priced the round, null under today's. */
function ruleLine(rule: LiveAwardRule, d: Decision): string | null {
  if (rule === 'markup-covered') {
    return "Prices are the markup rule's (chosen Dec 5): each firm's expected cost times one plus its agent's markup, never below the markup at which its merges pay for its failures; a win raises the markup and a round lost to a lower price cuts it.";
  }
  if (rule === 'second-price-at-cost') {
    return d.chosen
      ? `Second price at cost: each bid asks its firm's expected cost, and the winner is paid ${d.chosen.price} credits, the price at which its expected value matches the runner-up's, never below its cost.`
      : "Second price at cost: each bid asks its firm's expected cost.";
  }
  return null;
}

/**
 * Awards the job once its window has closed or every eligible agent has bid
 * or sat out; before that it returns null and changes nothing. The highest
 * EV above zero wins and the job moves to `awarded`; with none above zero it
 * goes back to `open` (it reopens next tick) and null is returned. Either
 * way `job.awarded` records every bid considered, every agent that sat out,
 * the choice and why, and the failure cost every EV counted (Dec 3).
 */
export function award(j: Job, now: number = Date.now()): Bid | null {
  const cur = storedJob(j.id);
  if (!cur || cur.status !== 'bidding' || !cur.bidsCloseAt) return null;
  const { bids: entered, satOut } = bidList(cur.id);
  const answered = new Set([...entered.map((b) => b.agentId), ...satOut.map((s) => s.agentId)]);
  // A bid of a firm that went bankrupt or dissolved (spec 2.4) since it bid is never awarded.
  const bids = entered.filter((b) => firm(b.firmId)?.status === 'active');
  const everyone = eligibleAgents(cur).every((a) => answered.has(a.id));
  if (now < Date.parse(cur.bidsCloseAt) && !everyone) return null;

  const ctx = liveContext(cur);
  // The award rule in force (Dec 5): today's on the prices asked, the markup rule on its own prices, or the second price at cost.
  const rules = activeRules();
  const markups = rules.award === 'markup-covered' ? markupState(rules) : null;
  let d: Decision;
  if (markups) {
    const m = markupBids(bids, ctx, markups);
    d = decide(cur, m.priced, ctx);
    markupSettle(markups, m.rows, m.prices, d.chosen ? { agentId: d.chosen.agentId, price: d.chosen.price } : null);
  } else if (rules.award === 'second-price-at-cost') d = decideSecondPrice(cur, bids, ctx);
  else d = decide(cur, bids, ctx);
  const { chosen, plainChoice, ranked, countered, barred, moved } = d;
  const fail = ctx.failure;
  const failText = `a failed attempt would cost the city ${failureWords(fail)}`;
  // Rounds in a row with no award, this one included, and the wait they earn (economy change A).
  // A round the budget held a firm out of does not count: the same firms might bid once it opens.
  // Its wait still grows with the empty rounds in a row, held ones included, or the firms that can bid
  // pay for a round every ten minutes while the others are held (the night of Nov 22). The budget
  // opening for a held firm ends the wait early (openBidding).
  const budgetHeld = !chosen && satOut.some((s) => heldByBudget(s.reason));
  const cs = chosen ? null : coolState(cur.id);
  const emptyRounds = cs ? cs.rounds + (budgetHeld ? 0 : 1) : 0;
  const wait = cs ? coolOffMs(budgetHeld ? cs.streak + 1 : emptyRounds) : 0;
  const barredOut = bids.flatMap((b) => {
    const w = barred.get(b.id);
    return w ? [{ agentId: b.agentId, why: w.reason }] : [];
  });
  const parts: string[] = [];
  if (chosen?.countered) {
    // The counteroffers first, declined ones included, then the choice at the price agreed.
    parts.push(...(countered?.lines ?? []));
    const w = d.school ? d.weighedRanked.find((x) => x.bid.id === chosen.id) : undefined;
    parts.push(`Chose ${describe(chosen)}: the city's counteroffer${w ? `, at a pass probability of ${w.p} with the appraiser's estimate of ${chosen.appraisal} weighed in` : ''}; ${failText}.`);
    const others = ranked.filter((b) => b.id !== chosen.id);
    if (others.length) parts.push(`Also considered: ${others.map(describe).join('; ')}.`);
  } else if (chosen) {
    const w = d.school ? d.weighedRanked.find((x) => x.bid.id === chosen.id) : undefined;
    parts.push(
      w
        ? `Chose ${describe(chosen)}: the highest expected value of ${cur.value} credits with the appraiser's estimate of ${chosen.appraisal} weighed in (pass ${w.p}, EV ${w.ev}), counting the chance of failing, since ${failText}.`
        : `Chose ${describe(chosen)}: the highest expected value of ${cur.value} credits, counting the chance of failing, since ${failText}.`,
    );
    const others = ranked.filter((b) => b !== chosen);
    if (others.length) parts.push(`Also considered: ${others.map(describe).join('; ')}.`);
  } else {
    const again = `the job goes back on the board and opens again after ${waitWords(wait)}${emptyRounds > 1 && !budgetHeld ? ` (${emptyRounds} rounds in a row with no award)` : ''}.`;
    parts.push(bids.length ? `No bid had a positive expected value once the chance of failing is counted, so ${again}` : `No bids came in, so ${again}`);
    if (bids.length) parts.push(`A failed attempt would cost the city ${failureWords(fail)}.`);
    if (budgetHeld) parts.push('The budget held some firms out of this round, so it does not count toward the run of empty rounds, and the job opens again early once the budget lets those firms bid.');
    if (bids.length) parts.push(`Considered: ${ranked.map(describe).join('; ')}.`);
    // Offers the firms declined.
    parts.push(...(countered?.lines ?? []));
  }
  const rl = bids.length ? ruleLine(rules.award, d) : null;
  if (rl) parts.push(rl);
  parts.push(...d.shadeLines);
  if (barredOut.length) parts.push(`Could not win: ${barredOut.map((s) => `${nameOf(s.agentId)} (${s.why})`).join('; ')}.`);
  if (satOut.length) parts.push(`Sat out: ${satOut.map((s) => `${nameOf(s.agentId)} (${s.reason})`).join('; ')}.`);
  if (moved) parts.push(`The appraiser moved the award: without it, ${plainChoice ? describe(plainChoice) : 'no bid'} would have been chosen.`);
  const why = parts.join(' ');

  const data = {
    jobId: cur.id,
    tier: cur.tier,
    considered: ranked,
    // The bidders the award would not let win (winBar) follow those that sat the round out, each with why.
    satOut: [...satOut.map((s) => ({ agentId: s.agentId, reason: s.reason })), ...barredOut.map((s) => ({ agentId: s.agentId, reason: `could not win: ${s.why}` }))],
    chosen,
    why,
    at: new Date(now).toISOString(),
    // No award (nobody eligible, everyone sat out, or no bid worth its price): wait before the next
    // round, since the same firms would bid the same again and each Claude bid spends his plan.
    // The wait doubles with each round in a row that awarded nothing, up to a day.
    coolOffUntil: chosen ? null : new Date(now + wait).toISOString(),
    noAwardRounds: emptyRounds,
    // The budget held a firm out of this empty round: it is not counted, its wait grows with the empty rounds in a row, and it ends early once the budget opens; replay and coolOff read it back.
    budgetHeld,
    // Dec 3: what a failure would cost the city, the F every EV here counts, with the job's value and attempts it was worked out at, so a replay reads the same figures.
    failureCost: fail,
    value: cur.value,
    attempts: cur.attempts,
    // Decision 14: the appraisals the award weighed, and whether they changed the choice (its later rows are then partly its own).
    ...(d.appraisals ? { appraisals: d.appraisals } : {}),
    ...(moved ? { appraiserMoved: true } : {}),
    // The counteroffer (Dec 2): every offer the city made this round, taken or declined, so replay and the books can follow the agreed price.
    ...(countered && countered.offers.length > 0 ? { counteroffers: countered.offers } : {}),
    // Dec 5: the rules this round ran under, from the first economy.rules row on (the treasury pays the winner by its `pay`),
    // and under the markup rule every agent's markup after the round, where the next round starts.
    ...(rules.since !== null ? { economy: { award: rules.award, pay: rules.pay, ...(markups ? { markups: Object.fromEntries(markups) } : {}) } satisfies AwardEconomy } : {}),
  };
  // A shaded, countered or rule-priced winner is stored at the price it is paid, so the run, the treasury and replay read it.
  if (chosen && (chosen.askedPrice !== undefined || chosen.priced)) saveRow(chosen.id, cur.id, { round: cur.bidsCloseAt, bid: chosen });
  if (chosen) transition(cur, 'awarded', { awardedBid: chosen.id });
  else transition(cur, 'open', { bidsCloseAt: null, awardedBid: null });
  record('job.awarded', data);
  emit('job.awarded', data);
  // The winner goes on to the job's district, from the exchange or wherever it stands.
  // One already standing at the site (it won the job again before it went home) has no trip to make: a trip from a point to itself has no route.
  const winner = chosen ? agentById(chosen.agentId) : null;
  const from = winner ? whereIs(winner) : null;
  const to = siteOf(cur.repo);
  if (winner && from && (from.x !== to.x || from.z !== to.z)) startTrip(winner, 'job', cur.id, from, to, now);
  return chosen;
}
