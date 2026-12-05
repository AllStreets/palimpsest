/**
 * Dormancy and dissolution (the breeding spec, section 2.4) through the
 * treasury's daily tick: a founded firm that stops bidding goes dormant,
 * wakes with a bid, and after 30 days dormant with a positive balance
 * dissolves: its stakes repaid pro rata, the rest to the fund, its school
 * agents back on the roster, its towers dark, the books replayed exactly.
 * Temp home, seeded firms, rows written straight to the tables; no model,
 * no gh, no real home.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData, briefItems } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { entries, record } from '../engine/ledger.js';
import { agent, darkTowers, firm, hireable, hireSeed, listAgents, quarters, retireFirm, ROSTER, seedFirms, type RosterSeed } from '../engine/market/firms.js';
import { dissolveDue, dormancy, dormancyNow, foundDue } from '../engine/market/founding.js';
import { replay } from '../engine/market/replay.js';
import { balances, dailyTick, fundBalance, installTreasury, replayBalances, sellDarkTowers, stakesOf } from '../engine/market/treasury.js';
import { installRoster, schoolRoster } from '../engine/school/roster.js';
import { award } from '../engine/market/bids.js';
import { homeOf, liveTrips, startTrip } from '../engine/market/trips.js';
import { localDay } from '../shared/day.js';
import type { Bid, GenomeV2, Graduate, Job, ModelRef, Tier } from '../shared/types.js';
import { HOUR, setUp, tearDown } from './guild-fixtures.js';
import { readyArena } from './roster-fixtures.js';

const T0 = Date.parse('2026-12-05T09:00:00.000Z');
const DAY = 24 * HOUR;
const INSTALLED = ['qwen3-coder:30b-a3b-q4_K_M', 'qwen2.5-coder:7b', 'qwen3:1.7b'];
const SEEDED = ['ashlar-vane', 'quickset', 'meridian', 'kiln', 'sparrow'];
let clock = T0;
let uninstall: () => void = () => {};
let unroster: () => void = () => {};

beforeEach(() => {
  setUp('dissolution');
  clock = T0;
  seedFirms(INSTALLED, new Date(T0 - 30 * DAY));
  uninstall = installTreasury({ now: () => clock });
  unroster = installRoster({ trusted: () => true });
});

afterEach(async () => {
  unroster();
  uninstall();
  uninstall = () => {};
  await tearDown();
});

// ---------------------------------------------------------------- fixtures

function genome(id: string, parents: string[], loraId: string): GenomeV2 {
  const g: GenomeV2 = {
    id,
    name: id,
    generation: parents[0]?.startsWith('base:') ? 0 : 1,
    parents,
    base: { id: 'a', family: 'qwen', repo: 'mlx-community/x', revision: null, params: 7, licence: 'Apache-2.0', tokenizerHash: null },
    adapter: { method: 'lora', rank: null, scale: null, layers: 16, targetModules: null, made: { kind: 'trained' }, loraId, sha256: null },
    recipe: null,
    traits: { instructions: '', tools: [], workflow: 'single', memory: 0, maxTurns: 0, temperature: 0 },
    status: 'graduated',
    screen: parents[0]?.startsWith('base:') ? null : { diff: 0.1, lo: 0, hi: 0.2, passed: true },
    bornAt: new Date(T0 - 10 * DAY).toISOString(),
  };
  openDb().prepare('INSERT OR REPLACE INTO genomes (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  record('genome.bred', { genome: g, edges: [] });
  return g;
}

function grad(id: string, loraId: string, genomeId: string, at: number): Graduate {
  const g = {
    id,
    model: `mlx:${id}` as ModelRef,
    base: 'qwen2.5-coder:7b',
    loraId,
    genomeId,
    sealed: { value: 0.7, lo: 0.6, hi: 0.8, n: 20 },
    baseSealed: { value: 0.5, lo: 0.4, hi: 0.6, n: 20 },
    vsBase: { diff: 0.2, lo: 0.05, hi: 0.35 },
    examples: 100,
    arenas: ['arena-w'],
    at: new Date(at).toISOString(),
    agentId: null,
  } as Graduate;
  openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  record('graduate.made', { graduate: g });
  return g;
}

function seed(id: string, name: string): RosterSeed {
  return { id, name, model: `mlx:${id}`, capability: 'glass', bidsOn: ['low'], examples: 3, maxTurns: 30, specialty: 'tests', workflow: { shape: 'single' }, origin: 'school', persona: { line: 'A graduate.', body: 'Write tests.\n' } };
}

let n = 0;
function job(tier: Tier, over: Partial<Job> = {}): Job {
  const j = {
    id: `job-d${n++}`,
    repo: 'acme/widgets',
    source: 'manual',
    issue: null,
    url: null,
    title: 'Test the widgets',
    body: '',
    scope: ['**'],
    acceptance: [],
    tier,
    value: 20,
    status: 'merged',
    attempts: 0,
    postedAt: new Date(clock).toISOString(),
    bidsCloseAt: null,
    awardedBid: null,
    runId: null,
    floorId: null,
    closedAt: null,
    excludedFirms: [],
    haltedFrom: null,
    ...over,
  } as Job;
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(j.id, j.repo, j.status, JSON.stringify(j));
  return j;
}

function finished(agentId: string, firmId: string, outcome: 'merged' | 'failed', at: number): void {
  const j = job('low');
  const id = `run-d${n++}`;
  const run = { id, jobId: j.id, agentId, firmId, repo: j.repo, stage: 'done', outcome, startedAt: new Date(at - HOUR).toISOString(), endedAt: new Date(at).toISOString() };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(id, j.id, j.repo, 'done', JSON.stringify(run));
}

/** A bid placed by `firmId` at `at`. */
function bidAt(firmId: string, at: number, agentId = 'x'): void {
  const id = `bid-d${n++}`;
  const bid = { id, jobId: `job-${id}`, firmId, agentId, plan: 'p', price: 5, confidence: 0.5, calibrated: 0.5, appraisal: null, ev: 1, cost: 0.25, at: new Date(at).toISOString() };
  openDb().prepare('INSERT INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(id, bid.jobId, JSON.stringify({ round: bid.at, bid }));
}

/** The seeded firms keep the market open: each bids every 5 days, from before the founding to well after. */
function marketOpen(firms = SEEDED, until = T0 + 90 * DAY): void {
  for (let t = T0 - 30 * DAY; t <= until; t += 5 * DAY) for (const f of firms) bidAt(f, t);
}

/** A job awarded to `firmId` and merged now: the treasury pays it, and its investors their dividends. */
function paidMerge(firmId: string, agentId: string, price: number): void {
  const id = `job-p${n++}`;
  const bid = { id: `bid-${id}`, jobId: id, firmId, agentId, plan: 'p', price, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 5, cost: 1, at: new Date(clock).toISOString() } as Bid;
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  const j = job('low', { id, status: 'merged', awardedBid: bid.id, runId: `run-${id}` });
  emit('job.changed', { job: j, from: 'waiting' });
}

/**
 * Quarry & Plumb, spun off from Sparrow at T0 with 120 of Sparrow's credits
 * and 30 of the fund's, then paid 100 for a merge (dividends of 16 to
 * Sparrow and 4 to the fund): it holds 230.
 */
function founded(): string {
  readyArena('arena-w', 'acme/widgets');
  genome('g-root', ['base:a'], 'lora-1');
  genome('g-child', ['g-root'], 'lora-2');
  grad('grad-a-1', 'lora-1', 'g-root', T0 - 5 * DAY);
  grad('grad-a-2', 'lora-2', 'g-child', T0 - 4 * DAY);
  hireSeed('sparrow', seed('grad-a-1', 'Ada Quarry'), new Date(T0 - 20 * DAY), { grant: { by: 'city', reason: 'test' } });
  for (let i = 0; i < 5; i++) finished('grad-a-1', 'sparrow', 'merged', T0 - (10 - i) * DAY);
  finished('grad-a-1', 'sparrow', 'failed', T0 - 2 * DAY);
  // a tower sale put 30 credits in the fund, row and ledger entry both, so replay sees it
  const at = new Date(clock).toISOString();
  const row = openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'meridian', NULL, 'sale', 30, NULL, '{\"from\":\"meridian\",\"to\":\"city\"}')").run(at);
  record('credits.moved', { kind: 'sale', firmId: 'meridian', from: 'meridian', to: 'city', amount: 30, delta: -30, rowIds: [Number(row.lastInsertRowid)], runId: null, jobId: null, inspectionId: null, agentId: null, at });
  const f = foundDue(clock);
  assert.ok(f);
  paidMerge(f.id, 'grad-a-1', 100);
  assert.equal(balances()[f.id], 230);
  return f.id;
}

