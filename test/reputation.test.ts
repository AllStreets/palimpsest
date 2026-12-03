import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { record } from '../engine/ledger.js';
import { agent, seedFirms } from '../engine/market/firms.js';
import { agentCalibration, eraFor, modelFamily, reputation } from '../engine/market/reputation.js';
import { openDb } from '../engine/db.js';
import type { Bid } from '../shared/types.js';

let tempDir: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-reputation-test-'));
  process.env.PALIMPSEST_HOME = tempDir;
  seedFirms(['qwen3-coder:30b-a3b-q4_K_M', 'gpt-oss:20b', 'qwen2.5-coder:7b', 'qwen3:1.7b']);
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  rmSync(tempDir, { recursive: true, force: true });
});

function bid(jobId: string, firmId: string, agentId: string, confidence: number): Bid {
  return {
    id: `bid-${jobId}-${firmId}`,
    jobId,
    firmId,
    agentId,
    plan: 'Read the failing test, fix the parser, add a case.',
    price: 20,
    confidence,
    calibrated: confidence,
    appraisal: null,
    ev: 10,
    cost: 1,
    at: '2026-11-10T09:00:00.000Z',
  };
}

test('reputation of a new firm has null rates and era from capability', () => {
  const r = reputation('meridian');
  assert.equal(r.firmId, 'meridian');
  assert.deepEqual(r.passRate, { small: null, medium: null, large: null });
  assert.equal(r.passRateAll, null);
  assert.equal(r.brier, null);
  assert.equal(r.durability, null);
  assert.equal(r.samples, 0);
  assert.equal(r.overclaim, 0.15);
  assert.equal(r.score, 0.5);
  // Every unknown term counts at 0.5, which is glass for an opus firm.
  assert.equal(r.era, 'glass');
  // A 1.7B agent can climb no higher than brick, whatever its firm's score.
  assert.equal(eraFor(agent('juno-pike')!), 'brick');
  assert.equal(eraFor(agent('hal-meridian')!), 'glass');
});

