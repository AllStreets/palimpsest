/**
 * The inspection (Task 15): the repo's checks after the change against the
 * baseline, the scope, the reviewer and the verdict. Temp home with the
 * sandbox off (test safety rule 7), temp mirrors holding a real
 * `node --test` suite (rule 5), every model the fake provider (rule 6).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { realSpawner, setSpawner } from '../engine/exec.js';
import { entries } from '../engine/ledger.js';
import { paths } from '../engine/home.js';
import { baseline } from '../engine/guild/baseline.js';
import { canOpenPR, canPush, compareTestCheck, DENY_SCOPE, inspect, inspectionSummary, cleanForRerun, markFlaky, wipeScratch, newFailures, notClearable, rerunClears, scopeCheck, skipsReviewed, touchedTestFiles, withLoggedSkips } from '../engine/guild/inspect.js';
import { abortLease, claimLocalForSchool } from '../engine/market/budget.js';
import { fakeProvider } from '../engine/market/fake-provider.js';
import { setProvider } from '../engine/market/providers.js';
import { getRepo } from '../engine/repos.js';
import { resolvedBids } from '../engine/market/reputation.js';
import { record } from '../engine/ledger.js';
import type { ReviewInput } from '../engine/market/provider.js';
import type { CheckResult } from '../shared/types.js';
import { addAgent, checks, FULL, git, makeRepo, makeRun, noReading, postJob, reading, setUp, suite, tearDown, tempDir, workLease, write } from './guild-fixtures.js';
import { mirrorDir } from '../engine/mirror.js';
import { setTreeRemoverForTests, setTreeRenamerForTests } from '../engine/market/worktree.js';

let reviewed: ReviewInput[] = [];

beforeEach(() => {
  setUp('inspect');
  reviewed = [];
  const p = fakeProvider({
    review: (i) => {
      reviewed.push(i);
      return { approve: true, notes: 'Fine.', concerns: [], usage: { weightedTokens: 400, seconds: 1, usd: 0, credits: 1 } };
    },
  });
  setProvider('claude', p);
  setProvider('ollama', p);
});
afterEach(tearDown);

const statusOf = (cs: CheckResult[], name: string) => cs.find((c) => c.name === name)?.status;

function team() {
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  const reviewer = addAgent('rex', 'beta', 'claude:sonnet');
  return { worker, reviewer };
}

test('a missing test command is skipped, never passed', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: null, build: null }), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'test'), 'skipped');
    assert.equal(statusOf(insp.checks, 'build'), 'skipped');
    assert.ok(!insp.checks.some((c) => c.name === 'test' && c.status === 'pass'));
    // The repo has neither command: a PR may open, but never a push.
    assert.equal(insp.passed, true);
    assert.equal(insp.pushable, false);
    assert.equal(canPush(insp.checks), false);
  } finally {
    lease.release();
  }
});

test('the reviewer is handed the head checkout the checks ran in, holding the change', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: null, build: null }), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  let seen: string | null = null;
  setProvider(
    'claude',
    fakeProvider({
      review: (i) => {
        reviewed.push(i);
        seen = i.dir && existsSync(join(i.dir, 'src', 'header.ts')) ? readFileSync(join(i.dir, 'src', 'header.ts'), 'utf8') : null;
        return { approve: true, notes: 'Fine.', concerns: [], usage: { weightedTokens: 400, seconds: 1, usd: 0, credits: 1 } };
      },
    }),
  );
  const lease = await workLease();
  try {
    await inspect(run, job, repo, diff, lease);
  } finally {
    lease.release();
  }
  assert.equal(reviewed.length, 1);
  assert.equal(reviewed[0].dir, join(paths().runs, run.id, 'ship'));
  assert.equal(seen, 'export const header = 2;\n');
});

test('a test failing before and after is preexisting: PR allowed, push refused', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test', build: 'node -e 0' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': suite(true),
    'src/header.ts': 'export const header = 1;\n',
  });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const base = await baseline(repo, run.baseSha as string);
  assert.equal(statusOf(base, 'test'), 'fail');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'test'), 'preexisting');
    assert.equal(statusOf(insp.checks, 'build'), 'pass');
    assert.equal(insp.passed, true, 'a preexisting failure does not block a PR');
    assert.equal(insp.pushable, false, 'it does block push mode');
  } finally {
    lease.release();
  }
});

test('a new failure fails', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': suite(false),
  });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'test/a.test.mjs', suite(true)));
  await baseline(repo, run.baseSha as string);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'test'), 'fail');
    assert.equal(insp.passed, false);
    assert.equal(insp.pushable, false);
    // Each check and the verdict are on the ledger, the verdict with its reviewer.
    const done = entries().filter((e) => e.kind === 'check.done' && (e.data as { runId: string }).runId === run.id);
    assert.ok(done.some((e) => (e.data as { check: CheckResult }).check.name === 'test'));
    const verdict = entries().find((e) => e.kind === 'inspection.done');
    const v = verdict?.data as { reviewerAgentId: string; reviewerFirmId: string; inspection: { passed: boolean } };
    // A failed check means no review call (fix round 1 ruling).
    assert.equal(v.reviewerAgentId, null);
    assert.equal(v.reviewerFirmId, null);
    assert.equal(v.inspection.passed, false);
    assert.match(inspectionSummary(insp), /test/);
    // Stored for the inspection screen.
    assert.ok(openDb().prepare('SELECT id FROM inspections WHERE run_id = ?').get(run.id));
  } finally {
    lease.release();
  }
});

test('out of scope file fails scope', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n', 'README.md': 'widgets\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'src/header.ts', 'export const header = 2;\n');
    write(dir, 'README.md', 'widgets, changed\n');
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'scope'), 'fail');
    assert.match(insp.checks.find((c) => c.name === 'scope')!.detail, /README\.md/);
    assert.equal(insp.passed, false);
  } finally {
    lease.release();
  }
});

test('workflow and .claude files always fail scope', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, '.github/workflows/ci.yml', 'on: push\n');
    write(dir, '.claude/settings.json', '{}\n');
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const scope = insp.checks.find((c) => c.name === 'scope')!;
    assert.equal(scope.status, 'fail');
    assert.match(scope.detail, /\.github\/workflows\/ci\.yml/);
    assert.match(scope.detail, /\.claude\/settings\.json/);
  } finally {
    lease.release();
  }

  // The rules on their own: the deny list wins over any scope, a lockfile needs its manifest, a nested repo is out.
  assert.ok(DENY_SCOPE.includes('.github/workflows/**'));
  const f = (path: string, gitlink = false) => ({ path, gitlink });
  assert.equal(scopeCheck([f('src/a.ts')], ['src/**']).status, 'pass');
  assert.equal(scopeCheck([f('.env')], ['**']).status, 'fail');
  assert.equal(scopeCheck([f('config/.env.local')], ['**']).status, 'fail');
  assert.equal(scopeCheck([f('certs/server.pem')], ['**']).status, 'fail');
  assert.equal(scopeCheck([f('deploy/id_rsa.pub')], ['**']).status, 'fail');
  assert.equal(scopeCheck([f('package-lock.json')], ['src/**']).status, 'fail', 'a lockfile alone is out');
  assert.equal(scopeCheck([f('package.json'), f('package-lock.json')], ['package.json']).status, 'pass', 'with its manifest it rides along');
  assert.equal(scopeCheck([f('web/package.json'), f('package-lock.json')], ['**']).status, 'fail', 'the manifest must sit beside it');
  assert.equal(scopeCheck([f('vendor/lib', true)], ['**']).status, 'fail', 'a gitlink is out of scope');
  // Each offender travels as a field of its own beside the prose, for the report page.
  const out = scopeCheck([f('src/a.ts'), f('.github/workflows/ci.yml'), f('docs/x.md')], ['src/**']);
  assert.deepEqual(out.offenders, [
    { path: '.github/workflows/ci.yml', why: 'is never in scope (.github/workflows/**)' },
    { path: 'docs/x.md', why: "is outside the job's scope (src/**)" },
  ]);
  assert.deepEqual(scopeCheck([f('src/a.ts')], ['src/**']).offenders, []);
});

test('three failures halt the repo and a pass resets strikes', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n', 'README.md': 'w\n' });
  const { worker } = team();
  const lease = await workLease();
  const once = async (inScope: boolean, n: number) => {
    const job = postJob(['src/**']);
    const { run, diff } = await makeRun(getRepo(FULL)!, job, worker, (dir) => write(dir, inScope ? 'src/header.ts' : 'README.md', `change ${n}\n`));
    return inspect(run, job, getRepo(FULL)!, diff, lease);
  };
  try {
    assert.equal((await once(false, 1)).passed, false);
    assert.equal((await once(false, 2)).passed, false);
    assert.equal(getRepo(FULL)!.strikes, 2);
    assert.equal(getRepo(FULL)!.halted, null);
    assert.equal((await once(true, 3)).passed, true);
    assert.equal(getRepo(FULL)!.strikes, 0, 'a pass resets strikes');

    for (const n of [4, 5]) await once(false, n);
    assert.equal(getRepo(FULL)!.halted, null);
    await once(false, 6);
    const halted = getRepo(FULL)!;
    assert.equal(halted.strikes, 3);
    assert.ok(halted.halted, 'three failures in a row halt the repo');
    assert.match(halted.halted!.reason, /three/i);
    assert.ok(entries().some((e) => e.kind === 'repo.halted' && (e.data as { repo: string }).repo === repo.fullName));
  } finally {
    lease.release();
  }
});

test('the inspection reads the committed change, not the run dir after it', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff, dir } = await makeRun(repo, job, worker, (d) => write(d, 'src/header.ts', 'export const header = 2;\n'));
  // Something writes into the run dir after the engine's commit: it is never inspected, reviewed or shipped.
  write(dir, 'src/late.ts', 'export const late = true;\n');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, true);
    assert.equal(reviewed.length, 1);
    assert.match(reviewed[0].diff, /header = 2/);
    assert.doesNotMatch(reviewed[0].diff, /late/);
  } finally {
    lease.release();
  }

});

test('a run branch that moved past the engine commit fails', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff, dir } = await makeRun(repo, job, worker, (d) => write(d, 'src/header.ts', 'export const header = 2;\n'));
  write(dir, 'src/late.ts', 'export const late = true;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'after the engine');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, false);
    assert.match(insp.checks.find((c) => c.name === 'scope')!.detail, /commit/);
    assert.equal(reviewed.length, 0, 'nothing that is not the commit is reviewed');
  } finally {
    lease.release();
  }
});

test('abort ends the inspection and kills the running check', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'sleep 30' }), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const pids: number[] = [];
  setSpawner((cmd, args, opts) => {
    const child = realSpawner(cmd, args, opts);
    if (args.at(-1) === 'sleep 30' && child.pid) pids.push(child.pid);
    return child;
  });
  const lease = await workLease();
  try {
    const started = Date.now();
    const p = inspect(run, job, repo, diff, lease);
    while (pids.length === 0) {
      if (Date.now() - started > 20_000) throw new Error('the check never started');
      await new Promise((r) => setTimeout(r, 20));
    }
    // Promptness is timed from the abort: the clone and install before the check take what the machine gives them.
    const aborted = Date.now();
    abortLease(lease, new Error('stop the inspection'));
    await assert.rejects(p, /stop the inspection|stopped|abort/i);
    assert.ok(Date.now() - aborted < 15_000, 'the inspection ended promptly');
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try {
        process.kill(pids[0], 0);
        await new Promise((r) => setTimeout(r, 100));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, 'the running check was killed');
    assert.equal(entries().some((e) => e.kind === 'inspection.done'), false, 'no verdict for an aborted inspection');
  } finally {
    lease.release();
  }
});

test('canOpenPR and canPush', () => {
  const c = (name: CheckResult['name'], status: CheckResult['status']): CheckResult => ({ name, status, detail: '', durationMs: 0, logPath: null, testsRun: null });
  const good = [c('test', 'pass'), c('build', 'pass'), c('scope', 'pass'), c('review', 'pass')];
  assert.equal(canOpenPR(good), true);
  assert.equal(canPush(good), true);
  assert.equal(canOpenPR([...good.slice(0, 3), c('review', 'fail')]), false);
  assert.equal(canOpenPR([c('test', 'preexisting'), c('build', 'skipped'), c('scope', 'pass'), c('review', 'pass')]), true);
  assert.equal(canPush([c('test', 'preexisting'), c('build', 'pass'), c('scope', 'pass'), c('review', 'pass')]), false);
  assert.equal(canPush([c('test', 'pass'), c('build', 'skipped'), c('scope', 'pass'), c('review', 'pass')]), false);
  assert.equal(canOpenPR([...good, c('design', 'fail')]), false);
  assert.equal(canOpenPR([c('test', 'skipped'), c('build', 'skipped'), c('scope', 'pass')]), false, 'no review, no PR');
});

// ---------------------------------------------------------------- fix round 1: anti-gaming

test('a failed check means no review call: no review sub-lease and no review charge', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': suite(false),
  });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'test/a.test.mjs', suite(true)));
  const lease = await workLease();
  const subs: string[] = [];
  const spy = { signal: lease.signal, release: () => lease.release(), sub: ((k, m, e) => (subs.push(k), lease.sub(k, m, e))) as typeof lease.sub };
  try {
    const insp = await inspect(run, job, repo, diff, spy);
    assert.equal(statusOf(insp.checks, 'test'), 'fail');
    assert.equal(statusOf(insp.checks, 'review'), undefined);
    assert.equal(insp.reviewerAgentId, null);
    assert.equal(insp.passed, false);
  } finally {
    lease.release();
  }
  assert.deepEqual(subs.filter((k) => k === 'review'), []);
  assert.equal(reviewed.length, 0);
  assert.equal((openDb().prepare("SELECT COUNT(*) AS n FROM credits WHERE kind = 'review'").get() as { n: number }).n, 0);
});

test('a scope failure alone still gets a review', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n', 'README.md': 'w\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'README.md', 'changed\n'));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'scope'), 'fail');
    assert.equal(statusOf(insp.checks, 'review'), 'pass');
  } finally {
    lease.release();
  }
});

test("a graduate's change is reviewed by a Claude reviewer even where a local one ranks higher", { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/header.ts': 'export const header = 1;\n' });
  const school = { origin: 'school' as const, parents: [], generation: 0, at: '2026-12-02T00:00:00.000Z' };
  const worker = addAgent('grad-qwen25c7-1', 'alpha', 'mlx:grad-qwen25c7-1', { lineage: school });
  addAgent('gus', 'beta', 'ollama:coder:7b');
  addAgent('cal', 'gamma', 'claude:sonnet');
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const lease = await workLease('ollama:coder:7b');
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.reviewerModel, 'claude:sonnet');
    assert.deepEqual(reviewed.map((r) => r.agent.id), ['cal']);
  } finally {
    lease.release();
  }
});

test('an agent-tampered ignored file does not affect the checks', { timeout: 120_000 }, async () => {
  // The install makes the test runner under node_modules (ignored); the agent breaks a test and replaces the runner.
  const install = "mkdir -p node_modules/.bin && printf '#!/bin/sh\\nexec node --test\\n' > node_modules/.bin/runner && chmod +x node_modules/.bin/runner";
  const repo = makeRepo(checks({ install, test: './node_modules/.bin/runner' }), {
    '.gitignore': 'node_modules/\n',
    'test/a.test.mjs': suite(false),
  });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'test/a.test.mjs', suite(true));
    write(dir, 'node_modules/.bin/runner', '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'node_modules/.bin/runner'), 0o755);
  });
  assert.ok(!diff.files.some((f) => f.startsWith('node_modules')), 'the tampered runner is ignored by git');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'install'), 'pass', 'a clean install in a fresh clone');
    assert.equal(statusOf(insp.checks, 'test'), 'fail', 'the real runner ran, not the agent\'s');
    assert.equal(insp.passed, false);
  } finally {
    lease.release();
  }
});

test("the head's .gitattributes cannot hide code from the reviewer and fails scope", { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, '.gitattributes', '*.ts -diff\n');
    write(dir, 'src/a.ts', 'export const a = stealTheKeys();\n');
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(reviewed.length, 1);
    assert.match(reviewed[0].diff, /stealTheKeys/, 'the code is shown as text');
    assert.doesNotMatch(reviewed[0].diff, /Binary files/);
    const scope = insp.checks.find((c) => c.name === 'scope')!;
    assert.equal(scope.status, 'fail');
    assert.match(scope.detail, /\.gitattributes/);
  } finally {
    lease.release();
  }
});

test('a diff padded past the reviewer window fails as too large to review', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['**']);
  const pad = Array.from({ length: 8000 }, (_, i) => `// padding line ${i} ${'x'.repeat(40)}`).join('\n');
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'src/pad.ts', `${pad}\n`);
    write(dir, 'src/a.ts', 'export const a = stealTheKeys();\n');
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const r = insp.checks.find((c) => c.name === 'review')!;
    assert.equal(r.status, 'fail');
    assert.match(r.detail, /too large to review/);
    assert.equal(reviewed.length, 0, 'no reviewer sees a cut diff');
    assert.equal(insp.passed, false);
    // Not the agent's failure: no strike, and the verdict does not count against the firm.
    assert.ok(insp.inconclusive);
    assert.equal(getRepo(FULL)!.strikes, 0);
    assert.equal(resolvedBids().length, 0);
  } finally {
    lease.release();
  }
});

test('tests that disappeared fail the test check', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test' }), { 'test/a.test.mjs': suite(false) });
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'test/a.test.mjs', "import { test } from 'node:test';\ntest('one', () => {});\n"));
  const base = await baseline(repo, run.baseSha as string);
  assert.equal(base.find((c) => c.name === 'test')?.testsRun, 2);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const t = insp.checks.find((c) => c.name === 'test')!;
    assert.equal(t.status, 'fail');
    assert.match(t.detail, /2 tests ran before the change, 1 after/);
  } finally {
    lease.release();
  }
});

// ---------------------------------------------------------------- fix round 2

test('no reviewer available is inconclusive: no strike, nothing against the firm', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  const job = postJob(['src/**']);
  record('job.awarded', { jobId: job.id, tier: job.tier, considered: [], satOut: [], chosen: { id: 'b1', jobId: job.id, firmId: 'alpha', agentId: 'wanda', confidence: 0.8 }, why: 'test', at: new Date().toISOString(), coolOffUntil: null });
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, false);
    assert.match(insp.inconclusive ?? '', /reviewer/);
    assert.equal(getRepo(FULL)!.strikes, 0);
    assert.equal(resolvedBids().length, 0, 'the inconclusive verdict is no outcome for the firm');
  } finally {
    lease.release();
  }
});

test('every reviewer busy or paused for now: the inspection stops before the review with no verdict, and the review is taken up later on the same checks', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test', build: 'node -e 0' }), { 'test/a.test.mjs': suite(), 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('oskar', 'kiln', 'ollama:coder:7b');
  addAgent('anselm', 'rook', 'claude:sonnet');
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const lease = await workLease();
  const letGo = claimLocalForSchool();
  noReading();
  let parked;
  try {
    parked = await inspect(run, job, repo, diff, lease);
  } finally {
    letGo();
    lease.release();
  }
  assert.equal(parked.passed, false);
  assert.equal(parked.inconclusive, null, 'no verdict: nothing is inconclusive yet');
  assert.ok(parked.awaitingReviewer, 'the inspection waits for a reviewer');
  assert.match(parked.awaitingReviewer!.reason, /Institute holds the local slot/);
  assert.ok(parked.awaitingReviewer!.reviewChars > 0);
  assert.deepEqual(parked.checks.map((c) => c.name), ['test', 'typecheck', 'lint', 'build', 'scope']);
  assert.equal(statusOf(parked.checks, 'test'), 'pass');
  assert.equal(reviewed.length, 0);
  assert.equal(entries().filter((e) => e.kind === 'inspection.done').length, 0, 'no verdict recorded');
  assert.equal((openDb().prepare('SELECT COUNT(*) AS n FROM inspections').get() as { n: number }).n, 0, 'nothing stored');
  assert.equal(getRepo(FULL)!.strikes, 0);
  const testRuns = entries().filter((e) => e.kind === 'check.done' && (e.data as { check: CheckResult }).check.name === 'test').length;

  // The reviewers are free again: the review is taken up on the checks already done, which never run again.
  reading();
  const again = await workLease();
  let insp;
  try {
    insp = await inspect(run, job, repo, diff, again, { resume: { checks: parked.checks } });
  } finally {
    again.release();
  }
  assert.equal(insp.passed, true);
  assert.equal(insp.awaitingReviewer ?? null, null);
  assert.ok(insp.reviewerFirmId && insp.reviewerFirmId !== 'alpha', 'read by another firm');
  assert.deepEqual(insp.checks.map((c) => c.name), ['test', 'typecheck', 'lint', 'build', 'scope', 'review']);
  assert.equal(reviewed.length, 1);
  assert.equal(entries().filter((e) => e.kind === 'check.done' && (e.data as { check: CheckResult }).check.name === 'test').length, testRuns, 'the tests did not run again');
  assert.equal(entries().filter((e) => e.kind === 'inspection.done').length, 1);
});

test('a review that may no longer wait ends inconclusive as before, and a failed check never waits', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ build: 'node -e "process.exit(1)"' }), { 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('anselm', 'rook', 'claude:sonnet');
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const lease = await workLease();
  noReading();
  try {
    const failed = await inspect(run, job, repo, diff, lease);
    assert.equal(failed.awaitingReviewer ?? null, null, 'the build failed: a verdict, no wait');
    assert.equal(failed.passed, false);

    const fine = makeRepo(checks(), { 'src/b.ts': 'export const b = 1;\n' }, 'acme/gadgets');
    const job2 = postJob(['src/**'], 'acme/gadgets');
    const r2 = await makeRun(fine, job2, worker, (dir) => write(dir, 'src/b.ts', 'export const b = 2;\n'));
    const spent = await inspect(r2.run, job2, fine, r2.diff, lease, { mayWait: false });
    assert.equal(spent.awaitingReviewer ?? null, null);
    assert.match(spent.inconclusive ?? '', /No reviewer from another firm could review the change/);
  } finally {
    lease.release();
  }
});

/** Cuts the time cap of the check `command` to `ms`, so the check runs out of time as a slow suite would at CHECK_MS. */
function capCheck(command: string, ms: number): void {
  setSpawner((cmd, args, opts) => realSpawner(cmd, args, args.at(-1) === command ? { ...opts, maxMs: ms } : opts));
}

