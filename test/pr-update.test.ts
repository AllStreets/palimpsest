/**
 * Keeping a waiting PR mergeable (Dec 3, pr-update.ts). A run's PR branch
 * lives in a temp bare mirror (real git, rule 5); the default branch moves
 * there under it, as a merge on GitHub would. Every model call is the fake
 * provider (rule 6), the push is a stand-in the test reads, the sandbox is
 * off on a temp home (rule 7) and the scheduler ticks on an injected clock.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { paths } from '../engine/home.js';
import { entries, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { noteSseClients, resetBudget } from '../engine/market/budget.js';
import { fakeDefaults, fakeProvider, type FakeScript } from '../engine/market/fake-provider.js';
import { openBidding, tierRecord } from '../engine/market/bids.js';
import { job, postManualJob, settleJobEffects, transition } from '../engine/market/jobs.js';
import type { WorkInput } from '../engine/market/provider.js';
import { resetProviders, setProvider } from '../engine/market/providers.js';
import { noteMainMoved, noteMergeable, refreshesDue, UPDATE_RETRY_MS, UPDATE_SETTLE_MS, resetPrUpdate } from '../engine/market/pr-update.js';
import { verifyReplay } from '../engine/market/replay.js';
import { liveRunIds, listRuns, resetRuns, run as storedRun, settleRuns, type SchedulerDeps } from '../engine/market/runs.js';
import { emptyChecks } from '../engine/guild/checks.js';
import { earnedFloors } from '../engine/repos.js';
import { itemReadouts } from '../app/src/ui/brief-words.js';
import { jobReadouts } from '../app/src/ui/jobs-words.js';
import { prUpdateSentence } from '../app/src/ui/detail.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Agent, Bid, BriefItem, Firm, Inspection, Job, Repo, Run } from '../shared/types.js';
import { createScheduler } from './quiet-scheduler.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 3, 14, 0, 0).getTime();
const FULL = 'acme/ember';

let tempDir: string;
let clock = NOW;
const saved: Record<string, string | undefined> = {};
const ENV = ['PALIMPSEST_HOME', 'PALIMPSEST_CLAUDE_PROJECTS', 'PALIMPSEST_TEST_PROJECTS', 'PALIMPSEST_SANDBOX'];

const GIT_ENV = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-refresh-test-'));
  process.env.PALIMPSEST_HOME = join(tempDir, 'home');
  process.env.PALIMPSEST_CLAUDE_PROJECTS = join(tempDir, 'projects');
  process.env.PALIMPSEST_TEST_PROJECTS = '1';
  process.env.PALIMPSEST_SANDBOX = 'off';
  mkdirSync(join(tempDir, 'projects'), { recursive: true });
  clock = NOW;
  resetRuns();
  resetBudget();
  resetProviders();
  resetPrUpdate();
  noteSseClients(1, NOW - MIN);
  writeFileSync(
    join(paths().usage, 'latest.json'),
    JSON.stringify({
      at: Math.floor(NOW / 1000),
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + HOUR) / 1000) },
        seven_day: { used_percentage: 10, resets_at: Math.floor((NOW + 72 * HOUR) / 1000) },
      },
    }),
  );
});

afterEach(async () => {
  await settleRuns();
  resetRuns();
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

function makeRepo(over: Partial<Repo> = {}): Repo {
  const repo: Repo = {
    fullName: FULL,
    private: false,
    defaultBranch: 'main',
    language: 'JavaScript',
    description: null,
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
    checks: { ...emptyChecks(), test: 'true' },
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  const work = join(tempDir, 'work');
  mkdirSync(join(work, 'js'), { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'ember\n');
  writeFileSync(join(work, 'js', 'navigate.js'), 'export const route = "home";\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'first');
  git(tempDir, 'clone', '-q', '--bare', work, mirrorDir(FULL));
  return repo;
}

function addAgent(id: string, firmId: string): Agent {
  const f: Firm = { id: firmId, name: firmId, root: 'roman', motto: '', slot: 101, balance: 300, status: 'active', negativeSince: null, bankruptAt: null, createdAt: '2026-11-01T00:00:00.000Z' };
  openDb().prepare('INSERT OR REPLACE INTO firms (id, json) VALUES (?, ?)').run(f.id, JSON.stringify(f));
  const a: Agent = {
    id,
    firmId,
    name: `Agent ${id}`,
    model: 'claude:sonnet',
    persona: `${id} builds carefully.`,
    temperament: 'careful',
    instructions: 'Do good work.',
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
  };
  openDb().prepare('INSERT OR REPLACE INTO agents (id, firm_id, json) VALUES (?, ?, ?)').run(a.id, a.firmId, JSON.stringify(a));
  return a;
}

function awarded(a: Agent, o: { source?: Job['source'] } = {}): { job: Job; bid: Bid } {
  let posted = postManualJob({ repo: FULL, title: 'Route the navigation', body: 'Change `js/navigate.js` so the route is "work".', tier: 'normal' });
  if (o.source) {
    openDb().prepare('UPDATE jobs SET json = json_set(json, ?, ?) WHERE id = ?').run('$.source', o.source, posted.id);
    posted = job(posted.id) as Job;
  }
  const open = openBidding(posted, NOW);
  const bid: Bid = { id: `bid-${a.id}-${posted.id}`, jobId: posted.id, firmId: a.firmId, agentId: a.id, plan: '1. Change the route.', price: 20, confidence: 0.8, calibrated: 0.68, appraisal: null, ev: 20, cost: 3, at: new Date(NOW).toISOString() };
  openDb().prepare('INSERT INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, bid.jobId, JSON.stringify({ round: open.bidsCloseAt, bid }));
  record('job.awarded', { jobId: posted.id, tier: posted.tier, considered: [bid], satOut: [], chosen: bid, why: 'test', at: new Date(NOW).toISOString(), coolOffUntil: null });
  return { job: transition(open, 'awarded', { awardedBid: bid.id }), bid };
}

const passed = (r: Run, ok = true): Inspection => ({
  id: `insp-${r.id}-${r.headSha?.slice(0, 7)}`,
  runId: r.id,
  jobId: r.jobId,
  repo: r.repo,
  reviewerAgentId: null,
  reviewerFirmId: null,
  checks: [],
  passed: ok,
  pushable: false,
  design: null,
  cost: 0,
  at: new Date(clock).toISOString(),
});

type Pushed = { run: Run; previousHead: string; mainTip: string; parents: string[]; tree: Record<string, string> };

function deps(o: { inspectOk?: boolean; pushFails?: string } = {}): { deps: SchedulerDeps; inspected: Run[]; pushed: Pushed[] } {
  const inspected: Run[] = [];
  const pushed: Pushed[] = [];
  const d: SchedulerDeps = {
    now: () => clock,
    installDeps: async () => ({ name: 'install', status: 'skipped', detail: 'Nothing to install.', durationMs: 0, logPath: null, testsRun: null }),
    inspect: async (r) => {
      inspected.push(r);
      return passed(r, o.inspectOk ?? true);
    },
    // The first ship: the PR branch goes up to the mirror (GitHub's stand-in) at the inspected head.
    ship: async (r, j) => {
      git(r.dir as string, 'push', '-q', mirrorDir(FULL), `${r.headSha}:refs/heads/${r.branch}`);
      record('pr.opened', { runId: r.id, jobId: j.id, repo: r.repo, number: 5, url: `https://github.com/${FULL}/pull/5`, branch: r.branch, headSha: r.headSha, at: new Date(clock).toISOString() });
      transition(j, 'waiting');
      return { ...r, stage: 'waiting', prNumber: 5, prUrl: `https://github.com/${FULL}/pull/5` };
    },
    // A refresh's push: what the merge commit is, then the mirror's PR branch moved to it as a fast-forward.
    refreshPush: async (r, _repo, p) => {
      if (o.pushFails) throw new Error(o.pushFails);
      const dir = r.dir as string;
      const parents = git(dir, 'rev-list', '--parents', '-n', '1', r.headSha as string).split(' ').slice(1);
      const tree: Record<string, string> = {};
      for (const f of ['README.md', 'js/navigate.js', 'ok.txt']) {
        const s = spawnSync('git', ['show', `${r.headSha}:${f}`], { cwd: dir, env: GIT_ENV, encoding: 'utf8' });
        if (s.status === 0) tree[f] = s.stdout;
      }
      pushed.push({ run: r, previousHead: p.previousHead, mainTip: p.mainTip, parents, tree });
      git(dir, 'push', '-q', mirrorDir(FULL), `${r.headSha}:refs/heads/${r.branch}`);
    },
    pollJobs: async () => [],
    quiet: async () => {},
    reap: async () => [],
    preflight: async () => null,
    sync: async () => {},
    watchMs: 0,
  };
  return { deps: d, inspected, pushed };
}

const works: WorkInput[] = [];
function useWork(refreshWork: (i: WorkInput) => void): void {
  const work: FakeScript['work'] = async (i) => {
    works.push(i);
    if (/^Rebuild against main/.test(i.job.body)) refreshWork(i);
    else writeFileSync(join(i.dir, 'js', 'navigate.js'), 'export const route = "work";\n');
    return { summary: 'done', usage: { weightedTokens: 10, seconds: 1, usd: 0, credits: 0.5 }, ended: 'finished', reason: null };
  };
  for (const kind of ['claude', 'ollama', 'anthropic'] as const) setProvider(kind, fakeProvider({ work }));
}

/** A merge on GitHub moves main: `files` written on top of it. Returns the new tip. */
function moveMain(files: Record<string, string>): string {
  const w = join(tempDir, `elsewhere-${Object.keys(files).length}-${Math.random().toString(36).slice(2, 8)}`);
  git(tempDir, 'clone', '-q', mirrorDir(FULL), w);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(w, f), text);
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'another firm merged');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  return git(w, 'rev-parse', 'HEAD');
}