const of = (id: string, at: number) => dormancy(at).firms.find((d) => d.firmId === id)!;
const moved = (kind: string) => entries().filter((e) => e.kind === 'credits.moved' && (e.data as { kind?: string }).kind === kind).map((e) => e.data as Record<string, unknown>);

// ---------------------------------------------------------------- tests

test('a new firm is not dormant; with no award in 21 days and no bid in 14 it is; its next bid wakes it', () => {
  marketOpen();
  const id = founded();
  // its one bid was at the founding: not dormant in its first 21 days
  assert.equal(of(id, T0 + 20 * DAY).dormantSince, null);
  const d = of(id, T0 + 22 * DAY);
  assert.equal(d.dormantSince, new Date(T0 + 21 * DAY).toISOString());
  assert.equal(d.dissolvesOn, new Date(T0 + 51 * DAY).toISOString());
  assert.equal(d.due, false);
  assert.ok(d.line.includes(`Dormant since ${localDay(T0 + 21 * DAY)}: no award in 21 days and no bid in 14. It dissolves on ${localDay(T0 + 51 * DAY)} unless it bids.`), d.line);
  // it bids: awake, no switch thrown
  bidAt(id, T0 + 22 * DAY, 'grad-a-1');
  assert.equal(of(id, T0 + 22 * DAY + HOUR).dormantSince, null);
  // the seeded firms bid all along
  for (const f of SEEDED) assert.equal(of(f, T0 + 22 * DAY).dormantSince, null);
});