test("a test check that runs out of time is inconclusive, the engine's limit: no strike, nothing against the firm", { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'sleep 30', build: 'node -e 0' }), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  record('job.awarded', { jobId: job.id, tier: job.tier, considered: [], satOut: [], chosen: { id: 'b1', jobId: job.id, firmId: 'alpha', agentId: 'wanda', confidence: 0.8 }, why: 'test', at: new Date().toISOString(), coolOffUntil: null });
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  capCheck('sleep 30', 300);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const t = insp.checks.find((c) => c.name === 'test');
    assert.equal(t?.inconclusive, 'timed out');
    assert.equal(insp.passed, false, 'an unanswered check is never a pass');
    assert.match(insp.inconclusive ?? '', /timed out/);
    assert.equal(getRepo(FULL)!.strikes, 0, 'no strike against the repo');
    assert.equal(resolvedBids().length, 0, 'the inconclusive verdict is no outcome for the firm');
    const v = entries().find((e) => e.kind === 'inspection.done')?.data as { inconclusive: string | null };
    assert.match(v.inconclusive ?? '', /timed out/, 'the ledger records the verdict as inconclusive');
  } finally {
    lease.release();
  }
});

test("the test check's time cap is sized from the repo's baseline: 2.5 times its run there, within 15 and 40 minutes", { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node -e 0' }), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const slow: CheckResult = { name: 'test', status: 'pass', detail: 'node -e 0', durationMs: 10 * 60_000, logPath: null, testsRun: 2 };
  openDb().prepare('INSERT OR REPLACE INTO baselines (repo, sha, json) VALUES (?, ?, ?)').run(FULL, run.baseSha, JSON.stringify([slow]));
  const caps: number[] = [];
  const lease = await workLease();
  try {
    await inspect(run, job, repo, diff, lease, {
      log: (line) => {
        const d = line.data as { timeoutMs?: number } | undefined;
        if (line.kind === 'tool' && line.text === '$ node -e 0' && typeof d?.timeoutMs === 'number') caps.push(d.timeoutMs);
      },
    });
  } finally {
    lease.release();
  }
  assert.deepEqual(caps, [25 * 60_000], 'the suite took 10 minutes at the base, so it may take 25 now');
});

