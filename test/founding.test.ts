/**
 * Stage 7: firms founded from within (engine/market/founding.ts), with the
 * treasury's capital, dividends and levy. Temp home, seeded firms, rows
 * written straight to the tables beside the ledger entries replay reads; no
 * model, no gh, no real home.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData, briefItems } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { entries, record } from '../engine/ledger.js';
import { charge } from '../engine/market/budget.js';
import { agent, firm, hireSeed, listFirms, quarters, retireFirm, seedFirms, type RosterSeed } from '../engine/market/firms.js';
import { foundDue, foundingView, spinoffRefusal } from '../engine/market/founding.js';
import { replay } from '../engine/market/replay.js';
import { balances, dailyTick, fundBalance, installTreasury, replayBalances, stakesOf } from '../engine/market/treasury.js';
import { firstRefusal, installRoster } from '../engine/school/roster.js';
import type { Bid, GenomeV2, Graduate, Job, ModelRef, Tier } from '../shared/types.js';
import { HOUR, setUp, tearDown } from './guild-fixtures.js';
import { readyArena } from './roster-fixtures.js';

const T0 = Date.parse('2026-12-05T09:00:00.000Z');
const DAY = 24 * HOUR;
const INSTALLED = ['qwen3-coder:30b-a3b-q4_K_M', 'qwen2.5-coder:7b', 'qwen3:1.7b'];
let clock = T0;
let uninstall: () => void = () => {};
let unroster: () => void = () => {};

function start(levy?: number): void {
  uninstall();
  uninstall = installTreasury({ now: () => clock, ...(levy !== undefined ? { levy } : {}) });
}

beforeEach(() => {
  setUp('founding');
  clock = T0;
  seedFirms(INSTALLED, new Date(T0 - 30 * DAY));
  start();
  unroster = installRoster({ trusted: () => true });
});

afterEach(async () => {
  unroster();
  uninstall();
  uninstall = () => {};
  await tearDown();
});

// ---------------------------------------------------------------- fixtures

function genome(id: string, parents: string[], loraId: string, over: Partial<GenomeV2> = {}): GenomeV2 {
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
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO genomes (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  record('genome.bred', { genome: g, edges: [] });
  return g;
}

function grad(id: string, loraId: string, genomeId: string, over: Partial<Graduate> = {}): Graduate {
  const g: Graduate = {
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
    at: new Date(T0 - 5 * DAY).toISOString(),
    agentId: null,
    ...over,
  } as Graduate;
  openDb().prepare('INSERT OR REPLACE INTO graduates (id, json) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  record('graduate.made', { graduate: g });
  return g;
}

function seed(id: string, name: string): RosterSeed {
  return { id, name, model: `mlx:${id}`, capability: 'glass', bidsOn: ['low'], examples: 3, maxTurns: 30, specialty: 'tests', workflow: { shape: 'single' }, origin: 'school', persona: { line: 'A graduate.', body: 'Write tests.\n' } };
}

/** A school line of two graduates, the first hired into Sparrow. */
function schoolLine(): void {
  readyArena('arena-w', 'acme/widgets');
  genome('g-root', ['base:a'], 'lora-1');
  genome('g-child', ['g-root'], 'lora-2');
  grad('grad-a-1', 'lora-1', 'g-root');
  grad('grad-a-2', 'lora-2', 'g-child', { at: new Date(T0 - 4 * DAY).toISOString() });
  hireSeed('sparrow', seed('grad-a-1', 'Ada Quarry'), new Date(T0 - 20 * DAY), { grant: { by: 'city', reason: 'test' } });
}

let n = 0;
function saveJob(j: Job): void {
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(j.id, j.repo, j.status, JSON.stringify(j));
}
function job(tier: Tier, over: Partial<Job> = {}): Job {
  const j: Job = {
    id: `job-f${n++}`,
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
  saveJob(j);
  return j;
}

/** A finished run of `agentId` on a low job. */
function finished(agentId: string, firmId: string, outcome: 'merged' | 'failed', at: number): string {
  const j = job('low');
  const id = `run-f${n++}`;
  const run = { id, jobId: j.id, agentId, firmId, repo: j.repo, stage: 'done', outcome, startedAt: new Date(at - HOUR).toISOString(), endedAt: new Date(at).toISOString() };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(id, j.id, j.repo, 'done', JSON.stringify(run));
  return id;
}

function record5of6(agentId = 'grad-a-1', firmId = 'sparrow'): void {
  for (let i = 0; i < 5; i++) finished(agentId, firmId, 'merged', T0 - (10 - i) * DAY);
  finished(agentId, firmId, 'failed', T0 - 2 * DAY);
}

/** A job awarded to a bid of `firmId`'s `agentId` at `price`, merged now: the treasury pays it. */
function paidMerge(firmId: string, agentId: string, price: number): Job {
  const id = `job-p${n++}`;
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId, agentId, plan: 'p', price, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 5, cost: 1, at: new Date(clock).toISOString() } as Bid;
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  const j = job('low', { id, status: 'merged', awardedBid: bid.id, runId: `run-${id}` });
  emit('job.changed', { job: j, from: 'waiting' });
  return j;
}

