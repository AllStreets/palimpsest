/**
 * The cost estimator (Dec 3, spec 3.3): what a run is expected to cost its
 * firm, estimated from the city's real finished runs, before the bid.
 *
 * Tier does not predict cost (a Sonnet run costs about the same on a low job
 * as on a normal one), repo and model do. So the estimate is of log1p(run
 * credits) in cells that nest, each pulled toward its parent by n / (n + k):
 *
 *   the city -> the model -> model x tier -> model x repo x tier -> agent x repo x tier
 *
 * The deepest cell the run falls in gives the median (`p50`); the 80th
 * percentile (`p80`) adds the 0.8 quantile of the leave-one-out residuals;
 * the mean (`mean`, the cost the market floors prices at) adds the lognormal
 * correction, expm1(mu + sigma^2 / 2), sigma^2 the residuals' variance.
 * `k` is the shrinkage chosen from SHRINK_GRID by leave-one-out error over
 * the same runs, every time the estimator is fitted. A model with no runs
 * at all is estimated from the city's.
 *
 * The rows are the firm's finished runs (stage `waiting` or `done`), what
 * their model calls cost the firm (the SPEND_KINDS rows with the run's firm),
 * leaving out the engine's own failures (crashed, killed or engineFault),
 * whose charges the city refunds.
 */
import type { Tier } from '../../shared/types.js';
import { openDb } from '../db.js';
import { home } from '../home.js';
import { SPEND_KINDS } from './budget.js';

export interface RunCost {
  agentId: string;
  model: string;
  repo: string;
  tier: Tier;
  credits: number;
  /** When the run ended (its start, for a run whose end is not recorded): what the backtest and replay order by. */
  endedAt: string;
}

/** Which cell the estimate came from, deepest first. */
export type CostLevel = 'agent-repo' | 'model-repo' | 'model-tier' | 'model' | 'city';

export interface CostCell {
  p50: number;
  p80: number;
  /** The expected cost, expm1(mu + sigma^2 / 2): what a firm spends on average, and the floor of shading, the counteroffer and repricing. */
  mean: number;
  level: CostLevel;
  /** Runs in that cell. */
  n: number;
}

export interface CostQuery {
  agentId: string;
  model: string;
  repo: string;
  tier: Tier;
}

export interface Estimator {
  k: number;
  /** Runs it was fitted on. */
  n: number;
  /** The 0.8 quantile of the leave-one-out residuals, in log1p credits. */
  q80: number;
  /** The variance of the leave-one-out residuals, in log1p credits squared. */
  sigma2: number;
  estimate(q: CostQuery): CostCell | null;
}

/** The shrinkage weights tried, in runs' worth of the parent cell. */
export const SHRINK_GRID = [0, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 20] as const;
/** The weight used when there are too few runs to choose one. */
const DEFAULT_K = 3;

const LEVELS: readonly CostLevel[] = ['city', 'model', 'model-tier', 'model-repo', 'agent-repo'];

function keys(q: CostQuery): string[] {
  return ['city', `m ${q.model}`, `mt ${q.model} ${q.tier}`, `mrt ${q.model} ${q.repo} ${q.tier}`, `art ${q.agentId} ${q.repo} ${q.tier}`];
}

type Sums = Map<string, { s: number; n: number }>;

function y(r: RunCost): number {
  return Math.log1p(Math.max(0, Number.isFinite(r.credits) ? r.credits : 0));
}

function cents(x: number): number {
  return Math.round(x * 100) / 100;
}

/** The shrunk mean of log1p credits for a query, and the deepest level with runs; `drop` takes one run's value out of every cell it is in (leave-one-out). */
function predict(sums: Sums, q: CostQuery, k: number, drop: number | null): { mu: number; level: CostLevel; n: number } | null {
  const ks = keys(q);
  let mu = 0;
  let level: CostLevel = 'city';
  let depth = 0;
  for (let i = 0; i < ks.length; i++) {
    const c = sums.get(ks[i]);
    const n = (c?.n ?? 0) - (drop === null ? 0 : 1);
    const s = (c?.s ?? 0) - (drop ?? 0);
    if (i === 0) {
      if (n <= 0) return null;
      mu = s / n;
      depth = n;
      continue;
    }
    if (n <= 0) continue;
    mu = (s + k * mu) / (n + k);
    level = LEVELS[i];
    depth = n;
  }
  return { mu, level, n: depth };
}

function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Fits the estimator on `runs`; null when there are none. */
export function fitEstimator(runs: readonly RunCost[]): Estimator | null {
  if (runs.length === 0) return null;
  const sums: Sums = new Map();
  for (const r of runs) {
    for (const key of keys(r)) {
      const c = sums.get(key) ?? { s: 0, n: 0 };
      c.s += y(r);
      c.n += 1;
      sums.set(key, c);
    }
  }
  let k: number = DEFAULT_K;
  let residuals: number[] = [];
  if (runs.length >= 2) {
    let best = Infinity;
    for (const cand of SHRINK_GRID) {
      const res: number[] = [];
      for (const r of runs) {
        const p = predict(sums, r, cand, y(r));
        if (p) res.push(y(r) - p.mu);
      }
      const mae = res.reduce((a, b) => a + Math.abs(b), 0) / Math.max(1, res.length);
      // Ties go to the larger weight: the steadier estimate.
      if (mae <= best + 1e-12) {
        best = mae;
        k = cand;
        residuals = res;
      }
    }
  }
  const q80 = Math.max(0, quantile(residuals, 0.8));
  const sigma2 = residuals.length > 1 ? residuals.reduce((s, r) => s + r * r, 0) / residuals.length - (residuals.reduce((s, r) => s + r, 0) / residuals.length) ** 2 : 0;
  return {
    k,
    n: runs.length,
    q80,
    sigma2,
    estimate(q) {
      const p = predict(sums, q, k, null);
      if (!p) return null;
      const p50 = cents(Math.expm1(p.mu));
      return { p50, p80: Math.max(p50, cents(Math.expm1(p.mu + q80))), mean: Math.max(p50, cents(Math.expm1(p.mu + sigma2 / 2))), level: p.level, n: p.n };
    },
  };
}

