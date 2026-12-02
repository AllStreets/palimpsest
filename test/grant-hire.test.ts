/**
 * The Dec 2 city grant hire (tools/grant-hire.ts) of Tamsin Hale into Kiln,
 * and the change of Anselm Rook's tiers (tools/retier-agent.ts), against a
 * seeded scratch home laid out as his city stood on Dec 2; nothing touches
 * his data home, and the engine port is always a scratch one.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries } from '../engine/ledger.js';
import { agent, firm, hireSeed, retireFirm, ROSTER, seedFirms } from '../engine/market/firms.js';
import { balances } from '../engine/market/treasury.js';
import { applyGrant, graduateTargets, main as grantMain, planGrant } from '../tools/grant-hire.js';
import { applyRetier, main as retierMain, planRetier } from '../tools/retier-agent.js';

const INSTALLED = ['qwen3-coder:30b-a3b-q4_K_M', 'qwen2.5-coder:7b', 'qwen3:1.7b'];
const NOW = Date.parse('2026-12-02T21:00:00.000Z');

let tempDir: string;
const saved: Record<string, string | undefined> = {};
let server: Server | null = null;

/** A port nothing listens on: one the OS handed out and took back. */
async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', () => done()));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((done) => s.close(() => done()));
  return port;
}

/** A scratch engine listening, so --apply must refuse. */
async function engineUp(): Promise<void> {
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
}

beforeEach(async () => {
  for (const k of ['PALIMPSEST_HOME', 'PALIMPSEST_PORT']) saved[k] = process.env[k];
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-grant-hire-test-'));
  process.env.PALIMPSEST_HOME = tempDir;
  process.env.PALIMPSEST_PORT = String(await closedPort());
  // His city on Dec 2: the five firms, Sabine in Meridian and Anselm in Sparrow by the Dec 1 grants.
  seedFirms(INSTALLED, new Date('2026-11-09T00:00:00.000Z'));
  hireSeed('meridian', ROSTER.find((r) => r.id === 'sabine-okoro')!, new Date('2026-12-01T04:03:21.514Z'));
  hireSeed('sparrow', { ...ROSTER.find((r) => r.id === 'anselm-rook')!, bidsOn: ['normal', 'high'] }, new Date('2026-12-01T06:43:22.497Z'));
});

afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the grant hire

test('the grant plan hires Tamsin Hale into Kiln on its third plot, for no fee', () => {
  const plan = planGrant();
  assert.deepEqual(plan.skipped, []);
  assert.equal(plan.hires.length, 1);
  const h = plan.hires[0];
  assert.deepEqual([h.firmId, h.seedId, h.model, h.specialty, h.bidsOn, h.towers], ['kiln', 'tamsin-hale', 'claude:sonnet', 'bug fixes', ['low', 'normal', 'high'], 2]);
});

test('--apply backs the database up, hires her through hireSeed with the grant on the ledger, and moves no money', async () => {
  const before = balances();
  const out: string[] = [];
  assert.equal(await grantMain(['--apply'], (s) => out.push(s), NOW), 0);
  const backup = /at (.+)\.$/.exec(out.at(-1) ?? '')?.[1];
  assert.ok(backup && existsSync(backup), 'the database before the hire is kept');
  const a = agent('tamsin-hale');
  assert.equal(a?.firmId, 'kiln');
  assert.equal(a?.model, 'claude:sonnet');
  assert.deepEqual(a?.bidsOn, ['low', 'normal', 'high']);
  assert.equal(a?.retired, false);
  assert.equal(a?.towerIndex, 2);
  const row = entries().filter((e) => e.kind === 'agent.hired').at(-1)?.data as { agent: { id: string }; fee: number; grant: { by: string } };
  assert.equal(row.agent.id, 'tamsin-hale');
  assert.equal(row.fee, 0);
  assert.equal(row.grant.by, 'city');
  assert.deepEqual(balances(), before);
  // A second run finds her hired and does nothing.
  assert.deepEqual(planGrant().skipped, [{ firmId: 'kiln', seedId: 'tamsin-hale', why: 'already hired, into kiln' }]);
  const again: string[] = [];
  assert.equal(await grantMain(['--apply'], (s) => again.push(s), NOW + 1), 0);
  assert.equal(entries().filter((e) => e.kind === 'agent.hired' && (e.data as { agent: { id: string } }).agent.id === 'tamsin-hale').length, 1);
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('agent')), []);
});