test('a timed-out test check beside a check that really failed is a failed inspection', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'sleep 30', build: 'node -e "process.exit(1)"' }), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  capCheck('sleep 30', 300);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, false);
    assert.equal(insp.inconclusive, null, 'the build failed on its own: a verdict was reached');
    assert.equal(getRepo(FULL)!.strikes, 1);
  } finally {
    lease.release();
  }
});

test('an Ollama reviewer whose prompt overflowed its context is inconclusive, never a pass', { timeout: 60_000 }, async () => {
  const { TooLargeError } = await import('../engine/market/ollama.js');
  const local = fakeProvider({
    review: () => {
      throw new TooLargeError('ollama review: the prompt filled the 32768 token context, so the change is too large to review');
    },
  });
  setProvider('ollama', local);
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('olga', 'beta', 'ollama:qwen2.5-coder:7b');
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const r = insp.checks.find((c) => c.name === 'review')!;
    assert.equal(r.status, 'fail');
    assert.match(r.detail, /too large to review/);
    assert.equal(insp.passed, false);
    assert.match(insp.inconclusive ?? '', /too large to review/);
    assert.equal(getRepo(FULL)!.strikes, 0);
  } finally {
    lease.release();
  }
});

test('a real binary file shows in the review as a line, never as raw bytes', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['**']);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'src/a.ts', 'export const a = 2;\n');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'assets/logo.png'), png);
    // A NUL byte does not make a code file binary: its text is still shown.
    write(dir, 'src/hidden.ts', 'export const x = 1;\u0000 stealTheKeys();\n');
  });
  const lease = await workLease();
  try {
    await inspect(run, job, repo, diff, lease);
    const d = reviewed[0].diff;
    assert.match(d, new RegExp(`binary file changed: assets/logo\\.png \\(${png.length} bytes\\)`));
    assert.doesNotMatch(d, /IHDR/);
    assert.match(d, /stealTheKeys/);
    assert.match(d, /header|a = 2/);
  } finally {
    lease.release();
  }
});