test('a quiet market judges no firm', () => {
  marketOpen(SEEDED, T0);
  const id = founded();
  const d = of(id, T0 + 40 * DAY);
  assert.equal(d.dormantSince, null);
  assert.match(d.line, /the market is quiet/);
});

test('a bankrupt firm is never dormant and never dissolves', () => {
  marketOpen(SEEDED.filter((f) => f !== 'meridian'));
  retireFirm('meridian', new Date(T0));
  assert.equal(of('meridian', T0 + 80 * DAY).dormantSince, null);
  assert.deepEqual(dissolveDue(T0 + 80 * DAY), []);
  assert.equal(firm('meridian')?.status, 'bankrupt');
  assert.equal(entries().filter((e) => e.kind === 'firm.dissolved').length, 0);
});

test('dormant 30 days with a positive balance, it dissolves: stakes repaid, the rest to the fund, the books replay exactly', () => {
  marketOpen();
  const id = founded();
  // a Claude specialist it hired by grant leaves with it
  const dagny = ROSTER.find((r) => r.id === 'dagny-hollis')!;
  assert.ok(hireSeed(id, dagny, new Date(T0 + DAY), { grant: { by: 'city', reason: 'test' } }));
  assert.deepEqual(stakesOf(id).map((s) => [s.investor, s.stake, s.returned]), [['sparrow', 120, 16], ['fund', 30, 4]]);
  const sparrowBefore = balances().sparrow;
  const fundBefore = fundBalance();
  assert.deepEqual(dissolveDue(T0 + 50 * DAY), []);
  clock = T0 + 51 * DAY + HOUR;
  const done = dissolveDue(clock);
  assert.deepEqual(done.map((f) => f.id), [id]);
  assert.equal(firm(id)?.status, 'dissolved');
  assert.equal(firm(id)?.dissolvedAt, new Date(clock).toISOString());
  // 230: Sparrow's outstanding 104 and the fund's 26, then 100 to the fund
  assert.equal(balances()[id], 0);
  assert.equal(balances().sparrow, sparrowBefore + 104);
  assert.equal(fundBalance(), fundBefore + 126);
  const e = entries().filter((x) => x.kind === 'firm.dissolved');
  assert.equal(e.length, 1);
  const d = e[0].data as { firmId: string; split: unknown; returned: string[]; left: string[]; balance: number; sentence: string };
  assert.equal(d.firmId, id);
  assert.equal(d.balance, 230);
  assert.deepEqual(d.split, [
    { to: 'sparrow', amount: 104, part: 'stake' },
    { to: 'fund', amount: 26, part: 'stake' },
    { to: 'fund', amount: 100, part: 'rest' },
  ]);
  assert.deepEqual(d.returned, ['grad-a-1']);
  assert.deepEqual(d.left, ['dagny-hollis']);
  assert.equal(moved('wind-up').length, 3);
  assert.equal(moved('wind-up-in').length, 1);
  // no money made: every credit out of the firm lands with an investor or the fund
  assert.equal(moved('wind-up').reduce((t, m) => t + (m.delta as number), 0), -230);
  // the books replay exactly, and the market state with them
  assert.deepEqual(replayBalances(entries()), balances());
  const s = replay(entries());
  assert.deepEqual(s.firms[id], firm(id));
  assert.deepEqual(s.agents['grad-a-1'], { ...agent('grad-a-1') });
  // never revived, never twice
  assert.deepEqual(dissolveDue(clock + 40 * DAY), []);
  assert.equal(hireSeed(id, seed('grad-a-2', 'Tamsin Reed'), new Date(clock)), null);
  assert.ok(listAgents(id).every((a) => a.retired));
});

