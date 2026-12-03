/**
 * Refreshing a stale dependency PR (Dec 3, engine/market/refresh.ts). GitHub
 * is two stand-ins, as in ship.test.ts: a temp bare repo the mirror was
 * cloned from (real git pushes land there and nowhere else) and a fake runner
 * answering every gh call. The package managers never run: a fake command
 * runner writes the lockfile a manager would. The sandbox is off on a temp
 * home; no model is called.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { briefData } from '../engine/brief.js';
import { openDb } from '../engine/db.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { paths } from '../engine/home.js';
import { entries, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { hostsFor } from '../engine/market/egress.js';
import { postManualJob, transition } from '../engine/market/jobs.js';
import {
  ciPnpmVersion,
  installRefresh,
  lockCommands,
  outOfReach,
  reapplyBump,
  refreshPR,
  resetRefresh,
  setRefreshDeps,
  settleRefreshes,
  type RefreshExec,
} from '../engine/market/refresh.js';
import { verifyReplay } from '../engine/market/replay.js';
import { run as storedRun } from '../engine/market/runs.js';
import { pollPRs, resetShipping } from '../engine/market/ship.js';
import { repoMarketDefaults } from '../shared/market-rules.js';
import type { CheckResult, Job, Repo, Run } from '../shared/types.js';
import { addAgent, git, setUp, tearDown, tempDir } from './guild-fixtures.js';

const FULL = 'acme/site';

let prStates = new Map<number, object>();
let ghCalls: string[][] = [];
let gitCalls: string[][] = [];
let commands: string[] = [];
let stages: Array<{ stage: string; hosts: string[] }> = [];
let provisioned: string[][] = [];

const fakeGh: Runner = async (cmd, args, opts) => {
  if (cmd === 'gh') {
    ghCalls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') {
      const s = prStates.get(Number(args[2])) ?? { state: 'OPEN' };
      return { stdout: JSON.stringify(s), stderr: '', code: 0 };
    }
    if (args[0] === 'api' && args[1] === 'user') return { stdout: 'connorevans\n', stderr: '', code: 0 };
    if (args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
    return { stdout: '', stderr: `unexpected gh ${args.join(' ')}`, code: 1 };
  }
  if (cmd === 'git') gitCalls.push(args);
  return realRunner(cmd, args, opts);
};

// ---------------------------------------------------------------- the stand-in package manager

/** The lockfile a manager writes for a manifest: a header line every update changes, then each dependency. */
function lockFor(deps: Record<string, string>): string {
  const rows = Object.entries(deps).sort(([a], [b]) => a.localeCompare(b));
  return [`lockfileVersion: '9.0'`, `# deps ${rows.map(([k, v]) => `${k}@${v}`).join(' ')}`, '', 'importers:', '  .:', '    dependencies:', ...rows.flatMap(([k, v]) => [`      ${k}:`, `        specifier: ${v}`]), ''].join('\n');
}

