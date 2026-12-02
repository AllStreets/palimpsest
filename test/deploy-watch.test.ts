/**
 * The deploy watch (Dec 1): after a city merge, its production deploy is
 * read from GitHub's deployment statuses for 20 minutes. GitHub is a fake
 * runner answering every gh call (rule 4); git reaches only temp mirrors
 * (rule 5); the sandbox is off on a temp home (rule 7).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { emit } from '../engine/events.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { resetDeployCache } from '../engine/guild/deploy.js';
import { entries, query, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { DEPLOY_BACKOFF_MS, DEPLOY_CONFIRM_MS, DEPLOY_WATCH_MS, readDeploy, resetDeployWatch, watchDeploys, watchedMerges } from '../engine/market/deploy-watch.js';
import { acceptProposed, inspectCommand, listJobs } from '../engine/market/jobs.js';
import { replay } from '../engine/market/replay.js';
import { reputation, resolvedBids } from '../engine/market/reputation.js';
import { createScheduler } from '../engine/market/runs.js';
import { layJobFloors } from '../engine/market/ship.js';
import { balances, installTreasury } from '../engine/market/treasury.js';
import { earnedFloors, F1_LESSON, getRepo, repoLessons } from '../engine/repos.js';
import { rowsFor } from '../engine/school/datasets.js';
import { installDecisions } from '../engine/school/decisions.js';
import { mayAct } from '../engine/school/autonomy.js';
import { workKind } from '../shared/school-rules.js';
import type { Bid, Job, Run } from '../shared/types.js';
import { addAgent, checks, FULL, git, makeRepo, MIN, setUp, tearDown, tempDir, write } from './guild-fixtures.js';

const TOWER = `${FULL}#founding`;
const INSPECT = 'npx vercel inspect dpl_8kQpZ3wXy2 --logs';
const FAILED_SAYS = `Deployment has failed. Run this Vercel CLI command: ${INSPECT}`;
const TITLE = 'Add a baseline test and build harness';
const T0 = Date.now();

interface FakeDeployment {
  id: number;
  sha: string;
  environment: string;
  state: string;
  description: string;
  created_at: string;
  creator: string;
}

let ghCalls: string[][] = [];
let deployments: FakeDeployment[] = [];
let nextId = 1;

/** A deployment GitHub lists, `ago` before T0, made by Vercel unless `creator` says otherwise. */
function deploy(sha: string, state: string, o: { ago?: number; environment?: string; creator?: string; description?: string } = {}): FakeDeployment {
  const d = { id: nextId++, sha, environment: o.environment ?? 'Production', state, description: o.description ?? (state === 'success' ? 'Deployment has completed' : FAILED_SAYS), created_at: new Date(T0 - (o.ago ?? 0)).toISOString(), creator: o.creator ?? 'vercel[bot]' };
  deployments.push(d);
  return d;
}

const fakeGh: Runner = async (cmd, args, opts) => {
  if (cmd !== 'gh') return realRunner(cmd, args, opts);
  ghCalls.push(args);
  const st = args[0] === 'api' ? /^repos\/[^/]+\/[^/]+\/deployments\/(\d+)\/statuses/.exec(args[1] ?? '') : null;
  if (st) {
    const d = deployments.find((x) => x.id === Number(st[1]));
    return { stdout: JSON.stringify(d ? [{ state: d.state, description: d.description, target_url: `https://vercel.com/acme/widgets/${d.id}` }] : []), stderr: '', code: 0 };
  }
  const list = args[0] === 'api' ? /^repos\/[^/]+\/[^/]+\/deployments\?(?:sha=([0-9a-f]{40})&)?per_page=(\d+)/.exec(args[1] ?? '') : null;
  if (list) {
    const rows = deployments.filter((d) => !list[1] || d.sha === list[1]).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Number(list[2]));
    return { stdout: JSON.stringify(rows.map((d) => ({ id: d.id, sha: d.sha, environment: d.environment, created_at: d.created_at, creator: { login: d.creator } }))), stderr: '', code: 0 };
  }
  return { stdout: '[]', stderr: '', code: 0 };
};

let uninstall: Array<() => void> = [];
beforeEach(() => {
  setUp('deploy-watch');
  ghCalls = [];
  deployments = [];
  resetDeployWatch();
  resetDeployCache();
  setRunner(fakeGh);
});
afterEach(async () => {
  for (const u of uninstall) u();
  uninstall = [];
  setRunner(realRunner);
  await tearDown();
});

/**
 * F1PixelCup: a static site with a .vercelignore that leaves tools/ out, then
 * the harness job's merge on top, whose build script needs tools/. Returns
 * the base commit and the merge.
 */