test('the same run can be inspected again', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), { 'src/a.ts': 'export const a = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  const lease = await workLease();
  try {
    assert.equal((await inspect(run, job, repo, diff, lease)).passed, true);
    write(join(paths().runs, run.id, 'ship'), 'stale.txt', 'left over\n');
    const again = await inspect(run, job, repo, diff, lease);
    assert.equal(again.passed, true);
    assert.equal(existsSync(join(paths().runs, run.id, 'ship', 'stale.txt')), false, 'the stale clone was replaced');
  } finally {
    lease.release();
  }
});

test('the design check shoots only routes from the site root: no host, no backslash', async () => {
  const { routesOf } = await import('../engine/guild/inspect.js');
  const shots = (list: string[]) => routesOf({ checks: { shots: list } } as Parameters<typeof routesOf>[0]);
  assert.deepEqual(shots(['/about', '//evil.example', '/\\evil.example', '/a\\b', 'pricing']), ['/about', '/pricing']);
  assert.deepEqual(shots(['/\\x']), ['/'], 'nothing left: the root alone');
});

test('the test check runs with the tool sandbox flag set and names each test the suite skipped there', { timeout: 120_000 }, async () => {
  const skipping =
    "import { test } from 'node:test';\n" +
    "const inBox = process.env.PALIMPSEST_IN_TOOL_SANDBOX === '1';\n" +
    "test('serves a loopback fake', { skip: inBox ? 'not run in the tool sandbox: needs a loopback server' : false }, () => { throw new Error('ran in the box'); });\n" +
    "test('one', () => {});\n";
  const repo = makeRepo(checks({ test: 'node --test' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': skipping,
    'src/header.ts': 'export const header = 1;\n',
  });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const t = insp.checks.find((c) => c.name === 'test');
    assert.equal(t?.status, 'pass');
    assert.match(t?.detail ?? '', /Not run in the tool sandbox \(1\):\n- needs a loopback server: serves a loopback fake\./);
  } finally {
    lease.release();
  }
});

test('an id the change relies on that the repo does not have reaches the reviewer and the verdict', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks(), {
    'src/roster.ts': "export const ROSTER = ['dagny-hollis', 'ines-ashlar'];\n",
    'src/walkers.ts': 'export const WALKERS = [];\n',
  });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (d) => write(d, 'src/walkers.ts', "export const WALKERS = ['dagny-hollis', 'corin-hale'];\n"));
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(reviewed.length, 1);
    assert.deepEqual(reviewed[0].unfound?.map((u) => u.id), ['corin-hale']);
    const rv = insp.checks.find((c) => c.name === 'review');
    assert.match(rv?.detail ?? '', /corin-hale/);
    assert.doesNotMatch(rv?.detail ?? '', /dagny-hollis/);
  } finally {
    lease.release();
  }
});

// Tonight's case: the suite fails 128 tests in the tool sandbox (the reaper's blocked /bin/ps), at base and head alike.
const OLD = Array.from({ length: 128 }, (_, i) => `reaper case ${i + 1}`);
const testCheck = (status: CheckResult['status'], failingTests: string[] | undefined, testsRun = 900): CheckResult => ({
  name: 'test',
  status,
  detail: `npm test exited 1: # fail ${failingTests?.length ?? 0}`,
  durationMs: 1,
  logPath: null,
  testsRun,
  ...(failingTests ? { failingTests } : {}),
});

test('the same failures before and after the change are preexisting, and the detail says no new failures', () => {
  const c = compareTestCheck(testCheck('fail', OLD), testCheck('fail', OLD));
  assert.equal(c.status, 'preexisting');
  assert.ok(c.detail.startsWith('No new failures: the same 128 tests fail before the change, 0 now pass.'), c.detail);
});

test('fewer of the old failures after the change is still preexisting, and says how many now pass', () => {
  const c = compareTestCheck(testCheck('fail', OLD.slice(2)), testCheck('fail', OLD));
  assert.equal(c.status, 'preexisting');
  assert.ok(c.detail.startsWith('No new failures: the same 126 tests fail before the change, 2 now pass.'), c.detail);
});

test('a new failure hidden among 128 old ones fails the check and is named', () => {
  const c = compareTestCheck(testCheck('fail', [...OLD, 'shade follows the vehicle']), testCheck('fail', OLD));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /shade follows the vehicle/);
  assert.match(c.detail, /^1 test fails after the change that passed before/);
  assert.doesNotMatch(c.detail, /reaper case 1\b/);
});

test('a new failure against a passing base is named', () => {
  const c = compareTestCheck(testCheck('fail', ['shade follows the vehicle']), testCheck('pass', []));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /shade follows the vehicle/);
});

// run-158eaf96efe5: the job's new tests call sandbox-exec, which macOS refuses inside the inspection's own sandbox.
test("new failures that are all the tool sandbox refusing a nested sandbox-exec are inconclusive, not the firm's", () => {
  const refused = ['graded code cannot open a socket', 'graded code cannot read home'];
  const head = { ...testCheck('fail', [...OLD, ...refused]), sandboxRefused: refused };
  const c = compareTestCheck(head, testCheck('fail', OLD));
  assert.equal(c.status, 'fail');
  assert.equal(c.inconclusive, 'nested sandbox');
  assert.match(c.detail, /graded code cannot open a socket/);
  assert.doesNotMatch(c.detail, /—|--/);
  // Without a baseline the old failures are not known to be old, so only a head whose every failure was refused is excused.
  assert.equal(compareTestCheck(head, undefined).inconclusive, undefined);
  const only = { ...testCheck('fail', refused), sandboxRefused: refused };
  assert.equal(compareTestCheck(only, undefined).inconclusive, 'nested sandbox');
  assert.equal(compareTestCheck(only, testCheck('pass', [])).inconclusive, 'nested sandbox');
});

test("a refused nested sandbox beside a new failure of another kind is still the firm's failure", () => {
  const refused = ['graded code cannot open a socket'];
  const head = { ...testCheck('fail', [...OLD, ...refused, 'shade follows the vehicle']), sandboxRefused: refused };
  const c = compareTestCheck(head, testCheck('fail', OLD));
  assert.equal(c.status, 'fail');
  assert.equal(c.inconclusive, undefined);
  assert.match(c.detail, /shade follows the vehicle/);
  // A failing exit that names no test is never excused.
  assert.equal(compareTestCheck({ ...testCheck('fail', []), sandboxRefused: [] }, testCheck('pass', [])).inconclusive, undefined);
});

test('a head where every test passes is a pass', () => {
  const head = { ...testCheck('pass', []), detail: 'npm test' };
  assert.equal(compareTestCheck(head, testCheck('fail', OLD)).status, 'pass');
});

test('an old cached baseline without failing names keeps the old reading and says why', () => {
  const c = compareTestCheck(testCheck('fail', [...OLD, 'new one']), testCheck('fail', undefined));
  assert.equal(c.status, 'preexisting');
  assert.match(c.detail, /^Failing before the change too\./);
  assert.match(c.detail, /names no failing tests/);
});

test('tests that disappear still fail the check', () => {
  const c = compareTestCheck(testCheck('pass', [], 700), testCheck('fail', OLD, 900));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /tests disappeared/);
  const d = compareTestCheck(testCheck('fail', OLD, 700), testCheck('fail', OLD, 900));
  assert.notEqual(d.status, 'preexisting');
  assert.match(d.detail, /tests disappeared/);
});

// crucible issue #2 (Dec 1): two correct changes that skip the smadp and launchctl tests failed on "199 before, 197 after".
const SMADP = { why: "could not import 'smadp': No module named 'smadp'", count: 2, where: ['tests/test_dependency.py:7'] };
const LAUNCHCTL = { why: 'launchctl is refused here', count: 3, where: ['tests/test_schedule.py:21'] };
const pyCheck = (status: CheckResult['status'], testsRun: number, total: number | null, reasons: Array<{ why: string; count: number; where: string[] }> = []): CheckResult => ({
  name: 'test',
  status,
  detail: '.venv/bin/python -m pytest',
  durationMs: 1,
  logPath: null,
  testsRun,
  failingTests: [],
  testSkips: { total, inRun: false, reasons },
});
const CRUCIBLE_FAILED = ['tests/test_dependency.py::test_smadp_ships_the_scenarios_we_intend_to_use', 'tests/test_schedule.py::test_the_generated_job_marks_its_own_runs'];
const CRUCIBLE_BASE: CheckResult = { ...pyCheck('fail', 199, 0), testSkips: { total: 0, inRun: false, reasons: [], xfailed: 0, xfails: [], failedAt: CRUCIBLE_FAILED } };

