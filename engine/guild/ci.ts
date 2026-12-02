/**
 * CI parity: the lint, format and test steps of the repo's own GitHub
 * workflows, run by the inspection at the baseline and at the head.
 *
 * The audit of the city's first 50 merges found SMADP's `ruff check` and
 * `ruff format --check` red on main after city merges that passed every
 * check the inspection knew of: it never read `.github/workflows`. Now the
 * workflows at the base commit are read as data (never run as a script):
 * each `run:` line is split on `&&`, and a command is kept only when it is
 * one of a fixed set of known tools in a read-only form (ALLOWED below),
 * with plain arguments. Anything else (a pipe, a variable, a secret, a
 * deploy, a `--fix` or `--write`) is left out. Path filters and triggers are
 * ignored, so a change that touches only tests is still checked.
 *
 * The kept steps are cached per base sha (`ci_steps`), run by the baseline
 * at the base under the same sandbox and caps as the other checks, and run
 * again at the head by the inspection. A step fails the inspection only on a
 * new failure: a test id, or a diagnostic (a lint finding, a file to
 * reformat), that the baseline did not have. A step that fails the same way
 * at the baseline, for the repo's own reasons or the environment's, is
 * preexisting.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { CheckResult, CiStepRef } from '../../shared/types.js';
import { openDb } from '../db.js';
import { getRunner } from '../exec.js';
import { mirrorDir, mirrorReadEnv } from '../mirror.js';
import type { RunContext } from '../market/install.js';
import type { RunLogLine } from '../market/provider.js';
import { CHECK_MAX_MS, parseFailingTests, runCheck } from './checks.js';

/** One CI step the engine can run itself. */
export interface CiStep {
  /** Stable across baseline and head: the working directory and the normalized command. */
  id: string;
  /** The allowlisted tool (`ruff`, `eslint`, `npm-script`, ...). */
  tool: string;
  /** How its failures are compared: by test id, or by diagnostic line. */
  kind: 'tests' | 'lint';
  /** The tokens after any runner prefix, each plain (CiToken). */
  argv: string[];
  /** The step's working directory inside the repo, '' for the root. */
  cwd: string;
  /** The workflow file the step came from. */
  workflow: string;
}

/** Steps run at most per inspection. */
export const MAX_CI_STEPS = 6;
/** Wall time one CI step may take when the baseline has no time for it. */
export const CI_STEP_MS = 10 * 60_000;
/** Workflow files read at most, and bytes of each. */
const MAX_WORKFLOWS = 30;
const MAX_WORKFLOW_BYTES = 256 * 1024;

/** A token a kept command may carry: no shell syntax, no variable, no quote inside. */
const TOKEN = /^[A-Za-z0-9_./=:@,+%*{}\[\]-]+$/;
/** A working directory a step may name: relative, inside the repo. */
const CWD = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,200}$/;

/** Flags that make a tool write: a step carrying one is never run. */
const WRITES = new Set(['--fix', '--fix-only', '--unsafe-fixes', '--add-noqa', '--write', '-w', '--apply', '--apply-unsafe', '--watch', '-o', '--output-file', '--in-place']);

/** Scripts of package.json a step may run by name: lint and format checks, never a fix or a write. */
const SCRIPT = /^(?:lint|eslint|stylelint|format|fmt|prettier|biome|style)(?:[:_-][\w:-]+)?$|^(?:check[:_-]?(?:format|lint|style)|lint[:_-]?check)$/;

/** Runner prefixes dropped before the tool: they only find it, and the engine finds it on PATH itself. */
function dropPrefix(argv: string[]): string[] {
  let a = argv;
  for (;;) {
    if (a[0] === 'npx' && a[1] === '--no-install') a = a.slice(2);
    else if (a[0] === 'npx' || a[0] === 'bunx') a = a.slice(1);
    else if ((a[0] === 'pnpm' || a[0] === 'yarn') && a[1] === 'exec') a = a.slice(2);
    else if ((a[0] === 'uv' || a[0] === 'poetry' || a[0] === 'pdm' || a[0] === 'hatch') && a[1] === 'run') a = a.slice(2);
    else if (/^python(?:3(?:\.\d+)?)?$/.test(a[0] ?? '') && a[1] === '-m') a = a.slice(2);
    else return a;
  }
}