async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const kinds = (k: string) => entries().filter((e) => e.kind === k).map((e) => e.data as Record<string, unknown>);

/** A job taken through its run to a PR waiting on him; the run as it waits. */
async function waitingPr(d: SchedulerDeps, o: { source?: Job['source'] } = {}): Promise<{ run: Run; job: Job; s: ReturnType<typeof createScheduler> }> {
  const a = addAgent('w1', 'quickset');
  const { job: j } = awarded(a, o);
  const s = createScheduler(d);
  await s.tick();
  await s.idle();
  const [r] = listRuns({ jobId: j.id });
  assert.equal(r?.stage, 'waiting');
  return { run: r, job: job(j.id) as Job, s };
}

/** Marks the PR conflicting at the poll, and moves the clock past the settle. */
function conflicting(r: Run): void {
  noteMergeable(r, 'CONFLICTING', clock);
  clock += UPDATE_SETTLE_MS + 1;
}

// ---------------------------------------------------------------- tests

test('GitHub saying CONFLICTING marks the waiting PR once; MERGEABLE clears it; UNKNOWN changes nothing', async () => {
  makeRepo();
  useWork(() => {});
  const { run: r } = await waitingPr(deps().deps);
  noteMergeable(r, 'UNKNOWN', clock);
  assert.equal(storedRun(r.id)?.refresh ?? null, null);
  noteMergeable(r, 'CONFLICTING', clock);
  noteMergeable(r, 'CONFLICTING', clock + 1000);
  assert.deepEqual(storedRun(r.id)?.refresh, { state: 'updating', since: new Date(clock).toISOString(), failures: 0, lastTriedAt: null, note: null });
  assert.equal(kinds('pr.unmergeable').length, 1, 'one row for the conflict');
  noteMergeable(r, 'MERGEABLE', clock + 2000);
  assert.equal(storedRun(r.id)?.refresh, null);
  assert.equal(kinds('pr.unmergeable').length, 2);
  assert.equal(kinds('pr.unmergeable')[1].cleared, true);
});

