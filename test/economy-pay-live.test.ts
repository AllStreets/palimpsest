/**
 * Pay by cause with a cost floor, live (Dec 5): the treasury pays each job by
 * the pay rule its award ran under, with the shared rules the economy replay
 * runs (shared/economy.ts), so live and replay land on the same balances.
 * Events are emitted by hand with an injected clock; no model, gh or real
 * home is touched.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { entries, query, record } from '../engine/ledger.js';
import { charge } from '../engine/market/budget.js';
import { activeRules, payRuleOf, startEconomy } from '../engine/market/economy.js';
import { readHistory, simulate } from '../engine/market/economy-replay.js';
import { seedFirms } from '../engine/market/firms.js';
import { balances, clawBack, installTreasury } from '../engine/market/treasury.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { CHOSEN_ECONOMY, PAY_TERMS, payFlows, type Outcome, type LivePayRule } from '../shared/economy.js';
import { START_BALANCE } from '../shared/market-rules.js';
import type { Bid, Inspection, Job, ModelRef } from '../shared/types.js';
import { HOUR, setUp, tearDown } from './guild-fixtures.js';

const T0 = Date.parse('2026-12-06T15:00:00.000Z');
const INSTALLED = ['qwen3-coder:30b-a3b-q4_K_M', 'gpt-oss:20b', 'qwen2.5-coder:7b', 'qwen3:1.7b'];
const LOCAL: ModelRef = 'ollama:qwen2.5-coder:7b';
const isoAt = (ms: number) => new Date(ms).toISOString();

let clock = T0;
let uninstall: () => void = () => {};

beforeEach(() => {
  setUp('economy-pay-live');
  clock = T0;
  seedFirms(INSTALLED, new Date(T0 - 48 * HOUR));
  uninstall = installTreasury({ now: () => clock });
});

afterEach(async () => {
  uninstall();
  await tearDown();
});

// ---------------------------------------------------------------- fixtures

let n = 0;

/** A job awarded at `price` to `agentId` of `firmId`, its award recorded under the rules in force (as bids.ts records it), its run stored and charged `cost`. */
function awarded(firmId: string, agentId: string, price: number, cost: number, o: { under?: 'live' | 'before' } = {}): { job: Job; bid: Bid; runId: string } {
  const id = `job-p${n++}`;
  const runId = `run-${id}`;
  const at = isoAt(clock);
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId, agentId, plan: 'do it', price, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 10, cost: 0.3, at };
  const job: Job = {
    id,
    repo: 'acme/widgets',
    source: 'manual',
    issue: null,
    url: null,
    title: 'Change the widgets',
    body: '',
    scope: ['**'],
    acceptance: [],
    tier: 'normal',
    value: 60,
    status: 'shipping',
    attempts: 0,
    postedAt: at,
    bidsCloseAt: null,
    awardedBid: bid.id,
    runId,
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: null,
  };
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  saveJob(job);
  const rules = activeRules();
  record('job.awarded', {
    jobId: id,
    tier: 'normal',
    considered: [bid],
    satOut: [],
    chosen: bid,
    why: 'Chose it.',
    at,
    value: 60,
    attempts: 0,
    ...(o.under !== 'before' && rules.since !== null ? { economy: { award: rules.award, pay: rules.pay } } : {}),
  });
  const run = { id: runId, jobId: id, bidId: bid.id, agentId, firmId, repo: job.repo, model: LOCAL, stage: 'done', outcome: 'merged', startedAt: at, endedAt: at };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(runId, id, job.repo, 'done', JSON.stringify(run));
  charge({ runId, firmId, model: LOCAL, kind: 'run', usage: { weightedTokens: 0, seconds: 1, usd: 0, credits: cost }, unattended: false, at: clock });
  emit('run.ended', { runId, outcome: 'merged', reason: null });
  return { job, bid, runId };
}

function saveJob(job: Job): void {
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(job.id, job.repo, job.status, JSON.stringify(job));
}

function to(job: Job, status: Job['status'], from: Job['status']): Job {
  const next: Job = { ...job, status };
  saveJob(next);
  emit('job.changed', { job: next, from });
  return next;
}

