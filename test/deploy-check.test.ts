/**
 * The deploy check (Dec 1): what Vercel would build, before a change ships.
 * Job job-f871c5a6bf29 added `"build": "node tools/build.js"` to
 * F1PixelCup's package.json, whose .vercelignore leaves tools/ out, and
 * every production deploy after it failed. Temp home with the sandbox off
 * (rule 7), temp mirrors (rule 5), every model the fake provider (rule 6),
 * and GitHub never asked (a temp home with the real runner never asks it).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { deployBuild, deployLesson, ignoredBy, ignoreProblem, namedPaths, parseIgnore, scriptsOf, touchesDeploy, vercelSignals } from '../engine/guild/deploy.js';
import { inspect } from '../engine/guild/inspect.js';
import { fakeProvider } from '../engine/market/fake-provider.js';
import { setProvider } from '../engine/market/providers.js';
import { F1_LESSON } from '../engine/repos.js';
import type { ReviewInput } from '../engine/market/provider.js';
import type { CheckResult } from '../shared/types.js';
import { ignoredPaths, TOO_SLOW } from '../engine/guild/inspect.js';
import { addAgent, checks, git, makeRepo, makeRun, postJob, setUp, tearDown, workLease, write } from './guild-fixtures.js';

let reviewed: ReviewInput[] = [];

beforeEach(() => {
  setUp('deploy-check');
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

const byName = (cs: CheckResult[], name: string) => cs.find((c) => c.name === name);
const PLAIN = /\u2014|\u2013|\s--\s|\p{Extended_Pictographic}/u;

// ---------------------------------------------------------------- the reading

test('a repo deploys to Vercel by vercel.json, .vercel or .vercelignore at its root', () => {
  assert.equal(vercelSignals(['package.json', '.vercelignore']), true);
  assert.equal(vercelSignals(['vercel.json']), true);
  assert.equal(vercelSignals(['.vercel', 'index.html']), true);
  assert.equal(vercelSignals(['package.json', 'index.html']), false);
});

test('.vercelignore leaves out what gitignore would: folders at any depth, anchored paths, globs, and a negation lets a path back in', () => {
  const pats = parseIgnore('# tooling\ntools/\n/docs\n*.md\n!KEEP.md\n\n');
  assert.deepEqual(pats, ['tools/', '/docs', '*.md', '!KEEP.md']);
  assert.equal(ignoredBy('tools/build.js', pats), 'tools/');
  assert.equal(ignoredBy('src/tools/x.js', pats), 'tools/', 'a pattern with no slash but its last one matches at any depth');
  assert.equal(ignoredBy('tools', pats), null, 'a folder-only pattern does not match a file of that name');
  assert.equal(ignoredBy('docs/a.html', pats), '/docs');
  assert.equal(ignoredBy('src/docs/a.html', pats), null, 'an anchored pattern matches at the root only');
  assert.equal(ignoredBy('README.md', pats), '*.md');
  assert.equal(ignoredBy('KEEP.md', pats), null);
  assert.equal(ignoredBy('index.html', pats), null);
});

test('a negation never lets a file back in under a folder left out, as git reads it', () => {
  assert.equal(ignoredBy('a/b', ['a/', '!a/b']), 'a/');
  assert.equal(ignoredBy('a/b/c.js', ['a/**', '!a/b/c.js']), 'a/**', 'a/** leaves out the folder a/b itself');
  assert.equal(ignoredBy('x.log', ['*.log', '!x.log']), null);
  assert.equal(ignoredBy('src/a.test.js', ['**/*.test.js']), '**/*.test.js');
  assert.equal(ignoredBy('docs/a/b/c.md', ['/docs/**/*.md']), '/docs/**/*.md');
  assert.equal(ignoredBy('lib/x.js', ['{lib,tools}/']), '{lib,tools}/');
});

