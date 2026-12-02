/**
 * The deploy watch (Dec 1): after a city merge, its production deploy is
 * read from GitHub's deployment statuses for 20 minutes. GitHub is a fake
 * runner answering every gh call (rule 4); git reaches only temp mirrors
 * (rule 5); the sandbox is off on a temp home (rule 7).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { entries, query, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { DEPLOY_POLL_MS, DEPLOY_WATCH_MS, readDeploy, resetDeployWatch, watchDeploys, watchedMerges } from '../engine/market/deploy-watch.js';
import { inspectCommand, listJobs } from '../engine/market/jobs.js';
import { replay } from '../engine/market/replay.js';
import { reputation, resolvedBids } from '../engine/market/reputation.js';
import { createScheduler } from '../engine/market/runs.js';
import { layJobFloors } from '../engine/market/ship.js';
import { balances, installTreasury } from '../engine/market/treasury.js';
import { earnedFloors, F1_LESSON, getRepo, repoLessons } from '../engine/repos.js';
import { rowsFor } from '../engine/school/datasets.js';
import type { Bid, Job, Run } from '../shared/types.js';
import { addAgent, checks, FULL, git, makeRepo, MIN, setUp, tearDown } from './guild-fixtures.js';

const TOWER = `${FULL}#founding`;
const INSPECT = 'npx vercel inspect dpl_8kQpZ3wXy2 --logs';
const FAILED_SAYS = `Deployment has failed. Run this Vercel CLI command: ${INSPECT}`;
const TITLE = 'Add a baseline test and build harness';

let ghCalls: string[][] = [];
/** What GitHub says of each sha: its deployments, newest first, each with its newest status. */
let deployments = new Map<string, Array<{ id: number; environment: string; state: string; description: string; created_at?: string }>>();

const fakeGh: Runner = async (cmd, args, opts) => {
  if (cmd !== 'gh') return realRunner(cmd, args, opts);
  ghCalls.push(args);
  const list = args[0] === 'api' ? /^repos\/[^/]+\/[^/]+\/deployments\?sha=([0-9a-f]{40})/.exec(args[1] ?? '') : null;
  if (list) {
    const rows = deployments.get(list[1]) ?? [];
    return { stdout: JSON.stringify(rows.map((d, i) => ({ id: d.id, environment: d.environment, created_at: d.created_at ?? new Date(Date.now() - i * 1000).toISOString(), creator: { login: 'vercel[bot]' } }))), stderr: '', code: 0 };
  }
  const st = args[0] === 'api' ? /^repos\/[^/]+\/[^/]+\/deployments\/(\d+)\/statuses/.exec(args[1] ?? '') : null;
  if (st) {
    for (const rows of deployments.values()) {
      const d = rows.find((x) => x.id === Number(st[1]));
      if (d) return { stdout: JSON.stringify([{ state: d.state, description: d.description, target_url: `https://vercel.com/acme/widgets/${d.id}` }]), stderr: '', code: 0 };
    }
    return { stdout: '[]', stderr: '', code: 0 };
  }
  if (args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
  return { stdout: '[]', stderr: '', code: 0 };
};

let uninstall: () => void = () => {};
beforeEach(() => {
  setUp('deploy-watch');
  ghCalls = [];
  deployments = new Map();
  resetDeployWatch();
  setRunner(fakeGh);
});
afterEach(async () => {
  uninstall();
  uninstall = () => {};
  setRunner(realRunner);
  await tearDown();
});

/** F1PixelCup after the harness job merged: its build script needs tools/, which .vercelignore leaves out. */
function f1(o: { pushMode?: boolean } = {}) {
  const repo = makeRepo(checks({ build: 'node -e 0' }), {
    'package.json': JSON.stringify({ name: 'f1', scripts: { build: 'node tools/build.js' } }),
    'tools/build.js': "console.log('built');\n",
    '.vercelignore': 'tools/\n',
    'index.html': '<p>F1</p>\n',
  });
  if (o.pushMode) {
    const r = { ...repo, pushMode: true };
    openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify(r), FULL);
  }
  return { repo, sha: git(mirrorDir(FULL), 'rev-parse', 'main') };
}

