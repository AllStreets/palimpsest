/**
 * Shipping (Task 16). GitHub is two stand-ins: a temp bare repo the mirror
 * was cloned from (real git pushes land there and nowhere else, rule 5) and
 * a fake runner answering every gh call (rule 4). The sandbox is off on a
 * temp home (rule 7); no model is called (rule 6).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { subscribe, type Event } from '../engine/events.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { entries, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { forbidden } from '../engine/market/guard.js';
import { agentTowerId } from '../engine/market/firms.js';
import { openBidding } from '../engine/market/bids.js';
import { job as storedJob, transition } from '../engine/market/jobs.js';
import { fakeProvider } from '../engine/market/fake-provider.js';
import { setProvider } from '../engine/market/providers.js';
import { run as storedRun, startRun } from '../engine/market/runs.js';
import { createScheduler } from './quiet-scheduler.js';
import { followupOf, pollPRs, pushFlags, pushRefresh, pushTarget, resetShipping, revertKind, ship, shipClone, watchReverts, watchRevertsFor, PR_POLL_MS, REVERT_WATCH_MS } from '../engine/market/ship.js';
import { replay } from '../engine/market/replay.js';
// the school's hooks, as the engine installs them through tick.ts
import '../engine/school/decisions.js';
import { createPR, prState } from '../engine/github.js';
import { createShipDir } from '../engine/market/worktree.js';
import { earnedFloors, getRepo } from '../engine/repos.js';
// loading autonomy.ts installs the revert hook the watch calls (ruling 19)
import { grantOf } from '../engine/school/autonomy.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { Bid, CheckResult, Inspection, Job, ModelRef, Repo, RepoChecks, Run } from '../shared/types.js';
import { addAgent, checks, FULL, git, makeRun, postJob, setUp, tearDown, tempDir } from './guild-fixtures.js';

const TOWER = `${FULL}#founding`;
let events: Event[] = [];
let unsubscribe: () => void = () => {};

type GhCall = string[];
let ghCalls: GhCall[] = [];
let gitCalls: string[][] = [];
let prStates = new Map<number, object>();
/** The PR's commits as the REST API lists them (author and committer logins), and who `gh api user` says he is. */
let prCommits = new Map<number, Array<{ sha: string; author: string; committer: string }>>();
let viewer = 'connorevans';
let nextPr = 12;
/** GitHub's check runs and commit statuses on a commit, as `--jq` prints them (tab-separated rows). */
let ciRuns = '';
let ciStatuses = '';
/** main's latest commit on GitHub and its check runs; null: main cannot be read. */
let mainTip: string | null = null;
let mainRuns = '';
/** Runs before a git command reaches real git (to move the stand-in remote under a push). */
let beforeGit: ((args: string[]) => void) | null = null;
/** Answers a git call in place of real git when it returns a result (GitHub refusing a push). */
let gitAnswer: ((args: string[]) => { stdout: string; stderr: string; code: number } | null) | null = null;
/** How GitHub answers `gh pr merge` (default: merged). */
let mergeAnswer: (args: string[]) => { stdout: string; stderr: string; code: number } = () => ({ stdout: '', stderr: '', code: 0 });

const fakeGh: Runner = async (cmd, args, opts) => {
  if (cmd === 'gh') {
    ghCalls.push(args);
    if (args[0] === 'pr' && args[1] === 'create') return { stdout: `https://github.com/${FULL}/pull/${nextPr}\n`, stderr: '', code: 0 };
    const pulls = args[0] === 'api' ? /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/commits/.exec(args[1] ?? '') : null;
    if (pulls) {
      // As `--jq` prints it: one tab-separated line per commit, sha, author login, committer login.
      const rows = prCommits.get(Number(pulls[1])) ?? [];
      return { stdout: rows.map((c) => `${c.sha}\t${c.author}\t${c.committer}\n`).join(''), stderr: '', code: 0 };
    }
    if (args[0] === 'api' && args[1] === `repos/${FULL}/commits/main`) return mainTip ? { stdout: `${mainTip}\n`, stderr: '', code: 0 } : { stdout: '', stderr: 'HTTP 502', code: 1 };
    if (args[0] === 'api' && mainTip && (args[1] ?? '').startsWith(`repos/${FULL}/commits/${mainTip}/check-runs`)) return { stdout: mainRuns, stderr: '', code: 0 };
    if (args[0] === 'api' && /\/commits\/[0-9a-f]{40}\/check-runs/.test(args[1] ?? '')) return { stdout: ciRuns, stderr: '', code: 0 };
    if (args[0] === 'api' && /\/commits\/[0-9a-f]{40}\/status$/.test(args[1] ?? '')) return { stdout: ciStatuses, stderr: '', code: 0 };
    if (args[0] === 'api' && args[1] === 'user') return { stdout: `${viewer}\n`, stderr: '', code: 0 };
    if (args[0] === 'pr' && args[1] === 'view') {
      const s = prStates.get(Number(args[2])) ?? { state: 'OPEN', mergedAt: null, mergeCommit: null, closedAt: null };
      return { stdout: JSON.stringify(s), stderr: '', code: 0 };
    }
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: '[]', stderr: '', code: 0 };
    if (args[0] === 'pr' && args[1] === 'merge') {
      const res = mergeAnswer(args);
      const head = args[args.indexOf('--match-head-commit') + 1];
      if (res.code === 0) prStates.set(Number(args[2]), { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'b'.repeat(40) }, closedAt: new Date().toISOString(), headRefOid: head, baseRefName: 'main' });
      return res;
    }
    if (args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
    return { stdout: '', stderr: `unexpected gh ${args.join(' ')}`, code: 1 };
  }
  if (cmd === 'git') {
    gitCalls.push(args);
    beforeGit?.(args);
    const answer = gitAnswer?.(args);
    if (answer) return answer;
  }
  return realRunner(cmd, args, opts);
};

beforeEach(() => {
  setUp('ship');
  resetShipping();
  ghCalls = [];
  gitCalls = [];
  prStates = new Map();
  prCommits = new Map();
  viewer = 'connorevans';
  nextPr = 12;
  ciRuns = '';
  ciStatuses = '';
  mainTip = null;
  mainRuns = '';
  beforeGit = null;
  gitAnswer = null;
  mergeAnswer = () => ({ stdout: '', stderr: '', code: 0 });
  setRunner(fakeGh);
  events = [];
  unsubscribe = subscribe((e) => events.push(e));
});

afterEach(async () => {
  unsubscribe();
  setRunner(realRunner);
  await tearDown();
});

// ---------------------------------------------------------------- fixtures

/** The stand-in for GitHub: a bare repo; the mirror is cloned from it, as `gh repo clone --bare` would. */
function makeRemoteRepo(c: RepoChecks, over: Partial<Repo> = {}): { repo: Repo; remote: string } {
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
    checks: c,
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  const work = join(tempDir, 'origin-work');
  mkdirSync(work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'widgets\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'first');
  const remote = join(tempDir, 'github', 'acme__widgets.git');
  mkdirSync(join(tempDir, 'github'), { recursive: true });
  git(tempDir, 'clone', '-q', '--bare', work, remote);
  mkdirSync(paths().mirrors, { recursive: true });
  git(tempDir, 'clone', '-q', '--bare', remote, mirrorDir(FULL));
  return { repo, remote };
}

/** Someone else pushes to main on the stand-in remote (a concurrent merge on GitHub). */
function pushElsewhere(remote: string, name: string): string {
  const w = join(tempDir, `elsewhere-${name}`);
  git(tempDir, 'clone', '-q', remote, w);
  writeFileSync(join(w, `${name}.txt`), `${name}\n`);
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', `elsewhere ${name}`);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  return git(w, 'rev-parse', 'HEAD');
}

const pass = (name: CheckResult['name']): CheckResult => ({ name, status: 'pass', detail: name, durationMs: 1, logPath: null, testsRun: null });

function inspectionOf(r: Run, o: { pushable?: boolean; reviewerModel?: ModelRef | null } = {}): Inspection {
  return {
    id: `insp-${r.id}`,
    runId: r.id,
    jobId: r.jobId,
    repo: r.repo,
    reviewerAgentId: 'rev',
    reviewerFirmId: 'meridian',
    reviewerModel: o.reviewerModel === undefined ? 'claude:sonnet' : o.reviewerModel,
    checks: [pass('install'), pass('test'), { ...pass('typecheck'), status: 'skipped' }, { ...pass('lint'), status: 'skipped' }, pass('build'), pass('scope'), pass('review')],
    passed: true,
    pushable: o.pushable ?? true,
    design: null,
    cost: 0,
    at: new Date().toISOString(),
  };
}

/** A job moved to `shipping`, as the runner leaves it when the inspection passed. */
function shippingJob(): Job {
  let j = postJob(['**']);
  for (const to of ['bidding', 'awarded', 'running', 'inspecting', 'shipping'] as const) j = transition(j, to);
  return j;
}

function saveRun(r: Run): void {
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
}

/** A committed run and the inspection's ship clone, ready to ship. */
async function readyRun(c: RepoChecks, over: Partial<Repo> = {}, edit?: (dir: string) => void) {
  const { repo, remote } = makeRemoteRepo(c, over);
  const worker = addAgent('w1', 'quickset', 'claude:sonnet');
  const job = shippingJob();
  const made = await makeRun(repo, job, worker, edit ?? ((dir) => writeFileSync(join(dir, 'widgets.md'), '# widgets\n\nnew\n')));
  const r = { ...made.run, stage: 'shipping' as const };
  saveRun(r);
  await createShipDir(repo, r.id, made.dir, r.branch, r.headSha as string);
  return { repo, remote, job, run: r, dir: made.dir, worker };
}

const ctl = () => new AbortController().signal;

/** git with a fixed committer and author date (a commit that looks old). */
function gitAt(cwd: string, date: string, ...args: string[]): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
/** The ledger with its data readable by key. */
const all = () => entries() as Array<{ kind: string; data: Record<string, unknown> }>;
const kinds = (k: string) => all().filter((e) => e.kind === k);
const remoteRef = (remote: string, ref: string) => {
  try {
    return git(remote, 'rev-parse', '--verify', '-q', ref);
  } catch {
    return '';
  }
};
const pushArgv = () => gitCalls.filter((a) => a.includes('push'));
const noForce = () => {
  for (const a of pushArgv()) {
    for (const w of a) {
      assert.ok(!['-f', '--force', '--force-with-lease', '--force-if-includes', '--mirror'].includes(w), `force flag in ${a.join(' ')}`);
      assert.ok(!/^\+/.test(w), `forced refspec in ${a.join(' ')}`);
    }
  }
};

async function shipPr() {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }));
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  return { ...ready, out };
}

