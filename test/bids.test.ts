import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { entries, record } from '../engine/ledger.js';
import { award, better, BID_COOL_OFF_MS, NO_SLOT, bidList, collectBid, collectBids, coolOff, coolingOffUntil, eligibleAgents, firmExamples, graduateLaneRefusal, guardRecord, heldByBudget, openBidding, tierRecord } from '../engine/market/bids.js';
import { acquire, LOCAL_PLAN_FLOOR, noteSseClients, PLAN_ESTIMATE, PLAN_FLOOR, planFloor, resetBudget, treasury, type Lease } from '../engine/market/budget.js';
import { planPrompt } from '../engine/market/claude.js';
import { fakeDefaults, fakeProvider, type FakeScript } from '../engine/market/fake-provider.js';
import { job, postManualJob, settleJobEffects } from '../engine/market/jobs.js';
import type { PlanInput, Provider, Usage } from '../engine/market/provider.js';
import { resetProviders, setProvider } from '../engine/market/providers.js';
import { getSettings, patchSettings } from '../engine/settings.js';
import { agentCalibration } from '../engine/market/reputation.js';
import { calibrated, expectedValue, planInput, repoMarketDefaults, TIER_VALUE } from '../shared/market-rules.js';
import type { Agent, Bid, Firm, Job, ModelRef, Repo, Tier } from '../shared/types.js';
import { broken, installNet, netOf } from './school-fixtures.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 14:00 local time, so the night cap stays out of the way. */
const NOW = new Date(2026, 10, 9, 14, 0, 0).getTime();
const FULL = 'acme/widgets';

let tempDir: string;
const saved: Record<string, string | undefined> = {};
const ENV = ['PALIMPSEST_HOME', 'PALIMPSEST_CLAUDE_PROJECTS', 'PALIMPSEST_TEST_PROJECTS'];

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-bids-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_CLAUDE_PROJECTS = join(tempDir, 'projects');
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  mkdirSync(join(tempDir, 'projects'), { recursive: true });
  resetBudget();
  resetProviders();
  noteSseClients(1, NOW - MIN);
  storeRepo();
});