let n = 0;
/** A city job that merged at `sha` `agoMs` ago, paid its advance and pay (price 20) through the treasury, its floor lit. */
function mergedCityJob(sha: string, agoMs = MIN, now = Date.now(), o: Partial<Run> = {}): { job: Job; run: Run } {
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  const id = `job-dw${n++}`;
  const runId = `run-${id}`;
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId: worker.firmId, agentId: worker.id, plan: 'do it', price: 20, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 10, cost: 3, at: new Date(now - 2 * agoMs).toISOString() };
  const job: Job = {
    id, repo: FULL, source: 'harness', issue: null, url: null, title: TITLE, body: '', scope: ['**'], acceptance: [], tier: 'normal', value: 60,
    status: 'merged', attempts: 0, postedAt: new Date(now - 3 * agoMs).toISOString(), bidsCloseAt: null, awardedBid: bid.id, runId, floorId: null,
    closedAt: new Date(now - agoMs).toISOString(), excludedFirms: [], haltedFrom: null,
  };
  const run: Run = {
    id: runId, jobId: id, bidId: bid.id, agentId: worker.id, firmId: worker.firmId, repo: FULL, model: worker.model, branch: `palimpsest/${id}`, dir: null,
    baseSha: null, headSha: sha, stage: 'done', outcome: 'merged', endedReason: null,
    progress: { toolCalls: 0, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 },
    startedAt: new Date(now - 2 * agoMs).toISOString(), endedAt: new Date(now - agoMs).toISOString(), prNumber: 1, prUrl: null, mergeSha: sha, inspectionId: null, scar: false, unattended: false,
    ...o,
  };
  openDb().prepare('INSERT OR REPLACE INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, id, JSON.stringify({ round: 'r', bid }));
  openDb().prepare('INSERT OR REPLACE INTO jobs (id, repo, status, json) VALUES (?, ?, ?, ?)').run(job.id, job.repo, job.status, JSON.stringify(job));
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(run.id, run.jobId, run.repo, run.stage, JSON.stringify(run));
  record('job.awarded', { jobId: id, chosen: bid, job });
  layJobFloors(run, job, { kind: 'pr', refs: ['#1'], url: null, lines: 30, state: 'lit' });
  record('merge.detected', { jobId: id, runId, repo: FULL, pr: 1, prUrl: null, mergeSha: sha, mergedAt: run.endedAt, size: 'small', at: run.endedAt });
  emit('job.changed', { job, from: 'waiting' });
  return { job, run };
}

const kinds = (k: string) => entries().filter((e) => e.kind === k);

test('a failed production deploy after a city merge: ledger, scar, clawback, reputation, durability, a fix job and the lesson', async () => {
  uninstall = installTreasury();
  const { sha } = f1();
  const { job, run } = mergedCityJob(sha);
  const firm = run.firmId;
  assert.equal(balances()[firm] - 300, 20, 'the firm was paid its advance and the rest: its price');
  deployments.set(sha, [{ id: 7, environment: 'Production', state: 'failure', description: FAILED_SAYS }]);

  await watchDeploys();

  const [failed] = kinds('deploy.failed');
  assert.ok(failed, 'deploy.failed recorded');
  assert.deepEqual(
    { repo: (failed.data as any).repo, sha: (failed.data as any).sha, runId: (failed.data as any).runId, jobId: (failed.data as any).jobId, description: (failed.data as any).description },
    { repo: FULL, sha, runId: run.id, jobId: job.id, description: FAILED_SAYS },
  );

  // A scar on the job's floor, as a failed inspection lays one.
  const scar = earnedFloors(TOWER).find((f) => f.id === `${FULL}#deploy-scar-${run.id}`);
  assert.equal(scar?.earned?.state, 'scar');
  assert.equal(scar?.title, `Deploy failed: ${TITLE}`);
  assert.ok(kinds('floor.scarred').some((e) => (e.data as any).jobId === job.id));

  // The advance and the pay, back through the clawback path.
  const back = openDb().prepare("SELECT amount, json FROM credits WHERE kind = 'clawback'").all() as Array<{ amount: number; json: string }>;
  assert.equal(back.length, 1);
  assert.equal(back[0].amount, 20);
  assert.equal(JSON.parse(back[0].json).reason, 'deploy failed');
  assert.equal(balances()[firm], 300);

  // Reputation: the merge did not last. The durability net learns it as a break.
  const r = resolvedBids().find((x) => x.jobId === job.id);
  assert.equal(r?.reverted, true);
  assert.equal(reputation(firm).durability, 0);
  const rows = rowsFor('durability', Date.now());
  assert.ok(rows.some((row) => row.id === run.id && row.y === 0), 'a durability row labelled 0');

  // The fix job: high tier, proposed, plain title, Vercel's words and the inspect command in its body.
  const fixes = listJobs({ repo: FULL, status: 'proposed' });
  assert.equal(fixes.length, 1);
  const fix = fixes[0];
  assert.equal(fix.title, `The deploy failed after ${TITLE}: fix it`);
  assert.equal(fix.tier, 'high');
  assert.ok(fix.body.includes(FAILED_SAYS));
  assert.ok(fix.body.includes(`\`${INSPECT}\``));
  assert.doesNotMatch(fix.title, /—|–|--/);
  assert.doesNotMatch(fix.body.replace(INSPECT, ''), /—|–|\s--\s|\p{Extended_Pictographic}/u);

  // The lesson, plain, on the repo.
  assert.deepEqual(repoLessons(FULL).map((l) => l.text), [F1_LESSON]);
  assert.deepEqual(repoLessons(FULL)[0].from, { runId: run.id, jobId: job.id, sha });

  // Read again later: nothing happens twice.
  const calls = ghCalls.length;
  await watchDeploys(Date.now() + DEPLOY_POLL_MS + 1);
  assert.equal(kinds('deploy.failed').length, 1);
  assert.equal(ghCalls.length, calls, 'a settled merge is not read again');
  assert.equal(listJobs({ repo: FULL }).filter((j) => j.tier === 'high').length, 1);
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM credits WHERE kind = 'clawback'").get() as { n: number }).n, 1);

  // Replay knows the new kinds.
  assert.equal(replay(entries()).unknown.length, 0);
});