test('a bankrupt investor is skipped, and a balance short of the stakes is split pro rata', () => {
  marketOpen(SEEDED.filter((f) => f !== 'sparrow'));
  const id = founded();
  // run costs take it to 65, short of the 130 outstanding
  openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, NULL, ?, 165, NULL, ?)').run(new Date(clock).toISOString(), id, 'run', '{}');
  assert.equal(balances()[id], 65);
  assert.deepEqual(of(id, T0 + 52 * DAY).split, [
    { to: 'sparrow', amount: 52, part: 'stake' },
    { to: 'fund', amount: 13, part: 'stake' },
  ]);
  retireFirm('sparrow', new Date(T0 + 10 * DAY));
  const fundBefore = fundBalance();
  clock = T0 + 52 * DAY;
  dissolveDue(clock);
  const d = entries().find((x) => x.kind === 'firm.dissolved')!.data as { split: unknown };
  assert.deepEqual(d.split, [
    { to: 'fund', amount: 26, part: 'stake' },
    { to: 'fund', amount: 39, part: 'rest' },
  ]);
  assert.equal(fundBalance(), fundBefore + 65);
  assert.equal(moved('wind-up-in').length, 0);
  assert.deepEqual(replayBalances(entries()), balances());
});

test('a dormant firm at or below zero stays dormant and does not dissolve', () => {
  marketOpen();
  const id = founded();
  openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, NULL, ?, 235, NULL, ?)').run(new Date(clock).toISOString(), id, 'run', '{}');
  const d = of(id, T0 + 60 * DAY);
  assert.ok(d.dormantSince);
  assert.equal(d.due, false);
  assert.match(d.line, /it would stay dormant and not dissolve/);
  assert.deepEqual(dissolveDue(T0 + 60 * DAY), []);
  assert.equal(firm(id)?.status, 'active');
});

test("its school agent goes back on the roster with its record; the Claude hire's tower goes dark and sells", () => {
  marketOpen();
  const id = founded();
  const dagny = ROSTER.find((r) => r.id === 'dagny-hollis')!;
  hireSeed(id, dagny, new Date(T0 + DAY), { grant: { by: 'city', reason: 'test' } });
  const before = agent('grad-a-1')!;
  clock = T0 + 52 * DAY;
  dissolveDue(clock);
  // both towers stand dark on their plots
  const q = quarters().find((x) => x.firmId === id)!;
  assert.equal(q.dark, true);
  assert.deepEqual(q.towers.map((t) => [t.agentId, t.dark]), [['grad-a-1', true], ['dagny-hollis', true]]);
  // the school agent is hireable again; the Claude hire is not
  assert.equal(hireable('grad-a-1'), true);
  assert.equal(hireable('dagny-hollis'), false);
  assert.ok(schoolRoster().some((s) => s.id === 'grad-a-1'));
  // only the Claude hire's tower is for sale, and it sells under the dark-tower rule
  assert.deepEqual(darkTowers().map((t) => t.agentId), ['dagny-hollis']);
  sellDarkTowers(clock + DAY);
  assert.ok(entries().some((e) => e.kind === 'tower.sold' && (e.data as { agentId?: string }).agentId === 'dagny-hollis'));
  // hired again: same agent, same lineage, its tower moved to the new quarter
  const back = hireSeed('kiln', seed('grad-a-1', 'Ada Quarry'), new Date(clock + 2 * DAY));
  assert.ok(back);
  assert.equal(back.firmId, 'kiln');
  assert.equal(back.retired, false);
  assert.deepEqual(back.lineage, before.lineage);
  assert.equal(back.name, before.name);
  assert.ok(quarters().find((x) => x.firmId === 'kiln')!.towers.some((t) => t.agentId === 'grad-a-1'));
  assert.ok(!quarters().find((x) => x.firmId === id)!.towers.some((t) => t.agentId === 'grad-a-1'));
  assert.deepEqual(replay(entries()).agents['grad-a-1'], { ...agent('grad-a-1') });
});