afterEach(async () => {
  await settleJobEffects();
  resetBudget();
  resetProviders();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- fixtures

function storeRepo(): void {
  const repo: Repo = {
    fullName: FULL,
    private: false,
    defaultBranch: 'main',
    language: 'TypeScript',
    description: 'Widgets for everyone',
    connected: true,
    pushMode: false,
    root: 'gothic',
    slot: 0,
    status: 'ready',
    error: null,
    connectedAt: '2026-11-01T00:00:00.000Z',
    analyzedAt: '2026-11-01T00:00:00.000Z',
    ...repoMarketDefaults(),
    market: true,
    joinedAt: '2026-11-01T00:00:00.000Z',
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
}

/** A fresh reading so Claude is not paused as stale. */
function reading(five = 10): void {
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({
      at: Math.floor(NOW / 1000),
      rate_limits: {
        five_hour: { used_percentage: five, resets_at: Math.floor((NOW + HOUR) / 1000) },
        seven_day: { used_percentage: 10, resets_at: Math.floor((NOW + 3 * 24 * HOUR) / 1000) },
      },
    }),
  );
}

let slot = 10;
function addFirm(id: string, over: Partial<Firm> = {}): Firm {
  const f: Firm = {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    root: 'roman',
    motto: '',
    slot: slot++,
    balance: 300,
    status: 'active',
    negativeSince: null,
    bankruptAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO firms (id, json) VALUES (?, ?)').run(f.id, JSON.stringify(f));
  return f;
}

function addAgent(id: string, firmId: string, model: ModelRef, over: Partial<Agent> = {}): Agent {
  const a: Agent = {
    id,
    firmId,
    name: `Agent ${id}`,
    model,
    persona: `${id} builds carefully.`,
    temperament: 'careful',
    instructions: 'Do good work.',
    tools: [],
    workflow: { shape: 'single' },
    memory: { examples: 2 },
    lineage: { origin: 'seeded', parents: [], generation: 0, at: '2026-11-01T00:00:00.000Z' },
    silhouette: 'plain',
    maxTurns: 30,
    capability: 'scifi',
    bidsOn: ['low', 'normal', 'high'],
    retired: false,
    retiredReason: null,
    towerIndex: 0,
    ...over,
  };
  if (!openDb().prepare('SELECT id FROM firms WHERE id = ?').get(firmId)) addFirm(firmId);
  openDb().prepare('INSERT OR REPLACE INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(a.id, a.firmId, JSON.stringify(a));
  return a;
}

function bidding(tier: Tier = 'normal', patch: Partial<Job> = {}, now = NOW): Job {
  const j = postManualJob({ repo: FULL, title: 'Fix the header', body: 'Change `src/header.ts`.', tier });
  if (Object.keys(patch).length > 0) {
    const next = { ...j, ...patch };
    openDb().prepare('UPDATE jobs SET json = ? WHERE id = ?').run(JSON.stringify(next), j.id);
  }
  return openBidding(job(j.id) as Job, now);
}

type Answer = { plan?: unknown; price: unknown; confidence: unknown; usage?: Partial<Usage> };
const usage = (u: Partial<Usage> = {}): Usage => ({ weightedTokens: 600, seconds: 1, usd: 0, credits: 1, ...u });

/** One fake for every backend; `answers` keyed by agent id, a function for anything fancier. */
function script(answers: Record<string, Answer | ((i: PlanInput, s: AbortSignal) => Promise<Answer> | Answer)>): PlanInput[] {
  const seen: PlanInput[] = [];
  const s: FakeScript = {
    plan: async (i, signal) => {
      seen.push(i);
      const a = answers[i.agent.id];
      if (!a) return fakeDefaults.plan(i);
      const r = typeof a === 'function' ? await a(i, signal) : a;
      return { plan: (r.plan ?? 'A plan.') as string, price: r.price as number, confidence: r.confidence as number, usage: usage(r.usage) };
    },
  };
  for (const kind of ['claude', 'ollama', 'anthropic'] as const) setProvider(kind, fakeProvider(s));
  return seen;
}

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Resolved bids from the ledger: agent `agentId` of firm `firmId` said `confidence` and passed or failed, `n` times. */
function history(firmId: string, agentId: string, confidence: number, passed: boolean, n = 4): void {
  for (let k = 0; k < n; k++) {
    const jobId = `old-${agentId}-${k}`;
    record('job.awarded', { jobId, tier: 'normal', chosen: { firmId, agentId, confidence } });
    record('run.ended', { run: { jobId, outcome: passed ? 'merged' : 'failed' } });
  }
}

const creditRows = () =>
  (openDb().prepare("SELECT firm_id, kind, amount FROM credits WHERE kind = 'bid'").all() as Array<{ firm_id: string; kind: string; amount: number }>).map((r) => ({ ...r }));

// ---------------------------------------------------------------- tests

test('openBidding opens a window of bidWindowSec and eligibleAgents filters by firm, retirement and tier', () => {
  addAgent('a1', 'alpha', 'ollama:qwen');
  addAgent('a2', 'alpha', 'ollama:qwen', { retired: true, retiredReason: 'model not installed' });
  addAgent('b1', 'beta', 'ollama:qwen', { bidsOn: ['high'] });
  addFirm('gone', { status: 'bankrupt' });
  addAgent('g1', 'gone', 'ollama:qwen');
  const j = bidding('normal');
  assert.equal(j.status, 'bidding');
  assert.equal(j.bidsCloseAt, new Date(NOW + 120_000).toISOString());
  assert.deepEqual(eligibleAgents(j).map((a) => a.id), ['a1']);
});

test('by default bidding opens for two minutes: bidsCloseAt is 120 s after opening', () => {
  assert.equal(getSettings().bidWindowSec, 120);
  // Literal times, so neither side of the check is worked out from the setting.
  const j = bidding('normal', {}, Date.parse('2026-11-09T14:00:00.000Z'));
  assert.equal(j.bidsCloseAt, '2026-11-09T14:02:00.000Z');
  assert.equal(job(j.id)?.bidsCloseAt, '2026-11-09T14:02:00.000Z', 'and it is stored');
});

test('a graduate bids only in its sheltered lane: low-tier jobs whose scope is test files alone', () => {
  const school = { origin: 'school' as const, parents: [], generation: 0, at: '2026-12-02T00:00:00.000Z' };
  addAgent('grad-qwen25c7-1', 'alpha', 'mlx:grad-qwen25c7-1' as ModelRef, { bidsOn: ['low', 'normal'], lineage: school });
  addAgent('wren', 'beta', 'ollama:qwen', { bidsOn: ['low', 'normal'] });
  const ids = (j: Job) => eligibleAgents(j).map((a) => a.id).sort();
  assert.deepEqual(ids(bidding('low', { scope: ['tests/**'] })), ['grad-qwen25c7-1', 'wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['tests/integration/**', 'tests/api/**'] })), ['grad-qwen25c7-1', 'wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['test/review.test.ts', 'src/**/*.spec.ts'] })), ['grad-qwen25c7-1', 'wren']);
  // A source file, the whole repo, a test config, a climb out of the folder or no scope at all is outside the lane.
  assert.deepEqual(ids(bidding('low', { scope: ['tests/**', 'pipeline/ranking.py'] })), ['wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['**'] })), ['wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['vitest.config.js'] })), ['wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['tests/../src/**'] })), ['wren']);
  assert.deepEqual(ids(bidding('low', { scope: [] })), ['wren']);
  // Globs match case-sensitively (globRegex), so a folder named TEST is not a test folder to the lane either.
  assert.deepEqual(ids(bidding('low', { scope: ['TEST/**'] })), ['wren']);
  // (`src/Foo.TEST.ts` is no test by that rule either: named alone, it is a source fix, the lane's other kind.)
  assert.deepEqual(ids(bidding('low', { scope: ['src/Foo.TEST.ts', 'src/**'] })), ['wren']);
  // Normal tier, even with a test-only scope, is outside it too.
  assert.deepEqual(ids(bidding('normal', { scope: ['tests/**'] })), ['wren']);
  assert.equal(graduateLaneRefusal({ tier: 'low', scope: ['tests/**'] }), null);
  assert.match(graduateLaneRefusal({ tier: 'normal', scope: ['tests/**'] }) ?? '', /low-tier/);
  assert.match(graduateLaneRefusal({ tier: 'low', scope: ['src/**'] }) ?? '', /test files alone or a short list/);
});

test("a graduate's lane also holds low-tier source fixes whose scope is a short explicit list of source files", () => {
  const school = { origin: 'school' as const, parents: [], generation: 0, at: '2026-12-02T00:00:00.000Z' };
  addAgent('grad-qwen25c7-1', 'alpha', 'mlx:grad-qwen25c7-1' as ModelRef, { bidsOn: ['low', 'normal'], lineage: school });
  addAgent('wren', 'beta', 'ollama:qwen', { bidsOn: ['low', 'normal'] });
  const ids = (j: Job) => eligibleAgents(j).map((a) => a.id).sort();
  assert.deepEqual(ids(bidding('low', { scope: ['src/a.ts'] })), ['grad-qwen25c7-1', 'wren']);
  assert.deepEqual(ids(bidding('low', { scope: ['src/a.ts', 'src/b.ts', 'lib/c.py', 'lib/d.go', 'app/e.rs'] })), ['grad-qwen25c7-1', 'wren'], 'five paths');
  assert.deepEqual(ids(bidding('normal', { scope: ['src/a.ts'] })), ['wren'], 'low tier only');
  for (const scope of [
    ['src/a.ts', 'src/b.ts', 'lib/c.py', 'lib/d.go', 'app/e.rs', 'app/f.rs'], // six paths
    ['src/*.ts'], // a glob
    ['src/**'],
    ['src/a.{ts,js}'],
    ['src/a.ts', 'test/a.test.ts'], // a source fix and tests at once
    ['vite.config.ts'], // config
    ['src/.eslintrc.js'],
    ['scripts/release.sh'],
    ['package.json'], // a manifest
    ['package-lock.json'], // a lockfile
    ['.github/workflows/ci.yml'], // a workflow
    ['README.md'], // prose, not source
    ['src/../secrets.ts'],
    ['/abs/a.ts'],
  ]) {
    assert.deepEqual(ids(bidding('low', { scope })), ['wren'], JSON.stringify(scope));
    assert.ok(graduateLaneRefusal({ tier: 'low', scope }), JSON.stringify(scope));
  }
});

test('a boastful firm loses to a calibrated one at the same price', async () => {
  // A full window each, so the record is the agents' own with no new agent prior.
  history('boast', 'boaster', 0.9, false, 20);
  history('calm', 'steady', 0.6, true, 20);
  addAgent('boaster', 'boast', 'ollama:qwen');
  addAgent('steady', 'calm', 'ollama:qwen');
  script({ boaster: { price: 30, confidence: 0.95 }, steady: { price: 30, confidence: 0.7 } });
  const j = bidding();
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'steady');
  assert.equal(chosen?.calibrated, 0.7);
  // 0.7 x 60 - 30, less 0.3 of the 19.5 a failure would cost the city (a review of 1.5, 3 to the reviewer, 15 for the attempt): 6.15.
  assert.equal(chosen?.ev, 6.15);
  assert.equal(chosen?.failureCost, 19.5);
  const boast = bidList(j.id).bids.find((b) => b.agentId === 'boaster');
  assert.ok(boast && boast.calibrated < 0.2 && boast.ev < 0);
  assert.equal(job(j.id)?.status, 'awarded');
  assert.equal(job(j.id)?.awardedBid, chosen?.id);
});

test('a bid is calibrated by its agent’s own record, not its firm’s: the Sparrow round of Dec 1', async () => {
  // Sparrow's small local models boasted and failed; Anselm, hired today on Sonnet, has no record of his own.
  history('sparrow', 'wren', 0.9, false, 10);
  history('sparrow', 'juno', 0.7, false, 10);
  // Each on a model of its own, Anselm on Sonnet as he was, so none starts from another's record (Dec 3): the firm's record is what is under test.
  reading();
  addAgent('wren', 'sparrow', 'ollama:wren-model');
  addAgent('anselm', 'sparrow', 'claude:sonnet');
  addAgent('oskar', 'kiln', 'ollama:oskar-model');
  history('kiln', 'oskar', 0.9, false, 1);
  history('kiln', 'oskar', 0.9, true, 2);
  script({ wren: { price: 20, confidence: 0.9 }, anselm: { price: 25, confidence: 0.8 }, oskar: { price: 45, confidence: 0.9 } });
  const j = bidding('normal');
  await collectBids(j, NOW);
  const bids = bidList(j.id).bids;
  const of = (id: string) => bids.find((b) => b.agentId === id)!;
  // Anselm is charged the new agent overclaim of 0.15: 0.8 * 0.85 = 0.68, and 0.68 * 60 - 25 - 0.32 * 19.5 = 9.56.
  assert.equal(of('anselm').calibrated, 0.68);
  assert.equal(of('anselm').ev, 9.56);
  // Wren is charged his own record of ten failures at 0.9, weighed with three bids' worth of his start: alone on his model,
  // the city's other local model, Oskar's, at 0.2333 (Dec 3): 9.7 / 13, so 0.9 calibrates to 0.2285.
  assert.equal(of('wren').calibrated, 0.228461539);
  // Oskar's own three average 0.2333; with the prior, 1.15 / 6 = 0.1917, and 0.9 * 0.8083 * 60 - 45 is negative.
  assert.ok(of('oskar').ev < 0);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'anselm');
  assert.equal(job(j.id)?.status, 'awarded');
});

test('an agent whose last job waits on his merge still bids: its work is done', async () => {
  addAgent('sabine', 'meridian', 'ollama:qwen');
  const done = postManualJob({ repo: FULL, title: 'An earlier job', body: 'Done.', tier: 'normal' });
  openDb().prepare('UPDATE jobs SET json = ? WHERE id = ?').run(JSON.stringify({ ...done, status: 'waiting', runId: 'run-earlier' }), done.id);
  script({ sabine: { price: 20, confidence: 0.8 } });
  const j = bidding('normal');
  assert.deepEqual(eligibleAgents(j).map((a) => a.id), ['sabine']);
  await collectBids(j, NOW);
  assert.equal(bidList(j.id).bids[0]?.agentId, 'sabine');
});

test('a firm that failed a job is kept out of its later rounds, and only that job', () => {
  addAgent('sabine', 'meridian', 'ollama:qwen');
  addAgent('wren', 'sparrow', 'ollama:qwen');
  const j = bidding('normal', { excludedFirms: ['meridian'] });
  assert.deepEqual(eligibleAgents(j).map((a) => a.id), ['wren']);
  assert.deepEqual(eligibleAgents(bidding('normal')).map((a) => a.id).sort(), ['sabine', 'wren']);
});

test('price above value is clamped to value', async () => {
  addAgent('greedy', 'alpha', 'ollama:qwen');
  addAgent('cheap', 'beta', 'ollama:qwen');
  addAgent('junk', 'gamma', 'ollama:qwen');
  addAgent('words', 'delta', 'ollama:qwen');
  addAgent('blank', 'epsilon', 'ollama:qwen');
  script({
    greedy: { price: 500, confidence: 1.7 },
    cheap: { price: -4, confidence: 0 },
    junk: { price: Number.NaN, confidence: 0.5 },
    words: { plan: { evil: true }, price: '12', confidence: 0.5 },
    blank: { plan: '  \n\t ', price: 12, confidence: 0.5 },
  });
  const j = bidding();
  await collectBids(j, NOW);
  const { bids, satOut } = bidList(j.id);
  const greedy = bids.find((b) => b.agentId === 'greedy');
  const cheap = bids.find((b) => b.agentId === 'cheap');
  assert.equal(greedy?.price, 60);
  assert.equal(greedy?.confidence, 0.99);
  assert.equal(cheap?.price, 1);
  assert.equal(cheap?.confidence, 0.05);
  // Answers that are not numbers or not text sit out rather than bid.
  assert.deepEqual(satOut.map((s) => s.agentId).sort(), ['blank', 'junk', 'words']);
  for (const s of satOut) assert.match(s.note, /^sat out: /);
});

test('award waits for the window unless every agent has bid or sat out', async () => {
  addAgent('one', 'alpha', 'ollama:qwen');
  addAgent('two', 'beta', 'ollama:qwen');
  script({ one: { price: 20, confidence: 0.8 }, two: { price: 25, confidence: 0.8 } });
  const j = bidding();
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1000), null);
  assert.equal(job(j.id)?.status, 'bidding');
  await collectBid(j, eligibleAgents(j)[1], NOW);
  assert.equal(award(job(j.id) as Job, NOW + 2000)?.agentId, 'one');

  // A second job: only one of two has bid, so the award waits for the close.
  const k = bidding();
  await collectBid(k, eligibleAgents(k)[1], NOW);
  assert.equal(award(job(k.id) as Job, NOW + 119_000), null);
  assert.equal(award(job(k.id) as Job, NOW + 120_000)?.agentId, 'two');
});

test('no positive EV moves the job back to open', async () => {
  addAgent('dear', 'alpha', 'ollama:qwen');
  // 0.3 x 0.85 x 60 is 15.3: even shaded to 14 it is under the 30 a normal job is taken to cost a firm with no record.
  script({ dear: { price: 60, confidence: 0.3 } });
  const j = bidding();
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  const after = job(j.id) as Job;
  assert.equal(after.status, 'open');
  assert.equal(after.bidsCloseAt, null);
  assert.equal(after.awardedBid, null);
  const awarded = entries().filter((e) => e.kind === 'job.awarded' && (e.data as { jobId: string }).jobId === j.id);
  assert.equal(awarded.length, 1);
  assert.equal((awarded[0].data as { chosen: unknown }).chosen, null);
  // The next round starts clean, after the cool-off.
  assert.equal(openBidding(after, NOW + 5 * MIN).status, 'open');
  const again = openBidding(after, NOW + 2 + BID_COOL_OFF_MS);
  assert.equal(again.status, 'bidding');
  assert.deepEqual(bidList(j.id).bids, []);
});

test('excluded firms do not bid', async () => {
  addAgent('failed-before', 'alpha', 'ollama:qwen');
  addAgent('fresh', 'beta', 'ollama:qwen');
  const seen = script({});
  const j = bidding('normal', { excludedFirms: ['alpha'] });
  assert.deepEqual(eligibleAgents(j).map((a) => a.id), ['fresh']);
  await collectBids(j, NOW);
  // Asked directly, the excluded agent still does not bid, and no plan call is made for it.
  assert.equal(await collectBid(j, addAgent('failed-before', 'alpha', 'ollama:qwen'), NOW), null);
  assert.deepEqual(seen.map((i) => i.agent.id), ['fresh']);
  assert.deepEqual(bidList(j.id).bids.map((b) => b.agentId), ['fresh']);
  assert.deepEqual(bidList(j.id).satOut, []);
});

test('claude firms sit out while claude is paused and local firms still bid', async () => {
  // No usage reading at all: Claude is paused as stale.
  addAgent('claudia', 'alpha', 'claude:sonnet');
  addAgent('local', 'beta', 'ollama:qwen');
  const seen = script({});
  const j = bidding();
  await collectBids(j, NOW);
  const { bids, satOut } = bidList(j.id);
  assert.deepEqual(bids.map((b) => b.agentId), ['local']);
  assert.equal(satOut.length, 1);
  assert.equal(satOut[0].agentId, 'claudia');
  assert.match(satOut[0].reason, /stale/);
  assert.deepEqual(seen.map((i) => i.agent.id), ['local']);
});

test('a plan call queues while two claude runs are live and still bids before the window closes', async () => {
  reading();
  patchSettings({ bidWindowSec: 2 });
  const runs: Lease[] = [];
  for (let k = 0; k < 2; k++) {
    const r = await acquire('claude:sonnet', 'work', 10, { now: NOW });
    assert.ok(r.ok);
    runs.push(r.lease);
  }
  const gates = { a: deferred(), b: deferred() };
  addAgent('a', 'alpha', 'claude:sonnet');
  addAgent('b', 'beta', 'claude:sonnet');
  addAgent('c', 'gamma', 'claude:sonnet');
  const seen = script({
    a: async () => (await gates.a.promise, { price: 20, confidence: 0.7 }),
    b: async () => (await gates.b.promise, { price: 25, confidence: 0.7 }),
    c: { price: 22, confidence: 0.7 },
  });
  const j = bidding();
  const agents = eligibleAgents(j);
  const pending = agents.map((a) => collectBid(j, a, NOW));
  await new Promise((r) => setTimeout(r, 30));
  // a and b hold both claude plan slots, so c waits in the queue; the run slots never mattered.
  assert.deepEqual(seen.map((i) => i.agent.id), ['a', 'b']);
  gates.a.resolve();
  await pending[0];
  await pending[2];
  assert.deepEqual(seen.map((i) => i.agent.id), ['a', 'b', 'c']);
  gates.b.resolve();
  await Promise.all(pending);
  assert.deepEqual(bidList(j.id).bids.map((b) => b.agentId).sort(), ['a', 'b', 'c']);
  for (const l of runs) l.release();
});

test('a plan call still queued at the close makes the agent sit out', async () => {
  patchSettings({ bidWindowSec: 0.15 });
  const gate = deferred();
  addAgent('first', 'alpha', 'ollama:qwen');
  addAgent('second', 'beta', 'ollama:qwen');
  script({ first: async () => (await gate.promise, { price: 20, confidence: 0.7 }), second: { price: 20, confidence: 0.7 } });
  const j = bidding();
  const [a, b] = eligibleAgents(j);
  const first = collectBid(j, a, NOW);
  const second = await collectBid(j, b, NOW);
  assert.equal(second, null);
  gate.resolve();
  // The first held the slot past the close, so its answer is late too and is not entered.
  assert.equal(await first, null);
  const { satOut } = bidList(j.id);
  const second0 = satOut.find((s) => s.agentId === 'second');
  assert.equal(second0?.reason, 'no slot before the window closed');
  assert.equal(second0?.note, 'sat out: no slot before the window closed');
  assert.equal(satOut.find((s) => s.agentId === 'first')?.reason, 'the plan answered after bidding closed');
});

test('a plan answer that lands after the round closed is not entered, even before the next tick awards: the agent sits out and its calls are still charged', async () => {
  reading();
  patchSettings({ bidWindowSec: 0.15 });
  const gate = deferred();
  // Different pools, so neither waits on the other's slot.
  addAgent('slow', 'alpha', 'claude:sonnet');
  addAgent('quick', 'beta', 'ollama:qwen');
  script({ slow: async () => (await gate.promise, { price: 20, confidence: 0.7 }), quick: { price: 25, confidence: 0.7 } });
  const j = bidding();
  const pick = (id: string) => eligibleAgents(j).find((a) => a.id === id)!;
  const late = collectBid(j, pick('slow'), NOW);
  assert.ok(await collectBid(j, pick('quick'), NOW), 'an answer inside the window is entered');
  // The round closes while the slow plan is still thinking; nothing has awarded the job yet.
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(job(j.id)?.status, 'bidding');
  gate.resolve();
  assert.equal(await late, null);
  const { bids, satOut } = bidList(j.id);
  assert.deepEqual(bids.map((b) => b.agentId), ['quick']);
  assert.equal(satOut.length, 1);
  assert.equal(satOut[0].agentId, 'slow');
  assert.equal(satOut[0].reason, 'the plan answered after bidding closed');
  assert.ok(creditRows().some((r) => r.firm_id === 'alpha'), 'the late plan call is still charged');
});

test('a hard stop aborts a plan call in flight and the agent sits out', async () => {
  reading();
  const started = deferred();
  let aborted = false;
  addAgent('claudia', 'alpha', 'claude:sonnet');
  script({
    claudia: (_i, signal) =>
      new Promise<Answer>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
        started.resolve();
      }),
  });
  const j = bidding();
  const pending = collectBid(j, eligibleAgents(j)[0], NOW);
  await started.promise;
  reading(95);
  treasury(NOW);
  assert.equal(await pending, null);
  assert.ok(aborted);
  const { satOut } = bidList(j.id);
  assert.equal(satOut[0].agentId, 'claudia');
  assert.match(satOut[0].reason, /hard/);
  // The aborted call is still charged its estimate, so the budget guard never undercounts.
  assert.deepEqual(creditRows(), [{ firm_id: 'alpha', kind: 'bid', amount: PLAN_ESTIMATE }]);
});

test('a vote firm makes n plan calls and bids the median', async () => {
  addAgent('voter', 'sparrow', 'ollama:qwen', { workflow: { shape: 'vote', n: 3 } });
  const answers: Answer[] = [
    { price: 10, confidence: 0.5, plan: 'cheap plan' },
    { price: 40, confidence: 0.9, plan: 'dear plan' },
    { price: 20, confidence: 0.7, plan: 'middle plan' },
  ];
  let k = 0;
  const seen = script({ voter: () => answers[k++] });
  const j = bidding();
  const bid = await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(seen.length, 3);
  assert.equal(bid?.price, 20);
  assert.equal(bid?.confidence, 0.7);
  assert.equal(bid?.plan, 'middle plan');
  // Three local calls reporting one credit each, one charge for all of them: a local model pays its real cost.
  assert.deepEqual(creditRows(), [{ firm_id: 'sparrow', kind: 'bid', amount: 3 }]);
  assert.equal(bid?.cost, 3);
});

test('bid cost is charged to the firm', async () => {
  reading();
  addAgent('claudia', 'alpha', 'claude:sonnet', { memory: { examples: 1 } });
  // 60,000 weighted tokens at the assumed 60,000 per percent is ten credits, above the estimate.
  const seen = script({ claudia: { price: 20, confidence: 0.7, usage: { weightedTokens: 60_000 } } });
  // A merged job of alpha's, the example its next plan call sees.
  record('job.awarded', { jobId: 'old-1', tier: 'normal', chosen: { firmId: 'alpha', confidence: 0.8 } });
  record('run.ended', { run: { jobId: 'old-1', outcome: 'merged' }, summary: 'Rebuilt the footer.' });
  record('job.changed', { id: 'old-1', from: 'waiting', to: 'merged', job: { id: 'old-1', title: 'Fix the footer' } });
  assert.deepEqual(firmExamples('alpha', 3), ['Fix the footer: Rebuilt the footer.']);
  const j = bidding();
  const bid = await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(bid?.cost, 10);
  assert.deepEqual(creditRows(), [{ firm_id: 'alpha', kind: 'bid', amount: 10 }]);
  assert.deepEqual(seen[0].examples, ['Fix the footer: Rebuilt the footer.']);
  assert.equal(seen[0].persona, 'claudia builds carefully.');
  assert.match(seen[0].repoSummary, /Widgets for everyone/);
  const placed = entries().filter((e) => e.kind === 'bid.placed');
  assert.equal(placed.length, 1);
  assert.deepEqual((placed[0].data as { charged: unknown }).charged, { kind: 'bid', credits: 10, by: 'budget' });

  // An Anthropic API agent's backend charges its own calls, so the bid writes no second row.
  patchSettings({ anthropicApi: { enabled: true, dailyUsd: 5 } });
  addAgent('api', 'beta', 'anthropic:claude-sonnet-5-5');
  const api: Provider = { ...fakeProvider({ plan: (i) => ({ ...fakeDefaults.plan(i), usage: usage({ usd: 0.1, credits: 2 }) }) }), kind: 'anthropic' };
  setProvider('anthropic', api);
  const k = bidding();
  const apiBid = await collectBid(k, eligibleAgents(k).find((a) => a.id === 'api') as Agent, NOW);
  assert.equal(apiBid?.cost, 2);
  assert.deepEqual(creditRows(), [{ firm_id: 'alpha', kind: 'bid', amount: 10 }]);
});

test('the award reasoning names every bid considered and every agent that sat out', async () => {
  addAgent('claudia', 'alpha', 'claude:sonnet', { name: 'Claudia Stone' });
  addAgent('olga', 'beta', 'ollama:qwen', { name: 'Olga Brick' });
  addAgent('pim', 'gamma', 'ollama:qwen', { name: 'Pim Glass' });
  script({ olga: { price: 20, confidence: 0.8 }, pim: { price: 30, confidence: 0.8 } });
  const j = bidding();
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'olga');
  const e = entries().find((x) => x.kind === 'job.awarded');
  const d = e?.data as { jobId: string; considered: Array<{ agentId: string }>; satOut: Array<{ agentId: string; reason: string }>; chosen: { agentId: string }; why: string };
  assert.equal(d.jobId, j.id);
  assert.deepEqual(d.considered.map((b) => b.agentId).sort(), ['olga', 'pim']);
  assert.deepEqual(d.satOut.map((s) => s.agentId), ['claudia']);
  assert.equal(d.chosen.agentId, 'olga');
  for (const name of ['Claudia Stone', 'Olga Brick', 'Pim Glass']) assert.ok(d.why.includes(name), `${name} missing from: ${d.why}`);
  assert.match(d.why, /stale/);
});

test('an EV tie goes to the lower price', async () => {
  addAgent('x', 'alpha', 'ollama:qwen');
  addAgent('y', 'beta', 'ollama:qwen');
  // New firms: calibrated is confidence * 0.85, and a failure costs the city 19.5.
  // x: 0.34 * 60 - 1 - 0.66 * 19.5 = 6.53; y: 0.51 * 60 - 14.515 - 0.49 * 19.5 = 6.53.
  script({ y: { price: 14.515, confidence: 0.6 }, x: { price: 1, confidence: 0.4 } });
  const j = bidding();
  await collectBids(j, NOW);
  const b = bidList(j.id).bids;
  assert.equal(b[0].ev, 6.53);
  assert.equal(b[1].ev, 6.53);
  assert.equal(award(job(j.id) as Job, NOW + 1)?.agentId, 'x');
});

test('every plan call started is charged: a cheap answer costs the quarter-credit floor and a call that throws costs the estimate', async () => {
  reading();
  addAgent('cheap', 'alpha', 'claude:sonnet');
  addAgent('broken', 'beta', 'claude:sonnet');
  script({
    // 600 weighted tokens is a tenth of a credit; a quarter credit is the floor (Dec 1).
    cheap: { price: 20, confidence: 0.7, usage: { weightedTokens: 600 } },
    broken: () => {
      throw new Error('claude exited 1');
    },
  });
  const j = bidding();
  await collectBids(j, NOW);
  const rows = creditRows().sort((a, b) => a.firm_id.localeCompare(b.firm_id));
  assert.deepEqual(rows, [
    { firm_id: 'alpha', kind: 'bid', amount: PLAN_FLOOR },
    // A call that threw used an unknown amount of his plan: it is charged the whole estimate.
    { firm_id: 'beta', kind: 'bid', amount: PLAN_ESTIMATE },
  ]);
  const { bids, satOut } = bidList(j.id);
  assert.equal(bids[0].cost, PLAN_FLOOR);
  assert.equal(satOut[0].agentId, 'broken');
  assert.match(satOut[0].reason, /claude exited 1/);
  // A floored row counts as the tokens it stands for, so the window estimate sees it too.
  const json = (firmId: string) => JSON.parse((openDb().prepare('SELECT json FROM credits WHERE firm_id = ?').get(firmId) as { json: string }).json) as { weightedTokens: number };
  assert.equal(json('alpha').weightedTokens, 1500);
  assert.equal(json('beta').weightedTokens, 18_000);
});

test('a vote firm whose third call fails is charged for three calls', async () => {
  addAgent('voter', 'sparrow', 'ollama:qwen', { workflow: { shape: 'vote', n: 3 } });
  let k = 0;
  script({
    voter: () => {
      k++;
      if (k === 3) throw new Error('model crashed');
      return { price: 20, confidence: 0.7 };
    },
  });
  const j = bidding();
  assert.equal(await collectBid(j, eligibleAgents(j)[0], NOW), null);
  // Two answers at their real credit each, and the call that threw at the local floor.
  assert.deepEqual(creditRows(), [{ firm_id: 'sparrow', kind: 'bid', amount: 2 + LOCAL_PLAN_FLOOR }]);
});

test('every plan call that answered pays its real cost with a floor of a quarter credit, Claude too; one with no usage pays the estimate on Claude', async () => {
  reading();
  addAgent('olla', 'alpha', 'ollama:qwen');
  addAgent('emel', 'beta', 'mlx:grad-1');
  addAgent('claudia', 'gamma', 'claude:sonnet');
  addAgent('dear', 'delta', 'ollama:big');
  script({
    olla: { price: 20, confidence: 0.7, usage: { credits: 0.034 } },
    emel: { price: 20, confidence: 0.7, usage: { credits: 0.01 } },
    claudia: { price: 20, confidence: 0.7, usage: { weightedTokens: 600 } },
    dear: { price: 20, confidence: 0.7, usage: { credits: 1.4 } },
  });
  setProvider('mlx', fakeProvider({ plan: async (i) => ({ plan: 'A plan.', price: 20, confidence: 0.7, usage: usage({ credits: 0.01 }) }) }));
  const j = bidding();
  await collectBids(j, NOW);
  const rows = creditRows().sort((a, b) => a.firm_id.localeCompare(b.firm_id));
  assert.deepEqual(rows, [
    { firm_id: 'alpha', kind: 'bid', amount: LOCAL_PLAN_FLOOR },
    { firm_id: 'beta', kind: 'bid', amount: LOCAL_PLAN_FLOOR },
    { firm_id: 'delta', kind: 'bid', amount: 1.4 },
    { firm_id: 'gamma', kind: 'bid', amount: PLAN_FLOOR },
  ]);
  assert.equal(LOCAL_PLAN_FLOOR, 0.25);
  assert.equal(planFloor('ollama:qwen3-coder:30b'), 0.25);
  assert.equal(planFloor('mlx:grad-1'), 0.25);
  assert.equal(planFloor('claude:haiku'), PLAN_ESTIMATE);
  assert.equal(planFloor('anthropic:claude-sonnet-4-5'), PLAN_ESTIMATE);
});

test('a charge that throws sits that agent out and the others still bid', async () => {
  addAgent('unlucky', 'bad', 'ollama:qwen');
  addAgent('fine', 'good', 'ollama:qwen');
  script({});
  openDb().exec("CREATE TRIGGER no_bad BEFORE INSERT ON credits WHEN NEW.firm_id = 'bad' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const j = bidding();
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  try {
    const bids = await collectBids(j, NOW);
    assert.deepEqual(bids.map((b) => b.agentId), ['fine']);
  } finally {
    console.error = original;
  }
  const { satOut } = bidList(j.id);
  assert.equal(satOut[0].agentId, 'unlucky');
  assert.match(satOut[0].reason, /could not be charged: disk full/);
  assert.ok(errors.some((e) => e.includes('disk full')));
});

test('a job that draws no bid cools off before it opens again', async () => {
  // Nobody bids on high: the round is empty, the job reopens, and the next round waits for the cool-off.
  addAgent('small-only', 'alpha', 'ollama:qwen', { bidsOn: ['low'] });
  const j = bidding('high');
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  assert.equal(job(j.id)?.status, 'open');
  assert.equal(openBidding(job(j.id) as Job, NOW + MIN).status, 'open');
  assert.equal(openBidding(job(j.id) as Job, NOW + BID_COOL_OFF_MS - 1).status, 'open');
  assert.equal(openBidding(job(j.id) as Job, NOW + 1 + BID_COOL_OFF_MS).status, 'bidding');

  // Everyone sat out (Claude stale, no reading): the same cool-off.
  addAgent('claudia', 'beta', 'claude:sonnet');
  script({});
  const k = bidding('normal');
  await collectBids(k, NOW);
  assert.equal(bidList(k.id).bids.length, 0);
  assert.equal(award(job(k.id) as Job, NOW + 1), null);
  assert.equal(openBidding(job(k.id) as Job, NOW + MIN).status, 'open');

  // A round with bids but no positive EV cools off too: the same firms would only bid the same again,
  // and each Claude bid is a plan call on his plan.
  addAgent('dear', 'gamma', 'ollama:qwen');
  script({ dear: { price: 60, confidence: 0.5 } });
  const m = bidding('normal');
  await collectBids(m, NOW);
  assert.equal(award(job(m.id) as Job, NOW + 1), null);
  assert.equal(openBidding(job(m.id) as Job, NOW + 2).status, 'open');
  assert.equal(openBidding(job(m.id) as Job, NOW + 2 + BID_COOL_OFF_MS).status, 'bidding');
});

// ---------------------------------------------------------------- the appraiser in the award (Phase 4 Task 14, Decision 14)

const LONG_PLAN = Array.from({ length: 30 }, (_, i) => `step${i}`).join(' ');
/** Phase 2 picks `quick` (EV 7.8 against 1.0, a failure costing the city 19.5); an appraiser that trusts long plans would pick `slow`. */
function appraiserFixture(): void {
  addAgent('quick', 'qfirm', 'ollama:qwen');
  addAgent('slow', 'sfirm', 'ollama:qwen');
  script({ quick: { plan: 'A plan.', price: 20, confidence: 0.7 }, slow: { plan: LONG_PLAN, price: 20, confidence: 0.6 } });
}
/** About 0 for a two-word plan, about 1 for a thirty-word one. */
const longPlans = (version: number) => netOf('appraiser-pass', version, [{ w: { plan_words: 1 }, head: 1 }], -10);
const schoolOn = (on: boolean) => patchSettings({ school: { ...getSettings().school, enabled: on } });
const lastAward = () => entries().filter((e) => e.kind === 'job.awarded').at(-1)!.data as Record<string, unknown>;

async function awardOnce(): Promise<string | undefined> {
  return (await awardRound()).chosen;
}

/** One round: the award's pick, and Phase 2's pick from the same bids by Phase 2's own order. */
async function awardRound(): Promise<{ chosen: string | undefined; phase2: string | undefined; jobId: string }> {
  const j = bidding();
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1)?.agentId;
  const phase2 = [...bidList(j.id).bids].sort(better).find((b) => b.ev > 0)?.agentId;
  return { chosen, phase2, jobId: j.id };
}

test("award without a trusted appraiser equals Phase 2's choice on the bids fixture", async () => {
  reading();
  appraiserFixture();
  const same = async (why: string) => {
    const r = await awardRound();
    assert.ok(r.phase2, 'the fixture has a bid above zero');
    assert.equal(r.chosen, r.phase2, why);
    assert.equal(lastAward().appraiserMoved, undefined, why);
    assert.ok(bidList(r.jobId).bids.every((b) => b.appraisalSource === 'firm'), `${why}: every estimate is the firm's`);
  };
  await same('no school at all');
  schoolOn(true);
  await same('the Institute on, no appraiser');
  installNet(longPlans(1), { trusted: false });
  await same('an appraiser that does not beat its baseline');
});

test("a trusted appraiser moves the award, and with the school off the award is Phase 2's again", async () => {
  reading();
  appraiserFixture();
  schoolOn(true);
  installNet(longPlans(1));
  assert.equal(await awardOnce(), 'slow');
  const moved = lastAward();
  assert.equal(moved.appraiserMoved, true);
  assert.match(String(moved.why), /appraiser/i);
  const appraisals = moved.appraisals as Record<string, number>;
  assert.equal(Object.keys(appraisals).length, 2);
  // the bid shows the appraiser's estimate beside it
  const slowBid = bidList((moved.jobId as string)).bids.find((b) => b.agentId === 'slow');
  assert.ok(slowBid && slowBid.appraisal !== null && slowBid.appraisal > 0.99);
  assert.ok(bidList(moved.jobId as string).bids.every((b) => b.appraisalSource === 'appraiser'), 'the estimate says it is the appraiser\'s');
  assert.equal((moved.chosen as { appraisalSource?: string }).appraisalSource, 'appraiser');
  schoolOn(false);
  assert.equal(await awardOnce(), 'quick');
  assert.equal(lastAward().appraiserMoved, undefined);
  // an appraiser whose answer is not a number never breaks the award: Phase 2 decides
  schoolOn(true);
  installNet(broken('appraiser-pass', 2));
  assert.equal(await awardOnce(), 'quick');
});

// ---------------------------------------------------------------- cooling off (economy change A)

test('each round in a row that awards nothing doubles the wait before the next, up to a day', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  addAgent('small-only', 'alpha', 'ollama:qwen', { bidsOn: ['low'] });
  const j = bidding('high');
  let t = NOW;
  const waits: number[] = [];
  for (let k = 1; k <= 10; k++) {
    assert.equal(award(job(j.id) as Job, t + 1), null);
    const c = coolOff(j.id);
    assert.equal(c.rounds, k);
    waits.push(Math.round(((c.until as number) - (t + 1)) / MIN));
    // Not a moment before the wait is over.
    assert.equal(openBidding(job(j.id) as Job, (c.until as number) - 1).status, 'open');
    t = c.until as number;
    assert.equal(openBidding(job(j.id) as Job, t).status, 'bidding');
  }
  assert.deepEqual(waits, [10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440]);
  const last = entries().filter((e) => e.kind === 'job.awarded').at(-1)!.data as { why: string; noAwardRounds: number };
  assert.equal(last.noAwardRounds, 10);
  assert.match(last.why, /opens again after 24 hours/);
});

test('an award, an edit or a retry starts the count again', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  const { setTier } = await import('../engine/market/jobs.js');
  addAgent('small-only', 'alpha', 'ollama:qwen', { bidsOn: ['low'] });
  const j = bidding('high');
  award(job(j.id) as Job, NOW + 1);
  openBidding(job(j.id) as Job, NOW + 1 + BID_COOL_OFF_MS);
  award(job(j.id) as Job, NOW + 2 + BID_COOL_OFF_MS);
  assert.equal(coolOff(j.id).rounds, 2);

  // His edit: the count is back at nothing and the job opens for bids straight away.
  setTier(j.id, 'normal');
  assert.deepEqual(coolOff(j.id), { rounds: 0, until: null });
  assert.equal(openBidding(job(j.id) as Job, NOW + 3 + BID_COOL_OFF_MS).status, 'bidding');
  const t = NOW + 4 + BID_COOL_OFF_MS;
  award(job(j.id) as Job, t);
  assert.equal(coolOff(j.id).rounds, 1);
  assert.equal(coolOff(j.id).until, t + BID_COOL_OFF_MS);

  // A retry (failed back to open) starts it again too.
  const cur = job(j.id) as Job;
  record('job.changed', { id: j.id, from: 'failed', to: 'open', job: cur });
  assert.deepEqual(coolOff(j.id), { rounds: 0, until: null });

  // And an award ends the run of empty rounds.
  addAgent('taker', 'beta', 'ollama:qwen');
  script({ taker: { price: 5, confidence: 0.9 } });
  const win = getSettings().bidWindowSec * 1000;
  const k = bidding('normal');
  // The round closes with nobody's bid in: an empty round.
  award(job(k.id) as Job, NOW + win);
  openBidding(job(k.id) as Job, NOW + win + BID_COOL_OFF_MS);
  award(job(k.id) as Job, NOW + 2 * win + BID_COOL_OFF_MS);
  assert.equal(coolOff(k.id).rounds, 2);
  const t2 = coolOff(k.id).until as number;
  openBidding(job(k.id) as Job, t2);
  await collectBids(job(k.id) as Job, t2);
  assert.equal(award(job(k.id) as Job, t2 + 1)?.agentId, 'taker');
  assert.deepEqual(coolOff(k.id), { rounds: 0, until: null });
});

// ---------------------------------------------------------------- the bench (economy change D)

test('a benched firm places no bids and is charged nothing, and bids again once above -150', async () => {
  addFirm('deep', { balance: -150 });
  addFirm('shallow', { balance: -149 });
  addAgent('sunk', 'deep', 'ollama:qwen');
  addAgent('afloat', 'shallow', 'ollama:qwen');
  const seen = script({ sunk: { price: 5, confidence: 0.9 }, afloat: { price: 5, confidence: 0.9 } });
  const j = bidding();
  assert.deepEqual(eligibleAgents(j).map((a) => a.id), ['afloat']);
  assert.equal(await collectBid(j, addAgent('sunk', 'deep', 'ollama:qwen'), NOW), null);
  await collectBids(j, NOW);
  assert.deepEqual(seen.map((i) => i.agent.id), ['afloat']);
  assert.deepEqual(creditRows().map((r) => r.firm_id), ['shallow']);
  // Back above the line, it bids again.
  addFirm('deep', { balance: -149.5, slot: 900 });
  assert.deepEqual(eligibleAgents(bidding()).map((a) => a.id).sort(), ['afloat', 'sunk']);
});

// ---------------------------------------------------------------- cooling off, when the budget held firms out

/** Night, with the night cap at nothing: every Claude firm is refused for the budget, a local firm still bids. */
function nightHeld(): void {
  reading();
  noteSseClients(0, NOW - 40 * MIN);
  patchSettings({ nightCapPct: 0 });
}

/** One round on `j` from `t`: the agents bid, the window closes, the award runs. Returns the time the award ran. */
async function round(j: Job, t: number, first = false): Promise<number> {
  const opened = first ? (job(j.id) as Job) : openBidding(job(j.id) as Job, t);
  assert.equal(opened.status, 'bidding', 'the round opened');
  await collectBids(opened, t);
  const closed = t + getSettings().bidWindowSec * 1000 + 1;
  award(job(j.id) as Job, closed);
  return closed;
}

test('a round that the budget held a firm out of is not counted, but its wait still grows', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  const { coolOffMs } = await import('../shared/market-rules.js');
  nightHeld();
  addAgent('claudia', 'alpha', 'claude:sonnet');
  addAgent('local', 'beta', 'ollama:qwen');
  // The one local firm bids far above the job's worth and too unsure to be shaded under it, so no bid is worth its price.
  script({ local: { price: 500, confidence: 0.3 } });
  const j = bidding('normal');
  let t = NOW;
  for (let k = 1; k <= 4; k++) {
    const at = await round(j, t, k === 1);
    const e = entries().filter((x) => x.kind === 'job.awarded').at(-1)!.data as { budgetHeld?: boolean; noAwardRounds: number; coolOffUntil: string; why: string };
    assert.equal(e.budgetHeld, true);
    assert.equal(e.noAwardRounds, 0, 'a held round is not counted');
    // Before Nov 23 every held round waited the base ten minutes, and a local firm paid to bid every ten minutes all night.
    assert.equal(Date.parse(e.coolOffUntil) - at, coolOffMs(k), 'but its wait grows with the empty rounds in a row');
    assert.match(e.why, /budget held/);
    assert.match(e.why, /does not count toward the run of empty rounds/);
    assert.deepEqual(coolOff(j.id), { rounds: 0, until: at + coolOffMs(k), budgetHeld: true });
    t = at + coolOffMs(k);
  }
});

test('a real empty round still escalates', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  addAgent('local', 'beta', 'ollama:qwen');
  script({ local: { price: 500, confidence: 0.3 } });
  const j = bidding('normal');
  let t = NOW;
  const waits: number[] = [];
  for (let k = 1; k <= 3; k++) {
    const at = await round(j, t, k === 1);
    const c = coolOff(j.id);
    assert.equal(c.rounds, k);
    assert.equal((entries().filter((x) => x.kind === 'job.awarded').at(-1)!.data as { budgetHeld?: boolean }).budgetHeld, false);
    waits.push(Math.round(((c.until as number) - at) / MIN));
    t = c.until as number;
  }
  assert.deepEqual(waits, [10, 20, 40]);
});

test('old rounds the ledger recorded without budgetHeld are read back from their sat-out reasons', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  addAgent('local', 'beta', 'ollama:qwen');
  const j = bidding('normal');
  const at = new Date(NOW).toISOString();
  const night = { agentId: 'claudia', reason: 'night: Unattended Claude use this week is 20.0% of the 20% night cap.' };
  // Three rounds with the budget holding Claude out, written as the overnight ones were (a long wait recorded).
  for (const [k, hours] of [[1, 1], [2, 3], [3, 9]] as const) {
    record('job.awarded', { jobId: j.id, tier: 'normal', considered: [], satOut: [night], chosen: null, why: 'x', at, coolOffUntil: new Date(NOW + hours * HOUR).toISOString(), noAwardRounds: k });
  }
  // Not counted, and the wait is the one the latest round recorded (held rounds now record a growing wait of their own).
  assert.deepEqual(coolOff(j.id), { rounds: 0, until: NOW + 9 * HOUR, budgetHeld: true });
  // A sit-out for no free slot is not the budget: that round counts.
  record('job.awarded', { jobId: j.id, tier: 'normal', considered: [], satOut: [{ agentId: 'claudia', reason: NO_SLOT }], chosen: null, why: 'x', at, coolOffUntil: at, noAwardRounds: 1 });
  assert.equal(coolOff(j.id).rounds, 1);
});

test('raising a cap reopens cooling jobs at their next tick, held or not', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  addAgent('local', 'beta', 'ollama:qwen');
  const real = bidding('normal');
  let t = NOW;
  for (let k = 0; k < 4; k++) {
    award(job(real.id) as Job, t + 121_000);
    t = coolOff(real.id).until as number;
    if (k < 3) openBidding(job(real.id) as Job, t);
  }
  const waits = coolOff(real.id);
  assert.equal(waits.rounds, 4);
  const soon = NOW + 5 * MIN;
  assert.equal(openBidding(job(real.id) as Job, soon).status, 'open', 'cooling');

  patchSettings({ nightCapPct: 40 });
  assert.equal(openBidding(job(real.id) as Job, soon).status, 'bidding', 'the change reopened it');
  // The count is kept: the next empty round waits the next step.
  award(job(real.id) as Job, soon + 121_000);
  assert.equal(coolOff(real.id).rounds, 5);
  // And a round that ends after the change cools again (the change is not a standing key).
  assert.equal(openBidding(job(real.id) as Job, soon + 122_000).status, 'open');
});

test('a held job reopens as soon as a blocked kind of firm can bid again', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  nightHeld();
  addAgent('claudia', 'alpha', 'claude:sonnet');
  addAgent('local', 'beta', 'ollama:qwen');
  script({ local: { price: 500, confidence: 0.3 } });
  const j = bidding('normal');
  const at = await round(j, NOW, true);
  assert.equal(coolOff(j.id).budgetHeld, true);
  // Still night and still held: not before the ten minutes.
  assert.equal(openBidding(job(j.id) as Job, at + MIN).status, 'open');
  // The window resets (the night wears off here by the cap going to a level that allows a bid), without a settings write.
  openDb().prepare("UPDATE settings SET json = '40' WHERE key = 'nightCapPct'").run();
  assert.equal(openBidding(job(j.id) as Job, at + MIN).status, 'bidding');
});

