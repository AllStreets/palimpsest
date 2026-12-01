/**
 * The one-off that pays the advance on jobs already waiting when the advance
 * began (tools/pay-advances.ts), in a temp home; nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries, record } from '../engine/ledger.js';
import { seedFirms } from '../engine/market/firms.js';
import { balances, installTreasury, replayBalances } from '../engine/market/treasury.js';
import { emit } from '../engine/events.js';
import { START_BALANCE } from '../shared/market-rules.js';
import type { Bid, Inspection, Job } from '../shared/types.js';
import { applyAdvances, describeAdvances, main, planAdvances } from '../tools/pay-advances.js';
import { HOUR, setUp, tearDown } from './guild-fixtures.js';

const NOW = Date.parse('2026-12-01T09:00:00.000Z');
const INSTALLED = ['qwen3-coder:30b-a3b-q4_K_M', 'gpt-oss:20b', 'qwen2.5-coder:7b', 'qwen3:1.7b'];

let uninstall: () => void = () => {};
beforeEach(() => {
  setUp('pay-advances');
  seedFirms(INSTALLED, new Date(NOW - HOUR));
});
afterEach(async () => {
  uninstall();
  uninstall = () => {};
  await tearDown();
});

let n = 0;
function waitingJob(firmId: string, price: number, o: { status?: Job['status']; haltedFrom?: Job['status'] | null; passed?: boolean; inspected?: boolean } = {}): Job {
  const id = `job-w${n++}`;
  const runId = `run-${id}`;
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId, agentId: 'dagny-hollis', plan: 'do it', price, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 10, cost: 3, at: new Date(NOW).toISOString() };
  const job: Job = {
    id,
    repo: 'acme/widgets',
    source: 'manual',
    issue: null,
    url: null,
    title: `Change the widgets ${id}`,
    body: '',
    scope: ['**'],
    acceptance: [],
    tier: 'normal',
    value: 60,
    status: o.status ?? 'waiting',
    attempts: 0,
    postedAt: new Date(NOW).toISOString(),
    bidsCloseAt: null,
    awardedBid: bid.id,
    runId,
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: o.haltedFrom ?? null,
  };
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(job.id, job.repo, job.status, JSON.stringify(job));
  if (o.inspected !== false) {
    const insp: Inspection = { id: `insp-${runId}`, runId, jobId: id, repo: job.repo, reviewerAgentId: null, reviewerFirmId: null, checks: [], passed: o.passed ?? true, pushable: false, design: null, cost: 4, at: new Date(NOW).toISOString(), inconclusive: null };
    record('inspection.done', { inspection: insp, summary: 'x' });
  }
  return job;
}

test('a dry run names every waiting job and what it would pay, and writes nothing', async () => {
  waitingJob('meridian', 10);
  waitingJob('meridian', 7);
  waitingJob('meridian', 8, { status: 'halted', haltedFrom: 'waiting' });
  waitingJob('kiln', 20, { passed: false });
  waitingJob('kiln', 20, { inspected: false });
  waitingJob('kiln', 20, { status: 'halted', haltedFrom: 'open' });
  const plan = planAdvances();
  assert.equal(plan.lines.length, 5, 'the job halted from open is not waiting');
  assert.deepEqual(plan.lines.filter((l) => !l.skip).map((l) => l.advance), [5, 3.5, 4]);
  assert.deepEqual(plan.firms, [{ firmId: 'meridian', name: plan.firms[0].name, before: START_BALANCE, advance: 12.5, after: START_BALANCE + 12.5 }]);
  const text = describeAdvances(plan);
  assert.match(text, /5 jobs waiting on a PR; 3 due an advance\./);
  assert.match(text, /skipped: its latest inspection did not pass/);
  assert.doesNotMatch(text, /—|--|\p{Extended_Pictographic}/u);

  const before = (openDb().prepare('SELECT COUNT(*) AS n FROM credits').get() as { n: number }).n;
  const said: string[] = [];
  assert.equal(await main([], (s) => said.push(s), NOW), 0);
  assert.match(said.join('\n'), /Dry run: nothing written/);
  assert.equal((openDb().prepare('SELECT COUNT(*) AS n FROM credits').get() as { n: number }).n, before);
});

test('applying pays each due advance once, a second apply pays nothing, and the merge then pays only the rest', () => {
  const a = waitingJob('meridian', 10);
  waitingJob('meridian', 7);
  const first = applyAdvances(NOW);
  assert.equal(first.paid, 2);
  assert.ok(existsSync(first.backup));
  assert.equal(balances().meridian, START_BALANCE + 8.5);
  const second = applyAdvances(NOW + 1);
  assert.equal(second.paid, 0);
  assert.equal(planAdvances().lines.every((l) => l.skip === 'already paid its advance'), true);

  // The engine, on the new code, pays the rest at merge.
  uninstall = installTreasury({ now: () => NOW + HOUR });
  const merged: Job = { ...a, status: 'merged' };
  openDb().prepare('UPDATE jobs SET status = ?, json = ? WHERE id = ?').run('merged', JSON.stringify(merged), a.id);
  emit('job.changed', { job: merged, from: 'waiting' });
  assert.equal(balances().meridian, START_BALANCE + 10 + 3.5);
  const kinds = (openDb().prepare("SELECT kind, amount FROM credits WHERE kind IN ('advance', 'pay') ORDER BY id").all() as Array<{ kind: string; amount: number }>).map((r) => `${r.kind} ${r.amount}`);
  assert.deepEqual(kinds, ['advance 5', 'advance 3.5', 'pay 5']);
  assert.deepEqual(replayBalances(entries()), balances());
});