// ---------------------------------------------------------------- tests

test('a PR opened registers one prediction with the merge kind (Phase 4 Task 14)', async () => {
  const { job, out } = await shipPr();
  const rows = kinds('master.predicted').map((e) => e.data as { key: string; kind: string; jobId: string; p: number | null; reason: string | null });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'merge:normal');
  assert.equal(rows[0].key, `merge:normal:${job.id}`);
  assert.equal(rows[0].jobId, job.id);
  // the school is off by default: an abstention, and the PR is open all the same
  assert.equal(rows[0].p, null);
  assert.equal(rows[0].reason, 'the Institute is off');
  assert.equal(out.stage, 'waiting');
});

test('PR mode pushes from the ship clone and lays a waiting floor', async () => {
  const { remote, job, run: r, out } = await shipPr();
  const branch = `palimpsest/${job.id}`;

  assert.equal(remoteRef(remote, `refs/heads/${branch}`), r.headSha, 'the inspected sha, by name');
  assert.notEqual(remoteRef(remote, 'refs/heads/main'), r.headSha, 'main is never touched in PR mode');
  const create = ghCalls.find((a) => a[1] === 'create') as string[];
  assert.ok(create.includes(`--head=${branch}`) && create.includes('--base=main') && create.includes('-R') && create.includes(FULL));
  const body = (create.find((a) => a.startsWith('--body=')) ?? '').slice(7);
  assert.match(body, /## Plan/);
  assert.match(body, /\| Check \| State \| Detail \|/);
  assert.match(body, /\| review \| pass \|/);
  assert.match(body, /## Ledger/);
  assert.doesNotMatch(body, /—| -- /);

  assert.equal(out.stage, 'waiting');
  assert.equal(out.prNumber, 12);
  assert.equal(out.prUrl, `https://github.com/${FULL}/pull/12`);
  assert.equal(storedJob(job.id)?.status, 'waiting');
  assert.equal(storedJob(job.id)?.floorId, `${FULL}#job-${job.id}`);
  assert.equal(kinds('pr.opened').length, 1);

  const [floor] = earnedFloors(TOWER);
  assert.equal(floor.id, `${FULL}#job-${job.id}`);
  assert.equal(floor.kind, 'pr');
  assert.deepEqual(floor.refs, ['#12']);
  assert.equal(floor.founding, false);
  assert.equal(floor.claude, true);
  assert.equal(floor.earned?.state, 'waiting');
  const [mine] = earnedFloors(agentTowerId('w1'));
  assert.equal(mine.id, `agent:w1#job-${job.id}`);
  assert.equal(mine.earned?.state, 'waiting');
  assert.ok(events.some((e) => e.type === 'floor.laid'));

  // The engine's own push: hooks and fsmonitor off, an explicit git dir in the ship clone, never forced.
  const [p] = pushArgv();
  assert.ok(p.includes('core.hooksPath=/dev/null') && p.includes('core.fsmonitor=false'));
  assert.ok(p.some((a) => a.startsWith('--git-dir=') && a.endsWith(join('ship', '.git'))));
  assert.ok(p.includes(`${r.headSha}:refs/heads/${branch}`));
  noForce();
  // Belt and braces: the guard would refuse this very push from any agent.
  assert.ok(forbidden(['git', ...p].join(' '), r.dir as string, paths().runs), 'the guard refuses an agent push');
});

test('the ship clone refuses a run dir whose tip moved after commitAll', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }));
  writeFileSync(join(ready.dir, 'late.txt'), 'late\n');
  git(ready.dir, 'add', '.');
  git(ready.dir, 'commit', '-q', '-m', 'a commit the engine did not make');

  await assert.rejects(shipClone(ready.run), /moved after the engine's commit/);
  await assert.rejects(ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] }), /moved/);
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), '', 'nothing was pushed');
  assert.equal(ghCalls.length, 0);
});

test('a hook planted in the run dir never runs during shipping', async () => {
  const marker = join(tempDir, 'HOOK-RAN');
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const hook = `#!/bin/sh\ntouch '${marker}'\n`;
  for (const dir of [ready.dir, join(paths().runs, ready.run.id, 'ship')]) {
    for (const name of ['pre-push', 'post-checkout', 'reference-transaction', 'pre-commit', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge', 'post-rewrite']) {
      writeFileSync(join(dir, '.git', 'hooks', name), hook);
      chmodSync(join(dir, '.git', 'hooks', name), 0o755);
    }
  }
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged', 'push mode ran: checkout, merge, commit and two pushes');
  assert.equal(existsSync(marker), false, 'no hook ran');
});

test('merged PR lights the floor', async () => {
  const { job, run: r } = await shipPr();
  const t0 = Date.now();
  await pollPRs(t0);
  assert.equal(ghCalls.filter((a) => a[1] === 'view').length, 1);
  assert.equal(storedJob(job.id)?.status, 'waiting', 'still open');

  const mergeSha = 'a'.repeat(40);
  prStates.set(12, { state: 'MERGED', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: mergeSha }, closedAt: '2026-11-10T12:00:00Z', headRefOid: r.headSha, baseRefName: 'main' });
  await pollPRs(t0 + PR_POLL_MS - 1);
  assert.equal(ghCalls.filter((a) => a[1] === 'view').length, 1, 'each PR is asked about at most every five minutes');
  await pollPRs(t0 + PR_POLL_MS);

  assert.equal(kinds('merge.detected').length, 1);
  assert.equal(kinds('merge.detected')[0].data.mergeSha, mergeSha);
  assert.equal(earnedFloors(TOWER)[0].earned?.state, 'lit');
  assert.equal(earnedFloors(agentTowerId('w1'))[0].earned?.state, 'lit');
  assert.equal(kinds('floor.lit').length, 2);
  assert.equal(storedJob(job.id)?.status, 'merged');
  // The payment (Task 17) is driven by job.changed to merged.
  assert.ok(all().some((e) => e.kind === 'job.changed' && e.data.to === 'merged' && e.data.id === job.id));
  const ended = storedRun(r.id) as Run;
  assert.equal(ended.outcome, 'merged');
  assert.equal(ended.mergeSha, mergeSha);
  const runEnded = kinds('run.ended').at(-1);
  assert.ok(runEnded && 'summary' in runEnded.data, 'the summary is top-level in run.ended');
});

for (const [what, change] of [
  ['a head that moved after the city pushed', { headRefOid: 'b'.repeat(40) }],
  ['another base branch', { baseRefName: 'release' }],
] as const) {
  test(`a PR merged with ${what} is not paid and is flagged for his brief`, async () => {
    const { job, run: r } = await shipPr();
    prStates.set(12, { state: 'MERGED', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: 'c'.repeat(40) }, closedAt: '2026-11-10T12:00:00Z', headRefOid: r.headSha, baseRefName: 'main', ...change });
    await pollPRs(Date.now());

    assert.equal(kinds('merge.detected').length, 0);
    assert.equal(kinds('floor.lit').length, 0);
    assert.deepEqual(earnedFloors(TOWER), [], 'no floor for work the city did not ship');
    assert.deepEqual(earnedFloors(agentTowerId('w1')), []);
    assert.ok(!all().some((e) => e.kind === 'job.changed' && e.data.to === 'merged'), 'no payment');
    assert.equal(storedJob(job.id)?.status, 'closed');
    const ended = storedRun(r.id) as Run;
    assert.ok(ended.mergedWithChanges, 'marked merged with changes');
    assert.equal(ended.outcome, 'closed');
    const note = kinds('run.note').find((e) => e.data.runId === r.id);
    assert.match(String(note?.data.note), /merged with changes/);
    // Not the firm's failure: reputation skips it.
    const { resolvedBids } = await import('../engine/market/reputation.js');
    assert.equal(resolvedBids().filter((b) => b.jobId === job.id && !b.passed).length, 0);
  });
}

test('a PR he finished with his own commits counts as merged, pays and notes his changes', async () => {
  const { job, run: r } = await shipPr();
  const his = 'd'.repeat(40);
  prCommits.set(12, [
    { sha: r.headSha as string, author: 'palimpsest-city', committer: 'palimpsest-city' },
    { sha: 'e'.repeat(40), author: 'ConnorEvans', committer: 'web-flow' },
    { sha: his, author: 'connorevans', committer: 'connorevans' },
  ]);
  prStates.set(12, { state: 'MERGED', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: 'c'.repeat(40) }, closedAt: '2026-11-10T12:00:00Z', headRefOid: his, baseRefName: 'main' });
  await pollPRs(Date.now());

  assert.equal(kinds('merge.detected').length, 1);
  assert.equal(kinds('merge.detected')[0].data.withHisChanges, true);
  assert.equal(storedJob(job.id)?.status, 'merged', 'paid through job.changed to merged');
  assert.ok(all().some((e) => e.kind === 'job.changed' && e.data.to === 'merged' && e.data.id === job.id));
  const ended = storedRun(r.id) as Run;
  assert.equal(ended.outcome, 'merged');
  assert.ok(!ended.mergedWithChanges);
  for (const tower of [TOWER, agentTowerId('w1')]) {
    const f = earnedFloors(tower)[0];
    assert.equal(f.earned?.state, 'lit');
    assert.equal(f.earned?.note, 'merged with his changes');
  }
  const note = kinds('run.note').find((e) => e.data.runId === r.id);
  assert.match(String(note?.data.note), /merged with his changes/);
});

