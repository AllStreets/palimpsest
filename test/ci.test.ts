/**
 * CI parity (engine/guild/ci.ts): the lint, format and test steps of a
 * repo's workflows, read as data and run only from a fixed allowlist, and
 * each compared with the same step at the baseline. Pure functions here;
 * the baseline and the inspection running them are in inspect.test.ts.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { allowedCommand, ciCommand, ciStepsFrom, compareCiStep, compareLoggedCheck, diagnostics, parseWorkflow } from '../engine/guild/ci.js';
import type { CheckResult } from '../shared/types.js';

// SMADP (Dec 2): ruff check and ruff format --check went red on main after city merges.
const SMADP = `name: CI
on:
  pull_request:
    paths:
      - 'smadp/**'
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: pip install ruff mypy
      - name: Ruff
        run: |
          ruff check .
          ruff format --check .
      - name: Types
        run: python -m mypy smadp
  web:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: web
    steps:
      - run: npm ci
      - name: Lint
        run: npm run lint
        working-directory: web
      - name: Prettier
        run: npx prettier --check "src/**/*.ts"
      - name: Fix
        run: npx eslint --fix .
      - name: Publish
        env:
          NPM_TOKEN: \${{ secrets.NPM_TOKEN }}
        run: npm run lint
      - name: Matrix
        run: pytest -k \${{ matrix.k }}
      - name: Pipe
        run: ruff check . | tee out.txt
      - name: Deploy
        run: vercel deploy --prod
