/**
 * The inspection guild's verdict (Task 15): whether an agent's change ships
 * or becomes a scar floor.
 *
 * It inspects exactly the commit the engine made (`run.headSha`), in a
 * fresh engine clone at `<runRoot>/ship` (ruling 20): the run branch is
 * fetched from the run dir as data and its tip must be that commit. Nothing
 * the agent left in its run dir (ignored files, installed tools, build
 * output) is ever run, served or reviewed. Before the clean install the
 * run is reaped and its fake home, caches and tmp are emptied; they are
 * emptied again before the base side's install, so neither the agent nor
 * the head's code reaches the before shot. The diff the reviewer reads is
 * `baseSha..headSha` as text with the base commit's attributes, so a head
 * `.gitattributes` cannot hide a line (and changing one fails scope).
 *
 * In order, every step under the run's work lease, whose signal aborts the
 * running check, the review and the judge:
 * 1. a clean install in the fresh clone;
 * 2. every configured check (test, typecheck, lint, build) after the
 *    change, compared with the baseline at the base commit (ruling 12): a
 *    check failing before and after is `preexisting`; a missing command is
 *    `skipped`, never a pass; fewer tests than the baseline ran is a fail,
 *    a test that now skips with a reason counting as still there;
 *    then, on a repo that deploys to Vercel and a change that touches how it
 *    builds there, the `deploy` check: the build Vercel runs, in a scratch
 *    copy of the head without the files .vercelignore leaves out (deploy.ts);
 * 3. scope: every changed file matches one of the job's globs and none
 *    matches DENY_SCOPE; a lockfile rides along only with its manifest; a
 *    gitlink (a nested repo) and any `.gitattributes` are always out;
 * 4. the review by another firm (review.ts), skipped when a check already
 *    failed; a diff longer than every reviewer's window fails it unread;
 * 5. the design check when the diff touches UI_FILES (design.ts); in a
 *    repo with only a screenshot script, any changed file that is not a UI
 *    file (scriptRepoUiFile) fails it without running the script. A review
 *    or judge that may not have read the change (an Ollama prompt that
 *    filled its context) makes the verdict inconclusive, never a pass.
 *
 * `passed` is canOpenPR, `pushable` is canPush. Each check is recorded
 * (`check.done`) and the verdict too (`inspection.done`, with the reviewer,
 * which the treasury pays from, Task 17). Three failed inspections in a
 * row halt the repo (`repo.halted`); a pass resets the strikes.
 */
import { appendFileSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { randomUUID } from 'node:crypto';

import { claudeReviewed, DENY_SCOPE, denied, globRegex } from '../../shared/market-rules.js';
import type { CheckName, CheckResult, Inspection, Job, ModelRef, Repo, ReviewVerdict, Run, SecondOpinion, SkipReason } from '../../shared/types.js';
import { openDb } from '../db.js';
import { emit } from '../events.js';
import { paths } from '../home.js';
import { record } from '../ledger.js';
import { getRepo, updateRepoMarket } from '../repos.js';
import type { Lease } from '../market/budget.js';
import type { Egress } from '../market/egress.js';
import { agent as storedAgent, isGraduateAgent } from '../market/firms.js';
import { installDeps as defaultInstallDeps, needsReinstall, type InstallDeps, type RunContext } from '../market/install.js';
import type { RunLogLine } from '../market/provider.js';
import { haltRepo, type RunDiff } from '../market/runs.js';
import { reapRun } from '../market/reaper.js';
import { CleanupError, clearTree, createShipDir, engineGit, removeOwned } from '../market/worktree.js';
import { cachedBaseline, latestBaseline } from './baseline.js';
import { cachedCiSteps, ciCapMs, compareCiStep, compareLoggedCheck, runCiStep } from './ci.js';
import { CHECK_ORDER, checkCapMs, MAX_RERUN, parseFailedCount, parseFailingTests, parseTestSkips, runCheck, testScriptIn, unanswered, unansweredWhy } from './checks.js';
import { compileIgnore, deployBuild, deploysViaGitHub, namedPaths, parseIgnore, scriptsOf, touchesDeploy, vercelSignals, type DeployBuild } from './deploy.js';
import { designPasses, judgeDesign, prepareBase, shoot, UI_FILES, type Screenshotter, type Shot } from './design.js';
import { diffIds, isTooLarge, MAX_NAME_IDS, namesCheck, reviewChange, type Unfound } from './review.js';

export { DENY_SCOPE, denied, globRegex } from '../../shared/market-rules.js';

/** Each lockfile and the manifest beside it that must change with it. */
export const LOCK_MANIFEST: Record<string, string> = {
  'package-lock.json': 'package.json',
  'npm-shrinkwrap.json': 'package.json',
  'pnpm-lock.yaml': 'package.json',
  'yarn.lock': 'package.json',
  'bun.lockb': 'package.json',
  'Cargo.lock': 'Cargo.toml',
  'go.sum': 'go.mod',
  'poetry.lock': 'pyproject.toml',
  'uv.lock': 'pyproject.toml',
  'Pipfile.lock': 'Pipfile',
  'Gemfile.lock': 'Gemfile',
  'composer.lock': 'composer.json',
};

/** Failed inspections in a row that halt a repo. */
export const HALT_STRIKES = 3;
export const HALT_REASON = 'Three inspections in a row failed.';

/** The longest diff handed to the design judge (the reviewer gets the whole diff or none, review.ts). */
const MAX_JUDGE_DIFF = 100_000;

/** The checks whose failure skips the review call. */
const CHECK_NAMES: ReadonlySet<CheckName> = new Set(['install', 'test', 'typecheck', 'lint', 'build', 'deploy', 'ci']);

/** The run's scratch dirs: its fake home, caches and tmp, emptied before each clean install. */
const SCRATCH = ['home', 'cache', 'tmp'] as const;

// ---------------------------------------------------------------- scope

export interface ChangedFile {
  path: string;
  /** A submodule pointer (mode 160000) on either side: a nested repo. */
  gitlink: boolean;
}

const check = (name: CheckName, status: CheckResult['status'], detail: string, durationMs = 0): CheckResult => ({ name, status, detail: detail.slice(0, 4000), durationMs, logPath: null, testsRun: null });

/** The scope check over the changed files. */
export function scopeCheck(files: ChangedFile[], scope: string[]): CheckResult {
  const globs = (scope.length ? scope : ['**']).map(globRegex);
  const changed = new Set(files.map((f) => f.path));
  const offenders: Array<{ path: string; why: string }> = [];
  const out = (path: string, why: string) => offenders.push({ path, why });
  for (const f of files) {
    if (f.gitlink) {
      out(f.path, 'is a nested repository (a gitlink), which no job may change');
      continue;
    }
    if (posix.basename(f.path) === '.gitattributes') {
      out(f.path, 'changes how git shows and filters files, which no job may change');
      continue;
    }
    const deny = denied(f.path);
    if (deny) {
      out(f.path, `is never in scope (${deny})`);
      continue;
    }
    const manifest = LOCK_MANIFEST[posix.basename(f.path)];
    if (manifest) {
      const beside = posix.join(posix.dirname(f.path), manifest).replace(/^\.\//, '');
      if (!changed.has(beside)) out(f.path, `changed without its ${beside}`);
      continue;
    }
    if (!globs.some((re) => re.test(f.path))) out(f.path, `is outside the job's scope (${scope.join(', ')})`);
  }
  if (offenders.length === 0) return { ...check('scope', 'pass', `${files.length} file${files.length === 1 ? '' : 's'}, all inside ${scope.join(', ')}.`), offenders };
  return { ...check('scope', 'fail', offenders.map((o) => `${o.path} ${o.why}`).join('\n')), offenders: offenders.slice(0, 200) };
}

// ---------------------------------------------------------------- the verdict

const statusOf = (checks: CheckResult[], name: CheckName) => checks.find((c) => c.name === name)?.status;

/** A PR may open: no failure, the review passed, the test or the build ran (or the repo has neither), and the design passed when it ran. */
export function canOpenPR(checks: CheckResult[]): boolean {
  if (checks.some((c) => c.status === 'fail')) return false;
  if (statusOf(checks, 'review') !== 'pass') return false;
  const ran = (n: CheckName) => ['pass', 'preexisting'].includes(statusOf(checks, n) ?? '');
  const none = (n: CheckName) => (statusOf(checks, n) ?? 'skipped') === 'skipped';
  if (!ran('test') && !ran('build') && !(none('test') && none('build'))) return false;
  const design = statusOf(checks, 'design');
  return design === undefined || design === 'pass';
}

/** Push mode may push: the PR could open, nothing failed before and after, and the test and the build both passed. */
export function canPush(checks: CheckResult[]): boolean {
  return canOpenPR(checks) && !checks.some((c) => c.status === 'preexisting') && statusOf(checks, 'test') === 'pass' && statusOf(checks, 'build') === 'pass';
}

/** A short public line about an inspection: the checks' names and states only, never their output. */
export function inspectionSummary(i: Inspection): string {
  const by = (s: CheckResult['status']) => i.checks.filter((c) => c.status === s).map((c) => c.name);
  const failed = by('fail');
  const pre = by('preexisting');
  const silent = i.checks.filter(unanswered);
  const why = silent.length ? `Inconclusive: ${silent.map(unansweredWhy).join('; ')}.` : 'Inconclusive: no reviewer could read the change.';
  const parts = [i.passed ? 'Passed.' : i.inconclusive ? why : failed.length ? `Failed: ${failed.join(', ')}.` : 'Failed.'];
  if (pre.length) parts.push(`Failing before the change too: ${pre.join(', ')}.`);
  if (i.design) parts.push(i.design.diffOnly ? `Design ${i.design.after} of 10 from the diff alone.` : `Design ${i.design.before ?? 'none'} before, ${i.design.after} after.`);
  return parts.join(' ');
}

// ---------------------------------------------------------------- the inspection

export interface InspectContext {
  /** The run's log (default: append to `<runRoot>/log.jsonl`). */
  log?: (line: RunLogLine) => void;
  /** The run's egress proxy: opened to the registries for a reinstall, else allowing nothing. */
  egress?: Pick<Egress, 'setStage'> | null;
  /** The install stage (default installDeps). */
  installDeps?: InstallDeps;
  /** The browser side of the design check (default the real Playwright screenshotter). */
  screenshotter?: Screenshotter;
  /** Judge models to try, in order (default design.ts's). */
  judgeModels?: ModelRef[];
  /** Kills whatever of the run is left before its scratch dirs are wiped (default reapRun). */
  reap?: (runRoot: string) => Promise<unknown>;
  /**
   * Whether the inspection may stop before the review to wait for a reviewer
   * (default true): when every reviewer who could read the change is busy or
   * paused for now and nothing else failed, it returns with `awaitingReviewer`
   * set and records no verdict. False once the wait is spent: no reviewer is
   * inconclusive, as before.
   */
  mayWait?: boolean;
  /**
   * The review taken up again after a wait: the checks done before it, kept
   * as they were and never run or recorded again. The change is taken from a
   * fresh clone at the engine's commit as always; the install runs again only
   * when the design check needs the head built.
   */
  resume?: { checks: CheckResult[]; secondOpinion?: ReviewVerdict | null };
}

class Stopped extends Error {
  constructor(signal: AbortSignal) {
    const r = signal.reason;
    super(r instanceof Error ? r.message : r ? String(r) : 'The inspection was stopped.');
  }
}

function fileLog(runRoot: string): (line: RunLogLine) => void {
  return (line) => {
    try {
      mkdirSync(runRoot, { recursive: true });
      appendFileSync(join(runRoot, 'log.jsonl'), `${JSON.stringify(line)}\n`);
    } catch {
      // the log must never stop the inspection
    }
  };
}

/**
 * Empties the run's fake home, caches and tmp (after the reap, so nothing
 * of the run is alive to write there), so what one side's code left there
 * (the agent's work, the head's checks) never reaches the next install.
 * Never throws: a folder a straggler still writes into is logged and set
 * aside (clearTree), and the install gets a fresh one. False when a folder
 * could be neither removed nor set aside, or not made again: the caller must
 * not install over it (an engine problem, never the change's).
 */
export function wipeScratch(runRoot: string, warn?: (text: string) => void): boolean {
  let ok = true;
  for (const d of SCRATCH) {
    const p = join(runRoot, d);
    if (!clearTree(p, warn)) {
      ok = false;
      continue;
    }
    try {
      mkdirSync(p, { recursive: true });
    } catch (err) {
      (warn ?? console.warn)(`palimpsest: ${p} could not be made again: ${err instanceof Error ? err.message : String(err)}`);
      ok = false;
    }
  }
  return ok;
}

/** Why an inspection could not start for want of clean scratch folders. */
export const SCRATCH_STUCK = "Not judged: the run's scratch folders (its home, caches or tmp, or its last clone) could not be emptied before the clean install, so nothing was installed over them";

/** Attributes come from the base commit (never the head's .gitattributes), and no driver, textconv or binary flag hides a line. */
function diffArgs(base: string): string[] {
  return ['-c', 'core.attributesFile=/dev/null', `--attr-source=${base}`];
}
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--text', '--no-renames'];

/**
 * Files shown to the reviewer as one line, never as bytes: images, fonts,
 * media, archives and other formats that are binary by their name. Every
 * other file is shown as text whatever git thinks of its bytes (a NUL in a
 * code file cannot hide it).
 */
export const BINARY_FILES = /\.(png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|psd|heic|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|wasm|mp3|mp4|m4a|mov|webm|ogg|wav|flac|sqlite|db|bin|exe|dll|so|dylib|a|o|class|pyc)$/i;

/** The committed change as the reviewer reads it: every changed file as text with the base's attributes, binary formats as one line each. */
async function reviewDiff(dir: string, base: string, head: string, files: ChangedFile[]): Promise<string> {
  const binary = files.filter((f) => !f.gitlink && BINARY_FILES.test(f.path)).map((f) => f.path);
  const spec = ['--', '.', ...binary.map((p) => `:(exclude,literal)${p}`)];
  let r = await engineGit(dir, [...diffArgs(base), 'diff', ...DIFF_FLAGS, base, head, ...spec]);
  // A git older than 2.40 has no --attr-source; --text alone still shows every line.
  if (r.code !== 0 && /attr-source/.test(r.stderr)) r = await engineGit(dir, ['-c', 'core.attributesFile=/dev/null', 'diff', ...DIFF_FLAGS, base, head, ...spec]);
  if (r.code !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  const lines: string[] = [];
  for (const p of binary) {
    const at = await engineGit(dir, ['cat-file', '-s', `${head}:${p}`]);
    const size = at.code === 0 ? `${at.stdout.trim()} bytes` : 'deleted';
    lines.push(`binary file changed: ${p} (${size})`);
  }
  return lines.length ? `${r.stdout}${r.stdout && !r.stdout.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n` : r.stdout;
}

/**
 * The files of `rev` that carry each of `ids` as text, from one `git grep`
 * in the ship clone (no textconv, binaries skipped). Throws when git fails.
 */
async function idHolders(dir: string, rev: string, ids: string[]): Promise<Map<string, Set<string>>> {
  const holders = new Map(ids.map((id) => [id, new Set<string>()]));
  if (!ids.length) return holders;
  const r = await engineGit(dir, ['grep', '-o', '-I', '-F', '--no-color', ...ids.flatMap((id) => ['-e', id]), rev, '--']);
  if (r.code === 1) return holders;
  if (r.code !== 0) throw new Error(`git grep failed: ${r.stderr.trim()}`);
  const prefix = `${rev}:`;
  for (const line of r.stdout.split('\n')) {
    if (!line.startsWith(prefix)) continue;
    const cut = line.lastIndexOf(':');
    holders.get(line.slice(cut + 1))?.add(line.slice(prefix.length, cut));
  }
  return holders;
}

/**
 * The names pre-check before the review (review.ts namesCheck): the ids the
 * diff quotes, looked up at the base and the head. A git failure skips it,
 * logged; it never fails the inspection on its own.
 */
async function namesPrecheck(dir: string, base: string, head: string, patch: string, note: (t: string) => void): Promise<Unfound[]> {
  try {
    const ids = [...diffIds(patch).keys()].slice(0, MAX_NAME_IDS);
    if (!ids.length) return [];
    const unfound = namesCheck(patch, await idHolders(dir, base, ids), await idHolders(dir, head, ids));
    if (unfound.length) note(`names the change relies on that were not found: ${unfound.map((u) => u.id).join(', ')}`);
    return unfound;
  } catch (err) {
    note(`the names pre-check did not run: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** The changed files of `base..head` with their gitlink flags, from `git diff --raw`. */
async function changedFiles(dir: string, base: string, head: string): Promise<ChangedFile[]> {
  const r = await engineGit(dir, ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', base, head, '--']);
  if (r.code !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  const parts = r.stdout.split('\0');
  const out: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i];
    const path = parts[i + 1];
    if (!meta.startsWith(':') || !path) continue;
    const [srcMode, dstMode] = meta.slice(1).split(' ');
    out.push({ path, gitlink: srcMode === '160000' || dstMode === '160000' });
  }
  return out;
}

/** Names a detail lists at most; the check's failingTests carries them all. */
const MAX_NAMED = 20;

function named(names: string[]): string {
  const shown = names.slice(0, MAX_NAMED).join('; ');
  return names.length > MAX_NAMED ? `${shown}; and ${names.length - MAX_NAMED} more` : shown;
}

/** Characters the note of the tests that now skip may take in a check's detail. */
const MAX_NEW_SKIP_NOTE = 1200;

/**
 * The reasons tests skip for at head that they did not skip for at the
 * baseline (`reasons`, each with how many more skip for it), and how many of
 * those count as tests still there (`credit`): only for a runner whose test
 * count leaves its skips out (pytest), never more than the skips added since
 * the baseline in all, and none when the baseline's skips are not known (a
 * baseline cached before they were counted, whose log says nothing). A skip
 * with no reason never counts.
 */
export function newSkips(r: CheckResult, was: CheckResult | undefined): { reasons: SkipReason[]; credit: number; xfails: SkipReason[] } {
  const head = r.testSkips;
  const base = was?.testSkips;
  // Without the baseline's skips, no skip is known to be new.
  if (!head || !base || !was) return { reasons: [], credit: 0, xfails: [] };
  const reasons = added(head.reasons, base.reasons).map((s) => ({ ...s, hides: hides(s, was) }));
  // An xfail is named only: pytest counts it among the tests that ran.
  const xfails = (head.xfailed ?? 0) > (base.xfailed ?? 0) ? added(head.xfails ?? [], base.xfails ?? []) : [];
  if (base.total === null || head.total === null || head.inRun || base.inRun) return { reasons, credit: 0, xfails };
  const named = reasons.reduce((n, s) => n + s.count, 0);
  return { reasons, credit: Math.max(0, Math.min(named, head.total - base.total)), xfails };
}

/** The reasons of `now` with how many more each holds than in `before`, those that hold more. */
function added(now: SkipReason[], before: SkipReason[]): SkipReason[] {
  const had = new Map(before.map((s) => [s.why, s.count]));
  const out: SkipReason[] = [];
  for (const s of now) {
    const more = s.count - (had.get(s.why) ?? 0);
    if (more > 0) out.push({ ...s, count: more });
  }
  return out;
}

/**
 * Whether a new skip hides a test that failed at the baseline `was`: by the
 * test's name (node), or by its file when pytest names only where the skip
 * was called. `unknown` when the baseline failed without naming what.
 */
function hides(s: SkipReason, was: CheckResult): NonNullable<SkipReason['hides']> {
  if (was.status !== 'fail') return 'passed';
  const failedAt = was.testSkips?.failedAt;
  const known = failedAt?.length ? failedAt : was.failingTests?.length ? was.failingTests : null;
  if (!known) return 'unknown';
  const failed = new Set(known);
  const files = new Set(known.map((n) => n.split('::')[0]));
  const hit = s.where.some((w) => failed.has(w) || files.has(w.replace(/:\d+$/, '').split('::')[0]));
  return hit ? 'failed' : 'passed';
}

const HIDES: Record<NonNullable<SkipReason['hides']>, string> = {
  failed: 'hides a test that failed before',
  passed: 'hides a test that passed before',
  unknown: 'may hide a test that failed before',
};

/** What a new skip hides, in words, or nothing for an untagged one (an xfail). */
export function hidesText(s: SkipReason): string {
  return s.hides ? HIDES[s.hides] : '';
}

/** "N tests now skip (reasons named)" (or xfail), then each reason with how many, where and what it hides, in a bounded line. */
function skipNote(reasons: SkipReason[], verb: 'skip' | 'xfail'): string {
  const n = reasons.reduce((s, x) => s + x.count, 0);
  let text = `${n === 1 ? `1 test now ${verb}s` : `${n} tests now ${verb}`} (reasons named):`;
  let shown = 0;
  for (const s of reasons) {
    const tail = [s.where.join(', '), hidesText(s)].filter(Boolean).join('; ');
    const part = ` ${s.why} (${s.count}${tail ? `: ${tail}` : ''});`;
    if (text.length + part.length > MAX_NEW_SKIP_NOTE) break;
    text += part;
    shown++;
  }
  text = text.replace(/;$/, '.');
  return shown < reasons.length ? `${text.replace(/[:.;]$/, '')}; and ${reasons.length - shown} more reasons, in the test log.` : text;
}

/**
 * Fewer tests at head than ran at the baseline, once each test that now
 * skips with a reason (newSkips' credit) is counted as still there. A test
 * deleted, renamed away, or skipped with no reason still disappears.
 */
export function testsDisappeared(r: CheckResult, was: CheckResult | undefined): boolean {
  if (r.testsRun === null || typeof was?.testsRun !== 'number') return false;
  return r.testsRun + newSkips(r, was).credit < was.testsRun;
}

/** Bytes of a baseline's test log read for its skips at most. */
const MAX_SKIP_LOG_BYTES = 8 * 1024 * 1024;

/**
 * A baseline test check cached before skips were counted, with its skips
 * read from the test log it left (`logPath`, the engine's own file). Left as
 * it was when it has them, or when the log is gone or names no runner.
 */
export function withLoggedSkips(was: CheckResult): CheckResult {
  if (was.name !== 'test' || was.testSkips || !was.logPath) return was;
  try {
    if (statSync(was.logPath).size > MAX_SKIP_LOG_BYTES) return was;
    const skips = parseTestSkips(readFileSync(was.logPath, 'utf8'));
    return skips.total === null ? was : { ...was, testSkips: skips };
  } catch {
    return was;
  }
}

/**
 * The test check at head read against the baseline's (`was`, absent when
 * there is no baseline). Tests that ran before and no longer run fail it,
 * whatever the exit code says; a test that now skips with a reason still
 * runs for this count, and the detail and `newSkips` name each such reason
 * for the reviewer. A test that fails at head and not at base
 * fails it and is named, even when the base failed too. When every test
 * failing at head failed at base, it is `preexisting`. A baseline cached
 * before failing tests were named cannot be compared by name: a failure at
 * both is read as preexisting, as it was, and the detail says so.
 */
export function compareTestCheck(head: CheckResult, was: CheckResult | undefined): CheckResult {
  const cut = (detail: string) => detail.slice(0, 4000);
  const skips = newSkips(head, was);
  const notes = [...(skips.reasons.length ? [skipNote(skips.reasons, 'skip')] : []), ...(skips.xfails.length ? [skipNote(skips.xfails, 'xfail')] : [])];
  let r: CheckResult = notes.length
    ? { ...head, ...(skips.reasons.length ? { newSkips: skips.reasons } : {}), ...(skips.xfails.length ? { newXfails: skips.xfails } : {}), detail: cut(`${notes.join(' ')} ${head.detail}`) }
    : head;
  if (testsDisappeared(head, was)) {
    const now = skips.credit ? `${r.testsRun} after, and ${skips.credit} now skip` : `${r.testsRun} after`;
    return { ...r, status: 'fail', detail: cut(`${was!.testsRun} tests ran before the change, ${now}: tests disappeared. ${r.detail}`) };
  }
  // Fewer ran, made up by skips with a reason: only a Claude review may let it ship (skipsReviewed).
  const short = typeof was?.testsRun === 'number' && r.testsRun !== null ? was.testsRun - r.testsRun : 0;
  if (short > 0) r = { ...r, coveredBySkips: short };
  if (r.status !== 'fail') return r;
  if (!was) return sandboxRefusedOnly(r, r.failingTests ?? []);
  const baseNames = failingIds(was);
  const headNames = failingIds(r);
  // Names on both sides, and a head that names what failed: compare them. The head passes as
  // preexisting only when every test failing at head failed at the baseline too.
  if (baseNames && headNames && headNames.length) {
    const old = new Set(baseNames);
    const fresh = headNames.filter((n) => !old.has(n));
    if (fresh.length) {
      const lead = fresh.length === 1 ? '1 test fails after the change that passed before' : `${fresh.length} tests fail after the change that passed before`;
      return sandboxRefusedOnly({ ...r, status: 'fail', detail: cut(`${lead}: ${named(fresh)}. ${r.detail}`) }, fresh);
    }
    if (was.status !== 'fail') return sandboxRefusedOnly(r, headNames);
    const now = new Set(headNames);
    const fixed = baseNames.filter((n) => !now.has(n)).length;
    return { ...r, status: 'preexisting', detail: cut(`No new failures: the same ${headNames.length} tests fail before the change, ${fixed} now pass. ${r.detail}`) };
  }
  if (was.status !== 'fail') return sandboxRefusedOnly(r, headNames ?? []);
  // No names to compare: more failures by the runners' own counts is still a new failure.
  const headCount = failedCountOf(r);
  const baseCount = failedCountOf(was);
  if (headCount !== null && baseCount !== null && headCount > baseCount) {
    const side = !baseNames && !headNames?.length ? 'either side' : !baseNames ? 'the baseline' : 'the change';
    return { ...r, status: 'fail', detail: cut(`${headCount} tests fail after the change, ${baseCount} before. The failing tests could not be named on ${side}, so the counts decide. ${r.detail}`) };
  }
  const why = !baseNames
    ? 'The baseline names no failing tests, so a new failure cannot be told from an old one: the check is read by its exit code alone. '
    : 'The run named no failing tests, so a new failure cannot be told from an old one: the check is read by its exit code alone. ';
  return { ...r, status: 'preexisting', detail: cut(`Failing before the change too. ${why}${r.detail}`) };
}

/** Bytes of a test log read again for its failing tests at most. */
const MAX_FAIL_LOG_BYTES = 8 * 1024 * 1024;

/** The output a test check left in its own log file (the engine's), or null when it is gone or too big. */
function loggedOutput(c: CheckResult): string | null {
  if (!c.logPath) return null;
  try {
    if (statSync(c.logPath).size > MAX_FAIL_LOG_BYTES) return null;
    return readFileSync(c.logPath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The ids of the tests a test check saw fail, or null when they cannot be
 * read. A check that passed failed none. A failed one names them in
 * `failingTests` (node --test, pytest, vitest, jest, go, cargo); a baseline
 * cached before pytest's were kept there has them in its skips' `failedAt`,
 * or in the log it left. A failed check that names none cannot be read.
 */
export function failingIds(c: CheckResult): string[] | null {
  if (c.status !== 'fail') return c.failingTests ?? [];
  if (c.failingTests?.length) return c.failingTests;
  if (c.testSkips?.failedAt?.length) return c.testSkips.failedAt;
  const log = loggedOutput(c);
  if (log !== null) {
    const ids = parseFailingTests(log);
    if (ids.length) return ids;
  }
  return null;
}

/** How many tests a test check's runner said failed: kept on the check, else read from its log; null when neither says. */
function failedCountOf(c: CheckResult): number | null {
  if (typeof c.failedCount === 'number') return c.failedCount;
  const log = loggedOutput(c);
  return log === null ? null : parseFailedCount(log);
}

/**
 * The review check once the test check's skips are weighed: a test check
 * that met the baseline's count only by tests that now skip with a reason
 * (`coveredBySkips`) ships only past a Claude review, so an approval by a
 * local model fails it, saying so. Any other review stands as it was.
 */
export function skipsReviewed(review: CheckResult, checks: CheckResult[], model: ModelRef | null): CheckResult {
  const t = checks.find((c) => c.name === 'test');
  if (review.status !== 'pass' || !t?.coveredBySkips || claudeReviewed(model)) return review;
  const n = t.coveredBySkips;
  const lead = `Skips need a Claude review: the test check reaches the baseline's count only because ${n === 1 ? '1 test now skips' : `${n} tests now skip`} with a reason, and a local model reviewed it.`;
  return { ...review, status: 'fail', detail: `${lead} ${review.detail}`.slice(0, 4000) };
}

/**
 * The tests failing at head that did not fail at the baseline, by name: what
 * compareTestCheck fails the check on. Empty when there is nothing to compare
 * by name (no baseline, a baseline cached without names, a head that names
 * no failure) or when tests disappeared, which no re-run can excuse.
 */
export function newFailures(r: CheckResult, was: CheckResult | undefined): string[] {
  if (r.status !== 'fail' || !was) return [];
  const base = failingIds(was);
  const head = failingIds(r);
  if (!base || !head?.length) return [];
  if (testsDisappeared(r, was)) return [];
  const old = new Set(base);
  return head.filter((n) => !old.has(n));
}

/**
 * A failure named by a file rather than a test: the runner reports a test file
 * that crashed, exited or would not load by its path. It is never called flaky.
 */
const PATH_NAME = /[\\/]|\.(?:[cm]?[jt]sx?|py)$/;

/**
 * Why the new failures `fresh` cannot be called flaky, or null when each may
 * be: a test that passed at the baseline by name (so a test the change adds
 * or renames never is), and no file-level failure. A baseline cached before
 * passing names were kept clears nothing.
 */
export function notClearable(fresh: string[], was: CheckResult): string | null {
  if (!fresh.length) return 'no new failure is named';
  if (fresh.some((n) => PATH_NAME.test(n) && !/::| > /.test(n))) return 'a test file failed as a whole';
  if (!was.passingTests) return 'the baseline does not name the tests that passed';
  const passed = new Set(was.passingTests);
  if (!fresh.every((n) => passed.has(n))) return 'a failing test did not pass before the change';
  return null;
}

/** Changed files that are tests, test helpers, mocks, fixtures or test config, or the package manifest that runs them. Any case. */
const TEST_FILE = [
  /(?:^|\/)(?:tests?|__tests__|__mocks__|spec|specs|e2e|integration|fixtures|testing)\//i,
  /\.(?:test|spec)\.[^/]+$/i,
  /[-_]test\.[^/]+$/i,
  /(?:^|\/)test-[^/]*$/i,
  /(?:^|\/)test\.[cm]?[jt]s$/i,
  /(?:^|\/)package\.json$/i,
  /(?:^|\/)(?:vitest|jest|vite|playwright|karma|ava)\.config\.[^/]+$/i,
  /(?:^|\/)(?:jest\.setup\.[^/]+|\.mocharc[^/]*|\.taprc|pytest\.ini|conftest\.py|tox\.ini|tsconfig[^/]*\.json)$/i,
];

/**
 * The files a test script loads before the tests with `--import`, `--require`
 * or `-r`, as repo paths. A bare package name (`tsx`) is not a file of the repo.
 */
function preloads(script: string | null): Set<string> {
  const out = new Set<string>();
  if (!script) return out;
  for (const m of script.matchAll(/(?:^|\s)(?:--import|--require|-r)(?:=|\s+)(['"]?)([^\s'"]+)\1/g)) {
    const p = m[2];
    if (!/^\.{0,2}\//.test(p) && !p.includes('/') && !/\.[a-z]+$/i.test(p)) continue;
    out.add(posix.normalize(p).replace(/^\.\//, ''));
  }
  return out;
}

/**
 * The changed files (`paths`) that touch the tests or how they run, including
 * any file the head's test script (`testScript`) preloads; a failure then is
 * never called flaky.
 */
export function touchedTestFiles(paths: string[], testScript: string | null = null): string[] {
  const pre = preloads(testScript);
  return paths.filter((p) => pre.has(p) || TEST_FILE.some((re) => re.test(p)));
}

type GitRun = (dir: string, args: string[]) => Promise<{ code: number; stderr: string }>;

/**
 * Removes from `dir` the files and directories the first test run left that
 * git neither tracks nor ignores, so nothing it wrote can make the re-run
 * pass. Ignored files stay (never `-x`), and so do installed dependencies
 * (node_modules, .venv, venv, target) even where no .gitignore names them.
 * False when git could not clean, and then there is no re-run.
 */
export async function cleanForRerun(dir: string, run: GitRun = engineGit): Promise<boolean> {
  const keep = ['node_modules', '.venv', 'venv', 'target'].flatMap((p) => ['-e', p]);
  try {
    return (await run(dir, ['clean', '-fdq', ...keep])).code === 0;
  } catch {
    return false;
  }
}

/**
 * Whether the whole suite run again (`rerun`) clears the new failures
 * `fresh` of the head's first run (`r`) as flaky. The re-run must have
 * answered and run at least as many tests as the first run; each new failure
 * must be seen passing by name and none failing; anything else it names
 * failing must have failed at the baseline (`was`) too. When the new
 * failures were the first run's only ones, the re-run must have passed
 * outright, so an exit no test was named for is never excused. A test that
 * fails twice is a failure.
 */
export function rerunClears(fresh: string[], was: CheckResult, r: CheckResult, rerun: CheckResult): boolean {
  if (!fresh.length || rerun.inconclusive) return false;
  if (rerun.testsRun === null || r.testsRun === null || rerun.testsRun < r.testsRun) return false;
  const failing = rerun.failingTests ?? [];
  if (rerun.status !== 'pass' && !failing.length) return false;
  const old = new Set(failingIds(was) ?? []);
  if (!failing.every((n) => old.has(n))) return false;
  const out = new Set(fresh);
  const othersFailed = (r.failingTests ?? []).some((n) => !out.has(n));
  if (!othersFailed && rerun.status !== 'pass') return false;
  const seen = new Set(rerun.passingTests ?? []);
  return fresh.every((n) => seen.has(n));
}

/**
 * The head's test check once its `flaky` tests, new failures that passed
 * when the suite ran again, are taken out of its failures and named in its
 * detail and its flakyTests. With no other failure it is a pass; with old
 * failures left it is read against the baseline as before (preexisting).
 */
export function markFlaky(r: CheckResult, was: CheckResult | undefined, flaky: string[]): CheckResult {
  const out = new Set(flaky);
  const left = (r.failingTests ?? []).filter((n) => !out.has(n));
  const lead = flaky.length === 1 ? '1 test failed once and passed when run again' : `${flaky.length} tests failed once and passed when run again`;
  const note = `${lead} (flaky: passed on a second run): ${named(flaky)}.`;
  if (!left.length) return { ...r, status: 'pass', failingTests: [], flakyTests: flaky, detail: `${note} The first run: ${r.detail}`.slice(0, 4000) };
  const rest = compareTestCheck({ ...r, failingTests: left }, was);
  return { ...rest, flakyTests: flaky, detail: `${note} ${rest.detail}`.slice(0, 4000) };
}

/**
 * The head's test check read against the baseline. When it fails on at most
 * MAX_RERUN new failures that each passed at the baseline, and the change
 * touches no test file, test config or package.json, the whole test command
 * runs once more under the same time cap, so a failure that depends on the
 * order tests run in shows again. The baseline is never run again. When the
 * re-run clears every new failure (rerunClears), the check is read without
 * them (markFlaky); otherwise it stands as compareTestCheck read it.
 */
async function testCheckWithRerun(ctx: RunContext, command: string, r: CheckResult, was: CheckResult | undefined, capMs: number, changed: string[], log: (line: RunLogLine) => void, note: (text: string) => void): Promise<CheckResult> {
  const c = compareTestCheck(r, was);
  if (c.status !== 'fail' || c.inconclusive || !was) return c;
  const fresh = newFailures(r, was);
  if (!fresh.length || fresh.length > MAX_RERUN) return c;
  const why = notClearable(fresh, was);
  if (why) {
    note(`the new test failures are not run again: ${why}`);
    return c;
  }
  const touched = touchedTestFiles(changed, testScriptIn(ctx.dir));
  if (touched.length) {
    note(`the new test failures are not run again: the change touches ${named(touched)}`);
    return { ...c, detail: `Not run again to check for a flaky test: the change touches the tests or how they run (${named(touched)}). ${c.detail}`.slice(0, 4000) };
  }
  if (!(await cleanForRerun(ctx.dir))) {
    note('the new test failures are not run again: the files the first run left could not be cleared');
    return c;
  }
  if (ctx.signal.aborted) return c;
  note(`${fresh.length === 1 ? '1 new test failure' : `${fresh.length} new test failures`}, the whole suite run once more: ${named(fresh)}`);
  const rerun = await runCheck(ctx, 'test', command, log, { capMs, logName: 'test-rerun', keepPassing: true });
  if (ctx.signal.aborted) return c;
  if (!rerunClears(fresh, was, r, rerun)) {
    note('the new test failures were not cleared when the suite ran again');
    return c;
  }
  note(`flaky: passed on a second run: ${named(fresh)}`);
  return markFlaky(r, was, fresh);
}

/**
 * A failing test check whose `counted` failures (the ones that fail it) all
 * carry the tool sandbox's refusal of a nested sandbox-exec or /bin/ps
 * (checks.ts parseSandboxRefused): the city could not run them, so the check
 * is inconclusive, never the firm's failure. One counted failure of any
 * other kind, or none named at all, leaves the check failed as it was.
 */
function sandboxRefusedOnly(c: CheckResult, counted: string[]): CheckResult {
  if (c.inconclusive || !counted.length) return c;
  const refused = new Set(c.sandboxRefused ?? []);
  if (!counted.every((n) => refused.has(n))) return c;
  const which = counted.length === 1 ? '1 failing test starts its' : `${counted.length} failing tests start their`;
  const names = c.detail.includes(named(counted)) ? '' : `: ${named(counted)}`;
  const lead = `Not judged: ${which} own sandbox-exec or /bin/ps, which the inspection's sandbox refuses${names}.`;
  return { ...c, status: 'fail', inconclusive: 'nested sandbox', detail: `${lead} ${c.detail}`.slice(0, 4000) };
}

/**
 * Inspects `run`'s committed change under its work `lease` (Task 13 calls it
 * in the `inspecting` stage with the egress set to allow nothing). Rejects,
 * recording no verdict, when the lease aborts.
 */
export async function inspect(run: Run, job: Job, repo: Repo, diff: RunDiff, lease: Lease, ictx: InspectContext = {}): Promise<Inspection> {
  const runRoot = join(paths().runs, run.id);
  const dir = run.dir ?? join(runRoot, 'repo');
  const log = ictx.log ?? fileLog(runRoot);
  const signal = lease.signal;
  const egress = ictx.egress ?? undefined;
  const ctx: RunContext = { runId: run.id, runRoot, dir, log, signal, ...(egress ? { egress } : {}) };
  const note = (text: string) => log({ at: new Date().toISOString(), kind: 'engine', text: `[inspection] ${text}` });
  const halt = () => {
    if (signal.aborted) throw new Stopped(signal);
  };
  const checks: CheckResult[] = [];
  const done = (c: CheckResult) => {
    checks.push(c);
    record('check.done', { runId: run.id, jobId: job.id, check: c });
  };
  let cost = 0;
  let reviewer: { agentId: string | null; firmId: string | null; model: ModelRef | null } = { agentId: null, firmId: null, model: null };
  let design: Inspection['design'] = null;
  let designTooLarge = false;
  let designUnrun = false;
  const resumed = ictx.resume ?? null;
  halt();

  // 0. Exactly the committed change, in a fresh engine clone at headSha (ruling 20). Nothing the
  //    agent left in its run dir (ignored files, installed tools, build output) is run or served.
  const base = run.baseSha;
  const head = run.headSha;
  let patch = '';
  let files: ChangedFile[] = [];
  let moved: string | null = null;
  let ship = '';
  // Scratch the engine could not empty: the inspection is inconclusive (the engine's problem), never run over it.
  let stuck: string | null = null;
  if (!base || !head) moved = 'The run has no committed change to inspect.';
  else {
    // The agent's processes are gone and its scratch dirs (fake home, caches, tmp) are emptied before the clean install.
    await (ictx.reap ?? reapRun)(runRoot);
    halt();
    if (!wipeScratch(runRoot, note)) stuck = SCRATCH_STUCK;
    try {
      if (!stuck) ship = await createShipDir(repo, run.id, dir, run.branch, head);
    } catch (err) {
      halt();
      if (err instanceof CleanupError) stuck = `${SCRATCH_STUCK} (${err.message})`;
      else moved = `The change could not be taken from the engine's commit: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (ship) {
      files = await changedFiles(ship, base, head);
      patch = await reviewDiff(ship, base, head, files);
      if (diff.files.length && diff.files.slice().sort().join('\0') !== files.map((f) => f.path).sort().join('\0')) {
        note('the diff the runner kept differs from the commit; the commit is what is inspected');
      }
    }
  }
  halt();
  const headCtx: RunContext = { ...ctx, dir: ship || dir };

  if (moved) {
    // Nothing that does not match the commit is run or reviewed.
    done(check('scope', 'fail', moved));
  } else if (stuck) {
    // No verdict either way: nothing is installed, run or reviewed over the old scratch.
    note(stuck);
    done({ ...check('install', 'fail', `${stuck}.`), inconclusive: 'refused' });
  } else if (resumed) {
    // The checks ran before the wait for a reviewer: kept as they were, never run or recorded again.
    checks.push(...resumed.checks);
    note('the review is taken up again; the checks done before the wait stand');
  } else {
    // 1. A clean install in the fresh clone.
    let installFailed = false;
    if (repo.checks?.install) {
      const install = await (ictx.installDeps ?? defaultInstallDeps)(headCtx, repo);
      egress?.setStage('checks', []);
      halt();
      done(needsReinstall(files.map((f) => f.path)) ? { ...install, detail: `${install.detail} (the change touches dependencies)`.slice(0, 4000) } : install);
      installFailed = install.status === 'fail';
    }

    // 2. The repo's checks after the change, against the baseline.
    const before = cachedBaseline(repo.fullName, base as string);
    if (!before) note('no baseline at the base commit: a failing check cannot be called preexisting');
    // Each check's time cap is sized from the repo's own baseline (checks.ts checkCapMs): at the base, else the newest.
    const sizer = before ?? latestBaseline(repo.fullName);
    for (const name of CHECK_ORDER) {
      const command = repo.checks?.[name] ?? null;
      if (!command) {
        done(check(name, 'skipped', `No ${name} command: skipped, never counted as a pass.`));
        continue;
      }
      if (installFailed) {
        done(check(name, 'fail', 'Not run: the install failed.'));
        continue;
      }
      const capMs = checkCapMs(name, sizer);
      const r = await runCheck(headCtx, name, command, log, { capMs });
      halt();
      const was = before?.find((b) => b.name === name);
      if (name === 'test') {
        // A baseline cached before skips were counted reads them from its own test log.
        const t = await testCheckWithRerun(headCtx, command, r, was && withLoggedSkips(was), capMs, files.filter((f) => !f.gitlink).map((f) => f.path), log, note);
        halt();
        done(t);
      }
      // A lint or type check failing at both is told apart by its findings (ci.ts compareLoggedCheck).
      else if (r.status === 'fail' && was?.status === 'fail' && !r.inconclusive && (name === 'lint' || name === 'typecheck')) done(compareLoggedCheck(r, was, headCtx.dir));
      else if (r.status === 'fail' && was?.status === 'fail') done({ ...r, status: 'preexisting', detail: `Failing before the change too. ${r.detail}`.slice(0, 4000) });
      else done(r);
    }

    // 2b. The build Vercel runs, when the repo deploys there and the change touches how it builds.
    let plan: DeployPlan | null = null;
    try {
      plan = await deployPlan(ship, base as string, head as string, files.filter((f) => !f.gitlink).map((f) => f.path), repo.fullName);
    } catch (err) {
      halt();
      note(`the deploy check could not tell whether it was needed: ${err instanceof Error ? err.message : String(err)}`);
    }
    halt();
    if (plan) {
      if (installFailed) done(check('deploy', 'fail', 'Not run: the install failed.'));
      else {
        note(`the change touches ${plan.why}, and the repo deploys to Vercel: its build runs as Vercel runs it`);
        done(await deployCheck(headCtx, run, repo, plan, checkCapMs('build', sizer), ictx, egress));
        halt();
      }
    }

    // 2c. The lint, format and test steps of the repo's CI workflows at the base (ci.ts), each against the
    //     same step at the baseline. Only a new failure fails one.
    const steps = cachedCiSteps(repo.fullName, base as string);
    if (steps === null) note('the CI workflows at the base were not read: no CI step is run');
    for (const [i, step] of (steps ?? []).entries()) {
      const was = before?.find((b) => b.name === 'ci' && b.ciStep?.id === step.id);
      if (!was) {
        note(`CI step ${step.id} is not run: the baseline has no result for it`);
        continue;
      }
      if (was.ciStep?.missing) {
        done({ ...check('ci', 'skipped', `CI step ${step.id} (${step.workflow}) is not run: ${step.tool} is not installed where the checks run.`), ciStep: was.ciStep });
        continue;
      }
      if (installFailed) {
        done({ ...check('ci', 'fail', `CI step ${step.id} not run: the install failed.`), ciStep: was.ciStep });
        continue;
      }
      const r = await runCiStep(headCtx, step, i, ciCapMs(was), log);
      halt();
      done(compareCiStep(r, was));
    }

    // 3. Scope.
    done(scopeCheck(files, job.scope));
  }
  halt();

  // 4. The review, by another firm, of the committed diff. A failed check already fails the
  //    inspection, so no review call is spent on it; scope and design alone still get one.
  const checkFailed = checks.some((c) => CHECK_NAMES.has(c.name) && c.status === 'fail');
  if (!moved && !stuck && !checkFailed) {
    const unfound = await namesPrecheck(ship, base as string, head as string, patch, note);
    halt();
    // A push-mode repo merges only past a Claude review, so it asks for one first (ship.ts).
    // The reviewer may read the head checkout the checks ran in (a Claude reviewer does, read-only; claude.ts).
    // A test check that passes on its skips needs a Claude review too (skipsReviewed).
    const onSkips = checks.some((c) => c.name === 'test' && !!c.coveredBySkips);
    // A local reviewer's refusal of an otherwise green change goes to a Claude reviewer first (review.ts reviewChange);
    // a review taken up after waiting for that second opinion asks only the Claude reviewer.
    const second = resumed?.secondOpinion ?? null;
    // A graduate of the Institute works in its sheltered lane (Dec 2): only a Claude reviewer reads its change.
    const worker = storedAgent(run.agentId);
    const claudeOnly = !!worker && isGraduateAgent(worker);
    const rv = await reviewChange(run, job, patch, checks.slice(), lease, { unfound, preferClaude: repo.pushMode || onSkips, dir: ship, second, claudeOnly });
    halt();
    // Every reviewer who could read it was busy or paused for now, and nothing else failed: no verdict yet.
    // The runner parks the run with these checks and takes the review up once a reviewer is free.
    if (rv.waitFor && ictx.mayWait !== false && !checks.some((c) => c.status === 'fail')) {
      note(`no reviewer is free yet; the change waits for one. ${rv.waitFor}`);
      return {
        id: '',
        runId: run.id,
        jobId: job.id,
        repo: repo.fullName,
        reviewerAgentId: null,
        reviewerFirmId: null,
        reviewerModel: null,
        checks,
        passed: false,
        pushable: false,
        design: null,
        cost: Math.round((cost + rv.credits) * 1e6) / 1e6,
        at: new Date().toISOString(),
        inconclusive: null,
        awaitingReviewer: { reason: rv.waitFor, reviewChars: patch.length, ...(rv.secondOpinion ? { secondOpinion: rv.secondOpinion } : {}) },
      };
    }
    cost += rv.credits;
    reviewer = { agentId: rv.reviewerAgentId, firmId: rv.reviewerFirmId, model: rv.reviewerModel };
    done(skipsReviewed(rv.result, checks, rv.reviewerModel));
  } else if (checkFailed) note('a check failed: no review call is made');

  // 5. The design check, for a UI change. A head that did not build cannot be shown, so it is not judged.
  if (!moved && !stuck && files.some((f) => !f.gitlink && UI_FILES.test(f.path))) {
    if (statusOf(checks, 'build') === 'fail') {
      design = { before: null, after: 0, diffOnly: false, shots: [] };
      done(check('design', 'fail', 'Not judged: the change does not build, so it cannot be shown.'));
    } else if (resumed && repo.checks?.install && !(await reinstalled(headCtx, repo, ictx, egress))) {
      // The fresh clone has no dependencies; without them the head cannot be shown. The city's step, never the firm's.
      halt();
      design = { before: null, after: 0, diffOnly: false, shots: [] };
      designUnrun = true;
      done(check('design', 'fail', 'Not judged: the install before the design check failed when the review was taken up again.'));
    } else {
      // A resumed review's fresh clone was never built: the design check builds it.
      const d = await designCheck(headCtx, run, repo, files, patch.slice(0, MAX_JUDGE_DIFF), lease, ictx, !resumed && statusOf(checks, 'build') === 'pass');
      halt();
      cost += d.credits;
      design = d.design;
      designTooLarge = !!d.tooLarge;
      done(d.result);
    }
  }

  const passed = canOpenPR(checks);
  // Only the review failed, and no reviewer read the change: the city's limit, not the agent's failure.
  // So is a design judge that may not have read the change (its prompt filled the context), and so is a
  // check that never answered (out of its time cap, or refused): a verdict needs a check that really failed.
  const failing = checks.filter((c) => c.status === 'fail');
  const unread = (c: CheckResult) => (c.name === 'review' && reviewer.agentId === null) || (c.name === 'design' && (designTooLarge || designUnrun));
  const silent = (c: CheckResult) => unread(c) || unanswered(c);
  const inconclusive =
    !passed && failing.length > 0 && failing.every(silent)
      ? failing.map((c) => (unanswered(c) ? `${unansweredWhy(c)}: ${c.detail}` : c.detail)).join(' ').slice(0, 600)
      : null;
  const inspection: Inspection = {
    id: `insp-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    runId: run.id,
    jobId: job.id,
    repo: repo.fullName,
    reviewerAgentId: reviewer.agentId,
    reviewerFirmId: reviewer.firmId,
    reviewerModel: reviewer.model,
    checks,
    passed,
    pushable: passed && canPush(checks),
    design,
    cost: Math.round(cost * 1e6) / 1e6,
    at: new Date().toISOString(),
    inconclusive,
  };
  recordVerdict(inspection, job);
  note(inspectionSummary(inspection));
  if (!inconclusive) strike(repo.fullName, passed, run.id);
  return inspection;
}

// ---------------------------------------------------------------- the deploy check (Dec 1)

/** What the deploy check runs, and what in the change asked for it. */
export interface DeployPlan {
  build: DeployBuild;
  why: string;
}

/** A file of `rev` in the clone as text, or null when it is not there (or too big to be a manifest). */
async function showAt(dir: string, rev: string, path: string): Promise<string | null> {
  const r = await engineGit(dir, ['show', `${rev}:${path}`]);
  return r.code === 0 && r.stdout.length <= 1024 * 1024 ? r.stdout : null;
}

/** The root entries of `rev` in the clone. */
async function rootNames(dir: string, rev: string): Promise<string[]> {
  const r = await engineGit(dir, ['ls-tree', '-z', '--name-only', rev]);
  if (r.code !== 0) throw new Error(`git ls-tree failed: ${r.stderr.trim()}`);
  return r.stdout.split('\0').filter(Boolean);
}

/**
 * Whether the change needs the deploy check, and what it runs: the repo
 * deploys to Vercel (its head has vercel.json, .vercel/ or .vercelignore, or
 * GitHub lists Vercel deployments on it), Vercel builds something (a
 * buildCommand in vercel.json, or a build script in package.json), and the
 * change touches package.json's scripts, vercel.json, .vercelignore or a
 * file the build names (deploy.ts touchesDeploy). Null otherwise.
 */
export async function deployPlan(dir: string, base: string, head: string, changed: string[], fullName: string): Promise<DeployPlan | null> {
  if (!changed.length) return null;
  const names = await rootNames(dir, head);
  const headPkg = names.includes('package.json') ? await showAt(dir, head, 'package.json') : null;
  const headVercel = names.includes('vercel.json') ? await showAt(dir, head, 'vercel.json') : null;
  const build = deployBuild(names, headPkg, headVercel);
  if (!build) return null;
  const baseNames = await rootNames(dir, base);
  const basePkg = baseNames.includes('package.json') ? await showAt(dir, base, 'package.json') : null;
  const baseVercel = baseNames.includes('vercel.json') ? await showAt(dir, base, 'vercel.json') : null;
  const baseBuild = deployBuild(baseNames, basePkg, baseVercel);
  const headScripts = scriptsOf(headPkg);
  const baseScripts = scriptsOf(basePkg);
  const why = touchesDeploy(
    changed,
    { scripts: baseScripts, named: baseBuild ? namedPaths(baseBuild.command, baseScripts) : [] },
    { scripts: headScripts, named: namedPaths(build.command, headScripts) },
  );
  if (!why) return null;
  // GitHub is asked last, and only about a change that touches how the repo builds.
  if (!vercelSignals(names) && !(await deploysViaGitHub(fullName))) return null;
  return { build, why };
}

/** The most time matching a .vercelignore against a repo's files may take in all; past it the deploy check is not judged. */
export const IGNORE_BUDGET_MS = 2000;
/** The match hands the event loop back after this many files, or this long, whichever comes first. */
const YIELD_FILES = 200;
const YIELD_MS = 20;
/** Why the deploy check was not judged when the match ran past its budget. */
export const TOO_SLOW = '.vercelignore takes too long to read';

/**
 * The paths .vercelignore's `patterns` leave out, read once (compileIgnore)
 * and matched in slices: the engine's event loop is handed back every
 * YIELD_FILES files or YIELD_MS, so it is never held long, and the match
 * time in all is held to `budgetMs`. Throws TOO_SLOW past the budget, or the
 * bounds' reason for patterns past them.
 */
export async function ignoredPaths(paths: readonly string[], patterns: readonly string[], o: { budgetMs?: number } = {}): Promise<string[]> {
  const ignored = compileIgnore(patterns);
  const budget = o.budgetMs ?? IGNORE_BUDGET_MS;
  const out: string[] = [];
  let spent = 0;
  let since = 0;
  let sliceStart = performance.now();
  for (const p of paths) {
    if (++since >= YIELD_FILES || performance.now() - sliceStart >= YIELD_MS) {
      spent += performance.now() - sliceStart;
      if (spent > budget) throw new Error(TOO_SLOW);
      await new Promise<void>((r) => setImmediate(r));
      since = 0;
      sliceStart = performance.now();
    }
    if (ignored(p)) out.push(p);
  }
  if (spent + performance.now() - sliceStart > budget) throw new Error(TOO_SLOW);
  return out;
}

/**
 * Removes from the scratch copy at `dir` every tracked file the head's
 * .vercelignore leaves out of an upload, as Vercel never sees them. Returns
 * the paths removed. A .vercelignore that is not a regular file is not read.
 * A nested repo (a gitlink) and anything that is not a plain file or link
 * are left as they are, and a file that cannot be removed is passed over.
 * Throws when the patterns are past what the city reads (deploy.ts
 * ignoreProblem), the match runs past its budget (ignoredPaths) or git
 * cannot list the files; the check is then not judged.
 */
export async function dropIgnored(dir: string, o: { budgetMs?: number } = {}): Promise<string[]> {
  let text: string | null = null;
  try {
    const st = lstatSync(join(dir, '.vercelignore'));
    if (st.isFile() && st.size <= 1024 * 1024) text = readFileSync(join(dir, '.vercelignore'), 'utf8');
  } catch {
    text = null;
  }
  const patterns = parseIgnore(text);
  if (!patterns.length) return [];
  // Checked before git is asked anything.
  compileIgnore(patterns);
  // With its mode, so a gitlink (160000) is known and left alone.
  const ls = await engineGit(dir, ['ls-files', '-z', '-s']);
  if (ls.code !== 0) throw new Error(`git ls-files failed: ${ls.stderr.trim()}`);
  const files: string[] = [];
  for (const entry of ls.stdout.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    if (tab < 0 || entry.slice(0, entry.indexOf(' ')) === '160000') continue;
    files.push(entry.slice(tab + 1));
  }
  const gone: string[] = [];
  for (const p of await ignoredPaths(files, patterns, o)) {
    try {
      const st = lstatSync(join(dir, p));
      if (!st.isFile() && !st.isSymbolicLink()) continue;
      rmSync(join(dir, p), { force: true });
      gone.push(p);
    } catch {
      // gone already, or not removable: the build runs on what is there
    }
  }
  return gone;
}

/** The first line of a check's log that names an error ("Error: Cannot find module ..."), cut short; null when none does. */
export function firstError(logPath: string | null): string | null {
  if (!logPath) return null;
  let text = '';
  try {
    text = readFileSync(logPath, 'utf8');
  } catch {
    return null;
  }
  const line = text
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /\b(?:Error|Cannot find module|ERR!|not found|failed to compile)\b/i.test(l) && !l.startsWith('$ '));
  return line ? line.slice(0, 300) : null;
}

/** A path list for a detail line: the first few, and how many more. */
function fewPaths(paths: string[], n = 5): string {
  const shown = paths.slice(0, n).join(', ');
  return paths.length > n ? `${shown} and ${paths.length - n} more` : shown;
}

/**
 * The deploy check: a scratch clone of the head at `<runRoot>/deploy`, the
 * files .vercelignore names removed, the repo's install when it has one,
 * then the build Vercel runs, through runCheck under the tool sandbox and the
 * build's time cap. A plain reason when it fails. The scratch copy is
 * removed after; its log stays in the inspection folder.
 */
async function deployCheck(ctx: RunContext, run: Run, repo: Repo, plan: DeployPlan, capMs: number, ictx: InspectContext, egress: Pick<Egress, 'setStage'> | undefined): Promise<CheckResult> {
  const started = Date.now();
  const runDir = run.dir ?? join(ctx.runRoot, 'repo');
  let dir = '';
  try {
    dir = await createShipDir(repo, run.id, runDir, run.branch, run.headSha as string, 'deploy');
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    return { ...check('deploy', 'fail', `The deploy check could not copy the change: ${err instanceof Error ? err.message : String(err)}`, Date.now() - started), inconclusive: 'refused' };
  }
  try {
    return await deployBuildIn(ctx, dir, repo, plan, capMs, ictx, egress, started);
  } catch (err) {
    // The check never throws out of the inspection: a stop goes on up, anything else is the city's own failure, not judged.
    if (ctx.signal.aborted) throw err;
    return { ...check('deploy', 'fail', `Not judged: ${err instanceof Error ? err.message : String(err)}.`.replace(/\.\.$/, '.'), Date.now() - started), inconclusive: 'refused' };
  } finally {
    try {
      removeOwned(dir);
    } catch {
      // a scratch copy left behind is replaced by the next inspection of this run, or swept at the next engine start
    }
  }
}

/** The deploy check's work in its scratch copy at `dir`: drop the ignored files, install, build. */
async function deployBuildIn(ctx: RunContext, dir: string, repo: Repo, plan: DeployPlan, capMs: number, ictx: InspectContext, egress: Pick<Egress, 'setStage'> | undefined, started: number): Promise<CheckResult> {
  {
    const gone = await dropIgnored(dir);
    const without = gone.length ? `without the ${gone.length} file${gone.length === 1 ? '' : 's'} .vercelignore leaves out (${fewPaths(gone)})` : 'with every file (.vercelignore leaves none out)';
    const dctx: RunContext = { ...ctx, dir };
    if (repo.checks?.install) {
      const install = await (ictx.installDeps ?? defaultInstallDeps)(dctx, repo);
      egress?.setStage('checks', []);
      if (ctx.signal.aborted) throw new Stopped(ctx.signal);
      if (install.status === 'fail') {
        return check('deploy', 'fail', `Vercel would fail to deploy this: the install failed in a copy of the change ${without}. ${install.detail}`, Date.now() - started);
      }
    }
    const r = await runCheck(dctx, 'deploy', plan.build.command, ctx.log, { capMs, logName: 'deploy' });
    const from = plan.build.from === 'vercel.json' ? 'the buildCommand in vercel.json' : 'Vercel runs it because package.json has a build script';
    if (r.status === 'fail' && !r.inconclusive) {
      const said = firstError(r.logPath);
      return { ...r, detail: `Vercel would fail to build this. The change touches ${plan.why}, so ${plan.build.command} ran (${from}) in a copy of the change ${without}, and failed${said ? `: ${said}` : ''}. ${r.detail}`.slice(0, 4000) };
    }
    if (r.status === 'fail') return r;
    return { ...r, detail: `Vercel's build passes: ${plan.build.command} (${from}) ran in a copy of the change ${without}.`.slice(0, 4000) };
  }
}

/** Stores an inspection and records its verdict (`inspection.done`, which the treasury pays the reviewer from). */
function recordVerdict(inspection: Inspection, job: Pick<Job, 'value'>): void {
  openDb().prepare('INSERT OR REPLACE INTO inspections (id, run_id, json) VALUES (?, ?, ?)').run(inspection.id, inspection.runId, JSON.stringify(inspection));
  record('inspection.done', {
    inspectionId: inspection.id,
    runId: inspection.runId,
    jobId: inspection.jobId,
    repo: inspection.repo,
    value: job.value,
    reviewerAgentId: inspection.reviewerAgentId,
    reviewerFirmId: inspection.reviewerFirmId,
    passed: inspection.passed,
    pushable: inspection.pushable,
    inconclusive: inspection.inconclusive ?? null,
    summary: inspectionSummary(inspection),
    inspection,
  });
  emit('inspection.done', { inspection });
}

/** Why a review that waited for a reviewer ends without one: the wait ran out. */
export function waitedOutDetail(hours: number, reason: string): string {
  return `No reviewer from another firm could review the change in ${hours} hours of waiting. The last reason: ${reason}`.slice(0, 4000);
}

/**
 * The verdict on a change that waited MAX_REVIEW_WAIT_MS for a reviewer and
 * got none: the checks done before the wait and a review nobody gave, stored
 * and recorded as an inconclusive inspection (no strike, nothing against the
 * firm), as it would have ended had it never waited.
 */
export function recordWaitedOut(run: Pick<Run, 'id' | 'jobId' | 'repo'>, job: Pick<Job, 'value'>, checks: CheckResult[], detail: string, secondOpinion?: SecondOpinion): Inspection {
  const rv: CheckResult = { ...check('review', 'fail', detail), ...(secondOpinion ? { secondOpinion } : {}) };
  const all = [...checks, rv];
  const inspection: Inspection = {
    id: `insp-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    runId: run.id,
    jobId: run.jobId,
    repo: run.repo,
    reviewerAgentId: null,
    reviewerFirmId: null,
    reviewerModel: null,
    checks: all,
    passed: false,
    pushable: false,
    design: null,
    cost: 0,
    at: new Date().toISOString(),
    inconclusive: rv.detail.slice(0, 600),
  };
  recordVerdict(inspection, job);
  return inspection;
}

/** The install again in a resumed review's fresh clone, for the design check: whether it passed. */
async function reinstalled(ctx: RunContext, repo: Repo, ictx: InspectContext, egress: Pick<Egress, 'setStage'> | undefined): Promise<boolean> {
  const r = await (ictx.installDeps ?? defaultInstallDeps)(ctx, repo);
  egress?.setStage('checks', []);
  ctx.log({ at: new Date().toISOString(), kind: 'engine', text: `[inspection] the install again before the design check: ${r.status}` });
  return r.status !== 'fail';
}

/** Counts a failed inspection against the repo (three in a row halt it) or clears the count on a pass. */
function strike(fullName: string, passed: boolean, runId: string): void {
  const repo = getRepo(fullName);
  if (!repo) return;
  if (passed) {
    if (repo.strikes !== 0) updateRepoMarket(fullName, { strikes: 0 });
    return;
  }
  const strikes = repo.strikes + 1;
  updateRepoMarket(fullName, { strikes });
  // The run being inspected is not killed by its own halt: it ends failed, with its scar.
  if (strikes >= HALT_STRIKES && !repo.halted) haltRepo(fullName, HALT_REASON, new Date().toISOString(), { exceptRun: runId });
}

/** The routes to shoot: his list, each made a path on the served origin. */
/** The routes the design check shoots: paths from the site root only, never a host (`//x` or `/\x`, which browsers read as one) and never a backslash. */
export function routesOf(repo: Pick<Repo, 'checks'>): string[] {
  const list = (repo.checks?.shots ?? []).filter((r) => typeof r === 'string' && r.trim());
  const out = (list.length ? list : ['/']).map((r) => (r.startsWith('/') ? r : `/${r}`)).filter((r) => !r.startsWith('//') && !r.includes('\\'));
  return out.length ? [...new Set(out)].slice(0, 12) : ['/'];
}

async function designCheck(
  ctx: RunContext,
  run: Run,
  repo: Repo,
  files: ChangedFile[],
  diff: string,
  lease: Lease,
  ictx: InspectContext,
  headBuilt: boolean,
): Promise<{ result: CheckResult; design: NonNullable<Inspection['design']>; credits: number; tooLarge?: boolean }> {
  const started = Date.now();
  const c = repo.checks;
  const renderable = !!c && (!!c.screenshot || !!c.preview);
  // The repo's own script runs only when there is no preview for the engine's Chromium to shoot, and
  // then only on a change of UI files alone: anything else the script, its helpers or its dependencies
  // might run, so the design fails deterministically without running it or the judge.
  if (c?.screenshot && !c.preview) {
    const refused = await scriptMayJudge(ctx.dir, run.baseSha as string, c.screenshot, files.map((f) => f.path));
    if (refused) {
      return {
        result: check('design', 'fail', refused, Date.now() - started),
        design: { before: null, after: 0, diffOnly: false, shots: [] },
        credits: 0,
      };
    }
  }
  const routes = routesOf(repo);
  const note = (text: string) => ctx.log({ at: new Date().toISOString(), kind: 'engine', text: `[design] ${text}` });
  const stoppedOr = (err: unknown) => {
    if (ctx.signal.aborted) throw err;
    note(err instanceof Error ? err.message : String(err));
  };
  let before: Shot[] = [];
  let after: Shot[] = [];
  if (renderable) {
    // The head from the engine's clone, then the base in its own clone with its own home, cache and
    // tmp, which no head-side command can write (the tool profile's sides).
    try {
      after = await shoot(ctx, repo, run.headSha as string, routes, { side: 'after', screenshotter: ictx.screenshotter, built: headBuilt });
    } catch (err) {
      stoppedOr(err);
    }
    try {
      const baseCtx = await prepareBase(ctx, repo, run.baseSha as string, { egress: ctx.egress, installDeps: ictx.installDeps });
      before = await shoot(baseCtx, repo, run.baseSha as string, routes, { side: 'before', screenshotter: ictx.screenshotter });
    } catch (err) {
      stoppedOr(err);
    }
  }
  const shots = routes
    .map((route) => ({ route, before: before.find((s) => s.route === route)?.path ?? null, after: after.find((s) => s.route === route)?.path ?? null }))
    .filter((s) => s.before || s.after);
  const ui = files.filter((f) => UI_FILES.test(f.path)).map((f) => f.path);
  if (renderable && after.length === 0) {
    // The repo can render, so a change that does not render is never judged from its text instead.
    return {
      result: check('design', 'fail', `The change touches ${ui.join(', ')} but could not be rendered, so it could not be judged.`, Date.now() - started),
      design: { before: null, after: 0, diffOnly: false, shots },
      credits: 0,
    };
  }
  try {
    const j = await judgeDesign(ctx, before, after, diff, lease, { models: ictx.judgeModels, unattended: run.unattended });
    const pass = designPasses(j.before, j.after);
    const how = j.diffOnly
      ? 'Judged from the diff text alone: the repo has no screenshot script and nothing to preview.'
      : `Shot ${routes.length} route${routes.length === 1 ? '' : 's'} before and after at 1440 x 900.`;
    const detail = `${how} Before ${j.before ?? 'none'}, after ${j.after} of 10 (pass at 6, no more than a point below before). ${j.notes}`;
    return { result: { ...check('design', pass ? 'pass' : 'fail', detail, Date.now() - started), notes: String(j.notes ?? '').slice(0, 2000) }, design: { before: j.before, after: j.after, diffOnly: j.diffOnly, shots }, credits: j.credits };
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    return {
      result: check('design', 'fail', err instanceof Error ? err.message : String(err), Date.now() - started),
      design: { before: null, after: 0, diffOnly: !renderable, shots },
      credits: 0,
      tooLarge: isTooLarge(err),
    };
  }
}

/** Words of a command that may name files: no options, no assignments, no shell punctuation. */
function words(command: string): string[] {
  return command
    .split(/[\s;&|()<>]+/)
    .map((w) => w.replace(/^['"]|['"]$/g, '').replace(/^\.\//, ''))
    .filter((w) => w && !w.startsWith('-') && !w.includes('=') && !w.includes('$'));
}

async function packageScripts(dir: string, sha: string): Promise<Record<string, string>> {
  const r = await engineGit(dir, ['show', `${sha}:package.json`]);
  if (r.code !== 0) return {};
  try {
    const scripts = (JSON.parse(r.stdout) as { scripts?: unknown }).scripts;
    if (!scripts || typeof scripts !== 'object') return {};
    return Object.fromEntries(Object.entries(scripts as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Assets a UI change may carry beside its source: images and fonts, never code. */
const UI_ASSETS = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf)$/i;
/** Folders whose files serve the screenshot script, not the interface: tooling, helpers and vendored code. */
const TOOL_FOLDERS = new Set(['scripts', 'tools', 'lib', 'vendor', 'node_modules']);

/**
 * A file a script-only repo's change may touch and still be shot by the
 * repo's own screenshot script: a UI source file or an asset, outside the
 * script's tooling folders (`scripts/`, `tools/`, `lib/`, vendored code)
 * and outside any folder the screenshot command names. Package manifests,
 * lockfiles and every other file are not: the script, its helpers and its
 * dependencies could draw any picture they like.
 */
export function scriptRepoUiFile(path: string, scriptFolders: Iterable<string> = []): boolean {
  if (!UI_FILES.test(path) && !UI_ASSETS.test(path)) return false;
  if (path.split('/').slice(0, -1).some((seg) => TOOL_FOLDERS.has(seg))) return false;
  for (const f of scriptFolders) if (path === f || path.startsWith(`${f}/`)) return false;
  return true;
}

/**
 * Whether a repo with a screenshot script and no preview may shoot this
 * change with that script. The script is never trusted to judge its own
 * change: every changed file must be a UI file (`scriptRepoUiFile`), else
 * the design fails without running it. Returns why, or null. Folders the
 * command (or the package script behind it, at the base commit) names are
 * the script's own, as are `scripts/`, `tools/`, `lib/` and vendored code.
 */
export async function scriptMayJudge(dir: string, base: string, command: string, changed: string[]): Promise<string | null> {
  const named = new Set(words(command));
  const run = /\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([A-Za-z0-9:._-]+)/.exec(command);
  if (run) {
    const b = await packageScripts(dir, base);
    for (const n of [run[1], `pre${run[1]}`, `post${run[1]}`]) for (const w of words(b[n] ?? '')) named.add(w);
  }
  const folders = new Set<string>();
  for (const w of named) {
    const p = posix.normalize(w).replace(/\/+$/, '');
    if (!p || p === '.' || p.startsWith('..') || p.startsWith('/')) continue;
    const t = (await engineGit(dir, ['cat-file', '-t', `${base}:${p}`])).stdout.trim();
    if (t === 'tree') folders.add(p);
    else if (t === 'blob' && posix.dirname(p) !== '.') folders.add(posix.dirname(p));
  }
  const other = changed.filter((p) => !scriptRepoUiFile(p, folders));
  if (other.length === 0) return null;
  return (
    `The repo has no preview, only its own screenshot script, and the change touches files that are not UI files outside the script's folders (${other.slice(0, 10).join(', ')}${other.length > 10 ? ', ...' : ''}). ` +
    'The screenshot script is never trusted to judge its own change: a helper it imports, a dependency or a manifest could draw any picture.'
  );
}