test("a PR with someone else's commits on top is merged with changes and not paid", async () => {
  const { job, run: r } = await shipPr();
  const head = 'd'.repeat(40);
  prCommits.set(12, [
    { sha: r.headSha as string, author: 'palimpsest-city', committer: 'palimpsest-city' },
    { sha: 'e'.repeat(40), author: 'connorevans', committer: 'connorevans' },
    { sha: head, author: 'someone-else', committer: 'someone-else' },
  ]);
  prStates.set(12, { state: 'MERGED', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: 'c'.repeat(40) }, closedAt: '2026-11-10T12:00:00Z', headRefOid: head, baseRefName: 'main' });
  await pollPRs(Date.now());

  assert.equal(kinds('merge.detected').length, 0);
  assert.equal(storedJob(job.id)?.status, 'closed');
  assert.ok(!all().some((e) => e.kind === 'job.changed' && e.data.to === 'merged'), 'no payment');
  assert.ok((storedRun(r.id) as Run).mergedWithChanges);
  assert.deepEqual(earnedFloors(TOWER), []);
});

test('a commit forged with his email but committed by someone else is merged with changes and not paid', async () => {
  const { job, run: r } = await shipPr();
  const head = 'd'.repeat(40);
  prCommits.set(12, [
    { sha: r.headSha as string, author: 'palimpsest-city', committer: 'palimpsest-city' },
    // GitHub links the author to his account by the email alone; the committer is who pushed it.
    { sha: head, author: 'connorevans', committer: 'mallory' },
  ]);
  prStates.set(12, { state: 'MERGED', mergedAt: '2026-11-10T12:00:00Z', mergeCommit: { oid: 'c'.repeat(40) }, closedAt: '2026-11-10T12:00:00Z', headRefOid: head, baseRefName: 'main' });
  await pollPRs(Date.now());
  assert.equal(kinds('merge.detected').length, 0);
  assert.equal(storedJob(job.id)?.status, 'closed');
  assert.ok((storedRun(r.id) as Run).mergedWithChanges);
});

test('a fast-forward merge is found at the head, not at a later commit on top of it', async () => {
  const { remote, job, run: r } = await shipPr();
  const w = join(tempDir, 'his-clone');
  git(tempDir, 'clone', '-q', remote, w);
  git(w, 'merge', '-q', '--ff-only', `origin/palimpsest/${job.id}`);
  writeFileSync(join(w, 'later.txt'), 'later\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'Later work on top');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  prStates.set(12, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: null, closedAt: new Date().toISOString(), headRefOid: r.headSha, baseRefName: 'main' });
  await pollPRs(Date.now());
  assert.equal(storedRun(r.id)?.mergeSha, r.headSha);
});

test('closed PR removes the floor with no scar', async () => {
  const { job, run: r } = await shipPr();
  prStates.set(12, { state: 'CLOSED', mergedAt: null, mergeCommit: null, closedAt: '2026-11-10T12:00:00Z' });
  await pollPRs(Date.now());

  assert.deepEqual(earnedFloors(TOWER), []);
  assert.deepEqual(earnedFloors(agentTowerId('w1')), []);
  assert.equal(kinds('floor.removed').length, 2);
  assert.equal(kinds('floor.scarred').length, 0);
  assert.equal(storedJob(job.id)?.status, 'closed');
  assert.ok(!all().some((e) => e.kind === 'job.changed' && e.data.to === 'merged'), 'no payment');
  assert.equal(storedRun(r.id)?.outcome, 'closed');
  assert.equal(storedRun(r.id)?.scar, false);
});

test('push mode merges, reruns checks in the ship clone and pushes main', async () => {
  const c = checks({ install: 'echo install >> "$TMPDIR/rechecks.log"', test: 'echo test "$(pwd)" >> "$TMPDIR/rechecks.log"', build: 'echo build >> "$TMPDIR/rechecks.log"', ecosystems: ['npm'] });
  const ready = await readyRun(c, { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const stages: Array<[string, string[]]> = [];
  const egress = { setStage: (s: 'install' | 'working' | 'checks', hosts: string[]) => void stages.push([s, hosts]) };

  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [], egress });

  assert.equal(out.outcome, 'merged');
  assert.equal(out.stage, 'done');
  assert.ok(out.mergeSha && /^[0-9a-f]{40}$/.test(out.mergeSha));
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), out.mergeSha, 'main moved to the recorded merge sha');
  const parents = git(ready.remote, 'rev-list', '--parents', '-n', '1', out.mergeSha as string).split(' ');
  assert.deepEqual(parents.slice(1), [oldMain, ready.run.headSha]);
  assert.match(git(ready.remote, 'log', '-1', '--format=%B', out.mergeSha as string), new RegExp(`^Palimpsest-Job: ${ready.job.id}$`, 'm'));
  noForce();
  assert.ok(pushArgv().some((a) => a.includes(`${out.mergeSha}:refs/heads/main`)));

  const log = readFileSync(join(paths().runs, ready.run.id, 'tmp', 'rechecks.log'), 'utf8').trim().split('\n');
  assert.equal(log[0], 'install');
  assert.match(log[1], /^test .*\/ship$/, 'the test ran in the ship clone');
  assert.equal(log[2], 'build');
  assert.deepEqual(stages.map(([s]) => s), ['install', 'checks']);
  assert.deepEqual(stages[1][1], [], 'nothing reachable after the install');

  assert.equal(kinds('pushed').length, 1);
  assert.equal(kinds('pushed')[0].data.mergeSha, out.mergeSha);
  assert.equal(storedJob(ready.job.id)?.status, 'merged');
  const [floor] = earnedFloors(TOWER);
  assert.equal(floor.kind, 'commits');
  assert.deepEqual(floor.refs, [(out.mergeSha as string).slice(0, 7)]);
  assert.equal(floor.earned?.state, 'lit');
  assert.equal(earnedFloors(agentTowerId('w1'))[0].earned?.state, 'lit');
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 0, 'no PR in push mode');
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), '', "the city's branch is deleted once main has it");
});

test('a check that rewrites HEAD in the ship clone stops the push', async () => {
  const ready = await readyRun(checks({ test: 'git update-ref HEAD HEAD^1', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  await assert.rejects(ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] }), /HEAD in the ship clone moved/);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved');
  assert.equal(kinds('pushed').length, 0);
  assert.notEqual(storedJob(ready.job.id)?.status, 'merged');
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), '', "the city's branch is deleted");
});

test('push mode refuses when inspection is not pushable', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { pushable: false }), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(out.outcome, null);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain);
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1, 'a PR instead');
  assert.equal(kinds('pushed').length, 0);
});

test('push mode refuses while the repo has no build command (ruling 23)', async () => {
  const ready = await readyRun(checks({ test: 'true', build: null }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain);
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.match(body, /push mode waits for a test and a build command/);
});

test('push mode waits for a Claude review: a local reviewer sends the change up as a PR', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { reviewerModel: 'ollama:coder:7b' }), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(out.outcome, null);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved');
  assert.equal(kinds('pushed').length, 0);
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.match(body, /only a Claude review can merge a change by itself/);
  assert.doesNotMatch(body, /—| -- /);
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  assert.equal(notes.length, 1, 'one plain note on the run says why');
  assert.match(String(notes[0].data.note), /reviewed by ollama:coder:7b, not a Claude model/);
  assert.doesNotMatch(String(notes[0].data.note), /—|--/);
});

test("push mode never merges a graduate's change by itself, even past a Claude review: it goes up as a PR and says why", async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  addAgent('w1', 'quickset', 'mlx:grad-qwen25c7-1', { lineage: { origin: 'school', parents: [], generation: 0, at: '2026-12-02T00:00:00.000Z' } });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { reviewerModel: 'claude:sonnet' }), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(out.outcome, null);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved');
  assert.equal(kinds('pushed').length, 0);
  assert.equal(ghCalls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length, 0, 'the city never merges the PR itself');
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.match(body, /a graduate of the Institute/);
});

test('push mode fails closed on a run whose worker is not on record: it goes up as a PR', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  openDb().prepare("DELETE FROM agents WHERE id = 'w1'").run();
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { reviewerModel: 'claude:sonnet' }), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved');
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1, 'a PR instead');
});

test('push mode waits for a Claude review: an inspection with no reviewer model on record goes up as a PR', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { reviewerModel: null }), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain);
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1, 'a PR instead');
});

test('push mode takes a review by Claude on the Anthropic API as a Claude review', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run, { reviewerModel: 'anthropic:claude-sonnet-4-5' }), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged');
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 0, 'no PR');
});

/** Makes the ready job a dependency job (Dec 2) taking up Dependabot's #7, which supersedes #5. */
function asDependency(j: Job, bump: 'patch' | 'minor' | 'major'): Job {
  const cur = storedJob(j.id) ?? j;
  const p = (number: number, to: string) => ({ number, url: `https://github.com/${FULL}/pull/${number}`, package: 'vitest', from: '2.1.9', to, directory: '/', bump });
  const next: Job = { ...cur, source: 'dependency', dependency: { ecosystem: 'npm_and_yarn', family: 'vitest', bump, prs: [p(7, '4.1.10')], superseded: [p(5, '3.0.0')] } };
  openDb().prepare('UPDATE jobs SET json = ? WHERE id = ?').run(JSON.stringify(next), j.id);
  return next;
}

