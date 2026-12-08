/**
 * Arenas with power (the breeding spec's Stage 4, Dec 5): what a race task
 * asks and how its grade reads the runners his small, fast repos use.
 *
 * On Dec 5 the only arena (planted bugs in Palimpsest) scored the trained
 * adapter and the untrained base 0 of 12 each on its sealed split, so it
 * could not tell them apart. These are the harness parts of the fix: a task
 * says the tests are right (six of the base's twelve answers edited a test,
 * which the grade refuses), names the bug's file on half the tasks, and ends
 * as the training's user turns end; and a grade sees a target pass on
 * runners that name failures but no passing test (Vitest, pytest), from the
 * runner's own count, so a right fix there is not scored 0.
 *
 * Pure functions only: no repo, no suite, no data home.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { failingTests, layoutOf, namesFile, scoreOf, showTask, suiteCounts, TASK_ASK, type PlantedInput } from '../engine/school/arenas.js';
import { RACE_INSTRUCTIONS, TRAIN_ASK } from '../engine/school/lora.js';

/** Vitest 2 (GAM3's), as it prints with no terminal: the failing files, `×` lines without the file, then a FAIL line per failure. */
const VITEST_2_FAIL = [
  '$ vitest run',
  ' RUN  v2.1.9 /work/GAM3',
  '',
  ' ❯ src/state/contractStore.test.ts (43 tests | 1 failed) 39ms',
  '   × contractStore > accept respects the active cap 5ms',
  '     → expected true to be false // Object.is equality',
  ' ❯ src/lib/economy.test.ts (6 tests | 1 failed) 5ms',
  '   × economy > maxActiveContracts grows and caps at 5 3ms',
  '     → expected 2 to be 1 // Object.is equality',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  src/lib/economy.test.ts > economy > maxActiveContracts grows and caps at 5',
  'AssertionError: expected 2 to be 1 // Object.is equality',
  '',
  ' FAIL  src/state/contractStore.test.ts > contractStore > accept respects the active cap',
  'AssertionError: expected true to be false // Object.is equality',
  '',
  ' Test Files  2 failed | 35 passed (37)',
  '      Tests  2 failed | 514 passed (516)',
  '   Duration  1.09s',
  '',
].join('\n');