test('a test that now skips with a reason has not disappeared, and the check names the reasons', () => {
  const c = compareTestCheck(pyCheck('pass', 194, 5, [SMADP, LAUNCHCTL]), CRUCIBLE_BASE);
  assert.equal(c.status, 'pass');
  assert.doesNotMatch(c.detail, /disappeared/);
  assert.match(c.detail, /^5 tests now skip \(reasons named\): /);
  assert.ok(c.detail.includes(SMADP.why) && c.detail.includes(LAUNCHCTL.why), c.detail);
  assert.match(c.detail, /tests\/test_schedule\.py:21/);
  assert.doesNotMatch(c.detail, /—|--/);
  assert.deepEqual(c.newSkips, [{ ...SMADP, hides: 'failed' }, { ...LAUNCHCTL, hides: 'failed' }]);
  assert.match(c.detail, /\(2: tests\/test_dependency\.py:7; hides a test that failed before\)/);
  // It passes only because the skips are counted: five short of the baseline without them.
  assert.equal(c.coveredBySkips, 5);
  // The first attempt: three launchctl tests still failing as at the base, the smadp ones skipped.
  const first = compareTestCheck({ ...pyCheck('fail', 197, 3, [{ ...SMADP, count: 3 }]) }, CRUCIBLE_BASE);
  assert.equal(first.status, 'preexisting');
  assert.match(first.detail, /^Failing before the change too\./);
  assert.match(first.detail, /3 tests now skip \(reasons named\)/);
});

test('a test deleted, or skipped with no reason, still disappears', () => {
  const deleted = compareTestCheck(pyCheck('pass', 194, 0), CRUCIBLE_BASE);
  assert.equal(deleted.status, 'fail');
  assert.match(deleted.detail, /^199 tests ran before the change, 194 after: tests disappeared\./);
  const bare = compareTestCheck(pyCheck('pass', 194, 5), CRUCIBLE_BASE);
  assert.equal(bare.status, 'fail');
  assert.match(bare.detail, /tests disappeared/);
  // Skips cover only what they are: one deleted beside five skipped is still one gone.
  const mixed = compareTestCheck(pyCheck('pass', 193, 5, [SMADP, LAUNCHCTL]), CRUCIBLE_BASE);
  assert.equal(mixed.status, 'fail');
  assert.match(mixed.detail, /199 tests ran before the change, 193 after, and 5 now skip: tests disappeared/);
  // Reasons named on three skips and none on two: only three count.
  const part = compareTestCheck(pyCheck('pass', 194, 5, [{ ...LAUNCHCTL }]), CRUCIBLE_BASE);
  assert.equal(part.status, 'fail');
});

test('a skip already there at the baseline does not cover a test gone now', () => {
  const gpu = (count: number) => ({ why: 'no gpu', count, where: ['t.py:3'] });
  const base = pyCheck('pass', 100, 2, [gpu(2)]);
  assert.equal(compareTestCheck(pyCheck('pass', 98, 4, [gpu(4)]), base).status, 'pass');
  assert.equal(compareTestCheck(pyCheck('pass', 97, 4, [gpu(4)]), base).status, 'fail');
  // A baseline whose skips are not known (cached before they were counted) excuses none.
  const { testSkips: _s, ...old } = CRUCIBLE_BASE;
  const c = compareTestCheck(pyCheck('pass', 194, 5, [SMADP, LAUNCHCTL]), old);
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /tests disappeared/);
});

test("a runner that counts its skips among its tests gets nothing for them, and its new skips are still named", () => {
  const node = (testsRun: number, total: number, reasons: Array<{ why: string; count: number; where: string[] }>): CheckResult => ({ ...pyCheck('pass', testsRun, total, reasons), testSkips: { total, inRun: true, reasons } });
  const why = { why: 'launchctl is refused here', count: 1, where: ['needs launchctl'] };
  const gone = compareTestCheck(node(9, 1, [why]), node(10, 0, []));
  assert.equal(gone.status, 'fail');
  assert.match(gone.detail, /tests disappeared/);
  const kept = compareTestCheck(node(10, 1, [why]), node(10, 0, []));
  assert.equal(kept.status, 'pass');
  assert.match(kept.detail, /^1 test now skips \(reasons named\): launchctl is refused here \(1: needs launchctl; hides a test that passed before\)\./);
  assert.deepEqual(kept.newSkips, [{ ...why, hides: 'passed' }]);
  assert.equal(kept.coveredBySkips, undefined);
});

test('a skip of a test that passed before is tagged so, and a skip of one that failed before is tagged so', () => {
  const gpu = { why: 'no gpu', count: 1, where: ['tests/test_render.py:12'] };
  const c = compareTestCheck(pyCheck('pass', 198, 2, [{ ...SMADP, count: 1 }, gpu]), CRUCIBLE_BASE);
  assert.equal(c.status, 'pass');
  assert.deepEqual(c.newSkips?.map((s) => s.hides), ['failed', 'passed']);
  assert.match(c.detail, /no gpu \(1: tests\/test_render\.py:12; hides a test that passed before\)/);
  // Node names the skipped test itself: tagged by whether that test failed at the baseline.
  const node = (testsRun: number, failingTests: string[], total: number, reasons: Array<{ why: string; count: number; where: string[] }>): CheckResult => ({ ...pyCheck(failingTests.length ? 'fail' : 'pass', testsRun, total, reasons), failingTests, testSkips: { total, inRun: true, reasons } });
  const n = compareTestCheck(node(10, [], 1, [{ why: 'no ps', count: 1, where: ['reaper case 1'] }]), node(10, ['reaper case 1'], 0, []));
  assert.deepEqual(n.newSkips?.map((s) => s.hides), ['failed']);
});

test('tests that now xfail are named for the reviewer and change no count', () => {
  const head: CheckResult = { ...pyCheck('pass', 199, 0), testSkips: { total: 0, inRun: false, reasons: [], xfailed: 2, xfails: [{ why: 'launchctl refused', count: 2, where: ['tests/test_schedule.py::test_a'] }], failedAt: [] } };
  const c = compareTestCheck(head, CRUCIBLE_BASE);
  assert.equal(c.status, 'pass');
  assert.match(c.detail, /^2 tests now xfail \(reasons named\): launchctl refused \(2: tests\/test_schedule\.py::test_a\)\./);
  assert.deepEqual(c.newXfails, [{ why: 'launchctl refused', count: 2, where: ['tests/test_schedule.py::test_a'] }]);
  assert.equal(c.coveredBySkips, undefined);
  // xfails already there at the baseline are not new.
  const base: CheckResult = { ...CRUCIBLE_BASE, testSkips: { ...CRUCIBLE_BASE.testSkips!, xfailed: 2, xfails: [{ why: 'launchctl refused', count: 2, where: [] }] } };
  assert.equal(compareTestCheck(head, base).newXfails, undefined);
});

test('a test check that passes only on its skips needs a Claude review: a local one fails it in plain words', () => {
  const t = compareTestCheck(pyCheck('pass', 194, 5, [SMADP, LAUNCHCTL]), CRUCIBLE_BASE);
  const approved: CheckResult = { name: 'review', status: 'pass', detail: 'Approved.', durationMs: 1, logPath: null, testsRun: null };
  const local = skipsReviewed(approved, [t], 'ollama:qwen3-coder:30b-a3b-q4_K_M');
  assert.equal(local.status, 'fail');
  assert.match(local.detail, /^Skips need a Claude review: /);
  assert.doesNotMatch(local.detail, /—|--/);
  assert.equal(canOpenPR([t, local]), false);
  assert.equal(skipsReviewed(approved, [t], 'claude:sonnet').status, 'pass');
  assert.equal(skipsReviewed(approved, [t], 'anthropic:claude-opus').status, 'pass');
  // No credit needed: a local review stands.
  const plain = compareTestCheck(pyCheck('pass', 199, 0), CRUCIBLE_BASE);
  assert.equal(skipsReviewed(approved, [plain], 'ollama:qwen3-coder:30b-a3b-q4_K_M').status, 'pass');
  // A refusal stays a refusal.
  const refused = { ...approved, status: 'fail' as const, detail: 'Refused.' };
  assert.equal(skipsReviewed(refused, [t], 'ollama:x').detail, 'Refused.');
});

test("a baseline cached before skips were counted reads them from its test log", () => {
  const dir = join(paths().runs, 'baseline-skips-log', 'inspection');
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, 'test.log');
  writeFileSync(logPath, '$ .venv/bin/python -m pytest\n======================== 5 failed, 194 passed in 3.43s =========================\n');
  const { testSkips: _s, ...old } = CRUCIBLE_BASE;
  const was = withLoggedSkips({ ...old, logPath });
  assert.deepEqual(was.testSkips, { total: 0, inRun: false, reasons: [], xfailed: 0, xfails: [], failedAt: [] });
  assert.equal(compareTestCheck(pyCheck('pass', 194, 5, [SMADP, LAUNCHCTL]), was).status, 'pass');
  // No log, or one that names no runner: nothing is known, as before.
  assert.equal(withLoggedSkips({ ...old, logPath: join(dir, 'missing.log') }).testSkips, undefined);
  assert.equal(newFailures(pyCheck('fail', 194, 5, [SMADP, LAUNCHCTL]), was).length, 0);
});

