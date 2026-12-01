/**
 * The one-off repair (tools/repair-toolless-reviews.ts) of the Meridian runs
 * a reviewer with no tools failed on Dec 1, against a seeded scratch home;
 * nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries, record } from '../engine/ledger.js';
import { job, transition } from '../engine/market/jobs.js';
import { balances, refunded } from '../engine/market/treasury.js';
import type { CheckName, CheckResult, Inspection, Job, Run } from '../shared/types.js';
import { applyRepair, main, planRepair } from '../tools/repair-toolless-reviews.js';
import { addAgent, checks, FULL, makeRepo, postJob, setUp, tearDown } from './guild-fixtures.js';

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-toolless');
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  tearDown();
});

const pass = (name: CheckName): CheckResult => ({ name, status: 'pass', detail: name, durationMs: 1, logPath: null, testsRun: null });
const review = (detail: string): CheckResult => ({ name: 'review', status: 'fail', detail: `Anselm Rook (sparrow) did not approve.\n${detail}`, durationMs: 1, logPath: null, testsRun: null });
const TOOLLESS = 'I could not read the repository. The shell tool was unavailable and the diff is the only evidence I have.';

/** Meridian's run `id` on `j`, failed by the review as the runner recorded it, with `cost` credits of work charged. */
function failedByReview(id: string, j: Job, reviewDetail: string, cost: number): Run {
  addAgent('sabine-okoro', 'meridian', 'claude:sonnet');
  const bid = { id: `bid-${id}`, jobId: j.id, firmId: 'meridian', agentId: 'sabine-okoro', confidence: 0.8 };
  record('job.awarded', { jobId: j.id, tier: j.tier, considered: [bid], satOut: [], chosen: bid, why: 'test', at: new Date().toISOString(), coolOffUntil: null });
  const insp: Inspection = {
    id: `insp-${id}`, runId: id, jobId: j.id, repo: FULL, reviewerAgentId: 'anselm-rook', reviewerFirmId: 'sparrow',
    checks: [pass('install'), pass('test'), pass('build'), pass('scope'), review(reviewDetail)], passed: false, pushable: false, design: null, cost: 0, at: new Date().toISOString(), inconclusive: null,
  };
  openDb().prepare('INSERT INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run(insp.id, id, JSON.stringify(insp));
  const r: Run = {
    id, jobId: j.id, bidId: bid.id, agentId: 'sabine-okoro', firmId: 'meridian', repo: FULL, model: 'claude:sonnet', branch: `palimpsest/${j.id}`, dir: null,
    baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), stage: 'done', outcome: 'failed', endedReason: 'The change failed inspection.',
    progress: { toolCalls: 1, filesChanged: 1, testsRun: 0, turns: 1, weightedTokens: 1, credits: cost, refusals: 0 },
    startedAt: '2026-12-01T09:00:00.000Z', endedAt: '2026-12-01T09:10:00.000Z', prNumber: null, prUrl: null, mergeSha: null, inspectionId: insp.id, scar: true, unattended: false, summary: 'done',
  };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
  for (const part of [cost * 0.75, cost * 0.25]) {
    openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.startedAt, 'meridian', id, 'run', part, null, JSON.stringify({ kind: 'run' }));
  }
  record('run.ended', { runId: id, jobId: j.id, outcome: 'failed', reason: r.endedReason, summary: 'done', run: r });
  const cur = job(j.id) as Job;
  const moved = transition(transition(transition(transition(cur, 'bidding'), 'awarded'), 'running'), 'inspecting');
  const failed = transition(moved, 'failed', { excludedFirms: [...moved.excludedFirms, 'meridian'] });
  transition(failed, 'open');
  return r;
}