test('a stale reading that holds the Claude firms out lengthens the wait each round, so a local firm stops paying every ten minutes', async () => {
  const { coolOff } = await import('../engine/market/bids.js');
  const { coolOffMs } = await import('../shared/market-rules.js');
  // No usage reading: the Claude firm is held out as stale. The local firm bids every round, never worth its price.
  addAgent('ashlar', 'alpha', 'claude:sonnet');
  addAgent('kiln', 'beta', 'ollama:qwen');
  script({ kiln: { price: 500, confidence: 0.3 } });
  const j = bidding('normal');
  let t = NOW;
  let at = NOW;
  const waits: number[] = [];
  for (let k = 1; k <= 4; k++) {
    at = await round(j, t, k === 1);
    const e = entries().filter((x) => x.kind === 'job.awarded').at(-1)!.data as { budgetHeld?: boolean; noAwardRounds: number; coolOffUntil: string; satOut: Array<{ reason: string }> };
    assert.equal(e.budgetHeld, true);
    assert.match(e.satOut[0].reason, /^stale: /);
    assert.equal(e.noAwardRounds, 0, 'a held round is still not counted');
    const c = coolOff(j.id);
    assert.equal(c.rounds, 0);
    assert.equal(c.budgetHeld, true);
    assert.equal(c.until, Date.parse(e.coolOffUntil));
    waits.push((c.until as number) - at);
    // Still held: not a moment before the wait is over.
    assert.equal(openBidding(job(j.id) as Job, (c.until as number) - 1).status, 'open');
    t = c.until as number;
  }
  assert.deepEqual(waits, [1, 2, 3, 4].map(coolOffMs), 'each held round in a row waits longer');
  assert.deepEqual(waits.map((w) => w / MIN), [10, 20, 40, 80]);
  // The reading comes back: the Claude firm could bid now, so the job opens before its wait ends.
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({
      at: Math.floor((at + MIN) / 1000),
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: Math.floor((at + HOUR) / 1000) },
        seven_day: { used_percentage: 10, resets_at: Math.floor((at + 3 * 24 * HOUR) / 1000) },
      },
    }),
  );
  assert.ok(at + 2 * MIN < (coolOff(j.id).until as number));
  assert.equal(openBidding(job(j.id) as Job, at + 2 * MIN).status, 'bidding');
});