test('push mode never merges a major dependency update by itself: it goes up as a PR naming the Dependabot PRs it supersedes', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const job = asDependency(ready.job, 'major');
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  const out = await ship(ready.run, job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  assert.equal(out.stage, 'waiting');
  assert.equal(out.outcome, null);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved');
  assert.equal(kinds('pushed').length, 0);
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.match(body, /a major dependency update is never merged by the city itself/);
  assert.match(body, /Supersedes Dependabot's #5 and #7 on this repo\. The city does not close them/);
  // The city never closes, merges or comments on Dependabot's PRs.
  assert.equal(ghCalls.filter((a) => a[0] === 'pr' && ['close', 'merge', 'comment', 'review', 'edit'].includes(a[1])).length, 0, JSON.stringify(ghCalls));
  // The Brief's row says what merging it lets him close.
  const row = briefData(Date.now()).sections.waiting.find((i) => i.id === `pr:${ready.run.id}`);
  assert.ok(row, 'the PR waits on him');
  assert.match(row.text, /Merging this lets you close #5 and #7\./);
});

test('push mode still merges a minor dependency update past every gate', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const job = asDependency(ready.job, 'minor');
  const out = await ship(ready.run, job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged');
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 0, 'no PR');
});

test('a push refused twice because main moved goes up as a PR, never lost', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  let mainPushes = 0;
  beforeGit = (args) => {
    if (args.includes('push') && args.some((a) => a.endsWith(':refs/heads/main'))) {
      mainPushes++;
      pushElsewhere(ready.remote, `race${mainPushes}`);
    }
  };
  const attemptsBefore = storedJob(ready.job.id)?.attempts;
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });

  assert.equal(mainPushes, 2, 'one try and one retry after a fetch');
  assert.equal(out.outcome, null, 'the run does not end: its PR waits');
  assert.equal(out.stage, 'waiting');
  assert.equal(out.prNumber, 12);
  const j = storedJob(ready.job.id) as Job;
  assert.equal(j.status, 'waiting');
  assert.equal(j.attempts, attemptsBefore, 'no attempt spent');
  assert.equal(kinds('floor.scarred').length, 0);
  assert.equal(earnedFloors(TOWER)[0]?.earned?.state, 'waiting');
  assert.equal(kinds('pushed').length, 0);
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), ready.run.headSha, "the city's branch stays for the PR");
  assert.equal(ghCalls.filter((a) => a[1] === 'merge').length, 0, 'main moving is no reason to merge it by itself');
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.match(body, /main moved twice/);
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  assert.equal(notes.length, 1);
  assert.match(String(notes[0].data.note), /main moved twice/);
  for (const n of notes) assert.doesNotMatch(String(n.data.note), /—|--/);
  assert.equal(getRepo(FULL)?.protectedBranch ?? null, null, 'a moved main is not a protected one');
  noForce();
});

/** GitHub refusing a push to a protected main, as it answered on Dec 1. */
const GH006 = (args: string[]) =>
  args.includes('push') && args.some((a) => a.endsWith(':refs/heads/main'))
    ? {
        stdout: `To https://github.com/${FULL}.git\n!\t${args.at(-1)}\t[remote rejected] (protected branch hook declined)\nDone\n`,
        stderr: 'remote: error: GH006: Protected branch update failed for refs/heads/main.\nremote: \nremote: - Changes must be made through a pull request.\nerror: failed to push some refs\n',
        code: 1,
      }
    : null;

test('a push refused by a protected main opens the PR and merges it, and keeps the work', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  let mainPushes = 0;
  gitAnswer = (args) => {
    const a = GH006(args);
    if (a) mainPushes++;
    return a;
  };
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });

  assert.equal(mainPushes, 1, 'a protected branch is not tried twice');
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain, 'main never moved by a push');
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), ready.run.headSha, "the city's branch is kept for the PR");
  assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1, 'the PR is opened');
  const merge = ghCalls.find((a) => a[1] === 'merge') as string[];
  assert.ok(merge, 'and merged');
  assert.deepEqual(merge.slice(0, 5), ['pr', 'merge', '12', '--repo', FULL]);
  assert.ok(merge.includes('--squash'));
  assert.equal(merge[merge.indexOf('--match-head-commit') + 1], ready.run.headSha, 'only the inspected head');
  assert.match(merge.find((a) => a.startsWith('--body=')) as string, new RegExp(`^Palimpsest-Job: ${ready.job.id}$`, 'm'), 'the squash keeps the job trailer');
  assert.match(merge.find((a) => a.startsWith('--subject=')) as string, /\(#12\)$/);

  assert.equal(out.outcome, 'merged');
  assert.equal(out.stage, 'done');
  assert.equal(out.prNumber, 12);
  assert.equal(out.mergeSha, 'b'.repeat(40));
  const j = storedJob(ready.job.id) as Job;
  assert.equal(j.status, 'merged');
  assert.ok(!all().some((e) => e.kind === 'job.changed' && e.data.to === 'waiting'), 'it never waited: the city merged it, not him');
  const [floor] = earnedFloors(TOWER);
  assert.equal(floor.kind, 'pr');
  assert.deepEqual(floor.refs, ['#12']);
  assert.equal(floor.earned?.state, 'lit');
  assert.equal(earnedFloors(agentTowerId('w1'))[0].earned?.state, 'lit');
  assert.equal(kinds('merge.detected').length, 1);
  assert.equal(kinds('pushed').length, 0);
  assert.equal(kinds('master.predicted').length, 0, 'no guess at his decision: there is none to make');

  const saved = getRepo(FULL)?.protectedBranch;
  assert.equal(saved?.branch, 'main', 'the city remembers main is protected');
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  assert.ok(notes.some((n) => /protected/.test(String(n.data.note))));
  for (const n of notes) assert.doesNotMatch(String(n.data.note), /—|--/);
  const body = (ghCalls.find((a) => a[1] === 'create') as string[]).find((a) => a.startsWith('--body=')) as string;
  assert.doesNotMatch(body, /—| -- /);
  noForce();
});

test('a repo known to protect main goes straight to the PR and its merge', async () => {
  const at = new Date().toISOString();
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at, detail: 'GH006' } });
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.ok(!pushArgv().some((a) => a.some((w) => w.endsWith(':refs/heads/main'))), 'no push to main is tried');
  assert.ok(!gitCalls.some((a) => a.includes('merge')), 'no local merge and recheck for a push that cannot land');
  assert.equal(ghCalls.filter((a) => a[1] === 'merge').length, 1);
  assert.equal(out.outcome, 'merged');
  assert.equal(storedJob(ready.job.id)?.status, 'merged');
});

test('a protected main whose merge GitHub refuses leaves the PR waiting for him, with a plain note', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  gitAnswer = GH006;
  mergeAnswer = () => ({ stdout: '', stderr: 'GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)\n', code: 1 });
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });

  assert.equal(out.outcome, null);
  assert.equal(out.stage, 'waiting');
  assert.equal(out.prNumber, 12);
  assert.equal(storedJob(ready.job.id)?.status, 'waiting');
  assert.equal(earnedFloors(TOWER)[0]?.earned?.state, 'waiting');
  assert.equal(ghCalls.filter((a) => a[1] === 'merge').length, 1, 'a refusal that is not about the merge style is not retried');
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  const why = notes.find((n) => /waits for you/.test(String(n.data.note)));
  assert.ok(why, 'a note says why it did not merge by itself');
  assert.match(String(why.data.note), /approving review/);
  for (const n of notes) assert.doesNotMatch(String(n.data.note), /—|--/);
  assert.equal(getRepo(FULL)?.protectedBranch?.branch, 'main');
});

test('a repo that allows no squash gets a merge commit instead', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  gitAnswer = GH006;
  mergeAnswer = (args) => (args.includes('--squash') ? { stdout: '', stderr: 'GraphQL: Squash merges are not allowed on this repository. (mergePullRequest)\n', code: 1 } : { stdout: '', stderr: '', code: 0 });
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  const merges = ghCalls.filter((a) => a[1] === 'merge');
  assert.equal(merges.length, 2);
  assert.ok(merges[1].includes('--merge'));
  assert.equal(out.outcome, 'merged');
});

test('a direct push that goes through again forgets the protected main', async () => {
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: old, detail: 'GH006' } });
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged');
  assert.equal(kinds('pushed').length, 1, 'a week on, the push is tried again and lands');
  assert.equal(getRepo(FULL)?.protectedBranch ?? null, null);
});

/** The run's PR waited for him because main moved since its checks ran: no merge, a plain note. */
function assertWaitsForMovedMain(ready: { run: Run; job: Job }, out: Run): void {
  assert.equal(ghCalls.filter((a) => a[1] === 'merge').length, 0, 'nobody checked the change on top of the new main, so the city does not merge it');
  assert.equal(out.outcome, null);
  assert.equal(out.stage, 'waiting');
  assert.equal(out.prNumber, 12);
  assert.equal(storedJob(ready.job.id)?.status, 'waiting');
  assert.equal(earnedFloors(TOWER)[0]?.earned?.state, 'waiting');
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  assert.ok(notes.some((n) => /main moved since the checks ran, so the change waits for you/.test(String(n.data.note))));
  for (const n of notes) assert.doesNotMatch(String(n.data.note), /—|--/);
}

test('a repo known to protect main does not merge the PR when main moved past the inspected base', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  pushElsewhere(ready.remote, 'later');
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assertWaitsForMovedMain(ready, out);
});

test('a first refusal by a protected main does not merge the PR when main moved after the recheck', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  let moved = false;
  gitAnswer = (args) => {
    const a = GH006(args);
    if (a && !moved) {
      moved = true;
      pushElsewhere(ready.remote, 'after-recheck');
    }
    return a;
  };
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.ok(moved);
  assert.equal(getRepo(FULL)?.protectedBranch?.branch, 'main');
  assertWaitsForMovedMain(ready, out);
});

test('a repository rule that is not branch protection is named and not remembered as protection', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  let mainPushes = 0;
  gitAnswer = (args) =>
    args.includes('push') && args.some((a) => a.endsWith(':refs/heads/main'))
      ? (mainPushes++,
        {
          stdout: `!\t${args.at(-1)}\t[remote rejected] (push declined due to repository rule violations)\n`,
          stderr: 'remote: error: GH013: Repository rule violations found for refs/heads/main.\nremote: - Commits must have verified signatures.\nerror: failed to push some refs\n',
          code: 1,
        })
      : null;
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(mainPushes, 1, 'a rule refusal is not tried again');
  assert.equal(getRepo(FULL)?.protectedBranch ?? null, null);
  assert.equal(ghCalls.filter((a) => a[1] === 'merge').length, 0);
  assert.equal(out.stage, 'waiting');
  const notes = kinds('run.note').filter((e) => e.data.runId === ready.run.id && !e.data.internal);
  assert.ok(notes.some((n) => /Commits must have verified signatures/.test(String(n.data.note))), 'the note names the rule');
  for (const n of notes) assert.doesNotMatch(String(n.data.note), /—|--/);
});

test('a GH013 ruleset that requires a pull request counts as protection', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  gitAnswer = (args) =>
    args.includes('push') && args.some((a) => a.endsWith(':refs/heads/main'))
      ? {
          stdout: `!\t${args.at(-1)}\t[remote rejected] (push declined due to repository rule violations)\n`,
          stderr: 'remote: error: GH013: Repository rule violations found for refs/heads/main.\nremote: - Changes must be made through a pull request.\nerror: failed to push some refs\n',
          code: 1,
        }
      : null;
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged');
  assert.equal(getRepo(FULL)?.protectedBranch?.branch, 'main');
});

