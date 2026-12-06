/**
 * The main CI watch (Dec 6): a market-on repo's default branch read from
 * GitHub's checks, red said plainly on the Brief until it reads green. On
 * Dec 6 AllStreets/loom's CI had been cancelled for weeks because GitHub
 * retired the macos-14 runner, and nobody knew. GitHub is a fake runner
 * answering every gh call; git reaches only temp mirrors; temp home only.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { actOn, briefData } from '../engine/brief.js';
import { realRunner, setRunner, type Runner } from '../engine/exec.js';
import { query, record } from '../engine/ledger.js';
import { mirrorDir } from '../engine/mirror.js';
import { classify, MAIN_CI_EVERY_MS, MAIN_CI_FIRST_MS, readMainCi, resetMainCi, runnerLabel, watchMainCi, type MainCiRed } from '../engine/market/main-ci.js';
import { installTreasury } from '../engine/market/treasury.js';
import type { BriefItem, Repo } from '../shared/types.js';
import { checks, FULL, git, makeRepo, setUp, tearDown, tempDir } from './guild-fixtures.js';

const WORKFLOW = { '.github/workflows/ci.yml': 'on: push\njobs:\n  test:\n    runs-on: macos-14\n    steps:\n      - run: npm test\n', 'package.json': '{"name":"widgets"}\n' };
const RETIRED = "The configuration 'macos-14-arm64-us-default' is not supported";
const T0 = Date.UTC(2026, 11, 6, 12);

/** Per sha: the check runs GitHub lists, as [id, name, status, conclusion]. */
let runs: Record<string, Array<[number, string, string, string]>> = {};
/** Per check run id: its annotations' messages. */
let notes: Record<number, string[]> = {};
let ghCalls: string[][] = [];
let tipFails = false;
let notesFail = false;
let runsFail = false;

const fakeGh: Runner = async (cmd, args, opts) => {
  if (cmd !== 'gh') return realRunner(cmd, args, opts);
  ghCalls.push(args);
  const path = args[1] ?? '';
  const tip = /^repos\/([^/]+\/[^/]+)\/commits\/([\w.-]+)$/.exec(path);
  if (tip && !/^[0-9a-f]{40}$/.test(tip[2])) {
    if (tipFails) return { stdout: '', stderr: 'HTTP 502: Bad Gateway', code: 1 };
    return { stdout: `${git(mirrorDir(tip[1]), 'rev-parse', `refs/heads/${tip[2]}`)}\n`, stderr: '', code: 0 };
  }
  const cr = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/(check-runs|status)/.exec(path);
  if (cr) {
    if (cr[2] === 'status') return { stdout: '', stderr: '', code: 0 };
    const withId = (args.find((a) => a.startsWith('.check_runs')) ?? '').includes('.id');
    if (withId && runsFail) return { stdout: '', stderr: 'HTTP 502: Bad Gateway', code: 1 };
    const rows = (runs[cr[1]] ?? []).map(([id, name, status, conclusion]) => (withId ? [id, name, status, conclusion] : [name, status, conclusion]).join('\t'));
    return { stdout: rows.join('\n'), stderr: '', code: 0 };
  }
  const an = /^repos\/[^/]+\/[^/]+\/check-runs\/(\d+)\/annotations/.exec(path);
  if (an) {
    if (notesFail) return { stdout: '', stderr: 'HTTP 502: Bad Gateway', code: 1 };
    return { stdout: JSON.stringify((notes[Number(an[1])] ?? []).map((message) => ({ annotation_level: 'failure', message }))), stderr: '', code: 0 };
  }
  return { stdout: '', stderr: `unexpected gh ${args.join(' ')}`, code: 1 };
};

let off: () => void = () => {};
beforeEach(() => {
  setUp('main-ci');
  runs = {};
  notes = {};
  ghCalls = [];
  tipFails = false;
  notesFail = false;
  runsFail = false;
  resetMainCi();
  setRunner(fakeGh);
  off = installTreasury();
});
afterEach(async () => {
  off();
  setRunner(realRunner);
  await tearDown();
});

