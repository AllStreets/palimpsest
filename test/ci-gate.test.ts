/**
 * The merge gate (engine/market/ci-gate.ts) against a fake gh: a check that
 * fails on the PR head blocks a city merge only when the same check passes,
 * or does not exist, on the base branch's latest commit.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { realRunner, setRunner } from '../engine/exec.js';
import { ciGate } from '../engine/market/ci-gate.js';
import { setUp, tearDown } from './guild-fixtures.js';

const HEAD = 'a'.repeat(40);
const MAIN = 'c'.repeat(40);
let runs: Record<string, string> = {};
let mainRead = true;

beforeEach(() => {
  setUp('ci-gate');
  runs = {};
  mainRead = true;
  setRunner(async (cmd, args) => {
    if (cmd !== 'gh' || args[0] !== 'api') return { stdout: '', stderr: `unexpected ${cmd} ${args.join(' ')}`, code: 1 };
    const path = args[1] ?? '';
    if (path === 'repos/acme/smadp/commits/main') return mainRead ? { stdout: `${MAIN}\n`, stderr: '', code: 0 } : { stdout: '', stderr: 'HTTP 502', code: 1 };
    const m = /^repos\/acme\/smadp\/commits\/([0-9a-f]{40})\/(check-runs|status)/.exec(path);
    if (m) return { stdout: m[2] === 'check-runs' ? (runs[m[1]] ?? '') : '', stderr: '', code: 0 };
    return { stdout: '', stderr: `unexpected ${args.join(' ')}`, code: 1 };
  });
});
afterEach(async () => {
  setRunner(realRunner);
  await tearDown();
});

const gate = () => ciGate('acme/smadp', HEAD, { since: 0, now: 60 * 60_000, expects: true, branch: 'main' });

// SMADP PR #38 (Dec 2): a Makefile and README change, red only because main was already red.
test('a check that fails on main too does not block, and the merge says so', async () => {
  runs[HEAD] = 'lint (ruff)\tcompleted\tfailure\ne2e (playwright)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  runs[MAIN] = 'lint (ruff)\tcompleted\tfailure\ne2e (playwright)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  const g = await gate();
  assert.equal(g.verdict, 'merge');
  assert.match(g.note ?? '', /fails on main too: lint \(ruff\), e2e \(playwright\)/);
  assert.doesNotMatch(g.note ?? '', /—|--/);
});

test('a check that passes on main, or is not there, and fails on the PR head blocks', async () => {
  runs[HEAD] = 'lint (ruff)\tcompleted\tfailure\ntests\tcompleted\tfailure\n';
  runs[MAIN] = 'lint (ruff)\tcompleted\tfailure\ntests\tcompleted\tsuccess\n';
  let g = await gate();
  assert.equal(g.verdict, 'hold');
  assert.match(g.why ?? '', /CI failed on a{7} \(tests\)/);
  assert.doesNotMatch(g.why ?? '', /ruff/);
  runs[HEAD] = 'new job\tcompleted\tfailure\n';
  runs[MAIN] = 'tests\tcompleted\tsuccess\n';
  g = await gate();
  assert.equal(g.verdict, 'hold');
  assert.match(g.why ?? '', /new job/);
});

test("when main's checks cannot be read, a red head blocks as before", async () => {
  runs[HEAD] = 'lint (ruff)\tcompleted\tfailure\n';
  mainRead = false;
  const g = await gate();
  assert.equal(g.verdict, 'hold');
  assert.match(g.why ?? '', /lint \(ruff\)/);
});

test('a check still running on main is not taken as failing there', async () => {
  runs[HEAD] = 'lint (ruff)\tcompleted\tfailure\n';
  runs[MAIN] = 'lint (ruff)\tin_progress\t\n';
  assert.equal((await gate()).verdict, 'hold');
});

test('old failures on main beside a check still running on the head wait for it', async () => {
  runs[HEAD] = 'lint (ruff)\tcompleted\tfailure\ntests\tin_progress\t\n';
  runs[MAIN] = 'lint (ruff)\tcompleted\tfailure\n';
  const g = await ciGate('acme/smadp', HEAD, { since: 0, now: 60_000, expects: false, branch: 'main' });
  assert.equal(g.verdict, 'wait');
});