`;

test('the lint, format and type steps of a workflow are read, and nothing else', () => {
  const steps = parseWorkflow(SMADP, 'ci.yml');
  assert.deepEqual(
    steps.map((s) => [s.id, s.tool, s.cwd]),
    [
      ['ruff check .', 'ruff', ''],
      ['ruff format --check .', 'ruff-format', ''],
      ['mypy smadp', 'mypy', ''],
      ['web: npm run lint', 'npm-script', 'web'],
      ['web: prettier --check src/**/*.ts', 'prettier', 'web'],
    ],
  );
  for (const s of steps) assert.equal(s.workflow, 'ci.yml');
});

test('only read-only forms of known tools are allowed', () => {
  const ok = (cmd: string) => allowedCommand(cmd.split(' '))?.tool ?? null;
  assert.equal(ok('ruff check src tests'), 'ruff');
  assert.equal(ok('ruff format --check'), 'ruff-format');
  assert.equal(ok('ruff format .'), null, 'a format that writes');
  assert.equal(ok('ruff check --fix .'), null);
  assert.equal(ok('uv run ruff check .'), 'ruff');
  assert.equal(ok('poetry run pytest tests/unit'), 'pytest');
  assert.equal(ok('pnpm exec eslint .'), 'eslint');
  assert.equal(ok('prettier --write .'), null);
  assert.equal(ok('prettier .'), null, 'prettier without --check writes nothing but checks nothing');
  assert.equal(ok('biome check --write .'), null);
  assert.equal(ok('biome ci .'), 'biome');
  assert.equal(ok('npm run lint:fix'), null);
  assert.equal(ok('npm run format'), null, 'a bare format script may write');
  assert.equal(ok('npm run format:check'), 'npm-script');
  assert.equal(ok('pnpm lint'), 'npm-script');
  assert.equal(ok('npm run deploy'), null);
  assert.equal(ok('npm test'), null, 'the test check runs it already');
  assert.equal(ok('bash scripts/lint.sh'), null);
  assert.equal(ok('rm -rf /'), null);
});

test("a step the repo's own checks already run is not run twice, and the list is bounded", () => {
  const files = [{ name: 'ci.yml', text: SMADP }];
  const own = ciStepsFrom(files, { lint: 'npm run lint' }).map((s) => s.id);
  assert.ok(own.includes('web: npm run lint'), 'in another directory it is another step');
  const root = `jobs:\n  a:\n    steps:\n      - run: npm run lint\n      - run: pytest\n      - run: pytest tests/slow\n`;
  const ids = ciStepsFrom([{ name: 'a.yml', text: root }], { lint: 'npm run lint', test: '.venv/bin/python -m pytest' }).map((s) => s.id);
  assert.deepEqual(ids, ['pytest tests/slow']);
  const many = `jobs:\n  a:\n    steps:\n${Array.from({ length: 12 }, (_, i) => `      - run: ruff check pkg${i}\n`).join('')}`;
  assert.equal(ciStepsFrom([{ name: 'a.yml', text: many }]).length, 6);
});

test('the command the engine runs quotes every token and finds the repo tools first', () => {
  const [ruff, , , web] = parseWorkflow(SMADP, 'ci.yml');
  assert.equal(ciCommand(ruff), `PATH="$PWD/.venv/bin:$PWD/node_modules/.bin:$PATH" 'ruff' 'check' '.'`);
  assert.equal(ciCommand(web), `R="$PWD"; cd 'web' && PATH="$PWD/node_modules/.bin:$R/.venv/bin:$R/node_modules/.bin:$PATH" 'npm' 'run' 'lint'`);
  // A directory that leaves the repo, or names an expression, is never a step.
  assert.equal(parseWorkflow(`steps:\n  - run: ruff check .\n    working-directory: ../other\n`, 'a.yml').length, 0);
  assert.equal(parseWorkflow(`steps:\n  - run: ruff check .\n    working-directory: \${{ matrix.dir }}\n`, 'a.yml').length, 0);
});

test('diagnostics name the file and finding, without the run dir or line numbers', () => {
  const ruff = '/runs/r1/ship/smadp/a.py:12:5: F401 `os` imported but unused\nsmadp/b.py:3:1: E501 Line too long (120 > 88)\nFound 2 errors.\n';
  assert.deepEqual(diagnostics(ruff, '/runs/r1/ship'), ['smadp/a.py:#:#: F# `os` imported but unused', 'smadp/b.py:#:#: E# Line too long (# > #)']);
  assert.deepEqual(diagnostics('Would reformat: smadp/a.py\n1 file would be reformatted\n', '/x'), ['Would reformat: smadp/a.py']);
  const stylish = '/w/src/a.ts\n  3:7  error  x is never used  no-unused-vars\n  4:1  warning  console  no-console\n\n2 problems\n';
  assert.deepEqual(diagnostics(stylish, '/w'), ['src/a.ts #:# error x is never used no-unused-vars']);
  assert.deepEqual(diagnostics('[warn] src/a.ts\n[warn] Code style issues found in the above file.\n', '/w'), ['[warn] src/a.ts']);
});

const ci = (status: CheckResult['status'], over: Partial<CheckResult> = {}): CheckResult => ({
  name: 'ci',
  status,
  detail: `'ruff' 'check' '.' exited ${status === 'pass' ? 0 : 1}`,
  durationMs: 1,
  logPath: null,
  testsRun: null,
  ciStep: { id: 'ruff check .', tool: 'ruff', workflow: 'ci.yml' },
  ...over,
});

test('a CI step fails only on a new failure, and names it', () => {
  const old = ['smadp/a.py:#:#: F# `os` imported but unused'];
  assert.equal(compareCiStep(ci('pass'), ci('fail', { diagnostics: old })).status, 'pass');
  const broke = compareCiStep(ci('fail', { diagnostics: ['smadp/c.py:#:#: E# bad'] }), ci('pass'));
  assert.equal(broke.status, 'fail');
  assert.match(broke.detail, /passes before the change and fails after/);
  const added = compareCiStep(ci('fail', { diagnostics: [...old, 'smadp/c.py:#:#: E# bad'] }), ci('fail', { diagnostics: old }));
  assert.equal(added.status, 'fail');
  assert.match(added.detail, /1 new failure: smadp\/c\.py/);
  assert.doesNotMatch(added.detail, /imported but unused;/);
  // One more of the same finding in the same file is a new one too.
  assert.equal(compareCiStep(ci('fail', { diagnostics: [...old, ...old] }), ci('fail', { diagnostics: old })).status, 'fail');
  const same = compareCiStep(ci('fail', { diagnostics: old }), ci('fail', { diagnostics: [...old, 'smadp/z.py:#:#: E# gone'] }));
  assert.equal(same.status, 'preexisting');
  assert.match(same.detail, /no new failures/);
  for (const c of [broke, added, same]) assert.doesNotMatch(c.detail, /\u2014|--/);
});

test('a pytest CI step is compared by failing test id', () => {
  const step = { id: 'pytest tests/slow', tool: 'pytest', workflow: 'ci.yml' };
  const old = ['tests/slow/test_a.py::test_x', 'tests/slow/test_a.py::test_y'];
  const c = compareCiStep(ci('fail', { ciStep: step, failingTests: [...old, 'tests/slow/test_b.py::test_new'] }), ci('fail', { ciStep: step, failingTests: old }));
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /test_new/);
  assert.equal(compareCiStep(ci('fail', { ciStep: step, failingTests: [old[0]] }), ci('fail', { ciStep: step, failingTests: old })).status, 'preexisting');
});

// AUSPEX (Dec 2): Playwright refused chromium on ubuntu 26.04 at main and on every PR alike.
test('a step that fails the same way at the baseline for the environment is preexisting, read by its exit code', () => {
  const env = "Error: Playwright does not support chromium on ubuntu26.04";
  const c = compareCiStep(ci('fail', { detail: env }), ci('fail', { detail: env }));
  assert.equal(c.status, 'preexisting');
  assert.match(c.detail, /read by its exit code alone/);
  // But a head that names failures the baseline never named is not passed over.
  const d = compareCiStep(ci('fail', { diagnostics: ['smadp/c.py:#:#: E# bad'] }), ci('fail', { detail: env }));
  assert.equal(d.status, 'fail');
  // A step that never answered stays as it was, for the inspection to call inconclusive.
  assert.equal(compareCiStep(ci('fail', { inconclusive: 'timed out' }), ci('pass')).inconclusive, 'timed out');
});

test("the repo's own lint check failing at both is told apart by its findings", () => {
  const tmp = mkdtempSync(join(tmpdir(), 'palimpsest-ci-test-'));
  try {
    const baseRoot = join(tmp, 'runs', 'baseline-x');
    mkdirSync(join(baseRoot, 'inspection'), { recursive: true });
    const headDir = join(tmp, 'runs', 'run-1', 'ship');
    mkdirSync(join(tmp, 'runs', 'run-1', 'inspection'), { recursive: true });
    const baseLog = join(baseRoot, 'inspection', 'lint.log');
    const headLog = join(tmp, 'runs', 'run-1', 'inspection', 'lint.log');
    writeFileSync(baseLog, `$ npm run lint\n${join(baseRoot, 'repo')}/src/a.ts\n  3:7  error  x is never used  no-unused-vars\n`);
    writeFileSync(headLog, `$ npm run lint\n${headDir}/src/a.ts\n  4:7  error  x is never used  no-unused-vars\n${headDir}/src/b.ts\n  1:1  error  y is never used  no-unused-vars\n`);
    const lint = (logPath: string): CheckResult => ({ name: 'lint', status: 'fail', detail: 'npm run lint exited 1', durationMs: 1, logPath, testsRun: null });
    const c = compareLoggedCheck(lint(headLog), lint(baseLog), headDir);
    assert.equal(c.status, 'fail');
    assert.match(c.detail, /1 new finding: src\/b\.ts/);
    writeFileSync(headLog, `$ npm run lint\n${headDir}/src/a.ts\n  9:7  error  x is never used  no-unused-vars\n`);
    assert.equal(compareLoggedCheck(lint(headLog), lint(baseLog), headDir).status, 'preexisting');
    const blind = compareLoggedCheck(lint(join(tmp, 'gone.log')), lint(baseLog), headDir);
    assert.equal(blind.status, 'preexisting');
    assert.match(blind.detail, /read by its exit code alone/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// Review of Dec 2: write flags given with `=`, and fixing scripts by other names, are never run.
test('a write flag given with = and a script that fixes under another name are refused', () => {
  const ok = (cmd: string) => allowedCommand(cmd.split(' '))?.tool ?? null;
  assert.equal(ok('ruff check --unsafe-fixes=true .'), null);
  assert.equal(ok('ruff check . --output-file=x.txt'), null);
  assert.equal(ok('eslint --fix=true .'), null);
  for (const s of ['lint:apply', 'lint:autofix', 'lint:format', 'format:write', 'style:fix']) assert.equal(ok(`npm run ${s}`), null, s);
  assert.equal(ok('npm run format:check'), 'npm-script');
  assert.equal(ok('npm run lint:ci'), 'npm-script');
});

test('a command after a cd in the same run block is never run from the root', () => {
  const steps = parseWorkflow(`jobs:\n  a:\n    steps:\n      - run: |\n          ruff check pkg_a\n          cd sub && ruff check .\n          ruff format --check .\n      - run: cd web\n      - run: ruff check pkg_b\n`, 'a.yml');
  assert.deepEqual(steps.map((s) => s.id), ['ruff check pkg_a', 'ruff check pkg_b']);
});

test('stored diagnostics are bounded', () => {
  const many = Array.from({ length: 500 }, (_, i) => `src/f${i}.py:1:1: E1 bad`).join('\n');
  assert.equal(diagnostics(many, '/w').length, 200);
});