test('a revert halts the repo and marks the floor', async () => {
  const { remote, job, run: r } = await shipPr();
  // He merges the PR on GitHub (a merge commit), then reverts it.
  const w = join(tempDir, 'his-clone');
  git(tempDir, 'clone', '-q', remote, w);
  git(w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #12', `origin/palimpsest/${job.id}`);
  const mergeSha = git(w, 'rev-parse', 'HEAD');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  // gh reports no merge commit: the city finds it in the default branch by its parents.
  prStates.set(12, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: null, closedAt: new Date().toISOString(), headRefOid: r.headSha, baseRefName: 'main' });
  const t0 = Date.now();
  await pollPRs(t0);
  assert.equal(storedRun(r.id)?.mergeSha, mergeSha);

  await watchReverts(t0);
  assert.equal(kinds('merge.reverted').length, 0, 'nothing reverted yet');
  // A revert whose committer date is far older than the merge is still found: the watch reads by ancestry, not by date.
  gitAt(w, '2020-01-01T00:00:00Z', 'revert', '--no-edit', '-m', '1', mergeSha);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  await watchReverts(t0 + REVERT_WATCH_MS - 1);
  assert.equal(kinds('merge.reverted').length, 0, 'each repo is read at most every thirty minutes');
  await watchReverts(t0 + REVERT_WATCH_MS);

  assert.equal(kinds('merge.reverted').length, 1);
  assert.equal(kinds('merge.reverted')[0].data.jobId, job.id);
  assert.equal(earnedFloors(TOWER)[0].earned?.reverted, true);
  assert.equal(earnedFloors(agentTowerId('w1'))[0].earned?.reverted, true);
  assert.ok(getRepo(FULL)?.halted, 'the market on the repo is halted');
  assert.ok(events.some((e) => e.type === 'repo.halted'));
  assert.ok(events.some((e) => e.type === 'merge.reverted'));
});

test("a squash merge and GitHub's squash revert are found by the PR title", async () => {
  const { remote, job, run: r } = await shipPr();
  const w = join(tempDir, 'his-clone');
  git(tempDir, 'clone', '-q', remote, w);
  // GitHub's squash: one commit titled "<PR title> (#n)" whose body keeps the squashed messages (and the trailer).
  git(w, 'merge', '-q', '--squash', `origin/palimpsest/${job.id}`);
  git(w, 'commit', '-q', '-m', `${job.title} (#12)\n\n* ${job.title}\n\nPalimpsest-Job: ${job.id}`);
  const squash = git(w, 'rev-parse', 'HEAD');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  prStates.set(12, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: null, closedAt: new Date().toISOString(), headRefOid: r.headSha, baseRefName: 'main' });
  await pollPRs(Date.now());
  assert.equal(storedRun(r.id)?.mergeSha, squash, 'the squash commit carrying the trailer');

  // An unrelated commit later does not count; GitHub's revert of the squash does, even with an old date.
  writeFileSync(join(w, 'other.txt'), 'other\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'Unrelated work');
  writeFileSync(join(w, 'undo.txt'), 'undo\n');
  git(w, 'add', '.');
  gitAt(w, '2020-01-01T00:00:00Z', 'commit', '-q', '-m', `Revert "${job.title} (#12)"\n\nThis reverts the squash by hand.`);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  await watchReverts(Date.now());
  assert.equal(kinds('merge.reverted').length, 1);
  assert.equal(kinds('merge.reverted')[0].data.mergeSha, squash);
  assert.ok(getRepo(FULL)?.halted);
});

test('a revert of an older commit with the same title before the merge does not count', async () => {
  const { remote, job, run: r } = await shipPr();
  const w = join(tempDir, 'his-clone');
  git(tempDir, 'clone', '-q', remote, w);
  writeFileSync(join(w, 'early.txt'), 'early\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', `Revert "${job.title}"`);
  git(w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #12', `origin/palimpsest/${job.id}`);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  prStates.set(12, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: null, closedAt: new Date().toISOString(), headRefOid: r.headSha, baseRefName: 'main' });
  await pollPRs(Date.now());
  await watchReverts(Date.now());
  assert.equal(kinds('merge.reverted').length, 0, 'only commits after the merge are read');
  assert.equal(getRepo(FULL)?.halted, null);
});

test('failed inspection lays a scar on the repo tower only', async () => {
  const { repo } = makeRemoteRepo(checks({ test: 'true' }));
  const worker = addAgent('w1', 'quickset', 'claude:sonnet');
  for (const kind of ['claude', 'ollama', 'anthropic'] as const) setProvider(kind, fakeProvider({}));
  const posted = postJob(['**']);
  const open = openBidding(posted, Date.now());
  const bid: Bid = { id: 'bid-1', jobId: posted.id, firmId: worker.firmId, agentId: worker.id, plan: '1. Write it.', price: 20, confidence: 0.8, calibrated: 0.68, appraisal: null, ev: 20, cost: 3, at: new Date().toISOString() };
  openDb().prepare('INSERT INTO bids (id, job_id, json) VALUES (?, ?, ?)').run(bid.id, bid.jobId, JSON.stringify({ round: open.bidsCloseAt, bid }));
  record('job.awarded', { jobId: posted.id, tier: posted.tier, considered: [bid], satOut: [], chosen: bid, why: 'test', at: new Date().toISOString(), coolOffUntil: null });
  transition(open, 'awarded', { awardedBid: bid.id });
  let shipped = 0;
  createScheduler({
    installDeps: async () => ({ name: 'install', status: 'skipped', detail: '', durationMs: 0, logPath: null, testsRun: null }),
    inspect: async (r) => ({ ...inspectionOf(r), checks: [{ ...pass('test'), status: 'fail' }], passed: false, pushable: false }),
    ship: async (r) => {
      shipped++;
      return r;
    },
    pollJobs: async () => [],
    quiet: async () => {},
    reap: async () => [],
    preflight: async () => null,
    sync: async () => {},
    watchMs: 0,
  });
  const r = await startRun(bid);

  assert.equal(r.outcome, 'failed');
  assert.equal(shipped, 0);
  const floors = earnedFloors(TOWER);
  assert.equal(floors.length, 1);
  assert.equal(floors[0].title, `Failed inspection: ${posted.title}`);
  assert.equal(floors[0].earned?.state, 'scar');
  assert.equal(floors[0].earned?.jobId, posted.id);
  assert.deepEqual(earnedFloors(agentTowerId('w1')), [], 'never on the agent tower');
  assert.equal(kinds('floor.scarred').length, 1);
  assert.ok(events.some((e) => e.type === 'floor.scarred'));
  assert.equal(repo.fullName, FULL);
});

test('GitHub writes refuse outside the real home, bad names and any push target but a local stand-in', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }));
  // The real runner on a temp home: refused before gh runs (the Task 5 guard).
  setRunner(realRunner);
  await assert.rejects(createPR(FULL, { head: `palimpsest/${ready.job.id}`, base: 'main', title: 't', body: 'b' }), /not the real data home/);
  setRunner(fakeGh);
  await assert.rejects(createPR('-R/x', { head: 'palimpsest/job-1', base: 'main', title: 't', body: 'b' }), /Bad repo name/);
  await assert.rejects(createPR(FULL, { head: 'main', base: 'main', title: 't', body: 'b' }), /Bad branch name/);
  await assert.rejects(createPR(FULL, { head: 'palimpsest/job-1', base: '--force', title: 't', body: 'b' }), /Bad branch name/);
  await assert.rejects(prState(FULL, 0), /Bad issue number/);
  assert.equal(ghCalls.length, 0);

  // A mirror whose origin is GitHub itself is never pushed to from a temp home.
  git(mirrorDir(FULL), 'remote', 'set-url', 'origin', `https://github.com/${FULL}.git`);
  await assert.rejects(pushTarget(ready.repo), /only to a local stand-in/);
  await assert.rejects(ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] }), /local stand-in/);
  assert.equal(pushArgv().length, 0, 'no push ran');
});

test('nothing ships without a passed inspection of this run, or on a halted repo', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }));
  const failed = { ...inspectionOf(ready.run), passed: false };
  await assert.rejects(ship(ready.run, ready.job, ready.repo, failed, ctl(), { reap: async () => [] }), /passed inspection/);
  const other = { ...inspectionOf(ready.run), runId: 'run-other' };
  await assert.rejects(ship(ready.run, ready.job, ready.repo, other, ctl(), { reap: async () => [] }), /not of this run/);
  const stopped = new AbortController();
  stopped.abort(new Error('The stop file is set.'));
  await assert.rejects(ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), stopped.signal, { reap: async () => [] }), /stop file/);
  openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify({ ...ready.repo, halted: { at: new Date().toISOString(), reason: 'test' } }), FULL);
  await assert.rejects(ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] }), /halted/);
  assert.equal(pushArgv().length, 0);
  assert.equal(ghCalls.length, 0);
});