const moved = (kind: string) => entries().filter((e) => e.kind === 'credits.moved' && (e.data as { kind?: string }).kind === kind).map((e) => e.data as Record<string, unknown>);

// ---------------------------------------------------------------- tests

test("today's shape: no school agent, no graduate, no founding", () => {
  const v = foundingView(clock);
  assert.equal(v.due, null);
  assert.match(v.lines.join('\n'), /no school-lineage agent works in an active firm/);
  assert.match(v.lines.join('\n'), /no unhired graduate/);
  assert.equal(foundDue(clock), null);
  assert.equal(listFirms().length, 5);
});

test('a spin-off founds: the agent and its tower move, the parent invests, the books replay exactly', () => {
  schoolLine();
  record5of6();
  const before = balances().sparrow;
  const f = foundDue(clock);
  assert.ok(f);
  assert.equal(f.name, 'Quarry & Plumb');
  assert.equal(f.root, 'pagoda');
  assert.equal(f.balance, 150);
  assert.equal(balances().sparrow, before - 150);
  assert.equal(agent('grad-a-1')?.firmId, f.id);
  const q = quarters().find((x) => x.firmId === f.id);
  assert.deepEqual(q?.towers.map((t) => t.agentId), ['grad-a-1']);
  assert.ok(!quarters().find((x) => x.firmId === 'sparrow')?.towers.some((t) => t.agentId === 'grad-a-1'));
  const founded = entries().filter((e) => e.kind === 'firm.founded');
  assert.equal(founded.length, 1);
  const d = founded[0].data as { kind: string; capital: unknown; sentence: string };
  assert.equal(d.kind, 'spinoff');
  assert.deepEqual(d.capital, [{ from: 'sparrow', amount: 150 }]);
  assert.match(d.sentence, /Ada Quarry left Sparrow & Co to found Quarry & Plumb/);
  // The books replay exactly: capital rows sum to zero new money.
  assert.deepEqual(replayBalances(entries()), balances());
  const s = replay(entries());
  assert.deepEqual(s.firms[f.id], firm(f.id));
  assert.deepEqual(s.agents['grad-a-1'], { ...agent('grad-a-1') });
  const net = moved('invest').reduce((t, m) => t + (m.delta as number), 0) + moved('capital').reduce((t, m) => t + (m.delta as number), 0);
  assert.equal(net, 0);
});

test('at most one founding in 7 days', () => {
  schoolLine();
  record5of6();
  assert.ok(foundDue(clock));
  // a second line ready the same week founds nothing
  hireSeed('kiln', seed('grad-a-2', 'Tamsin Reed'), new Date(clock));
  record5of6('grad-a-2', 'kiln');
  openDb().prepare("UPDATE firms SET json = json_set(json, '$.balance', 400) WHERE id = 'kiln'").run();
  assert.equal(foundDue(clock + 6 * DAY), null);
  assert.match(foundingView(clock + 6 * DAY).lines.join('\n'), /founded under 7 days ago/);
});

test('the fund matches a spin-off, only what it holds', () => {
  schoolLine();
  record5of6();
  // a tower sale put 30 credits in the fund
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'meridian', NULL, 'sale', 30, NULL, '{}')").run(new Date(clock).toISOString());
  assert.equal(fundBalance(), 30);
  const f = foundDue(clock)!;
  assert.deepEqual(stakesOf(f.id).map((s) => [s.investor, s.stake]), [['sparrow', 120], ['fund', 30]]);
  assert.equal(fundBalance(), 0);
  assert.equal(balances()[f.id], 150);
});