/** The step a command becomes, or null when it is not an allowed read-only tool. */
export function allowedCommand(argv0: string[]): { tool: string; kind: CiStep['kind']; argv: string[] } | null {
  const argv = dropPrefix(argv0);
  const [cmd, ...rest] = argv;
  // A flag counts by its name, with any `=value` taken off (`--output-file=x` writes as `--output-file x` does).
  if (!cmd || rest.some((t) => WRITES.has(t.split('=')[0]) || /^--(?:fix|write|apply)/.test(t))) return null;
  const has = (...f: string[]) => rest.some((t) => f.includes(t));
  switch (cmd) {
    case 'ruff':
      if (rest[0] === 'check' || (rest[0] !== 'format' && rest[0] !== undefined && !/^[a-z]+$/.test(rest[0]))) return { tool: 'ruff', kind: 'lint', argv };
      if (rest[0] === 'format' && has('--check', '--diff')) return { tool: 'ruff-format', kind: 'lint', argv };
      return null;
    case 'black':
      return has('--check', '--diff') ? { tool: 'black', kind: 'lint', argv } : null;
    case 'flake8':
    case 'mypy':
    case 'eslint':
      return { tool: cmd, kind: 'lint', argv };
    case 'prettier':
      return has('--check', '-c', '--list-different', '-l') ? { tool: 'prettier', kind: 'lint', argv } : null;
    case 'biome':
      if (rest[0] === 'check' || rest[0] === 'lint' || rest[0] === 'ci' || rest[0] === 'format') return { tool: 'biome', kind: 'lint', argv };
      return null;
    case 'pytest':
      return { tool: 'pytest', kind: 'tests', argv };
    case 'npm':
    case 'pnpm':
    case 'yarn': {
      const script = rest[0] === 'run' || rest[0] === 'run-script' ? rest[1] : cmd === 'npm' ? undefined : rest[0];
      const extra = rest[0] === 'run' || rest[0] === 'run-script' ? rest.slice(2) : rest.slice(1);
      if (!script || !SCRIPT.test(script) || /fix|apply|autofix|write|format(?!:check)/i.test(script) || /^(?:fmt|prettier|biome)$/.test(script)) return null;
      if (extra.length) return null;
      return { tool: 'npm-script', kind: 'lint', argv: [cmd, 'run', script] };
    }
    default:
      return null;
  }
}