// ---------------------------------------------------------------- what a bid costs (Dec 1)

test('a Claude plan call that answered pays its real usage, at least a quarter credit, and the budget counts that usage', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet');
  addAgent('tiny', 'alpha', 'claude:sonnet');
  // 4,200 weighted tokens at 60,000 per percent is 0.7 credits: what a Sonnet bid really used on Dec 1.
  script({
    sabine: { price: 12, confidence: 0.8, usage: { weightedTokens: 4200, credits: 0.7 } },
    tiny: { price: 12, confidence: 0.8, usage: { weightedTokens: 600, credits: 0.1 } },
  });
  const j = bidding('low');
  await collectBids(j, NOW);
  const rows = creditRows().sort((a, b) => a.firm_id.localeCompare(b.firm_id));
  assert.deepEqual(rows, [
    { firm_id: 'alpha', kind: 'bid', amount: PLAN_FLOOR },
    { firm_id: 'meridian', kind: 'bid', amount: 0.7 },
  ]);
  assert.equal(bidList(j.id).bids.find((b) => b.agentId === 'sabine')?.cost, 0.7);
  // The window estimate sees the call's real tokens, so the gate still counts what it took of his plan.
  const json = (firmId: string) => JSON.parse((openDb().prepare('SELECT json FROM credits WHERE firm_id = ?').get(firmId) as { json: string }).json) as { weightedTokens: number };
  assert.equal(json('meridian').weightedTokens, 4200);
  assert.equal(json('alpha').weightedTokens, 1500);
  assert.equal(PLAN_FLOOR, 0.25);
});

