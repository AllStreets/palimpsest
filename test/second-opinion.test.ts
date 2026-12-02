/**
 * The second opinion (Dec 2): Wren Sparrow, a 7B local model, refused three
 * changes in a row with every other check green, each for something the diff
 * did not show (an identifier the diff defines, tests the diff adds, output it
 * "could not see"). A local refusal of an otherwise green change now goes to a
 * Claude reviewer, whose verdict decides; both are kept for the school. A
 * refusal for output the reviewer could not see is no verdict, and the
 * reviewer is told the engine's own test result so it never needs the output.
 * Every model is the fake provider (test safety rule 6).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { openDb } from '../engine/db.js';
import { entries } from '../engine/ledger.js';
import { inspect } from '../engine/guild/inspect.js';
import { reviewChange, reviewOrder, testResultLine, unseenOnly, unseenOutput } from '../engine/guild/review.js';
import { acquire, type Lease } from '../engine/market/budget.js';
import { reviewPrompt } from '../engine/market/claude.js';
import { fakeProvider } from '../engine/market/fake-provider.js';
import type { ReviewInput } from '../engine/market/provider.js';
import { setProvider } from '../engine/market/providers.js';
import { reviewerLabels } from '../engine/school/datasets.js';
import { getRepo } from '../engine/repos.js';
import type { CheckResult, Job, ReviewVerdict } from '../shared/types.js';
import { addAgent, checks, FULL, makeRepo, makeRun, postJob, setUp, suite, tearDown, workLease, write } from './guild-fixtures.js';

type Answer = { approve: boolean; notes: string; concerns: string[] };

let reviewed: ReviewInput[] = [];
/** What each model answers; a model not named approves. */
let answers: Record<string, Answer> = {};

beforeEach(() => {
  setUp('second-opinion');
  reviewed = [];
  answers = {};
  const p = fakeProvider({
    review: (i) => {
      reviewed.push(i);
      const a = answers[i.agent.model] ?? { approve: true, notes: 'Fine.', concerns: [] };
      return { ...a, usage: { weightedTokens: 400, seconds: 1, usd: 0, credits: 1 } };
    },
  });
  setProvider('claude', p);
  setProvider('ollama', p);
});
afterEach(tearDown);

const WREN_F1 =
  "The README's test count is verified by a new test in tests/readme.test.js. The engine ran npm test and node --check, but the test's output exceeded the tool's limit, so I could not see the pass/fail summary or the count of 566.";
const WREN_AUSPEX = 'The diff introduces new identifiers like _deriveMapKeyRows, which are not defined in the repository.';
const WREN_SMADP = 'The change does not include tests for the `smadp pending list/approve/reject` commands with tier, confidence, and limit filters.';

/** Takes every Claude run slot, so a Claude reviewer of a local run is busy for now (a refusal that passes); gives them back when called. */
async function fillClaude(): Promise<() => void> {
  const held: Lease[] = [];
  for (let i = 0; i < 20; i++) {
    const got = await acquire('claude:sonnet', 'work', 0);
    if (!got.ok) break;
    held.push(got.lease);
  }
  assert.ok(held.length > 0, 'the Claude pool had a slot to fill');
  return () => held.forEach((l) => l.release());
}

const statusOf = (cs: CheckResult[], name: string) => cs.find((c) => c.name === name)?.status;
const reviewOf = (cs: CheckResult[]) => cs.find((c) => c.name === 'review')!;