function f1(o: { pushMode?: boolean } = {}) {
  const repo = makeRepo(checks({ build: 'node -e 0' }), {
    'package.json': JSON.stringify({ name: 'f1', scripts: {} }),
    '.vercelignore': 'tools/\n',
    'index.html': '<p>F1</p>\n',
  });
  if (o.pushMode) openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify({ ...repo, pushMode: true }), FULL);
  const base = git(mirrorDir(FULL), 'rev-parse', 'main');
  const work = join(tempDir, 'work', FULL.replace('/', '__'));
  write(work, 'package.json', JSON.stringify({ name: 'f1', scripts: { build: 'node tools/build.js' } }));
  write(work, 'tools/build.js', "console.log('built');\n");
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'harness');
  git(mirrorDir(FULL), 'fetch', '-q', 'origin', '+refs/heads/*:refs/heads/*');
  return { repo, base, sha: git(mirrorDir(FULL), 'rev-parse', 'main') };
}

let n = 0;
/** A city job that merged at `sha` `agoMs` before T0, paid its advance and pay (price 20) through the treasury, its floor lit. */
function mergedCityJob(sha: string, agoMs = MIN, o: Partial<Run> = {}): { job: Job; run: Run } {
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  const id = `job-dw${n++}`;
  const runId = `run-${id}`;
  const bid: Bid = { id: `bid-${id}`, jobId: id, firmId: worker.firmId, agentId: worker.id, plan: 'do it', price: 20, confidence: 0.8, calibrated: 0.7, appraisal: null, ev: 10, cost: 3, at: new Date(T0 - 2 * agoMs).toISOString() };
  const job: Job = {
    id, repo: FULL, source: 'harness', issue: null, url: null, title: TITLE, body: '', scope: ['**'], acceptance: [], tier: 'normal', value: 60,
    status: 'merged', attempts: 0, postedAt: new Date(T0 - 3 * agoMs).toISOString(), bidsCloseAt: null, awardedBid: bid.id, runId, floorId: null,
    closedAt: new Date(T0 - agoMs).toISOString(), excludedFirms: [], haltedFrom: null,
  };
  const run: Run = {
    id: runId, jobId: id, bidId: bid.id, agentId: worker.id, firmId: worker.firmId, repo: FULL, model: worker.model, branch: `palimpsest/${id}`, dir: null,
    baseSha: null, headSha: sha, stage: 'done', outcome: 'merged', endedReason: null,
    progress: { toolCalls: 0, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 },
    startedAt: new Date(T0 - 2 * agoMs).toISOString(), endedAt: new Date(T0 - agoMs).toISOString(), prNumber: 1, prUrl: null, mergeSha: sha, inspectionId: null, scar: false, unattended: false,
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
const clawbacks = () => (openDb().prepare("SELECT COUNT(*) AS n FROM credits WHERE kind = 'clawback'").get() as { n: number }).n;
const fixJobs = () => listJobs({ repo: FULL, source: 'deploy-fix' });

/** Reads on the watch's own pace from `from`, every half minute, up to `until`. */
async function tickUntil(from: number, until: number): Promise<void> {
  for (let t = from; t <= until; t += 30_000) await watchDeploys(t);
}

test('a merge that broke a passing deploy: confirmed after 3 minutes, then ledger, scar, clawback, reputation, durability, fix job and lesson', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { job, run } = mergedCityJob(sha);
  const firm = run.firmId;
  assert.equal(balances()[firm] - 300, 20, 'the firm was paid its advance and the rest: its price');
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'failure');

  assert.equal(await readDeploy(run, T0), 'failing', 'the first sight of a failure is not acted on');
  assert.equal(kinds('deploy.failed').length, 0);
  await watchDeploys(T0 + MIN);
  assert.equal(kinds('deploy.failed').length, 0, 'not before 3 minutes have passed');
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);

  const [failed] = kinds('deploy.failed');
  assert.ok(failed, 'deploy.failed recorded');
  const d = failed.data as Record<string, unknown>;
  assert.deepEqual({ repo: d.repo, sha: d.sha, runId: d.runId, jobId: d.jobId, description: d.description, blamed: d.blamed }, { repo: FULL, sha, runId: run.id, jobId: job.id, description: FAILED_SAYS, blamed: true });
  assert.deepEqual(d.previous, { sha: base, state: 'success' });

  const scar = earnedFloors(TOWER).find((f) => f.id === `${FULL}#deploy-scar-${run.id}`);
  assert.equal(scar?.earned?.state, 'scar');
  assert.equal(scar?.title, `Deploy failed: ${TITLE}`);

  const back = openDb().prepare("SELECT amount, json FROM credits WHERE kind = 'clawback'").all() as Array<{ amount: number; json: string }>;
  assert.equal(back.length, 1);
  assert.equal(back[0].amount, 20);
  assert.equal(JSON.parse(back[0].json).reason, 'deploy failed');
  assert.equal(balances()[firm], 300);

  assert.equal(resolvedBids().find((x) => x.jobId === job.id)?.reverted, true);
  assert.equal(reputation(firm).durability, 0);
  assert.ok(rowsFor('durability', T0 + 10 * MIN).some((row) => row.id === run.id && row.y === 0), 'a durability row labelled 0');

  const [fix] = fixJobs();
  assert.equal(fix.status, 'proposed');
  assert.equal(fix.tier, 'high');
  assert.equal(fix.title, `The deploy failed after ${TITLE}: fix it`);
  assert.ok(fix.body.includes(FAILED_SAYS));
  assert.ok(fix.body.includes(`\`${INSPECT}\``));
  assert.doesNotMatch(fix.body.replace(INSPECT, ''), /\u2014|\u2013|\s--\s|\p{Extended_Pictographic}/u);

  assert.deepEqual(repoLessons(FULL).map((l) => l.text), [F1_LESSON]);

  // Later ticks change nothing more, and read GitHub no more for this merge.
  const calls = ghCalls.length;
  await tickUntil(T0 + DEPLOY_CONFIRM_MS + 30_000, T0 + 10 * MIN);
  assert.equal(kinds('deploy.failed').length, 1);
  assert.equal(ghCalls.length, calls);
  assert.equal(fixJobs().length, 1);
  assert.equal(clawbacks(), 1);
  assert.equal(earnedFloors(TOWER).filter((f) => f.id.includes('deploy-scar')).length, 1);
  assert.equal(replay(entries()).unknown.length, 0);
});