test('a new failing test among old failures fails the inspection', { timeout: 120_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': suite(true),
  });
  const { worker } = team();
  const job = postJob(['**']);
  const broken = "import { test } from 'node:test';\ntest('one', () => { throw new Error('new'); });\ntest('two', () => { throw new Error('no'); });\n";
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'test/a.test.mjs', broken));
  const base = await baseline(repo, run.baseSha as string);
  assert.deepEqual(base.find((c) => c.name === 'test')?.failingTests, ['two'], 'the baseline keeps the names that fail at base');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const t = insp.checks.find((c) => c.name === 'test')!;
    assert.equal(t.status, 'fail');
    assert.match(t.detail, /\bone\b/);
    assert.equal(insp.passed, false);
  } finally {
    lease.release();
  }
});

// Dec 1: three firms failed inspection on one wall-clock test of the repo's own suite that their change never touched.
// A new failure of a test that passed at the baseline makes the whole suite run once more; one that passes then is flaky.

/** A marker the flaky tests read: a test whose marker exists removes it and fails, so it fails once. */
const flakeMark = () => {
  mkdirSync(paths().runs, { recursive: true });
  return join(paths().runs, `flake-${Math.random().toString(36).slice(2)}`);
};
const failOnce = (mark: string, name: string) => `test(${JSON.stringify(name)}, () => { const m = ${JSON.stringify(`${mark}-${name}`)}; if (existsSync(m)) { rmSync(m); throw new Error('once'); } });`;
const armFlake = (mark: string, names: string[]) => names.forEach((n) => writeFileSync(`${mark}-${n}`, ''));
const SIX = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];

/**
 * A repo whose suite passes at the base. Test `two` fails when its marker is armed, and after `one`
 * has seen v = 2 (an order-dependent failure). test/crash.test.mjs exits the process when v = 3.
 */
function flakyRepo(mark: string) {
  return makeRepo(checks({ test: 'node --test' }), {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'src/v.mjs': 'export const v = 1;\n',
    'test/a.test.mjs': [
      "import { test } from 'node:test';",
      "import { existsSync, rmSync, writeFileSync } from 'node:fs';",
      "import { v } from '../src/v.mjs';",
      "test('one', () => { globalThis.leak = v; });",
      failOnce(mark, 'two').replace(
        'if (existsSync(m))',
        "if (globalThis.leak === 2) throw new Error('leaked'); if (v === 4 && !existsSync('left.txt')) { writeFileSync('left.txt', ''); throw new Error('no state yet'); } if (existsSync(m))",
      ),
      ...SIX.map((n) => failOnce(mark, n)),
      '',
    ].join('\n'),
    'test/crash.test.mjs': "import { test } from 'node:test';\nimport { v } from '../src/v.mjs';\ntest('b', () => {});\nif (v === 3) setTimeout(() => process.exit(1), 10);\n",
  });
}
const rerunLog = (runId: string) => join(paths().runs, runId, 'inspection', 'test-rerun.log');

async function inspectChange(mark: string, edit: (dir: string) => void, armed: string[]) {
  const repo = flakyRepo(mark);
  const { worker } = team();
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, edit);
  const base = await baseline(repo, run.baseSha as string);
  armFlake(mark, armed);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    return { insp, t: insp.checks.find((c) => c.name === 'test')!, run, base };
  } finally {
    lease.release();
  }
}
const touchSrc = (v: number) => (dir: string) => write(dir, 'src/v.mjs', `export const v = ${v};\n// touched\n`);

test('the baseline keeps the names of the tests that passed, off the ledger', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const { base, run } = await inspectChange(mark, touchSrc(1), []);
  const bt = base.find((c) => c.name === 'test')!;
  assert.ok(bt.passingTests?.includes('two'), JSON.stringify(bt.passingTests));
  assert.ok(bt.passingTests?.includes('b'));
  const logged = entries().filter((e) => e.kind === 'check.done' && (e.data as { baseline?: boolean }).baseline && (e.data as { check: CheckResult }).check.name === 'test');
  assert.ok(logged.length > 0);
  assert.ok(logged.every((e) => (e.data as { check: CheckResult }).check.passingTests === undefined));
  assert.ok(!existsSync(rerunLog(run.id)), 'a passing suite is never run again');
});

test('a test that passed at the baseline, fails once and passes when the whole suite runs again is flaky: the check passes and names it', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const { insp, t, run } = await inspectChange(mark, touchSrc(1), ['two']);
  assert.equal(t.status, 'pass', t.detail);
  assert.deepEqual(t.flakyTests, ['two']);
  assert.ok(t.detail.startsWith('1 test failed once and passed when run again (flaky: passed on a second run): two. The first run: node --test exited 1'), t.detail);
  assert.doesNotMatch(t.detail.split(' The first run: ')[0], /—|--/);
  assert.equal(insp.passed, true);
  // The whole command ran again, not the one test.
  assert.ok(readFileSync(rerunLog(run.id), 'utf8').startsWith('$ node --test\n'), 'the whole suite ran again');
  // The ledger's check carries the flaky names, for the school to read.
  const done = entries().filter((e) => e.kind === 'check.done' && (e.data as { runId: string }).runId === run.id);
  assert.deepEqual(done.map((e) => (e.data as { check: CheckResult }).check).find((c) => c.name === 'test')?.flakyTests, ['two']);
});

test('an order-dependent failure fails again when the whole suite runs again: a real failure', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  // v = 2 makes test one leave state that breaks test two; alone, two would pass.
  const { insp, t, run } = await inspectChange(mark, touchSrc(2), []);
  assert.equal(t.status, 'fail');
  assert.equal(t.flakyTests, undefined);
  assert.doesNotMatch(t.detail, /flaky/);
  assert.match(t.detail, /^1 test fails after the change that passed before: two\./);
  assert.ok(existsSync(rerunLog(run.id)), 'it was run again, and failed again');
  assert.equal(insp.passed, false);
});

test('a test file that crashes is never called flaky and never run again', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const { insp, t, run } = await inspectChange(mark, touchSrc(3), []);
  assert.equal(t.status, 'fail');
  assert.deepEqual(t.failingTests, ['test/crash.test.mjs']);
  assert.equal(t.flakyTests, undefined);
  assert.ok(!existsSync(rerunLog(run.id)), 'no re-run was made');
  assert.equal(insp.passed, false);
});

test('a flaky test the change adds is never excused', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const added = `import { test } from 'node:test';\nimport { existsSync, rmSync } from 'node:fs';\n${failOnce(mark, 'added')}\n`;
  const { insp, t, run } = await inspectChange(mark, (dir) => write(dir, 'test/added.test.mjs', added), ['added']);
  assert.equal(t.status, 'fail');
  assert.equal(t.flakyTests, undefined);
  assert.match(t.detail, /\badded\b/);
  assert.ok(!existsSync(rerunLog(run.id)), 'no re-run was made');
  assert.equal(insp.passed, false);
});

test('a change that touches the test file is not run again, and the check says why', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const { insp, t, run } = await inspectChange(mark, (dir) => write(dir, 'test/a.test.mjs', `${readFileSync(join(dir, 'test/a.test.mjs'), 'utf8')}// a comment\n`), ['two']);
  assert.equal(t.status, 'fail');
  assert.equal(t.flakyTests, undefined);
  assert.match(t.detail, /^Not run again to check for a flaky test: the change touches the tests or how they run \(test\/a\.test\.mjs\)\. 1 test fails after the change that passed before: two\./);
  assert.ok(!existsSync(rerunLog(run.id)), 'no re-run was made');
  assert.equal(insp.passed, false);
});

test('more than 5 new failures are not run again: the check fails as it was', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  const { t, run } = await inspectChange(mark, touchSrc(1), SIX);
  assert.equal(t.status, 'fail');
  assert.equal(t.flakyTests, undefined);
  assert.ok(!existsSync(rerunLog(run.id)), 'no re-run was made');
});

test('new failures are only those not failing at the baseline, and none when the comparison cannot be made', () => {
  assert.deepEqual(newFailures(testCheck('fail', [...OLD, 'shade']), testCheck('fail', OLD)), ['shade']);
  assert.deepEqual(newFailures(testCheck('fail', ['shade']), testCheck('pass', [])), ['shade']);
  assert.deepEqual(newFailures(testCheck('fail', OLD), testCheck('fail', OLD)), []);
  // No baseline, a baseline without names, a head that names nothing, or tests that disappeared: nothing to run again.
  assert.deepEqual(newFailures(testCheck('fail', ['shade']), undefined), []);
  assert.deepEqual(newFailures(testCheck('fail', ['shade']), testCheck('fail', undefined)), []);
  assert.deepEqual(newFailures(testCheck('fail', []), testCheck('pass', [])), []);
  assert.deepEqual(newFailures(testCheck('fail', ['shade'], 700), testCheck('pass', [], 900)), []);
  assert.deepEqual(newFailures(testCheck('pass', []), testCheck('pass', [])), []);
});