/** A repo with a real passing suite and a build, a Claude worker, a local reviewer firm ranked first and a Claude one. */
async function green(opts: { claudeReviewer?: boolean } = {}) {
  const repo = makeRepo(checks({ test: 'node --test', build: 'node -e 0' }), { 'test/a.test.mjs': suite(), 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('sabine', 'meridian', 'claude:sonnet');
  addAgent('wren', 'sparrow', 'ollama:coder:7b');
  if (opts.claudeReviewer !== false) addAgent('anselm', 'sparrow', 'claude:sonnet', { towerIndex: 2 });
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  return { repo, job, run, diff };
}

// ---------------------------------------------------------------- (c) output the reviewer could not see

test('a refusal for output the reviewer could not see is told apart from a concrete defect', () => {
  assert.equal(unseenOutput(WREN_F1), true);
  assert.equal(unseenOutput("I couldn't read the test log, so the count is unverified."), true);
  assert.equal(unseenOutput('The build output was truncated, so the result is unknown.'), true);
  assert.equal(unseenOutput('Unable to view the test results.'), true);
  assert.equal(unseenOutput(WREN_AUSPEX), false);
  assert.equal(unseenOutput(WREN_SMADP), false);
  assert.equal(unseenOutput('src/a.ts:3 calls renderKey, which does not exist.'), false);
  // Concrete defects that only sound like it: the subject is the change's own output or a log it writes, not the engine's checks.
  assert.equal(unseenOutput('The new error output exceeds 80 columns.'), false);
  assert.equal(unseenOutput('The log message is too long and leaks the token.'), false);
  assert.equal(unseenOutput("The function's output is cut off when the input is empty, a real bug."), false);
  assert.equal(unseenOutput('The change did not read the results of the migration and drops rows.'), false);
});

test('a refusal is for unseen output only when every concern is: one concrete concern beside it makes it a real refusal', () => {
  assert.equal(unseenOnly(WREN_F1, []), true);
  assert.equal(unseenOnly('Fine otherwise.', ["I couldn't read the test log, so the count is unverified."]), true);
  assert.equal(unseenOnly(WREN_F1, ['src/a.ts: a must stay 1']), false);
  assert.equal(unseenOnly('All good.', []), false);
});

// ---------------------------------------------------------------- (b) the engine's test result in the prompt

test("the reviewer is told the engine's own test result: run, passed, failed and skipped", () => {
  const t: CheckResult = {
    name: 'test', status: 'pass', detail: 'npm test', durationMs: 1, logPath: '/x/test.log', testsRun: 568,
    failingTests: [], testSkips: { total: 2, inRun: true, reasons: [] },
  };
  assert.equal(testResultLine(t), 'The engine ran the tests: 568 ran, 566 passed, 0 failed, 2 skipped. The test check passed.');
  const py: CheckResult = { ...t, testsRun: 1070, testSkips: { total: 10, inRun: false, reasons: [] } };
  assert.equal(testResultLine(py), 'The engine ran the tests: 1070 ran, 1070 passed, 0 failed, 10 skipped. The test check passed.');
  const failing: CheckResult = { ...t, status: 'fail', testsRun: 12, failedCount: 1, failingTests: ['two'], testSkips: { total: 0, inRun: true, reasons: [] } };
  assert.equal(testResultLine(failing), 'The engine ran the tests: 12 ran, 11 passed, 1 failed, 0 skipped. The test check failed.');
  const blind: CheckResult = { ...t, testsRun: null, testSkips: { total: null, inRun: false, reasons: [] } };
  assert.match(testResultLine(blind)!, /printed no test count the engine could read.*passed: the test command exited 0/);
  assert.equal(testResultLine({ ...t, name: 'build' }), null);
  // Skips a runner counts among its tests come off the passed count; skips it does not count never do.
  const nodeSkips: CheckResult = { ...t, testsRun: 10, testSkips: { total: 3, inRun: true, reasons: [] } };
  assert.match(testResultLine(nodeSkips)!, /10 ran, 7 passed, 0 failed, 3 skipped/);
  const pySkips: CheckResult = { ...t, testsRun: 10, testSkips: { total: 3, inRun: false, reasons: [] } };
  assert.match(testResultLine(pySkips)!, /10 ran, 10 passed, 0 failed, 3 skipped/);
  // pytest counts its xfails among the tests it ran: they are not passes.
  const xf: CheckResult = { ...t, testsRun: 10, testSkips: { total: 0, inRun: false, reasons: [], xfailed: 2 } };
  assert.match(testResultLine(xf)!, /10 ran, 8 passed, 0 failed, 0 skipped/);
  // No skip reading at all: the skips are not guessed.
  const unread: CheckResult = { ...t, testsRun: 10, testSkips: undefined };
  assert.equal(testResultLine(unread), 'The engine ran the tests: 10 ran, 10 passed, 0 failed. The test check passed.');
});

test('the review prompt carries the test result and never asks the reviewer to read raw output', () => {
  const job = { id: 'job-1', repo: FULL, title: 'Make the count verifiable', body: "npm test's output exceeded the tool's limit, so I could not see the count.", acceptance: ['a test pins the count'] } as unknown as Job;
  const t: CheckResult = { name: 'test', status: 'pass', detail: 'npm test', durationMs: 1, logPath: null, testsRun: 568, failingTests: [], testSkips: { total: 0, inRun: true, reasons: [] } };
  const p = reviewPrompt({ job, agent: { id: 'w' } as never, persona: '', diff: 'diff --git a/x b/x\n+1\n', acceptance: job.acceptance, checks: [t] });
  assert.match(p, /568 ran, 568 passed, 0 failed, 0 skipped/);
  assert.match(p, /Test output you could not see is never a reason to refuse/);
  assert.doesNotMatch(p, /(?<!Test )[Oo]utput you could not see is never/, 'scoped to the test output, not every claim');
  // The job's text is the auditor's, about the code before the change: what it could not see is not this change.
  assert.match(p, /written before the change/);
});

// ---------------------------------------------------------------- (a) the second opinion

test('a local refusal of an otherwise green change goes to a Claude reviewer, whose approval decides; both verdicts are kept', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: WREN_AUSPEX, concerns: ['New identifiers not defined in the repository'] };
  const lease = await workLease();
  let insp;
  try {
    insp = await inspect(run, job, repo, diff, lease);
  } finally {
    lease.release();
  }
  assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren', 'anselm'], 'the local reviewer first, then the Claude one');
  assert.equal(insp.passed, true, 'the Claude verdict decides');
  assert.equal(insp.reviewerAgentId, 'anselm');
  assert.equal(insp.reviewerModel, 'claude:sonnet');
  const rv = reviewOf(insp.checks);
  assert.equal(rv.status, 'pass');
  assert.match(rv.detail, /second opinion/i);
  assert.equal(rv.secondOpinion?.first.agentId, 'wren');
  assert.equal(rv.secondOpinion?.first.model, 'ollama:coder:7b');
  assert.equal(rv.secondOpinion?.first.approve, false);
  assert.deepEqual(rv.secondOpinion?.first.concerns, ['New identifiers not defined in the repository']);
  assert.equal(rv.secondOpinion?.claude?.agentId, 'anselm');
  assert.equal(rv.secondOpinion?.claude?.approve, true);
  // The school reads the disagreement as a label for the local reviewer.
  const labels = reviewerLabels();
  assert.equal(labels.length, 1);
  assert.deepEqual(
    { run: labels[0].runId, agent: labels[0].agentId, model: labels[0].model, local: labels[0].localApprove, claude: labels[0].claudeApprove, right: labels[0].right },
    { run: run.id, agent: 'wren', model: 'ollama:coder:7b', local: false, claude: true, right: false },
  );
});