/** Its work passed inspection and its PR opened: the advance. */
function shipped(job: Job, runId: string): Job {
  const insp: Inspection = { id: `insp-${runId}`, runId, jobId: job.id, repo: job.repo, reviewerAgentId: null, reviewerFirmId: null, checks: [], passed: true, pushable: false, design: null, cost: 0, at: isoAt(clock), inconclusive: null };
  record('inspection.done', { inspection: insp, summary: 'passed' });
  return to(job, 'waiting', 'shipping');
}

function reverted(job: Job, runId: string, kind?: 'declined' | 'broken'): void {
  emit('merge.reverted', { jobId: job.id, runId, repo: job.repo, floorId: 'f', mergeSha: 'a'.repeat(40), revertSha: 'b'.repeat(40), ...(kind ? { kind } : {}), at: isoAt(clock) });
}

/** What a job's work moved to its firm: advances and pay less takebacks, from the ledger. */
function paidFor(jobId: string): number {
  const m = entries()
    .filter((e) => e.kind === 'credits.moved')
    .map((e) => e.data as { kind: string; jobId: string | null; delta: number })
    .filter((d) => d.jobId === jobId && ['advance', 'pay', 'clawback'].includes(d.kind));
  return Math.round(m.reduce((s, d) => s + d.delta, 0) * 100) / 100;
}

/** The job's real outcome as the economy replay reads it from the ledger. */
function outcomeOf(jobId: string, firmId: string, cost: number): Outcome {
  const m = entries()
    .filter((e) => e.kind === 'credits.moved')
    .map((e) => e.data as { kind: string; jobId: string | null; at: string; reason?: string; revertKind?: 'declined' | 'broken' })
    .filter((d) => d.jobId === jobId);
  return {
    firmId,
    cost,
    shippedAt: m.find((d) => d.kind === 'advance')?.at ?? null,
    mergedAt: m.find((d) => d.kind === 'pay')?.at ?? null,
    backs: m.filter((d) => d.kind === 'clawback').map((d) => ({ reason: d.reason as 'closed', at: d.at, ...(d.revertKind ? { kind: d.revertKind } : {}) })),
  };
}

/** The replay's pay for the same outcome under `rule`, the shared payFlows. */
function replayPay(rule: LivePayRule, price: number, o: Outcome): number {
  const f = payFlows(PAY_TERMS[rule], price, o, isoAt(clock + HOUR)).filter((x) => x.kind === 'pay');
  return Math.round(f.reduce((s, x) => s + x.delta, 0) * 100) / 100;
}

function switchOn(): void {
  patchSettings({ economy: CHOSEN_ECONOMY });
  startEconomy(clock);
  clock += 1000;
}

// ---------------------------------------------------------------- the rule taking effect

test('the chosen rules are the default; the engine start records one economy.rules row naming what they replace, and never again while they stand', () => {
  assert.deepEqual(getSettings().economy, { award: 'markup-covered', pay: 'cause-floor' });
  assert.deepEqual(activeRules(), { award: 'today', pay: 'today', since: null, entryId: null }, 'no row: today’s rules');
  const r = startEconomy(clock);
  assert.deepEqual({ award: r.award, pay: r.pay, since: r.since }, { award: 'markup-covered', pay: 'cause-floor', since: isoAt(clock) });
  const rows = query({ kind: 'economy.rules' });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { award: 'markup-covered', pay: 'cause-floor', previous: { award: 'today', pay: 'today' }, at: isoAt(clock) });
  startEconomy(clock + 1);
  assert.equal(query({ kind: 'economy.rules' }).length, 1, 'a restart on the same rules writes nothing');
  // The old rules stay selectable, by their replay names or the short ones; a change takes effect at the next start.
  patchSettings({ economy: { award: 'today', pay: 'today' } });
  assert.equal(activeRules().pay, 'cause-floor', 'nothing changes until the engine starts with it');
  startEconomy(clock + 2);
  assert.deepEqual((query({ kind: 'economy.rules' })[1].data as { previous: unknown }).previous, { award: 'markup-covered', pay: 'cause-floor' });
  assert.equal(activeRules().pay, 'today');
});