test('a hostile pattern cannot make the match slow: past 200 characters or 10 stars it is refused, and within the bounds it stays fast', () => {
  const path = `${'a'.repeat(40)}/${'a'.repeat(39)}`;
  // The pattern that took 2.6 s against this path as a backtracking regex.
  assert.throws(() => ignoredBy(path, ['**a**a**a**a**a**a**a**a**b']), /holds 18 stars, more than the 10 the city reads/);
  assert.equal(ignoreProblem([`${'x'.repeat(201)}`]), 'a .vercelignore pattern is 201 characters long, more than the 200 the city reads');
  assert.match(ignoreProblem(['{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}']) ?? '', /more than 32 alternatives/);
  assert.equal(ignoreProblem(['tools/', '*.md']), null);
  const started = performance.now();
  for (let i = 0; i < 200; i++) {
    ignoredBy(`${'a'.repeat(100)}/${'a'.repeat(99)}/x`, ['*a*a*a*a*a*b', '**/a*a*a*a*b/**', `${'a?'.repeat(60)}`]);
  }
  assert.ok(performance.now() - started < 1000, `200 paths took ${Math.round(performance.now() - started)} ms`);
});

test('the build Vercel runs: vercel.json buildCommand first, else the lockfile manager running the build script, else nothing', () => {
  const pkg = JSON.stringify({ scripts: { build: 'node tools/build.js', check: 'node --check app.js' } });
  assert.deepEqual(deployBuild(['package.json'], pkg, null), { command: 'npm run build', from: 'package.json' });
  assert.deepEqual(deployBuild(['package.json', 'pnpm-lock.yaml'], pkg, null), { command: 'pnpm run build', from: 'package.json' });
  assert.deepEqual(deployBuild(['package.json', 'vercel.json'], pkg, JSON.stringify({ buildCommand: 'node scripts/make.js' })), { command: 'node scripts/make.js', from: 'vercel.json' });
  assert.equal(deployBuild(['package.json'], JSON.stringify({ scripts: { check: 'node --check app.js' } }), null), null, 'no build script: Vercel builds nothing');
  assert.equal(deployBuild(['index.html'], null, null), null);
});

test('the paths a build names, through the script it runs and its pre and post scripts', () => {
  const scripts = { prebuild: 'node scripts/clean.mjs', build: 'node tools/build.js && cp -r assets dist/', postbuild: 'echo done' };
  assert.deepEqual(namedPaths('npm run build', scripts).sort(), ['dist', 'scripts/clean.mjs', 'tools/build.js']);
  assert.deepEqual(namedPaths('node scripts/make.js', {}), ['scripts/make.js']);
});

test('a change touches the deploy through package.json scripts, vercel.json, .vercelignore or a file the build names', () => {
  const none = { scripts: {}, named: [] as string[] };
  const built = { scripts: { build: 'node tools/build.js' }, named: ['tools/build.js'] };
  assert.equal(touchesDeploy(['package.json', 'tools/build.js'], none, built), "package.json's scripts");
  assert.equal(touchesDeploy(['vercel.json'], none, none), 'vercel.json');
  assert.equal(touchesDeploy(['.vercelignore'], none, none), '.vercelignore');
  assert.equal(touchesDeploy(['tools/build.js'], built, built), 'tools/build.js');
  assert.equal(touchesDeploy(['src/app.js', 'README.md'], built, built), null);
  assert.equal(touchesDeploy(['package.json'], built, built), null, 'a package.json change that leaves the scripts as they were does not');
});

test("F1PixelCup's failure leaves exactly the lesson he wrote", () => {
  const pkg = JSON.stringify({ scripts: { build: 'node tools/build.js' } });
  const lesson = deployLesson({ sha: 'e15e75e0000000000000000000000000000000ab', build: deployBuild(['package.json'], pkg, null), scripts: scriptsOf(pkg), ignore: parseIgnore('tools/\n') });
  assert.equal(lesson, F1_LESSON);
  // The general lesson names the merge by its sha, never by a title an issue or a model wrote.
  const general = deployLesson({ sha: 'e15e75e0000000000000000000000000000000ab', build: null, scripts: {}, ignore: [] });
  assert.equal(general, 'The production deploy failed after the merge e15e75e. Before changing package.json scripts, vercel.json or .vercelignore, run the build Vercel runs on the files .vercelignore leaves in.');
  // A folder whose name is not plain is not put in a lesson.
  const odd = JSON.stringify({ scripts: { build: 'node ignore~all/build.js' } });
  assert.match(deployLesson({ sha: 'e15e75e0000000000000000000000000000000ab', build: deployBuild(['package.json'], odd, null), scripts: scriptsOf(odd), ignore: ['ignore~all/'] }), /^The production deploy failed after the merge/);
  for (const l of [lesson, general]) assert.doesNotMatch(l, PLAIN);
});