test("a dependency PR is left to the dependency refresh: it is never marked", async () => {
  makeRepo();
  useWork(() => {});
  const { run: r } = await waitingPr(deps().deps, { source: 'dependency' });
  noteMergeable(r, 'CONFLICTING', clock);
  assert.equal(storedRun(r.id)?.refresh ?? null, null);
  assert.equal(kinds('pr.unmergeable').length, 0);
});

test('a refresh waits for merges to settle: not before UPDATE_SETTLE_MS from the conflict and from the last merge', async () => {
  makeRepo();
  useWork(() => {});
  const { run: r } = await waitingPr(deps().deps);
  noteMergeable(r, 'CONFLICTING', clock);
  assert.equal(refreshesDue(clock + 1000, new Set()).length, 0, 'just seen');
  noteMainMoved(FULL, clock + MIN);
  assert.equal(refreshesDue(clock + UPDATE_SETTLE_MS + 1, new Set()).length, 0, 'another merge a minute later restarts the wait');
  assert.equal(refreshesDue(clock + MIN + UPDATE_SETTLE_MS + 1, new Set()).length, 1);
  assert.equal(refreshesDue(clock + MIN + UPDATE_SETTLE_MS + 1, new Set([r.id])).length, 0, 'one refresh at a time per PR');
});