test('a Claude reviewer that agrees with the refusal fails the change, and the label says the local reviewer was right', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: 'src/a.ts breaks the API.', concerns: ['src/a.ts: a changed from 1 to 2 breaks callers'] };
  answers['claude:sonnet'] = { approve: false, notes: 'Agreed.', concerns: ['src/a.ts: a breaks callers'] };
  const lease = await workLease();
  let insp;
  try {
    insp = await inspect(run, job, repo, diff, lease);
  } finally {
    lease.release();
  }
  assert.equal(insp.passed, false);
  assert.equal(insp.inconclusive, null, 'a real verdict');
  const rv = reviewOf(insp.checks);
  assert.equal(rv.status, 'fail');
  assert.equal(rv.secondOpinion?.claude?.approve, false);
  assert.equal(reviewerLabels()[0].right, true);
});

test('a Claude refusal is not sent for another opinion, and a local approval needs none', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: true, notes: 'Fine.', concerns: [] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, true);
    assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren']);
    assert.equal(reviewOf(insp.checks).secondOpinion, undefined);
  } finally {
    lease.release();
  }
  // A Claude reviewer's concrete refusal stands as it is.
  reviewed = [];
  const out = await (async () => {
    const l = await workLease();
    try {
      answers['claude:sonnet'] = { approve: false, notes: 'No.', concerns: ['src/a.ts: wrong constant'] };
      return await reviewChange(run, job, diff.patch, [], l, { preferClaude: true });
    } finally {
      l.release();
    }
  })();
  assert.equal(out.result.status, 'fail');
  assert.equal(out.result.secondOpinion, undefined);
  assert.deepEqual(reviewed.map((r) => r.agent.id), ['anselm']);
});