test('reputation after three merges and one scar has passRate 0.75 and a Brier score', () => {
  const firmId = 'ashlar-vane';
  for (const [i, size] of (['small', 'small', 'medium', 'medium'] as const).entries()) {
    const jobId = `job-${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, firmId, 'ines-ashlar', 0.8), considered: [], satOut: [], why: 'best EV' });
    if (i < 3) {
      record('merge.detected', { jobId, runId: `run-${i}`, size });
    } else {
      record('floor.scarred', { jobId, runId: `run-${i}`, size });
    }
  }
  // Another firm's award and outcome never count for this one.
  record('job.awarded', { jobId: 'job-x', chosen: bid('job-x', 'quickset', 'mack-quickset', 0.9), considered: [], satOut: [], why: '' });
  record('merge.detected', { jobId: 'job-x', runId: 'run-x', size: 'small' });

  const r = reputation(firmId);
  assert.equal(r.samples, 4);
  assert.equal(r.passRateAll, 0.75);
  assert.equal(r.passRate.small, 1);
  assert.equal(r.passRate.medium, 0.5);
  assert.equal(r.passRate.large, null);
  // Brier: three (0.8 - 1)^2 = 0.04 and one (0.8 - 0)^2 = 0.64, mean 0.19.
  assert.ok(r.brier !== null && Math.abs(r.brier - 0.19) < 1e-9);
  assert.equal(r.durability, 1);
  // overclaim: mean of (0.8 - 1) * 3 and 0.8, so 0.05.
  assert.ok(Math.abs(r.overclaim - 0.05) < 1e-9);
  assert.ok(Math.abs(r.score - (0.5 * 0.75 + 0.3 * 0.81 + 0.2 * 1)) < 1e-9);

  record('merge.reverted', { jobId: 'job-0', runId: 'run-0' });
  const later = reputation(firmId);
  assert.ok(later.durability !== null && Math.abs(later.durability - 2 / 3) < 1e-9);
});

test('a job resolves once: a merge after a failed attempt counts for the firm that merged it', () => {
  record('job.awarded', { jobId: 'job-r', chosen: bid('job-r', 'kiln', 'oskar-kiln', 0.6), considered: [], satOut: [], why: '' });
  record('inspection.done', { inspection: { jobId: 'job-r', runId: 'run-a', passed: false } });
  record('floor.scarred', { jobId: 'job-r', runId: 'run-a', size: 'large' });
  record('job.awarded', { jobId: 'job-r', chosen: bid('job-r', 'meridian', 'hal-meridian', 0.9), considered: [], satOut: [], why: '' });
  record('merge.detected', { jobId: 'job-r', runId: 'run-b', size: 'large' });
  assert.equal(reputation('kiln').samples, 1);
  assert.equal(reputation('kiln').passRateAll, 0);
  assert.equal(reputation('meridian').samples, 1);
  assert.equal(reputation('meridian').passRate.large, 1);
});

test('a run a repair took back from its firm is no outcome: the calibration and the firm’s record honour it as the record guard does', () => {
  // Dec 3: two pnpm runs on ONEXUS-Agents ended `failed` with no change; tools/repair-toolchain-runs.ts later ended them as
  // the engine's with a `run.note`, but the ledger's run.ended still says failed, and the calibration read it.
  record('job.awarded', { jobId: 'job-t1', chosen: bid('job-t1', 'kiln', 'oskar-kiln', 0.85), considered: [], satOut: [], why: '' });
  record('run.ended', { runId: 'run-t1', jobId: 'job-t1', outcome: 'failed', run: { id: 'run-t1', jobId: 'job-t1', outcome: 'failed' } });
  // A lone local refusal, pardoned (tools/repair-local-refusals.ts): its failure came through the inspection and the scar.
  record('job.awarded', { jobId: 'job-t2', chosen: bid('job-t2', 'kiln', 'oskar-kiln', 0.85), considered: [], satOut: [], why: '' });
  record('inspection.done', { inspection: { jobId: 'job-t2', runId: 'run-t2', passed: false } });
  record('floor.scarred', { jobId: 'job-t2', runId: 'run-t2', size: 'small' });
  record('run.ended', { runId: 'run-t2', jobId: 'job-t2', outcome: 'failed', run: { id: 'run-t2', jobId: 'job-t2', outcome: 'failed' } });
  // A real failure, with an unrelated note on its run: it stands.
  record('job.awarded', { jobId: 'job-t3', chosen: bid('job-t3', 'kiln', 'oskar-kiln', 0.85), considered: [], satOut: [], why: '' });
  record('run.ended', { runId: 'run-t3', jobId: 'job-t3', outcome: 'failed', run: { id: 'run-t3', jobId: 'job-t3', outcome: 'failed' } });
  record('run.note', { runId: 'run-t3', jobId: 'job-t3', note: 'main moved since the checks ran; the PR waits for you' });
  assert.equal(agentCalibration('oskar-kiln').samples, 3, 'before the repairs, all three count against him');

  record('run.note', { runId: 'run-t1', jobId: 'job-t1', firmId: 'kiln', note: 'repaired', repair: 'toolchain', was: { outcome: 'failed' } });
  record('run.note', { runId: 'run-t2', jobId: 'job-t2', firmId: 'kiln', note: 'repaired', repair: 'local-refusal' });
  const c = agentCalibration('oskar-kiln');
  assert.equal(c.samples, 1, 'only the real failure is his');
  assert.equal(reputation('kiln').samples, 1);
  assert.equal(reputation('kiln').passRateAll, 0);

  // The job is still open to an outcome: the next award on it resolves as usual.
  record('job.awarded', { jobId: 'job-t1', chosen: bid('job-t1', 'meridian', 'hal-meridian', 0.8), considered: [], satOut: [], why: '' });
  record('merge.detected', { jobId: 'job-t1', runId: 'run-t4', size: 'small' });
  assert.equal(reputation('meridian').samples, 1);
  assert.equal(reputation('meridian').passRateAll, 1);
  assert.equal(agentCalibration('oskar-kiln').samples, 1);
});

test('calibration is each agent’s own: a new agent is not charged its firm’s record', () => {
  // Wren and Juno boast and fail, eight times between them.
  for (let i = 0; i < 8; i++) {
    const jobId = `job-s${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, 'sparrow', i % 2 ? 'juno-pike' : 'wren-sparrow', 0.9), considered: [], satOut: [], why: '' });
    record('run.ended', { run: { jobId, outcome: 'failed' } });
  }
  assert.equal(reputation('sparrow').overclaim, 0.9, 'the firm’s record stands, for its page');
  // Wren's own four failures at 0.9, weighed with three bids' worth of his start: alone on his model, he starts from
  // the city's other local models (Dec 3), Juno's four failures at 0.9, so 6.3 / 7.
  assert.deepEqual(agentCalibration('wren-sparrow'), { agentId: 'wren-sparrow', overclaim: 0.9, samples: 4, start: { overclaim: 0.9, from: 'kind', samples: 4 } });
  // Anselm, hired today, has no record of his own: he is charged the new agent overclaim, not his firm's.
  assert.deepEqual(agentCalibration('anselm-rook'), { agentId: 'anselm-rook', overclaim: 0.15, samples: 0 });

  // Each merge at 0.8 pulls his trim down a step: 0.45 / 4, 0.45 / 5, 0.45 / 6.
  for (let i = 0; i < 3; i++) {
    const jobId = `job-a${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, 'sparrow', 'anselm-rook', 0.8), considered: [], satOut: [], why: '' });
    record('merge.detected', { jobId, runId: `run-a${i}`, size: 'medium' });
    const c = agentCalibration('anselm-rook');
    assert.equal(c.samples, i + 1);
    assert.equal(c.overclaim, [0.1125, 0.09, 0.075][i]);
  }
});

test('a new agent starts from its model’s record, not the generic overclaim; a graduate from its parent’s (Dec 3, spec 3.2)', () => {
  // Oskar boasts and fails four times on qwen3-coder; Bruno, on the same model, has no record of his own.
  for (let i = 0; i < 4; i++) {
    const jobId = `job-o${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, 'kiln', 'oskar-kiln', 0.9), considered: [], satOut: [], why: '' });
    record('run.ended', { run: { jobId, outcome: 'failed' } });
  }
  assert.deepEqual(agentCalibration('bruno-kiln'), { agentId: 'bruno-kiln', overclaim: 0.9, samples: 0, start: { overclaim: 0.9, from: 'model', samples: 4 } });
  // Oskar's own start is the others' record on his model: Bruno has none, so his is the generic one.
  assert.equal(agentCalibration('oskar-kiln').overclaim, 0.578571429);
  assert.equal(agentCalibration('oskar-kiln').start, undefined);
  // Ines merges at 0.8 on Sonnet: Teodor, also on Sonnet, starts with no trim at all.
  for (let i = 0; i < 3; i++) {
    const jobId = `job-i${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, 'ashlar-vane', 'ines-ashlar', 0.8), considered: [], satOut: [], why: '' });
    record('merge.detected', { jobId, runId: `run-i${i}`, size: 'small' });
  }
  assert.equal(agentCalibration('teodor-vane').overclaim, 0);
  // A graduate on Qwen2.5-Coder 7B starts from Wren's record on qwen2.5-coder:7b, its parent.
  for (let i = 0; i < 2; i++) {
    const jobId = `job-w${i}`;
    record('job.awarded', { jobId, chosen: bid(jobId, 'sparrow', 'wren-sparrow', 0.7), considered: [], satOut: [], why: '' });
    record('run.ended', { run: { jobId, outcome: 'failed' } });
  }
  const grad = { ...agent('wren-sparrow')!, id: 'grad-1', name: 'Grad One', model: 'mlx:grad-1', lineage: { origin: 'school', parents: [], generation: 0, at: '2026-12-02T00:00:00.000Z' } };
  openDb().prepare('INSERT INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(grad.id, grad.firmId, JSON.stringify(grad));
  openDb().prepare('INSERT INTO graduates (id, json) VALUES (?, ?)').run('g1', JSON.stringify({ id: 'g1', model: 'mlx:grad-1', base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit', agentId: 'grad-1' }));
  assert.equal(modelFamily('mlx-community/Qwen2.5-Coder-7B-Instruct-4bit'), modelFamily('ollama:qwen2.5-coder:7b'));
  assert.deepEqual(agentCalibration('grad-1').start, { overclaim: 0.7, from: 'parent', samples: 2 });
});