/** Vitest 4 (loom's): the `×` line leaves out the suite too, and no passing file is listed at all. */
const VITEST_4_FAIL = [
  ' RUN  v4.1.10 /work/loom',
  '',
  ' ❯ src/lib/errorText.test.ts (1 test | 1 failed) 3ms',
  '     × never says [object Object] 3ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  '\x1b[31m\x1b[1m\x1b[7m FAIL \x1b[27m\x1b[22m\x1b[39m src/lib/errorText.test.ts\x1b[2m > \x1b[22merrorText\x1b[2m > \x1b[22mnever says [object Object]',
  "AssertionError: expected 'plainx' to be 'plain' // Object.is equality",
  '',
  ' Test Files  1 failed | 71 passed (72)',
  '      Tests  1 failed | 1320 passed (1321)',
  '',
].join('\n');

const VITEST_4_PASS = [' RUN  v4.1.10 /work/loom', '', ' Test Files  72 passed (72)', '      Tests  1321 passed (1321)', '   Duration  6.35s', ''].join('\n');

const LOOM_TARGET = 'src/lib/errorText.test.ts > errorText > never says [object Object]';

const run = (raw: string, code: number) => ({ code, refused: null, timedOut: false, aborted: false, raw, tampered: [] as string[] });

test('failingTests names each Vitest failure in full, with its file, from the FAIL lines (Vitest 2 and 4)', () => {
  assert.deepEqual(failingTests(VITEST_2_FAIL), ['src/lib/economy.test.ts > economy > maxActiveContracts grows and caps at 5', 'src/state/contractStore.test.ts > contractStore > accept respects the active cap']);
  assert.deepEqual(failingTests(VITEST_4_FAIL), [LOOM_TARGET]);
  // a file that failed as a whole (it would not import) is named by its file
  assert.deepEqual(failingTests(' FAIL  src/x.test.ts [ src/x.test.ts ]\nError: Failed to load url ./y\n      Tests  no tests\n'), ['src/x.test.ts']);
});

test('suiteCounts reads node, Vitest, Jest and pytest summaries, and none from output without one', () => {
  assert.deepEqual(suiteCounts('ok 1 - a\n# tests 3\n# suites 0\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n'), { passed: 2, failed: 1 });
  assert.deepEqual(suiteCounts('✔ a (1ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0\n'), { passed: 2, failed: 0 });
  assert.deepEqual(suiteCounts(VITEST_2_FAIL), { passed: 514, failed: 2 });
  assert.deepEqual(suiteCounts(VITEST_4_PASS), { passed: 1321, failed: 0 });
  assert.deepEqual(suiteCounts('Tests:       2 failed, 1 passed, 3 total\n'), { passed: 1, failed: 2 });
  assert.deepEqual(suiteCounts('FAILED tests/test_a.py::test_b - x\n===== 1 failed, 9 passed, 1 error in 0.31s =====\n'), { passed: 9, failed: 2 });
  assert.deepEqual(suiteCounts('======== 10 passed in 0.12s ========\n'), { passed: 10, failed: 0 });
  assert.equal(suiteCounts('all green, nothing counted\n'), null);
});

test('a right fix on Vitest, which names no passing test, scores 1 when its count is as large as at the build', () => {
  // before Dec 5, and for a task with no count, the target is never seen passing: a passing suite with no names, at most 0.5
  assert.equal(scoreOf(run(VITEST_4_PASS, 0), [LOOM_TARGET]), 0.5);
  assert.equal(scoreOf(run(VITEST_4_PASS, 0), [LOOM_TARGET], 1321), 1);
  // fewer tests ran than with the bug planted (a test file did not load, the run stopped early): never 1
  assert.equal(scoreOf(run(VITEST_4_PASS.replace(/1321/g, '900'), 0), [LOOM_TARGET], 1321), 0.5);
  // a source file that exits 0 before any test runs prints no count: never 1
  assert.equal(scoreOf(run('', 0), [LOOM_TARGET], 1321), 0.5);
});

test('on Vitest, the target still failing scores 0, and the target passing while another test fails scores 0.5', () => {
  assert.equal(scoreOf(run(VITEST_4_FAIL, 1), [LOOM_TARGET], 1321), 0);
  const other = VITEST_4_FAIL.replace(/errorText\.test\.ts/g, 'other.test.ts').replace(/errorText/g, 'other');
  assert.equal(scoreOf(run(other, 1), [LOOM_TARGET], 1321), 0.5);
});

test('on pytest a right fix scores 1 by the count; a target in the FAILED lines scores 0', () => {
  const target = 'tests/test_sum.py::test_sub';
  assert.equal(scoreOf(run('tests/test_sum.py .....  [100%]\n======== 5 passed in 0.12s ========\n', 0), [target], 5), 1);
  assert.equal(scoreOf(run(`FAILED ${target} - assert 1 == 2\n===== 1 failed, 4 passed in 0.3s =====\n`, 1), [target], 5), 0);
});

test('node runs that name their passing tests score exactly as before, with or without a count', () => {
  const pass = 'ok 1 - max\nok 2 - isEven\n# tests 2\n# pass 2\n# fail 0\n';
  assert.equal(scoreOf(run(pass, 0), ['max']), 1);
  assert.equal(scoreOf(run(pass, 0), ['max'], 2), 1);
  assert.equal(scoreOf(run('not ok 1 - max\nok 2 - isEven\n# pass 1\n# fail 1\n', 1), ['max'], 2), 0);
});

test('a planted task says the tests are right, names the file only when it carries one, and ends as the training asks', () => {
  const base: PlantedInput = { kind: 'planted', repo: 'AllStreets/ember', test: 'npm test', failing: ['kb: lookup'], output: 'not ok 1 - kb: lookup' };
  const plain = showTask(base);
  assert.match(plain, /The tests are right; the broken line is in a source file, not in a test\./);
  assert.doesNotMatch(plain, /The broken line is in /);
  assert.ok(plain.endsWith(`\n\n${TASK_ASK}`));
  const named = showTask({ ...base, files: ['js/kb.js'] });
  assert.match(named, /The broken line is in js\/kb\.js\./);
  assert.ok(named.endsWith(TASK_ASK));
  const past = showTask({ kind: 'past', repo: 'AllStreets/ember', test: 'npm test', tests: '+test', failing: ['a'], output: 'x' });
  assert.ok(past.endsWith(TASK_ASK));
  assert.equal(TASK_ASK, TRAIN_ASK, "a task ends with the training's own last line");
});

test('a planted task that names no file shows the repository two levels deep, and one that names its file does not (Dec 8)', () => {
  // on Dec 8 the base guessed ./src in a repo whose code is under engine/ and app/src/, and gave up
  const base: PlantedInput = { kind: 'planted', repo: 'AllStreets/palimpsest', test: 'npm test', failing: ['a'], output: 'x' };
  const layout = layoutOf(['engine/school/lora.ts', 'engine/db.ts', 'app/src/city/campus/life.ts', 'package.json', 'README.md']);
  const plain = showTask(base, layout);
  assert.match(plain, /The task does not name the file\. The repository, two levels deep:\napp\/\n  src\/\nengine\/\n  school\/\n  db\.ts\nREADME\.md\npackage\.json\n/);
  assert.ok(plain.endsWith(`\n\n${TASK_ASK}`));
  assert.equal(showTask(base, layout), plain, 'the same every time');
  // a task that names its file is shown as before, whatever layout is at hand
  assert.equal(showTask({ ...base, files: ['engine/db.ts'] }, layout), showTask({ ...base, files: ['engine/db.ts'] }));
  assert.doesNotMatch(showTask({ ...base, files: ['engine/db.ts'] }, layout), /two levels deep/);
});

test('the layout leaves out installed and built folders and hidden entries, and is capped (Dec 8)', () => {
  const files = ['node_modules/x/index.js', '.git/HEAD', '.github/workflows/ci.yml', 'dist/app.js', 'build/out.js', 'src/a.ts', 'src/node_modules/y.js', 'src/dist/z.js', 'src/.hidden'];
  assert.equal(layoutOf(files), 'src/\n  a.ts');
  // order is by name, folders first in each level, whatever order git listed them in
  assert.equal(layoutOf(['b.txt', 'a/z.ts', 'a/b/c.ts', 'A.md']), layoutOf(['a/b/c.ts', 'A.md', 'b.txt', 'a/z.ts']));
  const many = Array.from({ length: 60 }, (_, i) => `lib/f${String(i).padStart(2, '0')}.ts`);
  const big = layoutOf([...many, ...Array.from({ length: 80 }, (_, i) => `top${String(i).padStart(2, '0')}.md`)]);
  assert.match(big, / {2}\(and 45 more\)/);
  assert.match(big, /\(and \d+ more\)$/);
  assert.ok(big.length <= 2000, `${big.length} characters`);
  assert.equal(layoutOf([]), '');
});

test('namesFile names the file on about half the tasks, the same way for the same id every time', () => {
  const ids = Array.from({ length: 400 }, (_, i) => `planted-x-${i}:${i.toString(16).padStart(12, '0')}`);
  const named = ids.filter(namesFile).length;
  assert.ok(named > 160 && named < 240, `${named} of 400 named`);
  for (const id of ids.slice(0, 20)) assert.equal(namesFile(id), namesFile(id));
});

test("a sealed race's genomes carry no instructions, so its system turn is the training's", () => {
  assert.equal(RACE_INSTRUCTIONS, '');
});