test("the push ignores the engine's git environment: a planted global config, GIT_CONFIG_PARAMETERS and GIT_SSH_COMMAND", async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }));
  const decoy = join(tempDir, 'decoy.git');
  git(tempDir, 'init', '-q', '--bare', decoy);
  const marker = join(tempDir, 'SSH-RAN');
  const planted = join(tempDir, 'planted.gitconfig');
  writeFileSync(planted, `[url "${decoy}"]\n\tinsteadOf = ${ready.remote}\n[core]\n\tsshCommand = touch '${marker}'\n\thooksPath = ${tempDir}\n`);
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_PARAMETERS', 'GIT_SSH_COMMAND', 'GIT_DIR'] as const;
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.GIT_CONFIG_GLOBAL = planted;
  process.env.GIT_CONFIG_PARAMETERS = `'url.${decoy}.insteadof'='${ready.remote}'`;
  process.env.GIT_SSH_COMMAND = `touch '${marker}'`;
  process.env.GIT_DIR = decoy;
  let pushEnv: Record<string, string> | undefined;
  beforeGit = null;
  const inner = fakeGh;
  setRunner(async (cmd, args, opts) => {
    if (cmd === 'git' && args.includes('push')) pushEnv = (opts as { env?: Record<string, string> } | undefined)?.env;
    return inner(cmd, args, opts);
  });
  try {
    const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
    assert.equal(out.stage, 'waiting');
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
  assert.equal(remoteRef(ready.remote, `refs/heads/palimpsest/${ready.job.id}`), ready.run.headSha, 'the real stand-in got the push');
  assert.equal(remoteRef(decoy, `refs/heads/palimpsest/${ready.job.id}`), '', 'the decoy got nothing');
  assert.equal(existsSync(marker), false);
  assert.ok(pushEnv, 'the push ran with an explicit environment');
  assert.equal(pushEnv?.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(pushEnv?.GIT_CONFIG_NOSYSTEM, '1');
  assert.deepEqual(Object.keys(pushEnv ?? {}).filter((k) => k.startsWith('GIT_')).sort(), ['GIT_ASKPASS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT']);
  const [p] = pushArgv();
  const i = p.indexOf('credential.helper=');
  assert.ok(i > 0 && p[i + 2] === 'credential.helper=!gh auth git-credential', 'only gh answers for credentials');
});

test('the file protocol is allowed only for a local stand-in, and the real home pushes only to the https URL', () => {
  assert.ok(pushFlags('/tmp/x/remote.git').includes('protocol.file.allow=always'));
  assert.ok(!pushFlags(`https://github.com/${FULL}.git`).includes('protocol.file.allow=always'));
  assert.ok(pushFlags(`https://github.com/${FULL}.git`).includes('core.hooksPath=/dev/null'));
});

// ---------------------------------------------------------------- follow-up fixes (ruling 9)

/** He merges the city's PR with a merge commit; the city sees the merge. */
async function mergedPr() {
  const shipped = await shipPr();
  const { remote, job, run: r } = shipped;
  const w = join(tempDir, 'his-clone');
  git(tempDir, 'clone', '-q', remote, w);
  git(w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #12', `origin/palimpsest/${job.id}`);
  const mergeSha = git(w, 'rev-parse', 'HEAD');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  prStates.set(12, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: null, closedAt: new Date().toISOString(), headRefOid: r.headSha, baseRefName: 'main' });
  await pollPRs(Date.now());
  return { ...shipped, w, mergeSha };
}

/** A commit in his clone that writes `file`, pushed to main. */
function commitOn(w: string, file: string, message: string): string {
  writeFileSync(join(w, file), `${message}\n${Math.random()}\n`);
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', message);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  return git(w, 'rev-parse', 'HEAD');
}

test('a non-city fix touching a merged file within 14 days records merge.followup once, with files read by show --name-only', async () => {
  const { job, run: r, w, mergeSha } = await mergedPr();
  const fixSha = commitOn(w, 'widgets.md', 'Fix the widgets heading');
  const t0 = Date.now();
  gitCalls = [];
  await watchReverts(t0);

  const rows = kinds('merge.followup');
  assert.equal(rows.length, 1);
  const d = rows[0].data;
  assert.equal(d.jobId, job.id);
  assert.equal(d.runId, r.id);
  assert.equal(d.repo, FULL);
  assert.equal(d.floorId, earnedFloors(TOWER)[0].id);
  assert.equal(d.mergeSha, mergeSha);
  assert.equal(d.fixSha, fixSha);
  assert.deepEqual(d.files, ['widgets.md']);
  assert.equal(typeof d.at, 'string');
  assert.ok(gitCalls.some((a) => a.includes('show') && a.includes('--name-only') && a.includes(fixSha) && a.includes('-C') && a.includes(mirrorDir(FULL))), 'the fix\'s files come from the mirror');
  assert.ok(gitCalls.filter((a) => a.includes('show')).every((a) => a.includes('core.hooksPath=/dev/null') && a.includes('core.fsmonitor=false')), 'hardened git');

  // Another fix later: still one row for the floor.
  commitOn(w, 'widgets.md', 'Fixed the widgets heading again');
  await watchReverts(t0 + REVERT_WATCH_MS);
  assert.equal(kinds('merge.followup').length, 1, 'once per floor');
});

test('a city commit, a late commit, other files and a subject without fix are ignored', async () => {
  const merged = '2026-11-01T00:00:00.000Z';
  const day = 24 * 60 * 60 * 1000;
  const at = (days: number) => new Date(Date.parse(merged) + days * day).toISOString();
  const M = 'm'.repeat(40);
  const c = (sha: string, parents: string[], days: number, subject: string, body = '') => ({ sha: sha.repeat(40).slice(0, 40), parents, at: at(days), author: 'him', subject, body, lines: 0 });
  const id = (s: string) => s.repeat(40).slice(0, 40);
  const files: Record<string, string[]> = {
    [id('1')]: ['src/a.ts'],
    [id('2')]: ['src/a.ts'],
    [id('3')]: ['src/b.ts'],
    [id('4')]: ['src/a.ts'],
    [id('5')]: ['src/a.ts'],
    [id('6')]: ['src/a.ts'],
    [id('7')]: ['src/a.ts'],
  };
  const read: string[] = [];
  const filesOf = async (sha: string) => {
    read.push(sha);
    return files[sha] ?? [];
  };
  // Newest first, as git log lists them: the main line is 1 <- 2 <- 3 <- 4 <- 6 (a merge of the city's branch 5) <- 7.
  const commits = [
    c('7', [id('6')], 15, 'Fix the parser for real'),
    c('6', [id('4'), id('5')], 3, "Merge branch 'palimpsest/job-9'"),
    c('5', [id('4')], 3, 'Fix the parser on the city branch'),
    c('4', [id('3')], 2, 'Tidy the parser'),
    c('3', [id('2')], 2, 'Fix the docs'),
    c('2', [id('1')], 1, 'Fix the parser', 'Palimpsest-Job: job-8'),
    c('1', [M], 1, 'Merge pull request #4 from acme/palimpsest/job-7 to fix the parser'),
  ];
  const none = await followupOf(commits, filesOf, M, ['src/a.ts'], merged, Date.parse(at(20)));
  assert.equal(none, null, 'a city commit, a late one, other files and a subject without fix are not follow-ups');

  // A plain fix on the main line within 14 days is one.
  const fix = c('8', [id('7')], 10, 'fixes: the parser drops a token');
  files[id('8')] = ['src/a.ts', 'src/c.ts'];
  const hit = await followupOf([fix, ...commits], filesOf, M, ['src/a.ts'], merged, Date.parse(at(20)));
  assert.deepEqual(hit, { sha: id('8'), files: ['src/a.ts'] });
  // "prefix" and "fixture" are not fixes.
  const near = c('9', [id('7')], 10, 'Prefix the fixture names');
  files[id('9')] = ['src/a.ts'];
  assert.equal(await followupOf([near, ...commits], filesOf, M, ['src/a.ts'], merged, Date.parse(at(20))), null);
});