test('a clean merge whose checks pass is pushed as a merge commit, with no firm call and the job untouched', async () => {
  makeRepo();
  useWork(() => assert.fail('the firm is not called for a clean merge'));
  const { deps: d, pushed, inspected } = deps();
  const { run: r, job: j, s } = await waitingPr(d);
  const mainTip = moveMain({ 'README.md': 'ember, the city\n' });
  conflicting(r);
  const workCalls = works.length;
  await s.tick();
  await s.idle();

  assert.equal(pushed.length, 1);
  const p = pushed[0];
  assert.deepEqual(p.parents, [r.headSha, mainTip], 'the PR head, then main: never a rebase');
  assert.equal(p.previousHead, r.headSha);
  assert.equal(p.tree['README.md'], 'ember, the city\n', "main's side is in");
  assert.equal(p.tree['js/navigate.js'], 'export const route = "work";\n', "the job's side is in");
  assert.match(git(tempDir, '--git-dir', mirrorDir(FULL), 'log', '-1', '--format=%B', p.run.headSha as string), /Palimpsest-Job: /);
  assert.equal(works.length, workCalls, 'no firm call');
  assert.equal(inspected.length, 1, 'only the first run was inspected');

  const after = storedRun(r.id) as Run;
  assert.equal(after.stage, 'waiting');
  assert.equal(after.outcome, null);
  assert.equal(after.headSha, p.run.headSha, 'the run stands at the merge it pushed');
  assert.equal(after.refresh, null);
  assert.equal(job(j.id)?.status, 'waiting');
  assert.equal(job(j.id)?.attempts, j.attempts);
  const [row] = kinds('pr.updated');
  assert.equal(row.how, 'clean');
  assert.equal(row.headSha, p.run.headSha);
  assert.equal(kinds('pr.update.started').length, 1);
  assert.deepEqual(liveRunIds(), []);
  // The fixture seeds its firm and agent straight into the tables; the run is what the refresh must keep replayable.
  const runDiffs = verifyReplay().diffs.filter((x) => x.startsWith('run ') || x.startsWith('inspection '));
  assert.deepEqual(runDiffs, []);
});

