import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { fitEstimator, type RunCost } from '../engine/market/cost-estimate.js';
import { postManualJob } from '../engine/market/jobs.js';
import { breakEvenValue, pricingHint, tierProposals } from '../engine/market/pricing-hints.js';
import { getSettings } from '../engine/settings.js';
import { FAILURE_ATTEMPT_SHARE, REVIEWER_SHARE } from '../shared/market-rules.js';
import { MIN_PROPOSAL_MERGES } from '../shared/economy.js';
import { FULL, addAgent, addFirm, checks, makeRepo, setUp, tearDown } from './guild-fixtures.js';

beforeEach(() => setUp('pricing-hints'));
afterEach(async () => {
  await tearDown();
});

let t = Date.parse('2026-11-20T00:00:00.000Z');
const run = (agentId: string, credits: number, tier: 'low' | 'normal' = 'low'): RunCost => ({ agentId, model: 'claude:sonnet', repo: FULL, tier, credits, endedAt: new Date((t += 60_000)).toISOString() });

test('the break-even value: p V - P - (1 - p)(R + 0.3 V) = 0', () => {
  const v = breakEvenValue(9, 0.65, 1.5)!;
  const share = REVIEWER_SHARE + FAILURE_ATTEMPT_SHARE;
  assert.ok(Math.abs(0.65 * v - 9 - 0.35 * (1.5 + share * v)) < 0.01, `${v}`);
  assert.equal(breakEvenValue(9, 0.2, 1.5), null, 'too low a merge rate never breaks even');
});

test('pricing hints are off by default; the hint places a job by its likeliest winner and flags one unlikely to clear', () => {
  assert.equal(getSettings().pricingHints, false);
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  addFirm('meridian');
  addAgent('sabine', 'meridian', 'claude:sonnet', { bidsOn: ['low', 'normal', 'high'] });
  const runs = [...[3, 4, 5, 6, 7, 8, 9, 10, 11].map((c) => run('anselm', c)), ...[4, 4.5, 5].map((c) => run('sabine', c))];
  const est = fitEstimator(runs);
  const j = postManualJob({ repo: FULL, title: 'Change it', body: 'b' });
  const h = pricingHint({ ...j, tier: 'low', value: 20 }, est, runs)!;
  assert.ok(h);
  assert.equal(h.agentId, 'sabine');
  assert.ok(['small', 'medium', 'large'].includes(h.size));
  assert.ok(h.p80 >= h.p50);
  // At a value of 2, no chance of passing covers the cost.
  const cheap = pricingHint({ ...j, tier: 'low', value: 2 }, est, runs)!;
  assert.equal(cheap.underpriced, true);
  assert.match(cheap.why, /^Unlikely to clear at this value/);
  assert.equal(pricingHint({ ...j, tier: 'low', value: 20 }, null, runs), null, 'no estimate, no hint');
});

test('tier proposals: the figures per tier, and no suggested value before 30 merges', () => {
  const runs = [run('a', 5), run('a', 6), run('a', 7, 'normal')];
  const ps = tierProposals(new Date().toISOString(), runs);
  assert.deepEqual(ps.map((p) => p.tier), ['low', 'normal', 'high']);
  const low = ps[0];
  assert.equal(low.runs, 2);
  assert.equal(low.suggested, null);
  assert.match(low.why, new RegExp(`no suggestion before ${MIN_PROPOSAL_MERGES} merges`));
});
