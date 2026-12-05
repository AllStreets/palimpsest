import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backtest, fitEstimator, heldOut, SHRINK_GRID, type RunCost } from '../engine/market/cost-estimate.js';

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
  // (Worked from the rounded median, so to within a cent or two.)
  assert.ok(Math.abs(onexus.mean - Math.expm1(Math.log1p(onexus.p50) + e.sigma2 / 2)) < 0.03, `mean ${onexus.mean}`);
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

test('one dear run in a deep cell does not set the price (the 13.3 cluster of Dec 3): each level has its own weight', () => {
  // Sonnet runs cost 4 to 7 across many repos; one run on a new repo cost 12.36 (it came after two crashes).
  const runs: RunCost[] = [];
  const repos = ['a/onexus', 'a/smadp', 'a/beagle', 'a/auspex', 'a/crucible', 'a/f1'];
  for (let k = 0; k < 36; k++) runs.push(run(k % 3 ? 'sabine' : 'anselm', 'claude:sonnet', repos[k % repos.length], k % 2 ? 'low' : 'normal', 4 + ((k * 7) % 10) * 0.3 + (k % 4 === 0 ? 3 : 0)));
  runs.push(run('sabine', 'claude:sonnet', 'a/ember', 'low', 12.36));
  const e = fitEstimator(runs)!;
  assert.deepEqual(Object.keys(e.ks).sort(), ['agent-repo', 'model', 'model-repo', 'model-tier']);
  for (const k of Object.values(e.ks)) assert.ok((SHRINK_GRID as readonly number[]).includes(k));
  assert.equal(e.k, e.ks['agent-repo']);
  const ember = e.estimate({ agentId: 'sabine', model: 'claude:sonnet', repo: 'a/ember', tier: 'low' })!;
  assert.equal(ember.level, 'agent-repo');
  // One run at 12.36 against a model whose runs are about 5.5: the estimate stays near the model's, not near the one run.
  assert.ok(ember.mean < 9, `ember mean ${ember.mean}`);
  assert.ok(ember.p50 < 8, `ember p50 ${ember.p50}`);
});

test('the estimator is deterministic: the same runs give the same weights and figures', () => {
  const a = fitEstimator(city())!;
  const b = fitEstimator([...city()].reverse())!;
  assert.deepEqual(a.ks, b.ks);
  const q = { agentId: 'sabine', model: 'claude:sonnet', repo: 'a/onexus', tier: 'low' as const };
  assert.deepEqual(a.estimate(q), b.estimate(q));
});

test('held out by time: each run is estimated from the runs before it; the shared weight of before Dec 5 can be asked for', () => {
  const runs = city();
  const from = runs[10].endedAt;
  const h = heldOut(runs, from);
  assert.equal(h.n, runs.length - 10);
  assert.ok(h.coverage >= 0 && h.coverage <= 1);
  assert.ok(h.mae >= 0 && h.meanAbs >= 0);
  const shared = fitEstimator(runs, { shared: true })!;
  assert.equal(new Set(Object.values(shared.ks)).size, 1);
  assert.equal(heldOut(runs, '2099-01-01T00:00:00.000Z').n, 0);
});