const tipOf = (full = FULL): string => git(mirrorDir(full), 'rev-parse', 'refs/heads/main');
const reds = () => query({ kind: 'main-ci.red' }).map((e) => e.data as MainCiRed);
const greens = () => query({ kind: 'main-ci.green' });
const ciItems = (now: number): BriefItem[] => briefData(now).sections.waiting.filter((i) => i.kind === 'ci');
const loomCancelled = (sha: string) => {
  runs[sha] = [
    [101, 'test (macos)', 'completed', 'cancelled'],
    [102, 'build (macos)', 'completed', 'cancelled'],
    [103, 'lint (macos)', 'completed', 'cancelled'],
    [104, 'e2e (macos)', 'completed', 'cancelled'],
  ];
  for (const id of [101, 102, 103, 104]) notes[id] = [RETIRED];
};
const passing = (sha: string) => {
  runs[sha] = [[201, 'test', 'completed', 'success']];
};
/** A new commit on the repo's default branch, fetched into its mirror on the next read. */
function commit(full = FULL): void {
  git(join(tempDir, 'work', full.replace('/', '__')), 'commit', '-q', '--allow-empty', '-m', 'next');
}

test('the runner label is the short machine type', () => {
  assert.equal(runnerLabel('macos-14-arm64-us-default'), 'macos-14');
  assert.equal(runnerLabel('ubuntu-20.04'), 'ubuntu-20.04');
  assert.equal(runnerLabel('self-hosted-thing'), 'self-hosted-thing');
});

// Dec 6, AllStreets/loom: four checks cancelled before they started, for weeks.
test('checks cancelled because GitHub retired the runner say so plainly, once', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  const sha = tipOf();
  loomCancelled(sha);
  assert.equal(await readMainCi(repo, T0), 'red');
  const [red, ...more] = reds();
  assert.equal(more.length, 0);
  assert.equal(red.repo, FULL);
  assert.equal(red.sha, sha);
  assert.equal(red.branch, 'main');
  assert.deepEqual(red.failing, ['test (macos)', 'build (macos)', 'lint (macos)', 'e2e (macos)']);
  assert.equal(red.reason.kind, 'runner-retired');
  assert.deepEqual(red.reason.runners, ['macos-14']);
  assert.equal(red.reason.words, "GitHub no longer runs this repo's CI machine type (macos-14), so every check is cancelled before it starts. The workflow's runs-on needs a newer one.");
  assert.doesNotMatch(red.reason.words, /—|--/);
  // Read again at the same sha: nothing more is recorded.
  assert.equal(await readMainCi(repo, T0 + MAIN_CI_EVERY_MS), 'red');
  assert.equal(reds().length, 1);
  // Only read, never written: every gh call is a GET through `gh api`.
  assert.ok(ghCalls.every((a) => a[0] === 'api' && !a.includes('-X') && !a.includes('--method')));
});

test('checks that simply fail are named, at most six then how many more', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  const sha = tipOf();
  runs[sha] = [
    [1, 'lint', 'completed', 'failure'],
    [2, 'tests', 'completed', 'success'],
  ];
  notes[1] = ['Process completed with exit code 1.'];
  assert.equal(await readMainCi(repo, T0), 'red');
  assert.deepEqual(reds().map((r) => r.reason), [{ kind: 'failing', words: 'This check fails: lint.' }]);
  assert.deepEqual(reds()[0].failing, ['lint']);
  const many = classify(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], []);
  assert.equal(many.words, 'These checks fail: a, b, c, d, e, f and 2 more.');
});

test('green after red is recorded once; green never red records nothing', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  const sha = tipOf();
  passing(sha);
  assert.equal(await readMainCi(repo, T0), 'green');
  assert.equal(greens().length, 0, 'never red: no green');
  loomCancelled(sha);
  await readMainCi(repo, T0 + 1);
  commit();
  passing(git(join(tempDir, 'work', FULL.replace('/', '__')), 'rev-parse', 'HEAD'));
  assert.equal(await readMainCi(repo, T0 + 2), 'green');
  assert.equal(await readMainCi(repo, T0 + 3), 'green');
  assert.equal(greens().length, 1);
  assert.equal((greens()[0].data as { sha: string }).sha, tipOf());
});