test('the repair gives Meridian back the run’s cost, its place on the job and its attempt, once', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  const a = postJob(['**']);
  const b = postJob(['docs/**']);
  failedByReview('run-b8f026e77af7', a, TOOLLESS, 8);
  failedByReview('run-92644a8d8b22', b, 'I could not run any commands, because the shell tool is disabled here.', 12);
  const before = balances().meridian ?? 0;

  const plan = planRepair([
    { runId: 'run-b8f026e77af7', jobId: a.id },
    { runId: 'run-92644a8d8b22', jobId: b.id },
  ]);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.runs.map((r) => [r.runId, r.refund, r.job?.attempts, r.job?.excludedFirms.to]), [
    ['run-b8f026e77af7', 8, { from: 1, to: 0 }, []],
    ['run-92644a8d8b22', 12, { from: 1, to: 0 }, []],
  ]);
  assert.equal(job(a.id)?.attempts, 1, 'planning writes nothing');

  const changedBefore = entries().filter((e) => e.kind === 'job.changed').length;
  const backup = applyRepair(plan, Date.now());
  assert.ok(existsSync(backup), 'the database before the repair is kept');
  for (const [id, j] of [['run-b8f026e77af7', a], ['run-92644a8d8b22', b]] as const) {
    assert.ok(refunded(id), `${id} reads as refunded`);
    const after = job(j.id) as Job;
    assert.deepEqual(after.excludedFirms, []);
    assert.equal(after.attempts, 0);
    assert.equal(after.status, 'open', 'the job keeps its status');
  }
  assert.ok(Math.abs((balances().meridian ?? 0) - before - 20) < 1e-6, 'meridian is 20 credits better off');
  const changed = entries().filter((e) => e.kind === 'job.changed').slice(changedBefore);
  assert.equal(changed.length, 2, 'each job records one change, through the engine');
  assert.ok(changed.every((e) => (e.data as { from: string; to: string }).from === (e.data as { to: string }).to));
  const notes = entries().filter((e) => e.kind === 'run.note');
  assert.equal(notes.length, 2);
  assert.match(String((notes[0].data as { note: string }).note), /no tools/);
  const correction = openDb().prepare("SELECT json FROM credits WHERE kind = 'correction'").all() as Array<{ json: string }>;
  assert.equal(correction.length, 2);
  assert.equal((JSON.parse(correction[0].json) as { reason: string }).reason, 'toolless-review');
  // Nothing else is marked: the run stays failed.
  const run = JSON.parse((openDb().prepare('SELECT json FROM runs WHERE id = ?').get('run-b8f026e77af7') as { json: string }).json) as Run;
  assert.equal(run.outcome, 'failed');

  // A second run does nothing.
  const again = planRepair([
    { runId: 'run-b8f026e77af7', jobId: a.id },
    { runId: 'run-92644a8d8b22', jobId: b.id },
  ]);
  assert.deepEqual(again.runs, []);
  assert.deepEqual(again.skipped.map((s) => s.why), ['already repaired', 'already repaired']);
  applyRepair(plan, Date.now() + 1);
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM credits WHERE kind = 'correction'").get() as { n: number }).n, 2, 'applying a stale plan books nothing more');
});

test('a run the review failed for its own reasons is left alone', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  const j = postJob(['**']);
  failedByReview('run-other', j, 'The change breaks the parser.', 5);
  const plan = planRepair([{ runId: 'run-other', jobId: j.id }]);
  assert.deepEqual(plan.runs, []);
  assert.deepEqual(plan.skipped, [{ runId: 'run-other', why: 'the reviewer did not say it had no tools' }]);
});

test('--apply refuses while the engine answers on its port, and a dry run writes nothing', async () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  postJob(['**']);
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as { port: number }).port;
  process.env.PALIMPSEST_PORT = String(port);
  // The default targets do not exist here, so seed one under its real id.
  const j = postJob(['docs/**']);
  failedByReview('run-b8f026e77af7', j, TOOLLESS, 8);
  openDb().prepare('UPDATE jobs SET id = ? WHERE id = ?').run('job-4880bd8acab4', j.id);
  openDb().prepare('UPDATE jobs SET json = json_set(json, \'$.id\', ?) WHERE id = ?').run('job-4880bd8acab4', 'job-4880bd8acab4');
  openDb().prepare('UPDATE runs SET json = json_set(json, \'$.jobId\', ?) WHERE id = ?').run('job-4880bd8acab4', 'run-b8f026e77af7');
  const out: string[] = [];
  assert.equal(await main([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /run run-b8f026e77af7 \(meridian, sabine-okoro, job job-4880bd8acab4\)/);
  assert.match(out.join('\n'), /Dry run: nothing written/);
  assert.equal(refunded('run-b8f026e77af7'), false);
  const refused: string[] = [];
  assert.equal(await main(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(refunded('run-b8f026e77af7'), false);
});