test('a spin-off waits while the agent works, and for a second graduate in its line', () => {
  schoolLine();
  record5of6();
  openDb().prepare("INSERT INTO runs (id, job_id, repo, stage, json) VALUES ('run-live', 'job-x', 'acme/widgets', 'working', ?)").run(JSON.stringify({ id: 'run-live', agentId: 'grad-a-1', firmId: 'sparrow' }));
  assert.equal(foundDue(clock), null);
  assert.match(foundingView(clock).lines.join('\n'), /it is at work/);
  openDb().prepare("DELETE FROM runs WHERE id = 'run-live'").run();
  openDb().prepare("DELETE FROM graduates WHERE id = 'grad-a-2'").run();
  openDb().prepare("UPDATE genomes SET json = json_set(json, '$.status', 'screened') WHERE id = 'g-child'").run();
  assert.match(foundingView(clock).lines.join('\n'), /its line holds 1 graduated genomes, under 2/);
  assert.equal(foundDue(clock), null);
});

test('a spin-off needs a parent with 250 credits and no clawback in its last merges', () => {
  schoolLine();
  record5of6();
  const runId = finished('grad-a-1', 'sparrow', 'merged', T0 - DAY);
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'sparrow', ?, 'clawback', 2, NULL, '{}')").run(new Date(clock).toISOString(), runId);
  assert.match(foundingView(clock).lines.join('\n'), /1 clawbacks in its last 6 merges/);
  assert.equal(foundDue(clock), null);
});

test('the spin-off holds first refusal on its line\'s next graduates for 7 days', () => {
  schoolLine();
  record5of6();
  const f = foundDue(clock)!;
  genome('g-next', ['g-child'], 'lora-3');
  grad('grad-a-3', 'lora-3', 'g-next', { at: new Date(clock + DAY).toISOString() });
  assert.equal(spinoffRefusal('g-root', new Date(clock + DAY).toISOString(), clock + 2 * DAY), f.id);
  assert.equal(firstRefusal('grad-grad-a-3', clock + 2 * DAY) ?? firstRefusal('grad-a-3', clock + 2 * DAY), f.id);
  assert.equal(spinoffRefusal('g-root', new Date(clock + DAY).toISOString(), clock + 8 * DAY), null);
});

test('dividends: 20% of the founded firm\'s pay to its investors, and the levy is off', () => {
  schoolLine();
  record5of6();
  const f = foundDue(clock)!;
  const sparrowBefore = balances().sparrow;
  paidMerge(f.id, 'grad-a-1', 10);
  assert.equal(moved('levy').length, 0);
  // 20% of the advance (5) and of the rest at merge (5)
  assert.deepEqual(moved('dividend').map((m) => [m.from, m.to, m.amount]), [[f.id, 'sparrow', 1], [f.id, 'sparrow', 1]]);
  assert.deepEqual(moved('dividend-in').map((m) => [m.from, m.to, m.amount]), [[f.id, 'sparrow', 1], [f.id, 'sparrow', 1]]);
  assert.equal(balances()[f.id], 150 + 10 - 2);
  assert.equal(balances().sparrow, sparrowBefore + 2);
  assert.deepEqual(replayBalances(entries()), balances());
});

test('a bankrupt investor is paid no dividend', () => {
  schoolLine();
  record5of6();
  const f = foundDue(clock)!;
  retireFirm('sparrow', new Date(clock));
  paidMerge(f.id, 'grad-a-1', 10);
  assert.equal(moved('dividend').length, 0);
});

test('the levy, when on, goes to the fund and never takes a run below its cost', () => {
  start(0.02);
  const j = paidMerge('kiln', 'oskar-kiln', 50);
  const levy = moved('levy');
  // 2% of the advance (25) and of the rest at merge (25)
  assert.deepEqual(levy.map((m) => [m.from, m.to, m.amount]), [['kiln', 'fund', 0.5], ['kiln', 'fund', 0.5]]);
  assert.equal(fundBalance(), 1);
  // a run that cost more than its price pays no levy
  const id = 'job-costly';
  charge({ runId: `run-${id}`, firmId: 'kiln', model: 'ollama:qwen2.5-coder:7b', kind: 'run', usage: { weightedTokens: 0, seconds: 1, usd: 0, credits: 60 }, unattended: false, at: clock });
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId: 'kiln', agentId: 'oskar-kiln', plan: 'p', price: 50, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 5, cost: 1, at: new Date(clock).toISOString() } as Bid;
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  const k = job('low', { id, status: 'merged', awardedBid: bid.id, runId: `run-${id}` });
  emit('job.changed', { job: k, from: 'waiting' });
  assert.equal(moved('levy').length, 2);
  assert.ok(j);
});

