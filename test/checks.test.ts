/**
 * Check detection and test count parsing (Task 14). Every fixture is a temp
 * directory with a manifest or a lockfile; nothing is installed or run.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { realRunner, setRunner } from '../engine/exec.js';
import { CHECK_CAP_FACTOR, CHECK_MAX_MS, CHECK_MS, checkCapMs, detectChecks, detectChecksInMirror, parseFailedCount, parseFailingTests, parsePassingTests, unansweredWhy, parseSandboxRefused, parseSandboxSkips, parseTestSkips, parseTestsRun, sandboxSkipNote } from '../engine/guild/checks.js';
import { sampleGh } from '../engine/sample.js';
import type { CheckResult } from '../shared/types.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'palimpsest-checks-test-'));
});

afterEach(() => {
  setRunner(realRunner);
  rmSync(tempDir, { recursive: true, force: true });
});

function fixture(name: string, files: Record<string, string>): string {
  const dir = join(tempDir, name);
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  return dir;
}

test('detects npm, cargo, pytest and go checks from fixtures', () => {
  const npm = detectChecks(fixture('npm', {
    'package.json': JSON.stringify({
      scripts: { test: 'node --test', lint: 'eslint .', build: 'vite build', 'palimpsest:screenshot': 'node shot.mjs' },
      devDependencies: { typescript: '^5.0.0' },
    }),
    'tsconfig.json': '{}',
    'package-lock.json': '{}',
  }));
  assert.equal(npm.test, 'npm test');
  assert.equal(npm.typecheck, './node_modules/.bin/tsc --noEmit');
  assert.equal(npm.lint, 'npm run lint');
  assert.equal(npm.build, 'npm run build');
  assert.equal(npm.screenshot, 'npm run palimpsest:screenshot');
  assert.equal(npm.install, 'npm ci');
  assert.deepEqual(npm.ecosystems, ['npm']);
  assert.equal(npm.detected, true);

  const typed = detectChecks(fixture('typed', { 'package.json': JSON.stringify({ scripts: { typecheck: 'tsc -p .' } }) }));
  assert.equal(typed.typecheck, 'npm run typecheck');
  // npm's placeholder test script is no test at all.
  const placeholder = detectChecks(fixture('placeholder', { 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }));
  assert.equal(placeholder.test, null);

  const cargo = detectChecks(fixture('cargo', { 'Cargo.toml': '[package]\nname = "q"\n', 'Cargo.lock': '' }));
  assert.equal(cargo.test, 'cargo test');
  assert.equal(cargo.build, 'cargo build');
  assert.equal(cargo.install, 'cargo fetch');
  assert.deepEqual(cargo.ecosystems, ['rust']);

  const pytest = detectChecks(fixture('pytest', { 'pytest.ini': '[pytest]\n' }));
  assert.equal(pytest.test, 'pytest');
  assert.equal(pytest.build, null);
  assert.equal(pytest.install, null);

  const go = detectChecks(fixture('go', { 'go.mod': 'module x\n', 'go.sum': '' }));
  assert.equal(go.test, 'go test ./...');
  assert.equal(go.build, 'go build ./...');
  assert.equal(go.install, 'go mod download');
  assert.deepEqual(go.ecosystems, ['go']);

  const make = detectChecks(fixture('make', { Makefile: 'all: build\n\ntest:\n\t./run-tests\n\nbuild:\n\tcc -o x x.c\n' }));
  assert.equal(make.test, 'make test');
  assert.equal(make.build, 'make build');
});

test('detects a vite preview and a static index', () => {
  const vite = detectChecks(fixture('vite', {
    'package.json': JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '^8.0.0' } }),
    'index.html': '<!doctype html>',
  }));
  assert.deepEqual(vite.preview, { kind: 'vite', outDir: 'dist' });
  assert.deepEqual(vite.shots, ['/']);

  const nextExport = detectChecks(fixture('next', {
    'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
    'next.config.mjs': "export default { output: 'export' };\n",
  }));
  assert.deepEqual(nextExport.preview, { kind: 'next', outDir: 'out' });
  const nextServer = detectChecks(fixture('next-server', {
    'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
    'next.config.js': 'module.exports = {};\n',
  }));
  assert.equal(nextServer.preview, null);

  const astro = detectChecks(fixture('astro', { 'package.json': JSON.stringify({ dependencies: { astro: '5.0.0' } }) }));
  assert.deepEqual(astro.preview, { kind: 'astro', outDir: 'dist' });

  const plain = detectChecks(fixture('static', { 'index.html': '<!doctype html><title>x</title>' }));
  assert.deepEqual(plain.preview, { kind: 'static', outDir: '.' });
});

test('no manifest gives null checks and detected true', () => {
  const c = detectChecks(fixture('empty', { 'README.md': '# nothing\n' }));
  assert.deepEqual(c, {
    test: null,
    typecheck: null,
    lint: null,
    build: null,
    screenshot: null,
    preview: null,
    shots: ['/'],
    install: null,
    ecosystems: [],
    detected: true,
  });
});

test('install commands follow the lockfile', () => {
  const pkg = JSON.stringify({ scripts: { test: 'vitest run', build: 'tsc' } });
  const npm = detectChecks(fixture('l-npm', { 'package.json': pkg, 'package-lock.json': '{}' }));
  assert.equal(npm.install, 'npm ci');
  const pnpm = detectChecks(fixture('l-pnpm', { 'package.json': pkg, 'pnpm-lock.yaml': '' }));
  assert.equal(pnpm.install, 'pnpm install --frozen-lockfile');
  assert.equal(pnpm.test, 'pnpm test');
  assert.equal(pnpm.build, 'pnpm run build');
  const yarn = detectChecks(fixture('l-yarn', { 'package.json': pkg, 'yarn.lock': '' }));
  assert.equal(yarn.install, 'yarn install --immutable');
  assert.equal(yarn.test, 'yarn test');
  assert.deepEqual(yarn.ecosystems, ['npm']);

  const req = detectChecks(fixture('l-req', { 'requirements.txt': 'pytest\n', 'pytest.ini': '' }));
  assert.equal(req.install, 'python3 -m venv .venv && .venv/bin/pip install -r requirements.txt');
  assert.deepEqual(req.ecosystems, ['python']);
  const pyproject = detectChecks(fixture('l-pyproject', { 'pyproject.toml': '[project]\nname = "a"\n' }));
  assert.equal(pyproject.install, 'python3 -m venv .venv && .venv/bin/pip install -e .');
  assert.equal(pyproject.test, '.venv/bin/python -m pytest');
  // pytest kept in an extra is installed with it: SMADP's and ONEXUS's test check read "No module named pytest" (Dec 1).
  const dev = detectChecks(fixture('l-pyproject-dev', { 'pyproject.toml': '[project]\nname = "a"\n\n[project.optional-dependencies]\ndev = [\n  "pytest>=8",\n  "mypy",\n]\ndocs = ["mkdocs"]\n' }));
  assert.equal(dev.install, "python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'");
  const tests = detectChecks(fixture('l-pyproject-test', { 'pyproject.toml': '[project]\nname = "a"\n[project.optional-dependencies]\ntest = ["pytest", "hypothesis"]\nlint = ["ruff"]\n' }));
  assert.equal(tests.install, "python3 -m venv .venv && .venv/bin/pip install -e '.[test]'");
  const twoExtras = detectChecks(fixture('l-pyproject-both', { 'pyproject.toml': '[project.optional-dependencies]\ntest = ["pytest"]\ndev = ["pytest", "black"]\n' }));
  assert.equal(twoExtras.install, "python3 -m venv .venv && .venv/bin/pip install -e '.[test]'", 'the extra named test first');
  const noPytest = detectChecks(fixture('l-pyproject-docs', { 'pyproject.toml': '[project.optional-dependencies]\ndocs = ["mkdocs"]\n[tool.pytest.ini_options]\naddopts = "-q"\n' }));
  assert.equal(noPytest.install, 'python3 -m venv .venv && .venv/bin/pip install -e .', 'no extra holds pytest');

  const cargo = detectChecks(fixture('l-cargo', { 'Cargo.toml': '', 'Cargo.lock': '' }));
  assert.equal(cargo.install, 'cargo fetch');
  const go = detectChecks(fixture('l-go', { 'go.mod': '', 'go.sum': '' }));
  assert.equal(go.install, 'go mod download');

  // Two ecosystems install one after the other.
  const both = detectChecks(fixture('l-both', { 'package.json': pkg, 'package-lock.json': '{}', 'go.mod': '', 'go.sum': '' }));
  assert.equal(both.install, 'npm ci && go mod download');
  assert.deepEqual(both.ecosystems, ['npm', 'go']);

  // A manifest without a lockfile installs nothing.
  const bare = detectChecks(fixture('l-bare', { 'package.json': pkg }));
  assert.equal(bare.install, null);
  assert.deepEqual(bare.ecosystems, []);
});

test('an npm repo without a lockfile installs its declared dependencies, writing no lockfile, so its checks are not preexisting for want of them', () => {
  const pkg = JSON.stringify({ scripts: { test: 'vitest run', build: 'tsc' }, devDependencies: { vitest: '^2.0.0', typescript: '^5.0.0' } });
  const c = detectChecks(fixture('l-nolock', { 'package.json': pkg }));
  assert.equal(c.install, 'npm install --no-package-lock --no-audit --no-fund');
  assert.deepEqual(c.ecosystems, ['npm']);
  assert.equal(c.test, 'npm test');
  // With a lockfile it is the lockfile's install, as before.
  assert.equal(detectChecks(fixture('l-lock', { 'package.json': pkg, 'package-lock.json': '{}' })).install, 'npm ci');
});

test("a one-line summary of the node runner's TAP totals is read: F1PixelCup's `npm test` prints only it (Dec 2)", () => {
  const out = ['$ npm test', '', '> test', '> node -e "..."', '', 'PASS: 568 tests, 566 pass, 0 fail, 2 skipped', ''].join('\n');
  assert.equal(parseTestsRun(out), 568);
  assert.equal(parseFailedCount(out), 0);
  assert.deepEqual(parseTestSkips(out), { total: 2, inRun: true, reasons: [] });
  const failing = 'not ok 3 - the badge\nFAIL: 12 tests, 11 pass, 1 fail, 0 skipped\n';
  assert.equal(parseTestsRun(failing), 12);
  assert.equal(parseFailedCount(failing), 1);
  // A wrapper whose TAP had no total prints '?': no count is made up.
  assert.equal(parseTestsRun('PASS: ? tests, ? pass, ? fail, ? skipped\n'), null);
});

test('test counts parse from node --test output', () => {
  const tap = ['TAP version 13', '# Subtest: a', 'ok 1 - a', '1..3', '# tests 3', '# suites 0', '# pass 2', '# fail 1'].join('\n');
  assert.equal(parseTestsRun(tap), 3);
  const spec = ['✔ a (1.2ms)', '✔ b (0.4ms)', 'ℹ tests 2', 'ℹ suites 0', 'ℹ pass 2', 'ℹ fail 0'].join('\n');
  assert.equal(parseTestsRun(spec), 2);

  assert.equal(parseTestsRun(' Test Files  2 passed (2)\n      Tests  1 failed | 11 passed (12)\n'), 12);
  assert.equal(parseTestsRun('Tests:       1 failed, 11 passed, 12 total\nSnapshots:   0 total\n'), 12);
  assert.equal(parseTestsRun('=================== 5 passed, 2 failed, 1 skipped in 0.31s ===================\n'), 7);
  assert.equal(
    parseTestsRun('test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured\n\ntest result: ok. 2 passed; 1 failed; 0 ignored\n'),
    7,
  );
  assert.equal(parseTestsRun('=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n--- FAIL: TestB (0.00s)\n    --- PASS: TestB/sub (0.00s)\nFAIL\n'), 2);
  assert.equal(parseTestsRun('ok  \texample.com/x\t0.01s\n'), null);
  assert.equal(parseTestsRun('\x1b[32m# tests 4\x1b[39m\n'), 4);
});

test('the sample stand-in answers detection for the sample repos', async () => {
  setRunner(sampleGh());
  const mirror = (full: string) => join(tempDir, 'mirrors', `${full.replace('/', '__')}.git`);
  const harbor = await detectChecksInMirror(mirror('tidewater/harbor-ledger'), 'main');
  assert.equal(harbor.test, 'npm test');
  assert.equal(harbor.typecheck, 'npm run typecheck');
  assert.equal(harbor.build, 'npm run build');
  assert.deepEqual(harbor.preview, { kind: 'vite', outDir: 'dist' });
  const swift = await detectChecksInMirror(mirror('kestrel/fieldnotes'), 'main');
  assert.equal(swift.test, null);
  assert.equal(swift.build, null);
  const python = await detectChecksInMirror(mirror('lantern/assay-kit'), 'main');
  assert.equal(python.test, '.venv/bin/python -m pytest');
  assert.equal(python.build, null);
  assert.deepEqual((await detectChecksInMirror(mirror('ferro/quarry'), 'main')).ecosystems, ['rust']);
  assert.equal((await detectChecksInMirror(mirror('hoshi/kumo'), 'main')).build, 'go build ./...');
  assert.equal((await detectChecksInMirror(mirror('alder/blank-slate'), 'main')).detected, true);
});

test('the tests a suite did not run in the tool sandbox parse from node --test output, TAP and spec', () => {
  const tap = [
    'ok 1 - needs a nested sandbox # SKIP not run in the tool sandbox: needs sandbox-exec',
    '    ok 1 - inner one # SKIP not run in the tool sandbox: needs a loopback server',
    'ok 2 - skipped for its own reason # SKIP flaky on CI',
    'ok 3 - plain',
  ].join('\n');
  const want = [
    { name: 'needs a nested sandbox', why: 'needs sandbox-exec' },
    { name: 'inner one', why: 'needs a loopback server' },
  ];
  assert.deepEqual(parseSandboxSkips(tap), want);
  const spec = ['\u2063 nothing', '\uFE63 needs a nested sandbox (0.339375ms) # not run in the tool sandbox: needs sandbox-exec', '  \uFE63 inner one (0.04ms) # not run in the tool sandbox: needs a loopback server', '\u2714 plain (0.04ms)'].join('\n');
  assert.deepEqual(parseSandboxSkips(spec), want);
  assert.deepEqual(parseSandboxSkips('ok 1 - a\n'), []);
});

test("the test check's note names every sandbox skip under its reason, and stays bounded", () => {
  const note = sandboxSkipNote([
    { name: 'a', why: 'needs sandbox-exec' },
    { name: 'b', why: 'needs /bin/ps' },
    { name: 'c', why: 'needs sandbox-exec' },
  ]);
  assert.equal(note, '\nNot run in the tool sandbox (3):\n- needs sandbox-exec: a; c.\n- needs /bin/ps: b.');
  assert.equal(sandboxSkipNote([]), '');
  const many = sandboxSkipNote(Array.from({ length: 200 }, (_, i) => ({ name: `test number ${i}`, why: 'needs sandbox-exec' })));
  assert.ok(many.length <= 1500, String(many.length));
  assert.match(many, /And \d+ more, named in the test log\.$/);
});

test("the failing tests are named from the node test runner's TAP output, suites left out", () => {
  const tap = [
    'TAP version 13',
    '# Subtest: suite a',
    '    # Subtest: inner bad',
    '    not ok 1 - inner bad',
    '      ---',
    "      type: 'test'",
    '      ...',
    '    # Subtest: inner ok',
    '    ok 2 - inner ok',
    'not ok 1 - suite a',
    '  ---',
    "  type: 'suite'",
    '  ...',
    'not ok 2 - top bad',
    '  ---',
    '  ...',
    'ok 3 - skipped one # SKIP not run in the tool sandbox: no ps',
    '# tests 4',
    '# fail 2',
  ].join('\n');
  assert.deepEqual(parseFailingTests(tap), ['inner bad', 'top bad']);
});

test('the failing tests are named from the spec summary, once each', () => {
  const spec = [
    '\u25b6 suite a',
    '  \u2716 inner bad (0.18ms)',
    '  \u2714 inner ok (0.03ms)',
    '\u2716 suite a (0.5ms)',
    '\u2716 top bad (0.05ms)',
    '\u2139 tests 3',
    '\u2139 fail 2',
    '',
    '\u2716 failing tests:',
    '',
    'test at s.test.mjs:2:29',
    '\u2716 inner bad (0.18ms)',
    '  Error: x',
    '',
    'test at s.test.mjs:3:1',
    '\u2716 top bad (0.05ms)',
    '  Error: y',
  ].join('\n');
  assert.deepEqual(parseFailingTests(spec), ['inner bad', 'top bad']);
  assert.deepEqual(parseFailingTests('all green\n# tests 3\n# pass 3\n'), []);
});

// run-158eaf96efe5: the job's own tests call sandbox-exec, which macOS refuses inside the inspection's sandbox.
test('the failing tests the tool sandbox refused are named from TAP, and no other failure is', () => {
  const tap = [
    '# Subtest: a planted bug fails exactly the tests it should',
    'not ok 19 - a planted bug fails exactly the tests it should',
    '  ---',
    '  error: |-',
    '    Expected values to be strictly deep-equal:',
    '  ...',
    '# Subtest: suite a',
    '    # Subtest: inner refused',
    '    not ok 1 - inner refused',
    '      ---',
    "      error: 'sandbox-exec: sandbox_apply: Operation not permitted'",
    '      ...',
    'not ok 20 - suite a',
    '  ---',
    "  type: 'suite'",
    '  ...',
    '# Subtest: review: graded code cannot open a socket or fetch localhost',
    'not ok 27 - review: graded code cannot open a socket or fetch localhost',
    '  ---',
    '  error: |-',
    '    the probe ran inside the fence: sandbox-exec: sandbox_apply: Operation not permitted',
    '    ',
    '  ...',
    'not ok 28 - reads a process',
    '  ---',
    "  error: 'spawn /bin/ps EPERM'",
    '  ...',
    'ok 29 - plain',
    '  ---',
    '  note: sandbox_apply: Operation not permitted, but it passed',
    '  ...',
    '1..29',
  ].join('\n');
  assert.deepEqual(parseSandboxRefused(tap), ['inner refused', 'review: graded code cannot open a socket or fetch localhost', 'reads a process']);
  assert.deepEqual(parseSandboxRefused('not ok 1 - a\n  ---\n  error: boom\n  ...\n'), []);
});

test('the failing tests the tool sandbox refused are named from the spec summary', () => {
  const spec = [
    '✖ probe one (9ms)',
    '✖ failing tests:',
    '',
    'test at s.test.mjs:2:29',
    '✖ probe one (1.2ms)',
    '  AssertionError: sandbox-exec: sandbox_apply: Operation not permitted',
    '',
    'test at s.test.mjs:9:1',
    '✖ real bug (0.4ms)',
    '  AssertionError: 1 !== 2',
  ].join('\n');
  assert.deepEqual(parseSandboxRefused(spec), ['probe one']);
});

// ---------------------------------------------------------------- the time cap, sized from the repo's own baseline

const ran = (name: CheckResult['name'], durationMs: number, over: Partial<CheckResult> = {}): CheckResult => ({ name, status: 'pass', detail: '', durationMs, logPath: null, testsRun: null, ...over });

test('a check with no baseline gets the 15 minute cap', () => {
  assert.equal(CHECK_MS, 15 * 60_000);
  assert.equal(checkCapMs('test', null), CHECK_MS);
  assert.equal(checkCapMs('test', []), CHECK_MS);
  assert.equal(checkCapMs('test', [ran('build', 30 * 60_000)]), CHECK_MS, 'only the same check speaks for it');
});

test("a check's cap is 2.5 times its baseline run, at least 15 and at most 40 minutes", () => {
  assert.equal(CHECK_CAP_FACTOR, 2.5);
  assert.equal(CHECK_MAX_MS, 40 * 60_000);
  // A quick suite keeps the floor.
  assert.equal(checkCapMs('test', [ran('test', 60_000)]), CHECK_MS);
  // Palimpsest's own suite: about 10.4 minutes at its last baseline, so 26 minutes.
  assert.equal(checkCapMs('test', [ran('test', 623_250)]), Math.round(623_250 * 2.5));
  // Never past the ceiling.
  assert.equal(checkCapMs('test', [ran('test', 30 * 60_000)]), CHECK_MAX_MS);
});

test('a baseline check that failed still sizes the cap, one that never answered does not', () => {
  assert.equal(checkCapMs('test', [ran('test', 10 * 60_000, { status: 'fail' })]), 25 * 60_000);
  assert.equal(checkCapMs('test', [ran('test', 15 * 60_000, { status: 'fail', inconclusive: 'timed out' })]), CHECK_MS);
  assert.equal(checkCapMs('test', [ran('test', Number.NaN)]), CHECK_MS);
});

test('a check out of time names the cap it ran out of, in minutes', () => {
  const late: CheckResult = { ...ran('test', 26 * 60_000, { status: 'fail', inconclusive: 'timed out' }), limitMs: 26 * 60_000 };
  assert.equal(unansweredWhy(late), 'The test check ran out of its 26 minute limit');
  const old: CheckResult = ran('test', 15 * 60_000, { status: 'fail', inconclusive: 'timed out' });
  assert.equal(unansweredWhy(old), 'The test check ran out of its 15 minute limit');
});

test("the passing tests are named from the node test runner's TAP and spec output, skips and suites left out", () => {
  const tap = [
    '# Subtest: suite a',
    '    ok 1 - inner one (x)',
    '      ---',
    "      type: 'test'",
    '      ...',
    '    not ok 2 - inner bad',
    'ok 1 - suite a',
    '  ---',
    "  type: 'suite'",
    '  ...',
    'ok 2 - top',
    'ok 3 - skipped one # SKIP not run in the tool sandbox: no ps',
    'ok 4 - later # TODO',
  ].join('\n');
  assert.deepEqual(parsePassingTests(tap), ['inner one (x)', 'top']);
  const spec = ['▶ suite a', '  ✔ inner one (x) (0.18ms)', '  ✖ inner bad (0.1ms)', '✔ top (1.2ms)', '﹣ skipped (0.01ms) # no ps'].join('\n');
  assert.deepEqual(parsePassingTests(spec), ['inner one (x)', 'top']);
});

// crucible issue #2 (Dec 1): the smadp and launchctl tests skip with a reason under pytest -rs.
const CRUCIBLE_HEAD = [
  'tests/test_dependency.py ss                                              [ 14%]',
  'tests/test_schedule.py sss                                               [ 91%]',
  '=========================== short test summary info ============================',
  "SKIPPED [2] tests/test_dependency.py:7: could not import 'smadp': No module named 'smadp'",
  'SKIPPED [3] tests/test_schedule.py:21: launchctl is refused here',
  '======================== 194 passed, 5 skipped in 3.27s ========================',
].join('\n');

test("pytest's skips are counted from its summary and named from its -rs lines, with where they are", () => {
  const s = parseTestSkips(CRUCIBLE_HEAD);
  assert.equal(s.total, 5);
  assert.equal(s.inRun, false);
  assert.deepEqual(s.reasons, [
    { why: "could not import 'smadp': No module named 'smadp'", count: 2, where: ['tests/test_dependency.py:7'] },
    { why: 'launchctl is refused here', count: 3, where: ['tests/test_schedule.py:21'] },
  ]);
  // The same reason at two places is one reason.
  const two = parseTestSkips(['SKIPPED [1] a.py:3: no gpu', 'SKIPPED [2] b.py:9: no gpu', '=== 3 skipped in 0.1s ==='].join('\n'));
  assert.deepEqual(two.reasons, [{ why: 'no gpu', count: 3, where: ['a.py:3', 'b.py:9'] }]);
});

test('a pytest skip with no reason of its own names none', () => {
  const s = parseTestSkips(['SKIPPED [1] t.py:5: unconditional skip', 'SKIPPED [1] t.py:7: Skipped', 'SKIPPED [1] t.py:9: ', '==== 1 passed, 3 skipped in 0.03s ===='].join('\n'));
  assert.equal(s.total, 3);
  assert.deepEqual(s.reasons, []);
  // Without -rs the summary still counts them.
  const bare = parseTestSkips('=================== 3 failed, 194 passed, 3 skipped in 3.02s ===================');
  assert.equal(bare.total, 3);
  assert.deepEqual(bare.reasons, []);
  assert.equal(parseTestSkips('======================== 5 failed, 194 passed in 3.43s =========================').total, 0);
  // No runner summary at all: nothing is known.
  assert.equal(parseTestSkips('make: *** [test] Error 1').total, null);
});

test("the node test runner's skips are named from TAP and spec, and counted inside its tests", () => {
  const tap = ['ok 1 - a', 'ok 2 - needs launchctl # SKIP launchctl is refused here', 'ok 3 - bare # SKIP', '# tests 3', '# skipped 2'].join('\n');
  const t = parseTestSkips(tap);
  assert.equal(t.total, 2);
  assert.equal(t.inRun, true);
  assert.deepEqual(t.reasons, [{ why: 'launchctl is refused here', count: 1, where: ['needs launchctl'] }]);
  const spec = ['✔ a (1ms)', '﹣ needs launchctl (0.1ms) # launchctl is refused here', '﹣ bare (0.1ms) # SKIP', 'ℹ tests 3', 'ℹ skipped 2'].join('\n');
  const s = parseTestSkips(spec);
  assert.equal(s.total, 2);
  assert.deepEqual(s.reasons, [{ why: 'launchctl is refused here', count: 1, where: ['needs launchctl'] }]);
});

test("pytest's xfails are counted and named like skips, and its failures are kept by where they are", () => {
  const out = [
    'SKIPPED [1] tests/a.py:3: no gpu',
    'XFAIL tests/b.py::test_x - launchctl refused',
    'XFAIL tests/b.py::test_y',
    'XFAIL tests/b.py::test_z - reason: broken upstream',
    'FAILED tests/c.py::test_q - assert 0',
    'ERROR tests/d.py - ImportError',
    '====== 1 failed, 2 passed, 1 skipped, 3 xfailed, 1 error in 0.07s ======',
  ].join('\n');
  const s = parseTestSkips(out);
  assert.equal(s.total, 1);
  assert.equal(s.xfailed, 3);
  assert.deepEqual(s.xfails, [
    { why: 'launchctl refused', count: 1, where: ['tests/b.py::test_x'] },
    { why: 'no reason given', count: 1, where: ['tests/b.py::test_y'] },
    { why: 'broken upstream', count: 1, where: ['tests/b.py::test_z'] },
  ]);
  assert.deepEqual(s.failedAt, ['tests/c.py::test_q', 'tests/d.py']);
  // A log from before -rs still names its failures, by pytest's default fE.
  const old = parseTestSkips(["FAILED tests/test_dependency.py::test_smadp - ModuleNotFoundError: No module named 'smadp'", '=== 5 failed, 194 passed in 3.43s ==='].join('\n'));
  assert.deepEqual(old.failedAt, ['tests/test_dependency.py::test_smadp']);
  assert.equal(old.xfailed, 0);
});

test('vitest and jest skips are counted inside their tests and name no reason', () => {
  assert.deepEqual(parseTestSkips('      Tests  1 failed | 2 skipped | 11 passed (14)\n'), { total: 2, inRun: true, reasons: [] });
  assert.deepEqual(parseTestSkips('Tests:       1 failed, 2 skipped, 11 passed, 14 total\n'), { total: 2, inRun: true, reasons: [] });
});

// crucible PR #3 (Dec 2): a tightened rule broke 25 pytest tests, and the 2 that already failed hid them.
test("the failing tests are named from pytest's FAILED and ERROR lines", () => {
  const out = [
    'tests/test_store.py F.F',
    '=========================== short test summary info ============================',
    'FAILED tests/test_store.py::test_pin_required - ValueError: input not pinned',
    'FAILED tests/test_store.py::test_roundtrip[a-b] - assert 1 == 2',
    'ERROR tests/test_cli.py - ImportError: no module',
    '=================== 2 failed, 40 passed, 1 error in 3.21s ===================',
  ].join('\n');
  assert.deepEqual(parseFailingTests(out), ['tests/test_store.py::test_pin_required', 'tests/test_store.py::test_roundtrip[a-b]', 'tests/test_cli.py']);
  assert.equal(parseFailedCount(out), 3);
  // A line that only looks like pytest's, in a run that is not pytest, is not a failure.
  assert.deepEqual(parseFailingTests('FAILED tests/x.py::y\nall done\n'), []);
});

test('the failing tests are named from vitest and jest output', () => {
  const vitest = [
    ' ❯ test/store.test.ts (3 tests | 2 failed) 5ms',
    '   × store > pins inputs 2ms',
    '',
    '⎯⎯⎯ Failed Tests 2 ⎯⎯⎯',
    '',
    ' FAIL  test/store.test.ts > store > pins inputs',
    'AssertionError: expected 1 to be 2',
    ' FAIL  test/store.test.ts > store > keeps order',
    '',
    ' Test Files  1 failed (1)',
    '      Tests  2 failed | 1 passed (3)',
  ].join('\n');
  assert.deepEqual(parseFailingTests(vitest), ['test/store.test.ts > store > pins inputs', 'test/store.test.ts > store > keeps order']);
  assert.equal(parseFailedCount(vitest), 2);
  const jest = [
    ' FAIL  src/store.test.js (5.2 s)',
    '  ● store › pins inputs',
    '',
    '    expect(received).toBe(expected)',
    '',
    '  ● store › keeps order',
    '',
    'Tests:       2 failed, 11 passed, 13 total',
  ].join('\n');
  assert.deepEqual(parseFailingTests(jest), ['src/store.test.js', 'store › pins inputs', 'store › keeps order']);
  assert.equal(parseFailedCount(jest), 2);
});

test('the failing tests are named from go test and cargo test output', () => {
  assert.deepEqual(parseFailingTests('=== RUN   TestPin\n--- FAIL: TestPin (0.00s)\nFAIL\nFAIL\texample.com/store\t0.01s\n'), ['TestPin', 'example.com/store']);
  assert.deepEqual(parseFailingTests('test store::pins ... FAILED\ntest store::order ... ok\ntest result: FAILED. 1 passed; 1 failed\n'), ['store::pins']);
});

test("the failed count is read from the node test runner's summary", () => {
  assert.equal(parseFailedCount('# tests 4\n# pass 2\n# fail 2\n'), 2);
  assert.equal(parseFailedCount('ℹ tests 4\nℹ fail 1\n'), 1);
  assert.equal(parseFailedCount('nothing here'), null);
});

// Review of Dec 2: `pytest -q` prints its summary with no `=` fences.
test("pytest's quiet summary is read when its FAILED lines are there, and ids with spaces stay whole", () => {
  const quiet = ['..F.F', 'FAILED tests/t.py::test_x[a b] - assert 0', 'FAILED tests/t.py::test_x[a c]', 'ERROR tests/u.py - ImportError', '2 failed, 1 passed, 1 error in 0.10s'].join('\n');
  assert.deepEqual(parseFailingTests(quiet), ['tests/t.py::test_x[a b]', 'tests/t.py::test_x[a c]', 'tests/u.py']);
  assert.equal(parseFailedCount(quiet), 3);
  assert.deepEqual(parseTestSkips(quiet).failedAt, ['tests/t.py::test_x[a b]', 'tests/t.py::test_x[a c]', 'tests/u.py']);
  // A bare "N failed ... in Ns" line with no FAILED line is not taken for pytest.
  assert.equal(parseFailedCount('3 failed in 1.0s'), null);
});