test('a redeploy that passes inside the 3 minutes clears the failure: deploy.ok, and nothing taken back', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'error', { ago: MIN });
  assert.equal(await readDeploy(run, T0), 'failing');
  deploy(sha, 'success');
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  assert.equal(kinds('deploy.ok').length, 1);
  assert.equal(kinds('deploy.failed').length, 0);
  assert.equal(clawbacks(), 0);
});

test('a deploy already failing before the merge blames no one: no scar, no clawback, no lesson, but the fix job is proposed', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { job, run } = mergedCityJob(sha);
  deploy(base, 'failure', { ago: 30 * MIN });
  deploy(sha, 'failure');
  await readDeploy(run, T0);
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  const [failed] = kinds('deploy.failed');
  assert.equal((failed.data as { blamed: boolean }).blamed, false);
  assert.equal(clawbacks(), 0);
  assert.equal(earnedFloors(TOWER).some((f) => f.id.includes('deploy-scar')), false);
  assert.deepEqual(repoLessons(FULL), []);
  assert.equal(resolvedBids().find((x) => x.jobId === job.id)?.reverted, false);
  assert.equal(rowsFor('durability', T0 + 10 * MIN).some((row) => row.id === run.id), false, 'no row yet: it did not break');
  assert.equal(fixJobs().length, 1);
});

test('only Production deployments Vercel made count: a GitHub Actions or preview failure decides nothing', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'failure', { creator: 'github-actions[bot]' });
  deploy(sha, 'failure', { environment: 'Preview', ago: 1000 });
  assert.equal(await readDeploy(run, T0), 'none');
  await tickUntil(T0, T0 + 10 * MIN);
  assert.equal(kinds('deploy.failed').length, 0);
  // Statuses are read only of a Vercel Production deployment, never of the others.
  assert.equal(ghCalls.filter((a) => /\/statuses/.test(a[1] ?? '')).length, 0);
});

test('reads back off while nothing has ended: 1, 2, then every 4 minutes, each a list and at most one status', async () => {
  const { sha } = f1();
  mergedCityJob(sha, 0);
  await tickUntil(T0, T0 + DEPLOY_WATCH_MS);
  const lists = ghCalls.filter((a) => /deployments\?sha=/.test(a[1] ?? '')).length;
  // At T0, +1, +3, +7, +11, +15, +19 minutes.
  assert.equal(lists, 7);
  assert.deepEqual(DEPLOY_BACKOFF_MS, [MIN, 2 * MIN, 4 * MIN]);
  // A pending deploy reads its one status, and is still paced.
  ghCalls = [];
  resetDeployWatch();
  deploy(sha, 'in_progress');
  await tickUntil(T0, T0 + 3 * MIN);
  assert.equal(ghCalls.filter((a) => /\/statuses/.test(a[1] ?? '')).length, 3);
});

test('a repo that does not deploy to Vercel is not read, and GitHub is asked about it once', async () => {
  // No Vercel files, and GitHub lists no Vercel deployment.
  makeRepo(checks(), { 'index.html': '<p>x</p>\n' });
  const sha = git(mirrorDir(FULL), 'rev-parse', 'main');
  deploy(sha, 'failure', { creator: 'someone' });
  mergedCityJob(sha);
  await tickUntil(T0, T0 + 10 * MIN);
  assert.equal(ghCalls.filter((a) => /deployments\?sha=/.test(a[1] ?? '')).length, 0);
  assert.equal(ghCalls.filter((a) => /deployments\?per_page=/.test(a[1] ?? '')).length, 1, 'GitHub asked once, then cached');
});