test('a conflict goes back to the firm that built it, is inspected and pushed; no attempt, no scar, no record against it', async () => {
  makeRepo();
  useWork((i) => {
    const text = readFileSync(join(i.dir, 'js', 'navigate.js'), 'utf8');
    assert.match(text, /<<<<<<< /, 'the firm sees the conflict markers');
    writeFileSync(join(i.dir, 'js', 'navigate.js'), 'export const route = "work";\nexport const back = true;\n');
  });
  const { deps: d, pushed, inspected } = deps();
  const { run: r, job: j, s } = await waitingPr(d);
  const before = tierRecord('w1', 'normal');
  const mainTip = moveMain({ 'js/navigate.js': 'export const route = "home";\nexport const back = true;\n', 'README.md': 'ember, the city\n' });
  conflicting(r);
  await s.tick();
  await s.idle();

  const rebuild = works.at(-1) as WorkInput;
  assert.equal(rebuild.agent.id, 'w1', 'the same agent');
  assert.equal(rebuild.runId, r.id, 'on the same run');
  assert.match(rebuild.job.body, /^Rebuild against main\. Your change for this job is open as PR #5/);
  assert.match(rebuild.job.body, /- js\/navigate\.js/);
  assert.match(rebuild.job.body, /both sides keep their intended behaviour/);
  assert.match(rebuild.job.body, /> Change `js\/navigate\.js`/, 'the job as posted, quoted as data');
  assert.deepEqual(rebuild.job.acceptance, j.acceptance, 'the same acceptance');
  assert.ok(rebuild.caps.maxCredits <= 20 * 0.5 * 1.5 + 1e-9, 'the rebuild works under its share of the price');

  assert.equal(inspected.length, 2, 'the rebuild is inspected');
  assert.equal(inspected[1].baseSha, mainTip, 'against main as it is now');
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0].parents, [r.headSha, mainTip]);
  assert.equal(pushed[0].tree['js/navigate.js'], 'export const route = "work";\nexport const back = true;\n');
  assert.equal(pushed[0].tree['README.md'], 'ember, the city\n');

  const after = storedRun(r.id) as Run;
  assert.equal(after.headSha, pushed[0].run.headSha);
  assert.equal(after.inspectionId, `insp-${r.id}-${pushed[0].run.headSha?.slice(0, 7)}`, 'the PR stands on the rebuild inspection');
  assert.equal(after.refresh, null);
  assert.equal(kinds('pr.updated')[0].how, 'conflict');
  assert.equal(job(j.id)?.status, 'waiting');
  assert.equal(job(j.id)?.attempts, j.attempts, 'no attempt spent');
  assert.deepEqual(tierRecord('w1', 'normal'), before, 'nothing on the firm\'s record');
  assert.ok(!earnedFloors(`${FULL}#founding`).some((f) => f.earned?.state === 'scar'), 'no scar');
  assert.equal(listRuns({ jobId: j.id }).length, 1, 'no second run');
  // The fixture seeds its firm and agent straight into the tables; the run is what the refresh must keep replayable.
  const runDiffs = verifyReplay().diffs.filter((x) => x.startsWith('run ') || x.startsWith('inspection '));
  assert.deepEqual(runDiffs, []);
});