test('watchRevertsFor with force reads a repo inside the 30-minute throttle', async () => {
  const { repo, job, w, mergeSha } = await mergedPr();
  const t0 = Date.now();
  await watchReverts(t0);
  assert.equal(kinds('merge.reverted').length, 0);
  git(w, 'revert', '--no-edit', '-m', '1', mergeSha);
  git(w, 'push', '-q', 'origin', 'HEAD:main');

  const quiet = await watchRevertsFor(getRepo(repo.fullName)!, t0 + 1);
  assert.deepEqual(quiet, { ok: true, reverted: [], reason: null, skipped: true }, 'without force the throttle holds, and says it read nothing');
  assert.equal(kinds('merge.reverted').length, 0);

  gitCalls = [];
  const forced = await watchRevertsFor(getRepo(repo.fullName)!, t0 + 2, { force: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.skipped, false, 'a forced read is a real read');
  assert.equal(forced.reason, null);
  assert.deepEqual(forced.reverted, [job.title]);
  assert.ok(gitCalls.some((a) => a.includes('fetch')), 'force syncs the mirror');
  assert.equal(kinds('merge.reverted').length, 1);
  assert.equal(kinds('merge.reverted')[0].data.kind, 'broken', 'an unmarked revert is read as breakage');
  assert.ok(getRepo(FULL)?.halted);
});

test('revertKind: "Palimpsest: declined" on the revert, or on the commit that merged it, is declined; anything else is broken', () => {
  const c = (sha: string, subject: string, body = '', parents: string[] = []) => ({ sha, parents, at: '', author: '', subject, body, lines: 0 });
  const hit = c('r'.repeat(40), 'Revert "x"', 'This reverts commit abc.');
  assert.equal(revertKind([hit], hit), 'broken');
  assert.equal(revertKind([hit], { ...hit, body: 'This reverts commit abc.\n\nPalimpsest: declined' }), 'declined');
  assert.equal(revertKind([hit], { ...hit, body: 'palimpsest:declined, not wanted' }), 'declined', 'case and spacing do not matter');
  assert.equal(revertKind([hit], { ...hit, body: 'Palimpsest: declinedness' }), 'broken', 'the whole word');
  // GitHub's merge of a revert PR: the PR title lands in the merge commit's body
  const merge = c('m'.repeat(40), 'Merge pull request #13 from AllStreets/revert-10', 'Revert #10 (Palimpsest: declined)', ['p'.repeat(40), hit.sha]);
  assert.equal(revertKind([merge, hit], hit), 'declined');
  // a marker on an unrelated commit does not count
  const other = c('o'.repeat(40), 'Unrelated', 'Palimpsest: declined', ['p'.repeat(40)]);
  assert.equal(revertKind([other, hit], hit), 'broken');
});

test('a revert he marks "Palimpsest: declined" is recorded declined and does not halt the repo', async () => {
  const { repo, job, w, mergeSha } = await mergedPr();
  git(w, 'revert', '--no-commit', '-m', '1', mergeSha);
  git(w, 'commit', '-q', '-m', `Revert "Merge pull request #12"\n\nThis reverts commit ${mergeSha}.\n\nPalimpsest: declined`);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  const out = await watchRevertsFor(getRepo(repo.fullName)!, Date.now(), { force: true });
  assert.deepEqual(out.reverted, [job.title]);
  const [row] = kinds('merge.reverted');
  assert.equal(row.data.kind, 'declined');
  assert.equal(earnedFloors(TOWER)[0].earned?.reverted, true, 'the floor is still marked reverted');
  assert.ok(!getRepo(FULL)?.halted, 'a declined change is no breakage: the market keeps going');
  assert.equal(kinds('repo.halted').length, 0);
});

test('a revert PR merged with "Palimpsest: declined" in its title is declined', async () => {
  const { repo, w, mergeSha } = await mergedPr();
  git(w, 'checkout', '-q', '-b', 'revert-12');
  git(w, 'revert', '--no-edit', '-m', '1', mergeSha);
  git(w, 'checkout', '-q', 'main');
  git(w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #13 from AllStreets/revert-12\n\nRevert #12: not wanted (Palimpsest: declined)', 'revert-12');
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  await watchRevertsFor(getRepo(repo.fullName)!, Date.now(), { force: true });
  assert.equal(kinds('merge.reverted')[0].data.kind, 'declined');
  assert.ok(!getRepo(FULL)?.halted);
});

test('a floor read after its follow-up window closed is not read for a follow-up again', async () => {
  const { w } = await mergedPr();
  const day = 24 * 60 * 60 * 1000;
  const late = Date.now() + 15 * day;
  const first = await watchRevertsFor(getRepo(FULL)!, late, { force: true });
  assert.equal(first.ok, true);
  assert.equal(first.skipped, false);
  assert.equal(kinds('merge.followup').length, 0);
  // A fix dated inside the window arrives only now: the window was read closed, so it is settled.
  const fixSha = commitOn(w, 'widgets.md', 'Fix the widgets heading');
  gitCalls = [];
  const again = await watchRevertsFor(getRepo(FULL)!, late + day, { force: true });
  assert.equal(again.ok, true);
  assert.equal(kinds('merge.followup').length, 0, 'a settled floor is not reread');
  assert.ok(!gitCalls.some((a) => a.includes('show') && a.includes(fixSha)), 'no file read for the settled floor');
  assert.ok(gitCalls.some((a) => a.includes('fetch')), 'the revert read itself still happens');
});

test('a floor read inside its follow-up window is read again', async () => {
  const { w } = await mergedPr();
  const t0 = Date.now();
  await watchRevertsFor(getRepo(FULL)!, t0, { force: true });
  assert.equal(kinds('merge.followup').length, 0);
  commitOn(w, 'widgets.md', 'Fix the widgets heading');
  // The second read happens after the fix exists, as it would for real: a read dated before the
  // fix's own commit time (git dates to the second) rightly ignores it as not yet made.
  const t1 = Date.now();
  assert.ok(t1 < t0 + 14 * 24 * 60 * 60 * 1000, 'still inside the window');
  await watchRevertsFor(getRepo(FULL)!, t1, { force: true });
  assert.equal(kinds('merge.followup').length, 1);
});

test('a failed mirror read answers ok false', async () => {
  const { repo } = await mergedPr();
  setRunner(async (cmd, args, opts) => (cmd === 'git' && args.includes('fetch') ? { stdout: '', stderr: 'fatal: unable to access the remote', code: 128 } : fakeGh(cmd, args, opts)));
  const out = await watchRevertsFor(getRepo(repo.fullName)!, Date.now(), { force: true });
  assert.equal(out.ok, false);
  assert.equal(out.skipped, false);
  assert.deepEqual(out.reverted, []);
  assert.ok(out.reason && out.reason.length > 0, 'it says why');
  assert.equal(getRepo(FULL)?.halted, null);
});

test('replay keeps follow-ups', async () => {
  const { job, w } = await mergedPr();
  commitOn(w, 'widgets.md', 'Fix the widgets heading');
  await watchReverts(Date.now());
  assert.equal(kinds('merge.followup').length, 1);
  const s = replay(entries());
  assert.deepEqual(s.unknown, []);
  const floor = s.floors[TOWER]?.find((f) => f.earned?.jobId === job.id);
  assert.equal(floor?.earned?.state, 'lit');
  assert.equal(floor?.earned?.reverted, false);
  assert.ok(!s.halts[FULL], 'no halt replays from a follow-up');
  assert.equal(entries().filter((e) => e.kind === 'merge.followup').length, 1, 'the follow-up stays in the ledger');
});

test('a follow-up neither halts the repo nor scars', async () => {
  const { w } = await mergedPr();
  commitOn(w, 'widgets.md', 'Fix the widgets heading');
  await watchReverts(Date.now());
  assert.equal(getRepo(FULL)?.halted, null);
  assert.equal(earnedFloors(TOWER)[0].earned?.state, 'lit');
  assert.equal(earnedFloors(TOWER)[0].earned?.reverted, false);
  assert.equal(earnedFloors(agentTowerId('w1'))[0].earned?.reverted, false);
  assert.equal(kinds('merge.reverted').length, 0);
  assert.equal(kinds('floor.scarred').length, 0);
});

test('the revert handler revokes before it halts (Phase 4 Task 17, ruling 19)', async () => {
  const { job, w, mergeSha } = await mergedPr();
  // the city merged this PR under a grant: the pair's row and the acted row, written as autonomy.ts writes them
  const at = new Date().toISOString();
  openDb()
    .prepare('INSERT INTO grants (kind, repo, state, at, json) VALUES (?, ?, ?, ?, ?)')
    .run('merge:normal', FULL, 'granted', at, JSON.stringify({ kind: 'merge:normal', repo: FULL, state: 'granted', at, by: 'him', rate: null, reason: null, acted: 1, quietUntil: null }));
  record('autonomy.acted', { kind: 'merge:normal', repo: FULL, jobId: job.id, key: `merge:normal:${job.id}`, at });
  git(w, 'revert', '--no-edit', '-m', '1', mergeSha);
  git(w, 'push', '-q', 'origin', 'HEAD:main');
  events = [];
  const out = await watchRevertsFor(getRepo(FULL)!, Date.now(), { force: true });
  assert.deepEqual(out.reverted, [job.title]);
  // no decisions handler is installed here: the watch itself revokes, through the hook, before the halt
  const order = events.map((e) => e.type);
  assert.ok(order.includes('autonomy.revoked'), 'the pair is revoked');
  assert.ok(order.includes('repo.halted'), 'the repo halts');
  assert.ok(order.indexOf('autonomy.revoked') < order.indexOf('repo.halted'), `revoked before halted: ${order.join(', ')}`);
  const g = grantOf('merge:normal', FULL)!;
  assert.equal(g.state, 'revoked');
  assert.equal(g.by, 'revert');
  const revoked = kinds('autonomy.revoked');
  assert.equal(revoked.length, 1, 'revoked once');
  assert.equal(revoked[0].data.jobId, job.id);
  assert.ok(getRepo(FULL)?.halted);
});

// ---------------------------------------------------------------- red CI never merges (the audit of Dec 2)

const openPr = (head: string) => ({ state: 'OPEN', mergedAt: null, mergeCommit: null, closedAt: null, headRefOid: head, baseRefName: 'main' });
const merges = () => ghCalls.filter((a) => a[0] === 'pr' && a[1] === 'merge');
const mainPushes = () => pushArgv().filter((a) => a.some((w) => w.endsWith(':refs/heads/main')));

test('push mode never pushes past red CI on the change: the PR waits for him, unpaid', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  const oldMain = remoteRef(ready.remote, 'refs/heads/main');
  ciRuns = 'ruff\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(out.outcome, null);
  assert.equal(remoteRef(ready.remote, 'refs/heads/main'), oldMain);
  assert.equal(mainPushes().length, 0);
  assert.equal(merges().length, 0);
  assert.equal(kinds('pushed').length, 0);
  assert.equal(kinds('merge.detected').length, 0);
  assert.equal(storedJob(ready.job.id)?.status, 'waiting');
  const note = kinds('run.note').find((e) => e.data.runId === ready.run.id && /CI failed/.test(String(e.data.note)));
  assert.ok(note, 'a note says why');
  assert.match(String(note.data.note), /ruff/);
  assert.match(String(note.data.note), /waits for you/);
  assert.doesNotMatch(String(note.data.note), /—|--/);
  // The hold is final: written as merge.held, so no later act merges it.
  const held = kinds('merge.held');
  assert.equal(held.length, 1);
  assert.equal(held[0].data.runId, ready.run.id);
  assert.equal(held[0].data.pr, 12);
});

test('a protected main merges its PR only once its checks pass, on the PR poll', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  ciRuns = 'tests\tin_progress\t\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  assert.equal(out.stage, 'waiting');
  assert.equal(merges().length, 0, 'not while CI runs');
  assert.equal(kinds('merge.queued').length, 1);
  prStates.set(12, openPr(ready.run.headSha as string));

  const t0 = Date.now() + 60_000;
  await pollPRs(t0);
  assert.equal(merges().length, 0, 'still running: it waits');
  ciRuns = 'tests\tcompleted\tsuccess\n';
  await pollPRs(t0 + PR_POLL_MS);
  assert.equal(merges().length, 1);
  const m = merges()[0];
  assert.equal(m[m.indexOf('--match-head-commit') + 1], ready.run.headSha, 'only the inspected head');
  assert.equal(storedJob(ready.job.id)?.status, 'merged');
  assert.equal(storedRun(ready.run.id)?.outcome, 'merged');
  const detected = kinds('merge.detected');
  assert.equal(detected.length, 1);
  assert.equal(detected[0].data.byCity, true, 'the city merged it, not him');
  assert.equal(kinds('decision.resolved').length, 0, 'never heard as his decision');
  assert.equal(earnedFloors(TOWER)[0]?.earned?.state, 'lit');
});

test('a queued merge whose CI goes red is held for him with a note, and never merged', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  ciStatuses = 'ci/tests\tpending\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  prStates.set(12, openPr(ready.run.headSha as string));
  ciStatuses = 'ci/tests\tfailure\n';
  const t0 = Date.now() + 60_000;
  await pollPRs(t0);
  assert.equal(merges().length, 0);
  assert.equal(kinds('merge.held').length, 1);
  assert.match(String(kinds('merge.held')[0].data.why), /CI failed on [0-9a-f]{7} \(ci\/tests\)/);
  // Green later changes nothing: it is his now.
  ciStatuses = 'ci/tests\tsuccess\n';
  await pollPRs(t0 + PR_POLL_MS);
  assert.equal(merges().length, 0);
  assert.equal(storedJob(ready.job.id)?.status, 'waiting');
});