/**
 * The estimator against the tier-mean baseline on the last `last` runs (spec
 * 3.6, Stage 1's done line): each run estimated from the runs that ended
 * before it, the error in log1p credits. The baseline is the mean of the
 * earlier runs on its tier (the city's mean when its tier has none).
 */
export function backtest(runs: readonly RunCost[], last = 30): { n: number; mae: number; baselineMae: number } {
  const sorted = [...runs].sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  let n = 0;
  let err = 0;
  let base = 0;
  for (let i = Math.max(0, sorted.length - last); i < sorted.length; i++) {
    const r = sorted[i];
    const train = sorted.filter((x) => x.endedAt < r.endedAt);
    const e = fitEstimator(train)?.estimate(r);
    if (!e) continue;
    const same = train.filter((x) => x.tier === r.tier);
    const pool = same.length ? same : train;
    const mean = pool.reduce((s, x) => s + y(x), 0) / pool.length;
    err += Math.abs(y(r) - Math.log1p(e.p50));
    base += Math.abs(y(r) - mean);
    n++;
  }
  return { n, mae: n ? Math.round((err / n) * 1e4) / 1e4 : 0, baselineMae: n ? Math.round((base / n) * 1e4) / 1e4 : 0 };
}

/** Where an estimate came from, in plain words: "the city's estimate from 12 low runs on claude:sonnet on a/b". */
export function costWords(c: CostCell, q: CostQuery): string {
  const runs = (n: number) => `${n} ${n === 1 ? 'run' : 'runs'}`;
  switch (c.level) {
    case 'agent-repo':
      return `the city's estimate from the agent's ${runs(c.n)} on ${q.tier} jobs on ${q.repo}`;
    case 'model-repo':
      return `the city's estimate from ${runs(c.n)} on ${q.model} on ${q.tier} jobs on ${q.repo}`;
    case 'model-tier':
      return `the city's estimate from ${runs(c.n)} on ${q.model} on ${q.tier} jobs`;
    case 'model':
      return `the city's estimate from ${runs(c.n)} on ${q.model}`;
    default:
      return `the city's estimate from all its ${runs(c.n)}, as ${q.model} has none`;
  }
}

// ---------------------------------------------------------------- the live rows

/**
 * Every finished run's cost to its firm, as the estimator reads it; `before`
 * (an ISO time) keeps the runs that ended before it, for the replay.
 */
export function runCosts(before: string | null = null): RunCost[] {
  const kinds = SPEND_KINDS.map(() => '?').join(', ');
  const rows = openDb()
    .prepare(
      `SELECT json_extract(r.json, '$.agentId') AS agentId, COALESCE(json_extract(r.json, '$.model'), (SELECT json_extract(a.json, '$.model') FROM agents a WHERE a.id = json_extract(r.json, '$.agentId'))) AS model, r.repo AS repo, json_extract(j.json, '$.tier') AS tier,
              COALESCE(json_extract(r.json, '$.endedAt'), json_extract(r.json, '$.startedAt')) AS endedAt,
              COALESCE((SELECT SUM(c.amount) FROM credits c WHERE c.run_id = r.id AND c.firm_id = json_extract(r.json, '$.firmId') AND c.kind IN (${kinds})), 0) AS credits
       FROM runs r JOIN jobs j ON j.id = r.job_id
       WHERE r.stage IN ('waiting', 'done')
         AND COALESCE(json_extract(r.json, '$.outcome'), '') NOT IN ('crashed', 'killed') AND json_extract(r.json, '$.engineFault') IS NOT 1`,
    )
    .all(...SPEND_KINDS) as Array<{ agentId: string | null; model: string | null; repo: string; tier: Tier | null; endedAt: string | null; credits: number }>;
  return rows
    .filter((r) => r.agentId && r.model && r.tier && r.endedAt && (before === null || r.endedAt < before))
    .map((r) => ({ agentId: r.agentId!, model: r.model!, repo: r.repo, tier: r.tier!, endedAt: r.endedAt!, credits: Number(r.credits) }));
}

/** How long a fitted estimator serves before it is fitted again, though no run has finished (a finished run's later charges). */
export const REFIT_MS = 60_000;

let memo: { sig: string; at: number; est: Estimator | null } | null = null;

/**
 * The estimator fitted on the live runs: fitted again when a run finishes
 * (the count of finished runs changes) or REFIT_MS after the last fit, never
 * on every charge written.
 */
export function liveEstimator(now: number = Date.now()): Estimator | null {
  const r = openDb().prepare("SELECT COUNT(*) AS n FROM runs WHERE stage IN ('waiting', 'done')").get() as { n: number };
  const sig = `${home()} ${r.n}`;
  if (memo && memo.sig === sig && now - memo.at < REFIT_MS) return memo.est;
  const est = fitEstimator(runCosts());
  memo = { sig, at: now, est };
  return est;
}