test('a repo with its market off, or with no workflows, is never read on GitHub', async () => {
  const bare = makeRepo(checks(), { 'package.json': '{"name":"plain"}\n' }, 'acme/plain');
  const offRepo: Repo = makeRepo(checks(), WORKFLOW, 'acme/quiet');
  const { openDb } = await import('../engine/db.js');
  openDb().prepare('UPDATE repos SET json = ? WHERE full_name = ?').run(JSON.stringify({ ...offRepo, market: false }), offRepo.fullName);
  assert.equal(await readMainCi(bare, T0), 'skipped');
  assert.equal(ghCalls.length, 0, 'no workflows: no gh call');
  // The watch over many ticks: the first reads wait MAIN_CI_FIRST_MS, then one repo a tick.
  await watchMainCi(T0);
  assert.equal(ghCalls.length, 0, 'nothing read before the first wait');
  for (let i = 1; i <= 4; i++) await watchMainCi(T0 + MAIN_CI_FIRST_MS + i * 15_000);
  assert.ok(ghCalls.every((a) => !a.join(' ').includes('acme/quiet') && !a.join(' ').includes('acme/plain')), 'market off and no workflows: never read');
  assert.equal(reds().length + greens().length, 0);
});

test('the watch reads each repo again only after six hours', async () => {
  makeRepo(checks(), WORKFLOW);
  loomCancelled(tipOf());
  await watchMainCi(T0);
  await watchMainCi(T0 + MAIN_CI_FIRST_MS);
  const after = ghCalls.length;
  assert.ok(after > 0);
  await watchMainCi(T0 + MAIN_CI_FIRST_MS + 60 * 60_000);
  assert.equal(ghCalls.length, after, 'not again within six hours');
  await watchMainCi(T0 + MAIN_CI_FIRST_MS + MAIN_CI_EVERY_MS);
  assert.ok(ghCalls.length > after);
  assert.equal(reds().length, 1);
});

test('a GitHub read that fails records nothing', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  loomCancelled(tipOf());
  tipFails = true;
  await assert.rejects(readMainCi(repo, T0));
  await watchMainCi(T0);
  await watchMainCi(T0 + MAIN_CI_FIRST_MS);
  tipFails = false;
  runsFail = true;
  await assert.rejects(readMainCi(repo, T0));
  assert.equal(reds().length + greens().length, 0);
});

// Review of 28fa33f, point 2: a 403 or 404 on annotations that never goes away must not hide a red main.
test('annotations that cannot be read leave the reason unknown, and the red is still recorded with the checks named', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  loomCancelled(tipOf());
  notesFail = true;
  assert.equal(await readMainCi(repo, T0), 'red');
  assert.deepEqual(reds().map((r) => r.reason), [{ kind: 'failing', words: 'These checks fail: test (macos), build (macos), lint (macos), e2e (macos).' }]);
});

// Review point 1: the retired runner is read only off cancelled runs, and "every check" only when every one is.
test('a retired runner is said for every check only when every failing check is a cancel it caused', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  const sha = tipOf();
  runs[sha] = [
    [1, 'test (macos)', 'completed', 'cancelled'],
    [2, 'lint', 'completed', 'failure'],
  ];
  notes[1] = [RETIRED];
  notes[2] = ['Process completed with exit code 1.'];
  assert.equal(await readMainCi(repo, T0), 'red');
  const [mix] = reds();
  assert.equal(mix.reason.kind, 'failing');
  assert.deepEqual(mix.reason.runners, ['macos-14']);
  assert.equal(mix.reason.words, 'These checks fail: test (macos), lint. GitHub no longer runs the CI machine type (macos-14) some of them need, so those are cancelled before they start.');
  // The message on a run that failed rather than was cancelled is no retired runner.
  const failed = classify(['build'], [{ name: 'build', conclusion: 'failure', messages: [RETIRED] }]);
  assert.deepEqual(failed, { kind: 'failing', words: 'This check fails: build.' });
  // A cancelled run with unreadable annotations beside a retired one: the reason is not every check.
  const unknown = classify(['a', 'b'], [{ name: 'a', conclusion: 'cancelled', messages: [RETIRED] }, { name: 'b', conclusion: 'cancelled', messages: null }]);
  assert.equal(unknown.kind, 'failing');
  const all = classify(['a', 'b'], [{ name: 'a', conclusion: 'cancelled', messages: [RETIRED] }, { name: 'b', conclusion: 'cancelled', messages: [RETIRED] }]);
  assert.equal(all.kind, 'runner-retired');
});