test('checks still running after 30 minutes leave the PR to him', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  ciRuns = 'e2e\tqueued\t\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  prStates.set(12, openPr(ready.run.headSha as string));
  await pollPRs(Date.now() + 31 * 60_000);
  assert.equal(merges().length, 0);
  assert.match(String(kinds('merge.held')[0]?.data.why), /still running .* after 30 minutes/);
});

test('a queued merge is held when main moved since the checks ran', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  ciRuns = 'tests\tin_progress\t\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  prStates.set(12, openPr(ready.run.headSha as string));
  pushElsewhere(ready.remote, 'moved');
  ciRuns = 'tests\tcompleted\tsuccess\n';
  await pollPRs(Date.now() + 60_000);
  assert.equal(merges().length, 0);
  assert.match(String(kinds('merge.held')[0]?.data.why), /main moved since the checks ran/);
});

test('a repo with workflows never merges the moment its PR opens: it waits for the checks to report', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  openDb().prepare('INSERT INTO ci_steps (repo, sha, workflows, json) VALUES (?, ?, 1, ?)').run(FULL, ready.run.baseSha, '[]');
  ciRuns = 'lint\tcompleted\tsuccess\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  assert.equal(out.stage, 'waiting');
  assert.equal(mainPushes().length, 0, 'no direct push past checks that have not all reported');
  assert.equal(merges().length, 0);
  prStates.set(12, openPr(ready.run.headSha as string));
  // Inside the grace for checks to report it still waits; after it, green merges.
  await pollPRs(Date.now() + 60_000);
  assert.equal(merges().length, 0);
  await pollPRs(Date.now() + 6 * 60_000);
  assert.equal(merges().length, 1);
  assert.equal(storedJob(ready.job.id)?.status, 'merged');
});

test('a queued merge GitHub has put in its merge queue waits, and is not held', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true, protectedBranch: { branch: 'main', at: new Date().toISOString(), detail: 'GH006' } });
  ciRuns = 'tests\tin_progress\t\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  saveRun(out);
  prStates.set(12, openPr(ready.run.headSha as string));
  ciRuns = 'tests\tcompleted\tsuccess\n';
  mergeAnswer = () => ({ stdout: '', stderr: 'X Pull request acme/widgets#12 is already queued to merge\n', code: 1 });
  await pollPRs(Date.now() + 6 * 60_000);
  assert.ok(merges().length >= 1);
  assert.equal(kinds('merge.held').length, 0, 'in flight on GitHub: it waits');
  assert.equal(storedJob(ready.job.id)?.status, 'waiting');
});

// SMADP PR #38 (Dec 2): a Makefile and README change, red only because main was already red (ruff I001, Playwright on ubuntu26.04).
test('red checks that fail on main too do not block a push, and the run notes them', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  ciRuns = 'lint (ruff)\tcompleted\tfailure\ne2e (playwright)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  mainTip = 'c'.repeat(40);
  mainRuns = 'lint (ruff)\tcompleted\tfailure\ne2e (playwright)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.outcome, 'merged');
  assert.equal(kinds('pushed').length, 1);
  const note = kinds('run.note').find((e) => e.data.runId === ready.run.id && /fails on main too/.test(String(e.data.note)));
  assert.ok(note, 'the run says which checks fail on main too');
  assert.match(String(note.data.note), /lint \(ruff\), e2e \(playwright\)/);
  assert.doesNotMatch(String(note.data.note), /\u2014|--/);
});

test('a check that passes on main and fails on the change still blocks, and so does any red when main cannot be read', async () => {
  const ready = await readyRun(checks({ test: 'true', build: 'true' }), { pushMode: true });
  ciRuns = 'lint (ruff)\tcompleted\tfailure\ntests\tcompleted\tfailure\n';
  mainTip = 'c'.repeat(40);
  mainRuns = 'lint (ruff)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  const out = await ship(ready.run, ready.job, ready.repo, inspectionOf(ready.run), ctl(), { reap: async () => [] });
  assert.equal(out.stage, 'waiting');
  assert.equal(kinds('pushed').length, 0);
  assert.match(String(kinds('merge.held')[0]?.data.why), /CI failed on [0-9a-f]{7} \(tests\)/);
});

// ---------------------------------------------------------------- Dec 3: keeping a waiting PR mergeable (pr-update.ts)

test('the PR poll marks a PR GitHub calls CONFLICTING for the city to update, and clears it once MERGEABLE', async () => {
  const { run: r } = await shipPr();
  prStates.set(12, { state: 'OPEN', mergedAt: null, mergeCommit: null, closedAt: null, headRefOid: r.headSha, baseRefName: 'main', mergeable: 'CONFLICTING' });
  const t0 = Date.now();
  await pollPRs(t0);
  assert.ok(ghCalls.some((a) => a[1] === 'view' && a.includes('state,mergedAt,mergeCommit,closedAt,headRefOid,baseRefName,mergeable')));
  assert.equal(storedRun(r.id)?.refresh?.state, 'updating');
  assert.equal(kinds('pr.unmergeable').length, 1);
  prStates.set(12, { state: 'OPEN', mergedAt: null, mergeCommit: null, closedAt: null, headRefOid: r.headSha, baseRefName: 'main', mergeable: 'MERGEABLE' });
  await pollPRs(t0 + PR_POLL_MS);
  assert.equal(storedRun(r.id)?.refresh, null);
});

test('a merge into main has the other waiting PRs on the repo asked about on the next pass', async () => {
  const first = await shipPr();
  // A second waiting PR of the same repo.
  const other: Run = { ...first.out, id: 'run-other', prNumber: 13, prUrl: `https://github.com/${FULL}/pull/13`, startedAt: new Date(Date.now() - 1000).toISOString() };
  saveRun(other);
  const t0 = Date.now();
  await pollPRs(t0);
  const asked = () => ghCalls.filter((a) => a[1] === 'view' && a[2] === '13').length;
  assert.equal(asked(), 1);
  prStates.set(12, { state: 'MERGED', mergedAt: new Date(t0).toISOString(), mergeCommit: { oid: 'a'.repeat(40) }, closedAt: null, headRefOid: first.run.headSha, baseRefName: 'main' });
  await pollPRs(t0 + PR_POLL_MS);
  assert.equal(storedRun(first.run.id)?.outcome, 'merged');
  const before = asked();
  // A second later, well inside PR_POLL_MS: the merge of #12 makes #13 due at once.
  await pollPRs(t0 + PR_POLL_MS + 1000);
  assert.equal(asked(), before + 1, 'asked again right after the merge');
});

/** The run dir's branch merged with main as the mirror now has it: the commit a refresh would push. */
function mergeMainInto(dir: string, jobId: string, opts: { trailer?: boolean } = {}): { merge: string; mainTip: string } {
  git(dir, 'fetch', '-q', mirrorDir(FULL), 'main');
  const mainTip = git(dir, 'rev-parse', 'FETCH_HEAD');
  git(dir, 'merge', '-q', '--no-ff', '-m', `Merge main${opts.trailer === false ? '' : `\n\nPalimpsest-Job: ${jobId}`}`, 'FETCH_HEAD');
  return { merge: git(dir, 'rev-parse', 'HEAD'), mainTip };
}

/** The mirror fetches main as it now stands on the stand-in remote. */
function syncStandIn(): void {
  git(tempDir, '--git-dir', mirrorDir(FULL), 'fetch', '-q', 'origin', '+refs/heads/*:refs/heads/*');
}

test('pushRefresh pushes the merge commit to the PR branch as a fast-forward, never forced', async () => {
  const { remote, job, run: r, dir } = await shipPr();
  pushElsewhere(remote, 'other');
  syncStandIn();
  const { merge, mainTip } = mergeMainInto(dir, job.id);
  const lines: string[] = [];
  await pushRefresh({ ...r, headSha: merge }, getRepo(FULL) as Repo, { previousHead: r.headSha as string, mainTip, signal: ctl(), log: (l) => lines.push(l.text) });
  assert.equal(remoteRef(remote, `refs/heads/palimpsest/${job.id}`), merge);
  assert.notEqual(remoteRef(remote, 'refs/heads/main'), merge, 'main is never touched');
  noForce();
  assert.ok(lines.some((l) => l.includes(`pushed ${merge.slice(0, 7)}`)));
});

test('pushRefresh refuses a commit without the trailer, one that is not the PR head plus main, and a branch that moved', async () => {
  const { remote, job, run: r, dir } = await shipPr();
  pushElsewhere(remote, 'other');
  syncStandIn();
  const branchRef = `refs/heads/palimpsest/${job.id}`;
  const bad = mergeMainInto(dir, job.id, { trailer: false });
  const o = { previousHead: r.headSha as string, mainTip: bad.mainTip, signal: ctl(), log: () => {} };
  await assert.rejects(pushRefresh({ ...r, headSha: bad.merge }, getRepo(FULL) as Repo, o), /Palimpsest-Job trailer/);
  await assert.rejects(pushRefresh({ ...r, headSha: bad.merge }, getRepo(FULL) as Repo, { ...o, previousHead: bad.mainTip }), /not the PR head plus the default branch/);
  assert.equal(remoteRef(remote, branchRef), r.headSha, 'nothing landed');

  // Someone else pushed to the PR branch meanwhile: GitHub refuses the fast-forward, and nothing is forced.
  git(dir, 'reset', '-q', '--hard', r.headSha as string);
  const good = mergeMainInto(dir, job.id);
  const w = join(tempDir, 'his-branch');
  git(tempDir, 'clone', '-q', '-b', `palimpsest/${job.id}`, remote, w);
  writeFileSync(join(w, 'his.txt'), 'his\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'his');
  git(w, 'push', '-q', 'origin', `HEAD:palimpsest/${job.id}`);
  const his = git(w, 'rev-parse', 'HEAD');
  await assert.rejects(pushRefresh({ ...r, headSha: good.merge }, getRepo(FULL) as Repo, o), /GitHub refused it/);
  assert.equal(remoteRef(remote, branchRef), his);
  noForce();
});