const depsIn = (dir: string, folder: string) => (JSON.parse(readFileSync(join(dir, folder, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies;

/** Writes the lockfile on a regenerate; a frozen install passes only when the lockfile matches the manifest. */
const fakeExec: RefreshExec = async (ctx, command) => {
  commands.push(command);
  const folder = /^cd '([^']+)' && /.exec(command)?.[1] ?? '';
  const lock = join(ctx.dir, folder, 'pnpm-lock.yaml');
  if (/--lockfile-only/.test(command)) {
    writeFileSync(lock, lockFor(depsIn(ctx.dir, folder)));
    return { code: 0, stdout: '', stderr: '', refused: null };
  }
  if (/--frozen-lockfile/.test(command)) {
    const ok = readFileSync(lock, 'utf8') === lockFor(depsIn(ctx.dir, folder));
    return { code: ok ? 0 : 1, stdout: '', stderr: ok ? '' : 'ERR_PNPM_OUTDATED_LOCKFILE', refused: null };
  }
  return { code: 127, stdout: '', stderr: 'unknown', refused: null };
};

const pass = (name: CheckResult['name']): CheckResult => ({ name, status: 'pass', detail: name, durationMs: 1, logPath: null, testsRun: null });

beforeEach(() => {
  setUp('refresh');
  resetShipping();
  resetRefresh();
  prStates = new Map();
  ghCalls = [];
  gitCalls = [];
  commands = [];
  stages = [];
  provisioned = [];
  setRunner(fakeGh);
  installRefresh();
  setRefreshDeps({
    exec: fakeExec,
    installDeps: async () => pass('install'),
    check: async (_ctx, name) => pass(name),
    egress: async () => ({ setStage: (stage, hosts) => stages.push({ stage, hosts }), close: async () => {} }),
    provision: async (_dir, o) => {
      provisioned.push(o.extra);
    },
    reap: async () => [],
  });
});

afterEach(async () => {
  await settleRefreshes();
  resetRefresh();
  setRunner(realRunner);
  await tearDown();
});

// ---------------------------------------------------------------- the stand-in repo

const CI = ['name: site', 'on: [push]', 'jobs:', '  build:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4', '      - uses: pnpm/action-setup@v4', '        with:', '          version: 9', '      - run: pnpm install --frozen-lockfile', ''].join('\n');

function manifest(deps: Record<string, string>): string {
  return `${JSON.stringify({ name: 'site', private: true, dependencies: deps }, null, 2)}\n`;
}

/** Writes the site's manifest and its lockfile in a work tree and commits them. */
function commitSite(work: string, deps: Record<string, string>, msg: string): string {
  writeFileSync(join(work, 'site', 'package.json'), manifest(deps));
  writeFileSync(join(work, 'site', 'pnpm-lock.yaml'), lockFor(deps));
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', msg);
  return git(work, 'rev-parse', 'HEAD');
}

const BASE = { '@tailwindcss/vite': '^4.0.0', astro: '^5.0.0' };

/** A repo with a pnpm site in /site, its bare stand-in remote and its mirror. */
function makeSiteRepo(over: Partial<Repo> = {}): { repo: Repo; remote: string; work: string } {
  const repo: Repo = {
    fullName: FULL,
    private: false,
    defaultBranch: 'main',
    language: 'Python',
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
    dependencyJobs: true,
    joinedAt: '2026-11-01T00:00:00.000Z',
    checks: { test: 'true', typecheck: null, lint: null, build: null, screenshot: null, preview: null, shots: ['/'], install: null, ecosystems: ['python'], detected: true },
    ...over,
  };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run(repo.fullName, JSON.stringify(repo));
  const work = join(tempDir, 'site-work');
  mkdirSync(join(work, 'site'), { recursive: true });
  mkdirSync(join(work, '.github', 'workflows'), { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'site\n');
  writeFileSync(join(work, '.github', 'workflows', 'ci.yml'), CI);
  commitSite(work, BASE, 'first');
  const remote = join(tempDir, 'github', 'acme__site.git');
  mkdirSync(join(tempDir, 'github'), { recursive: true });
  git(tempDir, 'clone', '-q', '--bare', work, remote);
  git(work, 'remote', 'add', 'origin', remote);
  mkdirSync(paths().mirrors, { recursive: true });
  git(tempDir, 'clone', '-q', '--bare', remote, mirrorDir(FULL));
  return { repo, remote, work };
}

const SCOPE = ['site/package.json', 'site/pnpm-lock.yaml', 'site/package-lock.json', 'site/yarn.lock', 'site/bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'pnpm-workspace.yaml'];

/** A dependency job waiting on its PR: one update of `pkg` in /site. */
function waitingJob(pkg: string, from: string, to: string, number: number): Job {
  let j = postManualJob({ repo: FULL, title: `Update ${pkg} from ${from} to ${to} in /site`, body: 'Update it.', tier: 'low', scope: SCOPE });
  const pr = { number: number - 100, url: `https://github.com/${FULL}/pull/${number - 100}`, package: pkg, from, to, directory: '/site', bump: 'minor' as const };
  j = { ...j, source: 'dependency', dependency: { ecosystem: 'npm_and_yarn', family: pkg, bump: 'minor', prs: [pr], superseded: [] } };
  openDb().prepare('UPDATE jobs SET json = ? WHERE id = ?').run(JSON.stringify(j), j.id);
  for (const to2 of ['bidding', 'awarded', 'running', 'inspecting', 'shipping', 'waiting'] as const) j = transition(j, to2);
  return j;
}

/** The city's branch for a job: the update on top of main, pushed to the stand-in remote. */
function cityBranch(work: string, job: Job, deps: Record<string, string>): string {
  git(work, 'checkout', '-q', '-b', `palimpsest/${job.id}`, 'main');
  writeFileSync(join(work, 'site', 'package.json'), manifest(deps));
  writeFileSync(join(work, 'site', 'pnpm-lock.yaml'), lockFor(deps));
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', `${job.title}\n\nPalimpsest-Job: ${job.id}\n`);
  const head = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', 'origin', `palimpsest/${job.id}`);
  git(work, 'checkout', '-q', 'main');
  return head;
}

/** The run waiting on the job's PR. */
function waitingRun(job: Job, head: string, pr: number): Run {
  addAgent('w1', 'quickset', 'claude:sonnet');
  const r: Run = {
    id: `run-${pr}`,
    jobId: job.id,
    bidId: `bid-${pr}`,
    agentId: 'w1',
    firmId: 'quickset',
    repo: FULL,
    model: 'claude:sonnet',
    branch: `palimpsest/${job.id}`,
    dir: null,
    baseSha: null,
    headSha: head,
    stage: 'waiting',
    outcome: null,
    endedReason: null,
    progress: { toolCalls: 0, filesChanged: 0, testsRun: 0, turns: 0, weightedTokens: 0, credits: 0, refusals: 0 },
    startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    endedAt: null,
    prNumber: pr,
    prUrl: `https://github.com/${FULL}/pull/${pr}`,
    mergeSha: null,
    inspectionId: null,
    scar: false,
    unattended: false,
  };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(r.id, r.jobId, r.repo, r.stage, JSON.stringify(r));
  record('run.started', { runId: r.id, jobId: r.jobId, run: r });
  return r;
}

/** Another merge lands on main: @tailwindcss/vite bumped, its manifest line and the lockfile rewritten. */
function mainMoves(work: string, deps: Record<string, string>): string {
  const sha = commitSite(work, deps, 'Bump @tailwindcss/vite');
  git(work, 'push', '-q', 'origin', 'main');
  return sha;
}

const all = () => entries() as Array<{ kind: string; data: Record<string, unknown> }>;
const kinds = (k: string) => all().filter((e) => e.kind === k);
const showAt = (remote: string, ref: string, path: string) => git(remote, 'show', `${ref}:${path}`);
const noForce = () => {
  for (const a of gitCalls.filter((x) => x.includes('push'))) {
    for (const w of a) {
      assert.ok(!['-f', '--force', '--force-with-lease', '--force-if-includes', '--mirror'].includes(w), `force flag in ${a.join(' ')}`);
      assert.ok(!/^\+/.test(w), `forced refspec in ${a.join(' ')}`);
    }
  }
};

// ---------------------------------------------------------------- the refresh

test('a conflicting dependency PR is refreshed onto main: a merge commit with main\'s lockfile regenerated by the CI\'s pnpm, pushed without force', async () => {
  const { remote, work } = makeSiteRepo();
  const job = waitingJob('astro', '5.0.0', '5.1.0', 386);
  const head = cityBranch(work, job, { ...BASE, astro: '^5.1.0' });
  const r = waitingRun(job, head, 386);
  const main = mainMoves(work, { ...BASE, '@tailwindcss/vite': '^4.1.0' });
  prStates.set(386, { state: 'OPEN', headRefOid: head, baseRefName: 'main', mergeable: 'CONFLICTING' });

  await pollPRs(Date.now());
  await settleRefreshes();

  const tip = git(remote, 'rev-parse', `refs/heads/palimpsest/${job.id}`);
  assert.notEqual(tip, head, 'the branch moved on');
  assert.equal(git(remote, 'rev-list', '--parents', '-n', '1', tip), `${tip} ${head} ${main}`, 'a merge of main onto the PR head');
  assert.match(git(remote, 'log', '-1', '--format=%B', tip), new RegExp(`Palimpsest-Job: ${job.id}`));
  const pkg = JSON.parse(showAt(remote, tip, 'site/package.json')) as { dependencies: Record<string, string> };
  assert.deepEqual(pkg.dependencies, { '@tailwindcss/vite': '^4.1.0', astro: '^5.1.0' }, "main's bump kept, the PR's laid on again");
  assert.equal(`${showAt(remote, tip, 'site/pnpm-lock.yaml')}\n`, lockFor(pkg.dependencies), 'the lockfile regenerated');
  assert.equal(git(remote, 'diff', '--name-only', main, tip).split('\n').sort().join(','), 'site/package.json,site/pnpm-lock.yaml');
  noForce();
  // The CI's pnpm (pnpm/action-setup version 9), provisioned and named on both commands, run in /site.
  assert.deepEqual(provisioned, [['pnpm@9.15.9']]);
  assert.deepEqual(commands, [lockCommands({ dir: 'site', file: 'site/pnpm-lock.yaml', manager: 'pnpm' }, '9.15.9').regenerate, lockCommands({ dir: 'site', file: 'site/pnpm-lock.yaml', manager: 'pnpm' }, '9.15.9').frozen]);
  assert.match(commands[0], /^cd 'site' && PALIMPSEST_PNPM_VERSION=9\.15\.9 pnpm install --lockfile-only --ignore-scripts$/);
  // The egress fence: the npm registry only, while the lockfile tools run; nothing for the checks.
  for (const s of stages.filter((x) => x.stage === 'install')) assert.deepEqual(s.hosts, hostsFor('install', ['npm'], null));
  assert.ok(stages.some((x) => x.stage === 'install'));
  assert.ok(stages.some((x) => x.stage === 'checks' && x.hosts.length === 0));
  // The ledger, the run's new head, and replay agreeing with the tables on it.
  const [e] = kinds('pr.refreshed');
  assert.ok(e, 'pr.refreshed recorded');
  assert.equal(e.data.fromSha, head);
  assert.equal(e.data.headSha, tip);
  assert.equal(e.data.mainSha, main);
  assert.deepEqual(e.data.lockfiles, ['site/pnpm-lock.yaml']);
  assert.deepEqual(e.data.files, ['site/package.json', 'site/pnpm-lock.yaml'], 'both the manifest line and the lockfile conflicted');
  assert.ok(kinds('check.done').some((c) => (c.data as { refresh?: boolean }).refresh === true), 'the repo checks ran again');
  assert.equal(storedRun(r.id)?.headSha, tip);
  assert.deepEqual(verifyReplay().diffs.filter((d) => d.startsWith(`run ${r.id}`)), []);
  // His brief: still waiting on him, ready, and saying what the city did, in plain words.
  const row = briefData(Date.now()).sections.waiting.find((i) => i.id === `pr:${r.id}`);
  assert.ok(row);
  assert.match(row.text, /waits for your review\. Another merge had changed its lockfile, so the city merged main into it and regenerated the lockfile\./);
  assert.doesNotMatch(row.text, /[—–]|--/);
  // His merge of the refreshed head is the city's work: paid and lit, not "merged with changes".
  prStates.set(386, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'c'.repeat(40) }, closedAt: new Date().toISOString(), headRefOid: tip, baseRefName: 'main' });
  resetShipping();
  await pollPRs(Date.now());
  await settleRefreshes();
  assert.equal(storedRun(r.id)?.outcome, 'merged');
});

test('a conflict outside the lockfiles is left as it is, and his brief says so plainly', async () => {
  const { remote, work } = makeSiteRepo();
  const job = waitingJob('astro', '5.0.0', '5.1.0', 386);
  git(work, 'checkout', '-q', '-b', `palimpsest/${job.id}`, 'main');
  writeFileSync(join(work, 'README.md'), 'site, by the city\n');
  writeFileSync(join(work, 'site', 'package.json'), manifest({ ...BASE, astro: '^5.1.0' }));
  writeFileSync(join(work, 'site', 'pnpm-lock.yaml'), lockFor({ ...BASE, astro: '^5.1.0' }));
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', `x\n\nPalimpsest-Job: ${job.id}\n`);
  const head = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', 'origin', `palimpsest/${job.id}`);
  git(work, 'checkout', '-q', 'main');
  const r = waitingRun(job, head, 386);
  writeFileSync(join(work, 'README.md'), 'site, by him\n');
  mainMoves(work, { ...BASE, '@tailwindcss/vite': '^4.1.0' });
  prStates.set(386, { state: 'OPEN', headRefOid: head, baseRefName: 'main', mergeable: 'CONFLICTING' });

  await pollPRs(Date.now());
  await settleRefreshes();

  assert.equal(git(remote, 'rev-parse', `refs/heads/palimpsest/${job.id}`), head, 'nothing pushed');
  assert.equal(kinds('pr.refreshed').length, 0);
  const [c] = kinds('pr.conflicted');
  assert.ok(c);
  assert.match(String(c.data.why), /README\.md conflicts too, and it is not a lockfile or the manifest the update bumps/);
  assert.equal(commands.length, 0, 'no lockfile tool ran');
  const row = briefData(Date.now()).sections.waiting.find((i) => i.id === `pr:${r.id}`);
  assert.ok(row);
  assert.match(row.text, /^PR #386 on acme\/site by .+ conflicts with main; the city could not refresh it: README\.md conflicts too/);
  // Asked again at once, on the same head and tip: not tried again.
  resetShipping();
  await pollPRs(Date.now());
  await settleRefreshes();
  assert.equal(kinds('pr.conflicted').length, 1);
  // GitHub calls it mergeable again (main moved on): the row is a plain PR waiting on him once more.
  prStates.set(386, { state: 'OPEN', headRefOid: head, baseRefName: 'main', mergeable: 'MERGEABLE' });
  resetShipping();
  await pollPRs(Date.now());
  const again = briefData(Date.now()).sections.waiting.find((i) => i.id === `pr:${r.id}`);
  assert.match(again?.text ?? '', /^PR #386 on acme\/site by .+ waits for your review\. Merging this lets you close #286\.$/);
});

test('when one dependency PR merges, the other waiting one on the same lockfile is refreshed at once', async () => {
  const { remote, work } = makeSiteRepo();
  const a = waitingJob('@tailwindcss/vite', '4.0.0', '4.1.0', 387);
  const headA = cityBranch(work, a, { ...BASE, '@tailwindcss/vite': '^4.1.0' });
  const ra = waitingRun(a, headA, 387);
  const b = waitingJob('astro', '5.0.0', '5.1.0', 386);
  const headB = cityBranch(work, b, { ...BASE, astro: '^5.1.0' });
  const rb = waitingRun(b, headB, 386);
  // He merges A on GitHub: main takes its head.
  git(work, 'merge', '-q', '--no-ff', '-m', 'Merge #387', `palimpsest/${a.id}`);
  git(work, 'push', '-q', 'origin', 'main');
  const main = git(work, 'rev-parse', 'HEAD');
  prStates.set(387, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: main }, closedAt: new Date().toISOString(), headRefOid: headA, baseRefName: 'main' });
  // GitHub has not worked out B's mergeability yet.
  prStates.set(386, { state: 'OPEN', headRefOid: headB, baseRefName: 'main', mergeable: 'UNKNOWN' });

  await pollPRs(Date.now());
  await settleRefreshes();

  assert.equal(storedRun(ra.id)?.outcome, 'merged');
  const tip = git(remote, 'rev-parse', `refs/heads/palimpsest/${b.id}`);
  assert.equal(git(remote, 'rev-list', '--parents', '-n', '1', tip), `${tip} ${headB} ${main}`);
  const [e] = kinds('pr.refreshed');
  assert.equal(e?.data.runId, rb.id);
  assert.equal(e?.data.asked, 'sibling');
  noForce();
});

test('a PR whose head is no longer the city\'s, or on coranto, is never refreshed', async () => {
  const { remote, work } = makeSiteRepo();
  const job = waitingJob('astro', '5.0.0', '5.1.0', 386);
  const head = cityBranch(work, job, { ...BASE, astro: '^5.1.0' });
  const r = waitingRun(job, head, 386);
  mainMoves(work, { ...BASE, '@tailwindcss/vite': '^4.1.0' });
  // He pushed a commit of his own on the PR: GitHub's head is not the city's.
  prStates.set(386, { state: 'OPEN', headRefOid: 'd'.repeat(40), baseRefName: 'main', mergeable: 'CONFLICTING' });
  await pollPRs(Date.now());
  await settleRefreshes();
  assert.equal(git(remote, 'rev-parse', `refs/heads/palimpsest/${job.id}`), head);
  assert.equal(kinds('pr.refreshed').length + kinds('pr.conflicted').length, 0);
  // Coranto gets nothing, whatever asks.
  const coranto = { ...(JSON.parse((openDb().prepare('SELECT json FROM repos WHERE full_name = ?').get(FULL) as { json: string }).json) as Repo) };
  openDb().prepare('INSERT OR REPLACE INTO repos (full_name, json) VALUES (?, ?)').run('AllStreets/coranto', JSON.stringify({ ...coranto, fullName: 'AllStreets/coranto' }));
  const c: Run = { ...r, id: 'run-coranto', repo: 'AllStreets/coranto' };
  openDb().prepare('INSERT OR REPLACE INTO runs (id, job_id, repo, stage, json) VALUES (?, ?, ?, ?, ?)').run(c.id, c.jobId, c.repo, c.stage, JSON.stringify(c));
  const out = await refreshPR(c, 'conflict');
  assert.equal(out.kind, 'skipped');
});

// ---------------------------------------------------------------- the pieces

test('the CI\'s pnpm is read from pnpm/action-setup: a major is the provisioned version, an exact one as written', () => {
  assert.deepEqual(ciPnpmVersion([{ file: '.github/workflows/ci.yml', text: CI }]), { version: '9.15.9', from: 'pnpm/action-setup in .github/workflows/ci.yml' });
  const exact = CI.replace('version: 9', "version: '9.12.3'");
  assert.equal(ciPnpmVersion([{ file: 'a.yml', text: exact }])?.version, '9.12.3');
  const dashed = ['    steps:', '      - name: pnpm', '        uses: pnpm/action-setup@v4', '        with:', '          version: 10.x', '      - uses: actions/setup-node@v4', '        with:', '          version: 22'].join('\n');
  assert.equal(ciPnpmVersion([{ file: 'b.yml', text: dashed }])?.version, '10.33.0');
  // No version: the action reads packageManager, and so does the shim.
  assert.equal(ciPnpmVersion([{ file: 'c.yml', text: ['      - uses: pnpm/action-setup@v4', '      - uses: actions/setup-node@v4', '        with:', '          version: 22'].join('\n') }]), null);
  assert.equal(ciPnpmVersion([{ file: 'd.yml', text: ['      - uses: pnpm/action-setup@v4', '        with:', '          version: ${{ env.PNPM }}'].join('\n') }]), null);
});

test('the bump is laid on main\'s manifest again, and a manifest change past the version lines is refused', () => {
  const base = manifest(BASE);
  const ours = manifest({ ...BASE, astro: '^5.1.0' });
  const theirs = manifest({ ...BASE, '@tailwindcss/vite': '^4.1.0' });
  const out = reapplyBump(base, ours, theirs, ['astro']);
  assert.ok('text' in out);
  assert.equal(out.text, manifest({ '@tailwindcss/vite': '^4.1.0', astro: '^5.1.0' }));
  const more = manifest({ ...BASE, astro: '^5.1.0', lodash: '^4.0.0' });
  assert.match((reapplyBump(base, more, theirs, ['astro']) as { why: string }).why, /changes more than the version lines/);
  const both = manifest({ ...BASE, astro: '^5.2.0' });
  assert.match((reapplyBump(base, ours, both, ['astro']) as { why: string }).why, /main changed astro too/);
});

test('only lockfiles and the bumped manifest are within a refresh\'s reach', () => {
  assert.equal(outOfReach('site/pnpm-lock.yaml', ['site']), null);
  assert.equal(outOfReach('pnpm-lock.yaml', ['site']), null, "a workspace's root lockfile");
  assert.equal(outOfReach('site/package.json', ['site']), null);
  assert.match(outOfReach('package.json', ['site']) ?? '', /not a lockfile or the manifest the update bumps/);
  assert.match(outOfReach('site/src/index.astro', ['site']) ?? '', /not a lockfile/);
  assert.match(outOfReach('site/bun.lockb', ['site']) ?? '', /binary lockfile/);
  assert.deepEqual(lockCommands({ dir: '', file: 'package-lock.json', manager: 'npm' }, null), { regenerate: 'npm install --package-lock-only --ignore-scripts --no-audit --no-fund', frozen: 'npm ci --ignore-scripts --no-audit --no-fund' });
});
