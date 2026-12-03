import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backtest, fitEstimator, SHRINK_GRID, type RunCost } from '../engine/market/cost-estimate.js';

let t = Date.parse('2026-11-20T00:00:00.000Z');
function run(agentId: string, model: string, repo: string, tier: 'low' | 'normal' | 'high', credits: number): RunCost {
  t += 60_000;
  return { agentId, model, repo, tier, credits, endedAt: new Date(t).toISOString() };
}

/** The shape of Dec 2: Sonnet runs cost about 4.6 on ONEXUS and 8.5 on SMADP whatever the tier; local runs next to nothing. */
function city(): RunCost[] {
  const out: RunCost[] = [];
  for (let k = 0; k < 8; k++) out.push(run('sabine', 'claude:sonnet', 'a/onexus', k % 2 ? 'low' : 'normal', 4.2 + (k % 3) * 0.4));
  for (let k = 0; k < 8; k++) out.push(run('anselm', 'claude:sonnet', 'a/smadp', k % 2 ? 'low' : 'normal', 8.1 + (k % 3) * 0.4));
  for (let k = 0; k < 5; k++) out.push(run('oskar', 'ollama:qwen3-coder', 'a/onexus', 'normal', 0.9 + k * 0.1));
  return out;
}

test('the estimator prices a Sonnet job by its repo, not one Sonnet-wide figure', () => {
  const e = fitEstimator(city());
  assert.ok(e);
  assert.ok((SHRINK_GRID as readonly number[]).includes(e.k));
  const onexus = e.estimate({ agentId: 'tamsin', model: 'claude:sonnet', repo: 'a/onexus', tier: 'low' });
  const smadp = e.estimate({ agentId: 'tamsin', model: 'claude:sonnet', repo: 'a/smadp', tier: 'low' });
  assert.ok(onexus && smadp);
  // A new Sonnet hire (no runs of its own) is estimated from Sonnet's runs on the repo.
  assert.equal(onexus.level, 'model-repo');
  assert.ok(onexus.p50 > 3.5 && onexus.p50 < 5.5, `ONEXUS ${onexus.p50}`);
  assert.ok(smadp.p50 > 7 && smadp.p50 < 9.5, `SMADP ${smadp.p50}`);
  // The 80th percentile is never under the median, and the mean (the lognormal correction, mu + sigma^2 / 2) is at least the median.
  assert.ok(onexus.p80 >= onexus.p50);
  assert.ok(onexus.mean >= onexus.p50);
  assert.equal(onexus.mean, Math.round(Math.expm1(Math.log1p(onexus.p50) + e.sigma2 / 2) * 100) / 100);
  assert.ok(e.sigma2 > 0);
});

test('a local model is estimated from its own runs, far below Sonnet’s; a model with no runs falls back to the city', () => {
  const e = fitEstimator(city())!;
  const oskar = e.estimate({ agentId: 'oskar', model: 'ollama:qwen3-coder', repo: 'a/onexus', tier: 'normal' })!;
  assert.equal(oskar.level, 'agent-repo');
  assert.ok(oskar.p50 < 2, `oskar ${oskar.p50}`);
  const unseen = e.estimate({ agentId: 'nova', model: 'mlx:grad-1', repo: 'a/elsewhere', tier: 'high' })!;
  assert.equal(unseen.level, 'city');
  assert.equal(unseen.n, 21);
});

test('the shrinkage grid reaches no pooling at all, and a quarter run', () => {
  assert.deepEqual(SHRINK_GRID.slice(0, 3), [0, 0.25, 0.5]);
  // With identical runs everywhere, nothing to shrink: the mean is the median.
  const e = fitEstimator([run('a', 'm', 'r', 'low', 4), run('a', 'm', 'r', 'low', 4)])!;
  assert.deepEqual(e.estimate({ agentId: 'a', model: 'm', repo: 'r', tier: 'low' }), { p50: 4, p80: 4, mean: 4, level: 'agent-repo', n: 2 });
});

test('no runs, no estimate', () => {
  assert.equal(fitEstimator([]), null);
});

test('backtest: on the last runs, each estimated from the runs before it, the estimator beats the tier mean', () => {
  const runs = city();
  // Interleave so each repo and model keeps arriving to the end.
  const mixed = [...runs].sort((a, b) => (a.agentId + a.endedAt).localeCompare(b.agentId + b.endedAt));
  let s = Date.parse('2026-11-25T00:00:00.000Z');
  const order = [0, 8, 16, 1, 9, 17, 2, 10, 18, 3, 11, 19, 4, 12, 20, 5, 13, 6, 14, 7, 15].map((i) => ({ ...mixed[i], endedAt: new Date((s += 60_000)).toISOString() }));
  const b = backtest(order, 10);
  assert.equal(b.n, 10);
  assert.ok(b.mae < b.baselineMae, `estimator ${b.mae} vs tier mean ${b.baselineMae}`);
});