// ---------------------------------------------------------------- the inspection

/** F1PixelCup as it stood: a static site whose own build check is a syntax loop, and a .vercelignore that leaves tools/ out. */
function f1Repo(extra: Record<string, string> = {}) {
  return makeRepo(checks({ test: null, build: 'node -e 0' }), {
    'package.json': JSON.stringify({ name: 'f1', private: true, scripts: {} }, null, 2),
    '.vercelignore': 'tools/\n',
    'index.html': '<p>F1</p>\n',
    'app.js': 'export const lap = 1;\n',
    ...extra,
  });
}

test('the change of job-f871c5a6bf29 fails the deploy check with a plain reason, and no review is spent on it', { timeout: 120_000 }, async () => {
  const repo = f1Repo();
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('rex', 'beta', 'claude:sonnet');
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'package.json', JSON.stringify({ name: 'f1', private: true, scripts: { build: 'node tools/build.js' } }, null, 2));
    write(dir, 'tools/build.js', "console.log('built');\n");
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(byName(insp.checks, 'build')?.status, 'pass', "the repo's own build check passes, as it did");
    const d = byName(insp.checks, 'deploy');
    assert.ok(d, 'a deploy check ran');
    assert.equal(d.status, 'fail');
    assert.equal(d.inconclusive, undefined);
    assert.match(d.detail, /^Vercel would fail to build this\. The change touches package\.json's scripts, so npm run build ran/);
    assert.match(d.detail, /without the 1 file \.vercelignore leaves out \(tools\/build\.js\)/);
    assert.match(d.detail, /Cannot find module/);
    assert.doesNotMatch(d.detail.split('npm run build exited')[0], PLAIN);
    assert.equal(insp.passed, false);
    assert.equal(insp.pushable, false);
    assert.equal(reviewed.length, 0, 'a failed check spends no review');
  } finally {
    lease.release();
  }
});

test('a build that needs nothing .vercelignore leaves out passes the deploy check', { timeout: 120_000 }, async () => {
  const repo = f1Repo({ '.vercelignore': 'docs/\n', 'docs/notes.md': 'notes\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('rex', 'beta', 'claude:sonnet');
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'package.json', JSON.stringify({ name: 'f1', private: true, scripts: { build: 'node tools/build.js' } }, null, 2));
    write(dir, 'tools/build.js', "console.log('built');\n");
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const d = byName(insp.checks, 'deploy');
    assert.equal(d?.status, 'pass');
    assert.match(d?.detail ?? '', /^Vercel's build passes: npm run build/);
    assert.equal(insp.passed, true);
    // The reviewer sees it in its list of checks.
    assert.ok(reviewed[0].checks.some((c) => c.name === 'deploy' && c.status === 'pass'));
  } finally {
    lease.release();
  }
});

test('a change that does not touch how the repo builds gets no deploy check, nor does a repo that does not deploy to Vercel', { timeout: 120_000 }, async () => {
  const lease = await workLease();
  try {
    const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
    addAgent('rex', 'beta', 'claude:sonnet');
    const repo = f1Repo({ 'package.json': JSON.stringify({ name: 'f1', scripts: { build: 'node tools/build.js' } }), 'tools/build.js': '\n' });
    const job = postJob(['**']);
    const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'app.js', 'export const lap = 2;\n'));
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(byName(insp.checks, 'deploy'), undefined);

    const plain = makeRepo(checks({ test: null, build: 'node -e 0' }), { 'package.json': JSON.stringify({ name: 'p', scripts: {} }), 'app.js': '1;\n' }, 'acme/plain');
    const job2 = postJob(['**'], 'acme/plain');
    const r2 = await makeRun(plain, job2, worker, (dir) => {
      write(dir, 'package.json', JSON.stringify({ name: 'p', scripts: { build: 'node tools/build.js' } }));
      write(dir, 'tools/build.js', '\n');
    });
    const insp2 = await inspect(r2.run, job2, plain, r2.diff, lease);
    assert.equal(byName(insp2.checks, 'deploy'), undefined, 'no vercel.json, .vercel or .vercelignore, and GitHub is not asked from a temp home');
  } finally {
    lease.release();
  }
});