/** Rounds of the week that ended with no award after 3 rounds, on `count` low jobs of acme/widgets. */
function unmetWeek(count: number): void {
  for (let i = 0; i < count; i++) {
    const j = job('low', { status: 'open' });
    record('job.awarded', { jobId: j.id, tier: 'low', chosen: null, noAwardRounds: 3, at: new Date(clock - HOUR).toISOString() });
  }
}

test('a charter founds from the fund around the best covering graduate, and a Claude seed never charters', () => {
  readyArena('arena-w', 'acme/widgets');
  genome('g-root', ['base:a'], 'lora-1');
  grad('grad-a-1', 'lora-1', 'g-root');
  // a graduate row on a Claude model, better on paper, never founds a charter
  genome('g-claude', ['base:a'], 'lora-c');
  grad('grad-c', 'lora-c', 'g-claude', { model: 'claude:sonnet' as ModelRef, vsBase: { diff: 0.9, lo: 0.5, hi: 1 }, at: new Date(T0 - DAY).toISOString() });
  unmetWeek(6);
  // the fund holds under 150: the charter waits
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'meridian', NULL, 'sale', 122, NULL, '{}')").run(new Date(clock).toISOString());
  assert.equal(foundDue(clock), null);
  assert.match(foundingView(clock).lines.join('\n'), /the fund holds 122 of the 150 credits a charter needs, so it waits/);
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'meridian', NULL, 'hire', 80, NULL, '{}')").run(new Date(clock).toISOString());
  const f = foundDue(clock)!;
  assert.ok(f);
  assert.equal(f.root, 'collegiate');
  const founder = quarters().find((q) => q.firmId === f.id)!.towers[0];
  assert.match(String(founder.agentId), /grad-a-1/);
  assert.equal(fundBalance(), 52);
  assert.equal(balances()[f.id], 150);
  const d = entries().find((e) => e.kind === 'firm.founded')!.data as { kind: string; sentence: string };
  assert.equal(d.kind, 'charter');
  assert.match(d.sentence, /The city chartered .* around Ada Quarry, bred at the Institute: 6 low-tier jobs on acme\/widgets ended a round with no award/);
  assert.equal(replayBalances(entries())[f.id], 150);
});

test('a charter needs a graduate whose screen covers the kind', () => {
  readyArena('arena-o', 'acme/other');
  genome('g-root', ['base:a'], 'lora-1');
  grad('grad-a-1', 'lora-1', 'g-root', { arenas: ['arena-o'] });
  unmetWeek(6);
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, 'meridian', NULL, 'sale', 200, NULL, '{}')").run(new Date(clock).toISOString());
  assert.equal(foundDue(clock), null);
  assert.match(foundingView(clock).lines.join('\n'), /no unhired graduate's screen covers low-tier jobs on acme\/widgets/);
});

test('the daily tick founds through the treasury, and names skip a bankrupt firm\'s', () => {
  schoolLine();
  record5of6();
  // a bankrupt firm once had the first name
  openDb().prepare('INSERT INTO firms (id, json) VALUES (?, ?)').run('quarry-plumb-old', JSON.stringify({ id: 'quarry-plumb-old', name: 'Quarry & Plumb', root: 'roman', motto: '', slot: 300, balance: -10, status: 'bankrupt', negativeSince: null, bankruptAt: null, createdAt: new Date(T0).toISOString() }));
  dailyTick(clock);
  const f = listFirms().find((x) => x.name === 'Quarry & Lintel');
  assert.ok(f, listFirms().map((x) => x.name).join(', '));
});

test('the Brief says plainly when a firm was founded and why', () => {
  schoolLine();
  record5of6();
  const f = foundDue(clock)!;
  // the ledger stamps entries with the wall clock, so the Brief is read at the wall clock
  const item = briefItems(briefData(Date.now())).find((i) => i.id === `founded:${f.id}`);
  assert.ok(item);
  assert.equal(item.title, 'Quarry & Plumb was founded');
  assert.match(item.text, /Ada Quarry left Sparrow & Co to found Quarry & Plumb: 5 of 6 low-tier runs merged \(a smoothed pass rate of 0\.75\)/);
  assert.match(item.text, /150 credits from Sparrow & Co; no new money\./);
  assert.doesNotMatch(item.text, /—|--/);
});