test('a scope failure beside a local refusal is no green change: no second opinion is spent', { timeout: 60_000 }, async () => {
  const { repo, run, diff } = await green();
  const job = postJob(['docs/**']);
  answers['ollama:coder:7b'] = { approve: false, notes: 'Out of scope.', concerns: ['src/a.ts is outside docs/**'] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, { ...job, id: run.jobId }, repo, diff, lease);
    assert.equal(statusOf(insp.checks, 'scope'), 'fail');
    assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren']);
    assert.equal(reviewOf(insp.checks).secondOpinion, undefined);
  } finally {
    lease.release();
  }
});

test('with no Claude reviewer at all, a concrete local refusal stands and says no second opinion could be had', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green({ claudeReviewer: false });
  answers['ollama:coder:7b'] = { approve: false, notes: 'Wrong.', concerns: ['src/a.ts: a must stay 1'] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, false);
    assert.equal(insp.inconclusive, null);
    assert.equal(insp.reviewerAgentId, 'wren');
    const rv = reviewOf(insp.checks);
    assert.equal(rv.status, 'fail');
    assert.equal(rv.secondOpinion?.claude, null);
    assert.match(rv.secondOpinion?.why ?? '', /No reviewer/);
  } finally {
    lease.release();
  }
});

test('a refusal only for output the reviewer could not see, with no Claude reviewer, is inconclusive: no strike, never a fail against the firm', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green({ claudeReviewer: false });
  answers['ollama:coder:7b'] = { approve: false, notes: WREN_F1, concerns: [] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.passed, false);
    assert.match(insp.inconclusive ?? '', /could not see/);
    assert.equal(getRepo(FULL)!.strikes, 0);
    assert.equal(reviewOf(insp.checks).secondOpinion?.first.unseen, true);
  } finally {
    lease.release();
  }
});

test('a Claude refusal only for output it could not see goes to another Claude reviewer', { timeout: 60_000 }, async () => {
  const repo = makeRepo(checks({ test: 'node --test', build: 'node -e 0' }), { 'test/a.test.mjs': suite(), 'src/a.ts': 'export const a = 1;\n' });
  const worker = addAgent('sabine', 'meridian', 'claude:sonnet');
  addAgent('cal', 'calder', 'claude:opus');
  addAgent('anselm', 'sparrow', 'claude:sonnet');
  const job = postJob(['src/**']);
  const { run, diff } = await makeRun(repo, job, worker, (dir) => write(dir, 'src/a.ts', 'export const a = 2;\n'));
  answers['claude:opus'] = { approve: false, notes: 'I could not see the test output.', concerns: ['I could not see the test output, so the count is unverified.'] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(reviewed.length, 2);
    assert.notEqual(reviewed[0].agent.id, reviewed[1].agent.id, 'never the same reviewer twice');
    assert.equal(insp.passed, true);
    assert.equal(reviewOf(insp.checks).secondOpinion?.first.unseen, true);
  } finally {
    lease.release();
  }
});

