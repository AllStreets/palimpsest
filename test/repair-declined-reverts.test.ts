/**
 * The one-off repair (tools/repair-declined-reverts.ts) of the eight reverts
 * he made on Dec 3 of changes he did not want: each `merge.reverted` row is
 * marked `kind: 'declined'` and the proposal each job came from is declined
 * (`by: 'revert'`), against a seeded scratch home under the real job ids;
 * nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { query, record } from '../engine/ledger.js';
import type { Decision, Job } from '../shared/types.js';
import { applyRepair, main, planRepair, TARGETS } from '../tools/repair-declined-reverts.js';
import { FULL, setUp, tearDown } from './guild-fixtures.js';

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-declined-reverts');
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  await tearDown();
});

const T = TARGETS[0];

function storeJob(id: string, source: Job['source']): void {
  const j = {
    id, repo: FULL, source, issue: null, url: null, title: `Job ${id}`, body: '', scope: ['**'], acceptance: ['it works'], tier: 'low', value: 20, status: 'merged',
    attempts: 0, postedAt: '2026-12-01T00:00:00.000Z', bidsCloseAt: null, awardedBid: null, runId: null, floorId: null, closedAt: null, excludedFirms: [], haltedFrom: null,
  };
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json, key) VALUES (?, ?, ?, ?, ?)').run(id, FULL, 'merged', JSON.stringify(j), null);
}

function decide(d: Decision): void {
  record('decision.resolved', d);
  openDb().prepare('INSERT INTO decisions (key, at, kind, repo, json) VALUES (?, ?, ?, ?, ?)').run(d.key, d.at, d.kind, d.repo, JSON.stringify(d));
}

/** A job as Dec 3 left it: his accept of the proposal and his merge, then the revert read as breakage. */
function seed(jobId: string, revertSha: string, source: Job['source'] = 'proposal'): number {
  storeJob(jobId, source);
  if (source === 'proposal') decide({ key: `propose:readme-gap:${jobId}`, kind: 'propose:readme-gap', repo: FULL, jobId, approved: true, by: 'accept', predictionId: null, agreed: null, at: '2026-12-01T06:00:00.000Z' });
  decide({ key: `merge:low:${jobId}`, kind: 'merge:low', repo: FULL, jobId, approved: true, by: 'merge', predictionId: null, agreed: null, at: '2026-12-02T00:00:00.000Z' });
  const id = record('merge.reverted', { jobId, runId: `run-${jobId}`, repo: FULL, floorId: `${FULL}#job-${jobId}`, mergeSha: 'a'.repeat(40), revertSha, at: '2026-12-03T18:15:30.422Z' });
  decide({ key: `merge:low:${jobId}`, kind: 'merge:low', repo: FULL, jobId, approved: false, by: 'revert', predictionId: null, agreed: null, at: '2026-12-03T18:15:32.000Z' });
  return id;
}

const kindOf = (id: number) => (query({ kind: 'merge.reverted' }).find((e) => e.id === id)!.data as { kind?: string }).kind;
const proposalRows = (jobId: string) =>
  (openDb().prepare('SELECT json FROM decisions WHERE key = ? ORDER BY rowid').all(`propose:readme-gap:${jobId}`) as Array<{ json: string }>).map((r) => JSON.parse(r.json) as Decision);

test('the targets are the eight reverts of Dec 3', () => {
  assert.equal(TARGETS.length, 8);
  assert.deepEqual(new Set(TARGETS.map((t) => t.repo)), new Set(['AllStreets/beagle', 'AllStreets/F1PixelCup', 'AllStreets/AUSPEX', 'AllStreets/SMADP', 'AllStreets/ONEXUS-Agents']));
  assert.equal(new Set(TARGETS.map((t) => t.jobId)).size, 8);
});

test('the repair marks the revert declined and declines the proposal, and a second run does nothing', () => {
  const id = seed(T.jobId, T.revertSha);
  const plan = planRepair();
  assert.deepEqual(plan.rows.map((r) => [r.ledgerId, r.jobId, r.markDeclined, r.proposalKey]), [[id, T.jobId, true, `propose:readme-gap:${T.jobId}`]]);
  assert.equal(plan.skipped.length, 7, 'the others are not in this home');
  assert.equal(kindOf(id), undefined, 'planning writes nothing');

  const backup = applyRepair(plan, Date.now());
  assert.ok(existsSync(backup), 'the database before the repair is kept');
  assert.equal(kindOf(id), 'declined');
  const rows = proposalRows(T.jobId);
  assert.deepEqual(rows.map((d) => [d.approved, d.by]), [[true, 'accept'], [false, 'revert']]);
  assert.ok(query({ kind: 'run.note' }).some((e) => (e.data as { repair?: string; internal?: boolean }).repair === 'declined-reverts' && (e.data as { internal?: boolean }).internal === true));

  const again = planRepair();
  assert.deepEqual(again.rows, []);
  assert.ok(again.skipped.some((s) => s.jobId === T.jobId && s.why === 'already marked declined'));
});

test('a revert with no proposal behind it is only marked declined; a different revert sha is left alone', () => {
  const id = seed(T.jobId, T.revertSha, 'manual');
  const other = TARGETS[1];
  seed(other.jobId, 'f'.repeat(40));
  const plan = planRepair();
  assert.deepEqual(plan.rows.map((r) => [r.ledgerId, r.proposalKey]), [[id, null]]);
  assert.ok(plan.skipped.some((s) => s.jobId === other.jobId && /no merge.reverted row/.test(s.why)));
  applyRepair(plan, Date.now());
  assert.equal(kindOf(id), 'declined');
});

test('a dry run writes nothing, and --apply refuses while the engine answers on its port', async () => {
  const id = seed(T.jobId, T.revertSha);
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
  const out: string[] = [];
  assert.equal(await main([], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), new RegExp(`${T.jobId} .*\\n  revert: mark declined\\n  proposal: decline propose:readme-gap:${T.jobId}`));
  assert.match(out.join('\n'), /Dry run: nothing written/);
  const refused: string[] = [];
  assert.equal(await main(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(kindOf(id), undefined);
  assert.equal(proposalRows(T.jobId).length, 1);
});
