import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { record } from '../engine/ledger.js';
import type { Agent, Bid, Firm } from '../shared/types.js';

let tempDir: string;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.PALIMPSEST_HOME;
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-replay-awards-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.PALIMPSEST_HOME;
  else process.env.PALIMPSEST_HOME = previousHome;
  rmSync(tempDir, { recursive: true, force: true });
});

function agent(id: string, name: string, firmId: string, model: string): void {
  const f: Firm = { id: firmId, name: firmId, root: 'roman', motto: '', slot: 1, balance: 300, status: 'active', negativeSince: null, bankruptAt: null, createdAt: '2026-11-01T00:00:00.000Z' };
  openDb().prepare('INSERT OR REPLACE INTO firms (id, json) VALUES (?, ?)').run(firmId, JSON.stringify(f));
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

function bid(id: string, agentId: string, firmId: string, price: number, confidence: number, calibrated: number): Bid {
  return { id, jobId: 'job-juno', firmId, agentId, plan: 'A plan.', price, confidence, calibrated, appraisal: null, ev: calibrated * 20 - price, cost: 0.3, at: '2026-12-02T23:49:00.000Z' };
}

test('replay-awards re-decides a round from a snapshot, read-only: the Juno round of Dec 2 goes to Sabine', () => {
  agent('juno', 'Juno Pike', 'sparrow', 'ollama:qwen3:1.7b');
  agent('sabine', 'Sabine Okoro', 'meridian', 'claude:sonnet');
  // The old rule: Juno's 0.5 x 20 - 1 = 9 edged Sabine's 0.77 x 20 - 6.5 = 8.9.
  const juno = bid('bid-juno', 'juno', 'sparrow', 1, 0.59, 0.5);
  const sabine = bid('bid-sabine', 'sabine', 'meridian', 6.5, 0.9, 0.77);
  record('job.awarded', { jobId: 'job-juno', tier: 'low', considered: [juno, sabine], satOut: [], chosen: juno, why: 'Chose Juno Pike.', at: '2026-12-02T23:50:00.000Z', value: 20, attempts: 0 });
  const snap = join(tempDir, 'snap.db');
  openDb().exec(`VACUUM INTO '${snap}'`);
  const hash = () => createHash('sha256').update(readFileSync(snap)).digest('hex');
  const before = hash();
  const out = execFileSync(process.execPath, ['--no-warnings', '--import', 'tsx', 'tools/replay-awards.ts', snap, '--since', '2026-12-01'], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(hash(), before, 'the snapshot is never written');
  assert.match(out, /rounds: 1 \(1 with bids\)/);
  assert.match(out, /award rate: {3}before 1\/1/);
  assert.match(out, /Juno Pike\s+1 ->\s+0/);
  assert.match(out, /Sabine Okoro\s+0 ->\s+1/);
  assert.match(out, /job-juno low V20 F7\.50: Juno Pike at 1\.00 .* -> Sabine Okoro at 6\.50/);
  assert.match(out, /done line, awards to a chance more than 0\.2 below a rival's within 1\.5 EV: before 1, after 0/);
  assert.match(out, /negative-EV awards before: \d+ {3}after: 0/);
});