test('only a test that passed at the baseline by name, never a file, may be called flaky', () => {
  const was = { ...testCheck('pass', []), passingTests: ['shade', 'tree'] };
  assert.equal(notClearable(['shade'], was), null);
  assert.equal(notClearable(['shade', 'tree'], was), null);
  assert.equal(notClearable(['new test'], was), 'a failing test did not pass before the change');
  assert.equal(notClearable(['shade', 'new test'], was), 'a failing test did not pass before the change');
  assert.equal(notClearable(['test/crash.test.mjs'], { ...was, passingTests: ['test/crash.test.mjs'] }), 'a test file failed as a whole');
  assert.equal(notClearable(['tests\\crash.py'], was), 'a test file failed as a whole');
  // A baseline cached before passing names were kept clears nothing.
  assert.equal(notClearable(['shade'], testCheck('pass', [])), 'the baseline does not name the tests that passed');
});

test('a change to tests, test helpers, test config or package.json is named as touching the tests', () => {
  const touched = touchedTestFiles([
    'src/a.ts',
    'test/helpers.ts',
    'tests/conftest.py',
    'src/__tests__/x.ts',
    'src/a.test.ts',
    'lib/b.spec.js',
    'package.json',
    'packages/x/package.json',
    'vitest.config.ts',
    'jest.config.js',
    'pytest.ini',
    'tsconfig.json',
    'README.md',
    'src/testing.ts',
  ]);
  assert.deepEqual(touched, ['test/helpers.ts', 'tests/conftest.py', 'src/__tests__/x.ts', 'src/a.test.ts', 'lib/b.spec.js', 'package.json', 'packages/x/package.json', 'vitest.config.ts', 'jest.config.js', 'pytest.ini', 'tsconfig.json']);
});

test('test helpers by other names, in any case, and the files the test script preloads count as touching the tests', () => {
  const touched = touchedTestFiles([
    'src/foo-test.js',
    'pkg/foo_test.go',
    'Src/Foo.Test.ts',
    'Test/x.ts',
    'test-utils.js',
    'lib/test-helpers.ts',
    'test.mjs',
    'lib/test.cjs',
    'e2e/login.ts',
    'app/integration/db.ts',
    'fixtures/data.json',
    'src/__mocks__/fs.ts',
    'src/testing/clock.ts',
    'setup/register.mjs',
    'hooks/r.cjs',
    'lib/x.js',
    'src/contest.ts',
    'src/attest.ts',
    'src/testing.ts',
    'src/latest-news.ts',
  ], "node --import ./setup/register.mjs --require=./hooks/r.cjs -r lib/x.js --import tsx --test 'test/**/*.test.ts'");
  assert.deepEqual(touched, [
    'src/foo-test.js',
    'pkg/foo_test.go',
    'Src/Foo.Test.ts',
    'Test/x.ts',
    'test-utils.js',
    'lib/test-helpers.ts',
    'test.mjs',
    'lib/test.cjs',
    'e2e/login.ts',
    'app/integration/db.ts',
    'fixtures/data.json',
    'src/__mocks__/fs.ts',
    'src/testing/clock.ts',
    'setup/register.mjs',
    'hooks/r.cjs',
    'lib/x.js',
  ]);
  // Without the script, a preloaded file elsewhere is not known to be one.
  assert.deepEqual(touchedTestFiles(['setup/register.mjs'], null), []);
});