// Review point 5: the gate holds on these, but a default branch is not red for them.
test('runs that ask for a person or are stale are not red for this watch', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  const sha = tipOf();
  runs[sha] = [
    [1, 'deploy approval', 'completed', 'action_required'],
    [2, 'old', 'completed', 'stale'],
    [3, 'tests', 'completed', 'success'],
  ];
  assert.equal(await readMainCi(repo, T0), 'green');
  assert.equal(reds().length, 0);
});

// Review point 4: a red repo whose workflows were taken out, or whose checks are gone, clears once.
test('a red repo that now has no workflows, or no checks, is cleared once', async () => {
  const repo = makeRepo(checks(), WORKFLOW);
  loomCancelled(tipOf());
  await readMainCi(repo, T0);
  runs = {};
  assert.equal(await readMainCi(repo, T0 + 1), 'none');
  assert.equal(await readMainCi(repo, T0 + 2), 'none');
  assert.deepEqual(greens().map((e) => (e.data as { why: string }).why), ['no-checks']);
  loomCancelled(tipOf());
  // A red at the same sha and kind is already on the ledger: a new sha makes it red again first.
  commit();
  const work = join(tempDir, 'work', FULL.replace('/', '__'));
  loomCancelled(git(work, 'rev-parse', 'HEAD'));
  assert.equal(await readMainCi(repo, T0 + 3), 'red');
  git(work, 'rm', '-q', '-r', '.github');
  git(work, 'commit', '-q', '-m', 'no CI');
  const calls = ghCalls.length;
  assert.equal(await readMainCi(repo, T0 + 4), 'skipped');
  assert.equal(await readMainCi(repo, T0 + 5), 'skipped');
  assert.equal(ghCalls.length, calls, 'no workflows: still no gh call');
  assert.deepEqual(greens().map((e) => (e.data as { why: string }).why), ['no-checks', 'no-workflows']);
  assert.equal(ciItems(Date.now()).length, 0);
});

test('the Brief shows a red default branch under Waiting on you until it reads green', async () => {
  const repo = makeRepo(checks(), WORKFLOW, 'AllStreets/loom');
  const sha = tipOf('AllStreets/loom');
  loomCancelled(sha);
  const now = Date.now();
  await readMainCi(repo, now);
  const [row, ...rest] = ciItems(now);
  assert.equal(rest.length, 0);
  assert.equal(row.id, `main-ci:AllStreets/loom@${sha}`);
  assert.equal(row.title, "loom: GitHub's checks fail on main");
  assert.match(row.text, /^GitHub no longer runs this repo's CI machine type \(macos-14\)/);
  assert.doesNotMatch(`${row.title} ${row.text}`, /—|--/);
  assert.deepEqual(row.actions, ['dismiss']);
  assert.deepEqual(row.figures, { kind: 'ci', sha: sha.slice(0, 7) });
  passing(sha);
  await readMainCi(repo, now + 1);
  assert.equal(ciItems(now + 2).length, 0, 'green: the row is gone');
  // GitHub's check names go through plain(): no em dash reaches the screen.
  const b = 'b'.repeat(40);
  record('main-ci.red', { repo: 'AllStreets/loom', sha: b, branch: 'main', failing: ['test \u2014 macos'], reason: { kind: 'failing', words: 'This check fails: test \u2014 macos.' }, at: new Date(now).toISOString() });
  assert.equal(ciItems(now + 3)[0]?.text, 'This check fails: test, macos.');
});

test('a dismissed red row stays hidden on later days until a new red sha', async () => {
  const now = Date.now();
  const red = (sha: string): MainCiRed => ({ repo: FULL, sha, branch: 'main', failing: ['lint'], reason: { kind: 'failing', words: 'This check fails: lint.' }, at: new Date(now).toISOString() });
  makeRepo(checks(), WORKFLOW);
  const a = 'a'.repeat(40);
  record('main-ci.red', red(a));
  const id = `main-ci:${FULL}@${a}`;
  actOn(id, 'dismiss', {}, now);
  assert.equal(ciItems(now)[0]?.acted?.action, 'dismiss', 'the day he dismisses it, it stays, handled');
  assert.equal(ciItems(now + 24 * 3_600_000).length, 0, 'the next day it is hidden');
  const b = 'b'.repeat(40);
  record('main-ci.red', red(b));
  assert.deepEqual(ciItems(now + 24 * 3_600_000).map((i) => i.id), [`main-ci:${FULL}@${b}`], 'a new red sha shows again');
});