/** One token as written in a workflow, unquoted, or null when it is not plain. */
function token(raw: string): string | null {
  const m = /^(['"])(.*)\1$/.exec(raw);
  const t = m ? m[2] : raw;
  return t && TOKEN.test(t) ? t : null;
}

/** The commands of one `run:` text: one per line (a trailing backslash joins lines), split on `&&`. */
function commandsOf(run: string): string[][] {
  const joined = run.replace(/\\\n\s*/g, ' ');
  const out: string[][] = [];
  // After a `cd` the commands run somewhere the engine does not follow: none of them is kept.
  let moved = false;
  for (const line of joined.split('\n')) {
    const l = line.replace(/(^|\s)#.*$/, '').trim();
    if (!l) continue;
    for (const part of l.split('&&')) {
      const words = part.trim().split(/\s+/).filter(Boolean);
      if (!words.length) continue;
      if (/^(?:cd|pushd|popd)$/.test(words[0])) moved = true;
      if (moved) continue;
      const toks = words.map(token);
      if (toks.some((t) => t === null)) {
        out.push([]);
        continue;
      }
      out.push(toks as string[]);
    }
  }
  return out;
}

const indentOf = (l: string) => l.length - l.trimStart().length;

/** A YAML scalar as written inline: unquoted, or null when empty or a block indicator. */
function inline(v: string): string | null {
  const t = v.replace(/\s+#.*$/, '').trim();
  if (!t || /^[|>][-+]?\d*$/.test(t)) return null;
  const m = /^(['"])(.*)\1$/.exec(t);
  return m ? m[2] : t;
}

/**
 * The steps of one workflow file's text that the engine can run, read
 * line by line (never evaluated): each list item with a `run:` key, its
 * `working-directory:` when it has one. A step that names a secret, or any
 * `${{ }}` expression in its command or directory, is left out.
 */
export function parseWorkflow(text: string, workflow: string): CiStep[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const steps: CiStep[] = [];
  // A `defaults: run: working-directory:` of the workflow or of a job, until a line less indented than it.
  let def: { indent: number; cwd: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (def && lines[i].trim() && indentOf(lines[i]) < def.indent) def = null;
    const d = /^(\s*)defaults:\s*$/.exec(lines[i]);
    if (d) {
      for (let k = i + 1; k < lines.length && (lines[k].trim() === '' || indentOf(lines[k]) > d[1].length); k++) {
        const w = /^\s*working-directory:(.*)$/.exec(lines[k]);
        if (w) def = { indent: d[1].length, cwd: inline(w[1]) ?? '' };
      }
      continue;
    }
    const item =/^(\s*)-\s+([A-Za-z_][\w-]*)\s*:(.*)$/.exec(lines[i]);
    if (!item) continue;
    const dash = item[1].length;
    const keyIndent = dash + 2;
    // The item's lines: until one at the dash's indent or less.
    let end = i + 1;
    while (end < lines.length && (lines[end].trim() === '' || indentOf(lines[end]) > dash)) end++;
    const block = [lines[i].slice(0, dash) + ' ' + lines[i].slice(dash + 1), ...lines.slice(i + 1, end)];
    if (/\bsecrets\./.test(block.join('\n'))) continue;
    let run: string | null = null;
    let cwd = def?.cwd ?? '';
    for (let j = 0; j < block.length; j++) {
      const kv = /^(\s*)([A-Za-z_][\w-]*)\s*:(.*)$/.exec(block[j]);
      if (!kv || kv[1].length !== keyIndent) continue;
      if (kv[2] === 'run') {
        const v = inline(kv[3]);
        if (v !== null) run = v;
        else {
          const body: string[] = [];
          for (let k = j + 1; k < block.length && (block[k].trim() === '' || indentOf(block[k]) > keyIndent); k++) body.push(block[k]);
          const pad = Math.min(...body.filter((b) => b.trim()).map(indentOf));
          run = body.map((b) => b.slice(Number.isFinite(pad) ? pad : 0)).join('\n');
        }
      } else if (kv[2] === 'working-directory') {
        cwd = inline(kv[3]) ?? '';
      }
    }
    if (run === null || run.includes('${{')) continue;
    cwd = cwd === '.' ? '' : cwd.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (cwd && !CWD.test(cwd)) continue;
    for (const argv of commandsOf(run)) {
      const ok = argv.length ? allowedCommand(argv) : null;
      if (!ok) continue;
      steps.push({ id: `${cwd ? `${cwd}: ` : ''}${ok.argv.join(' ')}`, tool: ok.tool, kind: ok.kind, argv: ok.argv, cwd, workflow });
    }
    i = end - 1;
  }
  return steps;
}

/** The repo's own commands, so a CI step that is one of them is not run twice. */
export interface OwnChecks {
  test?: string | null;
  typecheck?: string | null;
  lint?: string | null;
}

/** The steps of every workflow, each once, without the ones the repo's own checks already run, at most MAX_CI_STEPS. */
export function ciStepsFrom(files: Array<{ name: string; text: string }>, own: OwnChecks = {}): CiStep[] {
  const seen = new Set<string>();
  const out: CiStep[] = [];
  const mine = new Set([own.test, own.typecheck, own.lint].filter((c): c is string => !!c).map((c) => c.trim().replace(/\s+/g, ' ')));
  const ownPytest = !!own.test && /\bpytest\b/.test(own.test);
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const s of parseWorkflow(f.text, f.name)) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      if (!s.cwd && mine.has(s.argv.join(' '))) continue;
      // The test check runs pytest already: the same pytest with no arguments of its own adds nothing.
      if (!s.cwd && s.tool === 'pytest' && ownPytest && s.argv.length === 1) continue;
      out.push(s);
      if (out.length >= MAX_CI_STEPS) return out;
    }
  }
  return out;
}

/** The shell line the engine runs for a step: its directory, PATH with the repo's own tools first, then each token quoted. */
export function ciCommand(step: CiStep): string {
  const quoted = step.argv.map((t) => `'${t}'`).join(' ');
  const path = 'PATH="$PWD/.venv/bin:$PWD/node_modules/.bin:$PATH"';
  if (!step.cwd) return `${path} ${quoted}`;
  return `R="$PWD"; cd '${step.cwd}' && PATH="$PWD/node_modules/.bin:$R/.venv/bin:$R/node_modules/.bin:$PATH" ${quoted}`;
}

// ---------------------------------------------------------------- the steps of a commit

/** The steps parsed at `sha`, from the cache, or null when that sha was never read. */
export function cachedCiSteps(fullName: string, sha: string): CiStep[] | null {
  const row = openDb().prepare('SELECT json FROM ci_steps WHERE repo = ? AND sha = ?').get(fullName, sha) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as CiStep[]) : null;
}

/** Whether `sha` has any workflow file, from the cache; null when it was never read. */
export function cachedHasWorkflows(fullName: string, sha: string): boolean | null {
  const row = openDb().prepare('SELECT workflows FROM ci_steps WHERE repo = ? AND sha = ?').get(fullName, sha) as { workflows: number } | undefined;
  return row ? row.workflows > 0 : null;
}

/** The workflow files at `sha` in the repo's mirror, read with git as data. Throws when git fails. */
export async function workflowFiles(fullName: string, sha: string): Promise<Array<{ name: string; text: string }>> {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  const runner = getRunner();
  const dir = mirrorDir(fullName);
  const ls = await runner('git', ['-C', dir, 'ls-tree', '-z', '--name-only', `${sha}:.github/workflows`], { timeoutMs: 60_000, env: mirrorReadEnv() });
  if (ls.code !== 0) {
    if (/not a tree object|does not exist|not a valid object name|Not a valid object name/i.test(ls.stderr)) return [];
    throw new Error(`git ls-tree failed: ${ls.stderr.trim()}`);
  }
  const names = ls.stdout.split('\0').filter((n) => /^[\w.-]+\.ya?ml$/.test(n)).slice(0, MAX_WORKFLOWS);
  const out: Array<{ name: string; text: string }> = [];
  for (const name of names) {
    const r = await runner('git', ['-C', dir, 'cat-file', 'blob', `${sha}:.github/workflows/${name}`], { timeoutMs: 60_000, env: mirrorReadEnv() });
    if (r.code === 0 && r.stdout.length <= MAX_WORKFLOW_BYTES) out.push({ name, text: r.stdout });
  }
  return out;
}

/**
 * The CI steps of `fullName` at `sha`: from the cache when read before,
 * else read from the mirror and cached. Null when the mirror cannot be read
 * (nothing is cached then, so a later call tries again).
 */
export async function ciStepsAt(fullName: string, sha: string, own: OwnChecks = {}): Promise<CiStep[] | null> {
  const cached = cachedCiSteps(fullName, sha);
  if (cached) return cached;
  let files: Array<{ name: string; text: string }>;
  try {
    files = await workflowFiles(fullName, sha);
  } catch {
    return null;
  }
  const steps = ciStepsFrom(files, own);
  openDb().prepare('INSERT OR REPLACE INTO ci_steps (repo, sha, workflows, json) VALUES (?, ?, ?, ?)').run(fullName, sha, files.length, JSON.stringify(steps));
  return steps;
}

// ---------------------------------------------------------------- running and comparing

/** A tool the sandbox does not have: the step cannot say anything about the repo. */
const MISSING = /exited 127\b|command not found|No module named (?:ruff|mypy|black|flake8|pytest)\b|not found: (?:ruff|mypy|eslint|prettier|biome|black|flake8|pytest)\b/;

/** Diagnostics a step keeps at most, and characters of each. */
const MAX_DIAG = 200;
const MAX_DIAG_CHARS = 300;
/** A path to a source or config file, as a linter names one. */
const FILE_REF = /[\w@.-]*[\w-]\.(?:py|pyi|[cm]?[jt]sx?|json|jsonc|css|scss|less|md|mdx|vue|svelte|astro|html?|ya?ml|toml|graphql)\b/;

/**
 * The diagnostics in a lint step's output, each a line that names a file,
 * with the run's own directory taken out and every number made `#`, so a
 * finding that only moved lines is the same finding. eslint's stylish
 * format names the file once above its findings: each finding is keyed
 * under it. Warnings are left out (they fail no step); a line naming no
 * file (a count, a timing) is not a diagnostic.
 */
export function diagnostics(output: string, dir: string): string[] {
  const out: string[] = [];
  let file = '';
  const norm = (s: string) => s.replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim().slice(0, MAX_DIAG_CHARS);
  const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(dir.endsWith('/') ? dir : `${dir}/`).join('').split(dir).join('');
  for (const raw of text.split('\n')) {
    if (out.length >= MAX_DIAG) break;
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || /^\$ /.test(line)) continue;
    if (/^\S+$/.test(line) && FILE_REF.test(line)) {
      file = line;
      continue;
    }
    if (/^\s+\d+:\d+\s+/.test(line)) {
      if (!/\bwarning\b/i.test(line) && file) out.push(norm(`${file} ${line}`));
      continue;
    }
    if (/\bwarning\b/i.test(line) || !FILE_REF.test(line)) continue;
    out.push(norm(line));
  }
  return out;
}

/** The entries of `head` beyond their count in `base`, each once. */
function beyond(head: string[], base: string[]): string[] {
  const had = new Map<string, number>();
  for (const b of base) had.set(b, (had.get(b) ?? 0) + 1);
  const fresh: string[] = [];
  for (const h of head) {
    const n = had.get(h) ?? 0;
    if (n > 0) had.set(h, n - 1);
    else if (!fresh.includes(h)) fresh.push(h);
  }
  return fresh;
}

/**
 * Runs one CI step under the checks' sandbox and stage (runCheck), and
 * keeps on the result what the comparison reads: its failing test ids or its
 * diagnostics, and whether the tool was missing.
 */
export async function runCiStep(ctx: RunContext, step: CiStep, index: number, capMs: number, log: (line: RunLogLine) => void = ctx.log): Promise<CheckResult> {
  const r = await runCheck(ctx, 'ci', ciCommand(step), log, { capMs, logName: `ci-${index + 1}` });
  let output = '';
  try {
    if (r.logPath && statSync(r.logPath).size <= 8 * 1024 * 1024) output = readFileSync(r.logPath, 'utf8');
  } catch {
    output = '';
  }
  const missing = r.status === 'fail' && !r.inconclusive && MISSING.test(`${r.detail}\n${output.split('\n').slice(0, 40).join('\n')}`);
  const ref: CiStepRef = { id: step.id, tool: step.tool, workflow: step.workflow, ...(missing ? { missing: true } : {}) };
  const found = step.kind === 'tests' ? { failingTests: parseFailingTests(output) } : { diagnostics: diagnostics(output, ctx.dir) };
  return { ...r, ciStep: ref, ...(r.status === 'fail' ? found : {}) };
}

/** Names a CI detail lists at most. */
const MAX_NAMED = 15;
const named = (xs: string[]) => (xs.length > MAX_NAMED ? `${xs.slice(0, MAX_NAMED).join('; ')}; and ${xs.length - MAX_NAMED} more` : xs.join('; '));

/**
 * A CI step at head (`head`) read against the same step at the baseline
 * (`was`). It passes when head passes. It fails when it passed at the
 * baseline, or when head has a failing test id or a diagnostic the baseline
 * did not, naming them. When every failure at head was there at the
 * baseline too, whatever caused it (the repo or the environment), it is
 * preexisting. When neither side names what failed, a failure at both is
 * read by the exit code alone, and the detail says so.
 */
export function compareCiStep(head: CheckResult, was: CheckResult): CheckResult {
  const cut = (s: string) => s.slice(0, 4000);
  const label = `CI step ${head.ciStep?.id ?? 'unknown'} (${head.ciStep?.workflow ?? 'a workflow'})`;
  if (head.status !== 'fail' || head.inconclusive) return { ...head, detail: cut(`${label}: ${head.detail}`) };
  if (was.status !== 'fail') return { ...head, detail: cut(`${label} passes before the change and fails after. ${head.detail}`) };
  const ids = head.failingTests?.length && was.failingTests?.length ? beyond(head.failingTests, was.failingTests) : null;
  const diags = head.diagnostics?.length && was.diagnostics?.length ? beyond(head.diagnostics, was.diagnostics) : null;
  const fresh = [...(ids ?? []), ...(diags ?? [])];
  if (fresh.length) return { ...head, detail: cut(`${label} fails before the change too, and after it has ${fresh.length === 1 ? '1 new failure' : `${fresh.length} new failures`}: ${named(fresh)}. ${head.detail}`) };
  if (ids !== null || diags !== null) return { ...head, status: 'preexisting', detail: cut(`${label}: no new failures, it fails the same way before the change. ${head.detail}`) };
  // Neither side named a failure on its own (head and baseline alike fail, say, for the environment's sake).
  if (!head.failingTests?.length && !head.diagnostics?.length) {
    return { ...head, status: 'preexisting', detail: cut(`${label} fails before the change too. Neither run names what failed, so it is read by its exit code alone. ${head.detail}`) };
  }
  // Head names failures the baseline gave no names for: they cannot be told apart from old ones, and that is not passed over.
  return { ...head, detail: cut(`${label} fails before the change too, but only the change's run names what failed: ${named([...(head.failingTests ?? []), ...(head.diagnostics ?? [])])}. ${head.detail}`) };
}

/** A check's own log (the engine's file), or null when it is gone or too big. */
function logOf(c: CheckResult): string | null {
  if (!c.logPath) return null;
  try {
    return statSync(c.logPath).size <= 8 * 1024 * 1024 ? readFileSync(c.logPath, 'utf8') : null;
  } catch {
    return null;
  }
}

/**
 * The repo's own lint or type check, failing at head and at the baseline
 * (`was`), read by the diagnostics in both logs: a finding at head the
 * baseline did not have fails it, named; with the same findings it is
 * preexisting. When either log names none, it is preexisting as before,
 * read by its exit code alone, and the detail says so. `headDir` is the
 * head's checkout; the baseline's is beside its `inspection` folder.
 */
export function compareLoggedCheck(head: CheckResult, was: CheckResult, headDir: string): CheckResult {
  const cut = (s: string) => s.slice(0, 4000);
  const h = logOf(head);
  const b = logOf(was);
  const baseDir = was.logPath ? join(dirname(dirname(was.logPath)), 'repo') : '';
  const hd = h === null ? [] : diagnostics(h, headDir);
  const bd = b === null || !baseDir ? [] : diagnostics(b, baseDir);
  if (hd.length && bd.length) {
    const fresh = beyond(hd, bd);
    if (fresh.length) return { ...head, status: 'fail', detail: cut(`Failing before the change too, and after it has ${fresh.length === 1 ? '1 new finding' : `${fresh.length} new findings`}: ${named(fresh)}. ${head.detail}`) };
    return { ...head, status: 'preexisting', detail: cut(`Failing before the change too, with no new findings. ${head.detail}`) };
  }
  return { ...head, status: 'preexisting', detail: cut(`Failing before the change too. Its findings could not be read on both sides, so it is read by its exit code alone. ${head.detail}`) };
}

/** The time cap of a CI step: 2.5 times its time at the baseline, at least CI_STEP_MS and at most CHECK_MAX_MS. */
export function ciCapMs(was: CheckResult | undefined): number {
  if (!was || was.inconclusive || !Number.isFinite(was.durationMs) || was.durationMs <= 0) return CI_STEP_MS;
  return Math.min(CHECK_MAX_MS, Math.max(CI_STEP_MS, Math.round(was.durationMs * 2.5)));
}
