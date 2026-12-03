/**
 * Each repo's own checks (Task 14): what to run for its tests, type check,
 * lint and build, how to install its dependencies, and whether it can be
 * rendered for the design check (ruling 24).
 *
 * Detection only reads manifest and lockfile text and turns it into one of
 * a fixed set of command strings; the engine never executes repo code
 * itself. Every check runs through execTool() under the tool profile with
 * the egress proxy in stage `checks`, which allows no host at all.
 */
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CHECK_CAP_FACTOR, CHECK_MAX_MS, CHECK_MS, unanswered } from '../../shared/market-rules.js';
import type { CheckName, CheckResult, RepoChecks, SkipReason, TestSkips } from '../../shared/types.js';
import { getRunner } from '../exec.js';
import { mirrorReadEnv } from '../mirror.js';
import { execTool } from '../market/broker.js';
import type { RunContext } from '../market/install.js';
import type { RunLogLine } from '../market/provider.js';

/** The caps live in shared/market-rules.ts, so the district page says the same figures the engine applies. */
export { CHECK_CAP_FACTOR, CHECK_MAX_MS, CHECK_MS };

/**
 * The time cap of check `name`, sized from the repo's own baseline: CHECK_CAP_FACTOR
 * times as long as the same check took there, at least CHECK_MS and at most
 * CHECK_MAX_MS. A suite that has grown slow (Palimpsest's own took 13.5 to 15
 * minutes in the tool sandbox on a loaded day) is given room in proportion, and
 * a quick one keeps the 15 minutes. Without a baseline, or with one whose check
 * never answered (out of time, refused), the cap is CHECK_MS. A check that
 * failed at the baseline still ran to its end, so its time counts.
 */
export function checkCapMs(name: CheckName, baseline: CheckResult[] | null | undefined): number {
  const was = baseline?.find((c) => c.name === name);
  if (!was || was.inconclusive || !Number.isFinite(was.durationMs) || was.durationMs <= 0) return CHECK_MS;
  return Math.min(CHECK_MAX_MS, Math.max(CHECK_MS, Math.round(was.durationMs * CHECK_CAP_FACTOR)));
}

/** Manifest text larger than this is not read (a manifest is never this big). */
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** The root files detection reads, beyond the names it only looks for. */
const READ = ['package.json', 'Makefile', 'makefile', 'next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs'] as const;

/** npm's own placeholder test script, which is no test at all. */
const NPM_PLACEHOLDER = /no test specified/;

/** Checks for a repo nothing was detected in. */
export function emptyChecks(): RepoChecks {
  return { test: null, typecheck: null, lint: null, build: null, screenshot: null, preview: null, shots: ['/'], install: null, ecosystems: [], detected: true };
}

interface PackageJson {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

function parsePackage(text: string | null): PackageJson | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as PackageJson) : null;
  } catch {
    return null;
  }
}

function makeTargets(text: string | null): Set<string> {
  const targets = new Set<string>();
  if (!text) return targets;
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
    if (m) targets.add(m[1]);
  }
  return targets;
}

/** The extras a pyproject's pytest is looked for in, in order: a repo with both installs `test`. */
const PYTEST_EXTRAS = ['test', 'tests', 'testing', 'dev'];

/**
 * The `[project.optional-dependencies]` extra of a pyproject.toml that lists
 * pytest (PYTEST_EXTRAS, in that order), or null. `pip install -e .` leaves
 * extras out, so a repo whose pytest is in its dev extra failed every test
 * check with "No module named pytest" (SMADP and ONEXUS-Agents, Dec 1).
 */