test('a clean merge whose checks fail goes to the firm with the failing check, then through inspection', async () => {
  makeRepo({ checks: { ...emptyChecks(), test: 'test -f ok.txt' } });
  useWork((i) => {
    assert.match(i.job.body, /the test failed after the merge/);
    writeFileSync(join(i.dir, 'ok.txt'), 'ok\n');
  });
  const { deps: d, pushed, inspected } = deps();
  // The first run's checks are the inspection stub's; only the refresh runs the repo's test.
  const { run: r, s } = await waitingPr(d);
  moveMain({ 'README.md': 'ember, the city\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  assert.equal(inspected.length, 2);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].tree['ok.txt'], 'ok\n');
  assert.equal(kinds('pr.updated')[0].how, 'checks');
});

test('a rebuild that leaves conflict markers fails; twice, and the row says it needs him; the PR never moves', async () => {
  makeRepo();
  useWork(() => {});
  const { deps: d, pushed } = deps();
  const { run: r, job: j, s } = await waitingPr(d);
  moveMain({ 'js/navigate.js': 'export const route = "elsewhere";\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  let after = storedRun(r.id) as Run;
  assert.equal(pushed.length, 0);
  assert.equal(after.headSha, r.headSha);
  assert.equal(after.inspectionId, r.inspectionId);
  assert.equal(after.refresh?.state, 'updating');
  assert.equal(after.refresh?.failures, 1);
  assert.match(after.refresh?.note ?? '', /conflict markers in js\/navigate\.js/);
  const [failed] = kinds('pr.update.failed');
  assert.equal(failed.counted, true);
  assert.equal(failed.needsYou, false);

  // Not again until UPDATE_RETRY_MS has passed.
  await s.tick();
  await s.idle();
  assert.equal(kinds('pr.update.failed').length, 1);
  clock += UPDATE_RETRY_MS + 1;
  await s.tick();
  await s.idle();
  after = storedRun(r.id) as Run;
  assert.equal(after.refresh?.state, 'needs-you');
  assert.equal(after.refresh?.failures, 2);
  assert.equal(kinds('pr.update.failed')[1].needsYou, true);
  assert.equal(job(j.id)?.status, 'waiting');
  assert.equal(job(j.id)?.attempts, j.attempts);

  // Once it needs him, the city leaves it alone.
  clock += UPDATE_RETRY_MS + 1;
  await s.tick();
  await s.idle();
  assert.equal(kinds('pr.update.started').length, 2);
  // The fixture seeds its firm and agent straight into the tables; the run is what the refresh must keep replayable.
  const runDiffs = verifyReplay().diffs.filter((x) => x.startsWith('run ') || x.startsWith('inspection '));
  assert.deepEqual(runDiffs, []);
});

test("a rebuild that drops main's side (an aborted merge) is refused", async () => {
  makeRepo();
  useWork((i) => {
    // As if the agent ran `git merge --abort` and kept only its own side.
    spawnSync('git', ['merge', '--abort'], { cwd: i.dir, env: GIT_ENV });
  });
  const { deps: d, pushed } = deps();
  const { run: r, s } = await waitingPr(d);
  moveMain({ 'js/navigate.js': 'export const route = "elsewhere";\n', 'README.md': 'ember, the city\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  assert.equal(pushed.length, 0);
  assert.match(storedRun(r.id)?.refresh?.note ?? '', /dropped what main changed in README\.md/);
});

test('a rebuild that fails inspection is a failed refresh, with no scar and the old inspection kept', async () => {
  makeRepo();
  useWork((i) => writeFileSync(join(i.dir, 'js', 'navigate.js'), 'export const route = "work";\n'));
  const opts = { inspectOk: true };
  const { deps: d, pushed } = deps(opts);
  const { run: r, s } = await waitingPr(d);
  opts.inspectOk = false;
  moveMain({ 'js/navigate.js': 'export const route = "elsewhere";\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  const after = storedRun(r.id) as Run;
  assert.equal(pushed.length, 0);
  assert.equal(after.inspectionId, r.inspectionId);
  assert.match(after.refresh?.note ?? '', /failed inspection/);
  assert.ok(!earnedFloors(`${FULL}#founding`).some((f) => f.earned?.state === 'scar'));
});

test("a PR branch with someone else's commits is handed to him at once", async () => {
  makeRepo();
  useWork(() => assert.fail('no rebuild'));
  const { deps: d, pushed } = deps();
  const { run: r, s } = await waitingPr(d);
  const w = join(tempDir, 'his');
  git(tempDir, 'clone', '-q', '-b', r.branch, mirrorDir(FULL), w);
  writeFileSync(join(w, 'his.txt'), 'his\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'his own fix');
  git(w, 'push', '-q', 'origin', `HEAD:${r.branch}`);
  moveMain({ 'js/navigate.js': 'export const route = "elsewhere";\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  const after = storedRun(r.id) as Run;
  assert.equal(pushed.length, 0);
  assert.equal(after.refresh?.state, 'needs-you');
  assert.equal(after.refresh?.failures, 1);
  assert.match(after.refresh?.note ?? '', /commits the city did not make/);
});

test('a push that does not land leaves the PR as it was', async () => {
  makeRepo();
  useWork(() => assert.fail('no rebuild'));
  const { deps: d } = deps({ pushFails: 'GitHub refused it, so the branch moved or is protected' });
  const { run: r, s } = await waitingPr(d);
  moveMain({ 'README.md': 'ember, the city\n' });
  conflicting(r);
  await s.tick();
  await s.idle();
  const after = storedRun(r.id) as Run;
  assert.equal(after.headSha, r.headSha);
  assert.equal(after.refresh?.failures, 1);
  assert.match(after.refresh?.note ?? '', /the push of the merge did not land/);
});

test('the Brief and the Jobs row say it plainly and offer no merge while the city updates it', async () => {
  makeRepo();
  useWork(() => {});
  const { run: r } = await waitingPr(deps().deps);
  const rowOf = () => briefData(clock).sections.waiting.find((i: BriefItem) => i.id === `pr:${r.id}`) as BriefItem;
  assert.ok(rowOf().actions.includes('open-pr'));
  noteMergeable(r, 'CONFLICTING', clock);
  let row = rowOf();
  assert.match(row.text, /Out of date with main; the city is updating it\./);
  assert.ok(!row.actions.includes('open-pr'), 'no way to merge it while it updates');
  assert.deepEqual(row.figures, { kind: 'pr', pr: 5, refresh: 'updating' });
  assert.ok(itemReadouts(row, { firm: (id: string) => id, agent: (id: string) => id } as never).some((x) => x.v === 'updating'));
  assert.doesNotMatch(row.text, /—|--/);

  openDb().prepare('UPDATE runs SET json = json_set(json, ?, ?) WHERE id = ?').run('$.refresh.state', 'needs-you', r.id);
  row = rowOf();
  assert.match(row.text, /It conflicts with main and the city could not update it after 2 tries: it needs you\./);
  assert.ok(row.actions.includes('open-pr'));
  assert.ok(itemReadouts(row, { firm: (id: string) => id, agent: (id: string) => id } as never).some((x) => x.v === 'needs you' && x.tone === 'fail'));
  assert.doesNotMatch(row.text, /—|--/);

  const jr = (refresh: Run['refresh']) =>
    jobReadouts(job(r.jobId) as Job, { round: null, bids: [], satOut: [], runs: [{ ...(storedRun(r.id) as Run), refresh }] } as never, { firm: (id: string) => id, agent: (id: string) => id }, clock).map((x) => x.v);
  assert.ok(jr({ state: 'updating', since: '', failures: 0, lastTriedAt: null, note: null }).includes('updating'));
  assert.ok(jr({ state: 'needs-you', since: '', failures: 2, lastTriedAt: null, note: null }).includes('needs you'));
  assert.ok(jr(null).includes('review'));
});

test("the ledger trail says each step plainly, with no dashes", () => {
  const row = (kind: string, data: Record<string, unknown>) => ({ id: 1, at: '2026-12-03T14:00:00', kind, data }) as never;
  const said = [
    prUpdateSentence(row('pr.unmergeable', { pr: 5 })),
    prUpdateSentence(row('pr.unmergeable', { pr: 5, cleared: true })),
    prUpdateSentence(row('pr.update.started', { pr: 5 })),
    prUpdateSentence(row('pr.updated', { pr: 5, how: 'clean' })),
    prUpdateSentence(row('pr.updated', { pr: 5, how: 'conflict' })),
    prUpdateSentence(row('pr.update.failed', { pr: 5, why: 'the rebuild left conflict markers in js/forge.js', needsYou: true })),
  ];
  assert.equal(said[0], 'Another merge left pull request #5 conflicting with main; the city brings it up to date.');
  assert.equal(said[4], 'The firm that built pull request #5 rebuilt it against main, it passed inspection, and the city pushed the merge.');
  assert.equal(said[5], 'The city could not bring pull request #5 up to date: the rebuild left conflict markers in js/forge.js. It needs you.');
  for (const s of said) assert.doesNotMatch(s, /—|–|--/);
});
