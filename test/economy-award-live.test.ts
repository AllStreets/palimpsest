/**
 * The award rules, live (Dec 5): the markup rule covering failures, and the
 * second price at cost, priced by the shared functions the economy replay
 * runs. Each test awards real rounds through bids.ts (fake providers, no
 * model) and then replays the same ledger with economy-replay.ts: the
 * replay's winner and price must be the live award's, round by round.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { query } from '../engine/ledger.js';
import { award, bidList, collectBids, openBidding } from '../engine/market/bids.js';
import { noteSseClients, resetBudget } from '../engine/market/budget.js';
import { activeRules, markupState, startEconomy } from '../engine/market/economy.js';
import { pickAll, readHistory } from '../engine/market/economy-replay.js';
import { fakeDefaults, fakeProvider, type FakeScript } from '../engine/market/fake-provider.js';
import { job, postManualJob, settleJobEffects } from '../engine/market/jobs.js';
import { resetProviders, setProvider } from '../engine/market/providers.js';
import { patchSettings } from '../engine/settings.js';
import { coveringMarkup, startMarkup, type LiveAwardRule } from '../shared/economy.js';
import { DEFAULT_RUN_COST, repoMarketDefaults } from '../shared/market-rules.js';
import type { Agent, Bid, Firm, Job, ModelRef, Repo } from '../shared/types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 14:00 local time, so the night cap stays out of the way. */
const NOW = new Date(2026, 11, 6, 14, 0, 0).getTime();
const FULL = 'acme/widgets';

let tempDir: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-economy-award-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  mkdirSync(join(tempDir, 'home'), { recursive: true });
  resetBudget();
  resetProviders();
  noteSseClients(1, NOW - MIN);
  const repo: Repo = {
    fullName: FULL,
    private: false,
    defaultBranch: 'main',
    language: 'TypeScript',
    description: 'Widgets',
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
  for (const [id, firmId, model] of [
    ['ann', 'alpha', 'ollama:ann-model'],
    ['ben', 'beta', 'ollama:ben-model'],
    ['cal', 'gamma', 'ollama:cal-model'],
  ] as const) {
    addAgent(id, firmId, model);
  }
});

afterEach(async () => {
  await settleJobEffects();
  resetBudget();
  resetProviders();
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  rmSync(tempDir, { recursive: true, force: true });
});