test('when the Claude reviewers are busy for now, the run parks for the second opinion, and taking it up asks only Claude', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: WREN_SMADP, concerns: ['missing tests for list filters'] };
  const lease = await workLease('ollama:coder:7b');
  const free = await fillClaude(); // every Claude slot taken: Claude is turned away for now, not for good
  let parked;
  try {
    parked = await inspect(run, job, repo, diff, lease);
  } finally {
    free();
    lease.release();
  }
  assert.ok(parked.awaitingReviewer, 'the change waits for the second opinion');
  assert.equal(parked.awaitingReviewer!.secondOpinion?.agentId, 'wren');
  assert.equal(entries().filter((e) => e.kind === 'inspection.done').length, 0, 'no verdict yet');
  assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren']);

  // Only a Claude reviewer other than the refusal's author is waited for.
  const order = reviewOrder(run, parked.awaitingReviewer!.reviewChars, false, parked.awaitingReviewer!.secondOpinion as ReviewVerdict);
  assert.deepEqual(order.map((a) => a.id), ['anselm']);

  const again = await workLease();
  let insp;
  try {
    insp = await inspect(run, job, repo, diff, again, { resume: { checks: parked.checks, secondOpinion: parked.awaitingReviewer!.secondOpinion } });
  } finally {
    again.release();
  }
  assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren', 'anselm'], 'the local reviewer is not asked again');
  assert.equal(insp.passed, true);
  assert.equal(reviewOf(insp.checks).secondOpinion?.first.agentId, 'wren');
});

test('a local refusal parked for a second opinion that may no longer wait stands as the verdict', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: 'Wrong.', concerns: ['src/a.ts: a must stay 1'] };
  const lease = await workLease('ollama:coder:7b');
  const free = await fillClaude();
  try {
    const insp = await inspect(run, job, repo, diff, lease, { mayWait: false });
    assert.equal(insp.awaitingReviewer ?? null, null);
    assert.equal(insp.passed, false);
    assert.equal(insp.inconclusive, null);
    assert.equal(reviewOf(insp.checks).secondOpinion?.claude, null);
  } finally {
    free();
    lease.release();
  }
});

test('the second opinion is charged as a review under the run, like any review', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: WREN_AUSPEX, concerns: ['x'] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    const rows = openDb().prepare("SELECT json, amount FROM credits WHERE kind = 'review' AND run_id = ?").all(run.id) as Array<{ json: string; amount: number }>;
    const models = rows.map((r) => (JSON.parse(r.json) as { model: string }).model);
    assert.deepEqual(models, ['ollama:coder:7b', 'claude:sonnet'], 'each call is a review row under the run, the city spend');
    const claude = rows.find((r) => r.json.includes('claude:sonnet'))!;
    assert.ok(claude.amount > 0);
    assert.ok(insp.cost >= claude.amount, 'the inspection counts both');
  } finally {
    lease.release();
  }
});

test('a local refusal with a concrete concern beside an unseen-output note stands when no Claude reviewer can be had', { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green({ claudeReviewer: false });
  answers['ollama:coder:7b'] = { approve: false, notes: WREN_F1, concerns: ['src/a.ts: a must stay 1'] };
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.equal(insp.inconclusive, null, 'a real refusal, not a free retry');
    assert.equal(reviewOf(insp.checks).status, 'fail');
    assert.equal(reviewOf(insp.checks).secondOpinion?.first.unseen, undefined);
  } finally {
    lease.release();
  }
});

test("a Claude second opinion whose call fails is no verdict: inconclusive, never a fail on the local reviewer's word", { timeout: 60_000 }, async () => {
  const { repo, job, run, diff } = await green();
  answers['ollama:coder:7b'] = { approve: false, notes: 'Wrong.', concerns: ['src/a.ts: a must stay 1'] };
  const p = fakeProvider({
    review: (i) => {
      reviewed.push(i);
      if (i.agent.model.startsWith('claude:')) throw new Error('claude timed out');
      const a = answers[i.agent.model]!;
      return { ...a, usage: { weightedTokens: 400, seconds: 1, usd: 0, credits: 1 } };
    },
  });
  setProvider('claude', p);
  setProvider('ollama', p);
  const lease = await workLease();
  try {
    const insp = await inspect(run, job, repo, diff, lease);
    assert.deepEqual(reviewed.map((r) => r.agent.id), ['wren', 'anselm']);
    assert.equal(insp.passed, false);
    assert.match(insp.inconclusive ?? '', /second opinion/);
    assert.equal(getRepo(FULL)!.strikes, 0);
    assert.equal(reviewOf(insp.checks).secondOpinion?.claude, null);
  } finally {
    lease.release();
  }
});
