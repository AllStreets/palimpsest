import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { record } from '../engine/ledger.js';
import { pickAll, readHistory, simulate } from '../engine/market/economy-replay.js';
import type { EconomyOptionsView } from '../shared/economy.js';
import type { Agent, Bid, Firm, Job } from '../shared/types.js';

let tempDir: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-replay-economy-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  rmSync(tempDir, { recursive: true, force: true });
});

function firmRow(id: string): void {
  const f: Firm = { id, name: id === 'meridian' ? 'Meridian Works' : 'Sparrow & Co', root: 'roman', motto: '', slot: id === 'meridian' ? 1 : 2, balance: 300, status: 'active', negativeSince: null, bankruptAt: null, createdAt: '2026-11-01T00:00:00.000Z' };
  openDb().prepare('INSERT OR REPLACE INTO firms (id, json) VALUES (?, ?)').run(id, JSON.stringify(f));
  record('firm.seeded', { firm: f });
}

function agent(id: string, name: string, firmId: string, model: string): void {
  const a = {
    id,
    firmId,
    name,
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
    bidsOn: ['low'],
    retired: false,
    retiredReason: null,
    towerIndex: 0,
  } as unknown as Agent;
  openDb().prepare('INSERT OR REPLACE INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(id, firmId, JSON.stringify(a));
}

function job(id: string): void {
  const j = { id, repo: 'a/b', source: 'manual', issue: null, url: null, title: id, body: '', scope: [], acceptance: [], tier: 'low', value: 20, status: 'merged', attempts: 0, postedAt: '2026-12-01T10:00:00.000Z', bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null } as unknown as Job;
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(id, 'a/b', 'merged', JSON.stringify(j));
}

function bid(id: string, jobId: string, agentId: string, firmId: string, price: number, confidence: number): Bid {
  return { id, jobId, firmId, agentId, plan: 'A plan.', price, confidence, calibrated: confidence, appraisal: null, ev: confidence * 20 - price, cost: 0.3, at: '2026-12-02T12:00:00.000Z' };
}

function run(id: string, jobId: string, bidId: string, agentId: string, firmId: string, outcome: string): void {
  const r = { id, jobId, bidId, agentId, firmId, repo: 'a/b', model: 'claude:sonnet', stage: 'done', outcome, startedAt: '2026-12-02T12:05:00.000Z', endedAt: '2026-12-02T13:00:00.000Z' };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(id, jobId, 'a/b', 'done', JSON.stringify(r));
}

function moved(kind: string, firmId: string, delta: number, runId: string, jobId: string, extra: Record<string, unknown> = {}): void {
  record('credits.moved', { kind, firmId, from: delta > 0 ? 'city' : firmId, to: delta > 0 ? firmId : 'city', amount: Math.abs(delta), delta, rowIds: [], runId, jobId, inspectionId: null, agentId: null, at: '2026-12-02T13:00:00.000Z', ...extra });
}

/** Two rounds of Dec 2: the Juno round (Juno won at 1, the run failed; Sabine is the better buy), and a Sabine round that merged at 9. */
function city(): void {
  firmRow('meridian');
  firmRow('sparrow');
  agent('juno', 'Juno Pike', 'sparrow', 'ollama:qwen3:1.7b');
  agent('sabine', 'Sabine Okoro', 'meridian', 'claude:sonnet');
  job('job-juno');
  job('job-two');
  const juno = bid('bid-juno', 'job-juno', 'juno', 'sparrow', 1, 0.59);
  const sabine = bid('bid-sabine', 'job-juno', 'sabine', 'meridian', 6.5, 0.9);
  record('job.awarded', { jobId: 'job-juno', tier: 'low', considered: [juno, sabine], satOut: [], chosen: juno, why: 'Chose Juno Pike.', at: '2026-12-02T12:01:00.000Z', value: 20, attempts: 0 });
  run('run-juno', 'job-juno', 'bid-juno', 'juno', 'sparrow', 'failed');
  moved('run', 'sparrow', -0.06, 'run-juno', 'job-juno');
  const two = bid('bid-two', 'job-two', 'sabine', 'meridian', 9, 0.9);
  record('job.awarded', { jobId: 'job-two', tier: 'low', considered: [two], satOut: [], chosen: two, why: 'Chose Sabine Okoro.', at: '2026-12-02T12:02:00.000Z', value: 20, attempts: 0 });
  run('run-two', 'job-two', 'bid-two', 'sabine', 'meridian', 'merged');
  moved('run', 'meridian', -6, 'run-two', 'job-two');
  moved('advance', 'meridian', 4.5, 'run-two', 'job-two');
  moved('pay', 'meridian', 4.5, 'run-two', 'job-two');
  // A bid fee, which no rule changes.
  moved('bid', 'sparrow', -0.3, 'run-x', 'job-x');
}

test('the economy replay: as it happened under today’s pay lands on the ledger’s balances; a rule that picks Sabine books her expected work and takes out Juno’s run', () => {
  city();
  const h = readHistory(new Date(2026, 11, 1).toISOString());
  assert.equal(h.rounds.length, 2);
  assert.equal(h.episodes.length, 2);
  assert.deepEqual(h.start, { meridian: 300, sparrow: 300 });
  const ledger = simulate(h, 'ledger', 'today');
  const bal = (r: ReturnType<typeof simulate>, id: string) => r.firms.find((f) => f.firmId === id)!.end;
  assert.equal(bal(ledger, 'meridian'), 303);
  assert.equal(bal(ledger, 'sparrow'), 299.64);
  assert.equal(ledger.spend, 9);
  assert.equal(ledger.counterfactual, 0);
  const today = pickAll(h, 'today');
  assert.equal(today.get(h.rounds[0].id)?.agentId, 'sabine');
  const t = simulate(h, 'today', 'today', today);
  assert.equal(t.counterfactual, 1);
  // Juno's run (0.06) is taken out; Sabine is charged her expected cost and paid p x price.
  assert.equal(bal(t, 'sparrow'), 299.7);
  // Her pay is expected 12 hours after the award, after this ledger's end: held, p x price.
  assert.equal(t.held, 4.97);
  // Second price: Sabine alone eligible on job-two is paid the reserve, above her ask of 9.
  const sp = simulate(h, 'second-price', 'today');
  assert.ok(sp.spend > ledger.spend, `${sp.spend}`);
  // The holdback keeps a fifth of the merged price back until the merge has held a week.
  const hb = simulate(h, 'ledger', 'holdback');
  assert.equal(hb.held, 1.8);
  assert.equal(bal(hb, 'meridian'), 301.2);
});

test('tools/replay-economy.ts reads a snapshot, never writes it, prints every rule and checks itself against the ledger', () => {
  city();
  const snap = join(tempDir, 'snap.db');
  openDb().exec(`VACUUM INTO '${snap}'`);
  const hash = () => createHash('sha256').update(readFileSync(snap)).digest('hex');
  const before = hash();
  const json = join(tempDir, 'out.json');
  const out = execFileSync(process.execPath, ['--no-warnings', '--import', 'tsx', 'tools/replay-economy.ts', snap, '--since', '2026-12-01', '--json', json], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(hash(), before, 'the snapshot is never written');
  assert.match(out, /rounds with bids: 2; jobs/);
  assert.match(out, /As it happened \/ Today's pay/);
  assert.match(out, /Markup rule \/ Holdback, cause and floor/);
  assert.match(out, /check, as it happened under the pay each award ran under against the ledger's balances: every firm matches/);
  const view = JSON.parse(readFileSync(json, 'utf8')) as EconomyOptionsView;
  assert.equal(view.results.length, 36);
  assert.ok(view.proposals && view.proposals.length === 3);
  // Deterministic: the same snapshot gives the same numbers.
  const again = execFileSync(process.execPath, ['--no-warnings', '--import', 'tsx', 'tools/replay-economy.ts', snap, '--since', '2026-12-01'], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(again, out);
  // The live database itself is refused.
  assert.throws(() => execFileSync(process.execPath, ['--no-warnings', '--import', 'tsx', 'tools/replay-economy.ts', join(process.env.HOME ?? '', 'Library', 'Application Support', 'Palimpsest', 'palimpsest.db')], { encoding: 'utf8', env: { ...process.env }, stdio: 'pipe' }));
});