let slot = 10;
function addAgent(id: string, firmId: string, model: ModelRef): void {
  const f: Firm = { id: firmId, name: firmId, root: 'roman', motto: '', slot: slot++, balance: 300, status: 'active', negativeSince: null, bankruptAt: null, createdAt: '2026-11-01T00:00:00.000Z' };
  openDb().prepare('INSERT OR REPLACE INTO firms (id, json) VALUES (?, ?)').run(f.id, JSON.stringify(f));
  const a = {
    id,
    firmId,
    name: `Agent ${id}`,
    model,
    persona: '',
    temperament: 'careful',
    instructions: '',
    tools: [],
    workflow: { shape: 'single' },
    memory: { examples: 0 },
    lineage: { origin: 'seeded', parents: [], generation: 0, at: '2026-11-01T00:00:00.000Z' },
    silhouette: 'plain',
    maxTurns: 30,
    capability: 'scifi',
    bidsOn: ['low', 'normal', 'high'],
    retired: false,
    retiredReason: null,
    towerIndex: 0,
  } as unknown as Agent;
  openDb().prepare('INSERT OR REPLACE INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(a.id, a.firmId, JSON.stringify(a));
}

function script(answers: Record<string, { price: number; confidence: number }>): void {
  const s: FakeScript = {
    plan: async (i) => {
      const a = answers[i.agent.id];
      if (!a) return fakeDefaults.plan(i);
      return { plan: `A plan by ${i.agent.id}.`, price: a.price, confidence: a.confidence, usage: { weightedTokens: 600, seconds: 1, usd: 0, credits: 0.1 } };
    },
  };
  for (const kind of ['claude', 'ollama', 'anthropic'] as const) setProvider(kind, fakeProvider(s));
}

/** One live round: a normal job at `value`, every agent bidding as scripted, awarded once all have answered. */
async function round(k: number, value: number, answers: Record<string, { price: number; confidence: number }>): Promise<{ job: Job; chosen: Bid | null }> {
  script(answers);
  const t = NOW + k * HOUR;
  const posted = postManualJob({ repo: FULL, title: `Job ${k}`, body: `Change \`src/f${k}.ts\`.`, tier: 'normal' });
  openDb().prepare('UPDATE jobs SET json = ? WHERE id = ?').run(JSON.stringify({ ...posted, value }), posted.id);
  const j = openBidding(job(posted.id) as Job, t);
  await collectBids(j, t);
  const chosen = award(job(j.id) as Job, t + 1);
  return { job: j, chosen };
}

const ASKS = [
  { value: 120, answers: { ann: { price: 40, confidence: 0.9 }, ben: { price: 33, confidence: 0.8 }, cal: { price: 35, confidence: 0.6 } } },
  { value: 100, answers: { ann: { price: 60, confidence: 0.9 }, ben: { price: 20, confidence: 0.8 }, cal: { price: 90, confidence: 0.7 } } },
  { value: 80, answers: { ann: { price: 30, confidence: 0.5 }, ben: { price: 30, confidence: 0.8 }, cal: { price: 30, confidence: 0.75 } } },
  { value: 60, answers: { ann: { price: 50, confidence: 0.9 }, ben: { price: 45, confidence: 0.8 }, cal: { price: 40, confidence: 0.6 } } },
  { value: 140, answers: { ann: { price: 35, confidence: 0.55 }, ben: { price: 35, confidence: 0.8 }, cal: { price: 35, confidence: 0.8 } } },
  { value: 120, answers: { ann: { price: 80, confidence: 0.95 }, ben: { price: 31, confidence: 0.8 }, cal: { price: 31, confidence: 0.6 } } },
];

function useRules(award: LiveAwardRule, at: number): void {
  patchSettings({ economy: { award, pay: 'cause-floor' } });
  startEconomy(at);
}

test('markup covering failures, live: each bid priced at cost x (1 + max(m, 1/p - 1)), m carried round to round; the replay of the same ledger picks the same winner at the same price', async () => {
  useRules('markup-covered', NOW - MIN);
  assert.equal(activeRules().award, 'markup-covered');
  const live: Array<{ jobId: string; agentId: string | null; price: number | null }> = [];
  for (const [k, r] of ASKS.entries()) {
    const { job: j, chosen } = await round(k, r.value, r.answers);
    live.push({ jobId: j.id, agentId: chosen?.agentId ?? null, price: chosen?.price ?? null });
  }
  assert.ok(live.filter((x) => x.agentId).length >= 4, `most rounds award: ${JSON.stringify(live)}`);
  assert.ok(new Set(live.map((x) => x.agentId).filter(Boolean)).size >= 2, `more than one winner: ${JSON.stringify(live)}`);

  // The first round's prices: each agent starts from its ask over the tier's cost, never below the covering markup.
  const first = query({ kind: 'job.awarded', jobId: live[0].jobId })[0].data as { considered: Bid[]; economy: { award: string; pay: string; markups: Record<string, number> } };
  const cost = DEFAULT_RUN_COST.normal;
  for (const b of first.considered) {
    assert.equal(b.priced?.rule, 'markup-covered');
    assert.equal(b.priced?.cost, cost);
    const asked = ASKS[0].answers[b.agentId as 'ann'].price;
    assert.equal(b.priced?.asked, asked);
    assert.equal(b.priced?.m, startMarkup(asked, cost));
    const p = b.calibrated;
    const want = Math.max(1, Math.round(cost * (1 + Math.max(startMarkup(asked, cost), coveringMarkup(p))) * 100) / 100);
    assert.equal(b.askedPrice ?? b.price, want, `${b.agentId} priced by the rule`);
  }
  assert.equal(first.economy.award, 'markup-covered');
  assert.equal(first.economy.pay, 'cause-floor');
  assert.deepEqual(Object.keys(first.economy.markups).sort(), ['ann', 'ben', 'cal']);
  // The state the next round starts from is the last round's.
  const last = query({ kind: 'job.awarded', last: true })[0].data as { economy: { markups: Record<string, number> } };
  assert.deepEqual(Object.fromEntries(markupState()), last.economy.markups);
  // A winner is stored at the price it is paid, with what its agent asked kept.
  const won = bidList(live[0].jobId).bids.find((b) => b.agentId === live[0].agentId)!;
  assert.equal(won.price, live[0].price);
  assert.equal(won.priced?.asked, ASKS[0].answers[won.agentId as 'ann'].price);

  // Equivalence: the replay, reading these rounds back at the agents' asks, under the same rule.
  const h = readHistory('2026-01-01T00:00:00.000Z');
  assert.equal(h.rounds.length, ASKS.length);
  assert.ok(h.rounds.every((r) => r.rules.award === 'markup-covered'));
  const picks = pickAll(h, 'markup-covered');
  const replayed = h.rounds.map((r) => ({ jobId: r.jobId, agentId: picks.get(r.id)?.agentId ?? null, price: picks.get(r.id)?.price ?? null }));
  assert.deepEqual(replayed, live);
  // And the replay reads the asks back: under today's award it prices the rounds at what the agents asked.
  const today = pickAll(h, 'today');
  assert.notDeepEqual(h.rounds.map((r) => today.get(r.id)?.price ?? null), live.map((x) => x.price));
});

test('the second price at cost, live: every bid asks its cost, the winner is paid to match the runner-up; the replay agrees', async () => {
  useRules('second-price-at-cost', NOW - MIN);
  const live: Array<{ agentId: string | null; price: number | null }> = [];
  for (const [k, r] of ASKS.slice(0, 4).entries()) {
    const { chosen } = await round(k, r.value, r.answers);
    live.push({ agentId: chosen?.agentId ?? null, price: chosen?.price ?? null });
    if (chosen) {
      assert.equal(chosen.priced?.rule, 'second-price-at-cost');
      assert.ok(chosen.price >= DEFAULT_RUN_COST.normal, 'never below its cost');
    }
  }
  assert.ok(live.some((x) => x.agentId));
  const h = readHistory('2026-01-01T00:00:00.000Z');
  const picks = pickAll(h, 'second-price-at-cost');
  assert.deepEqual(h.rounds.map((r) => ({ agentId: picks.get(r.id)?.agentId ?? null, price: picks.get(r.id)?.price ?? null })), live);
});

test("today's award, still selectable: with no economy.rules row the asks stand and job.awarded records no rules", async () => {
  const { job: j, chosen } = await round(0, 120, ASKS[0].answers);
  assert.ok(chosen);
  assert.equal(chosen.priced, undefined);
  assert.equal(chosen.price, ASKS[0].answers[chosen.agentId as 'ann'].price);
  const d = query({ kind: 'job.awarded', jobId: j.id })[0].data as { economy?: unknown };
  assert.equal(d.economy, undefined);
});
