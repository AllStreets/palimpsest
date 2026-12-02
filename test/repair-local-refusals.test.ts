/**
 * The one-off repair (tools/repair-local-refusals.ts) of the three Meridian
 * runs Wren Sparrow's local review failed on Dec 2 before a local refusal of
 * a green change went to a Claude second opinion, against a seeded scratch
 * home under the real run and job ids; nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries, record } from '../engine/ledger.js';
import { eligibleAgents, tierRecord } from '../engine/market/bids.js';
import { job, transition } from '../engine/market/jobs.js';
import { balances, refunded } from '../engine/market/treasury.js';
import type { CheckName, CheckResult, Inspection, Job, ModelRef, Run } from '../shared/types.js';
import { applyRepair, main, planRepair, TARGETS } from '../tools/repair-local-refusals.js';
import { addAgent, checks, FULL, makeRepo, postJob, setUp, tearDown } from './guild-fixtures.js';

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-local-refusals');
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  await tearDown();
});

const pass = (name: CheckName): CheckResult => ({ name, status: 'pass', detail: name, durationMs: 1, logPath: null, testsRun: null });
const refusal = (detail: string): CheckResult => ({ name: 'review', status: 'fail', detail: `Wren Sparrow (sparrow) did not approve.\n${detail}`, durationMs: 1, logPath: null, testsRun: null });

/** Wren's three refusals of Dec 2, as the inspections keep them. */
const WREN = {
  'run-d8fda1cf0daa': "The engine ran npm test and node --check, but the test's output exceeded the tool's limit, so I could not see the pass/fail summary or the count of 566.",
  'run-3eaa42331400': 'The diff introduces new identifiers like _deriveMapKeyRows, which are not defined in the repository.',
  'run-fdc13568164c': 'The change does not include tests for the `smadp pending list/approve/reject` commands with tier, confidence, and limit filters.',
} as const;

interface Seed {
  reviewerModel?: ModelRef;
  at?: string;
  failing?: CheckResult[];
  secondOpinion?: boolean;
}

/** A low job under the real id `jobId`, and Meridian's run `runId` on it failed by a review, as the runner recorded it, with `cost` credits of work charged. */
function failedByLocalReview(runId: string, jobId: string, detail: string, cost: number, seed: Seed = {}): Job {
  addAgent('sabine-okoro', 'meridian', 'claude:sonnet', { bidsOn: ['low', 'normal', 'high'] });
  addAgent('wren-sparrow', 'sparrow', 'ollama:qwen2.5-coder:7b', { bidsOn: ['low'] });
  const posted = postJob(['**']);
  openDb().prepare('UPDATE jobs SET id = ?, json = json_set(json, \'$.id\', ?, \'$.tier\', \'low\', \'$.value\', 20) WHERE id = ?').run(jobId, jobId, posted.id);
  const j = job(jobId) as Job;
  const bid = { id: `bid-${runId}`, jobId, firmId: 'meridian', agentId: 'sabine-okoro', confidence: 0.7 };
  record('job.awarded', { jobId, tier: 'low', considered: [bid], satOut: [], chosen: bid, why: 'test', at: '2026-12-02T02:30:00.000Z', coolOffUntil: null });
  const review = { ...refusal(detail), ...(seed.secondOpinion ? { secondOpinion: { first: null, claude: null, why: 'asked' } } : {}) } as CheckResult;
  const insp: Inspection = {
    id: `insp-${runId}`, runId, jobId, repo: FULL, reviewerAgentId: 'wren-sparrow', reviewerFirmId: 'sparrow', reviewerModel: seed.reviewerModel ?? 'ollama:qwen2.5-coder:7b',
    checks: seed.failing ?? [pass('install'), pass('test'), pass('build'), pass('scope'), review], passed: false, pushable: false, design: null, cost: 0, at: seed.at ?? '2026-12-02T02:40:52.859Z', inconclusive: null,
  };
  openDb().prepare('INSERT INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run(insp.id, runId, JSON.stringify(insp));
  const r: Run = {
    id: runId, jobId, bidId: bid.id, agentId: 'sabine-okoro', firmId: 'meridian', repo: FULL, model: 'claude:sonnet', branch: `palimpsest/${jobId}`, dir: null,
    baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), stage: 'done', outcome: 'failed', endedReason: 'The change failed inspection.',
    progress: { toolCalls: 1, filesChanged: 1, testsRun: 0, turns: 1, weightedTokens: 1, credits: cost, refusals: 0 },
    startedAt: '2026-12-02T02:32:09.124Z', endedAt: '2026-12-02T02:40:52.897Z', prNumber: null, prUrl: null, mergeSha: null, inspectionId: insp.id, scar: true, unattended: false, summary: 'done',
  };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
  openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.startedAt, 'meridian', runId, 'run', cost, null, JSON.stringify({ kind: 'run' }));
  record('run.ended', { runId, jobId, outcome: 'failed', reason: r.endedReason, summary: 'done', run: r });
  const moved = transition(transition(transition(transition(j, 'bidding'), 'awarded'), 'running'), 'inspecting');
  const failed = transition(moved, 'failed', { excludedFirms: [...moved.excludedFirms, 'meridian'] });
  return transition(failed, 'open');
}

test('the targets are the three runs Wren refused on Dec 2, on F1PixelCup, AUSPEX and SMADP', () => {
  assert.deepEqual(TARGETS, [
    { runId: 'run-d8fda1cf0daa', jobId: 'job-74c9c78b7d09' },
    { runId: 'run-3eaa42331400', jobId: 'job-211dd0c9f315' },
    { runId: 'run-fdc13568164c', jobId: 'job-f2a54317725c' },
  ]);
});