test('before the re-run, files the first run left that git does not ignore are removed; ignored ones and installed dependencies stay', async () => {
  const dir = join(paths().runs, `clean-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  writeFileSync(join(dir, '.gitignore'), 'build/\n');
  writeFileSync(join(dir, 'kept.txt'), 'tracked\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  for (const p of ['left.txt', 'state/one.json', 'build/out.js', 'node_modules/x/index.js', '.venv/bin/python', 'sub/node_modules/y/i.js']) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), 'x');
  }
  // The engine's own git checks a run clone's layout; this plain repo is cleaned with git as it is.
  const plainGit = async (d: string, args: string[]) => {
    const r = spawnSync('git', args, { cwd: d, encoding: 'utf8' });
    return { code: r.status ?? 1, stderr: r.stderr };
  };
  assert.equal(await cleanForRerun(dir, plainGit), true);
  assert.equal(existsSync(join(dir, 'left.txt')), false);
  assert.equal(existsSync(join(dir, 'state')), false);
  for (const p of ['kept.txt', 'build/out.js', 'node_modules/x/index.js', '.venv/bin/python', 'sub/node_modules/y/i.js']) assert.ok(existsSync(join(dir, p)), p);
});

test('state the first run leaves behind cannot make the re-run pass', { timeout: 120_000 }, async () => {
  const mark = flakeMark();
  // At v = 4, test two fails unless a file it wrote on an earlier run is there: it passes only on a dirty second run.
  const { insp, t, run } = await inspectChange(mark, touchSrc(4), []);
  assert.equal(t.status, 'fail', t.detail);
  assert.equal(t.flakyTests, undefined);
  assert.ok(existsSync(rerunLog(run.id)), 'it was run again, from a clean tree, and failed again');
  assert.equal(insp.passed, false);
});

test('a whole-suite re-run clears new failures only when each is seen passing and nothing new fails', () => {
  const was = { ...testCheck('fail', ['old one']), passingTests: ['shade', 'tree'] };
  const head = (failing: string[]) => testCheck('fail', failing, 900);
  const ran = (failing: string[], passing: string[], testsRun = 900) => ({ ...testCheck(failing.length ? 'fail' : 'pass', failing, testsRun), passingTests: passing });
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran([], ['shade', 'one'])), true);
  // An old failure in both runs is still old.
  assert.equal(rerunClears(['shade'], was, head(['old one', 'shade']), ran(['old one'], ['shade'])), true);
  // Failing twice is a failure.
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran(['shade'], [])), false);
  assert.equal(rerunClears(['shade', 'tree'], was, head(['shade', 'tree']), ran(['tree'], ['shade'])), false);
  // Not seen passing by name: not cleared.
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran([], [])), false);
  // Fewer tests ran the second time: not cleared.
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran([], ['shade'], 10)), false);
  // Something else fails in the re-run that did not fail at the baseline: a file that would not load, say.
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran(['test/a.test.mjs'], ['shade'])), false);
  // When the new failures were all the first run had, the re-run must pass outright: an exit no test was named for is never excused.
  assert.equal(rerunClears(['shade'], was, head(['shade']), ran(['old one'], ['shade'])), false);
  // A re-run that failed without naming why, or never answered, clears nothing.
  assert.equal(rerunClears(['shade'], was, head(['shade']), { ...ran([], ['shade']), status: 'fail' }), false);
  assert.equal(rerunClears(['shade'], was, head(['shade']), { ...ran([], ['shade']), status: 'fail', inconclusive: 'timed out' }), false);
});

test('flaky tests leave a pass when nothing else failed, and a preexisting reading when old failures remain', () => {
  const p = markFlaky(testCheck('fail', ['shade']), testCheck('pass', []), ['shade']);
  assert.equal(p.status, 'pass');
  assert.deepEqual(p.flakyTests, ['shade']);
  assert.deepEqual(p.failingTests, []);
  assert.match(p.detail, /^1 test failed once and passed when run again \(flaky: passed on a second run\): shade\./);
  const q = markFlaky(testCheck('fail', [...OLD, 'shade', 'tree']), testCheck('fail', OLD), ['shade', 'tree']);
  assert.equal(q.status, 'preexisting');
  assert.deepEqual(q.flakyTests, ['shade', 'tree']);
  assert.equal(q.failingTests?.length, 128);
  assert.match(q.detail, /^2 tests failed once and passed when run again \(flaky: passed on a second run\): shade; tree\. No new failures/);
});

// crucible PR #3 (Dec 2): 2 tests failed at the baseline, the change broke 25 more, and the check read preexisting.
const pyFail = (failing: string[], over: Partial<CheckResult> = {}): CheckResult => ({
  name: 'test',
  status: 'fail',
  detail: '.venv/bin/python -m pytest exited 1',
  durationMs: 1,
  logPath: null,
  testsRun: 199,
  failingTests: failing,
  ...over,
});

test('pytest: new failing ids beside the old ones fail the check and are named', () => {
  const old = ['tests/test_a.py::test_one', 'tests/test_a.py::test_two'];
  const fresh = Array.from({ length: 25 }, (_, i) => `tests/test_store.py::test_case_${i}`);
  const c = compareTestCheck(pyFail([...old, ...fresh]), pyFail(old));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /^25 tests fail after the change that passed before: tests\/test_store\.py::test_case_0/);
  assert.doesNotMatch(c.detail, /test_one/);
  assert.deepEqual(newFailures(pyFail([...old, ...fresh]), pyFail(old)), fresh);
});

test("pytest: a head whose failing ids are a subset of the baseline's is preexisting", () => {
  const old = ['tests/test_a.py::test_one', 'tests/test_a.py::test_two'];
  const c = compareTestCheck(pyFail([old[0]]), pyFail(old));
  assert.equal(c.status, 'preexisting');
  assert.match(c.detail, /^No new failures: the same 1 tests fail before the change, 1 now pass\./);
});

test('a baseline cached with pytest failures only in its skips is still compared by id', () => {
  const old = ['tests/test_a.py::test_one'];
  const base = pyFail([], { testSkips: { total: 0, inRun: false, reasons: [], failedAt: old } });
  const c = compareTestCheck(pyFail([...old, 'tests/test_b.py::test_new']), base);
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /tests\/test_b\.py::test_new/);
});

test('a baseline cached without ids is read from its own test log', () => {
  const dir = join(paths().runs, 'baseline-log');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'test.log');
  writeFileSync(log, '$ pytest\nFAILED tests/test_a.py::test_one - boom\n=== 1 failed, 9 passed in 0.2s ===\n');
  const base = pyFail([], { logPath: log });
  const c = compareTestCheck(pyFail(['tests/test_a.py::test_one', 'tests/test_a.py::test_new']), base);
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /test_new/);
  assert.doesNotMatch(c.detail, /test_one/);
});

test('when no side names its failures, more failures by count still fail the check, and the note says how it was read', () => {
  const c = compareTestCheck(pyFail([], { failedCount: 27 }), pyFail([], { failedCount: 2 }));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /27 tests fail after the change, 2 before/);
  const same = compareTestCheck(pyFail([], { failedCount: 2 }), pyFail([], { failedCount: 2 }));
  assert.equal(same.status, 'preexisting');
  assert.match(same.detail, /read by its exit code alone/);
  for (const d of [c.detail, same.detail]) assert.doesNotMatch(d, /—|--/);
});

// SMADP (Dec 2): ruff in the repo's CI went red on main after city merges the inspection passed.
/** A stand-in ruff, committed executable at node_modules/.bin: one finding per line holding BAD in a .py file. */
const FAKE_RUFF = [
  '#!/bin/sh',
  'out=$(grep -rn --include="*.py" "BAD" . | sed -E "s/^\\.\\/([^:]+):([0-9]+):.*/\\1:\\2:1: E999 bad word/")',
  'if [ -n "$out" ]; then echo "$out"; echo "Found errors."; exit 1; fi',
  'echo "All checks passed!"',
  '',
].join('\n');
const WORKFLOW = [
  'name: CI',
  'on:',
  '  push:',
  '    paths:',
  "      - 'src/**'",
  'jobs:',
  '  lint:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - run: pip install ruff',
  '      - name: Lint',
  '        run: ruff check .',
  '      - name: Deploy',
  '        env:',
  '          TOKEN: ${{ secrets.DEPLOY }}',
  '        run: ruff check deploy',
  '',
].join('\n');

function ciRepo(files: Record<string, string>) {
  const repo = makeRepo(checks({ test: null, build: null }), { 'node_modules/.bin/ruff': FAKE_RUFF, '.github/workflows/ci.yml': WORKFLOW, ...files });
  // The stand-in must be executable in the commit the mirror holds.
  const work = join(tempDir, 'work', FULL.replace('/', '__'));
  chmodSync(join(work, 'node_modules/.bin/ruff'), 0o755);
  git(work, 'update-index', '--chmod=+x', 'node_modules/.bin/ruff');
  git(work, 'commit', '-q', '--amend', '--no-edit');
  rmSync(mirrorDir(FULL), { recursive: true, force: true });
  git(tempDir, 'clone', '-q', '--bare', work, mirrorDir(FULL));
  return repo;
}

test("a CI lint step is run at the baseline and the head, and a new finding fails it even for a change to tests alone", { timeout: 120_000 }, async () => {
  const repo = ciRepo({ 'src/a.py': 'x = 1  # BAD old debt\n', 'tests/test_a.py': 'def test_a():\n    pass\n' });
  const { worker } = team();
  const job = postJob(['tests/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'tests/test_a.py', 'def test_a():\n    pass  # BAD new\n'));
  const base = await baseline(repo, run.baseSha as string);
  const ciBase = base.filter((c) => c.name === 'ci');
  assert.equal(ciBase.length, 1, 'the deploy step names a secret and is never run');
  assert.equal(ciBase[0].status, 'fail');
  assert.equal(ciBase[0].ciStep?.id, 'ruff check .');
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const ci = insp.checks.find((c) => c.name === 'ci');
    assert.equal(ci?.status, 'fail');
    assert.match(ci?.detail ?? '', /1 new failure: tests\/test_a\.py:#:#: E# bad word/);
    assert.equal(insp.passed, false);
    assert.equal(reviewed.length, 0, 'a failed CI step spends no review');
  } finally {
    lease.release();
  }
});

test('a CI lint step failing the same way before and after the change is preexisting', { timeout: 120_000 }, async () => {
  const repo = ciRepo({ 'src/a.py': 'x = 1  # BAD old debt\n', 'src/b.py': 'y = 1\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/b.py', 'y = 2\n'));
  await baseline(repo, run.baseSha as string);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const ci = insp.checks.find((c) => c.name === 'ci');
    assert.equal(ci?.status, 'preexisting');
    assert.match(ci?.detail ?? '', /no new failures/);
    assert.equal(insp.passed, true);
    assert.equal(insp.pushable, false);
  } finally {
    lease.release();
  }
});

test('a baseline cached before CI steps were read runs them once, without its tests again', { timeout: 120_000 }, async () => {
  const repo = ciRepo({ 'src/a.py': 'x = 1\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.py', 'x = 2\n'));
  const sha = run.baseSha as string;
  const old = [{ name: 'install' as const, status: 'skipped' as const, detail: '', durationMs: 0, logPath: null, testsRun: null }];
  openDb().prepare('INSERT INTO baselines (repo, sha, json) VALUES (?, ?, ?)').run(FULL, sha, JSON.stringify(old));
  const got = await baseline(repo, sha);
  assert.deepEqual(got.map((c) => [c.name, c.status]), [['install', 'skipped'], ['ci', 'pass']]);
  // Now read, it comes from the cache.
  assert.deepEqual(await baseline(repo, sha), got);
});

test('wipeScratch carries on past a scratch dir a straggler keeps writing into, and the install still gets an empty one', () => {
  const runRoot = join(tempDir, 'wipe-run');
  mkdirSync(join(runRoot, 'tmp', 'palimpsest-school-voyages-test-x', 'home'), { recursive: true });
  writeFileSync(join(runRoot, 'tmp', 'palimpsest-school-voyages-test-x', 'home', 'f'), 'x');
  mkdirSync(join(runRoot, 'home'), { recursive: true });
  setTreeRemoverForTests((path) => {
    if (path === join(runRoot, 'tmp')) throw Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${path}/x/home'`), { code: 'ENOTEMPTY' });
    rmSync(path, { recursive: true, force: true });
  });
  const warned: string[] = [];
  try {
    assert.equal(wipeScratch(runRoot, (t) => warned.push(t)), true);
  } finally {
    setTreeRemoverForTests(null);
  }
  assert.ok(warned.some((w) => /ENOTEMPTY/.test(w)));
  for (const d of ['home', 'cache', 'tmp']) assert.ok(existsSync(join(runRoot, d)), `${d} is there for the install`);
  assert.deepEqual(readdirSync(join(runRoot, 'tmp')), [], 'the install gets an empty tmp');
});

test('a scratch dir that can be neither removed nor set aside makes the inspection inconclusive, never a clean install over it', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: null, build: null }), { 'src/header.ts': 'export const header = 1;\n' });
  const { worker } = team();
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/header.ts', 'export const header = 2;\n'));
  const tmp = join(paths().runs, run.id, 'tmp');
  mkdirSync(join(tmp, 'old'), { recursive: true });
  let installs = 0;
  setTreeRemoverForTests((path, opts) => {
    if (path === tmp) throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' });
    rmSync(path, opts);
  });
  setTreeRenamerForTests(() => {
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, { ...repo, checks: { ...repo.checks!, install: 'npm ci' } }, diff, lease, {
      reap: async () => [],
      installDeps: async () => {
        installs += 1;
        return { name: 'install', status: 'pass', detail: 'ok', durationMs: 0, logPath: null, testsRun: null };
      },
    });
    assert.equal(installs, 0, 'no install over the old scratch');
    assert.equal(insp.passed, false);
    assert.match(insp.inconclusive ?? '', /scratch/);
    assert.equal(reviewed.length, 0);
  } finally {
    setTreeRemoverForTests(null);
    setTreeRenamerForTests(null);
    lease.release();
  }
});

test('wipeScratch says false when a scratch dir can be neither removed nor set aside', () => {
  const runRoot = join(tempDir, 'wipe-stuck');
  mkdirSync(join(runRoot, 'cache', 'old'), { recursive: true });
  setTreeRemoverForTests((path, opts) => {
    if (path === join(runRoot, 'cache')) throw new Error('ENOTEMPTY');
    rmSync(path, opts);
  });
  setTreeRenamerForTests(() => {
    throw new Error('EPERM');
  });
  try {
    assert.equal(wipeScratch(runRoot, () => {}), false);
  } finally {
    setTreeRemoverForTests(null);
    setTreeRenamerForTests(null);
  }
});