test('the daily tick dissolves through the treasury, and the Brief says so plainly', () => {
  marketOpen();
  const id = founded();
  clock = T0 + 52 * DAY;
  dailyTick(clock, { sales: false });
  assert.equal(firm(id)?.status, 'dissolved');
  const item = briefItems(briefData(Date.now())).find((i) => i.id === `dissolved:${id}`);
  assert.ok(item);
  assert.equal(item.title, 'Quarry & Plumb dissolved');
  assert.match(item.text, /^Quarry & Plumb dissolved itself after 30 days dormant: no award in 21 days and no bid in 14\. Its 230 credits went 104 to Sparrow & Co for its stake, 26 to the city venture fund for its stake and 100 to the city venture fund\. Ada Quarry went back to the Institute's roster\. Its towers went dark\.$/);
  assert.doesNotMatch(item.text, /—|--/);
});

test('a firm with a job still at work (its PR waiting) does not dissolve until the job ends', () => {
  marketOpen();
  const id = founded();
  // won before it went quiet, its PR still open: a waiting job, its bid the winning one
  const bid = { id: 'bid-wait', jobId: 'job-wait', firmId: id, agentId: 'grad-a-1', plan: 'p', price: 10, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 5, cost: 1, at: new Date(T0).toISOString() };
  openDb().prepare('INSERT INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, bid.jobId, JSON.stringify({ round: 'r', bid }));
  job('low', { id: 'job-wait', status: 'waiting', awardedBid: bid.id, runId: 'run-wait' });
  const d = of(id, T0 + 52 * DAY);
  assert.ok(d.dormantSince);
  assert.equal(d.due, false);
  assert.match(d.line, /It holds work, so it waits for that to end\./);
  assert.deepEqual(dissolveDue(T0 + 52 * DAY), []);
  assert.equal(firm(id)?.status, 'active');
  // the PR closes: it dissolves on the next tick
  job('low', { id: 'job-wait', status: 'closed', awardedBid: bid.id, runId: 'run-wait' });
  assert.deepEqual(dissolveDue(T0 + 53 * DAY).map((f) => f.id), [id]);
});

test("its people's trips end as it dissolves, so no agent back on the roster is still travelling", () => {
  marketOpen();
  const id = founded();
  const a = agent('grad-a-1')!;
  startTrip(a, 'bid', null, homeOf(a), { x: homeOf(a).x + 500, z: homeOf(a).z }, T0 + 51 * DAY);
  assert.ok(liveTrips().some((t) => t.agentId === 'grad-a-1'));
  dissolveDue(T0 + 52 * DAY);
  assert.equal(firm(id)?.status, 'dissolved');
  assert.ok(!liveTrips().some((t) => t.firmId === id));
  const ended = entries().filter((e) => e.kind === 'trip.ended' && (e.data as { agentId?: string }).agentId === 'grad-a-1');
  assert.equal(ended.length, 1);
});

test("a dissolved firm's late bid is never awarded", () => {
  marketOpen();
  const id = founded();
  dissolveDue(T0 + 52 * DAY);
  assert.equal(firm(id)?.status, 'dissolved');
  const close = new Date(T0 + 52 * DAY).toISOString();
  const j = job('low', { id: 'job-late', status: 'bidding', bidsCloseAt: close });
  const bid = { id: 'bid-late', jobId: j.id, firmId: id, agentId: 'grad-a-1', plan: 'p', price: 2, confidence: 0.9, calibrated: 0.9, appraisal: null, ev: 15, cost: 0.25, at: close };
  openDb().prepare('INSERT INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, j.id, JSON.stringify({ round: close, bid }));
  assert.equal(award(j, T0 + 52 * DAY + HOUR), null);
  const awarded = entries().filter((e) => e.kind === 'job.awarded' && (e.data as { jobId?: string }).jobId === j.id);
  assert.ok(awarded.every((e) => (e.data as { chosen?: unknown }).chosen === null));
});

test("the screens' dormancy is read once a minute, and afresh on a bid or an award", () => {
  const first = dormancyNow();
  assert.equal(dormancyNow(), first, 'kept');
  emit('bid.placed', { bid: { id: 'b' } });
  const second = dormancyNow();
  assert.notEqual(second, first, 'a bid reads it afresh');
  emit('job.awarded', { jobId: 'j' });
  assert.notEqual(dormancyNow(), second, 'so does an award');
});