test('a stored economy that is not a live pair falls back to the chosen one; the short names are read as the replay’s', () => {
  openDb().prepare("INSERT OR REPLACE INTO settings (key, json) VALUES ('economy', ?)").run(JSON.stringify({ award: 'markup', pay: 'holdback' }));
  assert.deepEqual(getSettings().economy, CHOSEN_ECONOMY);
  openDb().prepare("INSERT OR REPLACE INTO settings (key, json) VALUES ('economy', ?)").run(JSON.stringify({ award: 'second-price-cost', pay: 'cause' }));
  assert.deepEqual(getSettings().economy, { award: 'second-price-at-cost', pay: 'scaled-clawback' });
});

// ---------------------------------------------------------------- pay by cause, live

test('by cause: a closed PR keeps a quarter of its price; the takeback names the rule; a second close takes nothing more', () => {
  switchOn();
  const { job, runId } = awarded('meridian', 'dagny-hollis', 40, 5);
  const w = shipped(job, runId);
  assert.equal(paidFor(job.id), 20, 'the advance, half');
  clock += HOUR;
  to(w, 'closed', 'waiting');
  to(w, 'closed', 'waiting');
  assert.equal(paidFor(job.id), 10, 'a quarter of 40 kept');
  const back = query({ kind: 'credits.moved' }).map((e) => e.data as Record<string, unknown>).filter((d) => d.kind === 'clawback');
  assert.equal(back.length, 1);
  assert.equal(back[0].reason, 'closed');
  assert.equal(back[0].payRule, 'cause-floor');
  assert.equal(replayPay('cause-floor', 40, outcomeOf(job.id, 'meridian', 5)), paidFor(job.id), 'the replay pays the same');
});

test('by cause: a revert of broken work gives back everything; one he marked declined keeps a quarter, as a closed PR', () => {
  switchOn();
  const a = awarded('meridian', 'dagny-hollis', 40, 5);
  to(shipped(a.job, a.runId), 'merged', 'waiting');
  assert.equal(paidFor(a.job.id), 40);
  clock += HOUR;
  reverted(a.job, a.runId, 'broken');
  reverted(a.job, a.runId, 'broken');
  assert.equal(paidFor(a.job.id), 0, 'broken: everything back, once');
  const unmarked = awarded('kiln', 'oskar-kiln', 30, 5);
  to(shipped(unmarked.job, unmarked.runId), 'merged', 'waiting');
  reverted(unmarked.job, unmarked.runId);
  assert.equal(paidFor(unmarked.job.id), 0, 'an unmarked revert is broken');
  const d = awarded('sparrow', 'wren-sparrow', 40, 5);
  to(shipped(d.job, d.runId), 'merged', 'waiting');
  reverted(d.job, d.runId, 'declined');
  reverted(d.job, d.runId, 'declined');
  assert.equal(paidFor(d.job.id), 10, 'declined: a quarter kept, once');
  const kinds = query({ kind: 'credits.moved' }).map((e) => e.data as Record<string, unknown>).filter((x) => x.kind === 'clawback').map((x) => x.revertKind);
  assert.deepEqual(kinds, ['broken', 'broken', 'declined']);
  for (const [x, firm, price] of [[a, 'meridian', 40], [unmarked, 'kiln', 30], [d, 'sparrow', 40]] as const) {
    assert.equal(replayPay('cause-floor', price, outcomeOf(x.job.id, firm, 5)), paidFor(x.job.id), `the replay pays ${x.job.id} the same`);
  }
});

test('the cost floor: a merge priced under its run cost is topped up to the cost on the pay row; a failed deploy then takes it all back', () => {
  switchOn();
  const { job, runId } = awarded('meridian', 'dagny-hollis', 8, 12.5);
  to(shipped(job, runId), 'merged', 'waiting');
  assert.equal(paidFor(job.id), 12.5, 'never below its cost');
  const pay = query({ kind: 'credits.moved' }).map((e) => e.data as Record<string, unknown>).find((d) => d.kind === 'pay')!;
  assert.equal(pay.amount, 8.5, 'the rest of 4 and the top-up of 4.5');
  assert.equal(pay.floor, 4.5);
  assert.equal(pay.payRule, 'cause-floor');
  assert.equal(replayPay('cause-floor', 8, outcomeOf(job.id, 'meridian', 12.5)), 12.5);
  // A price above the cost is paid as it is.
  const above = awarded('kiln', 'oskar-kiln', 20, 3);
  to(shipped(above.job, above.runId), 'merged', 'waiting');
  assert.equal(paidFor(above.job.id), 20);
  clock += HOUR;
  clawBack(job.id, 'deploy failed', clock);
  assert.equal(paidFor(job.id), 0, 'a failed deploy gives back everything, the top-up too');
  assert.equal(replayPay('cause-floor', 8, outcomeOf(job.id, 'meridian', 12.5)), 0);
});