test("his own merges, a merge past its window, and one merged with someone else's changes are never read", async () => {
  const f = f1();
  deploy(f.sha, 'failure');
  // His own commit: no run names it, so nothing is read.
  await watchDeploys(T0);
  assert.equal(ghCalls.length, 0);
  mergedCityJob(f.sha, DEPLOY_WATCH_MS + MIN);
  mergedCityJob(f.sha, MIN, { mergedWithChanges: { headRefOid: null, baseRefName: 'main', mergeSha: f.sha } });
  await tickUntil(T0, T0 + 5 * MIN);
  assert.equal(ghCalls.length, 0);
  assert.equal(getRepo(FULL)?.lessons, undefined);
});

test('the fix job has its own source: the school never decides on it, and no grant can accept it', async () => {
  uninstall.push(installTreasury(), installDecisions());
  const { base, sha } = f1({ pushMode: false });
  const { run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'failure');
  await readDeploy(run, T0);
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  const [fix] = fixJobs();
  assert.equal(fix.source, 'deploy-fix');
  assert.ok(!workKind(fix, null).startsWith('propose:'), 'never a proposal kind, so no propose grant reaches it');
  assert.equal(query({ kind: 'master.predicted', jobId: fix.id }).length, 0);
  acceptProposed(fix.id);
  assert.equal(query({ kind: 'decision.resolved', jobId: fix.id }).length, 0, 'his accept is no decision the Institute learns');
  // Nor may any merge grant merge its PR: he merges it himself.
  for (const kind of ['merge:high', 'propose:readme-gap'] as const) {
    const said = await mayAct(kind, FULL, fix.id);
    assert.equal(said.ok, false);
    assert.match(said.reason ?? '', /fixes a failed deploy: you accept and merge it yourself/);
  }
});

test('in push mode the fix job opens at once', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1({ pushMode: true });
  const { run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'error');
  await readDeploy(run, T0);
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  assert.equal(fixJobs()[0]?.status, 'open');
});

test('a clawback that could not be made is made on a later tick', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { job, run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'failure');
  // The pay is not yet booked when the failure is read: only the advance comes back.
  openDb().prepare("DELETE FROM credits WHERE kind = 'pay'").run();
  await readDeploy(run, T0);
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  assert.equal(clawbacks(), 1);
  // The pay lands later; the next tick takes it back too, once.
  openDb().prepare("INSERT INTO credits (at, firm_id, run_id, kind, amount, json) VALUES (?, ?, ?, 'pay', 10, ?)").run(new Date().toISOString(), run.firmId, run.id, JSON.stringify({ jobId: job.id }));
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS + MIN);
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS + 2 * MIN);
  const amounts = (openDb().prepare("SELECT amount FROM credits WHERE kind = 'clawback' ORDER BY id").all() as Array<{ amount: number }>).map((r) => r.amount);
  assert.deepEqual(amounts, [10, 10]);
});

test('a successful production deploy records deploy.ok and ends the watch', async () => {
  const { sha } = f1();
  const { run } = mergedCityJob(sha);
  deploy(sha, 'success');
  assert.equal(await readDeploy(run, T0), 'ok');
  assert.equal(kinds('deploy.ok').length, 1);
  assert.equal(watchedMerges(T0).length, 0);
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
});

test('a redeploy that fails stands its own 3 minutes before the city acts', async () => {
  uninstall.push(installTreasury());
  const { base, sha } = f1();
  const { run } = mergedCityJob(sha);
  deploy(base, 'success', { ago: 30 * MIN });
  deploy(sha, 'failure', { ago: MIN });
  assert.equal(await readDeploy(run, T0), 'failing');
  // Vercel redeploys the same sha, and that fails too.
  deploy(sha, 'failure');
  await watchDeploys(T0 + DEPLOY_CONFIRM_MS);
  assert.equal(kinds('deploy.failed').length, 0, 'the redeploy was first seen just now');
  await watchDeploys(T0 + 2 * DEPLOY_CONFIRM_MS);
  assert.equal(kinds('deploy.failed').length, 1);
});

test("a deployment counts as Vercel's only when its creator is exactly Vercel's app", async () => {
  const { isVercelDeployment } = await import('../engine/github.js');
  assert.equal(isVercelDeployment({ creator: 'vercel[bot]' }), true);
  assert.equal(isVercelDeployment({ creator: 'vercel' }), true);
  assert.equal(isVercelDeployment({ creator: 'vercel-x' }), false);
  assert.equal(isVercelDeployment({ creator: 'not-vercel[bot]' }), false);
  assert.equal(isVercelDeployment({ creator: null }), false);
});