test('in push mode the fix job opens at once', async () => {
  uninstall = installTreasury();
  const { sha } = f1({ pushMode: true });
  mergedCityJob(sha);
  deployments.set(sha, [{ id: 8, environment: 'Production', state: 'error', description: FAILED_SAYS }]);
  await watchDeploys();
  const fix = listJobs({ repo: FULL }).find((j) => j.title.startsWith('The deploy failed after'));
  assert.equal(fix?.status, 'open');
});

test('a successful production deploy records deploy.ok and nothing else; a preview or a pending deploy decides nothing', async () => {
  uninstall = installTreasury();
  const { sha } = f1();
  const { run } = mergedCityJob(sha);
  deployments.set(sha, [{ id: 9, environment: 'Preview', state: 'failure', description: 'preview failed' }]);
  assert.equal(await readDeploy(run), 'none', 'a preview failure is not the production deploy');
  deployments.set(sha, [{ id: 10, environment: 'Production', state: 'in_progress', description: 'Building' }]);
  assert.equal(await readDeploy(run), 'pending');
  deployments.set(sha, [{ id: 11, environment: 'Production', state: 'success', description: 'Deployment has completed' }]);
  assert.equal(await readDeploy(run), 'ok');
  assert.equal(kinds('deploy.ok').length, 1);
  assert.equal(kinds('deploy.failed').length, 0);
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM credits WHERE kind = 'clawback'").get() as { n: number }).n, 0);
  assert.equal(repoLessons(FULL).length, 0);
  assert.equal(watchedMerges(Date.now()).length, 0, 'its watch has ended');
});

test("his own merges of non-city commits are never watched, and neither is a city merge past 20 minutes or one merged with someone else's changes", async () => {
  uninstall = installTreasury();
  const { sha } = f1();
  // His commit on main fails to deploy: no run names it, so the city never asks.
  deployments.set(sha, [{ id: 12, environment: 'Production', state: 'failure', description: FAILED_SAYS }]);
  await watchDeploys();
  assert.equal(ghCalls.length, 0);
  // A city merge that ended 21 minutes ago, and one merged with someone else's changes.
  mergedCityJob(sha, DEPLOY_WATCH_MS + MIN);
  mergedCityJob(sha, MIN, Date.now(), { mergedWithChanges: { headRefOid: null, baseRefName: 'main', mergeSha: sha } });
  await watchDeploys();
  assert.equal(ghCalls.length, 0);
  assert.equal(kinds('deploy.failed').length, 0);
  assert.equal(getRepo(FULL)?.lessons, undefined);
});

test('the scheduler reads the deploys on its tick', async () => {
  let called = 0;
  const s = createScheduler({ installDeps: async () => ({ name: 'install', status: 'skipped', detail: '', durationMs: 0, logPath: null, testsRun: null }), inspect: async () => { throw new Error('no'); }, ship: async (r) => r, watchDeploys: async () => { called++; }, watchMs: 0, sync: async () => undefined });
  await s.tick();
  assert.equal(called, 1);
  await s.stop();
});

test('the inspect command is read out of what Vercel said', () => {
  assert.equal(inspectCommand(FAILED_SAYS), INSPECT);
  assert.equal(inspectCommand('Deployment has failed'), null);
  assert.equal(query({ kind: 'deploy.failed' }).length, 0);
});