test('a dry run writes nothing, and --apply refuses while the engine answers on its port', async () => {
  await engineUp();
  const out: string[] = [];
  assert.equal(await grantMain([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /Kiln Brothers \(kiln\) hires Tamsin Hale \(tamsin-hale\): claude:sonnet, specialist in bug fixes, bids on low, normal, high/);
  assert.match(out.join('\n'), /Dry run: nothing written/);
  assert.equal(agent('tamsin-hale'), null);
  const refused: string[] = [];
  assert.equal(await grantMain(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(agent('tamsin-hale'), null);
  assert.equal(await grantMain(['--force'], () => {}), 2);
});

test('the grant leaves a bankrupt or full firm alone', () => {
  retireFirm('kiln');
  assert.deepEqual(planGrant().skipped, [{ firmId: 'kiln', seedId: 'tamsin-hale', why: 'the firm is bankrupt' }]);
  assert.match(applyGrant(planGrant(), NOW, join(tempDir, 'backup.db')), /backup\.db$/);
  assert.equal(agent('tamsin-hale'), null);
  assert.equal(firm('kiln')?.status, 'bankrupt');
});

test('the grant leaves a quarter of four towers alone', () => {
  hireSeed('kiln', ROSTER[0]);
  hireSeed('kiln', ROSTER[1]);
  assert.deepEqual(planGrant().skipped, [{ firmId: 'kiln', seedId: 'tamsin-hale', why: 'its quarter already stands 4 towers' }]);
});

// ---------------------------------------------------------------- a graduate (Dec 2, step 2)

/** A graduate row as lora.ts graduate() writes it, once its sealed race beat its base. */
function graduated(id = 'grad-qwen25c7-1'): void {
  const g = {
    id,
    model: `mlx:${id}`,
    base: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
    loraId: 'lora-0a1b2c3d',
    sealed: { value: 0.58, lo: 0.42, hi: 0.75, n: 12 },
    baseSealed: { value: 0.25, lo: 0.08, hi: 0.42, n: 12 },
    vsBase: { diff: 0.33, lo: 0.08, hi: 0.58 },
    examples: 109,
    arenas: ['planted-allstreets-palimpsest-f6afca'],
    at: '2026-12-05T05:00:00.000Z',
    agentId: null,
  };
  openDb().prepare('INSERT INTO graduates (id, json) VALUES (?, ?)').run(id, JSON.stringify(g));
}

test('--graduate hires the Institute’s graduate into the named firm on a city grant: its mlx model, low tier only, origin school', async () => {
  graduated();
  const plan = planGrant(graduateTargets('grad-qwen25c7-1', 'sparrow'));
  assert.deepEqual(plan.skipped, []);
  const h = plan.hires[0];
  assert.deepEqual([h.firmId, h.seedId, h.model, h.specialty, h.bidsOn], ['sparrow', 'grad-qwen25c7-1', 'mlx:grad-qwen25c7-1', 'tests', ['low']]);
  const before = balances();
  const out: string[] = [];
  assert.equal(await grantMain(['--graduate', 'grad-qwen25c7-1', '--firm', 'sparrow', '--apply'], (s) => out.push(s), NOW), 0);
  const a = agent('grad-qwen25c7-1');
  assert.equal(a?.firmId, 'sparrow');
  assert.equal(a?.model, 'mlx:grad-qwen25c7-1');
  assert.equal(a?.lineage.origin, 'school');
  assert.deepEqual(a?.bidsOn, ['low']);
  const row = entries().filter((e) => e.kind === 'agent.hired').at(-1)?.data as { agent: { id: string }; fee: number; grant: { by: string; reason: string } };
  assert.equal(row.agent.id, 'grad-qwen25c7-1');
  assert.equal(row.fee, 0);
  assert.match(row.grant.reason, /sheltered lane/);
  assert.deepEqual(balances(), before);
});

test('--graduate leaves a graduate that does not exist alone, and needs a firm', async () => {
  assert.deepEqual(planGrant(graduateTargets('grad-nobody-1', 'sparrow')).skipped, [{ firmId: 'sparrow', seedId: 'grad-nobody-1', why: 'no such roster seed' }]);
  const out: string[] = [];
  assert.equal(await grantMain(['--graduate', 'grad-qwen25c7-1'], (s) => out.push(s)), 2);
  assert.equal(await grantMain(['--firm', 'sparrow'], (s) => out.push(s)), 2);
});

// ---------------------------------------------------------------- Anselm's tiers

test('the retier plan widens Anselm Rook to low, normal and high, and --apply records it after a backup', async () => {
  assert.deepEqual(planRetier(), { changes: [{ agentId: 'anselm-rook', name: 'Anselm Rook', firmId: 'sparrow', model: 'claude:sonnet', from: ['normal', 'high'], to: ['low', 'normal', 'high'] }], skipped: [] });
  const out: string[] = [];
  assert.equal(await retierMain(['--apply'], (s) => out.push(s), NOW), 0);
  const backup = /at (.+)\.$/.exec(out.at(-1) ?? '')?.[1];
  assert.ok(backup && existsSync(backup));
  assert.deepEqual(agent('anselm-rook')?.bidsOn, ['low', 'normal', 'high']);
  const rows = entries().filter((e) => e.kind === 'agent.retiered');
  assert.equal(rows.length, 1);
  assert.deepEqual((rows[0].data as { from: string[]; to: string[]; at: string }).from, ['normal', 'high']);
  assert.equal((rows[0].data as { at: string }).at, new Date(NOW).toISOString());
  // A second run finds him widened and does nothing.
  assert.deepEqual(planRetier().skipped, [{ agentId: 'anselm-rook', why: 'it already bids on low, normal, high' }]);
  assert.equal(await retierMain(['--apply'], () => {}, NOW + 1), 0);
  assert.equal(entries().filter((e) => e.kind === 'agent.retiered').length, 1);
  const { verifyReplay } = await import('../engine/market/replay.js');
  assert.deepEqual(verifyReplay().diffs.filter((x) => x.startsWith('agent')), []);
});

test('a retier dry run writes nothing, --apply refuses while the engine answers, and a retired agent is left alone', async () => {
  await engineUp();
  const out: string[] = [];
  assert.equal(await retierMain([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /Anselm Rook \(anselm-rook, sparrow, claude:sonnet\): bids on normal, high > low, normal, high/);
  assert.match(out.join('\n'), /Dry run: nothing written/);
  const refused: string[] = [];
  assert.equal(await retierMain(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.deepEqual(agent('anselm-rook')?.bidsOn, ['normal', 'high']);
  retireFirm('sparrow');
  assert.deepEqual(planRetier().skipped, [{ agentId: 'anselm-rook', why: 'it is retired (firm bankrupt)' }]);
  applyRetier(planRetier(), NOW, join(tempDir, 'backup.db'));
  assert.deepEqual(agent('anselm-rook')?.bidsOn, ['normal', 'high']);
});
