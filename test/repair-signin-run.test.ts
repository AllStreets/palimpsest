/**
 * The one-off repair (tools/repair-signin-run.ts) of run-07818832c569,
 * whose Claude could not sign in on Dec 2 and whose job spent an attempt
 * for it, against a seeded scratch home under the real run and job ids;
 * nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries, record } from '../engine/ledger.js';
import { eligibleAgents } from '../engine/market/bids.js';
import { job, transition } from '../engine/market/jobs.js';
import { balances, refunded, refundEngineFault } from '../engine/market/treasury.js';
import type { Job, Run } from '../shared/types.js';
import { applyRepair, main, planRepair, TARGETS } from '../tools/repair-signin-run.js';
import { addAgent, checks, FULL, makeRepo, postJob, setUp, tearDown } from './guild-fixtures.js';

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-signin-run');
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  await tearDown();
});

const RUN = 'run-07818832c569';
const JOB = 'job-1870da5f7727';
const TEXT = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';

/** The job and run as the runner left them on Dec 2: crashed, the firm excluded, one attempt spent; `refund` the engine-fault refund it already took. */
function crashedOnSignIn(o: { runId?: string; jobId?: string; summary?: string; refund?: boolean } = {}): Job {
  const runId = o.runId ?? RUN;
  const jobId = o.jobId ?? JOB;
  addAgent('sabine-okoro', 'meridian', 'claude:sonnet', { bidsOn: ['low', 'normal', 'high'] });
  const posted = postJob(['**']);
  openDb().prepare("UPDATE jobs SET id = ?, json = json_set(json, '$.id', ?, '$.tier', 'low', '$.value', 20) WHERE id = ?").run(jobId, jobId, posted.id);
  const j = job(jobId) as Job;
  const r: Run = {
    id: runId, jobId, bidId: 'bid-41f7098948c7', agentId: 'sabine-okoro', firmId: 'meridian', repo: FULL, model: 'claude:sonnet', branch: `palimpsest/${jobId}`, dir: null,
    baseSha: 'a'.repeat(40), headSha: null, stage: 'done', outcome: 'crashed', endedReason: 'claude ended with success',
    progress: { toolCalls: 5, filesChanged: 0, testsRun: 0, turns: 4, weightedTokens: 7524.42, credits: 1.25407, refusals: 0 },
    startedAt: '2026-12-02T19:39:23.232Z', endedAt: '2026-12-02T19:39:49.992Z', prNumber: null, prUrl: null, mergeSha: null, inspectionId: null, scar: false, unattended: true, summary: o.summary ?? TEXT,
  };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
  openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.endedAt, 'meridian', runId, 'run', 1.25407, null, JSON.stringify({ kind: 'run' }));
  if (o.refund !== false) refundEngineFault(runId);
  record('run.ended', { runId, jobId, outcome: 'crashed', reason: r.endedReason, summary: r.summary, run: r });
  const moved = transition(transition(transition(j, 'bidding'), 'awarded'), 'running');
  const failed = transition(moved, 'failed', { excludedFirms: [...moved.excludedFirms, 'meridian'] });
  return transition(failed, 'open');
}

function storedRun(id: string): Run {
  return JSON.parse((openDb().prepare('SELECT json FROM runs WHERE id = ?').get(id) as { json: string }).json) as Run;
}

test('the target is run-07818832c569 on job-1870da5f7727 (SMADP)', () => {
  assert.deepEqual(TARGETS, [{ runId: RUN, jobId: JOB }]);
});

test('the repair gives back the attempt, lets Meridian bid again, marks the run the engine\'s, and a second run does nothing', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  crashedOnSignIn();
  const before = job(JOB) as Job;
  assert.equal(before.attempts, 1);
  assert.deepEqual(before.excludedFirms, ['meridian']);
  assert.ok(!eligibleAgents(before).some((a) => a.id === 'sabine-okoro'));
  assert.ok(refunded(RUN), 'the run cost was already given back as an engine fault');
  const balance = balances().meridian ?? 0;

  const plan = planRepair();
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.runs.map((r) => [r.runId, r.jobId, r.refund, r.job?.attempts, r.job?.excludedFirms.to]), [[RUN, JOB, 0, { from: 1, to: 0 }, []]]);
  assert.equal(job(JOB)?.attempts, 1, 'planning writes nothing');

  const backup = applyRepair(plan, Date.now());
  assert.ok(existsSync(backup), 'the database before the repair is kept');
  const after = job(JOB) as Job;
  assert.equal(after.attempts, 0);
  assert.deepEqual(after.excludedFirms, []);
  assert.equal(after.status, 'open');
  assert.ok(eligibleAgents(after).some((a) => a.id === 'sabine-okoro'), 'Sabine may bid again');
  assert.equal(storedRun(RUN).engineFault, true);
  assert.equal(storedRun(RUN).outcome, 'crashed');
  assert.ok(Math.abs((balances().meridian ?? 0) - balance) < 1e-9, 'no second refund');
  const notes = entries().filter((e) => e.kind === 'run.note').map((e) => e.data as { note: string; repair: string });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].repair, 'signin');
  assert.match(notes[0].note, /Claude could not sign in/);

  const again = planRepair();
  assert.deepEqual(again.runs, []);
  assert.deepEqual(again.skipped.map((s) => s.why), ['already repaired']);
});

test('a run not yet refunded gets its cost back too', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  crashedOnSignIn({ refund: false });
  const balance = balances().meridian ?? 0;
  const plan = planRepair();
  assert.equal(plan.runs[0].refund, 1.25407);
  applyRepair(plan, Date.now());
  assert.ok(refunded(RUN));
  assert.ok(Math.abs((balances().meridian ?? 0) - balance - 1.25407) < 1e-6, 'the run cost came back');
});

test('a run that did not end on a sign-in failure is left alone', () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  crashedOnSignIn({ runId: 'run-other', jobId: 'job-other', summary: 'The tests failed.' });
  const plan = planRepair([{ runId: 'run-other', jobId: 'job-other' }, { runId: 'run-missing', jobId: 'job-missing' }]);
  assert.deepEqual(plan.runs, []);
  assert.deepEqual(plan.skipped.map((s) => s.why), ['it did not end on a sign-in failure', 'no such run']);
});

test('a dry run writes nothing, and --apply refuses while the engine answers on its port', async () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  crashedOnSignIn();
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
  const out: string[] = [];
  assert.equal(await main([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /run run-07818832c569 \(meridian, sabine-okoro, job job-1870da5f7727\)/);
  assert.match(out.join('\n'), /attempts 1 > 0/);
  assert.match(out.join('\n'), /Dry run: nothing written/);
  assert.equal(job(JOB)?.attempts, 1);
  const refused: string[] = [];
  assert.equal(await main(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(job(JOB)?.attempts, 1);
  assert.deepEqual(job(JOB)?.excludedFirms, ['meridian']);
  assert.notEqual(storedRun(RUN).engineFault, true);
});

test('--apply with the engine stopped repairs it', async () => {
  makeRepo(checks(), { 'README.md': 'widgets\n' });
  crashedOnSignIn();
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  process.env.PALIMPSEST_PORT = String(port);
  const out: string[] = [];
  assert.equal(await main(['--apply'], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /Repaired\. The database before the repair is at .*before-signin-repair-/);
  assert.equal(job(JOB)?.attempts, 0);
  assert.deepEqual(job(JOB)?.excludedFirms, []);
});
