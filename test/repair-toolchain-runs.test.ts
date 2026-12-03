/**
 * The one-off repair (tools/repair-toolchain-runs.ts) of the Dec 3
 * ONEXUS-Agents Dependabot runs that changed nothing because pnpm could not
 * start in the sandbox, against a seeded scratch home under the real run
 * and job ids; nothing touches his data home.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { entries } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { eligibleAgents } from '../engine/market/bids.js';
import { job, transition } from '../engine/market/jobs.js';
import { balances, refunded } from '../engine/market/treasury.js';
import type { Job, Run } from '../shared/types.js';
import { applyRepair, main, planRepair, TARGETS } from '../tools/repair-toolchain-runs.js';
import { addAgent, checks, FULL, makeRepo, postJob, setUp, tearDown } from './guild-fixtures.js';

let savedPort: string | undefined;
let server: Server | null = null;
beforeEach(() => {
  savedPort = process.env.PALIMPSEST_PORT;
  setUp('repair-toolchain-runs');
});
afterEach(async () => {
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  if (savedPort === undefined) delete process.env.PALIMPSEST_PORT;
  else process.env.PALIMPSEST_PORT = savedPort;
  await tearDown();
});

const JOB = 'job-f3809e53abb1';
const MERIDIAN_RUN = 'run-f94957c4210e';
const KILN_RUN = 'run-34cc3dfe96b1';

const COREPACK_LINE = JSON.stringify({ at: '2026-12-03T05:13:38.425Z', kind: 'tool', text: '    at async loadSpec (/Users/connorevans/.nvm/versions/node/v22.23.0/lib/node_modules/corepack/dist/lib/corepack.cjs:22689:17)', data: { stream: 'stdout' } });
const AGENT_LINE = JSON.stringify({ at: '2026-12-03T05:14:44.000Z', kind: 'assistant', text: "pnpm doesn't run: it is a corepack shim" });

let baseSha = '';

/** The job as the runner left it on Dec 3: two no-change runs, both firms excluded, both attempts spent, failed for good. */
function failedForGood(o: { log?: string[]; lockfile?: boolean } = {}): Job {
  makeRepo(checks(), o.lockfile === false ? { 'README.md': 'site\n' } : { 'README.md': 'site\n', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" });
  baseSha = spawnSync('git', ['--git-dir', mirrorDir(FULL), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  addAgent('sabine-okoro', 'meridian', 'claude:sonnet', { bidsOn: ['low', 'normal', 'high'] });
  addAgent('tamsin-hale', 'kiln', 'claude:sonnet', { bidsOn: ['low', 'normal', 'high'] });
  const posted = postJob(['site/package.json', 'site/pnpm-lock.yaml']);
  openDb().prepare("UPDATE jobs SET id = ?, json = json_set(json, '$.id', ?, '$.tier', 'low', '$.value', 20) WHERE id = ?").run(JOB, JOB, posted.id);
  let j = job(JOB) as Job;
  for (const [runId, agentId, firmId, cost] of [[MERIDIAN_RUN, 'sabine-okoro', 'meridian', 6.69487], [KILN_RUN, 'tamsin-hale', 'kiln', 5.414705]] as const) {
    const r: Run = {
      id: runId, jobId: JOB, bidId: `bid-${runId}`, agentId, firmId, repo: FULL, model: 'claude:sonnet', branch: `palimpsest/${JOB}`, dir: null,
      baseSha, headSha: null, stage: 'done', outcome: 'failed', endedReason: 'The run finished without changing anything.',
      progress: { toolCalls: 20, filesChanged: 1, testsRun: 0, turns: 22, weightedTokens: 40169.22, credits: cost, refusals: 0 },
      startedAt: '2026-12-03T05:13:20.637Z', endedAt: '2026-12-03T05:14:44.348Z', prNumber: null, prUrl: null, mergeSha: null, inspectionId: null, scar: false, unattended: true, summary: "I didn't update @tailwindcss/vite.",
    };
    openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
    openDb().prepare('INSERT INTO credits (at, firm_id, run_id, kind, amount, usd, json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.endedAt, firmId, runId, 'run', cost, null, JSON.stringify({ kind: 'run' }));
    mkdirSync(join(paths().runs, runId), { recursive: true });
    writeFileSync(join(paths().runs, runId, 'log.jsonl'), (o.log ?? [AGENT_LINE, COREPACK_LINE]).join('\n') + '\n');
    j = transition(transition(transition(transition(j, 'bidding'), 'awarded'), 'running'), 'failed', { excludedFirms: [...j.excludedFirms, firmId] });
    if (j.attempts < 2) j = transition(j, 'open');
  }
  return j;
}

function storedRun(id: string): Run {
  return JSON.parse((openDb().prepare('SELECT json FROM runs WHERE id = ?').get(id) as { json: string }).json) as Run;
}

test('the targets are the Dec 3 no-change runs, never the one that failed its review', () => {
  assert.deepEqual(
    TARGETS.map((t) => t.runId),
    ['run-f94957c4210e', 'run-34cc3dfe96b1', 'run-5926382dcdfe', 'run-f4d970ff6871', 'run-6007b3782979'],
  );
  assert.ok(!TARGETS.some((t) => t.runId === 'run-e19107979c30'));
});

test('the repair ends both runs as the engine\'s, refunds them, gives the job its attempts back and reopens it; a second run does nothing', () => {
  const before = failedForGood();
  assert.equal(before.status, 'failed');
  assert.equal(before.attempts, 2);
  assert.deepEqual(before.excludedFirms, ['meridian', 'kiln']);
  const balance = { meridian: balances().meridian ?? 0, kiln: balances().kiln ?? 0 };

  const plan = planRepair([{ runId: MERIDIAN_RUN, jobId: JOB }, { runId: KILN_RUN, jobId: JOB }]);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.runs.map((r) => [r.runId, r.firmId, r.manager, r.refund]), [[MERIDIAN_RUN, 'meridian', 'pnpm', 6.69487], [KILN_RUN, 'kiln', 'pnpm', 5.414705]]);
  assert.deepEqual(plan.jobs.map((j) => [j.jobId, j.status, j.attempts, j.excludedFirms.to]), [[JOB, { from: 'failed', to: 'open' }, { from: 2, to: 0 }, []]]);
  assert.equal(job(JOB)?.status, 'failed', 'planning writes nothing');

  const backup = applyRepair(plan, Date.now());
  assert.ok(existsSync(backup), 'the database before the repair is kept');
  const after = job(JOB) as Job;
  assert.equal(after.status, 'open');
  assert.equal(after.attempts, 0);
  assert.deepEqual(after.excludedFirms, []);
  assert.equal(after.runId, null);
  assert.equal(after.closedAt, null);
  assert.ok(eligibleAgents(after).some((a) => a.id === 'sabine-okoro'), 'Sabine may bid again');
  assert.ok(eligibleAgents(after).some((a) => a.id === 'tamsin-hale'), 'Tamsin may bid again');
  for (const id of [MERIDIAN_RUN, KILN_RUN]) {
    const r = storedRun(id);
    assert.equal(r.outcome, 'crashed');
    assert.equal(r.engineFault, true);
    assert.match(r.endedReason ?? '', /could not provide pnpm/);
    assert.ok(refunded(id));
  }
  assert.ok(Math.abs((balances().meridian ?? 0) - balance.meridian - 6.69487) < 1e-6);
  assert.ok(Math.abs((balances().kiln ?? 0) - balance.kiln - 5.414705) < 1e-6);
  const notes = entries().filter((e) => e.kind === 'run.note').map((e) => e.data as { note: string; repair: string; was: { outcome: string } });
  assert.equal(notes.length, 2);
  assert.ok(notes.every((n) => n.repair === 'toolchain' && n.was.outcome === 'failed'));

  const again = planRepair([{ runId: MERIDIAN_RUN, jobId: JOB }, { runId: KILN_RUN, jobId: JOB }]);
  assert.deepEqual(again.runs, []);
  assert.deepEqual(again.skipped.map((s) => s.why), ['it ended crashed, not failed', 'it ended crashed, not failed']);
});

test('a run whose log shows no missing package manager, or whose repo uses no pnpm or yarn, is left alone', () => {
  failedForGood({ log: [AGENT_LINE] });
  const plan = planRepair([{ runId: MERIDIAN_RUN, jobId: JOB }, { runId: 'run-missing', jobId: JOB }]);
  assert.deepEqual(plan.runs, []);
  assert.deepEqual(plan.skipped.map((s) => s.why), ["its log shows no command that could not start the repo's package manager", 'no such run']);
});

test('a repo with no pnpm or yarn lockfile is not excused by a corepack line', () => {
  failedForGood({ lockfile: false });
  const plan = planRepair([{ runId: MERIDIAN_RUN, jobId: JOB }]);
  assert.deepEqual(plan.skipped.map((s) => s.why), ['its repo uses neither pnpm nor yarn']);
});

test('a dry run writes nothing, and --apply refuses while the engine answers on its port', async () => {
  failedForGood();
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  process.env.PALIMPSEST_PORT = String((server.address() as { port: number }).port);
  const out: string[] = [];
  assert.equal(await main([], (s) => out.push(s)), 0);
  const text = out.join('\n');
  assert.match(text, /run run-f94957c4210e \(meridian, sabine-okoro, job job-f3809e53abb1\)/);
  assert.match(text, /status failed > open; attempts 2 > 0; excludedFirms \[meridian, kiln\] > \[\]/);
  assert.match(text, /run run-5926382dcdfe: left alone, no such run/);
  assert.match(text, /Dry run: nothing written/);
  assert.equal(job(JOB)?.status, 'failed');
  const refused: string[] = [];
  assert.equal(await main(['--apply'], (s) => refused.push(s)), 1);
  assert.match(refused.join('\n'), /Refused: the engine answers/);
  assert.equal(job(JOB)?.attempts, 2);
  assert.equal(storedRun(MERIDIAN_RUN).outcome, 'failed');
});

test('--apply with the engine stopped repairs it', async () => {
  failedForGood();
  server = createServer();
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  process.env.PALIMPSEST_PORT = String(port);
  const out: string[] = [];
  assert.equal(await main(['--apply'], (s) => out.push(s)), 0);
  assert.match(out.join('\n'), /Repaired\. The database before the repair is at .*before-toolchain-repair-/);
  assert.equal(job(JOB)?.status, 'open');
  assert.equal(job(JOB)?.attempts, 0);
});