test('no retroactive repay: a job awarded before the switch is paid and taken back by today’s rules after it', () => {
  const before = awarded('meridian', 'dagny-hollis', 40, 5, { under: 'before' });
  const w = shipped(before.job, before.runId);
  const cheap = awarded('kiln', 'oskar-kiln', 8, 12.5, { under: 'before' });
  switchOn();
  assert.equal(payRuleOf(before.job.id, before.bid.id), 'today');
  to(w, 'closed', 'waiting');
  assert.equal(paidFor(before.job.id), 0, 'today: the whole advance back');
  to(shipped(cheap.job, cheap.runId), 'merged', 'waiting');
  assert.equal(paidFor(cheap.job.id), 8, 'today: no cost floor');
  const after = awarded('meridian', 'dagny-hollis', 40, 5);
  assert.equal(payRuleOf(after.job.id, after.bid.id), 'cause-floor');
});

test('today’s pay, still selectable: a declined revert takes the advance back as before, and no floor', () => {
  patchSettings({ economy: { award: 'today', pay: 'today' } });
  assert.equal(startEconomy(clock).pay, 'today');
  assert.equal(query({ kind: 'economy.rules' }).length, 0, 'today’s rules over no row: nothing to record');
  const { job, runId } = awarded('meridian', 'dagny-hollis', 8, 12.5);
  to(shipped(job, runId), 'merged', 'waiting');
  assert.equal(paidFor(job.id), 8);
  reverted(job, runId, 'declined');
  assert.equal(paidFor(job.id), 4, 'the advance back');
  assert.equal(replayPay('today', 8, outcomeOf(job.id, 'meridian', 12.5)), 4);
});

test('the economy replay of the live ledger, each award paid by the rule it ran under, lands on the live balances to the cent', () => {
  // Ledger rows are stamped by the wall clock, the treasury's by the injected one: the window opens before both.
  const since = '2026-01-01T00:00:00.000Z';
  const old = awarded('kiln', 'oskar-kiln', 30, 4, { under: 'before' });
  const oldW = shipped(old.job, old.runId);
  switchOn();
  const a = awarded('meridian', 'dagny-hollis', 40, 5);
  const aw = shipped(a.job, a.runId);
  const b = awarded('meridian', 'dagny-hollis', 8, 12.5);
  to(shipped(b.job, b.runId), 'merged', 'waiting');
  const c = awarded('sparrow', 'wren-sparrow', 40, 6);
  to(shipped(c.job, c.runId), 'merged', 'waiting');
  clock += HOUR;
  to(aw, 'closed', 'waiting');
  to(oldW, 'closed', 'waiting');
  reverted(c.job, c.runId, 'declined');
  clock += HOUR;
  const h = readHistory(since);
  assert.deepEqual(h.ruleChanges.map((r) => [r.award, r.pay]), [['markup-covered', 'cause-floor']]);
  assert.deepEqual(h.episodes.map((e) => e.realPay), ['today', 'cause-floor', 'cause-floor', 'cause-floor']);
  const asRun = simulate(h, 'ledger', 'today', undefined, { asRecorded: true });
  const live = balances();
  for (const f of asRun.firms) assert.equal(f.end, Math.round(live[f.firmId] * 100) / 100, f.firmId);
  assert.equal(live.meridian, START_BALANCE + 10 - 5 + 12.5 - 12.5, 'a quarter of 40 kept, the floor covering the cheap merge');
  // Under today's pay throughout, the same history would not match: the rule is what moved the money.
  const today = simulate(h, 'ledger', 'today');
  assert.notEqual(today.firms.find((f) => f.firmId === 'meridian')!.end, asRun.firms.find((f) => f.firmId === 'meridian')!.end);
});