export function pytestExtra(text: string | null): string | null {
  if (!text) return null;
  const section = /^\[project\.optional-dependencies\][^\S\n]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1];
  if (!section) return null;
  // Each extra as `name = [ ...lists... ]`, the list across lines up to its closing bracket.
  const extras = new Map<string, string>();
  for (const m of section.matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=\s*\[([\s\S]*?)\]/gm)) extras.set(m[1].toLowerCase(), m[2]);
  return PYTEST_EXTRAS.find((name) => /["']pytest(?![\w-])/i.test(extras.get(name) ?? '')) ?? null;
}

/** The install of an npm repo that has dependencies and no lockfile. */
export const NPM_NO_LOCK_INSTALL = 'npm install --no-package-lock --no-audit --no-fund';

/**
 * The detection itself, over a repo root: `names` are the root's entries and
 * `read` returns a root file's text (null when absent or unreadable).
 */
export function detectFrom(names: Set<string>, read: (name: string) => string | null): RepoChecks {
  const c = emptyChecks();
  const has = (n: string) => names.has(n);
  const pkg = has('package.json') ? parsePackage(read('package.json')) : null;

  // Install and ecosystems come from the lockfiles alone.
  const installs: string[] = [];
  const ecosystems: RepoChecks['ecosystems'] = [];
  let manager: 'npm' | 'pnpm' | 'yarn' = 'npm';
  if (has('package-lock.json')) installs.push('npm ci');
  else if (has('pnpm-lock.yaml')) {
    installs.push('pnpm install --frozen-lockfile');
    manager = 'pnpm';
  } else if (has('yarn.lock')) {
    installs.push('yarn install --immutable');
    manager = 'yarn';
  } else if (pkg && [pkg.dependencies, pkg.devDependencies].some((d) => d && typeof d === 'object' && Object.keys(d).length > 0)) {
    // No lockfile, but declared dependencies: without them every check fails before and after a change
    // and reads preexisting. npm installs them and writes no lockfile, so the run's diff stays its own.
    installs.push(NPM_NO_LOCK_INSTALL);
  }
  if (installs.length) ecosystems.push('npm');
  let venv = false;
  if (has('requirements.txt')) {
    installs.push('python3 -m venv .venv && .venv/bin/pip install -r requirements.txt');
    venv = true;
  } else if (has('pyproject.toml')) {
    const extra = pytestExtra(read('pyproject.toml'));
    installs.push(`python3 -m venv .venv && .venv/bin/pip install -e ${extra ? `'.[${extra}]'` : '.'}`);
    venv = true;
  }
  if (venv) ecosystems.push('python');
  if (has('Cargo.lock')) {
    installs.push('cargo fetch');
    ecosystems.push('rust');
  }
  if (has('go.sum')) {
    installs.push('go mod download');
    ecosystems.push('go');
  }
  c.install = installs.length ? installs.join(' && ') : null;
  c.ecosystems = ecosystems;

  // package.json scripts, run with the lockfile's package manager.
  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    const script = (n: string) => (typeof scripts[n] === 'string' && (scripts[n] as string).trim() ? (scripts[n] as string) : null);
    const run = (n: string) => `${manager} run ${n}`;
    const t = script('test');
    if (t && !NPM_PLACEHOLDER.test(t)) c.test = `${manager} test`;
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const dep = (n: string) => Object.prototype.hasOwnProperty.call(deps, n);
    if (script('typecheck')) c.typecheck = run('typecheck');
    else if ((dep('typescript') || dep('tsc')) && has('tsconfig.json')) c.typecheck = './node_modules/.bin/tsc --noEmit';
    if (script('lint')) c.lint = run('lint');
    if (script('build')) c.build = run('build');
    if (script('palimpsest:screenshot')) c.screenshot = run('palimpsest:screenshot');

    if (dep('vite')) c.preview = { kind: 'vite', outDir: 'dist' };
    else if (dep('next')) {
      const config = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs'].filter(has).map(read).find((t) => t !== null) ?? null;
      if (config && /output\s*:\s*['"`]export['"`]/.test(config)) c.preview = { kind: 'next', outDir: 'out' };
    } else if (dep('astro')) c.preview = { kind: 'astro', outDir: 'dist' };
  }
  if (!c.preview && has('index.html')) c.preview = { kind: 'static', outDir: '.' };

  // The other ecosystems fill whatever package.json left empty.
  if (has('Cargo.toml')) {
    c.test ??= 'cargo test';
    c.build ??= 'cargo build';
  }
  if (has('pyproject.toml') || has('pytest.ini')) c.test ??= venv ? '.venv/bin/python -m pytest' : 'pytest';
  if (has('go.mod')) {
    c.test ??= 'go test ./...';
    c.build ??= 'go build ./...';
  }
  const makefile = has('Makefile') ? 'Makefile' : has('makefile') ? 'makefile' : null;
  if (makefile) {
    const targets = makeTargets(read(makefile));
    if (targets.has('test')) c.test ??= 'make test';
    if (targets.has('build')) c.build ??= 'make build';
  }
  return c;
}

/**
 * Reads a regular file at the root of `dir` without following a symlink,
 * capped at MAX_MANIFEST_BYTES; null otherwise. Detection may read a run
 * dir an agent wrote, so it never follows a link out of it.
 */
function readRootFile(dir: string, name: string): string | null {
  let fd: number;
  try {
    fd = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** The checks of the working tree at `dir`. */
export function detectChecks(dir: string): RepoChecks {
  let names: Set<string>;
  try {
    names = new Set(readdirSync(dir));
  } catch {
    names = new Set();
  }
  return detectFrom(names, (n) => readRootFile(dir, n));
}

/**
 * The checks of `branch` in the bare mirror at `mirror`, read with git
 * (through getRunner(), so the sample engine's stand-in answers it). An
 * unborn branch has no files and so no checks. Throws when git fails
 * otherwise, so a caller keeps what it had.
 */
export async function detectChecksInMirror(mirror: string, branch: string): Promise<RepoChecks> {
  const runner = getRunner();
  const ls = await runner('git', ['-C', mirror, 'ls-tree', '-z', '--name-only', branch], { timeoutMs: 60_000, env: mirrorReadEnv() });
  if (ls.code !== 0) {
    if (/not a valid object name|does not have any commits|unknown revision/i.test(ls.stderr)) return emptyChecks();
    throw new Error(`git ls-tree failed: ${ls.stderr.trim()}`);
  }
  const names = new Set(ls.stdout.split('\0').filter(Boolean));
  const texts = new Map<string, string | null>();
  for (const n of READ) {
    if (!names.has(n)) continue;
    const r = await runner('git', ['-C', mirror, 'show', `${branch}:${n}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
    texts.set(n, r.code === 0 && r.stdout.length <= MAX_MANIFEST_BYTES ? r.stdout : null);
  }
  return detectFrom(names, (n) => texts.get(n) ?? null);
}

// ---------------------------------------------------------------- running

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * A one-line summary of the node runner's TAP totals, as a wrapper prints it:
 * `PASS: 568 tests, 566 pass, 0 fail, 2 skipped` (F1PixelCup's `npm test`
 * since Dec 2 prints only this, so the engine kept no count of its tests).
 */
const TAP_LINE = /^(?:PASS|FAIL): (\d+) tests, (\d+) pass, (\d+) fail, (\d+) skipped\s*$/gm;

/**
 * The number of tests a runner says it ran, from its own summary: node
 * --test (TAP and spec), vitest, jest, pytest, cargo test and go test -v.
 * Null when the output carries no count.
 */
export function parseTestsRun(output: string): number | null {
  const text = output.replace(ANSI, '');
  const last = (re: RegExp) => {
    const all = [...text.matchAll(re)];
    return all.length ? all[all.length - 1] : null;
  };
  // node --test: "# tests 3" (TAP) or "ℹ tests 3" (spec).
  const node = last(/^\s*(?:#|ℹ)\s*tests\s+(\d+)\s*$/gm);
  if (node) return Number(node[1]);
  const line = last(TAP_LINE);
  if (line) return Number(line[1]);
  // jest: "Tests:       1 failed, 11 passed, 12 total".
  const jest = last(/^\s*Tests:\s+.*?(\d+)\s+total/gm);
  if (jest) return Number(jest[1]);
  // vitest: "Tests  1 failed | 11 passed (12)".
  const vitest = last(/^\s*Tests\s+.*\((\d+)\)\s*$/gm);
  if (vitest) return Number(vitest[1]);
  // cargo test: one "test result:" line per test binary.
  const cargo = [...text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)];
  if (cargo.length) return cargo.reduce((s, m) => s + Number(m[1]) + Number(m[2]), 0);
  // pytest: "===== 5 passed, 2 failed, 1 skipped in 0.31s =====".
  const pytest = pytestSummary(text);
  if (pytest !== null) {
    let n = 0;
    let found = false;
    for (const m of pytest.matchAll(/(\d+) (passed|failed|errors?|xfailed|xpassed)/g)) {
      n += Number(m[1]);
      found = true;
    }
    if (found) return n;
  }
  // go test -v: top-level "--- PASS:" and "--- FAIL:" lines (subtests are indented).
  const go = [...text.matchAll(/^--- (?:PASS|FAIL): /gm)];
  if (go.length) return go.length;
  return null;
}

/** Skip reasons a check keeps at most, places named per reason, and characters of each. */
const MAX_SKIP_REASONS = 50;
const MAX_SKIP_WHERE = 10;
const MAX_SKIP_TEXT = 300;

/** What pytest says of a skip that gave no reason of its own. */
const NO_REASON = /^(?:|unconditional skip|skipped|skip)$/i;

/**
 * The tests a runner skipped: `total` from its own summary (null when it
 * printed none), whether its test count already holds them (`inRun`: node
 * --test, vitest and jest count a skip as a test; pytest does not), and each
 * reason a skip gave, with how many skipped for it and where. pytest names
 * its reasons in its `-rs` lines (`SKIPPED [2] tests/x.py:7: reason`, which
 * childEnv asks for), the node test runner on each skipped test's TAP (`ok 1
 * - name # SKIP reason`) or spec (`﹣ name (1ms) # reason`) line. A skip with
 * no reason of its own (`# SKIP`, pytest's "unconditional skip" or bare
 * "Skipped") is counted and named under none. vitest and jest name none.
 */
export function parseTestSkips(output: string): TestSkips {
  const text = output.replace(ANSI, '');
  const last = (re: RegExp) => {
    const all = [...text.matchAll(re)];
    return all.length ? all[all.length - 1] : null;
  };
  const reasons = new Map<string, SkipReason>();
  const add = (rawWhy: string, count: number, rawWhere: string) => {
    const why = rawWhy.trim().slice(0, MAX_SKIP_TEXT);
    if (NO_REASON.test(why)) return;
    let r = reasons.get(why);
    if (!r) {
      if (reasons.size >= MAX_SKIP_REASONS) return;
      r = { why, count: 0, where: [] };
      reasons.set(why, r);
    }
    r.count += count;
    const where = rawWhere.trim().slice(0, MAX_SKIP_TEXT);
    if (where && !r.where.includes(where) && r.where.length < MAX_SKIP_WHERE) r.where.push(where);
  };
  const lines = text.split('\n');

  const node = last(/^\s*(?:#|ℹ)\s*skipped\s+(\d+)\s*$/gm);
  if (node) {
    for (const l of lines) {
      const tap = /^\s*ok \d+ - (.*?) # SKIP\b\s*(.*)$/.exec(l);
      const spec = /^\s*﹣ (.*?) \([\d.]+m?s\) # (.*)$/.exec(l);
      const m = tap ?? spec;
      if (m) add(m[2], 1, m[1]);
    }
    return { total: Number(node[1]), inRun: true, reasons: [...reasons.values()] };
  }
  // The one-line TAP summary (TAP_LINE): node counts its skips among its tests; no reasons are printed.
  const line = last(TAP_LINE);
  if (line) return { total: Number(line[4]), inRun: true, reasons: [] };
  // jest: "Tests:       2 skipped, 11 passed, 13 total"; vitest: "Tests  2 skipped | 11 passed (13)".
  const jest = last(/^\s*Tests:\s+(.*?)\d+\s+total/gm);
  if (jest) return { total: Number(/(\d+) skipped/.exec(jest[1])?.[1] ?? 0), inRun: true, reasons: [] };
  const vitest = last(/^\s*Tests\s+(.*)\(\d+\)\s*$/gm);
  if (vitest) return { total: Number(/(\d+) skipped/.exec(vitest[1])?.[1] ?? 0), inRun: true, reasons: [] };
  const pytest = pytestSummary(text);
  if (pytest !== null && /\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed)/.test(pytest)) {
    const xfails = new Map<string, SkipReason>();
    const failedAt = new Set<string>();
    for (const l of lines) {
      const m = /^SKIPPED \[(\d+)\] (.+?:\d+): (.*)$/.exec(l) ?? /^SKIPPED \[(\d+)\] ([^:]+): (.*)$/.exec(l);
      if (m) add(m[3], Number(m[1]), m[2]);
      // "XFAIL tests/b.py::test_x - reason", "XFAIL tests/b.py::test_y", "XFAIL tests/b.py::test_z - reason: text".
      const x = /^XFAIL (\S+)(?: - (?:reason: )?(.*))?$/.exec(l);
      if (x) {
        const why = (x[2] ?? '').trim().slice(0, MAX_SKIP_TEXT) || 'no reason given';
        let r = xfails.get(why);
        if (!r && xfails.size < MAX_SKIP_REASONS) xfails.set(why, (r = { why, count: 0, where: [] }));
        if (r) {
          r.count++;
          if (r.where.length < MAX_SKIP_WHERE) r.where.push(x[1].slice(0, MAX_SKIP_TEXT));
        }
      }
      const f = PYTEST_FAILED.exec(l);
      if (f && failedAt.size < MAX_FAILING) failedAt.add(f[1].slice(0, MAX_FAILING_NAME));
    }
    const count = (what: string) => Number(new RegExp(`(\\d+) ${what}`).exec(pytest)?.[1] ?? 0);
    return { total: count('skipped'), inRun: false, reasons: [...reasons.values()], xfailed: count('xfailed'), xfails: [...xfails.values()], failedAt: [...failedAt] };
  }
  return { total: null, inRun: false, reasons: [] };
}

/** Failing test names a check keeps at most, and characters of each. */
const MAX_FAILING = 5000;
const MAX_FAILING_NAME = 300;

/**
 * The names of the tests that failed, from the node test runner's TAP (`not ok 1 -
 * name`, leaving out a suite, whose YAML block says `type: 'suite'`) or
 * spec output (its "failing tests:" summary, which lists each failed test
 * once and no suite). Each name once, in the order first seen; empty when
 * the output names none. The node test runner's alone (the arena reads the
 * other runners its own way, school/arenas.ts).
 */
export function parseNodeFailingTests(output: string): string[] {
  const lines = output.replace(ANSI, '').split('\n');
  const out = new Set<string>();
  const add = (name: string) => {
    const n = name.trim().slice(0, MAX_FAILING_NAME);
    if (n && out.size < MAX_FAILING) out.add(n);
  };
  const summary = lines.findIndex((l) => /^\u2716 failing tests:\s*$/.test(l));
  if (summary >= 0) {
    for (const l of lines.slice(summary + 1)) {
      const m = /^\u2716 (.*?) \([\d.]+m?s\)\s*$/.exec(l);
      if (m) add(m[1]);
    }
    return [...out];
  }
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.*?)(\s+# (?:TODO|SKIP)\b.*)?$/.exec(lines[i]);
    if (!m || m[3]) continue;
    // The YAML block that follows, at deeper indentation, says whether this was a suite.
    let suite = false;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '') continue;
      if (l.length - l.trimStart().length <= m[1].length) break;
      if (/^\s*type: '?suite'?\s*$/.test(l)) {
        suite = true;
        break;
      }
      if (/^\s*\.\.\.\s*$/.test(l)) break;
    }
    if (!suite) add(m[2]);
  }
  return [...out];
}

/**
 * The ids of the tests that failed, for the test check: the node test
 * runner's names (parseNodeFailingTests), else pytest's, jest's, vitest's,
 * go test's or cargo test's (otherRunnerFailures). Each once, in the order
 * first seen; empty when the output names none.
 */
export function parseFailingTests(output: string): string[] {
  const node = parseNodeFailingTests(output);
  if (node.length) return node;
  const out = new Set<string>();
  otherRunnerFailures(output.replace(ANSI, ''), (name) => {
    const n = name.trim().slice(0, MAX_FAILING_NAME);
    if (n && out.size < MAX_FAILING) out.add(n);
  });
  return [...out];
}

/** pytest's closing summary line: "=== 2 failed, 40 passed in 3.21s ===". */
const PYTEST_SUMMARY = /^=+ (.*?) in [\d.]+s.*=+\s*$/gm;
/** pytest -q's summary, with no fences: "2 failed, 1 passed in 0.10s". Read only beside its FAILED or ERROR lines. */
const PYTEST_QUIET = /^(\d+ (?:failed|passed|errors?|skipped|xfailed|xpassed|deselected)\b.*?) in [\d.]+s\b.*$/gm;
/** A pytest FAILED or ERROR line's id: up to the first space, or past the end of a parameter's brackets. */
export const PYTEST_FAILED = /^(?:FAILED|ERROR) ([^\s\[]+(?:\[[^\]\n]*\])?)/;

/** pytest's closing summary, fenced, or quiet when the output has its FAILED or ERROR lines; null when neither. */
export function pytestSummary(text: string): string | null {
  const fenced = lastMatch(text, PYTEST_SUMMARY);
  if (fenced && /\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected)/.test(fenced[1])) return fenced[1];
  if (!/^(?:FAILED|ERROR) /m.test(text)) return null;
  return lastMatch(text, PYTEST_QUIET)?.[1] ?? null;
}
/** jest's summary: "Tests:       1 failed, 11 passed, 12 total". */
const JEST_SUMMARY = /^\s*Tests:\s+(.*?)\d+\s+total/gm;
/** vitest's summary: "Tests  1 failed | 11 passed (12)". */
const VITEST_SUMMARY = /^\s*Tests\s+(.*)\(\d+\)\s*$/gm;

function lastMatch(text: string, re: RegExp): RegExpMatchArray | null {
  const all = [...text.matchAll(re)];
  return all.length ? all[all.length - 1] : null;
}

/**
 * The failures of the runners that are not node --test, each read only when
 * the output carries that runner's own summary, so a line a test printed that
 * merely looks like one is not taken for a failure in another runner's run:
 * pytest's FAILED and ERROR lines (PYTEST_ADDOPTS -rsxfE asks for them), jest's
 * `● suite › name` headings and `FAIL file` lines, vitest's `FAIL file > name`
 * lines, go test's `--- FAIL: TestX` and `FAIL pkg` lines, and cargo test's
 * `test name ... FAILED` lines.
 */
function otherRunnerFailures(text: string, add: (name: string) => void): void {
  const lines = text.split('\n');
  if (pytestSummary(text) !== null) {
    for (const l of lines) {
      const m = PYTEST_FAILED.exec(l);
      if (m) add(m[1]);
    }
    return;
  }
  if (lastMatch(text, JEST_SUMMARY)) {
    for (const l of lines) {
      const file = /^\s*FAIL\s+(\S+)/.exec(l);
      if (file) add(file[1]);
      const m = /^\s*● (.+?)\s*$/.exec(l);
      if (m && !/^(?:Console|Test suite failed to run)$/.test(m[1])) add(m[1]);
    }
    return;
  }
  if (lastMatch(text, VITEST_SUMMARY) || /^\s*Test Files\s+/m.test(text)) {
    for (const l of lines) {
      const m = /^\s*FAIL\s+(.+?)\s*$/.exec(l);
      if (m) add(m[1]);
    }
    return;
  }
  if (/^--- FAIL: |^FAIL\t/m.test(text)) {
    for (const l of lines) {
      const m = /^\s*--- FAIL: (\S+)/.exec(l) ?? /^FAIL\t(\S+)/.exec(l);
      if (m) add(m[1]);
    }
    return;
  }
  if (/^test result: /m.test(text)) {
    for (const l of lines) {
      const m = /^test (\S+) \.\.\. FAILED\s*$/.exec(l);
      if (m) add(m[1]);
    }
  }
}

/**
 * How many tests the runner says failed, from its own summary (node --test,
 * jest, vitest, pytest with its errors, cargo test), or null when it says
 * nothing. The test check falls back on it when no side names its failures.
 */
export function parseFailedCount(output: string): number | null {
  const text = output.replace(ANSI, '');
  const node = lastMatch(text, /^\s*(?:#|ℹ)\s*fail\s+(\d+)\s*$/gm);
  if (node) return Number(node[1]);
  const line = lastMatch(text, TAP_LINE);
  if (line) return Number(line[3]);
  const jest = lastMatch(text, JEST_SUMMARY);
  if (jest) return Number(/(\d+) failed/.exec(jest[1])?.[1] ?? 0);
  const vitest = lastMatch(text, VITEST_SUMMARY);
  if (vitest) return Number(/(\d+) failed/.exec(vitest[1])?.[1] ?? 0);
  const pytest = pytestSummary(text);
  if (pytest !== null) {
    return Number(/(\d+) failed/.exec(pytest)?.[1] ?? 0) + Number(/(\d+) errors?/.exec(pytest)?.[1] ?? 0);
  }
  const cargo = [...text.matchAll(/test result: \w+\. \d+ passed; (\d+) failed/g)];
  if (cargo.length) return cargo.reduce((s, m) => s + Number(m[1]), 0);
  return null;
}

/**
 * The names of the tests that passed, from the node test runner's TAP (`ok 1 -
 * name`, leaving out a suite and a skipped or todo test) or spec (`✔ name
 * (1ms)`) output. Each name once, in the order first seen. The baseline keeps
 * them, so only a test known to pass before the change can be called flaky,
 * and the re-run of a new failure reads them.
 *
 * A test can print a line of its own that looks like a spec reporter's pass
 * (under TAP its output is prefixed `# ` and cannot). That cannot clear a
 * real failure: the re-run is the whole suite, so the failing test runs and
 * fails by name again; and only a name that passed at the baseline is ever
 * cleared, so a test the change adds or renames never is.
 */
export function parsePassingTests(output: string): string[] {
  const lines = output.replace(ANSI, '').split('\n');
  const out = new Set<string>();
  const add = (name: string) => {
    const n = name.trim().slice(0, MAX_FAILING_NAME);
    if (n && out.size < MAX_FAILING) out.add(n);
  };
  for (let i = 0; i < lines.length; i++) {
    const spec = /^\s*\u2714 (.*?) \([\d.]+m?s\)\s*$/.exec(lines[i]);
    if (spec) {
      add(spec[1]);
      continue;
    }
    const m = /^(\s*)ok \d+ - (.*?)(\s+# (?:TODO|SKIP)\b.*)?$/.exec(lines[i]);
    if (!m || m[3]) continue;
    let suite = false;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '') continue;
      if (l.length - l.trimStart().length <= m[1].length) break;
      if (/^\s*type: '?suite'?\s*$/.test(l)) {
        suite = true;
        break;
      }
      if (/^\s*\.\.\.\s*$/.test(l)) break;
    }
    if (!suite) add(m[2]);
  }
  return [...out];
}

/** New failures the inspection runs the suite again for at most; more than this is not one flaky test, and the check fails as it was. */
export const MAX_RERUN = 5;

/** The `test` script of the package.json at the root of `dir`, or null. Never follows a link out of the dir. */
export function testScriptIn(dir: string): string | null {
  const pkg = parsePackage(readRootFile(dir, 'package.json'));
  const t = pkg?.scripts?.test;
  return typeof t === 'string' && t.trim() ? t : null;
}

/**
 * What a test prints when the tool sandbox refuses it what test/tool-sandbox.ts
 * NEEDS names: a nested sandbox-exec (`sandbox_apply: Operation not
 * permitted`) or the setuid /bin/ps (`spawn /bin/ps EPERM`).
 */
export const SANDBOX_REFUSAL = /sandbox_apply: Operation not permitted|spawn \/bin\/ps EPERM/;

/**
 * The failing tests whose own failure output carries SANDBOX_REFUSAL, named
 * as parseFailingTests names them: from TAP, each `not ok` test whose YAML
 * block holds it (never a suite); from spec output, each entry of the
 * "failing tests:" summary whose error lines hold it. A test that failed
 * for any other reason is never among them.
 */
export function parseSandboxRefused(output: string): string[] {
  const lines = output.replace(ANSI, '').split('\n');
  const out = new Set<string>();
  const add = (name: string) => {
    const n = name.trim().slice(0, MAX_FAILING_NAME);
    if (n && out.size < MAX_FAILING) out.add(n);
  };
  const summary = lines.findIndex((l) => /^✖ failing tests:\s*$/.test(l));
  if (summary >= 0) {
    const rest = lines.slice(summary + 1);
    for (let i = 0; i < rest.length; i++) {
      const m = /^✖ (.*?) \([\d.]+m?s\)\s*$/.exec(rest[i]);
      if (!m) continue;
      let j = i + 1;
      while (j < rest.length && !/^(?:✖ |test at )/.test(rest[j])) j++;
      if (SANDBOX_REFUSAL.test(rest.slice(i + 1, j).join('\n'))) add(m[1]);
    }
    return [...out];
  }
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.*?)(\s+# (?:TODO|SKIP)\b.*)?$/.exec(lines[i]);
    if (!m || m[3]) continue;
    const block: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() !== '' && l.length - l.trimStart().length <= m[1].length) break;
      block.push(l);
    }
    if (block.some((l) => /^\s*type: '?suite'?\s*$/.test(l))) continue;
    if (SANDBOX_REFUSAL.test(block.join('\n'))) add(m[2]);
  }
  return [...out];
}

/** The reason a test gives when it skips itself in the tool sandbox (test/tool-sandbox.ts). */
export const SANDBOX_SKIP = 'not run in the tool sandbox: ';

/** A test the suite skipped because it ran in the tool sandbox, and why. */
export interface SandboxSkip {
  name: string;
  why: string;
}

/**
 * The tests a suite skipped because it ran in the tool sandbox, from node
 * --test's TAP (`ok 1 - name # SKIP reason`) or spec (`﹣ name (1ms) #
 * reason`) lines; any other runner's line that carries the reason is kept
 * whole as the name.
 */
export function parseSandboxSkips(output: string): SandboxSkip[] {
  const out = new Map<string, SandboxSkip>();
  for (const raw of output.replace(ANSI, '').split('\n')) {
    const at = raw.indexOf(SANDBOX_SKIP);
    if (at < 0) continue;
    const why = raw.slice(at + SANDBOX_SKIP.length).trim();
    const tap = /^\s*ok \d+ - (.*?) # SKIP\s*$/.exec(raw.slice(0, at));
    const spec = /^\s*\uFE63 (.*?) \([\d.]+m?s\) #\s*$/.exec(raw.slice(0, at));
    const name = tap?.[1] ?? spec?.[1] ?? raw.trim();
    out.set(`${name}\0${why}`, { name, why });
  }
  return [...out.values()];
}

/** Characters of a test check's detail the sandbox skips may take, so the failure beside them still shows. */
const MAX_SKIP_NOTE = 1500;

/** What a test check's detail says of the tests the sandbox kept from running, grouped by why. */
export function sandboxSkipNote(skips: SandboxSkip[]): string {
  if (!skips.length) return '';
  const byWhy = new Map<string, string[]>();
  for (const s of skips) byWhy.set(s.why, [...(byWhy.get(s.why) ?? []), s.name]);
  let text = `\nNot run in the tool sandbox (${skips.length}):`;
  let shown = 0;
  for (const [why, names] of byWhy) {
    const lead = `\n- ${why || 'no reason given'}: `;
    if (text.length + lead.length > MAX_SKIP_NOTE - 60) break;
    text += lead;
    const kept: string[] = [];
    for (const n of names) {
      if (text.length + kept.join('; ').length + n.length + 2 > MAX_SKIP_NOTE - 60) break;
      kept.push(n);
    }
    text += `${kept.join('; ')}.`;
    shown += kept.length;
    if (kept.length < names.length) break;
  }
  return shown < skips.length ? `${text}\nAnd ${skips.length - shown} more, named in the test log.` : text;
}

/** Output kept per check for its log file and for the count. */
const MAX_CHECK_LOG_BYTES = 4 * 1024 * 1024;

/**
 * Runs one check through execTool() with stage `checks` (the runner or the
 * baseline has set the egress to allow nothing) and its time cap (`capMs`,
 * default CHECK_MS; checkCapMs sizes it from the repo's baseline). The
 * check's output goes to the run log as it streams and to
 * `<runRoot>/inspection/<name>.log` (or `<logName>.log`); `testsRun` is parsed from it,
 * and with `keepPassing` the names of the tests that passed. A
 * refusal, a non-zero exit, a timeout or an abort is a `fail`; a refusal or
 * a timeout is also `inconclusive`, so no baseline keeps it.
 */
export async function runCheck(
  ctx: RunContext,
  name: CheckName,
  command: string,
  log: (line: RunLogLine) => void = ctx.log,
  opts: { capMs?: number; logName?: string; keepPassing?: boolean } = {},
): Promise<CheckResult> {
  const started = Date.now();
  const capMs = opts.capMs ?? CHECK_MS;
  const kept: string[] = [];
  let bytes = 0;
  const tee = (line: RunLogLine) => {
    log(line);
    if (line.kind === 'tool' && line.data && typeof (line.data as { stream?: unknown }).stream === 'string') {
      bytes += Buffer.byteLength(line.text) + 1;
      kept.push(line.text);
      while (bytes > MAX_CHECK_LOG_BYTES && kept.length > 1) bytes -= Buffer.byteLength(kept.shift()!) + 1;
    }
  };
  const r = await execTool({ runId: ctx.runId, runRoot: ctx.runRoot, dir: ctx.dir, command, timeoutMs: capMs, capMs, stage: 'checks', signal: ctx.signal, log: tee, side: ctx.side });
  const durationMs = Date.now() - started;
  const output = kept.length ? kept.join('\n') : `${r.stdout}\n${r.stderr}`;
  let logPath: string | null = null;
  try {
    const dir = join(ctx.runRoot, 'inspection');
    mkdirSync(dir, { recursive: true });
    logPath = join(dir, `${opts.logName ?? name}.log`);
    writeFileSync(logPath, `$ ${command}\n${output}\n`);
  } catch {
    logPath = null;
  }
  const testsRun = name === 'test' ? parseTestsRun(output) : null;
  // Which tests failed, so the inspection can compare head's failures with the baseline's by name.
  // And which of them the tool sandbox refused a nested sandbox-exec or /bin/ps, so compareTestCheck can excuse those alone.
  const refused = name === 'test' ? parseSandboxRefused(output) : [];
  // And which tests skipped and why, so a test that now skips with a reason is not read as gone.
  const failing = name === 'test' ? { failingTests: parseFailingTests(output), failedCount: parseFailedCount(output), testSkips: parseTestSkips(output), ...(refused.length ? { sandboxRefused: refused } : {}), ...(opts.keepPassing ? { passingTests: parsePassingTests(output) } : {}) } : {};
  // What the suite did not exercise in the sandbox, bounded so the cut at 4000 characters never drops it.
  const skipped = name === 'test' ? sandboxSkipNote(parseSandboxSkips(output)) : '';
  if (r.refused) return { name, status: 'fail', detail: `Refused: ${r.refused}`, durationMs, logPath, testsRun: null, inconclusive: 'refused' };
  if (r.code !== 0 || ctx.signal.aborted) {
    const tail = output.trim().split('\n').slice(-5).join('\n');
    const how = ctx.signal.aborted ? 'was stopped' : `exited ${r.code ?? 'without a code'}`;
    return { name, status: 'fail', detail: `${`${command} ${how}${tail ? `: ${tail}` : ''}`.slice(0, 4000 - MAX_SKIP_NOTE - 100)}${skipped}`, durationMs, logPath, testsRun, ...failing, ...(r.timedOut ? { inconclusive: 'timed out' as const, limitMs: capMs } : {}) };
  }
  return { name, status: 'pass', detail: `${command.slice(0, 2000)}${skipped}`, durationMs, logPath, testsRun, ...failing };
}

export { unanswered };

/** Why an unanswered check gave no answer, in words for the verdict and the hold note. */
export function unansweredWhy(c: CheckResult): string {
  if (c.inconclusive === 'nested sandbox') return `The ${c.name} check could not run tests that start their own sandbox-exec, which the inspection's sandbox refuses`;
  return c.inconclusive === 'timed out' ? `The ${c.name} check ran out of its ${Math.round((c.limitMs ?? CHECK_MS) / 60_000)} minute limit` : `The ${c.name} check was refused`;
}

/** The configured checks of a repo, in the order they run. */
export const CHECK_ORDER = ['test', 'typecheck', 'lint', 'build'] as const;