// ---------------------------------------------------------------- a plan kept for the job (Dec 1)

/** The job back on the board with no award, and its next round open once the cool-off has passed. Returns the time it opened. */
function reopen(j: Job, t: number): number {
  assert.equal(award(job(j.id) as Job, t), null);
  const at = coolingOffUntil(j.id) ?? t;
  assert.equal(openBidding(job(j.id) as Job, at).status, 'bidding');
  return at;
}

test('an agent bids its kept plan again when the job reopens unchanged: no plan call, nothing charged, the award math fresh', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet');
  // Her normal runs cost 45, so the award cannot shade her 50 to the 40 that would clear zero.
  pastRuns('sabine', 'meridian', 'normal', [45]);
  const seen = script({ sabine: { plan: '1. Read the header.\n2. Fix it.', price: 50, confidence: 0.8, usage: { weightedTokens: 4200, credits: 0.7 } } });
  const j = bidding('normal');
  const first = await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.ok(first);
  assert.equal(first.ev, -15.44, '0.68 x 60 - 50 - 0.32 x 19.5: no award');
  assert.equal(first.reusedFrom, undefined);

  // Her record changes while the job cools off: two failed bids at 0.8.
  history('meridian', 'sabine', 0.8, false, 2);
  const t = reopen(j, NOW + 1);
  const again = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.ok(again);
  assert.equal(seen.length, 1, 'no second plan call');
  assert.equal(again.reusedFrom, first.id);
  assert.equal(again.plan, first.plan);
  assert.equal(again.price, first.price);
  assert.equal(again.confidence, first.confidence);
  assert.equal(again.cost, 0);
  // Calibrated by her record as it is now, not as it was.
  const cal = calibrated(0.8, agentCalibration('sabine').overclaim);
  assert.notEqual(cal, first.calibrated);
  assert.equal(again.calibrated, cal);
  assert.equal(again.ev, expectedValue(cal, 60, 50, 19.5));
  assert.deepEqual(creditRows(), [{ firm_id: 'meridian', kind: 'bid', amount: 0.7 }], 'only the first plan call is charged');
  const placed = entries().filter((e) => e.kind === 'bid.placed').at(-1)!.data as { calls: number; charged: unknown; bid: { id: string } };
  assert.equal(placed.bid.id, again.id);
  assert.equal(placed.calls, 0);
  assert.deepEqual(placed.charged, { kind: 'bid', credits: 0, by: 'budget' });
  // A third round still points at the bid that paid for the plan.
  const t3 = reopen(j, t + 1);
  const third = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t3);
  assert.equal(third?.reusedFrom, first.id);
  assert.equal(seen.length, 1);
});

test('a kept plan sits out while the budget holds its model, as a fresh plan would, and is bid again once it opens', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet');
  pastRuns('sabine', 'meridian', 'normal', [45]);
  const seen = script({ sabine: { price: 50, confidence: 0.8 } });
  const j = bidding('normal');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  const t = reopen(j, NOW + 1);
  // At the hard stop a plan call is refused.
  reading(95);
  treasury(t);
  // A kept plan calls nothing, but a re-bid that won could not start: it sits out for the same reason a fresh one would.
  assert.equal(await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t), null);
  assert.equal(seen.length, 1);
  const { bids, satOut } = bidList(j.id);
  assert.equal(bids.length, 0);
  assert.equal(satOut[0].agentId, 'sabine');
  assert.match(satOut[0].reason, /^hard: /);
  assert.equal(heldByBudget(satOut[0].reason), true);
  // The budget opens: the next round bids the kept plan, for nothing.
  reading();
  treasury(t + 1);
  const t2 = reopen(j, t + 1);
  const again = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t2);
  assert.equal(again?.cost, 0);
  assert.ok(again?.reusedFrom);
  assert.equal(seen.length, 1);
});

test('a Claude answer that reports no usage at all is charged the estimate, as before', async () => {
  reading();
  addAgent('mute', 'alpha', 'claude:sonnet');
  script({ mute: { price: 20, confidence: 0.7, usage: { weightedTokens: 0, credits: 0 } } });
  const j = bidding();
  await collectBids(j, NOW);
  assert.deepEqual(creditRows(), [{ firm_id: 'alpha', kind: 'bid', amount: PLAN_ESTIMATE }]);
  assert.equal(bidList(j.id).bids[0].cost, PLAN_ESTIMATE);
});

test('his edit of the job, or a change to the agent, buys a new plan', async () => {
  const { setTier } = await import('../engine/market/jobs.js');
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet');
  // Priced at the job's whole value, and her runs cost too much to shade it or take a counteroffer (the estimate shrinks across tiers, so both are dear), so no round awards it.
  pastRuns('sabine', 'meridian', 'normal', [100]);
  pastRuns('sabine', 'meridian', 'high', [130]);
  const seen = script({ sabine: { price: 500, confidence: 0.8, usage: { weightedTokens: 4200, credits: 0.7 } } });
  const j = bidding('normal');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  // His edit: the tier (and with it the value) changes, and the job opens straight away.
  setTier(j.id, 'high');
  assert.equal(openBidding(job(j.id) as Job, NOW + 2).status, 'bidding');
  const edited = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], NOW + 2);
  assert.equal(seen.length, 2);
  assert.equal(edited?.reusedFrom, undefined);
  assert.equal(edited?.price, 150);
  assert.equal(edited?.cost, 0.7);

  // The school gives her a new persona: the old plan was someone else's.
  addAgent('sabine', 'meridian', 'claude:sonnet', { persona: 'Sabine reads twice and cuts once.' });
  const t = reopen(j, NOW + 3);
  const changed = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.equal(seen.length, 3);
  assert.equal(changed?.reusedFrom, undefined);
});

test('a lesson the repo learns buys a new plan, and the plan call reads it; a repo with none keeps the plan key it had', async () => {
  const { addRepoLesson } = await import('../engine/repos.js');
  reading();
  const sabine = addAgent('sabine', 'meridian', 'claude:sonnet');
  pastRuns('sabine', 'meridian', 'normal', [45]);
  const seen = script({ sabine: { price: 500, confidence: 0.8, usage: { weightedTokens: 4200, credits: 0.7 } } });
  const j = bidding('normal');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.deepEqual(seen[0].lessons, []);
  // With no lessons the key is what it was before lessons existed, so plans kept on Dec 1 still match.
  const summary = 'acme/widgets (TypeScript): Widgets for everyone';
  assert.equal(planInput(j, sabine, summary, []), planInput(j, sabine, summary));
  assert.notEqual(planInput(j, sabine, summary, ['Run the build first.']), planInput(j, sabine, summary));

  addRepoLesson(FULL, 'Vercel runs any npm build script, and .vercelignore leaves tools/ out: do not add a build script that needs tools/.');
  const t = reopen(j, NOW + 1);
  const fresh = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.equal(seen.length, 2, 'a new plan call');
  assert.equal(fresh?.reusedFrom, undefined);
  assert.deepEqual(seen[1].lessons, ['Vercel runs any npm build script, and .vercelignore leaves tools/ out: do not add a build script that needs tools/.']);
  // The same lesson again changes nothing: the next round keeps that plan.
  assert.equal(addRepoLesson(FULL, 'Vercel runs any npm build script, and .vercelignore leaves tools/ out: do not add a build script that needs tools/.'), null);
  const t2 = reopen(j, t + 1);
  const kept = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t2);
  assert.equal(seen.length, 2);
  assert.ok(kept?.reusedFrom);
});

test('a plan is kept per agent: a colleague in the same firm makes his own, and a call that failed keeps nothing', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet');
  addAgent('hal', 'meridian', 'claude:sonnet', { bidsOn: [] });
  let fail = true;
  const seen = script({
    sabine: () => {
      if (fail) throw new Error('claude exited 1');
      return { price: 50, confidence: 0.8 };
    },
    hal: { price: 40, confidence: 0.7 },
  });
  const j = bidding('normal');
  assert.equal(await collectBid(j, eligibleAgents(j)[0], NOW), null);
  fail = false;
  const t = reopen(j, NOW + 1);
  const sabine = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.equal(sabine?.reusedFrom, undefined, 'a call that failed keeps no plan');
  assert.equal(seen.length, 2);

  addAgent('hal', 'meridian', 'claude:sonnet', { bidsOn: ['normal'] });
  const hal = await collectBid(job(j.id) as Job, eligibleAgents(j).find((a) => a.id === 'hal') as Agent, t);
  assert.equal(hal?.reusedFrom, undefined, "a colleague's plan is not his");
  assert.equal(hal?.price, 40);
  assert.equal(seen.length, 3);
});

test('the key a plan is kept under reads the job and the agent, not the firm examples', () => {
  const j = { repo: FULL, title: 'Fix the header', body: 'Change it.', scope: ['src/**'], acceptance: ['tests pass'], tier: 'normal' as Tier, value: 60 };
  const a = { model: 'claude:sonnet' as ModelRef, persona: 'Careful.', instructions: 'Do good work.', workflow: { shape: 'single' as const }, memory: { examples: 2 } };
  const key = planInput(j, a, 'acme/widgets (TypeScript)');
  assert.equal(planInput({ ...j }, { ...a }, 'acme/widgets (TypeScript)'), key);
  for (const other of [
    planInput({ ...j, body: 'Change it all.' }, a, 'acme/widgets (TypeScript)'),
    planInput({ ...j, scope: ['src/a.ts'] }, a, 'acme/widgets (TypeScript)'),
    planInput({ ...j, acceptance: [] }, a, 'acme/widgets (TypeScript)'),
    planInput({ ...j, value: 150 }, a, 'acme/widgets (TypeScript)'),
    planInput(j, { ...a, model: 'claude:opus' }, 'acme/widgets (TypeScript)'),
    planInput(j, { ...a, instructions: 'Go fast.' }, 'acme/widgets (TypeScript)'),
    planInput(j, { ...a, workflow: { shape: 'vote', n: 3 } }, 'acme/widgets (TypeScript)'),
    planInput(j, { ...a, memory: { examples: 4 } }, 'acme/widgets (TypeScript)'),
    planInput(j, a, 'acme/widgets (Rust)'),
  ]) {
    assert.notEqual(other, key);
  }
});

// ---------------------------------------------------------------- price shading at the award (Dec 1)