test('the repair lets Sabine Okoro bid on the three jobs again, gives back each attempt and run cost, and the runs no longer count against her low record', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  const costs = [8.5, 3.2, 9.1];
  TARGETS.forEach((t, k) => failedByLocalReview(t.runId, t.jobId, WREN[t.runId as keyof typeof WREN], costs[k]));
  for (const t of TARGETS) {
    const j = job(t.jobId) as Job;
    assert.deepEqual(j.excludedFirms, ['meridian']);
    assert.ok(!eligibleAgents(j).some((a) => a.id === 'sabine-okoro'), 'before: Meridian is kept out');
  }
  assert.deepEqual(tierRecord('sabine-okoro', 'low'), { runs: 3, merges: 0 });
  const before = balances().meridian ?? 0;

  const plan = planRepair();
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.runs.map((r) => [r.runId, r.jobId, r.refund, r.job?.attempts, r.job?.excludedFirms.to]), [
    ['run-d8fda1cf0daa', 'job-74c9c78b7d09', 8.5, { from: 1, to: 0 }, []],
    ['run-3eaa42331400', 'job-211dd0c9f315', 3.2, { from: 1, to: 0 }, []],
    ['run-fdc13568164c', 'job-f2a54317725c', 9.1, { from: 1, to: 0 }, []],
  ]);
  assert.equal(job('job-74c9c78b7d09')?.attempts, 1, 'planning writes nothing');

  const backup = applyRepair(plan, Date.now());
  assert.ok(existsSync(backup), 'the database before the repair is kept');
  for (const t of TARGETS) {
    assert.ok(refunded(t.runId), `${t.runId} reads as refunded`);
    const after = job(t.jobId) as Job;
    assert.deepEqual(after.excludedFirms, []);
    assert.equal(after.attempts, 0);
    assert.equal(after.status, 'open');
    assert.ok(eligibleAgents(after).some((a) => a.id === 'sabine-okoro'), `after: Sabine may bid on ${t.jobId}`);
  }
  assert.ok(Math.abs((balances().meridian ?? 0) - before - 20.8) < 1e-6, 'meridian is 20.8 credits better off');
  // The counteroffer's record guard no longer reads them as her failures.
  assert.deepEqual(tierRecord('sabine-okoro', 'low'), { runs: 0, merges: 0 });
  const notes = entries().filter((e) => e.kind === 'run.note').map((e) => e.data as { note: string; repair: string });
  assert.equal(notes.length, 3);
  assert.ok(notes.every((n) => n.repair === 'local-refusal'));
  assert.match(notes[0].note, /only a local reviewer refused it, before such a refusal went to a Claude second opinion/);
  const correction = openDb().prepare("SELECT json FROM credits WHERE kind = 'correction'").all() as Array<{ json: string }>;
  assert.equal(correction.length, 3);
  assert.equal((JSON.parse(correction[0].json) as { reason: string }).reason, 'local-refusal');
  // The run itself stays as it was.
  const run = JSON.parse((openDb().prepare('SELECT json FROM runs WHERE id = ?').get('run-3eaa42331400') as { json: string }).json) as Run;
  assert.equal(run.outcome, 'failed');

  // A second run does nothing.
  const again = planRepair();
  assert.deepEqual(again.runs, []);
  assert.deepEqual(again.skipped.map((s) => s.why), ['already repaired', 'already repaired', 'already repaired']);
});

test('a refusal that is not a lone local one before the second opinion is left alone', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  failedByLocalReview('run-claude', 'job-claude', 'The change breaks the parser.', 5, { reviewerModel: 'claude:sonnet' });
  failedByLocalReview('run-late', 'job-late', 'The change breaks the parser.', 5, { at: '2026-12-02T09:00:00.000Z' });
  failedByLocalReview('run-asked', 'job-asked', 'The change breaks the parser.', 5, { secondOpinion: true });
  failedByLocalReview('run-red', 'job-red', 'The change breaks the parser.', 5, { failing: [pass('install'), { ...pass('test'), status: 'fail' }, refusal('Tests fail.')] });
  const plan = planRepair([
    { runId: 'run-claude', jobId: 'job-claude' },
    { runId: 'run-late', jobId: 'job-late' },
    { runId: 'run-asked', jobId: 'job-asked' },
    { runId: 'run-red', jobId: 'job-red' },
  ]);
  assert.deepEqual(plan.runs, []);
  assert.deepEqual(plan.skipped.map((s) => s.why), [
    'a Claude reviewer refused it',
    'it was inspected after a local refusal went to a Claude second opinion',
    'a second opinion was asked',
    'checks other than the review failed',
  ]);
});

test('--apply refuses while the engine answers on its port, and a dry run writes nothing', async () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  failedByLocalReview('run-d8fda1cf0daa', 'job-74c9c78b7d09', WREN['run-d8fda1cf0daa'], 8.5);
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
  const out: string[] = [];
  assert.equal(await main([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /run run-d8fda1cf0daa \(meridian, sabine-okoro, job job-74c9c78b7d09\)/);
  assert.match(out.join('\n'), /Dry run: nothing written/);
  assert.equal(refunded('run-d8fda1cf0daa'), false);
  const refused: string[] = [];
  assert.equal(await main(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(refunded('run-d8fda1cf0daa'), false);
  assert.deepEqual(job('job-74c9c78b7d09')?.excludedFirms, ['meridian']);
});