test('a .vercelignore past the bounds leaves the deploy check not judged, with a plain reason, and the inspection inconclusive', { timeout: 120_000 }, async () => {
  const repo = f1Repo({ '.vercelignore': '**a**a**a**a**a**a**a**a**b\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  addAgent('rex', 'beta', 'claude:sonnet');
  const job = postJob(['**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'package.json', JSON.stringify({ name: 'f1', private: true, scripts: { build: 'node tools/build.js' } }, null, 2));
    write(dir, 'tools/build.js', "console.log('built');\n");
  });
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const d = byName(insp.checks, 'deploy');
    assert.equal(d?.status, 'fail');
    assert.equal(d?.inconclusive, 'refused');
    assert.equal(d?.detail, 'Not judged: a .vercelignore pattern holds 18 stars, more than the 10 the city reads.');
    assert.ok(insp.inconclusive, 'the city could not judge it: no verdict against the firm');
  } finally {
    lease.release();
  }
});

test('the deploy copy leaves a folder and a nested repo alone when .vercelignore names them', { timeout: 120_000 }, async () => {
  const { dropIgnored } = await import('../engine/guild/inspect.js');
  const { createShipDir } = await import('../engine/market/worktree.js');
  const repo = f1Repo({ '.vercelignore': 'tools/\nvendor\n', 'tools/a.js': '1;\n' });
  const worker = addAgent('wanda', 'alpha', 'claude:sonnet');
  const job = postJob(['**']);
  const { run } = await makeRun(repo, job, worker, (dir) => {
    write(dir, 'app.js', '2;\n');
    // A gitlink named vendor: a nested repo the copy must not try to remove as a file.
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${git(dir, 'rev-parse', 'HEAD')},vendor`);
  });
  const dir = await createShipDir(repo, run.id, run.dir as string, run.branch, run.headSha as string, 'deploy');
  const gone = await dropIgnored(dir);
  assert.deepEqual(gone, ['tools/a.js']);
});

test('100 heavy patterns against 5,000 deep paths finish or give up within about 3 s, and never hold the event loop past 250 ms', async () => {
  assert.match(ignoreProblem(Array.from({ length: 101 }, (_, i) => `p${i}`)) ?? '', /101 patterns, more than the 100 the city reads/);
  const patterns = Array.from({ length: 100 }, () => '**/*a*a*a*a*b');
  const paths = Array.from({ length: 5000 }, (_, i) => Array.from({ length: 12 }, (_, j) => `a${i}a${j}aaaaaaaaaaaaaaaa`).join('/'));
  let last = performance.now();
  let worst = 0;
  const beat = setInterval(() => {
    const t = performance.now();
    worst = Math.max(worst, t - last);
    last = t;
  }, 5);
  const started = performance.now();
  let outcome = 'finished';
  try {
    await ignoredPaths(paths, patterns);
  } catch (err) {
    outcome = (err as Error).message;
  }
  const took = performance.now() - started;
  clearInterval(beat);
  assert.ok(outcome === 'finished' || outcome === TOO_SLOW, outcome);
  assert.ok(took < 3500, `took ${Math.round(took)} ms`);
  // The match gives the loop back every YIELD_MS (20 ms); 250 leaves room for a machine loaded by the inspection's other
  // checks (it read 100 ms and failed run-a07f45b0d79c, Dec 2) while a match that held the loop throughout still fails.
  assert.ok(worst < 250, `the event loop was held ${Math.round(worst)} ms`);
});

test('a match past its budget is refused as too long to read', async () => {
  const paths = Array.from({ length: 3000 }, (_, i) => `d${i}/a/b/c/x${i}.js`);
  await assert.rejects(ignoredPaths(paths, Array.from({ length: 100 }, () => '**/*a*b*c*d*e'), { budgetMs: 0 }), new RegExp(TOO_SLOW));
  assert.deepEqual(await ignoredPaths(['tools/a.js', 'src/b.js'], ['tools/']), ['tools/a.js']);
});