/** Finished runs by `agentId` on merged jobs of `tier`, each costing its firm the credits given, oldest first. */
function pastRuns(agentId: string, firmId: string, tier: Tier, costs: number[], from = NOW - 10 * HOUR, model?: ModelRef): void {
  costs.forEach((credits, k) => {
    const id = `past-${agentId}-${tier}-${k}-${from}`;
    const runId = `run-${id}`;
    const at = new Date(from + k * MIN).toISOString();
    const pastJob: Job = {
      id,
      repo: FULL,
      source: 'manual',
      issue: null,
      url: null,
      title: `An earlier job ${id}`,
      body: '',
      scope: ['**'],
      acceptance: [],
      tier,
      value: TIER_VALUE[tier],
      status: 'merged',
      attempts: 1,
      postedAt: at,
      bidsCloseAt: null,
      awardedBid: null,
      runId,
      floorId: null,
      closedAt: at,
      excludedFirms: [],
      haltedFrom: null,
    };
    openDb().prepare('INSERT INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(id, FULL, 'merged', JSON.stringify(pastJob));
    openDb().prepare('INSERT INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(runId, id, FULL, 'done', JSON.stringify({ id: runId, jobId: id, agentId, firmId, stage: 'done', startedAt: at, ...(model ? { model } : {}) }));
    openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(at, firmId, runId, 'run', credits, 0, '{}');
  });
}

/** Sabine of Dec 1: twenty resolved bids of her own that put her overclaim at 0.261, so 0.78 calibrates to 0.57642. */
function sabine(over: Partial<Agent> = {}): Agent {
  history('meridian', 'sabine', 0.87, false, 6);
  history('meridian', 'sabine', 1, true, 14);
  return addAgent('sabine', 'meridian', 'ollama:qwen', { name: 'Sabine Okoro', ...over });
}

const awardEntry = (jobId: string) => entries().filter((e) => e.kind === 'job.awarded' && (e.data as { jobId: string }).jobId === jobId).at(-1)!.data as { why: string; chosen: Bid | null; considered: Bid[] };

test('Sabine asks 13 on a low job at EV -0.38 once a failure is counted, and is shaded to 12, EV 0.62, still above her cost', async () => {
  sabine();
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  script({ sabine: { price: 13, confidence: 0.99 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  const placed = bidList(j.id).bids[0];
  // 0.99 at her overclaim of 0.261 is 0.73161; 0.73161 x 20 - 13 - 0.26839 x 7.5 (a failure's cost to the city) is -0.380725.
  assert.equal(placed.calibrated, 0.73161);
  assert.equal(placed.ev, -0.380725);
  assert.equal(placed.failureCost, 7.5);
  // The estimate the bid was made against: her three low runs, a median of 5.95 and a mean of 6.06, the mean her cost.
  assert.deepEqual(placed.costEstimate, { cost: 6.06, source: 'estimate', p50: 5.95, p80: placed.costEstimate?.p80, mean: 6.06 });
  assert.ok((placed.costEstimate?.p80 ?? 0) >= 6.06);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.ok(chosen);
  assert.equal(chosen.price, 12);
  assert.equal(chosen.askedPrice, 13);
  assert.equal(chosen.ev, 0.619275);
  assert.equal(chosen.shadeCost, 6.06);
  assert.equal(chosen.shadeCostSource, 'estimate');
  assert.equal(job(j.id)?.status, 'awarded');
  const d = awardEntry(j.id);
  assert.equal(d.chosen?.price, 12);
  assert.equal(d.chosen?.askedPrice, 13);
  assert.match(d.why, /Sabine Okoro asked 13 and was shaded to 12, still above the expected cost of 6\.06 \(the city's estimate from the agent's 3 runs on low jobs on acme\/widgets\)\./);
  assert.match(d.why, /a failed attempt would cost the city 7\.50 \(a review of 1\.50, the reviewer's pay of 1 and 5 for the attempt it uses\)/);
  assert.doesNotMatch(d.why, /—|--|\p{Extended_Pictographic}/u);
  // The firm is paid the shaded price: the stored bid the treasury reads carries it, and the advance is half of it.
  const { winningBid, advanceMicro } = await import('../engine/market/treasury.js');
  assert.equal(winningBid(job(j.id) as Job)?.price, 12);
  assert.equal(advanceMicro(12), 6_000_000);
  // Replay rebuilds the shaded bid as the store keeps it.
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('bid')), []);
});

test('a bid that would have to go below its firm’s expected cost is not shaded, and loses', async () => {
  sabine();
  pastRuns('sabine', 'meridian', 'low', [12.5, 13, 13.5]);
  script({ sabine: { price: 13, confidence: 0.99 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  assert.equal(job(j.id)?.status, 'open');
  const d = awardEntry(j.id);
  assert.equal(d.considered[0].price, 13);
  assert.equal(d.considered[0].askedPrice, undefined);
  assert.match(d.why, /Sabine Okoro could not be shaded: 12 would be below the expected cost of 13\.01 \(the city's estimate from the agent's 3 runs on low jobs on acme\/widgets\)\./);
});

test('a bid with a positive expected value at its asked price is not shaded', async () => {
  sabine();
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  script({ sabine: { price: 12, confidence: 0.99 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.price, 12);
  assert.equal(chosen?.ev, 0.619275);
  assert.equal(chosen?.askedPrice, undefined);
  assert.doesNotMatch(awardEntry(j.id).why, /shaded/);
});

test('a kept plan is shaded too, at the cost estimate as it is now', async () => {
  sabine();
  // Her low runs have cost 13 a time: the first round cannot shade her to 12, nor can the counteroffer buy her there.
  pastRuns('sabine', 'meridian', 'low', [13, 13, 13]);
  const seen = script({ sabine: { price: 13, confidence: 0.99 } });
  const j = bidding('low');
  const first = await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.ok(first);
  const t = reopen(j, NOW + 1);
  // Cheaper runs since: the estimate of her ten, in log1p credits, is now (3 ln 14 + 7 ln 3) / 10, a median of 3.76 and,
  // with the spread of her runs, a mean of 5.48: the cost she is floored at.
  pastRuns('sabine', 'meridian', 'low', [2, 2, 2, 2, 2, 2, 2], NOW - HOUR);
  const again = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.equal(again?.reusedFrom, first.id);
  assert.equal(again?.price, 13);
  assert.equal(seen.length, 1);
  const chosen = award(job(j.id) as Job, t + 1);
  assert.equal(chosen?.id, again?.id);
  assert.equal(chosen?.price, 12);
  assert.equal(chosen?.askedPrice, 13);
  assert.equal(chosen?.shadeCost, 5.48);
});

test('with no finished run anywhere in the city, a new hire is floored at the tier default', async () => {
  addAgent('nova', 'kiln', 'ollama:qwen', { name: 'Nova Reyes' });
  script({ nova: { price: 16, confidence: 0.99 } });
  const k = bidding('low');
  await collectBids(k, NOW);
  // The new agent overclaim: 0.99 x 0.85 = 0.8415; 16.83 - 16 - 0.1585 x 7.5 is below zero, and 15 leaves 0.64125.
  const nova = award(job(k.id) as Job, NOW + 2);
  assert.equal(nova?.price, 15);
  assert.equal(nova?.ev, 0.64125);
  assert.equal(nova?.shadeCost, 10);
  assert.equal(nova?.shadeCostSource, 'default');
  assert.match(awardEntry(k.id).why, /Nova Reyes asked 16 and was shaded to 15, still above the expected cost of 10 \(the default for a low job\)\./);
});

test('with a trusted appraiser the shading reads the school-weighed pass probability, and its cost estimate is the floor', async () => {
  reading();
  schoolOn(true);
  sabine();
  // Her own runs would floor her at 12; the trusted cost appraiser says 3.
  pastRuns('sabine', 'meridian', 'low', [12, 12, 12]);
  installNet(netOf('appraiser-pass', 1, [], Math.log(0.6 / 0.4)));
  installNet(netOf('appraiser-cost', 1, [], Math.log1p(3)));
  script({ sabine: { price: 11, confidence: 0.99 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  // Weighed: (0.73161 + 0.6) / 2 = 0.665805, so 13.3161 - 0.334195 x 7.5 = 10.81 breaks even and 10 leaves 0.81.
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.price, 10);
  assert.equal(chosen?.askedPrice, 11);
  assert.equal(chosen?.shadeCost, 3);
  assert.equal(chosen?.shadeCostSource, 'appraiser');
  assert.match(awardEntry(j.id).why, /Sabine Okoro asked 11 and was shaded to 10, still above the expected cost of 3 \(the appraiser's estimate\)\./);
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('bid')), []);
});

test('only a near-miss is shaded: not a bid more likely to fail than pass, and not a cut of more than a tenth', async () => {
  sabine();
  // Her low runs cost 12, so the city's counteroffer of 7 (Dec 2, at her chance after a failure's cost) is below her cost and Meridian declines it.
  pastRuns('sabine', 'meridian', 'low', [12, 12, 12]);
  // Wren: two failures of his own at 0.9 put his overclaim at 0.45, so 0.8 is 0.44, under even odds. On a model of his own, so his free runs are not in her estimate.
  history('sparrow', 'wren', 0.9, false, 2);
  addAgent('wren', 'sparrow', 'ollama:wren', { name: 'Wren Sparrow' });
  pastRuns('wren', 'sparrow', 'low', [0, 0, 0]);
  // Sabine asks 14: at 0.57642 and a failure costing 7.5, 7 would be a cut of 7, more than a tenth.
  script({ sabine: { price: 14, confidence: 0.78 }, wren: { price: 15, confidence: 0.8 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  const d = awardEntry(j.id);
  assert.ok(d.considered.every((b) => b.askedPrice === undefined));
  assert.match(d.why, /Sabine Okoro asked 14 and was not shaded: 7 would cut more than a tenth off the price\./);
  assert.match(d.why, /Wren Sparrow asked 15 and was not shaded: at a \d+% chance of passing, the work is more likely to fail than pass\./);
  assert.doesNotMatch(d.why, /—|--|\p{Extended_Pictographic}/u);
});

// ---------------------------------------------------------------- the counteroffer (Dec 2)

/**
 * The round of job-bed23020ef82 on Dec 2, the ninth in a row with no award:
 * twenty resolved bids each put every agent's overclaim where it stood, so
 * the four bids calibrate to the live numbers. Oskar Kiln's normal runs cost
 * Kiln 1.35, 1.5 and 3.03 credits (mean 1.96).
 */
function bed23020(oskarCosts = [1.35, 1.5, 3.03]): Job {
  // Each on a model of its own (Dec 3), so each firm's cost estimate is its own runs and no agent starts from another's record.
  // Overclaim 0.24: 0.85 calibrates to 0.646.
  history('kiln', 'oskar', 0.84, true, 12);
  history('kiln', 'oskar', 0.84, false, 8);
  addAgent('oskar', 'kiln', 'ollama:oskar', { name: 'Oskar Kiln' });
  // Overclaim 0.2: 0.475 calibrates to 0.38.
  history('sparrow', 'anselm', 0.8, true, 12);
  history('sparrow', 'anselm', 0.8, false, 8);
  addAgent('anselm', 'sparrow', 'ollama:anselm', { name: 'Anselm Rook' });
  // Overclaim 0.5: 0.86 calibrates to 0.43.
  history('kiln', 'bruno', 0.9, true, 8);
  history('kiln', 'bruno', 0.9, false, 12);
  addAgent('bruno', 'kiln', 'ollama:bruno', { name: 'Bruno Kiln' });
  // Overclaim 0.05: 0.4 calibrates to 0.38.
  history('meridian', 'sabine', 0.65, true, 12);
  history('meridian', 'sabine', 0.65, false, 8);
  addAgent('sabine', 'meridian', 'ollama:sabine', { name: 'Sabine Okoro' });
  pastRuns('oskar', 'kiln', 'normal', oskarCosts);
  pastRuns('anselm', 'sparrow', 'normal', [5, 6, 6.3]);
  pastRuns('bruno', 'kiln', 'normal', [0.2, 0.2, 0.2]);
  pastRuns('sabine', 'meridian', 'normal', [6, 6, 6]);
  script({
    oskar: { price: 45, confidence: 0.85 },
    anselm: { price: 35, confidence: 0.475 },
    bruno: { price: 40, confidence: 0.86 },
    sabine: { price: 40, confidence: 0.4 },
  });
  return bidding('normal');
}

type Offer = { bidId: string; agentId: string; firmId: string; askedPrice: number; offered: number; p: number; cost: number; costSource: string; accepted: boolean };
const offersOf = (jobId: string) => (awardEntry(jobId) as unknown as { counteroffers?: Offer[] }).counteroffers;

test('job-bed23020ef82: no bid is worth its price and none can be shaded, so the city offers Oskar Kiln 31, the break-even at his chance after a failure’s cost, and Kiln takes it', async () => {
  const j = bed23020();
  await collectBids(j, NOW);
  const placed = Object.fromEntries(bidList(j.id).bids.map((b) => [b.agentId, b]));
  assert.equal(placed.oskar.calibrated, 0.646);
  // A failure on this normal job costs the city 19.5: 0.646 x 60 - 45 - 0.354 x 19.5.
  assert.equal(placed.oskar.ev, -13.143);
  assert.equal(placed.anselm.calibrated, 0.38);
  assert.equal(placed.anselm.ev, -24.29);
  assert.equal(placed.bruno.calibrated, 0.43);
  assert.equal(placed.sabine.calibrated, 0.38);
  assert.ok(Object.values(placed).every((b) => b.ev < 0));

  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.ok(chosen);
  assert.equal(chosen.agentId, 'oskar');
  // 0.646 x 60 - 0.354 x 19.5 - 0.5 is 31.357, so the city offers 31.
  assert.equal(chosen.price, 31);
  assert.equal(chosen.askedPrice, 45);
  assert.equal(chosen.countered, true);
  // The city's EV at the agreed price, a failure counted, is above zero, and the firm is paid above its cost.
  assert.equal(chosen.ev, 0.857);
  assert.equal(chosen.shadeCost, 1.92);
  assert.equal(chosen.shadeCostSource, 'estimate');
  assert.equal(job(j.id)?.status, 'awarded');

  const d = awardEntry(j.id);
  assert.equal(d.chosen?.price, 31);
  assert.deepEqual(offersOf(j.id), [{ bidId: placed.oskar.id, agentId: 'oskar', firmId: 'kiln', askedPrice: 45, offered: 31, p: 0.646, cost: 1.92, costSource: 'estimate', accepted: true }]);
  // Shading still refused each one; the offer is a separate step, and the why says both.
  assert.match(d.why, /Oskar Kiln asked 45 and was not shaded: 31 would cut more than a tenth off the price\./);
  assert.match(d.why, /Bruno Kiln asked 40 and was not shaded: at a 43% chance of passing, the work is more likely to fail than pass\./);
  assert.match(d.why, /No bid had a positive expected value at its price, so the city offered Oskar Kiln 31 credits, the most at which a 65% chance of passing is still worth awarding once a failure's cost to the city of 19\.50 is counted\. Kiln took it: 31 covers its expected cost of 1\.92 \(the city's estimate from the agent's 3 runs on normal jobs on acme\/widgets\)\./);
  assert.doesNotMatch(d.why, /—|--|\p{Extended_Pictographic}/u);

  // The treasury pays the agreed price, its advance half of it, and replay rebuilds the stored bid.
  const { winningBid, advanceMicro } = await import('../engine/market/treasury.js');
  assert.equal(winningBid(job(j.id) as Job)?.price, 31);
  assert.equal(advanceMicro(31), 15_500_000);
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('bid')), []);
});

test('a firm whose expected cost is above the offer declines it, and a bidder under even odds is offered nothing', async () => {
  // Oskar's runs cost 40 a time (an estimate of 40.08, its mean): 31 is below that, so Kiln declines. The other three are under one half.
  const j = bed23020([40, 40, 40]);
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  assert.equal(job(j.id)?.status, 'open');
  const d = awardEntry(j.id);
  assert.equal(d.chosen, null);
  assert.deepEqual(
    offersOf(j.id)?.map((o) => [o.agentId, o.offered, o.cost, o.accepted]),
    [['oskar', 31, 40.08, false]],
  );
  assert.ok(d.considered.every((b) => b.askedPrice === undefined && b.countered === undefined));
  assert.match(d.why, /The city offered Oskar Kiln 31 credits; Kiln declined: below its expected cost of 40\.08 \(the city's estimate from the agent's 3 runs on normal jobs on acme\/widgets\)\./);
});

test('when the best bidder declines, the city offers the next at even odds or better, in order of its chance', async () => {
  // Oskar declines at cost 40; Sabine at 0.6 (overclaim 0.05 on 0.632) is offered 27 (36.02 - 0.4 x 19.5 - 0.5) and takes it.
  const j = bed23020([40, 40, 40]);
  script({
    oskar: { price: 45, confidence: 0.85 },
    anselm: { price: 35, confidence: 0.475 },
    bruno: { price: 40, confidence: 0.86 },
    sabine: { price: 45, confidence: 0.632 },
  });
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'sabine');
  assert.equal(chosen?.price, 27);
  assert.equal(chosen?.askedPrice, 45);
  assert.deepEqual(
    offersOf(j.id)?.map((o) => [o.agentId, o.offered, o.accepted]),
    [
      ['oskar', 31, false],
      ['sabine', 27, true],
    ],
  );
});

test('an agent whose own record on the tier is poor is offered nothing, the next at even odds is, and the ledger says why', async () => {
  // Sabine on Sonnet as she is, so the only local record is Wren's own.
  reading();
  sabine({ model: 'claude:sonnet' });
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  // Wren of Dec 2: a calibrated 0.9 on a low job, but 0 merged of 3 finished low runs. No other agent on his model or
  // of his kind has a record, so his own is judged alone: (0 + 1) / (3 + 2) = 0.2.
  history('sparrow', 'wren', 0.6, true, 12);
  history('sparrow', 'wren', 0.6, false, 8);
  addAgent('wren', 'sparrow', 'ollama:wren', { name: 'Wren Sparrow' });
  pastRuns('wren', 'sparrow', 'low', [0, 0, 0]);
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'wren'").run();
  // Her runs merged: her model has a record of its own, so she does not start from the local models' (Wren's).
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'merged') WHERE json_extract(json, '$.agentId') = 'sabine'").run();
  script({ sabine: { price: 20, confidence: 0.9 }, wren: { price: 20, confidence: 0.9 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  const chosen = award(job(j.id) as Job, NOW + 1);
  // Sabine, 0.9 trimmed to 0.66522, is offered 10 (13.3 - 0.33 x 7.5 - 0.5) and Meridian takes it over her cost of about 6.
  assert.equal(chosen?.agentId, 'sabine');
  assert.equal(chosen?.price, 10);
  assert.equal(chosen?.countered, true);
  const offers = offersOf(j.id);
  assert.deepEqual(offers?.[0], {
    bidId: bidList(j.id).bids.find((b) => b.agentId === 'wren')!.id,
    agentId: 'wren',
    firmId: 'sparrow',
    askedPrice: 20,
    offered: 16,
    p: 0.9,
    accepted: false,
    excluded: { reason: 'record', runs: 3, merges: 0, rate: 0.2 },
  });
  assert.deepEqual([offers?.[1].agentId, offers?.[1].offered, offers?.[1].accepted], ['sabine', 10, true]);
  assert.match(awardEntry(j.id).why, /The city made Wren Sparrow no offer: 0 of 3 low runs merged, a smoothed pass rate of 0\.2, under 0\.4\./);
});

test('Juno of Dec 2: a 1.7B at 0 of 1 no longer wins a low job at 1 credit; the failure cost alone puts Sabine ahead, and his model’s record bars him', async () => {
  reading();
  sabine({ model: 'claude:sonnet' });
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  // Wren, a local agent who does not bid on low jobs today, has failed three of them: the city's local record Juno starts from.
  addAgent('wren', 'sparrow', 'ollama:qwen2.5-coder:7b', { name: 'Wren Sparrow', bidsOn: ['high'] });
  pastRuns('wren', 'sparrow', 'low', [0, 0, 0], NOW - 12 * HOUR, 'ollama:qwen2.5-coder:7b');
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'wren'").run();
  addAgent('juno', 'sparrow', 'ollama:qwen3:1.7b', { name: 'Juno Pike' });
  pastRuns('juno', 'sparrow', 'low', [0.04], NOW - 10 * HOUR, 'ollama:qwen3:1.7b');
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'juno'").run();
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'merged') WHERE json_extract(json, '$.agentId') = 'sabine'").run();
  script({ sabine: { price: 6.5, confidence: 0.99 }, juno: { price: 1, confidence: 0.6 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  const of = (id: string) => bidList(j.id).bids.find((b) => b.agentId === id)!;
  // Without the failure cost Juno's 0.51 x 20 - 1 = 9.2 beat Sabine's 0.73161 x 20 - 6.5 = 8.13.
  assert.equal(of('juno').calibrated, 0.51);
  assert.ok(expectedValue(0.51, 20, 1) > expectedValue(0.73161, 20, 6.5));
  // With it (7.5 on a first attempt at a low job): Juno 9.2 - 0.49 x 7.5 = 5.525, Sabine 8.1322 - 0.26839 x 7.5 = 6.119.
  assert.equal(of('juno').ev, 5.525);
  assert.equal(of('sabine').ev, 6.119275);
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'sabine');
  assert.equal(chosen?.price, 6.5);
  // And the guard: no other agent on his model has a record, so his own 0 of 1 is added to the city's local models' 0 of 3
  // as a starting record worth 3 runs, (0 + 1) / (1 + 3 + 2).
  const d = awardEntry(j.id) as unknown as { satOut: Array<{ agentId: string; reason: string }> };
  assert.deepEqual(d.satOut, [{ agentId: 'juno', reason: "could not win: 0 of 1 low runs merged, with the city's local models' 0 of 3 as its starting record, a pass rate of 0.166666667, under 0.4" }]);
});

test('a new agent whose model has merged work on the tier starts from that record and may win at once', async () => {
  addAgent('old', 'alpha', 'ollama:good', { retired: true, retiredReason: 'moved on' });
  pastRuns('old', 'alpha', 'low', [1, 1, 1], NOW - 10 * HOUR, 'ollama:good');
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'merged') WHERE json_extract(json, '$.agentId') = 'old'").run();
  addAgent('fresh', 'beta', 'ollama:good', { name: 'Fresh Hand' });
  // And one whose model has only failed there sits out, though it has no run of its own.
  addAgent('bad1', 'gamma', 'ollama:bad', { retired: true, retiredReason: 'moved on' });
  pastRuns('bad1', 'gamma', 'low', [1, 1, 1], NOW - 10 * HOUR, 'ollama:bad');
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'bad1'").run();
  addAgent('bad2', 'delta', 'ollama:bad', { name: 'Bad Two' });
  const g = guardRecord('fresh', 'low');
  assert.deepEqual([g.own, g.prior, g.priorFrom, g.rate, g.ok], [{ runs: 0, merges: 0 }, { runs: 3, merges: 3 }, 'its model ollama:good', 0.8, true]);
  assert.equal(guardRecord('bad2', 'low').ok, false);
  // A model the city has never seen work starts from its kind's record: the local models' 3 of 6, (0 + 1.5 + 1) / 5.
  addAgent('unseen', 'epsilon', 'ollama:unseen', { name: 'Unseen' });
  const u = guardRecord('unseen', 'low');
  assert.deepEqual([u.prior, u.priorFrom, u.rate, u.ok], [{ runs: 6, merges: 3 }, "the city's local models", 0.5, true]);
  script({ fresh: { price: 2, confidence: 0.9 }, bad2: { price: 1, confidence: 0.95 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1)?.agentId, 'fresh');
});

// ---------------------------------------------------------------- the price the plan call is told (Dec 2)

test('the plan call is told its firm’s expected cost on the tier and how the city awards, and the prompt says both in plain words', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet', { name: 'Sabine Okoro' });
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  const seen = script({ sabine: { price: 8, confidence: 0.7 } });
  const j = bidding('low');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(seen.length, 1);
  // The same expectedCost the counteroffer and shading read: the estimate from her 3 low runs, and what a failure costs the city.
  assert.deepEqual(seen[0].cost, {
    credits: 6.06,
    words: "the city's estimate from the agent's 3 runs on low jobs on acme/widgets",
    failure: { credits: 7.5, words: "a review of 1.50, the reviewer's pay of 1 and 5 for the attempt it uses" },
  });
  const prompt = planPrompt(seen[0]);
  assert.match(prompt, /The city awards the bid with the highest expected value, p x value - price - \(1 - p\) x F, where F is what a failed attempt costs the city, about 7\.50 credits here \(a review of 1\.50, the reviewer's pay of 1 and 5 for the attempt it uses\); a price near your real cost of about 6\.06 credits wins more often, and a price below it does not make up for a low chance of passing\./);
  assert.match(prompt, /Your firm's real cost for this work is about 6\.06 credits \(the city's estimate from the agent's 3 runs on low jobs on acme\/widgets\)\./);
  assert.match(prompt, /Keep your price at or below the job's value of 20 credits\./);
  assert.match(prompt, /A price in your instructions' example is only an example\./);
  assert.doesNotMatch(prompt, /—|--|\p{Extended_Pictographic}/u);
});

test('in a city with no finished run, an agent is told the tier default as its cost', async () => {
  reading();
  addAgent('anselm', 'sparrow', 'claude:sonnet');
  const seen = script({ anselm: { price: 25, confidence: 0.7 } });
  const j = bidding('normal');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.deepEqual(seen[0].cost, { credits: 30, words: 'the default for a normal job', failure: { credits: 19.5, words: "a review of 1.50, the reviewer's pay of 3 and 15 for the attempt it uses" } });
  assert.match(planPrompt(seen[0]), /a price near your real cost of about 30 credits wins more often/);
});

// ---------------------------------------------------------------- a new Claude hire's cost (Dec 2)

test('a new Claude hire with no runs of its own is told what its model’s runs on the repo and tier cost, not the tier default', async () => {
  reading();
  // Sabine's low runs on claude:sonnet cost 6, 7 and 8; a local agent's cost nothing and are not counted.
  addAgent('sabine', 'meridian', 'claude:sonnet', { bidsOn: ['high'] });
  pastRuns('sabine', 'meridian', 'low', [6, 7, 8], NOW - 10 * HOUR, 'claude:sonnet');
  pastRuns('sabine', 'meridian', 'normal', [40], NOW - 10 * HOUR, 'claude:sonnet');
  addAgent('wren', 'sparrow', 'ollama:qwen', { bidsOn: ['high'] });
  pastRuns('wren', 'sparrow', 'low', [0, 0, 0, 0], NOW - 9 * HOUR, 'ollama:qwen');
  addAgent('opus', 'meridian', 'claude:opus', { bidsOn: ['high'] });
  pastRuns('opus', 'meridian', 'low', [30], NOW - 9 * HOUR, 'claude:opus');
  addAgent('tamsin', 'kiln', 'claude:sonnet', { name: 'Tamsin Hale' });
  const seen = script({ tamsin: { price: 8, confidence: 0.7 } });
  const j = bidding('low');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  // Sonnet's 3 low runs here (a median of 7.01), pulled a little toward Sonnet's other runs and the city's; the mean
  // adds the city's wide spread of run costs.
  assert.equal(seen[0].cost?.credits, 10.06);
  assert.equal(seen[0].cost?.words, 'the city\'s estimate from 3 runs on claude:sonnet on low jobs on acme/widgets');
  assert.match(planPrompt(seen[0]), /a price near your real cost of about 10\.06 credits wins more often/);
});

test('an agent’s own runs on the repo and tier pull its estimate away from its model’s', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet', { bidsOn: ['high'] });
  pastRuns('sabine', 'meridian', 'low', [6, 7, 8], NOW - 10 * HOUR, 'claude:sonnet');
  addAgent('tamsin', 'kiln', 'claude:sonnet', { name: 'Tamsin Hale' });
  pastRuns('tamsin', 'kiln', 'low', [3], NOW - 9 * HOUR, 'claude:sonnet');
  const seen = script({ tamsin: { price: 8, confidence: 0.7 } });
  const j = bidding('low');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  // Her one run at 3, shrunk toward Sonnet's 6, 7 and 8 there (6.96 on their own).
  assert.equal(seen[0].cost?.credits, 3.22);
  assert.equal(seen[0].cost?.words, "the city's estimate from the agent's 1 run on low jobs on acme/widgets");
});

test('a new local agent is estimated from its model’s cheap runs (Dec 3): the failure cost and its model’s record now guard the award, not a high cost', async () => {
  addAgent('oskar', 'kiln', 'ollama:qwen', { bidsOn: ['high'] });
  pastRuns('oskar', 'kiln', 'low', [0.2, 0.2, 0.2], NOW - 10 * HOUR, 'ollama:qwen');
  addAgent('nova', 'kiln', 'ollama:qwen', { name: 'Nova Reyes' });
  const seen = script({ nova: { price: 8, confidence: 0.7 } });
  const j = bidding('low');
  await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.equal(seen[0].cost?.credits, 0.2);
  assert.equal(seen[0].cost?.words, "the city's estimate from 3 runs on ollama:qwen on low jobs on acme/widgets");
});

test('a new Claude hire with no record takes a counteroffer its model’s runs cover, where the tier default would have declined it', async () => {
  reading();
  addAgent('sabine', 'meridian', 'claude:sonnet', { bidsOn: ['high'] });
  pastRuns('sabine', 'meridian', 'low', [6, 7, 8], NOW - 10 * HOUR, 'claude:sonnet');
  addAgent('tamsin', 'kiln', 'claude:sonnet', { name: 'Tamsin Hale' });
  // A new agent's overclaim is 0.15 (Sabine has no resolved bid on Sonnet to start her from): 0.8 calibrates to 0.68, and 14 is worth nothing to the city at that chance.
  script({ tamsin: { price: 14, confidence: 0.8 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  assert.equal(tierRecord('tamsin', 'low').runs, 0, 'no record of her own, and her model has no finished outcome there, so the guard leaves her alone');
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'tamsin');
  assert.equal(chosen?.calibrated, 0.68);
  // 13.6 - 0.32 x 7.5 - 0.5 = 10.7, so 10; EV 1.2.
  assert.equal(chosen?.price, 10);
  assert.equal(chosen?.ev, 1.2);
  assert.equal(chosen?.countered, true);
  assert.equal(chosen?.shadeCost, 7.05);
  assert.equal(chosen?.shadeCostSource, 'estimate');
  assert.match(awardEntry(j.id).why, /Kiln took it: 10 covers its expected cost of 7\.05 \(the city's estimate from 3 runs on claude:sonnet on low jobs on acme\/widgets\)\./);
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('bid')), []);
});

test('no persona’s example price is a fixed 20, and none is above a low job’s value', () => {
  const dir = join(import.meta.dirname, '..', 'engine', 'market', 'personas');
  const prices: number[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const m = /"price":\s*(\d+(?:\.\d+)?)/.exec(readFileSync(join(dir, f), 'utf8'));
    assert.ok(m, `${f} has an example price`);
    const p = Number(m[1]);
    assert.notEqual(p, 20, `${f} still shows a price of 20`);
    assert.ok(p >= 1 && p <= TIER_VALUE.low, `${f}: ${p}`);
    prices.push(p);
  }
  assert.ok(new Set(prices).size > 1, 'the examples are not one fixed price');
});

// ---------------------------------------------------------------- a kept plan priced again (Dec 2)

/**
 * Anselm Rook on a normal job: 0.475 calibrates to 0.38 (overclaim 0.2), he
 * asks 35 (EV -12.2) and is under even odds, so the counteroffer passes him
 * by. His normal runs cost 5, 6 and 6.3 (mean 5.77); the first `merged` of them merged.
 */
function anselmNormal(merged: number): { a: Agent; seen: PlanInput[]; j: Job } {
  history('sparrow', 'anselm', 0.8, true, 12);
  history('sparrow', 'anselm', 0.8, false, 8);
  const a = addAgent('anselm', 'sparrow', 'ollama:qwen', { name: 'Anselm Rook' });
  pastRuns('anselm', 'sparrow', 'normal', [5, 6, 6.3]);
  const ids = (openDb().prepare("SELECT id FROM runs WHERE json_extract(json, '$.agentId') = 'anselm' ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
  ids.forEach((id, k) => openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', ?) WHERE id = ?").run(k < merged ? 'merged' : 'failed', id));
  const seen = script({ anselm: { price: 35, confidence: 0.475 } });
  return { a, seen, j: bidding('normal') };
}

test('a kept plan that went unawarded twice is priced again at its firm’s cost, with no plan call, and then wins', async () => {
  const { a, seen, j } = anselmNormal(2);
  const first = await collectBid(j, a, NOW);
  assert.equal(first?.price, 35);
  assert.equal(first?.ev, -24.29);
  const t2 = reopen(j, NOW + 1);
  const second = await collectBid(job(j.id) as Job, a, t2);
  assert.equal(second?.reusedFrom, first?.id);
  assert.equal(second?.price, 35, 'one unawarded round: the kept price stands');
  assert.equal(second?.repriced, undefined);
  const t3 = reopen(j, t2 + 1);
  const third = await collectBid(job(j.id) as Job, a, t3);
  assert.equal(seen.length, 1, 'no plan call: the city prices the kept plan by its cost rule');
  assert.equal(third?.reusedFrom, first?.id);
  assert.equal(third?.plan, first?.plan);
  assert.equal(third?.cost, 0);
  // The estimate from 5, 6 and 6.3 is a median of 5.74 and a mean of 5.8; the price is the whole credit that covers the mean.
  assert.equal(third?.price, 6);
  assert.deepEqual(third?.repriced, { from: 35, cost: 5.8, costSource: 'estimate' });
  assert.equal(third?.ev, expectedValue(0.38, 60, 6, 19.5));
  const chosen = award(job(j.id) as Job, t3 + 1);
  assert.equal(chosen?.id, third?.id);
  assert.equal(chosen?.price, 6);
  assert.equal(job(j.id)?.status, 'awarded');
  const placed = entries().filter((e) => e.kind === 'bid.placed').at(-1)!.data as { bid: Bid };
  assert.equal(placed.bid.price, 6);
  assert.match(awardEntry(j.id).why, /Anselm Rook \(sparrow\) at 6 credits \(priced again from 35 at its cost of 5\.80\)/);
});

test('a kept plan is priced again only for an agent with merged work on the tier: Wren and Juno of Dec 2 keep their prices', async () => {
  // Wren: 0 of 3 low runs merged.
  history('sparrow', 'wren', 0.6, true, 12);
  history('sparrow', 'wren', 0.6, false, 8);
  const wren = addAgent('wren-sparrow', 'sparrow', 'ollama:qwen', { name: 'Wren Sparrow', bidsOn: ['low'] });
  pastRuns('wren-sparrow', 'sparrow', 'low', [0, 0, 0]);
  // Juno: one low run, failed. Fewer than 3, but nothing merged on the tier either.
  const juno = addAgent('juno-pike', 'sparrow', 'ollama:qwen', { name: 'Juno Pike', bidsOn: ['low'] });
  pastRuns('juno-pike', 'sparrow', 'low', [0.01]);
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed')").run();
  script({ 'wren-sparrow': { price: 15, confidence: 0.55 }, 'juno-pike': { price: 20, confidence: 0.5 } });
  const j = bidding('low');
  let t = NOW;
  for (let round = 0; round < 4; round++) {
    if (round > 0) t = reopen(j, t + 1);
    const w = await collectBid(job(j.id) as Job, wren, t);
    const u = await collectBid(job(j.id) as Job, juno, t);
    assert.equal(w?.price, 15, `round ${round + 1}`);
    assert.equal(u?.price, 20, `round ${round + 1}`);
    assert.equal(w?.repriced, undefined);
    assert.equal(u?.repriced, undefined);
  }
});

// ---------------------------------------------------------------- who may win the award (Dec 2)

/** Wren of Dec 2: no overclaim on her own record, and 0 merged of 3 finished low runs, alone on her model: (0 + 1) / (3 + 2) = 0.2. */
function poorWren(): Agent {
  history('sparrow', 'wren-sparrow', 0.6, true, 12);
  history('sparrow', 'wren-sparrow', 0.6, false, 8);
  const w = addAgent('wren-sparrow', 'sparrow', 'ollama:wren', { name: 'Wren Sparrow', bidsOn: ['low'] });
  pastRuns('wren-sparrow', 'sparrow', 'low', [0, 0, 0]);
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'wren-sparrow'").run();
  return w;
}

const awardSatOut = (jobId: string) => (awardEntry(jobId) as unknown as { satOut: Array<{ agentId: string; reason: string }> }).satOut;

test('an agent whose record on the tier is poor cannot win even at a positive expected value; the next bid does, and satOut says why', async () => {
  poorWren();
  // Sabine on Sonnet as she is: her merges are not the local record Wren would start from.
  reading();
  sabine({ model: 'claude:sonnet' });
  pastRuns('sabine', 'meridian', 'low', [5, 6, 7]);
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'merged') WHERE json_extract(json, '$.agentId') = 'sabine'").run();
  script({ 'wren-sparrow': { price: 1, confidence: 0.9 }, sabine: { price: 8, confidence: 0.78 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  const placed = Object.fromEntries(bidList(j.id).bids.map((b) => [b.agentId, b]));
  assert.equal(placed['wren-sparrow'].ev, 16.25, 'the best EV in the round: 18 - 1 - 0.1 x 7.5');
  const chosen = award(job(j.id) as Job, NOW + 1);
  assert.equal(chosen?.agentId, 'sabine');
  assert.deepEqual(awardSatOut(j.id), [{ agentId: 'wren-sparrow', reason: "could not win: 0 of 3 low runs merged, a smoothed pass rate of 0.2, under 0.4" }]);
  assert.match(awardEntry(j.id).why, /Could not win: Wren Sparrow \(0 of 3 low runs merged, a smoothed pass rate of 0\.2, under 0\.4\)\./);
});

test('alone, an agent with a poor record leaves the job unawarded, and the round still counts as empty', async () => {
  poorWren();
  script({ 'wren-sparrow': { price: 1, confidence: 0.9 } });
  const j = bidding('low');
  await collectBids(j, NOW);
  assert.equal(award(job(j.id) as Job, NOW + 1), null);
  assert.equal(job(j.id)?.status, 'open');
  assert.equal(awardSatOut(j.id)[0].reason, "could not win: 0 of 3 low runs merged, a smoothed pass rate of 0.2, under 0.4");
  assert.equal(coolOff(j.id).budgetHeld, undefined, 'a barred bidder is not a budget hold');
});

test('on a job with one attempt left a bid needs a calibrated chance of at least one half to win', async () => {
  // Juno: no record of her own, so 0.5 calibrates to 0.425, at a price that leaves EV 7.5.
  const juno = addAgent('juno-pike', 'sparrow', 'ollama:qwen', { name: 'Juno Pike', bidsOn: ['low'] });
  script({ 'juno-pike': { price: 1, confidence: 0.5 } });
  const last = bidding('low', { attempts: 1 });
  await collectBid(last, juno, NOW);
  assert.equal(bidList(last.id).bids[0].calibrated, 0.425);
  assert.equal(award(job(last.id) as Job, NOW + 1), null);
  assert.deepEqual(awardSatOut(last.id), [{ agentId: 'juno-pike', reason: 'could not win: the job has one attempt left and a calibrated chance of 0.425 is under 0.5' }]);
  // With both attempts left the same bid wins.
  const fresh = bidding('low');
  await collectBid(fresh, juno, NOW);
  assert.equal(award(job(fresh.id) as Job, NOW + 1)?.agentId, 'juno-pike');
});

test("tierRecord does not count the engine's failures: crashed, killed, or a run whose job the engine settled", () => {
  addAgent('sabine', 'meridian', 'claude:sonnet');
  pastRuns('sabine', 'meridian', 'low', [1, 1, 1, 1, 1]);
  const ids = (openDb().prepare("SELECT id FROM runs WHERE json_extract(json, '$.agentId') = 'sabine' ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
  const set = (id: string, patch: string) => openDb().prepare(`UPDATE runs SET json = json_set(json, ${patch}) WHERE id = ?`).run(id);
  set(ids[0], "'$.outcome', 'merged'");
  set(ids[1], "'$.outcome', 'failed'");
  set(ids[2], "'$.outcome', 'crashed'");
  set(ids[3], "'$.outcome', 'killed'");
  set(ids[4], "'$.outcome', 'capped', '$.engineFault', json('true')");
  assert.deepEqual(tierRecord('sabine', 'low'), { runs: 2, merges: 1 });
});

test('an agent with merges on the tier but a smoothed rate there under 0.4 keeps its kept price too', async () => {
  // Anselm at 1 merged of 5 normal runs: (1 + 1) / (5 + 2) = 0.29.
  const { a, j } = anselmNormal(1);
  pastRuns('anselm', 'sparrow', 'normal', [6, 6], NOW - 20 * HOUR);
  openDb().prepare("UPDATE runs SET json = json_set(json, '$.outcome', 'failed') WHERE json_extract(json, '$.agentId') = 'anselm' AND json_extract(json, '$.outcome') IS NULL").run();
  let t = NOW;
  let last: Bid | null = null;
  for (let round = 0; round < 3; round++) {
    if (round > 0) t = reopen(j, t + 1);
    last = await collectBid(job(j.id) as Job, a, t);
  }
  assert.equal(last?.price, 35);
  assert.equal(last?.repriced, undefined);
});

// ---------------------------------------------------------------- the failure cost (Dec 3, spec 3.1)

test('the failure cost reads the review spend from the ledger, charges the same quarter of the value on the last attempt, and the award records it for replay', async () => {
  // Two reviewed runs: one review of 1 and a judge of 0.5, one review of 2.5; a mean of 2 a run.
  const credit = (runId: string, kind: string, amount: number) =>
    openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(new Date(NOW - HOUR).toISOString(), null, runId, kind, amount, 0, '{}');
  credit('run-r1', 'review', 1);
  credit('run-r1', 'judge', 0.5);
  credit('run-r2', 'review', 2.5);
  addAgent('wren', 'sparrow', 'ollama:qwen', { name: 'Wren Sparrow' });
  script({ wren: { price: 5, confidence: 0.99 } });
  // On its last attempt a low job's failure costs 2 + 1 + 5 = 8: winBar's even-chance rule is the last attempt's only extra guard.
  const j = bidding('low', { attempts: 1 });
  await collectBids(j, NOW);
  const b = bidList(j.id).bids[0];
  assert.equal(b.failureCost, 8);
  // 0.8415 x 20 - 5 - 0.1585 x 8.
  assert.equal(b.ev, 10.562);
  assert.equal(award(job(j.id) as Job, NOW + 1)?.agentId, 'wren');
  const d = awardEntry(j.id) as unknown as { failureCost: unknown; value: number; attempts: number; why: string };
  assert.deepEqual(d.failureCost, { credits: 8, review: 2, reviewerPay: 1, attempt: 5, lastAttempt: true });
  assert.equal(d.value, 20);
  assert.equal(d.attempts, 1);
  assert.match(d.why, /a failed attempt would cost the city 8 \(a review of 2, the reviewer's pay of 1 and 5 for the last attempt it uses\)/);
});

test('every bid records the cost estimate it was made against, kept plans too', async () => {
  addAgent('wren', 'sparrow', 'ollama:qwen', { name: 'Wren Sparrow' });
  pastRuns('wren', 'sparrow', 'low', [0.5, 0.5, 0.5]);
  script({ wren: { price: 50, confidence: 0.2 } });
  const j = bidding('low');
  const first = await collectBid(j, eligibleAgents(j)[0], NOW);
  assert.deepEqual(first?.costEstimate, { cost: 0.5, source: 'estimate', p50: 0.5, p80: 0.5, mean: 0.5 });
  const t = reopen(j, NOW + 1);
  const again = await collectBid(job(j.id) as Job, eligibleAgents(j)[0], t);
  assert.equal(again?.reusedFrom, first?.id);
  assert.deepEqual(again?.costEstimate, { cost: 0.5, source: 'estimate', p50: 0.5, p80: 0.5, mean: 0.5 });
  const placed = entries().filter((e) => e.kind === 'bid.placed').at(-1)!.data as { bid: Bid };
  assert.deepEqual(placed.bid.costEstimate, again?.costEstimate);
});
